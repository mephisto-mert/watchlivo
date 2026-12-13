// Vimeo Player SDK adapter. SDK methods are async, so time is cached from timeupdate and extrapolated.
let sdkPromise = null;
function loadSdk() {
  if (window.Vimeo && window.Vimeo.Player) return Promise.resolve();
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://player.vimeo.com/api/player.js';
    s.onload = () => resolve();
    s.onerror = () => { sdkPromise = null; reject(new Error('Vimeo SDK yüklenemedi')); };
    document.head.append(s);
    setTimeout(() => { if (!(window.Vimeo && window.Vimeo.Player)) { sdkPromise = null; reject(new Error('Vimeo SDK zaman aşımı')); } }, 12000);
  });
  return sdkPromise;
}

export class VimeoAdapter {
  constructor(container, events) {
    this.container = container;
    this.events = events;
    this.player = null;
    this.t = 0; this.tAt = 0; this.paused = true; this.buffering = false; this.rate = 1; this.duration = 0; this.buffered = 0; this.muted = false;
    this.caps = { seek: true, rate: true, overlayClicks: true };
  }

  async load(media, startAt = 0, autoplay = true) {
    this._destroyed = false;
    this.buffering = false;
    this.loadedAtMs = Date.now();
    this.wantPlaying = Boolean(autoplay);
    this.initialSeekPending = Number(startAt) > 0.5 ? Number(startAt) : 0;
    await loadSdk();
    if (this._destroyed) return;
    const mount = document.createElement('div');
    this.container.replaceChildren(mount);
    const id = media.videoId || (String(media.url).match(/vimeo\.com\/(?:video\/)?(\d+)/) || [])[1];
    this.player = new window.Vimeo.Player(mount, { id: Number(id) || undefined, url: media.url || undefined, autoplay: false, controls: false, playsinline: true, responsive: false, width: 640 });
    const styleFrame = () => {
      const iframe = mount.querySelector('iframe');
      if (iframe) Object.assign(iframe.style, { width: '100%', height: '100%' });
    };
    styleFrame();
    const p = this.player;
    this._pListeners = [];
    const onP = (ev, fn) => {
      p.on(ev, fn);
      this._pListeners.push([ev, fn]);
    };
    onP('timeupdate', (d) => { if (this._destroyed || this.player !== p) return; this.t = d.seconds; this.tAt = performance.now(); this.duration = d.duration; });
    onP('progress', (d) => { if (this._destroyed || this.player !== p) return; this.buffered = d.seconds; });
    onP('play', () => {
      if (this._destroyed || this.player !== p) return;
      this.paused = false;
      this.buffering = false;
      this.tAt = performance.now();
      if (this.initialSeekPending > 0.5 && Math.abs((this.t || 0) - this.initialSeekPending) > 2) {
        const target = this.initialSeekPending;
        this.initialSeekPending = 0;
        p.setCurrentTime(target).catch(() => {});
      } else {
        this.initialSeekPending = 0;
      }
      this.events.onPlay?.();
    });
    onP('pause', () => {
      if (this._destroyed || this.player !== p) return;
      this.t = this.getTime();
      this.tAt = performance.now();
      this.paused = true;
      this.buffering = false;
      this.events.onPause?.();
    });
    onP('bufferstart', () => {
      if (this._destroyed || this.player !== p) return;
      this.t = this.getTime();
      this.tAt = performance.now();
      this.buffering = true;
      this.events.onBuffering?.(true);
    });
    onP('bufferend', () => {
      if (this._destroyed || this.player !== p) return;
      this.tAt = performance.now();
      this.buffering = false;
      this.events.onBuffering?.(false);
    });
    onP('ended', () => { if (this._destroyed || this.player !== p) return; this.wantPlaying = false; this.buffering = false; this.events.onEnded?.(); });
    onP('playbackratechange', (d) => {
      if (this._destroyed || this.player !== p) return;
      this.t = this.getTime();
      this.tAt = performance.now();
      this.rate = d.playbackRate;
    });
    onP('error', (e) => { if (this._destroyed || this.player !== p) return; this.events.onError?.(`Vimeo: ${e?.message || 'oynatma hatası'}`); });
    try {
      await p.ready();
      if (this._destroyed || this.player !== p) return;
      styleFrame();
      this.duration = await p.getDuration().catch(() => 0);
      if (this._destroyed || this.player !== p) return;
      if (startAt > 0.5) {
        await p.setCurrentTime(startAt).catch(() => {});
        if (this._destroyed || this.player !== p) return;
        this.initialSeekPending = 0;
      }
      this.t = startAt; this.tAt = performance.now();
      this.events.onReady?.();
      if (autoplay && this.wantPlaying) {
        this.play();
      }
    } catch (e) {
      if (!this._destroyed && this.player === p) this.events.onError?.('Vimeo videosu açılamadı (gizli veya gömmeye kapalı olabilir)');
    }
  }

  play() {
    this.wantPlaying = true;
    const p = this.player;
    p?.play().catch((err) => {
      if (this._destroyed || this.player !== p) return;
      const isAutoBlock = !err || err.name === 'NotAllowedError' || /notallowed|interact|autoplay/i.test(String(err.message || err.name || ''));
      if (isAutoBlock) {
        this.muted = true;
        this.events.onAutoplayBlocked?.();
        p?.setMuted(true).then(() => {
          if (this._destroyed || this.player !== p) return;
          return p?.play();
        }).catch(() => {});
      }
    });
  }
  pause() { this.wantPlaying = false; this.player?.pause().catch(() => {}); }
  seek(t) { this.initialSeekPending = 0; this.t = Math.max(0, t); this.tAt = performance.now(); this.player?.setCurrentTime(this.t).catch(() => {}); }
  getTime() { return (this.paused || this.buffering) ? this.t : this.t + ((performance.now() - this.tAt) / 1000) * this.rate; }
  getDuration() { return this.duration || 0; }
  getBuffered() { return this.buffered || 0; }
  isPaused() { return this.paused; }
  isBuffering() { return Boolean(this.buffering); }
  setRate(r) {
    if (Math.abs(this.rate - r) > 0.001) {
      this.t = this.getTime();
      this.tAt = performance.now();
      this.rate = r;
      this.player?.setPlaybackRate(r).catch(() => {});
    }
  }
  getRate() { return this.rate; }
  setVolume(v) { this.player?.setVolume(Math.min(1, Math.max(0, v / 100))).catch(() => {}); }
  setMuted(m) {
    this.muted = Boolean(m);
    this.player?.setMuted(this.muted).catch(() => {});
    if (!this.muted) this.events.onUnmuted?.();
  }
  isMuted() { return this.muted; }
  destroy() {
    this._destroyed = true;
    if (Array.isArray(this._pListeners) && this.player?.off) {
      for (const [ev, fn] of this._pListeners) {
        try { this.player.off(ev, fn); } catch (_) {}
      }
    }
    this._pListeners = [];
    try { this.player?.destroy(); } catch (e) { /* ignore */ }
    this.player = null;
    this.container.replaceChildren();
  }
}
