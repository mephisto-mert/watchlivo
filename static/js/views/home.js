// Home (Rave Home: NavBar · Selection (provider grid + SuperSearch) · Lobby sections).
import { h, icons, popup, toast, setBackground, openThemeModal, openDownloadModal, isNativeWatchlivoApp, isIosBrowser } from '../ui.js?v=20261216_v407';
import {
  state, set, subscribe, getFriends, getWatchHistory,
  THEME_SCHEMAS, setUiPref, transitionTheme,
  syncCloudUserMedia, syncSocialState,
  getRecentRoomsKey,
} from '../store.js?v=20261216_v407';
import { avatar, profileSetup, openDmModal } from '../profile.js?v=20261216_v407';
import { api } from '../api.js?v=20261216_v407';
import { createSelection, openWatchHistoryModal } from './selection.js?v=20261216_v407';
import { createVoiceSearchButton } from '../voice-note.js?v=20261216_v407';
import { fetchRooms, renderLobbySections, thumbFor, rememberRoom, forgetRoom, openFriendsManagerModal, renderHomeFriendsStrip } from './lobby.js?v=20261216_v407';
import { renderSiteFooterSection, initCookieConsentBanner, openLegalModal, openContactModal } from './site-footer.js?v=20261216_v407';

let refreshTimer = null;
let homeDrawTimer = null;
let heroRotateTimer = null;
let unsubHomeStore = null;
let activeSelection = null;
let tubelightCleanups = [];
let rooms = [];

function attachTubelight(container, itemSel, activeCls) {
  const ind = h('span', { class: 'wl-tubelight-indicator', 'aria-hidden': 'true' });
  container.style.position = 'relative';
  container.prepend(ind);
  const sync = () => {
    if (!container.isConnected) {
      window.removeEventListener('resize', sync);
      return;
    }
    const act = container.querySelector(`${itemSel}.${activeCls}`);
    if (!act || !act.offsetWidth) {
      ind.style.opacity = '0';
      return;
    }
    ind.style.opacity = '1';
    ind.style.width = `${act.offsetWidth}px`;
    ind.style.transform = `translate3d(${act.offsetLeft}px, 0, 0)`;
  };
  requestAnimationFrame(() => requestAnimationFrame(sync));
  window.addEventListener('resize', sync, { passive: true });
  tubelightCleanups.push(() => window.removeEventListener('resize', sync));
  container._syncTubelight = sync;
  return sync;
}

export function navIcon(name, tip, onClick, { selected = false, disabled = false, badge = 0, red = false, id } = {}) {
  return h('button', { class: `nav-icon ${selected ? 'selected' : ''} ${disabled ? 'disabled' : ''}`, 'data-tip': tip, 'aria-label': tip, id, onclick: onClick },
    h('span', { html: icons[name], style: { display: 'flex' } }),
    badge > 0 ? h('span', { class: `badge ${red ? 'red' : ''}` }, badge > 9999 ? '9.9K+' : badge) : null);
}

export function logo() {
  return h('div', {
    class: 'logo',
    onclick: () => {
      if (state.route?.name === 'mesh' && typeof window.vortexMinimizeRoom === 'function') {
        window.vortexMinimizeRoom();
      } else {
        window.vortexNavigate('/');
      }
    },
  },
    h('img', { src: '/static/watchlivo-logo.svg?v=20261216_v407', alt: 'Watchlivo', width: '28', height: '28' }),
    h('span', { class: 'logo-wordmark' }, 'WATCHLIVO'));
}

export function openRoom(room) {
  if (!room?.id) return;
  rememberRoom(room);
  window.vortexNavigate(`/mesh/${encodeURIComponent(room.id)}`);
}

export function openCreateRoomModal(media = null, defaults = {}) {
  const self = state.self || { id: 'guest_user', name: 'İzleyici', isGuest: true };
  const resumePos = Number.isFinite(Number(media?.currentTime)) && Number(media.currentTime) > 5 ? Math.floor(Number(media.currentTime)) : 0;
  const cleanMedia = media ? { ...media, currentTime: resumePos } : null;
  const defaultName = (cleanMedia?.title && !/içerik seçilmedi|medya seçilmedi|hazır/i.test(cleanMedia.title))
    ? String(cleanMedia.title).trim().slice(0, 64)
    : `${self.name || 'İzleyici'} odası`;
  let selectedPrivacy = ['public', 'friends', 'private'].includes(defaults?.privacy) ? defaults.privacy : 'private';
  let optBlockLinks = Boolean(defaults?.blockLinks);
  let optLobbyMode = Boolean(defaults?.lobbyMode);

  const nameInp = h('input', {
    class: 'input',
    id: 'wl-create-room-name',
    maxlength: '64',
    value: String(defaults?.name || defaultName).slice(0, 64),
    placeholder: 'Örn: Gece Sineması',
  });
  const roomPresets = [
    { icon: '🎬', label: 'Film Gecesi', name: 'Gece Sineması 🎬', privacy: 'friends' },
    { icon: '📺', label: 'Dizi Maratonu', name: 'Dizi Maratonu 📺', privacy: 'private' },
    { icon: '🎵', label: 'Müzik Odası', name: 'Gece Müzik Odası 🎵', privacy: 'public' },
    { icon: '🎌', label: 'Anime Kulübü', name: 'Anime Kulübü 🎌', privacy: 'public' },
  ];
  const presetStrip = !cleanMedia?.title ? h('div', { class: 'wl-room-presets', style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
    ...roomPresets.map((pr) => h('button', {
      type: 'button',
      class: 'btn sm',
      style: { fontSize: '.74rem', padding: '5px 10px' },
      onclick: () => {
        nameInp.value = pr.name;
        selectedPrivacy = pr.privacy;
        privBtns.forEach((btn) => btn.classList.toggle('on', btn.dataset.privacy === pr.privacy));
      },
    }, `${pr.icon} ${pr.label}`))
  ) : null;
  const modRow = h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '.78rem', color: 'var(--t2)' } },
    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' } },
      h('input', { type: 'checkbox', checked: optBlockLinks, onchange: (e) => { optBlockLinks = Boolean(e.target.checked); } }),
      '🔗 Link Engeli'),
    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' } },
      h('input', { type: 'checkbox', checked: optLobbyMode, onchange: (e) => { optLobbyMode = Boolean(e.target.checked); } }),
      '🚪 Kapı Zili Onayı')
  );
  const pwdInp = h('input', {
    class: 'input',
    id: 'wl-create-room-password',
    type: 'password',
    autocomplete: 'new-password',
    maxlength: '64',
    value: String(defaults?.password || ''),
    placeholder: 'Şifre belirle (boşsa şifresiz)',
  });
  const errEl = h('div', { class: 'wl-auth-err', style: { display: 'none', color: '#f87171', fontSize: '.82rem', marginTop: '4px' } });

  const privBtns = [];
  const privOpts = [
    ['private', 'Gizli Oda', 'Yalnızca kod & davet linki'],
    ['friends', 'Arkadaşlar', 'Sadece onaylı arkadaşların'],
    ['public', 'Herkese Açık', 'Canlı odalar lobisinde görünür'],
  ];
  const privSeg = h('div', { class: 'seg', id: 'wl-create-room-privacy' }, privOpts.map(([val, lbl, dsc]) => {
    const b = h('button', {
      type: 'button',
      class: selectedPrivacy === val ? 'on' : '',
      'data-privacy': val,
      onclick: () => {
        selectedPrivacy = val;
        privBtns.forEach((btn) => btn.classList.toggle('on', btn.dataset.privacy === val));
      },
    }, lbl, h('small', {}, dsc));
    privBtns.push(b);
    return b;
  }));

  const resolvePromise = defaults?.resolvePromise || cleanMedia?._resolvePromise || null;
  let resolvedMedia = resolvePromise ? null : cleanMedia;
  let resolveFailed = false;
  const statusEl = resolvePromise
    ? h('div', { style: { fontSize: '.78rem', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: '6px' } }, '⏳ Yayın kaynağı arka planda hazırlanıyor...')
    : null;
  if (resolvePromise) {
    Promise.resolve(resolvePromise).then((resM) => {
      if (resM && (resM.url || resM.videoId || resM.embedUrl)) {
        resolvedMedia = resM;
        if (statusEl) {
          statusEl.style.color = '#34d399';
          statusEl.textContent = '✓ Yayın kaynağı hazır — anında açılacak';
        }
      } else {
        resolveFailed = true;
        if (statusEl) {
          statusEl.style.color = '#f87171';
          statusEl.textContent = '⚠️ Bu içerik için şu an aktif kaynak bulunamadı';
        }
      }
    }).catch(() => {
      resolveFailed = true;
      if (statusEl) {
        statusEl.style.color = '#f87171';
        statusEl.textContent = '⚠️ Kaynak bağlantısı zaman aşımına uğradı';
      }
    });
  }

  const content = h('form', { onsubmit: (e) => e.preventDefault(), style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
    cleanMedia?.title ? h('div', { class: 'dim', style: { fontSize: '.82rem' } }, `Seçilen içerik: ${cleanMedia.title}`) : null,
    statusEl,
    presetStrip,
    h('label', { for: 'wl-create-room-name', style: { fontSize: '.8rem', fontWeight: '700' } }, 'Oda Adı'),
    nameInp,
    h('label', { style: { fontSize: '.8rem', fontWeight: '700' } }, 'Oda Gizliliği'),
    privSeg,
    h('label', { for: 'wl-create-room-password', style: { fontSize: '.8rem', fontWeight: '700' } }, 'Oda Şifresi (İsteğe Bağlı)'),
    pwdInp,
    modRow,
    errEl
  );

  return popup({
    title: 'Yeni İzleme Odası',
    kind: 'create-room',
    dismissable: true,
    content,
    options: [
      {
        label: 'Odayı Oluştur',
        primary: true,
        onClick: async () => {
          errEl.style.display = 'none';
          errEl.textContent = '';
          const typedName = nameInp.value.trim().slice(0, 64);
          const finalName = typedName || defaultName;
          const customName = Boolean(defaults?.customName || (typedName && typedName !== defaultName));
          const password = pwdInp.value.trim().slice(0, 64);
          try {
            let finalMedia = resolvedMedia;
            if (resolvePromise && !finalMedia) {
              if (statusEl) {
                statusEl.style.color = '#38bdf8';
                statusEl.textContent = '⏳ Yayın kaynağı bekleniyor, oda hemen açılacak...';
              }
              finalMedia = await Promise.race([
                Promise.resolve(resolvePromise),
                new Promise((resolve) => setTimeout(() => resolve(null), 14000)),
              ]);
            }
            if (resolvePromise && (!finalMedia || (!finalMedia.url && !finalMedia.videoId && !finalMedia.embedUrl))) {
              throw new Error(resolveFailed ? 'Bu içerik için aktif yayın kaynağı bulunamadı.' : 'Yayın kaynağı yanıt vermedi, lütfen tekrar deneyin.');
            }
            const cleanFinal = finalMedia ? { ...finalMedia } : cleanMedia;
            if (cleanFinal && '_resolvePromise' in cleanFinal) delete cleanFinal._resolvePromise;
            await createRoomWithMedia(cleanFinal, {
              ...defaults,
              resolvePromise: null,
              name: finalName,
              rawName: finalName,
              customName,
              privacy: selectedPrivacy,
              password,
              blockLinks: optBlockLinks,
              lobbyMode: optLobbyMode,
              confirmed: true,
            });
            return false;
          } catch (e) {
            errEl.textContent = e?.data?.error || e?.message || 'Oda oluşturulamadı, lütfen tekrar deneyin.';
            errEl.style.display = 'block';
            return true;
          }
        },
      },
      { label: 'Vazgeç' },
    ],
  });
}

export async function createRoomWithMedia(media, roomOpts = {}) {
  const self = state.self || { id: 'guest_user', name: 'İzleyici', isGuest: true };
  const resolvePromise = roomOpts?.resolvePromise || media?._resolvePromise || null;
  const resumePos = Number.isFinite(Number(media?.currentTime)) && Number(media.currentTime) > 5 ? Math.floor(Number(media.currentTime)) : 0;
  const cleanMedia = media ? { ...media, currentTime: resumePos } : media;
  if (cleanMedia && '_resolvePromise' in cleanMedia) delete cleanMedia._resolvePromise;
  if (cleanMedia && document.body.classList.contains('mesh-minimized') && state.mesh?.id && !state.mesh.curated && window.vortexActions?.pickMedia) {
    const readyMedia = resolvePromise ? (await Promise.resolve(resolvePromise)) : cleanMedia;
    if (!readyMedia) return;
    document.body.classList.remove('mesh-minimized');
    window.vortexNavigate(`/mesh/${encodeURIComponent(state.mesh.id)}`);
    window.vortexActions.pickMedia(readyMedia);
    return;
  }
  if (!roomOpts?.confirmed && !roomOpts?.privacy) {
    openCreateRoomModal(cleanMedia, { ...roomOpts, resolvePromise });
    return;
  }
  let cid = '';
  try {
    cid = sessionStorage.getItem('vortex_cid') || ('h_' + Math.random().toString(36).slice(2, 10));
    sessionStorage.setItem('vortex_cid', cid);
  } catch (e) { /* ignore */ }
  const defaultName = (cleanMedia?.title && !/içerik seçilmedi|medya seçilmedi|hazır/i.test(cleanMedia.title))
    ? String(cleanMedia.title).trim().slice(0, 64)
    : `${self.name || 'İzleyici'} odası`;
  const roomName = String(roomOpts?.name || '').trim().slice(0, 64) || defaultName;
  const customName = Boolean(roomOpts?.customName || (roomOpts?.name && String(roomOpts.name).trim() !== defaultName));
  const privacy = ['public', 'friends', 'private'].includes(roomOpts?.privacy) ? roomOpts.privacy : 'private';
  const password = String(roomOpts?.password || '').trim().slice(0, 64);
  const playMode = ['leader', 'cohost', 'autoplay', 'quickplay', 'vote'].includes(roomOpts?.playMode) ? roomOpts.playMode : 'leader';
  const voipMode = ['all', 'stage', 'leader', 'off'].includes(roomOpts?.voipMode) ? roomOpts.voipMode : 'all';
  const hideLoc = roomOpts?.hideLocation !== undefined
    ? Boolean(roomOpts.hideLocation)
    : (self.hideLocation === true || self.hideLocation === 1 || self.hideLocation === '1');
  const hideWatch = roomOpts?.hideWatching !== undefined
    ? Boolean(roomOpts.hideWatching)
    : (self.hideWatching === true || self.hideWatching === 1 || self.hideWatching === '1');
  const hideFr = roomOpts?.hideFriends !== undefined
    ? Boolean(roomOpts.hideFriends)
    : (self.hideFriends === true || self.hideFriends === 1 || self.hideFriends === '1');
  const res = await api('/api/rooms/create', {
    method: 'POST',
    body: {
      name: roomName,
      rawName: String(roomOpts?.rawName || roomName),
      customName,
      privacy,
      password,
      blockLinks: Boolean(roomOpts?.blockLinks),
      lobbyMode: Boolean(roomOpts?.lobbyMode),
      playMode,
      voipMode,
      creator: self.name || 'İzleyici',
      creatorId: self.id || self.uid || '',
      clientId: cid,
      color: self.color || '#27DCC8',
      handle: self.handle || '',
      avatarUrl: self.avatarUrl || self.avatar || '',
      bio: self.bio || '',
      statusText: self.statusText || '',
      statusEmoji: self.statusEmoji || '🍿',
      medal: self.medal || '',
      watchMinutes: self.watchMinutes || 0,
      hideLocation: hideLoc,
      hideWatching: hideWatch,
      hideFriends: hideFr,
      friendsPreview: Array.isArray(roomOpts?.friendsPreview)
        ? roomOpts.friendsPreview
        : (hideFr ? [] : (getFriends() || []).slice(0, 10)),
      device: (() => {
        const ua = navigator.userAgent || '';
        if (/WatchlivoApp/i.test(ua) || (/Android/i.test(ua) && /;\s*wv\b/i.test(ua))) return 'Mobil Uygulama';
        if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return 'Tablet';
        if (/iPad|Tablet/i.test(ua)) return 'Tablet';
        return /Mobi|Android|iPhone/i.test(ua) ? 'Mobil' : 'Web';
      })(),
      media: cleanMedia,
    },
  });
  if (!res.room?.id) throw new Error('Oda oluşturulamadı');
  try {
    const prevRecents = JSON.parse(localStorage.getItem(getRecentRoomsKey()) || '[]');
    for (const oldId of prevRecents) {
      if (oldId && oldId !== res.room.id && !String(oldId).startsWith('tv-') && !String(oldId).startsWith('radyo-')) {
        forgetRoom(oldId);
      }
    }
    if (password) {
      sessionStorage.setItem(`vortex_pwd_${res.room.id}`, password);
    }
    if (res.clientId) {
      sessionStorage.setItem('vortex_cid', res.clientId);
      sessionStorage.setItem(`vortex_creator_${res.room.id}`, res.clientId);
    }
    if (res.clientToken) {
      sessionStorage.setItem(`vortex_ct_${res.room.id}`, res.clientToken);
    }
    if (res.room.syncToken) sessionStorage.setItem(`vortex_st_${res.room.id}`, res.room.syncToken);
    localStorage.setItem(`vortex_rejoin_${res.room.id}`, JSON.stringify({
      cid: res.clientId || cid || '',
      ct: res.clientToken || '',
      st: res.room.syncToken || '',
      pwd: password || '',
      creator: true,
      ts: Date.now(),
    }));
  } catch (e) { /* ignore */ }
  rememberRoom(res.room);
  window.vortexNavigate(`/mesh/${encodeURIComponent(res.room.id)}?new=1&cid=${encodeURIComponent(res.clientId || cid)}`);
  return res.room;
}

export function renderHome(app) {
  destroyHome();
  setBackground(null);
  const self = state.self;
  const computeNavAccountInfo = (s) => {
    const isMem = Boolean(s && !s.isGuest && (s.email || s.authToken));
    const isConfGuest = Boolean(s && s.isGuest && s.guestConfirmed);
    return {
      title: isMem
        ? `${s.name} (@${s.handle}) — Hesap Ayarları`
        : (isConfGuest ? `${s.name} (Misafir) — Giriş Yap / Hesap Aç` : 'Watchlivo Giriş Yap / Misafir İzle'),
      uname: isMem ? s.name : (isConfGuest ? s.name : 'Giriş Yap / Misafir Gir'),
      utag: isMem
        ? `@${s.handle || 'uye'}`
        : (isConfGuest ? 'Misafir · Hesap Aç' : 'Kayıtsız İzle / Giriş'),
    };
  };
  const getSelfSig = (s) => JSON.stringify([
    s?.id || '',
    s?.name || '',
    s?.handle || '',
    s?.color || '',
    s?.avatarUrl || s?.avatar || '',
    Boolean(s && !s.isGuest && (s.email || s.authToken)),
    Boolean(s && s.isGuest && s.guestConfirmed),
  ]);
  const initialAccInfo = computeNavAccountInfo(self);
  const nav = h('header', { class: 'top-nav-capsule navbar' },
    h('div', { class: 'nav-left navbar-left' },
      h('button', {
        class: 'user-profile-badge wl-nav-account-btn',
        id: 'nav-account-btn',
        title: initialAccInfo.title,
        onclick: () => profileSetup({ current: state.self, dismissable: true, onDone: (p) => { if (p) set({ self: p }); } }),
      },
      avatar(self, 30),
      h('div', { class: 'user-meta wl-nav-account-text' },
        h('span', { class: 'uname' }, initialAccInfo.uname),
        h('span', { class: 'utag wl-nav-account-sub' }, initialAccInfo.utag))),
      navIcon('rooms', 'Odalar', () => {
        const anchor = document.getElementById('lobby-anchor');
        if (anchor) anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        toast('🎬 Aktif izleme odaları listesi');
      }),
      navIcon('clock', 'İzleme Geçmişim & Listem', () => openWatchHistoryModal('all', createRoomWithMedia), {
        id: 'nav-history-btn',
        badge: getWatchHistory().length,
      }),
      navIcon('friends', 'Arkadaşlarım & İstekler', () => openFriendsManagerModal(() => draw(true), (state.social?.requestCount || 0) > 0 ? 'requests' : 'friends'), {
        id: 'nav-friends-btn',
        badge: (state.social?.requestCount || 0) > 0 ? state.social.requestCount : getFriends().length,
        red: (state.social?.requestCount || 0) > 0,
      }),
      navIcon('chat', 'Özel Mesajlar (DM)', () => openDmModal(), {
        id: 'nav-dm-btn',
        badge: Number(state.social?.totalUnread || 0),
        red: Number(state.social?.totalUnread || 0) > 0,
      })),
    h('div', { class: 'nav-center navbar-center' }, logo()),
    h('div', { class: 'nav-right navbar-right' },
      h('button', { type: 'button', class: 'btn-create-room btn primary', id: 'btn-create-room', onclick: () => {
        openCreateRoomModal(null);
      } }, h('span', { html: icons.plus, style: { display: 'flex' } }), h('span', { class: 'create-room-lbl' }, 'Oda Oluştur')),
      navIcon('link', 'Kodla katıl', () => joinByCode())));

  const selection = createSelection({ onPick: async (media) => {
    if (document.body.classList.contains('mesh-minimized') && state.mesh && !state.mesh.curated && typeof window.vortexActions?.pickMedia === 'function') {
      try {
        const resolvePromise = media?._resolvePromise || null;
        let cleanMedia = { ...media, currentTime: Number(media.currentTime) > 0 ? Number(media.currentTime) : 0 };
        if ('_resolvePromise' in cleanMedia) delete cleanMedia._resolvePromise;
        if (resolvePromise) {
          const resolved = await Promise.resolve(resolvePromise).catch(() => null);
          if (resolved && typeof resolved === 'object') {
            cleanMedia = {
              ...cleanMedia,
              ...resolved,
              currentTime: Number(cleanMedia.currentTime) > 0 ? Number(cleanMedia.currentTime) : (Number(resolved.currentTime) > 0 ? Number(resolved.currentTime) : 0),
            };
            if ('_resolvePromise' in cleanMedia) delete cleanMedia._resolvePromise;
          }
        }
        if (!cleanMedia.url && !cleanMedia.videoId && !cleanMedia.embedUrl) {
          toast('İçerik akışı çözümlenemedi');
          return false;
        }
        await window.vortexActions.pickMedia(cleanMedia);
        window.vortexRestoreRoom?.();
        return true;
      } catch (e) { /* fallback to createRoomWithMedia */ }
    }
    try { await createRoomWithMedia(media); return true; } catch (e) { toast(e.message || 'Oda oluşturulamadı'); return false; }
  } });
  activeSelection = selection;
  selection.id = 'home-selection';
  selection.render();
  syncCloudUserMedia().then((chg) => {
    if ((chg?.historyChanged || chg?.favsChanged) && selection.isConnected) selection.render();
  }).catch(() => {});

  let filter = 'all';
  let query = '';
  const lobbyBox = h('div', { id: 'lobby-box' });
  const lobbySearch = h('input', { id: 'lobby-search', class: 'input lobby-search-compact', placeholder: 'Katılacak yeni odalar keşfet...', 'aria-label': 'Katılacak yeni odalar keşfet', style: { maxWidth: '360px' } });
  const syncLobbyTabsA11y = (activeBtn = null) => {
    tabs.querySelectorAll('.lobby-tab').forEach((b, idx) => {
      const isOn = activeBtn ? b === activeBtn : idx === 0;
      b.classList.toggle('on', isOn);
      b.setAttribute('aria-selected', isOn ? 'true' : 'false');
    });
  };
  const tabs = h('div', { class: 'lobby-tabs', role: 'tablist', 'aria-label': 'Oda Filtreleri' }, [['all', 'Tümü'], ['friends', 'Arkadaşlar'], ['public', 'Herkese Açık'], ['tv', '7/24 TV']].map(([k, label]) =>
    h('button', {
      type: 'button',
      role: 'tab',
      'data-tab': k,
      'aria-selected': k === filter ? 'true' : 'false',
      class: `lobby-tab ${k === filter ? 'on' : ''}`,
      onclick: (e) => {
        filter = k;
        syncLobbyTabsA11y(e.currentTarget);
        tabs._syncTubelight?.();
        draw(true);
      },
    }, label)));
  attachTubelight(tabs, '.lobby-tab', 'on');
  let lastRoomsSig = '';
  let lastScrollAt = 0;
  const draw = (force = false) => {
    const sorted = [...rooms].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const sig = `${filter}|${query}|${JSON.stringify(sorted.map((r) => [r.id, r.name, r.privacy, r.count, r.media?.title, r.media?.url]))}`;
    if (!force && sig === lastRoomsSig) return;
    if (!force && Date.now() - lastScrollAt < 1000) {
      clearTimeout(homeDrawTimer);
      homeDrawTimer = setTimeout(() => draw(false), 1050);
      return;
    }
    lastRoomsSig = sig;
    renderLobbySections(lobbyBox, rooms, openRoom, { filter, query });
  };
  lobbySearch.addEventListener('input', () => { query = lobbySearch.value; draw(true); });

  let tvScrollObs = null;
  let tvScrollTimer = null;
  const scrollToSectionWhenReady = (targetId, fallbackId = 'lobby-anchor') => {
    if (tvScrollObs) { tvScrollObs.disconnect(); tvScrollObs = null; }
    clearTimeout(tvScrollTimer);
    const tryScroll = () => {
      const target = document.getElementById(targetId);
      if (target) {
        requestAnimationFrame(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        return true;
      }
      return false;
    };
    if (tryScroll()) return;
    const anchor = document.getElementById(fallbackId);
    if (anchor) requestAnimationFrame(() => anchor.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    if (typeof MutationObserver !== 'undefined') {
      tvScrollObs = new MutationObserver(() => {
        if (tryScroll()) {
          tvScrollObs?.disconnect();
          tvScrollObs = null;
          clearTimeout(tvScrollTimer);
        }
      });
      tvScrollObs.observe(lobbyBox, { childList: true, subtree: true });
      tvScrollTimer = setTimeout(() => {
        tvScrollObs?.disconnect();
        tvScrollObs = null;
        const el = document.getElementById(targetId) || document.getElementById(fallbackId);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 3000);
      tubelightCleanups.push(() => {
        tvScrollObs?.disconnect();
        tvScrollObs = null;
        clearTimeout(tvScrollTimer);
      });
    }
  };

  const openLiveTvView = () => {
    selection.setProvider(null);
    filter = 'tv';
    const tvTabBtn = tabs.querySelector('[data-tab="tv"]');
    syncLobbyTabsA11y(tvTabBtn);
    tabs._syncTubelight?.();
    draw(true);
    scrollToSectionWhenReady('lobby-sec-tv', 'lobby-anchor');
  };

  const appBanner = h('div', { class: 'wl-app-banner', id: 'home-app-banner' },
    h('div', { class: 'wl-app-banner-icon' }, h('span', { html: icons.android, style: { display: 'flex' } })),
    h('div', { class: 'wl-app-banner-text' },
      h('div', { class: 'wl-app-banner-title' },
        h('span', { class: 'wl-app-banner-badge' }, 'NATIVE v2.0'),
        h('b', { class: 'wl-app-banner-name' }, 'Watchlivo Android', h('span', { class: 'wl-app-banner-extra' }, ' Uygulaması (Otomatik Güncellemeli)'))),
      h('span', { class: 'wl-app-banner-sub' }, 'Gerçek donanım oynatıcı, otomatik PiP ve Rave.io tarzı otomatik güncellemeli yeni sürüm.')),
    h('div', { class: 'wl-app-banner-actions' },
      h('a', {
        class: 'btn primary sm wl-banner-apk-btn',
        href: '/download/Watchlivo-v2.0.apk',
        download: 'Watchlivo-v2.0.apk',
        onclick: () => toast('📱 Watchlivo Native APK v2.0 indiriliyor...', 4000)
      }, h('span', { html: icons.download, style: { display: 'flex' } }), 'APK İndir'),
      h('button', {
        class: 'btn sm wl-banner-info-btn',
        onclick: () => openDownloadModal()
      }, 'Uygulamalar')));

  const makeDockLabel = (id) => ({
    home: 'Keşfet',
    cinema: 'Sinema+',
    rooms: 'Odalar',
    history: 'Geçmiş',
    tv: 'Canlı TV',
    profile: 'Profil',
  }[id] || id);

  const makeDockBtn = (id, title, svgHtml, isAct, onClick) => {
    const b = h('button', {
      type: 'button',
      class: `dock-btn ${isAct ? 'active' : ''}`,
      'data-view': id,
      title,
      onclick: () => {
        if (id !== 'profile') {
          dockEl.querySelectorAll('.dock-btn').forEach((x) => x.classList.toggle('active', x === b));
          dockEl._syncTubelight?.();
        }
        onClick();
      },
    },
      h('span', { class: 'dock-ico', html: svgHtml }),
      h('span', { class: 'dock-lbl' }, makeDockLabel(id))
    );
    return b;
  };

  const dockEl = h('nav', { class: 'floating-dock', 'aria-label': 'Hızlı Gezinti' },
    makeDockBtn('home', 'Rave Hub & Odalar', '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg>', true, () => {
      selection.setProvider(null);
      homeScroll.scrollTo({ top: 0, behavior: 'smooth' });
    }),
    makeDockBtn('cinema', 'Sinema, Dizi & Anime Arşivi', '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z"/></svg>', false, () => {
      selection.setProvider('cinema');
      if (window.innerWidth <= 960) {
        setTimeout(() => document.getElementById('home-selection')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
      } else {
        homeScroll.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }),
    makeDockBtn('rooms', 'Herkese Açık & Arkadaş Odaları', icons.rooms, false, () => {
      selection.setProvider(null);
      filter = 'all';
      syncLobbyTabsA11y();
      tabs._syncTubelight?.();
      draw(true);
      setTimeout(() => {
        const el = document.getElementById('lobby-anchor');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    }),
    makeDockBtn('tv', '7/24 Canlı TV & Radyolar', '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M21 3H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h5v2h8v-2h5c1.1 0 1.99-.9 1.99-2L23 5c0-1.1-.9-2-2-2zm0 14H3V5h18v12z"/></svg>', false, () => {
      openLiveTvView();
    }),
    makeDockBtn('history', 'İzleme Geçmişi & Listem', icons.clock, false, () => {
      openWatchHistoryModal('all', createRoomWithMedia);
    }),
    makeDockBtn('profile', 'Profilim & Ayarlar', icons.friends, false, () => {
      const openProfile = document.querySelector('.popup-backdrop[data-popup-kind="profile"]:not(.is-closing)');
      if (openProfile) {
        openProfile._closePopup?.();
        return;
      }
      profileSetup({ current: state.self, dismissable: true, onDone: (p) => { if (p) set({ self: p }); } });
    }),
    h('div', { class: 'dock-studio-meta' },
      h('span', { class: 'dock-archive-pill' },
        h('span', { class: 'dock-pulse-dot' }),
        'Sinema, Dizi & Anime · 4K TR Dublaj & Altyazı'),
      h('button', {
        type: 'button',
        class: 'dock-quick-btn',
        onclick: () => {
          if (typeof selection.openTrending === 'function') selection.openTrending();
          else {
            selection.setProvider(null);
            setTimeout(() => document.getElementById('btn-trending-toggle')?.click(), 30);
          }
        },
      }, 'Trendler'),
      h('button', {
        type: 'button',
        class: 'dock-quick-btn random',
        onclick: (e) => {
          if (typeof selection.pickRandom === 'function') selection.pickRandom(e.currentTarget);
          else document.getElementById('btn-random-movie')?.click();
        },
      }, 'Rastgele Film'),
      h('button', {
        type: 'button',
        class: 'dock-quick-btn',
        onclick: () => openWatchHistoryModal('all', createRoomWithMedia),
      }, 'İzleme Geçmişi'))
  );
  attachTubelight(dockEl, '.dock-btn', 'active');

  const themeStripEl = h('div', { class: 'wl-studio-theme-strip', id: 'wl-studio-theme-strip' },
    h('span', { class: 'wl-theme-strip-label' }, 'Tema'),
    h('div', { class: 'wl-theme-strip-pills' },
      ...THEME_SCHEMAS.map((t) => h('button', {
        type: 'button',
        class: `wl-theme-pill ${(state.uiPrefs?.theme || 'crimson-salon') === t.id ? 'active' : ''}`,
        'data-theme-pill': t.id,
        title: `${t.name} (${t.badge}) — ${t.desc}`,
        style: { '--pill-accent': t.accent, '--pill-accent-2': t.accent2 || t.accent },
        onclick: (e) => {
          transitionTheme(t.id, e);
          const parent = e.currentTarget.parentElement;
          if (parent) {
            parent.querySelectorAll('.wl-theme-pill').forEach((b) => b.classList.toggle('active', b.dataset.themePill === t.id));
          }
          toast(`${t.name} teması uygulandı`);
        },
      },
        h('span', { class: 'wl-theme-pill-dot', style: { background: t.accent } }),
        h('span', { class: 'wl-theme-pill-name' }, t.name)))),
    h('button', {
      type: 'button',
      class: 'wl-theme-strip-more',
      onclick: () => openThemeModal(),
    }, 'Tümü'));

  const friendsStripEl = renderHomeFriendsStrip(openRoom);
  try { document.title = 'Watchlivo — Birlikte Sinema, Dizi & Müzik Odaları'; } catch (_) {}

  const siteFooterEl = renderSiteFooterSection({
    onSelectCategory: (cat) => {
      selection.setProvider(cat === 'series' ? 'series' : (cat === 'anime' ? 'anime' : (cat === 'movie' ? 'movies' : 'cinema')));
      homeScroll.scrollTo({ top: 0, behavior: 'smooth' });
    },
    onScrollToTv: () => {
      openLiveTvView();
    },
    onRandomMovie: () => {
      if (typeof selection.pickRandom === 'function') selection.pickRandom();
      else document.getElementById('btn-random-movie')?.click();
    },
  });

  const heroSectionEl = h('section', { class: 'wl-cinema-hero', id: 'wl-cinema-hero', style: { display: 'none' }, 'aria-label': 'Öne Çıkan Yapım' });
  let heroItems = [];
  let heroIdx = 0;
  let heroPaused = false;
  const toHeroBackdrop = (item) => {
    const raw = String(item?.backdrop || item?.backdropUrl || item?.poster || item?.thumbnail || '').trim();
    if (!raw) return '';
    return raw.replace(/\/t\/p\/w(?:300|342|500|780)\//i, '/t/p/w1280/');
  };
  const renderHeroSlide = (idx) => {
    if (!heroItems.length || !heroSectionEl.isConnected) return;
    heroIdx = ((idx % heroItems.length) + heroItems.length) % heroItems.length;
    const item = heroItems[heroIdx];
    const bgUrl = toHeroBackdrop(item);
    const isTv = item.mediaType === 'tv' || item.type === 'tv' || item.type === 'series' || String(item.id || '').includes('-tv-');
    const ratingStr = Number(item.rating || item.voteAverage || 0) > 0 ? `IMDb ${Number(item.rating || item.voteAverage).toFixed(1)}` : '';
    const yearStr = item.year || String(item.releaseDate || '').slice(0, 4) || '';
    const metaParts = [yearStr, isTv ? 'Dizi' : 'Film', 'HD'].filter(Boolean);
    const playSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>';

    const fallbackDesc = isTv
      ? 'Arkadaşlarınla aynı anda, tek kare gecikmesiz Türkçe altyazı ve dublaj seçenekleriyle birlikte izle.'
      : 'Yüksek çözünürlüklü görüntü ve anlık senkronizasyonla özel sinema odanda arkadaşlarınla birlikte izle.';
    const tmdbMatch = String(bgUrl || '').match(/^https:\/\/image\.tmdb\.org\/t\/p\/(?:w\d+|original)\/(.+)$/);
    const heroImg = bgUrl ? h('img', {
      class: 'wl-cinema-hero-bg',
      src: bgUrl,
      ...(tmdbMatch ? {
        srcset: `https://image.tmdb.org/t/p/w780/${tmdbMatch[1]} 780w, https://image.tmdb.org/t/p/w1280/${tmdbMatch[1]} 1280w`,
        sizes: '(max-width: 768px) 100vw, 1280px',
      } : {}),
      alt: item.title || '',
      loading: 'eager',
      fetchpriority: 'high',
      decoding: 'async',
      onerror: (e) => {
        const p = String(item?.poster || '').trim();
        if (p && e.currentTarget.src !== p && !e.currentTarget.dataset.fbTried) {
          e.currentTarget.dataset.fbTried = '1';
          e.currentTarget.src = p;
        } else {
          e.currentTarget.style.display = 'none';
        }
      },
    }) : null;

    heroSectionEl.replaceChildren(
      heroImg,
      h('div', { class: 'wl-cinema-hero-scrim', 'aria-hidden': 'true' }),
      h('div', { class: 'wl-cinema-hero-body' },
        h('div', { class: 'wl-cinema-hero-eyebrow' },
          h('span', { class: 'wl-cinema-hero-dot', 'aria-hidden': 'true' }),
          h('span', {}, isTv ? 'ÖNE ÇIKAN DİZİ' : 'ÖNE ÇIKAN FİLM')),
        h('h1', { class: 'wl-cinema-hero-title' }, item.title || 'Watchlivo Sinema'),
        h('div', { class: 'wl-cinema-hero-meta' },
          ratingStr ? h('span', { class: 'wl-cinema-hero-rating' }, ratingStr) : null,
          h('span', {}, metaParts.join(' · '))),
        h('p', { class: 'wl-cinema-hero-desc' }, item.overview || item.description || fallbackDesc),
        h('div', { class: 'wl-cinema-hero-actions' },
          h('button', {
            type: 'button',
            class: 'wl-cinema-hero-cta',
            onclick: () => {
              if (typeof selection.openCatalogItem === 'function') {
                selection.openCatalogItem(item);
              } else {
                const resolveQs = new URLSearchParams({
                  id: String(item.id || ''),
                  tmdbId: String(item.tmdbId || ''),
                  title: String(item.title || ''),
                  originalTitle: String(item.originalTitle || item.title || ''),
                  year: String(yearStr || ''),
                  mediaType: isTv ? 'tv' : 'movie',
                  type: isTv ? 'tv' : 'movie',
                  ...(isTv ? { season: '1', episode: '1' } : {}),
                });
                createRoomWithMedia({
                  id: item.id,
                  tmdbId: item.tmdbId,
                  title: item.title,
                  originalTitle: item.originalTitle || item.title,
                  year: yearStr,
                  mediaType: isTv ? 'tv' : 'movie',
                  poster: item.poster || bgUrl,
                  thumbnail: item.poster || bgUrl,
                  url: `/api/rave/resolve-catalog?${resolveQs.toString()}`,
                  provider: 'cinema',
                });
              }
            },
          }, h('span', { html: playSvg, style: { display: 'inline-flex' } }), 'Hemen İzle'),
          h('button', {
            type: 'button',
            class: 'wl-cinema-hero-sec',
            onclick: () => {
              selection.setProvider(isTv ? 'series' : 'cinema');
              homeScroll.scrollTo({ top: 0, behavior: 'smooth' });
            },
          }, 'Arşivi Keşfet'))),
      heroItems.length > 1 ? h('div', { class: 'wl-cinema-hero-dots', role: 'tablist', 'aria-label': 'Öne Çıkan Slaytlar' },
        ...heroItems.map((it, i) => h('button', {
          type: 'button',
          role: 'tab',
          class: `wl-cinema-hero-dotbtn ${i === heroIdx ? 'active' : ''}`,
          'aria-label': it.title || `Slayt ${i + 1}`,
          'aria-selected': i === heroIdx ? 'true' : 'false',
          onclick: () => renderHeroSlide(i),
        }))) : null
    );
    heroSectionEl.style.display = 'flex';
  };
  heroSectionEl.addEventListener('mouseenter', () => { heroPaused = true; });
  heroSectionEl.addEventListener('mouseleave', () => { heroPaused = false; });
  api('/api/rave/catalog?provider=movies&limit=40', { timeout: 9000 }).then((res) => {
    const list = Array.isArray(res?.items) ? res.items : (Array.isArray(res?.results) ? res.results : []);
    const isTmdbVisual = (it) => {
      const img = String(it?.backdrop || it?.backdropUrl || it?.poster || '');
      return Boolean(it && it.title && it.tmdbId && /image\.tmdb\.org/i.test(img));
    };
    const isProvenHit = (it) => {
      const yr = Number(it?.year || String(it?.releaseDate || '').slice(0, 4) || 0);
      const vc = Number(it?.voteCount || 0);
      const isFhdStub = String(it?.id || '').startsWith('fhd-');
      return isTmdbVisual(it) && !isFhdStub && (vc >= 300 || (yr >= 2005 && yr <= 2025));
    };
    const pool = list.filter(isProvenHit);
    const ranked = (pool.length >= 3 ? pool : list.filter(isTmdbVisual))
      .sort((a, b) => (Boolean(b.overview || b.description) - Boolean(a.overview || a.description))
        || (Number(b.voteCount || 0) - Number(a.voteCount || 0))
        || (Number(b.rating || b.voteAverage || 0) - Number(a.rating || a.voteAverage || 0)));
    heroItems = ranked.slice(0, 5);
    if (!heroItems.length || !heroSectionEl.isConnected) return;
    renderHeroSlide(0);
    clearInterval(heroRotateTimer);
    heroRotateTimer = setInterval(() => {
      if (!heroPaused && heroSectionEl.isConnected && !document.hidden) renderHeroSlide(heroIdx + 1);
    }, 8500);
  }).catch(() => {});

  const glassWindow = h('div', { class: 'glass-main-window' },
    heroSectionEl,
    selection,
    friendsStripEl,
    h('div', { id: 'lobby-anchor', class: 'lobby-toolbar' },
      h('div', { class: 'lobby-toolbar-left' },
        h('h2', { class: 'lobby-heading' }, 'Canlı Odalar'),
        tabs),
      h('div', { class: 'lobby-toolbar-right' },
        h('button', {
          type: 'button',
          class: 'btn sm primary',
          id: 'btn-toolbar-friends',
          style: { flexShrink: '0' },
          onclick: () => openFriendsManagerModal(() => draw(true), (state.social?.requestCount || 0) > 0 ? 'requests' : 'search'),
        }, '👥 + Arkadaş Ekle'),
        lobbySearch,
        createVoiceSearchButton({ h, icons, inputEl: lobbySearch, toast, onResult: (q) => { query = q; draw(true); } }))),
    lobbyBox,
    siteFooterEl);

  const setNavBadge = (btnId, count, isRed = false) => {
    const btn = nav.querySelector(`#${btnId}`);
    if (!btn) return;
    let b = btn.querySelector('.badge');
    const n = Number(count || 0);
    if (n <= 0) {
      b?.remove();
      return;
    }
    if (!b) {
      b = h('span', { class: 'badge' });
      btn.append(b);
    }
    b.className = `badge ${isRed ? 'red' : ''}`;
    b.textContent = n > 9999 ? '9.9K+' : String(n);
  };

  let lastSelfSig = getSelfSig(state.self);
  const syncNavAccountBtn = (s = state.self) => {
    const btn = nav.querySelector('#nav-account-btn');
    if (!btn) return;
    const info = computeNavAccountInfo(s);
    btn.title = info.title;
    const unameEl = btn.querySelector('.uname');
    if (unameEl) unameEl.textContent = info.uname;
    const utagEl = btn.querySelector('.utag');
    if (utagEl) utagEl.textContent = info.utag;
    const oldAv = btn.querySelector('.avatar');
    const newAv = avatar(s, 30);
    if (oldAv) oldAv.replaceWith(newAv);
    else btn.prepend(newAv);
  };

  unsubHomeStore = subscribe(() => {
    if (!nav.isConnected) return;
    const nextSelfSig = getSelfSig(state.self);
    if (nextSelfSig !== lastSelfSig) {
      lastSelfSig = nextSelfSig;
      syncNavAccountBtn(state.self);
    }
    const reqC = Number(state.social?.requestCount || 0);
    const frC = reqC > 0 ? reqC : getFriends().length;
    setNavBadge('nav-friends-btn', frC, reqC > 0);
    setNavBadge('nav-dm-btn', Number(state.social?.totalUnread || 0), true);
    setNavBadge('nav-history-btn', getWatchHistory().length, false);
    friendsStripEl?._refresh?.();
    const curTheme = state.uiPrefs?.theme || 'crimson-salon';
    themeStripEl.querySelectorAll('.wl-theme-pill').forEach((b) => b.classList.toggle('active', b.dataset.themePill === curTheme));
  });
  syncSocialState().catch(() => {});

  const appLayoutEl = h('div', { class: 'app-layout' }, glassWindow);
  const homeScroll = h('div', { class: 'home-scroll glass-home-shell' }, appLayoutEl);
  homeScroll.addEventListener('scroll', () => { lastScrollAt = Date.now(); }, { passive: true });
  const srTitle = h('h1', { class: 'sr-only' }, 'Watchlivo — Birlikte Sinema, Dizi, Anime ve Canlı TV İzleme Odaları');
  const home = h('main', { class: 'home', id: 'home-main', tabindex: '-1' }, srTitle, homeScroll);

  const syncDockMount = () => {
    const isMobDock = window.innerWidth <= 960 || (window.innerWidth > window.innerHeight && window.innerHeight <= 560);
    if (isMobDock) {
      if (dockEl.parentElement !== app) app.appendChild(dockEl);
    } else if (dockEl.parentElement !== appLayoutEl) {
      appLayoutEl.insertBefore(dockEl, glassWindow);
    }
  };
  app.replaceChildren(nav, home);
  syncDockMount();
  window.addEventListener('resize', syncDockMount, { passive: true });
  window.addEventListener('orientationchange', syncDockMount, { passive: true });
  tubelightCleanups.push(() => {
    window.removeEventListener('resize', syncDockMount);
    window.removeEventListener('orientationchange', syncDockMount);
    if (dockEl.parentElement === app) dockEl.remove();
  });
  if (app.classList.contains('hidden')) app.classList.remove('hidden');
  try {
    homeScroll.scrollTop = 0;
    window.scrollTo(0, 0);
    requestAnimationFrame(() => {
      homeScroll.scrollTop = 0;
      window.__wlSyncViewport?.();
    });
  } catch (_) {}
  initCookieConsentBanner();
  let emptyStreak = 0;
  // v322: Stale-While-Revalidate room list cache for 0ms perceived return to Home
  try {
    const cachedSwr = JSON.parse(sessionStorage.getItem('wl_rooms_swr_v1') || 'null');
    if (cachedSwr && Array.isArray(cachedSwr.rooms) && cachedSwr.rooms.length && (Date.now() - Number(cachedSwr.ts || 0)) < 180000) {
      rooms = cachedSwr.rooms;
      draw(true);
    }
  } catch (_) {}
  const load = async () => {
    try {
      const next = await fetchRooms();
      if (next.length === 0 && rooms.length > 0 && emptyStreak < 2) {
        emptyStreak += 1;
        return;
      }
      emptyStreak = 0;
      rooms = next;
      try { sessionStorage.setItem('wl_rooms_swr_v1', JSON.stringify({ ts: Date.now(), rooms: next.slice(0, 60) })); } catch (_) {}
      draw();
    } catch (e) { if (!rooms.length) lobbyBox.replaceChildren(h('div', { class: 'lobby-empty' }, 'Odalar yüklenemedi.')); }
  };
  if (!rooms.length) lobbyBox.append(h('div', { style: { display: 'flex', justifyContent: 'center', padding: '1.5em' } }, h('div', { class: 'spinner' })));
  load();
  refreshTimer = setInterval(() => {
    if (document.hidden || state.mesh?.id) return;
    load();
  }, 25000);
}

export function destroyHome() {
  clearInterval(refreshTimer);
  refreshTimer = null;
  clearTimeout(homeDrawTimer);
  homeDrawTimer = null;
  clearInterval(heroRotateTimer);
  heroRotateTimer = null;
  if (activeSelection && typeof activeSelection.destroy === 'function') {
    try { activeSelection.destroy(); } catch (_) {}
  }
  activeSelection = null;
  while (tubelightCleanups.length) {
    const fn = tubelightCleanups.pop();
    try { fn(); } catch (_) {}
  }
  if (typeof unsubHomeStore === 'function') {
    unsubHomeStore();
    unsubHomeStore = null;
  }
}

function joinByCode() {
  const input = h('input', { class: 'input', id: 'wl-join-code-input', placeholder: 'Oda kodu (#417a99be43) veya davet bağlantısı' });
  const errEl = h('div', { class: 'wl-auth-err', id: 'wl-join-err', style: { display: 'none', color: '#f87171', fontSize: '.82rem', marginTop: '6px' } });
  const box = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, input, errEl);
  popup({
    title: 'Odaya Katıl',
    content: box,
    options: [
      {
        label: 'Katıl',
        primary: true,
        onClick: async () => {
          errEl.style.display = 'none';
          errEl.textContent = '';
          const v = input.value.trim();
          const m = v.match(/\/(?:r|join|room)\/([^/?#]+)/i) || v.match(/mesh\/([^/?#]+)/i) || v.match(/[?&]room=([^&#]+)/i);
          const pwdMatch = v.match(/[?&]pwd=([^&#]+)/i);
          const rtokMatch = v.match(/[?&](?:r_tok|syncToken)=([^&#]+)/i);
          const safeDecode = (s) => { try { return decodeURIComponent(s); } catch (_) { return s; } };
          const parsedPwd = pwdMatch ? safeDecode(pwdMatch[1]) : '';
          const parsedRtok = rtokMatch ? safeDecode(rtokMatch[1]) : '';
          let id = m ? safeDecode(m[1]) : v.replace(/^#/, '').replace(/[^a-z0-9-]/gi, '').toLowerCase();
          if (!m && id && !id.includes('-') && (/^#/.test(v) || /^[a-f0-9]{8,16}$/i.test(id))) {
            id = `wl-${id}`;
          }
          if (!id) {
            errEl.textContent = 'Lütfen geçerli bir oda kodu veya davet bağlantısı girin.';
            errEl.style.display = 'block';
            input.focus();
            return true;
          }
          let infoRes = null;
          let infoErr = null;
          const infoQ = parsedRtok ? `?syncToken=${encodeURIComponent(parsedRtok)}` : '';
          try {
            infoRes = await api(`/api/rooms/${encodeURIComponent(id)}/info${infoQ}`);
          } catch (e) {
            infoErr = e;
            if (Number(e?.status) === 404 && !id.startsWith('wl-') && !id.startsWith('tv-') && !id.startsWith('radyo-') && !id.includes('-')) {
              try {
                const wlId = `wl-${id}`;
                infoRes = await api(`/api/rooms/${encodeURIComponent(wlId)}/info${infoQ}`);
                id = wlId;
                infoErr = null;
              } catch (e2) {
                infoErr = e2;
              }
            }
          }
          if (infoErr || !infoRes?.ok || !infoRes?.room) {
            errEl.textContent = infoErr?.data?.error || 'Bu kodla aktif bir oda bulunamadı veya oda kapatılmış.';
            errEl.style.display = 'block';
            input.focus();
            return true;
          }
          if (parsedRtok) {
            try { sessionStorage.setItem(`vortex_st_${infoRes.room.id}`, parsedRtok); } catch (_) {}
          }
          if (parsedPwd) {
            try { sessionStorage.setItem(`vortex_pwd_${infoRes.room.id}`, parsedPwd); } catch (_) {}
            rememberRoom(infoRes.room);
            window.vortexNavigate(`/mesh/${encodeURIComponent(infoRes.room.id)}?pwd=${encodeURIComponent(parsedPwd)}`);
            return false;
          }
          openRoom(infoRes.room);
          return false;
        },
      },
      { label: 'Vazgeç' },
    ],
  });
  setTimeout(() => input.focus(), 30);
}

function openAppSettings() {
  openThemeModal();
}
