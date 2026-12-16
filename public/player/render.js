/* Shared slide renderer, used by the on-air player and by the slide editor in the admin panel.
 * All positions and sizes are pixels at the playout's resolution; the stage is scaled to fit the window. */
(() => {
  'use strict';

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  function sleep(ms, signal) {
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
    });
  }

  // The path the app is served under ('' at the root, e.g. /channel1 behind a station proxy): whatever
  // comes before /admin/ or /player/ in the address of this page.
  const base = location.pathname.replace(/\/(admin|player)(\/.*)?$/, '');

  async function getJSON(url) {
    const res = await fetch(base + url, { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return res.json();
  }

  function fmtDate(ctx, date, opts) {
    try { return new Intl.DateTimeFormat(ctx.locale || 'en-GB', { timeZone: ctx.timezone, ...opts }).format(date); } catch { return date.toLocaleString(); }
  }

  // "5 minutes ago", "yesterday", "3 days ago" in the date language under Settings.
  function ago(ctx, date) {
    try {
      const rel = new Intl.RelativeTimeFormat(ctx.locale || 'en-GB', { numeric: 'auto' });
      const min = Math.round((date.getTime() - Date.now()) / 60000);
      if (Math.abs(min) < 60) return rel.format(min, 'minute');
      if (Math.abs(min) < 48 * 60) return rel.format(Math.round(min / 60), 'hour');
      return rel.format(Math.round(min / 1440), 'day');
    } catch { return fmtDate(ctx, date, { dateStyle: 'medium' }); }
  }

  // Replaces {{title}}, {{description}}, {{date}}, {{feed}} and the other item fields below with values
  // from the current feed item (in an RSS scene).
  function fill(text, ctx) {
    const item = ctx.item || {};
    const date = item.date ? new Date(item.date) : null;
    const ok = date && !Number.isNaN(date.getTime());
    return String(text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => {
      switch (key) {
        case 'date': return ok ? fmtDate(ctx, date, { dateStyle: 'medium', timeStyle: 'short' }) : '';
        case 'day': return ok ? fmtDate(ctx, date, { dateStyle: 'long' }) : '';
        case 'time': return ok ? fmtDate(ctx, date, { timeStyle: 'short' }) : '';
        case 'ago': return ok ? ago(ctx, date) : '';
        case 'feed': return item.feedTitle || '';
        case 'source': return item.source || item.feedTitle || '';
        case 'category': return (item.categories || [])[0] || '';
        case 'categories': return (item.categories || []).join(', ');
        case 'content': return item.content || item.description || '';
        default: return item[key] != null && typeof item[key] !== 'object' ? String(item[key]) : '';
      }
    });
  }

  const feedCache = new Map();
  async function feedItems(feedId, maxAgeMs = 60000) {
    const hit = feedCache.get(feedId);
    if (hit && Date.now() - hit.at < maxAgeMs) return hit.data;
    const data = await getJSON(`/api/player/feed/${encodeURIComponent(feedId)}`);
    feedCache.set(feedId, { at: Date.now(), data });
    return data;
  }

  // The order a carousel plays its items in: as listed, or shuffled every round without
  // showing the same item twice in a row.
  function playOrder(list, random, last) {
    const order = list.map((x, i) => i);
    if (!random || list.length < 2) return order;
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    if (order[0] === last) [order[0], order[1]] = [order[1], order[0]];
    return order;
  }

  // A small label on carousels in the editor, which shows only the first item.
  const RSS_LAYOUTS = ['list', 'grid', 'single', 'split', 'featured', 'headlines', 'scroll'];

  function badge(text) {
    return el('div', 'carousel-badge', text);
  }

  const CAROUSEL_FX = {
    fade: [{ opacity: 0 }, { opacity: 1 }],
    'slide-left': [{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }],
    'slide-up': [{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }],
    zoom: [{ opacity: 0, transform: 'scale(1.08)' }, { opacity: 1, transform: 'scale(1)' }],
  };

  // Element types whose box takes the background colour set on the element.
  const BACKGROUND_TYPES = ['text', 'box', 'clock', 'weather', 'countdown', 'agenda', 'departures'];

  // A few words in the language set for dates (Settings → Region); English otherwise.
  const WORDS = {
    en: { days: ['day', 'days'], hours: ['hour', 'hours'], minutes: ['min', 'min'], seconds: ['sec', 'sec'], allDay: 'All day', now: 'Now', next: 'Next', free: 'Available', until: 'until', noEvents: 'No appointments', cancelled: 'Cancelled', platform: 'Platform', departure: 'Departure', destination: 'Destination', line: 'Line', min: 'min', due: 'now', noDepartures: 'No departures' },
    nl: { days: ['dag', 'dagen'], hours: ['uur', 'uur'], minutes: ['min', 'min'], seconds: ['sec', 'sec'], allDay: 'Hele dag', now: 'Nu', next: 'Hierna', free: 'Beschikbaar', until: 'tot', noEvents: 'Geen afspraken', cancelled: 'Rijdt niet', platform: 'Spoor', departure: 'Vertrek', destination: 'Richting', line: 'Lijn', min: 'min', due: 'nu', noDepartures: 'Geen vertrekken' },
    de: { days: ['Tag', 'Tage'], hours: ['Stunde', 'Stunden'], minutes: ['Min', 'Min'], seconds: ['Sek', 'Sek'], allDay: 'Ganztägig', now: 'Jetzt', next: 'Danach', free: 'Frei', until: 'bis', noEvents: 'Keine Termine', cancelled: 'Fällt aus', platform: 'Gleis', departure: 'Abfahrt', destination: 'Ziel', line: 'Linie', min: 'Min', due: 'jetzt', noDepartures: 'Keine Abfahrten' },
    fr: { days: ['jour', 'jours'], hours: ['heure', 'heures'], minutes: ['min', 'min'], seconds: ['s', 's'], allDay: 'Toute la journée', now: 'Maintenant', next: 'Ensuite', free: 'Disponible', until: "jusqu'à", noEvents: 'Aucun rendez-vous', cancelled: 'Supprimé', platform: 'Voie', departure: 'Départ', destination: 'Destination', line: 'Ligne', min: 'min', due: 'imminent', noDepartures: 'Aucun départ' },
  };
  const words = (ctx) => WORDS[String(ctx.locale || 'en').slice(0, 2)] || WORDS.en;

  // 'YYYY-MM-DDTHH:MM' as a wall-clock time in the given time zone (the one under Settings → Region).
  function zonedDate(str, tz) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(str || ''));
    if (!m) return null;
    const guess = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
    if (!tz) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
    const offset = (t) => {
      try {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
          .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
        return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
      } catch { return -new Date(t).getTimezoneOffset() * 60000; }
    };
    const first = guess - offset(guess);
    return new Date(guess - offset(first));
  }

  // The calendar day ('YYYY-MM-DD') of a moment in the given time zone.
  function dayKey(ctx, date) {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: ctx.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date); } catch { return date.toISOString().slice(0, 10); }
  }

  // Loads a script once (hls.js for live streams).
  const scripts = new Map();
  function loadScript(src) {
    if (!scripts.has(src)) {
      scripts.set(src, new Promise((resolve, reject) => {
        const tag = document.createElement('script');
        tag.src = src;
        tag.onload = resolve;
        tag.onerror = () => { scripts.delete(src); reject(new Error(`Could not load ${src}`)); };
        document.head.appendChild(tag);
      }));
    }
    return scripts.get(src);
  }

  // Which service a live stream address points at.
  function streamSource(url) {
    const u = String(url || '').trim();
    let m = /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|live\/|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/.exec(u);
    if (m) return { kind: 'youtube', id: m[1] };
    m = /youtube\.com\/channel\/(UC[\w-]{22})/.exec(u);
    if (m) return { kind: 'youtube', channel: m[1] };
    m = /twitch\.tv\/([\w]{3,25})\/?(?:$|\?)/.exec(u);
    if (m) return { kind: 'twitch', channel: m[1] };
    if (/\.m3u8(\?|$)/i.test(u)) return { kind: 'hls', url: u };
    if (/^https?:\/\//i.test(u)) return { kind: 'video', url: u };
    return null;
  }

  // ---------- video playback ----------
  // Frees a video's decoder and connection: Chromium keeps both until the source is dropped, and a
  // renderer that runs for days otherwise runs out of decoders.
  function releaseVideo(v) {
    try { v.pause(); } catch { /* gone */ }
    v.removeAttribute('src');
    try { v.load(); } catch { /* gone */ }
  }

  // play(), with the one failure worth handling: autoplay with sound refused, so play muted.
  // An AbortError (the source changed or the scene ended meanwhile) is expected and ignored.
  function playVideo(v) {
    const p = v.play();
    if (p && p.catch) {
      p.catch((err) => {
        if (err && err.name === 'NotAllowedError' && !v.muted) { v.muted = true; v.play().catch(() => {}); }
      });
    }
  }

  // Resolves once the video has data to start playing (HAVE_FUTURE_DATA), failed, or after timeoutMs.
  function videoReady(v, timeoutMs, signal) {
    return new Promise((resolve) => {
      if (!v.getAttribute('src') || v.readyState >= 3 || v.error) { resolve(); return; }
      const done = () => {
        clearTimeout(t);
        v.removeEventListener('canplay', done);
        v.removeEventListener('error', done);
        resolve();
      };
      const t = setTimeout(done, timeoutMs);
      v.addEventListener('canplay', done);
      v.addEventListener('error', done);
      if (signal) signal.addEventListener('abort', done, { once: true });
    });
  }

  // Resolves once the video shows a frame (HAVE_CURRENT_DATA), failed, or after timeoutMs.
  function videoFrame(v, timeoutMs) {
    return new Promise((resolve) => {
      if (v.readyState >= 2 || v.error) { resolve(); return; }
      const done = () => { clearTimeout(t); v.removeEventListener('loadeddata', done); v.removeEventListener('error', done); resolve(); };
      const t = setTimeout(done, timeoutMs);
      v.addEventListener('loadeddata', done);
      v.addEventListener('error', done);
    });
  }

  // Keeps one on-air <video> playing (rules in media.js): calls play() again when it is paused or
  // stuck, reloads the source after a stall or a network/decode error (with back-off, resuming
  // where it was), and calls onGiveUp() when it cannot be saved, so a scene never hangs on it.
  //   load(src)  set a source and buffer it without playing
  //   play(src?) start playing (optionally another source first)
  //   stop()     stop supervising (the caller releases the element)
  function superviseVideo(v, { onGiveUp } = {}) {
    const M = window.BeeldkrantMedia;
    let src = v.getAttribute('src');
    let wanted = false;
    let wd = M.newWatchdog();
    let timer = null;
    let retry = null;
    let lastGood = 0;

    const clear = () => { clearInterval(timer); clearTimeout(retry); timer = null; retry = null; };
    function giveUp() {
      if (!wanted) return;
      wanted = false;
      clear();
      console.warn(`video: giving up on ${src}`);
      if (onGiveUp) onGiveUp();
    }
    function reload(code) {
      const at = M.resumeAt(lastGood, v.duration, code);
      if (at === null && !v.loop) { giveUp(); return; }
      v.src = src; // assigning the source again always restarts loading
      if (at) v.addEventListener('loadedmetadata', () => { try { v.currentTime = at; } catch { /* not seekable */ } }, { once: true });
      playVideo(v);
    }
    function tick() {
      const r = M.watchdogStep(wd, { time: v.currentTime, paused: v.paused, ended: v.ended, wanted: wanted && !retry });
      wd = r.state;
      if (r.action === 'play') playVideo(v);
      else if (r.action === 'reload') { console.warn(`video: no progress, reloading ${src}`); reload(0); }
      else if (r.action === 'giveup') giveUp();
    }
    v.addEventListener('timeupdate', () => { if (v.currentTime > 0) lastGood = v.currentTime; });
    v.addEventListener('error', () => {
      if (!wanted || !v.error || !v.getAttribute('src')) return;
      const code = v.error.code;
      const action = M.errorAction(code, wd.attempts);
      if (action === 'none') return;
      if (action === 'giveup') { giveUp(); return; }
      wd = { ...wd, attempts: wd.attempts + 1, stuckMs: 0, nudged: false };
      console.warn(`video: error ${code}, retry ${wd.attempts} for ${src}`);
      clearTimeout(retry);
      retry = setTimeout(() => { retry = null; if (wanted) reload(code); }, M.retryDelay(wd.attempts));
    });

    function load(next) {
      clear();
      wanted = false;
      wd = M.newWatchdog();
      lastGood = 0;
      if (next !== src || !v.getAttribute('src')) { src = next; v.src = next; }
    }
    return {
      load,
      play(next) {
        if (next !== undefined && next !== src) load(next);
        // Failed while buffering (before it was wanted): load it again now.
        if (src && (v.error || !v.getAttribute('src'))) v.src = src;
        clear();
        wd = M.newWatchdog();
        lastGood = v.ended ? 0 : v.currentTime;
        wanted = true;
        timer = setInterval(tick, M.DEFAULTS.tickMs);
        playVideo(v);
      },
      stop() { wanted = false; clear(); },
    };
  }

  function box(e) {
    const b = el('div', `el el-${e.type}`);
    Object.assign(b.style, {
      left: `${Number(e.x) || 0}px`, top: `${Number(e.y) || 0}px`,
      width: `${Number(e.w) || 100}px`, height: `${Number(e.h) || 100}px`,
      zIndex: String(Number(e.z) || 0),
      opacity: e.opacity != null && e.opacity !== '' ? String(Number(e.opacity) / 100) : '',
      borderRadius: e.radius ? `${Number(e.radius)}px` : '',
      background: BACKGROUND_TYPES.includes(e.type) ? (e.background || 'transparent') : '',
    });
    if (e.rotate) b.style.transform = `rotate(${Number(e.rotate)}deg)`;
    return b;
  }

  // Each renderer returns { node, done?: Promise } where done resolves when a video finished.
  const renderers = {
    box(e) { return { node: box(e) }; },

    text(e, ctx) {
      const b = box(e);
      b.style.display = 'flex';
      b.style.alignItems = { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[e.valign || 'top'];
      b.style.padding = `${Number(e.padding) || 0}px`;
      const t = el('div', 'txt', fill(e.text, ctx));
      Object.assign(t.style, {
        width: '100%', fontSize: `${Number(e.fontSize) || 48}px`, fontWeight: String(e.fontWeight || 400), color: e.color || '#ffffff',
        textAlign: e.align || 'left', lineHeight: String(Number(e.lineHeight) || 1.25), fontFamily: e.fontFamily || '',
        textTransform: e.uppercase ? 'uppercase' : '', textShadow: e.shadow ? '0 2px 8px rgba(0,0,0,.6)' : '',
      });
      if (Number(e.maxLines)) { t.style.webkitLineClamp = String(Number(e.maxLines)); t.classList.add('clamp'); }
      b.appendChild(t);
      return { node: b };
    },

    image(e, ctx) {
      const b = box(e);
      const src = e.source === 'feed' ? ctx.item && ctx.item.image : e.src;
      if (src) {
        const img = el('img', `fill fit-${e.fit || 'cover'}`);
        img.src = src;
        img.onerror = () => img.remove();
        b.appendChild(img);
      } else if (ctx.editor) b.appendChild(el('div', 'placeholder', e.source === 'feed' ? 'Feed image' : 'No image chosen'));
      return { node: b };
    },

    video(e, ctx) {
      const b = box(e);
      b.style.background = '#000';
      if (!e.src) {
        if (ctx.editor) b.appendChild(el('div', 'placeholder', 'No video chosen'));
        return { node: b, done: null };
      }
      const v = el('video', `fill fit-${e.fit || 'cover'}`);
      v.playsInline = true;
      v.preload = 'auto';
      v.muted = ctx.editor || !e.audio;
      v.loop = !!e.loop;
      v.disableRemotePlayback = true;
      v.src = e.src;
      b.appendChild(v);
      if (ctx.editor) { v.currentTime = 1; return { node: b, done: null }; }
      let finish;
      const done = new Promise((resolve) => { finish = resolve; });
      v.addEventListener('ended', () => finish());
      if (ctx.signal) ctx.signal.addEventListener('abort', () => finish(), { once: true });
      // A video that cannot be played ends the wait for it, so a scene set to wait moves on.
      const sup = superviseVideo(v, { onGiveUp: () => { releaseVideo(v); finish(); } });
      ctx.media.push(v);
      ctx.onShow.push(() => sup.play());
      ctx.onHide.push(() => { sup.stop(); releaseVideo(v); finish(); });
      return { node: b, done };
    },

    // Photo carousel: several images one after the other, in a set or random order.
    slideshow(e, ctx) {
      const b = box(e);
      b.style.background = e.background || '#000';
      const items = (e.sources || []).filter((x) => x.type === 'image');
      if (!items.length) {
        if (ctx.editor) b.appendChild(el('div', 'placeholder', 'Add photos to the carousel'));
        return { node: b, done: null };
      }
      const img = (src) => { const i = el('img', `fill fit-${e.fit || 'cover'}`); i.src = src; return i; };
      if (ctx.editor) {
        b.append(img(items[0].src), badge(`Photo carousel · ${items.length} photo${items.length === 1 ? '' : 's'}${e.order === 'random' ? ' · random' : ''}`));
        return { node: b, done: null };
      }
      const interval = Math.max(1, Number(e.interval) || 5) * 1000;
      const fx = CAROUSEL_FX[e.transition || 'fade'];
      const ms = e.transition === 'cut' ? 0 : Number(e.transitionMs ?? 800);
      let stopped = false;
      let finish;
      const done = new Promise((resolve) => { finish = resolve; });
      ctx.onHide.push(() => { stopped = true; finish(); });
      if (ctx.signal) ctx.signal.addEventListener('abort', () => finish(), { once: true });
      ctx.onShow.push(async () => {
        let last = -1;
        let first = true;
        while (!stopped) {
          for (const i of playOrder(items, e.order === 'random', last)) {
            if (stopped) return;
            const next = img(items[i].src);
            await new Promise((r) => { if (next.complete) r(); else { next.onload = r; next.onerror = r; } });
            const prev = b.lastElementChild;
            b.appendChild(next);
            if (!first && fx && ms) await next.animate(fx, { duration: ms, easing: 'ease-in-out' }).finished.catch(() => {});
            if (prev && prev !== next) prev.remove();
            first = false;
            last = i;
            await sleep(interval, ctx.signal);
          }
          finish(); // one full round played: a scene set to move on when its media ends can go on
        }
      });
      return { node: b, done };
    },

    // Video carousel: several videos back to back, in a set or random order. Repeats until the scene ends.
    // Two video elements take turns: while one plays, the other buffers the next video, so the
    // switch is seamless instead of a black gap while the next file loads.
    playlist(e, ctx) {
      const b = box(e);
      b.style.background = '#000';
      const items = (e.sources || []).filter((x) => x.type === 'video');
      if (!items.length) {
        if (ctx.editor) b.appendChild(el('div', 'placeholder', 'Add videos to the carousel'));
        return { node: b, done: null };
      }
      const makeVideo = () => {
        const v = el('video', `fill fit-${e.fit || 'cover'}`);
        v.playsInline = true;
        v.preload = 'auto';
        v.muted = ctx.editor || !e.audio;
        v.disableRemotePlayback = true;
        Object.assign(v.style, { position: 'absolute', left: '0', top: '0' });
        b.appendChild(v);
        return v;
      };
      if (ctx.editor) {
        const v = makeVideo();
        v.src = items[0].src;
        v.currentTime = 1;
        b.appendChild(badge(`Video carousel · ${items.length} video${items.length === 1 ? '' : 's'}${e.order === 'random' ? ' · random' : ''}`));
        return { node: b, done: null };
      }
      const random = e.order === 'random';
      let queue = [];
      let last = -1;
      // The next video to play; endsRound marks the last one of a round.
      const take = () => {
        if (!queue.length) queue = playOrder(items, random, last);
        last = queue.shift();
        return { src: items[last].src, endsRound: !queue.length };
      };
      let stopped = false;
      let finish;
      const done = new Promise((resolve) => { finish = resolve; });
      if (ctx.signal) ctx.signal.addEventListener('abort', () => finish(), { once: true });
      const slots = (items.length > 1 ? [0, 1] : [0]).map(() => {
        const slot = { v: makeVideo(), end: null };
        const next = () => { if (slot.end) slot.end(); };
        slot.sup = superviseVideo(slot.v, { onGiveUp: next }); // a broken video is skipped
        slot.v.addEventListener('ended', next);
        slot.v.style.visibility = 'hidden';
        return slot;
      });
      let item = take();
      slots[0].sup.load(item.src);
      slots[0].v.style.visibility = 'visible';
      ctx.media.push(slots[0].v);
      ctx.onShow.push(async () => {
        let k = 0;
        while (!stopped) {
          const slot = slots[k];
          const other = slots[(k + 1) % slots.length];
          const ended = new Promise((resolve) => { slot.end = () => { slot.end = null; resolve(); }; });
          slot.sup.play(item.src);
          slot.v.style.zIndex = '1';
          slot.v.style.visibility = 'visible';
          const following = take();
          if (other !== slot) {
            other.v.style.zIndex = '0';
            // Keep the previous video's last frame up until the new one shows a picture.
            await videoFrame(slot.v, 2000);
            if (stopped) return;
            other.sup.stop();
            other.v.style.visibility = 'hidden';
            other.sup.load(following.src);
          }
          await ended;
          if (stopped) return;
          if (item.endsRound) finish(); // one full round played: a scene set to move on when its media ends can go on
          item = following;
          k = (k + 1) % slots.length;
        }
      });
      ctx.onHide.push(() => {
        stopped = true;
        finish();
        for (const slot of slots) { slot.sup.stop(); if (slot.end) slot.end(); releaseVideo(slot.v); }
      });
      return { node: b, done };
    },

    // A whole RSS feed with photos and text, page by page, in one of these layouts:
    //   list       photo beside the text (left, right or alternating)
    //   grid       cards in columns
    //   single     one item at a time, photo full size
    //   split      one item at a time, photo on one half and the full story on the other
    //   featured   a big lead story with the next headlines beside it
    //   headlines  a numbered list of headlines without photos
    //   scroll     every item in one column that scrolls up slowly
    rss(e, ctx) {
      const b = box(e);
      b.style.background = e.background || 'transparent';
      const social = e.type === 'social';
      const layout = RSS_LAYOUTS.includes(e.layout) ? e.layout : (social ? 'single' : 'list');
      const wrap = el('div', `rss rss-${layout}${e.kenBurns ? ' rss-kb' : ''}`);
      Object.assign(wrap.style, { color: e.color || '#ffffff', fontFamily: e.fontFamily || '', textAlign: e.align === 'center' ? 'center' : '' });
      wrap.style.setProperty('--rss-title', `${Number(e.fontSize) || 40}px`);
      wrap.style.setProperty('--rss-card', e.cardBackground || 'rgba(0,0,0,0.45)');
      wrap.style.setProperty('--rss-gap', `${Number(e.gap ?? 20)}px`);
      b.style.setProperty('--rss-accent', e.accent || '#4f8cff');
      wrap.style.setProperty('--rss-title-lines', String(Number(e.titleLines) || (layout === 'headlines' ? 1 : 2)));
      wrap.style.setProperty('--rss-img-w', `${Math.min(80, Math.max(10, Number(e.imageSize) || (layout === 'split' ? 50 : 32)))}%`);
      b.appendChild(wrap);
      if (!e.feedId) { if (ctx.editor) wrap.appendChild(el('div', 'placeholder', social ? 'Choose an Instagram or Facebook feed' : 'Choose a feed')); return { node: b, done: null }; }
      const ONE = ['single', 'split'];
      const perPage = ONE.includes(layout) ? 1 : layout === 'scroll' ? Infinity
        : Math.max(1, Number(e.perPage) || ({ grid: 6, headlines: 6, featured: 4 }[layout] || 4));
      if (layout === 'grid') wrap.style.gridTemplateColumns = `repeat(${Math.max(1, Number(e.columns) || 3)}, 1fr)`;
      const seconds = Math.max(2, Number(e.interval) || 8);
      const when = (iso) => {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        const f = e.dateFormat || 'datetime';
        if (f === 'relative') return ago(ctx, d);
        return fmtDate(ctx, d, f === 'date' ? { dateStyle: 'long' } : f === 'time' ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
      };
      const qr = (item, cls) => {
        if (!e.showQr || !/^https?:\/\//i.test(item.link || '')) return null; // no javascript:, tel: or other links from calendars
        const q = el('div', `rss-qr ${cls || ''}`);
        const img = el('img');
        img.alt = '';
        img.src = `${base}/api/player/qr?${new URLSearchParams({ text: item.link.slice(0, 1500), fg: '#000000', bg: '#ffffff', margin: '1' })}`;
        q.appendChild(img);
        if (e.qrCaption !== '') q.appendChild(el('div', 'rss-qr-cap', e.qrCaption || 'Read more'));
        return q;
      };
      const image = (item, cls) => {
        if (e.showImage === false || !item.image) return null;
        const holder = el('div', `rss-img ${cls || ''}`);
        const im = el('img');
        im.alt = '';
        im.src = item.image;
        im.onerror = () => holder.remove();
        if (e.imageFit === 'contain') im.style.objectFit = 'contain';
        holder.appendChild(im);
        return holder;
      };
      const meta = (item) => {
        const parts = [];
        if (e.showSource && (item.source || item.feedTitle)) parts.push(el('span', 'rss-src', item.source || item.feedTitle));
        if (e.showAuthor && item.author) parts.push(el('span', null, item.author));
        if (e.showDate && item.date) { const w = when(item.date); if (w) parts.push(el('span', null, w)); }
        if (!parts.length) return null;
        const m = el('div', 'rss-date');
        parts.forEach((p, i) => { if (i) m.appendChild(el('span', 'rss-dot', '·')); m.appendChild(p); });
        return m;
      };
      // descLines: how many lines of text; 'full' layouts (split) may show the whole story.
      const textBlock = (item, { lines, big, full } = {}) => {
        const t = el('div', 'rss-text');
        if (e.showCategory && item.categories && item.categories.length) {
          const cats = el('div', 'rss-cats');
          item.categories.slice(0, 2).forEach((c) => cats.appendChild(el('span', 'rss-cat', c)));
          t.appendChild(cats);
        }
        if (social && e.showSource !== false && item.feedTitle) t.appendChild(el('div', 'rss-source', item.source || item.feedTitle));
        if (!social) t.appendChild(el('div', `rss-title${big ? ' rss-big' : ''}`, item.title || ''));
        const body = full && e.fullText && item.content ? item.content : item.description;
        if ((social || e.showDescription !== false) && body && lines !== 0) {
          const d = el('div', social ? 'rss-desc rss-caption' : 'rss-desc', body);
          d.style.webkitLineClamp = String(Number(e.descLines) || lines || 2);
          t.appendChild(d);
        }
        const m = meta(item);
        if (m) t.appendChild(m);
        return t;
      };
      const card = (item, index) => {
        const c = el('div', 'rss-item');
        if (layout === 'headlines') {
          if (e.numbered !== false) c.appendChild(el('div', 'rss-num', String(index + 1)));
          c.appendChild(textBlock(item, { lines: e.showDescription === true ? 1 : 0 }));
          return c;
        }
        if (layout === 'list' && (e.imagePosition === 'right' || (e.imagePosition === 'alternate' && index % 2))) c.classList.add('rss-flip');
        if (layout === 'split' && e.imagePosition === 'right') c.classList.add('rss-flip');
        const im = image(item);
        if (im) c.appendChild(im);
        c.appendChild(textBlock(item, { lines: layout === 'single' ? 4 : layout === 'split' ? 8 : 2, big: ONE.includes(layout), full: layout === 'split' }));
        if (ONE.includes(layout)) { const q = qr(item); if (q) c.appendChild(q); }
        return c;
      };
      const featured = (items) => {
        const [lead, ...rest] = items;
        const big = el('div', 'rss-item rss-lead');
        const im = image(lead);
        if (im) big.appendChild(im);
        big.appendChild(textBlock(lead, { lines: 3, big: true }));
        const q = qr(lead);
        if (q) big.appendChild(q);
        const side = el('div', 'rss-side');
        rest.forEach((item) => {
          const c = el('div', 'rss-item');
          const ti = image(item, 'rss-thumb');
          if (ti) c.appendChild(ti);
          c.appendChild(textBlock(item, { lines: 0 }));
          side.appendChild(c);
        });
        return rest.length ? [big, side] : [big];
      };
      let finish;
      const done = ctx.editor ? null : new Promise((resolve) => { finish = resolve; });
      let stopped = false;
      const load = async () => {
        try {
          const data = await feedItems(e.feedId);
          const max = Number(e.maxItems);
          return (data.items || []).slice(0, max > 0 ? max : undefined).map((i) => ({ ...i, feedTitle: data.title }));
        } catch { return []; }
      };
      const FX = {
        fade: [{ opacity: 0 }, { opacity: 1 }],
        slide: [{ opacity: 0, transform: 'translateX(6%)' }, { opacity: 1, transform: 'none' }],
        up: [{ opacity: 0, transform: 'translateY(8%)' }, { opacity: 1, transform: 'none' }],
        zoom: [{ opacity: 0, transform: 'scale(1.06)' }, { opacity: 1, transform: 'none' }],
      };
      let bar = null;
      if (e.showProgress && layout !== 'scroll') { bar = el('div', 'rss-progress'); b.appendChild(bar); }
      const showPage = (items, page, animate) => {
        const slice = items.slice(page * perPage, page * perPage + perPage);
        wrap.replaceChildren(...(layout === 'featured' ? featured(slice) : slice.map((item, i) => card(item, page * perPage + i))));
        const fx = FX[e.transition || 'fade'];
        if (!ctx.editor && animate && fx) {
          [...wrap.children].forEach((c, i) => c.animate(fx, { duration: 700, delay: Math.min(i, 8) * 90, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' }));
        }
        if (!ctx.editor && e.kenBurns) wrap.querySelectorAll('.rss-img img').forEach((im) => im.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)' }], { duration: seconds * 1000 + 800, easing: 'linear', fill: 'forwards' }));
        if (bar) bar.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: seconds * 1000, easing: 'linear', fill: 'forwards' });
      };
      // The scroll layout: all items in one column, moving up at e.speed pixels a second.
      let crawl = null;
      ctx.onHide.push(() => { if (crawl) crawl.cancel(); });
      const scroll = async (items) => {
        const col = el('div', 'rss-col');
        items.forEach((item, i) => col.appendChild(card(item, i)));
        wrap.replaceChildren(col);
        if (ctx.editor) return;
        await new Promise(requestAnimationFrame);
        const from = wrap.clientHeight;
        const to = -col.scrollHeight;
        crawl = col.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }], { duration: Math.max(2000, ((from - to) / (Number(e.speed) || 60)) * 1000), easing: 'linear' });
        await crawl.finished.catch(() => {});
      };
      if (ctx.editor) {
        load().then((items) => {
          if (!items.length) { wrap.replaceChildren(el('div', 'placeholder', 'No items in this feed yet')); return; }
          if (layout === 'scroll') { scroll(items); b.appendChild(badge(`${items.length} items · scrolls up`)); return; }
          showPage(items, 0, false);
          const pages = Math.ceil(items.length / perPage);
          if (pages > 1) b.appendChild(badge(`${social ? 'Social' : 'RSS'} · ${items.length} ${social ? 'posts' : 'items'} · ${pages} pages`));
        });
        return { node: b, done: null };
      }
      if (ctx.signal) ctx.signal.addEventListener('abort', () => finish(), { once: true });
      ctx.onHide.push(() => { stopped = true; finish(); });
      ctx.onShow.push(async () => {
        let first = true;
        while (!stopped) {
          const items = await load(); // re-read every round so new items show up
          if (!items.length) { wrap.replaceChildren(); await sleep(5000, ctx.signal); continue; }
          if (layout === 'scroll') { await scroll(items); finish(); continue; }
          const pages = Math.ceil(items.length / perPage);
          for (let page = 0; page < pages && !stopped; page++) {
            showPage(items, page, !first || page > 0);
            first = false;
            await sleep(seconds * 1000, ctx.signal);
          }
          finish();
        }
      });
      // The first page is drawn right away so the scene does not start empty.
      if (layout !== 'scroll') load().then((items) => { if (!wrap.children.length && items.length) showPage(items, 0, false); });
      return { node: b, done };
    },

    // Instagram or Facebook posts: the RSS element with the caption instead of a title.
    social(e, ctx) { return renderers.rss(e, ctx); },

    // IP camera: a live MJPEG picture from the server, which reconnects by itself.
    camera(e, ctx) {
      const b = box(e);
      b.style.background = '#000';
      if (!e.src) {
        if (ctx.editor) b.appendChild(el('div', 'placeholder', 'Choose a camera'));
        return { node: b };
      }
      const img = el('img', `fill fit-${e.fit || 'cover'}`);
      img.alt = '';
      b.appendChild(img);
      if (ctx.editor) {
        // The editor shows one picture rather than keeping a live connection per redraw.
        const wait = el('div', 'placeholder', ctx.thumb ? '' : `Connecting to ${e.cameraName || 'the camera'}…`);
        b.prepend(wait);
        img.onload = () => wait.remove();
        img.onerror = () => { img.remove(); wait.textContent = `${e.cameraName || 'Camera'}: no picture`; };
        img.src = `${e.snapshot}?t=${Date.now()}`;
        if (!ctx.thumb) b.appendChild(badge(`Live camera · ${e.cameraName || ''}`));
        return { node: b };
      }
      let on = false;
      let retry;
      const connect = () => { if (on) img.src = `${e.src}?t=${Date.now()}`; };
      img.onerror = () => { clearTimeout(retry); retry = setTimeout(connect, 3000); };
      ctx.onShow.push(() => { on = true; connect(); });
      ctx.onHide.push(() => { on = false; clearTimeout(retry); img.removeAttribute('src'); });
      if (ctx.signal) ctx.signal.addEventListener('abort', () => { on = false; clearTimeout(retry); img.removeAttribute('src'); }, { once: true });
      return { node: b };
    },

    // A QR code for a link or text; in an RSS scene {{link}} gives a code per feed item.
    qr(e, ctx) {
      const b = box(e);
      const text = fill(e.text, ctx).trim();
      const bg = e.background || '#ffffff';
      Object.assign(b.style, { background: bg, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: `${Number(e.padding ?? 16)}px` });
      if (!text) { if (ctx.editor) b.appendChild(el('div', 'placeholder', 'Enter a link for the QR code')); return { node: b }; }
      const img = el('img', 'qr-img');
      img.alt = '';
      img.src = `${base}/api/player/qr?${new URLSearchParams({ text, fg: e.color || '#000000', bg, margin: String(Number(e.margin ?? 1)) })}`;
      b.appendChild(img);
      if (e.caption) {
        const c = el('div', 'qr-caption', fill(e.caption, ctx));
        Object.assign(c.style, { color: e.captionColor || e.color || '#000000', fontSize: `${Number(e.fontSize) || 32}px`, fontWeight: String(e.fontWeight || 700), fontFamily: e.fontFamily || '' });
        b.appendChild(c);
      }
      return { node: b };
    },

    // Counts down to a date and time, or to a time every day, then shows a closing text.
    countdown(e, ctx) {
      const b = box(e);
      const w = words(ctx);
      const wrap = el('div', `countdown cd-${e.style || 'blocks'}`);
      Object.assign(wrap.style, { color: e.color || '#ffffff', fontSize: `${Number(e.fontSize) || 72}px`, fontFamily: e.fontFamily || '', fontWeight: String(e.fontWeight || 700) });
      wrap.style.setProperty('--cd-accent', e.accent || 'rgba(255,255,255,0.12)');
      b.appendChild(wrap);
      const label = e.label ? el('div', 'cd-label', e.label) : null;
      const body = el('div', 'cd-body');
      wrap.append(...[label, body].filter(Boolean));
      const units = [['days', 86400], ['hours', 3600], ['minutes', 60], ['seconds', 1]].filter(([u]) => e[`show_${u}`] !== false);
      const target = () => {
        if (e.mode === 'daily') {
          const now = new Date();
          const today = dayKey(ctx, now);
          let t = zonedDate(`${today}T${e.time || '09:00'}`, ctx.timezone);
          if (t && t <= now) t = zonedDate(`${dayKey(ctx, new Date(now.getTime() + 86400000))}T${e.time || '09:00'}`, ctx.timezone);
          return t;
        }
        return zonedDate(e.target, ctx.timezone);
      };
      const tick = () => {
        const t = target();
        if (!t) { body.replaceChildren(el('div', 'cd-done', ctx.editor ? 'Set the date and time' : '')); return; }
        let left = Math.max(0, Math.floor((t - Date.now()) / 1000));
        if (left === 0 && e.mode !== 'daily') {
          if (label && e.hideLabelWhenDone) label.style.display = 'none';
          body.replaceChildren(el('div', 'cd-done', e.doneText || ''));
          return;
        }
        if (label) label.style.display = '';
        const parts = units.map(([u, secs], i) => {
          const v = Math.floor(left / secs);
          left -= v * secs;
          return [u, v];
        });
        if (e.style === 'text') {
          const [first, ...rest] = parts;
          const big = first && first[0] === 'days' ? `${first[1]} ${w.days[first[1] === 1 ? 0 : 1]} ` : '';
          const clock = (big ? rest : parts).map(([, v]) => String(v).padStart(2, '0')).join(':');
          body.replaceChildren(el('div', 'cd-text', `${big}${clock}`));
          return;
        }
        body.replaceChildren(...parts.map(([u, v]) => {
          const cell = el('div', 'cd-cell');
          cell.append(el('div', 'cd-num', u === 'days' ? String(v) : String(v).padStart(2, '0')), el('div', 'cd-unit', w[u][v === 1 ? 0 : 1]));
          return cell;
        }));
      };
      tick();
      const iv = setInterval(tick, 1000);
      ctx.onHide.push(() => clearInterval(iv));
      if (ctx.signal) ctx.signal.addEventListener('abort', () => clearInterval(iv), { once: true });
      return { node: b };
    },

    // Upcoming appointments from an iCal or Outlook calendar feed: a list by day, or now and next (room sign).
    agenda(e, ctx) {
      const b = box(e);
      const w = words(ctx);
      const wrap = el('div', `agenda agenda-${e.layout || 'list'}`);
      Object.assign(wrap.style, { color: e.color || '#ffffff', fontFamily: e.fontFamily || '' });
      wrap.style.setProperty('--ag-size', `${Number(e.fontSize) || 36}px`);
      wrap.style.setProperty('--ag-accent', e.accent || '#4f8cff');
      wrap.style.setProperty('--ag-card', e.cardBackground || 'rgba(0,0,0,0.35)');
      b.appendChild(wrap);
      if (!e.feedId) { if (ctx.editor) wrap.appendChild(el('div', 'placeholder', 'Choose a calendar')); return { node: b }; }
      const time = (d) => fmtDate(ctx, d, { hour: '2-digit', minute: '2-digit' });
      const when = (i) => {
        if (i.allDay) return w.allDay;
        const s = new Date(i.date);
        const end = i.end && new Date(i.end);
        return end && dayKey(ctx, end) === dayKey(ctx, s) ? `${time(s)} – ${time(end)}` : time(s);
      };
      const dayOf = (i) => (i.allDay ? i.date : dayKey(ctx, new Date(i.date)));
      const dayTitle = (key) => {
        const today = dayKey(ctx, new Date());
        const diff = Math.round((Date.parse(`${key}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
        if (diff >= 0 && diff <= 1) {
          try { const r = new Intl.RelativeTimeFormat(ctx.locale || 'en-GB', { numeric: 'auto' }).format(diff, 'day'); return r.charAt(0).toUpperCase() + r.slice(1); } catch { /* fall through */ }
        }
        return fmtDate({ ...ctx, timezone: 'UTC' }, new Date(`${key}T12:00:00Z`), { weekday: 'long', day: 'numeric', month: 'long' });
      };
      const row = (i, big) => {
        const r = el('div', big ? 'ag-now' : 'ag-item');
        r.appendChild(el('div', 'ag-time', when(i)));
        const t = el('div', 'ag-text');
        t.appendChild(el('div', 'ag-title', i.title));
        if (e.showLocation !== false && i.location) t.appendChild(el('div', 'ag-loc', i.location));
        if (e.showDescription && i.description) t.appendChild(el('div', 'ag-desc', i.description));
        r.appendChild(t);
        return r;
      };
      const draw = (items) => {
        const now = Date.now();
        const nodes = [];
        if (e.title) nodes.push(el('div', 'ag-head', e.title));
        if ((e.layout || 'list') === 'now-next') {
          const start = (i) => (i.allDay ? zonedDate(`${i.date}T00:00`, ctx.timezone) : new Date(i.date)).getTime();
          const current = items.find((i) => !i.allDay && start(i) <= now && (!i.end || Date.parse(i.end) > now));
          const later = items.filter((i) => !i.allDay && start(i) > now).slice(0, Math.max(1, Number(e.maxItems) || 3));
          const status = el('div', `ag-status ${current ? 'busy' : 'free'}`);
          status.appendChild(el('div', 'ag-label', current ? w.now : w.free));
          if (current) status.appendChild(row(current, true));
          else if (later[0]) status.appendChild(el('div', 'ag-loc', `${w.until} ${time(new Date(later[0].date))}`));
          nodes.push(status);
          if (later.length) {
            nodes.push(el('div', 'ag-label', w.next));
            later.forEach((i) => nodes.push(row(i)));
          }
        } else {
          const list = items.slice(0, Math.max(1, Number(e.maxItems) || 8));
          if (!list.length) nodes.push(el('div', 'ag-empty', w.noEvents));
          let lastDay = null;
          for (const i of list) {
            const d = dayOf(i);
            if (e.groupByDay !== false && d !== lastDay) { nodes.push(el('div', 'ag-day', dayTitle(d < dayKey(ctx, new Date()) ? dayKey(ctx, new Date()) : d))); lastDay = d; }
            nodes.push(row(i));
          }
        }
        wrap.replaceChildren(...nodes);
        // Appointments that do not fit are left off rather than cut in half, and so is a day heading without any.
        requestAnimationFrame(() => {
          const bottom = wrap.getBoundingClientRect().bottom + 1;
          while (wrap.children.length > 1 && wrap.lastElementChild.getBoundingClientRect().bottom > bottom) wrap.lastElementChild.remove();
          while (wrap.children.length > 1 && /ag-day|ag-label/.test(wrap.lastElementChild.className)) wrap.lastElementChild.remove();
        });
      };
      const load = () => feedItems(e.feedId).then((d) => draw(d.items || [])).catch(() => { if (ctx.editor) wrap.replaceChildren(el('div', 'placeholder', 'Calendar unavailable')); });
      load();
      if (!ctx.editor) {
        const iv = setInterval(load, 60000);
        ctx.onHide.push(() => clearInterval(iv));
        if (ctx.signal) ctx.signal.addEventListener('abort', () => clearInterval(iv), { once: true });
      }
      return { node: b };
    },

    // Live departure board for a bus, tram or metro stop or a train station.
    departures(e, ctx) {
      const b = box(e);
      const w = words(ctx);
      const wrap = el('div', e.showPlatform === false ? 'board no-plat' : 'board');
      Object.assign(wrap.style, { color: e.color || '#ffffff', fontFamily: e.fontFamily || '' });
      wrap.style.setProperty('--bd-size', `${Number(e.fontSize) || 36}px`);
      wrap.style.setProperty('--bd-head', e.headBackground || '#1f3c88');
      wrap.style.setProperty('--bd-stripe', e.stripe || 'rgba(255,255,255,0.06)');
      wrap.style.setProperty('--bd-late', e.lateColor || '#ff6b6b');
      b.appendChild(wrap);
      if (!e.stopId) { if (ctx.editor) wrap.appendChild(el('div', 'placeholder', 'Choose a stop or station')); return { node: b }; }
      const mode = e.timeFormat || 'relative';
      let data = null;
      const draw = () => {
        const nodes = [];
        if (e.showTitle !== false) {
          const head = el('div', 'bd-title');
          head.append(el('span', '', e.title || (data && data.stop) || e.stopName || ''), el('span', 'bd-clock', fmtDate(ctx, new Date(), { hour: '2-digit', minute: '2-digit' })));
          nodes.push(head);
        }
        const cols = el('div', 'bd-row bd-cols');
        cols.append(el('div', 'bd-time', w.departure), el('div', 'bd-line', w.line), el('div', 'bd-dest', w.destination), e.showPlatform !== false ? el('div', 'bd-plat', w.platform) : null);
        if (e.showHeader !== false) nodes.push(cols);
        const rows = (data && data.departures) || [];
        if (data && !rows.length) nodes.push(el('div', 'bd-empty', w.noDepartures));
        for (const d of rows.slice(0, Math.max(1, Number(e.maxRows) || 8))) {
          const r = el('div', `bd-row${d.cancelled ? ' cancelled' : ''}`);
          const t = el('div', 'bd-time');
          const at = new Date(d.time);
          const mins = Math.round((at - Date.now()) / 60000);
          const clock = fmtDate(ctx, new Date(d.planned || d.time), { hour: '2-digit', minute: '2-digit' });
          if (mode === 'relative' && mins < 60) t.textContent = mins <= 0 ? w.due : `${mins} ${w.min}`;
          else t.textContent = clock;
          if (mode !== 'relative' && d.delay > 0 && !d.cancelled) t.appendChild(el('span', 'bd-delay', ` +${d.delay}`));
          const line = el('div', 'bd-line');
          const badge = el('span', `bd-badge bd-${d.mode}`, d.line || '');
          if (d.color) Object.assign(badge.style, { background: d.color, color: d.textColor || '#ffffff' });
          line.appendChild(badge);
          const dest = el('div', 'bd-dest', d.destination);
          if (d.cancelled) dest.appendChild(el('span', 'bd-note', w.cancelled));
          r.append(t, line, dest);
          if (e.showPlatform !== false) r.appendChild(el('div', `bd-plat${d.platformChanged ? ' changed' : ''}`, d.platform || ''));
          nodes.push(r);
        }
        wrap.replaceChildren(...nodes);
      };
      const load = async () => {
        try {
          data = await getJSON(`/api/player/departures?${new URLSearchParams({ stop: e.stopId, n: String(Math.max(1, Number(e.maxRows) || 8)), modes: (e.modes || []).join(',') })}`);
        } catch { if (!data) data = { departures: [], stop: e.stopName }; }
        draw();
      };
      load();
      if (ctx.thumb) return { node: b };
      const iv = setInterval(load, 30000);
      const redraw = setInterval(() => data && draw(), 10000);
      const stop = () => { clearInterval(iv); clearInterval(redraw); };
      ctx.onHide.push(stop);
      if (ctx.signal) ctx.signal.addEventListener('abort', stop, { once: true });
      return { node: b };
    },

    // A live stream: YouTube, Twitch, HLS (.m3u8) or a direct video address. Reconnects by itself.
    livestream(e, ctx) {
      const b = box(e);
      b.style.background = '#000';
      const src = streamSource(e.url);
      if (!src) { if (ctx.editor) b.appendChild(el('div', 'placeholder', 'Enter the address of the live stream')); return { node: b }; }
      const label = { youtube: 'YouTube', twitch: 'Twitch', hls: 'HLS', video: 'Video' }[src.kind];
      if (ctx.editor) {
        if (src.kind === 'youtube' && src.id) {
          const img = el('img', 'fill fit-cover');
          img.src = `https://img.youtube.com/vi/${src.id}/hqdefault.jpg`;
          img.onerror = () => img.remove();
          b.appendChild(img);
        } else b.appendChild(el('div', 'placeholder', `${label} live stream`));
        if (!ctx.thumb) b.appendChild(badge(`Live stream · ${label}`));
        return { node: b };
      }
      const muted = !e.audio;
      if (src.kind === 'youtube' || src.kind === 'twitch') {
        const f = el('iframe', 'fill');
        f.allow = 'autoplay; encrypted-media';
        f.setAttribute('scrolling', 'no');
        const yt = new URLSearchParams({ autoplay: '1', mute: muted ? '1' : '0', controls: '0', rel: '0', playsinline: '1', modestbranding: '1', iv_load_policy: '3' });
        if (src.id) { yt.set('loop', '1'); yt.set('playlist', src.id); }
        if (src.channel && src.kind === 'youtube') yt.set('channel', src.channel);
        const url = src.kind === 'twitch'
          ? `https://player.twitch.tv/?${new URLSearchParams({ channel: src.channel, parent: location.hostname || 'localhost', muted: String(muted), autoplay: 'true' })}`
          : `https://www.youtube-nocookie.com/embed/${src.id || 'live_stream'}?${yt}`;
        ctx.onShow.push(() => { f.src = url; });
        ctx.onHide.push(() => f.removeAttribute('src'));
        b.appendChild(f);
        return { node: b };
      }
      const v = el('video', `fill fit-${e.fit || 'contain'}`);
      Object.assign(v, { playsInline: true, muted, autoplay: true });
      b.appendChild(v);
      let on = false;
      let hls = null;
      let retry = null;
      let mediaRecovered = false;
      let watchdog = null;
      const reconnect = () => { clearTimeout(retry); retry = on ? setTimeout(() => { retry = null; start(); }, 5000) : null; };
      const play = () => playVideo(v);
      async function start() {
        if (!on) return;
        if (hls) { hls.destroy(); hls = null; }
        mediaRecovered = false;
        if (src.kind === 'hls' && !v.canPlayType('application/vnd.apple.mpegurl')) {
          try { await loadScript(`${base}/player/vendor/hls.min.js`); } catch { reconnect(); return; }
          if (!on) return;
          hls = new window.Hls({ liveDurationInfinity: true, lowLatencyMode: false });
          hls.on(window.Hls.Events.ERROR, (ev, err) => {
            if (!err.fatal) return;
            // A fatal decoder error can usually be recovered in place, once, before a full reconnect.
            if (err.type === window.Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovered) { mediaRecovered = true; hls.recoverMediaError(); } else reconnect();
          });
          hls.on(window.Hls.Events.MANIFEST_PARSED, play);
          hls.loadSource(src.url);
          hls.attachMedia(v);
        } else {
          v.src = src.url;
          play();
        }
      }
      // A stream that stops moving without an error (a frozen picture) is reconnected too.
      const watch = () => {
        const M = window.BeeldkrantMedia;
        let wd = M.newWatchdog();
        clearInterval(watchdog);
        watchdog = setInterval(() => {
          const r = M.watchdogStep(wd, { time: v.currentTime, paused: v.paused, ended: false, wanted: on && !retry }, { reloadAfterMs: 15000, maxAttempts: Infinity });
          wd = r.state;
          if (r.action === 'play') play();
          else if (r.action === 'reload') { wd = M.newWatchdog(); start(); }
        }, M.DEFAULTS.tickMs);
      };
      v.addEventListener('error', () => { if (on && v.getAttribute('src')) reconnect(); });
      v.addEventListener('ended', reconnect);
      const stop = () => { on = false; clearTimeout(retry); retry = null; clearInterval(watchdog); if (hls) { hls.destroy(); hls = null; } releaseVideo(v); };
      ctx.onShow.push(() => { on = true; start(); watch(); });
      ctx.onHide.push(stop);
      if (ctx.signal) ctx.signal.addEventListener('abort', stop, { once: true });
      return { node: b };
    },

    webpage(e, ctx) {
      const b = box(e);
      if (!e.url) { if (ctx.editor) b.appendChild(el('div', 'placeholder', 'No URL set')); return { node: b }; }
      if (ctx.thumb) { b.appendChild(el('div', 'placeholder', 'Web page')); return { node: b }; }
      // Only real web pages: a javascript: address would run inside the admin panel, which shows this
      // renderer in its editor and previews.
      let url = null;
      try { url = new URL(e.url, location.href); } catch { /* invalid */ }
      if (!url || !/^https?:$/.test(url.protocol)) { b.appendChild(el('div', 'placeholder', 'Only http(s) web pages can be shown')); return { node: b }; }
      const f = el('iframe', 'fill');
      f.src = url.href;
      f.setAttribute('scrolling', 'no');
      const z = (Number(e.zoom) || 100) / 100;
      if (z !== 1) Object.assign(f.style, { width: `${100 / z}%`, height: `${100 / z}%`, transform: `scale(${z})`, transformOrigin: '0 0' });
      if (ctx.editor) f.style.pointerEvents = 'none';
      b.appendChild(f);
      return { node: b };
    },

    clock(e, ctx) {
      const b = box(e);
      const t = el('div', 'clock');
      Object.assign(t.style, { color: e.color || '#ffffff', fontSize: `${Number(e.fontSize) || 64}px`, textAlign: e.align || 'center', fontFamily: e.fontFamily || '', fontWeight: String(e.fontWeight || 700) });
      b.appendChild(t);
      const mode = e.mode || 'time';
      const tick = () => {
        const now = new Date();
        const parts = [];
        if (mode !== 'date') parts.push(fmtDate(ctx, now, { hour: '2-digit', minute: '2-digit', second: e.showSeconds ? '2-digit' : undefined, hour12: !!e.hour12 }));
        if (mode !== 'time') parts.push(fmtDate(ctx, now, { weekday: 'long', day: 'numeric', month: 'long', year: e.showYear ? 'numeric' : undefined }));
        t.textContent = parts.join(mode === 'both' ? '\n' : '');
      };
      tick();
      const iv = setInterval(tick, 1000);
      ctx.onHide.push(() => clearInterval(iv));
      return { node: b };
    },

    weather(e, ctx) {
      const b = box(e);
      const w = el('div', 'weather');
      Object.assign(w.style, { color: e.color || '#ffffff', fontSize: `${Number(e.fontSize) || 48}px`, fontFamily: e.fontFamily || '' });
      b.appendChild(w);
      getJSON(`/api/player/weather?lat=${encodeURIComponent(e.lat || 52.37)}&lon=${encodeURIComponent(e.lon || 4.9)}`).then((data) => {
        const [, icon, label] = wmo(data.current.weather_code);
        const head = el('div', 'w-now');
        head.append(el('span', 'w-icon', icon), el('span', 'w-temp', `${Math.round(data.current.temperature_2m)}°`));
        if (e.label) w.appendChild(el('div', 'w-place', e.label));
        w.append(head, el('div', 'w-desc', label));
        if (e.forecast !== false && data.daily) {
          const days = el('div', 'w-days');
          for (let d = 1; d < Math.min(4, data.daily.time.length); d++) {
            const day = el('div', 'w-day');
            day.append(
              el('div', '', fmtDate(ctx, new Date(`${data.daily.time[d]}T12:00:00`), { weekday: 'short' })),
              el('div', '', wmo(data.daily.weather_code[d])[1]),
              el('div', '', `${Math.round(data.daily.temperature_2m_max[d])}° / ${Math.round(data.daily.temperature_2m_min[d])}°`),
            );
            days.appendChild(day);
          }
          w.appendChild(days);
        }
      }).catch(() => { w.textContent = 'Weather unavailable'; });
      return { node: b };
    },

    ticker(e, ctx) {
      const b = box(e);
      const wrap = el('div', 'ticker');
      Object.assign(wrap.style, { background: e.background || '#c8102e', color: e.color || '#ffffff', fontSize: `${Number(e.fontSize) || 40}px`, fontFamily: e.fontFamily || '', fontWeight: String(e.fontWeight || 600) });
      if (e.label) {
        const label = el('div', 'tk-label', e.label);
        Object.assign(label.style, { background: e.labelBackground || '#000000', color: e.labelColor || '#ffffff' });
        wrap.appendChild(label);
      }
      const track = el('div', 'tk-track');
      wrap.appendChild(track);
      b.appendChild(wrap);
      let stopped = false;
      ctx.onHide.push(() => { stopped = true; });
      const lines = async () => {
        if (e.source === 'feed' && e.feedId) {
          try {
            const data = await feedItems(e.feedId);
            // Optionally with the time or age of each headline, its source and the first sentence of its text.
            const list = (data.items || []).slice(0, Number(e.maxItems) || undefined).filter((i) => i.title).map((i) => {
              const d = i.date ? new Date(i.date) : null;
              const stamp = d && !Number.isNaN(d.getTime()) ? (e.tickerDate === 'time' ? fmtDate(ctx, d, { timeStyle: 'short' }) : e.tickerDate === 'relative' ? ago(ctx, d) : '') : '';
              const lead = e.tickerText && i.description ? (i.description.split(/(?<=[.!?])\s/)[0] || '').slice(0, 220) : '';
              return { stamp, source: e.tickerSource ? i.source || data.title || '' : '', text: lead ? `${i.title}: ${lead}` : i.title };
            });
            if (list.length) return list;
          } catch { /* fall back to static text */ }
        }
        return String(e.text || '').split('\n').map((s) => s.trim()).filter(Boolean).map((text) => ({ text }));
      };
      const loop = async () => {
        while (!stopped && b.isConnected !== false) {
          const list = await lines();
          track.innerHTML = '';
          const run = el('div', 'tk-run');
          list.forEach((line, i) => {
            if (i) run.appendChild(el('span', 'tk-sep', e.separator || '•'));
            if (line.stamp) run.appendChild(el('span', 'tk-time', line.stamp));
            if (line.source) run.appendChild(el('span', 'tk-src', line.source));
            run.appendChild(el('span', '', line.text));
          });
          track.appendChild(run);
          await new Promise(requestAnimationFrame);
          const from = track.clientWidth || Number(e.w) || 1000;
          const to = -run.scrollWidth;
          const speed = Number(e.speed) || 150;
          const anim = run.animate([{ transform: `translate(${from}px,-50%)` }, { transform: `translate(${to}px,-50%)` }], { duration: Math.max(1000, ((from - to) / speed) * 1000), easing: 'linear' });
          await anim.finished.catch(() => {});
          if (!list.length) await sleep(3000);
        }
      };
      ctx.onShow.push(loop);
      return { node: b };
    },
  };

  const WMO = [
    [[0], '☀️', 'Clear'], [[1, 2], '🌤️', 'Partly cloudy'], [[3], '☁️', 'Cloudy'], [[45, 48], '🌫️', 'Fog'],
    [[51, 53, 55, 56, 57], '🌦️', 'Drizzle'], [[61, 63, 65, 66, 67, 80, 81, 82], '🌧️', 'Rain'],
    [[71, 73, 75, 77, 85, 86], '🌨️', 'Snow'], [[95, 96, 99], '⛈️', 'Thunderstorm'],
  ];
  const wmo = (code) => WMO.find(([codes]) => codes.includes(code)) || [null, '🌡️', ''];

  function renderElement(e, ctx) {
    const r = renderers[e.type];
    if (!r) return { node: el('div') };
    const out = r(e, ctx);
    out.node.dataset.id = e.id || '';
    return out;
  }

  // Builds one slide (or the overlay layer). Returns { node, videoDone, ready(), show(), hide() }.
  // ready(timeoutMs, signal) resolves once every video on it has buffered enough to start (or the
  // time is up), so the player can wait for that before showing it instead of showing black.
  function renderSlide(slide, ctx0) {
    const ctx = { ...ctx0, onShow: [], onHide: [], media: [] };
    const node = el('div', 'slide');
    node.style.background = slide.background || ctx.playoutBackground || '#000000';
    if (slide.backgroundMedia) {
      const isVideo = slide.backgroundMedia.type === 'video';
      const bg = el(isVideo ? 'video' : 'img', 'fill fit-cover slide-bg');
      if (isVideo) {
        Object.assign(bg, { muted: true, loop: true, playsInline: true, preload: ctx.editor ? 'metadata' : 'auto', disableRemotePlayback: true });
        bg.src = slide.backgroundMedia.url;
        if (!ctx.editor) {
          // A background that cannot be played gives way to the background colour.
          const sup = superviseVideo(bg, { onGiveUp: () => { releaseVideo(bg); bg.remove(); } });
          ctx.media.push(bg);
          ctx.onShow.push(() => sup.play());
          ctx.onHide.push(() => { sup.stop(); releaseVideo(bg); });
        }
      } else bg.src = slide.backgroundMedia.url;
      node.appendChild(bg);
    }
    const videos = [];
    for (const e of [...(slide.elements || [])].sort((a, b) => (Number(a.z) || 0) - (Number(b.z) || 0))) {
      const r = renderElement(e, ctx);
      node.appendChild(r.node);
      if (r.done && !e.loop) videos.push(r.done);
    }
    return {
      node,
      videoDone: videos.length ? Promise.all(videos) : null,
      ready(timeoutMs = 4000, signal) { return Promise.all(ctx.media.map((v) => videoReady(v, timeoutMs, signal))); },
      show() { ctx.onShow.forEach((f) => f()); },
      hide() { ctx.onHide.forEach((f) => f()); },
    };
  }

  window.Beeldkrant = { base, renderSlide, renderElement, feedItems, getJSON, sleep, fill, zonedDate, streamSource };
})();
