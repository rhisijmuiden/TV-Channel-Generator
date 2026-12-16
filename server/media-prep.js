'use strict';
// Makes uploaded MP4/MOV videos play smoothly in the renderer's Chromium, in the background after
// the upload has been answered:
//   - moov atom at the end of the file (common for phone and camera footage): remux with
//     -movflags +faststart (no re-encode), so playback starts without reading to the end first;
//   - a codec Chromium cannot decode in software (HEVC/H.265, 10-bit or 4:2:2 H.264, ProRes,
//     MPEG-4 part 2, PCM audio, ...): transcode to H.264 (8-bit 4:2:0) + AAC.
// The result is written to a new file and the media item points to it once it is complete; the
// original is removed a little later (scenes on air may still be reading it). On any failure the
// original is kept as it is. One job at a time, at low CPU priority, so the live encoder comes first.
// Turn off with BK_VIDEO_PREP=off.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
// The store is loaded on first use, so the pure helpers below can be tested without a data directory.
const store = { get: (...a) => require('./store').get(...a), list: (...a) => require('./store').list(...a), update: (...a) => require('./store').update(...a), get MEDIA_DIR() { return require('./store').MEDIA_DIR; } };

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const ORIGINAL_GRACE_MS = 10 * 60 * 1000;

// Codecs the renderer's Chromium decodes in an MP4/MOV container.
const OK_VIDEO = ['h264', 'vp9', 'av1'];
const OK_AUDIO = ['aac', 'mp3', 'opus', 'flac'];
const OK_PIX = ['yuv420p', 'yuvj420p'];

// Reads the header of the box at `offset` from buf (a Buffer holding at least 16 bytes from there,
// or fewer at the end of the file). Returns { type, size } or null when it is not a valid box.
// size 0 means "to the end of the file"; size 1 means a 64-bit size follows the type.
function parseBoxHeader(buf, fileSize, offset) {
  if (buf.length < 8) return null;
  let size = buf.readUInt32BE(0);
  const type = buf.toString('latin1', 4, 8);
  if (!/^[\x20-\x7e]{4}$/.test(type)) return null;
  if (size === 1) {
    if (buf.length < 16) return null;
    size = Number(buf.readBigUInt64BE(8));
    if (size < 16) return null;
  } else if (size === 0) size = fileSize - offset;
  else if (size < 8) return null;
  return { type, size };
}

// The types of the top-level boxes of an MP4/MOV file, in order (at most `max`).
function topLevelBoxes(file, max = 64) {
  const fd = fs.openSync(file, 'r');
  try {
    const fileSize = fs.fstatSync(fd).size;
    const types = [];
    let offset = 0;
    const buf = Buffer.alloc(16);
    while (offset < fileSize && types.length < max) {
      const n = fs.readSync(fd, buf, 0, 16, offset);
      const box = parseBoxHeader(buf.subarray(0, n), fileSize, offset);
      if (!box) break;
      types.push(box.type);
      offset += box.size;
    }
    return types;
  } finally {
    fs.closeSync(fd);
  }
}

// True when the movie header (moov) comes after the media data (mdat).
function moovAtEnd(types) {
  const moov = types.indexOf('moov');
  const mdat = types.indexOf('mdat');
  return moov > -1 && mdat > -1 && moov > mdat;
}

// What to do with a video, from ffprobe facts and its box order:
// { action: 'none' | 'faststart' | 'transcode', video: 'copy' | 'h264', audio: 'copy' | 'aac' | 'none', reason }.
function planVideoPrep({ format, video, audio, boxes }) {
  const none = (reason) => ({ action: 'none', reason });
  if (!/(^|,)(mov|mp4)(,|$)/.test(String(format || ''))) return none('not an MP4/MOV file');
  if (!video || !video.codec) return none('no video stream');
  const v = String(video.codec).toLowerCase();
  const pix = String(video.pixFmt || '').toLowerCase();
  const profile = String(video.profile || '').toLowerCase();
  const videoOk = OK_VIDEO.includes(v) && (v !== 'h264' || ((!pix || OK_PIX.includes(pix)) && !/high 10|4:2:2|4:4:4/.test(profile)));
  const a = audio && audio.codec ? String(audio.codec).toLowerCase() : null;
  const audioOk = !a || OK_AUDIO.includes(a);
  if (!videoOk || !audioOk) {
    return {
      action: 'transcode',
      video: videoOk ? 'copy' : 'h264',
      audio: !a ? 'none' : audioOk ? 'copy' : 'aac',
      reason: [videoOk ? null : `video ${v}${pix ? ` ${pix}` : ''}`, audioOk ? null : `audio ${a}`].filter(Boolean).join(', '),
    };
  }
  if (moovAtEnd(boxes || [])) return { action: 'faststart', video: 'copy', audio: a ? 'copy' : 'none', reason: 'moov atom at the end' };
  return none('ready to play');
}

// The ffmpeg arguments for a plan (input and output are file paths).
function ffmpegArgs(plan, input, output) {
  const args = ['-hide_banner', '-v', 'error', '-y', '-threads', '2', '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '0'];
  if (plan.video === 'h264') {
    // Even dimensions, 8-bit 4:2:0 High profile: what every Chromium decodes.
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'high',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-threads', '2');
  } else args.push('-c:v', 'copy');
  if (plan.audio === 'aac') args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
  else if (plan.audio === 'copy') args.push('-c:a', 'copy');
  else args.push('-an');
  args.push('-movflags', '+faststart', '-f', 'mp4', output);
  return args;
}

function run(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.message = `${err.message}\n${String(stderr || '').slice(-500)}`; reject(err); } else resolve(stdout);
    });
    try { os.setPriority(child.pid, 15); } catch { /* not allowed or already gone */ }
  });
}

async function probeStreams(file) {
  const out = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=format_name,duration:stream=codec_type,codec_name,pix_fmt,profile', '-of', 'json', file], 30000);
  const j = JSON.parse(out);
  const streams = j.streams || [];
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  return {
    format: j.format && j.format.format_name,
    duration: Number(j.format && j.format.duration) || 0,
    video: v ? { codec: v.codec_name, pixFmt: v.pix_fmt, profile: v.profile } : null,
    audio: a ? { codec: a.codec_name } : null,
  };
}

// The name of the prepared file: same stem, .mp4, marked so it never collides with an upload.
function preparedName(filename) {
  return `${filename.replace(/\.[^.]*$/, '')}.web.mp4`;
}

async function prepare(mediaId) {
  const m = store.get('media', mediaId);
  if (!m || m.type !== 'video' || m.external || !m.filename) return;
  const input = path.join(store.MEDIA_DIR, m.filename);
  const info = await probeStreams(input);
  const plan = planVideoPrep({ ...info, boxes: topLevelBoxes(input) });
  if (plan.action === 'none') return;
  const name = preparedName(m.filename);
  const output = path.join(store.MEDIA_DIR, name);
  const tmp = `${output}.part`;
  // Leave room: the new file can be as large as the original, and the media folder must not fill up.
  try {
    const fsStat = fs.statfsSync(store.MEDIA_DIR);
    if (fsStat.bavail * fsStat.bsize < fs.statSync(input).size * 2 + 1024 ** 3) { console.warn(`media: not enough free disk space to prepare ${m.filename}, keeping it as it is`); return; }
  } catch { /* statfs not available: go ahead */ }
  console.log(`media: ${plan.action} ${m.filename} (${plan.reason})`);
  try {
    // Remuxing is quick; a transcode gets ample time for the length of the video.
    // The duration comes from the file itself, so the time is capped at two hours.
    const timeout = plan.action === 'transcode' ? Math.min(2 * 3600000, Math.max(10 * 60000, info.duration * 1000 * 6)) : 5 * 60000;
    await run(FFMPEG, ffmpegArgs(plan, input, tmp), timeout);
    const check = await probeStreams(tmp);
    if (!check.video || !(check.duration > 0)) throw new Error('the result has no playable video');
    // The item may have been deleted or replaced meanwhile: only switch over if it is unchanged.
    const now = store.get('media', mediaId);
    if (!now || now.filename !== m.filename) throw new Error('the media item changed meanwhile');
    fs.renameSync(tmp, output);
    // The original is removed a little later (a player may still be showing it); replacedFile remembers
    // it so a restart in between does not leave it behind (see cleanupReplaced).
    store.update('media', mediaId, { filename: name, mime: 'video/mp4', size: fs.statSync(output).size, prepared: plan.action, replacedFile: m.filename });
    setTimeout(() => removeReplaced(mediaId), ORIGINAL_GRACE_MS).unref();
  } catch (err) {
    fs.rm(tmp, { force: true }, () => {});
    console.warn(`media: could not ${plan.action} ${m.filename}, keeping the original: ${err.message}`);
  }
}

function removeReplaced(mediaId) {
  const m = store.get('media', mediaId);
  if (!m || !m.replacedFile || m.replacedFile === m.filename || path.basename(m.replacedFile) !== m.replacedFile) return;
  fs.rm(path.join(store.MEDIA_DIR, m.replacedFile), { force: true }, () => {});
  store.update('media', mediaId, { replacedFile: null });
}

// Originals left behind by a restart within the grace period are removed at start.
function cleanupReplaced() {
  for (const m of store.list('media')) if (m.replacedFile) removeReplaced(m.id);
}

// Queues uploaded media items for preparation. Never throws; returns at once.
let chain = Promise.resolve();
function enqueue(mediaId) {
  if (/^(0|off|false|no)$/i.test(process.env.BK_VIDEO_PREP || '')) return;
  chain = chain.then(() => prepare(mediaId)).catch((err) => console.warn(`media: preparing ${mediaId} failed: ${err.message}`));
}

module.exports = { enqueue, prepare, cleanupReplaced, planVideoPrep, ffmpegArgs, parseBoxHeader, topLevelBoxes, moovAtEnd, preparedName };
