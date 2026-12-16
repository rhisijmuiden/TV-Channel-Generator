'use strict';
// Reading RSS feeds: pictures, authors, categories and entities; filters, order and combined feeds.
// Run with `npm test`.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { startServer, freePort } = require('./helpers');

const TOKEN = 'r'.repeat(16) + 'rss-token-for-tests';
const HOUR = 3600 * 1000;
const ago = (h) => new Date(Date.now() - h * HOUR).toUTCString();

const news = () => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>City News</title><link>https://news.example/</link>
  <item><title>Old story</title><link>https://news.example/old</link><pubDate>${ago(72)}</pubDate><description>From three days ago</description></item>
  <item><title>Council &amp;amp; budget &#8211; &#x201C;final&#x201D; vote</title><link>https://news.example/budget</link><pubDate>${ago(5)}</pubDate>
    <dc:creator>Anna de Vries</dc:creator><category>Politics</category><category>Amsterdam</category>
    <description>The council votes on the budget. More follows.</description>
    <content:encoded><![CDATA[<p>The council votes on the budget.</p><p>The <b>whole</b> story.</p>]]></content:encoded>
    <media:content url="https://cdn.example/small.jpg" medium="image" width="320"/><media:content url="https://cdn.example/large.jpg" medium="image" width="1280"/>
  </item>
  <item><title>Football: Ajax wins</title><link>https://news.example/ajax</link><pubDate>${ago(1)}</pubDate>
    <category>Sport</category><description>Sponsored content about football</description>
    <content:encoded><![CDATA[<img data-src="/img/lazy.jpg" src="data:image/gif;base64,R0lGOD"/>]]></content:encoded></item>
  <item><title>Weather warning</title><link>https://news.example/weather</link><pubDate>${ago(2)}</pubDate>
    <description><![CDATA[<img srcset="//img.example/w-400.jpg 400w, //img.example/w-1600.jpg 1600w" src="//img.example/w-400.jpg"> Storm on the way]]></description></item>
  <item><title>Bad image &amp;amp;lt;3</title><link>https://news.example/bad</link><pubDate>${ago(3)}</pubDate>
    <enclosure url="javascript:alert(1)" type="image/jpeg"/><description>No picture here</description></item>
</channel></rss>`;

const other = () => `<?xml version="1.0"?><rss version="2.0"><channel><title>Region</title>
  <item><title>Weather warning</title><link>https://region.example/weather</link><pubDate>${ago(2.5)}</pubDate><description>Same story, other source</description></item>
  <item><title>Newest of all</title><link>https://region.example/new</link><pubDate>${ago(0.5)}</pubDate>
    <enclosure url="https://region.example/new.jpg"/><description>Fresh</description></item>
</channel></rss>`;

test('cleaning a text full of unclosed tags stays fast', () => {
  // The feeds module loads the store, so give it a data directory of its own.
  process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'beeldkrant-rss-'));
  const feeds = require('../server/feeds');
  for (const junk of ['<script', '<style', '<img', '<a']) {
    const started = Date.now();
    feeds.normalize({ title: 'x', content: junk.repeat(50000), description: junk.repeat(50000), link: 'https://a.example/' });
    assert.ok(Date.now() - started < 500, `${junk} took ${Date.now() - started} ms`);
  }
});

describe('RSS reading, filters and combined feeds', () => {
  let s;
  let mock;
  let mockUrl;
  const api = (path, opts = {}) => fetch(`${s.url}${path}`, { ...opts, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const create = async (feed) => { const res = await api('/api/feeds', { method: 'POST', body: JSON.stringify(feed) }); return { status: res.status, body: await res.json() }; };
  const items = async (id) => (await api(`/api/feeds/${id}/items?force=1`)).json();

  before(async () => {
    const port = await freePort();
    mockUrl = `http://127.0.0.1:${port}`;
    mock = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/rss+xml' });
      res.end(req.url === '/other.xml' ? other() : news());
    });
    await new Promise((r) => mock.listen(port, '127.0.0.1', r));
    s = await startServer({ BK_SERVICE_TOKEN: TOKEN, TZ: 'UTC' });
  });
  after(() => { s.stop(); mock.close(); });

  test('reads pictures, authors, categories, full text and decodes entities once', async () => {
    const { body } = await create({ kind: 'rss', name: 'News', url: `${mockUrl}/news.xml`, maxItems: 20 });
    const res = await items(body.id);
    assert.equal(res.error, null);
    const by = (t) => res.items.find((i) => i.title.startsWith(t));
    const budget = by('Council');
    assert.equal(budget.title, 'Council & budget – “final” vote', 'feeds that escape twice still show one &');
    assert.equal(budget.author, 'Anna de Vries');
    assert.deepEqual(budget.categories, ['Politics', 'Amsterdam']);
    assert.equal(budget.image, 'https://cdn.example/large.jpg', 'the widest media:content wins');
    assert.equal(budget.content, 'The council votes on the budget. The whole story.');
    assert.equal(by('Football').image, 'https://news.example/img/lazy.jpg', 'lazy images, made absolute');
    assert.equal(by('Weather').image, 'https://img.example/w-1600.jpg', 'the biggest picture of a srcset');
    assert.equal(by('Bad image').image, null, 'only http(s) pictures');
    assert.equal(by('Bad image').title, 'Bad image &lt;3', 'entities are decoded once, not twice');
    assert.equal(res.fetched, 5);
  });

  test('keywords, age and photo filters, and newest first', async () => {
    const { body } = await create({ kind: 'rss', name: 'Filtered', url: `${mockUrl}/news.xml`, exclude: 'sponsored', maxAgeHours: 24, sort: 'newest' });
    const res = await items(body.id);
    assert.deepEqual(res.items.map((i) => i.title.split(' ')[0]), ['Weather', 'Bad', 'Council']);
    assert.equal(res.total, 3);
    assert.equal(res.fetched, 5);
    const only = await create({ kind: 'rss', name: 'Amsterdam', url: `${mockUrl}/news.xml`, include: 'amsterdam, storm' });
    assert.deepEqual((await items(only.body.id)).items.map((i) => i.title.split(' ')[0]), ['Council', 'Weather']);
    const pics = await create({ kind: 'rss', name: 'Photos', url: `${mockUrl}/news.xml`, requireImage: true });
    assert.ok((await items(pics.body.id)).items.every((i) => i.image));
  });

  test('a combined feed merges feeds newest first, says where each item came from and skips doubles', async () => {
    const a = (await create({ kind: 'rss', name: 'News', url: `${mockUrl}/news.xml`, maxItems: 20 })).body;
    const b = (await create({ kind: 'rss', name: 'Region', url: `${mockUrl}/other.xml` })).body;
    const { status, body } = await create({ kind: 'combined', name: 'All news', feedIds: [a.id, b.id, 'missing'] });
    assert.equal(status, 200);
    assert.deepEqual(body.feedIds, [a.id, b.id]);
    const res = await items(body.id);
    assert.equal(res.error, null);
    assert.equal(res.items[0].title, 'Newest of all');
    assert.equal(res.items[0].source, 'Region');
    assert.equal(res.items.filter((i) => i.title === 'Weather warning').length, 1);
    const times = res.items.map((i) => Date.parse(i.date));
    assert.deepEqual(times, [...times].sort((x, y) => y - x));
  });

  test('a combined feed takes no calendars, other combined feeds or itself', async () => {
    const empty = await create({ kind: 'combined', name: 'Nothing', feedIds: [] });
    assert.equal(empty.status, 400);
    const a = (await create({ kind: 'rss', name: 'News', url: `${mockUrl}/news.xml` })).body;
    const c = (await create({ kind: 'combined', name: 'C', feedIds: [a.id] })).body;
    const nested = await create({ kind: 'combined', name: 'Nested', feedIds: [c.id] });
    assert.equal(nested.status, 400);
    const self = await api(`/api/feeds/${c.id}`, { method: 'PUT', body: JSON.stringify({ ...c, feedIds: [c.id, a.id] }) });
    assert.deepEqual((await self.json()).feedIds, [a.id]);
  });
});
