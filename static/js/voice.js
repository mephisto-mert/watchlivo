// Voice, Camera & P2P DataChannel mesh with perfect negotiation + HTTPS Voice Relay fallback.
import { toast } from './ui.js?v=20261216_v405';
import { state, isLeader } from './store.js?v=20261216_v405';
import { applyStreamBoost, releaseStreamBoost, ensureIosPlaybackAudioSession } from './players/audio-gain.js?v=20261216_v405';
import { acquireMicStreamSafe, prepareAudioSessionForMic, downsampleFloat32, encodeWavBytes, uint8ToBase64 } from './voice-note.js?v=20261216_v405';
import { SfuVoice } from './voice-sfu.js?v=20261216_v405';

// Mesh (P2P) is capped at 8 active mic/cam participants and 12 total peer connections (see
// _canActivateVoip and peer() below) because P2P cost grows O(n^2). Past this size we hand off
// to the optional SFU path (voice-sfu.js) instead of raising the mesh cap.
const SFU_HANDOFF_PARTICIPANT_COUNT = 8;

const ICE = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
];
const getIceServers = () => (typeof window !== 'undefined' && Array.isArray(window.WATCHLIVO_ICE_SERVERS) && window.WATCHLIVO_ICE_SERVERS.length)
  ? window.WATCHLIVO_ICE_SERVERS
  : ICE;

const SCREEN_PROFILE_STORAGE_KEY = 'vortex_screen_profile_v1';

export const SCREEN_SHARE_PROFILES = {
  cinema: { id: 'cinema', label: 'Sinema', short: '1080p·30', desc: 'Yüksek netlik · Film & Dizi (4.5 Mbps)', width: 1920, height: 1080, fps: 30, maxBitrate: 4500000, contentHint: 'detail', degradationPreference: 'maintain-resolution' },
  smooth: { id: 'smooth', label: 'Akıcı', short: '720p·60', desc: 'Akıcı hareket · Oyun & Spor (3.5 Mbps)', width: 1280, height: 720, fps: 60, maxBitrate: 3500000, contentHint: 'motion', degradationPreference: 'maintain-framerate' },
  balanced: { id: 'balanced', label: 'Dengeli', short: '720p·30', desc: 'Düşük bant genişliği · Kararlı (2.0 Mbps)', width: 1280, height: 720, fps: 30, maxBitrate: 2000000, contentHint: 'detail', degradationPreference: 'balanced' },
  ultra: { id: 'ultra', label: 'Yüksek', short: '1080p·60', desc: 'Maksimum kalite · Güçlü internet (6.0 Mbps)', width: 1920, height: 1080, fps: 60, maxBitrate: 6000000, contentHint: 'motion', degradationPreference: 'maintain-framerate' },
};

export class Voice {
  constructor({ send, getSelfId, getRoomId, getSelfProfile, getRoom, isLeader: isLeaderFn, onDuckChange, onMicLevel, onP2pData }) {
    this.send = send;
    this.getSelfId = getSelfId;
    this.getRoomId = getRoomId || (() => '');
    this.getSelfProfile = getSelfProfile || (() => ({ name: 'Sen', color: '#6366f1' }));
    this.getRoom = typeof getRoom === 'function' ? getRoom : (() => state.mesh);
    this._isLeader = typeof isLeaderFn === 'function' ? isLeaderFn : (() => isLeader());
    this.onDuckChange = onDuckChange;
    this.onMicLevel = onMicLevel;
    this.onP2pData = onP2pData;
    this.peers = new Map();
    this.stream = null;
    this.camStream = null;
    this.screenStream = null;
    this._avatarCamCanvasStream = null;
    this.synthTimer = null;
    this.screenSynthTimer = null;
    this.micSynthTimer = null;
    this.micOn = false;
    this.camOn = false;
    this.screenOn = false;
    this.micPending = false;
    this.camPending = false;
    this.screenPending = false;
    this._micOpGen = 0;
    this._camOpGen = 0;
    this._screenOpGen = 0;
    this.inCall = false;
    this.destroyed = false;
    this._callSessionSeq = 0;
    this.deafened = false;
    this._mutedByDeafen = false;
    if (typeof window !== 'undefined') window.__vortexVoiceDeafened = false;
    this.stageGridMode = false;
    this.stripMode = false;
    this.selfSpeaking = false;
    this.speakTimer = null;
    this.audioCtx = null;
    this.analyser = null;
    this.relayPlayCtx = null;
    this.relayPollTimer = null;
    this._relayLoopActive = false;
    this._relayLoopGen = 0;
    this.camRelayTimer = null;
    this._camRelayCanvas = null;
    this._camRelayInFlight = false;
    this._audioRelayInFlight = false;
    this._camRelayBackoffUntil = 0;
    this._audioRelayBackoffUntil = 0;
    this._relayPollBackoffUntil = 0;
    this._camActivatedAt = 0;
    this._callActivatedAt = 0;
    this.relaySinceTs = 0;
    this.relaySeq = 0;
    this.relayNextPlayAtByPeer = new Map();
    this.relaySeenIds = new Set();
    this._relayProc = null;
    this._relaySrc = null;
    this._relayMute = null;
    this.participants = [];
    this.peerVolumes = new Map();
    this._chimeCtxs = new Set();
    this._onStateChange = null;
    this.lastLocalVoiceAt = 0;
    this._screenProfileId = 'cinema';
    this._screenShareAudio = true;
    this._useSfu = false;
    this._earlyIceMap = new Map();
    this.sfu = new SfuVoice({
      getRoomId: this.getRoomId,
      getClientId: this.getSelfId,
      getClientToken: () => {
        try { return sessionStorage.getItem('vortex_ct_' + this.getRoomId()) || ''; } catch (_) { return ''; }
      },
      attachVideoBubble: (id, stream, label, isScreen) => this._attachVideoBubble(id, stream, label, isScreen),
      removeVideoBubble: (id) => this._removeVideoBubble(id),
      ensureAudioHost: () => this._ensureAudioHost(),
      onDisconnected: () => {
        this._useSfu = false;
      },
    });
    this._loadIceServers();
    try {
      const savedProf = JSON.parse(localStorage.getItem(SCREEN_PROFILE_STORAGE_KEY) || 'null');
      if (savedProf && typeof savedProf === 'object') {
        if (savedProf.profileId && SCREEN_SHARE_PROFILES[savedProf.profileId]) {
          this._screenProfileId = savedProf.profileId;
        }
        if (typeof savedProf.shareAudio === 'boolean') {
          this._screenShareAudio = savedProf.shareAudio;
        }
      }
    } catch (_) {}
    this._syncStoreVoice();
    this._unlockBound = () => {
      for (const st of this.peers.values()) {
        if (st.audio && st.audio.srcObject && st.audio.paused && this.inCall && !this.deafened) {
          st.audio.play().catch(() => {});
        }
      }
      if (this.audioCtx && (this.audioCtx.state === 'suspended' || this.audioCtx.state === 'interrupted')) {
        this.audioCtx.resume().catch(() => {});
      }
      if (this._preMicCtx && (this._preMicCtx.state === 'suspended' || this._preMicCtx.state === 'interrupted')) {
        this._preMicCtx.resume().catch(() => {});
      }
      if (this.relayPlayCtx && !this.deafened && (this.relayPlayCtx.state === 'suspended' || this.relayPlayCtx.state === 'interrupted')) {
        this.relayPlayCtx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', this._unlockBound, { passive: true });
    window.addEventListener('touchstart', this._unlockBound, { passive: true });
    window.addEventListener('click', this._unlockBound, { passive: true });
    window.addEventListener('keydown', this._unlockBound, { passive: true });
  }

  _unlockAudioContextsSync(forMic = false) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!this.relayPlayCtx || this.relayPlayCtx.state === 'closed') {
        this.relayPlayCtx = new Ctx();
      }
      if (this.relayPlayCtx.state === 'suspended' || this.relayPlayCtx.state === 'interrupted') {
        this.relayPlayCtx.resume().catch(() => {});
      }
      // 1-sample silent kick permanently unlocks iOS Safari & Chrome Mobile WebAudio inside click gesture
      try {
        const b = this.relayPlayCtx.createBuffer(1, 1, 22050);
        const s = this.relayPlayCtx.createBufferSource();
        s.buffer = b;
        s.connect(this.relayPlayCtx.destination);
        s.start(0);
      } catch (_) {}
      if (forMic) {
        if (!this._preMicCtx || this._preMicCtx.state === 'closed') {
          this._preMicCtx = new Ctx();
        }
        if (this._preMicCtx.state === 'suspended' || this._preMicCtx.state === 'interrupted') {
          this._preMicCtx.resume().catch(() => {});
        }
      }
    } catch (_) {}
  }

  _loadIceServers(attempt = 0) {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return Promise.resolve();
    const now = Date.now();
    if (window.__wlIceFetchedAt && (now - window.__wlIceFetchedAt) < 15 * 60 * 1000 && Array.isArray(window.WATCHLIVO_ICE_SERVERS) && window.WATCHLIVO_ICE_SERVERS.length) {
      if (!this._iceReadyPromise) this._iceReadyPromise = Promise.resolve();
      return this._iceReadyPromise;
    }
    if (attempt === 0 && this._iceReadyPromise && window.__wlIceFetchedAt && (now - window.__wlIceFetchedAt) < 10000) {
      return this._iceReadyPromise;
    }
    window.__wlIceFetchedAt = now;
    const p = fetch('/api/rave/ice-servers', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.ok && Array.isArray(d.iceServers) && d.iceServers.length) {
          window.WATCHLIVO_ICE_SERVERS = d.iceServers;
          const hasTurn = d.iceServers.some((s) => String(Array.isArray(s?.urls) ? s.urls.join(',') : (s?.urls || '')).includes('turn:'));
          window.__wlTurnAvailable = hasTurn;
          return true;
        }
        window.__wlTurnAvailable = false;
        if (attempt < 1 && !this.destroyed) {
          window.__wlIceFetchedAt = 0;
          return new Promise((res) => setTimeout(() => res(this._loadIceServers(attempt + 1)), 900));
        }
        return false;
      })
      .catch(() => {
        window.__wlTurnAvailable = false;
        if (attempt < 1 && !this.destroyed) {
          window.__wlIceFetchedAt = 0;
          return new Promise((res) => setTimeout(() => res(this._loadIceServers(attempt + 1)), 900));
        }
        return false;
      });
    this._iceReadyPromise = p;
    return p;
  }

  async _waitIceReady(maxMs = 1500) {
    try {
      const p = this._iceReadyPromise || this._loadIceServers();
      if (!p) return;
      await Promise.race([p, new Promise((res) => setTimeout(res, maxMs))]);
    } catch (_) {}
  }

  set onStateChange(fn) {
    this._onStateChange = typeof fn === 'function' ? fn : null;
  }

  get onStateChange() {
    return () => {
      this._syncStoreVoice();
      this._onStateChange?.();
    };
  }

  _saveScreenShareConfig() {
    try {
      localStorage.setItem(SCREEN_PROFILE_STORAGE_KEY, JSON.stringify({
        profileId: this._screenProfileId,
        shareAudio: Boolean(this._screenShareAudio),
      }));
    } catch (_) {}
  }

  getScreenShareConfig() {
    const profile = SCREEN_SHARE_PROFILES[this._screenProfileId] || SCREEN_SHARE_PROFILES.cinema;
    return {
      profileId: profile.id,
      shareAudio: Boolean(this._screenShareAudio),
      profile,
    };
  }

  async setScreenShareProfile(profileId, shareAudio) {
    if (profileId && SCREEN_SHARE_PROFILES[profileId]) {
      this._screenProfileId = profileId;
    }
    if (typeof shareAudio === 'boolean') {
      this._screenShareAudio = shareAudio;
    }
    this._saveScreenShareConfig();
    if (this.screenOn && this.screenStream) {
      const prof = SCREEN_SHARE_PROFILES[this._screenProfileId] || SCREEN_SHARE_PROFILES.cinema;
      const vTrack = this.screenStream.getVideoTracks?.()[0];
      if (vTrack) {
        try {
          await vTrack.applyConstraints({
            width: { ideal: prof.width },
            height: { ideal: prof.height },
            frameRate: { ideal: prof.fps },
          });
        } catch (_) {}
        try {
          if ('contentHint' in vTrack) vTrack.contentHint = prof.contentHint;
        } catch (_) {}
      }
      for (const st of this.peers.values()) {
        if (st?.videoSender) {
          await this._applyVideoSenderParams(st.videoSender, true);
        }
      }
      this.onStateChange?.();
    }
    return this.getScreenShareConfig();
  }

  async _applyVideoSenderParams(sender, isScreen = false) {
    if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') return;
    const prof = SCREEN_SHARE_PROFILES[this._screenProfileId] || SCREEN_SHARE_PROFILES.cinema;
    const maxBitrate = isScreen ? prof.maxBitrate : 2200000;
    const maxFramerate = isScreen ? prof.fps : 60;
    const degradationPreference = isScreen ? prof.degradationPreference : 'maintain-framerate';
    try {
      const params = sender.getParameters() || {};
      if (!Array.isArray(params.encodings) || !params.encodings.length) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = maxBitrate;
      params.encodings[0].maxFramerate = maxFramerate;
      params.degradationPreference = degradationPreference;
      await sender.setParameters(params);
    } catch (_) {
      try {
        const params = sender.getParameters() || {};
        if (!Array.isArray(params.encodings) || !params.encodings.length) {
          params.encodings = [{}];
        }
        params.encodings[0].maxBitrate = maxBitrate;
        params.encodings[0].maxFramerate = maxFramerate;
        await sender.setParameters(params);
      } catch (_2) { /* ignore */ }
    }
  }

  _emitVoiceState(stampLocal = true) {
    if (stampLocal) this.lastLocalVoiceAt = Date.now();
    this.send('voice_state', {
      inCall: Boolean(this.inCall || this.micOn || this.camOn || this.screenOn),
      muted: !this.micOn,
      speaking: Boolean(this.micOn && this.selfSpeaking),
      cam: Boolean(this.camOn),
      screen: Boolean(this.screenOn),
      deafened: Boolean(this.deafened),
    });
  }

  _syncStoreVoice() {
    try {
      if (typeof window !== 'undefined') {
        window.__vortexVoiceDeafened = Boolean(this.deafened && !this.destroyed);
      }
      const stObj = typeof window !== 'undefined' ? window.__wlStoreSingleton?.state : null;
      if (stObj) {
        stObj.voice = {
          inCall: Boolean(this.inCall && !this.destroyed),
          micOn: Boolean(this.micOn && !this.destroyed),
          camOn: Boolean(this.camOn && !this.destroyed),
          screenOn: Boolean(this.screenOn && !this.destroyed),
          deafened: Boolean(this.deafened && !this.destroyed),
          speaking: Boolean(this.selfSpeaking && !this.destroyed),
        };
      }
    } catch (_) {}
  }

  _playCallChime(join = true) {
    if (this.destroyed) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ac = new Ctx();
      this._chimeCtxs.add(ac);
      const notes = join ? [440, 587.33] : [523.25, 349.23];
      notes.forEach((freq, idx) => {
        const osc = ac.createOscillator();
        const g = ac.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, ac.currentTime + idx * 0.085);
        g.gain.setValueAtTime(0.11, ac.currentTime + idx * 0.085);
        g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + idx * 0.085 + 0.14);
        osc.connect(g).connect(ac.destination);
        osc.start(ac.currentTime + idx * 0.085);
        osc.stop(ac.currentTime + idx * 0.085 + 0.15);
      });
      setTimeout(() => {
        this._chimeCtxs.delete(ac);
        try { if (ac.state !== 'closed') ac.close().catch(() => {}); } catch (_) {}
      }, 420);
    } catch (e) { /* ignore */ }
  }

  async toggleDeafen() {
    this.deafened = !this.deafened;
    if (typeof window !== 'undefined') window.__vortexVoiceDeafened = this.deafened;
    if (this.deafened && this.micOn) {
      this._mutedByDeafen = true;
      await this.toggleMic().catch(() => {});
    } else if (!this.deafened && this._mutedByDeafen && !this.micOn) {
      this._mutedByDeafen = false;
      await this.toggleMic().catch(() => {});
    } else if (!this.deafened) {
      this._mutedByDeafen = false;
    }
    if (this.relayPlayCtx && this.relayPlayCtx.state !== 'closed') {
      if (this.deafened) this.relayPlayCtx.suspend().catch(() => {});
      else if (this.inCall) this.relayPlayCtx.resume().catch(() => {});
    }
    for (const [id, st] of this.peers.entries()) {
      const volPct = this.getPeerVolume(id);
      const effVol = (!this.inCall || this.deafened) ? 0 : volPct;
      if (st?._waFallbackGain) {
        st._waFallbackGain.gain.value = effVol === 0 ? 0 : Math.min(2.0, effVol / 100);
      }
      if (st?.audio) {
        const boosted = effVol > 100
          ? Boolean(applyStreamBoost(st.audio, st.audio.srcObject, effVol))
          : (applyStreamBoost(st.audio, st.audio.srcObject, effVol), false);
        st.audio.muted = !this.inCall || this.deafened || effVol === 0 || boosted || Boolean(st._waFallbackSrc);
        if (!boosted) st.audio.volume = Math.min(1.0, Math.max(0, effVol / 100));
      }
      if (st?.remoteAudios) {
        for (const entry of st.remoteAudios.values()) {
          if (!entry?.el || entry.el === st.audio) continue;
          entry.el.muted = !this.inCall || this.deafened || effVol === 0;
          entry.el.volume = Math.min(1.0, Math.max(0, effVol / 100));
          if (entry.el.srcObject && this.inCall && !this.deafened && effVol > 0) {
            entry.el.play?.().catch(() => {});
          }
        }
      }
    }
    if (this.sfu?._remoteAudioEls) {
      for (const el of this.sfu._remoteAudioEls.values()) {
        if (!el) continue;
        el.muted = Boolean(this.deafened);
        if (!this.deafened) el.play?.().catch(() => {});
      }
    }
    this._updateDuckState();
    this._emitVoiceState(true);
    this.onStateChange?.();
    toast(this.deafened ? '🎧 Kulaklık sesi kapatıldı (Sağırlaştırıldı)' : '🎧 Kulaklık sesi açıldı');
    return this.deafened;
  }

  toggleStageGrid() {
    const dock = this._ensureDock();
    const hasBubbles = Boolean(dock && dock.querySelector('.cam-bubble'));
    this.stageGridMode = !this.stageGridMode;
    if (this.stageGridMode) this.stripMode = false;
    dock.classList.toggle('grid-mode', this.stageGridMode);
    this._layoutCameraBubbles();
    this.onStateChange?.();
    if (this.stageGridMode && !hasBubbles) {
      toast('📺 Sahne görünümü açıldı — görmek için Kamera veya Ekran Yansıt açın');
    } else {
      toast(this.stageGridMode ? '📺 Discord Sahne / Izgara görünümü açıldı' : '📺 Yüzen pencere görünümüne dönüldü');
    }
    return this.stageGridMode;
  }

  toggleStripMode() {
    this.stripMode = !this.stripMode;
    if (this.stripMode) this.stageGridMode = false;
    this._ensureDock();
    this._layoutCameraBubbles();
    this.onStateChange?.();
    toast(this.stripMode ? '📌 Kameralar Ses Kanalı şeridine alındı' : '🖼️ Kameralar video köşelerine alındı');
    return this.stripMode;
  }

  swapCameraPositions(targetWrap = null) {
    const dock = this._ensureDock();
    const bubbles = Array.from(dock.querySelectorAll('.cam-bubble'));
    if (!bubbles.length) {
      toast('📷 Aktif kamera penceresi yok');
      return;
    }
    if (bubbles.length === 1) {
      const b = bubbles[0];
      const frame = dock.parentElement || document.querySelector('.video-frame') || document.body;
      const fw = frame.clientWidth || 360;
      const bw = b.offsetWidth || 108;
      const curLeft = parseFloat(b.style.left) || 10;
      const isLeft = curLeft < (fw - bw) / 2;
      const pad = fw <= 600 ? 8 : 14;
      b.style.left = `${isLeft ? Math.max(pad, fw - bw - pad) : pad}px`;
      b.dataset.customPos = '1';
      toast('🔀 Kamera köşesi değiştirildi');
      return;
    }
    if (targetWrap && bubbles.length >= 2) {
      const idx = bubbles.indexOf(targetWrap);
      const other = bubbles[(idx + 1) % bubbles.length];
      this._swapTwoBubbles(targetWrap, other);
    } else {
      const first = bubbles[0];
      const second = bubbles[1];
      this._swapTwoBubbles(first, second);
    }
    toast('🔀 Kamera ekranlarının yerleri değiştirildi');
  }

  _swapTwoBubbles(a, b) {
    if (!a || !b || a === b) return;
    const ax = a.style.left;
    const ay = a.style.top;
    const ac = a.dataset.customPos || '';
    const bx = b.style.left;
    const by = b.style.top;
    const bc = b.dataset.customPos || '';
    const parent = a.parentElement;
    if (parent && b.parentElement === parent) {
      const aNext = a.nextSibling;
      const bNext = b.nextSibling;
      if (aNext === b) {
        parent.insertBefore(b, a);
      } else if (bNext === a) {
        parent.insertBefore(a, b);
      } else {
        parent.insertBefore(a, bNext);
        parent.insertBefore(b, aNext);
      }
    }
    if (ax && bx) {
      a.style.left = bx;
      a.style.top = by;
      a.dataset.customPos = bc || '1';
      b.style.left = ax;
      b.style.top = ay;
      b.dataset.customPos = ac || '1';
    } else {
      delete a.dataset.customPos;
      delete b.dataset.customPos;
    }
    this._resumeAllBubbleVideos(parent);
    this._layoutCameraBubbles();
  }

  _resumeAllBubbleVideos(root = document) {
    const scope = root || document.getElementById('vortex-cam-dock') || document;
    scope.querySelectorAll?.('.cam-bubble video')?.forEach((v) => {
      if (v.paused && v.srcObject) v.play().catch(() => {});
    });
  }

  _updateDuckState() {
    const peerSpeakingIds = (this.participants || []).filter((p) => p && p.speaking && p.id !== this.getSelfId()).map((p) => p.id).sort().join(',');
    const peerSpeaking = Boolean(peerSpeakingIds);
    const activeVoice = Boolean((this.inCall || this.micOn || this.camOn || this.screenOn) && !this.deafened);
    const anySpeaking = Boolean(activeVoice && (this.selfSpeaking || peerSpeaking));
    const duckSig = `${anySpeaking ? 1 : 0}|${this.selfSpeaking ? 1 : 0}|${peerSpeakingIds}`;
    if (this._lastDuckSig === duckSig) return;
    this._lastDuckSig = duckSig;
    if (typeof window !== 'undefined') {
      window.__kinoxVoiceDuckFactor = anySpeaking ? 0.32 : 1.0;
      window.__kinoxSyncDuckVolume?.();
    }
    this.onDuckChange?.(anySpeaking);
    const selfCam = document.querySelector('#vortex-cam-dock [data-cam-id="self"]');
    if (selfCam) selfCam.classList.toggle('is-speaking', Boolean(this.selfSpeaking));
    for (const p of this.participants || []) {
      const escPid = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(p.id || '')) : String(p.id || '').replace(/["\\]/g, '\\$&');
      const bubble = escPid ? document.querySelector(`#vortex-cam-dock [data-cam-id="${escPid}"]`) : null;
      if (bubble) bubble.classList.toggle('is-speaking', Boolean(p.speaking));
    }
    this.onStateChange?.();
  }

  getPeerVolume(id) {
    return this.peerVolumes.has(id) ? this.peerVolumes.get(id) : 100;
  }

  setPeerVolume(id, pct) {
    const val = Math.max(0, Math.min(150, Number(pct ?? 100)));
    this.peerVolumes.set(id, val);
    const st = this.peers.get(id);
    if (st?._waFallbackGain) {
      st._waFallbackGain.gain.value = (!this.inCall || this.deafened || val === 0) ? 0 : Math.min(2.0, val / 100);
    }
    if (st?.audio) {
      if (!this.inCall || this.deafened) {
        applyStreamBoost(st.audio, st.audio.srcObject, 0);
        st.audio.muted = true;
      } else {
        const boosted = val > 100
          ? Boolean(applyStreamBoost(st.audio, st.audio.srcObject, val))
          : (applyStreamBoost(st.audio, st.audio.srcObject, val), false);
        st.audio.muted = val === 0 || boosted || Boolean(st._waFallbackSrc);
        if (!boosted) {
          st.audio.volume = Math.min(1.0, Math.max(0, val / 100));
        }
      }
    }
    if (st?.remoteAudios) {
      for (const entry of st.remoteAudios.values()) {
        if (!entry?.el || entry.el === st.audio) continue;
        if (!this.inCall || this.deafened) {
          entry.el.muted = true;
        } else {
          entry.el.muted = val === 0;
          entry.el.volume = Math.min(1.0, Math.max(0, val / 100));
          if (entry.el.srcObject && val > 0) {
            entry.el.play?.().catch(() => {});
          }
        }
      }
    }
    return val;
  }

  _ensureAudioHost() {
    let box = document.getElementById('vortex-audio-host');
    if (!box) {
      box = document.createElement('div');
      box.id = 'vortex-audio-host';
      box.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;pointer-events:none;opacity:0;';
      document.body.appendChild(box);
    }
    return box;
  }

  _ensureDock() {
    let dock = document.getElementById('vortex-cam-dock');
    const callBar = this.stripMode ? document.getElementById('discord-call-bar') : null;
    const frame = callBar || document.querySelector('.video-frame') || document.body;
    if (!dock) {
      dock = document.createElement('div');
      dock.id = 'vortex-cam-dock';
      dock.className = 'cam-dock';
      frame.appendChild(dock);
      if (!this._resizeObserverBound) {
        this._resizeObserverBound = true;
        this._onResizeBound = () => this._layoutCameraBubbles();
        window.addEventListener('resize', this._onResizeBound, { passive: true });
      }
    } else if (dock.parentElement !== frame) {
      if (callBar) {
        const controls = callBar.querySelector('#discord-call-controls');
        if (controls) callBar.insertBefore(dock, controls);
        else callBar.appendChild(dock);
      } else {
        frame.appendChild(dock);
      }
      this._resumeAllBubbleVideos(dock);
    }
    dock.classList.toggle('grid-mode', Boolean(this.stageGridMode));
    dock.classList.toggle('strip-mode', Boolean(this.stripMode));
    this._resumeAllBubbleVideos(dock);
    return dock;
  }

  _layoutCameraBubbles() {
    const dock = document.getElementById('vortex-cam-dock');
    if (!dock) return;
    const bubbles = Array.from(dock.querySelectorAll('.cam-bubble'));
    if (!bubbles.length) return;
    if (this.stageGridMode || this.stripMode) {
      bubbles.forEach((b) => {
        b.style.left = '';
        b.style.top = '';
      });
      return;
    }
    const frame = dock.parentElement || document.querySelector('.video-frame') || document.body;
    const fw = Math.max(240, frame.clientWidth || 360);
    const fh = Math.max(150, frame.clientHeight || 210);
    const isMob = fw <= 640 || window.innerWidth <= 960;
    const padX = isMob ? 8 : 14;
    const topY = isMob ? (bubbles.length > 3 ? 10 : 56) : 52;
    const botSafe = isMob ? (bubbles.length > 3 ? 10 : 38) : 54;
    bubbles.forEach((b, idx) => {
      if (b.classList.contains('spotlight')) return;
      const bw = b.offsetWidth || (isMob ? 104 : 136);
      const bh = b.offsetHeight || Math.round(bw * 0.75);
      const maxX = Math.max(padX, fw - bw - padX);
      const maxY = Math.max(6, fh - bh - botSafe);
      const safeTop = Math.min(topY, maxY);
      if (b.dataset.customPos === '1' && b.style.left && b.style.top) {
        const curX = Math.max(4, Math.min(fw - bw - 4, parseFloat(b.style.left) || padX));
        const curY = Math.max(4, Math.min(fh - bh - 4, parseFloat(b.style.top) || safeTop));
        b.style.left = `${Math.round(curX)}px`;
        b.style.top = `${Math.round(curY)}px`;
        return;
      }
      const slots = [
        [padX, safeTop],
        [maxX, safeTop],
        [Math.round((fw - bw) / 2), safeTop],
        [padX, maxY],
        [maxX, maxY],
      ];
      const [sx, sy] = slots[idx % slots.length];
      b.style.left = `${Math.round(Math.max(4, Math.min(fw - bw - 4, sx)))}px`;
      b.style.top = `${Math.round(Math.max(4, Math.min(fh - bh - 4, sy)))}px`;
    });
    this._resolveBubbleOverlap();
  }

  _resolveBubbleOverlap(priorityBubble = null) {
    const dock = document.getElementById('vortex-cam-dock');
    if (!dock || this.stageGridMode || this.stripMode) return;
    const frame = dock.parentElement || document.querySelector('.video-frame') || document.body;
    const fw = Math.max(240, frame.clientWidth || 360);
    const fh = Math.max(150, frame.clientHeight || 210);
    const bubbles = Array.from(dock.querySelectorAll('.cam-bubble:not(.spotlight)'));
    if (bubbles.length < 2) return;
    const gap = 8;
    for (let pass = 0; pass < 4; pass += 1) {
      for (let i = 0; i < bubbles.length; i += 1) {
        for (let j = i + 1; j < bubbles.length; j += 1) {
          const a = bubbles[i];
          const b = bubbles[j];
          const aw = a.offsetWidth || 104;
          const ah = a.offsetHeight || 78;
          const bw = b.offsetWidth || 104;
          const bh = b.offsetHeight || 78;
          let ax = parseFloat(a.style.left) || 8;
          let ay = parseFloat(a.style.top) || 38;
          let bx = parseFloat(b.style.left) || (fw - bw - 8);
          let by = parseFloat(b.style.top) || 38;
          const overlapX = Math.min(ax + aw + gap, bx + bw + gap) - Math.max(ax, bx);
          const overlapY = Math.min(ay + ah + gap, by + bh + gap) - Math.max(ay, by);
          if (overlapX > 0 && overlapY > 0) {
            const moveB = (priorityBubble === a) || (priorityBubble !== b);
            if (overlapX <= overlapY * 1.4) {
              const shift = overlapX;
              if (moveB) {
                bx = (bx >= ax) ? bx + shift : bx - shift;
                if (bx + bw > fw - 4) bx = Math.max(4, ax - bw - gap);
                if (bx < 4) bx = Math.min(fw - bw - 4, ax + aw + gap);
              } else {
                ax = (ax >= bx) ? ax + shift : ax - shift;
                if (ax + aw > fw - 4) ax = Math.max(4, bx - aw - gap);
                if (ax < 4) ax = Math.min(fw - aw - 4, bx + bw + gap);
              }
            } else {
              const shift = overlapY;
              if (moveB) {
                by = (by >= ay) ? by + shift : by - shift;
                if (by + bh > fh - 4) by = Math.max(4, ay - bh - gap);
                if (by < 4) by = Math.min(fh - bh - 4, ay + ah + gap);
              } else {
                ay = (ay >= by) ? ay + shift : ay - shift;
                if (ay + ah > fh - 4) ay = Math.max(4, by - ah - gap);
                if (ay < 4) ay = Math.min(fh - ah - 4, by + bh + gap);
              }
            }
            a.style.left = `${Math.round(Math.max(4, Math.min(fw - aw - 4, ax)))}px`;
            a.style.top = `${Math.round(Math.max(4, Math.min(fh - ah - 4, ay)))}px`;
            b.style.left = `${Math.round(Math.max(4, Math.min(fw - bw - 4, bx)))}px`;
            b.style.top = `${Math.round(Math.max(4, Math.min(fh - bh - 4, by)))}px`;
          }
        }
      }
    }
  }

  _makeBubbleInteractive(wrap, dock) {
    let dragging = false;
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;
    let moved = false;
    let swapCandidate = null;

    wrap.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.cam-bubble-btn')) return;
      if (this.stageGridMode || wrap.classList.contains('spotlight')) return;
      e.stopPropagation();
      if (this.stripMode) {
        this.swapCameraPositions(wrap);
        return;
      }
      dragging = true;
      moved = false;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = parseFloat(wrap.style.left) || wrap.offsetLeft || 8;
      origTop = parseFloat(wrap.style.top) || wrap.offsetTop || 38;
      wrap.classList.add('is-dragging');
      try { wrap.setPointerCapture(pointerId); } catch (err) { /* ignore */ }
    });

    wrap.addEventListener('pointermove', (e) => {
      if (!dragging || e.pointerId !== pointerId) return;
      e.stopPropagation();
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) moved = true;
      if (!moved) return;
      const frame = dock.parentElement || document.querySelector('.video-frame') || document.body;
      const fw = Math.max(220, frame.clientWidth || 360);
      const fh = Math.max(140, frame.clientHeight || 210);
      const bw = wrap.offsetWidth || 104;
      const bh = wrap.offsetHeight || 78;
      const nextX = Math.max(4, Math.min(fw - bw - 4, origLeft + dx));
      const nextY = Math.max(4, Math.min(fh - bh - 4, origTop + dy));
      wrap.style.left = `${Math.round(nextX)}px`;
      wrap.style.top = `${Math.round(nextY)}px`;
      wrap.dataset.customPos = '1';

      const cx = nextX + bw / 2;
      const cy = nextY + bh / 2;
      swapCandidate = null;
      dock.querySelectorAll('.cam-bubble').forEach((other) => {
        other.classList.remove('swap-target');
        if (other === wrap || other.classList.contains('spotlight')) return;
        const ox = parseFloat(other.style.left) || other.offsetLeft || 0;
        const oy = parseFloat(other.style.top) || other.offsetTop || 0;
        const ow = other.offsetWidth || 104;
        const oh = other.offsetHeight || 78;
        if (cx >= ox && cx <= ox + ow && cy >= oy && cy <= oy + oh) {
          swapCandidate = other;
          other.classList.add('swap-target');
        }
      });
    });

    const finishDrag = (e) => {
      if (!dragging || (pointerId !== null && e.pointerId !== pointerId)) return;
      e.stopPropagation();
      dragging = false;
      wrap.classList.remove('is-dragging');
      try { wrap.releasePointerCapture(pointerId); } catch (err) { /* ignore */ }
      pointerId = null;
      dock.querySelectorAll('.cam-bubble.swap-target').forEach((n) => n.classList.remove('swap-target'));
      if (moved) {
        if (swapCandidate && swapCandidate !== wrap) {
          wrap.style.left = `${Math.round(origLeft)}px`;
          wrap.style.top = `${Math.round(origTop)}px`;
          this._swapTwoBubbles(wrap, swapCandidate);
          toast('🔀 Kameraların yeri değiştirildi');
        } else {
          this._resolveBubbleOverlap(wrap);
        }
      } else {
        const nowTap = Date.now();
        if (wrap._lastTapAt && nowTap - wrap._lastTapAt < 320) {
          wrap._lastTapAt = 0;
          wrap.classList.toggle('expanded');
          this._layoutCameraBubbles();
        } else {
          wrap._lastTapAt = nowTap;
        }
      }
      swapCandidate = null;
    };

    wrap.addEventListener('pointerup', finishDrag);
    wrap.addEventListener('pointercancel', finishDrag);
  }

  _attachVideoBubble(id, stream, label = 'Kamera', isScreen = false) {
    if (!stream || !stream.getVideoTracks().length) return;
    const dock = this._ensureDock();
    const escId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(id || '')) : String(id || '').replace(/["\\]/g, '\\$&');
    let wrap = dock.querySelector(`[data-cam-id="${escId}"]`);
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = `cam-bubble ${isScreen ? 'is-screen-share' : ''}`.trim();
      wrap.dataset.camId = id;
      const vid = document.createElement('video');
      vid.autoplay = true;
      vid.playsInline = true;
      vid.muted = true;
      vid.setAttribute('autoplay', '');
      vid.setAttribute('muted', '');
      vid.setAttribute('playsinline', '');
      const hideRelayIfLive = () => {
        if (vid.videoWidth > 0 && vid.readyState >= 2) {
          const rImg = wrap.querySelector('.cam-relay-img');
          if (rImg) rImg.style.display = 'none';
        }
      };
      vid.addEventListener('loadedmetadata', () => {
        if (vid.paused && vid.srcObject) vid.play().catch(() => {});
        hideRelayIfLive();
      });
      vid.addEventListener('canplay', () => {
        if (vid.paused && vid.srcObject) vid.play().catch(() => {});
        hideRelayIfLive();
      });
      vid.addEventListener('playing', hideRelayIfLive);
      vid.addEventListener('resize', hideRelayIfLive);
      vid.addEventListener('pause', () => {
        if (vid.srcObject && vid.isConnected) vid.play().catch(() => {});
      });
      vid.addEventListener('stalled', () => {
        if (vid.srcObject && vid.isConnected) vid.play().catch(() => {});
      });
      if (id === 'self' && !isScreen && !this._isAvatarCam) vid.style.transform = 'scaleX(-1)';
      const tag = document.createElement('span');
      tag.className = 'cam-bubble-tag';
      tag.textContent = label;
      wrap.append(vid, tag);
      this._makeBubbleInteractive(wrap, dock);
      dock.appendChild(wrap);
      requestAnimationFrame(() => this._layoutCameraBubbles());
    } else {
      const tag = wrap.querySelector('.cam-bubble-tag');
      if (tag) tag.textContent = label;
      wrap.classList.toggle('is-screen-share', Boolean(isScreen));
      requestAnimationFrame(() => this._layoutCameraBubbles());
    }
    const v = wrap.querySelector('video');
    if (v) {
      if (v.srcObject !== stream) v.srcObject = stream;
      v.muted = true;
      if (v.paused || v.videoWidth === 0) v.play().catch(() => {});
      if (v.videoWidth > 0 && v.readyState >= 2) {
        const rImg = wrap.querySelector('.cam-relay-img');
        if (rImg) rImg.style.display = 'none';
      }
      if (id !== 'self' && id !== 'self-screen') {
        if (wrap._blackWatchTimer) clearTimeout(wrap._blackWatchTimer);
        wrap._blackWatchTimer = setTimeout(() => {
          wrap._blackWatchTimer = null;
          if (!v.isConnected || v.videoWidth > 0) return;
          const peerSt = this.peers.get(id);
          const liveTr = (peerSt?.pc?.getReceivers?.() || [])
            .map((r) => r.track)
            .find((t) => t && t.kind === 'video' && t.readyState === 'live' && !t.muted)
            || stream.getVideoTracks?.().find((t) => t.readyState === 'live');
          if (!liveTr) return;
          try {
            // v313: Always wrap in a brand-new MediaStream instance so Chrome compositor wakes up after replaceTrack(null -> track).
            const freshStream = new MediaStream([liveTr]);
            if (peerSt) peerSt.remoteVideoStream = freshStream;
            v.srcObject = null;
            v.srcObject = freshStream;
            v.play().catch(() => {});
          } catch (_) {}
        }, 1500);
      }
    }
  }

  _renderRelayCamFrame(id, mime, b64) {
    if (!id || !b64 || this.destroyed) return;
    const p = (this.participants || []).find((x) => x && x.id === id);
    if (p && !p.cam && !p.screen) return;
    const dock = this._ensureDock();
    const escId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(id || '')) : String(id || '').replace(/["\\]/g, '\\$&');
    let wrap = dock.querySelector(`[data-cam-id="${escId}"]`);
    const label = p?.name || 'Katılımcı';
    const isScreen = Boolean(p?.screen);
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = `cam-bubble ${isScreen ? 'is-screen-share' : ''}`.trim();
      wrap.dataset.camId = id;
      const vid = document.createElement('video');
      vid.autoplay = true;
      vid.playsInline = true;
      vid.muted = true;
      vid.setAttribute('autoplay', '');
      vid.setAttribute('muted', '');
      vid.setAttribute('playsinline', '');
      const tag = document.createElement('span');
      tag.className = 'cam-bubble-tag';
      tag.textContent = label;
      wrap.append(vid, tag);
      this._makeBubbleInteractive(wrap, dock);
      dock.appendChild(wrap);
      requestAnimationFrame(() => this._layoutCameraBubbles());
    } else {
      const tag = wrap.querySelector('.cam-bubble-tag');
      if (tag && label) tag.textContent = label;
      wrap.classList.toggle('is-screen-share', isScreen);
    }
    const v = wrap.querySelector('video');
    if (v && v.videoWidth > 0 && v.readyState >= 2) {
      const existingImg = wrap.querySelector('.cam-relay-img');
      if (existingImg) existingImg.style.display = 'none';
      return;
    }
    let img = wrap.querySelector('.cam-relay-img');
    if (!img) {
      img = document.createElement('img');
      img.className = 'cam-relay-img';
      img.alt = label;
      const tag = wrap.querySelector('.cam-bubble-tag');
      if (tag) wrap.insertBefore(img, tag);
      else wrap.appendChild(img);
    }
    img.src = `data:${mime || 'image/jpeg'};base64,${b64}`;
    img.style.display = 'block';
  }

  _removeVideoBubble(id) {
    const escId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(id || '')) : String(id || '').replace(/["\\]/g, '\\$&');
    const el = escId ? document.querySelector(`#vortex-cam-dock [data-cam-id="${escId}"]`) : null;
    if (el) {
      if (el._blackWatchTimer) {
        clearTimeout(el._blackWatchTimer);
        el._blackWatchTimer = null;
      }
      el.remove();
      this._layoutCameraBubbles();
    }
  }

  broadcastP2p(pkt) {
    const raw = JSON.stringify(pkt);
    for (const st of this.peers.values()) {
      if (st.dc && st.dc.readyState === 'open') {
        try { st.dc.send(raw); } catch (e) { /* ignore */ }
      }
    }
  }

  async _negotiate(id, st) {
    if (this.destroyed || !st?.pc) return;
    const isStaleOffer = st.pc.signalingState === 'have-local-offer' && !st.makingOffer && st._lastNegAt && (Date.now() - st._lastNegAt > 4000);
    if (st.makingOffer || (st.pc.signalingState !== 'stable' && !isStaleOffer)) {
      st.needsNegotiation = true;
      return;
    }
    st.sigChain = (st.sigChain || Promise.resolve()).then(async () => {
      const { pc } = st;
      if (this.destroyed || !pc || this.peers.get(id) !== st) return;
      if (pc.signalingState === 'have-local-offer' && !st.makingOffer && st._lastNegAt && (Date.now() - st._lastNegAt > 4000)) {
        try { await pc.setLocalDescription({ type: 'rollback' }); } catch (_) {}
      }
      if (st.makingOffer || pc.signalingState !== 'stable') {
        st.needsNegotiation = true;
        return;
      }
      try {
        st.makingOffer = true;
        if (!st.audioSender && !st.audioTransceiver && (this.inCall || this.micOn)) {
          try {
            const aTrack = (this.micOn && this.stream?.getAudioTracks?.()[0]) ? this.stream.getAudioTracks()[0] : null;
            st.audioTransceiver = aTrack
              ? pc.addTransceiver(aTrack, { direction: 'sendrecv', streams: [this.stream] })
              : pc.addTransceiver('audio', { direction: 'recvonly' });
            st.audioSender = st.audioTransceiver.sender;
          } catch (e) { /* ignore */ }
        }
        const offerOpts = st.iceRestartPending ? { iceRestart: true } : undefined;
        st.iceRestartPending = false;
        const offer = await pc.createOffer(offerOpts);
        if (pc.signalingState !== 'stable') {
          st.needsNegotiation = true;
          return;
        }
        await pc.setLocalDescription(offer);
        st._lastNegAt = Date.now();
        this.send('webrtc_offer', { targetId: id, sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
      } catch (err) {
        console.warn('[voice] offer', err);
      } finally {
        st.makingOffer = false;
        if (st.needsNegotiation && !st.makingOffer && st.pc.signalingState === 'stable') {
          st.needsNegotiation = false;
          this._negotiate(id, st);
        }
      }
    }).catch(() => {});
    return st.sigChain;
  }

  _applyPeerAudioState(id, st) {
    if (!st?.audio) return;
    if (!this.inCall) {
      releaseStreamBoost(st.audio);
      if (st._waFallbackSrc) {
        try { st._waFallbackSrc.disconnect(); st._waFallbackGain?.disconnect(); } catch (_) {}
        st._waFallbackSrc = null;
        st._waFallbackGain = null;
      }
      st.audio.muted = true;
      st.audio.pause?.();
      st.audio.srcObject = null;
      if (st.remoteAudios) {
        for (const entry of st.remoteAudios.values()) {
          if (entry?.el && entry.el !== st.audio) {
            entry.el.muted = true;
            entry.el.pause?.();
          }
        }
      }
      return;
    }
    if (st.remoteAudioStream && st.audio.srcObject !== st.remoteAudioStream) {
      st.audio.srcObject = st.remoteAudioStream;
    }
    const volPct = this.getPeerVolume(id);
    const effVol = this.deafened ? 0 : volPct;
    let boosted = false;
    if (st.audio.srcObject) {
      if (effVol > 100) {
        boosted = Boolean(applyStreamBoost(st.audio, st.audio.srcObject, effVol));
      } else {
        releaseStreamBoost(st.audio);
      }
    }
    if (st._waFallbackGain) {
      st._waFallbackGain.gain.value = (this.deafened || effVol === 0) ? 0 : Math.min(2.0, effVol / 100);
    }
    st.audio.muted = Boolean(this.deafened) || effVol === 0 || boosted || Boolean(st._waFallbackSrc);
    if (!boosted) st.audio.volume = Math.min(1.0, Math.max(0, effVol / 100));
    if (st.audio.srcObject && !this.deafened && !st._waFallbackSrc) {
      const p = st.audio.play?.();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // Autoplay-blocked <audio> fallback: route remote WebRTC MediaStream through pre-unlocked relayPlayCtx
          try {
            // Chromium bug #933677: a muted <audio>.play() MUST run on the remote WebRTC stream so Chrome pumps real PCM into WebAudio!
            st.audio.muted = true;
            st.audio.play?.().catch(() => {});
            const ctx = this._ensureRelayPlayCtx();
            if (ctx && ctx.state !== 'closed' && st.remoteAudioStream && !st._waFallbackSrc) {
              if (ctx.state === 'suspended') ctx.resume().catch(() => {});
              const src = ctx.createMediaStreamSource(st.remoteAudioStream);
              const g = ctx.createGain();
              g.gain.value = this.deafened ? 0 : Math.min(2.0, Math.max(0, effVol / 100));
              src.connect(g);
              g.connect(ctx.destination);
              st._waFallbackSrc = src;
              st._waFallbackGain = g;
              st.audio.muted = true;
            }
          } catch (_) {}
        });
      }
    }
    if (st.remoteAudios) {
      for (const entry of st.remoteAudios.values()) {
        if (!entry?.el || entry.el === st.audio) continue;
        entry.el.muted = Boolean(this.deafened) || effVol === 0;
        entry.el.volume = Math.min(1.0, Math.max(0, effVol / 100));
        if (entry.el.srcObject && !this.deafened && effVol > 0) {
          entry.el.play?.().catch(() => {});
        }
      }
    }
  }

  _cleanupPeerAudio(st) {
    if (!st) return;
    if (st.remoteAudios) {
      for (const entry of st.remoteAudios.values()) {
        if (entry?.el && entry.el !== st.audio) {
          try { releaseStreamBoost(entry.el); } catch (_) {}
          try { entry.el.pause?.(); entry.el.srcObject = null; entry.el.remove?.(); } catch (_) {}
        }
      }
      st.remoteAudios.clear();
    }
    if (st.audio) {
      try { releaseStreamBoost(st.audio); } catch (_) {}
      try { st.audio.muted = true; st.audio.pause?.(); st.audio.srcObject = null; st.audio.remove?.(); } catch (_) {}
    }
  }

  _destroyPeer(id) {
    const st = this.peers.get(id);
    if (!st) return;
    this.peers.delete(id);
    this._earlyIceMap?.delete(id);
    if (st._disconnectTimer) {
      clearTimeout(st._disconnectTimer);
      st._disconnectTimer = null;
    }
    if (st._waFallbackSrc) {
      try { st._waFallbackSrc.disconnect(); } catch (_) {}
      st._waFallbackSrc = null;
    }
    if (st._waFallbackGain) {
      try { st._waFallbackGain.disconnect(); } catch (_) {}
      st._waFallbackGain = null;
    }
    if (st.dc) {
      try { st.dc.onmessage = null; st.dc.onopen = null; st.dc.onclose = null; st.dc.onerror = null; } catch (_) {}
      try { st.dc.close?.(); } catch (_) {}
      st.dc = null;
    }
    try { st.audioSender?.replaceTrack?.(null)?.catch?.(() => {}); } catch (_) {}
    try {
      for (const tr of (st.pc?.getTransceivers?.() || [])) {
        try { tr.direction = 'inactive'; } catch (_) {}
        try { tr.stop?.(); } catch (_) {}
      }
    } catch (_) {}
    if (st.pc) {
      try {
        st.pc.ontrack = null;
        st.pc.onicecandidate = null;
        st.pc.onnegotiationneeded = null;
        st.pc.oniceconnectionstatechange = null;
        st.pc.onconnectionstatechange = null;
        st.pc.ondatachannel = null;
        st.pc.onsignalingstatechange = null;
      } catch (_) {}
    }
    try { st.pc?.close?.(); } catch (_) {}
    this._cleanupPeerAudio(st);
    this._removeVideoBubble(id);
  }

  _orderedPeerTargets() {
    const selfId = this.getSelfId();
    const hasLocalVisual = Boolean(this.camOn || this.screenOn);
    return [...(this.participants || [])]
      .filter((p) => {
        if (!p || !p.id || p.id === selfId || p.transport === 'bot') return false;
        if (hasLocalVisual) return true;
        return Boolean(p.inCall || !p.muted || p.cam || p.screen || p.speaking);
      })
      .sort((a, b) => Number(Boolean(b.inCall || b.cam || b.screen || b.speaking)) - Number(Boolean(a.inCall || a.cam || a.screen || a.speaking)))
      .slice(0, 12);
  }

  peer(id, { forOffer = false } = {}) {
    if (this.peers.has(id)) return this.peers.get(id);
    if (this.peers.size >= 12) return null;
    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.playsInline = true;
    audio.setAttribute('playsinline', '');
    this._ensureAudioHost().appendChild(audio);
    const st = { pc, dc: null, makingOffer: false, ignoreOffer: false, needsNegotiation: false, iceRestartPending: false, _recovering: false, _applyingSignal: false, _createdAt: Date.now(), _stuckNewRetries: 0, iceQueue: [], sigChain: Promise.resolve(), audio, remoteAudios: new Map(), audioSender: null, videoSender: null, _screenAudioSender: null, audioTransceiver: null, videoTransceiver: null, remoteAudioStream: null, remoteVideoStream: null };
    this.peers.set(id, st);
    const activeVid = this.screenStream || this.camStream;
    const isScreenVid = Boolean(this.screenStream && activeVid === this.screenStream);
    const vTrackInit = activeVid?.getVideoTracks?.()[0] || null;
    if (!forOffer) {
      try {
        const aTrack = (this.micOn && this.stream?.getAudioTracks?.()[0]) ? this.stream.getAudioTracks()[0] : null;
        if (aTrack && this.stream) {
          st.audioTransceiver = pc.addTransceiver(aTrack, { direction: 'sendrecv', streams: [this.stream] });
        } else {
          st.audioTransceiver = pc.addTransceiver('audio', { direction: this.inCall ? 'recvonly' : 'inactive' });
        }
        st.audioSender = st.audioTransceiver.sender;
      } catch (e) {
        if (this.micOn && this.stream && this.stream.getAudioTracks().length) {
          for (const t of this.stream.getAudioTracks()) {
            st.audioSender = pc.addTrack(t, this.stream);
          }
        }
      }
      try {
        if (vTrackInit && activeVid) {
          st.videoTransceiver = pc.addTransceiver(vTrackInit, { direction: 'sendrecv', streams: [activeVid] });
          st.videoSender = st.videoTransceiver.sender;
          this._applyVideoSenderParams(st.videoSender, isScreenVid).catch(() => {});
        } else {
          // v309: Pre-negotiate video transceiver as sendrecv for active callers so enabling/disabling camera uses instant zero-renegotiation replaceTrack()!
          st.videoTransceiver = pc.addTransceiver('video', { direction: (this.inCall || this.micOn) ? 'sendrecv' : 'recvonly' });
          st.videoSender = st.videoTransceiver.sender;
        }
      } catch (e) {
        if (vTrackInit && activeVid) {
          st.videoSender = pc.addTrack(vTrackInit, activeVid);
          this._applyVideoSenderParams(st.videoSender, isScreenVid).catch(() => {});
        }
      }
      if (this.screenOn && this.screenStream?.getAudioTracks?.().length) {
        const scrAud = this.screenStream.getAudioTracks()[0];
        if (scrAud) {
          try { st._screenAudioSender = pc.addTrack(scrAud, this.screenStream); } catch (_) {}
        }
      }
    }
    try {
      const dc = pc.createDataChannel('vortex-p2p', { negotiated: true, id: 0 });
      st.dc = dc;
      dc.onmessage = (ev) => {
        try {
          const pkt = JSON.parse(ev.data);
          if (!pkt || typeof pkt !== 'object') return;
          pkt.fromCid = id;
          const evType = pkt.event?.type;
          if (!evType || !['sync', 'chat', 'typing', 'reaction', 'soundfx', 'break_request'].includes(evType)) return;
          this.onP2pData?.(pkt);
        } catch (e) { /* ignore */ }
      };
    } catch (e) { /* ignore */ }
    pc.ontrack = (e) => {
      if (this.peers.get(id) !== st) return;
      if (e.track.kind === 'video') {
        const vStream = new MediaStream([e.track]);
        const curTracks = st.remoteVideoStream?.getVideoTracks?.() || [];
        const curHasUnmuted = curTracks.some((t) => t.readyState === 'live' && !t.muted);
        // v311: Never overwrite an active unmuted video track with a secondary muted transceiver track.
        if (!st.remoteVideoStream || !e.track.muted || !curHasUnmuted) {
          st.remoteVideoStream = vStream;
        }
        const p = (this.participants || []).find((x) => x.id === id);
        if (p?.cam || p?.screen || !e.track.muted) {
          this._attachVideoBubble(id, st.remoteVideoStream, p?.name || 'Katılımcı', Boolean(p?.screen));
        }
        e.track.onended = () => {
          const fallbackTrack = (pc.getReceivers?.() || []).map((r) => r.track).find((t) => t && t.kind === 'video' && t.readyState === 'live' && t !== e.track);
          if (fallbackTrack) {
            st.remoteVideoStream = new MediaStream([fallbackTrack]);
            const curP = (this.participants || []).find((x) => x.id === id);
            if (curP?.cam || curP?.screen) this._attachVideoBubble(id, st.remoteVideoStream, curP?.name || 'Katılımcı', Boolean(curP?.screen));
            return;
          }
          this._removeVideoBubble(id);
        };
        e.track.onunmute = () => {
          if (this.peers.get(id) !== st) return;
          const curP = (this.participants || []).find((x) => x.id === id);
          if (curP && !curP.cam && !curP.screen && e.track.muted) return;
          st.remoteVideoStream = vStream;
          this._attachVideoBubble(id, vStream, curP?.name || 'Katılımcı', Boolean(curP?.screen));
        };
      } else if (e.track.kind === 'audio') {
        const aStream = new MediaStream([e.track]);
        st.remoteAudios = st.remoteAudios || new Map();
        const existingEntry = st.remoteAudios.get(e.track.id);
        const hasPrimary = Boolean(st.remoteAudioStream && [...st.remoteAudios.values()].some((x) => x?.isPrimary));
        if (existingEntry) {
          existingEntry.stream = aStream;
          existingEntry.track = e.track;
          if (existingEntry.isPrimary) {
            st.remoteAudioStream = aStream;
          } else if (existingEntry.el) {
            existingEntry.el.srcObject = aStream;
          }
        } else if (!hasPrimary) {
          st.remoteAudioStream = aStream;
          st.remoteAudios.set(e.track.id, { el: st.audio, stream: aStream, track: e.track, isPrimary: true });
        } else {
          const secEl = document.createElement('audio');
          secEl.autoplay = true;
          secEl.playsInline = true;
          secEl.setAttribute('playsinline', '');
          secEl.srcObject = aStream;
          this._ensureAudioHost().appendChild(secEl);
          st.remoteAudios.set(e.track.id, { el: secEl, stream: aStream, track: e.track, isPrimary: false });
        }
        this._applyPeerAudioState(id, st);
        e.track.onended = () => {
          const entry = st.remoteAudios?.get(e.track.id);
          if (!entry) return;
          st.remoteAudios.delete(e.track.id);
          if (entry.el && entry.el !== st.audio) {
            try { releaseStreamBoost(entry.el); } catch (_) {}
            try { entry.el.pause?.(); entry.el.srcObject = null; entry.el.remove?.(); } catch (_) {}
          } else if (entry.el === st.audio) {
            if (st.remoteAudioStream === entry.stream) st.remoteAudioStream = null;
            try { releaseStreamBoost(st.audio); } catch (_) {}
            try { st.audio.pause?.(); st.audio.srcObject = null; } catch (_) {}
          }
        };
        e.track.onunmute = () => {
          if (this.peers.get(id) !== st) return;
          const entry = st.remoteAudios?.get(e.track.id);
          if (!entry || entry.isPrimary) {
            st.remoteAudioStream = aStream;
          }
          if (this.inCall && !this.destroyed) {
            this._applyPeerAudioState(id, st);
          }
        };
      }
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.send('webrtc_ice', { targetId: id, candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate });
      }
    };
    pc.onnegotiationneeded = () => {
      if (st._applyingSignal) return;
      this._negotiate(id, st);
    };
    const clearDisconnectTimer = () => {
      if (st._disconnectTimer) {
        clearTimeout(st._disconnectTimer);
        st._disconnectTimer = null;
      }
    };
    const recoverPeer = async () => {
      clearDisconnectTimer();
      if (this.destroyed || st._recovering || this.peers.get(id) !== st) return;
      const now = Date.now();
      st._recoverCount = (st._recoverCount || 0) + 1;
      // Cap ICE restarts at 3 per peer (exponential backoff 6s -> 15s -> 35s); after 3 fails let Cloudflare DO Relay carry traffic without burning CPU/RAM.
      if (st._recoverCount > 3) return;
      const minWait = st._recoverCount === 1 ? 6000 : (st._recoverCount === 2 ? 15000 : 35000);
      if (st._lastRecoverAt && (now - st._lastRecoverAt) < minWait) return;
      st._lastRecoverAt = now;
      st._recovering = true;
      const prevApplying = st._applyingSignal;
      st._applyingSignal = true;
      try {
        st.sigChain = (st.sigChain || Promise.resolve()).then(async () => {
          if (this.destroyed || this.peers.get(id) !== st || pc.connectionState === 'closed') return;
          try {
            if (pc.signalingState !== 'stable') await pc.setLocalDescription({ type: 'rollback' });
          } catch (e) { /* ignore */ }
          st.iceRestartPending = true;
          try { pc.restartIce?.(); } catch (e) { /* ignore */ }
        }).catch(() => {});
        await st.sigChain;
      } finally {
        st._applyingSignal = prevApplying;
      }
      try {
        if (!this.destroyed && this.peers.get(id) === st && pc.connectionState !== 'closed') {
          await this._negotiate(id, st);
        }
      } finally {
        setTimeout(() => { st._recovering = false; }, 5000);
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        clearDisconnectTimer();
        st._recovering = false;
        st._recoverCount = 0;
      } else if (pc.connectionState === 'failed') {
        recoverPeer();
      } else if (pc.connectionState === 'closed') {
        clearDisconnectTimer();
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        clearDisconnectTimer();
        st._recovering = false;
        st._recoverCount = 0;
      } else if (pc.iceConnectionState === 'disconnected') {
        if (!st._disconnectTimer) {
          st._disconnectTimer = setTimeout(() => {
            st._disconnectTimer = null;
            if (!this.destroyed && this.peers.get(id) === st && pc.iceConnectionState === 'disconnected') {
              recoverPeer();
            }
          }, 3000);
        }
      } else if (pc.iceConnectionState === 'failed') {
        recoverPeer();
      } else if (pc.iceConnectionState === 'closed') {
        clearDisconnectTimer();
      }
    };
    return st;
  }

  async onSignal(data) {
    if (this.destroyed || this._useSfu) return;
    const from = data.fromId;
    if (!from || from === this.getSelfId()) return;
    if (data.type === 'webrtc_ice' && !this.peers.has(from)) {
      if (data.candidate) {
        this._earlyIceMap = this._earlyIceMap || new Map();
        let q = this._earlyIceMap.get(from);
        if (!q) {
          q = [];
          this._earlyIceMap.set(from, q);
        }
        if (q.length < 60) q.push(data.candidate);
      }
      return;
    }
    const iAmActive = Boolean(this.inCall || this.micOn || this.camOn || this.screenOn);
    if (!iAmActive && !this.peers.has(from)) {
      const senderP = (this.participants || []).find((x) => x && x.id === from);
      const offerSdp = String(data.sdp?.sdp || '');
      // Pure viewers (not in voice call) ONLY open a WebRTC peer when the sender is actively transmitting VIDEO (prevents infinite PC create/close churn!).
      const vidSection = offerSdp.split(/\r?\nm=video\b/i)[1]?.split(/\r?\nm=/i)[0] || '';
      const offerHasActiveVideo = data.type === 'webrtc_offer' && /a=(sendrecv|sendonly)/.test(vidSection);
      if (!offerHasActiveVideo && !senderP?.cam && !senderP?.screen) return;
    }
    if (!this.peers.has(from) && this.peers.size >= 12) return;
    if (data.type === 'webrtc_offer' && this.peers.has(from)) {
      // v310: Replace existing PC if dead, OR if incoming offer has a brand-new SDP o= session ID (remote peer recreated its PC -> setRemoteDescription on old PC throws InvalidModificationError!), OR if old PC was only pre-created locally with unassociated transceivers.
      const old = this.peers.get(from);
      const extractSdpSessId = (sdpStr) => {
        const m = String(sdpStr || '').match(/^o=\S+\s+(\S+)/m);
        return m ? m[1] : '';
      };
      const inSessId = extractSdpSessId(data.sdp?.sdp);
      const curRemSessId = extractSdpSessId(old.pc.remoteDescription?.sdp || old.pc.currentRemoteDescription?.sdp);
      const remoteRecreatedPc = Boolean(inSessId && curRemSessId && inSessId !== curRemSessId);
      const isFreshUnnegotiatedLocal = Boolean(
        old.pc.connectionState !== 'connected'
        && old.pc.signalingState === 'stable'
        && !old.pc.localDescription
        && !old.pc.remoteDescription
        && !old.makingOffer
      );
      this._peerRecreateAt = this._peerRecreateAt || new Map();
      const lastRec = this._peerRecreateAt.get(from) || 0;
      const isDead = old.pc.connectionState === 'closed'
        || (old.pc.connectionState === 'failed' && (Date.now() - lastRec > 15000))
        || (remoteRecreatedPc && (Date.now() - lastRec > 3000))
        || isFreshUnnegotiatedLocal;
      if (isDead) {
        if (!isFreshUnnegotiatedLocal) this._peerRecreateAt.set(from, Date.now());
        this._destroyPeer(from);
      }
    }
    const st = this.peer(from, { forOffer: data.type === 'webrtc_offer' });
    if (!st) return;
    if (this._earlyIceMap?.has(from)) {
      const early = this._earlyIceMap.get(from);
      this._earlyIceMap.delete(from);
      if (early?.length) {
        st.iceQueue = st.iceQueue || [];
        for (const c of early) {
          if (st.iceQueue.length < 60) st.iceQueue.push(c);
        }
      }
    }
    st.sigChain = (st.sigChain || Promise.resolve()).then(async () => {
      if (this.destroyed || this.peers.get(from) !== st) return;
      const { pc } = st;
      const polite = String(this.getSelfId()) < String(from);
      try {
        if (data.type === 'webrtc_offer' || data.type === 'webrtc_answer') {
          const desc = data.sdp;
          if (!desc || !desc.type) return;
          if (desc.type === 'answer') {
            st.ignoreOffer = false;
            if (pc.signalingState !== 'have-local-offer') return;
          }
          const collision = desc.type === 'offer' && (st.makingOffer || pc.signalingState !== 'stable');
          const staleLocalOffer = pc.signalingState === 'have-local-offer' && !st.makingOffer && Boolean(st._lastNegAt && (Date.now() - st._lastNegAt > 5000));
          st.ignoreOffer = !polite && collision && !staleLocalOffer;
          if (st.ignoreOffer) return;
          if (desc.type === 'offer') st.ignoreOffer = false;
          st._applyingSignal = true;
          try {
            if (collision) {
              // v309: Standard Perfect Negotiation rollback only — NEVER call transceiver.stop() here (stopping creates rejected port-0 m-lines that break remote BUNDLE/ICE!).
              try { await pc.setLocalDescription({ type: 'rollback' }); } catch (e) { /* ignore */ }
            }
            await pc.setRemoteDescription(new RTCSessionDescription(desc));
            const allTrs = (pc.getTransceivers?.() || []).filter((t) => !t.stopped);
            const aTr = allTrs.find((t) => t.mid !== null && (t.receiver?.track?.kind === 'audio' || t.sender?.track?.kind === 'audio'))
              || allTrs.find((t) => t.receiver?.track?.kind === 'audio' || t.sender?.track?.kind === 'audio');
            const vTr = allTrs.find((t) => t.mid !== null && (t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video'))
              || allTrs.find((t) => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video');
            if (aTr) {
              st.audioTransceiver = aTr;
              st.audioSender = aTr.sender || st.audioSender;
            }
            if (vTr) {
              st.videoTransceiver = vTr;
              st.videoSender = vTr.sender || st.videoSender;
            }
            if (desc.type === 'offer') {
              const aTrack = (this.micOn && this.stream?.getAudioTracks?.()[0]) ? this.stream.getAudioTracks()[0] : null;
              if (aTr) {
                const wantADir = aTrack ? 'sendrecv' : (this.inCall ? 'recvonly' : 'inactive');
                if (aTr.direction !== wantADir) aTr.direction = wantADir;
                if (aTrack && aTr.sender.track !== aTrack) {
                  try { await aTr.sender.replaceTrack(aTrack); } catch (_) {}
                } else if (!aTrack && aTr.sender?.track) {
                  try { await aTr.sender.replaceTrack(null); } catch (_) {}
                }
              }
              const activeLocalVid = this.screenStream || this.camStream;
              const isScreenVid = Boolean(this.screenStream && activeLocalVid === this.screenStream);
              const vTrack = activeLocalVid?.getVideoTracks?.()[0] || null;
              if (vTr) {
                // v309: Keep already-negotiated sendrecv video transceiver open so future camera OFF/ON uses zero-renegotiation replaceTrack()!
                const keepSendRecv = vTr.direction === 'sendrecv' || vTr.currentDirection === 'sendrecv';
                const wantVDir = (vTrack || keepSendRecv) ? 'sendrecv' : 'recvonly';
                if (vTr.direction !== wantVDir) vTr.direction = wantVDir;
                if (vTrack && vTr.sender.track !== vTrack) {
                  try { await vTr.sender.replaceTrack(vTrack); } catch (_) {}
                } else if (!vTrack && vTr.sender?.track) {
                  try { await vTr.sender.replaceTrack(null); } catch (_) {}
                }
                if (vTrack) {
                  await this._applyVideoSenderParams(vTr.sender, isScreenVid);
                }
              }
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              this.send('webrtc_answer', { targetId: from, sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
              if (aTrack && !aTr && this.stream) {
                try {
                  st.audioTransceiver = pc.addTransceiver(aTrack, { direction: 'sendrecv', streams: [this.stream] });
                  st.audioSender = st.audioTransceiver.sender;
                  st.needsNegotiation = true;
                } catch (_) {}
              }
              if (vTrack && !vTr && activeLocalVid) {
                try {
                  st.videoTransceiver = pc.addTransceiver(vTrack, { direction: 'sendrecv', streams: [activeLocalVid] });
                  st.videoSender = st.videoTransceiver.sender;
                  await this._applyVideoSenderParams(st.videoSender, isScreenVid);
                  st.needsNegotiation = true;
                } catch (_) {}
              }
            }
            if (this.inCall && st.remoteAudioStream) {
              this._applyPeerAudioState(from, st);
            }
            if (st.iceQueue?.length) {
              const queued = st.iceQueue.splice(0, st.iceQueue.length);
              for (const cand of queued) {
                try { await pc.addIceCandidate(new RTCIceCandidate(cand)); } catch (e) { /* ignore */ }
              }
            }
          } finally {
            st._applyingSignal = false;
          }
          if (st.needsNegotiation && !st.makingOffer && st.pc.signalingState === 'stable') {
            st.needsNegotiation = false;
            this._negotiate(from, st);
          }
        } else if (data.type === 'webrtc_ice' && data.candidate) {
          if (st.ignoreOffer && pc.signalingState !== 'stable') return;
          if (!pc.remoteDescription || !pc.remoteDescription.type) {
            st.iceQueue = st.iceQueue || [];
            if (st.iceQueue.length < 60) st.iceQueue.push(data.candidate);
          } else {
            try { await pc.addIceCandidate(new RTCIceCandidate(data.candidate)); } catch (e) { if (!st.ignoreOffer) console.warn('[voice] ice', e); }
          }
        }
      } catch (e) {
        console.warn('[voice] signal', e);
        // v312: If m-line mismatch / InvalidAccessError / InvalidModificationError hits a non-connected PC, recreate cleanly on initiator side instead of staying wedged.
        const errName = e?.name || '';
        if ((errName === 'InvalidAccessError' || errName === 'InvalidModificationError') && pc.connectionState !== 'connected') {
          this._peerRecreateAt = this._peerRecreateAt || new Map();
          const lastRec = this._peerRecreateAt.get(from) || 0;
          if (Date.now() - lastRec > 4000) {
            this._peerRecreateAt.set(from, Date.now());
            this._destroyPeer(from);
            if (String(this.getSelfId()) < String(from)) {
              const fresh = this.peer(from);
              if (fresh) this._negotiate(from, fresh);
            }
          }
        }
      }
    }).catch(() => {});
    return st.sigChain;
  }

  onPeerJoined(id) {
    if (this._useSfu) return;
    if (!id || id === this.getSelfId()) return;
    if (!this.inCall && !this.micOn && !this.camOn && !this.screenOn) return;
    if (!this.peers.has(id) && this.peers.size >= 12) return;
    const st = this.peer(id);
    if (st && String(this.getSelfId()) < String(id)) this._negotiate(id, st);
  }

  syncPeers(participants) {
    if (this._useSfu) {
      this.participants = participants || [];
      return;
    }
    const selfId = this.getSelfId();
    const list = participants || [];
    const ids = new Set(list.map((p) => p.id));
    for (const id of Array.from(this.peers.keys())) {
      if (!ids.has(id)) {
        this._destroyPeer(id);
      }
    }
    if (selfId) {
      const iAmActive = Boolean(this.inCall || this.micOn || this.camOn || this.screenOn);
      const prioritizedList = [...list].sort((a, b) => {
        const score = (x) => (x?.isHost ? 8 : 0) + (x?.isCoHost ? 4 : 0) + (x?.isStageSpeaker ? 4 : 0) + ((!x?.muted || x?.cam || x?.screen || x?.speaking) ? 2 : 0);
        return score(b) - score(a);
      });
      for (const p of prioritizedList) {
        if (p.id && p.id !== selfId && p.transport !== 'bot') {
          if (!p.cam && !p.screen) {
            this._removeVideoBubble(p.id);
          } else if (p.cam || p.screen) {
            const escPid = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(p.id || '')) : String(p.id || '').replace(/["\\]/g, '\\$&');
            const existingSt = this.peers.get(p.id);
            const curBubble = document.querySelector(`#vortex-cam-dock [data-cam-id="${escPid}"]`);
            const curVid = curBubble?.querySelector('video');
            if (existingSt && (!curBubble || !curVid?.srcObject || curVid.videoWidth === 0)) {
              // v311/v313: Always prefer a live unmuted video receiver track, and mint a fresh MediaStream wrapper on bubble re-mount or stalled 0x0 video (fixes Chrome black bubble after Cam OFF->ON replaceTrack).
              const liveVidTrack = (existingSt.pc?.getReceivers?.() || [])
                .map((r) => r.track)
                .find((t) => t && t.kind === 'video' && t.readyState === 'live' && !t.muted)
                || existingSt.remoteVideoStream?.getVideoTracks?.()[0];
              if (liveVidTrack) {
                const nowMs = Date.now();
                const curTrack = existingSt.remoteVideoStream?.getVideoTracks?.()[0];
                const needFreshWrap = !existingSt.remoteVideoStream
                  || curTrack !== liveVidTrack
                  || !curBubble
                  || (curVid && curVid.videoWidth === 0 && !liveVidTrack.muted && (nowMs - (existingSt._lastVidRewrapAt || 0) > 2500));
                if (needFreshWrap) {
                  existingSt._lastVidRewrapAt = nowMs;
                  existingSt.remoteVideoStream = new MediaStream([liveVidTrack]);
                }
                this._attachVideoBubble(p.id, existingSt.remoteVideoStream, p.name || 'Katılımcı', Boolean(p.screen));
              }
            }
            const peerBubble = document.querySelector(`#vortex-cam-dock [data-cam-id="${escPid}"]`);
            if (peerBubble) {
              peerBubble.classList.toggle('is-speaking', Boolean(p.speaking));
              peerBubble.style.setProperty('--voice-scale', p.speaking ? '1.08' : '1');
            }
          }
          const peerVisualActive = Boolean(p.cam || p.screen);
          const peerActive = Boolean(p.inCall || !p.muted || p.cam || p.screen || p.speaking);
          if (!iAmActive && !peerVisualActive) {
            if (this.peers.has(p.id)) {
              this._destroyPeer(p.id);
            }
            continue;
          }
          if (!this.peers.has(p.id) && this.peers.size >= 12) {
            if (peerActive || p.isHost || p.isStageSpeaker) {
              const idleEntry = [...this.peers.entries()].find(([pid]) => {
                const meta = list.find((u) => u.id === pid);
                return meta && !meta.isHost && !meta.isStageSpeaker && meta.muted && !meta.cam && !meta.screen && !meta.speaking;
              });
              if (idleEntry) {
                this._destroyPeer(idleEntry[0]);
              } else {
                continue;
              }
            } else {
              continue;
            }
          }
          const had = this.peers.has(p.id);
          const iHaveVisual = Boolean(this.camOn || this.screenOn);
          // Audio-only callers ONLY negotiate with other in-call/active peers (never churn offers to idle pure viewers!).
          const needPeer = (iHaveVisual) || (iAmActive && peerActive) || peerVisualActive;
          if (!needPeer) {
            if (had) {
              this._destroyPeer(p.id);
            }
            continue;
          }
          // v309: Strict deterministic initiator tie-breaking: when both peers are active, ONLY smaller ID initiates (prevents 5-way simultaneous glare storms).
          const shouldInitiate = (iAmActive && peerActive)
            ? (String(selfId) < String(p.id))
            : (iHaveVisual && !peerActive)
              || (peerVisualActive && !iHaveVisual && String(selfId) < String(p.id));
          if (!had && !shouldInitiate) continue;
          const st = this.peer(p.id);
          if (!had && shouldInitiate) {
            this._negotiate(p.id, st);
          } else if (had && st && ((iAmActive && peerActive) || peerVisualActive) && !st.makingOffer && !st._applyingSignal) {
            const pcSt = st.pc;
            // v312: Check connectionState !== 'connected' (catches DTLS-stalled ice=connected/conn=connecting AND conn=failed!).
            const notConnected = pcSt.connectionState !== 'connected';
            const nowMs = Date.now();
            const lastActivityAt = Math.max(Number(st._lastNegAt || 0), Number(st._createdAt || 0));
            const stuckMs = nowMs - lastActivityAt;
            const isSmallId = String(selfId) < String(p.id);
            const isViewerStuck = Boolean(peerVisualActive && !iHaveVisual);
            const activeTrCount = (pcSt.getTransceivers?.() || []).filter((t) => !t.stopped).length;
            const recreateFresh = () => {
              this._peerRecreateAt = this._peerRecreateAt || new Map();
              this._peerRecreateAt.set(p.id, nowMs);
              this._destroyPeer(p.id);
              const fresh = this.peer(p.id);
              if (fresh) this._negotiate(p.id, fresh);
            };
            if ((isSmallId || isViewerStuck) && pcSt.connectionState === 'failed' && stuckMs > 3500) {
              // v312: Failed PC -> recreate cleanly immediately instead of wasting 19s on broken transceivers.
              recreateFresh();
            } else if (isSmallId && notConnected && activeTrCount > 2 && stuckMs > 4500) {
              // v312: Duplicated transceivers from simultaneous glare -> clean 2-transceiver PC recreate.
              recreateFresh();
            } else if (notConnected && pcSt.signalingState === 'have-local-offer' && stuckMs > 5500) {
              // v312: Unanswered offer stuck >5.5s -> 1 ICE-restart re-offer, then clean recreate on initiator.
              st._stuckNewRetries = (st._stuckNewRetries || 0) + 1;
              if (st._stuckNewRetries <= 1) {
                st.iceRestartPending = true;
                this._negotiate(p.id, st);
              } else if (isSmallId || isViewerStuck) {
                recreateFresh();
              }
            } else if (notConnected && (pcSt.iceConnectionState === 'new' || pcSt.iceConnectionState === 'checking' || pcSt.connectionState === 'connecting') && pcSt.signalingState === 'stable' && stuckMs > 6500 && (isSmallId || isViewerStuck)) {
              // v312: Peer stuck at new/checking/connecting (including DTLS stall) >6.5s -> ICE restart once, then clean PC recreate.
              st._stuckNewRetries = (st._stuckNewRetries || 0) + 1;
              if (st._stuckNewRetries <= 1) {
                st.iceRestartPending = true;
                this._negotiate(p.id, st);
              } else if (st._stuckNewRetries <= 3) {
                recreateFresh();
              }
            }
          }
        }
      }
    }
    this.participants = list;
    this._updateDuckState();
    this._ensureRelayLoops();
    this._ensureCamRelayLoop();
  }

  _createAvatarCamStream() {
    if (this._avatarCamCanvasStream) {
      try { this._avatarCamCanvasStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      this._avatarCamCanvasStream = null;
    }
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 240;
    const ctx2d = c.getContext('2d');
    let tick = 0;
    clearInterval(this.synthTimer);
    const draw = () => {
      const prof = this.getSelfProfile() || { name: 'Sen', color: '#6366f1' };
      tick += 0.08;
      const g = ctx2d.createLinearGradient(0, 0, 320, 240);
      g.addColorStop(0, '#0b0e18');
      g.addColorStop(1, '#1a1432');
      ctx2d.fillStyle = g;
      ctx2d.fillRect(0, 0, 320, 240);
      const pulse = this.selfSpeaking ? 10 + Math.sin(tick * 4) * 6 : Math.sin(tick) * 2;
      ctx2d.beginPath();
      ctx2d.arc(160, 105, 44 + pulse, 0, Math.PI * 2);
      ctx2d.fillStyle = 'rgba(99, 102, 241, 0.18)';
      ctx2d.fill();
      ctx2d.beginPath();
      ctx2d.arc(160, 105, 38, 0, Math.PI * 2);
      ctx2d.fillStyle = prof.color || '#6366f1';
      ctx2d.fill();
      ctx2d.fillStyle = '#07090e';
      ctx2d.font = 'bold 28px Inter, system-ui, sans-serif';
      ctx2d.textAlign = 'center';
      ctx2d.textBaseline = 'middle';
      ctx2d.fillText((prof.name || 'U').slice(0, 2).toUpperCase(), 160, 106);
      ctx2d.fillStyle = '#f5f7ff';
      ctx2d.font = '600 14px Inter, system-ui, sans-serif';
      ctx2d.fillText(prof.name || 'Katılımcı', 160, 178);
      ctx2d.fillStyle = '#6366f1';
      ctx2d.font = '500 11px Inter, system-ui, sans-serif';
      ctx2d.fillText(this.selfSpeaking ? '🎙️ Konuşuyor...' : '📷 Canlı Avatar Kamerası', 160, 200);
    };
    draw();
    if (this.synthTimer) clearInterval(this.synthTimer);
    this.synthTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      draw();
    }, 66);
    this._avatarCamCanvasStream = c.captureStream ? c.captureStream(15) : null;
    return this._avatarCamCanvasStream;
  }

  async _attachOrReplaceVideoTrack(stream) {
    const vTrack = stream?.getVideoTracks?.()[0] || null;
    const isScreen = Boolean(this.screenStream && stream === this.screenStream);
    const selfId = this.getSelfId();
    if (vTrack) {
      for (const p of this._orderedPeerTargets()) {
        const peerActive = Boolean(p.inCall || !p.muted || p.cam || p.screen || p.speaking);
        // v310: Only pre-create PC for smaller ID (initiator), or for genuinely idle pure viewers after 5s grace — prevents duplicate 4-transceiver races on simultaneous join!
        const allowIdleViewerInit = !peerActive && this._camActivatedAt && (Date.now() - this._camActivatedAt > 5000);
        if (this.peers.has(p.id) || String(selfId) < String(p.id) || allowIdleViewerInit) {
          this.peer(p.id);
        }
      }
    }
    for (const [id, st] of this.peers.entries()) {
      try {
        const allTrs = (st.pc.getTransceivers?.() || []).filter((t) => !t.stopped);
        const vTr = (st.videoTransceiver && !st.videoTransceiver.stopped ? st.videoTransceiver : null)
          || allTrs.find((t) => t.mid !== null && (t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video'))
          || allTrs.find((t) => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video');
        if (vTr) {
          st.videoTransceiver = vTr;
          st.videoSender = vTr.sender;
          if (!vTrack) {
            // v309: Turning camera OFF uses zero-renegotiation replaceTrack(null) — keeps audio & video transceiver stable with ZERO SDP offer glare!
            if (vTr.sender.track !== null) await vTr.sender.replaceTrack(null);
          } else {
            const alreadySending = vTr.currentDirection === 'sendrecv' || vTr.currentDirection === 'sendonly';
            if (vTr.direction !== 'sendrecv') vTr.direction = 'sendrecv';
            if (vTr.sender.track !== vTrack) await vTr.sender.replaceTrack(vTrack);
            await this._applyVideoSenderParams(vTr.sender, isScreen);
            let needNeg = !alreadySending || st.pc?.connectionState !== 'connected';
            if (isScreen) {
              const scrAud = this.screenStream?.getAudioTracks?.()[0] || null;
              if (scrAud) {
                if (st._screenAudioSender) {
                  if (st._screenAudioSender.track !== scrAud) await st._screenAudioSender.replaceTrack(scrAud);
                } else {
                  st._screenAudioSender = st.pc.addTrack(scrAud, this.screenStream);
                  needNeg = true;
                }
              }
            } else if (st._screenAudioSender) {
              try { st.pc.removeTrack(st._screenAudioSender); } catch (_) {}
              st._screenAudioSender = null;
              needNeg = true;
            }
            // Renegotiate if video transceiver was previously recvonly/inactive, screen audio changed, OR peer connection dropped/was closed.
            if (needNeg) await this._negotiate(id, st);
          }
        } else if (vTrack) {
          if (!st.audioSender && !st.audioTransceiver) {
            try {
              const aTrack = (this.micOn && this.stream?.getAudioTracks?.()[0]) ? this.stream.getAudioTracks()[0] : null;
              st.audioTransceiver = aTrack && this.stream
                ? st.pc.addTransceiver(aTrack, { direction: 'sendrecv', streams: [this.stream] })
                : st.pc.addTransceiver('audio', { direction: this.inCall ? 'recvonly' : 'inactive' });
              st.audioSender = st.audioTransceiver.sender;
            } catch (_) {}
          }
          st.videoTransceiver = st.pc.addTransceiver(vTrack, { direction: 'sendrecv', streams: [stream] });
          st.videoSender = st.videoTransceiver.sender;
          await this._applyVideoSenderParams(st.videoSender, isScreen);
          if (isScreen) {
            const scrAud = this.screenStream?.getAudioTracks?.()[0] || null;
            if (scrAud && !st._screenAudioSender) {
              try { st._screenAudioSender = st.pc.addTrack(scrAud, this.screenStream); } catch (_) {}
            }
          } else if (st._screenAudioSender) {
            try { st.pc.removeTrack(st._screenAudioSender); } catch (_) {}
            st._screenAudioSender = null;
          }
          await this._negotiate(id, st);
        }
      } catch (e) { /* ignore */ }
    }
  }

  _createScreenShareFallbackStream() {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 360;
    const ctx2d = c.getContext('2d');
    const prof = this.getSelfProfile();
    let tick = 0;
    clearInterval(this.screenSynthTimer);
    const draw = () => {
      tick += 0.06;
      const g = ctx2d.createLinearGradient(0, 0, 640, 360);
      g.addColorStop(0, '#070b14');
      g.addColorStop(0.5, '#11182c');
      g.addColorStop(1, '#1e1338');
      ctx2d.fillStyle = g;
      ctx2d.fillRect(0, 0, 640, 360);
      const mainVid = document.querySelector('.video-frame .stage video');
      if (mainVid && mainVid.readyState >= 2) {
        try { ctx2d.drawImage(mainVid, 20, 44, 600, 268); } catch (e) { /* cross-origin fallback */ }
      } else {
        ctx2d.strokeStyle = 'rgba(99, 102, 241,0.28)';
        ctx2d.lineWidth = 2;
        ctx2d.strokeRect(32, 52, 576, 250);
        for (let i = 0; i < 5; i += 1) {
          const y = 92 + i * 38;
          ctx2d.fillStyle = i % 2 === 0 ? 'rgba(99, 102, 241,0.16)' : 'rgba(139,92,246,0.18)';
          ctx2d.fillRect(56, y, 260 + Math.sin(tick + i) * 90, 18);
        }
      }
      ctx2d.fillStyle = 'rgba(8, 11, 20, 0.86)';
      ctx2d.fillRect(0, 0, 640, 38);
      ctx2d.fillRect(0, 320, 640, 40);
      ctx2d.fillStyle = '#ef4444';
      ctx2d.beginPath();
      ctx2d.arc(24, 19, 6 + Math.sin(tick * 3) * 1.5, 0, Math.PI * 2);
      ctx2d.fill();
      ctx2d.fillStyle = '#ffffff';
      ctx2d.font = 'bold 14px Inter, system-ui, sans-serif';
      ctx2d.textAlign = 'left';
      ctx2d.fillText(`🖥️ ${prof.name || 'Sen'} · CANLI EKRAN YANSITMA (1080p 60fps)`, 40, 24);
      ctx2d.fillStyle = '#6366f1';
      ctx2d.font = '600 12px Inter, system-ui, sans-serif';
      ctx2d.fillText('📺 KINOX Discord Sahne & Ekran Paylaşımı Aktif', 20, 344);
    };
    draw();
    if (this.screenSynthTimer) clearInterval(this.screenSynthTimer);
    this.screenSynthTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      draw();
    }, 80);
    return c.captureStream ? c.captureStream(15) : null;
  }

  _canActivateVoip(kind = 'mic') {
    const room = this.getRoom?.();
    if (!room) return true;
    const voipMode = room.voipMode || 'all';
    if (voipMode === 'off') {
      toast('Bu odada sesli ve görüntülü sohbet kapalı');
      return false;
    }
    const selfId = this.getSelfId?.();
    const parts = Array.isArray(room.participants) ? room.participants : [];
    const meP = parts.find((x) => x && x.id === selfId);
    const hasVoipPriv = Boolean(meP?.isHost || meP?.isCoHost || (room.co_hosts || []).includes(selfId) || (room.host_id && room.host_id === selfId));
    if (voipMode === 'leader' && !hasVoipPriv) {
      toast('Sadece oda başkanı mikrofon/kamera açabilir');
      return false;
    }
    if (voipMode === 'stage' && !hasVoipPriv && !meP?.isStageSpeaker) {
      toast("🎤 Sahne Modu açık — konuşmak için '✋ Söz İste' butonunu kullanın");
      return false;
    }
    const alreadyActive = Boolean(this.micOn || this.camOn || this.screenOn);
    if (!alreadyActive && !hasVoipPriv && !this._useSfu) {
      const activeSpeakers = parts.filter((p) => p && p.id !== selfId && (!p.muted || p.cam || p.screen)).length;
      // Mesh (P2P) is only capped when the SFU hand-off (voice-sfu.js) isn't in play for this
      // call — see joinCall(), which decides _useSfu before mic/cam are ever requested.
      if (activeSpeakers >= 8) {
        toast('Odada aynı anda en fazla 8 aktif konuşmacı olabilir');
        return false;
      }
    }
    return true;
  }

  async toggleCamera() {
    if (this.camPending) return this.camOn;
    const camGen = ++this._camOpGen;
    if (this._useSfu) {
      this.camPending = true;
      try {
        if (this.camOn) {
          await this.sfu.setCameraEnabled(false);
          this.camOn = false;
        } else {
          if (!this._canActivateVoip('cam')) return false;
          this.camOn = Boolean(await this.sfu.setCameraEnabled(true));
        }
        this._emitVoiceState(true);
        this.onStateChange?.();
        toast(this.camOn ? '📷 Kamera açık' : '📷 Kamera kapatıldı');
        return this.camOn;
      } finally {
        if (this._camOpGen === camGen) this.camPending = false;
      }
    }
    this.camPending = true;
    try {
      if (!this.camOn) this._unlockAudioContextsSync(false);
      if (this.camOn) {
        clearInterval(this.synthTimer);
        this.camStream?.getTracks().forEach((t) => t.stop());
        this.camStream = null;
        this.camOn = false;
        this.lastLocalVoiceAt = Date.now();
        this._removeVideoBubble('self');
        this._ensureCamRelayLoop();
        this._emitVoiceState(true);
        await this._attachOrReplaceVideoTrack(this.screenStream || null);
        this.onStateChange?.();
        toast('📷 Kamera kapatıldı');
        return false;
      }
      if (!this._canActivateVoip('cam')) return false;
      const callSeq = this._callSessionSeq;
      try {
        this._isAvatarCam = false;
        let freshCam = null;
        try {
          freshCam = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60, min: 30, max: 60 }, facingMode: 'user' }, audio: false });
        } catch (camErr) {
          if (camErr?.name === 'NotAllowedError' || camErr?.name === 'SecurityError') throw camErr;
          try {
            freshCam = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 60 }, facingMode: 'user' }, audio: false });
          } catch (_) {
            freshCam = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          }
        }
        const vt = freshCam?.getVideoTracks?.()[0];
        if (vt && 'contentHint' in vt) try { vt.contentHint = 'motion'; } catch (_) {}
        if (this.destroyed || this._callSessionSeq !== callSeq) { freshCam.getTracks().forEach((t) => t.stop()); return false; }
        if (this.camStream && this.camStream !== freshCam) {
          this.camStream.getTracks().forEach((t) => t.stop());
        }
        this.camStream = freshCam;
        toast('📷 Kamera açıldı');
      } catch (e) {
        if (this.destroyed || this._callSessionSeq !== callSeq) return false;
        this._isAvatarCam = true;
        if (this.camStream) {
          this.camStream.getTracks().forEach((t) => t.stop());
        }
        this.camStream = this._createAvatarCamStream();
        if (!this.camStream) {
          toast('⚠️ Kamera cihazı bulunamadı.');
          return false;
        }
        toast('📷 Canlı Avatar Kamerası açıldı');
      }
      this.camOn = true;
      this.inCall = true;
      this._camActivatedAt = Date.now();
      this.lastLocalVoiceAt = Date.now();
      this._emitVoiceState(true);
      this._activateCallAudio();
      this._attachVideoBubble('self', this.camStream, `📷 ${this.getSelfProfile().name || 'Sen'}`, false);
      await this._attachOrReplaceVideoTrack(this.screenStream || this.camStream);
      this._ensureCamRelayLoop();
      this.onStateChange?.();
      return true;
    } finally {
      if (this._camOpGen === camGen) this.camPending = false;
    }
  }

  async toggleScreenShare(opts = null) {
    if (this.screenPending) return this.screenOn;
    const screenGen = ++this._screenOpGen;
    this.screenPending = true;
    try {
      if (this.screenOn) {
        clearInterval(this.screenSynthTimer);
        this.screenStream?.getTracks().forEach((t) => t.stop());
        this.screenStream = null;
        this.screenOn = false;
        this.lastLocalVoiceAt = Date.now();
        this._removeVideoBubble('self-screen');
        this._ensureCamRelayLoop();
        this._emitVoiceState(true);
        for (const [id, st] of this.peers.entries()) {
          if (st._screenAudioSender) {
            try { st.pc.removeTrack(st._screenAudioSender); } catch (_) {}
            st._screenAudioSender = null;
            if (!this.camStream) {
              try { await this._negotiate(id, st); } catch (_) {}
            }
          }
        }
        await this._attachOrReplaceVideoTrack(this.camStream || null);
        this.onStateChange?.();
        toast('🖥️ Ekran yansıtma durduruldu');
        return false;
      }
      if (!this._canActivateVoip('screen')) return false;
      if (opts && typeof opts === 'object') {
        if (opts.profileId && SCREEN_SHARE_PROFILES[opts.profileId]) {
          this._screenProfileId = opts.profileId;
        }
        if (typeof opts.shareAudio === 'boolean') {
          this._screenShareAudio = opts.shareAudio;
        }
        this._saveScreenShareConfig();
      }
      const prof = SCREEN_SHARE_PROFILES[this._screenProfileId] || SCREEN_SHARE_PROFILES.cinema;
      const shareAudio = Boolean(this._screenShareAudio);
      const callSeq = this._callSessionSeq;
      try {
        if (navigator.mediaDevices?.getDisplayMedia && !navigator.webdriver) {
          let freshScreen;
          try {
            freshScreen = await navigator.mediaDevices.getDisplayMedia({
              video: {
                width: { ideal: prof.width, max: prof.width },
                height: { ideal: prof.height, max: prof.height },
                frameRate: { ideal: prof.fps, max: prof.fps },
              },
              audio: shareAudio
                ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
                : false,
              systemAudio: shareAudio ? 'include' : 'exclude',
            });
          } catch (constraintErr) {
            if (constraintErr?.name === 'OverconstrainedError' || constraintErr?.name === 'TypeError') {
              freshScreen = await navigator.mediaDevices.getDisplayMedia({
                video: { frameRate: { ideal: prof.fps } },
                audio: shareAudio,
              });
            } else {
              throw constraintErr;
            }
          }
          if (this.destroyed || this._callSessionSeq !== callSeq) { freshScreen?.getTracks?.().forEach((t) => t.stop()); return false; }
          if (this.screenStream && this.screenStream !== freshScreen) {
            this.screenStream.getTracks().forEach((t) => t.stop());
          }
          this.screenStream = freshScreen;
        } else if (navigator.webdriver) {
          if (this.screenStream) {
            this.screenStream.getTracks().forEach((t) => t.stop());
          }
          this.screenStream = this._createScreenShareFallbackStream();
        } else {
          toast('⚠️ Bu tarayıcı ekran paylaşımını desteklemiyor');
          return false;
        }
      } catch (e) {
        toast('Ekran paylaşımı iptal edildi');
        return false;
      }
      if (!this.screenStream) {
        toast('⚠️ Ekran paylaşımı başlatılamadı');
        return false;
      }
      const screenVideoTrack = this.screenStream.getVideoTracks?.()[0];
      if (screenVideoTrack) {
        try {
          if ('contentHint' in screenVideoTrack) screenVideoTrack.contentHint = prof.contentHint;
        } catch (_) {}
      }
      this.screenOn = true;
      this.inCall = true;
      this._camActivatedAt = Date.now();
      this.lastLocalVoiceAt = Date.now();
      this._emitVoiceState(true);
      this._activateCallAudio();
      this._attachVideoBubble('self-screen', this.screenStream, `🖥️ ${this.getSelfProfile().name || 'Sen'} · Ekran (${prof.short})`, true);
      screenVideoTrack?.addEventListener('ended', () => { if (this.screenOn) this.toggleScreenShare(); });
      await this._attachOrReplaceVideoTrack(this.screenStream);
      this._ensureCamRelayLoop();
      this.onStateChange?.();
      toast(`🖥️ Ekran yansıtma başlatıldı (${prof.label} · ${prof.short}) — odadaki herkes ekranını görebilir`);
      return true;
    } finally {
      if (this._screenOpGen === screenGen) this.screenPending = false;
    }
  }

  _createSyntheticAudioStream() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      const ac = new Ctx();
      this.synthAudioCtx = ac;
      const dest = ac.createMediaStreamDestination();
      const osc = ac.createOscillator();
      const g = ac.createGain();
      g.gain.value = 0.0001;
      osc.connect(g).connect(dest);
      osc.start();
      return dest.stream;
    } catch (e) {
      return null;
    }
  }

  async _releaseLocalMic() {
    clearInterval(this.speakTimer);
    this.speakTimer = null;
    try { this._relayProc?.disconnect?.(); this._relaySrc?.disconnect?.(); this._relayMute?.disconnect?.(); } catch (_) {}
    this._relayProc = null;
    this._relaySrc = null;
    this._relayMute = null;
    this.analyser = null;
    const oldCtx = this.audioCtx;
    this.audioCtx = null;
    if (oldCtx && oldCtx.state !== 'closed') {
      try { await oldCtx.close(); } catch (_) {}
    }
    for (const st of this.peers.values()) {
      try {
        if (st.audioTransceiver) {
          st.audioTransceiver.direction = this.inCall ? 'recvonly' : 'inactive';
        }
        if (st.audioSender?.replaceTrack) {
          await st.audioSender.replaceTrack(null).catch(() => {});
        }
      } catch (_) {}
    }
    const oldStream = this.stream;
    this.stream = null;
    this._usingSynthStream = false;
    if (oldStream) {
      oldStream.getTracks().forEach((t) => {
        try { t.enabled = false; } catch (_) {}
        try { t.stop(); } catch (_) {}
      });
    }
    if (this.synthAudioCtx) {
      const sc = this.synthAudioCtx;
      this.synthAudioCtx = null;
      try { if (sc.state !== 'closed') await sc.close(); } catch (_) {}
    }
  }

  _closeAllPeers() {
    for (const id of Array.from(this.peers.keys())) {
      this._destroyPeer(id);
    }
  }

  async toggleMic() {
    if (this.micPending) return this.micOn;
    const micGen = ++this._micOpGen;
    this.micPending = true;
    try {
      if (this._useSfu) {
        if (this.micOn) {
          await this.sfu.setMicEnabled(false);
          this.micOn = false;
        } else {
          if (!this._canActivateVoip('mic')) return false;
          this.micOn = Boolean(await this.sfu.setMicEnabled(true));
        }
        this.onMicLevel?.(0);
        this._emitVoiceState(true);
        this.onStateChange?.();
        toast(this.micOn ? '📞 Mikrofon açık' : '🔇 Mikrofon kapatıldı');
        return this.micOn;
      }
      if (this.micOn) {
        this.micOn = false;
        this.selfSpeaking = false;
        await this._releaseLocalMic();
        ensureIosPlaybackAudioSession(true);
        setTimeout(() => { if (!this.micOn && !this.destroyed) ensureIosPlaybackAudioSession(true); }, 200);
        this.onMicLevel?.(0);
        this._updateDuckState();
        this._emitVoiceState(true);
        this.onStateChange?.();
        toast('🔇 Mikrofon kapatıldı');
        return false;
      }
      if (!this._canActivateVoip('mic')) return false;
      // Unlock BOTH mic & playback AudioContexts SYNCHRONOUSLY inside click gesture BEFORE await getUserMedia()!
      this._unlockAudioContextsSync(true);
      await this._waitIceReady(1200);
      const callSeq = this._callSessionSeq;
      const hasLiveTrack = Boolean(this.stream?.getAudioTracks?.().some((t) => t.readyState === 'live'));
      let realMicAcquired = Boolean(this.stream && !this._usingSynthStream && hasLiveTrack);
      if (!this.stream || this._usingSynthStream || !hasLiveTrack) {
        this.onStateChange?.();
        try {
          let gumTimedOut = false;
          let gumTimerId = null;
          const micPromise = acquireMicStreamSafe();
          const timeoutPromise = new Promise((_, rej) => {
            gumTimerId = setTimeout(() => {
              gumTimedOut = true;
              rej(new Error('gum-timeout'));
            }, 9000);
          });
          micPromise.then((lateStream) => {
            if (gumTimedOut) {
              lateStream?.getTracks?.().forEach((t) => { try { t.stop(); } catch (_) {} });
            }
          }).catch(() => {});
          let freshStream = null;
          try {
            freshStream = await Promise.race([micPromise, timeoutPromise]);
          } finally {
            if (gumTimerId !== null) clearTimeout(gumTimerId);
          }
          if (this.destroyed || this._callSessionSeq !== callSeq) { freshStream?.getTracks?.().forEach((t) => t.stop()); return false; }
          if (this.stream && this.stream !== freshStream) {
            this.stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} });
          }
          if (this._usingSynthStream) {
            this.synthAudioCtx?.close?.().catch(() => {});
            this.synthAudioCtx = null;
          }
          clearInterval(this.speakTimer);
          this.speakTimer = null;
          try { this._relayProc?.disconnect?.(); this._relaySrc?.disconnect?.(); this._relayMute?.disconnect?.(); } catch (_) {}
          this._relayProc = null;
          this._relaySrc = null;
          this._relayMute = null;
          this.analyser = null;
          this.stream = freshStream;
          this._usingSynthStream = false;
          realMicAcquired = true;
          const liveMicTrk = freshStream?.getAudioTracks?.()[0];
          if (liveMicTrk) {
            liveMicTrk.onended = () => {
              if (this.destroyed || !this.micOn || this.stream !== freshStream) return;
              // OS / Bluetooth headset killed active mic track — release & re-acquire transparently so mic never looks "on" while dead
              setTimeout(async () => {
                if (this.destroyed || !this.micOn || this.stream !== freshStream) return;
                this.micOn = false;
                this.selfSpeaking = false;
                await this._releaseLocalMic();
                if (!this.destroyed) this.toggleMic().catch(() => {});
              }, 350);
            };
          }
          this.watchSpeaking();
        } catch (err) {
          realMicAcquired = false;
        }
      }
      if (this.destroyed || this._callSessionSeq !== callSeq) return false;
      if (!realMicAcquired) {
        this.micOn = false;
        this.selfSpeaking = false;
        if (this.inCall) {
          for (const p of this._orderedPeerTargets()) this.peer(p.id);
          this._ensureRelayLoops();
          this._emitVoiceState(true);
        }
        this.onStateChange?.();
        toast('🎧 Mikrofon izni verilmedi veya cihaz bulunamadı — dinleyici modundasın');
        return false;
      }
      this.stream?.getTracks().forEach((t) => { t.enabled = true; });
      this.inCall = true;
      if (!this.micOn && this.deafened) {
        this.deafened = false;
        this._mutedByDeafen = false;
        if (typeof window !== 'undefined') window.__vortexVoiceDeafened = false;
        if (this.relayPlayCtx && this.relayPlayCtx.state === 'suspended') {
          this.relayPlayCtx.resume().catch(() => {});
        }
        for (const [id, st] of this.peers.entries()) {
          const volPct = this.getPeerVolume(id);
          if (st?._waFallbackGain) {
            st._waFallbackGain.gain.value = volPct === 0 ? 0 : Math.min(2.0, volPct / 100);
          }
          if (st?.audio) {
            const boosted = volPct > 100
              ? Boolean(applyStreamBoost(st.audio, st.audio.srcObject, volPct))
              : (applyStreamBoost(st.audio, st.audio.srcObject, volPct), false);
            st.audio.muted = volPct === 0 || boosted || Boolean(st._waFallbackSrc);
            if (!boosted) st.audio.volume = Math.min(1.0, Math.max(0, volPct / 100));
          }
        }
        this._updateDuckState();
      }
      this.micOn = true;
      this.inCall = true;
      if (!this._callActivatedAt) this._callActivatedAt = Date.now();
      this._emitVoiceState(true);
      try { if (window.isWatchlivoNativeIOS) window.watchlivoNativeAudioSession?.('playAndRecord'); } catch (_) {}
      await this._activateCallAudio();
      this._ensureRelayLoops();
      this.onStateChange?.();
      const selfIdNow = this.getSelfId?.();
      const otherInCall = (this.participants || []).some((p) => p && p.id && p.id !== selfIdNow && p.transport !== 'bot' && (p.inCall || !p.muted || p.cam || p.screen));
      toast(otherInCall
        ? '🎙️ Mikrofon açıldı — sesin odaya iletiliyor'
        : '🎙️ Mikrofon açıldı — karşı tarafın duyması için "Sesliye Katıl"a basması gerekir');
      return true;
    } catch (e) {
      this.onStateChange?.();
      toast('⚠️ Mikrofon açılamadı — izinleri kontrol edin.');
      return false;
    } finally {
      if (this._micOpGen === micGen) this.micPending = false;
    }
  }

  async _activateCallAudio() {
    if (!this._callActivatedAt) this._callActivatedAt = Date.now();
    this._ensureRelayPlayCtx();
    const aTrack = (this.micOn && this.stream?.getAudioTracks?.()[0]) ? this.stream.getAudioTracks()[0] : null;
    const wantADir = aTrack ? 'sendrecv' : 'recvonly';
    const selfIdNow = String(this.getSelfId?.() || '');
    const freshlyNegotiated = new Set();
    for (const p of this._orderedPeerTargets()) {
      const had = this.peers.has(p.id);
      const st = this.peer(p.id);
      if (!had && st && st.pc.signalingState === 'stable' && st.pc.connectionState === 'new') {
        const isInitiator = selfIdNow < String(p.id);
        if (isInitiator) {
          freshlyNegotiated.add(p.id);
          this._negotiate(p.id, st);
        } else {
          freshlyNegotiated.add(p.id);
          const pid = p.id;
          setTimeout(() => {
            if (this.destroyed || this.peers.get(pid) !== st) return;
            if (!this.inCall && !this.micOn && !this.camOn && !this.screenOn) return;
            if (st.pc.signalingState === 'stable' && st.pc.connectionState === 'new' && !st.makingOffer && !st._applyingSignal && !st.pc.currentRemoteDescription) {
              this._negotiate(pid, st);
            }
          }, 700);
        }
      }
    }
    for (const [id, st] of this.peers.entries()) {
      this._applyPeerAudioState(id, st);
      if (freshlyNegotiated.has(id)) continue;
      try {
        const allTrs = (st.pc?.getTransceivers?.() || []).filter((t) => !t.stopped);
        const aTr = (st.audioTransceiver && !st.audioTransceiver.stopped ? st.audioTransceiver : null)
          || allTrs.find((t) => t.mid !== null && (t.receiver?.track?.kind === 'audio' || t.sender?.track?.kind === 'audio'))
          || allTrs.find((t) => t.receiver?.track?.kind === 'audio' || t.sender?.track?.kind === 'audio');
        if (aTr) {
          st.audioTransceiver = aTr;
          st.audioSender = aTr.sender;
          const needTrackAttach = Boolean(aTrack && aTr.sender.track !== aTrack);
          const curDir = aTr.currentDirection;
          const needDirChange = aTr.direction !== wantADir
            || (curDir !== null && (
              curDir === 'inactive'
              || (aTrack && curDir !== 'sendrecv' && curDir !== 'sendonly')
              || (!aTrack && this.inCall && curDir !== 'recvonly' && curDir !== 'sendrecv')
            ));
          if (needTrackAttach) {
            try { await aTr.sender.replaceTrack(aTrack); } catch (_) {}
          }
          if (needDirChange) {
            aTr.direction = wantADir;
            this._negotiate(id, st);
          }
        } else if (aTrack && this.stream) {
          st.audioTransceiver = st.pc.addTransceiver(aTrack, { direction: 'sendrecv', streams: [this.stream] });
          st.audioSender = st.audioTransceiver.sender;
          this._negotiate(id, st);
        }
      } catch (_) {}
    }
    this._ensureRelayLoops();
  }

  async joinCall({ withMic = true, withCam = false } = {}) {
    if (this.getRoom?.()?.voipMode === 'off') {
      toast('Bu odada sesli ve görüntülü sohbet kapalı');
      return false;
    }
    const callSeq = ++this._callSessionSeq;
    // Rooms past the mesh cap hand off to the SFU (see voice-sfu.js) instead of letting P2P
    // mesh degrade. isAvailable() is false (and this is a no-op) whenever the server has no
    // LIVEKIT_* configured, so unconfigured deployments keep the original mesh-only behavior.
    if (!this._useSfu) {
      const activeParts = (this.getRoom?.()?.participants || []).filter((p) => p && (!p.muted || p.cam || p.screen)).length;
      if (activeParts >= SFU_HANDOFF_PARTICIPANT_COUNT) {
        const sfuAvail = await this.sfu.isAvailable();
        if (this.destroyed || this._callSessionSeq !== callSeq) return false;
        if (sfuAvail) {
          this._useSfu = true;
        }
      }
    }
    if (this._useSfu) {
      this._closeAllPeers();
      const connected = await this.sfu.connect({});
      if (this.destroyed || this._callSessionSeq !== callSeq) {
        try { this.sfu?.disconnect?.(); } catch (_) {}
        this._useSfu = false;
        return false;
      }
      if (!connected) this._useSfu = false; // SFU connect failed — fall back to mesh below.
    }
    this._unlockAudioContextsSync(Boolean(withMic));
    await this._waitIceReady(1200);
    if (this.destroyed || this._callSessionSeq !== callSeq) return false;
    const wantMicNow = Boolean(withMic && !this.micOn && this._canActivateVoip('mic'));
    if (wantMicNow) {
      prepareAudioSessionForMic();
    }
    this.inCall = true;
    this._emitVoiceState(true);
    this.onStateChange?.();
    let micActivated = false;
    if (wantMicNow) {
      micActivated = Boolean(await this.toggleMic());
      if (this.destroyed || this._callSessionSeq !== callSeq) return false;
    }
    if (!wantMicNow) {
      ensureIosPlaybackAudioSession(true);
    }
    this._playCallChime(true);
    if (!micActivated && !this._useSfu) {
      await this._activateCallAudio();
      if (this.destroyed || this._callSessionSeq !== callSeq) return false;
    }
    if (withCam && !this.camOn && this._canActivateVoip('cam')) {
      await this.toggleCamera();
      if (this.destroyed || this._callSessionSeq !== callSeq) return false;
    }
    this._emitVoiceState(true);
    this.onStateChange?.();
    toast(this.micOn ? '📞 Ses Kanalına katıldın — mikrofonun açık!' : '🎧 Ses Kanalına dinleyici olarak katıldın');
    return true;
  }

  async leaveCall() {
    this._callSessionSeq += 1;
    this.inCall = false;
    this.micOn = false;
    this.camOn = false;
    this.screenOn = false;
    this.micPending = false;
    this.camPending = false;
    this.screenPending = false;
    this._micOpGen += 1;
    this._camOpGen += 1;
    this._screenOpGen += 1;
    this.deafened = false;
    this._mutedByDeafen = false;
    this.selfSpeaking = false;
    this._lastDuckSig = '';
    if (typeof window !== 'undefined') window.__vortexVoiceDeafened = false;

    clearInterval(this.synthTimer);
    this.synthTimer = null;
    clearInterval(this.screenSynthTimer);
    this.screenSynthTimer = null;
    this._relayLoopActive = false;
    this._relayLoopGen += 1;
    clearTimeout(this.relayPollTimer);
    this.relayPollTimer = null;
    clearInterval(this._p2pStatsTimer);
    this._p2pStatsTimer = null;
    clearInterval(this.camRelayTimer);
    this.camRelayTimer = null;
    this._callActivatedAt = 0;
    this._camActivatedAt = 0;
    this.relayNextPlayAtByPeer.clear();

    try { this.camStream?.getTracks?.().forEach((t) => t.stop()); } catch (_) {}
    this.camStream = null;
    try { this.screenStream?.getTracks?.().forEach((t) => t.stop()); } catch (_) {}
    this.screenStream = null;
    try { this._avatarCamCanvasStream?.getTracks?.().forEach((t) => t.stop()); } catch (_) {}
    this._avatarCamCanvasStream = null;

    await this._releaseLocalMic();

    if (this.relayPlayCtx) {
      const rc = this.relayPlayCtx;
      this.relayPlayCtx = null;
      try { if (rc.state !== 'closed') await rc.close(); } catch (_) {}
    }
    if (this._chimeCtxs?.size) {
      for (const cac of this._chimeCtxs) {
        try { if (cac.state !== 'closed') cac.close().catch(() => {}); } catch (_) {}
      }
      this._chimeCtxs.clear();
    }

    if (this._useSfu) {
      this.sfu.disconnect();
      this._useSfu = false;
    }
    // Close all RTCPeerConnections & detach all WebRTC <audio> elements so mobile OS releases VoiceProcessingIO / MODE_IN_COMMUNICATION.
    this._closeAllPeers();
    this._removeVideoBubble('self');
    this._removeVideoBubble('self-screen');

    if (typeof window !== 'undefined') {
      window.__kinoxVoiceDuckFactor = 1.0;
      window.__kinoxSyncDuckVolume?.();
    }
    this.onMicLevel?.(0);
    this.onDuckChange?.(false);

    ensureIosPlaybackAudioSession(true);
    try { window.__kinoxHost?.restoreAudioAfterCall?.(); } catch (_) {}
    setTimeout(() => {
      if (!this.inCall && !this.micOn && !this.destroyed) {
        ensureIosPlaybackAudioSession(true);
        try { window.__kinoxHost?.restoreAudioAfterCall?.(); } catch (_) {}
      }
    }, 220);

    const isMobileTouch = typeof navigator !== 'undefined' && typeof window !== 'undefined' && navigator.maxTouchPoints > 0 && window.innerWidth <= 960;
    if (!isMobileTouch) {
      this._playCallChime(false);
    }
    this._emitVoiceState(true);
    this.onStateChange?.();
    toast('📴 Ses & Yayın Kanalından ayrıldın');
    return false;
  }

  _ensureP2pStatsMonitor() {
    if (this.destroyed || !this.inCall) {
      if (this._p2pStatsTimer) { clearInterval(this._p2pStatsTimer); this._p2pStatsTimer = null; }
      return;
    }
    if (this._p2pStatsTimer) return;
    const sampleOnce = () => {
      if (this.destroyed || !this.inCall) {
        if (this._p2pStatsTimer) { clearInterval(this._p2pStatsTimer); this._p2pStatsTimer = null; }
        return;
      }
      const nowMs = Date.now();
      for (const st of this.peers.values()) {
        if (!st?.pc || st.pc.connectionState === 'closed' || st._statsBusy) continue;
        const pcOk = st.pc.connectionState === 'connected' || st.pc.iceConnectionState === 'connected' || st.pc.iceConnectionState === 'completed';
        if (!pcOk) {
          st._audioOutFlowing = false;
          st._audioInFlowing = false;
          continue;
        }
        st._statsBusy = true;
        st.pc.getStats().then((stats) => {
          let outB = 0;
          let inB = 0;
          stats.forEach((r) => {
            if (r.type === 'outbound-rtp' && r.kind === 'audio') outB += (r.bytesSent || 0);
            if (r.type === 'inbound-rtp' && r.kind === 'audio') inB += (r.bytesReceived || 0);
          });
          if (typeof st._prevOutAudB === 'number' && outB > st._prevOutAudB + 250) {
            st._lastOutAudAt = nowMs;
            st._audioOutFlowing = true;
          } else if (!st._lastOutAudAt || (nowMs - st._lastOutAudAt) > 5500) {
            st._audioOutFlowing = false;
          }
          if (typeof st._prevInAudB === 'number' && inB > st._prevInAudB + 200) {
            st._lastInAudAt = nowMs;
            st._audioInFlowing = true;
          } else if (!st._lastInAudAt || (nowMs - st._lastInAudAt) > 5500) {
            st._audioInFlowing = false;
          }
          st._prevOutAudB = outB;
          st._prevInAudB = inB;
        }).catch(() => {}).finally(() => { st._statsBusy = false; });
      }
    };
    sampleOnce();
    if (this._p2pStatsTimer) clearInterval(this._p2pStatsTimer);
    this._p2pStatsTimer = setInterval(() => {
      sampleOnce();
    }, 2200);
  }

  _isPeerP2pConnected(peerId, forSend = false) {
    const st = this.peers.get(peerId);
    if (!st?.pc) return false;
    const cs = st.pc.connectionState;
    const ics = st.pc.iceConnectionState;
    const pcOk = cs === 'connected' || ics === 'connected' || ics === 'completed';
    if (!pcOk) return false;
    const aTr = st.audioTransceiver && !st.audioTransceiver.stopped ? st.audioTransceiver : null;
    if (forSend) {
      if (!aTr) return false;
      const dirOk = aTr.currentDirection === 'sendrecv' || aTr.currentDirection === 'sendonly';
      const trk = aTr.sender?.track;
      if (!dirOk || !trk || trk.readyState !== 'live' || !trk.enabled) return false;
      // Require proven outbound audio RTP flow before suppressing Cloudflare DO Audio Relay!
      return Boolean(st._audioOutFlowing);
    }
    const p = (this.participants || []).find((x) => x.id === peerId);
    if (p && (!p.muted || p.speaking)) {
      if (aTr && aTr.currentDirection !== 'sendrecv' && aTr.currentDirection !== 'recvonly') return false;
      const hasAudioOut = Boolean(st._waFallbackSrc || (st.audio?.srcObject && !st.audio.paused && !st.audio.muted));
      if (!hasAudioOut) return false;
      return Boolean(st._audioInFlowing);
    }
    return true;
  }

  _isPeerP2pVideoConnected(peerId) {
    const st = this.peers.get(peerId);
    if (!st?.pc) return false;
    const cs = st.pc.connectionState;
    const ics = st.pc.iceConnectionState;
    const pcOk = cs === 'connected' || ics === 'connected' || ics === 'completed';
    if (!pcOk) return false;
    const p = (this.participants || []).find((x) => x && x.id === peerId);
    if (p && (p.cam || p.screen)) {
      const escPid = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(peerId || '')) : String(peerId || '').replace(/["\\]/g, '\\$&');
      const v = document.querySelector(`#vortex-cam-dock [data-cam-id="${escPid}"] video`);
      if (!v || v.videoWidth <= 0 || v.readyState < 2) return false;
    }
    return true;
  }

  _hasUnconnectedCallPeers(forSend = false) {
    if (this._callActivatedAt && (Date.now() - this._callActivatedAt) < 2000) return false;
    const selfId = this.getSelfId();
    for (const p of (this.participants || [])) {
      if (!p || !p.id || p.id === selfId || p.transport === 'bot') continue;
      const active = Boolean(p.inCall || !p.muted || p.speaking);
      if (active && !this._isPeerP2pConnected(p.id, forSend)) return true;
    }
    return false;
  }

  _hasUnconnectedVisualPeers(forSend = false) {
    const selfId = this.getSelfId();
    const list = this.participants || [];
    if (forSend) {
      if (!this.camOn && !this.screenOn) return false;
      const camGracePassed = !this._camActivatedAt || (Date.now() - this._camActivatedAt > 4500);
      for (const p of list) {
        if (!p || !p.id || p.id === selfId || p.transport === 'bot') continue;
        const st = this.peers.get(p.id);
        const cs = st?.pc?.connectionState;
        const ics = st?.pc?.iceConnectionState;
        const pcOk = cs === 'connected' || ics === 'connected' || ics === 'completed';
        if (!pcOk) {
          const failedNow = cs === 'failed' || ics === 'failed' || ics === 'disconnected';
          if (camGracePassed || failedNow) return true;
        }
      }
      return false;
    }
    for (const p of list) {
      if (!p || !p.id || p.id === selfId || p.transport === 'bot') continue;
      if ((p.cam || p.screen) && !this._isPeerP2pVideoConnected(p.id)) return true;
    }
    return false;
  }

  _ensureCamRelayLoop() {
    if (this.destroyed || (!this.camOn && !this.screenOn)) {
      if (this.camRelayTimer) {
        clearInterval(this.camRelayTimer);
        this.camRelayTimer = null;
      }
      return;
    }
    if (this.camRelayTimer) return;
    this.camRelayTimer = setInterval(() => {
      if (this.destroyed || (!this.camOn && !this.screenOn) || this._camRelayInFlight) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (this._camRelayBackoffUntil && Date.now() < this._camRelayBackoffUntil) return;
      if (!this._hasUnconnectedVisualPeers(true)) return;
      const roomId = this.getRoomId?.();
      const selfId = this.getSelfId?.();
      if (!roomId || !selfId) return;
      const srcSel = this.screenOn
        ? '#vortex-cam-dock [data-cam-id="self-screen"] video'
        : '#vortex-cam-dock [data-cam-id="self"] video';
      const srcVid = document.querySelector(srcSel);
      if (!srcVid || srcVid.videoWidth <= 0 || srcVid.videoHeight <= 0 || srcVid.readyState < 2) return;
      try {
        if (!this._camRelayCanvas) {
          this._camRelayCanvas = document.createElement('canvas');
        }
        const c = this._camRelayCanvas;
        const tw = this.screenOn ? 280 : 224;
        const th = Math.max(80, Math.round(tw * (srcVid.videoHeight / srcVid.videoWidth)));
        if (c.width !== tw || c.height !== th) {
          c.width = tw;
          c.height = th;
        }
        const ctx2d = c.getContext('2d');
        ctx2d.drawImage(srcVid, 0, 0, tw, th);
        const dataUrl = c.toDataURL('image/jpeg', this.screenOn ? 0.50 : 0.56);
        const commaIdx = dataUrl.indexOf(',');
        const b64 = commaIdx > 0 ? dataUrl.slice(commaIdx + 1) : '';
        if (!b64 || b64.length > 44000) return;
        this._camRelayInFlight = true;
        this.relaySeq += 1;
        const clientToken = this._getClientToken(roomId);
        fetch(`/api/rave/voice-relay/${encodeURIComponent(roomId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId: selfId, clientToken, seq: this.relaySeq, mime: 'image/jpeg', b64 }),
        })
          .then((r) => { if (!r.ok) this._camRelayBackoffUntil = Date.now() + 2000; })
          .catch(() => { this._camRelayBackoffUntil = Date.now() + 2000; })
          .finally(() => { this._camRelayInFlight = false; });
      } catch (_) {
        this._camRelayInFlight = false;
      }
    }, 75);
  }

  _getClientToken(roomId) {
    if (!roomId) return '';
    if (typeof window !== 'undefined' && window.__vortexActiveConn?.roomId === roomId && window.__vortexActiveConn?.clientToken) {
      return String(window.__vortexActiveConn.clientToken);
    }
    try { return sessionStorage.getItem(`vortex_ct_${roomId}`) || sessionStorage.getItem(`vortex_ctok_${roomId}`) || ''; } catch (_) { return ''; }
  }

  _ensureRelayPlayCtx() {
    if (this.destroyed || !this.inCall) return null;
    if (this.relayPlayCtx && this.relayPlayCtx.state !== 'closed') {
      if (this.relayPlayCtx.state === 'suspended') this.relayPlayCtx.resume().catch(() => {});
      return this.relayPlayCtx;
    }
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        this.relayPlayCtx = new Ctx();
        if (this.relayPlayCtx.state === 'suspended') this.relayPlayCtx.resume().catch(() => {});
      }
    } catch (_) {}
    return this.relayPlayCtx;
  }

  _ensureRelayLoops() {
    const selfId = this.getSelfId?.();
    const anyRemoteVisual = (this.participants || []).some((p) => p && p.id !== selfId && (p.cam || p.screen));
    if (this.destroyed || (!this.inCall && !anyRemoteVisual)) {
      this._relayLoopActive = false;
      this._relayLoopGen += 1;
      if (this.relayPollTimer) {
        clearTimeout(this.relayPollTimer);
        this.relayPollTimer = null;
      }
      if (this._p2pStatsTimer) {
        clearInterval(this._p2pStatsTimer);
        this._p2pStatsTimer = null;
      }
      return;
    }
    this._ensureP2pStatsMonitor();
    if (this._relayLoopActive) return;
    this._relayLoopActive = true;
    const myGen = ++this._relayLoopGen;
    const stopLoop = () => {
      if (myGen === this._relayLoopGen) {
        this._relayLoopActive = false;
        this.relayPollTimer = null;
      }
    };
    const scheduleNext = (ms) => {
      if (this.destroyed || myGen !== this._relayLoopGen) { stopLoop(); return; }
      const stillVisual = (this.participants || []).some((p) => p && p.id !== this.getSelfId?.() && (p.cam || p.screen));
      if (!this.inCall && !stillVisual) { stopLoop(); return; }
      this.relayPollTimer = setTimeout(tick, ms);
    };
    const tick = () => {
      this.relayPollTimer = null;
      if (this.destroyed || myGen !== this._relayLoopGen) { stopLoop(); return; }
      if (typeof document !== 'undefined' && document.hidden && !this.inCall) {
        scheduleNext(1500);
        return;
      }
      if (this._relayPollBackoffUntil && Date.now() < this._relayPollBackoffUntil) {
        scheduleNext(1200);
        return;
      }
      const needAudio = Boolean(this.inCall && !this.deafened && this._hasUnconnectedCallPeers());
      const needVisual = Boolean(this._hasUnconnectedVisualPeers(false));
      if (!needAudio && !needVisual) {
        scheduleNext(1200);
        return;
      }
      const nextDelay = needAudio ? 600 : 1050;
      const roomId = this.getRoomId?.();
      const curSelfId = this.getSelfId?.();
      if (!roomId || !curSelfId || this._relayFetching) {
        scheduleNext(nextDelay);
        return;
      }
      this._relayFetching = true;
      const ctok = this._getClientToken(roomId);
      fetch(`/api/rave/voice-relay/${encodeURIComponent(roomId)}?clientId=${encodeURIComponent(curSelfId)}&sinceTs=${this.relaySinceTs || 0}${ctok ? `&clientToken=${encodeURIComponent(ctok)}` : ''}`, { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) {
            this._relayPollBackoffUntil = Date.now() + 3000;
            return null;
          }
          return r.json();
        })
        .then(async (res) => {
          if (!res?.ok || !Array.isArray(res.packets)) return;
          if (!this.relaySinceTs && res.serverTime) {
            this.relaySinceTs = Math.max(0, Number(res.serverTime) - 1.2);
          }
          for (const pkt of res.packets) {
            const pts = Number(pkt.ts || 0);
            if (pts > this.relaySinceTs) this.relaySinceTs = pts;
            if (!pkt.id || this.relaySeenIds.has(pkt.id)) continue;
            this.relaySeenIds.add(pkt.id);
            if (this.relaySeenIds.size > 120) {
              const first = this.relaySeenIds.values().next().value;
              this.relaySeenIds.delete(first);
            }
            if (!pkt.fromId || pkt.fromId === curSelfId) continue;
            const isCam = pkt.kind === 'cam' || String(pkt.mime || '').startsWith('image/');
            if (isCam) {
              if (!this._isPeerP2pVideoConnected(pkt.fromId)) {
                this._renderRelayCamFrame(pkt.fromId, pkt.mime, pkt.b64);
              }
            } else if (this.inCall && !this.deafened && !this._isPeerP2pConnected(pkt.fromId)) {
              await this._playRelayPacket(pkt);
            }
          }
        })
        .catch(() => { this._relayPollBackoffUntil = Date.now() + 3000; })
        .finally(() => {
          this._relayFetching = false;
          scheduleNext(nextDelay);
        });
    };
    scheduleNext(450);
  }

  async _playRelayPacket(pkt) {
    if (this.deafened || !pkt?.b64) return;
    const volPct = this.getPeerVolume(pkt.fromId);
    if (volPct <= 0) return;
    const ctx = this._ensureRelayPlayCtx();
    if (!ctx) return;
    try {
      const bin = atob(pkt.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const audioBuf = await ctx.decodeAudioData(bytes.buffer.slice(0));
      if (this.destroyed || !this.inCall || this.deafened || ctx.state === 'closed') return;
      if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
        try { await ctx.resume(); } catch (_) {}
      }
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      gain.gain.value = Math.min(2.0, Math.max(0, volPct / 100));
      src.buffer = audioBuf;
      src.connect(gain);
      gain.connect(ctx.destination);
      const peerKey = String(pkt.fromId || 'peer');
      const prevNext = this.relayNextPlayAtByPeer.get(peerKey) || 0;
      const clampedPrev = prevNext > ctx.currentTime + 1.5 ? ctx.currentTime + 0.06 : prevNext;
      const startAt = Math.max(ctx.currentTime + 0.04, clampedPrev);
      this.relayNextPlayAtByPeer.set(peerKey, startAt + audioBuf.duration);
      src.onended = () => { try { src.disconnect(); gain.disconnect(); } catch (_) {} };
      src.start(startAt);
    } catch (_) {}
  }

  watchSpeaking() {
    try {
      try { this._relayProc?.disconnect?.(); this._relaySrc?.disconnect?.(); this._relayMute?.disconnect?.(); } catch (_) {}
      if (this.audioCtx && this.audioCtx !== this._preMicCtx) {
        this.audioCtx.close?.().catch(() => {});
      }
      if (this._preMicCtx && this._preMicCtx.state !== 'closed') {
        this.audioCtx = this._preMicCtx;
        this._preMicCtx = null;
      } else {
        this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (this.audioCtx.state === 'suspended' || this.audioCtx.state === 'interrupted') {
        this.audioCtx.resume().catch(() => {});
      }
      const src = this.audioCtx.createMediaStreamSource(this.stream);
      const an = this.audioCtx.createAnalyser();
      an.fftSize = 256;
      src.connect(an);
      this.analyser = an;

      const srcRate = this.audioCtx.sampleRate || 48000;
      const relayProc = this.audioCtx.createScriptProcessor(4096, 1, 1);
      const relayMute = this.audioCtx.createGain();
      relayMute.gain.value = 0;
      this._relayProc = relayProc;
      this._relaySrc = src;
      this._relayMute = relayMute;
      let relayChunks = [];
      let relayFrames = 0;
      let relayMaxRms = 0;
      let relayTailCount = 0;
      const targetFrames = Math.round(srcRate * 0.52);
      relayProc.onaudioprocess = (ev) => {
        if (!this.micOn || !this.inCall || this.destroyed) {
          relayChunks = [];
          relayFrames = 0;
          return;
        }
        if (!this._hasUnconnectedCallPeers(true) || this._audioRelayInFlight || (this._audioRelayBackoffUntil && Date.now() < this._audioRelayBackoffUntil)) {
          relayChunks = [];
          relayFrames = 0;
          return;
        }
        const ch = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(ch.length);
        let sq = 0;
        for (let i = 0; i < ch.length; i += 1) {
          copy[i] = ch[i];
          sq += ch[i] * ch[i];
        }
        const rms = Math.sqrt(sq / Math.max(1, ch.length));
        if (rms > relayMaxRms) relayMaxRms = rms;
        relayChunks.push(copy);
        relayFrames += copy.length;
        if (relayFrames >= targetFrames) {
          const hasSpeech = relayMaxRms > 0.0006;
          if (hasSpeech) relayTailCount = 2;
          if (hasSpeech || relayTailCount > 0) {
            if (!hasSpeech) relayTailCount -= 1;
            const merged = new Float32Array(relayFrames);
            let off = 0;
            for (const c of relayChunks) { merged.set(c, off); off += c.length; }
            // Gentle auto-gain for quiet laptop/phone mics (capped at 2.5x with soft clip)
            if (relayMaxRms > 0.0004 && relayMaxRms < 0.06) {
              const boost = Math.min(2.5, 0.08 / relayMaxRms);
              for (let i = 0; i < merged.length; i += 1) {
                merged[i] = Math.max(-0.98, Math.min(0.98, merged[i] * boost));
              }
            }
            const down = downsampleFloat32(merged, srcRate, 8000);
            const wav = encodeWavBytes(down, 8000);
            const b64 = uint8ToBase64(wav);
            const roomId = this.getRoomId?.();
            const selfId = this.getSelfId?.();
            if (roomId && selfId && b64.length < 70000) {
              this._audioRelayInFlight = true;
              this.relaySeq += 1;
              const clientToken = this._getClientToken(roomId);
              fetch(`/api/rave/voice-relay/${encodeURIComponent(roomId)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ clientId: selfId, clientToken, seq: this.relaySeq, mime: 'audio/wav', b64 }),
              })
                .then((r) => { if (!r.ok) this._audioRelayBackoffUntil = Date.now() + 3000; })
                .catch(() => { this._audioRelayBackoffUntil = Date.now() + 3000; })
                .finally(() => { this._audioRelayInFlight = false; });
            }
          }
          relayChunks = [];
          relayFrames = 0;
          relayMaxRms = 0;
        }
      };
      src.connect(relayProc);
      relayProc.connect(relayMute);
      relayMute.connect(this.audioCtx.destination);

      const buf = new Uint8Array(an.frequencyBinCount);
      let speaking = false;
      let lastSpeechHighAt = 0;
      let lastSentNorm = -1;
      let lastBubbleScale = '';
      clearInterval(this.speakTimer);
      this.speakTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) {
          if (speaking) {
            speaking = false;
            this.selfSpeaking = false;
            this._updateDuckState();
            this._emitVoiceState(false);
          }
          return;
        }
        if (!this.micOn) {
          if (lastSentNorm !== 0) { lastSentNorm = 0; this.onMicLevel?.(0); }
          if (speaking) { speaking = false; this.selfSpeaking = false; this._updateDuckState(); }
          return;
        }
        if (this.audioCtx?.state === 'suspended' && !(typeof document !== 'undefined' && document.hidden)) this.audioCtx.resume().catch(() => {});
        an.getByteFrequencyData(buf);
        let sum = 0;
        let rmsSum = 0;
        const len = buf.length || 1;
        for (let i = 0; i < buf.length; i += 1) {
          const val = buf[i];
          sum += val;
          const nv = val / 255;
          rmsSum += nv * nv;
        }
        const avg = sum / len;
        const normQ = Math.round(Math.min(1, avg / 55) * 20) / 20;
        if (normQ !== lastSentNorm) {
          lastSentNorm = normQ;
          this.onMicLevel?.(normQ);
        }
        const nowMs = Date.now();
        if (avg > 14) lastSpeechHighAt = nowMs;
        // v314: 480ms speech hold prevents 160ms on/off chatter & ducking/UI re-render storms.
        const now = avg > 14 || (speaking && (nowMs - lastSpeechHighAt) < 480);
        this._rmsVol = Math.max(Math.sqrt(rmsSum / len), (this._rmsVol || 0) * 0.78);
        const selfBubble = document.querySelector('#vortex-cam-dock [data-cam-id="self"]');
        if (selfBubble) {
          if (selfBubble.classList.contains('is-speaking') !== now) selfBubble.classList.toggle('is-speaking', now);
          const nextScale = now ? (1 + Math.min(0.14, this._rmsVol * 0.42)).toFixed(2) : '1';
          if (nextScale !== lastBubbleScale) {
            lastBubbleScale = nextScale;
            selfBubble.style.setProperty('--voice-scale', nextScale);
          }
        }
        if (now !== speaking) {
          speaking = now;
          this.selfSpeaking = now;
          this._updateDuckState();
          this._emitVoiceState(false);
        }
      }, 180);
    } catch (e) { /* analyser optional */ }
  }

  destroy() {
    this.destroyed = true;
    this._callSessionSeq += 1;
    try { this.sfu?.disconnect?.(); } catch (_) {}
    this._useSfu = false;
    this.inCall = false;
    this.micOn = false;
    this.camOn = false;
    this.screenOn = false;
    this.deafened = false;
    this._mutedByDeafen = false;
    if (typeof window !== 'undefined') window.__vortexVoiceDeafened = false;
    this.selfSpeaking = false;
    this.onDuckChange?.(false);
    clearInterval(this.speakTimer);
    this.speakTimer = null;
    clearInterval(this.synthTimer);
    clearInterval(this.screenSynthTimer);
    this._relayLoopActive = false;
    this._relayLoopGen += 1;
    clearTimeout(this.relayPollTimer);
    this.relayPollTimer = null;
    clearInterval(this._p2pStatsTimer);
    this._p2pStatsTimer = null;
    clearInterval(this.camRelayTimer);
    this.camRelayTimer = null;
    this._camRelayCanvas = null;
    window.removeEventListener('pointerdown', this._unlockBound);
    window.removeEventListener('touchstart', this._unlockBound);
    window.removeEventListener('click', this._unlockBound);
    window.removeEventListener('keydown', this._unlockBound);
    if (this._onResizeBound) {
      window.removeEventListener('resize', this._onResizeBound);
      this._onResizeBound = null;
      this._resizeObserverBound = false;
    }
    for (const id of Array.from(this.peers.keys())) {
      this._destroyPeer(id);
    }
    this._earlyIceMap?.clear();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.camStream?.getTracks().forEach((t) => t.stop());
    this.screenStream?.getTracks().forEach((t) => t.stop());
    this._avatarCamCanvasStream?.getTracks?.().forEach((t) => t.stop());
    this.stream = null;
    this.camStream = null;
    this.screenStream = null;
    this._avatarCamCanvasStream = null;
    this.analyser = null;
    document.getElementById('vortex-cam-dock')?.remove();
    document.getElementById('vortex-audio-host')?.remove();
    try { this._relayProc?.disconnect?.(); this._relaySrc?.disconnect?.(); this._relayMute?.disconnect?.(); } catch (_) {}
    this._relayProc = null;
    this._relaySrc = null;
    this._relayMute = null;
    if (this._chimeCtxs?.size) {
      for (const cac of this._chimeCtxs) {
        try { if (cac.state !== 'closed') cac.close().catch(() => {}); } catch (_) {}
      }
      this._chimeCtxs.clear();
    }
    this.audioCtx?.close?.().catch(() => {});
    this._preMicCtx?.close?.().catch(() => {});
    this._preMicCtx = null;
    this.relayPlayCtx?.close?.().catch(() => {});
    this.synthAudioCtx?.close?.().catch(() => {});
    this._syncStoreVoice();
    if (typeof window !== 'undefined') { window.__kinoxVoiceDuckFactor = 1.0; window.__kinoxSyncDuckVolume?.(); }
  }
}
