// Watchlivo Adaptive Star Cluster Canvas Engine (Zero-dependency, Phone/Tablet/Desktop/TV tuned)
(function initWatchlivoStarfield() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const canvas = document.getElementById('wl-starfield-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  if (!ctx) return;

  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const BG_COLOR = '#04050f';
  const BASE_OPACITY = 0.65;
  const PAD = 24;

  function detectProfile() {
    const ua = navigator.userAgent || '';
    const w = window.innerWidth || 1280;
    const isSmartTv = /Tizen|Web0S|WebOS|SMART-TV|SmartTV|AppleTV|Android TV|BRAVIA|AFT[A-Z0-9]|CrKey|PlayStation|Xbox/i.test(ua);
    const isCoarse = Boolean(window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0);
    const isPhone = w <= 600 || (isCoarse && w <= 760);
    const isTablet = !isPhone && (w <= 1080 || isCoarse);
    const lowHw = (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4)
      || (navigator.deviceMemory && navigator.deviceMemory <= 3);

    if (isSmartTv) {
      return { count: 115, fps: 30, dprMax: 1, parallax: false };
    }
    if (isPhone) {
      return { count: lowHw ? 44 : 58, fps: 24, dprMax: 1, parallax: false, deferMs: 650 };
    }
    if (isTablet) {
      return { count: lowHw ? 80 : 120, fps: 36, dprMax: 1.25, parallax: false, deferMs: 250 };
    }
    return { count: lowHw ? 140 : 210, fps: 60, dprMax: 2, parallax: !reducedMotion, deferMs: 0 };
  }

  let profile = detectProfile();
  let width = 0;
  let height = 0;
  let dpr = 1;
  let stars = [];
  let rafId = null;
  let lastFrameAt = 0;
  let paused = false;

  let mouseX = 0.5;
  let mouseY = 0.5;
  let parX = 0;
  let parY = 0;

  function seedStars() {
    const count = profile.count;
    stars = new Array(count);
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const spd = (0.04 + Math.random() * 0.12);
      stars[i] = {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.5 + Math.random() * 1.5,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd,
        baseA: 0.3 + Math.random() * 0.7,
        phase: Math.random() * Math.PI * 2,
        twinkleSpd: 0.008 + Math.random() * 0.022,
        blue: Math.random() < 0.28,
      };
    }
  }

  function resize() {
    profile = detectProfile();
    dpr = Math.min(window.devicePixelRatio || 1, profile.dprMax);
    width = (window.innerWidth || 1280) + PAD * 2;
    height = (window.innerHeight || 800) + PAD * 2;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!stars.length || Math.abs(stars.length - profile.count) > 25) {
      seedStars();
    }
    renderFrame(0, false);
  }

  function renderFrame(dtScale, advance) {
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, width, height);

    if (profile.parallax && advance) {
      const tx = (mouseX - 0.5) * -22;
      const ty = (mouseY - 0.5) * -22;
      parX += (tx - parX) * 0.05;
      parY += (ty - parY) * 0.05;
      canvas.style.transform = `translate3d(${parX.toFixed(1)}px, ${parY.toFixed(1)}px, 0)`;
    }

    for (let i = 0; i < stars.length; i += 1) {
      const s = stars[i];
      if (advance) {
        s.x += s.vx * dtScale;
        s.y += s.vy * dtScale;
        if (s.x < -2) s.x = width + 2;
        else if (s.x > width + 2) s.x = -2;
        if (s.y < -2) s.y = height + 2;
        else if (s.y > height + 2) s.y = -2;
        s.phase += s.twinkleSpd * dtScale;
      }
      const tw = 0.62 + 0.38 * Math.sin(s.phase);
      const alpha = Math.min(1, s.baseA * tw * BASE_OPACITY);
      ctx.fillStyle = s.blue ? `rgba(147,197,253,${alpha.toFixed(3)})` : `rgba(255,255,255,${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  let inRoomLowPower = false;

  function loop(ts) {
    if (paused || reducedMotion) {
      rafId = null;
      return;
    }
    const targetFps = inRoomLowPower ? Math.min(profile.fps, 12) : profile.fps;
    const minInterval = 1000 / targetFps;
    if (!lastFrameAt || ts - lastFrameAt >= minInterval) {
      const dt = lastFrameAt ? Math.min(48, ts - lastFrameAt) : 16.67;
      lastFrameAt = ts;
      renderFrame(dt / 16.67, true);
    }
    rafId = requestAnimationFrame(loop);
  }

  function syncPauseState() {
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement || document.body?.classList?.contains('vortex-fs'));
    const inRoom = Boolean(document.body?.classList?.contains('in-room') && !document.body?.classList?.contains('mesh-minimized'));
    let videoPlaying = false;
    if (inRoom) {
      const vid = document.querySelector('#mesh-root video:not(.wl-ios-pip-standby):not(.music-bg-mv)');
      videoPlaying = Boolean(vid && !vid.paused && !vid.ended && vid.readyState >= 2);
    }
    // Pause & hide background starfield canvas while room video is actively playing or fullscreen so GPU stays on hardware video overlay plane.
    inRoomLowPower = Boolean(inRoom);
    const shouldHideCanvas = Boolean(isFs || videoPlaying);
    const nextDisp = shouldHideCanvas ? 'none' : '';
    if (canvas.style.display !== nextDisp) canvas.style.display = nextDisp;
    const shouldPause = Boolean(document.hidden || shouldHideCanvas || reducedMotion);
    if (shouldPause === paused) return;
    paused = shouldPause;
    if (paused && rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    } else if (!paused && !rafId) {
      lastFrameAt = 0;
      rafId = requestAnimationFrame(loop);
    }
  }

  window.addEventListener('mousemove', (e) => {
    if (!profile.parallax) return;
    mouseX = e.clientX / (window.innerWidth || 1);
    mouseY = e.clientY / (window.innerHeight || 1);
  }, { passive: true });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 180);
  }, { passive: true });

  document.addEventListener('visibilitychange', syncPauseState);
  document.addEventListener('fullscreenchange', syncPauseState);
  document.addEventListener('webkitfullscreenchange', syncPauseState);
  document.addEventListener('play', syncPauseState, true);
  document.addEventListener('pause', syncPauseState, true);
  document.addEventListener('ended', syncPauseState, true);
  if (typeof MutationObserver !== 'undefined') {
    const appEl = document.getElementById('app') || document.body;
    const obs = new MutationObserver(() => syncPauseState());
    obs.observe(appEl, { childList: true, subtree: false, attributes: true, attributeFilter: ['class'] });
  }

  const startEngine = () => {
    resize();
    if (!reducedMotion) {
      syncPauseState();
      if (!paused) rafId = requestAnimationFrame(loop);
    }
  };
  // On phones, defer starfield boot so room UI & video always load first with zero CPU contention
  if (profile.deferMs > 0) {
    setTimeout(startEngine, profile.deferMs);
  } else {
    startEngine();
  }
})();
