// Port of Rave's VideoPlayerSync (common.deobf.js @587800/@730900), adapter-agnostic.
// Mesh state is authoritative: {meshStateStatus, meshStatePosition, meshStateTime, meshStatePlaybackSpeed}.
import { isRoomMediaPlaying } from './store.js?v=20261211_v355';

const CYCLE_MS = 1000;
const JUMP_DELTA = 5.5;
const IN_SYNC = 5.5;
const STARVE_CEILING = 55.0;  // Max behind before forcing jump
const DEFER_MAX_MS = 35000;   // Max defer window while buffer builds
const SEEK_SETTLE_MS = 12000;

function isMobilePlaybackDevice() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isTouch = Boolean(navigator.maxTouchPoints > 0 || (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches));
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) || isTouch;
}

export const clock = {
  offset: 0, bestRtt: Infinity, samples: 0, _largeJumpStreak: 0,
  listeners: new Set(),
  onOffsetJump(fn) {
    if (typeof fn === 'function') this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  },
  _notifyJump(prevOffset) {
    const delta = this.offset - prevOffset;
    if (Math.abs(delta) > 5) {
      for (const fn of this.listeners) {
        try { fn(delta, this.offset); } catch (_) {}
      }
    }
  },
  now() { return Date.now() / 1000 + this.offset; },
  seedServerNow(serverTime) {
    if (this.samples > 0 || !Number.isFinite(serverTime) || serverTime <= 0) return;
    const prevOff = this.offset;
    this.offset = serverTime - Date.now() / 1000;
    this._notifyJump(prevOff);
  },
  sample(t0, serverTime, t1 = Date.now() / 1000) {
    if (!Number.isFinite(t0) || !Number.isFinite(serverTime) || t0 <= 0 || serverTime <= 0) return;
    const prevOff = this.offset;
    const rtt = Math.max(0, t1 - t0);
    const est = serverTime + rtt / 2 - t1;
    if (this.samples > 6 && Number.isFinite(this.bestRtt)) {
      this.bestRtt = Math.min(2.0, this.bestRtt * 1.03);
    }
    const maxAcceptedRtt = this.samples < 4 ? Infinity : Math.max(0.28, this.bestRtt * 1.5);
    if (this.samples === 0 || rtt <= maxAcceptedRtt) {
      if (this.samples === 0) {
        this.offset = est;
        this._largeJumpStreak = 0;
      } else if (this.samples < 4) {
        const alpha = this.samples === 1 ? 0.5 : (this.samples === 2 ? 0.35 : 0.25);
        this.offset = this.offset * (1 - alpha) + est * alpha;
        this._largeJumpStreak = 0;
      } else {
        const diff = est - this.offset;
        if (Math.abs(diff) > 0.55) {
          this._largeJumpStreak = (this._largeJumpStreak || 0) + 1;
          if (this._largeJumpStreak >= 3) {
            this.offset = this.offset * 0.6 + est * 0.4;
            this._largeJumpStreak = 0;
          } else {
            this.offset += Math.sign(diff) * 0.08;
          }
        } else {
          this._largeJumpStreak = 0;
          const clampedDiff = Math.max(-0.18, Math.min(0.18, diff));
          this.offset += clampedDiff * 0.12;
        }
      }
      this.bestRtt = Math.min(this.bestRtt, Math.max(0.015, rtt));
    }
    this.samples += 1;
    this._notifyJump(prevOff);
  },
};

export function expectedPosition(media) {
  if (!media) return 0;
  if (clock.samples === 0 && Number(media.serverNow) > 0) {
    clock.seedServerNow(Number(media.serverNow));
  }
  const status = isRoomMediaPlaying(media) ? 'PLAYING' : 'PAUSED';
  const pos = Number(media.meshStatePosition ?? media.currentTime ?? 0);
  if (status !== 'PLAYING') {
    return Math.max(0, pos);
  }
  const rawT0 = Number(media.meshStateTime ?? media.updatedAt ?? clock.now());
  let t0 = rawT0 > 1e11 ? rawT0 / 1000 : rawT0;
  const srvNow = Number(media.serverNow || 0);
  if (
    media.liveTime !== undefined &&
    srvNow > 1e9 &&
    Math.abs((clock.now() - t0) - Number(media.elapsedSinceUpdate || 0)) > 1800
  ) {
    t0 = srvNow;
  }
  const speed = Number(media.meshStatePlaybackSpeed ?? media.rate ?? 1);
  const rawPos = Math.max(0, pos + Math.max(0, clock.now() - t0) * speed);
  const dur = Number(media.duration || 0);
  return (dur > 30 && !media.live) ? Math.min(dur, rawPos) : rawPos;
}

export class SyncEngine {
  constructor({ getMedia, getAdapter, isLeader, isSolo, onLeaderSync, onStatus, clock: syncClock }) {
    this.getMedia = getMedia;
    this.clock = syncClock || clock;
    this.getAdapter = getAdapter;
    this.isLeader = isLeader || (() => false);
    this.isSolo = isSolo || (() => false);
    this.onLeaderSync = onLeaderSync || (() => {});
    this.onStatus = onStatus || (() => {});
    this.timer = null;
    this.lastDelta = 0; this.inSyncCount = 0; this.flipCount = 0;
    this.seekUntil = 0;
    this.deferStartedAt = 0;
    this.lastLeaderBroadcast = 0;
    this.didAnchorPlay = false;
    this.isRateNudging = false;
    this._lastRateNudgeAt = 0;
    this.mode = 'idle';
    this.enabled = true;
  }

  start() { this.stop(); this.enabled = true; this.loop(); }
  stop() { this.enabled = false; clearTimeout(this.timer); this.timer = null; }
  tickFromMedia() {
    const now = performance.now();
    if (!this.enabled || now - (this._lastBgTick || 0) < 850) return;
    this._lastBgTick = now;
    try { this.step(); } catch (e) { /* ignore */ }
  }
  kick(resetCooldown = false) {
    if (resetCooldown) {
      this.inSyncCount = 0;
      this.flipCount = 0;
      this.seekUntil = 0;
      this.deferStartedAt = 0;
      this.start();
      return;
    }
    if (!this.enabled || !this.timer) {
      this.start();
      return;
    }
    const now = performance.now();
    if (!this.lastStepAt || now - this.lastStepAt >= 750) {
      this.start();
    }
  }

  // Rave buffer-starvation guard: never slow down or speed up playback rate; only jump when buffered or far behind.
  decideBehindAction(ad, curr, expected, delta) {
    if (delta <= 0) return 'jump';
    if (ad.useNativeHls && delta <= STARVE_CEILING) return 'defer';
    const bufEnd = Number(ad.getBuffered?.() || 0);
    if (!Number.isFinite(bufEnd) || bufEnd <= 0) {
      return delta > STARVE_CEILING ? 'jump' : 'defer';
    }
    if (!ad.useNativeHls && expected <= bufEnd) {
      return (ad.isBuffered ? ad.isBuffered(expected) : true) ? 'jump' : 'defer';
    }
    if (delta > STARVE_CEILING) return 'jump';
    return 'defer';
  }

  speedSync(curr, expected, base) {
    return { rate: base, timeout: CYCLE_MS };
  }

  loop() {
    if (!this.enabled) return;
    let next = CYCLE_MS;
    try { next = this.step(); } catch (e) { console.warn('[sync]', e); }
    if (!this.enabled) return;
    this.timer = setTimeout(() => this.loop(), next);
  }

  step() {
    const media = this.getMedia();
    const ad = this.getAdapter();
    if (!this.enabled || !media || !ad) { this.mode = 'idle'; this.onStatus({ mode: 'idle' }); return CYCLE_MS; }
    const status = isRoomMediaPlaying(media) ? 'PLAYING' : 'PAUSED';
    const base = Number(media.meshStatePlaybackSpeed ?? media.rate ?? 1);
    const expected = expectedPosition(media);
    if (!ad.caps.seek) { this.mode = ad.caps.live ? 'live' : 'embed'; this.onStatus({ mode: this.mode }); return CYCLE_MS; }
    if (ad.isEnded?.() || ad.video?.ended) {
      this.mode = 'ended';
      return CYCLE_MS;
    }
    const now = performance.now();
    const activeVideo = ad._activeMediaEl ? ad._activeMediaEl() : ad.video;
    if (activeVideo && activeVideo.readyState < 1 && !(typeof window !== 'undefined' && window.__kinoxHost?._nativeIosPipActive)) {
      this.lastStepAt = now;
      this.lastExpected = expected;
      this.mode = 'buffering';
      this.onStatus({ mode: 'buffering', delta: 0, curr: expected, expected, rate: 1 });
      return CYCLE_MS;
    }
    const curr = ad.getTime();
    const dur = Number(ad.getDuration?.() || media.duration || 0);
    if (dur > 25 && curr >= dur - 0.5 && expected >= dur - 1.5) {
      this.mode = 'inSync';
      return CYCLE_MS;
    }
    const delta = expected - curr;
    const abs = Math.abs(delta);
    const leader = Boolean(this.isLeader());
    const epMatch = String(media.title || '').match(/S(\d+)\s*:\s*B(\d+)|(\d+)\.\s*Sezon\s*(\d+)\.\s*Bölüm|(\d+)\.\s*Bölüm/i);
    const s = Math.max(1, Number(media.season || epMatch?.[1] || epMatch?.[3]) || 1);
    const e = Math.max(1, Number(media.episode || epMatch?.[2] || epMatch?.[4] || epMatch?.[5]) || 1);
    const rawTitleCandidate = String(media.seriesTitle || media.originalTitle || media.title || '').replace(/\s+[—–-]\s*\d+\.\s*sezon.*$/i, '').split(' — ')[0].trim().toLowerCase();
    const rawTitleSig = ['video', 'medya', 'stream', 'canlı yayın', 'medya yükleniyor…', 'medya seçilmedi'].includes(rawTitleCandidate)
      ? ''
      : rawTitleCandidate;
    const mediaIdSig = media.tmdbId
      ? `tmdb|${media.tmdbId}|${media.mediaType || 'movie'}|${s}|${e}`
      : media.imdbId
        ? `imdb|${media.imdbId}|${media.mediaType || 'movie'}|${s}|${e}`
        : (media.id && /^(cat|t24|fhd|hfnl|dbx|dl|dp|acx|anx|trd|krm|yt|tv|radyo)[-_]/i.test(String(media.id)))
          ? `cat|${media.id}|${s}|${e}`
          : media.videoId
            ? `vid|${media.provider || 'ext'}|${media.videoId}|${s}|${e}`
            : (rawTitleSig && !media.isMusic && media.mediaType !== 'music' && !media.live)
              ? `title|${rawTitleSig}|${media.mediaType || 'movie'}|${s}|${e}`
              : `${media.provider}|${media.videoId || ''}|${media.url || ''}|${s}|${e}`;
    if (mediaIdSig !== this.mediaIdSig) {
      this.mediaIdSig = mediaIdSig;
      this.loadedAt = now;
      this.initialSyncReadyAt = 0;
      const needsImmediateViewerSnap = !leader && expected >= 1.5 && Math.abs(curr - expected) > 3.5 && !(this.seekUntil > now);
      this.seekUntil = needsImmediateViewerSnap ? 0 : Math.max(this.seekUntil || 0, now + (leader ? 1800 : 1600));
      this.lastSeekTarget = needsImmediateViewerSnap ? curr : expected;
      this.lastSeekWallAt = needsImmediateViewerSnap ? 0 : now;
      this.lastStatus = status;
      this.lastExpected = expected;
      this.lastStepAt = now;
      this.didInitialSeek = false;
      this.didInitialSync = false;
      this.initialSyncAttempts = 0;
      this.didAnchorPlay = false;
      this.isRateNudging = false;
    }
    const statusChanged = status !== this.lastStatus;
    this.lastStatus = status;
    const stepDtSec = this.lastStepAt ? Math.max(0, (now - this.lastStepAt) / 1000) : 0;
    this.lastStepAt = now;
    const naturalExpected = Number.isFinite(this.lastExpected)
      ? this.lastExpected + (status === 'PLAYING' && !statusChanged ? stepDtSec * base : 0)
      : expected;
    const expectedJump = Number.isFinite(this.lastExpected) && Math.abs(expected - naturalExpected) > JUMP_DELTA;
    this.lastExpected = expected;
    const stateChanged = statusChanged || expectedJump;
    if (stateChanged) {
      this.lastJumpAt = now;
      this.reJumps = 0;
      const elapsedSinceSeek = this.lastSeekWallAt ? Math.max(0, (now - this.lastSeekWallAt) / 1000) * base : 0;
      const driftedTarget = Number.isFinite(this.lastSeekTarget) ? this.lastSeekTarget + elapsedSinceSeek : -999;
      if (!leader && (statusChanged || (expectedJump && Math.abs(expected - driftedTarget) > JUMP_DELTA + 2.0))) {
        this.seekUntil = 0;
        this.deferStartedAt = 0;
      }
    }
    let timeout = CYCLE_MS;

    if (status !== 'PLAYING') {
      if (!ad.isPaused()) ad.pause();
      if (!leader && !ad.isBuffering() && !ad.video?.seeking && abs > 0.25 && now > this.seekUntil) {
        this.lastSeekTarget = expected;
        this.lastSeekWallAt = now;
        ad.seek(expected);
        this.seekUntil = now + 1800;
      }
      this.isRateNudging = false;
      if (Math.abs(ad.getRate() - base) >= 0.005) ad.setRate(base);
      this.mode = 'paused';
      this.onStatus({ mode: this.mode, delta: 0, curr, expected: curr, rate: ad.getRate() });
      return timeout;
    }

    if (leader && Math.abs(ad.getRate() - base) >= 0.005) ad.setRate(base);

    if (ad.isPaused()) {
      if (leader && ad.wantPlaying === false) {
        this.mode = 'paused';
        this.onStatus({ mode: 'paused', delta: 0, curr, expected: curr, rate: ad.getRate() });
        return timeout;
      }
      const hiddenNonPip = typeof document !== 'undefined' && document.visibilityState === 'hidden' && !ad.isPiP?.() && !(typeof window !== 'undefined' && window.__kinoxHost?._nativeIosPipActive) && !ad.isMusic;
      if (hiddenNonPip || ad.autoplayHardBlocked) {
        return timeout;
      }
      if (!ad.video?.seeking && !ad.isBuffering?.() && now - (this.lastPlayAttempt || 0) > 1200) {
        this.lastPlayAttempt = now;
        ad.play();
      }
      this.mode = 'inSync';
      this.onStatus({ mode: 'inSync', delta: 0, curr, expected: curr, rate: ad.getRate() });
      return 600;
    }

    const buffered = (t) => (ad.isBuffered ? ad.isBuffered(t) : true);
    const safeBuffered = (t, minAhead = 2.8) => buffered(t) && (!ad.getBuffered || (Number(ad.getBuffered() || 0) - t) >= minAhead);
    if (this.wasBuffering && !ad.isBuffering()) {
      this.wasBuffering = false;
      this.deferStartedAt = 0;
      if (!leader && abs > JUMP_DELTA && safeBuffered(expected, 3.5) && now > this.seekUntil) {
        this.lastSeekTarget = expected;
        this.lastSeekWallAt = now;
        ad.seek(expected);
        this.seekUntil = now + 5500;
      } else {
        this.seekUntil = Math.max(this.seekUntil, now + 2400);
      }
    }
    if (ad.isBuffering()) {
      this.wasBuffering = true;
      this.mode = 'buffering';
      this.onStatus({ mode: 'buffering', delta: 0, curr, expected: curr, rate: ad.getRate() });
      return 500;
    }

    if (leader) {
      const startTarget = Number(media.meshStatePosition ?? media.currentTime ?? 0);
      if (!this.didInitialSeek && startTarget >= 3 && curr < 2 && now - (this.loadedAt || 0) < 25000) {
        this.didInitialSeek = true;
        this.lastSeekTarget = startTarget;
        this.lastSeekWallAt = now;
        ad.seek(startTarget);
        this.seekUntil = now + 2200;
        this.mode = 'inSync';
        this.onStatus({ mode: 'inSync', delta: 0, curr, expected: curr, rate: ad.getRate() });
        return CYCLE_MS;
      }
      if (!(ad.initialSeekPending > 3) && now > this.seekUntil && curr > 0.2 && !ad.video?.seeking && !ad.isBuffering?.()) {
        let anchorEveryMs = 5500;
        if (this.isSolo()) {
          anchorEveryMs = 8000;
        }
        const driftTrigger = abs > 1.2 && (now - this.lastLeaderBroadcast > 3500);
        const periodicAnchor = !media.live && (now - this.lastLeaderBroadcast > anchorEveryMs);
        if (driftTrigger || periodicAnchor) {
          this.lastLeaderBroadcast = now;
          this.onLeaderSync(curr);
        }
      }
      this.isRateNudging = false;
      if (Math.abs(ad.getRate() - base) >= 0.005) ad.setRate(base);
      this.mode = 'inSync';
      this.onStatus({ mode: 'inSync', delta: 0, curr, expected: curr, rate: base });
      return CYCLE_MS;
    }

    if (!this.didInitialSync) {
      if (!this.initialSyncReadyAt && (!activeVideo || activeVideo.readyState >= 2)) {
        this.initialSyncReadyAt = now;
      }
      const initElapsedMs = this.initialSyncReadyAt ? (now - this.initialSyncReadyAt) : 0;
      const attempts = this.initialSyncAttempts || 0;
      if ((abs <= 3.5 && curr >= Math.max(0, expected - 3.5)) || (attempts >= 1 && abs <= JUMP_DELTA) || attempts >= 2 || (this.initialSyncReadyAt && initElapsedMs > 12000)) {
        this.didInitialSync = true;
      } else if (expected >= 0.8 && abs > 1.2 && now >= this.seekUntil) {
        // Until the NTP-style clock has converged, small apparent drift is likely offset error:
        // wait for more samples instead of seeking to a possibly wrong position.
        if (abs < 4.0 && (this.clock?.samples || 0) < 4) {
          return 600;
        }
        const inBufInit = buffered(expected);
        this.initialSyncAttempts = attempts + 1;
        this.deferStartedAt = 0;
        this.isRateNudging = false;
        if (Math.abs(ad.getRate() - base) >= 0.005) ad.setRate(base);
        this.lastSeekTarget = expected;
        this.lastSeekWallAt = now;
        ad.seek(expected);
        this.pendingSeekAt = inBufInit ? 0 : now;
        this.seekUntil = now + (inBufInit ? 4500 : 8000);
        this.lastJumpAt = now;
        this.reJumps = 0;
        this.inSyncCount = 0;
        this.mode = 'jumpSync';
        this.onStatus({ mode: 'jumpSync', delta, curr, expected, rate: base });
        return 1000;
      }
    }

    const seekWallElapsed = this.lastSeekWallAt ? Math.max(0, (now - this.lastSeekWallAt) / 1000) * base : 0;
    const expectedSinceLastSeek = Number.isFinite(this.lastSeekTarget) ? this.lastSeekTarget + seekWallElapsed : -999;
    const activelySeekingToTarget = Boolean(
      (ad.video?.seeking || (ad.video && ad.video.readyState < 3 && Math.abs(curr - (this.lastSeekTarget || 0)) <= 2.5))
      && Math.abs(expected - expectedSinceLastSeek) < 12.0
      && this.lastSeekWallAt
      && (now - this.lastSeekWallAt < 12000)
    );
    if (activelySeekingToTarget || now < this.seekUntil || (curr < 0.1 && now - (this.loadedAt || 0) < 4000 && expected < 2.0)) {
      if (this.isRateNudging) {
        this.isRateNudging = false;
        if (Math.abs(ad.getRate() - base) >= 0.005) ad.setRate(base);
      }
      this.mode = 'inSync';
      this.onStatus({ mode: 'inSync', delta: 0, curr, expected: curr, rate: ad.getRate() });
      return 900;
    }

    if (this.pendingSeekAt && !ad.isPaused()) {
      const lat = (now - this.pendingSeekAt) / 1000;
      this.bufferLatency = Math.min(5, Math.max(0.2, (this.bufferLatency || 0.4) * 0.5 + lat * 0.5));
      this.pendingSeekAt = 0;
    }
    // Native HLS (iOS/Safari) glitches audio on playbackRate changes, so it is never nudged.
    const canRateNudge = !ad.useNativeHls && ad.caps?.rate !== false;
    const allowDriftJump = abs >= 4.0 || (this.clock?.samples || 0) >= 4;
    if (allowDriftJump && ((stateChanged && abs > 2.5 && now > this.seekUntil) || abs > JUMP_DELTA)) {
      const inBuf = buffered(expected);
      if (!stateChanged && delta > 0 && !inBuf && ad.isBuffering?.()) {
        this.mode = 'buffering';
        this.onStatus({ mode: 'buffering', delta, curr, expected, rate: base });
        return 1200;
      }
      // v317: Never force an unbuffered hard-seek death spiral on guests watching high-bitrate 1080p streams (defer up to STARVE_CEILING/DEFER_MAX_MS unless host explicitly jumped).
      const behindAct = (this.didInitialSync && delta > 0 && delta < STARVE_CEILING && !stateChanged)
        ? this.decideBehindAction(ad, curr, expected, delta)
        : 'jump';
      if (behindAct === 'defer' && (!this.deferStartedAt || now - this.deferStartedAt < DEFER_MAX_MS)) {
        if (!this.deferStartedAt) this.deferStartedAt = now;
        const showBuf = abs > JUMP_DELTA;
        this.mode = showBuf ? 'buffering' : 'inSync';
        this.onStatus({
          mode: this.mode,
          delta: showBuf ? delta : 0,
          curr,
          expected: showBuf ? expected : curr,
          rate: base,
        });
        return 1200;
      }
      this.deferStartedAt = 0;
      this.isRateNudging = false;
      if (Math.abs(ad.getRate() - base) >= 0.005) ad.setRate(base);
      const targetPos = expected;
      this.lastSeekTarget = targetPos;
      this.lastSeekWallAt = now;
      ad.seek(targetPos);
      this.pendingSeekAt = inBuf ? 0 : now;
      this.seekUntil = now + (inBuf ? 6000 : SEEK_SETTLE_MS);
      this.lastJumpAt = now; this.reJumps = 0;
      this.inSyncCount = 0;
      this.mode = 'jumpSync';
    } else if (!canRateNudge && abs > 1.5 && (this.clock?.samples || 0) >= 4 && safeBuffered(expected, 2.8) && now > this.seekUntil) {
      // Anti-stutter: sub-JUMP_DELTA drift is corrected by rate nudging, never by frequent
      // micro-seeks. Only adapters that cannot nudge (native HLS, no rate control) fall back to
      // an occasional buffered seek, and only once drift is clearly noticeable.
      this.deferStartedAt = 0;
      this.isRateNudging = false;
      if (Math.abs(ad.getRate() - base) >= 0.005) ad.setRate(base);
      this.lastSeekTarget = expected;
      this.lastSeekWallAt = now;
      ad.seek(expected);
      this.seekUntil = now + 2600;
      this.inSyncCount = 0;
      this.mode = 'inSync';
    } else {
      this.deferStartedAt = 0;
      const fwdBuf = (Number(ad.getBuffered?.() || 0)) - curr;
      const shouldNudge = canRateNudge
        && (abs > 0.085 || (this.isRateNudging && abs > 0.04))
        && abs <= JUMP_DELTA
        && buffered(expected)
        && fwdBuf > 1.2;
      if (shouldNudge) {
        this.isRateNudging = true;
        const maxNudge = abs > 0.35 ? 0.14 : 0.08;
        const nudge = Math.sign(delta) * Math.min(maxNudge, Math.max(0.025, abs * 0.28));
        const targetRate = Number((base + nudge).toFixed(3));
        if (Math.abs(ad.getRate() - targetRate) >= 0.01) {
          ad.setRate(targetRate);
        }
        timeout = 380;
      } else {
        this.isRateNudging = false;
        if (Math.abs(ad.getRate() - base) >= 0.005) {
          ad.setRate(base);
        }
      }
      this.inSyncCount += 1;
      if (this.inSyncCount >= 4) this.flipCount = 0;
      this.mode = 'inSync';
    }
    this.onStatus({ mode: this.mode, delta, curr, expected, rate: ad.getRate() });
    return timeout;
  }
}
