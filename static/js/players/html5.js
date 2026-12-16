// HTML5 <video> adapter for direct files (.mp4/.webm), uploads and HLS (.m3u8 via hls.js / native iOS AVPlayer).
import { SubtitleDubController } from './subtitles.js?v=20261216_v406';
import { api } from '../api.js?v=20261216_v406';
import { expectedPosition } from '../sync.js?v=20261216_v406';
import { state, isRoomMediaPlaying } from '../store.js?v=20261216_v406';
import { applyElementVolume, canControlElementVolume, ensureIosPlaybackAudioSession, getSharedAudioContext, hasWebAudioGraph, isIosWebKit, isMediaElementBoundToWebAudio, releaseMediaBoost, resumeSharedAudioContext, setElementBassCutDb } from './audio-gain.js?v=20261216_v406';
import { ensureHlsJs } from './hls-loader.js?v=20261216_v406';
import { AdaptiveQualityController, buildHlsAbrConfig, formatHeightTag, getNetworkSnapshot, isLowBandwidthMode, setLowBandwidthMode, withEdgeAbrParams } from './abr.js?v=20261216_v406';

function isAutoPipEnabledForDevice() {
  try {
    const pref = localStorage.getItem('vortex_auto_pip');
    if (pref === 'off') return false;
    if (pref === 'on') return true;
  } catch (_) {}
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return Boolean(
    isIosWebKit() || window.Android || window.isWatchlivoNativeIOS
    || /Android|iPhone|iPad|iPod|Mobile/i.test(ua)
  );
}

function applyOptimalPipAttributes(v, autoPipOn = isAutoPipEnabledForDevice()) {
  if (!v) return;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.setAttribute('webkit-playsinline', '');
  v.setAttribute('x-webkit-airplay', 'allow');
  v.disablePictureInPicture = false;
  try { v.removeAttribute('disablepictureinpicture'); } catch (_) {}
  try { v.disableRemotePlayback = false; } catch (_) {}
  const allowAuto = Boolean(autoPipOn);
  try {
    v.autoPictureInPicture = allowAuto;
    if (allowAuto) {
      v.setAttribute('autopictureinpicture', '');
      v.setAttribute('allowsPictureInPicture', 'true');
    } else {
      v.removeAttribute('autopictureinpicture');
      v.removeAttribute('allowsPictureInPicture');
    }
  } catch (_) {}
}

export class Html5Adapter {
  constructor(container, events, opts = {}) {
    this.container = container;
    this.events = events;
    this._reusedVideo = opts?.reuseVideo || null;
    this._vCleanups = [];
    this.video = null;
    this.hls = null;
    this.waitTimer = null;
    this.resumeTimer = null;
    this.watchdogTimer = null;
    this.audioUnlocked = Boolean(opts?.audioUnlocked);
    this.autoplayHardBlocked = false;
    this._autoResumeCount = 0;
    this._lastAutoResumeWindowAt = 0;
    this._lastPipExitAt = 0;
    this._lastVisChangeAt = 0;
    this._pipPauseTimer = null;
    this._wasInPip = false;
    this.iosPipVideo = null;
    this._iosPipActive = false;
    this._iosPipIsCanvasOnly = false;
    this._musicPipTimer = null;
    this.wantPlaying = true;
    this.bufferingReported = false;
    this.playingReported = false;
    this.readyReported = false;
    this.baseVolume = isIosWebKit() ? 100 : 80;
    this.currentUrl = '';
    this.abr = null;
    this.abrGraceUntil = 0;
    this._watchdogMediaRecovered = false;
    this._lastVideoFreezeFrames = -1;
    this._videoFreezeStartPos = -1;
    this._videoFreezeNudged = false;
    this._videoFreezeStrikes = 0;
    this._lastVideoRecoverAt = 0;
    this._lastAudioDecodedBytes = -1;
    this._audioSeenDecodedBytes = false;
    this._audioSilentStartPos = -1;
    this._audioFreezeStartPos = -1;
    this._audioFreezeStrikes = 0;
    this._audStarveTicks = 0;
    this._lastAudioRecoverAt = 0;
    this._hlsQuotaFlushes = 0;
    this._nativeMidReloads = 0;
    this._hlsStoppedForBg = false;
    this._lastHlsAudioSig = '';
    this._abrTickTimer = null;
    this._abrRestoreAutoTimer = null;
    this._netChangeHandler = null;
    this._nativeAbrCapHeight = 0;
    this._nativeAbrManualHeight = 0;
    this._nativeAbrStalls = [];
    this._nativeAbrSmoothSince = 0;
    this._nativeAbrLastSwitchAt = 0;
    this._dubSearchSeq = 0;
    this._pendingDubFoundToast = false;
    this.subs = new SubtitleDubController(this);
    this.caps = { seek: true, rate: true, overlayClicks: true, subtitles: true, audioTracks: true };
  }

  async load(media, startAt = 0, autoplay = true) {
    if (this.hls) { try { this.hls.destroy(); } catch (_) {} this.hls = null; }
    if (this.mashupHlsB) { try { this.mashupHlsB.destroy(); } catch (_) {} this.mashupHlsB = null; }
    if (this.mashupDeckB) { try { this.mashupDeckB.pause(); this.mashupDeckB.removeAttribute('src'); } catch (_) {} this.mashupDeckB = null; }
    if (this.iosPipVideo) { try { this.iosPipVideo.pause(); this.iosPipVideo.remove(); } catch (_) {} this.iosPipVideo = null; this._iosPipActive = false; }
    if (media?.live) {
      startAt = 0;
      this.caps = { ...this.caps, seek: false, live: true };
    }
    ensureIosPlaybackAudioSession();
    this.media = media || {};
    const dubSearchSeq = (this._dubSearchSeq = (this._dubSearchSeq || 0) + 1);
    this._pendingDubFoundToast = false;
    this.wantPlaying = Boolean(autoplay);
    this.autoplayHardBlocked = false;
    this._autoResumeCount = 0;
    this.bufferingReported = false;
    this.playingReported = false;
    this.readyReported = false;
    clearTimeout(this.watchdogTimer);
    clearTimeout(this._hlsRetryTimer);
    clearInterval(this._abrTickTimer);
    clearTimeout(this._abrRestoreAutoTimer);
    clearTimeout(this._fastSwitchCapTimer);
    this._waitingOnlineResume = false;
    this._waitingNonFatalOnline = false;
    this._pendingMetaSeekBound = false;
    this.abr = null;
    this.abrGraceUntil = 0;
    this._watchdogMediaRecovered = false;
    this._lastVideoFreezeFrames = -1;
    this._videoFreezeStartPos = -1;
    this._videoFreezeNudged = false;
    this._videoFreezeStrikes = 0;
    this._lastVideoRecoverAt = 0;
    this._lastAudioDecodedBytes = -1;
    this._audioSeenDecodedBytes = false;
    this._audioSilentStartPos = -1;
    this._audioFreezeStartPos = -1;
    this._audioFreezeStrikes = 0;
    this._audStarveTicks = 0;
    this._lastAudioRecoverAt = 0;
    this._hlsQuotaFlushes = 0;
    this._nativeMidReloads = 0;
    this._hlsStoppedForBg = false;
    this._lastHlsAudioSig = '';
    this._nativeAbrCapHeight = isLowBandwidthMode() ? 480 : 0;
    this._nativeAbrManualHeight = 0;
    this._nativeAbrStalls = [];
    this._nativeAbrSmoothSince = Date.now();
    this._nativeAbrLastSwitchAt = 0;
    this._clearInitSeekListeners?.();
    if (Array.isArray(this._vCleanups)) {
      for (const fn of this._vCleanups) {
        try { fn(); } catch (_) {}
      }
    }
    this._vCleanups = [];
    const reusedV = (!media?.isMusic && this._reusedVideo && this._reusedVideo.tagName === 'VIDEO' && !hasWebAudioGraph(this._reusedVideo))
      ? this._reusedVideo
      : null;
    if (this.video && this.video !== reusedV) {
      try { releaseMediaBoost(this.video); } catch (_) {}
    }
    this._reusedVideo = null;
    const v = reusedV || document.createElement('video');
    const onV = (evName, fn, opts) => {
      v.addEventListener(evName, fn, opts);
      this._vCleanups.push(() => { try { v.removeEventListener(evName, fn, opts); } catch (_) {} });
    };
    const onWin = (evName, fn, opts) => {
      if (typeof window === 'undefined') return;
      window.addEventListener(evName, fn, opts);
      this._vCleanups.push(() => { try { window.removeEventListener(evName, fn, opts); } catch (_) {} });
    };
    this._onV = onV;
    if (reusedV) {
      try {
        v._retriedNoCors = false;
        v._wlInitSeekBound = false;
        v._wlInitSeekFn = null;
        v._wlInitSeekedFn = null;
        v._hls = null;
        v.querySelectorAll('track').forEach((tr) => tr.remove());
        v.removeAttribute('src');
      } catch (_) {}
    }
    try { v.referrerPolicy = 'no-referrer'; } catch (_) {}
    v.setAttribute('referrerpolicy', 'no-referrer');
    const initialAutoPip = isAutoPipEnabledForDevice();
    applyOptimalPipAttributes(v, initialAutoPip);
    this._healthSentSet = new Set();
    v.preload = 'auto';
    v.preservesPitch = true;
    const rawPoster = String(media?.thumbnail || media?.poster || '').trim();
    if (rawPoster) {
      v.poster = /^https?:\/\//i.test(rawPoster) ? `/api/rave/poster?url=${encodeURIComponent(rawPoster)}` : rawPoster;
    } else {
      v.removeAttribute('poster');
    }
    this.video = v;
    const isUrlHls = (u) => {
      const str = String(u || '');
      if (/[?&]ext=\.(?:mp4|webm|mkv)\b/i.test(str) || /[?&]stype=mp4/i.test(str)) return false;
      const cleanPath = str.split('?')[0].split('#')[0].toLowerCase();
      if (cleanPath.endsWith('.mp4') || cleanPath.endsWith('.mkv') || cleanPath.endsWith('.webm')) return false;
      return /\.m3u8(\?|$)/i.test(str) || /\/proxy\?data=|\/api\/rave\/stream(?:\?|_manifest\?|-proxy\/)|playback\.media-streaming\.soundcloud\.cloud|cf-hls-media\.sndcdn\.com/i.test(str);
    };
    const forbidNoCorsRetry = Boolean(this._forbidWebAudioRetry);
    this._forbidWebAudioRetry = false;
    const syncVideoCors = (targetUrl, forNativeHls = false) => {
      const s = String(targetUrl || '');
      const isRaveCorsStream =
        s.startsWith('blob:') ||
        s.startsWith('/api/rave/') ||
        (typeof window !== 'undefined' && s.startsWith(`${window.location.origin}/api/rave/`)) ||
        /^https:\/\/watchlivo(?:-stream-proxy\.watchlivo-edge\.workers\.dev|\.online)(?:\/|$)/i.test(s);
      const isIosNativeHls = Boolean((forNativeHls || (this.useNativeHls && isUrlHls(s))) && isIosWebKit());
      if (isIosNativeHls) {
        v.setAttribute('x-webkit-airplay', 'allow');
        try { v.disableRemotePlayback = false; } catch (_) {}
        if (isRaveCorsStream && !v._retriedNoCors && !forbidNoCorsRetry) v.crossOrigin = 'anonymous';
        else v.removeAttribute('crossorigin');
        return;
      }
      if ((!v._retriedNoCors && !forbidNoCorsRetry) || s.startsWith('blob:')) v.crossOrigin = 'anonymous';
      else v.removeAttribute('crossorigin');
    };
    const validStart = (Number.isFinite(startAt) && startAt > 0.5) ? Number(startAt) : 0;
    this.lastSeekTarget = validStart;
    this.lastSeekAt = validStart > 0 ? Date.now() : 0;
    this.initialSeekPending = validStart;
    this.highestPlayedPos = validStart;
    this.loadedAtMs = Date.now();
    this.isMusic = Boolean(media?.isMusic);
    const isAudioOnlyUrl = (u) => /\.(m4a|mp3|aac|ogg|wav)(\?|$)/i.test(String(u || '')) || /kind=audio|audio-ssl\.itunes\.apple\.com|p\.scdn\.co\/mp3-preview|soundcloud\.cloud|sndcdn\.com/i.test(String(u || ''));
    if (this.isMusic) {
      const rawCover = String(media.poster || media.thumbnail || '/static/watchlivo-poster.svg').trim();
      const safeCover = /^(?:https?:\/\/|\/(?!\/))/i.test(rawCover)
        ? rawCover.replace(/["'()\\\r\n]/g, '')
        : '/static/watchlivo-poster.svg';
      const platText = String(media.musicPlatformLabel || media.channel || 'Müzik & Klip');
      const vBadgeText = String(media.versionBadge || '✅ Orijinal');
      const titleText = String((media.songTitle || media.title || 'Müzik')).replace(/^🎵\s*/, '');
      const artistText = String(media.artist || media.channel || 'Sanatçı');
      const vinylStage = document.createElement('div');
      vinylStage.className = 'music-vinyl-stage';
      vinylStage.style.display = 'none';
      const bgEl = document.createElement('div');
      bgEl.className = 'music-vinyl-bg';
      bgEl.style.backgroundImage = `url("${safeCover}")`;
      const card = document.createElement('div');
      card.className = 'music-vinyl-card';
      const disc = document.createElement('div');
      disc.className = 'music-vinyl-disc';
      disc.id = 'music-vinyl-disc';
      const discImg = document.createElement('img');
      discImg.alt = '';
      discImg.src = safeCover;
      const hole = document.createElement('span');
      hole.className = 'music-vinyl-hole';
      disc.append(discImg, hole);
      const meta = document.createElement('div');
      meta.className = 'music-vinyl-meta';
      const badge = document.createElement('span');
      badge.className = 'music-vinyl-badge';
      badge.textContent = `🎵 ${platText} · ${vBadgeText}`;
      const h2 = document.createElement('h2');
      h2.className = 'music-vinyl-title';
      h2.textContent = titleText;
      const pArt = document.createElement('p');
      pArt.className = 'music-vinyl-artist';
      pArt.textContent = artistText;
      const eq = document.createElement('div');
      eq.className = 'music-eq-bars';
      for (let i = 0; i < 8; i++) eq.appendChild(document.createElement('span'));
      meta.append(badge, h2, pArt, eq);
      card.append(disc, meta);
      vinylStage.append(bgEl, card);
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.id = 'btn-toggle-vinyl-mode';
      toggleBtn.className = 'music-mode-float-btn';
      toggleBtn.textContent = '💿 Plak Modu';
      this.vinylOverlay = vinylStage;
      this.vinylBtn = toggleBtn;
      this.vinylMode = false;
      const clipSrc = (media.mvUrl && /\.m4v(\?|$)/i.test(String(media.mvUrl))) ? media.mvUrl : '';
      const clipVid = media.clipVideoId || media.videoId || '';
      let bgMvEl = null;
      let bgYtEl = null;
      if (clipSrc) {
        bgMvEl = document.createElement('video');
        bgMvEl.className = 'music-bg-mv';
        bgMvEl.src = clipSrc;
        bgMvEl.muted = true;
        bgMvEl.loop = true;
        bgMvEl.playsInline = true;
        bgMvEl.preload = 'auto';
        bgMvEl.setAttribute('playsinline', '');
        bgMvEl.setAttribute('webkit-playsinline', '');
        bgMvEl.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:2;pointer-events:none;display:none;';
      } else if (clipVid && /^[A-Za-z0-9_-]{11}$/.test(clipVid)) {
        bgYtEl = document.createElement('iframe');
        bgYtEl.className = 'music-bg-mv';
        bgYtEl.allow = 'autoplay; encrypted-media';
        bgYtEl.referrerPolicy = 'origin';
        bgYtEl.dataset.clipSrc = `https://www.youtube.com/embed/${clipVid}?autoplay=1&mute=1&controls=0&disablekb=1&fs=0&loop=1&playlist=${clipVid}&modestbranding=1&playsinline=1&rel=0`;
        bgYtEl.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;z-index:2;pointer-events:none;display:none;';
      }
      this.bgMvEl = bgMvEl;
      this.bgYtEl = bgYtEl;
      this.toggleVinylMode = (force) => {
        this.vinylMode = typeof force === 'boolean' ? force : !this.vinylMode;
        vinylStage.style.display = this.vinylMode ? 'flex' : 'none';
        if (bgMvEl) {
          bgMvEl.style.display = this.vinylMode ? 'none' : 'block';
          if (!this.vinylMode) {
            if (Math.abs((bgMvEl.currentTime || 0) - (v.currentTime || 0)) > 1.5) {
              try { bgMvEl.currentTime = v.currentTime || 0; } catch (e) { /* ignore */ }
            }
            if (!v.paused) bgMvEl.play().catch(() => {});
          } else {
            bgMvEl.pause();
          }
        } else if (bgYtEl) {
          bgYtEl.style.display = this.vinylMode ? 'none' : 'block';
          if (!this.vinylMode && !bgYtEl.src) {
            bgYtEl.src = bgYtEl.dataset.clipSrc;
          }
        }
        toggleBtn.textContent = this.vinylMode ? '🎬 Klip Modu' : '💿 Plak Modu';
        toggleBtn.classList.toggle('active', this.vinylMode);
        return this.vinylMode;
      };
      this._setMusicVisualMode = (mode) => this.toggleVinylMode(mode === 'vinyl');
      toggleBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggleVinylMode();
      };
      const children = [v, bgMvEl, bgYtEl, vinylStage].filter(Boolean);
      this.container.replaceChildren(...children);
      const frameParent = this.container.parentElement || this.container;
      frameParent.querySelectorAll('#btn-toggle-vinyl-mode').forEach((b) => b.remove());
      frameParent.append(toggleBtn);
      if (media?.isRaveDJ && Array.isArray(media.mashupTracks) && media.mashupTracks.length >= 2) {
        const trB = media.mashupTracks[1];
        const bAlts = Array.isArray(trB?.altUrls) ? trB.altUrls : [];
        const bProg = bAlts.find((u) => /\.(m4a|mp3|ogg|wav)(\?|$)/i.test(String(u || '')));
        const bSrc = bProg || trB?.url || trB?.audioPreviewUrl || bAlts[0] || '';
        if (bSrc && bSrc !== media.url) {
          const deckB = document.createElement('audio');
          deckB.crossOrigin = 'anonymous';
          deckB.preload = 'auto';
          deckB.loop = true;
          deckB.volume = 0.28;
          this.mashupDeckB = deckB;
          this.container.append(deckB);
          if (/\.m3u8(\?|$)|soundcloud\.cloud|sndcdn\.com/i.test(String(bSrc)) && window.Hls && window.Hls.isSupported()) {
            try {
              const hlsB = new window.Hls({ enableWorker: true, subtitleDisplay: false, enableWebVTT: false });
              this.mashupHlsB = hlsB;
              hlsB.loadSource(bSrc);
              hlsB.attachMedia(deckB);
            } catch (e) {
              deckB.src = bSrc;
            }
          } else {
            deckB.src = bSrc;
          }
          const bpmA = Math.max(70, Math.min(190, Number(media.bpmA || media.mashupTracks?.[0]?.bpm || 124)));
          const bpmB = Math.max(70, Math.min(190, Number(media.bpmB || trB?.bpm || 126)));
          const tempoRatio = Math.max(0.86, Math.min(1.16, bpmA / bpmB));
          try { deckB.preservesPitch = true; deckB.playbackRate = tempoRatio; } catch (_) {}
          const barSec = (60 / bpmA) * 4;
          const cycleSec = Math.max(16, barSec * 8);
          const syncDeckB = () => {
            if (!this.mashupDeckB || this.video !== v) return;
            const ct = Number(v.currentTime || 0);
            const xfade = 0.5 - 0.5 * Math.cos((ct / cycleSec) * Math.PI * 2);
            const gainA = Math.cos(xfade * Math.PI * 0.5);
            const gainB = Math.sin(xfade * Math.PI * 0.5);
            const rawBase = Number.isFinite(Number(this.baseVolume)) ? Number(this.baseVolume) : 80;
            const isDeckMuted = Boolean(v.muted || this.userExplicitMuted || rawBase <= 0);
            const pctA = isDeckMuted ? 0 : Math.min(100, rawBase * Math.max(0.32, gainA));
            const pctB = isDeckMuted ? 0 : Math.min(100, rawBase * Math.max(0.18, gainB * 0.92));
            if (!isIosWebKit()) {
              applyElementVolume(v, pctA, isDeckMuted, { enableDjEq: true });
              setElementBassCutDb(v, xfade > 0.55 ? -11 * ((xfade - 0.55) / 0.45) : 0);
            }
            applyElementVolume(this.mashupDeckB, pctB, isDeckMuted, { enableDjEq: true });
            setElementBassCutDb(this.mashupDeckB, xfade < 0.45 ? -12 * ((0.45 - xfade) / 0.45) : 0);
          };
          this._syncDeckBVolume = syncDeckB;
          v.addEventListener('timeupdate', syncDeckB);
          onV('playing', () => {
            if (this.mashupDeckB && !v.paused) {
              this.mashupDeckB.muted = Boolean(v.muted);
              this.mashupDeckB.play().catch(() => {});
            }
          });
          v.addEventListener('pause', () => { this.mashupDeckB?.pause?.(); });
          v.addEventListener('seeked', () => {
            if (this.mashupDeckB && Number.isFinite(this.mashupDeckB.duration) && this.mashupDeckB.duration > 1) {
              try { this.mashupDeckB.currentTime = (v.currentTime || 0) % this.mashupDeckB.duration; } catch (e) { /* ignore */ }
            }
          });
        }
      }
    } else {
      const frameParent = this.container.parentElement || this.container;
      frameParent.querySelectorAll('#btn-toggle-vinyl-mode').forEach((b) => b.remove());
      if (v.parentElement !== this.container || this.container.childElementCount !== 1) {
        this.container.replaceChildren(v);
      }
    }
    const clearBuf = () => {
      clearTimeout(this.waitTimer);
      if (this.bufferingReported) {
        this.bufferingReported = false;
        this.events.onBuffering?.(false);
      }
    };
    const reportPlay = (native = false) => {
      if (!this.playingReported) {
        this.playingReported = true;
        this.events.onPlay?.(native ? { native: true } : undefined);
      }
    };
    onV('playing', () => {
      clearBuf();
      clearTimeout(this._pipPauseTimer);
      this.autoplayHardBlocked = false;
      this._autoResumeCount = 0;
      const wasPausedWant = !this.wantPlaying;
      const roomExplicitlyPaused = Boolean(state.mesh?.media && !isRoomMediaPlaying(state.mesh.media));
      const inNativeUi = Boolean(v.webkitDisplayingFullscreen || v.webkitPresentationMode === 'fullscreen' || this._inWebkitFs || this.isPiP() || (typeof document !== 'undefined' && document.fullscreenElement === v));
      if (!roomExplicitlyPaused || inNativeUi) {
        this.wantPlaying = true;
      }
      try {
        applyOptimalPipAttributes(v, isAutoPipEnabledForDevice());
      } catch (_) {}
      this._syncAndroidPipState?.(true);
      this._syncNativeIosPip?.(true);
      if (this.bgMvEl && !this.vinylMode) {
        this.bgMvEl.play().catch(() => {});
      }
      if (!v.muted && v.volume > 0) this.events.onUnmuted?.();
      this._requestWakeLock?.();
      this._reportStreamHealth?.(this.currentUrl, true, { latencyMs: Math.max(0, Date.now() - (this.loadedAtMs || Date.now())) });
      reportPlay(wasPausedWant && inNativeUi);
    });
    const onPipChange = () => {
      const nowPip = this.isPiP();
      if (!this._wasInPip && nowPip) {
        this._lastPipEnterAt = Date.now();
      } else if (this._wasInPip && !nowPip) {
        this._lastPipExitAt = Date.now();
      }
      this._wasInPip = nowPip;
      if (nowPip) {
        this.subs?.syncNativeTrackToElement?.(v, true);
        if (this.wantPlaying && v.paused && !v.ended) {
          v.play?.().catch?.(() => {});
        }
      } else {
        this.subs?._disableAllNativeTextTracks?.();
      }
      this.events.onPipChange?.(nowPip);
    };
    onV('enterpictureinpicture', onPipChange);
    onV('leavepictureinpicture', onPipChange);
    onV('webkitpresentationmodechanged', onPipChange);
    if (this._visHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._visHandler);
    }
    if (this._pageHideHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this._pageHideHandler);
    }
    const isBgAudioAllowed = () => {
      try { return localStorage.getItem('vortex_bg_audio') !== 'off'; } catch (_) { return true; }
    };
    this._visHandler = () => {
      if (this._destroyed || this.video !== v) return;
      this._lastVisChangeAt = Date.now();
      if (typeof window !== 'undefined' && window.__kinoxHost?._nativeIosPipActive) return;
      const av = this._activeMediaEl();
      const isMobileOrIos = isIosWebKit() || (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || ''));
      if (document.visibilityState === 'visible') {
        if (typeof window !== 'undefined' && window.__wlGalleryPickerActive) return;
        if (this._hlsStoppedForBg && this.hls) {
          this._hlsStoppedForBg = false;
          try { this.hls.startLoad(Number.isFinite(v.currentTime) && v.currentTime > 0 ? v.currentTime : -1); } catch (_) {}
        }
        if (this.wantPlaying && !this.hasEnded && !this.autoplayHardBlocked && !this._userPausedViaMediaSession && !this.isPiP()) {
          this._autoResumeCount = 0;
          this._requestWakeLock?.();
          if (av && av.paused && !av.ended) this.tryPlay();
        }
      } else if (document.visibilityState === 'hidden') {
        const galleryOpen = Boolean(typeof window !== 'undefined' && window.__wlGalleryPickerActive);
        if (galleryOpen) {
          if (this.hls) {
            try {
              this.hls.stopLoad?.();
              this._hlsStoppedForBg = true;
            } catch (_) {}
          }
          return;
        }
        const bgAudioActive = isBgAudioAllowed() && this.wantPlaying && !this.hasEnded && !this._userPausedViaMediaSession;
        if (bgAudioActive) {
          ensureIosPlaybackAudioSession();
          if (av && av.paused && !av.ended) {
            av.play?.().catch(() => {});
          }
          [140, 420].forEach((ms) => setTimeout(() => {
            if (this._destroyed || this.video !== v || !this.wantPlaying || this.hasEnded || this._userPausedViaMediaSession || (typeof window !== 'undefined' && window.__wlGalleryPickerActive)) return;
            const curAv = this._activeMediaEl();
            if (isBgAudioAllowed() && curAv && curAv.paused && !curAv.ended) {
              ensureIosPlaybackAudioSession();
              curAv.play?.().catch(() => {});
            }
          }, ms));
          this.enterAutoPiP?.('visibilitychange')?.catch?.(() => {});
        }
        if (isMobileOrIos && this.hls && !this.isPiP() && (!bgAudioActive || (av && av.paused))) {
          try {
            this.hls.stopLoad?.();
            this._hlsStoppedForBg = true;
          } catch (_) {}
        }
      }
    };
    this._pageHideHandler = () => {
      if (this._destroyed || this.video !== v) return;
      if (typeof window !== 'undefined' && window.__wlGalleryPickerActive) return;
      if (this.wantPlaying && !this.hasEnded) {
        this.enterAutoPiP?.('pagehide')?.catch?.(() => {});
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._visHandler);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this._pageHideHandler);
    }
    const reportReadyOnce = () => {
      if (!this.isMusic && (v.readyState < 2 || v.videoWidth === 0)) return;
      clearBuf();
      if (!this.readyReported) {
        this.readyReported = true;
        this.events.onReady?.();
      }
    };
    onV('volumechange', () => {
      if (!v.paused && !v.muted && v.volume > 0 && !this.audioUnlocked) {
        this.audioUnlocked = true;
        this.events.onUnmuted?.();
      }
    });
    onV('loadeddata', () => { if (v.readyState >= 2) reportReadyOnce(); });
    onV('canplay', reportReadyOnce);
    onV('canplaythrough', reportReadyOnce);
    onV('seeking', () => {
      this.subs?.clearActiveCue?.();
    });
    onV('seeked', () => {
      if (this.initialSeekPending && v.currentTime >= Math.max(0.5, this.initialSeekPending - 2.5)) {
        this.initialSeekPending = 0;
      }
      this.lastSeekAt = 0;
      clearBuf();
      if (this.bgMvEl) {
        try { this.bgMvEl.currentTime = v.currentTime || 0; } catch (e) { /* ignore */ }
      }
      this.subs.stopDubAudio();
      this.subs?.clearActiveCue?.();
      this.subs.onTimeUpdate(v.currentTime, true);
      // Sarma sonrasında yalnızca ses kanalı atanmamışsa kontrol et (çalışan ses tamponunu ve senkronu koru).
      if (this.hls && (typeof this.hls.audioTrack !== 'number' || this.hls.audioTrack < 0)) {
        try {
          this.subs._applyHlsAudioSelection();
        } catch (err) { /* ignore */ }
      }
      [250, 900].forEach((ms) => setTimeout(() => {
        if (this.video === v && !v.seeking) this.subs.onTimeUpdate(v.currentTime, true);
      }, ms));
      if (this.wantPlaying && v.paused && !v.ended) {
        this.tryPlay();
      } else if (!v.paused) {
        this._syncNativeIosPip?.(true);
      }
    });
    onV('ratechange', () => {
      if (this.video === v && !v.paused) {
        this._syncNativeIosPip?.(true);
      }
    });
    // Viewer Playback Lock: prevent unauthorized viewers from natively pausing/seeking/playing out of turn
    onV('pause', () => {
      if (this._destroyed || this.video !== v || v.ended) return;
      if (typeof window !== 'undefined' && window.__wlGalleryPickerActive) return;
      if (typeof window !== 'undefined' && typeof window.__wlIsLeader === 'function' && !window.__wlIsLeader()) {
        if (this.wantPlaying && !this.autoplayHardBlocked && !(typeof document !== 'undefined' && document.hidden)) {
          setTimeout(() => {
            if (!this._destroyed && this.video === v && this.wantPlaying && v.paused && !v.ended && !(typeof window !== 'undefined' && window.__wlIsLeader?.())) {
              v.play?.().catch?.(() => {});
            }
          }, 90);
        }
      }
    });
    onV('play', () => {
      if (this._destroyed || this.video !== v) return;
      if (typeof window !== 'undefined' && typeof window.__wlIsLeader === 'function' && !window.__wlIsLeader()) {
        if (!this.wantPlaying) {
          try { v.pause(); } catch (_) {}
        }
      }
    });
    onV('seeking', () => {
      if (this._destroyed || this.video !== v) return;
      if (typeof window !== 'undefined' && typeof window.__wlIsLeader === 'function' && !window.__wlIsLeader()) {
        if (Date.now() - (this.lastSeekAt || 0) > 2500 && Number.isFinite(this._lastAuthorizedPos) && Math.abs((v.currentTime || 0) - this._lastAuthorizedPos) > 3.5) {
          try { v.currentTime = this._lastAuthorizedPos; } catch (_) {}
        }
      }
    });
    onV('timeupdate', () => {
      if (this.initialSeekPending && v.currentTime >= Math.max(0.5, this.initialSeekPending - 2.5) && v.readyState >= 2) {
        this.initialSeekPending = 0;
      }
      if (!v.paused && !v.seeking && v.readyState >= 2) {
        clearBuf();
        this._lastAuthorizedPos = v.currentTime;
        if (v.currentTime > 2) {
          this.highestPlayedPos = Math.max(this.highestPlayedPos || 0, v.currentTime);
        }
      }
      if (v.currentTime > 0 && !v.paused && v.readyState >= 2 && (v.videoWidth > 0 || this.isMusic)) reportPlay();
      if (!v.paused && Date.now() - (this._lastNativeIosSyncAt || 0) > 25000) {
        this._syncNativeIosPip?.(true);
      }
      if (typeof document !== 'undefined' && document.hidden && typeof window !== 'undefined') {
        window.__watchlivoBgSyncTick?.();
      }
      if (v.seeking) return;
      if (v.readyState >= 2 && (v.videoWidth > 0 || this.isMusic)) {
        this.subs.onTimeUpdate(v.currentTime);
      } else {
        this.subs?.clearActiveCue?.();
      }
    });
    const notifySubDuration = () => {
      if (this._destroyed || this.video !== v) return;
      const d = Number(v.duration || 0);
      if (Number.isFinite(d) && d > 60) {
        this.subs?.onVideoDurationKnown?.(d);
      }
    };
    onV('loadedmetadata', notifySubDuration);
    onV('durationchange', notifySubDuration);

    this._stopSubFrameLoop?.();
    let subVfcHandle = 0;
    let subRafHandle = 0;
    let subLoopActive = false;
    const stopSubFrameLoop = () => {
      subLoopActive = false;
      if (subVfcHandle && typeof v.cancelVideoFrameCallback === 'function') {
        try { v.cancelVideoFrameCallback(subVfcHandle); } catch (_) {}
      }
      subVfcHandle = 0;
      if (subRafHandle && typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(subRafHandle); } catch (_) {}
      }
      subRafHandle = 0;
    };
    this._stopSubFrameLoop = stopSubFrameLoop;
    const hasActiveSubLoopWork = () => Boolean(this.subs && this.subs.selectedSubId !== 'off' && this.subs.subCues?.length);
    const tickSubFrame = (_now, meta) => {
      subVfcHandle = 0;
      subRafHandle = 0;
      if (!subLoopActive || this._destroyed || this.video !== v || v.paused || v.seeking || !hasActiveSubLoopWork()) {
        subLoopActive = false;
        return;
      }
      if (v.readyState >= 2 && (v.videoWidth > 0 || this.isMusic)) {
        const mediaT = Number.isFinite(meta?.mediaTime) ? meta.mediaTime : v.currentTime;
        this.subs.onTimeUpdate(mediaT);
      } else {
        this.subs?.clearActiveCue?.();
      }
      scheduleSubFrame();
    };
    const scheduleSubFrame = () => {
      if (!subLoopActive || this._destroyed || this.video !== v || v.paused || v.seeking || !hasActiveSubLoopWork()) {
        subLoopActive = false;
        return;
      }
      if (typeof v.requestVideoFrameCallback === 'function') {
        subVfcHandle = v.requestVideoFrameCallback(tickSubFrame);
      } else if (typeof requestAnimationFrame === 'function') {
        subRafHandle = requestAnimationFrame(tickSubFrame);
      }
    };
    const startSubFrameLoop = () => {
      if (subLoopActive || this._destroyed || this.video !== v || v.paused || !hasActiveSubLoopWork()) return;
      subLoopActive = true;
      scheduleSubFrame();
    };
    this._startSubFrameLoop = startSubFrameLoop;
    onV('playing', startSubFrameLoop);
    onV('play', startSubFrameLoop);
    onV('seeked', startSubFrameLoop);
    onV('pause', stopSubFrameLoop);
    onV('ended', stopSubFrameLoop);

    clearInterval(this.subTickTimer);
    this.subTickTimer = setInterval(() => {
      if (this._destroyed || !this.video || this.video.paused || this.video.seeking) return;
      if (this.video.readyState < 2 || (!this.isMusic && this.video.videoWidth === 0)) {
        this.subs?.clearActiveCue?.();
        return;
      }
      // Keep gentle fallback tick for hidden tab / PiP / TTS when rAF/rVFC is throttled
      if (hasActiveSubLoopWork()) {
        if (!subLoopActive && !(typeof document !== 'undefined' && document.hidden)) {
          startSubFrameLoop();
        } else if (!subLoopActive || (typeof document !== 'undefined' && document.hidden)) {
          this.subs.onTimeUpdate(this.video.currentTime);
        }
      }
    }, 350);
    this.hasEnded = false;
    const fireEndedOnce = () => {
      if (this.hasEnded) return;
      this.hasEnded = true;
      this.wantPlaying = false;
      clearTimeout(this.resumeTimer);
      clearTimeout(this.watchdogTimer);
      try { this.bgMvEl?.pause(); } catch (e) { /* ignore */ }
      this.subs.stopDubAudio();
      this.events.onEnded?.();
    };
    onV('webkitbeginfullscreen', () => {
      this._inWebkitFs = true;
      this._lastFsChangeAt = Date.now();
      this._lastFsEnterAt = Date.now();
    });
    onV('webkitendfullscreen', () => {
      this._inWebkitFs = false;
      this._lastFsChangeAt = Date.now();
      this._lastFsExitAt = Date.now();
    });
    onV('pause', () => {
      if (this._destroyed || this.video !== v) return;
      if (this._suppressInlinePauseOnce || (typeof window !== 'undefined' && window.__kinoxHost?._nativeIosPipActive) || this._iosPipActive) {
        this._suppressInlinePauseOnce = false;
        return;
      }
      this.playingReported = false;
      this.subs.stopDubAudio();
      try { this.bgMvEl?.pause(); } catch (e) { /* ignore */ }
      const dur = Number(v.duration || 0);
      if (v.ended || (Number.isFinite(dur) && dur > 20 && v.currentTime >= dur - 0.45)) {
        fireEndedOnce();
        return;
      }
      if (!this.isPiP() && !this.wantPlaying) {
        try { window.Android?.setVideoPlaying?.(false, v.videoWidth || 16, v.videoHeight || 9); } catch (_) {}
        this._syncNativeIosPip?.(false);
      }
      const recentSeek = Boolean(this.lastSeekAt && Date.now() - this.lastSeekAt < 2500);
      const exitingWebkitFs = Boolean(this._lastFsExitAt && Date.now() - this._lastFsExitAt < 1200);
      const exitingPipNow = Boolean(this._lastPipExitAt && Date.now() - this._lastPipExitAt < 1200);
      const enteringPipNow = Boolean(this._lastPipEnterAt && Date.now() - this._lastPipEnterAt < 1500);
      const visJustChanged = Boolean(this._lastVisChangeAt && Date.now() - this._lastVisChangeAt < 1500);
      const inNativePlayerUi = Boolean(
        v.webkitDisplayingFullscreen
        || v.webkitPresentationMode === 'fullscreen'
        || this._inWebkitFs
        || this.isPiP()
        || (typeof document !== 'undefined' && (document.fullscreenElement === v || document.webkitFullscreenElement === v))
      );
      const isHiddenNow = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if ((enteringPipNow || visJustChanged || isHiddenNow) && this.wantPlaying && !this._userPausedViaMediaSession) {
        if (isBgAudioAllowed() || this.isPiP() || this.isMusic) {
          [140, 420].forEach((ms) => setTimeout(() => {
            const av = this._activeMediaEl();
            if (this.video === v && this.wantPlaying && !this._userPausedViaMediaSession && av && av.paused && !av.ended) {
              ensureIosPlaybackAudioSession();
              av.play?.().catch?.(() => {});
            }
          }, ms));
        }
        return;
      }
      if (inNativePlayerUi && !exitingWebkitFs && !exitingPipNow && !visJustChanged && !v.seeking && v.readyState >= 2) {
        const wasWantPlaying = this.wantPlaying;
        this.wantPlaying = false;
        clearTimeout(this.resumeTimer);
        clearTimeout(this._pipPauseTimer);
        this._pipPauseTimer = setTimeout(() => {
          if (this._destroyed || this.video !== v || !v.paused || v.ended || v.seeking) return;
          const leftPip = Boolean(this._lastPipExitAt && Date.now() - this._lastPipExitAt < 1400);
          const leftFs = Boolean(this._lastFsExitAt && Date.now() - this._lastFsExitAt < 1400);
          const enteredPip = Boolean(this._lastPipEnterAt && Date.now() - this._lastPipEnterAt < 1600);
          const visFlip = Boolean(this._lastVisChangeAt && Date.now() - this._lastVisChangeAt < 1600);
          const stillNativeUi = Boolean(
            v.webkitDisplayingFullscreen
            || v.webkitPresentationMode === 'fullscreen'
            || this._inWebkitFs
            || this.isPiP()
            || (typeof document !== 'undefined' && (document.fullscreenElement === v || document.webkitFullscreenElement === v))
          );
          if (leftPip || leftFs || enteredPip || visFlip || !stillNativeUi) {
            if (wasWantPlaying) this.wantPlaying = true;
            if (this.wantPlaying && !this.autoplayHardBlocked) {
              const av = this._activeMediaEl();
              if (this.isPiP() && av) av.play?.().catch?.(() => {});
              else if (typeof document === 'undefined' || document.visibilityState === 'visible') this.tryPlay();
            }
            return;
          }
          this.wantPlaying = false;
          clearTimeout(this.resumeTimer);
          this._syncNativeIosPip?.(false);
          this.events.onPause?.({ userFullscreenPause: true });
        }, 160);
        return;
      }
      if (this.wantPlaying && !this.hasEnded && !v.ended) {
        clearTimeout(this.resumeTimer);
        const isHiddenNonPip = typeof document !== 'undefined' && document.visibilityState === 'hidden' && !this.isPiP() && !this.isMusic && !isBgAudioAllowed();
        if (isHiddenNonPip || this.autoplayHardBlocked || this._userPausedViaMediaSession || (typeof window !== 'undefined' && window.__wlGalleryPickerActive)) return;
        const nowMs = Date.now();
        if (nowMs - (this._lastAutoResumeWindowAt || 0) > 4500) {
          this._autoResumeCount = 0;
          this._lastAutoResumeWindowAt = nowMs;
        }
        if (this._autoResumeCount >= 2 && !v.seeking && !recentSeek) {
          this.events.onPause?.();
          return;
        }
        this._autoResumeCount += 1;
        const delayMs = (v.seeking || recentSeek || v.readyState < 3) ? 380 : (this._autoResumeCount > 1 ? 720 : 240);
        this.resumeTimer = setTimeout(() => {
          if (this.video === v && this.wantPlaying && !this.hasEnded && !this.autoplayHardBlocked && v.paused && !v.ended && !v.seeking) {
            this.tryPlay();
          }
        }, delayMs);
        return;
      }
      this.events.onPause?.();
    });
    onV('waiting', () => {
      clearTimeout(this.waitTimer);
      this.waitTimer = setTimeout(() => {
        if (this.video && !this.video.paused && this.video.readyState < 2 && !this.bufferingReported) {
          this.bufferingReported = true;
          this.events.onBuffering?.(true);
        }
        // Trigger YouTube-style ABR downshift when playback stalls >1.8s outside a fresh user seek
        const recentSeek = Boolean(this.lastSeekAt && Date.now() - this.lastSeekAt < 5000);
        if (this.video === v && this.wantPlaying && !v.paused && !v.seeking && !recentSeek && v.readyState < 3) {
          const bufAhead = this._getBufferAheadSec();
          if (bufAhead < 2.2) {
            if (this.hls && this.abr) {
              const curLvl = this.hls.currentLevel >= 0 ? this.hls.currentLevel : (this.hls.loadLevel ?? -1);
              this._applyAbrDecision(this.abr.handleStall({ reason: 'waiting', bufAheadSec: bufAhead, currentHlsLevel: curLvl }));
            } else if (this.useNativeHls) {
              this._handleNativeHlsStall('waiting');
            }
          }
        }
      }, 1500);
    });
    onV('ended', fireEndedOnce);
    const is30sPreviewUrl = (u) => /AudioPreview|Video211|mzaf_|mzvf_|p\.scdn\.co\/mp3-preview/i.test(String(u || ''));
    const isDrmUrl = (u) => /\/(?:cbcs|cenc)\//i.test(String(u || ''));
    const decUrlSafe = (u) => {
      const s = String(u || '');
      try { return decodeURIComponent(s); } catch (_) { return s; }
    };
    const isHevcUrl = (u) => {
      const rawU = String(u || '');
      const decU = decUrlSafe(rawU);
      return /\/resource\/h265\/|[/_.-](?:h265|hevc)(?:[/_.-?]|\.mp4|$)/i.test(rawU) || /\/resource\/h265\/|[/_.-](?:h265|hevc)(?:[/_.-?]|\.mp4|$)/i.test(decU);
    };
    const canBrowserPlayHevc = Boolean(
      v.canPlayType?.('video/mp4; codecs="hev1.1.6.L93.B0"') ||
      v.canPlayType?.('video/mp4; codecs="hvc1.1.6.L93.B0"')
    );
    const isDemoTestUrl = (u) => /unified-streaming\.com|tears-of-steel|test-streams\.mux\.dev|shaka-demo-assets|angel-one|nexa-banned|nexa\.mov\/|aHR0cHM6Ly9kZW1vLnVuaWZpZWQtc3RyZWFtaW5n|aHR0cHM6Ly90ZXN0LXN0cmVhbXMubXV4|aHR0cHM6Ly9zdG9yYWdlLmdvb2dsZWFwaXMuY29tL3NoYWth/i.test(decUrlSafe(u));
    this.subs._loadMediaSyncPrefs?.(media);
    const resolvedInitAud = (!this.isMusic && this.subs?.resolveInitialAudioTrack)
      ? this.subs.resolveInitialAudioTrack(media)
      : null;
    const prefAudio = (resolvedInitAud && resolvedInitAud.url && !isDemoTestUrl(resolvedInitAud.url))
      ? resolvedInitAud
      : ((!this.isMusic && Array.isArray(media.audioTracks))
        ? media.audioTracks.find((t) => t.mode === 'stream' && (t.audioLang || t.targetLang || t.lang) && (t.id === this.subs.selectedAudioId || t.targetLang === this.subs.selectedAudioId || t.lang === this.subs.selectedAudioId || t.audioLang === this.subs.selectedAudioId) && t.url && !isDemoTestUrl(t.url))
        : null);
    const seenUrls = new Set();
    const alts = [];
    const primaryIsPlayableFull = Boolean(media.url && !is30sPreviewUrl(media.url) && !isDrmUrl(media.url));
    const normDedupeKey = (u) => {
      const raw = String(u || '').trim();
      if (!raw) return '';
      const mSid = raw.match(/[?&]sid=([^&#]+)/);
      if (mSid && (raw.includes('/api/rave/stream') || raw.includes('/api/rave/stream_manifest') || raw.includes('/api/rave/stream_chunk'))) {
        const mAud = raw.match(/[?&]aud=([^&#]+)/);
        const mMaxH = raw.match(/[?&]max_h=([^&#]+)/);
        const mLow = raw.match(/[?&]low_start=([^&#]+)/);
        const mProxy = raw.match(/[?&]proxy_segs=([^&#]+)/);
        const mRc = raw.match(/[?&]rc=([^&#]+)/);
        const mAbrLow = raw.match(/[?&]abr_low=([^&#]+)/);
        return `sid:${mSid[1]}${mAud ? `:aud:${mAud[1]}` : ''}${mMaxH ? `:maxh:${mMaxH[1]}` : ''}${mLow ? `:low:${mLow[1]}` : ''}${mProxy ? `:ps:${mProxy[1]}` : ''}${mRc ? `:rc:${mRc[1]}` : ''}${mAbrLow ? `:abrl:${mAbrLow[1]}` : ''}`;
      }
      return raw.replace(/&ext=\.m3u8\b/i, '');
    };
    const pushAlt = (u) => {
      const s = String(u || '').trim();
      const k = normDedupeKey(s);
      if (!s || !k || isDrmUrl(s) || isDemoTestUrl(s) || (!canBrowserPlayHevc && isHevcUrl(s)) || /youtube\.com\/watch|youtu\.be\//i.test(s) || seenUrls.has(k)) return;
      if (this.isMusic && is30sPreviewUrl(s) && primaryIsPlayableFull) return;
      seenUrls.add(k);
      alts.push(s);
    };
    const rawInitialUrl = (!isDemoTestUrl(prefAudio?.url) && prefAudio?.url) || (!isDemoTestUrl(media.url) && media.url) || '';
    if (rawInitialUrl && !isDrmUrl(rawInitialUrl) && (canBrowserPlayHevc || !isHevcUrl(rawInitialUrl))) {
      seenUrls.add(normDedupeKey(rawInitialUrl));
    }
    const prefLang = prefAudio?.audioLang || prefAudio?.lang || '';
    if (prefLang && Array.isArray(media.audioTracks)) {
      for (const t of media.audioTracks) {
        if (t?.mode === 'stream' && t?.url && (t.audioLang === prefLang || t.lang === prefLang)) pushAlt(t.url);
      }
    }
    if (media.url && media.url !== rawInitialUrl) pushAlt(media.url);
    for (const u of (media.altUrls || [])) pushAlt(u);
    if (Array.isArray(media.servers)) {
      for (const srv of media.servers) if (srv?.url) pushAlt(srv.url);
    }
    if (Array.isArray(media.audioTracks)) {
      for (const t of media.audioTracks) if (t?.mode === 'stream' && t?.url) pushAlt(t.url);
    }
    alts.sort((a, b) => (isHevcUrl(a) ? 1 : 0) - (isHevcUrl(b) ? 1 : 0));
    this._pushFallbackAlt = pushAlt;

    this._userLockedAudioUrl = '';
    let nativeAltIdx = 0;
    let triedProxySegs = false;
    const urlLoadCounts = new Map();
    const extractStreamSid = (u) => {
      const m = String(u || '').match(/[?&]sid=([^&#]+)/);
      return m ? m[1] : '';
    };
    const isAltAudioMismatch = (candUrl) => {
      if (!this._userLockedAudioUrl || !Array.isArray(this.subs?.audioTracks)) return false;
      const lockedKey = normDedupeKey(this._userLockedAudioUrl);
      const candKey = normDedupeKey(candUrl);
      if (!lockedKey || !candKey || lockedKey === candKey) return false;
      const lockedTrk = this.subs.audioTracks.find((t) => t?.url && normDedupeKey(t.url) === lockedKey);
      const candTrk = this.subs.audioTracks.find((t) => t?.url && normDedupeKey(t.url) === candKey);
      if (lockedTrk && candTrk) {
        const lLang = lockedTrk.audioLang || lockedTrk.lang || lockedTrk.id;
        const cLang = candTrk.audioLang || candTrk.lang || candTrk.id;
        if (lLang && cLang && lLang !== cLang) return true;
      }
      return false;
    };
    const isExpiredSignedStreamUrl = (u) => {
      const s = String(u || '');
      if (!/\/api\/rave\/stream/i.test(s)) return false;
      const m = s.match(/[?&]sig=[a-f0-9]+\.(\d{9,12})(?:&|$)/i);
      if (!m) return false;
      const expSec = Number(m[1]);
      return Number.isFinite(expSec) && expSec > 1e9 && expSec <= Math.floor(Date.now() / 1000) + 20;
    };

    const popNextFallbackAlt = () => {
      const curSid = extractStreamSid(this.currentUrl);
      let deferredIdx = -1;
      while (nativeAltIdx < alts.length) {
        const idx = nativeAltIdx++;
        const cand = alts[idx];
        if (!cand || isAltAudioMismatch(cand) || isExpiredSignedStreamUrl(cand)) continue;
        const candSid = extractStreamSid(cand);
        if (curSid && candSid && candSid === curSid) {
          if (deferredIdx < 0) deferredIdx = idx;
          continue;
        }
        return cand;
      }
      if (deferredIdx >= 0) {
        const sameCand = alts[deferredIdx];
        alts[deferredIdx] = '';
        return (sameCand && !isExpiredSignedStreamUrl(sameCand)) ? sameCand : '';
      }
      return '';
    };
    let initialCandidate = (rawInitialUrl && !isDrmUrl(rawInitialUrl) && !isDemoTestUrl(rawInitialUrl)) ? rawInitialUrl : '';
    if (initialCandidate && isHevcUrl(initialCandidate)) {
      if (!canBrowserPlayHevc) {
        initialCandidate = alts.length > 0 ? alts.shift() : '';
      } else if (alts.length > 0 && !isHevcUrl(alts[0])) {
        const promoted = alts.shift();
        alts.push(initialCandidate);
        initialCandidate = promoted;
      }
    }
    const url = initialCandidate || (alts[nativeAltIdx++] || '') || ((!isDrmUrl(media.url) && !isDemoTestUrl(media.url) && (canBrowserPlayHevc || !isHevcUrl(media.url))) ? String(media.url || '') : '');
    this.currentUrl = url;
    this._currentIsDirectProxy = Boolean(/\/api\/rave\//i.test(String(url || '')));
    if (this.isMusic) {
      const wantClip = !media.live && media.musicMode === 'video' && Boolean(this.bgMvEl || this.bgYtEl || !isAudioOnlyUrl(url));
      this._setMusicVisualMode?.(wantClip ? 'clip' : ((media.live || isAudioOnlyUrl(url)) ? 'vinyl' : 'clip'));
    }
    this.subs.initForMedia(media, { skipInitialStreamSwitch: true });
    if (!this.isMusic && !media.live && (media.mediaType === 'tv' || media.mediaType === 'movie') && media.origLang !== 'tr' && !this._hasTrDubStream(media)) {
      this._runBackgroundDubSearch(media, dubSearchSeq, v).catch(() => {});
    }

    let triedHlsFallback = false;
    const isHls = isUrlHls(url) || media.provider === 'hls' || media.streamType === 'hls';
    const hasHlsCandidate = isHls || alts.some((au) => isUrlHls(au));
    const canNativeHls = Boolean(v.canPlayType('application/vnd.apple.mpegurl') || v.canPlayType('application/x-mpegURL'));
    if (isHls && !window.Hls && (!isIosWebKit() || !canNativeHls)) {
      await ensureHlsJs(2800);
      if (this._destroyed || this.video !== v) return;
    } else if (hasHlsCandidate && !window.Hls && (!isIosWebKit() || !canNativeHls)) {
      ensureHlsJs(2800).catch(() => {});
    }
    const canHlsJsNow = () => Boolean(window.Hls && window.Hls.isSupported());
    const isApple = isIosWebKit() || (/Apple/i.test(navigator.vendor || '') && (/iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)));
    let useNativeHls = isHls && canNativeHls && (isApple || !canHlsJsNow());
    this._isApple = isApple;
    this._canAppleMseHls = false;
    this.useNativeHls = useNativeHls;
    const withProxySegs = (u) => {
      const s = String(u || '');
      if (!/\/api\/rave\/stream(?:\?|_manifest\?|-proxy\/)/i.test(s) || s.includes('proxy_segs=1')) return u;
      return s.includes('&ext=.m3u8')
        ? s.replace('&ext=.m3u8', '&proxy_segs=1&ext=.m3u8')
        : `${s}${s.includes('?') ? '&' : '?'}proxy_segs=1`;
    };
    this._withProxySegs = withProxySegs;

    let lastLiveRefreshAt = 0;
    const handleExhaustedCandidates = async (srcUrl, doneCb, opts = null) => {
      const proxied = withProxySegs(srcUrl || this.currentUrl);
      if (!opts?.skipProxySegs && !isExpiredSignedStreamUrl(srcUrl || this.currentUrl) && !triedProxySegs && proxied && proxied !== (srcUrl || this.currentUrl)) {
        triedProxySegs = true;
        loadCandidateUrl(proxied, doneCb);
        return;
      }
      const nowRefreshMs = Date.now();
      if ((nowRefreshMs - lastLiveRefreshAt > 60000) && !this.isMusic && !media?.live && (media?.tmdbId || media?.imdbId || media?.title)) {
        lastLiveRefreshAt = nowRefreshMs;
        try {
          const stripEpSuffix = (s) => String(s || '').replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim();
          const cleanDisp = stripEpSuffix(media.seriesTitle || media.title || '');
          const cleanOrig = stripEpSuffix(media.originalTitle || cleanDisp || media.title || '');
      let audPrefExhausted = '';
      try {
        const rawAudP = String(this.subs?.userAudioPref || localStorage.getItem('vortex_audio_lang') || localStorage.getItem('vortex_audio_proxy_pref') || '').trim().toLowerCase();
        if (rawAudP === 'orig' || rawAudP.startsWith('orig-')) audPrefExhausted = 'orig';
        else if (rawAudP === 'tr' || rawAudP === 'tr-dub' || rawAudP.startsWith('tr-dub-')) audPrefExhausted = 'tr';
      } catch (_) {}
      const qs = new URLSearchParams({
            id: String(media.id || ''),
            provider: String(media.catalogProvider || media.provider || 'cinema'),
            title: cleanOrig || cleanDisp,
            originalTitle: cleanOrig,
            displayTitle: cleanDisp,
            year: String(media.year || ''),
            tmdbId: String(media.tmdbId || ''),
            imdbId: String(media.imdbId || ''),
            origLang: String(media.origLang || ''),
            aud: audPrefExhausted,
            sourceUrl: String(media.officialUrl || media.sourceUrl || ''),
            mediaType: String(media.mediaType || 'movie'),
            season: String(media.season || 1),
            episode: String(media.episode || 1),
            refresh: '1',
          });
          const fresh = await api(`/api/rave/resolve-catalog?${qs.toString()}`, { timeout: 12000 });
          if (this.video === v && fresh && fresh.url) {
            if (Array.isArray(fresh.servers) && fresh.servers.length) media.servers = fresh.servers;
            if (Array.isArray(fresh.altUrls) && fresh.altUrls.length) media.altUrls = fresh.altUrls;
            if (fresh.imdbId && !media.imdbId) media.imdbId = fresh.imdbId;
            if (fresh.origLang && !media.origLang) media.origLang = fresh.origLang;
            if (Array.isArray(fresh.audioTracks) && fresh.audioTracks.length) {
              media.audioTracks = fresh.audioTracks;
              if (this.subs) {
                this.subs.audioTracks = [...fresh.audioTracks];
              }
            }
            if (Array.isArray(fresh.subtitleTracks) && fresh.subtitleTracks.length) {
              const mergedSubs = this.subs?._dedupeSubtitleTrackIds
                ? this.subs._dedupeSubtitleTrackIds([...(this.subs.subtitleTracks || []), ...fresh.subtitleTracks])
                : fresh.subtitleTracks;
              media.subtitleTracks = mergedSubs;
              if (this.subs) this.subs.subtitleTracks = mergedSubs;
            }
            const freshList = [fresh.url, ...(fresh.altUrls || []), ...((fresh.servers || []).map((s) => s?.url))].filter(Boolean);
            const rcStamp = Date.now();
            const withRefreshBust = (u) => {
              const s = String(u || '').trim();
              if (!s || !/\/api\/rave\/stream/i.test(s)) return s;
              const cleaned = s.replace(/([?&])rc=\d+(&?)/g, (_m, p1, p2) => (p1 === '?' && p2 ? '?' : (p2 ? p1 : '')));
              return cleaned.includes('&ext=.m3u8')
                ? cleaned.replace('&ext=.m3u8', `&rc=${rcStamp}&ext=.m3u8`)
                : `${cleaned}${cleaned.includes('?') ? '&' : '?'}rc=${rcStamp}`;
            };
            const prevLen = alts.length;
            const localFreshSeen = new Set();
            for (const fu of freshList) {
              const busted = withRefreshBust(fu);
              if (busted && !localFreshSeen.has(busted)) {
                localFreshSeen.add(busted);
                seenUrls.add(busted);
                alts.push(busted);
              }
            }
            const addedAny = alts.length > prevLen;
            if (addedAny) {
              triedProxySegs = false;
              nativeAltIdx = prevLen;
              loadCandidateUrl(alts[nativeAltIdx++], doneCb, null, { allowRetry: true });
              return;
            }
          }
        } catch (err) { /* ignore and fall through */ }
      }
      // v301: If browser is currently offline, wait for connectivity to return and resume cleanly instead of flashing "Oynatıcı hatası".
      if (typeof navigator !== 'undefined' && navigator.onLine === false && this.currentUrl) {
        if (!this._waitingOnlineResume) {
          this._waitingOnlineResume = true;
          const retryUrl = this.currentUrl;
          const onBackOnline = () => {
            this._waitingOnlineResume = false;
            window.removeEventListener('online', onBackOnline);
            if (this._destroyed || this.video !== v) return;
            const posBack = Math.max(this.getTime() || 0, this.highestPlayedPos || 0);
            if (posBack >= 1) {
              this.initialSeekPending = posBack;
              this.lastSeekTarget = posBack;
              this.lastSeekAt = Date.now();
            }
            loadCandidateUrl(retryUrl, doneCb, null, { allowRetry: true });
          };
          onWin('online', onBackOnline, { once: true });
        }
        return;
      }
      // v297/v301: Never show permanent "Akış yüklenemedi" if a stream had already been playing smoothly and hit a transient 5xx/resource hiccup — auto-retry same URL at saved position up to 3x!
      const resumePos = Math.max(this.getTime() || 0, this.highestPlayedPos || 0);
      if (resumePos >= 10 && this.currentUrl && (this._midMovieFinalRetries || 0) < 3) {
        this._midMovieFinalRetries = (this._midMovieFinalRetries || 0) + 1;
        const retryUrl = this.currentUrl;
        setTimeout(() => {
          if (this._destroyed || this.video !== v) return;
          this.initialSeekPending = resumePos;
          this.lastSeekTarget = resumePos;
          this.lastSeekAt = Date.now();
          loadCandidateUrl(retryUrl, doneCb, null, { allowRetry: true });
        }, 2000 * this._midMovieFinalRetries);
        return;
      }
      clearBuf();
      this.events.onError?.('Akış yüklenemedi');
      doneCb?.();
    };

    let _lastInitSeekAttemptAt = 0;
    let _initSeekAttempts = 0;
    const clearInitSeekListeners = () => {
      this.initialSeekPending = 0;
      _initSeekAttempts = 0;
      if (v._wlInitSeekFn) {
        ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'durationchange'].forEach((evName) => {
          v.removeEventListener(evName, v._wlInitSeekFn);
        });
        v._wlInitSeekFn = null;
      }
      if (v._wlInitSeekedFn) {
        v.removeEventListener('seeked', v._wlInitSeekedFn);
        v._wlInitSeekedFn = null;
      }
      v._wlInitSeekBound = false;
    };
    const onInitSeeked = () => {
      if (this.video !== v || !(this.initialSeekPending >= 0.5)) return;
      const curT = Number(v.currentTime || 0);
      if (Math.abs(curT - this.initialSeekPending) <= 3.0) {
        clearInitSeekListeners();
      }
    };
    const enforceInitialSeek = () => {
      if (this.video !== v || !(this.initialSeekPending >= 0.5)) {
        clearInitSeekListeners();
        return;
      }
      if (_initSeekAttempts >= 3 || (!v.paused && Date.now() - (this.loadedAtMs || 0) > 20000)) {
        clearInitSeekListeners();
        return;
      }
      if (this.hls && !this.useNativeHls && v.readyState < 2) return;
      if (v.seeking || v.readyState < 1) return;
      if (this.useNativeHls && v.seekable && v.seekable.length === 0) return;
      const targetPos = this.initialSeekPending;
      const curT = Number(v.currentTime || 0);
      if (Math.abs(curT - targetPos) <= 2.5) {
        if (v.readyState >= 2 || v.paused) clearInitSeekListeners();
        return;
      }
      // Wait >= 2500ms between retries so we NEVER abort an in-flight 1-2s HLS segment seek on mobile
      const nowMs = Date.now();
      if (_lastInitSeekAttemptAt && nowMs - _lastInitSeekAttemptAt < 2500) return;
      _lastInitSeekAttemptAt = nowMs;
      _initSeekAttempts += 1;
      try {
        if (this.hls && this.hls.config) {
          this.hls.config.startPosition = targetPos;
        }
        v.currentTime = targetPos;
      } catch (e) { /* ignore */ }
    };
    const bindInitSeekIfNeeded = () => {
      if (this.initialSeekPending >= 0.5 && !v._wlInitSeekBound) {
        v._wlInitSeekBound = true;
        _initSeekAttempts = 0;
        _lastInitSeekAttemptAt = 0;
        v._wlInitSeekFn = enforceInitialSeek;
        v._wlInitSeekedFn = onInitSeeked;
        ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'durationchange'].forEach((evName) => {
          v.addEventListener(evName, enforceInitialSeek);
        });
        v.addEventListener('seeked', onInitSeeked);
      }
    };
    this._enforceInitialSeekFn = enforceInitialSeek;
    this._bindInitSeekIfNeeded = bindInitSeekIfNeeded;
    this._clearInitSeekListeners = clearInitSeekListeners;
    this.clearPrimaryInitSeek = clearInitSeekListeners;

    const loadCandidateUrl = (nextUrl, doneCb, overrideResumePos = null, opts = null) => {
      if (!nextUrl || this._destroyed || this.video !== v) return;
      if (!opts?.allowExpired && isExpiredSignedStreamUrl(nextUrl)) {
        const nonExpAlt = popNextFallbackAlt();
        if (nonExpAlt) {
          loadCandidateUrl(nonExpAlt, doneCb, overrideResumePos, opts);
        } else {
          handleExhaustedCandidates(nextUrl, doneCb, { skipProxySegs: true });
        }
        return;
      }
      if (!String(nextUrl).includes('proxy_segs=1')) this._switchedToProxySegs = false;
      const candCountKey = normDedupeKey(nextUrl) || String(nextUrl);
      const nowLoadCntMs = Date.now();
      if (opts?.isUserSwitch) {
        this._userLockedAudioUrl = nextUrl;
        urlLoadCounts.set(candCountKey, { count: 1, ts: nowLoadCntMs });
      } else if (opts?.allowRetry) {
        urlLoadCounts.set(candCountKey, { count: 1, ts: nowLoadCntMs });
      } else {
        const prevEntry = urlLoadCounts.get(candCountKey);
        const withinWin = prevEntry && (nowLoadCntMs - prevEntry.ts < 30000);
        const nextCnt = withinWin ? (prevEntry.count + 1) : 1;
        if (withinWin && prevEntry.count >= 2) {
          clearBuf();
          const nextAlt = popNextFallbackAlt();
          if (nextAlt) {
            loadCandidateUrl(nextAlt, doneCb);
          } else {
            handleExhaustedCandidates(nextUrl, doneCb);
          }
          return;
        }
        urlLoadCounts.set(candCountKey, { count: nextCnt, ts: withinWin ? prevEntry.ts : nowLoadCntMs });
      }
      const expT = expectedPosition(state.mesh?.media);
      const liveVTime = Number(v.currentTime || 0);
      const curNow = (v.readyState >= 1 && Number.isFinite(liveVTime) && liveVTime > 0.5)
        ? liveVTime
        : Math.max(Number(this.getTime() || 0), Number(this.highestPlayedPos || 0));
      const baseResumePos = curNow > 0.5 ? curNow : ((Number.isFinite(expT) && expT > 0.5) ? expT : (startAt || 0));
      let resumePos = (Number.isFinite(overrideResumePos) && overrideResumePos >= 0.5) ? overrideResumePos : baseResumePos;
      const knownMediaDur = Number(media?.duration || 0);
      if (knownMediaDur > 10 && resumePos >= knownMediaDur - 1.5) {
        resumePos = 0;
      }
      this._hlsKnownDuration = 0;
      this._clampedOvershootForUrl = '';
      this.highestPlayedPos = resumePos;
      if (resumePos >= 0.5) {
        this.lastSeekTarget = resumePos;
        this.lastSeekAt = Date.now();
        this.initialSeekPending = resumePos;
        this.loadedAtMs = Date.now();
      } else {
        this.initialSeekPending = 0;
      }
      const canonStreamUrl = (u) => {
        const raw = String(u || '').trim();
        if (!raw) return '';
        try {
          const parsed = new URL(raw, typeof location !== 'undefined' ? location.origin : 'https://watchlivo.online');
          for (const k of ['rc', 'start', 'max_h', 'abr_low', 'low_start', 'no_sub', 'proxy_segs']) parsed.searchParams.delete(k);
          return `${parsed.origin}${parsed.pathname}?${parsed.searchParams.toString()}`.replace(/\?$/, '');
        } catch (_) {
          return raw.replace(/([?&])(rc|start|max_h|abr_low|low_start|no_sub|proxy_segs)=[^&#]*(&?)/gi, (_m, p1, _k, p3) => (p1 === '?' && p3 ? '?' : (p3 ? p1 : ''))).replace(/[?&]$/, '');
        }
      };
      const prevCandUrl = this.currentUrl || '';
      this.currentUrl = nextUrl;
      this._currentIsDirectProxy = Boolean(/\/api\/rave\//i.test(String(nextUrl || '')));
      this._zeroDimPlayStartAt = 0;
      this._lastVideoFreezeFrames = -1;
      this._videoFreezeStartPos = -1;
      this._videoFreezeStrikes = 0;
      this._lastVideoRecoverAt = 0;
      this._lastAudioDecodedBytes = -1;
      this._audioSeenDecodedBytes = false;
      this._audioSilentStartPos = -1;
      this._audioFreezeStartPos = -1;
      this._audioFreezeStrikes = 0;
      this._audStarveTicks = 0;
      this._lastAudioRecoverAt = 0;
      this._hlsQuotaFlushes = 0;
      this._seekingSinceMs = 0;
      if (prevCandUrl && nextUrl && canonStreamUrl(prevCandUrl) !== canonStreamUrl(nextUrl)) {
        this.subs?.resetStreamAudioBindings?.();
      }
      this.subs?.onStreamFallbackUrl?.(nextUrl);
      if (!opts?.isUserSwitch && prevCandUrl && nextUrl && canonStreamUrl(prevCandUrl) !== canonStreamUrl(nextUrl)) {
        this.events?.onStreamFallback?.({ url: nextUrl, prevUrl: prevCandUrl });
      }
      const effNativeHls = Boolean(useNativeHls || this.useNativeHls);
      syncVideoCors(nextUrl, effNativeHls && isUrlHls(nextUrl));
      if (this.isMusic) {
        this._setMusicVisualMode?.(isAudioOnlyUrl(nextUrl) ? 'vinyl' : 'clip');
        if (isIosWebKit() && isAudioOnlyUrl(nextUrl)) {
          this._ensureIosPipStandby?.(nextUrl);
        }
      }
      bindInitSeekIfNeeded();
      const restorePosOnLoad = () => {
        if (this.video !== v) return;
        enforceInitialSeek();
        doneCb?.();
      };
      if (isUrlHls(nextUrl)) {
        const allowHlsJsHere = canHlsJsNow() && !effNativeHls && (!isApple || !canNativeHls || Boolean(this._canAppleMseHls) || Boolean(this._forceIosMseInline));
        if (allowHlsJsHere) {
          if (isApple) this._ensureIosPipStandby?.(nextUrl);
          attachHlsJs(nextUrl, doneCb, resumePos);
          return;
        }
        if (!canNativeHls && !effNativeHls) {
          const nextAlt = popNextFallbackAlt();
          if (nextAlt) {
            loadCandidateUrl(nextAlt, doneCb);
          } else {
            handleExhaustedCandidates(nextUrl, doneCb);
          }
          return;
        }
        useNativeHls = true;
        this.useNativeHls = true;
        syncVideoCors(nextUrl, true);
        try { this.hls?.destroy(); } catch (err) { /* ignore */ }
        this.hls = null;
        const netNow = getNetworkSnapshot();
        const wantNativeCap = this._nativeAbrManualHeight > 0 ? this._nativeAbrManualHeight : this._nativeAbrCapHeight;
        const wantNativeLowStart = Boolean(wantNativeCap > 0 || netNow.isSlow || netNow.isVerySlow || isIosWebKit());
        let nativeUrl = withEdgeAbrParams(nextUrl, { maxHeight: wantNativeCap, lowStart: wantNativeLowStart, noSub: true });
        if (resumePos >= 2.0 && /\/api\/rave\/stream(?:\?|_manifest\?)/i.test(nativeUrl)) {
          const startSec = Math.floor(resumePos);
          nativeUrl = nativeUrl.replace(/([?&])start=\d+(&?)/g, (_m, p1, p2) => (p1 === '?' && p2 ? '?' : (p2 ? p1 : '')));
          nativeUrl = nativeUrl.includes('&ext=.m3u8')
            ? nativeUrl.replace('&ext=.m3u8', `&start=${startSec}&ext=.m3u8`)
            : `${nativeUrl}${nativeUrl.includes('?') ? '&' : '?'}start=${startSec}`;
        }
        this.currentUrl = nativeUrl;
        v.src = nativeUrl;
        v.load();
        if (this._pendingMetaHandler) {
          try { v.removeEventListener('loadedmetadata', this._pendingMetaHandler); } catch (_) {}
          this._pendingMetaHandler = null;
        }
        this._pendingMetaHandler = () => {
          this._pendingMetaHandler = null;
          if (this._destroyed || this.video !== v) return;
          this.subs.mergeNativeAudioTracks?.(v.audioTracks);
          restorePosOnLoad();
        };
        onV('loadedmetadata', this._pendingMetaHandler, { once: true });
        if (this.wantPlaying) this.tryPlay();
        return;
      }
      try { this.hls?.destroy(); } catch (err) { /* ignore */ }
      this.hls = null;
      if (isApple && this.baseVolume > 0 && this.baseVolume < 99.5) {
        this._ensureIosPipStandby?.(nextUrl);
      }
      v.src = nextUrl;
      v.load();
      if (this._pendingMetaHandler) {
        try { v.removeEventListener('loadedmetadata', this._pendingMetaHandler); } catch (_) {}
        this._pendingMetaHandler = null;
      }
      this._pendingMetaHandler = () => {
        this._pendingMetaHandler = null;
        if (this._destroyed || this.video !== v) return;
        restorePosOnLoad();
      };
      onV('loadedmetadata', this._pendingMetaHandler, { once: true });
      if (this.wantPlaying) this.tryPlay();
    };
    this._loadCandidateUrl = loadCandidateUrl;

    const attachHlsJs = (srcUrl, doneCb, customStart = null) => {
      try { this.hls?.destroy(); } catch (e) { /* ignore */ }
      if (isApple) {
        v.removeAttribute('x-webkit-airplay');
        try { v.disableRemotePlayback = true; } catch (_) {}
      }
      let doneFired = false;
      const fireDoneOnce = () => {
        if (doneFired) return;
        doneFired = true;
        doneCb?.();
      };
      const effStart = Number(customStart ?? startAt) || 0;
      const uaStr = navigator.userAgent || '';
      const isAndroid = /Android/i.test(uaStr);
      const isAndroidWebView = isAndroid && /WatchlivoApp|;\s*wv\)/i.test(uaStr);
      const isTouchDev = Boolean(navigator.maxTouchPoints > 0 || (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches));
      const isIpadDesktop = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
      const isMobileScreen = isAndroid || isIpadDesktop || /iPhone|iPad|iPod|Mobile/i.test(uaStr) || (isTouchDev && typeof window !== 'undefined' && window.innerWidth <= 900);
      const prevManualLocked = Boolean(this.abr?.manualLocked);
      const prevManualIdx = prevManualLocked ? this.abr.manualHlsIndex : -1;
      const netSnap = getNetworkSnapshot();
      this.abr = new AdaptiveQualityController({ isMobileScreen, netSnap });
      if (prevManualLocked && prevManualIdx >= 0) {
        this.abr.setManualLevel(prevManualIdx);
      }
      this.hls = new window.Hls(buildHlsAbrConfig({
        isMobileScreen,
        isAndroidWebView,
        startPosition: effStart,
        netSnap,
      }));
      v._hls = this.hls;
      this._hlsLastActivityAt = Date.now();
      const markHlsActivity = () => { this._hlsLastActivityAt = Date.now(); };
      ['MANIFEST_LOADING', 'MANIFEST_LOADED', 'LEVEL_LOADING', 'LEVEL_LOADED', 'FRAG_LOADING', 'FRAG_LOAD_PROGRESS', 'AUDIO_TRACK_LOADING', 'AUDIO_TRACK_LOADED'].forEach((evKey) => {
        if (window.Hls?.Events?.[evKey]) this.hls.on(window.Hls.Events[evKey], markHlsActivity);
      });
      this.hls.on(window.Hls.Events.MANIFEST_PARSED, (_e, data) => {
        markHlsActivity();
        const initCap = this.abr?.setLevels(data?.levels || [], { now: Date.now(), netSnap }) ?? -1;
        if (this.abr?.manualLocked && data?.levels?.length) {
          if (this.abr.manualHlsIndex >= data.levels.length) {
            if (data.levels.length > 1) {
              this.abr.setManualLevel(data.levels.length - 1);
            } else {
              this.abr.setAutoMode();
            }
          }
        }
        let switchCapTimerActive = false;
        if (this._fastSwitchOnce) {
          this._fastSwitchOnce = false;
          if (data?.levels?.length > 1 && !this.abr?.manualLocked) {
            const fastLvl = Math.min(1, data.levels.length - 1);
            this.hls.startLevel = fastLvl;
            this.hls.nextLevel = -1;
            this.hls.autoLevelCapping = fastLvl;
            switchCapTimerActive = true;
            const hlsRef = this.hls;
            clearTimeout(this._fastSwitchCapTimer);
            this._fastSwitchCapTimer = setTimeout(() => {
              if (this._destroyed || this.hls !== hlsRef || this.abr?.manualLocked) return;
              try {
                hlsRef.autoLevelCapping = (initCap >= 0 && initCap < data.levels.length) ? initCap : -1;
              } catch (_) {}
            }, 3500);
          }
        }
        if (data?.levels?.length > 1 && !switchCapTimerActive) {
          if (this.abr?.manualLocked && this.abr.manualHlsIndex >= 0 && this.abr.manualHlsIndex < data.levels.length) {
            this.hls.autoLevelCapping = -1;
            this.hls.currentLevel = this.abr.manualHlsIndex;
          } else {
            this.hls.autoLevelCapping = (initCap >= 0 && initCap < data.levels.length) ? initCap : -1;
            const startLow = Boolean(isMobileScreen || netSnap.isSlow || netSnap.isVerySlow || netSnap.lowBwPref);
            const isAsc = this.abr ? this.abr.isAscendingHlsOrder() : true;
            const isCappedBelowMax = Boolean(this.abr && this.abr.capPos >= 0 && this.abr.capPos < this.abr.ladder.length - 1);
            const descCapIdx = (!isAsc && isCappedBelowMax) ? this.abr.getCappedLevelIndex() : -1;
            if (startLow && this.abr) {
              const lowIdx = this.abr.getLowestLevelIndex();
              this.hls.startLevel = lowIdx;
              this.hls.nextLevel = lowIdx;
              clearTimeout(this._abrRestoreAutoTimer);
              this._abrRestoreAutoTimer = setTimeout(() => {
                if (!this._destroyed && this.hls && !this.abr?.manualLocked) {
                  try {
                    this.hls.nextLevel = (descCapIdx >= 0 && descCapIdx < data.levels.length) ? descCapIdx : -1;
                  } catch (_) {}
                }
              }, 180);
            } else if (descCapIdx >= 0 && descCapIdx < data.levels.length) {
              this.hls.nextLevel = descCapIdx;
            } else {
              this.hls.nextLevel = -1;
            }
          }
        }
        this.events.onTracksChanged?.();
        if (effStart >= 0.5 && v.readyState >= 1 && Math.abs((v.currentTime || 0) - effStart) > 1.2) {
          try { v.currentTime = effStart; } catch (err) { /* ignore */ }
        }
        const getHlsAudioSig = (tracks) => {
          if (!Array.isArray(tracks) || !tracks.length) return '';
          const lvls = this.hls?.levels;
          const li = (Array.isArray(lvls) && lvls.length) ? (this.hls.currentLevel >= 0 ? this.hls.currentLevel : 0) : -1;
          const grp = li >= 0 ? (lvls[li]?.audioGroupId || '') : '';
          return `${grp}@${tracks.length}:${tracks.map((t, i) => `${t?.id ?? i}|${t?.groupId || ''}|${t?.lang || ''}|${t?.name || ''}`).join(',')}`;
        };
        const liveHlsAuds = Array.isArray(this.hls.audioTracks) && this.hls.audioTracks.length
          ? this.hls.audioTracks
          : (data?.audioTracks || []);
        this._lastHlsAudioSig = getHlsAudioSig(liveHlsAuds);
        this.subs.mergeHlsAudioTracks(liveHlsAuds);
        this.subs._applyHlsAudioSelection(false);
        if (this.wantPlaying) this.tryPlay();
        if (v.readyState >= 2) {
          clearBuf();
          this.events.onReady?.();
          fireDoneOnce();
        }
      });
      this.hls.on(window.Hls.Events.LEVEL_LOADED, (_e, data) => {
        markHlsActivity();
        const det = data?.details;
        const totalDur = Number(det?.totalduration || 0);
        if (!det || det.live || !Number.isFinite(totalDur) || totalDur < 10) return;
        this._hlsKnownDuration = totalDur;
        if (media && (!Number(media.duration) || Number(media.duration) < 10)) {
          media.duration = totalDur;
        }
        if (state.mesh?.media && (!Number(state.mesh.media.duration) || Number(state.mesh.media.duration) < 10)) {
          state.mesh.media.duration = totalDur;
        }
        const pendingPos = Math.max(
          Number(this.initialSeekPending || 0),
          Number(this.hls?.config?.startPosition || 0),
          Number(effStart || 0),
        );
        if (pendingPos >= totalDur - 1.5 && v.readyState < 2 && this._clampedOvershootForUrl !== srcUrl) {
          this._clampedOvershootForUrl = srcUrl;
          this.initialSeekPending = 0;
          this.highestPlayedPos = 0;
          this.lastSeekTarget = 0;
          this._clearInitSeekListeners?.();
          try {
            if (this.hls?.config) this.hls.config.startPosition = 0;
            this.hls?.stopLoad?.();
            this.hls?.startLoad?.(0);
            if (v.readyState >= 1) v.currentTime = 0;
            if (this.wantPlaying) this.tryPlay();
          } catch (_) {}
          this.events?.onDurationReset?.({ duration: totalDur, resetTo: 0 });
        }
      });
      this.hls.on(window.Hls.Events.FRAG_LOADED, (_e, data) => {
        markHlsActivity();
        if (!this.abr || data?.frag?.type === 'audio') return;
        const st = data?.frag?.stats || data?.stats || {};
        const bytes = Number(st.loaded || st.total || 0);
        const durMs = (st.loading?.end && st.loading?.start)
          ? (st.loading.end - st.loading.start)
          : ((st.tload && st.trequest) ? (st.tload - st.trequest) : 0);
        if (bytes > 0 && durMs > 0) {
          this.abr.recordFragmentLoad({ bytes, durationMs: durMs });
        }
      });
      const getHlsAudioTracksSig = (tracks) => {
        if (!Array.isArray(tracks) || !tracks.length) return '';
        const lvls = this.hls?.levels;
        const li = (Array.isArray(lvls) && lvls.length) ? (this.hls.currentLevel >= 0 ? this.hls.currentLevel : 0) : -1;
        const grp = li >= 0 ? (lvls[li]?.audioGroupId || '') : '';
        return `${grp}@${tracks.length}:${tracks.map((t, i) => `${t?.id ?? i}|${t?.groupId || ''}|${t?.lang || ''}|${t?.name || ''}`).join(',')}`;
      };
      this._lastLevelSwitchedAt = 0;
      this.hls.on(window.Hls.Events.LEVEL_SWITCHED, () => {
        this._lastLevelSwitchedAt = Date.now();
        if (this.hls?.audioTracks?.length > 1) {
          const sig = getHlsAudioTracksSig(this.hls.audioTracks);
          if (sig !== this._lastHlsAudioSig) {
            this._lastHlsAudioSig = sig;
            this.subs?.mergeHlsAudioTracks(this.hls.audioTracks);
          }
        }
        this.events.onTracksChanged?.();
      });
      this.hls.on(window.Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        if (this.hls?.audioTracks?.length > 1) {
          const sig = getHlsAudioTracksSig(this.hls.audioTracks);
          if (sig !== this._lastHlsAudioSig) {
            this._lastHlsAudioSig = sig;
            this.subs?.mergeHlsAudioTracks(this.hls.audioTracks);
          }
        }
      });
      let netRetries = 0;
      let mediaRetries = 0;
      let totalMediaErrors = 0;
      let lastMediaErrPos = -1;
      let lastMediaErrAt = 0;
      let lastMediaRecoverAt = 0;
      let singleLevelStalls = 0;
      let firstSingleStallAt = 0;
      let lastSingleStallAt = 0;
      let transientFrag5xx = 0;
      let transientAud5xx = 0;
      let consecutiveAudioFragErrors = 0;
      let consecutiveFragTimeouts = 0;
      const failedAudioTrackIndices = new Set();
      this.hls.on(window.Hls.Events.FRAG_BUFFERED, (_e, data) => {
        markHlsActivity();
        netRetries = 0;
        transientFrag5xx = 0;
        consecutiveFragTimeouts = 0;
        if (data?.frag?.type === 'audio') {
          transientAud5xx = 0;
          consecutiveAudioFragErrors = 0;
        }
        const curPos = Number(v.currentTime || 0);
        if (curPos > 10 && (!this._lastHealthyResetPos || curPos - this._lastHealthyResetPos >= 12)) {
          this._lastHealthyResetPos = curPos;
          this._midMovieFinalRetries = 0;
          this._progNetRetries = 0;
          this._progWatchRetries = 0;
          this._nativeMidReloads = 0;
        }
        if (lastMediaErrPos >= 0 && curPos - lastMediaErrPos >= 2.0) {
          mediaRetries = 0;
          lastMediaErrPos = -1;
        }
        if (totalMediaErrors > 0 && lastMediaErrAt > 0 && (Date.now() - lastMediaErrAt) >= 15000 && !v.paused) {
          totalMediaErrors = 0;
          lastMediaErrAt = 0;
        }
        if (data?.frag?.type === 'audio' && !this.isMusic && v.readyState < 3) {
          return;
        }
        clearBuf();
        this.events.onReady?.();
        fireDoneOnce();
      });
      this.hls.on(window.Hls.Events.ERROR, (_e, data) => {
        const errCode = Number(data?.response?.code || 0);
        const errUrl = String(data?.url || data?.frag?.url || srcUrl || '');
        if (errCode === 403 && /\/api\/rave\/stream/i.test(errUrl)) {
          const nextFreshAlt = popNextFallbackAlt();
          if (nextFreshAlt) {
            loadCandidateUrl(nextFreshAlt, doneCb);
            return;
          }
          handleExhaustedCandidates(srcUrl, doneCb, { skipProxySegs: true });
          return;
        }
        const isPermUpstreamDead = [401, 403, 404, 410, 451].includes(errCode);
        const isTransient5xx = [500, 502, 503, 504, 520, 522, 524].includes(errCode);
        const isHardUpstreamDead = isPermUpstreamDead || isTransient5xx;
        if (!data?.fatal) {
          // v306: Proactively flush old MSE back-buffer on QuotaExceededError / bufferFullError during 2-3h high-bitrate movies!
          const isQuotaOrFullErr = data?.details === 'bufferFullError'
            || (data?.details === 'bufferAppendError' && /quota|full/i.test(String(data?.err?.message || data?.err?.name || data?.reason || '')));
          if (isQuotaOrFullErr && this.hls && (this._hlsQuotaFlushes || 0) < 4) {
            this._hlsQuotaFlushes = (this._hlsQuotaFlushes || 0) + 1;
            const curQ = Number(v.currentTime || 0);
            try {
              if (this.hls.config) {
                this.hls.config.backBufferLength = 3;
                this.hls.config.maxBufferLength = Math.max(12, Math.floor((this.hls.config.maxBufferLength || 24) * 0.7));
                this.hls.config.maxMaxBufferLength = Math.max(20, Math.floor((this.hls.config.maxMaxBufferLength || 36) * 0.7));
              }
              if (curQ > 5 && window.Hls?.Events?.BUFFER_FLUSHING) {
                this.hls.trigger(window.Hls.Events.BUFFER_FLUSHING, { startOffset: 0, endOffset: Math.max(0, curQ - 4), type: null });
              }
              this.hls.startLoad(Math.max(0, curQ));
            } catch (_) {}
            return;
          }
          if (data?.frag?.type === 'audio' && (data?.details === 'fragLoadError' || data?.details === 'fragLoadTimeOut' || data?.details === 'bufferAppendError' || data?.details === 'fragParsingError')) {
            consecutiveAudioFragErrors += 1;
            const curAudT = Number(v.currentTime || 0);
            if (consecutiveAudioFragErrors === 1 && (isTransient5xx || data?.details === 'fragLoadTimeOut' || errCode === 0)) {
              return;
            }
            if (data?.details === 'bufferAppendError' || data?.details === 'fragParsingError' || consecutiveAudioFragErrors >= 2) {
              const shouldRecoverMedia = consecutiveAudioFragErrors >= 3 || data?.details === 'fragParsingError';
              if (shouldRecoverMedia) consecutiveAudioFragErrors = 0;
              try {
                if (shouldRecoverMedia) {
                  this.hls?.recoverMediaError?.();
                  const durA = Number(v.duration || 0);
                  const nextA = (Number.isFinite(durA) && durA > 5) ? Math.min(durA - 1, curAudT + 0.5) : (curAudT + 0.5);
                  this.hls?.startLoad?.(nextA);
                } else {
                  // v306: hls.startLoad() reloads BOTH video and audio controllers (hls.audioStreamController is undefined in hls.js v1.5+).
                  this.hls?.startLoad?.(Math.max(0, curAudT));
                }
              } catch (_) {}
              return;
            }
          }
          if (data?.details === 'audioTrackLoadError' || data?.details === 'audioTrackLoadTimeOut' || data?.details === 'audioTrackLoadTimeout') {
            const isAudTimeoutOrNet = data?.details === 'audioTrackLoadTimeOut' || data?.details === 'audioTrackLoadTimeout' || (data?.details === 'audioTrackLoadError' && errCode === 0);
            if (isTransient5xx || isAudTimeoutOrNet) transientAud5xx += 1;
            const curAudIdx = typeof this.hls?.audioTrack === 'number' ? this.hls.audioTrack : -1;
            const hlsTracks = Array.isArray(this.hls?.audioTracks) ? this.hls.audioTracks : [];
            const shouldFailAudioNow = isPermUpstreamDead || transientAud5xx >= 3;
            if (shouldFailAudioNow && curAudIdx >= 0) failedAudioTrackIndices.add(curAudIdx);
            const altIdx = shouldFailAudioNow ? hlsTracks.findIndex((_t, idx) => idx !== curAudIdx && !failedAudioTrackIndices.has(idx)) : -1;
            if (altIdx >= 0) {
              try {
                const prevAudId = this.subs?.selectedAudioId;
                this.hls.audioTrack = altIdx;
                const altHt = hlsTracks[altIdx];
                const altInfo = `${altHt?.lang || ''} ${altHt?.name || ''}`.replace(/İ/g, 'i').replace(/I/g, 'i').toLowerCase();
                const altIsTr = /(?:^|[^a-zçğıöşü])(tr|tur|türk|turkish|türkçe|dublaj)(?:$|[^a-zçğıöşü])/i.test(altInfo) && !/altyaz/i.test(altInfo);
                const matchedSubAud = this.subs?.audioTracks?.find?.((t) => t.hlsIndex === altIdx)
                  || this.subs?.audioTracks?.find?.((t) => altIsTr ? (t.id === 'tr-dub' || t.audioLang === 'tr') : (t.id === 'orig' || String(t.id || '').startsWith('orig-')));
                if (matchedSubAud) this.subs.selectedAudioId = matchedSubAud.id;
                if (prevAudId === 'tr-dub' && !altIsTr && this.subs && this.media?.origLang !== 'tr') {
                  const trSub = this.subs.subtitleTracks?.find?.((t) => String(t.lang || t.id || '').toLowerCase().startsWith('tr'));
                  if (trSub && (!this.subs.selectedSubId || this.subs.selectedSubId === 'off')) {
                    this.subs.setSubtitleTrack(trSub.id, true).catch(() => {});
                  }
                }
                this.events.onTracksChanged?.();
                return;
              } catch (_) {}
            }
            if (shouldFailAudioNow && (isPermUpstreamDead || failedAudioTrackIndices.size >= Math.max(1, hlsTracks.length))) {
              this._reportStreamHealth?.(srcUrl, false, { stalled: false, status: errCode || 502 });
              const nextAlt = popNextFallbackAlt();
              if (nextAlt) {
                loadCandidateUrl(nextAlt, doneCb);
                return;
              }
              handleExhaustedCandidates(srcUrl, doneCb);
              return;
            }
          }
          if ((data?.details === 'fragLoadError' || data?.details === 'fragLoadTimeOut') && (typeof navigator !== 'undefined' && navigator.onLine === false || v.readyState < 3)) {
            if (!this._waitingNonFatalOnline && typeof window !== 'undefined') {
              this._waitingNonFatalOnline = true;
              const onOnlineQuick = () => {
                this._waitingNonFatalOnline = false;
                window.removeEventListener('online', onOnlineQuick);
                if (this._destroyed || this.video !== v) return;
                const posQuick = Math.max(Number(v.currentTime || 0), this.highestPlayedPos || 0);
                try { this.hls?.startLoad(posQuick >= 2 ? posQuick : -1); } catch (_) {}
                if (this.wantPlaying && v.paused) this.tryPlay();
              };
              onWin('online', onOnlineQuick, { once: true });
            }
          }
          if (data?.details === 'fragLoadError') {
            if (isTransient5xx) {
              transientFrag5xx += 1;
              // Never destroy the player on a single transient 502/503/504 segment hiccup — let hls.js retry!
              if (transientFrag5xx < 3) return;
            }
            if (isPermUpstreamDead || transientFrag5xx >= 3) {
              this._reportStreamHealth?.(srcUrl, false, { stalled: false, status: errCode });
              const nextAlt = popNextFallbackAlt();
              if (nextAlt) {
                loadCandidateUrl(nextAlt, doneCb);
                return;
              }
              handleExhaustedCandidates(srcUrl, doneCb);
              return;
            }
          }
          if (isHardUpstreamDead && (data?.details === 'levelLoadError' || data?.details === 'manifestLoadError')) {
            const hlsLevels = Array.isArray(this.hls?.levels) ? this.hls.levels : [];
            if (data?.details === 'levelLoadError' && hlsLevels.length > 1 && (v.currentTime > 0.5 || v.readyState >= 2 || isTransient5xx)) {
              const failLvl = typeof data?.context?.level === 'number' ? data.context.level : (typeof data?.level === 'number' ? data.level : -1);
              if (failLvl > 0 && this.hls) {
                const safeCap = Math.max(0, failLvl - 1);
                if (this.hls.autoLevelCapping < 0 || this.hls.autoLevelCapping > safeCap) {
                  this.hls.autoLevelCapping = safeCap;
                }
                if (this.hls.nextLevel === failLvl || this.hls.currentLevel === failLvl) {
                  this.hls.nextLevel = safeCap;
                }
              }
              return;
            }
            this._reportStreamHealth?.(srcUrl, false, { stalled: false, status: errCode });
            const nextAlt = popNextFallbackAlt();
            if (nextAlt) {
              loadCandidateUrl(nextAlt, doneCb);
              return;
            }
            handleExhaustedCandidates(srcUrl, doneCb);
            return;
          }
          if ((data?.details === 'bufferAppendError' || data?.details === 'fragParsingError' || data?.details === 'bufferIncompatibleCodecsError')) {
            const nowME = Date.now();
            if (v.seeking || (this._lastLevelSwitchedAt && nowME - this._lastLevelSwitchedAt < 1200)) {
              return;
            }
            if (lastMediaRecoverAt && nowME - lastMediaRecoverAt < 2500) {
              return;
            }
            totalMediaErrors += 1;
            lastMediaErrAt = nowME;
            lastMediaRecoverAt = nowME;
            const curME = Number(v.currentTime || 0);
            lastMediaErrPos = curME;
            if (totalMediaErrors === 1) {
              try {
                this.hls?.recoverMediaError?.();
                this.hls?.startLoad?.(Math.max(0, curME));
              } catch (_) {}
              return;
            }
            if (totalMediaErrors <= 3) {
              try {
                if (totalMediaErrors === 2 && (data?.details === 'bufferIncompatibleCodecsError' || data?.details === 'bufferAddCodecError' || !this._audioSeenDecodedBytes)) {
                  this.hls?.swapAudioCodec?.();
                }
                this.hls?.recoverMediaError?.();
                this.hls?.startLoad?.(Math.max(0, curME + 0.4));
              } catch (_) {}
              return;
            }
            if (totalMediaErrors >= 4 && v.readyState < 3) {
              const nextAlt = popNextFallbackAlt();
              if (nextAlt) {
                loadCandidateUrl(nextAlt, doneCb);
                return;
              }
              handleExhaustedCandidates(srcUrl, doneCb);
              return;
            }
          }
          if ((data?.details === 'decryptError' || data?.details === 'keyLoadError')) {
            const nextAlt = popNextFallbackAlt();
            if (nextAlt) {
              loadCandidateUrl(nextAlt, doneCb);
              return;
            }
          }
          if (data?.details === 'fragLoadTimeOut') {
            consecutiveFragTimeouts += 1;
            if (this.hls?.levels?.length > 1 && this.abr) {
              const curLvl = this.hls.currentLevel >= 0 ? this.hls.currentLevel : (this.hls.loadLevel ?? -1);
              this._applyAbrDecision(this.abr.handleStall({ reason: 'timeout', bufAheadSec: this._getBufferAheadSec(), currentHlsLevel: curLvl }));
            }
            const curTo = Number(v.currentTime || 0);
            if (consecutiveFragTimeouts === 2) {
              try {
                this.hls?.stopLoad?.();
                this.hls?.startLoad?.(Math.max(0, curTo));
              } catch (_) {}
            } else if (consecutiveFragTimeouts >= 3 && (this.hls?.levels?.length <= 1 || this._getBufferAheadSec() < 1.0)) {
              consecutiveFragTimeouts = 0;
              this._reportStreamHealth?.(srcUrl, false, { stalled: true, status: 504 });
              const nextAlt = popNextFallbackAlt();
              if (nextAlt) {
                loadCandidateUrl(nextAlt, doneCb);
                return;
              }
              handleExhaustedCandidates(srcUrl, doneCb);
              return;
            }
          }
          if (data?.details === 'bufferStalledError' && this.wantPlaying) {
            if (v.paused) {
              this.tryPlay();
              return;
            }
            try {
              const cur = v.currentTime || 0;
              const nowMs = Date.now();
              if (!this.isBuffered(cur + 0.25) && nowMs - (this._lastGapJumpAt || 0) > 2500) {
                for (let i = 0; i < v.buffered.length; i += 1) {
                  const bStart = v.buffered.start(i);
                  const bEnd = v.buffered.end(i);
                  // v306: Jump single missing/evicted long-movie segment gaps up to 10.5s (e.g. 5s video / 10s audio HLS chunks).
                  if (bStart > cur + 0.05 && bStart - cur <= 10.5 && bEnd > bStart + 1.2) {
                    this._lastGapJumpAt = nowMs;
                    this._authorizeInternalSeek(bStart + 0.06);
                    v.currentTime = bStart + 0.06;
                    return;
                  }
                }
              }
              const bufAheadSeam = this._getBufferAheadSec();
              this._lastSeamStallPos = cur;
              const hlsStallState = String(this.hls?.streamController?.state || '');
              const hlsSilentMs = nowMs - (this._hlsLastActivityAt || 0);
              const loaderStuck = hlsStallState !== 'FRAG_LOADING' || hlsSilentMs > 6500;
              if (bufAheadSeam < 0.15 && loaderStuck && nowMs - (this._lastSeamKickAt || 0) > 5000) {
                this._lastSeamKickAt = nowMs;
                try { this.hls.startLoad(cur + 0.15); } catch (_) {}
              }
            } catch (err) { /* ignore */ }
            try {
              const lvlCount = this.hls.levels?.length || 0;
              const curLvl = this.hls.currentLevel >= 0 ? this.hls.currentLevel : (this.hls.nextAutoLevel ?? this.hls.loadLevel ?? 0);
              if (lvlCount > 1 && this.abr) {
                this._applyAbrDecision(this.abr.handleStall({ reason: 'stall', bufAheadSec: this._getBufferAheadSec(), currentHlsLevel: curLvl }));
              } else if (lvlCount > 1 && curLvl > 0) {
                this.hls.nextAutoLevel = Math.max(0, curLvl - 1);
              } else if (lvlCount <= 1 && nativeAltIdx < alts.length) {
                const nowMs = Date.now();
                const inRecentSeek = v.seeking || v.readyState >= 3 || (this.lastSeekAt && nowMs - this.lastSeekAt < 8000);
                const bufAheadNow = this._getBufferAheadSec();
                if (!inRecentSeek && bufAheadNow < 0.25 && (!lastSingleStallAt || nowMs - lastSingleStallAt >= 4500)) {
                  lastSingleStallAt = nowMs;
                  if (!firstSingleStallAt || nowMs - firstSingleStallAt > 60000) {
                    firstSingleStallAt = nowMs;
                    singleLevelStalls = 1;
                  } else {
                    singleLevelStalls += 1;
                  }
                  if (singleLevelStalls >= 3) {
                    singleLevelStalls = 0;
                    const nextAlt = popNextFallbackAlt();
                    if (nextAlt) {
                      this._reportStreamHealth?.(srcUrl, false, { stalled: true });
                      loadCandidateUrl(nextAlt, doneCb);
                      return;
                    }
                  }
                }
              }
            } catch (err) { /* ignore */ }
          }
          return;
        }
        if (data?.fatal) {
          const curResume = Math.max(this.getTime() || 0, this.highestPlayedPos || 0, startAt || 0);
          if (curResume >= 5) {
            this.lastSeekTarget = curResume;
            this.lastSeekAt = Date.now();
          }
          if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
              if (!this._waitingOnlineResume) {
                this._waitingOnlineResume = true;
                const onOnlineHls = () => {
                  this._waitingOnlineResume = false;
                  window.removeEventListener('online', onOnlineHls);
                  if (this._destroyed || this.video !== v) return;
                  try { this.hls?.startLoad(curResume >= 5 ? curResume : -1); } catch (_) {}
                  if (this.wantPlaying && v.paused) this.tryPlay();
                };
                onWin('online', onOnlineHls, { once: true });
              }
              return;
            }
            netRetries += 1;
            const maxNetRetries = curResume >= 5 ? 5 : (nativeAltIdx < alts.length ? 1 : 2);
            const allowTransientRetry = !isPermUpstreamDead && netRetries <= maxNetRetries;
            if (allowTransientRetry) {
              clearTimeout(this._hlsRetryTimer);
              const delayMs = curResume >= 5 ? Math.min(6000, 900 * netRetries) : 600 * netRetries;
              this._hlsRetryTimer = setTimeout(() => {
                if (this._destroyed || this.video !== v) return;
                try { this.hls?.startLoad(curResume >= 5 ? curResume : -1); } catch (err) { /* ignore */ }
                if (this.wantPlaying && v.paused) this.tryPlay();
              }, delayMs);
            } else {
              const nextNetAlt = !allowTransientRetry ? popNextFallbackAlt() : '';
              if (nextNetAlt) {
                netRetries = 0;
                this._reportStreamHealth?.(srcUrl, false, { stalled: false, status: errCode || undefined });
                loadCandidateUrl(nextNetAlt, doneCb);
              } else if (canNativeHls && !triedHlsFallback) {
                triedHlsFallback = true;
                useNativeHls = true;
                this.useNativeHls = true;
                syncVideoCors(srcUrl, true);
                try { this.hls.destroy(); } catch (err) { /* ignore */ }
                this.hls = null;
                v.src = withProxySegs(srcUrl);
                v.load();
                onV('loadedmetadata', () => {
                  if (this._destroyed || this.video !== v) return;
                  this.subs.mergeNativeAudioTracks?.(v.audioTracks);
                }, { once: true });
                if (curResume >= 5) {
                  this.initialSeekPending = curResume;
                  this._bindInitSeekIfNeeded?.();
                }
                if (this.wantPlaying) this.tryPlay();
              } else {
                handleExhaustedCandidates(srcUrl, doneCb);
              }
            }
          } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
            mediaRetries += 1;
            totalMediaErrors += 1;
            lastMediaErrAt = Date.now();
            lastMediaErrPos = Number(v.currentTime || 0);
            if (mediaRetries === 1 && totalMediaErrors <= 2) {
              try { this.hls.recoverMediaError(); } catch (err) { /* ignore */ }
            } else if (mediaRetries === 2 && totalMediaErrors <= 3) {
              try {
                if (!this._audioSeenDecodedBytes || data?.details === 'bufferIncompatibleCodecsError' || data?.details === 'bufferAddCodecError') {
                  this.hls.swapAudioCodec?.();
                }
                this.hls.recoverMediaError();
              } catch (err) { /* ignore */ }
            } else if (canNativeHls && !triedHlsFallback) {
              triedHlsFallback = true;
              useNativeHls = true;
              this.useNativeHls = true;
              syncVideoCors(srcUrl, true);
              try { this.hls.destroy(); } catch (err) { /* ignore */ }
              this.hls = null;
              v.src = withProxySegs(srcUrl);
              v.load();
              onV('loadedmetadata', () => {
                if (this._destroyed || this.video !== v) return;
                this.subs.mergeNativeAudioTracks?.(v.audioTracks);
              }, { once: true });
              if (curResume >= 5) {
                this.initialSeekPending = curResume;
                this._bindInitSeekIfNeeded?.();
              }
              if (this.wantPlaying) this.tryPlay();
            } else {
              const nextMediaAlt = popNextFallbackAlt();
              if (nextMediaAlt) {
                loadCandidateUrl(nextMediaAlt, doneCb);
              } else {
                handleExhaustedCandidates(srcUrl, doneCb);
              }
            }
          } else {
            const nextOtherAlt = popNextFallbackAlt();
            if (nextOtherAlt) {
              loadCandidateUrl(nextOtherAlt, doneCb);
            } else {
              handleExhaustedCandidates(srcUrl, doneCb);
            }
          }
        }
      });
      const hlsInst = this.hls;
      hlsInst.on(window.Hls.Events.MEDIA_ATTACHED, () => {
        if (this._destroyed || this.hls !== hlsInst) return;
        try { hlsInst.loadSource(srcUrl); } catch (_) {}
      });
      hlsInst.attachMedia(v);
    };
    this._attachHlsJsInline = attachHlsJs;

    onV('error', () => {
      if (this._destroyed || this.video !== v || this.hls) return;
      const errCode = Number(v.error?.code || 0);
      const isFirstPartyProxy = /^\/api\/rave\//i.test(String(this.currentUrl || ''));
      if (!isFirstPartyProxy && errCode !== 3 && errCode !== 4 && v.hasAttribute('crossorigin') && !v._retriedNoCors && this.currentUrl) {
        if (isMediaElementBoundToWebAudio(v)) {
          this._forbidWebAudioRetry = true;
          this._reusedVideo = null;
          this.load({ ...this.media, url: this.currentUrl }, Math.max(Number(v.currentTime || 0), this.highestPlayedPos || 0), this.wantPlaying);
          return;
        }
        v._retriedNoCors = true;
        v.removeAttribute('crossorigin');
        v.src = this.currentUrl;
        try { v.load(); } catch (_) {}
        if (this.wantPlaying) this.tryPlay();
        return;
      }
      // v297: On transient mid-movie progressive/native network error (HTTP 502 / ERR_INSUFFICIENT_RESOURCES), retry same URL at saved position before abandoning stream!
      const progResume = Math.max(Number(v.currentTime || 0), this.highestPlayedPos || 0);
      if (this.currentUrl && (errCode === 2 || progResume >= 10) && (this._progNetRetries || 0) < 2) {
        this._progNetRetries = (this._progNetRetries || 0) + 1;
        const retrySrc = this.currentUrl;
        setTimeout(() => {
          if (this._destroyed || this.video !== v || this.hls) return;
          if (progResume >= 5) {
            this.initialSeekPending = progResume;
            this._bindInitSeekIfNeeded?.();
          }
          v.src = retrySrc;
          try { v.load(); } catch (_) {}
          if (this.wantPlaying) this.tryPlay();
        }, 1200 * this._progNetRetries);
        return;
      }
      if (this.useNativeHls && this.currentUrl && String(this.currentUrl).includes('/api/rave/stream') && !String(this.currentUrl).includes('proxy_segs=1') && !this._switchedToProxySegs) {
        this._switchedToProxySegs = true;
        const proxied = withProxySegs(this.currentUrl);
        if (proxied && proxied !== this.currentUrl) {
          loadCandidateUrl(proxied);
          return;
        }
      }
      const nextErrAlt = popNextFallbackAlt();
      if (nextErrAlt) {
        this._reportStreamHealth?.(this.currentUrl, false, { stalled: false });
        loadCandidateUrl(nextErrAlt);
        return;
      }
      if (isUrlHls(this.currentUrl) && canHlsJsNow() && !triedHlsFallback) {
        triedHlsFallback = true;
        useNativeHls = false;
        this.useNativeHls = false;
        v.removeAttribute('src');
        attachHlsJs(this.currentUrl);
        return;
      }
      handleExhaustedCandidates(this.currentUrl);
    });

    await new Promise((resolve) => {
      let resolved = false;
      this._loadDoneResolve = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };
      const done = () => {
        if (resolved) return;
        resolved = true;
        clearTimeout(this.loadReadyTimer);
        if (this._destroyed || this.video !== v) {
          resolve();
          return;
        }
        const hasVisibleFrame = this.isMusic ? v.readyState >= 1 : (v.readyState >= 2 && v.videoWidth > 0);
        if (hasVisibleFrame && (!v.seeking || v.paused)) {
          clearBuf();
          if (!this.readyReported) {
            this.readyReported = true;
            this.events.onReady?.();
          }
        } else {
          this.bufferingReported = true;
          this.events.onBuffering?.(true);
        }
        resolve();
      };
      const onFrameReady = () => {
        if (this._destroyed || this.video !== v) return;
        const hasVisibleFrame = this.isMusic ? v.readyState >= 1 : (v.readyState >= 2 && v.videoWidth > 0);
        if (!hasVisibleFrame) return;
        clearBuf();
        if (!this.readyReported) {
          this.readyReported = true;
          this.events.onReady?.();
        }
        done();
      };
      onV('loadeddata', onFrameReady);
      onV('canplay', onFrameReady);
      onV('playing', onFrameReady);
      this.loadReadyTimer = setTimeout(done, 1800);
      if (validStart >= 0.5) {
        bindInitSeekIfNeeded();
      }
      syncVideoCors(url, Boolean(isHls && useNativeHls));
      if (isHls && canHlsJsNow() && !useNativeHls) {
        attachHlsJs(url, onFrameReady);
      } else {
        let initialSrc = url;
        if (isHls && useNativeHls) {
          const netNow = getNetworkSnapshot();
          const wantCap = this._nativeAbrManualHeight > 0 ? this._nativeAbrManualHeight : this._nativeAbrCapHeight;
          const wantLow = Boolean(wantCap > 0 || netNow.isSlow || netNow.isVerySlow || isIosWebKit());
          initialSrc = withEdgeAbrParams(url, { maxHeight: wantCap, lowStart: wantLow, noSub: true });
          if (validStart >= 2.0 && /\/api\/rave\/stream(?:\?|_manifest\?)/i.test(initialSrc)) {
            const mediaDur = Number(media?.duration || 0);
            const clampedStart = (mediaDur > 30) ? Math.min(Math.floor(validStart), Math.max(0, Math.floor(mediaDur - 15))) : Math.floor(validStart);
            if (clampedStart >= 2) {
              initialSrc = initialSrc.replace(/([?&])start=\d+(&?)/g, (_m, p1, p2) => (p1 === '?' && p2 ? '?' : (p2 ? p1 : '')));
              initialSrc = initialSrc.includes('&ext=.m3u8')
                ? initialSrc.replace('&ext=.m3u8', `&start=${clampedStart}&ext=.m3u8`)
                : `${initialSrc}${initialSrc.includes('?') ? '&' : '?'}start=${clampedStart}`;
            }
          }
          this.currentUrl = initialSrc;
          const syncNativeAud = () => {
            if (this._destroyed || this.video !== v) return;
            if (v.audioTracks?.length) {
              this.subs.mergeNativeAudioTracks?.(v.audioTracks);
              this.subs._applyNativeAudioSelection?.();
            }
          };
          onV('loadedmetadata', syncNativeAud);
          try { v.audioTracks?.addEventListener?.('addtrack', syncNativeAud); } catch (_) {}
          this._vCleanups.push(() => { try { v.audioTracks?.removeEventListener?.('addtrack', syncNativeAud); } catch (_) {} });
        }
        v.src = initialSrc;
        if (isHls && useNativeHls) {
          try { v.load(); } catch (_) {}
        }
        if (autoplay) this.tryPlay();
      }
    });
    if (this._destroyed || this.video !== v) return;
    if (startAt >= 0.5 && this.initialSeekPending >= 0.5 && v.readyState >= 1 && !v.seeking) {
      if (Math.abs((v.currentTime || 0) - startAt) > 1.5) {
        try { v.currentTime = startAt; } catch (e) { /* ignore */ }
      }
    }
    if (autoplay) {
      if (v.paused) this.tryPlay();
      onV('canplay', () => { if (this.wantPlaying && v.paused) this.tryPlay(); });
    }
    let stallChecks = 0;
    const isTouchVp = Boolean(navigator.maxTouchPoints > 0 || (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches));
    const isMobViewport = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) || (isTouchVp && typeof window !== 'undefined' && window.innerWidth <= 900);
    const stallWindowMs = this.isMusic ? 3500 : (isMobViewport ? 5500 : 4500);
    let lastZeroDimSwitchAt = 0;
    let zeroDimDowngraded = false;
    this._zeroDimPlayStartAt = 0;
    this._zeroDimStartPos = -1;
    const checkZeroDimAudioOnly = () => {
      if (this.video !== v || this.isMusic || isAudioOnlyUrl(this.currentUrl)) {
        v.removeEventListener('timeupdate', checkZeroDimAudioOnly);
        return;
      }
      if (v.seeking || (typeof document !== 'undefined' && document.hidden)) return;
      if (!this._zeroDimPlayStartAt && !v.paused && v.readyState >= 2) {
        this._zeroDimPlayStartAt = performance.now();
        this._zeroDimStartPos = Number(v.currentTime || 0);
      }
      const elapsedAfterStart = this._zeroDimPlayStartAt ? (performance.now() - this._zeroDimPlayStartAt) / 1000 : 0;
      const playedDelta = this._zeroDimStartPos >= 0 ? Math.max(0, Number(v.currentTime || 0) - this._zeroDimStartPos) : 0;
      const q = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null;
      const decFrames = q && typeof q.totalVideoFrames === 'number'
        ? q.totalVideoFrames
        : (typeof v.webkitDecodedFrameCount === 'number' ? v.webkitDecodedFrameCount : -1);
      if (v.videoWidth > 0 && v.videoHeight > 0 && (decFrames > 2 || decFrames < 0) && elapsedAfterStart > 1.5) {
        v.removeEventListener('timeupdate', checkZeroDimAudioOnly);
        return;
      }
      const hasZeroVideoDim = v.videoWidth === 0 && elapsedAfterStart > (this.useNativeHls ? 4.5 : 2.8) && playedDelta > 1.5;
      const hasZeroDecodedFrames = Boolean(this.hls) && decFrames === 0 && elapsedAfterStart > 3.6 && playedDelta > 1.5;
      if (v.readyState >= 2 && !v.paused && (hasZeroVideoDim || hasZeroDecodedFrames)) {
        const nowMs = Date.now();
        if (this.hls && !zeroDimDowngraded) {
          zeroDimDowngraded = true;
          lastZeroDimSwitchAt = nowMs;
          try {
            if (this.hls.levels?.length > 1) this.hls.nextAutoLevel = this.abr?.getLowestLevelIndex?.() ?? 0;
            if (hasZeroDecodedFrames) this.hls.recoverMediaError();
          } catch (e) { /* ignore */ }
          return;
        }
        if (nowMs - lastZeroDimSwitchAt > 1500) {
          lastZeroDimSwitchAt = nowMs;
          const nextZdAlt = popNextFallbackAlt();
          if (nextZdAlt) {
            zeroDimDowngraded = false;
            loadCandidateUrl(nextZdAlt);
          } else if (isHls && canNativeHls && this.hls && !triedHlsFallback) {
            triedHlsFallback = true;
            useNativeHls = true;
            this.useNativeHls = true;
            const resumeAt = Math.max(v.currentTime || 0, startAt || 0);
            try { this.hls.destroy(); } catch (e) { /* ignore */ }
            this.hls = null;
            v.src = withProxySegs(this.currentUrl || url);
            v.load();
            onV('loadedmetadata', () => {
              if (this._destroyed || this.video !== v) return;
              this.subs.mergeNativeAudioTracks?.(v.audioTracks);
            }, { once: true });
            if (resumeAt >= 1) {
              onV('loadedmetadata', () => {
                if (this._destroyed || this.video !== v) return;
                try { v.currentTime = resumeAt; } catch (e) {}
              }, { once: true });
            }
            if (this.wantPlaying) this.tryPlay();
          } else {
            v.removeEventListener('timeupdate', checkZeroDimAudioOnly);
            handleExhaustedCandidates(this.currentUrl);
          }
        }
      }
    };
    onV('timeupdate', checkZeroDimAudioOnly);
    let startupSeekingSince = 0;
    const checkUniversalStall = () => {
      if (this.video !== v) return;
      const nowChk = Date.now();
      if (v.seeking) {
        if (!startupSeekingSince) startupSeekingSince = nowChk;
      } else {
        startupSeekingSince = 0;
      }
      // v316: Never let a hung cold mid-episode seek (v.seeking stuck >= 9s with readyState < 2) blind the startup watchdog.
      const stuckStartupSeek = Boolean(v.seeking && v.readyState < 2 && startupSeekingSince && (nowChk - startupSeekingSince) >= 9000);
      if (!this.wantPlaying || this.autoplayHardBlocked || (v.seeking && !stuckStartupSeek) || document.hidden || this.isPiP() || (typeof window !== 'undefined' && window.__kinoxHost?._nativeIosPipActive)) {
        this.watchdogTimer = setTimeout(checkUniversalStall, stallWindowMs);
        return;
      }
      if (!v.paused && v.readyState >= 2 && (v.currentTime > 0.25 || v.readyState >= 3)) {
        if (!this.isMusic && !isAudioOnlyUrl(this.currentUrl) && v.videoWidth === 0 && (v.currentTime || 0) > 2.2) {
          const nextStallAlt = popNextFallbackAlt();
          if (nextStallAlt) {
            loadCandidateUrl(nextStallAlt);
            this.watchdogTimer = setTimeout(checkUniversalStall, stallWindowMs);
          } else {
            handleExhaustedCandidates(this.currentUrl);
          }
          return;
        }
        clearBuf();
        if (!this.readyReported && (this.isMusic || v.videoWidth > 0)) {
          this.readyReported = true;
          this.events.onReady?.();
        }
        return;
      }
      if (this.wantPlaying && v.paused && v.readyState >= 2) {
        this.tryPlay();
      }
      const isStuck = stuckStartupSeek || v.readyState < 2 || (this.wantPlaying && !v.paused && v.currentTime <= 0.15 && v.readyState < 3);
      if (isStuck && stallChecks < 6) {
        stallChecks += 1;
        const hasAnyBuffer = Boolean(v.buffered && v.buffered.length > 0);
        const hlsState = String(this.hls?.streamController?.state || '');
        const isNativeLoading = Boolean(this.useNativeHls && !v.error && v.networkState !== 3 && Boolean(v.currentSrc || v.src));
        const hlsRecentActivity = Boolean(this.hls && this._hlsLastActivityAt && (Date.now() - this._hlsLastActivityAt) < (stallWindowMs + 4000));
        const isHlsLoading = Boolean(this.hls && (hlsRecentActivity || hlsState === 'FRAG_LOADING' || hlsState === 'PARSING' || hlsState === 'WAITING_LEVEL' || !this.hls.levels?.length || v.networkState === 2));
        const isActivelyLoading = hasAnyBuffer || isNativeLoading || isHlsLoading;
        if (stallChecks <= (isMobViewport ? 3 : 2) && isActivelyLoading) {
          try {
            if (this.hls) {
              if (this.hls.levels?.length > 1) this.hls.nextAutoLevel = this.abr?.getLowestLevelIndex?.() ?? 0;
              // v316: If cold mid-episode seek or initial fragment fetch stalled with no buffer, kick startLoad on a fresh socket!
              if (stuckStartupSeek || (stallChecks >= 2 && !hasAnyBuffer)) {
                const kickPos = Number(v.currentTime || this.initialSeekPending || 0);
                this.hls.startLoad(kickPos > 0.5 ? kickPos : -1);
              }
            }
            if (v.readyState >= 2 && this.wantPlaying && v.paused) this.tryPlay();
          } catch (e) { /* ignore */ }
          this.watchdogTimer = setTimeout(checkUniversalStall, stallWindowMs);
        } else {
          const nextStuckAlt = popNextFallbackAlt();
          if (nextStuckAlt) {
            stallChecks = 0;
            loadCandidateUrl(nextStuckAlt);
            this.watchdogTimer = setTimeout(checkUniversalStall, stallWindowMs);
          } else if (isHls && canHlsJsNow() && !this.hls && !triedHlsFallback) {
          triedHlsFallback = true;
          useNativeHls = false;
          this.useNativeHls = false;
          v.removeAttribute('src');
          attachHlsJs(this.currentUrl || url);
          this.watchdogTimer = setTimeout(checkUniversalStall, stallWindowMs);
        } else if (stallChecks < 2 && this.hls) {
          try {
            if (this.hls.levels?.length > 1) this.hls.nextAutoLevel = this.abr?.getLowestLevelIndex?.() ?? 0;
          } catch (e) { /* ignore */ }
          this.watchdogTimer = setTimeout(checkUniversalStall, stallWindowMs);
          } else {
            handleExhaustedCandidates(this.currentUrl);
          }
        }
      } else if (isStuck) {
        handleExhaustedCandidates(this.currentUrl);
      }
    };
    this.watchdogTimer = setTimeout(checkUniversalStall, stallWindowMs);
    clearInterval(this.playbackWatchdog);
    let lastWatchdogPos = -1;
    let consecutiveMidStalls = 0;
    const getDecodedVideoFrames = () => {
      try {
        if (typeof v.getVideoPlaybackQuality === 'function') {
          const qf = v.getVideoPlaybackQuality()?.totalVideoFrames;
          if (typeof qf === 'number' && Number.isFinite(qf) && qf >= 0) return qf;
        }
      } catch (_) {}
      if (typeof v.webkitDecodedFrameCount === 'number' && Number.isFinite(v.webkitDecodedFrameCount) && v.webkitDecodedFrameCount >= 0) {
        return v.webkitDecodedFrameCount;
      }
      return -1;
    };
    const clampSafeSeek = (targetPos) => {
      const dur = Number(v.duration || 0);
      if (Number.isFinite(dur) && dur > 3) return Math.max(0, Math.min(dur - 0.8, targetPos));
      return Math.max(0, targetPos);
    };
    const findBufferedJumpAhead = (ranges, curPos, maxGapSec = 11.5) => {
      if (!ranges || !ranges.length) return -1;
      try {
        for (let i = 0; i < ranges.length; i += 1) {
          const bStart = ranges.start(i);
          const bEnd = ranges.end(i);
          if (bStart > curPos + 0.08 && bStart - curPos <= maxGapSec && bEnd > bStart + 1.2) {
            return bStart + 0.06;
          }
        }
      } catch (_) {}
      return -1;
    };
    this.playbackWatchdog = setInterval(() => {
      if (this._destroyed || this.video !== v || this.hasEnded || v.ended) return;
      const curT = Number(v.currentTime || 0);
      const isHiddenNow = typeof document !== 'undefined' && document.hidden;
      if (v.seeking) {
        if (!this._seekingSinceMs) this._seekingSinceMs = Date.now();
      } else {
        this._seekingSinceMs = 0;
      }
      const stuckSeekingMs = this._seekingSinceMs ? (Date.now() - this._seekingSinceMs) : 0;
      // v307: If v.seeking stays stuck >= 5s (hung CDN socket after user/sync/recovery seek), NEVER blind the watchdog!
      const isStuckSeek = Boolean(v.seeking && stuckSeekingMs >= 5000);
      // v306: Check A/V liveness whenever time advances at readyState >= 2 (closes the readyState === 2 video-freeze dead zone!).
      if (!v.paused && !v.seeking && v.readyState >= 2 && Math.abs(curT - lastWatchdogPos) > 0.15) {
        consecutiveMidStalls = 0;
        lastWatchdogPos = curT;
        if (v.readyState >= 3) clearBuf();
        const isAudibleNow = Boolean(!v.muted && v.volume > 0 && !this.userExplicitMuted);
        if (isAudibleNow) {
          if (hasWebAudioGraph(v)) {
            const sharedCtx = getSharedAudioContext(false);
            if (sharedCtx && sharedCtx.state !== 'running' && !isHiddenNow) {
              resumeSharedAudioContext();
            }
          }
          // Native HLS (iOS Safari): ensure separate audio track never stays silently deselected after fullscreen/seek/DEFAULT=NO.
          if (v.audioTracks && v.audioTracks.length > 0) {
            let anyEnabled = false;
            for (let ai = 0; ai < v.audioTracks.length; ai += 1) {
              if (v.audioTracks[ai]?.enabled) { anyEnabled = true; break; }
            }
            if (!anyEnabled) {
              try {
                this.subs?._applyNativeAudioSelection?.();
                let stillNone = true;
                for (let ai = 0; ai < v.audioTracks.length; ai += 1) {
                  if (v.audioTracks[ai]?.enabled) { stillNone = false; break; }
                }
                if (stillNone) v.audioTracks[0].enabled = true;
              } catch (_) {}
            }
          }
          // v306: Continuously track decoded audio bytes on every advancing tick so dead/silent audio is caught even if aBuf looks buffered or on muxed/native streams.
          const hasAudBytesMetric = typeof v.webkitAudioDecodedByteCount === 'number' && Number.isFinite(v.webkitAudioDecodedByteCount);
          const curAudBytes = hasAudBytesMetric ? v.webkitAudioDecodedByteCount : -1;
          if (curAudBytes > 0) this._audioSeenDecodedBytes = true;
          let audBytesAdvancing = false;
          if (hasAudBytesMetric) {
            if (this._lastAudioDecodedBytes < 0) {
              this._lastAudioDecodedBytes = curAudBytes;
              this._audioSilentStartPos = curT;
              audBytesAdvancing = curAudBytes > 0;
            } else if (curAudBytes - this._lastAudioDecodedBytes >= 256) {
              this._lastAudioDecodedBytes = curAudBytes;
              this._audioSilentStartPos = curT;
              this._audioFreezeStrikes = 0;
              this._audStarveTicks = 0;
              audBytesAdvancing = true;
            }
          }
          // HLS.js audio track & SourceBuffer guard: protect BOTH separate-audio AND muxed MPEG-TS streams!
          let hlsAudioStarved = false;
          if (this.hls) {
            if (Array.isArray(this.hls.audioTracks) && this.hls.audioTracks.length > 0) {
              if (typeof this.hls.audioTrack !== 'number' || this.hls.audioTrack < 0) {
                try { this.subs?._applyHlsAudioSelection?.(false); } catch (_) {}
                if (typeof this.hls.audioTrack !== 'number' || this.hls.audioTrack < 0) {
                  try { this.hls.audioTrack = 0; } catch (_) {}
                }
              }
            }
            try {
              const audSb = this.hls.bufferController?.sourceBuffer?.audio;
              const audRanges = audSb?.buffered;
              if (audSb && curT > 2.5) {
                let audCoversNow = false;
                if (audRanges && audRanges.length > 0) {
                  for (let bi = 0; bi < audRanges.length; bi += 1) {
                    if (audRanges.start(bi) - 0.35 <= curT && audRanges.end(bi) + 0.35 >= curT) {
                      audCoversNow = true;
                      break;
                    }
                  }
                }
                if (!audCoversNow) {
                  this._audStarveTicks = (this._audStarveTicks || 0) + 1;
                  if (this._audStarveTicks >= 2 && !audBytesAdvancing) hlsAudioStarved = true;
                } else {
                  this._audStarveTicks = 0;
                }
              } else {
                this._audStarveTicks = 0;
              }
            } catch (_) {}
          }
          const decoderAudioDead = Boolean(
            !this.useNativeHls
            && Boolean(this.hls)
            && hasAudBytesMetric
            && this._audioSeenDecodedBytes
            && !v.muted
            && v.volume > 0
            && curT > 3.0
            && this._audioSilentStartPos >= 0
            && (curT - this._audioSilentStartPos) >= 5.0
            && !audBytesAdvancing
            && (hlsAudioStarved || (this._audStarveTicks || 0) >= 2 || (curT - this._audioSilentStartPos) >= 7.5)
          );
          const triggerAudioRecovery = () => {
            const nowMs = Date.now();
            if (this._lastAudioRecoverAt && nowMs - this._lastAudioRecoverAt <= 6000) return;
            this._lastAudioRecoverAt = nowMs;
            this._audioFreezeStartPos = curT;
            this._audioSilentStartPos = curT;
            if (hasAudBytesMetric && curAudBytes >= 0) this._lastAudioDecodedBytes = curAudBytes;
            const strike = this._audioFreezeStrikes || 0;
            this._audioFreezeStrikes = strike + 1;
            try {
              if (hasWebAudioGraph(v)) resumeSharedAudioContext();
              if (this.hls) {
                if (strike === 0) {
                  // Stage 1: Jump over any audio SourceBuffer gap or flush stalled audio buffer & reload at curT.
                  const audJump = findBufferedJumpAhead(this.hls.bufferController?.sourceBuffer?.audio?.buffered, curT, 4.5);
                  if (audJump > curT) {
                    const safeAudT = clampSafeSeek(audJump);
                    this._authorizeInternalSeek(safeAudT);
                    v.currentTime = safeAudT;
                    this.hls.startLoad(safeAudT);
                  } else {
                    try {
                      if (window.Hls?.Events?.BUFFER_FLUSHING) {
                        this.hls.trigger(window.Hls.Events.BUFFER_FLUSHING, {
                          startOffset: Math.max(0, curT - 0.5),
                          endOffset: curT + 1.5,
                          type: 'audio',
                        });
                      }
                    } catch (_) {}
                    this.hls.startLoad(curT);
                    const microT = clampSafeSeek(curT + 0.08);
                    this._authorizeInternalSeek(microT);
                    v.currentTime = microT;
                  }
                } else if (strike === 1) {
                  // Stage 2: Full MSE media recovery at curT + authorized micro-nudge.
                  this.hls.recoverMediaError();
                  this.hls.startLoad(curT);
                  const microT = clampSafeSeek(curT + 0.15);
                  this._authorizeInternalSeek(microT);
                  v.currentTime = microT;
                } else if (strike === 2) {
                  // Stage 3: Only swapAudioCodec if audio never decoded; if it was working, cleanly reload stream at curT.
                  if (!this._audioSeenDecodedBytes) {
                    const nextA = clampSafeSeek(curT + 0.25);
                    this.hls.swapAudioCodec?.();
                    this.hls.recoverMediaError();
                    this.hls.startLoad(nextA);
                    this._authorizeInternalSeek(nextA);
                    v.currentTime = nextA;
                  } else if (this.currentUrl) {
                    loadCandidateUrl(this.currentUrl, null, curT);
                  }
                } else {
                  // Stage 4: Clean MSE teardown & reload / alt server at curT
                  this._audioFreezeStrikes = 0;
                  const nextAlt = popNextFallbackAlt();
                  if (nextAlt) {
                    loadCandidateUrl(nextAlt);
                  } else if (this.currentUrl) {
                    loadCandidateUrl(this.currentUrl);
                  }
                }
              } else {
                // Native HLS (iOS Safari) / direct video audio-drop recovery
                if (strike === 0) {
                  if (v.audioTracks && v.audioTracks.length > 0) {
                    let activeIdx = 0;
                    for (let ai = 0; ai < v.audioTracks.length; ai += 1) {
                      if (v.audioTracks[ai]?.enabled) { activeIdx = ai; break; }
                    }
                    v.audioTracks[activeIdx].enabled = false;
                    v.audioTracks[activeIdx].enabled = true;
                  }
                  v.currentTime = clampSafeSeek(curT + 0.25);
                } else if (strike === 1 && this.currentUrl) {
                  loadCandidateUrl(this.currentUrl);
                } else {
                  this._audioFreezeStrikes = 0;
                  const nextAlt = popNextFallbackAlt();
                  if (nextAlt) loadCandidateUrl(nextAlt);
                  else if (this.currentUrl) loadCandidateUrl(this.currentUrl);
                }
              }
            } catch (_) {}
          };
          if (!this.useNativeHls && Boolean(this.hls) && (hlsAudioStarved || decoderAudioDead) && !isHiddenNow) {
            triggerAudioRecovery();
          }
        } else {
          this._lastAudioDecodedBytes = -1;
          this._audioSilentStartPos = -1;
          this._audioFreezeStartPos = -1;
          this._audioFreezeStrikes = 0;
          this._audStarveTicks = 0;
        }
        // v306 + v399: Video-frozen-while-audio-plays detector only for hls.js MSE (skip Native HLS / fullscreen / PiP to avoid false-positive AVPlayer seeks/reloads)
        const inNativeViewNow = Boolean(v.webkitDisplayingFullscreen || v.webkitPresentationMode === 'fullscreen' || v.webkitPresentationMode === 'picture-in-picture' || this.isPiP?.());
        if (!this.isMusic && !isHiddenNow && !this.useNativeHls && Boolean(this.hls) && !inNativeViewNow && v.videoWidth > 0) {
          const totalFrames = getDecodedVideoFrames();
          if (totalFrames >= 0) {
            if (this._lastVideoFreezeFrames < 0 || totalFrames !== this._lastVideoFreezeFrames) {
              this._lastVideoFreezeFrames = totalFrames;
              this._videoFreezeStartPos = curT;
              this._videoFreezeNudged = false;
              this._videoFreezeStrikes = 0;
            } else if (this._videoFreezeStartPos >= 0 && (curT - this._videoFreezeStartPos) >= 6.5) {
              const nowMs = Date.now();
              if (!this._lastVideoRecoverAt || nowMs - this._lastVideoRecoverAt >= 8000) {
                this._lastVideoRecoverAt = nowMs;
                const vStrike = this._videoFreezeStrikes || 0;
                this._videoFreezeStrikes = vStrike + 1;
                this._videoFreezeStartPos = curT;
                const vidSbRanges = this.hls?.bufferController?.sourceBuffer?.video?.buffered || v.buffered;
                const holeJump = findBufferedJumpAhead(vidSbRanges, curT, 12.0);
                try {
                  if (vStrike === 0) {
                    // Stage 1 (~3.5s): Jump past stuck GOP / segment seam (1.25s or buffered hole end) + kick loader
                    const targetV = holeJump > curT ? clampSafeSeek(holeJump) : clampSafeSeek(curT + 1.25);
                    this._videoFreezeNudged = true;
                    this._authorizeInternalSeek(targetV);
                    v.currentTime = targetV;
                    this.hls?.startLoad?.(targetV);
                    if (this.wantPlaying && v.paused) this.tryPlay();
                  } else if (vStrike === 1) {
                    // Stage 2 (~7.5s): Flush stuck video SourceBuffer + recoverMediaError (hls.js) OR clean reload at curT+1s (native HLS)
                    const targetV = holeJump > curT ? clampSafeSeek(holeJump) : clampSafeSeek(curT + 1.2);
                    if (this.hls) {
                      try {
                        if (window.Hls?.Events?.BUFFER_FLUSHING) {
                          this.hls.trigger(window.Hls.Events.BUFFER_FLUSHING, {
                            startOffset: Math.max(0, curT - 1.0),
                            endOffset: curT + 2.0,
                            type: 'video',
                          });
                        }
                      } catch (_) {}
                      this.hls.recoverMediaError();
                      this.hls.startLoad(targetV);
                      this._authorizeInternalSeek(targetV);
                      v.currentTime = targetV;
                    } else if (this.currentUrl) {
                      loadCandidateUrl(this.currentUrl);
                    }
                  } else {
                    // Stage 3 (~12s): Clean stream reload / alt server switch so video NEVER stays frozen while audio plays!
                    this._videoFreezeStrikes = 0;
                    const nextAlt = popNextFallbackAlt();
                    if (nextAlt) {
                      loadCandidateUrl(nextAlt);
                    } else if (this.currentUrl && (this._nativeMidReloads || 0) < 2) {
                      this._nativeMidReloads = (this._nativeMidReloads || 0) + 1;
                      loadCandidateUrl(this.currentUrl);
                    } else {
                      handleExhaustedCandidates(this.currentUrl);
                    }
                  }
                } catch (_) {}
              }
            }
          }
        }
        return;
      }
      if (!this.wantPlaying || (v.seeking && !isStuckSeek) || isHiddenNow || this.isPiP() || (typeof window !== 'undefined' && window.__kinoxHost?._nativeIosPipActive)) {
        consecutiveMidStalls = 0;
        lastWatchdogPos = curT;
        this._lastVideoFreezeFrames = -1;
        this._videoFreezeStartPos = -1;
        this._videoFreezeNudged = false;
        this._videoFreezeStrikes = 0;
        this._lastAudioDecodedBytes = -1;
        this._audioSilentStartPos = -1;
        this._audioFreezeStartPos = -1;
        this._audioFreezeStrikes = 0;
        this._audStarveTicks = 0;
        return;
      }
      const isStartupStall = v.readyState < 2 && Date.now() - (this.loadedAtMs || 0) > 8000;
      if ((Math.abs(curT - lastWatchdogPos) < 0.08 && curT > 0.5) || isStartupStall || isStuckSeek) {
        consecutiveMidStalls += 1;
        if (v.paused && v.readyState >= 2) {
          this.tryPlay();
        }
        // v306 + v406: Jump single missing/evicted 4-10s segment gaps (up to 11.5s) as early as first stall!
        if (!isStuckSeek && consecutiveMidStalls >= 1 && !this.isBuffered(curT + 0.25) && Date.now() - (this._lastGapJumpAt || 0) > 6000) {
          const jumpT = findBufferedJumpAhead(v.buffered, curT, 11.5);
          if (jumpT > curT) {
            this._lastGapJumpAt = Date.now();
            const safeJumpT = clampSafeSeek(jumpT);
            this._authorizeInternalSeek(safeJumpT);
            try { v.currentTime = safeJumpT; } catch (_) {}
            consecutiveMidStalls = 0;
            return;
          }
        }
        const bufNow = this._getBufferAheadSec();
        if (consecutiveMidStalls === 2 && (this.hls || this.useNativeHls)) {
          try {
            if (this.hls && this.abr && this.hls.levels?.length > 1) {
              const curLvl = this.hls.currentLevel >= 0 ? this.hls.currentLevel : (this.hls.nextAutoLevel ?? this.hls.loadLevel ?? 0);
              this._applyAbrDecision(this.abr.handleStall({ reason: 'stall', bufAheadSec: bufNow, currentHlsLevel: curLvl }));
            } else if (this.useNativeHls) {
              this._handleNativeHlsStall('stall');
            }
            // v308 + v399 + v406: Close 0.30..0.80s dead zone; micro-nudge hls.js when >= 0.45s buffered ahead.
            if (this.hls && !isStuckSeek && bufNow >= 0.45) {
              const nudgeT = clampSafeSeek(curT + 0.35);
              this._authorizeInternalSeek(nudgeT);
              v.currentTime = nudgeT;
              if (this.wantPlaying && v.paused) this.tryPlay();
            }
            // v307 + v319 + v399 + v406: Abort & retry load if seek is stuck (>6.5s) or buffer < 0.45s with idle/silent HLS loader (>6.5s silent).
            if (this.hls) {
              const hlsState2 = String(this.hls.streamController?.state || '');
              const hlsSilent2 = Date.now() - (this._hlsLastActivityAt || 0);
              if ((isStuckSeek && hlsSilent2 > 6500) || (!isStuckSeek && bufNow < 0.45 && (hlsState2 === 'IDLE' || hlsSilent2 > 6500))) {
                this._lastHlsKickAt = Date.now();
                this.hls.stopLoad?.();
                this.hls.startLoad(clampSafeSeek(curT + 0.15));
              }
            }
          } catch (err) { /* ignore */ }
        } else if (consecutiveMidStalls === 3) {
          try {
            if (this.hls) {
              const hlsState3 = String(this.hls.streamController?.state || '');
              const hlsSilent3 = Date.now() - (this._hlsLastActivityAt || 0);
              const curLvl = this.hls.currentLevel >= 0 ? this.hls.currentLevel : (this.hls.nextAutoLevel ?? this.hls.loadLevel ?? 0);
              if (this.hls.levels?.length > 1 && this.abr) {
                this._applyAbrDecision(this.abr.handleStall({ reason: hlsSilent3 > 6500 ? 'timeout' : 'stall', bufAheadSec: bufNow, currentHlsLevel: curLvl }));
              } else if (this.hls.levels?.length > 1 && curLvl > 0) {
                this.hls.nextAutoLevel = this.abr?.getLowestLevelIndex?.() ?? 0;
              }
              if (bufNow < 0.45 && (hlsState3 === 'IDLE' || hlsSilent3 > 6500)) {
                this.hls.startLoad(clampSafeSeek(curT + 0.25));
              }
              if (bufNow >= 0.45) {
                const next3 = clampSafeSeek(curT + 0.5);
                this._authorizeInternalSeek(next3);
                v.currentTime = next3;
                if (this.wantPlaying && v.paused) this.tryPlay();
              }
            }
          } catch (err) { /* ignore */ }
        } else if (consecutiveMidStalls === 4) {
          const nowMs = Date.now();
          if (!this._lastHlsKickAt || nowMs - this._lastHlsKickAt > 6000) {
            this._lastHlsKickAt = nowMs;
            if (this.hls) {
              try {
                if (this.hls.levels?.length > 1) this.hls.nextAutoLevel = this.abr?.getLowestLevelIndex?.() ?? 0;
                const hlsState = String(this.hls.streamController?.state || '');
                const hlsSilentMs = nowMs - (this._hlsLastActivityAt || 0);
                // v307 + v399 + v406: Abort wedged FRAG_LOADING sockets silent > 6.5s instead of interrupting slower CDN segments.
                if (hlsState !== 'FRAG_LOADING' || hlsSilentMs > 6500 || isStuckSeek) {
                  this.hls.stopLoad?.();
                  this.hls.startLoad(clampSafeSeek(curT + 0.5));
                }
                if (this.wantPlaying && v.paused) this.tryPlay();
              } catch (_) {}
            } else if (bufNow >= 1.0 && !isStuckSeek) {
              // v399: Native HLS (iOS Safari) wedged with buffer ahead — single gentle micro-nudge without tearing down AVPlayer.
              try {
                const nudgeNative = clampSafeSeek(curT + 0.35);
                this._authorizeInternalSeek(nudgeNative);
                v.currentTime = nudgeNative;
                if (this.wantPlaying && v.paused) this.tryPlay();
              } catch (_) {}
            }
          }
        } else if (consecutiveMidStalls === 7 && !this.hls && this.currentUrl && curT > 1 && (this._progWatchRetries || 0) < 3) {
          // v308 + v399: Only after ~14s of continuous Native HLS freeze, cleanly reload same stream +1.0s past stuck frame.
          this._progWatchRetries = (this._progWatchRetries || 0) + 1;
          consecutiveMidStalls = 0;
          try {
            loadCandidateUrl(this.currentUrl, null, clampSafeSeek(curT + 1.0));
          } catch (_) {}
        } else if (consecutiveMidStalls === 6) {
          try {
            if (this.hls) {
              if (isStuckSeek && Date.now() - (this._hlsLastActivityAt || 0) > 10000) {
                // v307: Hung CDN socket during seek for >17s -> jump straight to a genuinely distinct backup server!
                consecutiveMidStalls = 0;
                const nextAlt = popNextFallbackAlt();
                if (nextAlt) {
                  loadCandidateUrl(nextAlt);
                  return;
                }
              }
              if (this.hls.levels?.length > 1) this.hls.nextAutoLevel = this.abr?.getLowestLevelIndex?.() ?? 0;
              const nowJumpMs = Date.now();
              const roomHostCid = state.mesh?.host_id || state.mesh?.hostId || '';
              const isViewerNow = Boolean(state.mesh?.id && roomHostCid && state.clientId && state.clientId !== roomHostCid);
              if (isViewerNow && nowJumpMs - (this._lastWatchdogJumpAt || 0) < 6000) return;
              this._lastWatchdogJumpAt = nowJumpMs;
              const nextR = clampSafeSeek(curT + 0.8);
              this.hls.recoverMediaError();
              this.hls.startLoad(nextR);
              if (bufNow >= 0.4 || isStuckSeek || (nowJumpMs - (this._hlsLastActivityAt || 0)) > 4500) {
                v.currentTime = nextR;
              }
              if (this.wantPlaying && v.paused) this.tryPlay();
            } else if (this.currentUrl && (this._nativeMidReloads || 0) < 1) {
              // v308: Try one fresh cache-busted reload +2.0s past the stuck frame before abandoning Turkish Dub for a fallback server!
              this._nativeMidReloads = (this._nativeMidReloads || 0) + 1;
              const sep = this.currentUrl.includes('?') ? '&' : '?';
              const bustU = this.currentUrl.replace(/([?&])rc=\d+(&?)/g, (_m, p1, p2) => (p1 === '?' && p2 ? '?' : (p2 ? p1 : '')));
              const freshU = bustU.includes('&ext=.m3u8')
                ? bustU.replace('&ext=.m3u8', `&rc=${Date.now()}&ext=.m3u8`)
                : `${bustU}${sep}rc=${Date.now()}`;
              loadCandidateUrl(freshU, null, clampSafeSeek(curT + 2.0));
            } else {
              const nextAlt = popNextFallbackAlt();
              if (nextAlt) {
                consecutiveMidStalls = 0;
                loadCandidateUrl(nextAlt);
              }
            }
          } catch (_) {}
        } else if (consecutiveMidStalls === 8) {
          try {
            if (this.hls) {
              if (this.hls.levels?.length > 1) this.hls.nextAutoLevel = this.abr?.getLowestLevelIndex?.() ?? 0;
              const nextR = clampSafeSeek(curT + 1.0);
              this.hls.recoverMediaError();
              this.hls.startLoad(nextR);
              this._authorizeInternalSeek(nextR);
              v.currentTime = nextR;
              if (this.wantPlaying && v.paused) this.tryPlay();
            } else {
              const nextAlt = popNextFallbackAlt();
              if (nextAlt) {
                consecutiveMidStalls = 0;
                loadCandidateUrl(nextAlt);
              }
            }
          } catch (_) {}
        } else if (consecutiveMidStalls >= 10) {
          // v307: Escalate cleanly at ~20s — switch to a genuinely distinct backup server or refresh expired upstream CDN tokens!
          consecutiveMidStalls = 0;
          const nextAlt = popNextFallbackAlt();
          if (nextAlt) {
            loadCandidateUrl(nextAlt);
          } else {
            handleExhaustedCandidates(this.currentUrl);
          }
        }
      } else {
        consecutiveMidStalls = 0;
        lastWatchdogPos = curT;
      }
    }, 2000);

    // YouTube-style periodic ABR evaluator (proactive buffer-low downshift + smooth bandwidth-recovery upshift)
    clearInterval(this._abrTickTimer);
    this._abrTickTimer = setInterval(() => {
      if (this._destroyed || this.video !== v || this.hasEnded || v.ended) return;
      if (typeof document !== 'undefined' && document.hidden && !this.isPiP()) return;
      const isPlayingNow = Boolean(!v.paused && !v.seeking && v.readyState >= 2);
      const bufAhead = this._getBufferAheadSec();
      if (this.hls && this.abr && this.hls.levels?.length > 1) {
        const curLvl = this.hls.currentLevel >= 0 ? this.hls.currentLevel : (this.hls.loadLevel ?? -1);
        const decision = this.abr.evaluateTick({
          playing: isPlayingNow,
          bufAheadSec: bufAhead,
          currentHlsLevel: curLvl,
          hlsBwEstimate: Number(this.hls.bandwidthEstimate || 0),
        });
        if (decision?.changed) this._applyAbrDecision(decision);
      } else if (this.useNativeHls && isPlayingNow) {
        this._maybeRecoverNativeHls(bufAhead);
      }
    }, 2000);

    const connObj = typeof navigator !== 'undefined'
      ? (navigator.connection || navigator.mozConnection || navigator.webkitConnection || null)
      : null;
    if (this._netChangeHandler && connObj?.removeEventListener) {
      try { connObj.removeEventListener('change', this._netChangeHandler); } catch (_) {}
    }
    this._netChangeHandler = () => {
      if (this._destroyed || this.video !== v) return;
      const snap = getNetworkSnapshot();
      if (this.hls && this.abr && this.hls.levels?.length > 1) {
        const dec = this.abr.handleNetworkChange(snap);
        if (dec?.changed) this._applyAbrDecision(dec);
      } else if (this.useNativeHls && !this._nativeAbrManualHeight) {
        // Apple AVPlayer performs seamless hardware ABR across HLS master variants natively;
        // never call _switchNativeAbrHeight() (v.src = ...; v.load()) automatically on network-change,
        // because reloading <video> mid-movie freezes playback and resets iOS currentTime to 0:00.
      }
    };
    if (connObj?.addEventListener) {
      try { connObj.addEventListener('change', this._netChangeHandler); } catch (_) {}
    }
  }

  async tryPlay() {
    const v = this.video;
    if (!v || this.hasEnded || v.ended) return;
    if (v.muted && !this.userExplicitMuted && (this.audioUnlocked || navigator.userActivation?.isActive)) {
      v.muted = false;
    }
    try {
      await v.play();
      clearTimeout(this.waitTimer);
      if (this.bufferingReported && v.readyState >= 2) {
        this.bufferingReported = false;
        this.events.onBuffering?.(false);
      }
      if (!v.muted) {
        this.audioUnlocked = true;
        this.events.onUnmuted?.();
      } else {
        this.events.onAutoplayBlocked?.();
      }
    } catch (e) {
      if (!this.video || this.video !== v || this.hasEnded || v.ended) return;
      if (e && e.name === 'AbortError') {
        clearTimeout(this.resumeTimer);
        this.resumeTimer = setTimeout(() => {
          if (this.video === v && this.wantPlaying && !this.hasEnded && v.paused && !v.ended) this.tryPlay();
        }, 150);
        return;
      }
      if (e && e.name === 'NotAllowedError') {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (this.playingReported && this.audioUnlocked && !this.userExplicitMuted) {
          this.events.onAutoplayBlocked?.();
          return;
        }
        v.muted = true;
        this.audioUnlocked = false;
        this.events.onAutoplayBlocked?.();
        try {
          await v.play();
        } catch (e2) {
          this.autoplayHardBlocked = true;
          this.events.onPause?.();
        }
      }
    }
  }

  _activeMediaEl() {
    return (this._iosPipActive && this.iosPipVideo && !this._iosPipIsCanvasOnly) ? this.iosPipVideo : this.video;
  }

  canControlVolume() {
    return canControlElementVolume(this.video, {
      isDirectProxy: Boolean(this._currentIsDirectProxy),
      useNativeHls: Boolean(this.useNativeHls),
      retriedNoCors: Boolean(this.video?._retriedNoCors),
    });
  }

  play() {
    const av = this._activeMediaEl();
    if (this.hasEnded || av?.ended) return;
    if (typeof navigator !== 'undefined' && navigator.userActivation?.isActive) this.autoplayHardBlocked = false;
    this.wantPlaying = true;
    if (this.initialSeekPending >= 0.5) {
      this.loadedAtMs = Date.now();
      this._bindInitSeekIfNeeded?.();
      this._enforceInitialSeekFn?.();
    }
    if (av && av === this.iosPipVideo) { av.play()?.catch?.(() => {}); return; }
    this.tryPlay();
  }
  _nativeIosPipSourceUrl() {
    if (this.isMusic && !(this.video?.videoWidth > 0)) {
      const clipVid = String(this.media?.clipVideoId || this.media?.videoId || '');
      if (/^[A-Za-z0-9_-]{11}$/.test(clipVid) && !this.media?.live) {
        return `/api/rave/yt-pip-hls.m3u8?v=${encodeURIComponent(clipVid)}`;
      }
      if (this.bgMvEl?.src) return this.bgMvEl.src;
    }
    if (!this.currentUrl || this.currentUrl.startsWith('blob:')) return '';
    let base = this._withProxySegs ? this._withProxySegs(this.currentUrl) : this.currentUrl;
    if (/\/api\/rave\/stream(?:\?|_manifest\?)/i.test(base) && !base.includes('max_h=')) {
      base = base.includes('&ext=.m3u8')
        ? base.replace('&ext=.m3u8', '&max_h=720&ext=.m3u8')
        : `${base}${base.includes('?') ? '&' : '?'}max_h=720`;
    }
    return base;
  }
  _syncNativeIosPip(playingOverride = null) {
    if (typeof window === 'undefined' || !window.isWatchlivoNativeIOS || typeof window.watchlivoNativePiP !== 'function') return;
    const eff = this._nativeIosPipSourceUrl();
    if (!this.video || !eff) return;
    this._lastNativeIosSyncAt = Date.now();
    try {
      const absU = new URL(eff, window.location.origin).href;
      const r = this.container?.getBoundingClientRect?.() || { left: 0, top: 80, width: 360, height: 202 };
      const isPlaying = typeof playingOverride === 'boolean' ? playingOverride : (!this.video.paused && this.wantPlaying);
      window.watchlivoNativePiP(isPlaying ? 'sync' : 'pause', {
        url: absU,
        time: this.getTime(),
        rate: this.video.playbackRate || 1,
        playing: isPlaying,
        live: Boolean(this.media?.live),
        muted: Boolean(this.video.muted || this.userExplicitMuted || this.baseVolume <= 0),
        rect: { x: Math.round(r.left || 0), y: Math.round(r.top || 80), width: Math.max(240, Math.round(r.width || 360)), height: Math.max(135, Math.round(r.height || 202)) },
      });
    } catch (_) {}
  }

  _syncAndroidPipState(playingOverride = null) {
    if (typeof window === 'undefined' || !window.Android) return;
    const v = this.video;
    const isPlaying = typeof playingOverride === 'boolean' ? playingOverride : Boolean(v && !v.paused && this.wantPlaying);
    const vw = v?.videoWidth || 16;
    const vh = v?.videoHeight || 9;
    try {
      if (typeof window.Android.setVideoPlayingBounds === 'function') {
        const dpr = Math.max(1, Number(window.devicePixelRatio || 1));
        const r = (v || this.container)?.getBoundingClientRect?.() || { left: 0, top: 0, right: 0, bottom: 0 };
        window.Android.setVideoPlayingBounds(
          isPlaying,
          vw,
          vh,
          Math.max(0, Math.round((r.left || 0) * dpr)),
          Math.max(0, Math.round((r.top || 0) * dpr)),
          Math.max(0, Math.round((r.right || 0) * dpr)),
          Math.max(0, Math.round((r.bottom || 0) * dpr)),
        );
      } else {
        window.Android.setVideoPlaying?.(isPlaying, vw, vh);
      }
    } catch (_) {}
  }

  async enterAutoPiP(reason = 'visibilitychange') {
    const v = this.video;
    if (!v || this._destroyed || !this.wantPlaying || this.hasEnded) return false;
    if (!isAutoPipEnabledForDevice()) return false;
    if (this.isPiP()) return 'already-pip';
    if (typeof document !== 'undefined' && document.documentElement?.classList?.contains('is-android-pip')) return 'already-pip';
    if (typeof window !== 'undefined' && window.__kinoxHost?._nativeIosPipActive) return 'already-pip';

    applyOptimalPipAttributes(v, true);
    const av = this._activeMediaEl();
    if (av && av.paused && !av.ended) {
      try { av.play()?.catch?.(() => {}); } catch (_) {}
    }

    if (typeof window !== 'undefined' && window.isWatchlivoNativeIOS && typeof window.watchlivoNativePiP === 'function') {
      this._syncNativeIosPip(true);
      return 'native-ios-synced';
    }

    if (typeof window !== 'undefined' && window.Android) {
      this._syncAndroidPipState(true);
      if ((reason === 'userLeaveHint' || reason === 'mediaSession') && typeof window.Android.enterPiP === 'function') {
        try {
          if (window.Android.enterPiP(v.videoWidth || 16, v.videoHeight || 9) !== false) return 'entered';
        } catch (_) {}
      }
      return 'native-android-synced';
    }

    if (typeof v.requestPictureInPicture === 'function' && (typeof document === 'undefined' || document.pictureInPictureEnabled !== false) && !v.disablePictureInPicture && v.readyState >= 1) {
      try {
        this.subs?.syncNativeTrackToElement?.(v, true);
        await v.requestPictureInPicture();
        this.events.onPipChange?.(true);
        return 'entered';
      } catch (_) {
        /* Browser requires transient MediaSession 'enterpictureinpicture' activation or WebKit presentation API */
      }
    }

    const targetV = (isIosWebKit() && this.iosPipVideo && (Boolean(this.hls) || hasWebAudioGraph(v) || (this.isMusic && !(v.videoWidth > 0))))
      ? this.iosPipVideo
      : v;
    if (targetV && typeof targetV.webkitSetPresentationMode === 'function' && targetV.webkitPresentationMode !== 'picture-in-picture' && targetV.readyState >= 1) {
      try {
        if (!targetV.webkitSupportsPresentationMode || targetV.webkitSupportsPresentationMode('picture-in-picture')) {
          if (targetV === this.iosPipVideo) {
            this._iosPipActive = true;
            this._lastPipEnterAt = Date.now();
            if (!this._iosPipIsCanvasOnly) {
              const curT = this.getTime();
              if (curT > 0.5 && Math.abs((targetV.currentTime || 0) - curT) > 0.8) {
                try { targetV.currentTime = curT; } catch (_) {}
              }
              targetV.muted = Boolean(this.userExplicitMuted || this.baseVolume <= 0);
              targetV.playbackRate = v.playbackRate || 1;
              this._suppressInlinePauseOnce = true;
              try { v.pause(); } catch (_) {}
              try { this.hls?.stopLoad?.(); } catch (_) {}
            }
            try { targetV.play()?.catch?.(() => {}); } catch (_) {}
          }
          this.subs?.syncNativeTrackToElement?.(targetV, true);
          targetV.webkitSetPresentationMode('picture-in-picture');
          this.events.onPipChange?.(true);
          return 'entered';
        }
      } catch (_) {
        if (this._iosPipActive) {
          this._iosPipActive = false;
          try { this.hls?.startLoad?.(-1); } catch (e) {}
        }
      }
    }
    return false;
  }

  pause() {
    this.wantPlaying = false;
    clearTimeout(this.resumeTimer);
    this._activeMediaEl()?.pause();
    if (this._iosPipIsCanvasOnly) this.video?.pause();
    this._syncAndroidPipState(false);
    this._syncNativeIosPip(false);
  }
  isEnded() { return Boolean(this.hasEnded || this._activeMediaEl()?.ended); }
  seek(t) {
    let target = Math.max(0, Number(t) || 0);
    const dur = this.getDuration();
    const vPre = this._activeMediaEl();
    if (dur > 10 && target >= dur - 0.5 && vPre && vPre.readyState < 2) {
      target = 0;
    }
    if (!dur || target < dur - 2) {
      this.hasEnded = false;
    }
    const v = this._activeMediaEl();
    if (v && (v.seeking || Math.abs((Number(v.currentTime) || 0) - this.lastSeekTarget) < 1.5) && this.lastSeekAt && Date.now() - this.lastSeekAt < 1000 && Math.abs(target - this.lastSeekTarget) < 1.2) {
      return;
    }
    if (v && v.readyState >= 1 && Math.abs((Number(v.currentTime) || 0) - target) < 0.04) {
      return;
    }
    this.lastSeekTarget = target;
    this.highestPlayedPos = target;
    this.lastSeekAt = Date.now();
    this._lastVideoFreezeFrames = -1;
    this._videoFreezeStartPos = -1;
    this._videoFreezeStrikes = 0;
    this._lastAudioDecodedBytes = -1;
    this._audioSilentStartPos = -1;
    this._audioFreezeStrikes = 0;
    this._audStarveTicks = 0;
    this._seekingSinceMs = 0;
    this.subs?.stopDubAudio?.();
    if (v) {
      const notSeekableYet = Boolean(v.readyState < 1 || (this.useNativeHls && v.seekable && v.seekable.length === 0));
      if (notSeekableYet) {
        this.initialSeekPending = target;
        this.loadedAtMs = Date.now();
        this._bindInitSeekIfNeeded?.();
        if (this.hls) {
          try {
            if (this.hls.config) this.hls.config.startPosition = target >= 0.5 ? target : -1;
            this.hls.startLoad?.(target >= 0.5 ? target : -1);
          } catch (_) {}
        }
        try { if (v.readyState >= 1) v.currentTime = target; } catch (_) {}
        if (!this._pendingMetaSeekBound) {
          this._pendingMetaSeekBound = true;
          const onPendingMetaSeek = () => {
            this._pendingMetaSeekBound = false;
            if (this._destroyed || this.video !== v) return;
            if (this.initialSeekPending > 0.5 && Math.abs((v.currentTime || 0) - this.initialSeekPending) > 1.2) {
              try { v.currentTime = this.initialSeekPending; } catch (e) { /* ignore */ }
            }
          };
          v.addEventListener('loadedmetadata', onPendingMetaSeek, { once: true });
          this._vCleanups?.push(() => {
            this._pendingMetaSeekBound = false;
            try { v.removeEventListener('loadedmetadata', onPendingMetaSeek); } catch (_) {}
          });
        }
      } else {
        // Media is seekable: clear initialSeekPending and perform one clean seek (never trap manual scrubs in enforceInitialSeek loop)
        this._clearInitSeekListeners?.();
        this.initialSeekPending = 0;
        const unbufferedSeek = Boolean(this.hls && !this.useNativeHls && !this.isBuffered(target));
        if (unbufferedSeek) {
          try {
            if (this.hls.levels?.length > 1 && !this.abr?.manualLocked) {
              this.hls.nextLoadLevel = Math.min(1, this.hls.levels.length - 1);
            }
            this.hls.stopLoad?.();
          } catch (_) {}
        }
        try { v.currentTime = target; } catch (e) { /* ignore */ }
        if (unbufferedSeek) {
          try { this.hls.startLoad?.(target); } catch (_) {}
        }
      }
    }
    this.subs?.clearActiveCue?.();
    if (v && v.readyState >= 2 && (v.videoWidth > 0 || this.isMusic)) {
      this.subs?.onTimeUpdate?.(target, true);
    }
  }
  updateInitialSeek(targetPos) {
    const target = Math.max(0, Number(targetPos) || 0);
    if (target < 0.5) return;
    const knownDur = Number(this._hlsKnownDuration || this.getDuration() || 0);
    if (knownDur > 10 && target >= knownDur - 1.5) return;
    const v = this._activeMediaEl();
    if (!v || v.readyState < 2) {
      const prevTarget = Number(this.initialSeekPending || 0);
      const bigJump = prevTarget <= 0 || Math.abs(target - prevTarget) >= 5.0;
      if (!bigJump) return;
      const nowMs = Date.now();
      this.initialSeekPending = target;
      this.lastSeekTarget = target;
      this.highestPlayedPos = Math.max(this.highestPlayedPos || 0, target);
      this.lastSeekAt = nowMs;
      this.loadedAtMs = nowMs;
      this._bindInitSeekIfNeeded?.();
      if (this.hls && (!this._lastInitStartLoadAt || nowMs - this._lastInitStartLoadAt >= 3000)) {
        this._lastInitStartLoadAt = nowMs;
        try {
          if (this.hls.config) this.hls.config.startPosition = target;
          this.hls.startLoad?.(target);
        } catch (_) {}
      }
      this._enforceInitialSeekFn?.();
    } else if (!v.seeking && Math.abs(Number(v.currentTime || 0) - target) > 2.4) {
      this.seek(target);
    }
  }
  getTime() {
    const v = this._activeMediaEl();
    const nowMs = Date.now();
    const isPausedEl = !v || v.paused;
    if (this.initialSeekPending >= 0.5 && (isPausedEl || nowMs - (this.loadedAtMs || 0) < 20000)) {
      const cur = Number(v?.currentTime || 0);
      if (!v || v.readyState < 1 || v.seeking || (isPausedEl && cur < 0.5) || (v.readyState < 2 && Math.abs(cur - this.initialSeekPending) > 2.5)) {
        return this.initialSeekPending;
      }
      if (Math.abs(cur - this.initialSeekPending) <= 3.0) {
        this._clearInitSeekListeners?.();
        this.initialSeekPending = 0;
      }
    }
    if (!v || v.readyState < 1) {
      return Math.max(Number(v?.currentTime || 0), Number(this.initialSeekPending || 0), Number(this.highestPlayedPos || 0));
    }
    if (this.lastSeekAt && nowMs - this.lastSeekAt < 14000) {
      const cur = Number(v.currentTime || 0);
      if (v.seeking || ((this.wantPlaying || v.readyState < 2 || (cur < 1.0 && this.lastSeekTarget > 5)) && v.readyState < 3 && Math.abs(cur - this.lastSeekTarget) > 2.5)) {
        return this.lastSeekTarget;
      }
    }
    return Number(v.currentTime || 0);
  }
  getDuration() {
    const d = Number(this._activeMediaEl()?.duration || this.video?.duration || 0);
    if (Number.isFinite(d) && d > 0) return d;
    return Number.isFinite(this._hlsKnownDuration) && this._hlsKnownDuration > 0 ? this._hlsKnownDuration : 0;
  }
  getBuffered() {
    const v = this._activeMediaEl();
    if (!v || !v.buffered.length) return 0;
    const ct = Number(v.currentTime || 0);
    for (let i = 0; i < v.buffered.length; i += 1) {
      if (ct >= v.buffered.start(i) - 1.5 && ct <= v.buffered.end(i) + 0.5) {
        return v.buffered.end(i);
      }
    }
    return v.buffered.end(v.buffered.length - 1);
  }
  isPaused() { const av = this._activeMediaEl(); return !av || av.paused; }
  isBuffered(t) {
    const b = this._activeMediaEl()?.buffered;
    if (!b) return false;
    for (let i = 0; i < b.length; i += 1) if (t >= b.start(i) - 0.5 && t <= b.end(i) - 0.2) return true;
    return false;
  }
  isBuffering() {
    const v = this._activeMediaEl();
    if (!v) return true;
    if (this.initialSeekPending && Date.now() - (this.loadedAtMs || 0) < 16000 && v.readyState < 3) return true;
    const activePlay = !v.paused || this.wantPlaying;
    const starvedAhead = activePlay && v.readyState < 3 && !this.isBuffered(Number(v.currentTime || 0) + 0.3);
    return Boolean(v.seeking || this.bufferingReported || (activePlay && v.readyState < 2) || starvedAhead);
  }
  setRate(r) {
    if (this.video && Math.abs(this.video.playbackRate - r) >= 0.005) this.video.playbackRate = r;
    if (this.iosPipVideo && Math.abs(this.iosPipVideo.playbackRate - r) >= 0.005) this.iosPipVideo.playbackRate = r;
  }
  getRate() { return Number(this._activeMediaEl()?.playbackRate || 1); }
  setVolume(v) {
    const rawNum = Number(v);
    this.baseVolume = Math.max(0, Math.min(200, Number.isFinite(rawNum) ? rawNum : (isIosWebKit() ? 100 : 80)));
    this.subs.syncVideoVolume();
    if (this.video && (this.hls || hasWebAudioGraph(this.video)) && isIosWebKit()) {
      this._ensureIosPipStandby?.(this.currentUrl);
    }
    this._syncDeckBVolume?.();
  }
  setMuted(m) {
    this.userExplicitMuted = Boolean(m);
    if (!m) {
      this.audioUnlocked = true;
      this.autoplayHardBlocked = false;
      this.subs.unlockDubAudio();
    } else {
      this.subs.stopDubAudio();
    }
    if (this.video) this.video.muted = Boolean(m);
    this.subs.syncVideoVolume();
    this._syncDeckBVolume?.();
    if (!m) this.events.onUnmuted?.();
  }
  isMuted() { return !!this.video?.muted; }
  getSubtitleTracks() { return this.subs.subtitleTracks; }
  getSelectedSubtitleId() { return this.subs.selectedSubId; }
  setSubtitleTrack(id) { return this.subs.setSubtitleTrack(id); }
  getAudioTracks() { return this.subs.audioTracks; }
  getSelectedAudioId() { return this.subs.selectedAudioId; }
  setAudioTrack(id) { return this.subs.setAudioTrack(id); }
  _authorizeInternalSeek(targetPos) {
    this.lastSeekAt = Date.now();
    if (Number.isFinite(targetPos)) this._lastAuthorizedPos = targetPos;
  }
  switchStreamSource(newUrl, shouldPlay = null, overrideResumePos = null) {
    if (!newUrl || !this.video) return;
    if (shouldPlay === true || (shouldPlay === null && (this.wantPlaying || !this.video.paused || isRoomMediaPlaying(state?.mesh?.media)))) {
      this.wantPlaying = true;
    }
    if (this.currentUrl && this.currentUrl !== newUrl) {
      this._pushFallbackAlt?.(this.currentUrl);
    }
    this.subs?.resetStreamAudioBindings?.();
    if (typeof this._loadCandidateUrl === 'function') {
      this._fastSwitchOnce = true;
      this._loadCandidateUrl(newUrl, () => {
        if (this.subs?.selectedSubId && this.subs.selectedSubId !== 'off') {
          const trk = this.subs.subtitleTracks.find((t) => t.id === this.subs.selectedSubId);
          if (trk) this.subs._attachNativeTrack(trk);
        }
        this.subs?.onTimeUpdate?.(this.getTime(), true);
        if (this.wantPlaying && this.video && this.video.paused && !this.video.ended) {
          this.tryPlay();
        }
      }, overrideResumePos, { isUserSwitch: true });
    }
  }
  _hasTrDubStream(media) {
    const audList = [
      ...(Array.isArray(media?.audioTracks) ? media.audioTracks : []),
      ...(Array.isArray(this.subs?.audioTracks) ? this.subs.audioTracks : []),
    ];
    const hasAudTr = audList.some((t) => t && t.mode !== 'tts' && t.id !== 'tr-ai-dub' && (
      t.id === 'tr-dub' || String(t.id || '').startsWith('tr-dub-') || t.id === 'tr-orig'
      || t.audioLang === 'tr' || t.lang === 'tr' || t.targetLang === 'tr'
    ) && (t.url || typeof t.hlsIndex === 'number' || typeof t.nativeIndex === 'number'));
    if (hasAudTr) return true;
    const srvs = Array.isArray(media?.servers) ? media.servers : [];
    return srvs.some((s) => s && s.url && (
      (Array.isArray(s.audioLangs) && s.audioLangs.includes('tr'))
      || s.audioLang === 'tr' || s.lang === 'tr'
      || /dublaj|tr\s*dub/i.test(String(s.label || ''))
    ));
  }
  async _runBackgroundDubSearch(media, seq, targetVideo) {
    if (!media || this._destroyed || this.video !== targetVideo || this._dubSearchSeq !== seq) return;
    const stripEpSuffix = (s) => String(s || '').replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim();
    const cleanDisp = stripEpSuffix(media.seriesTitle || media.displayTitle || media.title || '');
    const cleanOrig = stripEpSuffix(media.originalTitle || cleanDisp || media.title || '');
    const rawTmdb = /^\d+$/.test(String(media.tmdbId || '').trim())
      ? String(media.tmdbId).trim()
      : (String(media.id || '').match(/^(?:tmdb-(?:tv|movie)-)?(\d+)$/i)?.[1] || '');
    const genresStr = Array.isArray(media.genres)
      ? media.genres.map((g) => (typeof g === 'object' ? (g?.id ?? g?.name ?? '') : g)).filter(Boolean).join(',')
      : String(media.genres || '');
    const isAnim = Boolean(
      media.isAnimation
      || (Array.isArray(media.genres) && media.genres.some((g) => g === 16 || g?.id === 16 || /anim/i.test(String(g?.name || g || ''))))
      || /animasyon|animation|cartoon|çizgi/i.test(String(media.category || media.genre || genresStr || ''))
    );
    const excludeSources = Array.from(new Set(
      (Array.isArray(media.servers) ? media.servers : [])
        .map((s) => String(s?.source || '').trim())
        .filter(Boolean)
    )).join(',');
    const qs = new URLSearchParams({
      tmdbId: rawTmdb,
      imdbId: String(media.imdbId || ''),
      mtype: String(media.mediaType || 'movie'),
      title: cleanOrig || cleanDisp,
      displayTitle: cleanDisp,
      originalTitle: cleanOrig,
      year: String(media.year || ''),
      origLang: String(media.origLang || ''),
      season: String(media.season || 1),
      episode: String(media.episode || 1),
      isAnimation: isAnim ? '1' : '0',
      genres: genresStr,
      excludeSources,
    });
    let res = null;
    try {
      res = await api(`/api/rave/resolve-dub?${qs.toString()}`, { timeout: 18000 });
    } catch (_) {
      return;
    }
    if (this._destroyed || this.video !== targetVideo || this._dubSearchSeq !== seq) return;
    if (!res || !res.found) return;
    const rawTrUrl = res.url
      || (Array.isArray(res.audioTracks) ? res.audioTracks.find((t) => t?.url && (t.id === 'tr-dub' || t.audioLang === 'tr' || t.lang === 'tr'))?.url : '')
      || (Array.isArray(res.servers) ? res.servers.find((s) => s?.url)?.url : '')
      || '';
    if (!rawTrUrl) return;
    let rawPref = '';
    try {
      rawPref = String(
        this.subs?.userAudioPref
        || (typeof localStorage !== 'undefined' ? (localStorage.getItem('vortex_audio_lang') || localStorage.getItem('vortex_audio_proxy_pref')) : '')
        || ''
      ).trim().toLowerCase();
    } catch (_) {
      rawPref = String(this.subs?.userAudioPref || '').trim().toLowerCase();
    }
    const pickedOrigExplicitly = Boolean(
      rawPref === 'orig'
      || rawPref.startsWith('orig-')
      || (this.subs?._userPickedAudioForMedia && (this.subs?.selectedAudioId === 'orig' || String(this.subs?.selectedAudioId || '').startsWith('orig-')))
    );
    const shouldAutoSwitch = !pickedOrigExplicitly && (!rawPref || rawPref === 'tr' || rawPref === 'tr-dub' || rawPref.startsWith('tr-dub-'));
    const pairedHalf = Number(res.pairedHalf || 0);
    const pairedDurationSec = Number(res.pairedDurationSec || 0);
    const merged = this.subs?.mergeBackgroundDubResult?.({
      servers: Array.isArray(res.servers) ? res.servers : [],
      audioTracks: Array.isArray(res.audioTracks) ? res.audioTracks : [],
      subtitleTracks: Array.isArray(res.subtitleTracks) ? res.subtitleTracks : [],
      trDubUrl: rawTrUrl,
      pairedHalf,
      pairedDurationSec,
      autoSwitch: shouldAutoSwitch,
    });
    if (Array.isArray(res.servers)) {
      for (const s of res.servers) {
        if (s?.url) this._pushFallbackAlt?.(s.url);
      }
    }
    const switchUrl = merged?.trUrl || rawTrUrl;
    const trackPayload = {
      servers: this.media?.servers,
      audioTracks: this.subs?.audioTracks,
      subtitleTracks: this.subs?.subtitleTracks,
    };
    if (shouldAutoSwitch && switchUrl) {
      const prevWorkingUrl = this.currentUrl;
      if (prevWorkingUrl) this._pushFallbackAlt?.(prevWorkingUrl);
      const curPos = Number(this.getTime?.() || targetVideo.currentTime || 0);
      const targetPos = (pairedHalf === 2 && pairedDurationSec > 600)
        ? (curPos + (pairedDurationSec / 2))
        : (curPos >= 0.5 ? curPos : null);
      this.switchStreamSource(switchUrl, null, targetPos);
      this._pendingDubFoundToast = true;
      this.events.onTracksChanged?.(trackPayload);
      this.events.onDubFound?.({ ...trackPayload, switched: true, url: switchUrl, pairedHalf, pairedDurationSec });
    } else {
      this.events.onTracksChanged?.(trackPayload);
    }
  }
  _getBufferAheadSec() {
    const v = this._activeMediaEl();
    if (!v || !v.buffered || !v.buffered.length) return 0;
    const ct = Number(v.currentTime || 0);
    for (let i = 0; i < v.buffered.length; i += 1) {
      const s = v.buffered.start(i);
      const e = v.buffered.end(i);
      if (ct >= s - 0.5 && ct <= e + 0.5) return Math.max(0, e - ct);
    }
    return 0;
  }
  _applyAbrDecision(decision) {
    if (!decision?.changed || !this.hls) return;
    try {
      const isAsc = this.abr ? this.abr.isAscendingHlsOrder() : true;
      if (isAsc) {
        this.hls.autoLevelCapping = decision.targetHlsIndex;
      }
      if (decision.direction === 'down') {
        this.abrGraceUntil = performance.now() + 9000;
        clearTimeout(this._abrRestoreAutoTimer);
        const bufAhead = this._getBufferAheadSec();
        if (decision.abortCurrent && bufAhead < 1.8) {
          // Immediately abort stuck high-bitrate fragment before buffer empties and freezes
          this.hls.currentLevel = decision.targetHlsIndex;
        } else {
          this.hls.nextLevel = decision.targetHlsIndex;
          this.hls.loadLevel = decision.targetHlsIndex;
          this.hls.nextAutoLevel = decision.targetHlsIndex;
        }
        if (isAsc) {
          this._abrRestoreAutoTimer = setTimeout(() => {
            if (this._destroyed || !this.hls || this.abr?.manualLocked) return;
            try { this.hls.nextLevel = -1; } catch (_) {}
          }, 180);
        }
      } else if (decision.direction === 'up') {
        if (isAsc) {
          this.hls.nextLevel = -1;
        } else {
          const capIdx = this.abr?.getCappedLevelIndex?.() ?? -1;
          this.hls.nextLevel = (capIdx >= 0 && this.abr?.lowBwMode) ? capIdx : decision.targetHlsIndex;
        }
      }
    } catch (_) {}
    this.events.onQualityAutoChanged?.(decision);
    this.events.onTracksChanged?.();
  }
  _switchNativeAbrHeight(nextMaxH, direction = 'down', reason = 'slow-network') {
    const curU = String(this.currentUrl || '');
    if (!this.useNativeHls || !/\/api\/rave\/stream(?:\?|_manifest\?)/i.test(curU) || typeof this._loadCandidateUrl !== 'function') return false;
    const targetUrl = withEdgeAbrParams(curU, { maxHeight: nextMaxH, lowStart: true });
    if (targetUrl === curU) return false;
    this._nativeAbrCapHeight = nextMaxH;
    this._nativeAbrLastSwitchAt = Date.now();
    this._nativeAbrSmoothSince = Date.now();
    if (direction === 'down') this.abrGraceUntil = performance.now() + 10000;
    this._loadCandidateUrl(targetUrl, null, null, { isUserSwitch: true });
    const tag = nextMaxH > 0 ? `${nextMaxH}p` : 'HD';
    this.events.onQualityAutoChanged?.({ changed: true, direction, reason, height: nextMaxH, tag });
    this.events.onTracksChanged?.();
    return true;
  }
  _handleNativeHlsStall(reason = 'stall') {
    // Apple AVPlayer handles adaptive bitrate natively on HLS master manifests.
    // Calling _switchNativeAbrHeight() tears down <video> via v.src=...; v.load(), causing mid-movie freezes & 0:00 resets.
    if (!this.useNativeHls) return;
    this._nativeAbrSmoothSince = Date.now();
  }
  _maybeRecoverNativeHls(bufAheadSec = 0) {
    // Do not auto-reload Native HLS <video> to bump quality; AVPlayer upshifts seamlessly on its own.
    return;
  }
  isAutoQuality() {
    if (this.hls) return !this.abr?.manualLocked;
    if (this.useNativeHls) return !this._nativeAbrManualHeight;
    return true;
  }
  isLowBandwidthPref() {
    return isLowBandwidthMode();
  }
  setLowBandwidthPref(enabled) {
    const nextOn = setLowBandwidthMode(enabled);
    if (this.hls && this.abr) {
      const cap = this.abr.setLowBwMode(nextOn);
      const isAsc = this.abr.isAscendingHlsOrder();
      const capIdx = this.abr.getCappedLevelIndex();
      if (!this.abr.manualLocked) {
        try {
          clearTimeout(this._abrRestoreAutoTimer);
          clearTimeout(this._fastSwitchCapTimer);
          this.hls.autoLevelCapping = cap;
          if (!isAsc) {
            if (capIdx >= 0) {
              this.hls.nextLevel = capIdx;
              if (nextOn) this.hls.currentLevel = capIdx;
            }
          } else if (nextOn && cap >= 0) {
            this.hls.nextLevel = cap;
            this._abrRestoreAutoTimer = setTimeout(() => {
              if (!this._destroyed && this.hls && !this.abr?.manualLocked) {
                try { this.hls.nextLevel = -1; } catch (_) {}
              }
            }, 180);
          } else {
            this.hls.nextLevel = -1;
          }
        } catch (_) {}
      }
      this.events.onTracksChanged?.();
      return nextOn;
    }
    if (this.useNativeHls && !this._nativeAbrManualHeight) {
      this._switchNativeAbrHeight(nextOn ? 480 : 0, nextOn ? 'down' : 'up', 'low-bw-toggle');
    }
    this.events.onTracksChanged?.();
    return nextOn;
  }
  getQualityBadgeText() {
    const vw = this.video?.videoWidth || 0;
    const vh = this.video?.videoHeight || 0;
    if (this.hls && this.hls.levels?.length) {
      const st = this.abr?.getStatus(this.hls.currentLevel, vh, Number(this.hls.bandwidthEstimate || 0));
      const tag = st?.tag || formatHeightTag(vh, vw);
      return st?.isAuto ? `Oto ${tag}` : tag;
    }
    const baseTag = formatHeightTag(vh, vw);
    if (this.useNativeHls && /\/api\/rave\/stream/i.test(String(this.currentUrl || ''))) {
      if (this._nativeAbrManualHeight > 0) return `${this._nativeAbrManualHeight}p`;
      return `Oto ${baseTag}`;
    }
    return baseTag;
  }
  getQualityLevels() {
    const levels = this.hls?.levels || [];
    if (!levels.length) {
      const isNativeEdge = Boolean(this.useNativeHls && /\/api\/rave\/stream(?:\?|_manifest\?)/i.test(String(this.currentUrl || '')));
      if (isNativeEdge) {
        const curCap = this._nativeAbrManualHeight || 0;
        const activeTag = formatHeightTag(this.video?.videoHeight || 0, this.video?.videoWidth || 0);
        return [
          { id: -1, label: `⚡ Otomatik (${activeTag})${this._nativeAbrCapHeight ? ' · Ağa Göre' : ''}`, active: curCap === 0 },
          { id: -1080, label: '🎬 1080p Full HD', active: curCap === 1080 },
          { id: -720, label: '🎬 720p HD', active: curCap === 720 },
          { id: -480, label: '📶 480p (Düşük Veri)', active: curCap === 480 },
          { id: -360, label: '📶 360p (En Hızlı)', active: curCap === 360 },
        ];
      }
      const vw = this.video?.videoWidth || 0;
      const vh = this.video?.videoHeight || 0;
      const lbl = (vw >= 3200 || vh >= 2000) ? '4K UHD (2160p)' : (vw >= 1800 || vh >= 1000) ? '1080p Full HD' : (vw >= 1200 || vh >= 680) ? '720p HD' : (vh > 0 ? `${vh}p` : 'Otomatik Akış');
      return [{ id: 0, label: `✨ ${lbl} (Doğrudan Akış)`, active: true }];
    }
    const isAuto = !this.abr?.manualLocked;
    const cur = this.hls.currentLevel;
    const st = this.abr?.getStatus(cur, this.video?.videoHeight || 0, Number(this.hls.bandwidthEstimate || 0));
    const autoDetail = st?.tag ? ` (${st.tag}${st.estMbps > 0 ? ` · ${st.estMbps} Mbps` : ''})` : '';
    const autoItem = { id: -1, label: `⚡ Otomatik${autoDetail}`, active: isAuto };
    const sortedItems = levels
      .map((l, idx) => {
        const w = l.width || 0, h = l.height || 0, bw = l.bitrate || 0;
        const effW = Math.max(w, Math.round(h * 16 / 9));
        const tag = effW >= 3200 ? '4K UHD (2160p)' : effW >= 1800 ? '1080p Full HD' : effW >= 1200 ? '720p HD' : `${h || 480}p`;
        const mbps = bw > 100000 ? ` · ${(bw / 1000000).toFixed(1)} Mbps` : '';
        return {
          id: idx,
          _sort: (h || Math.round(bw / 4500)),
          label: `🎬 ${tag}${mbps}`,
          active: !isAuto && cur === idx,
        };
      })
      .sort((a, b) => b._sort - a._sort)
      .map(({ _sort, ...rest }) => rest);
    return [autoItem, ...sortedItems];
  }
  setQualityLevel(idx) {
    const n = Number(idx);
    if (this.hls) {
      clearTimeout(this._abrRestoreAutoTimer);
      clearTimeout(this._fastSwitchCapTimer);
      if (n < 0) {
        const res = this.abr?.setAutoMode();
        this.hls.autoLevelCapping = res?.capHlsIndex ?? -1;
        this.hls.currentLevel = -1;
        this.hls.nextLevel = -1;
      } else {
        this.abr?.setManualLevel(n);
        this.hls.autoLevelCapping = -1;
        this.hls.currentLevel = n;
      }
      this.events.onTracksChanged?.();
      return;
    }
    if (this.useNativeHls && /\/api\/rave\/stream(?:\?|_manifest\?)/i.test(String(this.currentUrl || ''))) {
      const targetH = n === -1 ? 0 : Math.abs(n);
      this._nativeAbrManualHeight = targetH;
      this._nativeAbrCapHeight = targetH || (isLowBandwidthMode() ? 480 : 0);
      const nextUrl = withEdgeAbrParams(this.currentUrl, { maxHeight: this._nativeAbrCapHeight, lowStart: targetH === 0 });
      if (nextUrl !== this.currentUrl && typeof this._loadCandidateUrl === 'function') {
        this._loadCandidateUrl(nextUrl, null, null, { isUserSwitch: true });
      }
      this.events.onTracksChanged?.();
    }
  }
  _reportStreamHealth(rawUrl, ok, extra = {}) {
    try {
      const u = String(rawUrl || '').trim();
      if (!u || this.isMusic || /^(blob:|data:)/i.test(u) || /itunes\.apple\.com|scdn\.co/i.test(u)) return;
      if (!this._healthSentSet) this._healthSentSet = new Set();
      const key = `${ok ? 'ok' : 'err'}:${u.slice(0, 180)}`;
      if (this._healthSentSet.has(key)) return;
      this._healthSentSet.add(key);
      fetch('/api/rave/server-health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: u, ok: Boolean(ok), ...extra }),
      }).catch(() => {});
    } catch (e) { /* ignore */ }
  }
  canCast() {
    const v = this.video;
    if (!v) return false;
    const isNativeApk = typeof navigator !== 'undefined' && (/WatchlivoApp/i.test(navigator.userAgent || '') || (/Android/i.test(navigator.userAgent || '') && /;\s*wv\b/i.test(navigator.userAgent || '')));
    if (isNativeApk) return false;
    return Boolean(typeof v.webkitShowPlaybackTargetPicker === 'function' || (v.remote && typeof v.remote.prompt === 'function'));
  }
  async promptCast() {
    const v = this.video;
    if (!v) return false;
    try {
      if (typeof v.webkitShowPlaybackTargetPicker === 'function') {
        v.webkitShowPlaybackTargetPicker();
        return 'airplay';
      }
      if (v.remote && typeof v.remote.prompt === 'function') {
        await v.remote.prompt();
        return 'cast';
      }
    } catch (e) {
      if (e && e.name === 'NotFoundError') return 'not-found';
    }
    return false;
  }
  _buildMusicPipCanvasStream(pv) {
    if (typeof document === 'undefined') return false;
    const cv = document.createElement('canvas');
    cv.width = 480;
    cv.height = 270;
    const ctx = cv.getContext('2d');
    if (!ctx || typeof cv.captureStream !== 'function') return false;
    const title = String(this.media?.songTitle || this.media?.title || 'Watchlivo Müzik').replace(/^🎵\s*/, '').slice(0, 42);
    const artist = String(this.media?.artist || this.media?.channel || 'Canlı Ses & Müzik').slice(0, 38);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const drawFrame = () => {
      const grad = ctx.createLinearGradient(0, 0, 480, 270);
      grad.addColorStop(0, '#090b16');
      grad.addColorStop(1, '#191334');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 480, 270);
      if (img.complete && img.naturalWidth > 0) {
        try { ctx.drawImage(img, 28, 45, 180, 180); } catch (_) {}
      }
      ctx.fillStyle = '#a78bfa';
      ctx.font = '700 13px system-ui, -apple-system, sans-serif';
      ctx.fillText('🎵 WATCHLIVO · PENCERE İÇİNDE PENCERE', 226, 98);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 20px system-ui, -apple-system, sans-serif';
      ctx.fillText(title, 226, 136, 232);
      ctx.fillStyle = 'rgba(226,232,240,0.82)';
      ctx.font = '600 15px system-ui, -apple-system, sans-serif';
      ctx.fillText(artist, 226, 166, 232);
    };
    drawFrame();
    const rawPoster = String(this.media?.poster || this.media?.thumbnail || '');
    if (rawPoster) {
      img.onload = drawFrame;
      img.src = rawPoster.startsWith('http') ? `/api/rave/poster?url=${encodeURIComponent(rawPoster)}` : rawPoster;
    }
    clearInterval(this._musicPipTimer);
    this._musicPipTimer = setInterval(drawFrame, 1000);
    pv.srcObject = cv.captureStream(4);
    pv.muted = true;
    this._iosPipIsCanvasOnly = true;
    return true;
  }

  _ensureIosPipStandby(rawUrl = this.currentUrl) {
    if (!isIosWebKit() || this._destroyed || !this.container) return null;
    let pv = this.iosPipVideo;
    if (!pv) {
      pv = document.createElement('video');
      pv.className = 'wl-ios-pip-standby';
      applyOptimalPipAttributes(pv, true);
      pv.preload = 'metadata';
      pv.muted = true;
      pv.preservesPitch = true;
      pv.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;opacity:0.001;pointer-events:none;z-index:-1;';
      pv.addEventListener('webkitpresentationmodechanged', () => {
        if (this._destroyed || this.iosPipVideo !== pv) return;
        const inPipNow = pv.webkitPresentationMode === 'picture-in-picture';
        if (inPipNow) {
          this._iosPipActive = true;
          this._wasInPip = true;
          if (!this._iosPipIsCanvasOnly) this.subs?.syncNativeTrackToElement?.(pv, true);
          this.events.onPipChange?.(true);
        } else if (this._iosPipActive) {
          const exitT = Number(pv.currentTime || 0);
          const keepPlaying = this._iosPipIsCanvasOnly ? !this.video?.paused : (!pv.paused || this.wantPlaying);
          const wasCanvas = this._iosPipIsCanvasOnly;
          this._iosPipActive = false;
          this._wasInPip = false;
          this._lastPipExitAt = Date.now();
          if (!wasCanvas) {
            try { pv.pause(); } catch (_) {}
            pv.muted = true;
            if (this.video) {
              if (exitT > 0.5) {
                this._authorizeInternalSeek(exitT);
                try { this.video.currentTime = exitT; } catch (_) {}
              }
              try { this.hls?.startLoad?.(exitT >= 0.5 ? exitT : -1); } catch (_) {}
              this.subs?.syncVideoVolume?.();
              if (keepPlaying) { this.wantPlaying = true; this.tryPlay(); }
            }
          }
          this.events.onPipChange?.(false);
        }
      });
      pv.addEventListener('timeupdate', () => {
        if (!this._iosPipActive || this._iosPipIsCanvasOnly || pv.seeking) return;
        if (pv.currentTime > 2) this.highestPlayedPos = Math.max(this.highestPlayedPos || 0, pv.currentTime);
        this.subs?.onTimeUpdate?.(pv.currentTime);
        if (typeof document !== 'undefined' && document.hidden && typeof window !== 'undefined') {
          window.__watchlivoBgSyncTick?.();
        }
      });
      this.container.appendChild(pv);
      this.iosPipVideo = pv;
    }
    if (this.isMusic) {
      const clipVid = String(this.media?.clipVideoId || this.media?.videoId || '');
      if (/^[A-Za-z0-9_-]{11}$/.test(clipVid) && !this.media?.live) {
        const ytHls = `/api/rave/yt-pip-hls.m3u8?v=${encodeURIComponent(clipVid)}`;
        this._iosPipIsCanvasOnly = false;
        if (pv.getAttribute('data-standby-src') !== ytHls) {
          pv.srcObject = null;
          pv.setAttribute('data-standby-src', ytHls);
          pv.removeAttribute('crossorigin');
          pv.src = ytHls;
          try { pv.load(); } catch (_) {}
        }
        return pv;
      }
      if (!pv.srcObject) {
        this._buildMusicPipCanvasStream(pv);
        try { pv.play()?.catch?.(() => {}); } catch (_) {}
      }
      return pv;
    }
    this._iosPipIsCanvasOnly = false;
    const targetSrc = (this._withProxySegs && /\.m3u8(\?|$)|\/api\/rave\/stream(?:\?|_manifest\?|-proxy\/)/i.test(String(rawUrl || '')))
      ? this._withProxySegs(rawUrl)
      : String(rawUrl || '');
    if (!targetSrc || targetSrc.startsWith('blob:')) return null;
    if (pv.getAttribute('data-standby-src') !== targetSrc) {
      pv.srcObject = null;
      pv.setAttribute('data-standby-src', targetSrc);
      pv.removeAttribute('crossorigin');
      pv.src = targetSrc;
      try { pv.load(); } catch (_) {}
    }
    return pv;
  }

  _switchIosNativeToInlineMse() {
    if (isIosWebKit() || !this._canAppleMseHls || !this.useNativeHls || !this.video || this.isPiP() || !window.Hls?.isSupported?.()) return;
    const v = this.video;
    const srcUrl = this._withProxySegs ? this._withProxySegs(this.currentUrl) : this.currentUrl;
    if (!srcUrl) return;
    const curT = this.getTime();
    const wasPlaying = this.wantPlaying || !v.paused;
    this._ensureIosPipStandby(this.currentUrl);
    this._forceIosMseInline = true;
    this.useNativeHls = false;
    v.removeAttribute('x-webkit-airplay');
    try { v.disableRemotePlayback = true; } catch (_) {}
    v.crossOrigin = 'anonymous';
    if (!v.paused) {
      this._suppressInlinePauseOnce = true;
      setTimeout(() => { this._suppressInlinePauseOnce = false; }, 120);
    }
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {}
    if (typeof this._attachHlsJsInline === 'function') {
      this._attachHlsJsInline(srcUrl, () => {
        resumeSharedAudioContext();
        this.subs?.syncVideoVolume?.();
        if (wasPlaying) this.tryPlay();
      }, curT);
    }
  }

  canPiP() {
    const v = this.video;
    if (!v) return false;
    if (typeof window !== 'undefined' && (window.Android?.canPiP?.() || typeof window.Android?.enterPiP === 'function')) return true;
    return Boolean(
      (typeof document !== 'undefined' && document.pictureInPictureEnabled && typeof v.requestPictureInPicture === 'function') ||
      typeof v.webkitSetPresentationMode === 'function'
    );
  }
  isPiP() {
    const v = this.video;
    const pv = this.iosPipVideo;
    return Boolean(
      this._iosPipActive ||
      (v && ((typeof document !== 'undefined' && document.pictureInPictureElement === v) || v.webkitPresentationMode === 'picture-in-picture')) ||
      (pv && ((typeof document !== 'undefined' && document.pictureInPictureElement === pv) || pv.webkitPresentationMode === 'picture-in-picture'))
    );
  }
  async togglePiP() {
    const v = this.video;
    if (!v) return false;
    ensureIosPlaybackAudioSession();
    v.disablePictureInPicture = false;
    try { v.removeAttribute?.('disablepictureinpicture'); } catch (_) {}

    if (typeof window !== 'undefined' && typeof window.Android?.enterPiP === 'function') {
      try {
        this._syncAndroidPipState(true);
        if (window.Android.enterPiP(v.videoWidth || 16, v.videoHeight || 9) !== false) {
          this.events.onPipChange?.(true);
          return 'entered';
        }
      } catch (_) {}
    }
    const nativeSrc = this._nativeIosPipSourceUrl();
    if (typeof window !== 'undefined' && window.isWatchlivoNativeIOS && typeof window.watchlivoNativePiP === 'function' && nativeSrc) {
      const absU = new URL(nativeSrc, window.location.origin).href;
      this._lastPipEnterAt = Date.now();
      if (window.watchlivoNativePiP('toggle', { url: absU, time: this.getTime(), rate: v.playbackRate || 1, playing: true, live: Boolean(this.media?.live), muted: Boolean(this.video.muted || this.userExplicitMuted || this.baseVolume <= 0) })) {
        return 'entered';
      }
    }

    if (this.iosPipVideo && (this._iosPipActive || this.iosPipVideo.webkitPresentationMode === 'picture-in-picture')) {
      this._lastPipExitAt = Date.now();
      try { this.iosPipVideo.webkitSetPresentationMode('inline'); } catch (_) {}
      return 'exited';
    }

    const audioOnlyMusic = Boolean(this.isMusic && !(v.videoWidth > 0));
    const needsIosStandbyPip = isIosWebKit() && typeof v.webkitSetPresentationMode === 'function' && (Boolean(this.hls) || hasWebAudioGraph(v) || audioOnlyMusic);
    if (needsIosStandbyPip && v.webkitPresentationMode !== 'picture-in-picture') {
      const pv = this._ensureIosPipStandby(this.currentUrl);
      if (pv) {
        if (pv.readyState >= 1 && (!pv.webkitSupportsPresentationMode || pv.webkitSupportsPresentationMode('picture-in-picture'))) {
          this._iosPipActive = true;
          this._lastPipEnterAt = Date.now();
          if (!this._iosPipIsCanvasOnly) {
            const curT = this.getTime();
            if (curT > 0.5 && Math.abs((pv.currentTime || 0) - curT) > 0.8) {
              try { pv.currentTime = curT; } catch (_) {}
            }
            pv.muted = Boolean(this.userExplicitMuted || this.baseVolume <= 0);
            pv.playbackRate = v.playbackRate || 1;
            this.subs?.syncNativeTrackToElement?.(pv, true);
            this._suppressInlinePauseOnce = true;
            try { v.pause(); } catch (_) {}
            try { this.hls?.stopLoad?.(); } catch (_) {}
          } else if (v.paused && this.wantPlaying !== false) {
            try { v.play()?.catch?.(() => {}); } catch (_) {}
          }
          try { pv.play()?.catch?.(() => {}); } catch (_) {}
          try {
            pv.webkitSetPresentationMode('picture-in-picture');
            this.events.onPipChange?.(true);
            return 'entered';
          } catch (err) {
            this._iosPipActive = false;
            if (!this._iosPipIsCanvasOnly) {
              try { pv.pause(); } catch (_) {}
              try { this.hls?.startLoad?.(-1); } catch (_) {}
              if (this.wantPlaying) this.tryPlay();
            }
          }
        } else {
          try { pv.load(); } catch (_) {}
          if (typeof window !== 'undefined' && typeof window.watchlivoNativePiP === 'function' && this.currentUrl && !this.currentUrl.startsWith('blob:')) {
            const absU = new URL(this._withProxySegs ? this._withProxySegs(this.currentUrl) : this.currentUrl, window.location.origin).href;
            if (window.watchlivoNativePiP('start', { url: absU, time: this.getTime(), rate: v.playbackRate || 1 })) return 'entered';
          }
          return 'loading';
        }
      }
    }

    if (typeof v.webkitSetPresentationMode === 'function') {
      try {
        if (v.webkitPresentationMode === 'picture-in-picture') {
          this._lastPipExitAt = Date.now();
          v.webkitSetPresentationMode('inline');
          this.subs?._disableAllNativeTextTracks?.();
          this.events.onPipChange?.(false);
          return 'exited';
        }
        if (v.readyState >= 1 && (!v.webkitSupportsPresentationMode || v.webkitSupportsPresentationMode('picture-in-picture'))) {
          if (v.paused && this.wantPlaying !== false) {
            try { v.play()?.catch?.(() => {}); } catch (_) {}
          }
          this.subs?.syncNativeTrackToElement?.(v, true);
          v.webkitSetPresentationMode('picture-in-picture');
          this.events.onPipChange?.(true);
          return 'entered';
        }
        if (v.readyState < 1) {
          try { v.play()?.catch?.(() => {}); } catch (_) {}
          if (typeof window !== 'undefined' && typeof window.watchlivoNativePiP === 'function' && this.currentUrl && !this.currentUrl.startsWith('blob:')) {
            const absU = new URL(this._withProxySegs ? this._withProxySegs(this.currentUrl) : this.currentUrl, window.location.origin).href;
            if (window.watchlivoNativePiP('start', { url: absU, time: this.getTime(), rate: v.playbackRate || 1 })) return 'entered';
          }
          return 'loading';
        }
      } catch (e) { /* try native bridge / standard PiP API below */ }
    }
    if (typeof window !== 'undefined' && typeof window.watchlivoNativePiP === 'function' && this.currentUrl && !this.currentUrl.startsWith('blob:')) {
      const absU = new URL(this._withProxySegs ? this._withProxySegs(this.currentUrl) : this.currentUrl, window.location.origin).href;
      if (window.watchlivoNativePiP('start', { url: absU, time: this.getTime(), rate: v.playbackRate || 1 })) return 'entered';
    }
    try {
      if (typeof document !== 'undefined' && document.pictureInPictureElement === v) {
        this._lastPipExitAt = Date.now();
        await document.exitPictureInPicture();
        this.subs?._disableAllNativeTextTracks?.();
        this.events.onPipChange?.(false);
        return 'exited';
      }
      if (typeof v.requestPictureInPicture === 'function' && (typeof document === 'undefined' || document.pictureInPictureEnabled !== false)) {
        if (v.readyState >= 1) {
          this.subs?.syncNativeTrackToElement?.(v, true);
          await v.requestPictureInPicture();
          this.events.onPipChange?.(true);
          return 'entered';
        }
        return 'loading';
      }
    } catch (e) { /* fallback handled by caller */ }
    return false;
  }
  async _requestWakeLock() {
    if (typeof navigator === 'undefined' || !navigator.wakeLock?.request) return;
    try {
      if (this._wakeLock) return;
      this._wakeLock = await navigator.wakeLock.request('screen');
      this._wakeLock.addEventListener?.('release', () => { this._wakeLock = null; });
    } catch (e) { /* ignore */ }
  }
  _releaseWakeLock() {
    if (this._wakeLock) {
      try { this._wakeLock.release(); } catch (e) { /* ignore */ }
      this._wakeLock = null;
    }
  }
  destroy({ keepVideo = false, skipClearContainer = false } = {}) {
    if (this._destroyDone) return null;
    this._destroyDone = true;
    this._releaseWakeLock();
    this._clearInitSeekListeners?.();
    if (this._pendingMetaHandler && this.video) {
      try { this.video.removeEventListener('loadedmetadata', this._pendingMetaHandler); } catch (_) {}
    }
    this._pendingMetaHandler = null;
    if (Array.isArray(this._vCleanups)) {
      for (const fn of this._vCleanups) {
        try { fn(); } catch (_) {}
      }
      this._vCleanups = [];
    }
    if (this._visHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._visHandler);
      this._visHandler = null;
    }
    if (this._pageHideHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this._pageHideHandler);
      this._pageHideHandler = null;
    }
    this._destroyed = true;
    this._dubSearchSeq = (this._dubSearchSeq || 0) + 1;
    this._pendingDubFoundToast = false;
    this.wantPlaying = false;
    clearTimeout(this.loadReadyTimer);
    this._loadDoneResolve?.();
    this._stopSubFrameLoop?.();
    clearInterval(this.subTickTimer);
    clearTimeout(this.waitTimer);
    clearTimeout(this.resumeTimer);
    clearTimeout(this._pipPauseTimer);
    clearTimeout(this.watchdogTimer);
    clearTimeout(this._hlsRetryTimer);
    clearInterval(this._abrTickTimer);
    clearTimeout(this._abrRestoreAutoTimer);
    clearTimeout(this._fastSwitchCapTimer);
    if (this._netChangeHandler && typeof navigator !== 'undefined') {
      const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      try { c?.removeEventListener?.('change', this._netChangeHandler); } catch (_) {}
      this._netChangeHandler = null;
    }
    this.abr = null;
    this.abrGraceUntil = 0;
    this._watchdogMediaRecovered = false;
    this._lastVideoFreezeFrames = -1;
    this._videoFreezeStartPos = -1;
    this._videoFreezeNudged = false;
    this._videoFreezeStrikes = 0;
    this._lastVideoRecoverAt = 0;
    this._lastAudioDecodedBytes = -1;
    this._audioSeenDecodedBytes = false;
    this._audioSilentStartPos = -1;
    this._audioFreezeStartPos = -1;
    this._audioFreezeStrikes = 0;
    this._audStarveTicks = 0;
    this._lastAudioRecoverAt = 0;
    this._hlsQuotaFlushes = 0;
    this._nativeMidReloads = 0;
    this._hlsStoppedForBg = false;
    this._lastHlsAudioSig = '';
    this._syncAndroidPipState(false);
    if (typeof window !== 'undefined' && window.isWatchlivoNativeIOS && !window.__kinoxHost?._nativeIosPipActive) {
      try { window.watchlivoNativePiP?.('stop', {}); } catch (_) {}
    }
    clearInterval(this.playbackWatchdog);
    this.subs.stopDubAudio();
    this.subs.destroy();
    if (this.vinylBtn) { try { this.vinylBtn.remove(); } catch (e) { /* ignore */ } this.vinylBtn = null; }
    if (this.bgMvEl) { try { this.bgMvEl.pause(); this.bgMvEl.removeAttribute('src'); this.bgMvEl.remove(); } catch (e) { /* ignore */ } this.bgMvEl = null; }
    if (this.bgYtEl) { try { this.bgYtEl.removeAttribute('src'); this.bgYtEl.remove(); } catch (e) { /* ignore */ } this.bgYtEl = null; }
    if (this.mashupHlsB) { try { this.mashupHlsB.detachMedia(); this.mashupHlsB.destroy(); } catch (e) { /* ignore */ } this.mashupHlsB = null; }
    if (this.mashupDeckB) { try { releaseMediaBoost(this.mashupDeckB); this.mashupDeckB.pause(); this.mashupDeckB.removeAttribute('src'); this.mashupDeckB.remove(); } catch (e) { /* ignore */ } this.mashupDeckB = null; }
    clearInterval(this._musicPipTimer);
    if (this.iosPipVideo) {
      try {
        this.iosPipVideo.pause();
        this.iosPipVideo.srcObject?.getTracks?.().forEach((t) => { try { t.stop(); } catch (_) {} });
        this.iosPipVideo.srcObject = null;
        this.iosPipVideo.removeAttribute('src');
        this.iosPipVideo.remove();
      } catch (e) { /* ignore */ }
      this.iosPipVideo = null;
    }
    // v302: Always detach & destroy hls.js BEFORE clearing <video> so Chromium MSE decoder handles never dangle across episode switches
    if (this.hls) {
      try { this.hls.detachMedia(); } catch (e) { /* ignore */ }
      try { this.hls.destroy(); } catch (e) { /* ignore */ }
      this.hls = null;
    }
    const keptVideo = (keepVideo && this.video && !this.isMusic && !hasWebAudioGraph(this.video)) ? this.video : null;
    const prevVideo = this.video;
    if (this.video) {
      try {
        this.video._hls = null;
        if (!keptVideo) releaseMediaBoost(this.video);
        this.video.pause();
        this.video.removeAttribute('src');
        this.video.querySelectorAll('track').forEach((tr) => tr.remove());
        this.video.load();
      } catch (e) { /* ignore */ }
    }
    this.video = null;
    const curVid = this.container?.querySelector?.('video');
    const ownedByOther = Boolean(curVid && prevVideo && curVid !== prevVideo);
    if (!keptVideo && !skipClearContainer && !ownedByOther) {
      this.container?.replaceChildren?.();
    }
    return keptVideo;
  }
}
