// Player overlay (Rave VideoPlayerControlsFC + MeshVideoPlayer pre-message/error states).
import { h, icons, fmtTime, fill, popup, toast } from '../ui.js?v=20261225_v410';
import { api, qs as buildQs } from '../api.js?v=20261225_v410';
import { state, isLeader, isHostOnly, canSelectVideo, setView, setUiPref, saveWatchProgress, isRoomMediaPlaying, pushCloudUserPrefs } from '../store.js?v=20261225_v410';
import { resumeSharedAudioContext, ensureIosPlaybackAudioSession, setElementNightMode, getElementAnalyser } from '../players/audio-gain.js?v=20261225_v410';
import { isLowBandwidthMode, setLowBandwidthMode } from '../players/abr.js?v=20261225_v410';
import { getProvider } from '../providers.js?v=20261225_v410';
import { expectedPosition } from '../sync.js?v=20261225_v410';
import { thumbFor } from './lobby.js?v=20261225_v410';
import { renderSeriesPicker, launchProviderWindow } from '../accounts.js?v=20261225_v410';
import { resolveCatalogItem } from './selection-kinds.js?v=20261225_v410';
import { getSubPrefs, setSubPrefs, normalizeClientSubLang } from '../players/subtitles.js?v=20261225_v410';
import { avatar } from '../profile.js?v=20261225_v410';
import { unlockSfxAudio } from './chat.js?v=20261225_v410';

import { VIDEO_FILTERS, toProxiedPoster, formatOpenInProvider } from './controls-helpers.js?v=20261225_v410';

const SN_ICONS = {
  fit: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M7 9h3M7 9v3M17 15h-3M17 15v-3"/></svg>',
};

export function buildControls(frame, ctx) {
  const { actions, host } = ctx;
  // v359: Automatic background & smart audio defaults (zero clutter in UI).
  try {
    if (!localStorage.getItem('vortex_bg_audio')) localStorage.setItem('vortex_bg_audio', 'on');
    const vdPref = String(localStorage.getItem('vortex_voice_duck') || '').toLowerCase();
    if (!['off', '0', 'false'].includes(vdPref) && typeof host.setAutoDuckEnabled === 'function') {
      host.setAutoDuckEnabled(true);
    }
  } catch (_) {}
  const ico = (n) => h('span', { html: icons[n], style: { display: 'contents' } });
  const empty = h('div', { class: 'stage-empty hidden' },
    h('h2', {}, 'Henüz bir şey oynatılmıyor'),
    h('p', {}, 'Video Ara ile bir sağlayıcı seç. Seçtiğin video odadaki herkes için aynı anda başlar.'),
    h('button', { class: 'btn primary', onclick: () => { setView('left', 'Search'); ctx.layout.update(); } }, ico('searchVideo'), 'Video Ara'));
  const loading = h('div', { class: 'stage-empty hidden', style: { background: 'rgba(0,0,0,.35)', pointerEvents: 'none' } }, h('div', { class: 'spinner' }));
  const errorBox = h('div', { class: 'stage-error hidden' });
  const dualCue = h('div', { class: 'rave-subtitle-dual hidden', id: 'rave-sub-dual' });
  const subCue = h('div', { class: 'rave-subtitle-cue', id: 'rave-sub-primary' });
  const subOverlay = h('div', { class: 'rave-subtitle-overlay hidden', id: 'rave-sub-overlay' }, dualCue, subCue);

  function applySubPrefsStyle() {
    const p = getSubPrefs();
    const colorMap = {
      white: '#ffffff',
      yellow: '#ffe600',
      cyan: '#00f0ff',
      green: '#4ade80',
      pink: '#f472b6',
    };
    const fontMap = {
      'sans-serif': 'Inter, system-ui, -apple-system, sans-serif',
      serif: 'Georgia, Cambria, serif',
      monospace: 'ui-monospace, Consolas, monospace',
      cursive: '"Comic Sans MS", cursive, sans-serif',
    };
    const fs = frame.classList.contains('fullscreen') || Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    const isMob = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 960px)').matches;
    const fw = frame.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 960);
    const nonFsPx = Math.max(10, Math.min(34, Math.round(fw * (isMob ? 0.032 : 0.024))));
    subCue.style.color = colorMap[p.color] || '#ffffff';
    subCue.style.fontFamily = fontMap[p.font] || fontMap['sans-serif'];
    subCue.style.fontSize = fs
      ? `calc(clamp(16px, 2.2vmin, 48px) * ${Number(p.size || 1)})`
      : `calc(${nonFsPx}px * ${Number(p.size || 1)})`;
    subCue.style.padding = (isMob && !fs) ? '.15em .48em' : '.24em .68em';
    subCue.style.background = `rgba(8, 8, 14, ${Number(p.bgOpacity ?? 0.65)})`;
    const edge = p.edgeStyle || (p.shadow === false ? 'none' : 'drop');
    if (edge === 'outline') {
      subCue.style.textShadow = '-1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000, 0 2px 6px rgba(0,0,0,.9)';
    } else if (edge === 'none') {
      subCue.style.textShadow = 'none';
    } else {
      subCue.style.textShadow = '0 2px 6px rgba(0,0,0,.95), 0 0 2px #000';
    }
    const lift = Number(p.bottomOffset || 0);
    subOverlay.style.transform = lift > 0 ? `translate(-50%, -${lift}px)` : '';
  }
  applySubPrefsStyle();

  let destroyed = false;
  let refreshSourcesSeq = 0;
  let uiTimer = null;
  let lastUiRevealAt = 0;
  let lastMouseX = -1;
  let lastMouseY = -1;
  let lastLayoutShiftAt = 0;
  let lastRevealedMediaKey = '';
  let lastAutoQualityOverlayAt = 0;
  let lastPlayToggleAt = 0;
  let lastFsToggleAt = 0;
  let iosFsFallbackTimer = null;
  let lastAnyTouchAt = 0;
  let localPauseSince = 0;
  const onGlobalTouchStamp = (ev) => {
    lastAnyTouchAt = Date.now();
    if (ev?.type === 'touchstart') resumeSharedAudioContext();
    if (ev?.type === 'touchend') unlockSfxAudio();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('touchstart', onGlobalTouchStamp, { capture: true, passive: true });
    window.addEventListener('touchend', onGlobalTouchStamp, { capture: true, passive: true });
  }
  const hideControlsNow = () => {
    clearTimeout(uiTimer);
    controls.classList.remove('ui-active');
    frame.classList.add('idle-cursor');
  };
  const revealControls = (ms) => {
    const isTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
    const durationMs = ms || (isTouch ? 4500 : 3000);
    const wasVisible = (controls.classList.contains('ui-active') || controls.classList.contains('show')) && !frame.classList.contains('idle-cursor');
    if (!wasVisible) {
      lastUiRevealAt = Date.now();
    }
    frame.classList.remove('idle-cursor');
    controls.classList.add('ui-active');
    if (!wasVisible) {
      try { tick(); } catch (_) {}
    }
    clearTimeout(uiTimer);
    uiTimer = setTimeout(() => {
      const v = host.adapter?.video;
      const activelyPlaying = Boolean(
        host.adapter
        && !host.loading
        && !host.autoplayBlocked
        && !host.adapter.isPaused?.()
        && (!v || (!v.paused && !v.ended && v.readyState >= 2))
      );
      if (!activelyPlaying || !menu.classList.contains('hidden') || frame.classList.contains('scrubbing')) return;
      controls.classList.remove('ui-active');
      frame.classList.add('idle-cursor');
    }, durationMs);
  };
  const syncUnlockAudioOnly = () => {
    resumeSharedAudioContext();
    unlockSfxAudio();
    host.userUnlocked = true;
    host.autoplayBlocked = false;
    host.unlockAudio();
    unmute.classList.add('hidden');
  };
  const doUnlockAudio = (e) => {
    if (e) { e.stopPropagation(); }
    syncUnlockAudioOnly();
    revealControls();
    update();
  };
  const tapProps = (fn, opts = {}) => {
    let lastFire = 0;
    let lastTouchAt = 0;
    let startX = 0;
    let startY = 0;
    const run = (e) => {
      if (e) e.stopPropagation();
      const now = Date.now();
      if (now - lastFire < 320) return;
      lastFire = now;
      if (!opts.noAutoReveal) revealControls(3600);
      fn(e);
    };
    return {
      onpointerdown: (e) => {
        e.stopPropagation();
        if (e.pointerType === 'touch' || e.pointerType === 'pen') lastAnyTouchAt = Date.now();
        resumeSharedAudioContext();
        startX = e.clientX || 0;
        startY = e.clientY || 0;
        if (!opts.noAutoReveal) revealControls(3600);
      },
      ontouchstart: (e) => {
        e.stopPropagation();
        lastAnyTouchAt = Date.now();
        resumeSharedAudioContext();
        const t = e.touches?.[0];
        if (t) { startX = t.clientX; startY = t.clientY; }
        if (!opts.noAutoReveal) revealControls(3600);
      },
      ontouchend: (e) => {
        e.stopPropagation();
        lastTouchAt = Date.now();
        lastAnyTouchAt = Date.now();
        const t = e.changedTouches?.[0];
        if (t && (Math.abs(t.clientX - startX) > 24 || Math.abs(t.clientY - startY) > 24)) return;
        if (e.cancelable) e.preventDefault();
        run(e);
      },
      onclick: (e) => {
        if (Date.now() - lastTouchAt < 950) {
          e.preventDefault?.();
          e.stopPropagation();
          return;
        }
        run(e);
      },
    };
  };
  const unmute = h('button', {
    class: 'btn primary unmute-pill hidden',
    id: 'ctl-unmute',
    ...tapProps(doUnlockAudio),
  }, ico('volume'), 'Sesi Aç');
  const overlayMsg = h('div', { class: 'stage-overlay-msg hidden' });

  const updateUnmuteVisibility = () => {
    if (!host.adapter || host.loading || host.userMuted) {
      if (!unmute.classList.contains('hidden')) unmute.classList.add('hidden');
      return;
    }
    const needUnmute = Boolean(host.autoplayBlocked || (isActuallyMuted() && Number(host.volume) > 0));
    const shouldHide = !needUnmute;
    if (unmute.classList.contains('hidden') !== shouldHide) unmute.classList.toggle('hidden', shouldHide);
  };

  const stageBackdrop = h('div', { class: 'stage-ambient-poster', id: 'stage-ambient-poster' });
  const kickerBadge = h('div', { class: 'ctl-kicker-badge' }, h('span', { class: 'ctl-kicker-dot' }), 'ŞİMDİ OYNATILIYOR');
  const thumb = h('img', {
    class: 'ctl-thumb',
    alt: '',
    src: '/static/watchlivo-poster.svg',
    referrerpolicy: 'no-referrer',
    onerror: (ev) => {
      const img = ev.currentTarget;
      const mNow = state.mesh?.media;
      const step = Number(img.dataset.errStep || 0);
      if (step === 0 && mNow?.tmdbId && /^\d+$/.test(String(mNow.tmdbId))) {
        img.dataset.errStep = '1';
        img.src = `/api/rave/poster?tid=${encodeURIComponent(String(mNow.tmdbId))}&mt=${encodeURIComponent(mNow.mediaType === 'tv' ? 'tv' : 'movie')}`;
        return;
      }
      if (step >= 2 || img.getAttribute('src') === '/static/watchlivo-poster.svg') return;
      img.dataset.errStep = '2';
      img.src = '/static/watchlivo-poster.svg';
    },
  });
  const title = h('div', { class: 'ctl-title' });
  const artist = h('div', { class: 'ctl-artist' });
  const provLogo = h('img', { class: 'ctl-prov', id: 'video-provider-logo', alt: '' });
  const qualityBadge = h('span', {
    class: 'ctl-quality-badge',
    id: 'ctl-quality-badge',
    title: 'Görüntü Kalitesini Seç (1080p / 4K)',
    style: { cursor: 'pointer' },
    ...tapProps(() => toggleMenu('quality')),
  }, '1080p HD');
  const prevEpTopBtn = h('button', { type: 'button', class: 'btn ctl-pill hidden', id: 'ctl-prev-ep-top', title: 'Önceki Bölüm', ...tapProps(() => triggerPrevEpisode(true)) }, '⏮️ Önceki Bölüm');
  const epBtn = h('button', { type: 'button', class: 'btn ctl-pill hidden', id: 'ctl-ep-btn', ...tapProps(() => openEpisodeModal()) }, '📺 S1:B1');
  const nextEpTopBtn = h('button', { type: 'button', class: 'btn ctl-pill hidden', id: 'ctl-next-ep-top', title: 'Sonraki Bölüm', ...tapProps(() => triggerNextEpisode(true)) }, '⏭️ Sonraki Bölüm');
  const breakTopBtn = h('button', {
    type: 'button',
    class: 'btn ctl-pill ctl-break-pill',
    id: 'ctl-break-btn',
    title: 'Mola (duraklatma) isteği gönder veya odayı duraklat',
    ...tapProps(() => {
      unlockSfxAudio();
      if (state.mesh?.curated) {
        toast('7/24 canlı TV yayını duraklatılamaz');
        return;
      }
      if (isLeader()) {
        actions.pause?.();
        toast('☕ Mola verildi — video duraklatıldı');
        showOverlay('☕ Mola Zamanı — Video duraklatıldı', 3000);
        return;
      }
      actions.requestBreak?.();
    }),
  }, '☕ Mola Zamanı');
  let breakBannerTimer = null;
  const breakBannerText = h('div', { class: 'break-banner-text', id: 'ctl-break-banner-text' }, '☕ Mola Zamanı — Duraklatma isteği geldi!');
  const breakAcceptBtn = h('button', {
    type: 'button',
    class: 'btn primary break-banner-accept',
    id: 'ctl-break-accept',
    ...tapProps(() => {
      breakBanner.classList.add('hidden');
      clearTimeout(breakBannerTimer);
      actions.pause?.();
      toast('⏸ Mola verildi — video duraklatıldı');
      showOverlay('☕ Mola Zamanı — Video duraklatıldı', 3000);
    }),
  }, '⏸ Şimdi Duraklat');
  const breakDismissBtn = h('button', {
    type: 'button',
    class: 'btn break-banner-dismiss',
    id: 'ctl-break-dismiss',
    'aria-label': 'Kapat',
    ...tapProps(() => {
      breakBanner.classList.add('hidden');
      clearTimeout(breakBannerTimer);
    }),
  }, '✕');
  const breakBanner = h('div', {
    class: 'break-request-banner hidden',
    id: 'ctl-break-banner',
    onpointerdown: (e) => e.stopPropagation(),
    onmousedown: (e) => e.stopPropagation(),
    onclick: (e) => e.stopPropagation(),
  },
    h('span', { class: 'break-banner-ico' }, '☕'),
    breakBannerText,
    h('div', { class: 'break-banner-actions' }, breakAcceptBtn, breakDismissBtn));
  const subPillBtn = h('button', { type: 'button', class: 'btn ctl-pill hidden', id: 'ctl-sub-pill', ...tapProps(() => toggleMenu('subtitle')) }, '💬 Altyazı & Dublaj');
  const origBtn = h('button', { type: 'button', class: 'btn ctl-pill hidden', id: 'ctl-orig-btn', ...tapProps(() => openOfficialPlatform()) }, '🔐 Orijinal Platformda Aç');
  const isActuallyMuted = () => Boolean(host.isMuted?.() || host.adapter?.isMuted?.());
  const syncDot = h('span', { class: 'sync-dot', title: 'Senkron' });
  const syncText = h('span', { class: 'ctl-time', style: { opacity: .7 } });
  const canSeekNow = () => Boolean(isLeader() && !state.mesh?.curated && !timeline.classList.contains('locked') && (!host.adapter || host.adapter.caps?.seek));
  const seekStep = (delta) => {
    if (state.mesh?.curated) { toast('7/24 canlı yayın akışı ileri/geri sarılamaz'); return; }
    if (!canSeekNow()) { toast('Videoyu yalnızca oda başkanı sarabilir'); return; }
    const base = (ctx.lastSeekAt && Date.now() - ctx.lastSeekAt < 1600 && Number.isFinite(ctx.lastSeekTarget))
      ? ctx.lastSeekTarget
      : position();
    const d = duration();
    const target = d > 0 ? Math.max(0, Math.min(d - 0.5, base + delta)) : Math.max(0, base + delta);
    actions.seek(target);
    subCue.textContent = '';
    subOverlay.classList.add('hidden');
    host.adapter?.subs?.clearActiveCue?.();
    showOverlay(`${delta > 0 ? '⏩ +' : '⏪ '}${delta} sn (${fmtTime(target)})`, 1200);
    revealControls();
  };
  const togglePlayPause = () => {
    const now = Date.now();
    if (now - lastPlayToggleAt < 260) return;
    lastPlayToggleAt = now;
    const roomPlaying = isRoomMediaPlaying(state.mesh?.media);
    const adapterPaused = host.adapter ? Boolean(host.adapter.isPaused?.()) : !roomPlaying;
    if (!isLeader()) {
      if (roomPlaying && adapterPaused) {
        if (isActuallyMuted() && !host.userMuted) doUnlockAudio();
        host.adapter?.play?.();
        ctx.sync?.kick();
        revealControls(2400);
        update();
        return;
      }
      showOverlay('⏸ Yalnızca oda başkanı duraklatabilir · ☕ Mola Zamanı isteyebilirsiniz', 2800);
      toast('Videoyu yalnızca oda başkanı duraklatabilir veya başlatabilir');
      revealControls(3200);
      return;
    }
    const shouldPause = host.adapter ? (!adapterPaused && roomPlaying) : (roomPlaying && !ctx.userPaused);
    if (shouldPause) {
      actions.pause();
      host.adapter?.pause?.();
      revealControls(3600);
    } else {
      if (isActuallyMuted() && !host.userMuted) doUnlockAudio();
      host.adapter?.play?.();
      actions.play();
      revealControls(2200);
    }
    update();
  };
  const playBtn = h('button', { type: 'button', class: 'ctl-action', 'aria-label': 'Oynat/Duraklat', id: 'ctl-play', ...tapProps(togglePlayPause, { noAutoReveal: true }) });
  const back10Btn = h('button', {
    class: 'ctl-action',
    'data-tip': '10 sn geri',
    'aria-label': '10 saniye geri',
    id: 'ctl-back10',
    ...tapProps(() => seekStep(-10)),
  }, ico('rewind10'));
  const fwd10Btn = h('button', {
    class: 'ctl-action',
    'data-tip': '10 sn ileri',
    'aria-label': '10 saniye ileri',
    id: 'ctl-fwd10',
    ...tapProps(() => seekStep(10)),
  }, ico('forward10'));
  const cur = h('div', { class: 'cur' }), buf = h('div', { class: 'buf' }), knob = h('div', { class: 'knob' });
  const seekPreviewChapter = h('div', { class: 'seek-preview-chapter hidden' }, '');
  const seekPreviewSub = h('div', { class: 'seek-preview-sub' }, '');
  const seekPreviewTime = h('div', { class: 'seek-preview-time' }, '0:00');
  const seekPreview = h('div', { class: 'seek-preview-card hidden', id: 'ctl-seek-preview' }, seekPreviewChapter, seekPreviewSub, seekPreviewTime);
  const timeline = h('div', {
    class: 'timeline',
    id: 'ctl-timeline',
    role: 'slider',
    tabindex: '0',
    'aria-label': 'Video zaman çizelgesi',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '0',
    onkeydown: (e) => {
      if (e.key === 'Home' && canSeekNow()) {
        e.preventDefault();
        e.stopPropagation();
        actions.seek(0);
      } else if (e.key === 'End' && canSeekNow() && duration() > 1) {
        e.preventDefault();
        e.stopPropagation();
        actions.seek(Math.max(0, duration() - 1));
      }
    },
  }, seekPreview, h('div', { class: 'track' }, buf, cur, knob));
  const time = h('span', { class: 'ctl-time' }, '0:00 / 0:00');
  const isIosDevice = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  const isIosFixedVol = () => Boolean(isIosDevice && !host.canControlVolume?.());
  const volRange = h('input', { type: 'range', min: '0', max: '100', step: '1', value: String(Math.min(100, Math.max(0, Number(host.volume ?? 80)))), 'aria-label': 'Ses', oninput: (e) => { setRealVolume(e.target.value, { showHud: true }); }, onchange: (e) => { e.target.blur?.(); } });
  const volBtn = h('button', { class: 'ctl-action', id: 'ctl-vol', 'aria-label': 'Sesi Kapat', ...tapProps(() => { if (isActuallyMuted()) doUnlockAudio(); else { host.setMuted(true, true); update(); } }) });
  const skipBtn = h('button', { class: 'ctl-action', id: 'ctl-skip', 'data-tip': 'Atla oyu', 'aria-label': 'Atla', ...tapProps(() => actions.skip()) }, ico('skip'));
  const nfEpisodesBtn = h('button', {
    type: 'button',
    class: 'ctl-action wl-nf-btn hidden',
    id: 'ctl-nf-episodes',
    'aria-label': 'Bölümler',
    ...tapProps(() => openNfEpisodesModal()),
  }, ico('episodes'), h('span', { class: 'ctl-btn-lbl' }, 'Bölümler'));
  const nfPrevEpBtn = h('button', {
    type: 'button',
    class: 'ctl-action wl-nf-btn hidden',
    id: 'ctl-nf-prev-ep',
    'aria-label': 'Önceki Bölüm',
    ...tapProps(() => triggerPrevEpisode(true)),
  }, h('span', {
    style: { display: 'contents' },
    html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" y1="19" x2="5" y2="5"/></svg>',
  }), h('span', { class: 'ctl-btn-lbl' }, 'Önceki'));
  const nfNextEpBtn = h('button', {
    type: 'button',
    class: 'ctl-action wl-nf-btn hidden',
    id: 'ctl-nf-next-ep',
    'aria-label': 'Sonraki Bölüm',
    ...tapProps(() => triggerNextEpisode(true)),
  }, ico('skip'), h('span', { class: 'ctl-btn-lbl' }, 'Sonraki'));
  const speedBtn = h('button', { class: 'ctl-action wl-nf-btn', id: 'ctl-speed-btn', 'data-tip': 'Oynatma Hızı', 'aria-label': 'Oynatma Hızı', ...tapProps(() => openNfSpeedModal()) }, ico('speed'), h('span', { class: 'ctl-btn-lbl' }, 'Hız'));
  const subBtn = h('button', { class: 'ctl-action wl-nf-btn', id: 'ctl-sub-btn', 'data-tip': 'Ses ve Altyazı', 'aria-label': 'Ses ve Altyazı', ...tapProps(() => openNfAudioSubModal()) }, ico('subtitles'), h('span', { class: 'ctl-btn-lbl' }, 'Ses ve Altyazı'));
  const nfStripPill = h('div', { class: 'wl-nf-strip-pill', id: 'ctl-nf-strip-pill' }, nfEpisodesBtn, nfPrevEpBtn, nfNextEpBtn, subBtn, speedBtn);
  const nfModalRoot = h('div', { class: 'wl-nf-modal-root', id: 'wl-nf-modal-root' });
  const snapBtn = h('button', { class: 'ctl-action', id: 'ctl-snap', 'data-tip': 'Anlık Kare Yakala (PNG)', 'aria-label': 'Ekran Görüntüsü', ...tapProps(() => takeVideoSnapshot()) }, ico('snapshot'));
  const gearBtn = h('button', { class: 'ctl-action', id: 'ctl-gear', 'data-tip': 'Oynatıcı Ayarları', 'aria-label': 'Ayarlar', ...tapProps(() => toggleMenu('list')) }, ico('settings'));
  const trustedTapProps = (fn) => {
    let lastRun = 0;
    return {
      onpointerdown: (e) => {
        e.stopPropagation();
        if (e.pointerType === 'touch' || e.pointerType === 'pen') lastAnyTouchAt = Date.now();
        revealControls(3600);
      },
      ontouchstart: (e) => {
        e.stopPropagation();
        lastAnyTouchAt = Date.now();
        resumeSharedAudioContext();
        revealControls(3600);
      },
      onclick: (e) => {
        e.stopPropagation();
        const now = Date.now();
        if (now - lastRun < 320) return;
        lastRun = now;
        revealControls(3600);
        fn(e);
      },
    };
  };
  const togglePiP = async () => {
    closeMenu();
    if (typeof document !== 'undefined' && document.body.classList.contains('mesh-minimized')) {
      window.vortexRestoreRoom?.();
      update();
      return;
    }
    const ok = await host.togglePiP?.();
    if (ok === 'loading') {
      toast('⏳ Video hazırlanıyor — 1 saniye sonra tekrar PiP simgesine dokunun');
      return;
    }
    if ((ok === 'entered' || ok === 'exited' || ok === true) && host.adapter?.video) {
      const entered = ok === 'entered' || (ok === true && Boolean(host.isPiP?.()));
      applySubPrefsStyle();
      update();
      showOverlay(entered ? '⧉ Mini Pencere (PiP) Açık — Ana ekrana veya diğer uygulamalara geçebilirsiniz' : '⧉ PiP Kapatıldı', 2400);
      return;
    }
    if (ok === 'entered' || ok === 'exited' || ok === true) {
      const entered = ok === 'entered' || (ok === true && Boolean(host.isPiP?.()));
      applySubPrefsStyle();
      update();
      showOverlay(entered ? '⧉ Mini Pencere (PiP) Açık' : '⧉ PiP Kapatıldı', 2400);
      return;
    }
    if (isIosDevice || (typeof window !== 'undefined' && window.Android)) {
      const v = host.adapter?.video;
      if (v && v.readyState < 1) {
        try { v.load(); v.play?.().catch?.(() => {}); } catch (_) {}
        toast('⏳ Video akışı hazırlanıyor — 1 saniye sonra tekrar PiP simgesine dokunun');
        return;
      }
      toast('⧉ Bu yayın kaynağı için sistem PiP penceresi şu an hazır değil');
      return;
    }
    if (typeof window !== 'undefined' && typeof window.vortexMinimizeRoom === 'function') {
      window.vortexMinimizeRoom();
      update();
      return;
    }
    if (typeof navigator !== 'undefined' && /Firefox\//i.test(navigator.userAgent || '')) {
      toast('⧉ Firefox üzerinde videonun sağ kenarındaki yerleşik PiP simgesini kullanabilirsin');
    }
  };
  const triggerCast = async () => {
    closeMenu();
    const res = await host.promptCast?.();
    if (res === 'airplay' || res === 'cast') {
      showOverlay("📺 TV'ye Yansıtma Seçicisi Açıldı", 2200);
      return;
    }
    if (res === 'not-found') {
      toast('Aynı Wi-Fi ağında uyumlu bir Smart TV / Chromecast / AirPlay cihazı bulunamadı.');
      return;
    }
    toast('Tarayıcı menüsünden "Yansıt / Cast" veya AirPlay seçeneğini kullanabilirsiniz.');
  };
  // v321: Night Mode Loudness Normalizer, A-B Loop, Sleep Timer & Keyboard Help Modal
  let nightAudioOn = (() => { try { return localStorage.getItem('vortex_night_audio') === 'on'; } catch (_) { return false; } })();
  let pttEnabled = (() => { try { return localStorage.getItem('vortex_ptt_mode') === 'on'; } catch (_) { return false; } })();
  let pttHeld = false;
  let dndEnabled = (() => { try { return localStorage.getItem('vortex_dnd_mode') === 'on'; } catch (_) { return false; } })();
  let abLoopA = null;
  let abLoopB = null;
  let sleepTimerId = null;
  let sleepMode = 'off'; // 'off' | '15' | '30' | '60' | 'episode'
  const setSleepTimer = (mode) => {
    clearTimeout(sleepTimerId);
    sleepTimerId = null;
    sleepMode = mode || 'off';
    if (mode === '15' || mode === '30' || mode === '60') {
      const mins = Number(mode);
      sleepTimerId = setTimeout(() => {
        sleepTimerId = null;
        sleepMode = 'off';
        if (isLeader()) actions.pause?.();
        else host.adapter?.pause?.();
        toast(`🌙 Uyku zamanlayıcısı (${mins} dk) tamamlandı — oynatma duraklatıldı.`);
      }, mins * 60_000);
      showOverlay(`🌙 Uyku Zamanlayıcısı: ${mins} dk sonra durdur`, 2200);
    } else if (mode === 'episode') {
      showOverlay('🌙 Uyku Zamanlayıcısı: Bu bölüm bitince durdur', 2200);
    } else {
      showOverlay('🌙 Uyku Zamanlayıcısı: Kapalı', 1600);
    }
  };
  const openShortcutsModal = () => {
    const rows = [
      ['Boşluk / K', 'Oynat / Duraklat'],
      ['← / → veya J / L', '10 saniye geri / ileri sar'],
      ['0 – 9', 'Videonun %0 – %90 noktasına atla'],
      ['↑ / ↓', 'Ses seviyesi (±5%) · Shift ile parlaklık'],
      ['F', 'Tam ekran aç / kapat'],
      ['T', 'Sinema (Tiyatro) modu'],
      ['P', 'Pencere içinde pencere (PiP)'],
      ['M', 'Sesi kapat / aç'],
      ['V', 'Mikrofonu aç / kapat'],
      ['[ / ] veya , / .', 'Altyazı senkron ayarı (±0.5 sn / ±0.2 sn)'],
      ['C', 'Altyazı senkronunu sıfırla'],
      ['?', 'Bu kısayol rehberini aç'],
    ];
    popup({
      title: '⌨️ Watchlivo Klavye Kısayolları',
      content: h('div', { style: { display: 'grid', gap: '6px', padding: '4px 0' } },
        ...rows.map(([k, d]) => h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', padding: '6px 10px', borderRadius: '9px', background: 'rgba(255,255,255,0.04)' } },
          h('kbd', { style: { padding: '2px 8px', borderRadius: '6px', background: 'rgba(255,255,255,0.1)', fontWeight: '700', fontSize: '.78rem', fontFamily: 'monospace' } }, k),
          h('span', { style: { fontSize: '.82rem', color: 'rgba(248,250,252,0.88)' } }, d)))),
      dismissable: true,
      options: [{ label: 'Kapat', class: 'btn primary' }],
    });
  };
  const toggleFitMode = () => {
    if (!host.adapter?.video) {
      toast('Ekran oranı yalnızca doğrudan video oynatıcıda değiştirilebilir.');
      return;
    }
    const curFit = frame.dataset.fit || 'contain';
    const nextFit = curFit === 'contain' ? 'cover' : (curFit === 'cover' ? 'zoom21' : 'contain');
    frame.dataset.fit = nextFit;
    try { localStorage.setItem('vortex_video_fit', nextFit); } catch (_) {}
    fitBtn.classList.toggle('on', nextFit !== 'contain');
    syncVideoStageBounds(true);
    const msg = nextFit === 'zoom21'
      ? '▭ 21:9 Sinema Kırpma (Siyah Bantları Kaldır)'
      : (nextFit === 'cover' ? '▭ Ekranı Doldur (Tam Çerçeve)' : '▭ Ekrana Sığdır (Orijinal Oran)');
    showOverlay(msg, 1800);
  };
  const castBtn = h('button', { class: 'ctl-action hidden', id: 'ctl-cast', 'data-tip': "TV'ye Yansıt (AirPlay / Cast)", 'aria-label': "TV'ye Yansıt", ...trustedTapProps(() => triggerCast()) }, ico('cast'));
  const fitBtn = h('button', { type: 'button', class: 'ctl-action', id: 'ctl-fit', 'data-tip': 'Ekran Oranı: Sığdır / Doldur', 'aria-label': 'Ekran Oranı', ...tapProps(() => toggleFitMode()) }, h('span', { html: SN_ICONS.fit, style: { display: 'contents' } }));
  try {
    const savedFit = localStorage.getItem('vortex_video_fit');
    if (savedFit === 'cover' || savedFit === 'contain' || savedFit === 'zoom21') {
      frame.dataset.fit = savedFit;
      fitBtn.classList.toggle('on', savedFit !== 'contain');
    }
  } catch (_) {}
  const pipBtn = h('button', { class: 'ctl-action', id: 'ctl-pip', 'data-tip': 'Pencere İçinde Pencere / PiP (P)', 'aria-label': 'Pencere İçinde Pencere', ...trustedTapProps(() => togglePiP()) }, ico('pip'));
  const theaterBtn = h('button', { class: 'ctl-action ctl-labeled-pill', id: 'ctl-theater', 'data-tip': 'Sinema Modu (T)', 'aria-label': 'Sinema Modu', ...tapProps(() => ctx.toggleTheaterMode?.()) }, ico('theater'), h('span', { class: 'ctl-btn-lbl' }, 'Sinema'));
  const fsBtn = h('button', { class: 'ctl-action', id: 'ctl-fs', 'data-tip': 'Tam Ekran (F)', 'aria-label': 'Tam ekran', ...trustedTapProps(() => { toggleFullscreen(); if (isActuallyMuted() && !host.userMuted) doUnlockAudio(); }) }, ico('fullscreen'));
  const menuBackdrop = h('div', { class: 'ctl-menu-backdrop hidden', 'aria-hidden': 'true' });
  const menu = h('div', { class: 'ctl-menu acrylic hidden' });
  const dismissViaBackdrop = (e) => {
    e.stopPropagation();
    const pt = e.changedTouches?.[0] || e;
    const cx = typeof pt?.clientX === 'number' ? pt.clientX : -1;
    const cy = typeof pt?.clientY === 'number' ? pt.clientY : -1;
    closeMenu();
    if (cx >= 0 && cy >= 0 && typeof document !== 'undefined') {
      const under = document.elementFromPoint(cx, cy);
      const chatInp = under?.closest?.('#chat-input, .chatbar textarea, .chatbar input[type="text"], .chatbar input:not([type])');
      if (chatInp && typeof chatInp.focus === 'function') {
        try { chatInp.focus(); } catch (err) { /* ignore */ }
        return;
      }
    }
    if (e.cancelable && e.type === 'touchend') e.preventDefault();
  };
  menuBackdrop.addEventListener('pointerdown', (e) => { e.stopPropagation(); });
  menuBackdrop.addEventListener('touchstart', (e) => { e.stopPropagation(); }, { passive: true });
  menuBackdrop.addEventListener('touchend', dismissViaBackdrop, { passive: false });
  menuBackdrop.addEventListener('click', dismissViaBackdrop);
  let menuTouchStartX = 0;
  let menuTouchStartY = 0;
  let menuTouchStartAt = 0;
  let lastMenuTouchClickAt = 0;
  menu.addEventListener('pointerdown', (e) => { e.stopPropagation(); revealControls(8000); });
  menu.addEventListener('touchstart', (e) => {
    e.stopPropagation();
    const t = e.touches?.[0];
    if (t) {
      menuTouchStartX = t.clientX;
      menuTouchStartY = t.clientY;
      menuTouchStartAt = Date.now();
    }
    revealControls(8000);
  }, { passive: true });
  menu.addEventListener('touchend', (e) => {
    e.stopPropagation();
    const t = e.changedTouches?.[0];
    if (!t) return;
    if (Math.abs(t.clientX - menuTouchStartX) > 16 || Math.abs(t.clientY - menuTouchStartY) > 16) return;
    if (Date.now() - menuTouchStartAt > 750) return;
    const actEl = e.target?.closest?.('.opt, .sub-pill-btn, .ctl-pref-pill, .ctl-menu-back, .ctl-menu-close, .ctl-menu-subbtn, button, [role="button"]');
    if (actEl && menu.contains(actEl) && actEl.tagName !== 'INPUT') {
      if (actEl.dataset?.nativeGesture === '1') return;
      if (e.cancelable) e.preventDefault();
      lastMenuTouchClickAt = Date.now();
      actEl.click();
    }
  }, { passive: false });
  menu.addEventListener('click', (e) => {
    e.stopPropagation();
    if (Date.now() - lastMenuTouchClickAt < 320 && e.isTrusted) {
      e.preventDefault();
    }
  });
  const getActiveIntro = () => {
    const m = state.mesh?.media;
    if (!m || (m.mediaType !== 'tv' && !host.adapter?.subs?.intro && !m?.intro)) return null;
    const raw = host.adapter?.subs?.intro || m?.intro || null;
    if (!raw || !(Number(raw.end) > Number(raw.start))) return null;
    if (Number(raw.start) > 240 || (Number(raw.end) - Number(raw.start)) > 110) return null;
    return raw;
  };
  const skipIntroBtn = h('button', {
    class: 'btn primary skip-intro-pill hidden',
    id: 'ctl-skip-intro',
    ...tapProps(() => {
      if (!isLeader()) { toast('İntroyu yalnızca oda lideri atlayabilir'); return; }
      const intro = getActiveIntro();
      const target = intro && Number(intro.end) > 0 ? Number(intro.end) : (position() + 85);
      actions.seek(target);
      skipIntroBtn.classList.add('hidden');
      showOverlay(`⏩ İntro atlandı (${fmtTime(target)})`, 2200);
    }),
  }, '⏩ İntroyu Atla');
  const nextEpBanner = h('div', {
    class: 'next-ep-banner acrylic hidden',
    id: 'ctl-next-ep',
    onpointerdown: (e) => e.stopPropagation(),
    onmousedown: (e) => e.stopPropagation(),
    onclick: (e) => e.stopPropagation(),
  });
  const cinemaSeatsBar = h('div', { class: 'cinema-seats-bar', id: 'cinema-seats-bar' });
  const danmakuLayer = h('div', { class: 'danmaku-layer', id: 'danmaku-layer' });
  const ambilightCanvas = h('canvas', { class: 'ambilight-canvas', width: '32', height: '18' });
  const brightnessVeil = h('div', { class: 'wl-brightness-veil', id: 'wl-brightness-veil', 'aria-hidden': 'true' });
  try {
    const oldB = localStorage.getItem('vortex_brightness');
    if (oldB !== null && Number(oldB) < 100) localStorage.removeItem('vortex_brightness');
    const oldF = localStorage.getItem('vortex_video_filter');
    if (oldF && oldF !== 'normal') localStorage.removeItem('vortex_video_filter');
  } catch (e) { /* ignore */ }
  let currentBrightness = 100;
  let curFilter = 'normal';
  let danmakuEnabled = localStorage.getItem('vortex_danmaku') !== 'off';
  let ambilightEnabled = false;
  let lastAmbilightAt = 0;
  let lastTickPctStr = '';
  let lastTickBufStr = '';
  let lastTickTimeLabel = '';
  let lastTickPctRound = '';
  let autoAdvancingKey = '';
  let cancelledNextEpKey = '';
  const seatReactions = new Map();

  function applyVideoFilter() {
    const rawB = Number(currentBrightness);
    const b = Math.max(35, Math.min(100, Math.round(Number.isFinite(rawB) ? rawB : 100)));
    currentBrightness = b;
    frame.style.setProperty('--video-brightness', `${b}%`);
    frame.dataset.brightness = String(b);
    const v = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video):not(.wl-ios-pip-standby)');
    const iframeEl = !v ? frame.querySelector('.player-host iframe, iframe') : null;
    const filterTarget = v || iframeEl;
    const spec = VIDEO_FILTERS[curFilter] || VIDEO_FILTERS.normal;
    const useVeilOnlyDim = Boolean(isIosFixedVol() || !v || (host.adapter && !host.adapter.caps?.overlayClicks));
    const fVal = (b === 100 || useVeilOnlyDim)
      ? spec.css
      : (spec.css === 'none'
        ? 'brightness(var(--video-brightness, 100%))'
        : `${spec.css} brightness(var(--video-brightness, 100%))`);
    frame.style.setProperty('--wl-composed-filter', fVal);
    if (filterTarget) {
      if (fVal === 'none') {
        filterTarget.style.filter = '';
        filterTarget.style.webkitFilter = '';
      } else {
        filterTarget.style.filter = fVal;
        filterTarget.style.webkitFilter = fVal;
      }
    }
    brightnessVeil.classList.remove('is-boost');
    if (b >= 100) {
      brightnessVeil.style.opacity = '0';
    } else {
      const maxDim = useVeilOnlyDim ? 0.94 : 0.28;
      const op = Math.max(0, Math.min(0.95, ((100 - b) / 100) * maxDim));
      brightnessVeil.style.opacity = op.toFixed(3);
    }
  }

  function setBrightness(nextPct, { showHud = false, persist = true } = {}) {
    const rawB = Number(nextPct);
    const b = Math.max(35, Math.min(100, Math.round(Number.isFinite(rawB) ? rawB : 100)));
    currentBrightness = b;
    if (persist) {
      try { localStorage.setItem('vortex_brightness', String(b)); } catch (e) { /* ignore */ }
    }
    applyVideoFilter();
    try { window.Android?.setScreenBrightness?.(Number((b / 100).toFixed(2))); } catch (e) { /* ignore */ }
    if (showHud) {
      const bars = Math.round((b / 100) * 10);
      const meter = '━'.repeat(Math.max(0, bars)) + '─'.repeat(Math.max(0, 10 - bars));
      showOverlay(`☀️ Parlaklık: %${b}  ${meter}`, 950);
    }
  }

  function setRealVolume(nextPct, { showHud = false } = {}) {
    resumeSharedAudioContext();
    const rawV = Number(nextPct);
    const nv = Math.max(0, Math.min(200, Math.round(Number.isFinite(rawV) ? rawV : 0)));
    host.setVolume(nv);
    if (nv > 0) {
      host.userUnlocked = true;
      host.autoplayBlocked = false;
      unmute.classList.add('hidden');
    }
    if (showHud) {
      const bars = Math.round((nv / 100) * 10);
      const meter = '━'.repeat(Math.max(0, bars)) + '─'.repeat(Math.max(0, 10 - bars));
      const icoTxt = nv === 0 ? '🔇' : nv < 45 ? '🔉' : '🔊';
      showOverlay(`${icoTxt} Ses: %${nv}  ${meter}`, 950);
    }
    update();
  }
  applyVideoFilter();

  function takeVideoSnapshot(opts = {}) {
    const v = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video):not(.wl-ios-pip-standby)');
    const mediaNow = state.mesh?.media;
    const hasActivePlayback = Boolean((v && v.videoWidth) || (mediaNow && (mediaNow.url || mediaNow.videoId || mediaNow.tmdbId)));
    if (!hasActivePlayback) {
      toast('Yalnızca aktif video oynatılırken kare yakalanabilir.');
      return null;
    }
    if (!v || v.videoWidth <= 0 || v.videoHeight <= 0) {
      toast('Bu kaynak telif/CORS koruması nedeniyle video karesi paylaşımına izin vermiyor');
      return null;
    }
    const curSec = Math.max(0, Math.round(position()));
    const emitCapturedFrame = (srcEl, vw, vh) => {
      const c = document.createElement('canvas');
      c.width = vw;
      c.height = vh;
      const c2d = c.getContext('2d');
      c2d.drawImage(srcEl, 0, 0, c.width, c.height);
      if (subCue.textContent) {
        const fontSize = Math.round(c.height * 0.04);
        c2d.font = `bold ${fontSize}px Inter, sans-serif`;
        c2d.fillStyle = '#ffffff';
        c2d.textAlign = 'center';
        c2d.shadowColor = '#000';
        c2d.shadowBlur = 8;
        const subLines = subCue.textContent.split('\n').map((l) => l.trim()).filter(Boolean);
        const lineStep = Math.round(fontSize * 1.25);
        const baseY = c.height - Math.round(c.height * 0.07) - (subLines.length - 1) * lineStep;
        subLines.forEach((line, idx) => {
          c2d.fillText(line, c.width / 2, baseY + idx * lineStep);
        });
      }
      const cSmall = document.createElement('canvas');
      cSmall.width = 360;
      cSmall.height = Math.max(160, Math.round((vh / vw) * 360));
      cSmall.getContext('2d').drawImage(c, 0, 0, cSmall.width, cSmall.height);
      const chatJpegUrl = cSmall.toDataURL('image/jpeg', 0.72);
      const fullPngUrl = !opts.shareToChat ? c.toDataURL('image/png') : '';

      const flash = h('div', { class: 'snap-flash' });
      frame.append(flash);
      setTimeout(() => flash.remove(), 450);

      window.__lastSnapshotChatJpeg = chatJpegUrl;
      window.__lastSnapshotVideoTime = curSec;

      if (opts.shareToChat) {
        const caption = String(opts.caption || '').trim() || `📸 ${fmtTime(curSec)} sahnesi`;
        actions.sendChat?.(caption, { snapshot: chatJpegUrl, videoTime: curSec });
        showOverlay(`📸 Sahne sohbette paylaşıldı (${fmtTime(curSec)})`, 2000);
        toast('📸 Anlık sahne odadaki sohbette paylaşıldı!');
        return { snapshot: chatJpegUrl, videoTime: curSec };
      }

      window.__lastSnapshotDataUrl = fullPngUrl;
      const a = document.createElement('a');
      a.href = fullPngUrl;
      const stamp = fmtTime(curSec).replace(/:/g, '-');
      a.download = `watchlivo-sahne-${stamp}.png`;
      a.click();
      showOverlay(`📸 Sahne yakalandı (${fmtTime(curSec)})`, 2200);
      toast('📸 Sahne (PNG) indirildi ve sohbette paylaşıldı!');
      actions.sendChat?.(`📸 ${fmtTime(curSec)} sahnesi`, { snapshot: chatJpegUrl, videoTime: curSec });
      return { snapshot: chatJpegUrl, videoTime: curSec };
    };

    try {
      return emitCapturedFrame(v, v.videoWidth, v.videoHeight);
    } catch (e) {
      if (typeof createImageBitmap === 'function') {
        return createImageBitmap(v).then((bmp) => {
          try {
            return emitCapturedFrame(bmp, bmp.width || v.videoWidth, bmp.height || v.videoHeight);
          } finally {
            try { bmp.close?.(); } catch (_) {}
          }
        }).catch(() => {
          toast('Bu kaynak telif/CORS koruması nedeniyle video karesi paylaşımına izin vermiyor');
          return null;
        });
      }
      toast('Bu kaynak telif/CORS koruması nedeniyle video karesi paylaşımına izin vermiyor');
      return null;
    }
  }
  const onCaptureSceneToChat = (caption = '') => takeVideoSnapshot({ shareToChat: true, caption });
  const onGetVideoPosition = () => Math.max(0, Math.round(position()));
  const onSeekToTimestamp = (sec) => {
    const target = Math.max(0, Number(sec) || 0);
    if (!isLeader()) {
      toast(`⏱️ ${fmtTime(target)} sahnesi (Videoyu yalnızca oda başkanı sarabilir)`);
      return;
    }
    actions.seek(target);
    showOverlay(`⏱️ ${fmtTime(target)} sahnesine gidildi`, 1800);
    revealControls(2600);
  };
  window.vortexCaptureSceneToChat = onCaptureSceneToChat;
  window.vortexGetVideoPosition = onGetVideoPosition;
  window.vortexSeekToTimestamp = onSeekToTimestamp;

  const seasonMetaCache = new Map();
  const seasonMetaInflight = new Set();
  const prefetchedNextEpKeys = new Set();
  const normSeriesIdKey = (m, cleanSeries) => {
    const raw = String(m?.tmdbId || m?.id || '').trim().replace(/^tmdb-(?:tv|movie)-/i, '');
    return raw || String(cleanSeries || '').trim();
  };
  const ensureSeasonMeta = (m, cleanSeries, sNum) => {
    const seriesIdKey = normSeriesIdKey(m, cleanSeries);
    const hasSeasonNum = sNum !== undefined && sNum !== null && sNum !== '' && Number.isFinite(Number(sNum));
    if (!seriesIdKey || !hasSeasonNum) return null;
    const cacheKey = `${seriesIdKey}:${sNum}`;
    if (seasonMetaCache.has(cacheKey)) return seasonMetaCache.get(cacheKey);
    if (seasonMetaInflight.has(cacheKey)) return null;
    seasonMetaInflight.add(cacheKey);
    api(`/api/rave/seasons?${buildQs({ id: m?.id || '', tmdbId: m?.tmdbId || '', title: cleanSeries || '', mediaType: 'tv', season: sNum })}`, { timeout: 8000 })
      .then((sData) => {
        if (!sData) return;
        const eps = Array.isArray(sData.episodes) ? sData.episodes : [];
        const seasons = Array.isArray(sData.seasons) ? sData.seasons : [];
        const hasNextSeason = seasons.some((s) => Number(s.season) === Number(sNum) + 1);
        seasonMetaCache.set(cacheKey, { epCount: eps.length, hasNextSeason, seasons, episodes: eps, isFallback: Boolean(sData.isFallback) });
        update();
      })
      .catch(() => {})
      .finally(() => { seasonMetaInflight.delete(cacheKey); });
    return null;
  };
  const computePrevEpSpec = (m, sNum, eNum) => {
    const cleanSeries = String(m?.seriesTitle || m?.title || 'Dizi').split(' — ')[0].trim() || 'Dizi';
    if (eNum > 1) {
      return { season: sNum, episode: eNum - 1, shortSig: `B${eNum - 1}`, fullLabel: `S${sNum}:B${eNum - 1}`, cleanSeries, isPremiere: false };
    }
    if (sNum > 1) {
      const prevMeta = ensureSeasonMeta(m, cleanSeries, sNum - 1);
      const prevEpCount = Number(prevMeta?.epCount || 0) || Number((m?.seasonsMeta || []).find((sx) => Number(sx.season) === sNum - 1)?.episodeCount || 0);
      const targetEp = prevEpCount > 0 ? prevEpCount : 1;
      const sig = prevEpCount > 0 ? `S${sNum - 1}:B${targetEp}` : `S${sNum - 1}`;
      return { season: sNum - 1, episode: targetEp, shortSig: sig, fullLabel: sig, cleanSeries, isPremiere: false };
    }
    return { season: 1, episode: 1, shortSig: '', fullLabel: '', cleanSeries, isPremiere: true };
  };
  const computeNextEpSpec = (m, sNum, eNum) => {
    const cleanSeries = String(m?.seriesTitle || m?.title || 'Dizi').split(' — ')[0].trim() || 'Dizi';
    const meta = ensureSeasonMeta(m, cleanSeries, sNum);
    if (meta && !meta.isFallback && meta.epCount > 0 && eNum === meta.epCount) {
      if (meta.hasNextSeason) {
        return { season: sNum + 1, episode: 1, shortSig: `S${sNum + 1}:B1`, fullLabel: `S${sNum + 1}:B1`, cleanSeries, isFinale: false };
      }
      return { season: sNum, episode: eNum, shortSig: '', fullLabel: '', cleanSeries, isFinale: true };
    }
    return { season: sNum, episode: eNum + 1, shortSig: `B${eNum + 1}`, fullLabel: `S${sNum}:B${eNum + 1}`, cleanSeries, isFinale: false };
  };

  let nextEpBusy = false;
  const setNextEpBusy = (busy) => {
    nextEpBusy = Boolean(busy);
    for (const btn of [nextEpTopBtn, nfNextEpBtn, nfPrevEpBtn]) {
      if (!btn) continue;
      btn.disabled = nextEpBusy;
      btn.classList.toggle('is-busy', nextEpBusy);
      btn.setAttribute('aria-busy', nextEpBusy ? 'true' : 'false');
      btn.style.opacity = nextEpBusy ? '0.55' : '';
      btn.style.pointerEvents = nextEpBusy ? 'none' : '';
    }
  };
  async function triggerPrevEpisode(manual = false) {
    const m = state.mesh?.media;
    if (!m) return;
    const parsedEp = String(m.title || '').match(/S(\d+)\s*:\s*B(\d+)|(\d+)\.\s*Sezon\s*(\d+)\.\s*Bölüm/i);
    const curS = Number(m.season || parsedEp?.[1] || parsedEp?.[3] || 1);
    const curE = Number(m.episode || parsedEp?.[2] || parsedEp?.[4] || 1);
    const isMovie = m.mediaType === 'movie' || /Tam Film/i.test(String(m.channel || ''));
    const isSeries = !isMovie && Boolean(m.mediaType === 'tv' || parsedEp);
    if (!isSeries) return;
    if (!isLeader() && !canSelectVideo()) {
      if (manual) toast('Bölümü yalnızca oda başkanı değiştirebilir');
      return;
    }
    if (curS <= 1 && curE <= 1) {
      if (manual) toast('🏁 Dizinin ilk bölümündesiniz');
      return;
    }
    if (nextEpBusy) return;
    const startRoomId = state.mesh?.id || '';
    const cleanTitle = String(m.seriesTitle || m.title || 'Dizi').replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim() || 'Dizi';
    setNextEpBusy(true);
    nextEpBanner.classList.add('hidden');
    let targetSeason = curE > 1 ? curS : Math.max(1, curS - 1);
    let targetEp = curE > 1 ? curE - 1 : 1;
    let epName = '';
    loading.classList.remove('hidden');
    let switchedPrev = false;
    try {
      try {
        const prevCacheKey = `${normSeriesIdKey(m, cleanTitle)}:${targetSeason}`;
        let cachedPrevMeta = seasonMetaCache.get(prevCacheKey) || null;
        if (!cachedPrevMeta) {
          const sData = await api(`/api/rave/seasons?${buildQs({ id: m.id || '', tmdbId: m.tmdbId || '', title: cleanTitle, mediaType: 'tv', season: targetSeason })}`, { timeout: 6500 });
          if (sData) {
            const eps = Array.isArray(sData.episodes) ? sData.episodes : [];
            const seasons = Array.isArray(sData.seasons) ? sData.seasons : [];
            cachedPrevMeta = { epCount: eps.length, hasNextSeason: seasons.some((s) => Number(s.season) === Number(targetSeason) + 1), episodes: eps, isFallback: Boolean(sData.isFallback) };
            seasonMetaCache.set(prevCacheKey, cachedPrevMeta);
          }
        }
        if (cachedPrevMeta) {
          const eps = Array.isArray(cachedPrevMeta.episodes) ? cachedPrevMeta.episodes : [];
          if (curE <= 1 && eps.length > 0) {
            targetEp = Number(eps[eps.length - 1]?.episode || eps.length);
          }
          const foundEp = eps.find((x) => Number(x.episode) === targetEp);
          if (foundEp) {
            const rawName = String(foundEp.name || '').trim();
            const isRedundant = new RegExp(`^(?:${targetEp}\\.\\s*bölüm|bölüm\\s*${targetEp}|episode\\s*${targetEp})(?:\\s*\\([^)]*\\))?$`, 'i').test(rawName);
            epName = isRedundant ? '' : rawName;
          }
        }
      } catch (e) { /* ignore */ }
      showOverlay(`⏮️ S${targetSeason}:B${targetEp} hazırlanıyor…`, 4000);
      if (manual) toast(`⏮️ S${targetSeason}:B${targetEp} bölümüne geçiliyor…`);
      const rawProvId = String(m.catalogProvider || m.provider || 'cinema').toLowerCase();
      const safeProvId = (rawProvId === 'youtube' || rawProvId === 'web' || rawProvId === 'hls' || rawProvId === 'mp4') ? 'cinema' : rawProvId;
      const prov = getProvider(safeProvId) || { id: 'cinema', name: 'Sinema & Dizi' };
      const rawSrcUrl = String(m.sourceUrl || '').trim();
      const safeSrcUrl = (/youtube\.com|youtu\.be|\/search\?|[-/]bolum|episode-|sezon-\d+/i.test(rawSrcUrl)) ? '' : rawSrcUrl;
      const cleanOrigTitle = String(m.originalTitle || cleanTitle).replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim() || cleanTitle;
      const prevMedia = await resolveCatalogItem(
        { id: m.id || '', tmdbId: /^\d+$/.test(String(m.tmdbId || '')) ? String(m.tmdbId) : '', imdbId: m.imdbId || '', origLang: m.origLang || '', title: cleanTitle, seriesTitle: cleanTitle, originalTitle: cleanOrigTitle, year: m.year || '', mediaType: 'tv', sourceUrl: safeSrcUrl, backdrop: m.thumbnail, poster: m.thumbnail },
        prov,
        targetSeason,
        targetEp,
        epName,
        { applySavedResume: false },
      );
      if (destroyed || (state.mesh?.id || '') !== startRoomId) return;
      if (prevMedia) {
        const willSwitchNow = isLeader() || state.mesh?.playMode === 'cohost';
        switchedPrev = willSwitchNow;
        actions.pickMedia({
          ...prevMedia,
          id: prevMedia.id || m.id || '',
          tmdbId: prevMedia.tmdbId || m.tmdbId || '',
          imdbId: prevMedia.imdbId || m.imdbId || '',
          catalogProvider: (prevMedia.catalogProvider && prevMedia.catalogProvider !== 'youtube') ? prevMedia.catalogProvider : safeProvId,
          mediaType: 'tv',
          season: targetSeason,
          episode: targetEp,
          currentTime: 0,
          meshStatePosition: 0,
          seriesTitle: cleanTitle,
          originalTitle: prevMedia.originalTitle || cleanOrigTitle,
          sourceUrl: prevMedia.sourceUrl || safeSrcUrl || '',
        });
      } else {
        toast('⚠️ Önceki bölüm kaynağı bulunamadı');
      }
    } finally {
      if (!switchedPrev) loading.classList.add('hidden');
      setNextEpBusy(false);
    }
  }
  async function triggerNextEpisode(manual = false) {
    const m = state.mesh?.media;
    if (!m) return;
    const parsedEp = String(m.title || '').match(/S(\d+)\s*:\s*B(\d+)|(\d+)\.\s*Sezon\s*(\d+)\.\s*Bölüm/i);
    const hasExplicitSeason = m.season !== undefined && m.season !== null && m.season !== '' && Number.isFinite(Number(m.season));
    const parsedSeason = parsedEp?.[1] !== undefined ? Number(parsedEp[1]) : (parsedEp?.[3] !== undefined ? Number(parsedEp[3]) : NaN);
    const curS = hasExplicitSeason ? Number(m.season) : (Number.isFinite(parsedSeason) ? parsedSeason : 1);
    const curE = Number(m.episode || parsedEp?.[2] || parsedEp?.[4] || 0);
    const isMovie = m.mediaType === 'movie' || /Tam Film/i.test(String(m.channel || ''));
    const isSeries = !isMovie && Boolean(m.mediaType === 'tv' || parsedEp);
    if (!isSeries) return;
    if (!isLeader() && !canSelectVideo()) {
      if (manual) toast('Bölümü yalnızca oda başkanı değiştirebilir');
      return;
    }
    if (!manual && (state.mesh?.queue || []).length > 0) return;
    if (nextEpBusy) return;
    const startRoomId = state.mesh?.id || '';
    const cleanTitle = String(m.seriesTitle || m.title || 'Dizi').replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim() || 'Dizi';
    const seriesIdKey = m.tmdbId || m.id || cleanTitle;
    if (!seriesIdKey) return;
    const curKey = `${seriesIdKey}:${curS}:${curE || 1}`;
    if (!manual && autoAdvancingKey === curKey) return;
    autoAdvancingKey = curKey;
    setNextEpBusy(true);
    if (manual) {
      const goBtn = nextEpBanner.querySelector('.next-ep-go');
      if (goBtn) {
        goBtn.disabled = true;
        goBtn.textContent = '⏳ Geçiliyor…';
      }
    }
    let targetSeason = curS;
    let targetEp = (curE || 1) + 1;
    let epName = '';
    loading.classList.remove('hidden');
    let switchedNext = false;
    try {
      try {
        const curCacheKey = `${normSeriesIdKey(m, cleanTitle)}:${targetSeason}`;
        let curSeasonMeta = seasonMetaCache.get(curCacheKey) || null;
        if (!curSeasonMeta) {
          const sData = await api(`/api/rave/seasons?${buildQs({ id: m.id || '', tmdbId: m.tmdbId || '', title: cleanTitle, mediaType: 'tv', season: targetSeason })}`, { timeout: 6500 });
          if (sData) {
            const eps = Array.isArray(sData.episodes) ? sData.episodes : [];
            const seasons = Array.isArray(sData.seasons) ? sData.seasons : [];
            curSeasonMeta = { epCount: eps.length, hasNextSeason: seasons.some((s) => Number(s.season) === Number(targetSeason) + 1), episodes: eps, isFallback: Boolean(sData.isFallback) };
            seasonMetaCache.set(curCacheKey, curSeasonMeta);
          }
        }
        if (curSeasonMeta) {
          const isFallback = Boolean(curSeasonMeta.isFallback);
          const eps = Array.isArray(curSeasonMeta.episodes) ? curSeasonMeta.episodes : [];
          const foundEp = eps.find((x) => Number(x.episode) === targetEp);
          if (foundEp) {
            const rawName = String(foundEp.name || '').trim();
            const isRedundant = new RegExp(`^(?:${targetEp}\\.\\s*bölüm|bölüm\\s*${targetEp}|episode\\s*${targetEp})(?:\\s*\\([^)]*\\))?$`, 'i').test(rawName);
            epName = isRedundant ? '' : rawName;
          } else if (!isFallback && eps.length > 0 && targetEp === eps.length + 1) {
            if (curSeasonMeta.hasNextSeason) {
              targetSeason += 1;
              targetEp = 1;
              const nextSKey = `${normSeriesIdKey(m, cleanTitle)}:${targetSeason}`;
              let nextSMeta = seasonMetaCache.get(nextSKey) || null;
              if (!nextSMeta) {
                const s2 = await api(`/api/rave/seasons?${buildQs({ id: m.id || '', tmdbId: m.tmdbId || '', title: cleanTitle, mediaType: 'tv', season: targetSeason })}`, { timeout: 6500 });
                if (s2) {
                  const s2Eps = Array.isArray(s2.episodes) ? s2.episodes : [];
                  const s2Seasons = Array.isArray(s2.seasons) ? s2.seasons : [];
                  nextSMeta = { epCount: s2Eps.length, hasNextSeason: s2Seasons.some((s) => Number(s.season) === Number(targetSeason) + 1), episodes: s2Eps, isFallback: Boolean(s2.isFallback) };
                  seasonMetaCache.set(nextSKey, nextSMeta);
                }
              }
              if (nextSMeta) {
                const ep1 = (nextSMeta.episodes || []).find((x) => Number(x.episode) === 1);
                if (ep1?.name && !/^(?:1\.\s*bölüm|bölüm\s*1|episode\s*1)(?:\s*\([^)]*\))?$/i.test(ep1.name.trim())) {
                  epName = ep1.name.trim();
                }
              }
            } else {
              toast('🏁 Dizinin son bölümüne ulaşıldı');
              autoAdvancingKey = '';
              return;
            }
          }
        }
      } catch (e) { /* fallback to +1 */ }
      showOverlay(`⏭️ S${targetSeason}:B${targetEp} hazırlanıyor…`, 4500);
      if (manual) toast(`⏭️ S${targetSeason}:B${targetEp} bölümüne geçiliyor…`);
      const rawProvId = String(m.catalogProvider || m.provider || 'cinema').toLowerCase();
      const safeProvId = (rawProvId === 'youtube' || rawProvId === 'web' || rawProvId === 'hls' || rawProvId === 'mp4') ? 'cinema' : rawProvId;
      const prov = getProvider(safeProvId) || { id: 'cinema', name: 'Sinema & Dizi' };
      const rawSrcUrl = String(m.sourceUrl || '').trim();
      const safeSrcUrl = (/youtube\.com|youtu\.be|\/search\?|[-/]bolum|episode-|sezon-\d+/i.test(rawSrcUrl)) ? '' : rawSrcUrl;
      const safeOfficialUrl = String(m.officialUrl || '').trim();
      const cleanOrigTitle = String(m.originalTitle || cleanTitle).replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim() || cleanTitle;
      showOverlay(`⏭️ ${targetSeason}. Sezon ${targetEp}. Bölüm yükleniyor…`, 4000);
      const nextMedia = await resolveCatalogItem(
        {
          id: m.id || '',
          tmdbId: /^\d+$/.test(String(m.tmdbId || '')) ? String(m.tmdbId) : '',
          imdbId: m.imdbId || '',
        origLang: m.origLang || '',
          title: cleanTitle,
          seriesTitle: cleanTitle,
          originalTitle: cleanOrigTitle,
          origLang: String(m.origLang || ''),
          year: m.year || '',
          mediaType: 'tv',
          sourceUrl: safeSrcUrl,
          officialUrl: safeOfficialUrl,
          backdrop: m.thumbnail,
          poster: m.thumbnail,
        },
        prov,
        targetSeason,
        targetEp,
        epName,
        { applySavedResume: false },
      );
      if (destroyed || (state.mesh?.id || '') !== startRoomId) return;
      if (nextMedia) {
        const willSwitchNow = isLeader() || state.mesh?.playMode === 'cohost';
        switchedNext = willSwitchNow;
        nextEpBanner.classList.add('hidden');
        actions.pickMedia({
          ...nextMedia,
          id: nextMedia.id || m.id || '',
          tmdbId: nextMedia.tmdbId || m.tmdbId || '',
          imdbId: nextMedia.imdbId || m.imdbId || '',
          origLang: nextMedia.origLang || m.origLang || '',
          catalogProvider: (nextMedia.catalogProvider && nextMedia.catalogProvider !== 'youtube') ? nextMedia.catalogProvider : safeProvId,
          mediaType: 'tv',
          season: targetSeason,
          episode: targetEp,
          currentTime: 0,
          meshStatePosition: 0,
          seriesTitle: cleanTitle,
          originalTitle: nextMedia.originalTitle || cleanOrigTitle,
          sourceUrl: nextMedia.sourceUrl || safeSrcUrl || '',
          officialUrl: nextMedia.officialUrl || safeOfficialUrl || '',
        });
      } else {
        autoAdvancingKey = '';
        const goBtn = nextEpBanner.querySelector('.next-ep-go');
        if (goBtn) {
          goBtn.disabled = false;
          goBtn.textContent = '▶ Hemen Geç';
        }
        toast('⚠️ Sonraki bölüm kaynağı bulunamadı');
      }
    } finally {
      if (!switchedNext) loading.classList.add('hidden');
      setNextEpBusy(false);
      setTimeout(() => { if (autoAdvancingKey === curKey) autoAdvancingKey = ''; }, 3000);
    }
  }
  const closeMenu = () => {
    currentMenuView = '';
    delete menu.dataset.view;
    delete frame.dataset.menuView;
    if (subCue.dataset.previewSample === '1') {
      delete subCue.dataset.previewSample;
      subCue.textContent = '';
      host.adapter?.subs?.onTimeUpdate?.(position(), true);
      if (!subCue.textContent) subOverlay.classList.add('hidden');
    }
    menu.classList.add('hidden');
    menuBackdrop.classList.add('hidden');
    frame.classList.remove('menu-open');
    if (typeof document !== 'undefined') document.body?.classList.remove('ctl-menu-open');
  };
  const onDocMenuOutside = (e) => {
    if (menu.classList.contains('hidden')) return;
    const t = e.target;
    if (t && (menu.contains(t) || menuBackdrop.contains(t) || t.closest?.('#ctl-sub-btn, #ctl-gear, #ctl-speed-btn, #ctl-quality-badge, #ctl-sub-pill, #ctl-nf-episodes, #ctl-nf-prev-ep'))) {
      return;
    }
    closeMenu();
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', onDocMenuOutside, { passive: true });
    document.addEventListener('focusin', onDocMenuOutside, { passive: true });
  }
  const closeNfModal = () => {
    nfModalRoot.replaceChildren();
    frame.classList.remove('menu-open');
    if (typeof document !== 'undefined') document.body?.classList.remove('ctl-menu-open');
  };
  const closeAllMenusAndModals = () => {
    closeMenu();
    closeNfModal();
  };
  if (typeof window !== 'undefined') {
    window.__vortexCloseControlsMenu = closeAllMenusAndModals;
  }

  const rippleLeft = h('div', { class: 'ctl-seek-ripple left hidden' },
    h('div', { class: 'seek-ripple-body' },
      h('span', { class: 'seek-ripple-icon' }, '⏪'),
      h('span', { class: 'seek-ripple-text' }, '10 sn'),
    ),
  );
  const rippleRight = h('div', { class: 'ctl-seek-ripple right hidden' },
    h('div', { class: 'seek-ripple-body' },
      h('span', { class: 'seek-ripple-icon' }, '⏩'),
      h('span', { class: 'seek-ripple-text' }, '10 sn'),
    ),
  );

  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;
  let lastTouchEndAt = 0;
  let isSwiping = false;
  let swipeMode = null;
  let startVolume = 80;
  let startBrightness = currentBrightness;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let tapTimer = null;
  let accumulatedSeek = 0;
  let rippleTimer = null;

  const triggerSeekRipple = (dir, totalSec) => {
    const el = dir === 'left' ? rippleLeft : rippleRight;
    const other = dir === 'left' ? rippleRight : rippleLeft;
    other.classList.add('hidden');
    el.querySelector('.seek-ripple-text').textContent = `${Math.abs(totalSec)} sn`;
    el.classList.remove('hidden');
    el.classList.remove('animate');
    void el.offsetWidth;
    el.classList.add('animate');
    clearTimeout(rippleTimer);
    rippleTimer = setTimeout(() => {
      el.classList.add('hidden');
      el.classList.remove('animate');
      accumulatedSeek = 0;
    }, 800);
  };

  const centerPlayBtn = h('button', {
    type: 'button',
    class: 'ctl-center-play',
    id: 'ctl-center-play',
    'aria-label': 'Oynat / Duraklat',
    ...tapProps(() => {
      const isTouchDev = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
      if (isTouchDev && Date.now() - lastUiRevealAt < 240) return;
      togglePlayPause();
    }, { noAutoReveal: true }),
  }, ico('play'));
  const centerHud = h('div', { class: 'ctl-center-hud', id: 'ctl-center-hud' }, centerPlayBtn);
  const mid = h('div', { class: 'ctl-mid' }, centerHud);

  mid.addEventListener('touchstart', (e) => {
    touchStartTime = Date.now();
    if (!e.touches || e.touches.length !== 1) return;
    if (e.target?.closest?.('button, input')) return;
    const t = e.touches[0];
    touchStartX = t.clientX;
    touchStartY = t.clientY;
    isSwiping = false;
    swipeMode = null;
    const rawHostVol = Number(host.volume);
    startVolume = isActuallyMuted() ? 0 : (Number.isFinite(rawHostVol) ? Math.max(0, Math.min(200, rawHostVol)) : 80);
    startBrightness = currentBrightness;
  }, { passive: true });

  mid.addEventListener('touchmove', (e) => {
    if (!e.touches || e.touches.length !== 1) return;
    if (e.target?.closest?.('button, input')) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartX;
    const dy = t.clientY - touchStartY;
    const rect = frame.getBoundingClientRect();
    if (!isSwiping && Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx) * 1.3) {
      isSwiping = true;
      clearTimeout(tapTimer);
      const relX = touchStartX - rect.left;
      swipeMode = relX < rect.width * 0.5 ? 'brightness' : 'volume';
    }
    if (isSwiping) {
      if (e.cancelable) e.preventDefault();
      const deltaPct = -(dy / (rect.height * 0.75)) * 100;
      if (swipeMode === 'volume') {
        setRealVolume(startVolume + deltaPct, { showHud: true });
      } else if (swipeMode === 'brightness') {
        setBrightness(startBrightness + deltaPct, { showHud: true });
      }
    }
  }, { passive: false });

  mid.addEventListener('touchend', (e) => {
    const nowTouchEnd = Date.now();
    touchStartTime = nowTouchEnd;
    lastTouchEndAt = nowTouchEnd;
    e.stopPropagation();
    if (e.target?.closest?.('button, input')) {
      revealControls(4500);
      return;
    }
    if (isSwiping) {
      isSwiping = false;
      swipeMode = null;
      return;
    }
    const t = e.changedTouches ? e.changedTouches[0] : e;
    const dx = Math.abs(t.clientX - touchStartX);
    const dy = Math.abs(t.clientY - touchStartY);
    if (dx > 25 || dy > 25) return;

    const now = Date.now();
    const rect = frame.getBoundingClientRect();
    const tapX = t.clientX - rect.left;
    const ratio = tapX / rect.width;

    if ((host.autoplayBlocked || (isActuallyMuted() && !host.userMuted && Number(host.volume) > 0)) && menu.classList.contains('hidden')) {
      syncUnlockAudioOnly();
      revealControls(4200);
      update();
      return;
    }
    if (now - lastTapTime < 300 && Math.abs(t.clientX - lastTapX) < 70 && Math.abs(t.clientY - lastTapY) < 70) {
      clearTimeout(tapTimer);
      lastTapTime = 0;
      if (ratio < 0.38) {
        if (!isLeader()) { toast('Videoyu yalnızca oda başkanı sarabilir'); return; }
        try { navigator.vibrate?.(12); } catch (_) {}
        accumulatedSeek = (accumulatedSeek <= 0 ? accumulatedSeek : 0) - 10;
        seekStep(-10);
        triggerSeekRipple('left', accumulatedSeek);
        revealControls(4500);
      } else if (ratio > 0.62) {
        if (!isLeader()) { toast('Videoyu yalnızca oda başkanı sarabilir'); return; }
        try { navigator.vibrate?.(12); } catch (_) {}
        accumulatedSeek = (accumulatedSeek >= 0 ? accumulatedSeek : 0) + 10;
        seekStep(10);
        triggerSeekRipple('right', accumulatedSeek);
        revealControls(4500);
      } else {
        toggleFullscreen();
      }
    } else {
      lastTapTime = now;
      lastTapX = t.clientX;
      lastTapY = t.clientY;
      clearTimeout(tapTimer);
      tapTimer = setTimeout(() => {
        if (!menu.classList.contains('hidden')) { closeMenu(); return; }
        if (controls.classList.contains('ui-active') && Date.now() - lastUiRevealAt > 320) {
          hideControlsNow();
        } else {
          revealControls(4500);
        }
      }, 220);
    }
  }, { passive: true });

  let desktopClickTimer = null;
  mid.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target?.closest?.('button, input')) return;
    if (e.pointerType === 'touch' || e.pointerType === 'pen' || Date.now() - Math.max(touchStartTime, lastAnyTouchAt) < 2200 || window.matchMedia?.('(hover: none), (pointer: coarse)')?.matches) return;
    if (!menu.classList.contains('hidden')) { closeMenu(); return; }
    if ((isActuallyMuted() && !host.userMuted) || !unmute.classList.contains('hidden')) { doUnlockAudio(); return; }
    clearTimeout(desktopClickTimer);
    const wasVisibleBeforeClick = controls.classList.contains('ui-active') && Date.now() - lastUiRevealAt > 450;
    desktopClickTimer = setTimeout(() => {
      if (!isLeader()) {
        if (wasVisibleBeforeClick) hideControlsNow();
        else revealControls(4500);
        return;
      }
      togglePlayPause();
    }, 200);
  });
  mid.addEventListener('dblclick', (e) => {
    if (e.pointerType === 'touch' || e.pointerType === 'pen' || Date.now() - Math.max(touchStartTime, lastAnyTouchAt) < 2200 || window.matchMedia?.('(hover: none), (pointer: coarse)')?.matches) return;
    e.stopPropagation();
    clearTimeout(desktopClickTimer);
    toggleFullscreen();
  });
  const miniTitle = h('span', { class: 'mini-player-title' }, 'Canlı Oda');
  const miniMicBtn = h('button', {
    type: 'button',
    class: 'mini-player-btn mic hidden',
    title: 'Mikrofonu Aç / Kapat',
    'aria-label': 'Mikrofonu Aç / Kapat',
    onclick: (e) => {
      e.stopPropagation();
      if (!ctx.voice?.micOn) {
        const vMode = state.mesh?.voipMode || 'all';
        const meP = (state.mesh?.participants || []).find((x) => x && x.id === state.clientId);
        const hasVoipPriv = isHostOnly() || (state.mesh?.co_hosts || []).includes(state.clientId) || Boolean(meP?.isCoHost);
        if (vMode === 'off') {
          toast('Bu odada sesli sohbet kapalı');
          return;
        }
        if (vMode === 'leader' && !hasVoipPriv) {
          toast('Bu odada yalnızca oda lideri konuşabilir');
          return;
        }
        if (vMode === 'stage' && !hasVoipPriv && !meP?.isStageSpeaker) {
          toast("🎤 Sahne Modu açık — konuşmak için '✋ Söz İste' butonunu kullanın");
          return;
        }
      }
      ctx.voice?.toggleMic?.().then?.(() => update()).catch?.(() => {});
    },
  }, '🎙️');
  const miniBar = h('div', {
    class: 'mini-player-bar',
    onclick: (e) => {
      e.stopPropagation();
      window.vortexRestoreRoom?.();
    },
  },
    h('div', { class: 'mini-player-meta' },
      h('span', { class: 'mini-player-dot' }),
      miniTitle),
    h('div', { class: 'mini-player-actions' },
      miniMicBtn,
      h('button', {
        type: 'button',
        class: 'mini-player-btn expand',
        title: 'Odaya Dön',
        onclick: (e) => { e.stopPropagation(); window.vortexRestoreRoom?.(); },
      }, '⤢ Odaya Dön'),
      h('button', {
        type: 'button',
        class: 'mini-player-btn close',
        title: 'Odadan Çık',
        onclick: (e) => { e.stopPropagation(); window.vortexCloseMinimizedRoom?.(); },
      }, '✕')));

  const syncPill = h('div', { class: 'ctl-sync-pill', id: 'ctl-sync-pill', title: 'Canlı oda senkronizasyon durumu' }, syncDot, syncText);
  const embedTouchHudBtn = h('button', {
    type: 'button',
    class: 'btn embed-touch-hud-btn hidden',
    id: 'ctl-embed-hud-btn',
    'aria-label': 'Kontroller',
    title: 'Oynatıcı Kontrolleri ve Ayarlar',
    ...tapProps(() => toggleMenu('list')),
  }, ico('settings'), h('span', { class: 'embed-hud-lbl' }, 'Kontroller'));
  const fsReactions = h('div', { class: 'ctl-fs-reactions', 'aria-label': 'Tam Ekran Tepkiler' },
    ...['❤️', '😂', '🔥', '👏', '😮'].map((em) => h('button', {
      type: 'button',
      class: 'react-emoji-btn ctl-fs-react-btn',
      title: `Tepki: ${em}`,
      'aria-label': `Tepki ${em}`,
      ...tapProps(() => { unlockSfxAudio(); actions.reaction(em); }),
    }, em)));
  const volWrap = h('div', { class: `vol-wrap ${isIosFixedVol() ? 'is-fixed-vol' : ''}`.trim() }, volBtn, volRange);
  const barRow = h('div', { class: 'ctl-bar-row' },
    h('div', { class: 'ctl-cluster-left' }, playBtn, back10Btn, fwd10Btn, volWrap, time),
    h('div', { class: 'ctl-spacer' }),
    h('div', { class: 'ctl-cluster-right' }, fsReactions, nfStripPill, gearBtn, theaterBtn, fsBtn));
  const controls = h('div', { class: 'controls' },
    h('div', { class: 'ctl-top' },
      h('div', { class: 'ctl-top-left' }, h('div', { class: 'ctl-info' }, title)),
      h('div', { class: 'ctl-top-right' }, qualityBadge, syncPill, pipBtn, fitBtn, castBtn, snapBtn, skipBtn, breakTopBtn)),
    mid,
    h('div', { class: 'ctl-bottom' }, timeline, barRow),
    menu);
  frame.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'touch' || e.pointerType === 'pen') return;
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
    revealControls(3000);
  }, { passive: true });
  frame.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || e.pointerType === 'pen') return;
    if (!e.pointerType && window.matchMedia?.('(hover: none), (pointer: coarse)')?.matches) return;
    if (Date.now() - Math.max(touchStartTime, lastAnyTouchAt) < 450 || Date.now() - lastLayoutShiftAt < 250) return;
    if (lastMouseX < 0) {
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
      revealControls(2600);
      return;
    }
    const minMove = controls.classList.contains('ui-active') ? 6 : 2;
    if (Math.hypot(e.clientX - lastMouseX, e.clientY - lastMouseY) < minMove) return;
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
    revealControls(2600);
  }, { passive: true });
  frame.addEventListener('pointerleave', () => {
    lastMouseX = -1;
    lastMouseY = -1;
  }, { passive: true });
  controls.addEventListener('pointerdown', (e) => {
    if (e.target?.closest?.('.ctl-top, .ctl-bottom, .ctl-menu, .ctl-center-play, .ctl-center-side')) {
      revealControls(4500);
    }
  }, { passive: true });
  frame.addEventListener('touchend', () => {
    if (host.adapter && !host.adapter.caps?.overlayClicks) return;
    if (!controls.classList.contains('ui-active') && !controls.classList.contains('show')) {
      revealControls(4500);
    }
  }, { passive: true });
  frame.addEventListener('click', () => {
    if (Date.now() - lastTouchEndAt < 500) return;
    if (host.adapter && !host.adapter.caps?.overlayClicks) return;
    if (!controls.classList.contains('ui-active') && !controls.classList.contains('show')) {
      revealControls(4500);
    }
  }, { passive: true });
  frame.addEventListener('dblclick', (e) => {
    if (e.target?.closest?.('button, input, .ctl-top, .ctl-bottom, .ctl-menu')) return;
    if (e.pointerType === 'touch' || e.pointerType === 'pen' || Date.now() - Math.max(touchStartTime, lastAnyTouchAt) < 2200 || window.matchMedia?.('(hover: none), (pointer: coarse)')?.matches) return;
    clearTimeout(desktopClickTimer);
    toggleFullscreen();
  });
  const musicSpectrumCanvas = h('canvas', { class: 'wl-music-spectrum hidden', width: '240', height: '44', 'aria-hidden': 'true' });
  let musicSpecRaf = 0;
  const stopMusicSpectrum = () => {
    if (musicSpecRaf) { cancelAnimationFrame(musicSpecRaf); musicSpecRaf = 0; }
    musicSpectrumCanvas.classList.add('hidden');
  };
  const syncMusicSpectrum = () => {
    const m = state.mesh?.media;
    const v = host.adapter?.video;
    if (destroyed || document.hidden || !m?.isMusic || !v || v.paused || v.ended) {
      stopMusicSpectrum();
      return;
    }
    const analyser = getElementAnalyser(v);
    if (!analyser) {
      stopMusicSpectrum();
      return;
    }
    musicSpectrumCanvas.classList.remove('hidden');
    if (musicSpecRaf) return;
    const ctx2d = musicSpectrumCanvas.getContext('2d');
    if (!ctx2d) return;
    const bins = new Uint8Array(analyser.frequencyBinCount);
    let lastDraw = 0;
    const drawFrame = (ts) => {
      musicSpecRaf = 0;
      const curM = state.mesh?.media;
      const curV = host.adapter?.video;
      if (destroyed || document.hidden || !curM?.isMusic || !curV || curV.paused || curV.ended) {
        stopMusicSpectrum();
        return;
      }
      if (ts - lastDraw >= 33) {
        lastDraw = ts;
        analyser.getByteFrequencyData(bins);
        const w = musicSpectrumCanvas.width;
        const hgt = musicSpectrumCanvas.height;
        ctx2d.clearRect(0, 0, w, hgt);
        const barCount = Math.min(24, bins.length);
        const barW = Math.floor(w / barCount) - 3;
        for (let i = 0; i < barCount; i++) {
          const vNorm = (bins[i] || 0) / 255;
          const bh = Math.max(3, Math.round(vNorm * (hgt - 4)));
          ctx2d.fillStyle = i % 2 === 0 ? 'rgba(56, 189, 248, 0.85)' : 'rgba(139, 92, 246, 0.85)';
          ctx2d.fillRect(i * (barW + 3) + 1, hgt - bh, barW, bh);
        }
      }
      musicSpecRaf = requestAnimationFrame(drawFrame);
    };
    musicSpecRaf = requestAnimationFrame(drawFrame);
  };

  frame.prepend(stageBackdrop, ambilightCanvas);
  frame.append(brightnessVeil, musicSpectrumCanvas, empty, loading, danmakuLayer, cinemaSeatsBar, subOverlay, rippleLeft, rippleRight, embedTouchHudBtn, controls, nfModalRoot, skipIntroBtn, nextEpBanner, breakBanner, miniBar, errorBox, unmute, overlayMsg);

  // v321: Drag-and-drop external .srt / .vtt subtitle file directly onto video frame
  frame.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes?.('Files')) {
      e.preventDefault();
      frame.classList.add('wl-sub-drop-hover');
    }
  });
  frame.addEventListener('dragleave', () => frame.classList.remove('wl-sub-drop-hover'));
  frame.addEventListener('drop', async (e) => {
    frame.classList.remove('wl-sub-drop-hover');
    const files = Array.from(e.dataTransfer?.files || []);
    const subFile = files.find((f) => /\.(?:srt|vtt|ass|ssa)$/i.test(String(f.name || '')));
    if (!subFile) return;
    e.preventDefault();
    e.stopPropagation();
    if (host.adapter?.subs?.loadLocalSubtitleFile) {
      try {
        await host.adapter.subs.loadLocalSubtitleFile(subFile);
        showOverlay(`💬 Harici altyazı yüklendi: ${subFile.name}`, 2400);
        update();
      } catch (_) {
        toast('Altyazı dosyası okunamadı.');
      }
    } else {
      toast('Harici altyazı yalnızca doğrudan video oynatıcısında desteklenir.');
    }
  });

  const onKeyDown = (e) => {
    if (document.body.classList.contains('mesh-minimized')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable || document.querySelector('.popup-backdrop')) return;
    if (e.key === 'Escape') {
      if (nfModalRoot.childElementCount > 0) { e.preventDefault(); closeNfModal(); return; }
      if (!menu.classList.contains('hidden')) { e.preventDefault(); closeMenu(); return; }
      const toolsPop = document.getElementById('chat-tools-popover');
      if (toolsPop && !toolsPop.classList.contains('hidden')) { e.preventDefault(); toolsPop.classList.add('hidden'); document.getElementById('btn-chat-tools')?.classList.remove('active'); return; }
      const gifPop = document.querySelector('#mesh-root .gif-panel:not(.hidden)');
      if (gifPop) { e.preventDefault(); gifPop.classList.add('hidden'); return; }
      const qZone = document.getElementById('chat-access-zone');
      if (qZone && !qZone.classList.contains('hidden')) { e.preventDefault(); qZone.classList.add('hidden'); document.getElementById('btn-discord-share-toggle')?.classList.remove('on'); return; }
      if (state.view?.left && state.view.left !== 'Collapsed') { e.preventDefault(); setView('left', 'Collapsed'); ctx.layout?.update?.(); return; }
      if (state.view?.right && state.view.right !== 'Collapsed') { e.preventDefault(); setView('right', 'Collapsed'); ctx.layout?.update?.(); return; }
      if (isFullscreenActive()) { e.preventDefault(); toggleFullscreen(); return; }
      return;
    }
    if (nfModalRoot.childElementCount > 0) return;
    if (e.key === ' ' && (tag === 'button' || tag === 'select' || tag === 'a')) return;
    if (e.key === ' ' || e.key === 'k') {
      e.preventDefault();
      togglePlayPause();
      revealControls();
    }
    else if (e.key === 'ArrowLeft' || e.key === 'j' || e.key === 'J') {
      e.preventDefault();
      seekStep(-10);
    }
    else if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') {
      e.preventDefault();
      seekStep(10);
    }
    else if (/^[0-9]$/.test(e.key)) {
      if (!isLeader()) {
        e.preventDefault();
        toast('Videoyu yalnızca oda kurucusu veya ortak sunucu sarabilir');
        return;
      }
      const dur = duration();
      if (dur > 10 && canSeekNow()) {
        e.preventDefault();
        const pct = Number(e.key) * 10;
        const target = Math.max(0, Math.min(dur - 1, (dur * pct) / 100));
        actions.seek(target);
        showOverlay(`⏩ %${pct} (${fmtTime(target)})`, 1200);
        revealControls();
      }
    }
    else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (e.shiftKey) setBrightness(currentBrightness + 10, { showHud: true });
      else setRealVolume((isActuallyMuted() ? 0 : Number(host.volume ?? 80)) + 5, { showHud: true });
    }
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (e.shiftKey) setBrightness(currentBrightness - 10, { showHud: true });
      else setRealVolume((isActuallyMuted() ? 0 : Number(host.volume ?? 80)) - 5, { showHud: true });
    }
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFullscreen(); }
    else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); togglePiP(); }
    else if (e.key === 't' || e.key === 'T') { e.preventDefault(); ctx.toggleTheaterMode?.(); }
    else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); if (isActuallyMuted()) doUnlockAudio(); else { host.setMuted(true, true); update(); } }
    else if (e.key === 'v' || e.key === 'V') { e.preventDefault(); miniMicBtn.click(); }
    else if (e.key === '[' || e.key === '{' || e.key === 'z' || e.key === 'Z' || e.key === ',') {
      e.preventDefault();
      const isFast = e.key === '{' || (e.key === '[' && e.shiftKey);
      const step = isFast ? -5.0 : (e.key === ',' ? -0.2 : -0.5);
      const off = host.adapter?.subs?.setSubtitleOffset?.(step);
      if (typeof off === 'number') {
        showOverlay(`⏱️ Altyazı Senkronu: ${off >= 0 ? '+' : ''}${off} sn (Kısayol: [ / ] ${isFast ? '· İleri Kademe' : ''})`, 1500);
      }
      revealControls();
    }
    else if (e.key === ']' || e.key === '}' || e.key === 'x' || e.key === 'X' || e.key === '.') {
      e.preventDefault();
      const isFast = e.key === '}' || (e.key === ']' && e.shiftKey);
      const step = isFast ? 5.0 : (e.key === '.' ? 0.2 : 0.5);
      const off = host.adapter?.subs?.setSubtitleOffset?.(step);
      if (typeof off === 'number') {
        showOverlay(`⏱️ Altyazı Senkronu: ${off >= 0 ? '+' : ''}${off} sn (Kısayol: [ / ] ${isFast ? '· İleri Kademe' : ''})`, 1500);
      }
      revealControls();
    }
    else if (pttEnabled && e.code === 'Backquote' && !e.repeat) {
      e.preventDefault();
      if (!pttHeld && ctx.voice && !ctx.voice.micOn) {
        pttHeld = true;
        ctx.voice.toggleMic?.().then?.(() => {
          if (!pttHeld && ctx.voice?.micOn) {
            ctx.voice.toggleMic?.().then?.(() => update()).catch?.(() => {});
          } else {
            update();
          }
        }).catch?.(() => {});
        showOverlay('🎙️ Bas-Konuş Aktif', 900);
      }
      return;
    }
    else if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
      e.preventDefault();
      openShortcutsModal();
    }
    else if (e.key === '\\' || e.key === 'c' || e.key === 'C') {
      e.preventDefault();
      host.adapter?.subs?.setSubtitleOffset?.(0, true);
      host.adapter?.subs?.setSubtitleFpsScale?.(1.0);
      showOverlay('⏱️ Altyazı Senkronu Sıfırlandı (0.0 sn)', 1500);
      revealControls();
    }
  };
  window.addEventListener('keydown', onKeyDown);
  const onKeyUp = (e) => {
    if (pttEnabled && pttHeld && e.code === 'Backquote') {
      pttHeld = false;
      if (ctx.voice?.micOn) ctx.voice.toggleMic?.().then?.(() => update()).catch?.(() => {});
    }
  };
  window.addEventListener('keyup', onKeyUp);

  // Timeline seek & drag scrubbing (leader only — Rave timeline-container-non-leader hides the knob).
  let scrubbing = false;
  let lastScrubTarget = NaN;
  const seekFromEvent = (e, commit = true) => {
    const d = duration();
    if (!d || !canSeekNow()) return;
    const r = timeline.getBoundingClientRect();
    const isRotated = r.height > r.width;
    const hasCoords = Number.isFinite(e?.clientX) && Number.isFinite(e?.clientY) && (e.clientX !== 0 || e.clientY !== 0);
    const ratio = hasCoords
      ? (isRotated
        ? Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 1)))
        : Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1))))
      : (Number.isFinite(lastScrubTarget) ? Math.max(0, Math.min(1, lastScrubTarget / d)) : 0);
    const target = ratio * d;
    lastScrubTarget = target;
    cur.style.width = `${ratio * 100}%`;
    knob.style.left = `${ratio * 100}%`;
    time.textContent = `${fmtTime(target)} / ${fmtTime(d)}`;
    if (commit) actions.seek(target);
  };
  timeline.addEventListener('pointerdown', (e) => {
    if (!canSeekNow()) {
      e.stopPropagation();
      toast(state.mesh?.curated ? '7/24 canlı yayın akışı ileri/geri sarılamaz' : 'Videoyu yalnızca oda başkanı sarabilir');
      return;
    }
    if (!duration()) return;
    e.stopPropagation();
    scrubbing = true;
    frame.classList.add('scrubbing');
    try { timeline.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    seekFromEvent(e, false);
  });
  const updateSeekPreview = (e) => {
    const d = duration();
    if (!d) { seekPreview.classList.add('hidden'); return; }
    const r = timeline.getBoundingClientRect();
    const isRotated = r.height > r.width;
    const ratio = isRotated
      ? Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 1)))
      : Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1)));
    const target = ratio * d;
    seekPreview.classList.remove('hidden');
    seekPreview.style.left = `${Math.max(8, Math.min(92, ratio * 100))}%`;
    const realChapters = Array.isArray(state.mesh?.media?.chapters) ? state.mesh.media.chapters : [];
    const hitChap = realChapters.find((ch) => Number.isFinite(ch?.start) && target >= ch.start && (!ch.end || target < ch.end));
    seekPreviewChapter.textContent = hitChap?.title || '';
    seekPreviewChapter.classList.toggle('hidden', !hitChap?.title);
    seekPreviewTime.textContent = `${fmtTime(target)} / ${fmtTime(d)}`;
    const subsObj = host.adapter?.subs;
    const adjTarget = subsObj ? ((target * (subsObj.fpsScale || 1.0)) - (subsObj.offsetSec || 0)) : target;
    const cueAt = subsObj?.findCueAt?.(subsObj.subCues || [], adjTarget);
    seekPreviewSub.textContent = cueAt?.text ? `"${cueAt.text.slice(0, 48)}"` : '';
  };
  timeline.addEventListener('pointermove', (e) => {
    updateSeekPreview(e);
    if (!scrubbing) return;
    seekFromEvent(e, false);
  });
  timeline.addEventListener('pointerleave', () => {
    if (!scrubbing) seekPreview.classList.add('hidden');
  });
  let lastScrubEndedAt = 0;
  const endScrub = (e) => {
    if (!scrubbing) return;
    scrubbing = false;
    frame.classList.remove('scrubbing');
    seekPreview.classList.add('hidden');
    lastScrubEndedAt = Date.now();
    try { timeline.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (e?.type === 'pointercancel' && Number.isFinite(lastScrubTarget)) {
      actions.seek(lastScrubTarget);
      return;
    }
    seekFromEvent(e, true);
  };
  timeline.addEventListener('pointerup', endScrub);
  timeline.addEventListener('pointercancel', endScrub);
  timeline.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!canSeekNow()) {
      toast(state.mesh?.curated ? '7/24 canlı yayın akışı ileri/geri sarılamaz' : 'Videoyu yalnızca oda başkanı sarabilir');
      return;
    }
    if (Date.now() - lastScrubEndedAt < 380) return;
    seekFromEvent(e, true);
  });

  const duration = () => Number(host.adapter?.getDuration?.() || state.mesh?.media?.duration || 0);
  const position = () => (host.adapter ? host.adapter.getTime() : 0);

  let lastSeatsSig = null;
  function renderCinemaSeats() {
    const parts = Array.isArray(state.mesh?.participants) ? state.mesh.participants : [];
    const hasMedia = Boolean(state.mesh?.media && (state.mesh.media.url || state.mesh.media.videoId));
    if (!hasMedia || !parts.length) {
      if (lastSeatsSig === '') return;
      lastSeatsSig = '';
      cinemaSeatsBar.classList.remove('has-seats');
      cinemaSeatsBar.classList.add('hidden');
      return;
    }
    const now = Date.now();
    const visibleParts = [];
    let hasEmojiPop = false;
    const sigParts = [];
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i];
      const uName = String(p.name || 'Misafir');
      const reactObj = seatReactions.get(uName);
      const activeEmoji = (reactObj && now - reactObj.at < 2600) ? reactObj.emoji : '';
      const isSpeaking = Boolean(p.speaking || (p.id === state.clientId && ctx.voice?.selfSpeaking));
      if (!activeEmoji && !isSpeaking) continue;
      const isRoomHost = Boolean(p.isHost || p.id === state.mesh?.hostId || p.id === state.mesh?.leaderId);
      if (activeEmoji) hasEmojiPop = true;
      visibleParts.push({ p, uName, activeEmoji, isSpeaking, isRoomHost });
      sigParts.push(`${p.id || uName}:${isSpeaking ? 1 : 0}:${isRoomHost ? 1 : 0}:${activeEmoji}`);
      if (visibleParts.length >= 6) break;
    }
    const showSeats = Boolean(visibleParts.length >= 2 || hasEmojiPop);
    const nextSig = showSeats ? sigParts.join('|') : '';
    if (nextSig === lastSeatsSig) return;
    lastSeatsSig = nextSig;
    if (!showSeats) {
      cinemaSeatsBar.classList.remove('has-seats');
      cinemaSeatsBar.classList.add('hidden');
      return;
    }
    cinemaSeatsBar.classList.add('has-seats');
    cinemaSeatsBar.classList.remove('hidden');
    fill(
      cinemaSeatsBar,
      ...visibleParts.map(({ p, uName, activeEmoji, isSpeaking, isRoomHost }) => h(
        'div',
        {
          class: `cinema-seat ${isSpeaking ? 'is-speaking' : ''} ${isRoomHost ? 'is-host' : ''}`,
          'data-seat-user': uName,
          title: `${uName}${isRoomHost ? ' (Oda Başkanı)' : ''}${isSpeaking ? ' · Konuşuyor' : ''}`,
        },
        activeEmoji ? h('div', { class: 'seat-emoji-pop' }, activeEmoji) : null,
        h('div', { class: 'seat-avatar-wrap' },
          avatar(p, 24),
          isRoomHost ? h('span', { class: 'seat-crown' }, '👑') : null,
        ),
        h('span', { class: 'seat-name' }, uName.slice(0, 10)),
      )),
    );
  }

  let smoothPos = 0;
  let smoothMediaSig = '';
  let lastProgressSavedAt = 0;

  function tick() {
    const d = duration();
    const vAct = host.adapter?.video;
    const isBrokenNoStream = Boolean(vAct && vAct.readyState === 0 && (vAct.networkState === 3 || !errorBox.classList.contains('hidden')));
    const rawPos = isBrokenNoStream ? 0 : Math.min(position(), d || Infinity);
    const mSig = `${state.mesh?.media?.tmdbId || state.mesh?.media?.id || state.mesh?.media?.url || ''}:${state.mesh?.media?.season || 0}:${state.mesh?.media?.episode || 0}`;
    if (mSig !== smoothMediaSig) {
      smoothMediaSig = mSig;
      smoothPos = rawPos;
    }
    const recentSeekActive = Boolean(
      (host.adapter?.lastSeekAt && Date.now() - host.adapter.lastSeekAt < 12000)
      || (ctx?.lastSeekAt && Date.now() - ctx.lastSeekAt < 12000)
    );
    const isStalledOrSeeking = Boolean(host.loading || vAct?.seeking || host.adapter?.isBuffering?.() || (vAct && vAct.readyState < 3 && !vAct.paused));
    let p = rawPos;
    if (!scrubbing && !recentSeekActive && isStalledOrSeeking && rawPos < smoothPos && (smoothPos - rawPos) < 25) {
      p = smoothPos;
    } else {
      smoothPos = rawPos;
    }
    const videoRendered = Boolean(vAct && vAct.videoWidth > 0 && vAct.readyState >= 2 && !host.loading && !host.adapter?.isMusic);
    if (videoRendered && !vAct.seeking && vAct.readyState >= 3) {
      if (!loading.classList.contains('hidden')) loading.classList.add('hidden');
    } else if (
      !videoRendered
      && vAct
      && !host.adapter?.isMusic
      && !vAct.ended
      && errorBox.classList.contains('hidden')
      && unmute.classList.contains('hidden')
      && !host.autoplayBlocked
      && !host.isPiP?.()
      && (host.loading || host.adapter?.wantPlaying !== false)
    ) {
      // v304: Never leave the stage as a blank dark backdrop without a visible loading indicator while frames are still decoding/buffering.
      if (loading.classList.contains('hidden')) loading.classList.remove('hidden');
    }
    if (frame.classList.contains('wl-video-live') !== videoRendered) frame.classList.toggle('wl-video-live', videoRendered);
    if (stageBackdrop.classList.contains('hidden') !== videoRendered) stageBackdrop.classList.toggle('hidden', videoRendered);
    if (stageBackdrop.classList.contains('is-hero-cover')) stageBackdrop.classList.remove('is-hero-cover');
    const controlsVisible = controls.classList.contains('show') || controls.classList.contains('ui-active') || frame.classList.contains('menu-open');
    if (!document.hidden && (controlsVisible || scrubbing)) {
      if (!scrubbing) {
        const pct = d ? (p / d) * 100 : 0;
        const pctStr = `${pct.toFixed(2)}%`;
        const pctRound = String(Math.round(pct));
        if (pctStr !== lastTickPctStr) {
          lastTickPctStr = pctStr;
          cur.style.width = pctStr;
          knob.style.left = pctStr;
        }
        const timeLabel = host.adapter?.caps.live ? 'CANLI' : `${fmtTime(p)} / ${fmtTime(d)}`;
        if (timeLabel !== lastTickTimeLabel) {
          lastTickTimeLabel = timeLabel;
          if (time.textContent !== timeLabel) time.textContent = timeLabel;
          timeline.setAttribute('aria-valuetext', timeLabel);
        }
        if (pctRound !== lastTickPctRound) {
          lastTickPctRound = pctRound;
          timeline.setAttribute('aria-valuenow', pctRound);
        }
      }
      const bufStr = d ? `${Math.min(100, ((host.adapter?.getBuffered?.() || 0) / d) * 100).toFixed(1)}%` : '0%';
      if (bufStr !== lastTickBufStr) {
        lastTickBufStr = bufStr;
        buf.style.width = bufStr;
      }
    }
    updateUnmuteVisibility();
    renderCinemaSeats();
    const m = state.mesh?.media;
    if (m && !state.mesh?.curated && !m.isMusic && !m.live && !host.adapter?.caps?.live && !(host.adapter?.initialSeekPending > 3) && p > 12 && d > 45 && Date.now() - lastProgressSavedAt > 15000) {
      lastProgressSavedAt = Date.now();
      saveWatchProgress({ ...m, poster: m.poster || thumbFor(m) || m.thumbnail || '' }, p, d);
    }
    // v321: A-B Loop enforcement & Sleep Timer (episode-end pause)
    if (abLoopA !== null && abLoopB !== null && p >= abLoopB && abLoopB > abLoopA + 0.8) {
      if (isLeader()) actions.seek?.(abLoopA);
      else if (host.adapter?.video) {
        host.adapter._authorizeInternalSeek?.(abLoopA);
        host.adapter.video.currentTime = abLoopA;
      }
    }
    if (sleepMode === 'episode' && d > 30 && (d - p) <= 1.5 && (d - p) > 0) {
      sleepMode = 'off';
      if (isLeader()) actions.pause?.();
      else host.adapter?.pause?.();
      toast('🌙 Bölüm sona erdi — uyku zamanlayıcısı oynatmayı duraklattı.');
      return;
    }
    const activeIntro = getActiveIntro();
    skipIntroBtn.classList.toggle('hidden', !(activeIntro && p >= Number(activeIntro.start || 0) && p <= Number(activeIntro.end || 0) - 2));
    const rem = d > 120 ? d - p : 9999;
    const parsedEpBanner = String(m?.title || '').match(/S(\d+)\s*:\s*B(\d+)|(\d+)\.\s*Sezon\s*(\d+)\.\s*Bölüm/i);
    const curSBanner = Number(m?.season || parsedEpBanner?.[1] || parsedEpBanner?.[3] || 1);
    const curEBanner = Number(m?.episode || parsedEpBanner?.[2] || parsedEpBanner?.[4] || 1);
    const isMovieBanner = m?.mediaType === 'movie' || /Tam Film/i.test(String(m?.channel || ''));
    const isSeriesBanner = !isMovieBanner && Boolean(m?.mediaType === 'tv' || parsedEpBanner);
    const curEpKey = m ? `${m.tmdbId || m.id || m.title}_${curSBanner}_${curEBanner}` : '';
    const queueEmpty = (state.mesh?.queue || []).length === 0;
    const nextSpecBanner = (isSeriesBanner && (m?.tmdbId || m?.seriesTitle || m?.title) && queueEmpty) ? computeNextEpSpec(m, curSBanner, curEBanner) : null;
    // v304: Silently prefetch the next TV episode (resolve-catalog + Edge manifest/segment warmup) once playback is smooth so switching episodes is near-instant.
    if (
      !destroyed
      && nextSpecBanner
      && !nextSpecBanner.isFinale
      && videoRendered
      && p >= 6
      && (isLeader() || canSelectVideo())
      && !state.mesh?.curated
    ) {
      const pfKey = `${normSeriesIdKey(m, nextSpecBanner.cleanSeries)}:${nextSpecBanner.season}:${nextSpecBanner.episode}`;
      if (!prefetchedNextEpKeys.has(pfKey)) {
        prefetchedNextEpKeys.add(pfKey);
        const rawProvId = String(m.catalogProvider || m.provider || 'cinema').toLowerCase();
        const safeProvId = (rawProvId === 'youtube' || rawProvId === 'web' || rawProvId === 'hls' || rawProvId === 'mp4') ? 'cinema' : rawProvId;
        const prov = getProvider(safeProvId) || { id: 'cinema', name: 'Sinema & Dizi' };
        const rawSrcUrl = String(m.sourceUrl || '').trim();
        const safeSrcUrl = (/youtube\.com|youtu\.be|\/search\?|[-/]bolum|episode-|sezon-\d+/i.test(rawSrcUrl)) ? '' : rawSrcUrl;
        const cleanOrigTitle = String(m.originalTitle || nextSpecBanner.cleanSeries).replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim() || nextSpecBanner.cleanSeries;
        resolveCatalogItem(
          {
            id: m.id || '',
            tmdbId: /^\d+$/.test(String(m.tmdbId || '')) ? String(m.tmdbId) : '',
            imdbId: m.imdbId || '',
        origLang: m.origLang || '',
            title: nextSpecBanner.cleanSeries,
            seriesTitle: nextSpecBanner.cleanSeries,
            originalTitle: cleanOrigTitle,
            origLang: String(m.origLang || ''),
            year: m.year || '',
            mediaType: 'tv',
            sourceUrl: safeSrcUrl,
            officialUrl: String(m.officialUrl || '').trim(),
            backdrop: m.thumbnail,
            poster: m.thumbnail,
          },
          prov,
          nextSpecBanner.season,
          nextSpecBanner.episode,
          '',
          { applySavedResume: false, silentErrors: true, prefetchWarmStream: true },
        ).catch(() => { prefetchedNextEpKeys.delete(pfKey); });
      }
    }
    if (nextSpecBanner && !nextSpecBanner.isFinale && rem <= 35 && rem >= 0 && cancelledNextEpKey !== curEpKey) {
      const nextEp = nextSpecBanner.episode;
      const curSeason = nextSpecBanner.season;
      const cleanSeries = nextSpecBanner.cleanSeries;
      const pctCountdown = Math.max(0, Math.min(100, ((35 - rem) / 35) * 100));
      const posterSrc = toProxiedPoster(thumbFor(m)) || '/static/watchlivo-logo.svg';
      const bannerKey = `${curEpKey}:${curSeason}:${nextEp}:${isLeader() ? 1 : 0}:${canSelectVideo() ? 1 : 0}`;
      nextEpBanner.classList.remove('hidden');
      if (nextEpBanner.dataset.bannerKey !== bannerKey) {
        nextEpBanner.dataset.bannerKey = bannerKey;
        fill(
          nextEpBanner,
          h('div', { class: 'next-ep-card' },
            h('img', { class: 'next-ep-thumb', src: posterSrc, alt: cleanSeries }),
            h('div', { class: 'next-ep-info' },
              h('div', { class: 'next-ep-kicker' }, `SIRADAKİ BÖLÜM · ${Math.ceil(rem)} SN`),
              h('div', { class: 'next-ep-title' }, `${cleanSeries} · S${curSeason}:B${nextEp}`),
              h('div', { class: 'next-ep-progress' },
                h('div', { class: 'next-ep-progress-bar', style: { transform: `scaleX(${(pctCountdown / 100).toFixed(4)})` } }),
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', margin: '4px 0 2px' } },
                h('span', { class: 'dim', style: { fontSize: '.72em', marginRight: '2px' } }, 'Puanla:'),
                ...[1, 2, 3, 4, 5].map((st) => h('button', {
                  type: 'button',
                  class: 'btn sm ghost',
                  style: { padding: '2px 5px', fontSize: '.82em', minWidth: '24px' },
                  title: `${st}/5 yıldız ver`,
                  onclick: (ev) => {
                    ev.stopPropagation();
                    actions.sendChat?.(`⭐ ${'★'.repeat(st)}${'☆'.repeat(5 - st)} (${st}/5) — ${cleanSeries} S${m.season || 1}:B${m.episode || 1}`);
                    toast(`⭐ ${st}/5 puanın sohbete paylaşıldı!`);
                    ev.currentTarget.parentElement?.remove?.();
                  },
                }, '★'))),
              h('div', { class: 'next-ep-actions' },
                (isLeader() || canSelectVideo())
                  ? h('button', {
                      class: 'btn primary next-ep-go',
                      ...tapProps(() => triggerNextEpisode(true)),
                    }, '▶ Hemen Geç')
                  : h('span', { class: 'dim', style: { fontSize: '.74em' } }, 'Oda başkanı bekleniyor…'),
                h('button', {
                  class: 'btn next-ep-cancel',
                  ...tapProps(() => {
                    cancelledNextEpKey = curEpKey;
                    nextEpBanner.classList.add('hidden');
                  }),
                }, '✕ İptal'),
              ),
            ),
          ),
        );
      } else {
        const kickerEl = nextEpBanner.querySelector('.next-ep-kicker');
        const nextKicker = `SIRADAKİ BÖLÜM · ${Math.ceil(rem)} SN`;
        if (kickerEl && kickerEl.textContent !== nextKicker) kickerEl.textContent = nextKicker;
        const progEl = nextEpBanner.querySelector('.next-ep-progress-bar');
        const nextScaleX = `scaleX(${(pctCountdown / 100).toFixed(4)})`;
        if (progEl && progEl.style.transform !== nextScaleX) progEl.style.transform = nextScaleX;
      }
      if (rem <= 1.2 && isLeader() && queueEmpty) triggerNextEpisode();
    } else {
      if (!nextEpBanner.classList.contains('hidden')) nextEpBanner.classList.add('hidden');
    }
    const isCoarseMobile = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)')?.matches);
    if (ambilightEnabled && !isCoarseMobile && !document.hidden) {
      if (!ambilightCanvas.classList.contains('on')) ambilightCanvas.classList.add('on');
      const nowAmb = Date.now();
      if (nowAmb - lastAmbilightAt >= 1500) {
        lastAmbilightAt = nowAmb;
        const v = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video):not(.wl-ios-pip-standby)');
        if (v && v.videoWidth > 0 && !v.paused) {
          try {
            const c2d = ambilightCanvas.getContext('2d');
            c2d.drawImage(v, 0, 0, 32, 18);
            if (ambilightCanvas.style.opacity !== '0.55') ambilightCanvas.style.opacity = '0.55';
          } catch (e) { if (ambilightCanvas.style.opacity !== '0') ambilightCanvas.style.opacity = '0'; }
        }
      }
    } else {
      if (ambilightCanvas.style.opacity !== '0') ambilightCanvas.style.opacity = '0';
      if (ambilightCanvas.classList.contains('on')) ambilightCanvas.classList.remove('on');
    }
    if (!host.adapter?.video) {
      host.adapter?.subs?.onTimeUpdate?.(p);
    } else if (!(host.adapter.video.readyState >= 2 && (host.adapter.video.videoWidth > 0 || host.adapter.isMusic))) {
      host.adapter?.subs?.clearActiveCue?.();
    }
    if (m && d > 0 && Date.now() - lastMediaPosSyncAt > 2500 && typeof navigator !== 'undefined' && navigator.mediaSession?.setPositionState) {
      try {
        lastMediaPosSyncAt = Date.now();
        const r = Number(m.meshStatePlaybackSpeed || host.adapter?.getRate?.() || 1);
        navigator.mediaSession.setPositionState({ duration: d, playbackRate: r > 0 ? r : 1, position: Math.max(0, Math.min(d, p)) });
      } catch (e) { /* ignore */ }
    }
    const inSubPreview = (currentMenuView === 'subtitlePreferences' || currentMenuView === 'subtitle') && subCue.dataset.previewSample === '1';
    const curSub = host.adapter?.getSelectedSubtitleId?.() || 'off';
    if (inSubPreview) {
      if (subOverlay.classList.contains('hidden')) subOverlay.classList.remove('hidden');
    } else if (curSub === 'off' || !(subCue.textContent || dualCue.textContent)) {
      if (curSub === 'off') {
        if (subCue.textContent) subCue.textContent = '';
        if (dualCue.textContent) dualCue.textContent = '';
        if (!dualCue.classList.contains('hidden')) dualCue.classList.add('hidden');
      }
      if (!subOverlay.classList.contains('hidden')) subOverlay.classList.add('hidden');
    } else {
      if (subOverlay.classList.contains('hidden')) subOverlay.classList.remove('hidden');
    }
  }
  let _pausedTickSkip = 0;
  const tickTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden && !host.isPiP?.()) return;
    if (host.paused && !host.loading && !frame.classList.contains('hud-on')) {
      _pausedTickSkip = (_pausedTickSkip + 1) % 4;
      if (_pausedTickSkip !== 0) return;
    } else {
      _pausedTickSkip = 0;
    }
    tick();
  }, 500);

  function openOfficialPlatform() {
    const m = state.mesh?.media;
    const extUrl = m?.officialUrl || m?.providerUrl || '';
    if (extUrl && /^https?:\/\//i.test(extUrl)) {
      try {
        window.open(extUrl, '_blank', 'noopener,noreferrer');
        return;
      } catch (e) { /* fallback */ }
    }
    setView('left', 'Search');
    ctx.layout?.update?.();
  }

  function openNfAudioSubModal() {
    closeMenu();
    closeNfModal();
    frame.classList.add('menu-open');
    if (typeof document !== 'undefined') document.body?.classList.add('ctl-menu-open');
    const m = state.mesh?.media || host.adapter?.media || host.media || {};
    const subTracks = host.adapter?.getSubtitleTracks?.() || m.subtitleTracks || [];
    const curSubId = host.adapter?.getSelectedSubtitleId?.() || 'off';
    const rawAudioTracks = host.adapter?.getAudioTracks?.() || m.audioTracks || [];
    const isAnimeMedia = (cm) => Boolean(cm && (cm.provider === 'anime' || cm.origLang === 'ja' || cm.type === 'anime' || cm.catalogProvider === 'anime' || /anime/i.test(String(cm.category || cm.genre || ''))));
    const audioTracks = rawAudioTracks.length
      ? rawAudioTracks
      : (m.isMusic || m.live || state.mesh?.curated || !isAnimeMedia(m)
          ? [{ id: 'orig', label: 'Orijinal Ses (HD)' }]
          : [
              { id: 'orig', label: 'Orijinal Ses' },
              { id: 'tr-ai-dub', label: 'Türkçe Dublaj (Akıllı Seslendirme)', mode: 'tts' },
            ]);
    const isAnimeContent = isAnimeMedia(m);
    const visibleAudioTracks = audioTracks.filter((t) => isAnimeContent || (t.id !== 'tr-ai-dub' && t.id !== 'en-ai-dub' && t.mode !== 'tts'));
    const curAudioId = host.adapter?.getSelectedAudioId?.() || 'orig';
    const chkSvg = () => h('span', {
      class: 'wl-nf-chk',
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    });
    const audList = h('div', { class: 'wl-nf-track-list' },
      ...visibleAudioTracks.map((t) => h('div', {
        class: `wl-nf-track-row ${curAudioId === t.id ? 'active' : ''}`,
        onclick: async (e) => {
          e.stopPropagation();
          closeNfModal();
          showOverlay(`🎙️ ${t.label} hazırlanıyor…`, 2400);
          if (host.autoplayBlocked || (isActuallyMuted() && !host.userMuted)) doUnlockAudio();
          await host.adapter?.setAudioTrack?.(t.id);
          ctx.sync?.kick();
          showOverlay(`🎙️ Ses: ${t.label}`, 1800);
          update();
        },
      }, chkSvg(), h('span', {}, t.label))),
    );
    const subList = h('div', { class: 'wl-nf-track-list' },
      h('div', {
        class: `wl-nf-track-row ${curSubId === 'off' ? 'active' : ''}`,
        onclick: async (e) => {
          e.stopPropagation();
          closeNfModal();
          subCue.textContent = '';
          dualCue.textContent = '';
          subOverlay.classList.add('hidden');
          await host.adapter?.setSubtitleTrack?.('off');
          ctx.sync?.kick();
          showOverlay('💬 Altyazı: Kapalı', 1800);
          update();
        },
      }, chkSvg(), h('span', {}, 'Kapalı')),
      ...subTracks.map((t) => h('div', {
        class: `wl-nf-track-row ${curSubId === t.id ? 'active' : ''}`,
        onclick: async (e) => {
          e.stopPropagation();
          closeNfModal();
          showOverlay(`💬 ${t.label} yükleniyor…`, 2400);
          const picked = await host.adapter?.setSubtitleTrack?.(t.id);
          ctx.sync?.kick();
          const cueCount = host.adapter?.subs?.subCues?.length || 0;
          if (picked?.source === 'youtube-native' || cueCount > 0) {
            showOverlay(`💬 Altyazı: ${(picked || t).label}`, 1800);
          } else {
            toast('Bu altyazı kaynağı yüklenemedi, lütfen başka bir altyazı deneyin.');
          }
          update();
        },
      }, chkSvg(), h('span', {}, t.label))),
    );
    const autoTrWarmModal = subTracks.find((t) => t && (t.id === 'auto-tr' || (t.lang === 'tr' && t.id !== curSubId)));
    if (autoTrWarmModal && host.adapter?.subs?._loadCuesForTrack) {
      host.adapter.subs._loadCuesForTrack(autoTrWarmModal, false).catch(() => {});
    }
    const offLbl = h('strong', { style: { color: '#fff' } }, (() => {
      const o = host.adapter?.subs?.offsetSec || 0;
      return o ? `${o > 0 ? '+' : ''}${o}s` : '0.0s';
    })());
    const refreshOffsetTxt = () => {
      const o = host.adapter?.subs?.offsetSec || 0;
      offLbl.textContent = o ? `${o > 0 ? '+' : ''}${o}s` : '0.0s';
    };
    const modalBg = h('div', {
      class: 'wl-nf-modal-bg',
      onpointerdown: (e) => e.stopPropagation(),
      onclick: (e) => { if (e.target === modalBg) closeNfModal(); },
    }, h('div', {
      class: 'wl-nf-modal-card',
      onclick: (e) => e.stopPropagation(),
    },
      h('div', { class: 'wl-nf-modal-head' },
        h('div', {}, h('div', { class: 'wl-nf-modal-title' }, 'Ses ve Altyazılar')),
        h('button', { type: 'button', class: 'wl-nf-modal-close', 'aria-label': 'Kapat', onclick: () => closeNfModal() }, '✕')),
      h('div', { class: 'wl-nf-modal-body' },
        h('div', { class: 'wl-nf-two-col' },
          h('div', {}, h('div', { class: 'wl-nf-col-hdr' }, 'Ses (Dublaj & Orijinal)'), audList),
          h('div', { class: 'wl-nf-vdiv' }),
          h('div', {}, h('div', { class: 'wl-nf-col-hdr' }, 'Altyazılar'), subList)),
        h('div', { class: 'wl-nf-sub-footer' },
          h('span', { class: 'wl-nf-sub-timing' }, 'Zamanlama: ', offLbl),
          h('div', { class: 'wl-nf-sub-btns' },
            h('button', { type: 'button', class: 'wl-nf-foot-btn', onclick: () => { host.adapter?.subs?.setSubtitleOffset?.(-0.5); refreshOffsetTxt(); } }, '-0.5s'),
            h('button', { type: 'button', class: 'wl-nf-foot-btn', onclick: () => { host.adapter?.subs?.setSubtitleOffset?.(0.5); refreshOffsetTxt(); } }, '+0.5s'),
            h('button', {
              type: 'button',
              class: 'wl-nf-foot-btn',
              onclick: () => {
                const fIn = document.createElement('input');
                fIn.type = 'file';
                fIn.accept = '.srt,.vtt,.ass,.ssa,.sub';
                fIn.onchange = async () => {
                  const f = fIn.files?.[0];
                  if (!f) return;
                  const trk = await host.adapter?.subs?.loadLocalSubtitleFile?.(f);
                  if (trk) {
                    showOverlay(`📁 Altyazı yüklendi: ${f.name}`, 2000);
                    closeNfModal();
                    update();
                  } else {
                    toast('Altyazı dosyası okunamadı (.srt, .vtt, .ass veya .sub seçin)');
                  }
                };
                fIn.click();
              },
            }, 'SRT/VTT Yükle'))))));
    nfModalRoot.replaceChildren(modalBg);
  }

  function openNfSpeedModal() {
    closeMenu();
    closeNfModal();
    frame.classList.add('menu-open');
    if (typeof document !== 'undefined') document.body?.classList.add('ctl-menu-open');
    const m = state.mesh?.media || {};
    const curRate = Number(m.meshStatePlaybackSpeed || host.adapter?.getRate?.() || 1);
    const rates = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
    const modalBg = h('div', {
      class: 'wl-nf-modal-bg',
      onpointerdown: (e) => e.stopPropagation(),
      onclick: (e) => { if (e.target === modalBg) closeNfModal(); },
    }, h('div', {
      class: 'wl-nf-modal-card',
      style: { maxWidth: '520px' },
      onclick: (e) => e.stopPropagation(),
    },
      h('div', { class: 'wl-nf-modal-head' },
        h('div', { class: 'wl-nf-modal-title' }, 'Oynatma Hızı'),
        h('button', { type: 'button', class: 'wl-nf-modal-close', 'aria-label': 'Kapat', onclick: () => closeNfModal() }, '✕')),
      h('div', { class: 'wl-nf-modal-body' },
        h('div', { class: 'wl-nf-speed-grid' },
          ...rates.map((r) => h('button', {
            type: 'button',
            class: `wl-nf-speed-pill ${Math.abs(curRate - r) < 0.05 ? 'active' : ''}`,
            onclick: () => {
              if (!isLeader()) {
                toast('Oynatma hızını yalnızca oda lideri değiştirebilir');
                return;
              }
              closeNfModal();
              actions.setRate(r);
            },
          }, `${r}x`))))));
    nfModalRoot.replaceChildren(modalBg);
  }

  async function openNfEpisodesModal() {
    if (!canSelectVideo()) {
      toast("Oynatma ayarı 'Liderin Seçimi'. Yalnızca lider bölüm değiştirebilir.");
      return;
    }
    const m = state.mesh?.media;
    if (!m) return;
    const parsedEp = String(m.title || '').match(/S(\d+)\s*:\s*B(\d+)|(\d+)\.\s*Sezon\s*(\d+)\.\s*Bölüm/i);
    let activeSeason = Math.max(1, Number(m.season || parsedEp?.[1] || parsedEp?.[3] || 1));
    const activeEp = Math.max(1, Number(m.episode || parsedEp?.[2] || parsedEp?.[4] || 1));
    const isMovie = m.mediaType === 'movie' || /Tam Film/i.test(String(m.channel || ''));
    if (isMovie || (m.mediaType !== 'tv' && !parsedEp)) return;
    const rawProvId = String(m.catalogProvider || m.provider || 'cinema').toLowerCase();
    const safeProvId = (rawProvId === 'youtube' || rawProvId === 'web' || rawProvId === 'hls' || rawProvId === 'mp4') ? 'cinema' : rawProvId;
    const prov = getProvider(safeProvId) || getProvider('cinema') || getProvider('netflix');
    const cleanTitle = String(m.seriesTitle || m.title || 'Dizi').replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim() || 'Dizi';
    const cleanOrigTitle = String(m.originalTitle || cleanTitle).replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim() || cleanTitle;
    const rawSrcUrl = String(m.sourceUrl || '').trim();
    const safeSrcUrl = (/youtube\.com|youtu\.be|\/search\?|[-/]bolum|episode-|sezon-\d+/i.test(rawSrcUrl)) ? '' : rawSrcUrl;

    closeMenu();
    closeNfModal();
    frame.classList.add('menu-open');
    if (typeof document !== 'undefined') document.body?.classList.add('ctl-menu-open');
    const seasonsTabs = h('div', { class: 'wl-nf-seasons-tabs' });
    const epList = h('div', { class: 'wl-nf-ep-list' }, h('div', { style: { padding: '24px', textAlign: 'center', color: '#94a3b8' } }, 'Bölümler yükleniyor...'));
    const chkSvg = () => h('span', {
      class: 'wl-nf-chk',
      style: { opacity: '1' },
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    });
    const modalBg = h('div', {
      class: 'wl-nf-modal-bg',
      onpointerdown: (e) => e.stopPropagation(),
      onclick: (e) => { if (e.target === modalBg) closeNfModal(); },
    }, h('div', {
      class: 'wl-nf-modal-card',
      onclick: (e) => e.stopPropagation(),
    },
      h('div', { class: 'wl-nf-modal-head' },
        h('div', {},
          h('div', { class: 'wl-nf-modal-title' }, cleanTitle),
          h('div', { class: 'wl-nf-modal-sub' }, `${activeSeason}. Sezon · ${activeEp}. Bölüm`)),
        h('button', { type: 'button', class: 'wl-nf-modal-close', 'aria-label': 'Kapat', onclick: () => closeNfModal() }, '✕')),
      h('div', { class: 'wl-nf-modal-body' }, seasonsTabs, epList)));
    nfModalRoot.replaceChildren(modalBg);

    let seasonReqSeq = 0;
    const loadSeason = async (sNum) => {
      const reqSeq = ++seasonReqSeq;
      activeSeason = sNum;
      const modalCacheKey = `${normSeriesIdKey(m, cleanTitle)}:${sNum}`;
      let d = seasonMetaCache.get(modalCacheKey) || null;
      if (!d || d.isFallback || !Array.isArray(d.episodes) || !d.episodes.length || !Array.isArray(d.seasons) || !d.seasons.length) {
        epList.replaceChildren(h('div', { style: { padding: '24px', textAlign: 'center', color: '#94a3b8' } }, 'Yükleniyor...'));
        try {
          const freshD = await api(`/api/rave/seasons?${buildQs({ id: m.id || '', tmdbId: /^\d+$/.test(String(m.tmdbId || '')) ? String(m.tmdbId) : '', title: cleanOrigTitle, mediaType: 'tv', season: sNum })}`, { timeout: 8000 });
          if (reqSeq !== seasonReqSeq) return;
          if (freshD) {
            const fEps = Array.isArray(freshD.episodes) ? freshD.episodes : [];
            const fSeasons = Array.isArray(freshD.seasons) ? freshD.seasons : [];
            d = { epCount: fEps.length, hasNextSeason: fSeasons.some((sx) => Number(sx.season) === Number(sNum) + 1), seasons: fSeasons, episodes: fEps, isFallback: Boolean(freshD.isFallback) };
            seasonMetaCache.set(modalCacheKey, d);
          }
        } catch (_) {}
      }
      if (reqSeq !== seasonReqSeq) return;
      const seasons = Array.isArray(d?.seasons) && d.seasons.length ? d.seasons : [{ season: activeSeason, name: `${activeSeason}. Sezon` }];
      seasonsTabs.replaceChildren(...seasons.map((s) => {
        const sn = Number(s.season || s.season_number || 1);
        return h('button', {
          type: 'button',
          class: `wl-nf-season-tab ${sn === activeSeason ? 'active' : ''}`,
          onclick: () => loadSeason(sn),
        }, s.name || `${sn}. Sezon`);
      }));
      const eps = Array.isArray(d?.episodes) ? d.episodes : [];
      if (!eps.length) {
        epList.replaceChildren(h('div', { style: { padding: '20px', textAlign: 'center', color: '#94a3b8' } }, 'Bu sezon için bölüm listesi alınamadı.'));
        return;
      }
      epList.replaceChildren(...eps.map((ep, idx) => {
        const epN = Number(ep.episode || (idx + 1));
        const isCur = activeSeason === Number(m.season || parsedEp?.[1] || parsedEp?.[3] || 1) && epN === activeEp;
        const rt = ep.runtime ? `${ep.runtime} dk` : '';
        const epTitle = ep.name || ep.title || `${epN}. Bölüm`;
        return h('div', {
          class: `wl-nf-ep-row ${isCur ? 'active' : ''}`,
          onclick: async () => {
            const startRoomId = state.mesh?.id || '';
            closeNfModal();
            loading.classList.remove('hidden');
            showOverlay(`📺 S${activeSeason}:B${epN} yükleniyor…`, 3500);
            let switchedEp = false;
            try {
              const nextMedia = await resolveCatalogItem(
                { id: m.id || '', tmdbId: /^\d+$/.test(String(m.tmdbId || '')) ? String(m.tmdbId) : '', imdbId: m.imdbId || '', origLang: m.origLang || '', title: cleanTitle, seriesTitle: cleanTitle, originalTitle: cleanOrigTitle, year: m.year || '', mediaType: 'tv', sourceUrl: safeSrcUrl, backdrop: m.thumbnail, poster: m.thumbnail },
                prov,
                activeSeason,
                epN,
                epTitle,
                { applySavedResume: false },
              );
              if (destroyed || (state.mesh?.id || '') !== startRoomId) return;
              const pickFn = actions?.pickMedia || ctx.actions?.pickMedia || ctx.pickMedia;
              if (nextMedia && typeof pickFn === 'function') {
                switchedEp = isLeader() || state.mesh?.playMode === 'cohost';
                await pickFn({
                  ...nextMedia,
                  id: nextMedia.id || m.id || '',
                  tmdbId: nextMedia.tmdbId || m.tmdbId || '',
                  imdbId: nextMedia.imdbId || m.imdbId || '',
                  catalogProvider: (nextMedia.catalogProvider && nextMedia.catalogProvider !== 'youtube') ? nextMedia.catalogProvider : safeProvId,
                  mediaType: 'tv',
                  season: activeSeason,
                  episode: epN,
                  currentTime: 0,
                  meshStatePosition: 0,
                  seriesTitle: cleanTitle,
                  originalTitle: nextMedia.originalTitle || cleanOrigTitle,
                  sourceUrl: nextMedia.sourceUrl || safeSrcUrl || '',
                });
              } else {
                toast('⚠️ Bölüm kaynağı bulunamadı');
              }
            } finally {
              if (!switchedEp) loading.classList.add('hidden');
            }
          },
        },
          h('div', { class: 'wl-nf-ep-num' }, String(epN)),
          h('div', { class: 'wl-nf-ep-meta' },
            h('div', { class: 'wl-nf-ep-t' }, epTitle),
            rt ? h('div', { class: 'wl-nf-ep-rt' }, rt) : null),
          isCur ? chkSvg() : null);
      }));
    };
    loadSeason(activeSeason);
  }

  function openEpisodeModal() {
    if (!canSelectVideo()) {
      toast("Oynatma ayarı 'Liderin Seçimi'. Yalnızca lider bölüm değiştirebilir.");
      return;
    }
    const m = state.mesh?.media;
    if (!m) return;
    const parsedEp = String(m.title || '').match(/S(\d+)\s*:\s*B(\d+)|(\d+)\.\s*Sezon\s*(\d+)\.\s*Bölüm/i);
    const curS = Number(m.season || parsedEp?.[1] || parsedEp?.[3] || 0);
    const curE = Number(m.episode || parsedEp?.[2] || parsedEp?.[4] || 0);
    const isMovie = m.mediaType === 'movie' || /Tam Film/i.test(String(m.channel || ''));
    if (isMovie || (m.mediaType !== 'tv' && !parsedEp)) return;
    const rawProvId = String(m.catalogProvider || m.provider || 'cinema').toLowerCase();
    const safeProvId = (rawProvId === 'youtube' || rawProvId === 'web' || rawProvId === 'hls' || rawProvId === 'mp4') ? 'cinema' : rawProvId;
    const prov = getProvider(safeProvId) || getProvider('cinema') || getProvider('netflix');
    const cleanTitle = String(m.seriesTitle || m.title || 'Dizi').replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim() || 'Dizi';
    const cleanOrigTitle = String(m.originalTitle || cleanTitle).replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim() || cleanTitle;
    const rawSrcUrl = String(m.sourceUrl || '').trim();
    const safeSrcUrl = (/youtube\.com|youtu\.be|\/search\?|[-/]bolum|episode-|sezon-\d+/i.test(rawSrcUrl)) ? '' : rawSrcUrl;
    const box = h('div', { style: { minHeight: '280px' } });
    const epModal = popup({ title: `📺 ${cleanTitle} — Sezon & Bölüm Seç`, content: box, options: [{ label: 'Kapat' }] });
    renderSeriesPicker(
      {
        id: m.id || '',
        tmdbId: /^\d+$/.test(String(m.tmdbId || '')) ? String(m.tmdbId) : '',
        imdbId: m.imdbId || '',
        origLang: m.origLang || '',
        title: cleanTitle,
        seriesTitle: cleanTitle,
        originalTitle: cleanOrigTitle,
        year: m.year || '',
        season: curS || 1,
        episode: curE || 1,
        mediaType: 'tv',
        sourceUrl: safeSrcUrl,
        poster: m.thumbnail,
      },
      prov,
      box,
      () => epModal.close(),
      async (nextMedia) => {
        epModal.close();
        const pickFn = actions?.pickMedia || ctx.actions?.pickMedia || ctx.pickMedia;
        if (typeof pickFn === 'function') {
          await pickFn({
            ...nextMedia,
            id: nextMedia.id || m.id || '',
            tmdbId: nextMedia.tmdbId || m.tmdbId || '',
            imdbId: nextMedia.imdbId || m.imdbId || '',
            catalogProvider: (nextMedia.catalogProvider && nextMedia.catalogProvider !== 'youtube') ? nextMedia.catalogProvider : safeProvId,
            mediaType: 'tv',
            seriesTitle: cleanTitle,
            originalTitle: nextMedia.originalTitle || cleanOrigTitle,
            sourceUrl: nextMedia.sourceUrl || safeSrcUrl || '',
          });
        }
      },
      resolveCatalogItem,
    );
  }

  let currentMenuView = 'list';
  const shouldPortalMenuToBody = () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && fsEl !== document.documentElement && fsEl !== document.body) {
      return false;
    }
    if (frame.classList.contains('fullscreen') || document.body.classList.contains('vortex-fs')) {
      return true;
    }
    return window.innerWidth <= 960 || window.innerHeight <= 560 || frame.clientHeight < 460 || frame.clientWidth < 400;
  };
  const syncMenuPortal = () => {
    if (typeof document === 'undefined') return;
    const isOpen = !menu.classList.contains('hidden');
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl && fsEl !== document.documentElement && fsEl !== document.body) {
      menu.classList.remove('is-body-portal');
      menu.classList.add('is-fs-portal');
      menuBackdrop.classList.remove('is-body-portal');
      menuBackdrop.classList.add('is-fs-portal');
      if (menuBackdrop.parentElement !== fsEl) fsEl.appendChild(menuBackdrop);
      if (menu.parentElement !== fsEl) fsEl.appendChild(menu);
      menuBackdrop.classList.toggle('hidden', !isOpen);
      return;
    }
    menu.classList.remove('is-fs-portal');
    menuBackdrop.classList.remove('is-fs-portal');
    if (shouldPortalMenuToBody()) {
      menu.classList.add('is-body-portal');
      menuBackdrop.classList.add('is-body-portal');
      if (menuBackdrop.parentElement !== document.body) document.body.appendChild(menuBackdrop);
      if (menu.parentElement !== document.body) document.body.appendChild(menu);
      menuBackdrop.classList.toggle('hidden', !isOpen);
    } else {
      menu.classList.remove('is-body-portal');
      menuBackdrop.classList.remove('is-body-portal');
      menuBackdrop.classList.add('hidden');
      if (menuBackdrop.parentElement) menuBackdrop.remove();
      if (menu.parentElement !== controls) controls.appendChild(menu);
    }
  };
  function toggleMenu(view = 'list') {
    if (!menu.classList.contains('hidden') && currentMenuView === view) {
      closeMenu();
      closeNfModal();
      return;
    }
    renderMenuView(view);
    menu.classList.remove('hidden');
    frame.classList.add('menu-open');
    if (typeof document !== 'undefined') document.body?.classList.add('ctl-menu-open');
    syncMenuPortal();
  }

  const cleanSrvUrl = (u) => {
    const s = String(u || '').trim();
    if (!s) return '';
    try {
      const uo = new URL(s, typeof location !== 'undefined' ? location.origin : 'https://watchlivo.online');
      uo.searchParams.delete('aud');
      uo.searchParams.delete('proxy_segs');
      uo.searchParams.delete('max_h');
      uo.searchParams.delete('abr_low');
      return `${uo.pathname}${uo.search}`;
    } catch (_) {
      return s.replace(/([?&])(aud|proxy_segs|max_h|abr_low)=[^&]*/g, '$1').replace(/[?&]+$/, '').replace(/\?&/, '?').trim();
    }
  };

  async function refreshCurrentStreamSources() {
    const m = state.mesh?.media;
    if (!m || (!m.tmdbId && !m.imdbId && !m.title && !m.url && !m.videoId)) return;
    const myRefreshSeq = ++refreshSourcesSeq;
    const isStale = () => destroyed || myRefreshSeq !== refreshSourcesSeq || state.mesh?.media !== m;
    closeMenu();
    errorBox.classList.add('hidden');
    loading.classList.remove('hidden');
    showOverlay('🔄 Yayın kaynakları canlı yenileniyor…', 3500);
    const curPos = position();
    const cleanSeriesTitle = String(m.seriesTitle || m.title || '').replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim();
    const cleanOrigTitle = String(m.originalTitle || cleanSeriesTitle || m.title || '').replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').trim();
    try {
      const qs = new URLSearchParams({
        id: String(m.id || ''),
        provider: String(m.catalogProvider || m.provider || 'cinema'),
        title: cleanOrigTitle || cleanSeriesTitle,
        originalTitle: cleanOrigTitle,
        displayTitle: cleanSeriesTitle,
        year: String(m.year || ''),
        tmdbId: String(m.tmdbId || ''),
        imdbId: String(m.imdbId || ''),
        origLang: String(m.origLang || ''),
        sourceUrl: String(m.officialUrl || m.sourceUrl || ''),
        mediaType: String(m.mediaType || 'movie'),
        season: String(m.season || 1),
        episode: String(m.episode || 1),
        refresh: '1',
      });
      const wasPlaying = Boolean(!host.adapter?.isPaused?.() && isRoomMediaPlaying(m));
      if (!state.mesh?.curated && !m.live) {
        const fresh = await api(`/api/rave/resolve-catalog?${qs.toString()}`, { timeout: 12000 });
        if (isStale()) return;
        if (fresh && fresh.url) {
          m.url = fresh.url;
          if (Array.isArray(fresh.altUrls)) m.altUrls = fresh.altUrls;
          if (Array.isArray(fresh.servers)) m.servers = fresh.servers;
          if (Array.isArray(fresh.audioTracks) && fresh.audioTracks.length) m.audioTracks = fresh.audioTracks;
          if (Array.isArray(fresh.subtitleTracks) && fresh.subtitleTracks.length) m.subtitleTracks = fresh.subtitleTracks;
          if (fresh.imdbId && !m.imdbId) m.imdbId = fresh.imdbId;
          if (fresh.origLang && !m.origLang) m.origLang = fresh.origLang;
          host.key = '';
          host.loadedUrl = '';
          await host.setMedia(m, curPos, wasPlaying);
          if (isStale()) return;
          if (isLeader()) {
            ctx.conn?.send('resolve_media', { ...m, currentTime: curPos, playing: wasPlaying });
          }
          loading.classList.add('hidden');
          showOverlay('✅ Yayın kaynağı yenilendi', 2200);
          update();
          return;
        }
      }
    } catch (e) { /* ignore */ }
    if (isStale()) return;
    if ((m.url || m.videoId) && (errorBox._autoRetryCount || 0) < 2) {
      const wasPlaying = Boolean(!host.adapter?.isPaused?.() && isRoomMediaPlaying(m));
      host.key = '';
      host.loadedUrl = '';
      await host.setMedia(m, curPos, wasPlaying);
      if (isStale()) return;
      loading.classList.add('hidden');
      showOverlay('🔄 Mevcut kaynak tekrar deneniyor…', 2200);
      update();
      return;
    }
    loading.classList.add('hidden');
    if (errorBox._autoRetryTimer) { clearTimeout(errorBox._autoRetryTimer); errorBox._autoRetryTimer = null; }
    fill(
      errorBox,
      h('b', {}, 'Oynatıcı hatası'),
      h('div', { class: 'dim' }, 'Bu içerik için çalışan kaynak şu an bulunamadı — başka bir içerik seçebilirsiniz.'),
      h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '6px' } },
        canSelectVideo() ? h('button', { class: 'btn primary', onclick: () => { if (isFullscreenActive()) toggleFullscreen(); setView('left', 'Search'); ctx.layout.update(); } }, 'Başka video seç') : null,
        isFullscreenActive() ? h('button', { class: 'btn', onclick: () => toggleFullscreen() }, '⛶ Tam Ekrandan Çık') : null,
      ),
    );
    errorBox.classList.remove('hidden');
    toast('Alternatif yayın kaynağı bulunamadı.');
  }

  function renderMenuView(view) {
    currentMenuView = view;
    menu.dataset.view = view;
    frame.dataset.menuView = view;
    if (view !== 'subtitlePreferences' && view !== 'subtitle' && subCue.dataset.previewSample === '1') {
      delete subCue.dataset.previewSample;
      subCue.textContent = '';
      host.adapter?.subs?.onTimeUpdate?.(position(), true);
      if (!subCue.textContent) subOverlay.classList.add('hidden');
    }
    const m = state.mesh?.media || {};
    const rate = Number(m.meshStatePlaybackSpeed || 1);
    const subTracks = host.adapter?.getSubtitleTracks?.() || m.subtitleTracks || [];
    const curSubId = host.adapter?.getSelectedSubtitleId?.() || 'off';
    const curSubObj = subTracks.find((t) => t.id === curSubId);
    const rawAudioTracks = host.adapter?.getAudioTracks?.() || m.audioTracks || [];
    const isAnimeMedia = (cm) => Boolean(cm && (cm.provider === 'anime' || cm.origLang === 'ja' || cm.type === 'anime' || cm.catalogProvider === 'anime' || /anime/i.test(String(cm.category || cm.genre || ''))));
    const audioTracks = rawAudioTracks.length
      ? rawAudioTracks
      : (m.isMusic || m.live || state.mesh?.curated || !isAnimeMedia(m)
          ? [{ id: 'orig', label: '🎬 Orijinal Ses (HD)' }]
          : [
              { id: 'orig', label: '🎬 Orijinal Ses' },
              { id: 'tr-ai-dub', label: '🇹🇷 Türkçe Dublaj (Akıllı Seslendirme)', mode: 'tts' },
            ]);
    const curAudioId = host.adapter?.getSelectedAudioId?.() || 'orig';
    const curAudioObj = audioTracks.find((t) => t.id === curAudioId) || audioTracks[0];
    const mergedSrvCandidates = [];
    const seenSrvClean = new Set();
    for (const rawS of [
      ...(Array.isArray(m.servers) ? m.servers : []),
      ...(Array.isArray(host.adapter?.media?.servers) ? host.adapter.media.servers : []),
    ]) {
      const srvObj = typeof rawS === 'string'
        ? { id: `srv-${mergedSrvCandidates.length + 1}`, label: `📡 Sunucu ${mergedSrvCandidates.length + 1}`, url: rawS }
        : rawS;
      if (!srvObj || !srvObj.url) continue;
      const cleanU = cleanSrvUrl(srvObj.url);
      if (cleanU && seenSrvClean.has(cleanU)) continue;
      if (cleanU) seenSrvClean.add(cleanU);
      mergedSrvCandidates.push(srvObj);
    }
    const rawServers = mergedSrvCandidates.length
      ? mergedSrvCandidates
      : Array.from(new Set([m.url, ...(m.altUrls || [])].map((u) => cleanSrvUrl(u)).filter(Boolean))).map((u, idx) => ({
          id: `srv-${idx + 1}`,
          label: `📡 Sunucu ${idx + 1} · ${u.includes('ref=fhd') ? 'FullHD (1080p)' : u.includes('ref=pv') ? 'Pilavyer (HD)' : u.includes('ref=ve') ? 'VidFast (1080p)' : u.includes('ref=dl') ? 'DiziLife (1080p)' : 'Alternatif Yayın (HD)'}`,
          url: u,
        }));
    const curStreamClean = cleanSrvUrl(host.adapter?.currentUrl || m.url || '');
    const curSrvObj = rawServers.find((s) => cleanSrvUrl(s.url) === curStreamClean) || rawServers[0] || null;

    const closeBtn = () => h('button', {
      class: 'ctl-menu-close',
      'aria-label': 'Menüyü Kapat',
      onclick: (e) => { e.stopPropagation(); closeMenu(); },
    }, '✕');

    const backHeader = (titleText, targetView = 'list', rightEl = null) => h(
      'div',
      { class: 'ctl-menu-head' },
      h('button', { class: 'ctl-menu-back', onclick: (e) => { e.stopPropagation(); renderMenuView(targetView); } }, '‹ ', titleText),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, rightEl, closeBtn()),
    );

    if (view === 'subtitle') {
      if (!subCue.textContent && curSubId !== 'off') {
        subCue.dataset.previewSample = '1';
        subCue.textContent = 'Altyazı Görünümü Önizleme';
      }
      applySubPrefsStyle();
      if (curSubId !== 'off') subOverlay.classList.remove('hidden');
      const prefBtn = h('button', { class: 'ctl-menu-subbtn', onclick: (e) => { e.stopPropagation(); renderMenuView('subtitlePreferences'); } }, '🎨 Gelişmiş');
      const prefs = getSubPrefs();
      const curMedia = state.mesh?.media || host.adapter?.media || host.media || {};
      const isAnimeContent = curMedia.provider === 'anime' || curMedia.origLang === 'ja' || curMedia.type === 'anime' || isAnimeMedia(curMedia);
      const visibleAudioTracks = audioTracks.filter((t) => isAnimeContent || (t.id !== 'tr-ai-dub' && t.id !== 'en-ai-dub' && t.mode !== 'tts'));
      const serverJumpRow = rawServers.length > 1
        ? [h('div', {
            class: 'opt ctl-menu-switch-tab',
            onclick: (e) => { e.stopPropagation(); renderMenuView('servers'); },
          }, h('span', {}, `📡 Alternatif Sunucu & Kaynaklar (${rawServers.length})`), h('span', {}, '›'))]
        : [];
      const audioSection = [
        h('div', { class: 'dim', style: { fontSize: '.74em', fontWeight: '700', padding: '.25em .7em .15em', color: '#a5b4fc' } }, '🎙️ Ses & Dublaj Seçimi'),
        ...visibleAudioTracks.map((t) => h('div', {
          class: `opt ${curAudioId === t.id ? 'on' : ''}`,
          onclick: async (e) => {
            e.stopPropagation();
            if (host.autoplayBlocked || (isActuallyMuted() && !host.userMuted)) doUnlockAudio();
            await host.adapter?.setAudioTrack?.(t.id);
            ctx.sync?.kick();
            showOverlay(`🎙️ Ses: ${t.label}`, 2000);
            closeMenu();
      closeNfModal();
            update();
          },
        }, h('span', {}, t.label), curAudioId === t.id ? h('span', {}, '✓') : null)),
        ...serverJumpRow,
        h('div', { class: 'dim', style: { fontSize: '.74em', fontWeight: '700', padding: '.45em .7em .15em', borderTop: '1px solid rgba(255,255,255,.1)', marginTop: '.25em', color: '#a5b4fc' } }, `💬 Altyazı Seçimi (${new Set(subTracks.map((t) => normalizeClientSubLang(t?.lang, t?.label)).filter(Boolean)).size} Dil)`),
      ];
      const rows = [
        ...audioSection,
        h('div', {
          class: `opt ${curSubId === 'off' ? 'on' : ''}`,
          onclick: async (e) => {
            e.stopPropagation();
            subCue.textContent = '';
            dualCue.textContent = '';
            subOverlay.classList.add('hidden');
            await host.adapter?.setSubtitleTrack?.('off');
            ctx.sync?.kick();
            showOverlay('💬 Altyazı: Kapalı', 1800);
            closeMenu();
      closeNfModal();
            update();
          },
        }, h('span', {}, '🚫 Kapalı (Off)'), curSubId === 'off' ? h('span', {}, '✓') : null),
        ...subTracks.map((t) => h('div', {
          class: `opt ${curSubId === t.id ? 'on' : ''}`,
          onclick: async (e) => {
            e.stopPropagation();
            const picked = await host.adapter?.setSubtitleTrack?.(t.id);
            ctx.sync?.kick();
            const cueCount = host.adapter?.subs?.subCues?.length || 0;
            if (picked?.source === 'youtube-native' || cueCount > 0) {
              showOverlay(`💬 Altyazı: ${(picked || t).label}`, 1800);
            } else {
              toast('Bu altyazı kaynağı yüklenemedi, lütfen başka bir altyazı deneyin.');
            }
            closeMenu();
      closeNfModal();
            update();
          },
        }, h('span', {}, t.label), curSubId === t.id ? h('span', {}, '✓') : null)),
        h('div', {
          class: 'opt',
          onclick: (e) => {
            e.stopPropagation();
            const fIn = document.createElement('input');
            fIn.type = 'file';
            fIn.accept = '.srt,.vtt,.ass,.ssa,.sub';
            fIn.onchange = async () => {
              const f = fIn.files?.[0];
              if (!f) return;
              const trk = await host.adapter?.subs?.loadLocalSubtitleFile?.(f);
              if (trk) {
                showOverlay(`📁 Altyazı yüklendi: ${f.name}`, 2000);
                closeMenu();
      closeNfModal();
                update();
              } else {
                toast('Altyazı dosyası okunamadı (.srt, .vtt, .ass veya .sub seçin)');
              }
            };
            fIn.click();
          },
        }, h('span', {}, '📁 Bilgisayardan Altyazı Seç (.srt, .vtt, .ass, .sub)')),
      ];
      const quickStyleRow = h('div', { class: 'ctl-pref-group', style: { borderTop: '1px solid rgba(255,255,255,.1)', marginTop: '.3em' } },
        h('div', { class: 'dim', style: { fontSize: '.74em', marginBottom: '4px' } }, '🔤 Altyazı Boyutu, Rengi & Konumu'),
        h('div', { class: 'ctl-pref-pills', style: { marginBottom: '6px' } },
          ...[[0.75, '%75'], [0.85, '%85'], [1.0, '%100'], [1.25, '%125'], [1.5, '%150']].map(([val, txt]) => h('button', {
            class: `ctl-pref-pill ${Number(prefs.size) === Number(val) ? 'on' : ''}`,
            onclick: (e) => { e.stopPropagation(); setSubPrefs({ size: val }); applySubPrefsStyle(); renderMenuView('subtitle'); },
          }, txt))),
        h('div', { class: 'ctl-pref-pills', style: { marginBottom: '6px' } },
          ...[['white', '⚪ Beyaz'], ['yellow', '🟡 Sarı'], ['cyan', '🔵 Turkuaz'], ['green', '🟢 Yeşil'], ['pink', '🩷 Pembe']].map(([val, txt]) => h('button', {
            class: `ctl-pref-pill ${prefs.color === val ? 'on' : ''}`,
            onclick: (e) => { e.stopPropagation(); setSubPrefs({ color: val }); applySubPrefsStyle(); renderMenuView('subtitle'); },
          }, txt))),
        h('div', { class: 'ctl-pref-pills' },
          ...[[0, '⬇️ Alt'], [24, '↕️ Orta-Alt'], [48, '⬆️ Yukarı']].map(([val, txt]) => h('button', {
            class: `ctl-pref-pill ${Number(prefs.bottomOffset || 0) === Number(val) ? 'on' : ''}`,
            onclick: (e) => { e.stopPropagation(); setSubPrefs({ bottomOffset: val }); applySubPrefsStyle(); renderMenuView('subtitle'); },
          }, txt))));
      const curOff = host.adapter?.subs?.offsetSec || 0;
      const curFps = Number(host.adapter?.subs?.fpsScale || 1.0);
      const offsetRow = h('div', { class: 'ctl-pref-group', style: { borderTop: '1px solid rgba(255,255,255,.1)', marginTop: '.2em' } },
        h('div', { class: 'dim', style: { fontSize: '.74em', marginBottom: '4px' } }, `⏱️ Altyazı Senkron Kaydırma [ / ] (${curOff >= 0 ? '+' : ''}${curOff} sn)`),
        h('div', { class: 'ctl-pref-pills', style: { marginBottom: '6px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(36px, 1fr))', gap: '4px' } },
          h('button', { class: 'ctl-pref-pill', onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleOffset?.(-5.0); renderMenuView('subtitle'); } }, '-5s'),
          h('button', { class: 'ctl-pref-pill', onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleOffset?.(-2.0); renderMenuView('subtitle'); } }, '-2s'),
          h('button', { class: 'ctl-pref-pill', title: 'Kısayol: [ veya z (-0.5s)', onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleOffset?.(-0.5); renderMenuView('subtitle'); } }, '-0.5s'),
          h('button', { class: 'ctl-pref-pill', title: 'Kısayol: \\ veya c (Sıfırla)', onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleOffset?.(0, true); host.adapter?.subs?.setSubtitleFpsScale?.(1.0); renderMenuView('subtitle'); } }, 'Sıfırla'),
          h('button', { class: 'ctl-pref-pill', title: 'Kısayol: ] veya x (+0.5s)', onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleOffset?.(0.5); renderMenuView('subtitle'); } }, '+0.5s'),
          h('button', { class: 'ctl-pref-pill', onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleOffset?.(2.0); renderMenuView('subtitle'); } }, '+2s'),
          h('button', { class: 'ctl-pref-pill', onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleOffset?.(5.0); renderMenuView('subtitle'); } }, '+5s')),
        h('div', { class: 'ctl-pref-pills', style: { marginBottom: '6px', display: 'flex', gap: '4px' } },
          h('button', { class: 'ctl-pref-pill', style: { flex: '1', color: '#38bdf8', fontWeight: 'bold' }, onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleOffset?.(45.0, true); renderMenuView('subtitle'); } }, '⚡ +45s Film İntro Eşitle'),
          h('button', { class: 'ctl-pref-pill', style: { flex: '1', color: '#38bdf8', fontWeight: 'bold' }, onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleOffset?.(-45.0, true); renderMenuView('subtitle'); } }, '⚡ -45s Film İntro Eşitle')),
        h('div', { class: 'dim', style: { fontSize: '.72em', marginBottom: '4px' } }, '🎞️ İleri Sahne FPS Hız Uyumu'),
        h('div', { class: 'ctl-pref-pills' },
          ...[[1.0, 'Normal (1:1)'], [1.042709, 'NTSC→PAL (23.976→25)'], [0.95904, 'PAL→NTSC (25→23.976)']].map(([sc, lbl]) => h('button', {
            class: `ctl-pref-pill ${Math.abs(curFps - Number(sc)) < 0.005 ? 'on' : ''}`,
            onclick: (e) => { e.stopPropagation(); host.adapter?.subs?.setSubtitleFpsScale?.(sc); renderMenuView('subtitle'); },
          }, lbl))));
      const dualSubOn = Boolean(host.adapter?.subs?.dualSubEnabled);
      const canDualSub = new Set(subTracks.map((t) => normalizeClientSubLang(t?.lang, t?.label)).filter(Boolean)).size >= 2;
      const dualSubBtn = canDualSub ? h('button', {
        class: `ctl-pref-pill ${dualSubOn ? 'on' : ''}`,
        style: { width: '100%', marginBottom: '6px' },
        onclick: async (e) => {
          e.stopPropagation();
          const ok = await host.adapter?.subs?.setDualSubtitle?.(!dualSubOn);
          showOverlay(ok ? '🌐 Çift Altyazı (TR + EN) Açık' : '🌐 Çift Altyazı Kapalı', 1800);
          renderMenuView('subtitle');
        },
      }, dualSubOn ? '🌐 Çift Altyazı (TR + EN): Açık ✓' : '🌐 Çift Altyazı (TR + EN): Kapalı') : null;
      const prevMenuScroll = menu.querySelector('.ctl-menu-scroll')?.scrollTop || 0;
      const scrollBox = h('div', { class: 'ctl-menu-scroll' }, ...rows, dualSubBtn, quickStyleRow, offsetRow);
      menu.replaceChildren(backHeader('Altyazı & Dublaj', 'list', prefBtn), scrollBox);
      if (prevMenuScroll > 0) scrollBox.scrollTop = prevMenuScroll;
      return;
    }

    if (view === 'audio') {
      const curMedia = state.mesh?.media || host.adapter?.media || host.media || {};
      const isAnimeContent = curMedia.provider === 'anime' || curMedia.origLang === 'ja' || curMedia.type === 'anime' || isAnimeMedia(curMedia);
      const visibleAudioTracks = audioTracks.filter((t) => isAnimeContent || (t.id !== 'tr-ai-dub' && t.id !== 'en-ai-dub' && t.mode !== 'tts'));
      const rows = visibleAudioTracks.map((t) => h('div', {
        class: `opt ${curAudioId === t.id ? 'on' : ''}`,
        onclick: async (e) => {
          e.stopPropagation();
          if (host.autoplayBlocked || (isActuallyMuted() && !host.userMuted)) doUnlockAudio();
          await host.adapter?.setAudioTrack?.(t.id);
          ctx.sync?.kick();
          showOverlay(`🎙️ Ses: ${t.label}`, 2000);
          closeMenu();
      closeNfModal();
          update();
        },
      }, h('span', {}, t.label), curAudioId === t.id ? h('span', {}, '✓') : null));
      const srvJump = rawServers.length > 1
        ? h('div', {
            class: 'opt ctl-menu-switch-tab',
            onclick: (e) => { e.stopPropagation(); renderMenuView('servers'); },
          }, h('span', {}, `📡 Yayın Sunucusu Değiştir (${rawServers.length})`), h('span', {}, '›'))
        : null;
      const subJump = h('div', {
        class: 'opt ctl-menu-switch-tab',
        onclick: (e) => { e.stopPropagation(); renderMenuView('subtitle'); },
      }, h('span', {}, '💬 Altyazı Seçimine Geç'), h('span', {}, '›'));
      menu.replaceChildren(backHeader('Ses & Dublaj (Audio)', 'list'), h('div', { class: 'ctl-menu-scroll' }, ...rows, srvJump), subJump);
      return;
    }

    if (view === 'subtitlePreferences') {
      if (!subCue.textContent) {
        subCue.dataset.previewSample = '1';
        subCue.textContent = 'Altyazı Görünümü Önizleme';
      }
      applySubPrefsStyle();
      subOverlay.classList.remove('hidden');
      const prefs = getSubPrefs();
      const segRow = (label, options, curVal, onPick) => h('div', { class: 'ctl-pref-group' },
        h('div', { class: 'dim', style: { fontSize: '.74em', marginBottom: '4px' } }, label),
        h('div', { class: 'ctl-pref-pills' }, ...options.map(([val, txt]) => h('button', {
          class: `ctl-pref-pill ${String(curVal) === String(val) ? 'on' : ''}`,
          onclick: (e) => { e.stopPropagation(); onPick(val); applySubPrefsStyle(); renderMenuView('subtitlePreferences'); },
        }, txt))),
      );
      const scrollBox = h('div', { class: 'ctl-menu-scroll' },
        h('div', { class: 'ctl-pref-group' },
          h('div', { class: 'dim', style: { fontSize: '.74em', marginBottom: '4px' } }, 'Hazır Stil Şablonları'),
          h('div', { class: 'ctl-pref-pills' },
            ...[
              ['Netflix Sarı', { color: 'yellow', size: 1.0, font: 'sans-serif', bgOpacity: 0, edgeStyle: 'outline', shadow: true }],
              ['Sinema Beyaz', { color: 'white', size: 1.0, font: 'sans-serif', bgOpacity: 0.4, edgeStyle: 'drop', shadow: true }],
              ['Yüksek Kontrast', { color: 'white', size: 1.25, font: 'sans-serif', bgOpacity: 0.92, edgeStyle: 'outline', shadow: true }],
              ['Minimal', { color: 'white', size: 0.85, font: 'sans-serif', bgOpacity: 0, edgeStyle: 'drop', shadow: true }],
            ].map(([name, preset]) => h('button', {
              class: 'ctl-pref-pill',
              onclick: (e) => { e.stopPropagation(); setSubPrefs(preset); applySubPrefsStyle(); showOverlay(`💬 Altyazı Stili: ${name}`, 1500); renderMenuView('subtitlePreferences'); },
            }, name)))),
        segRow('Yazı Rengi', [['white', '⚪ Beyaz'], ['yellow', '🟡 Sarı'], ['cyan', '🔵 Turkuaz'], ['green', '🟢 Yeşil'], ['pink', '🩷 Pembe']], prefs.color, (v) => setSubPrefs({ color: v })),
        segRow('Yazı Boyutu', [[0.75, '%75'], [0.85, '%85'], [1.0, '%100'], [1.25, '%125'], [1.5, '%150']], prefs.size, (v) => setSubPrefs({ size: v })),
        segRow('Yazı Tipi', [['sans-serif', 'Sans'], ['serif', 'Serif'], ['monospace', 'Mono'], ['cursive', 'El Yazısı']], prefs.font, (v) => setSubPrefs({ font: v })),
        segRow('Arka Plan Saydamlığı', [[0, 'Yok (%0)'], [0.4, 'Hafif (%40)'], [0.65, 'Yarı (%65)'], [0.92, 'Koyu (%92)']], prefs.bgOpacity, (v) => setSubPrefs({ bgOpacity: v })),
        segRow('Dikey Konum (Yükseklik)', [[0, '⬇️ Alt'], [24, '↕️ Orta-Alt'], [48, '⬆️ Yukarı']], Number(prefs.bottomOffset || 0), (v) => setSubPrefs({ bottomOffset: v })),
        segRow('Kenarlık & Gölge', [['outline', 'Keskin Kontur'], ['drop', 'Yumuşak Gölge'], ['none', 'Yok']], prefs.edgeStyle || 'drop', (v) => setSubPrefs({ edgeStyle: v, shadow: v !== 'none' })),
      );
      menu.replaceChildren(
        backHeader('Altyazı Görünümü', 'subtitle'),
        scrollBox,
      );
      return;
    }

    if (view === 'speed') {
      menu.replaceChildren(
        backHeader('Oynatma Hızı', 'list'),
        h(
          'div',
          { class: 'ctl-menu-scroll' },
          h('div', { class: 'dim', style: { fontSize: '.75em', padding: '.3em .7em' } }, isLeader() ? 'Oynatma hızı' : 'Oynatma hızını yalnızca lider değiştirebilir'),
          ...[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => h('div', { class: `opt ${r === rate ? 'on' : ''}`, onclick: () => { if (!isLeader()) { toast('Oynatma hızını yalnızca oda lideri değiştirebilir'); return; } closeMenu(); actions.setRate(r); } }, h('span', {}, `${r}x`), r === rate ? h('span', {}, '✓') : null)),
        ),
      );
      return;
    }

    if (view === 'servers') {
      const srvRows = rawServers.map((srv) => {
        const isOn = curSrvObj ? curSrvObj.id === srv.id : cleanSrvUrl(srv.url) === curStreamClean;
        const healthDot = srv.streamType === 'youtube' || /drive|cizgimax|dizilife/i.test(String(srv.label || '')) ? '🟢 ' : '🟡 ';
        return h('div', {
          class: `opt ${isOn ? 'on' : ''}`,
          onclick: (e) => {
            e.stopPropagation();
            if (host.autoplayBlocked || (isActuallyMuted() && !host.userMuted)) doUnlockAudio();
            let nextSrvUrl = srv.url;
            const stickyPref = String(
              host.adapter?.subs?.userAudioPref
              || localStorage.getItem('vortex_audio_lang')
              || localStorage.getItem('vortex_audio_proxy_pref')
              || ''
            ).trim().toLowerCase();
            const isExplicitOrig = stickyPref === 'orig' || stickyPref.startsWith('orig-') || curAudioId === 'orig' || String(curAudioId || '').startsWith('orig-');
            const wantTrAud = !isExplicitOrig && (
              curAudioId === 'tr-dub'
              || String(curAudioId || '').startsWith('tr-dub-')
              || stickyPref === 'tr-dub'
              || stickyPref === 'tr'
              || stickyPref.startsWith('tr-dub-')
              || (!stickyPref && m?.origLang && m.origLang !== 'tr')
            );
            const isDualSrv = (Array.isArray(srv.audioLangs) && srv.audioLangs.includes('tr') && srv.audioLangs.some((l) => l && l !== 'tr'))
              || /dual|dublaj.*altyaz|tr dublaj.*orijinal|fullhd|ref=fhd/i.test(`${srv.label || ''} ${nextSrvUrl}`);
            if (nextSrvUrl.includes('/api/rave/stream?') && !/[?&]aud=/.test(nextSrvUrl) && isDualSrv) {
              const audVal = isExplicitOrig ? 'orig' : (wantTrAud ? 'tr' : '');
              if (audVal) {
                nextSrvUrl = nextSrvUrl.includes('&ext=.m3u8')
                  ? nextSrvUrl.replace('&ext=.m3u8', `&aud=${audVal}&ext=.m3u8`)
                  : `${nextSrvUrl}&aud=${audVal}`;
              }
            }
            const shouldPlay = Boolean(isRoomMediaPlaying(m) || !host.adapter?.isPaused?.());
            const curPos = Number(position() || m.currentTime || 0);
            const wantYtSrv = Boolean(srv.streamType === 'youtube' || (srv.videoId && /youtube\.com|youtu\.be/i.test(nextSrvUrl)));
            const isCurrentlyYt = Boolean(m.provider === 'youtube' || m.streamType === 'youtube' || host.adapter?.constructor?.name === 'YouTubeAdapter');
            if (wantYtSrv || isCurrentlyYt) {
              const nextMedia = wantYtSrv
                ? { ...m, provider: 'youtube', videoId: srv.videoId || '', url: nextSrvUrl, streamType: 'youtube', currentTime: curPos, playing: shouldPlay }
                : { ...m, provider: 'netflix', videoId: '', url: nextSrvUrl, streamType: srv.streamType || 'hls', currentTime: curPos, playing: shouldPlay };
              Object.assign(m, nextMedia);
              host.setMedia(nextMedia, curPos, shouldPlay);
              if (isLeader() && !state.mesh?.curated) {
                ctx.conn?.send('resolve_media', nextMedia);
              }
            } else {
              m.url = nextSrvUrl;
              host.loadedUrl = nextSrvUrl;
              if (host.adapter) host.adapter.wantPlaying = shouldPlay;
              host.adapter?.switchStreamSource?.(nextSrvUrl);
              if (shouldPlay) host.adapter?.tryPlay?.();
              host.adapter?.subs?.onStreamFallbackUrl?.(nextSrvUrl);
              if (isLeader() && !state.mesh?.curated) {
                ctx.conn?.send('resolve_media', { ...m, url: nextSrvUrl, currentTime: curPos, playing: shouldPlay });
              }
            }
            showOverlay(srv.label, 2200);
            closeMenu();
      closeNfModal();
            update();
          },
        }, h('span', {}, `${healthDot}${srv.label}`), isOn ? h('span', {}, '✓') : null);
      });
      const reportRow = h('div', {
        class: 'opt ctl-menu-switch-tab',
        onclick: async (e) => {
          e.stopPropagation();
          const curSrc = curSrvObj?.source || '';
          try {
            await api('/api/rave/report-broken-source', {
              method: 'POST',
              body: {
                tmdbId: m.tmdbId || m.id || '',
                mediaType: m.mediaType || 'movie',
                season: m.season || 1,
                episode: m.episode || 1,
                source: curSrc || 'unknown',
              },
            });
          } catch (_) {}
          const alt = rawServers.find((sv) => sv && sv.id !== curSrvObj?.id && sv.url);
          if (alt) {
            toast('⚠️ Kaynak bildirildi — yedek sunucuya geçiliyor...');
            const idxAlt = rawServers.indexOf(alt);
            const optEls = menu.querySelectorAll('.ctl-menu-scroll .opt');
            if (optEls[idxAlt]) optEls[idxAlt].click();
          } else {
            toast('⚠️ Bozuk kaynak bildirildi — kaynaklar canlı yenileniyor...');
            refreshCurrentStreamSources();
          }
        },
      }, h('span', {}, '⚠️ Bu Kaynak Bozuk / Dublaj Yok Bildir'), h('span', {}, '›'));
      const refreshRow = h('div', {
        class: 'opt ctl-menu-switch-tab',
        onclick: (e) => { e.stopPropagation(); refreshCurrentStreamSources(); },
      }, h('span', {}, '🔄 Kaynakları Canlı Yenile (Önbelleği Temizle)'), h('span', {}, '↻'));
      menu.replaceChildren(
        backHeader('Yayın Sunucusu Seçimi', 'list'),
        h('div', { class: 'ctl-menu-scroll' }, ...srvRows),
        reportRow,
        refreshRow,
      );
      return;
    }

    if (view === 'quality') {
      const qLevels = host.adapter?.getQualityLevels?.() || [{ id: 0, label: '✨ Otomatik Akış', active: true }];
      const hasLowBwApi = typeof host.adapter?.setLowBandwidthPref === 'function';
      const lowBwOn = hasLowBwApi ? Boolean(host.adapter.isLowBandwidthPref?.()) : false;
      const lowBwToggleRow = hasLowBwApi ? h('div', {
        class: `opt ${lowBwOn ? 'on' : ''}`,
        id: 'ctl-opt-lowbw',
        onclick: (e) => {
          e.stopPropagation();
          const next = host.adapter.setLowBandwidthPref(!lowBwOn);
          showOverlay(next
            ? '📶 Düşük İnternet Modu Açık · Otomatik maks 480p'
            : '📶 Normal Otomatik Kalite · Bağlantıya göre 1080p', 2400);
          renderMenuView('quality');
          update();
        },
      },
      h('span', {}, '📶 Düşük İnternet Modu (Maks 480p)'),
      h('span', { class: 'dim', style: { fontSize: '.85em' } }, lowBwOn ? 'Açık ✓' : 'Kapalı')) : null;
      const adName = host.adapter?.constructor?.name || '';
      const isYtAd = adName === 'YouTubeAdapter' || (!adName && m.provider === 'youtube');
      const isHlsAd = !isYtAd && Boolean(host.adapter?.hls || host.adapter?.useNativeHls || m.streamType === 'hls' || /\.m3u8(\?|$)/i.test(String(host.adapter?.currentUrl || m.url || '')));
      const qualityHeaderTitle = isYtAd
        ? 'Görüntü Kalitesi (YouTube Oto)'
        : (isHlsAd ? 'Görüntü Kalitesi (HLS Oto)' : (host.adapter?.video ? 'Görüntü Kalitesi (MP4 / Doğrudan)' : 'Görüntü Kalitesi'));
      menu.replaceChildren(
        backHeader(qualityHeaderTitle, 'list'),
        h(
          'div',
          { class: 'ctl-menu-scroll' },
          ...qLevels.map((q) => h('div', {
            class: `opt ${q.active ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              host.adapter?.setQualityLevel?.(q.id);
              showOverlay(`🎞️ Kalite: ${q.label}`, 1800);
              closeMenu();
      closeNfModal();
              update();
            },
          }, h('span', {}, q.label), q.active ? h('span', {}, '✓') : null)),
          lowBwToggleRow,
        ),
      );
      return;
    }

    const buildSlidersPanel = () => {
      const canControlVol = typeof host.canControlVolume === 'function' ? Boolean(host.canControlVolume()) : true;
      const rawHostV = Number(host.volume);
      const curVol = isActuallyMuted() ? 0 : Math.max(0, Math.min(200, Math.round(Number.isFinite(rawHostV) ? rawHostV : 80)));
      const volValEl = h('span', { class: 'ctl-slider-val', id: 'ctl-menu-vol-val' }, canControlVol ? `%${curVol}` : (curVol === 0 ? 'Sessiz' : 'Açık'));
      const brValEl = h('span', { class: 'ctl-slider-val', id: 'ctl-menu-bright-val' }, `%${currentBrightness}`);
      const stopEv = (ev) => { ev.stopPropagation(); revealControls(8000); };
      const volInp = canControlVol ? h('input', {
        type: 'range',
        class: 'ctl-menu-range',
        id: 'ctl-menu-vol-range',
        min: '0',
        max: '200',
        step: '1',
        value: String(curVol),
        'aria-label': 'Ses Seviyesi',
        onpointerdown: stopEv,
        ontouchstart: stopEv,
        ontouchmove: stopEv,
        ontouchend: stopEv,
        onclick: (ev) => ev.stopPropagation(),
        oninput: (ev) => {
          ev.stopPropagation();
          const rawIn = Number(ev.target.value);
          const vNum = Math.max(0, Math.min(200, Math.round(Number.isFinite(rawIn) ? rawIn : 0)));
          volValEl.textContent = `%${vNum}`;
          setRealVolume(vNum, { showHud: true });
        },
        onchange: (ev) => {
          ev.stopPropagation();
          ev.target.blur?.();
        },
      }) : h('div', { class: 'ctl-slider-ios-hint', style: { fontSize: '.74rem', color: 'rgba(226,232,240,.68)', lineHeight: '1.35' } }, 'iOS ses seviyesi telefonun yan ses tuşlarından ayarlanır.');
      const brInp = h('input', {
        type: 'range',
        class: 'ctl-menu-range is-bright',
        id: 'ctl-menu-bright-range',
        min: '0',
        max: '100',
        step: '1',
        value: String(currentBrightness),
        'aria-label': 'Ekran Parlaklığı',
        onpointerdown: stopEv,
        ontouchstart: stopEv,
        ontouchmove: stopEv,
        ontouchend: stopEv,
        onclick: (ev) => ev.stopPropagation(),
        oninput: (ev) => {
          ev.stopPropagation();
          const rawIn = Number(ev.target.value);
          const bNum = Math.max(0, Math.min(100, Math.round(Number.isFinite(rawIn) ? rawIn : 100)));
          brValEl.textContent = `%${bNum}`;
          setBrightness(bNum, { showHud: true });
        },
        onchange: (ev) => {
          ev.stopPropagation();
          ev.target.blur?.();
        },
      });
      const volToggleBtn = h('button', {
        type: 'button',
        class: 'ctl-slider-reset',
        onclick: (ev) => {
          ev.stopPropagation();
          const mutedNow = isActuallyMuted() || Number(host.volume) === 0;
          if (!mutedNow) {
            setRealVolume(0, { showHud: true });
            if (canControlVol && volInp.tagName === 'INPUT') volInp.value = '0';
            volValEl.textContent = canControlVol ? '%0' : 'Sessiz';
            volToggleBtn.textContent = 'Sesi Aç';
          } else {
            const restoreV = Math.max(10, Math.min(100, Math.round(Number(host._lastNonZeroVol) || 100)));
            if (canControlVol && volInp.tagName === 'INPUT') volInp.value = String(restoreV);
            volValEl.textContent = canControlVol ? `%${restoreV}` : 'Açık';
            volToggleBtn.textContent = 'Sessiz';
            setRealVolume(restoreV, { showHud: true });
          }
        },
      }, curVol === 0 ? 'Sesi Aç' : 'Sessiz');
      return h('div', { class: 'ctl-sliders-card', id: 'ctl-sliders-card', onclick: (ev) => ev.stopPropagation() },
        h('div', { class: 'ctl-slider-row' },
          h('div', { class: 'ctl-slider-head' },
            h('span', { class: 'ctl-slider-lbl' }, '🔊 Ses Seviyesi'),
            h('div', { class: 'ctl-slider-actions' },
              volValEl,
              volToggleBtn)),
          volInp),
        h('div', { class: 'ctl-slider-row' },
          h('div', { class: 'ctl-slider-head' },
            h('span', { class: 'ctl-slider-lbl' }, '☀️ Parlaklık'),
            h('div', { class: 'ctl-slider-actions' },
              brValEl,
              h('button', {
                type: 'button',
                class: 'ctl-slider-reset',
                onclick: (ev) => {
                  ev.stopPropagation();
                  brInp.value = '100';
                  brValEl.textContent = '%100';
                  setBrightness(100, { showHud: true });
                },
              }, '%100'))),
          brInp),
      );
    };

    if (view === 'effects') {
      const desktopAotFn = typeof window !== 'undefined' ? (window.vortexDesktop?.toggleAlwaysOnTop || window.pywebview?.api?.toggle_always_on_top) : null;
      const desktopMiniFn = typeof window !== 'undefined' ? (window.vortexDesktop?.toggleMiniWindow || window.pywebview?.api?.toggle_mini_window) : null;
      menu.replaceChildren(
        backHeader('Sinema Efektleri & Araçlar', 'list'),
        h(
          'div',
          { class: 'ctl-menu-scroll' },
          buildSlidersPanel(),
          ...Object.entries(VIDEO_FILTERS).map(([k, spec]) => h('div', {
            class: `opt ${curFilter === k ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              curFilter = k;
              try { localStorage.setItem('vortex_video_filter', k); } catch (err) { /* ignore */ }
              applyVideoFilter();
              showOverlay(spec.label, 1800);
              renderMenuView('effects');
            },
          }, h('span', {}, spec.label), curFilter === k ? h('span', {}, '✓') : null)),
          h('div', {
            class: `opt ${ambilightEnabled ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              ambilightEnabled = !ambilightEnabled;
              try { localStorage.setItem('vortex_ambilight', ambilightEnabled ? 'on' : 'off'); } catch (err) { /* ignore */ }
              renderMenuView('effects');
            },
          }, h('span', {}, '🌈 Ambilight Sahne Işığı'), h('span', {}, ambilightEnabled ? 'Açık' : 'Kapalı')),
          h('div', {
            class: `opt ${danmakuEnabled ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              danmakuEnabled = !danmakuEnabled;
              try { localStorage.setItem('vortex_danmaku', danmakuEnabled ? 'on' : 'off'); } catch (err) { /* ignore */ }
              renderMenuView('effects');
            },
          }, h('span', {}, '💬 Akan Sohbet (Danmaku)'), h('span', {}, danmakuEnabled ? 'Açık' : 'Kapalı')),
          h('div', {
            class: `opt ${(localStorage.getItem('vortex_emoji_fx') || 'on') !== 'off' ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              const curFx = localStorage.getItem('vortex_emoji_fx') || 'on';
              const nextFx = curFx === 'on' ? 'minimal' : (curFx === 'minimal' ? 'off' : 'on');
              try { localStorage.setItem('vortex_emoji_fx', nextFx); } catch (_) {}
              pushCloudUserPrefs({ emojiFx: nextFx });
              showOverlay(`✨ Uçan Tepkiler: ${nextFx === 'on' ? 'Açık' : (nextFx === 'minimal' ? 'Minimal' : 'Kapalı')}`, 1600);
              renderMenuView('effects');
            },
          }, h('span', {}, '✨ Uçan Tepki Emojileri'), h('span', {}, (() => { const fx = localStorage.getItem('vortex_emoji_fx') || 'on'; return fx === 'off' ? 'Kapalı' : (fx === 'minimal' ? 'Minimal' : 'Açık'); })())),
          h('div', {
            class: `opt ${nightAudioOn ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              nightAudioOn = !nightAudioOn;
              try { localStorage.setItem('vortex_night_audio', nightAudioOn ? 'on' : 'off'); } catch (_) {}
              pushCloudUserPrefs({ nightMode: nightAudioOn });
              if (host.adapter?.video) setElementNightMode(host.adapter.video, nightAudioOn);
              showOverlay(nightAudioOn ? '🔊 Gece Modu Ses Dengeleyici: Açık' : '🔊 Gece Modu Ses Dengeleyici: Kapalı', 1800);
              renderMenuView('effects');
            },
          }, h('span', {}, '🔊 Gece Modu Ses Dengeleyici'), h('span', {}, nightAudioOn ? 'Açık' : 'Kapalı')),
          h('div', {
            class: `opt ${isLowBandwidthMode() ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              const nextLow = !isLowBandwidthMode();
              setLowBandwidthMode(nextLow);
              pushCloudUserPrefs({ dataSaver: nextLow });
              host.adapter?.setLowBandwidthPref?.(nextLow);
              showOverlay(nextLow ? '📶 Veri Tasarrufu Modu: Açık (Düşük Veri)' : '📶 Veri Tasarrufu Modu: Kapalı (Oto HD)', 1900);
              renderMenuView('effects');
            },
          }, h('span', {}, '📶 Veri Tasarrufu Modu'), h('span', {}, isLowBandwidthMode() ? 'Açık' : 'Kapalı')),
          h('div', {
            class: `opt ${abLoopA !== null && abLoopB !== null ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              const cur = Math.max(0, Number(position() || 0));
              if (abLoopA === null) {
                abLoopA = cur;
                abLoopB = null;
                showOverlay(`🔁 A-B Döngü · A noktası: ${fmtTime(cur)}`, 1600);
              } else if (abLoopB === null) {
                if (cur > abLoopA + 1) {
                  abLoopB = cur;
                  showOverlay(`🔁 A-B Döngü Aktif: ${fmtTime(abLoopA)} → ${fmtTime(abLoopB)}`, 2000);
                } else {
                  abLoopA = cur;
                  showOverlay(`🔁 A noktası güncellendi: ${fmtTime(cur)}`, 1500);
                }
              } else {
                abLoopA = null;
                abLoopB = null;
                showOverlay('🔁 A-B Döngü Kapatıldı', 1500);
              }
              renderMenuView('effects');
            },
          }, h('span', {}, '🔁 A-B Sahne Döngüsü'), h('span', {}, abLoopA === null ? 'Kapalı' : (abLoopB === null ? `A: ${fmtTime(abLoopA)}` : `${fmtTime(abLoopA)}–${fmtTime(abLoopB)}`))),
          h('div', {
            class: `opt ${sleepMode !== 'off' ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              const order = ['off', '15', '30', '60', 'episode'];
              const nextM = order[(order.indexOf(sleepMode) + 1) % order.length];
              setSleepTimer(nextM);
              renderMenuView('effects');
            },
          }, h('span', {}, '🌙 Uyku Zamanlayıcısı'), h('span', {}, sleepMode === 'off' ? 'Kapalı' : (sleepMode === 'episode' ? 'Bölüm Sonu' : `${sleepMode} dk`))),
          h('div', {
            class: `opt ${pttEnabled ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              pttEnabled = !pttEnabled;
              try { localStorage.setItem('vortex_ptt_mode', pttEnabled ? 'on' : 'off'); } catch (_) {}
              showOverlay(pttEnabled ? '🎙️ Bas-Konuş Açık (` / " tuşuna basılı tut)' : '🎙️ Bas-Konuş Kapalı', 2000);
              renderMenuView('effects');
            },
          }, h('span', {}, '🎙️ Bas-Konuş Modu (` tuşu)'), h('span', {}, pttEnabled ? 'Açık' : 'Kapalı')),
          h('div', {
            class: `opt ${dndEnabled ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              dndEnabled = !dndEnabled;
              try { localStorage.setItem('vortex_dnd_mode', dndEnabled ? 'on' : 'off'); } catch (_) {}
              showOverlay(dndEnabled ? '🔕 Rahatsız Etme Modu: Açık (Bildirimler sessiz)' : '🔔 Rahatsız Etme Modu: Kapalı', 1900);
              renderMenuView('effects');
            },
          }, h('span', {}, '🔕 Rahatsız Etme (DND)'), h('span', {}, dndEnabled ? 'Açık' : 'Kapalı')),
          h('div', {
            class: 'opt',
            onclick: (e) => { e.stopPropagation(); closeMenu(); openShortcutsModal(); },
          }, h('span', {}, '⌨️ Klavye Kısayolları (?)'), h('span', {}, '›')),
          h('div', {
            class: `opt ${frame.dataset.fit && frame.dataset.fit !== 'contain' ? 'on' : ''}`,
            onclick: (e) => {
              e.stopPropagation();
              toggleFitMode();
              renderMenuView('effects');
            },
          }, h('span', {}, '▭ Ekran Oranı (Sığdır / Doldur / 21:9)'), h('span', {}, frame.dataset.fit === 'zoom21' ? '21:9 Kırp' : (frame.dataset.fit === 'cover' ? 'Doldur' : 'Sığdır'))),
          ...(typeof desktopAotFn === 'function' ? [
            h('div', {
              class: 'opt',
              onclick: async (e) => {
                e.stopPropagation();
                closeMenu();
      closeNfModal();
                const res = await desktopAotFn();
                showOverlay(res?.onTop ? '📌 Pencere Üstte Tut: Açık (F9)' : '📌 Pencere Üstte Tut: Kapalı', 2000);
              },
            }, h('span', {}, '📌 Pencereyi Üstte Tut (F9)')),
          ] : []),
          ...(typeof desktopMiniFn === 'function' ? [
            h('div', {
              class: 'opt',
              onclick: async (e) => {
                e.stopPropagation();
                closeMenu();
      closeNfModal();
                const res = await desktopMiniFn();
                showOverlay(res?.mini ? '🗗 Masaüstü Mini Pencere: Açık (F10)' : '🗖 Standart Pencere Boyutu', 2000);
              },
            }, h('span', {}, '🗗 Masaüstü Mini Pencere Modu (F10)')),
          ] : []),
        ),
      );
      return;
    }

    const optIconLbl = (icName, txt) => h('span', { class: 'opt-lbl' }, ico(icName), txt);
    const listHead = h(
      'div',
      { class: 'ctl-menu-head' },
      h('span', { class: 'opt-lbl', style: { fontSize: '.86em', fontWeight: '800', color: '#fff', paddingLeft: '.2em' } }, ico('settings'), 'Oynatıcı Ayarları'),
      closeBtn(),
    );
    const scrollItems = [buildSlidersPanel()];
    const items = scrollItems;
    items.push(h('div', {
      class: 'opt',
      id: 'ctl-opt-pip',
      'data-native-gesture': '1',
      onclick: (e) => { e.stopPropagation(); togglePiP(); },
    },
      optIconLbl('pip', 'Pencere İçinde Pencere (PiP)'),
      h('span', { class: 'dim', style: { fontSize: '.85em' } }, (host.isPiP?.() || document.body.classList.contains('mesh-minimized')) ? 'Açık' : 'Aç ›')));
    const vMenuEl = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video):not(.wl-ios-pip-standby)');
    const iosAvFs = vMenuEl && (vMenuEl.webkitEnterFullscreen || vMenuEl.webkitEnterFullScreen);
    if (typeof iosAvFs === 'function') {
      items.push(h('div', {
        class: 'opt',
        id: 'ctl-opt-ios-avfs',
        'data-native-gesture': '1',
        onclick: (e) => {
          e.stopPropagation();
          closeMenu();
      closeNfModal();
          try {
            host.adapter?.subs?.syncNativeTrackToElement?.(vMenuEl, true);
            vMenuEl.addEventListener('webkitendfullscreen', onIosEndFs, { once: true });
            iosAvFs.call(vMenuEl);
          } catch (_) {
            toast('Yerel tam ekran için videonun yüklenmesini bekleyin');
          }
        },
      },
        optIconLbl('fullscreen', '📱 iOS Yerel Tam Ekran (AVPlayer)'),
        h('span', { class: 'dim', style: { fontSize: '.85em' } }, 'Aç ›')));
    }
    if (host.adapter?.caps.subtitles || subTracks.length) {
      items.push(h('div', { class: 'opt', onclick: (e) => { e.stopPropagation(); renderMenuView('subtitle'); } },
        optIconLbl('subtitles', 'Altyazı (Subtitles)'),
        h('span', { class: 'dim', style: { fontSize: '.85em' } }, `${curSubObj ? curSubObj.label : 'Kapalı'} ›`)));
    }
    if (host.adapter?.caps.audioTracks || audioTracks.length) {
      items.push(h('div', { class: 'opt', onclick: (e) => { e.stopPropagation(); renderMenuView('audio'); } },
        optIconLbl('audioWave', 'Ses & Dublaj (Audio)'),
        h('span', { class: 'dim', style: { fontSize: '.85em' } }, `${curAudioObj ? curAudioObj.label.replace(/^[^\s]+\s/, '') : 'Orijinal'} ›`)));
    }
    if (!m.isMusic && !m.live && !state.mesh?.curated && (rawServers.length > 0 || m.tmdbId)) {
      const srvIdx = curSrvObj ? (rawServers.indexOf(curSrvObj) + 1) : 1;
      items.push(h('div', { class: 'opt', onclick: (e) => { e.stopPropagation(); renderMenuView('servers'); } },
        optIconLbl('globe', 'Yayın Sunucusu (Kaynak)'),
        h('span', { class: 'dim', style: { fontSize: '.85em' } }, `Sunucu ${srvIdx} (${rawServers.length}) ›`)));
    }
    if (host.adapter?.caps.rate) {
      items.push(h('div', { class: 'opt', onclick: (e) => { e.stopPropagation(); renderMenuView('speed'); } },
        optIconLbl('speed', 'Oynatma Hızı'),
        h('span', { class: 'dim', style: { fontSize: '.85em' } }, `${rate}x ›`)));
    }
    items.push(h('div', { class: 'opt', onclick: (e) => { e.stopPropagation(); renderMenuView('quality'); } },
      optIconLbl('sparkle', 'Görüntü Kalitesi'),
      h('span', { class: 'dim', style: { fontSize: '.85em' } }, `${qualityBadge.textContent || '1080p'} ›`)));
    items.push(h('div', { class: 'opt', onclick: (e) => { e.stopPropagation(); renderMenuView('effects'); } },
      optIconLbl('sparkle', 'Sinema Efektleri & Araçlar'),
      h('span', { class: 'dim', style: { fontSize: '.85em' } }, `${(VIDEO_FILTERS[curFilter] || VIDEO_FILTERS.normal).label.replace(/^[^\s]+\s/, '').split(' ')[0]} ›`)));
    const bgAudioOn = localStorage.getItem('vortex_bg_audio') !== 'off';
    items.push(h('div', {
      class: `opt ${bgAudioOn ? 'on' : ''}`,
      id: 'ctl-opt-bgaudio',
      onclick: (e) => {
        e.stopPropagation();
        const nextBg = !bgAudioOn;
        try { localStorage.setItem('vortex_bg_audio', nextBg ? 'on' : 'off'); } catch (_) {}
        showOverlay(nextBg ? '📱 Kilit Ekranı & Arka Plan Oynatma: Açık' : '📱 Kilit Ekranı & Arka Plan Oynatma: Kapalı', 2000);
        renderMenuView('list');
      },
    },
      optIconLbl('volume', '📱 Kilit Ekranı & Arka Plan Oynatma'),
      h('span', { class: 'dim', style: { fontSize: '.85em' } }, bgAudioOn ? 'Açık ✓' : 'Kapalı')));
    const autoDuckOn = state.uiPrefs?.voiceDucking !== false && !['off', '0', 'false'].includes(String(localStorage.getItem('vortex_voice_duck') || '').toLowerCase());
    items.push(h('div', {
      class: `opt ${autoDuckOn ? 'on' : ''}`,
      id: 'ctl-opt-autoduck',
      onclick: (e) => {
        e.stopPropagation();
        const nextDuck = !autoDuckOn;
        if (typeof host.setAutoDuckEnabled === 'function') host.setAutoDuckEnabled(nextDuck);
        try { localStorage.setItem('vortex_voice_duck', nextDuck ? '1' : '0'); } catch (_) {}
        setUiPref({ voiceDucking: nextDuck });
        showOverlay(nextDuck ? '🔉 Akıllı Ses Kısma: Açık' : '🔉 Akıllı Ses Kısma: Kapalı', 1800);
        renderMenuView('list');
      },
    },
      optIconLbl('volume', 'Akıllı Ses Kısma (Konuşmada)'),
      h('span', { class: 'dim', style: { fontSize: '.85em' } }, autoDuckOn ? 'Açık ✓' : 'Kapalı')));
    if (isIosDevice && !host.canControlVolume?.()) {
      const mutedNow = isActuallyMuted();
      items.push(h('div', {
        class: `opt ${!mutedNow ? 'on' : ''}`,
        id: 'ctl-opt-ios-mute',
        onclick: (e) => {
          e.stopPropagation();
          if (mutedNow) doUnlockAudio();
          else { host.setMuted(true, true); update(); }
          renderMenuView('list');
        },
      },
        optIconLbl(mutedNow ? 'mute' : 'volume', mutedNow ? 'Sesi Aç (iOS Ses Kontrolü)' : 'Sesi Kapat / Sessize Al'),
        h('span', { class: 'dim', style: { fontSize: '.85em' } }, mutedNow ? 'Sessiz' : 'Açık ✓')));
    }
    items.push(h('div', {
      class: 'opt',
      id: 'ctl-opt-cast',
      'data-native-gesture': '1',
      onclick: (e) => { e.stopPropagation(); triggerCast(); },
    },
      optIconLbl('cast', "TV'ye Yansıt (AirPlay / Cast)"),
      h('span', { class: 'dim', style: { fontSize: '.85em' } }, host.canCast?.() ? 'Hazır ›' : 'Seç ›')));
    const parsedMenuEp = String(m.title || '').match(/S(\d+)\s*:\s*B(\d+)|(\d+)\.\s*Sezon\s*(\d+)\.\s*Bölüm/i);
    const s = Number(m.season || parsedMenuEp?.[1] || parsedMenuEp?.[3] || 1);
    const e = Number(m.episode || parsedMenuEp?.[2] || parsedMenuEp?.[4] || 1);
    const isMovieMenu = m.mediaType === 'movie' || /Tam Film/i.test(String(m.channel || ''));
    const isTv = !isMovieMenu && Boolean(m.mediaType === 'tv' || parsedMenuEp);
    const hasSeriesTarget = Boolean(m.tmdbId || /^ac-\d+/i.test(String(m.id || '')) || m.seriesTitle);
    if (isTv && hasSeriesTarget && canSelectVideo()) {
      items.push(h('div', { class: 'opt', onclick: () => { closeMenu(); openEpisodeModal(); } }, optIconLbl('episodes', `Sezon / Bölüm Değiştir (S${s}:B${e})`)));
    }
    if (m.tmdbId || m.catalogProvider || m.provider) {
      const prov = getProvider(m.catalogProvider || m.provider);
      if (prov?.homeUrl) {
        items.push(h('div', { class: 'opt', onclick: () => { closeMenu(); launchProviderWindow(prov.homeUrl, prov.name); } }, optIconLbl('externalLink', `${prov.name} Hesabım`)));
      }
    }
    menu.replaceChildren(listHead, h('div', { class: 'ctl-menu-scroll' }, ...scrollItems));
  }

  function isFullscreenActive() {
    const v = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video):not(.wl-ios-pip-standby)');
    return Boolean(
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      v?.webkitDisplayingFullscreen ||
      frame.classList.contains('fullscreen') ||
      document.body.classList.contains('vortex-fs')
    );
  }

  function syncVideoStageBounds(_forceReflow = false) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const ae = document.activeElement;
    const isInputFocused = Boolean(ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable));
    if (!isInputFocused) {
      document.body.classList.remove('kb-open', 'kb-chat-focus', 'kb-portrait');
      document.documentElement.style.setProperty('--vvh', '100%');
      document.documentElement.style.setProperty('--vv-top', '0px');
    }
    if (host.container) {
      host.container.style.width = '100%';
      host.container.style.height = '100%';
      host.container.style.maxHeight = '100%';
    }
    const v = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video):not(.wl-ios-pip-standby)');
    if (v) {
      v.style.width = '100%';
      v.style.height = '100%';
      v.style.maxHeight = '100%';
      v.style.top = '0px';
      v.style.left = '0px';
      v.style.objectFit = (frame.dataset.fit === 'cover' || frame.dataset.fit === 'zoom21') ? 'cover' : 'contain';
      v.style.transform = frame.dataset.fit === 'zoom21' ? 'scale(1.32)' : '';
      if (nightAudioOn) setElementNightMode(v, true);
      v.style.objectPosition = 'center center';
      v.removeAttribute('width');
      v.removeAttribute('height');
    }
  }

  function onViewportChange() {
    lastLayoutShiftAt = Date.now();
    const ae = typeof document !== 'undefined' ? document.activeElement : null;
    const isInputFocused = Boolean(ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable));
    if (!isInputFocused && (isFullscreenActive() || window.scrollY > 2 || document.documentElement.scrollTop > 2)) {
      try {
        window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      } catch (e) { /* ignore */ }
    }
    syncMenuPortal();
    syncVideoStageBounds(true);
    applySubPrefsStyle();
    host.adapter?.subs?.onTimeUpdate?.(position(), true);
    [50, 160, 420, 950].forEach((ms) => {
      const tid = setTimeout(() => {
        viewportTimers.delete(tid);
        syncVideoStageBounds(ms <= 200);
        applySubPrefsStyle();
        host.adapter?.subs?.onTimeUpdate?.(position(), true);
        const inPrev = (currentMenuView === 'subtitlePreferences' || currentMenuView === 'subtitle') && subCue.dataset.previewSample === '1';
        const curSub = host.adapter?.getSelectedSubtitleId?.() || 'off';
        if (inPrev || (curSub !== 'off' && subCue.textContent)) subOverlay.classList.remove('hidden');
        else subOverlay.classList.add('hidden');
      }, ms);
      viewportTimers.add(tid);
    });
  }

  const viewportTimers = new Set();
  let stageResizeObs = null;
  if (typeof ResizeObserver !== 'undefined') {
    stageResizeObs = new ResizeObserver(() => {
      syncVideoStageBounds(false);
      applySubPrefsStyle();
    });
    stageResizeObs.observe(frame);
    setTimeout(() => {
      if (frame.parentElement && stageResizeObs) stageResizeObs.observe(frame.parentElement);
      syncVideoStageBounds(true);
      applySubPrefsStyle();
    }, 0);
  }

  function onNativeFsChange() {
    const v = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video):not(.wl-ios-pip-standby)');
    const nativeFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement || v?.webkitDisplayingFullscreen);
    if (nativeFs) {
      clearTimeout(iosFsFallbackTimer);
      iosFsFallbackTimer = null;
      closeMenu();
      closeNfModal();
      frame.dataset.fsMode = 'native';
      frame.dataset.fsNativeActive = '1';
    } else if (frame.dataset.fsMode === 'native' && frame.dataset.fsNativeActive === '1') {
      frame.classList.remove('fullscreen');
      document.body.classList.remove('vortex-fs');
      frame.dataset.fsMode = '';
      frame.dataset.fsNativeActive = '';
      frame.querySelector('.fs-chat-stack')?.remove();
      try { screen.orientation?.unlock?.(); } catch (e) { /* ignore */ }
    }
    fsBtn.classList.toggle('on', isFullscreenActive());
    window.__wlSyncViewport?.();
    onViewportChange();
    applySubPrefsStyle();
    host.adapter?.subs?.onTimeUpdate?.(position(), true);
  }
  function onIosEndFs() {
    clearTimeout(iosFsFallbackTimer);
    iosFsFallbackTimer = null;
    const vEnd = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video):not(.wl-ios-pip-standby)');
    try { host.adapter?.subs?.syncNativeTrackToElement?.(vEnd, false); } catch (_) {}
    frame.classList.remove('fullscreen');
    document.body.classList.remove('vortex-fs');
    frame.dataset.fsMode = '';
    frame.dataset.fsNativeActive = '';
    frame.querySelector('.fs-chat-stack')?.remove();
    fsBtn.classList.remove('on');
    try { screen.orientation?.unlock?.(); } catch (e) { /* ignore */ }
    window.__wlSyncViewport?.();
    onViewportChange();
  }
  document.addEventListener('fullscreenchange', onNativeFsChange);
  document.addEventListener('webkitfullscreenchange', onNativeFsChange);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', onViewportChange);

  function toggleFullscreen() {
    const nowFs = Date.now();
    if (nowFs - lastFsToggleAt < 120) return;
    lastFsToggleAt = nowFs;
    const v = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video):not(.wl-ios-pip-standby)');
    if (isFullscreenActive() || v?.webkitDisplayingFullscreen) {
      closeMenu();
      closeNfModal();
      clearTimeout(iosFsFallbackTimer);
      iosFsFallbackTimer = null;
      frame.classList.remove('fullscreen');
      document.body.classList.remove('vortex-fs');
      frame.dataset.fsMode = '';
      frame.dataset.fsNativeActive = '';
      frame.querySelector('.fs-chat-stack')?.remove();
      fsBtn.classList.remove('on');
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      if (document.webkitFullscreenElement) document.webkitExitFullscreen?.();
      if (v?.webkitDisplayingFullscreen) {
        try { (v.webkitExitFullscreen || v.webkitExitFullScreen)?.call(v); } catch (e) { /* ignore */ }
      }
      try { host.adapter?.subs?.syncNativeTrackToElement?.(v, false); } catch (_) {}
      try { screen.orientation?.unlock?.(); } catch (e) { /* ignore */ }
      window.__wlSyncViewport?.();
      onViewportChange();
      revealControls(3200);
      return;
    }

    const isIphone = typeof navigator !== 'undefined' && /iPhone|iPod/i.test(navigator.userAgent || '');
    const reqFrameFs = frame.requestFullscreen || frame.webkitRequestFullscreen;
    const reqDocFs = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
    const fsAllowed = document.fullscreenEnabled !== false && document.webkitFullscreenEnabled !== false;
    const reqFs = fsAllowed ? (reqFrameFs || reqDocFs) : null;
    const iosNativeFs = v && (v.webkitEnterFullscreen || v.webkitEnterFullScreen);

    const applyCssFsFallback = () => {
      closeMenu();
      closeNfModal();
      try { host.adapter?.subs?.syncNativeTrackToElement?.(v, false); } catch (_) {}
      try {
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) ae.blur?.();
      } catch (_) {}
      document.body.classList.remove('kb-open', 'kb-chat-focus', 'kb-portrait');
      frame.classList.add('fullscreen');
      document.body.classList.add('vortex-fs');
      frame.dataset.fsMode = 'css';
      frame.dataset.fsNativeActive = '';
      fsBtn.classList.add('on');
      try { window.scrollTo(0, 1); window.scrollTo(0, 0); } catch (_) {}
      try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch (e) { /* ignore */ }
      window.__wlSyncViewport?.();
      onViewportChange();
      applySubPrefsStyle();
      host.adapter?.subs?.onTimeUpdate?.(position(), true);
      revealControls(3200);
    };

    const enterIosNativeVideoFs = () => {
      if (typeof iosNativeFs !== 'function') return false;
      if (v.readyState < 1 && v.webkitSupportsFullscreen === false && !v.currentSrc && !v.src) return false;
      clearTimeout(iosFsFallbackTimer);
      iosFsFallbackTimer = null;
      const onIosBeginFs = () => {
        clearTimeout(iosFsFallbackTimer);
        iosFsFallbackTimer = null;
        frame.dataset.fsMode = 'native';
        frame.dataset.fsNativeActive = '1';
        fsBtn.classList.add('on');
        host.adapter?.subs?.syncNativeTrackToElement?.(v, true);
        window.__wlSyncViewport?.();
        onViewportChange();
      };
      v.addEventListener('webkitbeginfullscreen', onIosBeginFs, { once: true });
      v.addEventListener('webkitendfullscreen', onIosEndFs, { once: true });
      try {
        try { host.adapter?.subs?.syncNativeTrackToElement?.(v, true); } catch (_) {}
        iosNativeFs.call(v);
        frame.dataset.fsMode = 'native';
        frame.dataset.fsNativeActive = '';
        iosFsFallbackTimer = setTimeout(() => {
          iosFsFallbackTimer = null;
          if (!v.webkitDisplayingFullscreen && !document.fullscreenElement && !document.webkitFullscreenElement && frame.dataset.fsNativeActive !== '1') {
            v.removeEventListener('webkitbeginfullscreen', onIosBeginFs);
            v.removeEventListener('webkitendfullscreen', onIosEndFs);
            applyCssFsFallback();
          }
        }, 1000);
        return true;
      } catch (e) {
        clearTimeout(iosFsFallbackTimer);
        iosFsFallbackTimer = null;
        v.removeEventListener('webkitbeginfullscreen', onIosBeginFs);
        v.removeEventListener('webkitendfullscreen', onIosEndFs);
        return false;
      }
    };

    if (isIphone || !reqFs) {
      if (enterIosNativeVideoFs()) {
        closeMenu();
        closeNfModal();
        document.body.classList.remove('kb-open', 'kb-chat-focus', 'kb-portrait');
        return;
      }
      if (!reqFs) {
        closeMenu();
        closeNfModal();
        applyCssFsFallback();
        return;
      }
    }

    const fsTarget = reqFrameFs ? frame : document.documentElement;
    const isStdReq = reqFs === frame.requestFullscreen || reqFs === document.documentElement.requestFullscreen;
    let rawFsRet;
    let fsSyncErr = null;
    try {
      rawFsRet = isStdReq ? reqFs.call(fsTarget, { navigationUI: 'hide' }) : reqFs.call(fsTarget);
    } catch (e1) {
      if (isStdReq) {
        try { rawFsRet = reqFs.call(fsTarget); } catch (e2) { fsSyncErr = e2; }
      } else {
        fsSyncErr = e1;
      }
    }
    if (fsSyncErr) {
      if (enterIosNativeVideoFs()) {
        closeMenu();
      closeNfModal();
        return;
      }
      closeMenu();
      closeNfModal();
      applyCssFsFallback();
      return;
    }

    closeMenu();
    closeNfModal();
    try {
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) ae.blur?.();
    } catch (_) {}
    document.body.classList.remove('kb-open', 'kb-chat-focus', 'kb-portrait');
    frame.classList.add('fullscreen');
    document.body.classList.add('vortex-fs');
    frame.dataset.fsMode = 'native';
    frame.dataset.fsNativeActive = '';
    fsBtn.classList.add('on');
    applySubPrefsStyle();
    host.adapter?.subs?.onTimeUpdate?.(position(), true);
    revealControls(3200);

    Promise.resolve(rawFsRet).then(() => {
      if (!isFullscreenActive()) return;
      const confirmedNative = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      if (confirmedNative) {
        frame.dataset.fsMode = 'native';
        frame.dataset.fsNativeActive = '1';
        try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch (e) { /* ignore */ }
      } else {
        setTimeout(() => {
          if (!isFullscreenActive()) return;
          if (document.fullscreenElement || document.webkitFullscreenElement) {
            frame.dataset.fsMode = 'native';
            frame.dataset.fsNativeActive = '1';
            try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch (e) { /* ignore */ }
          } else {
            frame.dataset.fsMode = 'css';
            frame.dataset.fsNativeActive = '';
          }
        }, 650);
      }
      window.__wlSyncViewport?.();
      onViewportChange();
    }).catch(() => {
      if (!isFullscreenActive()) return;
      if (typeof iosNativeFs === 'function') {
        frame.classList.remove('fullscreen');
        document.body.classList.remove('vortex-fs');
        if (enterIosNativeVideoFs()) return;
      }
      applyCssFsFallback();
    });
  }

  let lastMediaSessionKey = '';
  let lastMediaPosSyncAt = 0;
  let lastDesktopRpcAt = 0;
  let lastDesktopRpcKey = '';

  function syncDesktopPresence(m, prov, playing) {
    const rpcFn = typeof window !== 'undefined' ? (window.vortexDesktop?.updatePresence || window.pywebview?.api?.update_presence) : null;
    if (typeof rpcFn !== 'function') return;
    const now = Date.now();
    const pCount = Array.isArray(state.mesh?.participants) ? state.mesh.participants.length : 1;
    const roomName = state.mesh?.name || 'Sinema Odası';
    const titleStr = m?.title
      ? `${m.mediaType === 'tv' ? '📺' : m.isMusic ? '🎵' : '🎬'} ${m.title}`
      : 'Watchlivo — Birlikte İzle';
    const stateStr = m?.title
      ? `${playing ? '▶ İzliyor' : '⏸ Duraklatıldı'} · 👥 ${pCount} Kişi (${roomName})`
      : `Lobide · 👥 ${pCount} Kişi (${roomName})`;
    const rpcKey = `${titleStr}|${stateStr}|${playing}`;
    if (rpcKey === lastDesktopRpcKey && now - lastDesktopRpcAt < 12000) return;
    lastDesktopRpcKey = rpcKey;
    lastDesktopRpcAt = now;
    const d = duration();
    const p = position();
    const nowSec = Math.floor(now / 1000);
    const startTs = (playing && p >= 0) ? Math.max(0, nowSec - Math.floor(p)) : null;
    const endTs = (playing && d > 0 && d > p) ? (nowSec + Math.floor(d - p)) : null;
    try {
      rpcFn({
        details: titleStr,
        state: stateStr,
        startTs,
        endTs,
      });
    } catch (e) { /* ignore */ }
  }

  function updateMediaSessionPositionImmediate(posOverride = null, rateOverride = null) {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof navigator.mediaSession?.setPositionState !== 'function') return;
    try {
      const d = duration();
      const p = Number.isFinite(posOverride) ? Number(posOverride) : position();
      const r = Number(rateOverride || state.mesh?.media?.meshStatePlaybackSpeed || host.adapter?.getRate?.() || 1);
      if (d > 0 && Number.isFinite(d) && Number.isFinite(p)) {
        lastMediaPosSyncAt = Date.now();
        navigator.mediaSession.setPositionState({
          duration: d,
          playbackRate: r > 0 ? r : 1,
          position: Math.max(0, Math.min(d, p)),
        });
      }
    } catch (e) { /* ignore */ }
  }

  let mediaSessionHandlersBound = false;
  function bindMediaSessionHandlers() {
    if (mediaSessionHandlersBound || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    mediaSessionHandlersBound = true;
    const ms = navigator.mediaSession;
    const safeHandler = (act, fn) => { try { ms.setActionHandler(act, fn); } catch (e) { /* ignore */ } };
    safeHandler('play', () => {
      ensureIosPlaybackAudioSession();
      resumeSharedAudioContext();
      if (isLeader()) {
        if (host.adapter) host.adapter._userPausedViaMediaSession = false;
        if (actions.play) actions.play();
        else actions.toggle?.();
        ms.playbackState = 'playing';
      } else if (isRoomMediaPlaying(state.mesh?.media)) {
        if (host.adapter) host.adapter._userPausedViaMediaSession = false;
        const exp = expectedPosition(state.mesh?.media);
        if (Number.isFinite(exp) && exp > 0.5 && Math.abs((position() || 0) - exp) > 2.2) {
          host.adapter?.seek?.(exp);
        }
        host.adapter?.play?.();
        ms.playbackState = 'playing';
      } else {
        toast('Videoyu yalnızca oda başkanı başlatabilir');
        ms.playbackState = 'paused';
      }
      updateMediaSessionPositionImmediate();
    });
    safeHandler('pause', () => {
      if (isLeader()) {
        if (host.adapter) host.adapter._userPausedViaMediaSession = true;
        if (actions.pause) actions.pause();
        else actions.toggle?.();
        ms.playbackState = 'paused';
      } else {
        toast('Videoyu yalnızca oda başkanı duraklatabilir');
        ms.playbackState = isRoomMediaPlaying(state.mesh?.media) ? 'playing' : 'paused';
      }
      updateMediaSessionPositionImmediate();
    });
    safeHandler('stop', () => {
      if (isLeader()) {
        if (host.adapter) host.adapter._userPausedViaMediaSession = true;
        if (actions.pause) actions.pause();
        else host.adapter?.pause?.();
        ms.playbackState = 'paused';
      } else {
        toast('Videoyu yalnızca oda başkanı duraklatabilir');
        ms.playbackState = isRoomMediaPlaying(state.mesh?.media) ? 'playing' : 'paused';
        updateMediaSessionPositionImmediate();
      }
    });
    safeHandler('seekbackward', (details) => {
      const off = Math.max(1, Number(details?.seekOffset || 10));
      const target = Math.max(0, position() - off);
      if (isLeader()) {
        seekStep(-off);
        updateMediaSessionPositionImmediate(target);
      } else {
        toast('Videoyu yalnızca oda başkanı sarabilir');
        updateMediaSessionPositionImmediate();
      }
    });
    safeHandler('seekforward', (details) => {
      const off = Math.max(1, Number(details?.seekOffset || 10));
      const d = duration();
      const target = d > 0 ? Math.min(d, position() + off) : (position() + off);
      if (isLeader()) {
        seekStep(off);
        updateMediaSessionPositionImmediate(target);
      } else {
        toast('Videoyu yalnızca oda başkanı sarabilir');
        updateMediaSessionPositionImmediate();
      }
    });
    safeHandler('seekto', (details) => {
      if (!Number.isFinite(details?.seekTime)) return;
      const target = Math.max(0, Number(details.seekTime));
      if (isLeader()) {
        actions.seek(target);
        updateMediaSessionPositionImmediate(target);
      } else {
        toast('Videoyu yalnızca oda başkanı sarabilir');
        updateMediaSessionPositionImmediate();
      }
    });
    safeHandler('previoustrack', () => {
      const curM = state.mesh?.media;
      if (position() > 15) {
        if (isLeader()) {
          actions.seek(0);
          updateMediaSessionPositionImmediate(0);
        } else {
          toast('Videoyu yalnızca oda başkanı sarabilir');
          updateMediaSessionPositionImmediate();
        }
        return;
      }
      if ((isLeader() || canSelectVideo()) && curM?.mediaType === 'tv') {
        triggerPrevEpisode(true);
      }
    });
    safeHandler('nexttrack', () => {
      const curM = state.mesh?.media;
      if ((isLeader() || canSelectVideo()) && curM?.mediaType === 'tv') {
        triggerNextEpisode(true);
      } else if (isLeader() && (state.mesh?.queue || []).length) {
        actions.skip();
      } else if (isLeader()) {
        seekStep(10);
      }
    });
    safeHandler('enterpictureinpicture', async () => {
      try {
        let allowAutoPip = false;
        try {
          const pref = localStorage.getItem('vortex_auto_pip');
          allowAutoPip = pref === 'on' || (pref !== 'off' && (Boolean(window.Android || window.isWatchlivoNativeIOS) || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')));
        } catch (_) {}
        if (!allowAutoPip) return;
        if (host.enterPiP) await host.enterPiP();
        else if (!host.isPiP?.()) await host.togglePiP?.();
        update();
      } catch (e) { /* ignore */ }
    });
  }

  const controlsBgTickListener = () => {
    const mBg = state.mesh?.media;
    if (!mBg) return;
    updateMediaSessionPositionImmediate();
    const curP = position();
    const curD = duration();
    if (!state.mesh?.curated && !mBg.isMusic && !mBg.live && curP > 12 && Date.now() - lastProgressSavedAt > 12000) {
      lastProgressSavedAt = Date.now();
      saveWatchProgress({ ...mBg, poster: mBg.poster || thumbFor(mBg) || mBg.thumbnail || '' }, curP, curD);
    }
  };
  if (typeof window !== 'undefined') {
    if (!(window.__watchlivoBgTickListeners instanceof Set)) {
      window.__watchlivoBgTickListeners = new Set();
    }
    window.__watchlivoBgTickListeners.add(controlsBgTickListener);
    window.__watchlivoBgSyncTick = () => {
      for (const fn of Array.from(window.__watchlivoBgTickListeners || [])) {
        try { fn(); } catch (_) {}
      }
    };
  }

  function syncMediaSession(m, prov, thumbUrl, playing, curRate) {
    syncDesktopPresence(m, prov, playing);
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      bindMediaSessionHandlers();
      const ms = navigator.mediaSession;
      const rawPoster = String(m?.poster || thumbUrl || m?.thumbnail || '').trim();
      const pCount = Array.isArray(state.mesh?.participants) ? state.mesh.participants.length : 1;
      const roomLabel = state.mesh?.name || 'Sinema Odası';
      const sNum = Number(m?.season || 0);
      const eNum = Number(m?.episode || 0);
      const baseTitle = String(m?.title || 'Watchlivo').trim();
      const displayTitle = (m?.mediaType === 'tv' && sNum >= 1 && eNum >= 1 && !/Sezon|S\d+:B\d+/i.test(baseTitle))
        ? `${baseTitle} · ${sNum}. Sezon ${eNum}. Bölüm`
        : baseTitle;
      const displayArtist = `${prov?.name || m?.channel || 'Watchlivo'}${roomLabel ? ` · 🍿 ${roomLabel}` : ''}`;
      const displayAlbum = `Watchlivo · Birlikte İzle (${pCount} Kişi)`;
      const metaKey = `${displayTitle}|${displayArtist}|${displayAlbum}|${rawPoster}`;
      if (metaKey !== lastMediaSessionKey) {
        lastMediaSessionKey = metaKey;
        const artworkList = [];
        if (rawPoster && !rawPoster.startsWith('data:')) {
          const proxiedPoster = /^https?:\/\//i.test(rawPoster) && !rawPoster.startsWith(window.location.origin)
            ? `${window.location.origin}/api/rave/poster?url=${encodeURIComponent(rawPoster)}`
            : new URL(rawPoster, window.location.origin).href;
          artworkList.push(
            { src: proxiedPoster, sizes: '96x96' },
            { src: proxiedPoster, sizes: '192x192' },
            { src: proxiedPoster, sizes: '256x256' },
            { src: proxiedPoster, sizes: '384x384' },
            { src: proxiedPoster, sizes: '512x512' },
          );
        }
        artworkList.push(
          { src: `${window.location.origin}/static/watchlivo-icon-192.png`, sizes: '192x192', type: 'image/png' },
          { src: `${window.location.origin}/static/watchlivo-icon-512.png`, sizes: '512x512', type: 'image/png' },
        );
        ms.metadata = new MediaMetadata({
          title: displayTitle,
          artist: displayArtist,
          album: displayAlbum,
          artwork: artworkList,
        });
      }
      ms.playbackState = playing ? 'playing' : 'paused';
      const now = Date.now();
      if (now - lastMediaPosSyncAt > 1800) {
        updateMediaSessionPositionImmediate(null, curRate);
      }
    } catch (e) { /* ignore */ }
  }

  let lastStatus = '';
  function update() {
    const m = state.mesh?.media;
    const has = !!(m && (m.url || m.videoId));
    const nextMiniTitle = m?.title || state.mesh?.name || 'Canlı Oda';
    if (miniTitle.textContent !== nextMiniTitle) miniTitle.textContent = nextMiniTitle;
    if (!state.mesh) {
      empty.classList.add('hidden');
      loading.classList.remove('hidden');
      controls.classList.add('hidden');
      return;
    }
    empty.classList.toggle('hidden', has);
    controls.classList.toggle('hidden', !has);
    if (!has) {
      loading.classList.add('hidden');
      errorBox.classList.add('hidden');
      unmute.classList.add('hidden');
      subOverlay.classList.add('hidden');
      castBtn.classList.add('hidden');
      castBtn.style.display = 'none';
      return;
    }
    updateUnmuteVisibility();
    const prov = getProvider(m.catalogProvider || m.provider);
    const t = toProxiedPoster(thumbFor(m));
    const nextThumbSrc = t || '/static/watchlivo-poster.svg';
    if (thumb.getAttribute('src') !== nextThumbSrc) {
      thumb.dataset.errStep = '0';
      thumb.setAttribute('src', nextThumbSrc);
    }
    const rawBackdrop = toProxiedPoster(m.backdrop || m.backdropUrl || '');
    const backdropImg = (rawBackdrop || t).replace(/["'()\\\r\n]/g, '');
    const bgUrl = backdropImg ? `url("${backdropImg}")` : 'none';
    if (stageBackdrop.style.backgroundImage !== bgUrl) stageBackdrop.style.backgroundImage = bgUrl;
    stageBackdrop.classList.toggle('is-hero-cover', false);
    if (!syncText.textContent) syncText.textContent = '0ms · Senkron';
    const nextTitleTxt = m.title || 'Video';
    if (title.textContent !== nextTitleTxt) title.textContent = nextTitleTxt;
    const nextArtistTxt = m.channel || prov?.name || '';
    if (artist.textContent !== nextArtistTxt) artist.textContent = nextArtistTxt;
    if (prov?.logo) {
      if (provLogo.getAttribute('src') !== prov.logo) provLogo.src = prov.logo;
      provLogo.style.display = '';
    } else {
      provLogo.removeAttribute('src');
      provLogo.style.display = 'none';
    }
    const parsedTitleEp = String(m.title || '').match(/S(\d+)\s*:\s*B(\d+)|(\d+)\.\s*Sezon\s*(\d+)\.\s*Bölüm/i);
    const hasExplicitSeasonTop = m.season !== undefined && m.season !== null && m.season !== '' && Number.isFinite(Number(m.season));
    const parsedSeasonTop = parsedTitleEp?.[1] !== undefined ? Number(parsedTitleEp[1]) : (parsedTitleEp?.[3] !== undefined ? Number(parsedTitleEp[3]) : NaN);
    const curSeasonNum = hasExplicitSeasonTop ? Number(m.season) : (Number.isFinite(parsedSeasonTop) ? parsedSeasonTop : 1);
    const curEpNum = Number(m.episode || parsedTitleEp?.[2] || parsedTitleEp?.[4] || 0);
    const isMovie = m.mediaType === 'movie' || /Tam Film/i.test(String(m.channel || ''));
    const isSeries = !isMovie && Boolean(m.mediaType === 'tv' || parsedTitleEp);
    breakTopBtn.classList.toggle('hidden', !has);
    epBtn.classList.toggle('hidden', !isSeries);
    const sNum = curSeasonNum;
    const eNum = curEpNum || 1;
    if (isSeries && !m.episodeCount && !(Array.isArray(m.seasonsMeta) && m.seasonsMeta.length) && (m.tmdbId || m.seriesTitle || m.title)) {
      const hydKey = `${m.tmdbId || m.seriesTitle || m.title}:${sNum}`;
      if (typeof window !== 'undefined') {
        window.__wlSeasonsHydrated = window.__wlSeasonsHydrated || {};
        const cachedHyd = window.__wlSeasonsHydrated[hydKey];
        if (cachedHyd && cachedHyd !== 'pending') {
          m.episodeCount = cachedHyd.episodeCount || 0;
          m.totalSeasons = cachedHyd.totalSeasons || 0;
          m.seasonsMeta = cachedHyd.seasonsMeta || [];
        } else if (!cachedHyd) {
          window.__wlSeasonsHydrated[hydKey] = 'pending';
          const q = new URLSearchParams({
            id: String(m.id || ''),
            tmdbId: /^\d+$/.test(String(m.tmdbId || '')) ? String(m.tmdbId) : '',
            title: String(m.seriesTitle || m.originalTitle || m.title || '').replace(/\s*[—–-]\s*\d+\.\s*Sezon.*$/i, '').trim(),
            mediaType: 'tv',
            season: String(sNum),
            v: '20261202_v255',
          });
          api(`/api/rave/seasons?${q.toString()}`, { timeout: 8000 })
            .then((inf) => {
              if (inf && (Array.isArray(inf.episodes) || Array.isArray(inf.seasons))) {
                const payload = {
                  episodeCount: Array.isArray(inf.episodes) ? inf.episodes.length : 0,
                  totalSeasons: Array.isArray(inf.seasons) ? inf.seasons.length : 0,
                  seasonsMeta: Array.isArray(inf.seasons)
                    ? inf.seasons.map((sx) => ({ season: Number(sx.season || sx.season_number || 0), episodeCount: Number(sx.count || sx.episodeCount || sx.episode_count || 0) }))
                    : [],
                };
                window.__wlSeasonsHydrated[hydKey] = payload;
                if (!destroyed && state.mesh?.media === m) {
                  state.mesh.media.episodeCount = payload.episodeCount || state.mesh.media.episodeCount || 0;
                  state.mesh.media.totalSeasons = payload.totalSeasons || state.mesh.media.totalSeasons || 0;
                  state.mesh.media.seasonsMeta = payload.seasonsMeta.length ? payload.seasonsMeta : (state.mesh.media.seasonsMeta || []);
                  update();
                }
              } else if (window.__wlSeasonsHydrated?.[hydKey] === 'pending') {
                delete window.__wlSeasonsHydrated[hydKey];
              }
            })
            .catch(() => {
              if (window.__wlSeasonsHydrated?.[hydKey] === 'pending') {
                delete window.__wlSeasonsHydrated[hydKey];
              }
            });
        }
      }
    }
    const prevSpecTop = isSeries ? computePrevEpSpec(m, sNum, eNum) : null;
    const nextSpecTop = isSeries ? computeNextEpSpec(m, sNum, eNum) : null;
    const canSwitchEpNow = isLeader() || state.mesh?.playMode === 'cohost';
    prevEpTopBtn.classList.toggle('hidden', !isSeries || Boolean(prevSpecTop?.isPremiere) || !canSwitchEpNow);
    nextEpTopBtn.classList.toggle('hidden', !isSeries || Boolean(nextSpecTop?.isFinale) || !canSwitchEpNow);
    nfEpisodesBtn.classList.toggle('hidden', !isSeries || !canSwitchEpNow);
    nfPrevEpBtn.classList.toggle('hidden', !isSeries || Boolean(prevSpecTop?.isPremiere) || !canSwitchEpNow);
    nfNextEpBtn.classList.toggle('hidden', !isSeries || Boolean(nextSpecTop?.isFinale) || !canSwitchEpNow);
    if (isSeries) {
      const prevSig = prevSpecTop?.shortSig || (eNum > 1 ? `B${eNum - 1}` : `S${Math.max(1, sNum - 1)}`);
      if (prevEpTopBtn.dataset.sig !== prevSig) {
        prevEpTopBtn.dataset.sig = prevSig;
        prevEpTopBtn.replaceChildren('⏮ ', prevSig);
      }
      const epSig = `S${sNum}:B${eNum}`;
      if (epBtn.dataset.sig !== epSig) {
        epBtn.dataset.sig = epSig;
        epBtn.replaceChildren(ico('episodes'), epSig);
      }
      const nextSig = nextSpecTop?.shortSig || `B${eNum + 1}`;
      if (nextEpTopBtn.dataset.sig !== nextSig) {
        nextEpTopBtn.dataset.sig = nextSig;
        nextEpTopBtn.replaceChildren(ico('skip'), nextSig);
      }
    }
    const vEl = host.adapter?.video || frame.querySelector('video:not(.cam-bubble video)');
    const vw = vEl?.videoWidth || 0;
    const vh = vEl?.videoHeight || 0;
    const effW = Math.max(vw, Math.round(vh * 16 / 9));
    const fallbackBadge = effW >= 3200 ? '4K' : effW >= 1800 ? '1080p' : effW >= 1200 ? '720p' : (vh > 0 ? `${vh}p` : 'HD');
    const nextQBadge = (typeof host.adapter?.getQualityBadgeText === 'function')
      ? (host.adapter.getQualityBadgeText() || fallbackBadge)
      : fallbackBadge;
    if (qualityBadge.textContent !== nextQBadge) qualityBadge.textContent = nextQBadge;
    if (artist.textContent.includes('1080p HD') && qualityBadge.textContent === '720p') {
      artist.textContent = artist.textContent.replace('1080p HD', '720p HD');
    } else if (artist.textContent.includes('1080p HD') && qualityBadge.textContent === '4K') {
      artist.textContent = artist.textContent.replace('1080p HD', '4K UHD');
    }
    const curRate = Number(m.meshStatePlaybackSpeed || host.adapter?.getRate?.() || 1);
    const speedSpan = speedBtn.querySelector('.ctl-btn-lbl') || speedBtn.querySelector('span');
    const nextRateTxt = Math.abs(curRate - 1) < 0.05 ? 'Hız' : `${curRate}x`;
    if (speedSpan && speedSpan.textContent !== nextRateTxt) speedSpan.textContent = nextRateTxt;
    speedBtn.classList.toggle('hidden', host.adapter && host.adapter.caps && host.adapter.caps.rate === false);
    const availSubs = host.adapter?.getSubtitleTracks?.() || m.subtitleTracks || [];
    const hasSubsOrDub = !!(
      !m.isMusic && (
        host.adapter?.caps?.subtitles ||
        m.tmdbId ||
        m.imdbId ||
        m.id ||
        m.title ||
        m.videoId ||
        m.provider === 'youtube' ||
        availSubs.length
      )
    );
    subPillBtn.classList.toggle('hidden', !hasSubsOrDub);
    subBtn.style.display = hasSubsOrDub ? '' : 'none';
    if (hasSubsOrDub) {
      const rawSId = host.adapter?.getSelectedSubtitleId?.() || 'off';
      const sId = availSubs.length ? rawSId : 'off';
      const curSubObj = availSubs.find((t) => t.id === sId) || null;
      const subLangBadge = String(curSubObj?.lang || sId || '').toUpperCase().replace(/^YT-/, '').replace(/^STREAM-/, '').replace(/^OS-/, '').split('-')[0].slice(0, 2);
      const aId = host.adapter?.getSelectedAudioId?.() || 'orig';
      const subTag = !availSubs.length ? 'Altyazı' : (sId !== 'off' ? subLangBadge : 'Kapalı');
      let subSig = 'Altyazı & Ses';
      const curAudTrack = host.adapter?.getAudioTracks?.()?.find?.((t) => t.id === aId);
      const isTrDubId = aId === 'tr' || aId === 'tr-dub' || String(aId || '').startsWith('tr-dub') || aId === 'tr-orig'
        || (curAudTrack && (curAudTrack.targetLang === 'tr' || curAudTrack.audioLang === 'tr' || curAudTrack.lang === 'tr'));
      if (isTrDubId) {
        subSig = (sId && sId !== 'off') ? `TR Dublaj · ${subLangBadge} Alt` : 'TR Dublaj';
      } else if (aId === 'orig' || String(aId || '').startsWith('orig') || aId === 'en' || aId === 'en-orig') {
        subSig = (sId && sId !== 'off') ? `🎬 Orijinal · ${subLangBadge} Alt` : '🎬 Orijinal Ses';
      } else {
        const dubTag = (aId === 'tr-ai-dub' || aId === 'ai-tr') ? '🤖 AI Ses' : (aId === 'en-dub' ? 'EN Dublaj' : ((aId === 'en-ai-dub' || aId === 'ai-en') ? '🤖 EN AI' : 'Orijinal'));
        subSig = `${subTag} · ${dubTag}`;
      }
      if (subPillBtn.dataset.sig !== subSig) {
        subPillBtn.dataset.sig = subSig;
        subPillBtn.replaceChildren(ico('subtitles'), subSig);
      }
      subBtn.classList.toggle('active-sub', sId !== 'off' || aId !== 'orig');
    }
    const hasOrig = !!(m.officialUrl || m.catalogProvider);
    origBtn.classList.toggle('hidden', !hasOrig);
    if (hasOrig) {
      const origSig = formatOpenInProvider(prov?.name || 'Orijinal');
      if (origBtn.dataset.sig !== origSig) {
        origBtn.dataset.sig = origSig;
        origBtn.replaceChildren(ico('externalLink'), origSig);
      }
    }
    const roomPlaying = isRoomMediaPlaying(m);
    const startupGrace = Boolean(host.adapter?.loadedAtMs && Date.now() - host.adapter.loadedAtMs < 3600 && !ctx.userPaused && !host.autoplayBlocked);
    const rawLocalPaused = Boolean(
      host.adapter
      && !host.loading
      && !startupGrace
      && host.adapter.isPaused?.()
      && !host.adapter.isBuffering?.()
      && !host.adapter.video?.seeking
      && (host.adapter.video ? host.adapter.video.readyState >= 2 : true)
    );
    if (!rawLocalPaused || !roomPlaying) {
      localPauseSince = 0;
    } else if (!localPauseSince) {
      localPauseSince = Date.now();
    }
    const localPaused = Boolean(
      (host.adapter && (host.autoplayBlocked || host.adapter.autoplayHardBlocked) && host.adapter.isPaused?.())
      || (
        rawLocalPaused
        && !host.adapter?.wantPlaying
        && (!roomPlaying || host.autoplayBlocked || (localPauseSince > 0 && Date.now() - localPauseSince >= 550))
      )
    );
    const playing = roomPlaying && !localPaused;
    const embedOnly = host.adapter && !host.adapter.caps.overlayClicks;
    const keepControlsShown = (!playing || Boolean(host.loading) || Boolean(host.adapter?.video?.paused)) && !embedOnly;
    controls.classList.toggle('show', keepControlsShown);
    const playIconName = playing ? 'pause' : 'play';
    if (playBtn.dataset.sig !== playIconName) {
      playBtn.dataset.sig = playIconName;
      playBtn.replaceChildren(ico(playIconName));
    }
    if (centerPlayBtn.dataset.sig !== playIconName) {
      centerPlayBtn.dataset.sig = playIconName;
      centerPlayBtn.replaceChildren(ico(playIconName));
    }
    const showCenterHud = Boolean(!playing && !keepControlsShown);
    centerPlayBtn.classList.toggle('is-paused', showCenterHud);
    centerHud.classList.toggle('is-paused', showCenterHud);
    centerHud.classList.toggle('viewer-playing-hidden', Boolean(!isLeader() && playing));
    theaterBtn.classList.toggle('on', Boolean(ctx.isTheaterMode?.()));
    const canShowPip = Boolean(has);
    const canShowCast = Boolean(host.adapter && host.canCast?.());
    castBtn.classList.toggle('hidden', !canShowCast);
    castBtn.style.display = canShowCast ? '' : 'none';
    pipBtn.classList.toggle('on', Boolean(host.isPiP?.() || document.body.classList.contains('mesh-minimized')));
    pipBtn.classList.toggle('hidden', !canShowPip);
    pipBtn.style.display = canShowPip ? '' : 'none';
    const volIconName = isActuallyMuted() ? 'mute' : 'volume';
    if (volBtn.dataset.sig !== volIconName) {
      volBtn.dataset.sig = volIconName;
      volBtn.replaceChildren(ico(volIconName));
      volBtn.setAttribute('aria-label', volIconName === 'mute' ? 'Sesi Aç' : 'Sesi Kapat');
      volBtn.setAttribute('aria-pressed', String(volIconName === 'mute'));
    }
    volWrap.classList.toggle('is-fixed-vol', isIosFixedVol());
    volRange.value = String(isActuallyMuted() ? 0 : Math.max(0, Math.min(100, Number(host.volume ?? 80))));
    const voiceActiveNow = Boolean(ctx.voice?.inCall || ctx.voice?.micOn || ctx.voice?.camOn || ctx.voice?.screenOn);
    miniMicBtn.classList.toggle('hidden', !voiceActiveNow);
    if (voiceActiveNow) {
      miniMicBtn.textContent = ctx.voice?.micOn ? '🎙️' : '🔇';
      miniMicBtn.classList.toggle('on', Boolean(ctx.voice?.micOn));
    }
    const canSeek = !host.adapter || !!host.adapter.caps.seek;
    const leader = isLeader();
    back10Btn.classList.toggle('locked', !leader);
    back10Btn.classList.toggle('disabled-control', !leader);
    fwd10Btn.classList.toggle('locked', !leader);
    fwd10Btn.classList.toggle('disabled-control', !leader);
    if (!leader) {
      back10Btn.setAttribute('data-tip', 'Videoyu yalnızca oda başkanı sarabilir');
      fwd10Btn.setAttribute('data-tip', 'Videoyu yalnızca oda başkanı sarabilir');
    } else {
      back10Btn.setAttribute('data-tip', '10 sn geri');
      fwd10Btn.setAttribute('data-tip', '10 sn ileri');
    }
    playBtn.style.display = canSeek ? '' : 'none';
    playBtn.classList.toggle('locked', !leader);
    playBtn.classList.toggle('disabled-control', !leader);
    centerPlayBtn.classList.toggle('locked', !leader);
    timeline.style.visibility = canSeek ? 'visible' : 'hidden';
    timeline.classList.toggle('locked', !leader || !canSeek);
    mid.style.pointerEvents = embedOnly ? 'none' : 'auto';
    controls.classList.toggle('passthrough-mid', !!embedOnly);
    const hudVisibleNow = controls.classList.contains('show') || controls.classList.contains('ui-active');
    embedTouchHudBtn.classList.toggle('hidden', !(embedOnly && has && !hudVisibleNow));
    const status = `${m.meshStateStatus}|${m.lastActionBy || ''}`;
    if (status !== lastStatus) {
      lastStatus = status;
      if (!playing && m.lastActionBy) showOverlay(`${m.lastActionBy} tarafından duraklatıldı`, 2800);
      else hideOverlay();
    }
    skipBtn.style.display = (state.mesh?.queue || []).length ? '' : 'none';
    gearBtn.style.display = has ? '' : 'none';
    renderCinemaSeats();
    syncMediaSession(m, prov, t, playing, curRate);
  }

  let overlayTimer = null;
  function showOverlay(text, ms = 2500) {
    overlayMsg.textContent = text; overlayMsg.classList.remove('hidden');
    clearTimeout(overlayTimer);
    if (ms) overlayTimer = setTimeout(hideOverlay, ms);
  }
  function hideOverlay() { overlayMsg.classList.add('hidden'); }

  return {
    update,
    showBreakSentOverlay: () => {
      showOverlay('☕ Mola Zamanı — Duraklatma isteği oda kurucusuna gönderildi', 3200);
    },
    showBreakRequestBanner: (userName) => {
      const sender = String(userName || 'Bir izleyici').trim();
      breakBannerText.textContent = `☕ ${sender} Mola Zamanı (duraklatma isteği) gönderdi!`;
      breakBanner.classList.remove('hidden');
      clearTimeout(breakBannerTimer);
      breakBannerTimer = setTimeout(() => {
        breakBanner.classList.add('hidden');
      }, 12000);
    },
    destroy: () => {
      destroyed = true;
      refreshSourcesSeq += 1;
      if (state.mesh?.media && !state.mesh?.curated && !state.mesh.media.isMusic && !state.mesh.media.live && !(host.adapter?.initialSeekPending > 3) && smoothPos > 12) {
        saveWatchProgress({ ...state.mesh.media, poster: state.mesh.media.poster || thumbFor(state.mesh.media) || state.mesh.media.thumbnail || '' }, smoothPos, duration(), { forceCloud: true });
      }
      clearInterval(tickTimer);
      stopMusicSpectrum();
      clearTimeout(uiTimer);
      clearTimeout(breakBannerTimer);
      clearTimeout(overlayTimer);
      clearTimeout(tapTimer);
      clearTimeout(rippleTimer);
      clearTimeout(desktopClickTimer);
      if (sleepTimerId) {
        clearTimeout(sleepTimerId);
        sleepTimerId = null;
      }
      if (errorBox?._autoRetryTimer) {
        clearTimeout(errorBox._autoRetryTimer);
        errorBox._autoRetryTimer = null;
      }
      for (const tid of viewportTimers) clearTimeout(tid);
      viewportTimers.clear();
      closeMenu();
      closeNfModal();
      if (typeof window !== 'undefined' && window.__watchlivoBgTickListeners instanceof Set) {
        window.__watchlivoBgTickListeners.delete(controlsBgTickListener);
      }
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        const ms = navigator.mediaSession;
        for (const act of ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack', 'enterpictureinpicture']) {
          try { ms.setActionHandler(act, null); } catch (_) {}
        }
        try { ms.playbackState = 'none'; ms.metadata = null; } catch (_) {}
      }
      if (typeof document !== 'undefined') {
        if (document.fullscreenElement) {
          try { document.exitFullscreen?.().catch?.(() => {}); } catch (_) {}
        } else if (document.webkitFullscreenElement) {
          try { document.webkitExitFullscreen?.(); } catch (_) {}
        }
      }
      try { screen.orientation?.unlock?.(); } catch (_) {}
      try { stageResizeObs?.disconnect?.(); } catch (e) { /* ignore */ }
      if (typeof document !== 'undefined') {
        document.removeEventListener('pointerdown', onDocMenuOutside);
        document.removeEventListener('focusin', onDocMenuOutside);
      }
      menuBackdrop.remove();
      menu.remove();
      nfModalRoot.remove();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('touchstart', onGlobalTouchStamp, { capture: true });
      window.removeEventListener('touchend', onGlobalTouchStamp, { capture: true });
      clearTimeout(iosFsFallbackTimer);
      iosFsFallbackTimer = null;
      document.removeEventListener('fullscreenchange', onNativeFsChange);
      document.removeEventListener('webkitfullscreenchange', onNativeFsChange);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('orientationchange', onViewportChange);
      document.body.classList.remove('vortex-fs');
      if (typeof window !== 'undefined') {
        if (window.__vortexCloseControlsMenu === closeAllMenusAndModals || window.__vortexCloseControlsMenu === closeMenu) {
          window.__vortexCloseControlsMenu = null;
        }
        if (window.vortexCaptureSceneToChat === onCaptureSceneToChat) window.vortexCaptureSceneToChat = null;
        if (window.vortexGetVideoPosition === onGetVideoPosition) window.vortexGetVideoPosition = null;
        if (window.vortexSeekToTimestamp === onSeekToTimestamp) window.vortexSeekToTimestamp = null;
        window.__wlSyncViewport?.();
      }
    },
    danmaku: (msg) => {
      if (!msg || msg.system || (!msg.text && !msg.gif && !msg.audioNote && !msg.snapshot)) return;
      const inFs = isFullscreenActive();
      if (inFs) {
        let fsStack = frame.querySelector('.fs-chat-stack');
        if (!fsStack) {
          fsStack = h('div', { class: 'fs-chat-stack' });
          frame.append(fsStack);
        }
        while (fsStack.childElementCount >= 4) {
          fsStack.firstElementChild?.remove();
        }
        const pill = h('div', { class: 'fs-chat-pill' },
          h('b', { style: { color: msg.color || '#27DCC8' } }, `${msg.user || 'İzleyici'}: `),
          h('span', {}, msg.text || (msg.audioNote ? '🎙️ Sesli Mesaj' : msg.snapshot ? '📸 Fotoğraf Gönderdi' : 'GIF Gönderdi')));
        fsStack.append(pill);
        setTimeout(() => pill.remove(), 5500);
      }
      if (!danmakuEnabled) return;
      if (!msg.text) return;
      while (danmakuLayer.childElementCount >= 20) {
        danmakuLayer.firstElementChild?.remove();
      }
      const fh = Math.max(100, frame.clientHeight || 200);
      const topOffsetsPx = inFs
        ? [16, 48, 80, 112, 144]
        : (fh < 148 ? [6, 33, 60] : [10, 40, 70]);
      const nextLaneIdx = (Number(danmakuLayer.dataset.laneIdx || 0) + 1) % topOffsetsPx.length;
      danmakuLayer.dataset.laneIdx = String(nextLaneIdx);
      const item = h('div', {
        class: 'danmaku-item',
        style: { top: `${topOffsetsPx[nextLaneIdx]}px`, color: '#ffffff', pointerEvents: 'none' },
      }, `${msg.user ? msg.user + ': ' : ''}${msg.text}`);
      danmakuLayer.append(item);
      setTimeout(() => item.remove(), 12000);
    },
    syncStatus: (s) => {
      const ms = Math.round((s.delta || 0) * 1000);
      syncDot.style.background = s.mode === 'inSync' || s.mode === 'paused' || s.mode === 'live' || s.mode === 'embed'
        ? '#27DCC8'
        : s.mode === 'buffering' || Math.abs(ms) < 400
          ? '#f59e0b'
          : '#ff3b5c';
      syncText.textContent = s.mode === 'idle' || s.mode === 'live' || s.mode === 'embed'
        ? 'Senkron'
        : s.mode === 'buffering'
          ? `${ms >= 0 ? '+' : ''}${Math.round(ms / 1000)}sn · Önbellek`
          : `${ms >= 0 ? '+' : ''}${ms}ms · Senkron`;
      frame.dataset.syncMode = s.mode;
      frame.dataset.syncDelta = String(ms);
    },
    playerEvent: (ev, arg) => {
      if (ev === 'subtitle-cue') {
        const curSub = host.adapter?.getSelectedSubtitleId?.() || 'off';
        const primaryTxt = curSub === 'off' ? '' : (typeof arg === 'object' ? (arg?.primary || '') : (arg || ''));
        const secondaryTxt = curSub === 'off' ? '' : (typeof arg === 'object' ? (arg?.secondary || '') : '');
        subCue.textContent = primaryTxt;
        dualCue.textContent = secondaryTxt;
        dualCue.classList.toggle('hidden', !secondaryTxt);
        subOverlay.classList.toggle('hidden', !(primaryTxt || secondaryTxt) || curSub === 'off');
        return;
      }
      if (ev === 'volume') {
        // v314: Voice auto-ducking ramps volume every 30ms — never run full controls.update() (which mutates 20+ DOM nodes and cuts FPS in half!).
        updateUnmuteVisibility();
        return;
      }
      if (ev === 'pip-change') {
        pipBtn.classList.toggle('on', Boolean(arg));
        return;
      }
      if (ev === 'dub-found') {
        if (host.adapter) host.adapter._pendingDubFoundToast = false;
        toast('🇹🇷 Türkçe Dublaj bulundu');
        if (!menu.classList.contains('hidden')) renderMenuView(currentMenuView);
        update();
        return;
      }
      if (ev === 'tracks-changed') {
        if (host.adapter?._pendingDubFoundToast) {
          host.adapter._pendingDubFoundToast = false;
          toast('🇹🇷 Türkçe Dublaj bulundu');
        }
        if (!menu.classList.contains('hidden')) renderMenuView(currentMenuView);
        update();
        return;
      }
      if (ev === 'quality-auto' && arg) {
        const nowQ = Date.now();
        if (!lastAutoQualityOverlayAt || nowQ - lastAutoQualityOverlayAt > 9000) {
          lastAutoQualityOverlayAt = nowQ;
          const qTag = arg.tag || (arg.height ? `${arg.height}p` : 'HD');
          if (arg.direction === 'down') {
            showOverlay(`📶 İnternet yavaşladı · Kalite otomatik ${qTag} yapıldı`, 2800);
          } else if (arg.direction === 'up') {
            showOverlay(`📶 Bağlantı hızlandı · Kalite otomatik ${qTag} yükseltildi`, 2400);
          }
        }
        if (!menu.classList.contains('hidden') && currentMenuView === 'quality') renderMenuView('quality');
        update();
        return;
      }
      const mCur = state.mesh?.media;
      const mRevealKey = mCur ? `${mCur.tmdbId || mCur.id || mCur.videoId || mCur.title || ''}:${mCur.season || 0}:${mCur.episode || 0}` : '';
      if (ev === 'loading' || (ev === 'buffering' && arg)) {
        loading.classList.remove('hidden');
        if (ev === 'loading' && mRevealKey && mRevealKey !== lastRevealedMediaKey) {
          lastRevealedMediaKey = mRevealKey;
          revealControls(3200);
        }
      } else if (ev === 'ready' || ev === 'play' || (ev === 'buffering' && !arg) || ev === 'loaded') {
        if (errorBox._autoRetryTimer) { clearTimeout(errorBox._autoRetryTimer); errorBox._autoRetryTimer = null; }
        const vNow = host.adapter?.video;
        const hasPaintedFrame = !vNow || Boolean(host.adapter?.isMusic) || (vNow.readyState >= 2 && vNow.videoWidth > 0);
        if (hasPaintedFrame || ev === 'play' || !errorBox.classList.contains('hidden') || !unmute.classList.contains('hidden')) {
          loading.classList.add('hidden');
        }
        errorBox.classList.add('hidden');
        applyVideoFilter();
        syncVideoStageBounds(true);
        host.adapter?.subs?.onTimeUpdate?.(position(), true);
        if ((ev === 'ready' || ev === 'loaded') && mRevealKey && mRevealKey !== lastRevealedMediaKey) {
          lastRevealedMediaKey = mRevealKey;
          errorBox._autoRetryCount = 0;
          revealControls(3000);
        }
      }
      if (ev === 'ended' && (state.mesh?.queue || []).length === 0) {
        const m = state.mesh?.media;
        const parsedEnded = String(m?.title || '').match(/S(\d+)\s*:\s*B(\d+)|(\d+)\.\s*Sezon\s*(\d+)\.\s*Bölüm/i);
        const isMovieEnded = m?.mediaType === 'movie' || /Tam Film/i.test(String(m?.channel || ''));
        if (m && !isMovieEnded && (m.mediaType === 'tv' || parsedEnded) && isLeader()) {
          const curS = Number(m.season || parsedEnded?.[1] || parsedEnded?.[3] || 1);
          const curE = Number(m.episode || parsedEnded?.[2] || parsedEnded?.[4] || 1);
          if (cancelledNextEpKey !== `${m.tmdbId || m.id || m.title}_${curS}_${curE}`) {
            triggerNextEpisode();
          }
        }
      }
      if (ev === 'unmuted') {
        if (!unmute.classList.contains('hidden')) unmute.classList.add('hidden');
        return;
      }
      if (ev === 'autoplay-blocked') unmute.classList.remove('hidden');
      if (ev === 'error') {
        if (errorBox._autoRetryTimer) { clearTimeout(errorBox._autoRetryTimer); errorBox._autoRetryTimer = null; }
        const mErr = state.mesh?.media;
        const canRefresh = Boolean(mErr && !mErr.isMusic && !mErr.live && !state.mesh?.curated && (mErr.tmdbId || mErr.imdbId || mErr.title));
        const hasAltServers = Boolean(mErr && !mErr.isMusic && !mErr.live && !state.mesh?.curated && ((mErr.servers?.length || 0) > 1 || (mErr.altUrls?.length || 0) > 0));
        const errKey = String(mErr?.tmdbId || mErr?.id || mErr?.url || '');
        if (errorBox._autoRetryKey !== errKey) { errorBox._autoRetryKey = errKey; errorBox._autoRetryCount = 0; }
        const willAutoRetry = canRefresh && (errorBox._autoRetryCount || 0) < 2;
        const subNote = willAutoRetry
          ? `${arg ? `${arg} — ` : ''}6 saniye içinde otomatik yenileniyor…`
          : (arg || '');
        fill(
          errorBox,
          h('b', {}, 'Oynatıcı hatası'),
          h('div', { class: 'dim' }, subNote),
          h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '6px' } },
            hasAltServers ? h('button', { class: 'btn primary', onclick: (e) => { e.stopPropagation(); if (errorBox._autoRetryTimer) { clearTimeout(errorBox._autoRetryTimer); errorBox._autoRetryTimer = null; } toggleMenu('servers'); } }, '📡 Sunucu Değiştir') : null,
            canRefresh ? h('button', { class: hasAltServers ? 'btn' : 'btn primary', onclick: () => { if (errorBox._autoRetryTimer) { clearTimeout(errorBox._autoRetryTimer); errorBox._autoRetryTimer = null; } refreshCurrentStreamSources(); } }, '🔄 Yayını Yenile') : null,
            canSelectVideo() ? h('button', { class: 'btn', onclick: () => { if (errorBox._autoRetryTimer) { clearTimeout(errorBox._autoRetryTimer); errorBox._autoRetryTimer = null; } if (isFullscreenActive()) toggleFullscreen(); setView('left', 'Search'); ctx.layout.update(); } }, 'Başka video seç') : null,
            isFullscreenActive() ? h('button', { class: 'btn', onclick: () => toggleFullscreen() }, '⛶ Tam Ekrandan Çık') : null,
          ),
        );
        errorBox.classList.remove('hidden');
        if (willAutoRetry) {
          errorBox._autoRetryCount = (errorBox._autoRetryCount || 0) + 1;
          errorBox._autoRetryTimer = setTimeout(() => {
            errorBox._autoRetryTimer = null;
            if (!errorBox.classList.contains('hidden') && state.mesh?.media) {
              refreshCurrentStreamSources();
            }
          }, 6000);
        }
      }
      if (ev === 'loading' || ev === 'empty') { if (errorBox._autoRetryTimer) { clearTimeout(errorBox._autoRetryTimer); errorBox._autoRetryTimer = null; } errorBox.classList.add('hidden'); unmute.classList.add('hidden'); subOverlay.classList.add('hidden'); stopMusicSpectrum(); }
      if (ev === 'playing' || ev === 'play' || ev === 'pause' || ev === 'ended') { syncMusicSpectrum(); }
      update();
    },
    showUnmute: (b) => {
      if (!b) host.userUnlocked = true;
      updateUnmuteVisibility();
    },
    floatEmoji: (emoji, senderName) => {
      if (senderName) {
        seatReactions.set(String(senderName), { emoji, at: Date.now() });
        renderCinemaSeats();
      }
      let fxMode = 'on';
      try { fxMode = localStorage.getItem('vortex_emoji_fx') || 'on'; } catch (_) {}
      if (fxMode === 'off') return;
      const existing = frame.querySelectorAll('.float-emoji');
      const maxCount = fxMode === 'minimal' ? 4 : 16;
      if (existing.length >= maxCount) existing[0].remove();
      const el = h('div', { class: 'float-emoji', style: { left: fxMode === 'minimal' ? `${75 + Math.random() * 18}%` : `${10 + Math.random() * 80}%` } }, emoji);
      frame.append(el); setTimeout(() => el.remove(), 2500);
    },
  };
}
