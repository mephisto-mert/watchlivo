// Shared WebAudio GainNode + Soft-Limiter Engine (0% - 200% real volume & boost, CORS/iOS PiP safe).

let _audioCtx = null;
const _mediaNodes = new WeakMap();
const _streamNodes = new WeakMap();
const _activeMediaEls = new Set();
let _visResumeBound = false;
let _gestureResumeBound = false;
const _NATIVE_CREATE_GAIN = (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)?.prototype?.createGain) || null;

function _hasActivePlayingMedia() {
  for (const el of _activeMediaEls) {
    if (el && !el.paused && !el.ended) return true;
  }
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    try {
      const els = document.querySelectorAll('video, audio');
      for (const el of els) {
        if (el && !el.paused && !el.ended) return true;
      }
    } catch (_) {}
  }
  return false;
}

function _restoreActiveMediaGains(ctx) {
  if (!ctx || ctx.state !== 'running') return;
  for (const el of _activeMediaEls) {
    if (!el || el.muted) continue;
    const graph = _mediaNodes.get(el);
    const desired = Number(el._wlDesiredGain);
    if (graph?.gain && Number.isFinite(desired) && desired > 0 && graph.gain.gain.value === 0) {
      try {
        graph.gain.gain.cancelScheduledValues?.(ctx.currentTime);
        graph.gain.gain.value = Math.max(0, Math.min(2.0, desired));
      } catch (_) {}
    }
  }
}

function _bindAudioCtxAutoResume(ctx) {
  if (!ctx || ctx._wlAutoResumeBound) return;
  ctx._wlAutoResumeBound = true;
  const tryAutoResume = () => {
    if (!ctx || ctx.state === 'closed') return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if ((ctx.state === 'interrupted' || ctx.state === 'suspended') && _hasActivePlayingMedia()) {
      try {
        ctx.resume().then(() => _restoreActiveMediaGains(ctx)).catch(() => {});
      } catch (_) {}
    } else if (ctx.state === 'running') {
      _restoreActiveMediaGains(ctx);
    }
  };
  try {
    ctx.addEventListener?.('statechange', tryAutoResume);
  } catch (_) {}
  if (!_visResumeBound && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    _visResumeBound = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) tryAutoResume();
    });
  }
  if (!_gestureResumeBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    _gestureResumeBound = true;
    const onGestureResume = () => {
      if (_audioCtx && (_audioCtx.state === 'suspended' || _audioCtx.state === 'interrupted') && _hasActivePlayingMedia()) {
        try {
          _audioCtx.resume().then(() => _restoreActiveMediaGains(_audioCtx)).catch(() => {});
        } catch (_) {}
      }
    };
    window.addEventListener('pointerdown', onGestureResume, { passive: true, capture: true });
    window.addEventListener('keydown', onGestureResume, { passive: true, capture: true });
  }
}

export function isIosWebKit() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iP(hone|ad|od)/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function ensureIosPlaybackAudioSession(force = false) {
  if (typeof window !== 'undefined' && !force) {
    if (window.__kinoxVoice?.micOn || window.__wlVoiceRecActive) return;
  }
  if (typeof window !== 'undefined' && window.isWatchlivoNativeIOS) {
    try { window.watchlivoNativeAudioSession?.('playback'); } catch (_) {}
    return;
  }
  if (typeof navigator === 'undefined' || !navigator.audioSession) return;
  try {
    if (navigator.audioSession.type !== 'playback') {
      navigator.audioSession.type = 'playback';
    }
  } catch (e) { /* ignore */ }
}

export function invalidatePendingWebAudio(el) {
  if (el) el._wlAttachToken = (el._wlAttachToken || 0) + 1;
}

export function hasWebAudioGraph(el) {
  return Boolean(el && _mediaNodes.has(el));
}

export function getSharedAudioContext(createIfMissing = false) {
  if (_audioCtx) return _audioCtx;
  if (!createIfMissing || typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  try {
    _audioCtx = new Ctor();
    _bindAudioCtxAutoResume(_audioCtx);
  } catch (e) {
    _audioCtx = null;
  }
  return _audioCtx;
}

export function resumeSharedAudioContext(createIfMissing = false) {
  if (!_audioCtx && !createIfMissing) return null;
  if (typeof document !== 'undefined' && document.hidden && !_audioCtx) return null;
  const ctx = getSharedAudioContext(Boolean(createIfMissing));
  if (ctx && (ctx.state === 'suspended' || ctx.state === 'interrupted')) {
    ctx.resume().catch(() => {});
  }
  return ctx;
}

export function suspendSharedAudioContext() {
  if (_audioCtx && _audioCtx.state === 'running') {
    try { _audioCtx.suspend().catch(() => {}); } catch (_) {}
  }
}

export function closeSharedAudioContext() {
  if (_audioCtx) {
    try {
      if (_audioCtx.state !== 'closed') _audioCtx.suspend().catch(() => {});
    } catch (_) {}
  }
}

export function isCorsSafeMediaElement(el, rawOpts = {}) {
  if (!el) return false;
  const opts = (rawOpts && typeof rawOpts === 'object') ? rawOpts : { isDirectProxy: Boolean(rawOpts) };
  if (el.srcObject) return true;
  if (opts.retriedNoCors || el._retriedNoCors) return false;
  const src = String(el.currentSrc || el.src || '').trim();
  if (!src) return Boolean(el.crossOrigin === 'anonymous' && !opts.useNativeHls);
  // Preserve native iOS AVPlayer on <video> and HLS streams so Home-Screen Auto-PiP & background audio never detach.
  if (isIosWebKit()) {
    if (el.tagName === 'VIDEO') return false;
    if (opts.useNativeHls) return false;
    if (!src.startsWith('blob:') && /(\.m3u8(\?|$)|\/api\/rave\/stream(?:[-_]manifest|-proxy)?)/i.test(src)) return false;
  }
  if (src.startsWith('blob:') || src.startsWith('data:')) return true;
  if (typeof window !== 'undefined') {
    try {
      const u = new URL(src, window.location.origin);
      if (u.origin === window.location.origin) {
        return u.pathname.startsWith('/api/rave/') || u.pathname.startsWith('/uploads/') || Boolean(el.crossOrigin);
      }
    } catch (e) { /* ignore */ }
  }
  return el.crossOrigin === 'anonymous';
}

export function isMediaElementBoundToWebAudio(el) {
  return Boolean(el && (_mediaNodes.has(el) || _activeMediaEls.has(el)));
}

export function canControlElementVolume(el, rawOpts = {}) {
  if (!isIosWebKit()) return true;
  if (typeof window !== 'undefined' && window.webkit?.messageHandlers?.watchlivoVolume) return true;
  if (!el) return false;
  if (el.tagName === 'VIDEO') return false;
  if (_mediaNodes.has(el)) return true;
  const opts = (rawOpts && typeof rawOpts === 'object') ? rawOpts : { isDirectProxy: Boolean(rawOpts) };
  return isCorsSafeMediaElement(el, opts);
}

function _attachElementGraph(el, opts = {}, initialGain = 1.0) {
  if (!el || opts.forbidWebAudio || opts.inPip) return null;
  if (isIosWebKit() && el.tagName === 'VIDEO') return null;
  const existing = _mediaNodes.get(el);
  if (existing) {
    return existing.ctx?.state === 'closed' ? null : existing;
  }
  if (!isCorsSafeMediaElement(el, opts)) return null;
  el._wlDesiredGain = Math.max(0, Math.min(2.0, Number.isFinite(initialGain) ? initialGain : (el._wlDesiredGain ?? 1.0)));
  const ctx = getSharedAudioContext(true);
  if (!ctx) return null;
  if (ctx.state !== 'running') {
    if ((ctx.state === 'suspended' || ctx.state === 'interrupted') && !(typeof document !== 'undefined' && document.hidden)) {
      const attachTok = (el._wlAttachToken = (el._wlAttachToken || 0) + 1);
      try {
        ctx.resume().then(() => {
          if (el._wlAttachToken !== attachTok) return;
          if (ctx.state === 'running' && !_mediaNodes.has(el) && el.isConnected !== false && !el.muted) {
            const latestGain = Number.isFinite(el._wlDesiredGain) ? el._wlDesiredGain : initialGain;
            _attachElementGraph(el, opts, latestGain);
          }
        }).catch(() => {});
      } catch (e) { /* ignore */ }
    }
    return null;
  }
  if (el.isConnected === false) return null;
  el._wlAttachToken = (el._wlAttachToken || 0) + 1;
  try {
    const source = ctx.createMediaElementSource(el);
    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.value = 180;
    eqLow.gain.value = 0;
    const gain = ctx.createGain();
    const resolvedGain = el.muted ? 0 : (Number.isFinite(el._wlDesiredGain) ? el._wlDesiredGain : (Number.isFinite(initialGain) ? initialGain : 1.0));
    gain.gain.value = Math.max(0, Math.min(2.0, resolvedGain));
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2.5;
    limiter.knee.value = 10;
    limiter.ratio.value = 10;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.14;
    source.connect(eqLow);
    eqLow.connect(gain);
    gain.connect(limiter);
    limiter.connect(ctx.destination);
    const onPlaying = () => {
      if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
        if (typeof document !== 'undefined' && document.hidden) return;
        try { ctx.resume().catch(() => {}); } catch (_) {}
      }
    };
    try { el.addEventListener?.('playing', onPlaying); } catch (_) {}
    _activeMediaEls.add(el);
    if (!el.muted) {
      try { el.volume = 1.0; } catch (e) { /* iOS read-only 1.0 */ }
    }
    const entry = { ctx, source, eqLow, gain, limiter, onPlaying, _createGainRef: ctx.constructor?.prototype?.createGain };
    _mediaNodes.set(el, entry);
    return entry;
  } catch (e) {
    return null;
  }
}

export function setElementBassCutDb(el, db = 0) {
  const graph = el ? _mediaNodes.get(el) : null;
  if (!graph?.eqLow) return false;
  const clamped = Math.max(-18, Math.min(6, Number(db) || 0));
  try {
    if (graph.ctx.state === 'running') {
      graph.eqLow.gain.setTargetAtTime(clamped, graph.ctx.currentTime, 0.03);
    } else {
      graph.eqLow.gain.value = clamped;
    }
    return true;
  } catch (e) {
    return false;
  }
}

// v322: Expose lightweight AnalyserNode for Music Room real-time spectrum visualizer (non-iOS)
export function getElementAnalyser(el) {
  if (!el || isIosWebKit()) return null;
  const graph = _mediaNodes.get(el) || _attachElementGraph(el, { enableDjEq: true }, el.volume || 1.0);
  if (!graph?.ctx || !graph?.limiter) return null;
  if (graph.analyser) return graph.analyser;
  try {
    const analyser = graph.ctx.createAnalyser();
    analyser.fftSize = 64;
    analyser.smoothingTimeConstant = 0.78;
    graph.limiter.connect(analyser);
    graph.analyser = analyser;
    return analyser;
  } catch (_) {
    return null;
  }
}

// v321: Night Mode Loudness Normalizer — compresses whispers & explosions via DynamicsCompressorNode
export function setElementNightMode(el, enabled = false) {
  if (!el || isIosWebKit()) return false;
  const graph = enabled ? (_mediaNodes.get(el) || _attachElementGraph(el, { enableDjEq: true }, el.volume || 1.0)) : _mediaNodes.get(el);
  if (!graph?.limiter) return false;
  try {
    const t = graph.ctx.currentTime;
    if (enabled) {
      graph.limiter.threshold.setTargetAtTime(-24, t, 0.04);
      graph.limiter.knee.setTargetAtTime(28, t, 0.04);
      graph.limiter.ratio.setTargetAtTime(12, t, 0.04);
      graph.limiter.attack.setTargetAtTime(0.004, t, 0.04);
      graph.limiter.release.setTargetAtTime(0.22, t, 0.04);
    } else {
      graph.limiter.threshold.setTargetAtTime(-2.5, t, 0.04);
      graph.limiter.knee.setTargetAtTime(10, t, 0.04);
      graph.limiter.ratio.setTargetAtTime(10, t, 0.04);
      graph.limiter.attack.setTargetAtTime(0.003, t, 0.04);
      graph.limiter.release.setTargetAtTime(0.14, t, 0.04);
    }
    return true;
  } catch (_) {
    return false;
  }
}

export function applyElementVolume(el, effectivePct, muted = false, opts = {}) {
  if (!el) return false;
  ensureIosPlaybackAudioSession();
  const rawNum = Number(effectivePct);
  const pct = Math.max(0, Math.min(200, Number.isFinite(rawNum) ? rawNum : (isIosWebKit() ? 100 : 80)));
  const isMuted = Boolean(muted || pct <= 0);
  const targetGain = isMuted ? 0 : Math.max(0, Math.min(2.0, pct / 100));
  el._wlDesiredGain = targetGain;

  if (typeof window !== 'undefined' && window.webkit?.messageHandlers?.watchlivoVolume?.postMessage) {
    el.muted = isMuted;
    try { window.webkit.messageHandlers.watchlivoVolume.postMessage({ volume: targetGain, muted: isMuted }); } catch (e) { /* ignore */ }
    return true;
  }

  // Keep <video> on iOS WebKit strictly on native AVPlayer (never attach createMediaElementSource).
  const wantIosAudioGraph = isIosWebKit() && el.tagName !== 'VIDEO' && !isMuted && pct > 0 && pct < 99.5 && !opts.forbidWebAudio && !opts.inPip;
  const wantBoostGraph = !isIosWebKit() && !isMuted && pct > 100 && !opts.forbidWebAudio && !opts.inPip;
  const needWebAudio = _mediaNodes.has(el) || wantIosAudioGraph || wantBoostGraph || Boolean(opts.enableDjEq && !isIosWebKit());
  const graph = needWebAudio ? _attachElementGraph(el, opts, targetGain) : _mediaNodes.get(el);

  if (graph && graph.ctx?.state !== 'closed') {
    const curCreateGain = graph.ctx.constructor?.prototype?.createGain;
    if (curCreateGain && _NATIVE_CREATE_GAIN && curCreateGain !== _NATIVE_CREATE_GAIN && curCreateGain !== graph._customCreateGainRef) {
      try {
        const nextGain = graph.ctx.createGain();
        nextGain.gain.value = targetGain;
        try { graph.eqLow.disconnect(graph.gain); } catch (_) {}
        try { graph.gain.disconnect(); } catch (_) {}
        graph.eqLow.connect(nextGain);
        nextGain.connect(graph.limiter);
        graph.gain = nextGain;
        graph._customCreateGainRef = curCreateGain;
      } catch (_) {}
    }
    if ((graph.ctx.state === 'suspended' || graph.ctx.state === 'interrupted') && !isMuted && !(typeof document !== 'undefined' && document.hidden)) {
      graph.ctx.resume().catch(() => {});
    }
    el.muted = isMuted;
    try { el.volume = 1.0; } catch (e) { /* iOS read-only 1.0 */ }
    try { graph.gain.gain.cancelScheduledValues?.(graph.ctx.currentTime); } catch (_) {}
    graph.gain.gain.value = targetGain;
    if (graph.ctx.state === 'running') {
      try {
        graph.gain.gain.setTargetAtTime(targetGain, graph.ctx.currentTime, 0.015);
      } catch (e) {
        graph.gain.gain.value = targetGain;
      }
    }
    return true;
  }

  el.muted = isMuted;
  try {
    el.volume = Math.max(0, Math.min(1, targetGain));
    return !isIosWebKit() || isMuted || pct >= 99.5;
  } catch (e) {
    return false;
  }
}

export function releaseMediaBoost(el) {
  if (!el) return;
  invalidatePendingWebAudio(el);
  _activeMediaEls.delete(el);
  const entry = _mediaNodes.get(el);
  if (!entry) return;
  if (entry.onPlaying) {
    try { el.removeEventListener?.('playing', entry.onPlaying); } catch (_) {}
  }
  try { entry.source?.disconnect(); } catch (_) {}
  try { entry.eqLow?.disconnect(); } catch (_) {}
  try { entry.gain?.disconnect(); } catch (_) {}
  try { entry.limiter?.disconnect(); } catch (_) {}
  _mediaNodes.delete(el);
}

export function releaseStreamBoost(audioEl) {
  if (!audioEl) return;
  const node = _streamNodes.get(audioEl);
  if (!node) return;
  try { node.source?.disconnect(); } catch (_) {}
  try { node.gain?.disconnect(); } catch (_) {}
  try { node.limiter?.disconnect(); } catch (_) {}
  _streamNodes.delete(audioEl);
}

export function applyStreamBoost(audioEl, stream, pct = 100) {
  if (!audioEl) return false;
  const clamped = Math.max(0, Math.min(200, Number(pct) || 0));
  if (clamped <= 100) {
    if (_streamNodes.has(audioEl)) {
      releaseStreamBoost(audioEl);
    }
    try { audioEl.muted = false; } catch (e) { /* ignore */ }
    try { audioEl.volume = Math.max(0, Math.min(1, clamped / 100)); } catch (e) { /* ignore */ }
    return false;
  }
  const activeStream = stream || audioEl.srcObject;
  if (!activeStream) {
    try { audioEl.volume = Math.max(0, Math.min(1, clamped / 100)); } catch (e) { /* ignore */ }
    return false;
  }
  let node = _streamNodes.get(audioEl);
  if (node && node.stream !== activeStream) {
    try { node.source?.disconnect(); } catch (_) {}
    try { node.gain?.disconnect(); } catch (_) {}
    try { node.limiter?.disconnect(); } catch (_) {}
    _streamNodes.delete(audioEl);
    node = null;
  }
  if (!node) {
    const ctx = resumeSharedAudioContext(true);
    if (!ctx) return false;
    try {
      const source = ctx.createMediaStreamSource(activeStream);
      const gain = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -2.0;
      limiter.knee.value = 8;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.12;
      source.connect(gain);
      gain.connect(limiter);
      limiter.connect(ctx.destination);
      node = { ctx, source, gain, limiter, stream: activeStream };
      _streamNodes.set(audioEl, node);
    } catch (e) {
      return false;
    }
  }
  if (node) {
    if (node.ctx.state === 'running') {
      audioEl.muted = true;
    } else if (node.ctx.state === 'suspended' || node.ctx.state === 'interrupted') {
      audioEl.muted = false;
      node.ctx.resume().then(() => {
        if (node.ctx.state === 'running' && _streamNodes.get(audioEl) === node) {
          audioEl.muted = true;
        }
      }).catch(() => {});
    } else {
      audioEl.muted = false;
    }
    node.gain.gain.value = Math.max(0, Math.min(2.0, clamped / 100));
    return node.ctx.state === 'running';
  }
  return false;
}
