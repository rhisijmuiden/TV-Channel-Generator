'use strict';
// Fetches and caches feeds so the player never talks to the internet directly. A feed has a kind:
//   rss        RSS or Atom (the default)
//   ical       an iCal (.ics) calendar link, e.g. Google Calendar or Outlook "publish calendar"
//   outlook    an Exchange Online mailbox calendar through Microsoft Graph (uses the Entra SSO app)
//   instagram  the posts of an Instagram professional account (Instagram API with Instagram Login)
//   facebook   the posts of a Facebook page, through a Facebook account linked under Outputs
//   combined   the items of several other feeds merged into one, newest first
// Every kind gives the same item shape ({ title, description, link, image, date }), so tickers, RSS
// elements and scene templates work with all of them. RSS items also carry author, categories and
// content (the full text); calendar items carry end, allDay and location; combined items carry source.
// Every feed can filter its items (keywords, age, photo) before scenes, tickers and elements see them.
const Parser = require('rss-parser');
const ical = require('node-ical');
const store = require('./store');
const sso = require('./sso');
const providers = require('./providers');

// Overridable for tests.
const INSTAGRAM = (process.env.BK_INSTAGRAM_GRAPH_URL || 'https://graph.instagram.com').replace(/\/+$/, '');
const FACEBOOK = (process.env.BK_FACEBOOK_GRAPH_URL || 'https://graph.facebook.com/v19.0').replace(/\/+$/, '');
const KINDS = ['rss', 'ical', 'outlook', 'instagram', 'facebook', 'combined'];
const CALENDAR_KINDS = ['ical', 'outlook'];
const SOCIAL_KINDS = ['instagram', 'facebook'];
const kindOf = (feed) => (KINDS.includes(feed.kind) ? feed.kind : 'rss');

const parser = new Parser({
  timeout: 15000,
  headers: { 'User-Agent': 'Beeldkrant/0.1 (+narrowcasting)' },
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnail', { keepArray: true }],
      ['media:group', 'mediaGroup', { keepArray: true }],
      ['enclosure', 'enclosure'],
      ['dc:creator', 'dcCreator'],
    ],
  },
});

const cache = new Map(); // feedId -> { fetchedAt, items, error }
const inflight = new Map(); // feedId -> fetch in progress

// Named entities that feeds use most; numeric ones (&#8217; &#x2019;) are decoded in general.
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·', euro: '€', pound: '£', copy: '©', reg: '®', trade: '™',
  deg: '°', eacute: 'é', egrave: 'è', euml: 'ë', ecirc: 'ê', aacute: 'á', agrave: 'à', auml: 'ä', iuml: 'ï', ouml: 'ö', uuml: 'ü',
  oacute: 'ó', ccedil: 'ç', szlig: 'ß', Eacute: 'É', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', shy: '',
};
// One pass, so "&amp;lt;" becomes "&lt;" and not "<".
function decodeEntities(text) {
  return String(text || '').replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});/gi, (m, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : m;
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, name) ? ENTITIES[name] : m;
  });
}

// Removes <script>…</script> and <style>…</style> with indexOf, so a feed full of unclosed tags
// cannot make a regex scan the text over and over (it took seconds on a few hundred KB).
function dropBlocks(html, tag) {
  const lower = html.toLowerCase();
  let out = '';
  let at = 0;
  for (;;) {
    const start = lower.indexOf(`<${tag}`, at);
    if (start < 0) break;
    const end = lower.indexOf(`</${tag}`, start);
    out += html.slice(at, start);
    if (end < 0) { at = html.length; break; }
    const close = lower.indexOf('>', end);
    at = close < 0 ? html.length : close + 1;
  }
  return out + html.slice(at);
}

const MAX_HTML = 100000; // longer texts are cut before they are cleaned
function stripHtml(html) {
  const raw = String(html || '').slice(0, MAX_HTML);
  return decodeEntities(dropBlocks(dropBlocks(raw, 'script'), 'style').replace(/<[^<>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

// Only http(s) pictures, made absolute against the item link ("//cdn…" and "/img/…" happen a lot).
function imageUrl(url, base) {
  if (!url) return null;
  try {
    const u = new URL(decodeEntities(String(url).trim()), base || undefined);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
}
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif)(\?|#|$)/i;
const attrs = (x) => (x && x.$) || x || {};
const isImage = (a) => (a.medium ? a.medium === 'image' : a.type ? /^image\//.test(a.type) : !/\.(mp4|m4v|mov|webm|mp3|m4a|ogg)(\?|#|$)/i.test(a.url || ''));
// The widest picture of a list of media:content or media:thumbnail entries.
function widest(list) {
  const pics = (list || []).map(attrs).filter((a) => a.url && isImage(a));
  pics.sort((a, b) => (Number(b.width) || 0) - (Number(a.width) || 0));
  return pics[0] ? pics[0].url : null;
}
// The biggest picture of an <img> in HTML: from srcset, src or a lazy-loading data-src.
function imageInHtml(html) {
  const tag = /<img\b[^<>]*>/i.exec(String(html || '').slice(0, MAX_HTML));
  if (!tag) return null;
  const attr = (name) => { const m = new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag[0]); return m ? m[1] : null; };
  const srcset = attr('srcset') || attr('data-srcset');
  if (srcset) {
    const best = srcset.split(',').map((x) => x.trim().split(/\s+/)).map(([u, w]) => [u, parseFloat(w) || 0]).sort((a, b) => b[1] - a[1])[0];
    if (best && best[0]) return best[0];
  }
  return attr('data-src') || attr('data-lazy-src') || attr('src');
}

function pickImage(item) {
  const enc = item.enclosure;
  const found = (enc && enc.url && (/^image\//.test(enc.type || '') || (!enc.type && IMAGE_EXT.test(enc.url))) && enc.url)
    || widest(item.mediaContent)
    || widest((item.mediaGroup || []).flatMap((g) => [].concat(g['media:content'] || [], g['media:thumbnail'] || [])))
    || widest(item.mediaThumbnail)
    || (item.itunes && item.itunes.image)
    || imageInHtml(item['content:encoded'] || item.content || item.description || item.summary);
  return imageUrl(found, item.link);
}

const text = (x) => (x == null ? '' : typeof x === 'object' ? x._ || x.name || (Array.isArray(x) ? text(x[0]) : '') : String(x));
function categoriesOf(item) {
  const seen = new Set();
  return (Array.isArray(item.categories) ? item.categories : []).map((c) => stripHtml(text(c))).filter((c) => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase())).slice(0, 8);
}

function normalize(item) {
  const full = stripHtml(item['content:encoded'] || item.content || '');
  return {
    id: text(item.guid || item.id) || item.link || null,
    title: stripHtml(item.title),
    description: stripHtml(item.contentSnippet || item.summary || item.content || item.description),
    content: full.length > 6000 ? `${full.slice(0, 5999)}…` : full,
    link: imageUrl(item.link) || null,
    image: pickImage(item),
    date: item.isoDate || item.pubDate || null,
    author: stripHtml(text(item.creator || item.dcCreator || item.author || (item.itunes && item.itunes.author))).slice(0, 120),
    categories: categoriesOf(item),
  };
}

// The feed is fetched here (not by rss-parser) to cap its size and time; at most 500 items are kept.
const MAX_FEED_BYTES = 5 * 1024 * 1024;
async function download(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Beeldkrant (+narrowcasting)', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`The feed returned ${res.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_FEED_BYTES) throw new Error('The feed is larger than 5 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function fetchRss(feed) {
  const parsed = await parser.parseString(await download(feed.url));
  parsed.items = (parsed.items || []).slice(0, 500);
  return { title: parsed.title || feed.name, items: (parsed.items || []).map(normalize) };
}

// ---------- calendars ----------
const DAY = 24 * 60 * 60 * 1000;
const pad = (n) => String(n).padStart(2, '0');
// The calendar day of an all-day iCal date: in its own time zone when it has one, else as written.
function dayOf(date) {
  if (date.tz) {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: date.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date); } catch { /* fall through */ }
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
const range = (feed) => {
  const from = new Date();
  return { from, to: new Date(from.getTime() + Math.min(366, Math.max(1, Number(feed.daysAhead) || 14)) * DAY) };
};
const byStart = (a, b) => String(a.date).localeCompare(String(b.date));
// All-day events sort by their day; in ISO form that sorts before the timed events of that day.
const calendarItem = ({ title, description, location, start, end, allDay, link }) => ({
  title: title || '(no title)', description: description || '', location: location || '', link: link || null, image: null,
  date: allDay ? start : new Date(start).toISOString(), end: end ? (allDay ? end : new Date(end).toISOString()) : null, allDay: !!allDay,
});

async function fetchIcal(feed) {
  const res = await fetch(String(feed.url).replace(/^webcal:/i, 'https:'), { headers: { 'User-Agent': 'Beeldkrant (+narrowcasting)' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`The calendar link returned ${res.status}`);
  const text = await res.text();
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('This link is not an iCal (.ics) calendar');
  const data = ical.sync.parseICS(text);
  const { from, to } = range(feed);
  const items = [];
  let title = feed.name;
  for (const v of Object.values(data)) {
    if (v.type === 'VCALENDAR' && v['WR-CALNAME']) title = v['WR-CALNAME'];
    if (v.type !== 'VEVENT' || v.status === 'CANCELLED' || !v.start) continue;
    const instances = ical.expandRecurringEvent(v, { from, to, expandOngoing: true });
    for (const i of instances) {
      const allDay = !!(i.isFullDay || (i.start && i.start.dateOnly));
      const endAt = i.end || (allDay ? new Date(i.start.getTime() + DAY) : i.start);
      if (endAt <= from || i.start > to) continue;
      const ev = i.event || v;
      const text = (x) => (x && typeof x === 'object' ? x.val : x) || '';
      items.push(calendarItem({
        title: text(i.summary || ev.summary), description: stripHtml(text(ev.description)), location: text(ev.location), link: text(ev.url) || null,
        start: allDay ? dayOf(i.start) : i.start, end: allDay ? dayOf(endAt) : endAt, allDay,
      }));
    }
  }
  return { title, items: items.sort(byStart) };
}

async function fetchOutlook(feed) {
  if (!feed.mailbox) throw new Error('Enter the mailbox of the calendar');
  const { from, to } = range(feed);
  const events = await sso.calendarView(feed.mailbox, from, to);
  const utc = (x) => (x && x.dateTime ? new Date(`${x.dateTime.replace(/Z$/, '').slice(0, 23)}Z`) : null);
  const items = events.filter((e) => !e.isCancelled).map((e) => {
    const priv = e.sensitivity === 'private' || e.sensitivity === 'confidential';
    const start = utc(e.start);
    const end = utc(e.end);
    return calendarItem({
      title: priv ? 'Private appointment' : e.subject, description: priv ? '' : e.bodyPreview, location: priv ? '' : e.location && e.location.displayName,
      start: e.isAllDay ? start.toISOString().slice(0, 10) : start, end: e.isAllDay && end ? end.toISOString().slice(0, 10) : end, allDay: !!e.isAllDay, link: e.webLink,
    });
  });
  return { title: feed.name, items: items.sort(byStart) };
}

// ---------- social media ----------
async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.error || {};
    throw Object.assign(new Error(e.message || `HTTP ${res.status}`), { status: res.status, code: e.code });
  }
  return data;
}
const firstLine = (text) => {
  const line = String(text || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
};

// Instagram tokens last 60 days. They are renewed once a week while the feed is in use.
const TOKEN_RENEW = 7 * DAY;
async function instagramToken(feed) {
  if (!feed.accessToken) throw new Error('Enter the Instagram access token');
  if (feed.tokenRenewedAt && Date.now() - feed.tokenRenewedAt < TOKEN_RENEW) return feed.accessToken;
  try {
    const t = await getJson(`${INSTAGRAM}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(feed.accessToken)}`);
    if (t.access_token) {
      store.update('feeds', feed.id, { accessToken: t.access_token, tokenRenewedAt: Date.now(), tokenExpiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : null });
      return t.access_token;
    }
  } catch (err) {
    // A token younger than 24 hours cannot be renewed yet; anything else is worth telling.
    if (err.code === 190) throw new Error('The Instagram access token has expired. Create a new one and paste it in the feed.');
    store.update('feeds', feed.id, { tokenRenewedAt: Date.now() - TOKEN_RENEW + DAY }); // try again tomorrow
  }
  return feed.accessToken;
}

async function fetchInstagram(feed) {
  const token = await instagramToken(feed);
  const fields = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,username';
  const data = await getJson(`${INSTAGRAM}/me/media?fields=${fields}&limit=50&access_token=${encodeURIComponent(token)}`)
    .catch((err) => { throw new Error(err.code === 190 ? 'The Instagram access token is no longer valid. Create a new one and paste it in the feed.' : `Instagram: ${err.message}`); });
  const posts = data.data || [];
  return {
    title: posts[0] && posts[0].username ? `@${posts[0].username}` : feed.name,
    items: posts.map((p) => ({
      title: firstLine(p.caption), description: p.caption || '', link: p.permalink || null, date: p.timestamp || null,
      image: p.media_type === 'VIDEO' ? p.thumbnail_url || null : p.media_url || null, mediaType: String(p.media_type || '').toLowerCase(),
    })),
  };
}

async function fetchFacebook(feed) {
  const account = feed.accountId && store.get('accounts', feed.accountId);
  if (!account || account.provider !== 'facebook') throw new Error('Choose a Facebook account (link one under Outputs)');
  if (!feed.pageId) throw new Error('Choose a Facebook page');
  const page = (await providers.facebookPages(account)).find((p) => p.id === feed.pageId);
  if (!page) throw new Error('This Facebook page is no longer available to the linked account');
  const fields = 'message,full_picture,created_time,permalink_url';
  const data = await getJson(`${FACEBOOK}/${encodeURIComponent(page.id)}/posts?fields=${fields}&limit=50&access_token=${encodeURIComponent(page.accessToken)}`)
    .catch((err) => { throw new Error(`Facebook: ${err.message}`); });
  return {
    title: page.name,
    items: (data.data || []).filter((p) => p.message || p.full_picture).map((p) => ({
      title: firstLine(p.message), description: p.message || '', link: p.permalink_url || null, date: p.created_time || null, image: p.full_picture || null,
    })),
  };
}

// ---------- combined ----------
// The items of several feeds in one: each source keeps its own filters and number of items, and every
// item says which feed it came from. A combined feed never takes calendars or other combined feeds.
const MAX_SOURCES = 20;
const combinable = (f) => f && !CALENDAR_KINDS.includes(kindOf(f)) && kindOf(f) !== 'combined';
async function fetchCombined(feed) {
  const sources = (Array.isArray(feed.feedIds) ? feed.feedIds : []).slice(0, MAX_SOURCES).map((id) => store.get('feeds', id)).filter(combinable);
  if (!sources.length) throw new Error('Choose the feeds to combine');
  const entries = await Promise.all(sources.map(async (f) => limit(f, await getItems(f))));
  const failed = entries.filter((e) => e.error && !e.items.length);
  if (failed.length === entries.length) throw new Error(failed.map((e) => `${e.title}: ${e.error}`).join('; '));
  return { title: feed.name, items: entries.flatMap((e) => e.items.map((i) => ({ ...i, source: i.source || e.title }))) };
}

const FETCHERS = { rss: fetchRss, ical: fetchIcal, outlook: fetchOutlook, instagram: fetchInstagram, facebook: fetchFacebook, combined: fetchCombined };

async function fetchFeed(feed) {
  try {
    const got = await FETCHERS[kindOf(feed)](feed);
    const entry = { fetchedAt: Date.now(), kind: kindOf(feed), title: got.title || feed.name, items: got.items, error: null };
    cache.set(feed.id, entry);
    return entry;
  } catch (err) {
    const prev = cache.get(feed.id);
    const entry = { fetchedAt: Date.now(), kind: kindOf(feed), title: feed.name, items: prev ? prev.items : [], error: err.message };
    cache.set(feed.id, entry);
    return entry;
  }
}

async function getItems(feed, { force = false } = {}) {
  let entry = cache.get(feed.id);
  // Calendar items that have ended drop off between refreshes.
  if (entry && CALENDAR_KINDS.includes(entry.kind)) {
    const now = new Date().toISOString();
    entry = { ...entry, items: entry.items.filter((i) => !i.end || (i.allDay ? i.end > now.slice(0, 10) : i.end > now)) };
  }
  const maxAge = Math.max(1, Number(feed.refreshMinutes) || 10) * 60 * 1000;
  if (!force && entry && Date.now() - entry.fetchedAt < maxAge) return entry;
  // Every player (one per routed playout) and the admin preview ask at the same moment when the cache
  // runs out: they share one request instead of each fetching (and refreshing tokens) on its own.
  if (!inflight.has(feed.id)) inflight.set(feed.id, fetchFeed(feed).finally(() => inflight.delete(feed.id)));
  return inflight.get(feed.id);
}

// ---------- filters ----------
// Keywords are separated by commas or new lines and match title, text, author and categories, ignoring case.
const keywords = (v) => String(v || '').split(/[\n,]/).map((w) => w.trim().toLowerCase()).filter(Boolean);
const haystack = (i) => [i.title, i.description, i.author, ...(i.categories || [])].join(' \n ').toLowerCase();
const when = (i) => { const t = Date.parse(i.date); return Number.isNaN(t) ? null : t; };
function applyRules(feed, items) {
  const kind = kindOf(feed);
  let list = items || [];
  const include = keywords(feed.include);
  const exclude = keywords(feed.exclude);
  if (include.length) list = list.filter((i) => { const h = haystack(i); return include.some((w) => h.includes(w)); });
  if (exclude.length) list = list.filter((i) => { const h = haystack(i); return !exclude.some((w) => h.includes(w)); });
  if (feed.requireImage) list = list.filter((i) => i.image);
  if (CALENDAR_KINDS.includes(kind)) return list; // calendars are already in date order and only hold what is ahead
  const maxAge = Number(feed.maxAgeHours);
  if (maxAge > 0) {
    const cutoff = Date.now() - maxAge * 3600 * 1000;
    list = list.filter((i) => { const t = when(i); return t === null || t >= cutoff; });
  }
  if ((feed.sort || (kind === 'combined' ? 'newest' : 'feed')) === 'newest') {
    list = [...list].sort((a, b) => (when(b) ?? -Infinity) - (when(a) ?? -Infinity));
  }
  // The same story twice (often from two sources of a combined feed). Social posts are left alone.
  if (feed.dedupe !== false && !SOCIAL_KINDS.includes(kind)) {
    const seen = new Set();
    list = list.filter((i) => {
      const key = String(i.title || '').trim().toLowerCase() || i.link;
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return list;
}

// Only the number of items set on the feed (default 10) goes to scenes, tickers and RSS elements, after
// the filters. total counts the items that passed the filters, fetched all items the source gave.
const DEFAULT_ITEMS = 10;
function limit(feed, entry) {
  const max = Math.max(1, Number(feed.maxItems) || DEFAULT_ITEMS);
  const items = applyRules(feed, entry.items);
  return { ...entry, items: items.slice(0, max), total: items.length, fetched: (entry.items || []).length };
}

function forget(feedId) {
  cache.delete(feedId);
}

// What the browser may see of a feed: secrets stay on the server.
function publicFeed(feed) {
  const { accessToken, ...rest } = feed;
  return { ...rest, kind: kindOf(feed), hasAccessToken: !!accessToken };
}

// Cleans a feed from the panel. An empty access token keeps the saved one.
function cleanFeed(body, existing = {}) {
  const kind = KINDS.includes(body.kind) ? body.kind : 'rss';
  const out = { ...body, kind };
  delete out.hasAccessToken;
  if (kind === 'rss' || kind === 'ical') {
    if (!/^(https?|webcal):\/\//i.test(String(out.url || '').trim())) throw new Error('Enter a valid http(s) URL');
    out.url = String(out.url).trim();
  }
  if (kind === 'outlook' && !/^[^@\s]+@[^@\s]+$/.test(String(out.mailbox || '').trim())) throw new Error('Enter the e-mail address of the mailbox or room');
  if (kind === 'facebook' && (!out.accountId || !out.pageId)) throw new Error('Choose a Facebook account and page');
  if (kind === 'combined') {
    const ids = [...new Set((Array.isArray(out.feedIds) ? out.feedIds : []).map(String))]
      .filter((id) => id !== existing.id && combinable(store.get('feeds', id))).slice(0, MAX_SOURCES);
    if (!ids.length) throw new Error('Choose at least one feed to combine (no calendars or other combined feeds)');
    out.feedIds = ids;
  } else delete out.feedIds;
  // Filters
  out.include = String(out.include || '').slice(0, 2000);
  out.exclude = String(out.exclude || '').slice(0, 2000);
  out.requireImage = !!out.requireImage;
  out.dedupe = out.dedupe !== false;
  out.sort = out.sort === 'newest' || out.sort === 'feed' ? out.sort : null;
  const age = Number(out.maxAgeHours);
  out.maxAgeHours = age > 0 ? Math.min(24 * 366, Math.round(age)) : null;
  if (out.accessToken) {
    out.accessToken = String(out.accessToken).trim();
    out.tokenRenewedAt = null;
  } else if (existing.accessToken && kind === kindOf(existing)) out.accessToken = existing.accessToken;
  else delete out.accessToken;
  if (kind === 'instagram' && !out.accessToken) throw new Error('Paste the Instagram access token');
  return out;
}

module.exports = { getItems, forget, limit, publicFeed, cleanFeed, applyRules, normalize, decodeEntities, DEFAULT_ITEMS, KINDS, CALENDAR_KINDS, SOCIAL_KINDS };
