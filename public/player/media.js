/* Playback supervision rules for <video> elements in the player: when to nudge a paused or stuck
 * video, when to reload it, and when to give up so a scene does not hang forever.
 * Pure functions without DOM access, so they run in the browser (window.BeeldkrantMedia) and in
 * Node for the tests (module.exports). render.js applies them to real video elements. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BeeldkrantMedia = api;
})(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const DEFAULTS = {
    tickMs: 1000, // how often the watchdog samples the video
    nudgeAfterMs: 5000, // no progress for this long: call play() again
    reloadAfterMs: 12000, // no progress for this long: reload the source
    maxAttempts: 3, // reloads (from stalls or errors) before giving up
    healthyAfterMs: 30000, // this much steady playback forgives earlier failures
  };

  function newWatchdog() {
    return { lastTime: null, stuckMs: 0, playingMs: 0, nudged: false, attempts: 0 };
  }

  // One watchdog tick. sample: { time, paused, ended, wanted } where wanted says the video should be
  // playing right now. Returns { state, action } with action one of
  // 'none' | 'play' (call play() again) | 'reload' (reload the source) | 'giveup'.
  function watchdogStep(prev, sample, opts) {
    const o = { ...DEFAULTS, ...opts };
    const s = { ...prev };
    if (!sample.wanted || sample.ended) {
      s.stuckMs = 0;
      s.nudged = false;
      s.lastTime = sample.time;
      return { state: s, action: 'none' };
    }
    if (s.lastTime !== null && sample.time !== s.lastTime && !sample.paused) {
      s.lastTime = sample.time;
      s.stuckMs = 0;
      s.nudged = false;
      s.playingMs += o.tickMs;
      if (s.playingMs >= o.healthyAfterMs) s.attempts = 0;
      return { state: s, action: 'none' };
    }
    s.lastTime = sample.time;
    s.stuckMs += o.tickMs;
    s.playingMs = 0;
    if (s.stuckMs >= o.reloadAfterMs) {
      s.stuckMs = 0;
      s.nudged = false;
      s.attempts += 1;
      return { state: s, action: s.attempts > o.maxAttempts ? 'giveup' : 'reload' };
    }
    // Paused while it should play (e.g. a rejected play()): try again right away, once per window.
    if (!s.nudged && (sample.paused || s.stuckMs >= o.nudgeAfterMs)) {
      s.nudged = true;
      return { state: s, action: 'play' };
    }
    return { state: s, action: 'none' };
  }

  // What to do after a MediaError (code 1 aborted, 2 network, 3 decode, 4 source not supported),
  // given how many reloads were already tried. 'none' | 'reload' | 'giveup'.
  function errorAction(code, attempts, opts) {
    const o = { ...DEFAULTS, ...opts };
    if (code === 1) return 'none'; // we changed or removed the source ourselves
    // Not supported (wrong codec, or a 404): one retry covers a server that was briefly away.
    const limit = code === 4 ? 1 : o.maxAttempts;
    return attempts < limit ? 'reload' : 'giveup';
  }

  // Back-off before reload number `attempt` (1, 2, 3, ...): 1 s, 2 s, 4 s, at most 8 s.
  function retryDelay(attempt) {
    const n = Math.max(1, Math.floor(Number(attempt) || 1));
    return Math.min(1000 * 2 ** (n - 1), 8000);
  }

  // Where to resume after a reload: where it was, a little further after a decode error (to step
  // over the broken part); from the start when the duration is unknown. null when that is at (or
  // past) the end: the caller then treats the video as finished (or starts over when it loops).
  function resumeAt(lastTime, duration, code) {
    const t = Math.max(0, Number(lastTime) || 0);
    const d = Number(duration);
    if (!Number.isFinite(d) || d <= 0) return 0;
    const next = t + (code === 3 ? 0.5 : 0);
    return next >= d - 0.25 ? null : next;
  }

  return { DEFAULTS, newWatchdog, watchdogStep, errorAction, retryDelay, resumeAt };
});
