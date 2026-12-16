'use strict';
// Stable video playback: the player's watchdog rules (public/player/media.js) and the upload step
// that makes MP4/MOV files play in Chromium (server/media-prep.js). Run with `npm test`.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../public/player/media.js');
const prep = require('../server/media-prep.js');
const { startServer } = require('./helpers');

// Feeds samples to watchdogStep and returns the actions taken.
function runWatchdog(samples, opts) {
  let s = M.newWatchdog();
  return samples.map((x) => { const r = M.watchdogStep(s, { wanted: true, ended: false, paused: false, ...x }, opts); s = r.state; return r.action; });
}

describe('player watchdog', () => {
  test('a video that keeps moving is left alone', () => {
    const actions = runWatchdog(Array.from({ length: 60 }, (_, i) => ({ time: i })));
    assert.deepEqual([...new Set(actions)], ['none']);
  });

  test('a stuck video is nudged, then reloaded, then given up', () => {
    const actions = runWatchdog(Array.from({ length: 60 }, () => ({ time: 3 })));
    assert.equal(actions.indexOf('play'), 4); // after 5 s
    assert.equal(actions.indexOf('reload'), 11); // after 12 s
    assert.equal(actions.filter((a) => a === 'reload').length, 3);
    assert.equal(actions.indexOf('giveup'), 47); // the fourth time it is stuck
  });

  test('a paused video that should play gets play() at once', () => {
    assert.equal(runWatchdog([{ time: 0, paused: true }])[0], 'play');
  });

  test('an ended or unwanted video is not touched', () => {
    const actions = runWatchdog(Array.from({ length: 30 }, (_, i) => (i % 2 ? { time: 5, ended: true } : { time: 5, wanted: false })));
    assert.deepEqual([...new Set(actions)], ['none']);
  });

  test('steady playback forgives earlier stalls', () => {
    let s = { ...M.newWatchdog(), attempts: 2, lastTime: 0 };
    for (let i = 1; i <= 30; i++) s = M.watchdogStep(s, { time: i, wanted: true, ended: false, paused: false }).state;
    assert.equal(s.attempts, 0);
  });

  test('a live stream with unlimited attempts never gives up', () => {
    const actions = runWatchdog(Array.from({ length: 200 }, () => ({ time: 1 })), { maxAttempts: Infinity });
    assert.ok(!actions.includes('giveup'));
    assert.ok(actions.filter((a) => a === 'reload').length >= 10);
  });

  test('errors: aborts are ignored, network/decode errors retried, unsupported sources retried once', () => {
    assert.equal(M.errorAction(1, 0), 'none');
    assert.equal(M.errorAction(2, 0), 'reload');
    assert.equal(M.errorAction(3, 2), 'reload');
    assert.equal(M.errorAction(3, 3), 'giveup');
    assert.equal(M.errorAction(4, 0), 'reload');
    assert.equal(M.errorAction(4, 1), 'giveup');
  });

  test('retry back-off doubles up to 8 s', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 10].map(M.retryDelay), [1000, 2000, 4000, 8000, 8000, 8000]);
  });

  test('resume position after a reload', () => {
    assert.equal(M.resumeAt(12, 60, 2), 12);
    assert.equal(M.resumeAt(12, 60, 3), 12.5); // step over a broken part
    assert.equal(M.resumeAt(12, NaN, 2), 0); // unknown duration: from the start
    assert.equal(M.resumeAt(59.9, 60, 2), null); // at the end: finished
  });
});

describe('video preparation plan', () => {
  const mp4 = 'mov,mp4,m4a,3gp,3g2,mj2';
  const h264 = { codec: 'h264', pixFmt: 'yuv420p', profile: 'High' };

  test('a web-ready MP4 is left alone', () => {
    assert.equal(prep.planVideoPrep({ format: mp4, video: h264, audio: { codec: 'aac' }, boxes: ['ftyp', 'moov', 'mdat'] }).action, 'none');
  });

  test('moov at the end: remux with faststart, no re-encode', () => {
    const plan = prep.planVideoPrep({ format: mp4, video: h264, audio: { codec: 'aac' }, boxes: ['ftyp', 'free', 'mdat', 'moov'] });
    assert.equal(plan.action, 'faststart');
    const args = prep.ffmpegArgs(plan, 'in.mov', 'out.mp4');
    assert.deepEqual(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + 2), ['-c:v', 'copy']);
    assert.ok(args.includes('+faststart'));
    assert.equal(args[args.length - 1], 'out.mp4');
  });

  test('HEVC, 10-bit H.264 and ProRes are transcoded to H.264', () => {
    for (const video of [{ codec: 'hevc', pixFmt: 'yuv420p' }, { codec: 'h264', pixFmt: 'yuv420p10le', profile: 'High 10' }, { codec: 'prores', pixFmt: 'yuv422p10le' }]) {
      const plan = prep.planVideoPrep({ format: mp4, video, audio: { codec: 'aac' }, boxes: ['ftyp', 'moov', 'mdat'] });
      assert.equal(plan.action, 'transcode', video.codec);
      assert.equal(plan.video, 'h264');
      assert.equal(plan.audio, 'copy');
      const args = prep.ffmpegArgs(plan, 'in', 'out');
      assert.ok(args.includes('libx264') && args.includes('yuv420p'));
    }
  });

  test('unsupported audio alone is re-encoded, the video copied', () => {
    const plan = prep.planVideoPrep({ format: mp4, video: h264, audio: { codec: 'pcm_s16le' }, boxes: [] });
    assert.deepEqual([plan.action, plan.video, plan.audio], ['transcode', 'copy', 'aac']);
    assert.ok(prep.ffmpegArgs(plan, 'in', 'out').includes('aac'));
  });

  test('other containers and files without video are left alone', () => {
    assert.equal(prep.planVideoPrep({ format: 'matroska,webm', video: { codec: 'hevc' }, boxes: [] }).action, 'none');
    assert.equal(prep.planVideoPrep({ format: mp4, video: null, boxes: ['mdat', 'moov'] }).action, 'none');
  });

  test('box headers: 32-bit, 64-bit, to end of file, and garbage', () => {
    const box = (size, type) => { const b = Buffer.alloc(16); b.writeUInt32BE(size, 0); b.write(type, 4, 'latin1'); return b; };
    assert.deepEqual(prep.parseBoxHeader(box(32, 'ftyp'), 1000, 0), { type: 'ftyp', size: 32 });
    const big = box(1, 'mdat');
    big.writeBigUInt64BE(5000000000n, 8);
    assert.deepEqual(prep.parseBoxHeader(big, 6e9, 0), { type: 'mdat', size: 5000000000 });
    assert.deepEqual(prep.parseBoxHeader(box(0, 'mdat'), 1000, 200), { type: 'mdat', size: 800 });
    assert.equal(prep.parseBoxHeader(box(4, 'moov'), 1000, 0), null);
    assert.equal(prep.parseBoxHeader(Buffer.from([0, 0, 0, 16, 0, 1, 2, 3]), 1000, 0), null);
  });

  test('prepared files get a name an upload can never have', () => {
    assert.equal(prep.preparedName('lx1-abc.mov'), 'lx1-abc.web.mp4');
    assert.equal(prep.preparedName('lx1-abc.mp4'), 'lx1-abc.web.mp4');
  });
});

// End to end with ffmpeg, when it is installed.
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { stdio: 'pipe' }); return true; } catch { return false; } })();
const encoders = hasFfmpeg ? execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { stdio: 'pipe' }).toString() : '';

describe('video preparation after upload', { skip: !hasFfmpeg || !/libx264/.test(encoders) ? 'ffmpeg with libx264 not installed' : false }, () => {
  const TOKEN = 'v'.repeat(16) + 'video-token-for-tests';
  let s;
  let tmp;
  const api = (p, opts = {}) => fetch(`${s.url}${p}`, { ...opts, headers: { Authorization: `Bearer ${TOKEN}`, ...(opts.headers || {}) } });
  before(async () => {
    s = await startServer({ BK_SERVICE_TOKEN: TOKEN });
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beeldkrant-video-'));
  });
  after(() => { if (s) s.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

  const make = (name, codec) => {
    const file = path.join(tmp, name);
    // Without -movflags +faststart, ffmpeg writes the moov atom at the end.
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1', '-c:v', codec, '-pix_fmt', 'yuv420p', ...(codec === 'libx265' ? ['-x265-params', 'log-level=error'] : []), file]);
    return file;
  };
  async function upload(file) {
    const form = new FormData();
    form.append('files', new Blob([fs.readFileSync(file)], { type: 'video/mp4' }), path.basename(file));
    const res = await api('/api/media', { method: 'POST', body: form });
    assert.equal(res.status, 200);
    return (await res.json())[0];
  }
  async function waitPrepared(id) {
    for (let i = 0; i < 100; i++) {
      const m = (await (await api('/api/media')).json()).find((x) => x.id === id);
      if (m && m.prepared) return m;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('the video was not prepared in time');
  }
  const boxesOf = async (m) => {
    const file = path.join(tmp, `got-${m.id}.mp4`);
    fs.writeFileSync(file, Buffer.from(await (await api(`/media/${encodeURIComponent(m.filename)}`)).arrayBuffer()));
    return { types: prep.topLevelBoxes(file), file };
  };

  test('an MP4 with the moov atom at the end is remuxed with faststart', async () => {
    const src = make('late-moov.mp4', 'libx264');
    assert.ok(prep.moovAtEnd(prep.topLevelBoxes(src)), 'test file should have moov at the end');
    const up = await upload(src);
    const m = await waitPrepared(up.id);
    assert.equal(m.prepared, 'faststart');
    assert.match(m.filename, /\.web\.mp4$/);
    const { types } = await boxesOf(m);
    assert.ok(types.indexOf('moov') < types.indexOf('mdat'), types.join(','));
  });

  test('an HEVC video is transcoded to H.264', { skip: !/libx265/.test(encoders) ? 'libx265 not installed' : false }, async () => {
    const up = await upload(make('phone.mov', 'libx265'));
    const m = await waitPrepared(up.id);
    assert.equal(m.prepared, 'transcode');
    const { file } = await boxesOf(m);
    const codec = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file]).toString().trim();
    assert.equal(codec, 'h264');
  });

  test('a file ffmpeg cannot read is kept as it is', async () => {
    const bogus = path.join(tmp, 'bogus.mp4');
    fs.writeFileSync(bogus, Buffer.alloc(2048, 7));
    const up = await upload(bogus);
    await new Promise((r) => setTimeout(r, 1500));
    const m = (await (await api('/api/media')).json()).find((x) => x.id === up.id);
    assert.equal(m.filename, up.filename);
    assert.equal(m.prepared, undefined);
    assert.equal((await api(`/media/${encodeURIComponent(m.filename)}`)).status, 200);
  });
});
