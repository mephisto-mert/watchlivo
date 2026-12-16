// Watchlivo entry: profile bootstrap + hash router (#/ home, #/mesh/:id) — Rave home ⇄ mesh navigation parity.
import { state, set, syncSocialState, updateFriendAction, pushPresenceHeartbeat } from './store.js?v=20261216_v405';
import { loadProfile, saveProfile, avatar, profileSetup, openDmModal, checkRedirectAuth, verifyAndRefreshSession, preloadFirebaseAuth, provisionGuestWithRecovery } from './profile.js?v=20261216_v405';
import { renderHome, destroyHome } from './views/home.js?v=20261216_v405';
import { openLegalModal, openContactModal, openStatsModal } from './views/site-footer.js?v=20261216_v405';
import { api, humanApiError } from './api.js?v=20261216_v405';
import { h, popup, toast, initPwaInstallPrompt } from './ui.js?v=20261216_v405';

const MODULE_VER = (() => {
  try { return new URL(import.meta.url).searchParams.get('v') || '20261202_v255'; } catch (_) { return '20261202_v255'; }
})();

let _meshMod = null;
let _meshModPromise = null;

function loadMeshModule() {
  if (_meshMod) return Promise.resolve(_meshMod);
  if (!_meshModPromise) {
    _meshModPromise = import('./views/mesh.js?v=20261216_v405')
      .then((mod) => {
        _meshMod = mod;
        return mod;
      })
      .catch((err) => {
        _meshModPromise = null;
        throw err;
      });
  }
  return _meshModPromise;
}

function leaveMeshSafe(full = true) {
  _meshMod?.leaveMeshView?.(full);
}

const MODAL_ROUTES = new Set(['about', 'privacy', 'terms', 'dmca', 'contact', 'stats']);

function parseRoute() {
  const searchParams = new URLSearchParams(location.search);
  const legacyRoom = searchParams.get('room');
  if (legacyRoom && !location.hash) {
    searchParams.delete('room');
    const rem = searchParams.toString();
    history.replaceState({}, '', `/#/mesh/${encodeURIComponent(legacyRoom)}${rem ? '?' + rem : ''}`);
  }
  const hash = location.hash.replace(/^#/, '') || '/';
  const [path, query = ''] = hash.split('?');
  const parts = path.split('/').filter(Boolean);
  const params = {
    ...Object.fromEntries(new URLSearchParams(location.search)),
    ...Object.fromEntries(new URLSearchParams(query)),
  };
  if (parts[0] === 'mesh' && parts[1]) {
    let roomId = parts[1];
    try { roomId = decodeURIComponent(parts[1]); } catch (_) {}
    return { name: 'mesh', params: { ...params, id: roomId } };
  }
  if (parts[0] === 'u' && parts[1]) {
    let hdl = parts[1];
    try { hdl = decodeURIComponent(parts[1]); } catch (_) {}
    hdl = hdl.replace(/^@+/, '').trim().slice(0, 40);
    if (hdl) return { name: 'home', params: { ...params, modal: `u:${hdl}` } };
  }
  const pathParts = (location.pathname || '/').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
  if ((!location.hash || location.hash === '#' || location.hash === '#/') && pathParts[0]?.toLowerCase() === 'u' && pathParts[1]) {
    let hdl = pathParts[1];
    try { hdl = decodeURIComponent(pathParts[1]); } catch (_) {}
    hdl = hdl.replace(/^@+/, '').trim().slice(0, 40);
    if (hdl) return { name: 'home', params: { ...params, modal: `u:${hdl}` } };
  }
  const hashSeg = (parts[0] || '').toLowerCase();
  const pathSeg = (pathParts[0] || '').toLowerCase();
  if (MODAL_ROUTES.has(hashSeg)) {
    return { name: 'home', params: { ...params, modal: hashSeg } };
  }
  if ((!location.hash || location.hash === '#' || location.hash === '#/') && MODAL_ROUTES.has(pathSeg)) {
    return { name: 'home', params: { ...params, modal: pathSeg } };
  }
  return { name: 'home', params };
}

let current = null;
let activeMeshRoomId = null;
let enteringMeshRoomId = null;
let _skipNextHashRoute = false;
let _lastRouteModalKey = '';
window.__wlResetRouteModalKey = () => { _lastRouteModalKey = ''; };

function openModalForRouteKey(key) {
  if (!key || document.querySelector('.popup-backdrop:not(.is-closing)')) return;
  if (key.startsWith('u:')) {
    const hdl = key.slice(2).replace(/^@+/, '').trim();
    if (hdl) window.vortexOpenUserProfile?.({ handle: hdl, name: `@${hdl}` });
    return;
  }
  if (['about', 'privacy', 'terms', 'dmca'].includes(key)) {
    openLegalModal(key);
  } else if (key === 'contact') {
    openContactModal('contact');
  } else if (key === 'stats') {
    openStatsModal();
  }
}

function closeOpenUiLayers() {
  const ctxMenu = document.querySelector('.context-menu');
  if (ctxMenu) {
    ctxMenu.remove();
    return true;
  }
  const backs = Array.from(document.querySelectorAll('.popup-backdrop:not(.is-closing), .modal-backdrop'));
  if (backs.length) {
    const top = backs[backs.length - 1];
    if (typeof top._closePopup === 'function') top._closePopup();
    else top.remove();
    _lastRouteModalKey = '';
    return true;
  }
  if (document.querySelector('.ctl-menu:not(.hidden)')) {
    window.__vortexCloseControlsMenu?.();
    return true;
  }
  if (activeMeshRoomId && state.mesh && (state.view?.left !== 'Collapsed' || state.view?.right !== 'Collapsed')) {
    set({ view: { left: 'Collapsed', right: 'Collapsed' } });
    return true;
  }
  return false;
}

function ensureViewRoots(app) {
  let homeRoot = document.getElementById('home-root');
  let meshRoot = document.getElementById('mesh-root');
  if (!homeRoot || !meshRoot) {
    homeRoot = document.createElement('div');
    homeRoot.id = 'home-root';
    homeRoot.className = 'app-view-root hidden';
    meshRoot = document.createElement('div');
    meshRoot.id = 'mesh-root';
    meshRoot.className = 'app-view-root hidden';
    app.replaceChildren(homeRoot, meshRoot);
  }
  return { homeRoot, meshRoot };
}

window.vortexMinimizeRoom = () => {
  if (!activeMeshRoomId) {
    navigate('/');
    return;
  }
  window.__vortexCancelChatVoiceRec?.();
  window.__activeSubsController?.stopDubAudio?.();
  try {
    if (localStorage.getItem('vortex_bg_audio') === 'off') {
      window.__kinoxHost?.adapter?.pause?.();
    }
  } catch (_) {}
  window.__vortexCloseControlsMenu?.();
  document.querySelectorAll('.settings-menu.is-body-portal, .ctl-menu.is-body-portal, .ctl-menu-backdrop.is-body-portal').forEach((m) => m.remove());
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  document.body.classList.add('mesh-minimized');
  document.body.classList.remove('vortex-fs', 'theater-mode');
  toast('🗗 Oda sağ alta küçültüldü · Gezinmeye devam edebilirsin');
  navigate('/');
};

window.vortexRestoreRoom = () => {
  if (!activeMeshRoomId) return;
  document.body.classList.remove('mesh-minimized');
  navigate(`/mesh/${encodeURIComponent(activeMeshRoomId)}`);
};

window.vortexCloseMinimizedRoom = () => {
  document.body.classList.remove('mesh-minimized', 'vortex-fs', 'theater-mode');
  window.__vortexCloseControlsMenu?.();
  document.querySelectorAll('.settings-menu.is-body-portal, .ctl-menu.is-body-portal, .ctl-menu-backdrop.is-body-portal').forEach((m) => m.remove());
  activeMeshRoomId = null;
  leaveMeshSafe(true);
  const meshRoot = document.getElementById('mesh-root');
  if (meshRoot) {
    meshRoot.replaceChildren();
    meshRoot.classList.add('hidden');
  }
  toast('Odadan ayrıldın');
};

let routeGen = 0;

async function route() {
  const myRouteGen = ++routeGen;
  const r = parseRoute();
  const app = document.getElementById('app');
  const { homeRoot, meshRoot } = ensureViewRoots(app);
  set({ route: r });
  document.body.classList.toggle('in-room', r.name === 'mesh');
  const closeNavPopups = () => {
    document.querySelectorAll('.modal-backdrop, .popup-backdrop').forEach((el) => {
      if (el.dataset?.persistOnNavigate === '1') return;
      if (typeof el._closePopup === 'function') el._closePopup();
      else el.remove();
    });
  };
  if (r.name === 'mesh') {
    document.body.classList.remove('mesh-minimized');
    closeNavPopups();
    if (current === 'home') destroyHome();
    homeRoot?.replaceChildren?.();
    homeRoot.classList.add('hidden');
    meshRoot.classList.remove('hidden');
    const hasMeshDom = Boolean(meshRoot.querySelector('.mesh-layout'));
    if (enteringMeshRoomId === r.params.id) {
      if (hasMeshDom) window.dispatchEvent(new Event('resize'));
    } else if (activeMeshRoomId !== r.params.id || !state.mesh || !hasMeshDom) {
      if (activeMeshRoomId && activeMeshRoomId !== r.params.id) {
        leaveMeshSafe(true);
      }
      activeMeshRoomId = r.params.id;
      enteringMeshRoomId = r.params.id;
      try {
        const { enterMesh } = await loadMeshModule();
        if (routeGen !== myRouteGen || activeMeshRoomId !== r.params.id) return;
        await enterMesh(meshRoot, r.params);
      } catch (err) {
        console.error('[Route] enterMesh error:', err);
        activeMeshRoomId = '';
        meshRoot.classList.add('hidden');
        meshRoot.replaceChildren?.();
        document.body.classList.remove('in-room');
        homeRoot.classList.remove('hidden');
        renderHome(homeRoot);
        toast('Odaya bağlanırken hata oluştu, ana sayfaya dönüldü.');
      } finally {
        if (enteringMeshRoomId === r.params.id) enteringMeshRoomId = null;
      }
    } else {
      window.dispatchEvent(new Event('resize'));
      if (String(r.params.autocall || '') === '1') {
        try { history.replaceState({}, '', `#/mesh/${encodeURIComponent(r.params.id)}`); } catch (_) {}
        if (!window.__kinoxVoice?.inCall) {
          setTimeout(() => window.__kinoxVoice?.joinCall?.({ withMic: true }), 180);
        }
      }
    }
  } else {
    closeNavPopups();
    if (activeMeshRoomId && state.mesh) {
      window.__vortexCancelChatVoiceRec?.();
      window.__activeSubsController?.stopDubAudio?.();
      try {
        if (localStorage.getItem('vortex_bg_audio') === 'off') {
          window.__kinoxHost?.adapter?.pause?.();
        }
      } catch (_) {}
      document.body.classList.add('mesh-minimized');
    }
    const keepMinimized = Boolean(activeMeshRoomId && document.body.classList.contains('mesh-minimized') && state.mesh);
    if (!keepMinimized) {
      document.body.classList.remove('mesh-minimized');
      if (activeMeshRoomId) {
        activeMeshRoomId = null;
        leaveMeshSafe(true);
      }
      for (const overlayId of ['popup-root', 'toast-root']) {
        const ov = document.getElementById(overlayId);
        if (ov && meshRoot.contains(ov) && document.body) {
          document.body.appendChild(ov);
        }
      }
      meshRoot.replaceChildren();
      meshRoot.classList.add('hidden');
    } else {
      meshRoot.classList.remove('hidden');
    }
    homeRoot.classList.remove('hidden');
    renderHome(homeRoot);
    homeRoot.querySelectorAll('.wl-seo-article-box').forEach((el) => {
      if (!el.closest('#wl-site-footer-wrap')) el.remove();
    });
    const modalKey = r.params?.modal || '';
    if (modalKey && _lastRouteModalKey !== modalKey) {
      _lastRouteModalKey = modalKey;
      setTimeout(() => openModalForRouteKey(modalKey), 30);
    } else if (!modalKey) {
      _lastRouteModalKey = '';
    }
  }
  current = r.name;
}

export function navigate(path) {
  const clean = String(path || '/').replace(/^#+/, '');
  if (location.hash === `#${clean}`) route();
  else location.hash = clean;
}
window.vortexNavigate = navigate;

async function boot() {
  initPwaInstallPrompt();
  if (!window.__wlSpaModalLinkBound) {
    window.__wlSpaModalLinkBound = true;
    document.addEventListener('click', (e) => {
      const a = e.target?.closest?.('a[href]');
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      try {
        const u = new URL(a.getAttribute('href'), location.origin);
        if (u.origin !== location.origin) return;
        const seg = u.pathname.replace(/^\/+|\/+$/g, '').split('/')[0].toLowerCase();
        if (MODAL_ROUTES.has(seg)) {
          e.preventDefault();
          history.pushState({}, '', u.pathname);
          _lastRouteModalKey = '';
          route();
        }
      } catch (_) {}
    });
  }
  document.querySelector('.skip-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    const target = document.querySelector('#mesh-root:not(.hidden)') || document.getElementById('home-main') || document.getElementById('app');
    if (target instanceof HTMLElement) {
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      try { target.focus({ preventScroll: true }); } catch (_) {}
      try { target.scrollIntoView({ block: 'start' }); } catch (_) {}
    }
  });
  if (navigator.userAgent.includes('WatchlivoApp') || window.isWatchlivoNativeIOS || window.webkit?.messageHandlers?.watchlivoPiP || window.Android || navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches) {
    document.documentElement.classList.add('is-apk', 'is-native-apk');
  }
  let safeAreaProbe = null;
  const readSafeAreaInsets = () => {
    if (!document.body) return { top: 0, right: 0, bottom: 0, left: 0 };
    if (!safeAreaProbe || !safeAreaProbe.isConnected) {
      safeAreaProbe = document.getElementById('wl-safe-area-probe');
      if (!safeAreaProbe) {
        safeAreaProbe = document.createElement('div');
        safeAreaProbe.id = 'wl-safe-area-probe';
        safeAreaProbe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;display:block !important;pointer-events:none;visibility:hidden;z-index:-1;padding-top:env(safe-area-inset-top,0px);padding-right:env(safe-area-inset-right,0px);padding-bottom:env(safe-area-inset-bottom,0px);padding-left:env(safe-area-inset-left,0px);';
        document.body.appendChild(safeAreaProbe);
      }
    }
    const cs = window.getComputedStyle(safeAreaProbe);
    return {
      top: Math.max(0, Math.round(parseFloat(cs.paddingTop) || 0)),
      right: Math.max(0, Math.round(parseFloat(cs.paddingRight) || 0)),
      bottom: Math.max(0, Math.round(parseFloat(cs.paddingBottom) || 0)),
      left: Math.max(0, Math.round(parseFloat(cs.paddingLeft) || 0)),
    };
  };
  let _maxPortraitVpH = (typeof window !== 'undefined' && window.innerHeight >= window.innerWidth) ? window.innerHeight : 0;
  let _maxLandscapeVpH = (typeof window !== 'undefined' && window.innerWidth > window.innerHeight) ? window.innerHeight : 0;
  let _globalFocusAt = 0;
  const _isTextField = (node) => Boolean(
    node && /^(INPUT|TEXTAREA)$/i.test(node.tagName) &&
    !['range', 'checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'color'].includes(String(node.type || '').toLowerCase())
  );
  const _isTouchMobileVp = () => Boolean(
    (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches) ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0 && typeof window !== 'undefined' && window.innerWidth <= 960)
  );
  const syncAppViewportMetrics = () => {
    const root = document.documentElement;
    const vv = window.visualViewport;
    const rawW = Math.round(window.innerWidth || root.clientWidth || 390);
    const rawH = Math.round(window.innerHeight || root.clientHeight || 844);
    const vvH = vv ? Math.round(vv.height) : rawH;
    const w = Math.max(280, rawW);
    const activeEl = document.activeElement;
    const isTextFocused = _isTextField(activeEl);
    const inRoomChat = Boolean(document.body?.classList?.contains('in-room') && activeEl?.closest?.('#mesh-root'));
    const isLandscapeRaw = rawW > rawH * 1.08;
    if (!isTextFocused && !document.body?.classList?.contains('kb-open')) {
      if (isLandscapeRaw) _maxLandscapeVpH = Math.max(_maxLandscapeVpH, rawH, vvH || 0);
      else _maxPortraitVpH = Math.max(_maxPortraitVpH, rawH, vvH || 0);
    }
    const baseVpH = isLandscapeRaw
      ? Math.max(_maxLandscapeVpH, Math.min(rawW, rawH))
      : Math.max(_maxPortraitVpH, rawH, vvH || 0);
    const shrinkKb = Boolean(isTextFocused && ((vv && (baseVpH - vvH > 95)) || (baseVpH - rawH > 95)));
    const focusGraceKb = Boolean(isTextFocused && _isTouchMobileVp() && (Date.now() - _globalFocusAt < 650));
    if (!inRoomChat && document.body) {
      const globalKbOpen = shrinkKb || focusGraceKb;
      const globalPortrait = !isLandscapeRaw || (_maxPortraitVpH > 0 && rawW <= 600);
      document.body.classList.toggle('kb-open', globalKbOpen);
      document.body.classList.toggle('kb-portrait', Boolean(globalKbOpen && globalPortrait));
      document.body.classList.toggle('kb-home-search', Boolean(globalKbOpen && activeEl?.closest?.('.home-search')));
      document.body.classList.toggle('kb-modal-focus', Boolean(globalKbOpen && activeEl?.closest?.('#popup-root, .popup-backdrop, .popup')));
      if (!globalKbOpen) document.body.classList.remove('kb-chat-focus');
    }
    const isFsActive = Boolean(document.fullscreenElement || document.webkitFullscreenElement || document.body?.classList?.contains('vortex-fs'));
    const kbOpen = !isFsActive && Boolean(document.body?.classList?.contains('kb-open'));
    const insets = readSafeAreaInsets();
    const isIos = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
    const isStandalone = typeof window !== 'undefined' && (
      window.navigator?.standalone === true ||
      window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
      Boolean(window.isWatchlivoNativeIOS || window.webkit?.messageHandlers?.watchlivoPiP)
    );
    const screenH = Math.round(window.screen?.height || 0);
    const screenW = Math.round(window.screen?.width || 0);
    const portraitScreenH = Math.max(screenH, screenW);
    const statusDiff = portraitScreenH - rawH;
    const isMobilePortrait = w <= 900 && rawH >= rawW;
    const isIosFullBleed = isIos && isStandalone;
    const isIosWebClipShort = isIosFullBleed && !kbOpen && isMobilePortrait && statusDiff >= 20 && statusDiff <= 80;
    const fullH = isFsActive ? Math.max(rawH, vvH || 0) : (isIosWebClipShort ? portraitScreenH : rawH);
    const h = Math.max(kbOpen ? 120 : 240, kbOpen ? Math.min(rawH, vvH || rawH) : fullH);
    let topSafeOffset = insets.top;
    let bottomSafeOffset = insets.bottom;
    if (isMobilePortrait) {
      if (isIosFullBleed) {
        const minTop = portraitScreenH >= 812 ? 47 : 20;
        topSafeOffset = Math.max(insets.top, minTop);
        bottomSafeOffset = Math.max(insets.bottom, 18);
      } else if (isIos) {
        topSafeOffset = insets.top;
        bottomSafeOffset = Math.max(insets.bottom, 18);
      } else {
        topSafeOffset = insets.top;
        bottomSafeOffset = Math.max(insets.bottom, 14);
      }
    }
    root.style.setProperty('--app-width', `${w}px`);
    root.style.setProperty('--layout-height', `${fullH}px`);
    root.style.setProperty('--app-height', `${h}px`);
    if (kbOpen) {
      if (!inRoomChat) {
        const vvTop = vv ? Math.max(0, Math.min(Math.max(0, rawH - h), Math.round(vv.offsetTop || 0))) : 0;
        root.style.setProperty('--vvh', `${h}px`);
        root.style.setProperty('--vv-top', `${vvTop}px`);
      }
    } else {
      root.style.setProperty('--vvh', `${h}px`);
      root.style.setProperty('--vv-top', '0px');
    }
    root.style.setProperty('--safe-top-px', `${insets.top}px`);
    root.style.setProperty('--safe-bottom-px', `${insets.bottom}px`);
    root.style.setProperty('--top-safe-offset', `${topSafeOffset}px`);
    root.style.setProperty('--bottom-safe-offset', `${bottomSafeOffset}px`);
    if (!kbOpen && !isTextFocused && (window.scrollX !== 0 || window.scrollY !== 0)) {
      window.scrollTo(0, 0);
    }
  };
  document.addEventListener('focusin', (ev) => {
    if (!_isTextField(ev.target)) return;
    _globalFocusAt = Date.now();
    syncAppViewportMetrics();
    setTimeout(syncAppViewportMetrics, 120);
    setTimeout(() => {
      syncAppViewportMetrics();
      if (ev.target && ev.target.isConnected && !ev.target.closest?.('#mesh-root .chatbar')) {
        try { ev.target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
      }
    }, 300);
  }, { passive: true });
  document.addEventListener('focusout', () => {
    setTimeout(syncAppViewportMetrics, 80);
    setTimeout(syncAppViewportMetrics, 260);
  }, { passive: true });
  let _vpSyncRaf = 0;
  const scheduleSyncAppViewportMetrics = () => {
    if (_vpSyncRaf) return;
    _vpSyncRaf = requestAnimationFrame(() => {
      _vpSyncRaf = 0;
      syncAppViewportMetrics();
    });
  };
  window.__wlSyncViewport = syncAppViewportMetrics;
  syncAppViewportMetrics();
  window.addEventListener('resize', scheduleSyncAppViewportMetrics, { passive: true });
  window.addEventListener('orientationchange', () => {
    syncAppViewportMetrics();
    setTimeout(syncAppViewportMetrics, 120);
    setTimeout(syncAppViewportMetrics, 350);
  }, { passive: true });
  const onFsMetricsChange = () => {
    syncAppViewportMetrics();
    setTimeout(syncAppViewportMetrics, 120);
    setTimeout(syncAppViewportMetrics, 350);
  };
  document.addEventListener('fullscreenchange', onFsMetricsChange, { passive: true });
  document.addEventListener('webkitfullscreenchange', onFsMetricsChange, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', scheduleSyncAppViewportMetrics, { passive: true });
    window.visualViewport.addEventListener('scroll', scheduleSyncAppViewportMetrics, { passive: true });
  }
  window.__onWatchlivoAndroidPiP = (active) => {
    document.documentElement.classList.toggle('is-android-pip', Boolean(active));
    window.__kinoxHost?._onAndroidPipModeChange?.(Boolean(active));
    window.dispatchEvent(new Event('resize'));
  };
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted && !state.mesh?.id) {
      pushPresenceHeartbeat().catch(() => {});
      syncSocialState(true).catch(() => {});
    }
  });
  try {
    const nowMs = Date.now();
    const REJOIN_TTL_MS = 6 * 3600 * 1000;
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith('vortex_st_') || k.startsWith('vortex_room_')) {
        localStorage.removeItem(k);
      } else if (k.startsWith('vortex_rejoin_')) {
        try {
          const snap = JSON.parse(localStorage.getItem(k) || 'null');
          if (!snap || !Number.isFinite(Number(snap.ts)) || (nowMs - Number(snap.ts) >= REJOIN_TTL_MS)) {
            localStorage.removeItem(k);
          }
        } catch (_) {
          localStorage.removeItem(k);
        }
      }
    }
  } catch (e) { /* ignore */ }
  const sp = new URLSearchParams(location.search);
  const oobCode = sp.get('oobCode') || '';
  const mode = sp.get('mode') || '';
  const pendingResetOob = (oobCode && mode === 'resetPassword') ? oobCode : '';
  const pendingVerifyOob = (oobCode && mode === 'verifyEmail') ? oobCode : '';
  if (oobCode && mode === 'signIn') {
    const email = sp.get('magic_email') || localStorage.getItem('watchlivo_pending_magic_email') || '';
    if (email) {
      try {
        const res = await api('/api/auth/email-action', {
          method: 'POST',
          body: { action: 'complete_magic_link', email, oobCode },
        });
        if (res?.ok && res.user) {
          saveProfile({ ...res.user, authToken: res.authToken, isGuest: false, verified: true });
          toast(`✓ E-posta bağlantısı ile giriş yapıldı: @${res.user.handle}`);
          history.replaceState({}, '', '/');
        } else if (res && res.ok === false) {
          toast(res.error || 'E-posta bağlantısı doğrulanamadı.');
        }
      } catch (e) {
        toast(humanApiError(e, 'E-posta bağlantısı doğrulanamadı.', 'E-posta ile giriş şu an kenar sunucuda kullanılamıyor.'));
      }
    }
  }
  let pendingTs = 0;
  try { pendingTs = Number(localStorage.getItem('watchlivo_auth_pending_redirect') || 0); } catch (_) {}
  const isRedirectPending = Number.isFinite(pendingTs) && pendingTs > 0 && (Date.now() - pendingTs < 5 * 60 * 1000);
  if (isRedirectPending) {
    toast('Google hesabınız doğrulanıyor, lütfen bekleyin...', 8000);
  }
  let routed = false;
  const start = (p) => {
    set({ self: p });
    if (!routed) {
      routed = true;
      window.addEventListener('hashchange', () => {
        if (_skipNextHashRoute) {
          _skipNextHashRoute = false;
          return;
        }
        route();
      });
      window.addEventListener('popstate', () => {
        const nextR = parseRoute();
        if (activeMeshRoomId && state.mesh && !document.body.classList.contains('mesh-minimized') && nextR.name !== 'mesh') {
          if (closeOpenUiLayers()) {
            _skipNextHashRoute = true;
            try { history.pushState(null, '', `#/mesh/${encodeURIComponent(activeMeshRoomId)}`); } catch (_) {}
            return;
          }
        } else {
          closeOpenUiLayers();
          if (nextR.name !== 'mesh' && (!location.hash || location.hash === '#' || location.hash === '#/')) {
            _lastRouteModalKey = '';
            route();
          }
        }
      });
    }
    route();
  };
  const initialProfile = loadProfile();
  if (initialProfile) {
    if (initialProfile.isGuest && !initialProfile.uid && initialProfile.id) {
      initialProfile.uid = initialProfile.id;
    }
    start(initialProfile);
    if (!initialProfile.isGuest) {
      verifyAndRefreshSession().catch(() => {});
    } else if (typeof fetch === 'function' && (initialProfile.uid || initialProfile.id)) {
      provisionGuestWithRecovery(initialProfile, { storage: 'local' }).catch(() => {});
    }
  } else {
    let guestFallback = null;
    try {
      guestFallback = JSON.parse(sessionStorage.getItem('vortex_temp_guest_v1') || 'null');
    } catch (e) { guestFallback = null; }
    if (!guestFallback || !guestFallback.id || !guestFallback.name || guestFallback.name === 'Misafir İzleyici') {
      const gTag = Math.floor(1000 + Math.random() * 9000);
      const gColors = ['#27DCC8', '#6366f1', '#8b5cf6', '#f43f5e', '#f59e0b', '#22c55e', '#38bdf8', '#ec4899'];
      const gid = 'guest_' + Math.random().toString(36).slice(2, 10);
      guestFallback = {
        id: gid,
        uid: gid,
        name: `Misafir #${gTag}`,
        handle: `misafir_${gid.slice(-6)}`,
        color: gColors[gTag % gColors.length],
        isGuest: true,
      };
      try { sessionStorage.setItem('vortex_temp_guest_v1', JSON.stringify(guestFallback)); } catch (e) { /* ignore */ }
    } else if (!guestFallback.uid && guestFallback.id) {
      guestFallback.uid = guestFallback.id;
      try { sessionStorage.setItem('vortex_temp_guest_v1', JSON.stringify(guestFallback)); } catch (e) { /* ignore */ }
    }
    start(guestFallback);
    if (typeof fetch === 'function' && guestFallback.uid) {
      provisionGuestWithRecovery(guestFallback, { storage: 'session' }).catch(() => {});
    }
    if (!isRedirectPending && (sp.get('login') === '1' || sp.get('auth') === '1')) {
      profileSetup({ dismissable: true, onDone: start });
    }
  }
  if (pendingResetOob) {
    const npInp = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'Yeni şifre (en az 6 karakter)' });
    const cpInp = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'Yeni şifre (tekrar)' });
    const resetErr = h('div', { class: 'wl-auth-err' });
    const resetBox = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
      h('div', { class: 'dim', style: { fontSize: '.82rem' } }, 'Hesabınız için yeni bir şifre belirleyin:'),
      npInp,
      cpInp,
      resetErr);
    popup({
      title: '🔑 Yeni Şifre Belirle',
      kind: 'reset-password',
      content: resetBox,
      options: [
        {
          label: '✓ Şifreyi Güncelle',
          primary: true,
          onClick: async () => {
            resetErr.textContent = '';
            const np = npInp.value;
            if (np.length < 6) {
              resetErr.textContent = 'Şifre en az 6 karakter olmalıdır.';
              npInp.focus();
              return true;
            }
            if (np !== cpInp.value) {
              resetErr.textContent = 'Şifreler eşleşmiyor.';
              cpInp.focus();
              return true;
            }
            try {
              const r = await api('/api/auth/email-action', {
                method: 'POST',
                body: { action: 'confirm_reset_password', oobCode: pendingResetOob, newPassword: np },
              });
              if (!r?.ok) {
                resetErr.textContent = r?.error || 'Şifre sıfırlama bağlantısı geçersiz veya süresi dolmuş.';
                return true;
              }
              try { history.replaceState({}, '', '/'); } catch (_) {}
              toast('✓ Şifreniz güncellendi! Yeni şifrenizle giriş yapabilirsiniz.');
              setTimeout(() => profileSetup({ initialTab: 'login', dismissable: true, onDone: start }), 60);
              return false;
            } catch (e) {
              resetErr.textContent = humanApiError(e, 'Şifre sıfırlama işlemi tamamlanamadı.');
              return true;
            }
          },
        },
        { label: 'Vazgeç' },
      ],
    });
  } else if (pendingVerifyOob) {
    api('/api/auth/email-action', {
      method: 'POST',
      body: { action: 'verify_email', oobCode: pendingVerifyOob },
    }).catch(() => null).finally(() => {
      verifyAndRefreshSession().catch(() => {});
      try { history.replaceState({}, '', '/'); } catch (_) {}
      toast('✓ E-posta doğrulama işlemi tamamlandı.');
    });
  }
  checkRedirectAuth().then((redirectProf) => {
    if (redirectProf) start(redirectProf);
  }).catch(() => {});
  if (!initialProfile || initialProfile.isGuest) {
    setTimeout(() => preloadFirebaseAuth(), 150);
  }
  initPresenceLifecycle();
  initRaveNotifications();
}

function playNotifChime() {
  try {
    const ch = String(localStorage.getItem('vortex_notif_chime') || '').toLowerCase();
    if (ch === '0' || ch === 'off' || ch === 'false') return;
  } catch (_) {}
  if (state.uiPrefs?.notifChime === false) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  const isIos = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  if (isIos && state.mesh?.id) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    if (ctx.state === 'suspended') { ctx.close?.(); return; }
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.06, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.36);
    setTimeout(() => ctx.close?.().catch?.(() => {}), 500);
  } catch (_) {}
}

function initPresenceLifecycle() {
  const sendBeat = (overrideState = '') => {
    const extra = overrideState ? { state: overrideState } : {};
    pushPresenceHeartbeat(extra).catch(() => {});
  };
  setTimeout(() => {
    sendBeat();
    syncSocialState(true).catch(() => {});
  }, 450);

  let presenceIv = null;
  const startPresenceInterval = () => {
    if (presenceIv) clearInterval(presenceIv);
    presenceIv = setInterval(() => {
      if (document.hidden && !state.mesh?.id) return;
      sendBeat();
      syncSocialState(false).catch(() => {});
    }, 45000);
  };
  startPresenceInterval();
  window.addEventListener('pagehide', (ev) => {
    if (presenceIv) {
      clearInterval(presenceIv);
      presenceIv = null;
    }
    if (!ev?.persisted) return;
  });
  window.addEventListener('pageshow', (ev) => {
    if (ev?.persisted) startPresenceInterval();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      sendBeat();
      syncSocialState(true).catch(() => {});
    } else if (!state.mesh?.id) {
      sendBeat('idle');
    }
  });

  const markOffline = (ev) => {
    if (ev?.persisted) return;
    const s = state.self;
    const uid = String(s?.uid || s?.id || '').trim();
    if (!uid) return;
    try {
      const hdrs = { 'Content-Type': 'application/json' };
      const tok = s?.authToken || s?.guestToken || '';
      if (!tok) return;
      hdrs.Authorization = `Bearer ${tok}`;
      fetch('/api/rave/social/presence', {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ uid, state: 'offline' }),
        keepalive: true,
      }).catch(() => {});
    } catch (_) {}
  };
  window.addEventListener('pagehide', markOffline);
}

function initRaveNotifications() {
  let swReg = null;
  if ('serviceWorker' in navigator && !window.isWatchlivoNativeIOS && !window.Android) {
    // Zero-cache network-only SW: never force-reload on controllerchange (prevents double-boot flicker)
    navigator.serviceWorker.register(`/sw.js?v=${encodeURIComponent(MODULE_VER)}`, { updateViaCache: 'none' }).then((reg) => {
      swReg = reg;
      if (reg.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed') {
            nw.postMessage({ type: 'SKIP_WAITING' });
          }
        });
      });
      setTimeout(() => { window.watchlivoPush?.syncIfGranted?.().catch(() => {}); }, 800);
    }).catch(() => {});
    navigator.serviceWorker.addEventListener('message', (ev) => {
      const d = ev.data || {};
      if ((d.type === 'VORTEX_NAVIGATE' || d.type === 'WATCHLIVO_NOTIFICATION_CLICK') && d.url) {
        const cleanHash = String(d.url).replace(/^https?:\/\/[^/]+/i, '').replace(/^\/?#/, '');
        if (cleanHash) window.vortexNavigate?.(cleanHash);
      }
    });
  }

  window.showSystemNotification = (title, opts = {}) => {
    const targetUrl = opts.url || (state.mesh?.id ? `/#/mesh/${state.mesh.id}` : location.href);
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const regPromise = swReg ? Promise.resolve(swReg) : navigator.serviceWorker?.ready;
    regPromise?.then((reg) => {
      reg?.showNotification?.(title, {
        body: opts.body || '',
        icon: opts.icon || '/static/watchlivo-icon-192.png',
        badge: opts.badge || '/static/watchlivo-icon-192.png',
        tag: opts.tag || 'watchlivo-notif',
        data: { url: targetUrl },
      }).catch(() => {});
    }).catch(() => {});
  };

  const ensureStack = () => {
    let st = document.getElementById('rave-notif-stack');
    if (!st) {
      st = h('div', { class: 'rave-notif-stack NotificationWindowApp', id: 'rave-notif-stack' });
      document.body.appendChild(st);
    }
    return st;
  };

  window.vortexShowNotificationCard = (payload = {}) => {
    const nType = String(payload.type || 'room_invite');
    const title = String(payload.title || 'Watchlivo Bildirimi');
    const body = String(payload.body || 'Yeni bir bildirim aldın!');
    const roomId = String(payload.roomId || '');
    const targetUrl = String(payload.url || (roomId ? `/#/mesh/${encodeURIComponent(roomId)}` : ''));
    const stack = ensureStack();
    while (stack.childElementCount >= 3) {
      stack.firstElementChild?.remove();
    }
    playNotifChime();

    const closeCard = () => {
      card.classList.add('is-leaving');
      setTimeout(() => { try { card.remove(); } catch (_) {} }, 180);
    };

    const actionBtns = [];
    if (nType === 'friend_request' && (payload.requestId || payload.fromUid)) {
      actionBtns.push(
        h('button', {
          type: 'button',
          class: 'btn sm primary',
          onclick: async () => {
            closeCard();
            const r = await updateFriendAction('accept', { requestId: payload.requestId || '', targetUid: payload.fromUid || '' });
            if (r?.ok) toast(`🎉 ${payload.fromName || 'Kullanıcı'} ile artık karşılıklı arkadaşsınız!`);
            else toast(r?.error || 'İstek kabul edilemedi.');
          },
        }, '✓ Kabul Et'),
        h('button', {
          type: 'button',
          class: 'btn sm',
          onclick: async () => {
            closeCard();
            const r = await updateFriendAction('decline', { requestId: payload.requestId || '', targetUid: payload.fromUid || '' });
            if (!r?.ok) toast(r?.error || 'İşlem tamamlanamadı.');
          },
        }, 'Reddet')
      );
    } else if ((nType === 'dm' || nType === 'poke' || nType === 'friend_accepted') && payload.fromUid && !roomId) {
      if (nType === 'friend_accepted') {
        actionBtns.push(
          h('button', {
            type: 'button',
            class: 'btn sm',
            onclick: () => {
              closeCard();
              window.vortexOpenFriendsModal?.(null, 'friends');
            },
          }, '👥 Arkadaşlar')
        );
      }
      actionBtns.push(
        h('button', {
          type: 'button',
          class: 'btn sm primary',
          onclick: () => {
            closeCard();
            openDmModal(payload.fromUid);
          },
        }, '💬 Mesaj Aç')
      );
    } else if (roomId || targetUrl) {
      actionBtns.push(
        h('button', {
          type: 'button',
          class: 'btn sm primary',
          onclick: () => {
            closeCard();
            if (targetUrl) {
              const cleanHash = targetUrl.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/?#/, '');
              if (cleanHash && cleanHash !== '/') {
                navigate(cleanHash);
                return;
              }
            }
            if (roomId) navigate(`/mesh/${encodeURIComponent(roomId)}`);
          },
        }, '▶ Odaya Katıl')
      );
    }
    actionBtns.push(h('button', { type: 'button', class: 'btn sm ghost', 'aria-label': 'Bildirimi kapat', onclick: closeCard }, '✕'));

    const leadVisual = payload.fromName
      ? avatar({ name: payload.fromName, color: payload.color || '#27dcc8', avatarUrl: payload.avatarUrl || '' }, 38, { online: true })
      : h('div', { class: 'rave-notif-icon' }, nType === 'dm' ? '💬' : (nType === 'friend_request' ? '👥' : '🎬'));

    const card = h('div', { class: `rave-notif-card is-${nType}` },
      leadVisual,
      h('div', {
        class: 'rave-notif-body',
        style: (nType === 'friend_request' || nType === 'friend_accepted' || nType === 'dm') ? { cursor: 'pointer' } : null,
        onclick: () => {
          if (nType === 'friend_request' || nType === 'friend_accepted') {
            closeCard();
            window.vortexOpenFriendsModal?.(null, nType === 'friend_request' ? 'requests' : 'friends');
          } else if (nType === 'dm' && payload.fromUid) {
            closeCard();
            openDmModal(payload.fromUid);
          }
        },
      },
        h('div', { class: 'rave-notif-title' }, title),
        h('div', { class: 'rave-notif-text' }, body)),
      payload.poster ? h('img', { src: payload.poster, alt: '', class: 'rave-notif-poster', onerror: (e) => e.currentTarget.remove() }) : null,
      h('div', { class: 'rave-notif-actions' }, ...actionBtns),
      h('div', { class: 'rave-notif-timer' }, h('div', { class: 'rave-notif-timer-bar' }))
    );
    stack.appendChild(card);
    setTimeout(() => { if (card.isConnected) closeCard(); }, 12000);

    const pushOptOut = (() => { try { return localStorage.getItem('vortex_push_enabled') === 'off'; } catch (_) { return false; } })();
    if (!pushOptOut && typeof Notification !== 'undefined' && Notification.permission === 'granted' && (document.visibilityState === 'hidden' || payload.forceOsNotification)) {
      const fallbackUrl = roomId ? `/#/mesh/${encodeURIComponent(roomId)}` : (state.mesh?.id ? `/#/mesh/${state.mesh.id}` : location.href);
      const notifPayload = { ...payload, url: payload.url || fallbackUrl };
      if (swReg?.active) {
        swReg.active.postMessage({ type: 'WATCHLIVO_SHOW_NOTIFICATION', payload: notifPayload });
      } else {
        try {
          const n = new Notification(title, { body, icon: '/static/watchlivo-icon-192.png', data: { url: notifPayload.url } });
          n.onclick = () => {
            window.focus();
            if (roomId) navigate(`/mesh/${encodeURIComponent(roomId)}`);
            else if (payload.fromUid) openDmModal(payload.fromUid);
            else if (notifPayload.url) {
              const cleanHash = String(notifPayload.url).replace(/^https?:\/\/[^/]+/i, '').replace(/^\/?#/, '');
              if (cleanHash) window.vortexNavigate?.(cleanHash);
            }
            n.close();
          };
        } catch (e) { /* ignore */ }
      }
    }
  };

  let _cachedVapidPublicKey = '';
  const urlBase64ToUint8Array = (base64String) => {
    const clean = String(base64String || '').trim().replace(/-/g, '+').replace(/_/g, '/');
    const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
    const raw = atob(clean + pad);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  };
  const getSwReg = async () => {
    if (swReg) return swReg;
    if (!('serviceWorker' in navigator)) return null;
    try {
      const ready = await navigator.serviceWorker.ready;
      if (ready) swReg = ready;
      return ready || null;
    } catch (_) {
      return null;
    }
  };
  const hasPushAuthSession = () => Boolean(
    (state.self && !state.self.isGuest && state.self.authToken) ||
    (state.self && state.self.isGuest && state.self.guestToken)
  );
  const fetchVapidPublicKey = async () => {
    if (_cachedVapidPublicKey) return _cachedVapidPublicKey;
    const res = await api('/api/rave/push/vapid-key', { method: 'GET', timeout: 8000 });
    if (!res?.ok || !res.publicKey) throw new Error(res?.error || 'VAPID anahtarı alınamadı.');
    _cachedVapidPublicKey = String(res.publicKey).trim();
    return _cachedVapidPublicKey;
  };

  window.watchlivoPush = {
    isSupported() {
      return Boolean(
        typeof window !== 'undefined' &&
        'serviceWorker' in navigator &&
        'PushManager' in window &&
        typeof Notification !== 'undefined' &&
        !window.isWatchlivoNativeIOS &&
        !window.Android
      );
    },
    async getStatus() {
      const supported = this.isSupported();
      const permission = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
      const optOut = (() => { try { return localStorage.getItem('vortex_push_enabled') === 'off'; } catch (_) { return false; } })();
      if (!supported) {
        return { supported: false, permission, subscribed: false, optOut, active: false };
      }
      let sub = null;
      try {
        const reg = await getSwReg();
        sub = await reg?.pushManager?.getSubscription?.();
      } catch (_) {}
      const subscribed = Boolean(sub);
      const active = Boolean(permission === 'granted' && subscribed && !optOut);
      return { supported: true, permission, subscribed, optOut, active, endpoint: sub?.endpoint || '' };
    },
    async subscribe({ silent = false } = {}) {
      if (!this.isSupported()) {
        return { ok: false, error: 'Bu tarayıcı arka plan Web Push bildirimlerini desteklemiyor.' };
      }
      let perm = Notification.permission;
      if (perm !== 'granted') {
        if (silent) return { ok: false, permission: perm, error: 'permission_not_granted' };
        try { perm = await Notification.requestPermission(); } catch (_) {}
      }
      if (perm !== 'granted') {
        return { ok: false, permission: perm, error: 'Bildirim izni verilmedi.' };
      }
      const reg = await getSwReg();
      if (!reg?.pushManager) {
        return { ok: false, error: 'Service Worker hazır değil.' };
      }
      const publicKey = await fetchVapidPublicKey();
      let sub = await reg.pushManager.getSubscription().catch(() => null);
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }
      const subJson = typeof sub.toJSON === 'function' ? sub.toJSON() : sub;
      try { localStorage.setItem('vortex_push_enabled', 'on'); } catch (_) {}
      if (hasPushAuthSession()) {
        const res = await api('/api/rave/push/subscribe', {
          method: 'POST',
          body: { subscription: subJson, ua: navigator.userAgent || '' },
        });
        if (!res?.ok) {
          return { ok: false, error: res?.error || 'Abonelik sunucuya kaydedilemedi.' };
        }
      }
      return { ok: true, subscription: subJson };
    },
    async unsubscribe() {
      try { localStorage.setItem('vortex_push_enabled', 'off'); } catch (_) {}
      let endpoint = '';
      try {
        const reg = await getSwReg();
        const sub = await reg?.pushManager?.getSubscription?.();
        if (sub) {
          endpoint = sub.endpoint || '';
          if (hasPushAuthSession()) {
            await api('/api/rave/push/unsubscribe', {
              method: 'POST',
              body: { endpoint },
            }).catch(() => {});
          }
          await sub.unsubscribe().catch(() => {});
        }
      } catch (_) {}
      return { ok: true, endpoint };
    },
    async syncIfGranted() {
      if (!this.isSupported()) return { ok: false, skipped: true };
      if (Notification.permission !== 'granted') return { ok: false, skipped: true };
      const optOut = (() => { try { return localStorage.getItem('vortex_push_enabled') === 'off'; } catch (_) { return false; } })();
      if (optOut || !hasPushAuthSession()) return { ok: false, skipped: true };
      try {
        return await this.subscribe({ silent: true });
      } catch (_) {
        return { ok: false, skipped: true };
      }
    },
    async sendTest() {
      if (!hasPushAuthSession()) {
        return { ok: false, error: 'Test bildirimi için oturum açık olmalı.' };
      }
      return await api('/api/rave/push/test', { method: 'POST', body: {} });
    },
  };

  window.vortexRequestPushPermission = async () => {
    if (typeof Notification === 'undefined') {
      toast('Bu tarayıcı bildirimleri desteklemiyor.');
      return false;
    }
    if (window.watchlivoPush?.isSupported?.()) {
      try {
        const res = await window.watchlivoPush.subscribe({ silent: false });
        if (res?.ok) {
          toast('🔔 Arka plan ve masaüstü bildirimleri açıldı!');
          window.vortexShowNotificationCard?.({
            title: '🔔 Bildirimler Aktif',
            body: 'Arkadaşların oda açtığında veya davet gönderdiğinde anında bildirim alacaksın.',
            forceOsNotification: true,
          });
          return true;
        }
        toast(`⚠️ ${res?.error || 'Bildirim izni verilmedi. Tarayıcı adres çubuğundan izin verebilirsin.'}`);
        return false;
      } catch (err) {
        toast(`⚠️ ${humanApiError(err, 'Arka plan bildirimleri açılamadı.')}`);
        return false;
      }
    }
    let perm = Notification.permission;
    if (perm !== 'granted') {
      try { perm = await Notification.requestPermission(); } catch (e) { /* ignore */ }
    }
    if (perm === 'granted') {
      try { localStorage.setItem('vortex_push_enabled', 'on'); } catch (e) { /* ignore */ }
      toast('🔔 Masaüstü bildirimleri açıldı!');
      return true;
    }
    toast('⚠️ Bildirim izni verilmedi. Tarayıcı adres çubuğundan izin verebilirsin.');
    return false;
  };

  window.vortexSendRoomNotification = async (extraOrRoomId = {}, maybeRoomTitle = '') => {
    const extra = typeof extraOrRoomId === 'string'
      ? { roomId: extraOrRoomId, roomTitle: maybeRoomTitle }
      : (extraOrRoomId || {});
    const rid = extra.roomId || state.mesh?.id || '';
    if (!rid) return null;
    const rTitle = extra.roomTitle || state.mesh?.media?.title || state.mesh?.name || 'Sinema Odası';
    const sender = state.self?.name || 'Arkadaşın';
    const qp = new URLSearchParams();
    let pwd = state.route?.params?.pwd || '';
    let rtok = state.mesh?.syncToken || '';
    try {
      if (!pwd) pwd = sessionStorage.getItem('vortex_pwd_' + rid) || '';
      if (!rtok) rtok = sessionStorage.getItem('vortex_st_' + rid) || '';
    } catch (_) {}
    const hasValidRtok = Boolean(rtok && rtok.length < 6000);
    if (pwd) qp.set('pwd', pwd);
    if (rTitle) qp.set('t', rTitle);
    if (hasValidRtok) qp.set('r_tok', rtok);
    const qs = qp.toString();
    const res = await api('/api/rave/notifications/send', {
      method: 'POST',
      body: {
        fromUid: state.self?.uid || state.self?.id || state.clientId,
        fromName: sender,
        roomId: rid,
        roomTitle: rTitle,
        targetUid: extra.targetUid || '*',
        url: `/#/mesh/${encodeURIComponent(rid)}${qs ? '?' + qs : ''}`,
      },
    }).catch(() => null);
    if (res?.ok) {
      toast('🔔 Arkadaşlarına anlık oda daveti bildirimi gönderildi!');
    }
    return res;
  };

  let lastNotifTs = (Date.now() / 1000) - 25;
  const seenNotifIds = new Set();
  try {
    const savedSeen = JSON.parse(sessionStorage.getItem('wl_seen_notifs') || '[]');
    if (Array.isArray(savedSeen)) savedSeen.forEach((id) => seenNotifIds.add(id));
  } catch (_) {}

  const rememberSeen = (id) => {
    seenNotifIds.add(id);
    try {
      sessionStorage.setItem('wl_seen_notifs', JSON.stringify(Array.from(seenNotifIds).slice(-120)));
    } catch (_) {}
  };

  let notifStopped = false;
  let notifInFlight = false;
  let notif404Count = 0;
  let notifFailCount = 0;
  let notifEdgeIdleCount = 0;
  let notifTimer = null;
  let lastNotifPollAt = 0;

  const scheduleNextNotifPoll = (delayMs = 4500) => {
    clearTimeout(notifTimer);
    if (notifStopped) return;
    notifTimer = setTimeout(runNotifPoll, delayMs);
  };

  const runNotifPoll = async () => {
    if (notifStopped || notifInFlight) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      scheduleNextNotifPoll(15000);
      return;
    }
    const uid = state.self?.uid || state.self?.id || state.clientId || '';
    if (!uid) {
      scheduleNextNotifPoll(4500);
      return;
    }
    notifInFlight = true;
    lastNotifPollAt = Date.now();
    let nextDelay = 4500;
    try {
      const name = state.self?.name || '';
      const res = await api(`/api/rave/notifications/poll?uid=${encodeURIComponent(uid)}&name=${encodeURIComponent(name)}&since=${encodeURIComponent(lastNotifTs)}`, { timeout: 9000 });
      if (res?.pollingDisabled === true) {
        notifStopped = true;
        return;
      }
      notif404Count = 0;
      notifFailCount = 0;
      if (res?.ok) {
        const prevReq = Number(state.social?.requestCount || 0);
        const prevUnr = Number(state.social?.totalUnread || 0);
        const nextReq = Number.isFinite(Number(res.requestCount)) ? Number(res.requestCount) : prevReq;
        const nextUnr = Number.isFinite(Number(res.totalUnread)) ? Number(res.totalUnread) : prevUnr;
        if (nextReq !== prevReq || nextUnr !== prevUnr) {
          set({ social: { ...(state.social || {}), requestCount: nextReq, totalUnread: nextUnr } });
        }

        const hasItems = Array.isArray(res.notifications) && res.notifications.length > 0;
        if (hasItems) {
          let needSocialRefresh = false;
          for (const item of res.notifications) {
            if (!item?.id || seenNotifIds.has(item.id)) continue;
            rememberSeen(item.id);
            lastNotifTs = Math.max(lastNotifTs, Number(item.ts || 0));
            if (['friend_request', 'friend_accepted', 'dm', 'room_invite', 'invite_cancelled'].includes(item.type)) {
              needSocialRefresh = true;
            }
            if (item.type === 'invite_cancelled') continue;
            if (item.type === 'dm' && document.querySelector('.wl-dm-root')) continue;
            if (item.type === 'dm' && item.fromUid) {
              let mutedPeers = [];
              try { mutedPeers = JSON.parse(localStorage.getItem('vortex_dm_muted_v1') || '[]'); } catch (_) {}
              if (Array.isArray(mutedPeers) && mutedPeers.includes(String(item.fromUid))) continue;
            }
            if (item.roomId && item.roomId === state.mesh?.id && item.type === 'room_invite') continue;
            // v321: Do Not Disturb (DND) mode suppresses popup notification cards while watching a movie
            try {
              if (localStorage.getItem('vortex_dnd_mode') === 'on' && state.mesh?.id) continue;
            } catch (_) {}
            window.vortexShowNotificationCard?.({ ...item });
          }
          if (needSocialRefresh) syncSocialState(true).catch(() => {});
        }
        if (res.serverTs) lastNotifTs = Math.max(lastNotifTs, Number(res.serverTs) - 1);

        if (res.mode === 'cf-autonomous-edge') {
          if (hasItems) {
            notifEdgeIdleCount = 0;
            nextDelay = 10000;
          } else {
            notifEdgeIdleCount += 1;
            nextDelay = Math.min(60000, 15000 * Math.pow(2, Math.min(2, notifEdgeIdleCount - 1)));
          }
        } else {
          notifEdgeIdleCount = 0;
          nextDelay = 4500;
        }
      }
    } catch (err) {
      const st = Number(err?.status || 0);
      if (st === 404 || st === 501) {
        notif404Count += 1;
        if (notif404Count >= 2) {
          notifStopped = true;
          return;
        }
        nextDelay = 15000;
      } else {
        notifFailCount += 1;
        nextDelay = Math.min(60000, 4500 * Math.pow(2, Math.min(4, notifFailCount)));
      }
    } finally {
      notifInFlight = false;
    }
    if (!notifStopped) scheduleNextNotifPoll(nextDelay);
  };

  if (typeof document !== 'undefined' && !window.__wlNotifVisBound) {
    window.__wlNotifVisBound = true;
    document.addEventListener('visibilitychange', () => {
      if (!notifStopped && document.visibilityState === 'visible' && (Date.now() - lastNotifPollAt) >= 4500) {
        scheduleNextNotifPoll(150);
      }
    });
  }
  scheduleNextNotifPoll(4500);

  initSpatialTvNavigation();
}

function initSpatialTvNavigation() {
  if (window.__wlSpatialTvNavInit) return;
  window.__wlSpatialTvNavInit = true;
  const FOCUS_SELECTOR = [
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled]):not([type="hidden"]):not([type="range"])',
    'select:not([disabled])',
    '[role="button"]:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
    '.provider-tile',
    '.poster-card',
    '.lobby-card',
    '.dock-item',
    '.cat-tab-pill',
    '.provider-cat-pill',
  ].join(', ');

  const getVisibleFocusables = () => {
    const popupEl = document.querySelector('.popup-backdrop .popup');
    const scope = popupEl || document;
    const nodes = Array.from(scope.querySelectorAll(FOCUS_SELECTOR));
    return nodes.filter((el) => {
      if (!(el instanceof HTMLElement)) return false;
      if (el.closest('.hidden, [aria-hidden="true"]')) return false;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 6 && r.height > 6;
    });
  };

  const moveFocus = (dir) => {
    const items = getVisibleFocusables();
    if (!items.length) return false;
    items.forEach((el) => {
      if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = 0;
    });
    const cur = document.activeElement instanceof HTMLElement && items.includes(document.activeElement)
      ? document.activeElement
      : null;
    if (!cur) {
      items[0].focus({ preventScroll: false });
      return true;
    }
    const cr = cur.getBoundingClientRect();
    const cx = cr.left + cr.width / 2;
    const cy = cr.top + cr.height / 2;
    let best = null;
    let bestScore = Infinity;
    for (const cand of items) {
      if (cand === cur) continue;
      const r = cand.getBoundingClientRect();
      const tx = r.left + r.width / 2;
      const ty = r.top + r.height / 2;
      const dx = tx - cx;
      const dy = ty - cy;
      let primary = 0;
      let secondary = 0;
      if (dir === 'right' && dx > 6) { primary = dx; secondary = Math.abs(dy); }
      else if (dir === 'left' && dx < -6) { primary = -dx; secondary = Math.abs(dy); }
      else if (dir === 'down' && dy > 6) { primary = dy; secondary = Math.abs(dx); }
      else if (dir === 'up' && dy < -6) { primary = -dy; secondary = Math.abs(dx); }
      else continue;
      const score = primary + secondary * 2.35;
      if (score < bestScore) {
        bestScore = score;
        best = cand;
      }
    }
    if (best) {
      best.focus({ preventScroll: true });
      try { best.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); } catch (_) {}
      return true;
    }
    return false;
  };

  window.vortexSpatialMove = moveFocus;

  window.addEventListener('pointerdown', () => {
    document.body.classList.remove('tv-nav-active');
  }, { passive: true });

  window.addEventListener('keydown', (e) => {
    const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    const dir = map[e.key];
    const active = document.activeElement;
    const isTextInput = active && (
      (active.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'range'].includes(active.type)) ||
      active.tagName === 'TEXTAREA' ||
      active.isContentEditable
    );
    if (isTextInput) return;
    if (dir) {
      if (document.body.classList.contains('in-room') && !document.querySelector('.popup-backdrop, .modal-backdrop') && !document.body.classList.contains('tv-nav-active')) return;
      if (document.querySelector('#mesh-root .video-stage:hover') && !document.body.classList.contains('tv-nav-active')) return;
      document.body.classList.add('tv-nav-active');
      if (moveFocus(dir)) {
        e.preventDefault();
      }
    } else if (e.key === 'Enter' && document.body.classList.contains('tv-nav-active') && active instanceof HTMLElement && !isTextInput && active.tagName !== 'BUTTON' && active.tagName !== 'A') {
      e.preventDefault();
      active.click();
    }
  });
}

boot();

function trackWatchlivoGA4(eventName, params = {}) {
  try {
    if (typeof window.gtag === 'function' && window.__wlGaLoadedId) {
      window.gtag('event', eventName, params);
    }
  } catch (_) {}
}
window.wlTrackGA4 = trackWatchlivoGA4;

function sendWatchlivoAnalytics(ev = 'pageview', extra = {}) {
  try {
    const cleanHash = location.hash ? location.hash.split('?')[0] : '';
    const curPath = location.pathname + cleanHash;
    const curTitle = document.title || 'Watchlivo';
    if (ev === 'pageview') {
      trackWatchlivoGA4('page_view', {
        page_title: curTitle,
        page_path: curPath,
      });
      if (sessionStorage.getItem('wl_session_tracked_v123') === '1') {
        ev = 'route_view';
      } else {
        sessionStorage.setItem('wl_session_tracked_v123', '1');
      }
    } else {
      trackWatchlivoGA4(ev, extra);
    }
    const isPwa = window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator?.standalone === true;
    const ua = navigator.userAgent || '';
    const dev = isPwa ? 'pwa' : (/iPhone|iPad|iPod/i.test(ua) ? 'ios' : (/Android/i.test(ua) ? 'android' : 'desktop'));
    if (window.__wlAnalyticsDisabled) return;
    fetch('/api/rave/analytics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: isPwa && ev === 'pageview' ? 'pwa_launch' : ev,
        device: dev,
        path: curPath,
        title: extra.title || curTitle,
        query: extra.query || '',
      }),
      keepalive: true,
    }).then((r) => {
      if (r && (r.status === 404 || r.status === 410 || r.status === 501)) {
        window.__wlAnalyticsDisabled = true;
      }
    }).catch(() => {});
  } catch (_) {}
}

function bootstrapGoogleAnalytics4() {
  try {
    window.addEventListener('hashchange', () => {
      setTimeout(() => sendWatchlivoAnalytics('route_view'), 300);
    });
    let gaHeartbeatIv = null;
    const startGaHeartbeatInterval = () => {
      if (gaHeartbeatIv) clearInterval(gaHeartbeatIv);
      gaHeartbeatIv = setInterval(() => {
        if (document.visibilityState === 'visible') {
          sendWatchlivoAnalytics('heartbeat');
        }
      }, 180000);
    };
    startGaHeartbeatInterval();
    window.addEventListener('pagehide', (ev) => {
      if (gaHeartbeatIv) {
        clearInterval(gaHeartbeatIv);
        gaHeartbeatIv = null;
      }
      if (!ev?.persisted) return;
    });
    window.addEventListener('pageshow', (ev) => {
      if (ev?.persisted) startGaHeartbeatInterval();
    });
  } catch (_) {}
}

window.vortexSendAnalytics = sendWatchlivoAnalytics;
bootstrapGoogleAnalytics4();
setTimeout(() => sendWatchlivoAnalytics('pageview'), 600);

// v321: Hydrate Pure OLED #000000 theme immediately + handle PWA shortcuts (?history=1) & Web Share Target (?share_url= / ?share_text=)
try {
  if (localStorage.getItem('vortex_oled_mode') === 'on') {
    document.documentElement.classList.add('wl-oled-mode');
  }
  const sp = new URLSearchParams(location.search || '');
  if (sp.get('history') === '1') {
    setTimeout(() => { window.vortexOpenWatchHistory?.('all'); }, 750);
  }
  const sharedRaw = `${sp.get('share_url') || ''} ${sp.get('share_text') || ''}`.trim();
  const sharedUrlM = sharedRaw.match(/https?:\/\/[^\s]+/i);
  if (sharedUrlM?.[0]) {
    const sharedLink = sharedUrlM[0];
    setTimeout(() => {
      const inp = document.querySelector('.wl-search-input, #super-search-input, input[type="search"]');
      if (inp) {
        inp.value = sharedLink;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.focus();
      }
      toast(`📲 Paylaşılan bağlantı hazır: ${sharedLink.slice(0, 48)}...`);
    }, 900);
  }
} catch (_) {}
