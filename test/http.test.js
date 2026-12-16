'use strict';
// HTTP behaviour that the Express 5 upgrade could change: requests without a body, malformed JSON,
// the base path redirect, media served with Range requests and unknown routes. Run with `npm test`.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');

const TOKEN = 'z'.repeat(16) + 'http-token-for-tests';
const auth = { Authorization: `Bearer ${TOKEN}` };

describe('HTTP behaviour', () => {
  let s;
  const api = (p, opts = {}) => fetch(`${s.url}${p}`, { ...opts, headers: { ...auth, ...(opts.headers || {}) } });
  before(async () => { s = await startServer({ BK_SERVICE_TOKEN: TOKEN }); });
  after(() => s && s.stop());

  test('a write without a body gets a validation error, not a crash', async () => {
    const res = await api('/api/folders', { method: 'POST' });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /name/i);
  });

  test('malformed JSON answers 400 with a JSON error', async () => {
    const res = await api('/api/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":' });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
  });

  test('a JSON body still works', async () => {
    const res = await api('/api/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Clips' }) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).name, 'Clips');
  });

  test('uploaded video is served with Range support', async () => {
    const form = new FormData();
    const bytes = new Uint8Array(4096).map((_, i) => i % 251);
    form.append('files', new Blob([bytes], { type: 'video/mp4' }), 'clip.mp4');
    const up = await api('/api/media', { method: 'POST', body: form });
    assert.equal(up.status, 200);
    const [media] = await up.json();
    assert.equal(media.type, 'video');
    const res = await api(`/media/${media.filename}`, { headers: { Range: 'bytes=100-199' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    const part = new Uint8Array(await res.arrayBuffer());
    assert.equal(part.length, 100);
    assert.equal(part[0], 100 % 251);
  });

  test('unknown media answers 404', async () => {
    const res = await api('/media/does-not-exist.mp4');
    assert.equal(res.status, 404);
  });
});

describe('base path', () => {
  let s;
  before(async () => { s = await startServer({ BK_SERVICE_TOKEN: TOKEN, BK_BASE_PATH: '/beeldkrant' }); });
  after(() => s && s.stop());

  test('the base path without a slash redirects and the panel answers below it', async () => {
    const res = await fetch(`${s.url}/beeldkrant`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/beeldkrant/');
    const panel = await fetch(`${s.url}/beeldkrant/admin/`);
    assert.equal(panel.status, 200);
    const health = await fetch(`${s.url}/healthz`);
    assert.equal(health.status, 200);
  });
});
