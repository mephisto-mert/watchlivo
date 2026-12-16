// Watchlivo Auth, Account & Profile System (Supabase Auth + Watchlivo Cloud — Zero Guest Mode).
import { h, icons, popup, confirmPopup, toast, openThemeModal } from './ui.js?v=20261216_v407';
import { api, getEdgeToken, isEdgeUnavailable, humanApiError } from './api.js?v=20261216_v407';
import { startUniversalVoiceRecorder, buildUniversalAudioNotePlayer, stopActiveVoiceNoteGlobal, isAnyVoiceNotePlaying } from './voice-note.js?v=20261216_v407';
import {
  state, set, setUiPref, getFriends, isFriend, getWatchHistory,
  syncCloudUserMedia, resetCloudSyncState, pushYtPrefsAction, invalidateYtFeedCache, pushCloudUserPrefs,
  syncSocialState, searchUsersServer, sendFriendRequest, updateFriendAction, sendRoomInvite, pushPresenceHeartbeat,
} from './store.js?v=20261216_v407';

const KEY = 'vortex_profile_v2';
const VAULT_KEY = 'watchlivo_accounts_vault';
const LAST_PROVIDER_KEY = 'watchlivo_last_auth_provider';
export const AVATAR_COLORS = ['#6366f1', '#8b5cf6', '#f43f5e', '#f59e0b', '#22c55e', '#38bdf8', '#ec4899', '#eab308', '#a3e635', '#fb923c'];

const _TR_FOLD_MAP = {
  'İ': 'i', 'I': 'i', 'ı': 'i',
  'Ş': 's', 'ş': 's',
  'Ğ': 'g', 'ğ': 'g',
  'Ü': 'u', 'ü': 'u',
  'Ö': 'o', 'ö': 'o',
  'Ç': 'c', 'ç': 'c',
};

export function foldTurkish(raw = '') {
  return String(raw || '').replace(/[İIıŞşĞğÜüÖöÇç]/g, (ch) => _TR_FOLD_MAP[ch] || ch).replace(/\u0307/g, '').toLowerCase();
}

export function normalizeHandle(raw = '', fallbackName = '') {
  const cleanRaw = foldTurkish(String(raw || '').trim().replace(/^@+/, '').replace(/#\d{2,6}$/, '')).replace(/[^a-z0-9_.-]/g, '').slice(0, 24);
  if (cleanRaw.length >= 2) return cleanRaw;
  const cleanFb = foldTurkish(String(fallbackName || '').trim().replace(/^@+/, '').replace(/#\d{2,6}$/, '')).replace(/[^a-z0-9_.-]/g, '').slice(0, 20);
  if (cleanFb.length >= 2) return cleanFb;
  return cleanRaw || cleanFb || 'uye';
}

export function sanitizeAvatarUrl(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  const compact = s.replace(/[\u0000-\u0020]+/g, '');
  if (/^(?:javascript:|vbscript:|data:text\/|data:application\/|data:image\/svg)/i.test(compact)) return '';
  if (/\.svg(?:$|[?#])/i.test(compact)) return '';
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(compact)) {
    return compact.length <= 45000 ? compact : '';
  }
  if (/^https:\/\//i.test(s) && s.length <= 2048) return s;
  if ((s.startsWith('/static/') || s.startsWith('/uploads/')) && !s.startsWith('//') && s.length <= 512) return s;
  return '';
}

function _syncLiveSelfEverywhere(p) {
  if (!p || typeof document === 'undefined') return;
  try {
    const navBtn = document.querySelector('#nav-account-btn');
    if (navBtn) {
      const isMem = Boolean(!p.isGuest && (p.email || p.authToken));
      const isConfGuest = Boolean(p.isGuest && p.guestConfirmed);
      const navLbl = navBtn.querySelector('.uname, .account-pill-name');
      if (navLbl) navLbl.textContent = isMem ? p.name : (isConfGuest ? p.name : (p.name || 'Giriş Yap / Misafir Gir'));
      const navSub = navBtn.querySelector('.utag');
      if (navSub) navSub.textContent = isMem ? `✓ @${p.handle || 'uye'}` : (isConfGuest ? '👤 Misafir · Hesap Aç' : '🔓 Kayıtsız İzle / Giriş');
      navBtn.title = isMem ? `${p.name} (@${p.handle}) — Hesap Ayarları` : (isConfGuest ? `${p.name} (Misafir) — Giriş Yap / Hesap Aç` : 'Watchlivo Giriş Yap / Misafir İzle');
      const oldAv = navBtn.querySelector('.avatar');
      if (oldAv) oldAv.replaceWith(avatar(p, 30));
    }
  } catch (_) {}
  try {
    if (state.mesh && Array.isArray(state.mesh.participants)) {
      const mePart = state.mesh.participants.find((x) =>
        (state.clientId && x.id === state.clientId) ||
        (p.uid && x.uid && x.uid === p.uid)
      );
      if (mePart) {
        mePart.name = p.name;
        mePart.handle = p.handle;
        mePart.color = p.color;
        mePart.avatarUrl = p.avatarUrl || '';
        mePart.bio = p.bio || '';
        mePart.statusText = p.statusText || '';
        mePart.statusEmoji = p.statusEmoji || '🍿';
      }
    }
    const conn = typeof window !== 'undefined' ? window.__vortexActiveConn : null;
    if (conn && !conn.closed) {
      conn.profile = { ...(conn.profile || {}), ...p };
      conn.send?.('profile_update', {
        username: p.name,
        handle: p.handle,
        color: p.color,
        avatarUrl: p.avatarUrl || '',
        bio: p.bio || '',
        statusText: p.statusText || '',
        statusEmoji: p.statusEmoji || '🍿',
        hideWatching: Boolean(p.hideWatching),
        hideFriends: Boolean(p.hideFriends),
        hideLocation: Boolean(p.hideLocation),
        medal: p.medal || '',
      });
    }
  } catch (_) {}
}

function saveToAccountVault(prof) {
  if (!prof || !prof.authToken) return;
  try {
    const vault = JSON.parse(localStorage.getItem(VAULT_KEY) || '{}') || {};
    if (prof.email) vault[String(prof.email).toLowerCase()] = prof.authToken;
    if (prof.handle) vault[normalizeHandle(prof.handle)] = prof.authToken;
    localStorage.setItem(VAULT_KEY, JSON.stringify(vault));
  } catch (e) { /* ignore */ }
}

function getVaultToken(identifier) {
  if (!identifier) return '';
  try {
    const vault = JSON.parse(localStorage.getItem(VAULT_KEY) || '{}') || {};
    const raw = String(identifier).trim();
    const k = raw.includes('@') && !raw.startsWith('@') ? raw.toLowerCase() : normalizeHandle(raw);
    return vault[k] || vault[raw.toLowerCase().replace(/^@+/, '')] || vault[raw.toLowerCase()] || '';
  } catch (e) {
    return '';
  }
}

export function loadProfile() {
  for (const k of [KEY, 'vortex_profile_v1', 'vortex_self']) {
    try {
      const p = JSON.parse(localStorage.getItem(k) || 'null');
      if (p && !p.id && p.uid) p.id = p.uid;
      if (p && !p.uid && p.id) p.uid = p.id;
      if (p && p.name && p.id) {
        if (!p.isGuest && !/^Misafir\s*(?:#\d+|İzleyici)$/i.test(String(p.name))) {
          if (!p.authToken) p.authToken = getVaultToken(p.email || p.handle) || '';
          return p;
        }
        if (p.isGuest && p.guestConfirmed) {
          return p;
        }
      }
    } catch (e) { /* ignore */ }
  }
  return null;
}

export async function provisionGuestWithRecovery(guestProfile, { storage = 'local' } = {}) {
  if (!guestProfile || typeof fetch !== 'function') return null;
  const persistGuest = (prof) => {
    try {
      if (storage === 'session') {
        sessionStorage.setItem('vortex_temp_guest_v1', JSON.stringify(prof));
      } else {
        localStorage.setItem(KEY, JSON.stringify(prof));
        sessionStorage.setItem('vortex_temp_guest_v1', JSON.stringify(prof));
      }
    } catch (_) {}
  };
  const postGuest = async (payload) => {
    const gHdrs = { 'Content-Type': 'application/json' };
    const edgeTok = getEdgeToken();
    if (edgeTok) gHdrs['X-Watchlivo-Token'] = edgeTok;
    if (guestProfile.guestToken) gHdrs.Authorization = `Bearer ${guestProfile.guestToken}`;
    const r = await fetch('/api/rave/social/guest', {
      method: 'POST',
      credentials: 'same-origin',
      headers: gHdrs,
      body: JSON.stringify(payload),
    });
    const d = await r.json().catch(() => null);
    return { status: r.status, ok: r.ok, data: d };
  };
  const basePayload = {
    uid: guestProfile.uid || guestProfile.id,
    name: guestProfile.name || '',
    handle: guestProfile.handle || '',
    color: guestProfile.color || '#27DCC8',
    avatarUrl: guestProfile.avatarUrl || '',
    bio: guestProfile.bio || '',
    statusText: guestProfile.statusText || '',
    statusEmoji: guestProfile.statusEmoji || '🍿',
  };
  let res = await postGuest(basePayload).catch(() => null);
  if (res && res.status === 409) {
    const uidTail = String(basePayload.uid || '').replace(/[^a-z0-9]/gi, '').slice(-4) || 'g';
    const rand3 = Math.random().toString(36).slice(2, 5);
    res = await postGuest({ ...basePayload, handle: `misafir_${uidTail}_${rand3}` }).catch(() => null);
  }
  if (res && res.status === 409) {
    const freshUid = 'guest_' + Math.random().toString(36).slice(2, 10);
    const freshHandle = `misafir_${freshUid.slice(-6)}_${Math.floor(100 + Math.random() * 899)}`;
    res = await postGuest({ ...basePayload, uid: freshUid, handle: freshHandle }).catch(() => null);
  }
  const d = res?.ok ? res.data : null;
  if (!d) return null;
  if (d.uid) { guestProfile.uid = String(d.uid); guestProfile.id = String(d.uid); }
  if (d.handle) guestProfile.handle = String(d.handle);
  if (d.guestToken) guestProfile.guestToken = String(d.guestToken);
  if (state.self?.isGuest && !state.self?.token) {
    persistGuest(guestProfile);
    const nextSelf = { ...state.self, ...guestProfile, uid: guestProfile.uid, id: guestProfile.id, handle: guestProfile.handle, guestToken: guestProfile.guestToken || state.self.guestToken };
    try { set({ self: nextSelf }); } catch (_) {}
  }
  return guestProfile;
}

export function saveGuestProfile(data = {}) {
  const prev = (() => {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null') || {}; } catch (e) { return {}; }
  })();
  const randSuffix = Math.floor(1000 + Math.random() * 9000);
  const defaultGuestName = (prev.isGuest && prev.name && prev.name !== 'Misafir İzleyici') ? prev.name : `Misafir #${randSuffix}`;
  const name = String(data.name || defaultGuestName).trim().slice(0, 24) || defaultGuestName;
  const resolvedId = data.uid || data.id || (prev.isGuest && (prev.id || prev.uid)) || ('guest_' + Math.random().toString(36).slice(2, 10));
  const guestPrev = prev.isGuest ? prev : {};
  const handle = normalizeHandle(data.handle || guestPrev.handle || '', name || `misafir${randSuffix}`);
  const p = {
    id: resolvedId,
    uid: resolvedId,
    name,
    handle,
    email: '',
    color: data.color || guestPrev.color || AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
    avatar: sanitizeAvatarUrl(data.avatarUrl ?? data.avatar ?? guestPrev.avatarUrl ?? ''),
    avatarUrl: sanitizeAvatarUrl(data.avatarUrl ?? data.avatar ?? guestPrev.avatarUrl ?? ''),
    bio: String(data.bio ?? guestPrev.bio ?? '').trim().slice(0, 160),
    statusText: String(data.statusText ?? prev.statusText ?? '').trim().slice(0, 60),
    statusEmoji: String(data.statusEmoji ?? prev.statusEmoji ?? '🍿').trim().slice(0, 12) || '🍿',
    hideLocation: asBool(data.hideLocation ?? prev.hideLocation ?? false),
    hideWatching: asBool(data.hideWatching ?? prev.hideWatching ?? false),
    hideFriends: asBool(data.hideFriends ?? prev.hideFriends ?? false),
    watchMinutes: Math.max(0, Number(prev.watchMinutes || 0)),
    medal: '🍿 Misafir İzleyici',
    authProvider: 'guest',
    authToken: '',
    guestToken: String(data.guestToken ?? guestPrev.guestToken ?? '').trim(),
    verified: false,
    isGuest: true,
    guestConfirmed: true,
  };
  localStorage.setItem(KEY, JSON.stringify(p));
  localStorage.setItem(LAST_PROVIDER_KEY, 'guest');
  try { sessionStorage.setItem('vortex_temp_guest_v1', JSON.stringify(p)); } catch (_) {}
  try { set({ self: p }); } catch (_) {}
  _syncLiveSelfEverywhere(p);
  if (!data._skipProvision && typeof fetch === 'function') {
    setTimeout(() => {
      if (state.self && !state.self.isGuest) return;
      provisionGuestWithRecovery(p, { storage: 'local' }).then((updated) => {
        if (!updated || !state.self?.isGuest) return;
        syncSocialState(true).catch(() => {});
        pushPresenceHeartbeat().catch(() => {});
      }).catch(() => {});
    }, 30);
  }
  return p;
}

function asBool(v) { return v === true || v === 1 || v === '1' || v === 'true'; }

export function saveProfile(data = {}) {
  const prev = (() => {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null') || {}; } catch (e) { return {}; }
  })();
  const cleanPrevName = /^Misafir/i.test(String(prev.name || '')) ? '' : prev.name;
  const name = String(data.name || cleanPrevName || 'Üye').trim().slice(0, 24) || 'Üye';
  const resolvedId = data.uid || data.id || ((!prev.isGuest && (prev.id || prev.uid)) ? (prev.id || prev.uid) : '') || (crypto.randomUUID ? `u_wl_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}` : `u_wl_${String(Date.now()).slice(-6)}${Math.random().toString(16).slice(2, 8)}`);
  const sameAccount = Boolean(!prev.isGuest && (prev.uid || prev.id) && String(prev.uid || prev.id) === String(resolvedId));
  const rawHandle = normalizeHandle(data.handle ?? (sameAccount ? prev.handle : '') ?? '', name);
  const watchMinutes = Math.max(0, Number(data.watchMinutes ?? (sameAccount ? prev.watchMinutes : 0) ?? 0) || 0);
  const computedMedal = data.medal || (sameAccount ? prev.medal : '') || (watchMinutes >= 300 ? '🥇 Altın İzleyici' : watchMinutes >= 120 ? '🥈 Gümüş İzleyici' : watchMinutes >= 30 ? '🥉 Bronz İzleyici' : '⚡ Yeni İzleyici');
  const avatarUrl = sanitizeAvatarUrl(data.avatarUrl ?? data.avatar ?? (sameAccount ? (prev.avatarUrl ?? prev.avatar) : '') ?? '');
  const hideLocation = asBool(data.hideLocation ?? (sameAccount ? prev.hideLocation : false) ?? false);
  const hideWatching = asBool(data.hideWatching ?? (sameAccount ? prev.hideWatching : false) ?? false);
  const hideFriends = asBool(data.hideFriends ?? (sameAccount ? prev.hideFriends : false) ?? false);
  const bio = String(data.bio ?? (sameAccount ? prev.bio : '') ?? '').trim().slice(0, 160);
  const statusText = String(data.statusText ?? (sameAccount ? prev.statusText : '') ?? '').trim().slice(0, 60);
  const statusEmoji = String(data.statusEmoji ?? (sameAccount ? prev.statusEmoji : '🍿') ?? '🍿').trim().slice(0, 12) || '🍿';
  const authProv = data.authProvider || (sameAccount ? prev.authProvider : '') || 'email';
  const passwordSet = data.passwordSet !== undefined
    ? Boolean(data.passwordSet)
    : (sameAccount && prev.passwordSet !== undefined ? Boolean(prev.passwordSet) : (authProv === 'google' ? false : true));
  const p = {
    id: resolvedId,
    uid: resolvedId,
    name,
    handle: rawHandle,
    email: String(data.email ?? (sameAccount ? prev.email : '') ?? '').trim().toLowerCase(),
    color: data.color || prev.color || AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
    avatar: avatarUrl,
    avatarUrl,
    bio,
    statusText,
    statusEmoji,
    hideLocation,
    hideWatching,
    hideFriends,
    watchMinutes,
    medal: computedMedal,
    authProvider: authProv,
    authToken: data.authToken ?? (sameAccount ? prev.authToken : '') ?? '',
    passwordSet,
    verified: true,
    isGuest: false,
  };
  localStorage.setItem(KEY, JSON.stringify(p));
  saveToAccountVault(p);
  if (p.authProvider && p.authProvider !== 'guest') {
    localStorage.setItem(LAST_PROVIDER_KEY, p.authProvider);
  }
  try { set({ self: p }); } catch (_) {}
  _syncLiveSelfEverywhere(p);
  if (!p.isGuest && p.authToken) {
    setTimeout(() => {
      syncCloudUserMedia(true).catch(() => {});
      syncSocialState(true).catch(() => {});
      pushPresenceHeartbeat().catch(() => {});
    }, 30);
  }
  return p;
}

export function logoutProfile() {
  const prevSelf = state.self || (() => {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null') || {}; } catch (_) { return {}; }
  })();
  const prevUid = String(prevSelf?.uid || prevSelf?.id || '').trim();
  const prevTok = String(prevSelf?.authToken || '').trim();
  if (typeof fetch === 'function' && (prevUid || prevTok)) {
    const hdrs = { 'Content-Type': 'application/json' };
    if (prevTok) hdrs.Authorization = `Bearer ${prevTok}`;
    try {
      fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: hdrs,
        body: JSON.stringify({ uid: prevUid }),
      }).catch(() => {});
      fetch('/api/rave/social/presence', {
        method: 'POST',
        credentials: 'same-origin',
        keepalive: true,
        headers: hdrs,
        body: JSON.stringify({ uid: prevUid, state: 'offline' }),
      }).catch(() => {});
    } catch (_) {}
  }
  try {
    const prevEmail = String(prevSelf?.email || '').trim().toLowerCase();
    const prevHandle = String(prevSelf?.handle || '').trim().toLowerCase();
    try {
      const vaultRaw = JSON.parse(localStorage.getItem(VAULT_KEY) || '{}');
      if (vaultRaw && typeof vaultRaw === 'object') {
        const normHnd = prevHandle ? normalizeHandle(prevHandle) : '';
        for (const k of Object.keys(vaultRaw)) {
          const kLow = String(k).trim().toLowerCase();
          const entry = vaultRaw[k];
          if ((prevEmail && kLow === prevEmail) || (prevHandle && (kLow === prevHandle || kLow === normHnd)) || (typeof entry === 'string' && prevTok && entry === prevTok)) {
            delete vaultRaw[k];
            continue;
          }
          if (entry && typeof entry === 'object') {
            const eUid = String(entry.uid || entry.id || '').trim();
            const eMail = String(entry.email || '').trim().toLowerCase();
            const eHnd = String(entry.handle || '').trim().toLowerCase();
            if ((prevUid && eUid === prevUid) || (prevEmail && eMail === prevEmail) || (prevHandle && (eHnd === prevHandle || eHnd === normHnd)) || (prevTok && entry.authToken === prevTok)) {
              delete vaultRaw[k];
            }
          }
        }
        localStorage.setItem(VAULT_KEY, JSON.stringify(vaultRaw));
      }
    } catch (_) {}
    localStorage.removeItem(KEY);
    localStorage.removeItem('vortex_profile_v1');
    localStorage.removeItem('vortex_self');
    localStorage.removeItem('rave_user');
    localStorage.removeItem('watchlivo_auth_pending_redirect');
    localStorage.removeItem('vortex_accounts_v7:guest');
    sessionStorage.removeItem('watchlivo_auth_pending_pw');
    sessionStorage.removeItem('watchlivo_auth_pending_email');
    sessionStorage.removeItem('vortex_temp_guest_v1');
  } catch (e) { /* ignore */ }
  try {
    getFirebaseAuth().then((fb) => fb?.auth?.signOut?.()).catch(() => {});
  } catch (_) {}
  resetCloudSyncState();
  const gTag = Math.floor(1000 + Math.random() * 9000);
  const gid = 'guest_' + Math.random().toString(36).slice(2, 10);
  const guest = {
    id: gid,
    uid: gid,
    name: `Misafir #${gTag}`,
    handle: `misafir${gTag}`,
    color: AVATAR_COLORS[gTag % AVATAR_COLORS.length],
    isGuest: true,
    verified: false,
    authToken: '',
  };
  try {
    set({
      self: guest,
      social: {
        friends: [],
        onlineCount: 0,
        requests: [],
        requestCount: 0,
        outgoingRequests: [],
        blocked: [],
        totalUnread: 0,
        privacy: { presenceVisibility: 'friends', hideWatching: false, allowInvites: 'friends' },
        threads: [],
        loaded: false,
      },
    });
  } catch (_) {}
  const provisionedGuest = saveGuestProfile({ ...guest, guestConfirmed: true });
  _syncLiveSelfEverywhere(provisionedGuest);
  return provisionedGuest;
}

export async function verifyAndRefreshSession() {
  const s = state.self;
  if (!s || s.isGuest) return null;
  const resetSocialForGuest = () => {
    try {
      set({
        social: {
          friends: [],
          onlineCount: 0,
          requests: [],
          requestCount: 0,
          outgoingRequests: [],
          blocked: [],
          unread: {},
          totalUnread: 0,
          privacy: { presenceVisibility: 'friends', hideWatching: false, allowInvites: 'friends' },
          threads: [],
          loaded: false,
        },
      });
    } catch (_) {}
  };
  if (s.authToken) {
    try {
      const r = await fetch('/api/auth/me', {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Authorization: `Bearer ${s.authToken}` },
      });
      if (r.status === 401) {
        resetSocialForGuest();
        saveGuestProfile({
          name: (s.name && s.name !== 'Üye' && !/^Misafir/i.test(s.name)) ? s.name : '',
          color: s.color,
        });
        return null;
      }
      if (r.ok) {
        const d = await r.json().catch(() => null);
        if (d?.authenticated && d?.user) {
          const preservedAvatar = d.user.avatarUrl || (String(s.avatarUrl || '').startsWith('data:image/') ? s.avatarUrl : '');
          const refreshed = saveProfile({
            ...s,
            ...d.user,
            avatar: preservedAvatar,
            avatarUrl: preservedAvatar,
            authToken: d.authToken || s.authToken,
            isGuest: false,
            verified: true,
          });
          syncCloudUserMedia(true).catch(() => {});
          return refreshed;
        } else if (d && d.authenticated === false) {
          resetSocialForGuest();
          saveGuestProfile({
            name: (s.name && s.name !== 'Üye' && !/^Misafir/i.test(s.name)) ? s.name : '',
            color: s.color,
          });
          return null;
        }
      }
    } catch (e) { /* offline */ }
  }
  return null;
}

export function initials(name) {
  const parts = String(name || '?').replace(/\(.*?\)/g, '').trim().split(/\s+/);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

export const PRESET_GIF_AVATARS = [
  { id: 'none', label: '🔤 Harf Avatar', url: '' },
  { id: 'cyber_cat', label: '🐱 Neon Kedi (GIF)', url: 'https://media.tenor.com/2roX3uxz_68AAAAC/cat-space.gif' },
  { id: 'synth_dj', label: '🎧 Watchlivo DJ (GIF)', url: 'https://media.tenor.com/bCfpwMjfAi0AAAAC/cat-vibing.gif' },
  { id: 'cinema_pop', label: '🍿 Sinema (GIF)', url: 'https://media.tenor.com/5lLcKZ4IMhgAAAAC/popcorn-eating.gif' },
];

export function avatar(user, size = 32, { speaking = false, online = false } = {}) {
  const medalTxt = user?.medal ? ` · ${user.medal}` : '';
  const minsTxt = user?.watchMinutes ? ` · ${user.watchMinutes} dk izleme` : '';
  const label = user?.name ? (user?.handle ? `${user.name} (@${String(user.handle).replace(/^@/, '')})${medalTxt}${minsTxt}` : `${user.name}${medalTxt}${minsTxt}`) : '';
  const imgUrl = sanitizeAvatarUrl(user?.avatarUrl || user?.avatar || '');
  const hasImg = Boolean(imgUrl);
  const el = h('span', {
    class: `avatar ${speaking ? 'speaking' : ''} ${user?.verified ? 'verified-avatar' : ''} ${hasImg ? 'has-img-avatar' : ''}`,
    title: label,
    style: {
      width: `${size}px`,
      height: `${size}px`,
      background: user?.color || '#6366f1',
      fontSize: `${Math.round(size * 0.4)}px`,
      overflow: 'hidden',
      position: 'relative',
    },
  }, hasImg ? h('img', {
    src: imgUrl,
    alt: initials(user?.name),
    style: { width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%', display: 'block' },
    onerror: (e) => { e.currentTarget.replaceWith(document.createTextNode(initials(user?.name))); },
  }) : initials(user?.name));
  if (online) el.append(h('span', { class: 'presence' }));
  return el;
}

const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAeyDRstvjN8c_D08U8CrqopcFT0_fz9fo',
  authDomain: 'watchlivo-38ab6.firebaseapp.com',
  projectId: 'watchlivo-38ab6',
  appId: '1:1034129375158:web:6ce9d8f15e625925090b17',
};

const BRAND_SVGS = {
  google: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.2-.9 2.3-2 3l3.2 2.5c1.9-1.7 3-4.3 3-7.4 0-.7-.1-1.4-.2-2H12z"/><path fill="#34A853" d="M12 22c2.7 0 5-.9 6.7-2.4l-3.2-2.5c-.9.6-2.1 1-3.5 1-2.7 0-5-1.8-5.8-4.3H2.9v2.6C4.6 19.8 8 22 12 22z"/><path fill="#FBBC05" d="M6.2 13.8c-.2-.6-.3-1.2-.3-1.8s.1-1.2.3-1.8V7.6H2.9C2.3 8.9 2 10.4 2 12s.3 3.1.9 4.4l3.3-2.6z"/><path fill="#4285F4" d="M12 5.9c1.5 0 2.8.5 3.9 1.5l2.9-2.9C17 2.9 14.7 2 12 2 8 2 4.6 4.2 2.9 7.6l3.3 2.6c.8-2.5 3.1-4.3 5.8-4.3z"/></svg>',
  apple: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.53 4.08zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"/></svg>',
  github: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2A10 10 0 0 0 2 12c0 4.42 2.87 8.17 6.84 9.5.5.08.66-.23.66-.5v-1.69c-2.77.6-3.36-1.34-3.36-1.34-.46-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.87 1.52 2.34 1.07 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.92 0-1.11.38-2 1.03-2.71-.1-.25-.45-1.29.1-2.64 0 0 .84-.27 2.75 1.02.79-.22 1.65-.33 2.5-.33.85 0 1.71.11 2.5.33 1.91-1.29 2.75-1.02 2.75-1.02.55 1.35.2 2.39.1 2.64.65.71 1.03 1.6 1.03 2.71 0 3.82-2.34 4.66-4.57 4.91.36.31.69.92.69 1.85V21c0 .27.16.59.67.5C19.14 20.16 22 16.42 22 12A10 10 0 0 0 12 2z"/></svg>',
  microsoft: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="#F25022" d="M2 2h9.5v9.5H2z"/><path fill="#7FBA00" d="M12.5 2H22v9.5h-9.5z"/><path fill="#00A4EF" d="M2 12.5h9.5V22H2z"/><path fill="#FFB900" d="M12.5 12.5H22V22h-9.5z"/></svg>',
  discord: '<svg width="16" height="16" viewBox="0 0 24 24" fill="#5865F2"><path d="M20.32 4.37a19.8 19.8 0 0 0-4.93-1.51.07.07 0 0 0-.07.04c-.21.38-.45.87-.61 1.25a18.27 18.27 0 0 0-5.42 0 12.64 12.64 0 0 0-.62-1.25.08.08 0 0 0-.07-.04 19.74 19.74 0 0 0-4.93 1.51.07.07 0 0 0-.03.03C.53 9.05-.32 13.58.1 18.06a.08.08 0 0 0 .03.05 19.9 19.9 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.3 1.22-2a.08.08 0 0 0-.04-.11 13.1 13.1 0 0 1-1.87-.9.08.08 0 0 1-.01-.13c.13-.09.25-.19.37-.29a.08.08 0 0 1 .08-.01c3.93 1.79 8.18 1.79 12.07 0a.08.08 0 0 1 .08.01c.12.1.25.2.37.29a.08.08 0 0 1 0 .13c-.6.35-1.22.65-1.87.9a.08.08 0 0 0-.04.11c.36.7.77 1.37 1.22 2a.08.08 0 0 0 .08.03 19.83 19.83 0 0 0 6-3.03.08.08 0 0 0 .03-.05c.5-5.18-.84-9.68-3.55-13.66a.06.06 0 0 0-.03-.03zM8.02 15.33c-1.18 0-2.16-1.08-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.34-.96 2.42-2.16 2.42zm7.97 0c-1.18 0-2.16-1.08-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.34-.95 2.42-2.16 2.42z"/></svg>',
  x: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>',
};

let _fbAuthPromise = null;
let _resolvedFb = null;

function isMobileUa() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isIosStandalonePwa() {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return Boolean(navigator.standalone === true || window.isWatchlivoNativeIOS || (isIos && window.matchMedia?.('(display-mode: standalone)')?.matches));
}

function isEmbeddedInAppWebView() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/WatchlivoApp/i.test(ua)) return false;
  if (/FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|MicroMessenger|Snapchat|Twitter|TikTok|BytedanceWebview|musical_ly|Telegram|GSA\/|LinkedInApp|Discord/i.test(ua)) {
    return true;
  }
  if (/Android/i.test(ua) && /;\s*wv\b/i.test(ua)) return true;
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  if (isIos && /AppleWebKit/i.test(ua) && !/Safari\//i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua) && !isIosStandalonePwa()) {
    return true;
  }
  return false;
}

function safeStorageGet(store, k) {
  try { return store.getItem(k); } catch (_) { return null; }
}
function safeStorageSet(store, k, v) {
  try { store.setItem(k, v); } catch (_) {}
}
function safeStorageRemove(store, k) {
  try { store.removeItem(k); } catch (_) {}
}

async function getFirebaseAuth() {
  if (_resolvedFb?.auth) return _resolvedFb;
  if (_fbAuthPromise) return _fbAuthPromise;
  _fbAuthPromise = (async () => {
    const [{ initializeApp, getApps }, { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, RecaptchaVerifier, signInWithPhoneNumber }] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
    ]);
    const app = getApps().length ? getApps()[0] : initializeApp(FIREBASE_CONFIG);
    const auth = getAuth(app);
    const bundle = { auth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, RecaptchaVerifier, signInWithPhoneNumber };
    _resolvedFb = bundle;
    if (typeof auth.authStateReady === 'function') {
      auth.authStateReady().catch(() => {});
    }
    return bundle;
  })().catch(() => {
    _fbAuthPromise = null;
    return null;
  });
  return _fbAuthPromise;
}

export function preloadFirebaseAuth() {
  getFirebaseAuth().catch(() => {});
}

export async function checkRedirectAuth() {
  const rawPending = safeStorageGet(localStorage, 'watchlivo_auth_pending_redirect');
  if (!rawPending) return null;
  const pendingStamp = Number(rawPending);
  const isFreshPending = Number.isFinite(pendingStamp) && pendingStamp > 0 && (Date.now() - pendingStamp < 5 * 60 * 1000);
  if (!isFreshPending) {
    safeStorageRemove(localStorage, 'watchlivo_auth_pending_redirect');
    safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_pw');
    safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_email');
    return null;
  }
  const pendingPw = safeStorageGet(sessionStorage, 'watchlivo_auth_pending_pw') || '';

  return Promise.race([
    (async () => {
      try {
        const fb = await getFirebaseAuth();
        if (!fb?.auth || !fb?.getRedirectResult) return null;
        if (typeof fb.auth.authStateReady === 'function') {
          await Promise.race([
            fb.auth.authStateReady().catch(() => {}),
            new Promise((r) => setTimeout(r, 2500)),
          ]);
        }
        let redirectErr = null;
        const cred = await fb.getRedirectResult(fb.auth).catch((err) => {
          redirectErr = err;
          return null;
        });
        let fbUser = cred?.user || null;
        if (!fbUser && fb.auth.currentUser?.email) {
          const lastSignInMs = Date.parse(fb.auth.currentUser.metadata?.lastSignInTime || '');
          if (Number.isFinite(lastSignInMs) && lastSignInMs >= pendingStamp - 15000) {
            fbUser = fb.auth.currentUser;
          }
        }
        if (fbUser) {
          const idToken = await fbUser.getIdToken(true);
          const fbEmail = (fbUser.email || '').trim().toLowerCase();
          const fbName = fbUser.displayName || '';
          const res = await api('/api/auth/oauth', {
            method: 'POST',
            body: { provider: 'google', idToken, email: fbEmail, name: fbName, password: pendingPw.length >= 6 ? pendingPw : '' },
          });
          if (res?.ok && res.user) {
            safeStorageRemove(localStorage, 'watchlivo_auth_pending_redirect');
            safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_pw');
            safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_email');
            const prof = saveProfile({ ...res.user, authToken: res.authToken, isGuest: false, verified: true });
            toast('✓ ' + prof.name + ' (@' + prof.handle + ') olarak giriş yapıldı');
            return prof;
          }
          if (res?.error) toast(res.error);
        } else {
          const code = String(redirectErr?.code || '');
          toast(/unauthorized-domain/i.test(code)
            ? 'Bu alan adı Google girişi için yetkilendirilmemiş.'
            : 'Tarayıcı çerez kısıtlaması nedeniyle Google yönlendirmesi alınamadı. Lütfen "Google ile Giriş Yap" butonuna tekrar dokunup açılır pencereye izin verin.', 6500);
        }
      } catch (e) {
        console.warn('Redirect auth check failed:', e);
        toast(e?.message || 'Google girişi doğrulanamadı.');
      } finally {
        safeStorageRemove(localStorage, 'watchlivo_auth_pending_redirect');
        safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_pw');
        safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_email');
      }
      return null;
    })(),
    new Promise((resolve) => setTimeout(() => {
      safeStorageRemove(localStorage, 'watchlivo_auth_pending_redirect');
      safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_pw');
      safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_email');
      resolve(null);
    }, 12000))
  ]);
}

export function profileSetup({ current = null, initialTab = null, dismissable = true, onDone } = {}) {
  let isLoggedMember = Boolean(current && !current.isGuest && current.authToken && !/^Misafir/i.test(String(current.name || '')));
  const isActiveUser = Boolean(isLoggedMember || (current && current.name && (current.guestConfirmed || !current.isGuest || String(current.uid || current.id || '').startsWith('guest_'))));
  let activeTab = initialTab || (isActiveUser ? 'account' : 'login');
  let color = current?.color || AVATAR_COLORS[0];
  let phoneConfirmation = null;
  let phonePendingNumber = '';
  let phoneSending = false;
  let socialLoginBusy = false;
  let socialAttemptSeq = 0;
  let socialUnlockCleanup = null;
  const lastProvider = safeStorageGet(localStorage, LAST_PROVIDER_KEY) || '';
  preloadFirebaseAuth();
  const root = h('div', { class: 'wl-auth-modal', style: { overflowX: 'hidden' } });
  let modalRef = null;
  let activeOAuthCleanup = null;

  const clearSocialUnlockWatchers = () => {
    try { socialUnlockCleanup?.(); } catch (_) {}
    socialUnlockCleanup = null;
  };

  const finish = (prof, msg) => {
    clearSocialUnlockWatchers();
    modalRef?.close?.();
    if (msg) toast(msg);
    onDone?.(prof);
  };

  const doSocialLogin = async (provider, fallbackName, { password = '', expectedEmail = '', email = '', errEl = null, btnEl = null } = {}) => {
    const showErr = (msg) => {
      if (errEl) {
        errEl.style.color = '#fb7185';
        errEl.textContent = msg;
      } else {
        toast(msg, 5500);
      }
    };
    if (socialLoginBusy) return;
    socialLoginBusy = true;
    const myAttempt = ++socialAttemptSeq;
    let settled = false;
    const armMobileTabReturnRelease = () => {
      clearSocialUnlockWatchers();
      let focusTimer = null;
      const safetyTimer = setTimeout(() => {
        if (!settled && socialAttemptSeq === myAttempt) socialLoginBusy = false;
      }, 45000);
      const onReturn = () => {
        if (settled || socialAttemptSeq !== myAttempt || (typeof document !== 'undefined' && document.hidden)) return;
        clearTimeout(focusTimer);
        focusTimer = setTimeout(() => {
          if (!settled && socialAttemptSeq === myAttempt) socialLoginBusy = false;
        }, 1800);
      };
      window.addEventListener('focus', onReturn, { passive: true });
      document.addEventListener('visibilitychange', onReturn, { passive: true });
      socialUnlockCleanup = () => {
        clearTimeout(focusTimer);
        clearTimeout(safetyTimer);
        window.removeEventListener('focus', onReturn);
        document.removeEventListener('visibilitychange', onReturn);
      };
    };
    try {
      let idToken = '';
      let fbEmail = '';
      let fbName = '';
      if (provider !== 'google') {
        showErr('Bu giriş yöntemi henüz etkin değil. Google veya e-posta ile giriş yapın.');
        return;
      }
      const cleanPw = String(password || '');
      const rawHintEmail = String(expectedEmail || email || '').trim().toLowerCase();
      const loginHint = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawHintEmail) ? rawHintEmail : '';

      if (window.vortexDesktop?.isElectron && typeof window.vortexDesktop.startDesktopOAuth === 'function') {
        toast('Google ile giriş için varsayılan tarayıcınız açılıyor...');
        let unsub = null;
        let timeoutId = null;
        const cleanupOAuth = () => {
          if (activeOAuthCleanup === cleanupOAuth) activeOAuthCleanup = null;
          if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
          if (typeof unsub === 'function') {
            try { unsub(); } catch (_) {}
            unsub = null;
          }
        };
        activeOAuthCleanup = cleanupOAuth;
        try {
          const oauthResultPromise = new Promise((resolve, reject) => {
            if (typeof window.vortexDesktop.onOAuthResult === 'function') {
              unsub = window.vortexDesktop.onOAuthResult((payload) => {
                cleanupOAuth();
                resolve(payload || {});
              });
            }
            timeoutId = setTimeout(() => {
              cleanupOAuth();
              reject(new Error('Zaman aşımı'));
            }, 5 * 60 * 1000);
          });
          const started = await window.vortexDesktop.startDesktopOAuth(loginHint);
          if (!started?.ok) {
            cleanupOAuth();
            showErr('Masaüstü giriş oturumu başlatılamadı. E-posta ile giriş yapabilirsiniz.');
            return;
          }
          armMobileTabReturnRelease();
          const res = await oauthResultPromise;
          if (res?.user && res?.authToken) {
            const prof = saveProfile({ ...res.user, authToken: res.authToken, isGuest: false, verified: true });
            finish(prof, '✓ ' + prof.name + ' (@' + prof.handle + ') olarak Google ile giriş yapıldı');
            return;
          }
          if (res?.authToken) {
            const meRes = await api('/api/auth/me', {
              headers: { Authorization: `Bearer ${res.authToken}` },
            });
            if (meRes?.authenticated === true && meRes.user) {
              const prof = saveProfile({ ...meRes.user, authToken: res.authToken, isGuest: false, verified: true });
              finish(prof, '✓ ' + prof.name + ' (@' + prof.handle + ') olarak Google ile giriş yapıldı');
              return;
            }
          }
          showErr('Google oturumu doğrulanamadı. Lütfen tekrar deneyin.');
        } catch (e) {
          cleanupOAuth();
          const msg = String(e?.message || '');
          if (msg && !/iptal|timeout|Zaman aşımı/i.test(msg)) {
            console.warn('Electron desktop OAuth error:', e);
            showErr('Giriş tamamlanamadı: ' + msg);
          }
        }
        return;
      }

      if (window.isWatchlivoDesktop && window.pywebview?.api?.start_google_login) {
        toast('Google ile giriş için varsayılan tarayıcınız açılıyor...');
        try {
          const res = await window.pywebview.api.start_google_login();
          if (res?.ok && res.user) {
            const prof = saveProfile({ ...res.user, authToken: res.authToken, isGuest: false, verified: true });
            finish(prof, '✓ ' + prof.name + ' (@' + prof.handle + ') olarak giriş yapıldı');
            return;
          } else if (res?.error && !/iptal|timeout|Zaman aşımı/i.test(res.error)) {
            showErr('Giriş tamamlanamadı: ' + res.error);
          }
        } catch (e) {
          console.warn('Desktop login api error:', e);
        }
        return;
      }

      if (window.isWatchlivoNativeIOS && typeof window.watchlivoNativeGoogleAuth === 'function') {
        toast('Google ile güvenli oturum penceresi açılıyor...');
        try {
          const authRes = await window.watchlivoNativeGoogleAuth({ loginHint });
          if (authRes?.ok && authRes.token) {
            const meRes = await api('/api/auth/me', {
              headers: { Authorization: `Bearer ${authRes.token}` },
            });
            if (meRes?.authenticated === true && meRes.user) {
              const prof = saveProfile({ ...meRes.user, authToken: authRes.token, isGuest: false, verified: true });
              finish(prof, `✓ ${prof.name} (@${prof.handle}) olarak Google ile giriş yapıldı`);
              return;
            }
            showErr('Google oturumu doğrulanamadı. Lütfen tekrar deneyin.');
          } else if (authRes?.error && !authRes.cancelled && !/iptal|zaman aşımı/i.test(String(authRes.error))) {
            showErr('Giriş tamamlanamadı: ' + authRes.error);
          }
        } catch (e) {
          console.warn('Native iOS Google auth error:', e);
          showErr('Google giriş penceresi açılamadı. E-posta ile giriş yapabilirsiniz.');
        }
        return;
      }

      if (isEmbeddedInAppWebView()) {
        showErr('Google güvenliği uygulama içi tarayıcıdan (WhatsApp, Instagram, Telegram vb.) girişe izin vermez. Sağ üst menüden "Chrome / Safari ile Aç" seçeneğini kullanın veya e-posta ile giriş yapın.');
        return;
      }

      const hadPreloadedFb = Boolean(_resolvedFb?.auth && _resolvedFb?.signInWithPopup);
      const fb = hadPreloadedFb ? _resolvedFb : await getFirebaseAuth();
      if (!fb?.auth || !fb?.signInWithPopup) {
        showErr('Giriş servisi yüklenemedi. İnternet bağlantınızı kontrol edip tekrar deneyin.');
        return;
      }
      const gProv = new fb.GoogleAuthProvider();
      gProv.addScope('email');
      gProv.addScope('profile');
      const customParams = { prompt: 'select_account' };
      if (loginHint) customParams.login_hint = loginHint;
      gProv.setCustomParameters(customParams);
      const isStandaloneApk = /WatchlivoApp/i.test(navigator.userAgent);
      if (isStandaloneApk) {
        safeStorageSet(localStorage, 'watchlivo_auth_pending_redirect', Date.now().toString());
        safeStorageSet(sessionStorage, 'watchlivo_auth_pending_pw', cleanPw);
        toast('Google giriş sayfasına aktarılıyorsunuz...');
        try {
          await fb.signInWithRedirect(fb.auth, gProv);
        } catch (rdErr) {
          safeStorageRemove(localStorage, 'watchlivo_auth_pending_redirect');
          safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_pw');
          showErr('Google yönlendirmesi başlatılamadı. Lütfen tekrar deneyin.');
        }
        return;
      }
      const popStartedAt = Date.now();
      let cred = null;
      try {
        // Call signInWithPopup immediately without prior await so mobile Safari/Chrome preserves user activation
        const popPromise = fb.signInWithPopup(fb.auth, gProv);
        armMobileTabReturnRelease();
        toast('Google ile giriş penceresi açılıyor...', 2600);
        cred = await popPromise;
      } catch (popErr) {
        const errCode = String(popErr?.code || popErr?.message || '');
        console.warn('Popup login failed:', errCode, popErr);
        const fastClose = /popup-closed-by-user/i.test(errCode) && (Date.now() - popStartedAt < 650);
        const isMob = isMobileUa();
        if (!hadPreloadedFb && (/popup-blocked|cancelled-popup-request/i.test(errCode) || fastClose)) {
          if (btnEl) {
            const lblSpan = btnEl.querySelector('span:nth-child(2)');
            if (lblSpan) lblSpan.textContent = 'Google Penceresini Aç (Hazır)';
          }
          showErr('Google giriş servisi hazırlandı — giriş penceresini açmak için butona tekrar dokunun.');
          return;
        }
        if (isIosStandalonePwa() && (/popup-blocked|operation-not-supported|popup-closed-by-user/i.test(errCode))) {
          showErr('iPhone Ana Ekran kısayolunda Google açılır penceresi iOS tarafından kısıtlanır. Watchlivo\'yu doğrudan Safari\'de açıp Google ile giriş yapın veya aşağıdan e-posta ile giriş yapın.');
          return;
        }
        if (fb.signInWithRedirect && /operation-not-supported/i.test(errCode)) {
          safeStorageSet(localStorage, 'watchlivo_auth_pending_redirect', Date.now().toString());
          safeStorageSet(sessionStorage, 'watchlivo_auth_pending_pw', cleanPw);
          toast('Google giriş sayfasına aktarılıyorsunuz...');
          try {
            await fb.signInWithRedirect(fb.auth, gProv);
          } catch (_) {
            safeStorageRemove(localStorage, 'watchlivo_auth_pending_redirect');
            safeStorageRemove(sessionStorage, 'watchlivo_auth_pending_pw');
            showErr('Google yönlendirmesi başlatılamadı. Lütfen tekrar deneyin.');
          }
          return;
        }
        if (/popup-blocked/i.test(errCode) || (isMob && fastClose)) {
          showErr(isMob
            ? 'Telefon tarayıcınız Google açılır penceresini engelledi. Açılır pencereye (pop-up) izin verip tekrar dokunun veya e-posta ile giriş yapın.'
            : 'Tarayıcınız Google açılır penceresini engelledi. Açılır pencerelere izin verip tekrar deneyin.');
          return;
        }
        if (/unauthorized-domain/i.test(errCode)) {
          showErr('Bu alan adı Google girişi için yetkilendirilmemiş. Lütfen watchlivo.online üzerinden giriş yapın.');
          return;
        }
        if (/network-request-failed/i.test(errCode)) {
          showErr('Google sunucularına bağlanılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.');
          return;
        }
        showErr('Google giriş penceresi kapatıldı veya tamamlanmadı. Lütfen tekrar deneyin.');
        return;
      }
      if (cred?.user) {
        try {
          idToken = await cred.user.getIdToken(true);
          fbEmail = (cred.user.email || '').trim().toLowerCase();
          fbName = cred.user.displayName || '';
        } catch (tokErr) {
          showErr('Google oturum bileti alınamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.');
          return;
        }
      }
      if (!idToken) {
        showErr('Google girişi doğrulanamadı.');
        return;
      }
      const baseName = fbName || ((current && current.name && !/^Misafir/i.test(current.name)) ? current.name : fallbackName);
      const res = await api('/api/auth/oauth', {
        method: 'POST',
        body: { provider, idToken, email: fbEmail, name: baseName, color, password: cleanPw },
      });
      if (res?.ok && res.user) {
        const prof = saveProfile({ ...res.user, authToken: res.authToken, isGuest: false, verified: true });
        finish(prof, `✓ ${prof.name} (@${prof.handle}) olarak Google ile giriş yapıldı`);
      } else {
        showErr(res?.error || 'Google ile giriş başarısız oldu.');
      }
    } catch (e) {
      showErr(humanApiError(e, 'Google ile giriş başarısız oldu.', 'Google ile giriş şu an kenar sunucuda kullanılamıyor.'));
    } finally {
      settled = true;
      clearSocialUnlockWatchers();
      if (socialAttemptSeq === myAttempt) socialLoginBusy = false;
    }
  };

  const renderColorPicker = () => {
    const row = h('div', { class: 'avatar-choices' }, AVATAR_COLORS.map((c) => {
      const b = h('button', {
        type: 'button',
        class: `avatar-choice ${c === color ? 'on' : ''}`,
        style: { background: c },
        'aria-label': c,
        onclick: () => {
          color = c;
          row.querySelectorAll('.avatar-choice').forEach((x) => x.classList.toggle('on', x === b));
        },
      });
      return b;
    }));
    return row;
  };

  const doGuestLogin = (customName = '') => {
    const prof = saveGuestProfile({ name: customName, color });
    finish(prof, `🎬 ${prof.name} olarak misafir girişi yapıldı — İyi seyirler!`);
  };

  function renderSocialButtons({ hideGuestBtn = false, getFormCreds = null } = {}) {
    return h('div', { class: 'wl-social-stack' },
      h('div', { class: 'wl-auth-divider' }, h('span', {}, hideGuestBtn ? 'veya Google ile Hızlı Giriş' : 'veya Diğer Giriş Seçenekleri')),
      h('div', { class: 'wl-social-row' },
        h('button', {
          type: 'button',
          id: 'wl-google-signin-btn',
          class: 'wl-social-btn wl-social-google',
          onpointerdown: () => preloadFirebaseAuth(),
          onclick: (ev) => {
            const creds = typeof getFormCreds === 'function' ? (getFormCreds() || {}) : {};
            doSocialLogin('google', 'GmailÜyesi', { ...creds, btnEl: ev.currentTarget });
          },
        },
        h('span', { html: BRAND_SVGS.google || '', style: { display: 'inline-flex', alignItems: 'center' } }),
        h('span', {}, 'Google ile Giriş Yap'),
        lastProvider === 'google' ? h('span', { class: 'wl-last-used-badge', style: { marginLeft: '6px' } }, 'Son') : null),
        !hideGuestBtn ? h('button', {
          type: 'button',
          id: 'wl-instant-guest-btn',
          class: 'wl-social-btn wl-social-guest',
          style: {
            background: 'rgba(148, 163, 184, 0.12)',
            border: '1px solid rgba(148, 163, 184, 0.32)',
            color: '#cbd5e1',
            fontWeight: '600',
          },
          onclick: () => { activeTab = 'guest'; draw(); },
        },
        h('span', {}, '👤 Misafir Sekmesine Geç'),
        lastProvider === 'guest' ? ' ' : null,
        lastProvider === 'guest' ? h('span', { class: 'wl-last-used-badge', style: { marginLeft: '6px' } }, 'Son') : null) : null),
      h('div', { class: 'wl-security-footer' }, '🔒 256-bit SSL · Resmi Google Hesabınız ile Tek Tıkla Güvenli Giriş'));
  };

  const getModalTitle = () => (activeTab === 'account' ? 'Profilim' : "Watchlivo'ya Giriş Yap");

  const draw = () => {
    if (modalRef?.card) {
      const h3 = modalRef.card.querySelector('h3');
      if (h3) h3.textContent = getModalTitle();
    }
    root.replaceChildren();
    const topNavTabs = isLoggedMember
      ? [
          ['account', '👤 Profilim & Gizlilik'],
          ['login', '🔄 Başka Hesap'],
        ]
      : [
          ['login', '🔑 Giriş Yap'],
          ['register', '✨ Kayıt Ol'],
          ['guest', '👤 Misafir Girişi'],
          ['account', '🪪 Profil Kartım'],
        ];
    if (!topNavTabs.some(([id]) => id === activeTab)) {
      activeTab = isLoggedMember ? 'account' : 'login';
    }
    const tabsBar = h('div', { class: 'wl-auth-tabs', style: { gridTemplateColumns: `repeat(${topNavTabs.length}, minmax(0, 1fr))` } },
      topNavTabs.map(([id, lbl]) =>
        h('button', {
          type: 'button',
          class: `wl-auth-tab ${activeTab === id ? 'on' : ''}`,
          onclick: () => { activeTab = id; draw(); },
        }, lbl)));
    root.append(tabsBar);

    if (activeTab === 'account') {
      const profObj = current || state.self || loadProfile() || { name: 'Misafir İzleyici', handle: 'misafir', color: AVATAR_COLORS[0], isGuest: true };
      const nameInp = h('input', { class: 'input', id: 'wl-profile-name-input', maxlength: '24', placeholder: 'İsim / Görünen Adın', value: profObj.name || '' });
      const handleInp = h('input', { class: 'input', id: 'wl-profile-handle-input', maxlength: '25', placeholder: '@kullaniciadi', value: profObj.handle ? `@${String(profObj.handle).replace(/^@+/, '')}` : '' });
      const bioInp = h('textarea', {
        class: 'input',
        id: 'wl-profile-bio-input',
        maxlength: '160',
        rows: '2',
        placeholder: 'Biyografin (Örn: Bilim kurgu, gece sineması ve anime tutkunu 🍿🎬)',
        style: { resize: 'vertical', minHeight: '54px', fontFamily: 'inherit', lineHeight: '1.4' },
      }, profObj.bio || '');
      let selectedStatusEmoji = profObj.statusEmoji || '🍿';
      const statusInp = h('input', {
        class: 'input',
        id: 'wl-profile-status-input',
        maxlength: '60',
        placeholder: 'Anlık durum paylaş (Örn: Bu gece korku maratonu var!)',
        value: profObj.statusText || '',
      });
      const avatarInp = h('input', { class: 'input', id: 'wl-profile-avatar-input', placeholder: 'Fotoğraf URL veya GIF bağlantısı (isteğe bağlı)', value: (profObj.avatarUrl || profObj.avatar || '').startsWith('data:image/') ? '' : (profObj.avatarUrl || profObj.avatar || '') });
      let selectedAvatarUrl = profObj.avatarUrl || profObj.avatar || '';
      let hideWatchingState = asBool(profObj.hideWatching ?? state.social?.privacy?.hideWatching);
      let hideFriendsState = asBool(profObj.hideFriends ?? state.social?.privacy?.hideFriends);
      let hideLocState = asBool(profObj.hideLocation ?? state.social?.privacy?.hideLocation);
      let allowInvitesState = ['everyone', 'friends', 'nobody'].includes(state.social?.privacy?.allowInvites) ? state.social.privacy.allowInvites : 'friends';
      const userMins = Math.max(0, Number(profObj.watchMinutes || 0));
      const userMedal = profObj.medal || (userMins >= 300 ? '🥇 Altın İzleyici' : userMins >= 120 ? '🥈 Gümüş İzleyici' : userMins >= 30 ? '🥉 Bronz İzleyici' : '⚡ Yeni İzleyici');
      const errBox = h('div', { class: 'wl-auth-err' });

      // Live active media ("Şu An İzliyor")
      const activeRoomMedia = state.mesh?.media?.title ? state.mesh.media : null;
      const lastHistMedia = (getWatchHistory() || [])[0] || null;
      const watchingMedia = activeRoomMedia || lastHistMedia;
      const watchingTitle = watchingMedia?.title || 'Lobide içerik keşfediyor';
      const watchingSub = activeRoomMedia
        ? `🟢 Şu an odada canlı izliyor · ${state.mesh?.name || activeRoomMedia.title}`
        : (lastHistMedia ? '🕘 Son izlenen yapım' : '🍿 Watchlivo Sinema & Dizi');

      // Live Avatar DOM container for instant preview update
      const liveAvatarWrap = h('div', { style: { position: 'relative', cursor: 'pointer', flexShrink: '0' }, title: 'Profil fotoğrafını değiştirmek için tıkla' });
      const liveNameEl = h('strong', { id: 'wl-card-name' }, profObj.name || 'İzleyici');
      const liveHandleEl = h('div', { class: 'wl-user-handle', id: 'wl-card-handle' }, `@${String(profObj.handle || 'uye').replace(/^@+/, '')} · ⏱️ ${userMins} dk birlikte izleme`);
      const liveStatusPill = h('div', {
        id: 'wl-card-status-pill',
        style: {
          display: 'inline-flex', alignItems: 'center', gap: '5px', marginTop: '4px',
          padding: '3px 9px', borderRadius: '99px', fontSize: '.75rem', fontWeight: '600',
          background: 'rgba(39, 220, 200, 0.14)', border: '1px solid rgba(39, 220, 200, 0.35)', color: '#5eead4',
        },
      });
      const liveBioBox = h('div', {
        id: 'wl-card-bio-box',
        style: {
          fontSize: '.8rem', color: 'rgba(255,255,255,0.86)', lineHeight: '1.45',
          background: 'rgba(255,255,255,0.035)', border: '1px solid rgba(255,255,255,0.07)',
          borderRadius: '10px', padding: '8px 10px', marginTop: '6px',
        },
      });
      const liveWatchingBox = h('div', { id: 'wl-profile-watching-box', style: { marginTop: '6px' } });
      const liveFriendsBox = h('div', { id: 'wl-profile-friends-box', style: { marginTop: '6px' } });

      const refreshLiveCardHeader = () => {
        liveAvatarWrap.replaceChildren(
          avatar({ ...profObj, name: nameInp.value.trim() || profObj.name, color, avatarUrl: selectedAvatarUrl }, 64, { online: true }),
          h('span', {
            style: {
              position: 'absolute', right: '-2px', bottom: '-2px', width: '22px', height: '22px',
              borderRadius: '50%', background: '#6366f1', color: '#fff', fontSize: '11px',
              display: 'flex', alignItems: 'center', justifyContent: 'center', border: '2px solid #0b0e17',
            },
          }, '📷')
        );
        liveNameEl.textContent = nameInp.value.trim() || profObj.name || 'İzleyici';
        const cleanH = handleInp.value.trim().replace(/^@+/, '') || profObj.handle || 'uye';
        liveHandleEl.textContent = `@${cleanH} · ⏱️ ${userMins} dk birlikte izleme`;
        const stTxt = statusInp.value.trim() || 'Birlikte film & dizi izlemeye hazır';
        liveStatusPill.textContent = `${selectedStatusEmoji} ${stTxt}`;
        const bioTxt = bioInp.value.trim();
        liveBioBox.textContent = bioTxt || 'Henüz biyografi eklenmedi. Aşağıdan biyografini yazabilirsin ✨';
        liveBioBox.style.opacity = bioTxt ? '1' : '0.6';
      };

      const refreshLiveCard = () => {
        refreshLiveCardHeader();

        // Refresh "Şu An İzliyor" box
        liveWatchingBox.replaceChildren();
        if (hideWatchingState) {
          liveWatchingBox.append(
            h('div', {
              style: {
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
                padding: '8px 11px', borderRadius: '11px', background: 'rgba(255,255,255,0.03)',
                border: '1px dashed rgba(255,255,255,0.14)', fontSize: '.78rem', color: 'rgba(255,255,255,0.6)',
              },
            },
            h('span', {}, '👁️‍🗨️ Şu An İzliyor: Gizlendi (Diğer kullanıcılara görünmez)'),
            h('span', { style: { fontSize: '.7rem', color: '#fbbf24' } }, '🔒 Gizli'))
          );
        } else {
          liveWatchingBox.append(
            h('div', {
              style: {
                display: 'flex', alignItems: 'center', gap: '10px', padding: '9px 11px',
                borderRadius: '12px', background: 'linear-gradient(135deg, rgba(39,220,200,0.1), rgba(99,102,241,0.1))',
                border: '1px solid rgba(39,220,200,0.3)',
              },
            },
            h('div', {
              style: {
                width: '36px', height: '36px', borderRadius: '9px', background: 'rgba(39,220,200,0.18)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.1rem', flexShrink: '0',
              },
            }, '🎬'),
            h('div', { style: { flex: '1', minWidth: '0' } },
              h('div', { style: { fontSize: '.68rem', fontWeight: '800', color: '#27dcc8', textTransform: 'uppercase', letterSpacing: '.04em' } }, watchingSub),
              h('div', { id: 'wl-watching-media-title', style: { fontSize: '.84rem', fontWeight: '700', color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, watchingTitle)))
          );
        }

        // Refresh "Arkadaşlarım" box — Full 4-tab Friends Hub embedded right inside Profile
        let profFrTab = liveFriendsBox.dataset.activeTab || 'friends';
        let profSearchQ = liveFriendsBox.dataset.searchQ || '';
        let profSearchRes = Array.isArray(liveFriendsBox._searchRes) ? liveFriendsBox._searchRes : [];
        let profSearching = false;
        let profSearchTimer = null;
        let profSearchSeq = 0;

        const renderProfFriendsHub = () => {
          liveFriendsBox.dataset.activeTab = profFrTab;
          liveFriendsBox.dataset.searchQ = profSearchQ;
          liveFriendsBox._searchRes = profSearchRes;
          liveFriendsBox.replaceChildren();
          const myFriends = getFriends() || [];
          const soc = state.social || {};
          const socialFriends = Array.isArray(soc.friends) && soc.friends.length ? soc.friends : myFriends;
          const inReqs = Array.isArray(soc.requests) ? soc.requests : [];
          const outReqs = Array.isArray(soc.outgoingRequests) ? soc.outgoingRequests : [];
          const reqCount = Number(soc.requestCount || inReqs.length || 0);
          const priv = soc.privacy || {};
          const histCount = (getWatchHistory() || []).length;

          liveFriendsBox.append(
            h('div', {
              style: {
                display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: '7px', marginBottom: '7px',
              },
            },
            h('button', {
              type: 'button',
              class: 'btn sm primary',
              id: 'wl-profile-open-history-btn',
              style: { justifyContent: 'center', padding: '8px 10px', fontSize: '.76rem' },
              onclick: () => {
                modalRef?.close?.();
                window.vortexOpenWatchHistory?.('all');
              },
            }, `🕒 İzleme Geçmişim (${histCount})`),
            h('button', {
              type: 'button',
              class: 'btn sm',
              id: 'wl-profile-open-friends-btn',
              style: { justifyContent: 'center', padding: '8px 10px', fontSize: '.76rem', background: 'rgba(99,102,241,0.16)', border: '1px solid rgba(99,102,241,0.38)', color: '#e0e7ff' },
              onclick: () => {
                modalRef?.close?.();
                window.vortexOpenFriendsModal?.(null, reqCount > 0 ? 'requests' : 'friends');
              },
            }, reqCount > 0 ? `👥 Arkadaşlar (${socialFriends.length}) · 🔔 ${reqCount}` : `👥 Arkadaşlarım (${socialFriends.length})`),
            h('button', {
              type: 'button',
              class: 'btn sm',
              id: 'wl-profile-open-dm-btn',
              style: { justifyContent: 'center', padding: '8px 10px', fontSize: '.76rem', background: 'rgba(39,220,200,0.12)', border: '1px solid rgba(39,220,200,0.32)', color: '#5eead4' },
              onclick: () => {
                modalRef?.close?.();
                openDmModal();
              },
            }, `💬 Mesajlarım${soc.totalUnread ? ` (${soc.totalUnread})` : ''}`))
          );

          const tabDefs = [
            ['friends', `👥 Arkadaşlar (${socialFriends.length})`],
            ['requests', `🔔 İstekler (${reqCount + outReqs.length})`],
            ['search', '➕ Ara & Ekle'],
            ['privacy', '🔒 Gizlilik'],
          ];
          const tabRow = h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '7px' } },
            ...tabDefs.map(([k, lbl]) => h('button', {
              type: 'button',
              class: `btn sm ${profFrTab === k ? 'primary' : 'ghost'}`,
              style: { flex: '1 1 auto', fontSize: '.72rem', padding: '5px 8px', justifyContent: 'center' },
              onclick: () => { profFrTab = k; renderProfFriendsHub(); },
            }, lbl)));

          let tabBody;
          if (profFrTab === 'friends') {
            tabBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              hideFriendsState ? h('div', { style: { fontSize: '.73rem', color: '#fbbf24' } }, '🔒 Arkadaş listeni diğer kullanıcılara gizledin (senin listende görünmeye devam eder).') : null,
              socialFriends.length
                ? socialFriends.slice(0, 12).map((fr) => {
                    const frUid = fr.uid || fr.id || '';
                    return h('div', {
                      style: {
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
                        padding: '6px 9px', borderRadius: '10px', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)',
                      },
                    },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', flex: '1' } },
                      avatar(fr, 28, { online: Boolean(fr.online) }),
                      h('div', { style: { minWidth: '0', flex: '1' } },
                        h('div', { style: { fontSize: '.78rem', fontWeight: '700', color: '#f8fafc', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, fr.name || 'İzleyici'),
                        h('div', { style: { fontSize: '.7rem', color: fr.online ? '#5eead4' : 'rgba(255,255,255,0.52)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${fr.handle || ''} · ${fr.status || (fr.online ? 'Çevrimiçi' : 'Çevrimdışı')}`))),
                    h('div', { style: { display: 'flex', gap: '4px', flexShrink: '0' } },
                      h('button', {
                        type: 'button', class: 'btn sm', style: { padding: '4px 8px', fontSize: '.71rem' },
                        onclick: () => { modalRef?.close?.(); openDmModal(frUid); },
                      }, '💬'),
                      frUid ? h('button', {
                        type: 'button', class: 'btn sm ghost', style: { padding: '4px 7px', fontSize: '.71rem', color: '#f87171' }, title: 'Arkadaşlıktan çıkar',
                        onclick: async (ev) => {
                          const b = ev.currentTarget; b.disabled = true;
                          const r = await updateFriendAction('remove', { targetUid: frUid });
                          if (!r?.ok) { b.disabled = false; toast(r?.error || 'Çıkarılamadı'); return; }
                          toast(`${fr.name} çıkarıldı`);
                          renderProfFriendsHub();
                        },
                      }, '✕') : null));
                  })
                : h('div', { style: { fontSize: '.75rem', color: 'rgba(255,255,255,0.55)', padding: '6px 2px' } }, 'Henüz onaylı arkadaşın yok. "➕ Ara & Ekle" sekmesinden @kullaniciadi ile ekle.'));
          } else if (profFrTab === 'requests') {
            tabBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              h('div', { style: { fontSize: '.72rem', fontWeight: '800', color: '#a5b4fc' } }, `📥 GELEN İSTEKLER (${inReqs.length})`),
              inReqs.length ? inReqs.map((req) => h('div', {
                style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '6px 9px', borderRadius: '10px', background: 'rgba(99,102,241,0.08)', border: '1px solid rgba(99,102,241,0.25)' },
              },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', minWidth: '0' } },
                avatar({ name: req.fromName, color: req.color, avatarUrl: req.avatarUrl }, 26),
                h('div', {},
                  h('div', { style: { fontSize: '.76rem', fontWeight: '700' } }, req.fromName || 'İzleyici'),
                  h('div', { style: { fontSize: '.69rem', color: 'rgba(255,255,255,0.55)' } }, req.fromHandle || ''))),
              h('div', { style: { display: 'flex', gap: '4px' } },
                h('button', {
                  type: 'button', class: 'btn sm primary', style: { padding: '4px 8px', fontSize: '.71rem' },
                  onclick: async () => {
                    const r = await updateFriendAction('accept', { requestId: req.id, targetUid: req.fromUid });
                    if (!r?.ok) { toast(r?.error || 'Kabul edilemedi.'); return; }
                    toast(`🎉 ${req.fromName} ile artık arkadaşsınız!`);
                    renderProfFriendsHub();
                  },
                }, '✓ Kabul Et'),
                h('button', {
                  type: 'button', class: 'btn sm ghost', style: { padding: '4px 7px', fontSize: '.71rem' },
                  onclick: async () => {
                    const r = await updateFriendAction('decline', { requestId: req.id, targetUid: req.fromUid });
                    if (!r?.ok) { toast(r?.error || 'Reddedilemedi.'); return; }
                    toast('İstek reddedildi');
                    renderProfFriendsHub();
                  },
                }, '✕')))) : h('div', { style: { fontSize: '.74rem', color: 'rgba(255,255,255,0.5)' } }, 'Gelen istek yok.'),
              h('div', { style: { fontSize: '.72rem', fontWeight: '800', color: 'rgba(255,255,255,0.75)', marginTop: '4px' } }, `📤 GÖNDERİLENLER (${outReqs.length})`),
              outReqs.length ? outReqs.map((req) => h('div', {
                style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '6px 9px', borderRadius: '10px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' },
              },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', minWidth: '0' } },
                avatar({ name: req.toName, color: req.color, avatarUrl: req.avatarUrl }, 26),
                h('div', {},
                  h('div', { style: { fontSize: '.76rem', fontWeight: '700' } }, req.toName || 'İzleyici'),
                  h('div', { style: { fontSize: '.69rem', color: 'rgba(255,255,255,0.5)' } }, `${req.toHandle || ''} · Onay bekleniyor`))),
              h('button', {
                type: 'button', class: 'btn sm ghost', style: { padding: '4px 8px', fontSize: '.71rem' },
                onclick: async () => {
                  const r = await updateFriendAction('cancel', { requestId: req.id, targetUid: req.toUid });
                  if (!r?.ok) { toast(r?.error || 'İptal edilemedi.'); return; }
                  toast('Gönderilen istek iptal edildi');
                  renderProfFriendsHub();
                },
              }, 'İptal Et'))) : h('div', { style: { fontSize: '.74rem', color: 'rgba(255,255,255,0.5)' } }, 'Gönderilen bekleyen istek yok.'));
          } else if (profFrTab === 'search') {
            const addFrInp = h('input', {
              class: 'input',
              id: 'wl-prof-friend-input',
              value: profSearchQ,
              placeholder: '@kullaniciadi, isim veya e-posta...',
              style: { flex: '1', padding: '6px 9px', fontSize: '.76rem' },
            });
            const addFrBtn = h('button', {
              type: 'button',
              class: 'btn sm primary',
              id: 'wl-prof-friend-send-btn',
              style: { padding: '6px 11px', fontSize: '.74rem' },
            }, '+ İstek Gönder');
            const profResSlot = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } });

            const paintProfResults = () => {
              if (profSearching) {
                profResSlot.replaceChildren(h('div', { style: { fontSize: '.74rem', color: 'rgba(255,255,255,0.6)' } }, '🔎 Aranıyor...'));
                return;
              }
              if (profSearchRes.length) {
                profResSlot.replaceChildren(...profSearchRes.map((uCard) => {
                  const st = uCard.friendshipState || 'NONE';
                  return h('div', {
                    style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '6px 9px', borderRadius: '10px', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)' },
                  },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', minWidth: '0', flex: '1' } },
                    avatar(uCard, 28, { online: uCard.online }),
                    h('div', { style: { minWidth: '0' } },
                      h('div', { style: { fontSize: '.76rem', fontWeight: '700' } }, uCard.name),
                      h('div', { style: { fontSize: '.69rem', color: 'rgba(255,255,255,0.55)' } }, `${uCard.handle || ''} · ${uCard.status || ''}`))),
                  st === 'FRIENDS' ? h('span', { style: { fontSize: '.71rem', color: '#6ee7b7', fontWeight: '700' } }, '✓ Arkadaş')
                    : st === 'OUTGOING_PENDING' ? h('button', { type: 'button', class: 'btn sm ghost', style: { padding: '4px 8px', fontSize: '.71rem' }, onclick: async (ev) => { const b = ev.currentTarget; b.disabled = true; const r = await updateFriendAction('cancel', { targetUid: uCard.uid }); if (!r?.ok) { b.disabled = false; toast(r?.error || 'İptal edilemedi'); return; } profSearchRes = await searchUsersServer(profSearchQ); paintProfResults(); } }, '⏳ İptal Et')
                    : st === 'INCOMING_PENDING' ? h('button', { type: 'button', class: 'btn sm primary', style: { padding: '4px 8px', fontSize: '.71rem' }, onclick: async (ev) => { const b = ev.currentTarget; b.disabled = true; const r = await updateFriendAction('accept', { targetUid: uCard.uid }); if (!r?.ok) { b.disabled = false; toast(r?.error || 'Onaylanamadı'); return; } toast(`🎉 ${uCard.name} ile artık arkadaşsınız!`); profSearchRes = await searchUsersServer(profSearchQ); paintProfResults(); } }, '✓ Onayla')
                    : h('button', { type: 'button', class: 'btn sm primary', style: { padding: '4px 9px', fontSize: '.71rem' }, onclick: (ev) => fireProfReq(uCard.handle || uCard.name, { targetUid: uCard.uid, targetHandle: uCard.handle || '' }, ev.currentTarget) }, '+ Arkadaş Ekle'));
                }));
              } else if (profSearchQ.length >= 2) {
                profResSlot.replaceChildren(h('div', { style: { fontSize: '.74rem', color: 'rgba(255,255,255,0.55)' } }, profSearchRes?._error || `"${profSearchQ}" için kullanıcı bulunamadı.`));
              } else {
                profResSlot.replaceChildren();
              }
            };

            const fireProfReq = async (ident, extra = {}, btnEl = null) => {
              const v = String(ident || addFrInp.value || '').trim();
              if (!v) { toast('Lütfen @kullaniciadi veya isim girin.'); addFrInp.focus(); return; }
              const targetBtn = btnEl || addFrBtn;
              const prevLbl = targetBtn.textContent;
              targetBtn.disabled = true;
              targetBtn.textContent = '⏳...';
              try {
                const r = await sendFriendRequest(v, extra);
                if (r?.ok) {
                  if (r.alreadyFriend) toast('Bu kullanıcı zaten arkadaş listende ✓');
                  else if (r.status === 'FRIENDS' || r.mutualAccepted) toast(`🎉 ${r.friend?.name || v} ile artık karşılıklı arkadaşsınız!`);
                  else toast(`📩 ${r.target?.name || v} kişisine arkadaşlık isteği gönderildi!`);
                  await syncSocialState(true).catch(() => {});
                  if (profSearchQ.length >= 2) {
                    profSearchRes = await searchUsersServer(profSearchQ);
                    paintProfResults();
                  } else {
                    profFrTab = 'requests';
                    renderProfFriendsHub();
                  }
                } else {
                  toast(r?.error || 'Kullanıcı bulunamadı. Tam @kullaniciadi yazın.');
                }
              } finally {
                targetBtn.disabled = false;
                targetBtn.textContent = prevLbl;
              }
            };

            addFrBtn.onclick = () => fireProfReq(addFrInp.value, {}, addFrBtn);
            addFrInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fireProfReq(addFrInp.value, {}, addFrBtn); } });
            addFrInp.addEventListener('input', () => {
              profSearchQ = addFrInp.value.trim();
              liveFriendsBox.dataset.searchQ = profSearchQ;
              clearTimeout(profSearchTimer);
              const mySeq = ++profSearchSeq;
              if (profSearchQ.length < 2) {
                profSearching = false;
                profSearchRes = [];
                paintProfResults();
                return;
              }
              profSearching = true;
              paintProfResults();
              profSearchTimer = setTimeout(async () => {
                const res = await searchUsersServer(profSearchQ);
                if (mySeq !== profSearchSeq) return;
                profSearchRes = res;
                liveFriendsBox._searchRes = res;
                profSearching = false;
                paintProfResults();
              }, 240);
            });
            paintProfResults();
            tabBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
              h('div', { style: { display: 'flex', gap: '6px' } }, addFrInp, addFrBtn),
              profResSlot);
          } else {
            const allowInv = ['everyone', 'friends', 'nobody'].includes(priv.allowInvites) ? priv.allowInvites : 'friends';
            const vis = ['everyone', 'friends', 'nobody'].includes(priv.presenceVisibility) ? priv.presenceVisibility : 'friends';
            tabBody = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px', fontSize: '.75rem' } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' } },
                h('span', {}, '🟢 Çevrimiçi Görünürlük'),
                h('div', { style: { display: 'flex', gap: '4px' } },
                  ...[['everyone', 'Herkes'], ['friends', 'Arkadaşlar'], ['nobody', 'Gizli']].map(([k, lbl]) => h('button', {
                    type: 'button', class: `btn sm ${vis === k ? 'primary' : 'ghost'}`, style: { padding: '4px 8px', fontSize: '.7rem' },
                    onclick: async () => { await updateFriendAction('privacy', { presenceVisibility: k }); renderProfFriendsHub(); },
                  }, lbl)))),
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' } },
                h('span', {}, '📩 Oda Daveti İzni'),
                h('div', { style: { display: 'flex', gap: '4px' } },
                  ...[['everyone', 'Herkes'], ['friends', 'Arkadaşlar'], ['nobody', 'Kimse']].map(([k, lbl]) => h('button', {
                    type: 'button', class: `btn sm ${allowInv === k ? 'primary' : 'ghost'}`, style: { padding: '4px 8px', fontSize: '.7rem' },
                    onclick: async () => { await updateFriendAction('privacy', { allowInvites: k }); renderProfFriendsHub(); },
                  }, lbl)))));
          }

          liveFriendsBox.append(
            h('div', {
              style: {
                padding: '10px 11px', borderRadius: '12px', background: 'rgba(255,255,255,0.035)',
                border: '1px solid rgba(255,255,255,0.09)', display: 'flex', flexDirection: 'column', gap: '6px',
              },
            }, tabRow, tabBody)
          );
        };
        renderProfFriendsHub();
        syncSocialState(true).then(() => {
          if (liveFriendsBox.isConnected && profFrTab !== 'search') renderProfFriendsHub();
        }).catch(() => {});
      };

      const syncAvatarEverywhere = (rawAvatarDataUrl) => {
        const newAvatarDataUrl = rawAvatarDataUrl ? sanitizeAvatarUrl(rawAvatarDataUrl) : '';
        if (rawAvatarDataUrl && !newAvatarDataUrl) {
          toast('⚠️ Geçersiz veya desteklenmeyen görsel biçimi engellendi.');
          return;
        }
        selectedAvatarUrl = newAvatarDataUrl;
        avatarInp.value = newAvatarDataUrl.startsWith('data:image/') ? '' : newAvatarDataUrl;
        refreshLiveCard();
        const curName = nameInp.value.trim() || profObj.name || 'İzleyici';
        const curHandle = handleInp.value.trim().replace(/^@+/, '') || profObj.handle || 'uye';
        const curBio = bioInp.value.trim();
        const curStatus = statusInp.value.trim();
        const autoPayload = {
          name: curName,
          handle: curHandle,
          color,
          avatar: newAvatarDataUrl,
          avatarUrl: newAvatarDataUrl,
          bio: curBio,
          statusText: curStatus,
          statusEmoji: selectedStatusEmoji || '🍿',
          hideWatching: hideWatchingState,
          hideFriends: hideFriendsState,
          hideLocation: hideLocState,
        };
        const saved = isLoggedMember
          ? saveProfile({ ...profObj, ...autoPayload, isGuest: false })
          : saveGuestProfile({ ...profObj, ...autoPayload });
        Object.assign(profObj, saved);
        current = saved;
        // Immediately refresh top navbar avatar & any room participant avatar in DOM
        const navBtn = document.getElementById('nav-account-btn');
        if (navBtn) {
          const oldAv = navBtn.querySelector('.avatar');
          if (oldAv) oldAv.replaceWith(avatar(saved, 30));
        }
        if (state.mesh && Array.isArray(state.mesh.participants)) {
          state.mesh.participants.forEach((pt) => {
            if (pt.id === state.clientId || pt.name === saved.name) {
              pt.avatar = newAvatarDataUrl;
              pt.avatarUrl = newAvatarDataUrl;
            }
          });
        }
        if (isLoggedMember && saved.authToken) {
          api('/api/auth/profile', {
            method: 'POST',
            body: { ...autoPayload, authToken: saved.authToken },
          }).then((res) => {
            if (res?.ok === false) {
              toast(res.error || '⚠️ Profil fotoğrafı sunucuya kaydedilemedi.');
              return;
            }
            if (res?.authToken) {
              saveProfile({ ...saved, authToken: res.authToken, isGuest: false });
            }
          }).catch((err) => {
            toast(isEdgeUnavailable(err)
              ? '⚠️ Sunucu yanıt vermiyor; avatar bu cihaza kaydedildi.'
              : humanApiError(err, '⚠️ Profil fotoğrafı sunucuya kaydedilemedi.'));
          });
        }
        onDone?.(saved);
      };

      // Native file input for device gallery photo upload
      const fileInp = h('input', {
        type: 'file',
        id: 'wl-avatar-file-input',
        accept: 'image/png,image/jpeg,image/webp,image/gif',
        style: { position: 'absolute', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' },
        onchange: (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          if (/svg/i.test(String(file.type || '')) || /\.svg$/i.test(String(file.name || ''))) {
            toast('⚠️ SVG dosyaları güvenlik nedeniyle profil fotoğrafı olarak kullanılamaz.');
            e.target.value = '';
            return;
          }
          const reader = new FileReader();
          reader.onload = (ev) => {
            const rawDataUrl = String(ev.target?.result || '');
            if (!rawDataUrl || /^data:image\/svg/i.test(rawDataUrl)) {
              toast('⚠️ Geçersiz profil fotoğrafı biçimi.');
              return;
            }
            const img = new Image();
            img.onload = () => {
              try {
                const canvas = document.createElement('canvas');
                const sz = 180;
                canvas.width = sz;
                canvas.height = sz;
                const cctx = canvas.getContext('2d');
                const minSide = Math.max(1, Math.min(img.width || sz, img.height || sz));
                const sx = Math.max(0, ((img.width || sz) - minSide) / 2);
                const sy = Math.max(0, ((img.height || sz) - minSide) / 2);
                cctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, sz, sz);
                let outUrl = canvas.toDataURL('image/jpeg', 0.85);
                if (outUrl.length > 45000) outUrl = canvas.toDataURL('image/jpeg', 0.65);
                syncAvatarEverywhere(outUrl && outUrl.length > 64 && outUrl.length <= 45000 ? outUrl : sanitizeAvatarUrl(rawDataUrl));
                toast('📷 Profil fotoğrafın galeriden yüklendi ve kaydedildi!');
              } catch (_) {
                const safeFallback = rawDataUrl.length <= 45000 ? sanitizeAvatarUrl(rawDataUrl) : '';
                if (safeFallback) {
                  syncAvatarEverywhere(safeFallback);
                  toast('📷 Profil fotoğrafın güncellendi!');
                }
              }
            };
            img.onerror = () => {
              toast('⚠️ Seçilen görsel dosyası okunamadı.');
            };
            img.src = rawDataUrl;
          };
          reader.readAsDataURL(file);
          e.target.value = '';
        },
      });
      liveAvatarWrap.onclick = () => fileInp.click();

      nameInp.addEventListener('input', refreshLiveCardHeader);
      handleInp.addEventListener('input', refreshLiveCardHeader);
      bioInp.addEventListener('input', refreshLiveCardHeader);
      statusInp.addEventListener('input', refreshLiveCardHeader);
      avatarInp.addEventListener('input', () => {
        const rawVal = avatarInp.value.trim();
        if (!rawVal) {
          selectedAvatarUrl = '';
          refreshLiveCard();
          return;
        }
        const cleanVal = sanitizeAvatarUrl(rawVal);
        if (cleanVal) {
          selectedAvatarUrl = cleanVal;
          refreshLiveCard();
        }
      });

      const STATUS_PRESETS = [
        ['🍿', 'Film arıyor'],
        ['🎬', 'Odada yayında'],
        ['🎧', 'Müzik dinliyor'],
        ['🔥', 'Sohbete açık'],
        ['☕', 'Mola verdi'],
        ['🌙', 'Rahatsız etmeyin'],
      ];

      refreshLiveCard();

      root.append(
        fileInp,
        // Live Profile Card Preview
        h('div', { id: 'wl-profile-card-preview', style: { background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(99,102,241,0.28)', borderRadius: '16px', padding: '12px', marginBottom: '10px', overflowX: 'hidden', maxWidth: '100%', boxSizing: 'border-box' } },
          h('div', { class: 'wl-user-header', style: { marginBottom: '4px', border: 'none', padding: '0', background: 'transparent' } },
            liveAvatarWrap,
            h('div', { class: 'wl-user-meta', style: { flex: '1', minWidth: '0' } },
              h('div', { class: 'wl-user-title-row' },
                liveNameEl,
                h('span', { class: 'wl-verified-pill' }, isLoggedMember ? '✓ Resmi Hesap' : '👤 Misafir Profil'),
                h('span', { class: 'wl-verified-pill', style: { background: 'rgba(245,158,11,0.18)', color: '#fbbf24', borderColor: 'rgba(245,158,11,0.4)' } }, userMedal)),
              liveHandleEl,
              liveStatusPill)),
          liveBioBox,
          liveWatchingBox,
          liveFriendsBox),

        // v322: Personal Watch Stats Summary Card
        (() => {
          const hist = getWatchHistory();
          let totalItems = 0;
          let completedItems = 0;
          let tvItems = 0;
          let movieItems = 0;
          let histMins = 0;
          let topSeries = '';
          let topCnt = 0;
          for (const x of hist) {
            if (!x) continue;
            const isTv = x.mediaType === 'tv' || /s\d+:b\d+|sezon/i.test(String(x.title || ''));
            const epVals = isTv && x.epProgress && typeof x.epProgress === 'object' ? Object.values(x.epProgress) : [];
            if (isTv && epVals.length > 0) {
              tvItems += epVals.length;
              totalItems += epVals.length;
              for (const ep of epVals) {
                const epPct = Number(ep?.pct ?? ep?.percent ?? 0);
                if (ep?.completed || epPct >= 95) completedItems += 1;
                histMins += Math.round(Number(ep?.currentTime ?? ep?.position ?? ep?.pos ?? 0) / 60);
              }
              const st = String(x.seriesTitle || x.title || '').split(' — ')[0].trim();
              if (st && epVals.length > topCnt) { topCnt = epVals.length; topSeries = st; }
            } else {
              totalItems += 1;
              if (isTv) tvItems += 1;
              else movieItems += 1;
              if (x.completed || Number(x.percent || 0) >= 95) completedItems += 1;
              histMins += Math.round(Number(x.currentTime ?? x.position ?? 0) / 60);
              const st = String(x.seriesTitle || x.title || '').split(' — ')[0].trim();
              if (st && 1 > topCnt) { topCnt = 1; topSeries = st; }
            }
          }
          const mins = Math.max(Number(current?.watchMinutes ?? state.self?.watchMinutes ?? 0), histMins);
          const hrsStr = mins >= 60 ? `${(mins / 60).toFixed(1)} sa` : `${mins} dk`;
          return h('div', { id: 'wl-profile-watch-stats', style: { background: 'rgba(99,102,241,0.08)', border: '1px solid rgba(99,102,241,0.24)', borderRadius: '14px', padding: '10px 12px', marginBottom: '10px' } },
            h('div', { style: { fontSize: '.78rem', fontWeight: '800', color: '#e0e7ff', marginBottom: '7px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
              h('span', {}, '📊 İzleme İstatistiklerim'),
              topSeries ? h('span', { style: { fontSize: '.7rem', color: '#94a3b8', fontWeight: '600' } }, `Favori: ${topSeries.slice(0, 22)}`) : null),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '6px', textAlign: 'center' } },
              ...[
                [hrsStr, 'Toplam Süre'],
                [String(totalItems), 'İzlenen'],
                [String(completedItems), 'Biten'],
                [`${movieItems}/${tvItems}`, 'Film/Dizi'],
              ].map(([val, lbl]) => h('div', { style: { background: 'rgba(15,23,42,.55)', borderRadius: '10px', padding: '6px 4px' } },
                h('div', { style: { fontSize: '.92rem', fontWeight: '800', color: '#f8fafc' } }, val),
                h('div', { style: { fontSize: '.66rem', color: '#94a3b8' } }, lbl)))));
        })(),

        // v322: Preferred Default Audio & Subtitle Profile
        (() => {
          let curPref = 'tr_dub';
          try { curPref = localStorage.getItem('vortex_media_lang_profile') || 'tr_dub'; } catch (_) {}
          const prefBtns = [];
          const applyLangProfile = (pid) => {
            try {
              localStorage.setItem('vortex_media_lang_profile', pid);
              if (pid === 'tr_dub') {
                localStorage.setItem('vortex_audio_lang', 'tr');
                localStorage.setItem('vortex_sub_pref', 'off');
              } else if (pid === 'tr_sub') {
                localStorage.setItem('vortex_audio_lang', 'orig');
                localStorage.setItem('vortex_sub_pref', 'tr');
              } else {
                localStorage.setItem('vortex_audio_lang', 'orig');
                localStorage.setItem('vortex_sub_pref', 'en');
              }
            } catch (_) {}
            prefBtns.forEach((b) => b.classList.toggle('on', b.dataset.lp === pid));
            pushCloudUserPrefs({
              mediaLangProfile: pid,
              audioLang: pid === 'tr_dub' ? 'tr' : 'orig',
              subLang: pid === 'tr_sub' ? 'tr' : (pid === 'orig' ? 'en' : 'off'),
            });
            toast(pid === 'tr_dub' ? '🇹🇷 Varsayılan: Türkçe Dublaj' : (pid === 'tr_sub' ? '💬 Varsayılan: Türkçe Altyazı' : '🎬 Varsayılan: Orijinal Ses'));
          };
          return h('div', { style: { marginBottom: '8px' } },
            h('label', { class: 'wl-field-label' }, '🎧 Varsayılan Dil & Altyazı Profili'),
            h('div', { class: 'seg', id: 'wl-lang-profile-seg' }, [
              ['tr_dub', '🇹🇷 TR Dublaj', 'Önce dublaj aç'],
              ['tr_sub', '💬 TR Altyazı', 'Orijinal + TR alt'],
              ['orig', '🎬 Orijinal', 'Orijinal + EN'],
            ].map(([pid, lbl, dsc]) => {
              const b = h('button', { type: 'button', class: curPref === pid ? 'on' : '', 'data-lp': pid, onclick: () => applyLangProfile(pid) }, lbl, h('small', {}, dsc));
              prefBtns.push(b);
              return b;
            })));
        })(),

        // Photo Upload & GIF Picker
        h('label', { class: 'wl-field-label' }, '📷 Profil Fotoğrafı Seç / Yükle'),
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' } },
          h('label', {
            for: 'wl-avatar-file-input',
            id: 'wl-upload-photo-btn',
            class: 'btn sm primary',
            role: 'button',
            tabindex: '0',
            style: { fontSize: '.75rem', padding: '5px 11px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px' },
            onclick: (e) => {
              if (e.target !== fileInp) {
                e.preventDefault();
                fileInp.click();
              }
            },
          }, '📷 Galeriden Fotoğraf Seç / Yükle'),
          ...PRESET_GIF_AVATARS.map((pr) => h('button', {
            type: 'button',
            class: 'btn sm',
            style: { fontSize: '.73rem', padding: '4px 8px', background: selectedAvatarUrl === pr.url ? 'rgba(39,220,200,0.22)' : 'rgba(255,255,255,0.06)', border: selectedAvatarUrl === pr.url ? '1px solid #27dcc8' : '1px solid rgba(255,255,255,0.12)' },
            onclick: () => {
              syncAvatarEverywhere(pr.url);
              toast(pr.url ? `${pr.label} seçildi!` : '🔤 Harf avatarına geçildi');
            },
          }, pr.label))),
        avatarInp,

        // Name & Handle side-by-side
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '4px' } },
          h('div', {},
            h('label', { class: 'wl-field-label' }, 'İsim (Görünen Ad)'),
            nameInp),
          h('div', {},
            h('label', { class: 'wl-field-label' }, 'Kullanıcı Adı (@handle)'),
            handleInp)),

        // Bio
        h('label', { class: 'wl-field-label' }, '📝 Biyografi'),
        bioInp,

        // Instant Status Share
        h('label', { class: 'wl-field-label' }, '💬 Anlık Durum Paylaşımı'),
        h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '5px' } },
          STATUS_PRESETS.map(([emo, txt]) => h('button', {
            type: 'button',
            class: 'btn sm',
            style: { fontSize: '.72rem', padding: '3px 8px', background: (selectedStatusEmoji === emo && statusInp.value === txt) ? 'rgba(39,220,200,0.2)' : 'rgba(255,255,255,0.05)' },
            onclick: () => {
              selectedStatusEmoji = emo;
              statusInp.value = txt;
              refreshLiveCard();
            },
          }, `${emo} ${txt}`))),
        statusInp,

        // Privacy Toggles ("İstenirse Gizlenebilsin")
        h('label', { class: 'wl-field-label', style: { marginTop: '8px' } }, '🛡️ Gizlilik Ayarları (İstediğin Kısmı Gizle)'),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '12px', padding: '9px 11px' } },
          h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-hide-watching-chk',
              checked: hideWatchingState ? 'checked' : null,
              onchange: (e) => { hideWatchingState = e.target.checked; refreshLiveCard(); },
            }),
            h('span', {}, '👁️ "Şu An İzliyor" Kısmını Gizle (Ne izlediğimi kimse görmesin)')),
          h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-hide-friends-chk',
              checked: hideFriendsState ? 'checked' : null,
              onchange: (e) => { hideFriendsState = e.target.checked; refreshLiveCard(); },
            }),
            h('span', {}, '👥 Arkadaşlarımı Gizle (Arkadaş listemi profilimde gizle)')),
          h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-hide-location-chk',
              checked: hideLocState ? 'checked' : null,
              onchange: (e) => { hideLocState = e.target.checked; },
            }),
            h('span', {}, '🕵️ Dünya Haritasında Konumumu Gizle')),
          h('div', { style: { marginTop: '4px' } },
            h('div', { style: { fontSize: '.74rem', fontWeight: '700', color: '#cbd5e1', marginBottom: '5px' } }, '📩 Oda Daveti İzinleri'),
            (() => {
              const invBtns = [];
              return h('div', { class: 'seg', id: 'wl-allow-invites-seg' }, [
                ['everyone', 'Herkes', 'Herkes davet edebilir'],
                ['friends', 'Arkadaşlar', 'Sadece onaylı arkadaşlar'],
                ['nobody', 'Kimse', 'Davetleri kapat'],
              ].map(([k, lbl, dsc]) => {
                const b = h('button', {
                  type: 'button',
                  class: allowInvitesState === k ? 'on' : '',
                  'data-invite': k,
                  onclick: () => {
                    allowInvitesState = k;
                    invBtns.forEach((btn) => btn.classList.toggle('on', btn.dataset.invite === k));
                  },
                }, lbl, h('small', {}, dsc));
                invBtns.push(b);
                return b;
              }));
            })())),

        h('label', { class: 'wl-field-label', style: { marginTop: '8px' } }, '🎨 Görünüm & İzleme Ayarları'),
        h('div', { class: 'wl-mobile-fine-settings', style: { display: 'flex', flexDirection: 'column', gap: '8px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '12px', padding: '10px 12px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
            h('span', { style: { fontSize: '.82rem', fontWeight: '700', color: '#f8fafc' } }, '✨ Tema, Vurgu Rengi & Kart Düzeni'),
            h('button', {
              type: 'button',
              class: 'btn sm',
              id: 'wl-open-theme-settings-btn',
              onclick: () => openThemeModal(),
            }, '🎨 Tema Seç')),
          h('label', { class: 'wl-chk-row', style: { display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc', minHeight: '36px' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-voice-duck-chk',
              checked: (state.uiPrefs?.voiceDucking !== false && !['0', 'off', 'false'].includes(String(localStorage.getItem('vortex_voice_duck') || '').toLowerCase())) ? 'checked' : null,
              onchange: (e) => {
                const on = e.target.checked;
                try { localStorage.setItem('vortex_voice_duck', on ? '1' : '0'); } catch (_) {}
                setUiPref({ voiceDucking: on });
                window.vortexSetAutoDuck?.(on);
                toast(on ? '🔉 Konuşmada otomatik ses kısma açıldı' : '🔊 Otomatik ses kısma kapatıldı');
              },
            }),
            h('span', {}, '🔉 Konuşmada Film Sesini Otomatik Kıs (Akıllı Ducking)')),
          h('label', { class: 'wl-chk-row', style: { display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc', minHeight: '36px' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-danmaku-chk',
              checked: localStorage.getItem('vortex_danmaku') !== 'off' ? 'checked' : null,
              onchange: (e) => {
                const on = e.target.checked;
                try { localStorage.setItem('vortex_danmaku', on ? 'on' : 'off'); } catch (_) {}
                toast(on ? '💬 Akan sohbet (Danmaku) açıldı' : '💬 Akan sohbet kapatıldı');
              },
            }),
            h('span', {}, '💬 Video Üstünde Akan Sohbet (Danmaku)')),
          h('label', { class: 'wl-chk-row', style: { display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc', minHeight: '36px' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-bg-audio-chk',
              checked: localStorage.getItem('vortex_bg_audio') !== 'off' ? 'checked' : null,
              onchange: (e) => {
                const on = e.target.checked;
                try { localStorage.setItem('vortex_bg_audio', on ? 'on' : 'off'); } catch (_) {}
                toast(on ? '📱 Arka plan oynatma açıldı' : '📱 Arka plan oynatma kapatıldı');
              },
            }),
            h('span', {}, '📱 Kilit Ekranı & Arka Plan Oynatma')),
          h('label', { class: 'wl-chk-row', style: { display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc', minHeight: '36px' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-oled-mode-chk',
              checked: localStorage.getItem('vortex_oled_mode') === 'on' ? 'checked' : null,
              onchange: (e) => {
                const on = e.target.checked;
                try { localStorage.setItem('vortex_oled_mode', on ? 'on' : 'off'); } catch (_) {}
                document.documentElement.classList.toggle('wl-oled-mode', on);
                pushCloudUserPrefs({ oledMode: on });
                toast(on ? '🖤 Saf Siyah (OLED) Tema açıldı' : '🎨 Standart koyu temaya dönüldü');
              },
            }),
            h('span', {}, '🖤 Saf Siyah (OLED) Pil Tasarrufu Teması')),
          h('label', { class: 'wl-chk-row', style: { display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc', minHeight: '36px' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-dnd-mode-chk',
              checked: localStorage.getItem('vortex_dnd_mode') === 'on' ? 'checked' : null,
              onchange: (e) => {
                const on = e.target.checked;
                try { localStorage.setItem('vortex_dnd_mode', on ? 'on' : 'off'); } catch (_) {}
                pushCloudUserPrefs({ dndMode: on });
                toast(on ? '🔕 Rahatsız Etme (DND) açıldı' : '🔔 Bildirimler tekrar açıldı');
              },
            }),
            h('span', {}, '🔕 Rahatsız Etme Modu (Filmde bildirimleri gizle)')),
          h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '4px' } },
            h('button', {
              type: 'button',
              class: 'btn sm ghost',
              onclick: () => {
                try {
                  const PROFILE_KEYS = new Set(['vortex_profile_v2', 'vortex_profile_v1', 'vortex_self']);
                  const SENSITIVE_FIELDS = ['authToken', 'guestToken', 'token', 'refreshToken', 'password', 'passHash'];
                  const dump = {};
                  for (let i = 0; i < localStorage.length; i++) {
                    const k = localStorage.key(i);
                    if (k && /^(?:vortex_|wl_)/.test(k) && !/token|auth|secret/i.test(k)) {
                      const raw = localStorage.getItem(k);
                      if (PROFILE_KEYS.has(k)) {
                        try {
                          const obj = JSON.parse(raw || '{}');
                          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                            for (const f of SENSITIVE_FIELDS) delete obj[f];
                            dump[k] = JSON.stringify(obj);
                          }
                        } catch (_) {}
                      } else {
                        dump[k] = raw;
                      }
                    }
                  }
                  const blob = new Blob([JSON.stringify({ app: 'watchlivo', exportedAt: new Date().toISOString(), data: dump }, null, 2)], { type: 'application/json' });
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(blob);
                  a.download = `watchlivo-yedek-${new Date().toISOString().slice(0, 10)}.json`;
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
                  toast('💾 Hesap tercihlerin ve geçmişin JSON olarak indirildi');
                } catch (_) { toast('Yedek oluşturulamadı'); }
              },
            }, '💾 Verilerimi Yedekle (JSON)'),
            h('button', {
              type: 'button',
              class: 'btn sm ghost',
              onclick: () => {
                const inp = document.createElement('input');
                inp.type = 'file';
                inp.accept = 'application/json,.json';
                inp.onchange = async () => {
                  const f = inp.files?.[0];
                  if (!f) return;
                  try {
                    const parsed = JSON.parse(await f.text());
                    const data = parsed?.data || parsed;
                    if (!data || typeof data !== 'object') throw new Error('invalid');
                    const PROFILE_KEYS = new Set(['vortex_profile_v2', 'vortex_profile_v1', 'vortex_self']);
                    const SAFE_PREF_FIELDS = [
                      'name', 'handle', 'color', 'avatar', 'avatarUrl', 'bio',
                      'statusText', 'statusEmoji', 'hideLocation', 'hideWatching', 'hideFriends',
                    ];
                    let restored = 0;
                    for (const [k, v] of Object.entries(data)) {
                      if (/^(?:vortex_|wl_)/.test(k) && !/token|auth|secret/i.test(k) && typeof v === 'string') {
                        if (PROFILE_KEYS.has(k)) {
                          try {
                            const imp = JSON.parse(v);
                            if (!imp || typeof imp !== 'object' || Array.isArray(imp)) continue;
                            for (const fk of Object.keys(imp)) {
                              if (/token|auth|secret|pass|uid|email|session|cookie|credential/i.test(fk)) delete imp[fk];
                            }
                            let cur = {};
                            try {
                              const rawCur = localStorage.getItem(k);
                              const parsedCur = rawCur ? JSON.parse(rawCur) : {};
                              if (parsedCur && typeof parsedCur === 'object' && !Array.isArray(parsedCur)) cur = parsedCur;
                            } catch (_) {}
                            for (const pf of SAFE_PREF_FIELDS) {
                              if (Object.prototype.hasOwnProperty.call(imp, pf)) {
                                if (pf === 'avatar' || pf === 'avatarUrl') {
                                  cur[pf] = sanitizeAvatarUrl(imp[pf]);
                                } else {
                                  cur[pf] = imp[pf];
                                }
                              }
                            }
                            localStorage.setItem(k, JSON.stringify(cur));
                            restored += 1;
                          } catch (_) {}
                        } else {
                          localStorage.setItem(k, v);
                          restored += 1;
                        }
                      }
                    }
                    toast(`✅ ${restored} ayar/kayıt geri yüklendi — sayfa yenileniyor...`);
                    setTimeout(() => location.reload(), 900);
                  } catch (_) { toast('Geçersiz Watchlivo yedek dosyası'); }
                };
                inp.click();
              },
            }, '📥 Yedekten Geri Yükle')),
          h('label', { class: 'wl-chk-row', style: { display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc', minHeight: '36px' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-low-bw-chk',
              checked: (localStorage.getItem('vortex_low_bw_mode') === 'on' || localStorage.getItem('vortex_low_bw') === '1') ? 'checked' : null,
              onchange: (e) => {
                const on = e.target.checked;
                try {
                  localStorage.setItem('vortex_low_bw_mode', on ? 'on' : 'off');
                  localStorage.setItem('vortex_low_bw', on ? '1' : '0');
                } catch (_) {}
                try { window.__kinoxHost?.adapter?.setLowBandwidthPref?.(on); } catch (_) {}
                toast(on ? '📶 Veri tasarrufu (Maks 480p) açıldı' : '📶 Normal otomatik kalite (1080p) açıldı');
              },
            }),
            h('span', {}, '📶 Mobil Veri Tasarrufu Modu (Maks 480p)'))),

        h('label', { class: 'wl-field-label', style: { marginTop: '8px' } }, '🔔 Bildirim & Ses Tercihleri'),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '12px', padding: '9px 11px' } },
          h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '.8rem', color: '#f8fafc' } },
            h('input', {
              type: 'checkbox',
              id: 'wl-notif-chime-chk',
              checked: (state.uiPrefs?.notifChime !== false && !['0', 'off', 'false'].includes(String(localStorage.getItem('vortex_notif_chime') || '').toLowerCase())) ? 'checked' : null,
              onchange: (e) => {
                const on = e.target.checked;
                try { localStorage.setItem('vortex_notif_chime', on ? '1' : '0'); } catch (_) {}
                setUiPref({ notifChime: on });
                toast(on ? '🔔 Bildirim sesi açıldı' : '🔕 Bildirim sesi kapatıldı');
              },
            }),
            h('span', {}, '🔔 Bildirim Sesini (Chime) Aç')),
          (() => {
            const statusBadge = h('span', {
              id: 'wl-webpush-status',
              style: {
                fontSize: '.72rem',
                fontWeight: '700',
                padding: '2px 8px',
                borderRadius: '999px',
                background: 'rgba(148,163,184,0.16)',
                color: '#cbd5e1',
              },
            }, 'Kontrol ediliyor...');

            const toggleBtn = h('button', {
              type: 'button',
              id: 'wl-push-perm-btn',
              class: 'btn sm',
              style: { minWidth: '68px' },
            }, 'Aç');

            const testBtn = h('button', {
              type: 'button',
              id: 'wl-push-test-btn',
              class: 'btn sm ghost',
              style: { display: 'none' },
              onclick: async () => {
                if (!window.watchlivoPush?.sendTest) return;
                testBtn.disabled = true;
                const origTxt = testBtn.textContent;
                testBtn.textContent = '...';
                try {
                  const res = await window.watchlivoPush.sendTest();
                  if (res?.ok && Number(res.sent || 0) > 0) {
                    toast('🔔 Test arka plan bildirimi gönderildi!');
                  } else if (res?.ok) {
                    toast('⚠️ Kayıtlı aktif push aboneliği bulunamadı. Önce Kapat/Aç dene.');
                  } else {
                    toast(`⚠️ ${res?.error || 'Test bildirimi gönderilemedi.'}`);
                  }
                } catch (err) {
                  toast(`⚠️ ${humanApiError(err, 'Test bildirimi gönderilemedi.')}`);
                } finally {
                  testBtn.disabled = false;
                  testBtn.textContent = origTxt;
                }
              },
            }, 'Test');

            let currentStatus = { supported: false, permission: 'default', active: false };
            const applyStatusUi = (st) => {
              currentStatus = st || { supported: false, permission: 'unsupported', active: false };
              if (!currentStatus.supported) {
                statusBadge.textContent = 'Desteklenmiyor';
                statusBadge.style.background = 'rgba(148,163,184,0.16)';
                statusBadge.style.color = '#94a3b8';
                toggleBtn.textContent = 'Kapalı';
                toggleBtn.className = 'btn sm';
                toggleBtn.disabled = true;
                testBtn.style.display = 'none';
                return;
              }
              if (currentStatus.permission === 'denied') {
                statusBadge.textContent = 'Engelli';
                statusBadge.style.background = 'rgba(244,63,94,0.18)';
                statusBadge.style.color = '#fda4af';
                toggleBtn.textContent = 'Kapalı';
                toggleBtn.className = 'btn sm';
                toggleBtn.disabled = true;
                testBtn.style.display = 'none';
                return;
              }
              if (currentStatus.active) {
                statusBadge.textContent = 'Açık';
                statusBadge.style.background = 'rgba(39,220,200,0.18)';
                statusBadge.style.color = '#27dcc8';
                toggleBtn.textContent = 'Kapat';
                toggleBtn.className = 'btn sm primary';
                toggleBtn.disabled = false;
                testBtn.style.display = '';
              } else {
                statusBadge.textContent = 'Kapalı';
                statusBadge.style.background = 'rgba(148,163,184,0.16)';
                statusBadge.style.color = '#cbd5e1';
                toggleBtn.textContent = 'Aç';
                toggleBtn.className = 'btn sm';
                toggleBtn.disabled = false;
                testBtn.style.display = 'none';
              }
            };

            const refreshStatus = async () => {
              if (!window.watchlivoPush?.getStatus) {
                applyStatusUi({ supported: false, permission: 'unsupported', active: false });
                return;
              }
              try {
                const st = await window.watchlivoPush.getStatus();
                applyStatusUi(st);
              } catch (_) {
                applyStatusUi({ supported: false, permission: 'unsupported', active: false });
              }
            };

            toggleBtn.onclick = async () => {
              if (!window.watchlivoPush) return;
              toggleBtn.disabled = true;
              try {
                if (currentStatus.active) {
                  await window.watchlivoPush.unsubscribe();
                  toast('🔕 Arka plan Web Push bildirimleri kapatıldı.');
                } else {
                  const res = await window.watchlivoPush.subscribe({ silent: false });
                  if (res?.ok) {
                    toast('🔔 Arka plan Web Push bildirimleri açıldı!');
                  } else {
                    toast(`⚠️ ${res?.error || 'Arka plan bildirimleri açılamadı.'}`);
                  }
                }
              } catch (err) {
                toast(`⚠️ ${humanApiError(err, 'Bildirim ayarı güncellenemedi.')}`);
              } finally {
                await refreshStatus();
              }
            };

            refreshStatus();

            return h('div', {
              id: 'wl-webpush-row',
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                flexWrap: 'wrap',
                paddingTop: '4px',
                borderTop: '1px solid rgba(255,255,255,0.06)',
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' } },
                h('span', { style: { fontSize: '.8rem', color: '#f8fafc', fontWeight: '600' } }, '🔔 Arka Plan Bildirimleri (Web Push)'),
                statusBadge
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                testBtn,
                toggleBtn
              )
            );
          })()),

        h('label', { class: 'wl-field-label' }, '🎨 Profil Neon Rengi'),
        renderColorPicker(),
        errBox,
        h('div', { class: 'wl-auth-actions' },
          h('button', {
            type: 'button',
            id: 'wl-profile-save-btn',
            class: 'btn primary wl-btn-full wl-btn-primary-gradient',
            onclick: async () => {
              errBox.style.color = '#fb7185';
              errBox.textContent = '';
              const typedName = nameInp.value.trim();
              const typedHandleRaw = handleInp.value.trim().replace(/^@+/, '');
              if (typedName.length > 0 && typedName.length < 2) {
                errBox.textContent = 'Görünen ad en az 2 karakter olmalıdır.';
                nameInp.focus();
                return;
              }
              const name = typedName || profObj.name || 'İzleyici';
              const normTypedHandle = typedHandleRaw ? normalizeHandle(typedHandleRaw) : '';
              if (typedHandleRaw && normTypedHandle.length < 2) {
                errBox.textContent = 'Kullanıcı adı en az 2 geçerli karakter olmalıdır.';
                handleInp.focus();
                return;
              }
              const handle = normTypedHandle || normalizeHandle(profObj.handle || '', name);
              const avatarUrl = selectedAvatarUrl || avatarInp.value.trim();
              const bio = bioInp.value.trim();
              const statusText = statusInp.value.trim();
              const statusEmoji = selectedStatusEmoji || '🍿';
              const payload = {
                name, handle, color, avatarUrl, bio, statusText, statusEmoji,
                hideWatching: hideWatchingState,
                hideFriends: hideFriendsState,
                hideLocation: hideLocState,
              };
              if (isLoggedMember && profObj.authToken) {
                try {
                  const res = await api('/api/auth/profile', {
                    method: 'POST',
                    body: { ...payload, authToken: profObj.authToken },
                  });
                  if (res?.ok === false) {
                    throw Object.assign(new Error(res.error || 'profile_update_failed'), { status: 503, data: res });
                  }
                  const srvUser = res?.user || {};
                  const updated = saveProfile({
                    ...profObj,
                    ...payload,
                    ...srvUser,
                    authToken: res?.authToken || profObj.authToken,
                    isGuest: false,
                  });
                  await updateFriendAction('privacy', {
                    hideWatching: hideWatchingState,
                    hideFriends: hideFriendsState,
                    hideLocation: hideLocState,
                    allowInvites: allowInvitesState,
                  }).catch(() => {});
                  pushPresenceHeartbeat({ hideWatching: hideWatchingState }).catch(() => {});
                  finish(updated, `✓ Profilin kaydedildi (@${updated.handle})!`);
                  return;
                } catch (e) {
                  if (e && (e.status === 409 || e.status === 400 || e.status === 401)) {
                    errBox.textContent = e.message || 'Bu kullanıcı adı başka bir hesap tarafından kullanılıyor.';
                    handleInp.focus();
                    return;
                  }
                  if (isEdgeUnavailable(e)) {
                    const updated = saveProfile({ ...profObj, ...payload, isGuest: false });
                    finish(updated, '⚠️ Sunucu profil güncelleme servisi şu an devre dışı; değişiklikler yalnızca bu cihaza kaydedildi.');
                    return;
                  }
                  errBox.textContent = humanApiError(e, 'Profil sunucuya kaydedilemedi, lütfen tekrar deneyin.');
                  return;
                }
              } else {
                const guestId = profObj.uid || profObj.id || ('guest_' + Math.random().toString(36).slice(2, 10));
                try {
                  const gRes = await api('/api/rave/social/guest', {
                    method: 'POST',
                    body: { uid: guestId, ...payload },
                  });
                  if (gRes?.ok === false) {
                    throw Object.assign(new Error(gRes.error || 'guest_update_failed'), { status: 503, data: gRes });
                  }
                  const gUser = gRes?.user || {};
                  const updated = saveGuestProfile({
                    ...profObj,
                    ...payload,
                    uid: gUser.uid || guestId,
                    handle: gUser.handle || handle,
                    guestToken: gRes?.guestToken || profObj.guestToken || '',
                    _skipProvision: true,
                  });
                  await updateFriendAction('privacy', {
                    hideWatching: hideWatchingState,
                    hideFriends: hideFriendsState,
                    hideLocation: hideLocState,
                    allowInvites: allowInvitesState,
                  }).catch(() => {});
                  syncSocialState(true).catch(() => {});
                  pushPresenceHeartbeat({ hideWatching: hideWatchingState }).catch(() => {});
                  finish(updated, `✓ Profil kartın kaydedildi (@${updated.handle})!`);
                  return;
                } catch (e) {
                  if (e && (e.status === 409 || e.status === 400)) {
                    errBox.textContent = e.message || 'Bu kullanıcı adı şu an kullanımda.';
                    handleInp.focus();
                    return;
                  }
                }
                const updated = saveGuestProfile({ ...profObj, ...payload, uid: guestId, _skipProvision: true });
                finish(updated, '✓ Profil kartın ve gizlilik ayarların bu cihaza kaydedildi!');
              }
            },
          }, '💾 Profili & Gizlilik Ayarlarını Kaydet'),
          isLoggedMember ? (() => {
            const isPasswordless = profObj.passwordSet === false;
            const curPwInp = isPasswordless ? null : h('input', { class: 'input', type: 'password', id: 'wl-cur-password-input', autocomplete: 'current-password', placeholder: 'Mevcut şifreniz' });
            const newPwInp = h('input', { class: 'input', type: 'password', id: 'wl-new-password-input', autocomplete: 'new-password', placeholder: isPasswordless ? 'Yeni şifre belirle (en az 6 karakter)' : 'Yeni şifre (en az 6 karakter)' });
            return h('details', { class: 'wl-account-sec-details', style: { width: '100%', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.09)', borderRadius: '11px', padding: '8px 10px' } },
              h('summary', { style: { cursor: 'pointer', fontSize: '.78rem', fontWeight: '700', color: '#cbd5e1' } }, isPasswordless ? '🔐 İlk Şifre Belirle & Hesap Yönetimi' : '🔐 Şifre Değiştir & Hesap Yönetimi'),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px', marginTop: '8px' } },
                curPwInp,
                newPwInp,
                h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                  h('button', {
                    type: 'button',
                    id: 'wl-change-password-btn',
                    class: 'btn sm primary',
                    onclick: async () => {
                      const cp = curPwInp ? curPwInp.value : '';
                      const np = newPwInp.value;
                      if ((!isPasswordless && !cp) || np.length < 6) {
                        errBox.textContent = isPasswordless
                          ? 'En az 6 karakterli yeni şifrenizi girin.'
                          : 'Mevcut şifrenizi ve en az 6 karakterli yeni şifrenizi girin.';
                        return;
                      }
                      try {
                        const pwBody = isPasswordless ? { newPassword: np } : { currentPassword: cp, newPassword: np };
                        const r = await api('/api/auth/password', { method: 'POST', body: pwBody });
                        if (r?.ok) {
                          const saved = saveProfile({ ...profObj, ...(r.user || {}), passwordSet: true, authToken: r.authToken || profObj.authToken, isGuest: false });
                          Object.assign(profObj, saved);
                          if (curPwInp) curPwInp.value = '';
                          newPwInp.value = '';
                          errBox.textContent = '';
                          toast(isPasswordless ? '✓ İlk şifreniz belirlendi!' : '✓ Şifreniz güncellendi ve diğer oturumlar sonlandırıldı!');
                          draw();
                        } else {
                          errBox.textContent = humanApiError({ status: 200, data: r }, 'Şifre güncellenemedi.', 'Şifre değiştirme servisi şu an kenar sunucuda kullanılamıyor.');
                        }
                      } catch (e) {
                        errBox.textContent = Number(e?.status) === 401
                          ? (e?.data?.error || 'Mevcut şifreniz hatalı veya oturumunuz sona ermiş.')
                          : humanApiError(e, 'Şifre güncellenemedi.', 'Şifre değiştirme servisi şu an kenar sunucuda kullanılamıyor.');
                      }
                    },
                  }, isPasswordless ? '🔑 İlk Şifreni Belirle' : '🔑 Şifreyi Güncelle'),
                  h('button', {
                    type: 'button',
                    id: 'wl-delete-account-btn',
                    class: 'btn sm danger',
                    onclick: async () => {
                      const cp = curPwInp ? curPwInp.value : '';
                      if (!isPasswordless && !cp) {
                        errBox.textContent = 'Hesabı silmek için mevcut şifrenizi kutuya girin.';
                        curPwInp?.focus();
                        return;
                      }
                      const okConfirm = await confirmPopup('Hesabınız ve tüm verileriniz kalıcı olarak silinecek. Onaylıyor musunuz?', 'Evet, Hesabı Sil', 'Vazgeç');
                      if (!okConfirm) return;
                      try {
                        const delBody = isPasswordless ? { confirmDelete: true } : { password: cp, confirmDelete: true };
                        const r = await api('/api/auth/delete', { method: 'POST', body: delBody });
                        if (r?.ok) {
                          const guestProf = logoutProfile();
                          onDone?.(guestProf);
                          toast('Hesabınız kalıcı olarak silindi.');
                          modalRef?.close?.();
                        } else {
                          errBox.textContent = humanApiError({ status: 200, data: r }, 'Hesap silinemedi.', 'Hesap silme servisi şu an kenar sunucuda kullanılamıyor.');
                        }
                      } catch (e) {
                        errBox.textContent = Number(e?.status) === 401
                          ? (e?.data?.error || 'Şifreniz hatalı veya oturumunuz sona ermiş.')
                          : humanApiError(e, 'Hesap silinemedi.', 'Hesap silme servisi şu an kenar sunucuda kullanılamıyor.');
                      }
                    },
                  }, '🗑️ Hesabı Sil'))));
          })() : null,
          isLoggedMember ? h('button', {
            type: 'button',
            class: 'btn wl-btn-logout',
            onclick: () => {
              const guestProf = logoutProfile();
              isLoggedMember = false;
              current = guestProf;
              activeTab = 'login';
              onDone?.(guestProf);
              toast('Oturum kapatıldı. Misafir olarak devam edebilir veya giriş yapabilirsiniz.');
              draw();
            },
          }, '🚪 Çıkış Yap (Başka Hesaba Geç)') : null));
      return;
    }

    if (activeTab === 'guest') {
      const existingGuestName = (current && current.isGuest && current.name && current.name !== 'Misafir İzleyici') ? current.name : '';
      const guestNameInp = h('input', {
        class: 'input',
        id: 'wl-guest-name-input',
        maxlength: '24',
        placeholder: 'Görünen Adın (İsteğe bağlı — boş bırakırsan otomatik atanır)',
        value: existingGuestName,
      });

      const guestBtn = h('button', {
        type: 'button',
        id: 'wl-guest-submit-btn',
        class: 'btn primary wl-btn-full wl-btn-primary-gradient',
        onclick: () => doGuestLogin(guestNameInp.value.trim()),
      }, '🎬 Kayıt Olmadan Hemen İzlemeye Başla');

      guestNameInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') doGuestLogin(guestNameInp.value.trim());
      });

      const guestErrBox = h('div', { class: 'wl-auth-err' });
      root.append(
        h('div', { class: 'wl-auth-form' },
          h('div', { style: { fontSize: '.84rem', color: 'rgba(255,255,255,0.78)', lineHeight: '1.45', marginBottom: '2px' } },
            'Kayıt olmadan veya e-posta girmeden doğrudan misafir olarak odalara katılabilir, kendi odanı açabilir ve tüm dizi, film ve müzikleri izleyebilirsin.'),
          guestNameInp,
          h('label', { class: 'wl-field-label' }, 'Profil Neon Rengin'),
          renderColorPicker(),
          guestErrBox,
          guestBtn),
        renderSocialButtons({ hideGuestBtn: true, getFormCreds: () => ({ errEl: guestErrBox }) }));
      return;
    }

    if (activeTab === 'login') {
      const idInp = h('input', { class: 'input', placeholder: 'E-posta adresi veya @kullaniciadi (zorunlu)', autocomplete: 'username' });
      const pwInp = h('input', { class: 'input', type: 'password', placeholder: 'Şifreniz (zorunlu)', autocomplete: 'current-password' });
      const errBox = h('div', { class: 'wl-auth-err' });

      let loginInFlight = false;
      const submitLogin = async () => {
        if (loginInFlight) return;
        errBox.style.color = '#fb7185';
        errBox.textContent = '';
        const identifier = idInp.value.trim();
        const password = pwInp.value;
        if (!identifier) {
          errBox.textContent = 'Lütfen e-posta adresinizi veya @kullanıcı adınızı girin.';
          idInp.focus();
          return;
        }
        if (!password || password.length < 4) {
          errBox.textContent = 'Şifre yazmadan giriş yapılamaz! Lütfen şifrenizi girin.';
          pwInp.focus();
          return;
        }
        loginInFlight = true;
        try {
          const vaultToken = getVaultToken(identifier);
          const res = await api('/api/auth/login', { method: 'POST', body: { identifier, password, vaultToken } });
          if (res?.ok && res.user) {
            const prof = saveProfile({ ...res.user, authToken: res.authToken, isGuest: false, verified: true });
            finish(prof, `Hoş geldin, ${prof.name} (@${prof.handle})!`);
          } else {
            errBox.textContent = res?.error || 'Giriş yapılamadı. Bilgilerinizi kontrol edin.';
          }
        } catch (e) {
          errBox.textContent = humanApiError(e, 'Giriş yapılamadı. Bilgilerinizi kontrol edin.', 'Giriş servisi şu an kenar sunucuda kullanılamıyor.');
        } finally {
          loginInFlight = false;
        }
      };

      const sendResetEmail = async () => {
        const email = idInp.value.trim();
        if (!email.includes('@')) {
          errBox.style.color = '#fb7185';
          errBox.textContent = 'Şifre sıfırlama için üstteki kutuya geçerli e-posta adresinizi yazın.';
          return;
        }
        try {
          const res = await api('/api/auth/email-action', { method: 'POST', body: { action: 'reset_password', email } });
          if (res?.ok === false) {
            errBox.style.color = '#fb7185';
            errBox.textContent = humanApiError({ status: 200, data: res }, 'Şifre sıfırlama e-postası gönderilemedi.', 'E-posta ile şifre sıfırlama servisi şu an kenar sunucuda kullanılamıyor.');
            return;
          }
          errBox.style.color = '#6ee7b7';
          errBox.textContent = res?.message || `Şifre sıfırlama e-postası ${email} adresine gönderildi!`;
        } catch (e) {
          errBox.style.color = '#fb7185';
          errBox.textContent = humanApiError(e, 'Şifre sıfırlama e-postası gönderilemedi.', 'E-posta ile şifre sıfırlama servisi şu an kenar sunucuda kullanılamıyor.');
        }
      };

      pwInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitLogin();
        }
      });

      root.append(
        h('form', { class: 'wl-auth-form', onsubmit: (e) => { e.preventDefault(); submitLogin(); } },
          idInp,
          pwInp,
          errBox,
          h('button', { type: 'submit', class: 'btn primary wl-btn-full wl-btn-primary-gradient' }, '🔑 Hesabımla Giriş Yap'),
          h('button', {
            type: 'button',
            class: 'wl-auth-link-btn',
            onclick: sendResetEmail,
          }, 'Şifrenizi mi unuttunuz? E-posta ile sıfırlayın')),
        renderSocialButtons({
          getFormCreds: () => ({
            password: pwInp.value,
            errEl: errBox,
          }),
        }));
      return;
    }

    // activeTab === 'register'
    const nameInp = h('input', { class: 'input', maxlength: '24', placeholder: 'Görünen Adın (Örn: Deniz — zorunlu)', value: (current && !current.isGuest && current.name && !/^Misafir/i.test(current.name)) ? current.name : '' });
    const handleInp = h('input', { class: 'input', maxlength: '25', placeholder: '@kullaniciadi (Örn: @izleyici)' });
    const emailInp = h('input', { class: 'input', type: 'email', placeholder: 'E-posta adresin (Örn: ad@gmail.com — zorunlu)', autocomplete: 'email' });
    const pwInp = h('input', { class: 'input', type: 'password', placeholder: 'Şifre belirle (en az 6 karakter — zorunlu)', autocomplete: 'new-password' });
    const errBox = h('div', { class: 'wl-auth-err' });

    let regInFlight = false;
    const submitReg = async () => {
      if (regInFlight) return;
      errBox.style.color = '#fb7185';
      errBox.textContent = '';
      const name = nameInp.value.trim();
      const handle = handleInp.value.trim();
      const email = emailInp.value.trim();
      const password = pwInp.value;
      if (name.length < 2) { errBox.textContent = 'Görünen ad en az 2 karakter olmalıdır.'; nameInp.focus(); return; }
      if (handle && normalizeHandle(handle).length < 2) { errBox.textContent = 'Kullanıcı adı en az 2 geçerli karakter olmalıdır.'; handleInp.focus(); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { errBox.textContent = 'Kayıt olmak için geçerli bir e-posta adresi girmelisiniz.'; emailInp.focus(); return; }
      if (!password || password.length < 6) { errBox.textContent = 'Şifre yazmadan kayıt olunamaz! Lütfen en az 6 karakterli bir şifre belirleyin.'; pwInp.focus(); return; }
      regInFlight = true;
      try {
        const res = await api('/api/auth/register', { method: 'POST', body: { name, handle, email, password, color } });
        if (res?.ok && res.user) {
          const prof = saveProfile({ ...res.user, authToken: res.authToken, isGuest: false, verified: true });
          finish(prof, `🎉 Watchlivo hesabın oluşturuldu: @${prof.handle}`);
        } else {
          errBox.textContent = res?.error || 'Kayıt işlemi başarısız oldu.';
        }
      } catch (e) {
        errBox.textContent = humanApiError(e, 'Kayıt işlemi başarısız oldu.', 'Kayıt servisi şu an kenar sunucuda kullanılamıyor.');
      } finally {
        regInFlight = false;
      }
    };

    pwInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitReg();
      }
    });

    root.append(
      h('form', { class: 'wl-auth-form', onsubmit: (e) => { e.preventDefault(); submitReg(); } },
        nameInp,
        handleInp,
        emailInp,
        pwInp,
        h('label', { class: 'wl-field-label' }, 'Profil Neon Rengin'),
        renderColorPicker(),
        errBox,
        h('button', { type: 'submit', class: 'btn primary wl-btn-full wl-btn-primary-gradient' }, '✨ Hesap Oluştur & Başla')),
      renderSocialButtons({
        getFormCreds: () => ({
          password: pwInp.value,
          errEl: errBox,
        }),
      }));
  };

  draw();
  modalRef = popup({
    title: getModalTitle(),
    message: activeTab === 'account' ? null : 'Birlikte kesintisiz sinema, dizi ve müzik odalarına katıl.',
    dismissable: Boolean(dismissable),
    kind: 'profile',
    content: root,
    options: dismissable ? [{ label: 'Kapat', class: 'btn ghost' }] : [],
    onClose: () => {
      clearSocialUnlockWatchers();
      try { activeOAuthCleanup?.(); } catch (_) {}
      activeOAuthCleanup = null;
    },
  });
}


// ============================================================================
// RAVE.IO PARITY: Direct Messages (DMThreads / DirectMessageView) & Friendships
// ============================================================================
let _activeDmModal = null;

export async function openDmModal(initialPeerId = null) {
  if (_activeDmModal && document.querySelector('.popup-backdrop:not(.is-closing) .wl-dm-split')) {
    return _activeDmModal;
  }
  const me = state.self || loadProfile() || { id: 'guest_default', uid: 'guest_default', name: 'İzleyici', handle: 'izleyici', color: '#27dcc8' };
  const myUid = me.uid || me.id || 'guest_default';
  let socialData = { friends: [], requests: [], outgoingRequests: [], threads: [], totalUnread: 0 };
  let activePeerId = initialPeerId || '';
  let activeDmMeta = { canMessage: false, friendState: 'NONE', peerTyping: false, settings: { expirySec: 0 }, peer: null };
  let activeMessages = [];
  let replyTarget = null;
  let lastTypingSentAt = 0;
  let lastRenderSig = '';
  let dmModal = null;
  let pollTimer = null;
  let dmInFlight = false;
  let dmReqSeq = 0;
  let pendingRefreshArgs = null;
  let dmConsec404 = 0;
  let dmFailCount = 0;
  let dmPollingStopped = false;
  let dmUnavailable = false;
  let dmErrorMsg = '';
  let dmVisHandler = null;

  const root = h('div', { class: 'DMThreads DirectMessageView wl-dm-root' });
  const topBarWrap = h('div', { class: 'wl-dm-topbar' });
  const requestsWrap = h('div', { class: 'wl-dm-requests-slot' });
  const threadsCol = h('div', { class: 'DMThreads__list wl-dm-threads' });
  const peerHeaderEl = h('div', { class: 'wl-dm-peer-header' });
  const msgListEl = h('div', { class: 'DirectMessageView__messages wl-dm-messages' });
  const typingBarEl = h('div', { class: 'wl-dm-typing-bar', style: { display: 'none' } });
  const replyBarEl = h('div', { class: 'wl-dm-reply-bar', style: { display: 'none' } });
  const composerWrap = h('div', { class: 'wl-dm-composer-slot' });

  const addInp = h('input', {
    class: 'input',
    placeholder: '@kullaniciadi ile arkadaş ekle (Karşılıklı onaylı)',
    style: { flex: '1', height: '36px', fontSize: '.82rem' },
  });
  const addBtn = h('button', {
    type: 'button',
    class: 'btn primary sm',
    onclick: async () => {
      const val = addInp.value.trim();
      if (!val) {
        toast('Lütfen bir kullanıcı adı (@handle) girin.');
        addInp.focus();
        return;
      }
      const r = await sendFriendRequest(val);
      if (r?.ok) {
        addInp.value = '';
        toast(r.status === 'FRIENDS'
          ? `🎉 ${r.friend?.name || val} ile artık arkadaşsınız!`
          : `📩 ${r.target?.name || val} kişisine arkadaşlık isteği gönderildi`);
        await refreshAll(r.friend?.uid || r.target?.uid || activePeerId, true);
      } else {
        toast(r?.error || 'Kullanıcı bulunamadı');
      }
    },
  }, '➕ İstek Gönder');
  addInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') addBtn.click(); });

  let dmSearchQuery = '';
  const getMutedDmPeers = () => {
    try { return new Set(JSON.parse(localStorage.getItem('vortex_dm_muted_v1') || '[]')); } catch (_) { return new Set(); }
  };
  const toggleMuteDmPeer = (peerUid) => {
    const s = getMutedDmPeers();
    const k = String(peerUid || '');
    if (!k) return false;
    let muted = false;
    if (s.has(k)) { s.delete(k); muted = false; } else { s.add(k); muted = true; }
    try { localStorage.setItem('vortex_dm_muted_v1', JSON.stringify(Array.from(s))); } catch (_) {}
    return muted;
  };
  const applyDmSearchFilter = () => {
    msgListEl.querySelectorAll('.wl-dm-bubble').forEach((rowEl) => {
      const txt = String(rowEl.textContent || '').toLowerCase();
      rowEl.style.display = (!dmSearchQuery || txt.includes(dmSearchQuery)) ? '' : 'none';
    });
  };
  const dmSearchInp = h('input', {
    class: 'input',
    placeholder: '🔍 Mesajlarda ara...',
    style: { width: '150px', height: '36px', fontSize: '.8rem' },
    oninput: () => {
      dmSearchQuery = dmSearchInp.value.trim().toLowerCase();
      applyDmSearchFilter();
    },
  });
  const openHubBtn = h('button', {
    type: 'button',
    class: 'btn sm',
    onclick: () => {
      dmModal?.close?.();
      window.vortexOpenFriendsModal?.(null, 'search');
    },
  }, '🔎 Rehber');
  topBarWrap.classList.add('wl-dm-topbar');
  topBarWrap.append(
    h('div', { class: 'wl-dm-topbar-row' }, addInp, addBtn),
    h('div', { class: 'wl-dm-topbar-row' }, dmSearchInp, openHubBtn),
  );

  const dmInp = h('input', {
    class: 'input',
    id: 'wl-dm-message-input',
    placeholder: 'Mesaj yaz... (Enter ile gönder)',
    style: { flex: '1', height: '40px' },
  });

  const emitTyping = () => {
    if (!activePeerId || !activeDmMeta.canMessage) return;
    const now = Date.now();
    if (now - lastTypingSentAt < 2500) return;
    lastTypingSentAt = now;
    api('/api/rave/social/dm', {
      method: 'POST',
      body: { uid: myUid, peerId: activePeerId, action: 'typing' },
    }).catch(() => {});
  };
  dmInp.addEventListener('input', emitTyping);

  const setReply = (msg) => {
    replyTarget = msg ? { id: msg.id, fromName: msg.fromName || 'İzleyici', text: String(msg.text || '').slice(0, 90) } : null;
    if (!replyTarget) {
      replyBarEl.style.display = 'none';
      replyBarEl.replaceChildren();
      return;
    }
    replyBarEl.style.display = 'flex';
    replyBarEl.replaceChildren(
      h('span', { style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `↩ ${replyTarget.fromName}: "${replyTarget.text}"`),
      h('button', { type: 'button', class: 'btn sm', style: { padding: '2px 7px', fontSize: '.7rem' }, onclick: () => setReply(null) }, '✕')
    );
    dmInp.focus();
  };

  const sendDmNow = async (extra = {}) => {
    if (!activePeerId) return;
    const txt = (extra.text !== undefined ? extra.text : dmInp.value).trim();
    if (!txt && !extra.audioNote && !extra.roomInvite && !extra.roomInviteCard) return;
    if (extra.text === undefined) dmInp.value = '';
    const replyPayload = replyTarget;
    setReply(null);
    try {
      const r = await api('/api/rave/social/dm', {
        method: 'POST',
        body: {
          uid: myUid,
          fromName: me.name || 'İzleyici',
          color: me.color || '#27dcc8',
          peerId: activePeerId,
          text: txt,
          replyTo: replyPayload,
          ...extra,
        },
      });
      if (r?.ok) {
        activeMessages = r.messages || [];
        lastRenderSig = '';
        await refreshAll(activePeerId, true);
      } else {
        toast(r?.error || 'Mesaj gönderilemedi');
      }
    } catch (e) {
      toast(Number(e?.status) === 403
        ? (e?.data?.error || 'Karşılıklı arkadaş olmadan mesaj gönderilemez')
        : humanApiError(e, 'Mesaj gönderilemedi.', 'Özel mesajlaşma servisi şu an kenar sunucuda kullanılamıyor.'));
    }
  };
  dmInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendDmNow(); });

  let dmVoiceRec = null;
  let isRecordingDmVoice = false;
  const joinRoomById = (rid, autoCall = false, rawUrl = '') => {
    if (!rid && !rawUrl) return;
    dmVoiceRec?.stop?.(false);
    dmVoiceRec = null;
    isRecordingDmVoice = false;
    dmModal?.close?.();
    let navTarget = `/mesh/${encodeURIComponent(rid)}`;
    if (rawUrl) {
      const cleanHash = String(rawUrl).replace(/^https?:\/\/[^/]+/i, '').replace(/^\/?#/, '');
      if (cleanHash.startsWith('/mesh/')) navTarget = cleanHash;
    }
    if (autoCall && !navTarget.includes('autocall=1')) {
      navTarget += (navTarget.includes('?') ? '&' : '?') + 'autocall=1';
    }
    if (typeof window.vortexNavigate === 'function') window.vortexNavigate(navTarget);
    else window.location.href = `/#${navTarget}`;
  };

  const renderParts = (forceScroll = false) => {
    requestsWrap.replaceChildren();
    if (socialData.requests?.length) {
      requestsWrap.append(h('div', { class: 'rave-friend-requests-bar' },
        h('div', { style: { fontSize: '.76rem', fontWeight: '800', color: '#a5b4fc' } }, `🔔 Bekleyen Arkadaşlık İstekleri (${socialData.requests.length})`),
        ...socialData.requests.map((req) => {
          const reqName = String(req.fromName || req.name || req.displayName || 'Kullanıcı').trim() || 'Kullanıcı';
          const reqHandle = String(req.fromHandle || req.handle || '@uye').trim() || '@uye';
          return h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '.81rem' } },
            avatar({ name: reqName, color: req.color, avatarUrl: req.avatarUrl }, 28),
            h('span', {}, `${reqName} (${reqHandle})`)),
          h('div', { style: { display: 'flex', gap: '6px' } },
            h('button', {
              type: 'button',
              class: 'btn primary sm',
              onclick: async () => {
                const r = await updateFriendAction('accept', { requestId: req.id, targetUid: req.fromUid });
                if (!r?.ok) { toast(r?.error || 'İstek kabul edilemedi.'); return; }
                toast(`🎉 ${reqName} ile artık karşılıklı arkadaşsınız!`);
                await refreshAll(req.fromUid || activePeerId, true);
              },
            }, '✓ Kabul Et'),
            h('button', {
              type: 'button',
              class: 'btn sm',
              onclick: async () => {
                const r = await updateFriendAction('decline', { requestId: req.id, targetUid: req.fromUid });
                if (!r?.ok) { toast(r?.error || 'İstek reddedilemedi.'); return; }
                await refreshAll(activePeerId, true);
              },
            }, '✕ Reddet')));
        })));
    }

    const friends = socialData.friends || [];
    threadsCol.replaceChildren(...(friends.length ? friends.map((fr) => {
      const isAct = fr.uid === activePeerId;
      const th = (socialData.threads || []).find((t) => t.peer?.uid === fr.uid);
      const unread = Number(th?.unreadCount || fr.unread || 0);
      const pState = fr.presenceState || (fr.online ? 'online' : 'offline');
      return h('button', {
        type: 'button',
        class: `dm-thread-item wl-dm-thread-item ${isAct ? 'on active' : ''}`,
        onclick: () => { lastRenderSig = ''; refreshAll(fr.uid, true); },
      },
      h('div', { style: { position: 'relative', flexShrink: '0' } },
        avatar(fr, 36),
        h('span', { class: `wl-pres-dot is-${pState}` })),
      h('div', { style: { flex: '1', minWidth: '0' } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' } },
          h('strong', { style: { fontSize: '.82rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, `${fr.bestFriend ? '⭐ ' : ''}${fr.name}`),
          unread > 0 ? h('span', { class: 'wl-dm-unread-pill' }, String(unread)) : null),
        h('div', { class: `wl-dm-pres-line is-${pState}` },
          pState === 'watching' && fr.mediaTitle ? `🎬 ${fr.mediaTitle}` : (pState === 'online' ? '🟢 Çevrimiçi' : (pState === 'idle' ? '🌙 Uzakta' : `⚫ ${fr.lastSeenLabel || 'Çevrimdışı'}`))),
        h('div', { style: { fontSize: '.71rem', color: 'rgba(255,255,255,0.52)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, th?.lastMessage?.text || 'Mesaj gönder...')));
    }) : [
      h('div', { style: { padding: '14px 8px', fontSize: '.78rem', color: 'rgba(255,255,255,0.55)', textAlign: 'center' } }, 'Henüz onaylı arkadaşın yok. Yukarıdan @kullaniciadi ile istek gönder ✨'),
    ]));

    const activePeer = friends.find((f) => f.uid === activePeerId) || activeDmMeta.peer || null;
    peerHeaderEl.replaceChildren();
    composerWrap.replaceChildren();
    typingBarEl.style.display = activeDmMeta.peerTyping && activePeer ? 'flex' : 'none';
    if (activeDmMeta.peerTyping && activePeer) {
      typingBarEl.textContent = `💬 ${activePeer.name} yazıyor...`;
    }

    if (!activePeer) {
      msgListEl.replaceChildren(h('div', { class: 'wl-dm-empty-placeholder' },
        h('div', { style: { fontSize: '1.8rem' } }, '💬'),
        h('strong', {}, 'Özel Mesajlaşma & Oda Davetleri'),
        h('span', {}, 'Bir arkadaşını seç veya yukarıdan @kullaniciadi yazarak arkadaşlık isteği gönder.')));
      return;
    }

    const pState = activePeer.presenceState || (activePeer.online ? 'online' : 'offline');
    const expOn = Number(activeDmMeta.settings?.expirySec || 0) > 0;
    peerHeaderEl.append(
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '9px', minWidth: '0' } },
        h('div', { style: { position: 'relative', flexShrink: '0' } },
          avatar(activePeer, 36),
          h('span', { class: `wl-pres-dot is-${pState}` })),
        h('div', { style: { minWidth: '0' } },
          h('strong', { style: { fontSize: '.86rem', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${activePeer.name} (@${String(activePeer.handle || 'uye').replace(/^@+/, '')})`),
          h('div', { class: `wl-dm-pres-line is-${pState}` },
            pState === 'watching' && activePeer.mediaTitle
              ? `🎬 ${activePeer.mediaTitle} izliyor`
              : (pState === 'online' ? '🟢 Şu an çevrimiçi' : (pState === 'idle' ? '🌙 Uzakta' : `⚫ Çevrimdışı · ${activePeer.lastSeenLabel || 'Son görülme yakın zamanda'}`))))),
      h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', alignItems: 'center' } },
        (() => {
          const isMutedPeer = getMutedDmPeers().has(String(activePeer.uid || activePeer.id || ''));
          return h('button', {
            type: 'button',
            class: 'btn sm',
            title: isMutedPeer ? 'DM Bildirimlerini Aç' : 'Bu Kişinin DM Bildirimlerini Sustur',
            onclick: (ev) => {
              const nowMuted = toggleMuteDmPeer(activePeer.uid || activePeer.id);
              ev.currentTarget.textContent = nowMuted ? '🔕 Susturuldu' : '🔔 Sustur';
              toast(nowMuted ? `🔕 ${activePeer.name} susturuldu` : `🔔 ${activePeer.name} bildirimleri açıldı`);
            },
          }, isMutedPeer ? '🔕 Susturuldu' : '🔔 Sustur');
        })(),
        pState === 'watching' && activePeer.roomId ? h('button', {
          type: 'button',
          class: 'btn primary sm',
          onclick: () => joinRoomById(activePeer.roomId),
        }, '▶ Odasına Katıl') : null,
        activeDmMeta.canMessage ? h('button', {
          type: 'button',
          class: 'btn sm',
          id: 'btn-dm-voice-call',
          title: 'Sesli Arama Başlat',
          style: { background: 'rgba(34,197,94,0.18)', color: '#4ade80', border: '1px solid rgba(34,197,94,0.42)' },
          onclick: async () => {
            try {
              let callRoomId = state.mesh?.id || '';
              let callRoomName = state.mesh?.name || `${me.name || 'Watchlivo'} · Sesli Arama`;
              if (!callRoomId) {
                let cid = '';
                try {
                  cid = sessionStorage.getItem('vortex_cid') || ('h_' + Math.random().toString(36).slice(2, 10));
                  sessionStorage.setItem('vortex_cid', cid);
                } catch (_) {}
                const cr = await api('/api/rooms/create', {
                  method: 'POST',
                  body: { name: callRoomName, privacy: 'friends', creator: me.name || 'Üye', creatorId: myUid, clientId: cid },
                });
                callRoomId = cr?.id || cr?.room?.id || '';
                try {
                  if (callRoomId && cr?.clientToken) sessionStorage.setItem('vortex_ct_' + callRoomId, cr.clientToken);
                  if (callRoomId && (cr?.clientId || cid)) sessionStorage.setItem('vortex_creator_' + callRoomId, cr?.clientId || cid);
                  if (callRoomId && cr?.room?.syncToken) sessionStorage.setItem('vortex_st_' + callRoomId, cr.room.syncToken);
                } catch (_) {}
              }
              if (!callRoomId) {
                toast('Sesli arama odası oluşturulamadı');
                return;
              }
              const callSyncTok = state.mesh?.syncToken || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('vortex_st_' + callRoomId) : '') || '';
              const callUrl = `/#/mesh/${encodeURIComponent(callRoomId)}?autocall=1${callSyncTok && callSyncTok.length < 6000 ? '&r_tok=' + encodeURIComponent(callSyncTok) : ''}`;
              await sendDmNow({
                text: `📞 ${me.name || 'Arkadaşın'} seni sesli aramaya çağırıyor!`,
                roomInvite: callRoomId,
                roomInviteCard: { roomId: callRoomId, roomName: callRoomName, mediaTitle: '📞 Canlı Sesli Arama', url: callUrl },
              });
              toast(`📞 ${activePeer.name} aranıyor...`);
              joinRoomById(callRoomId, true, callUrl);
            } catch (_) {
              toast('Sesli arama başlatılamadı');
            }
          },
        }, '📞 Sesli Ara') : null,
        activeDmMeta.canMessage ? h('button', {
          type: 'button',
          class: 'btn sm',
          title: 'El Salla (Anlık Bildirim)',
          onclick: async () => {
            const r = await sendRoomInvite(activePeer.uid, 'poke');
            if (r?.ok) toast(`👋 ${activePeer.name} kişisine el salladın!`);
            else toast(r?.error || 'El sallama gönderilemedi.');
          },
        }, '👋') : null,
        activeDmMeta.canMessage && state.mesh?.id ? h('button', {
          type: 'button',
          class: 'btn sm',
          style: { background: 'rgba(39,220,200,0.16)', color: '#5eead4', border: '1px solid rgba(39,220,200,0.38)' },
          onclick: async () => {
            const r = await sendRoomInvite(activePeer.uid, 'send');
            if (r?.ok) {
              toast(`📩 ${activePeer.name} odana davet edildi!`);
              await refreshAll(activePeer.uid, true);
            } else {
              toast(r?.error || 'Oda daveti gönderilemedi.');
            }
          },
        }, '📩 Odaya Davet') : null,
        activeDmMeta.canMessage ? h('button', {
          type: 'button',
          class: 'btn sm',
          title: 'Kaybolan Mesaj Süresi (Kalıcı / 24 Saat)',
          style: { fontSize: '.71rem', opacity: expOn ? '1' : '.75', borderColor: expOn ? '#fbbf24' : '' },
          onclick: async () => {
            const nextSec = expOn ? 0 : 86400;
            try {
              const r = await api('/api/rave/social/dm', { method: 'POST', body: { uid: myUid, peerId: activePeer.uid, action: 'settings', expirySec: nextSec } });
              if (r?.ok === false) { toast(r?.error || 'Ayar güncellenemedi.'); return; }
              toast(nextSec ? '⏱️ 24 saatlik kaybolan mesaj modu açıldı' : '∞ Mesajlar kalıcı moda alındı');
              lastRenderSig = '';
              await refreshAll(activePeer.uid, false);
            } catch (e) {
              toast(humanApiError(e, 'Ayar güncellenemedi.'));
            }
          },
        }, expOn ? '⏱️ 24s' : '∞') : null,
        activePeer.uid ? h('button', {
          type: 'button',
          class: 'btn sm danger',
          title: 'Kullanıcıyı Engelle',
          onclick: async () => {
            const r = await updateFriendAction('block', { targetUid: activePeer.uid, targetName: activePeer.name });
            if (!r?.ok) { toast(r?.error || 'Kullanıcı engellenemedi.'); return; }
            toast(`🚫 ${activePeer.name} engellendi`);
            activePeerId = '';
            lastRenderSig = '';
            await refreshAll('', true);
          },
        }, '🚫 Engelle') : null)
    );

    if (!activeDmMeta.canMessage) {
      if ((dmUnavailable || dmErrorMsg) && !activeMessages.length) {
        msgListEl.replaceChildren(h('div', { class: 'wl-dm-empty-placeholder' },
          h('div', { style: { fontSize: '1.9rem' } }, '⚠️ '),
          h('strong', {}, 'Özel Mesajlaşma Geçici Olarak Kullanılamıyor '),
          h('span', {}, dmErrorMsg || 'Özel mesaj servisine şu an ulaşılamıyor, lütfen biraz sonra tekrar deneyin.')));
        return;
      }
      const fSt = activeDmMeta.friendState || 'NONE';
      msgListEl.replaceChildren(h('div', { class: 'wl-dm-empty-placeholder non-friend-placeholder' },
        h('div', { style: { fontSize: '1.9rem' } }, '🔒'),
        h('strong', {}, 'Karşılıklı Arkadaş Onayı Gerekli'),
        h('span', {}, fSt === 'OUTGOING_PENDING'
          ? `${activePeer.name} kişisine arkadaşlık isteği gönderdin. Onayladığında mesajlaşma ve oda daveti açılacak.`
          : fSt === 'INCOMING_PENDING'
            ? `${activePeer.name} sana arkadaşlık isteği gönderdi! Hemen kabul ederek sohbete başlayabilirsin.`
            : `${activePeer.name} ile mesajlaşmak ve birbirinizi odaya davet etmek için önce arkadaşlık isteği gönderin.`),
        fSt === 'INCOMING_PENDING'
          ? h('button', {
              type: 'button',
              class: 'btn primary',
              onclick: async () => {
                const r = await updateFriendAction('accept', { targetUid: activePeer.uid });
                if (!r?.ok) { toast(r?.error || 'İstek kabul edilemedi.'); return; }
                toast(`🎉 ${activePeer.name} ile artık arkadaşsınız!`);
                lastRenderSig = '';
                await refreshAll(activePeer.uid, true);
              },
            }, '✓ Arkadaşlık İsteğini Kabul Et')
          : fSt === 'OUTGOING_PENDING'
            ? h('span', { class: 'wl-verified-pill' }, '⏳ Onay Bekleniyor')
            : h('button', {
                type: 'button',
                class: 'btn primary',
                onclick: async () => {
                  const r = await sendFriendRequest(activePeer.uid);
                  if (r?.ok) {
                    toast(`📩 ${activePeer.name} kişisine istek gönderildi!`);
                    lastRenderSig = '';
                    await refreshAll(activePeer.uid, false);
                  } else {
                    toast(r?.error || 'İstek gönderilemedi.');
                  }
                },
              }, '➕ Arkadaşlık İsteği Gönder')));
      return;
    }

    dmInp.placeholder = `${activePeer.name} kişisine mesaj yaz...`;
    const dmVoiceBtn = h('button', {
      type: 'button',
      class: 'btn sm wl-dm-mic-btn',
      id: 'btn-dm-voice-rec',
      title: 'Sesli Mesaj Gönder',
      style: { minWidth: '40px', height: '40px', padding: '0 10px' },
      onclick: async () => {
        if (dmVoiceRec) {
          dmVoiceRec.stop(true);
          return;
        }
        const handle = await startUniversalVoiceRecorder({
          maxSeconds: 24,
          apiFn: api,
          onTick: (sec) => {
            dmVoiceBtn.textContent = `🔴 0:${String(sec).padStart(2, '0')}`;
          },
          onFinish: async (audioNote) => {
            dmVoiceRec = null;
            isRecordingDmVoice = false;
            dmVoiceBtn.classList.remove('recording');
            dmVoiceBtn.textContent = '🎙️';
            if (!root.isConnected) return;
            await sendDmNow({ text: '', audioNote });
          },
          onError: (msg) => {
            dmVoiceRec = null;
            isRecordingDmVoice = false;
            dmVoiceBtn.classList.remove('recording');
            dmVoiceBtn.textContent = '🎙️';
            toast(msg || 'Mikrofon izni gerekli');
          },
        });
        if (handle) {
          dmVoiceRec = handle;
          isRecordingDmVoice = true;
          dmVoiceBtn.classList.add('recording');
          dmVoiceBtn.textContent = '🔴 0:00';
        }
      },
    }, '🎙️');
    composerWrap.append(
      dmInp,
      dmVoiceBtn,
      h('button', { type: 'button', class: 'btn primary', onclick: () => sendDmNow() }, 'Gönder ➤')
    );

    msgListEl.replaceChildren(...(activeMessages.length ? activeMessages.map((m) => {
      const isMe = m.fromUid === myUid;
      const card = m.roomInviteCard || (m.roomInvite ? { roomId: m.roomInvite, roomName: `Oda #${m.roomInvite}` } : null);
      const isVoiceCallCard = Boolean(card?.mediaTitle && String(card.mediaTitle).includes('Sesli Arama'));
      const vnPlayer = m.audioNote ? buildUniversalAudioNotePlayer(m.audioNote, { h, toast }) : null;
      const reactions = m.reactions && typeof m.reactions === 'object' ? Object.entries(m.reactions).filter(([, arr]) => Array.isArray(arr) && arr.length > 0) : [];
      return h('div', { class: `wl-dm-bubble ${isMe ? 'is-me' : 'is-peer'}` },
        h('div', { class: 'wl-dm-bubble-meta' },
          h('strong', { style: { color: isMe ? '#5eead4' : (m.color || '#a5b4fc') } }, isMe ? 'Sen' : (m.fromName || activePeer.name)),
          h('span', {}, [m.time || '', isMe ? (m.readAt ? ' · ✓✓' : ' · ✓') : ''].join(''))),
        m.replyTo ? h('div', { class: 'wl-dm-reply-quote' }, `↩ ${m.replyTo.fromName || ''}: ${m.replyTo.text || ''}`) : null,
        m.text ? h('div', { class: 'wl-dm-bubble-text' }, m.text) : null,
        vnPlayer,
        card?.roomId ? h('div', { class: 'wl-dm-invite-card' },
          (card.poster || card.mediaPoster) ? h('img', { src: card.poster || card.mediaPoster, alt: '', class: 'wl-dm-invite-poster' }) : h('div', { class: 'wl-dm-invite-icon' }, isVoiceCallCard ? '📞' : '🎬'),
          h('div', { style: { flex: '1', minWidth: '0' } },
            h('strong', { style: { display: 'block', fontSize: '.8rem', color: '#fff' } }, card.mediaTitle || card.roomName || 'Canlı Sinema Odası'),
            h('span', { style: { fontSize: '.71rem', color: 'rgba(255,255,255,0.65)' } }, `${card.roomName || 'Watchlivo Odası'} · ${isVoiceCallCard ? 'Ses Kanalı' : 'Canlı İzleme'}`)),
          h('button', { type: 'button', class: 'btn primary sm', onclick: () => joinRoomById(card.roomId, isVoiceCallCard, card.url || '') }, isVoiceCallCard ? '📞 Katıl' : '▶ Katıl')) : null,
        reactions.length ? h('div', { class: 'wl-dm-reactions-row' },
          ...reactions.map(([emo, uids]) => h('button', {
            type: 'button',
            class: `wl-dm-react-chip ${uids.includes(myUid) ? 'on' : ''}`,
            onclick: async () => {
              try {
                const r = await api('/api/rave/social/dm', { method: 'POST', body: { uid: myUid, peerId: activePeer.uid, action: 'react', messageId: m.id, emoji: emo } });
                if (r?.ok === false) { toast(r?.error || 'Tepki gönderilemedi.'); return; }
                lastRenderSig = '';
                await refreshAll(activePeer.uid, false);
              } catch (e) {
                toast(humanApiError(e, 'Tepki gönderilemedi.'));
              }
            },
          }, `${emo} ${uids.length}`))) : null,
        h('div', { class: 'wl-dm-bubble-actions' },
          ...['❤️', '😂', '🔥', '🍿'].map((emo) => h('button', {
            type: 'button',
            class: 'wl-dm-mini-act',
            onclick: async () => {
              try {
                const r = await api('/api/rave/social/dm', { method: 'POST', body: { uid: myUid, peerId: activePeer.uid, action: 'react', messageId: m.id, emoji: emo } });
                if (r?.ok === false) { toast(r?.error || 'Tepki gönderilemedi.'); return; }
                lastRenderSig = '';
                await refreshAll(activePeer.uid, false);
              } catch (e) {
                toast(humanApiError(e, 'Tepki gönderilemedi.'));
              }
            },
          }, emo)),
          h('button', { type: 'button', class: 'wl-dm-mini-act', title: 'Yanıtla', onclick: () => setReply(m) }, '↩'),
          isMe ? h('button', {
            type: 'button',
            class: 'wl-dm-mini-act',
            title: 'Mesajı Sil',
            onclick: async () => {
              try {
                const r = await api('/api/rave/social/dm', { method: 'POST', body: { uid: myUid, peerId: activePeer.uid, action: 'delete', messageId: m.id } });
                if (r?.ok === false) { toast(r?.error || 'Mesaj silinemedi.'); return; }
                lastRenderSig = '';
                await refreshAll(activePeer.uid, false);
              } catch (e) {
                toast(humanApiError(e, 'Mesaj silinemedi.'));
              }
            },
          }, '🗑️') : null));
    }) : [
      h('div', { class: 'wl-dm-empty-placeholder' }, `${activePeer.name} ile sohbet başlat veya bir odaya davet gönder 💬`),
    ]));

    if (dmSearchQuery) applyDmSearchFilter();

    if (forceScroll) {
      setTimeout(() => { msgListEl.scrollTop = msgListEl.scrollHeight; }, 20);
    }
  };

  const refreshAll = async (peerId = activePeerId, forceScroll = false, { isPoll = false } = {}) => {
    if (dmInFlight) {
      if (!isPoll || !pendingRefreshArgs) {
        pendingRefreshArgs = {
          peerId,
          forceScroll: Boolean(forceScroll || pendingRefreshArgs?.forceScroll),
          isPoll: Boolean(isPoll && !pendingRefreshArgs),
        };
      }
      return { nextDelay: 2800 };
    }
    dmInFlight = true;
    const reqSeq = ++dmReqSeq;
    let nextDelay = 2800;
    try {
      const targetPeerId = peerId || '';
      activePeerId = targetPeerId;
      if (!targetPeerId) {
        activeMessages = [];
        activeDmMeta = { canMessage: false, friendState: 'NONE', peerTyping: false, settings: { expirySec: 0 }, peer: null };
      }
      if (targetPeerId) {
        try {
          const d = await api(`/api/rave/social/dm?uid=${encodeURIComponent(myUid)}&peerId=${encodeURIComponent(targetPeerId)}`);
          if (reqSeq !== dmReqSeq || targetPeerId !== activePeerId) {
            return { nextDelay };
          }
          if (d?.pollingDisabled) {
            dmPollingStopped = true;
          }
          if (d?.ok) {
            dmConsec404 = 0;
            dmFailCount = 0;
            dmUnavailable = false;
            dmErrorMsg = '';
            activeMessages = d.messages || [];
            activeDmMeta = {
              canMessage: Boolean(d.canMessage),
              friendState: d.friendState || 'NONE',
              peerTyping: Boolean(d.peerTyping),
              settings: d.settings || { expirySec: 0 },
              peer: d.peer || null,
            };
            if (d.mode === 'cf-autonomous-edge') {
              nextDelay = 12000;
            }
          } else if (d && d.ok === false) {
            dmUnavailable = isEdgeUnavailable({ status: 200, data: d });
            dmErrorMsg = humanApiError({ status: 200, data: d }, 'Özel mesajlar yüklenemedi.', 'Özel mesajlaşma servisi şu an kenar sunucuda kullanılamıyor.');
            if (dmUnavailable) {
              dmConsec404 += 1;
              if (dmConsec404 >= 2) dmPollingStopped = true;
              nextDelay = 15000;
            }
          }
        } catch (err) {
          if (reqSeq !== dmReqSeq || targetPeerId !== activePeerId) {
            return { nextDelay };
          }
          const st = Number(err?.status || 0);
          dmUnavailable = isEdgeUnavailable(err);
          dmErrorMsg = humanApiError(err, 'Özel mesajlar yüklenemedi.', 'Özel mesajlaşma servisi şu an kenar sunucuda kullanılamıyor.');
          if (st === 404 || st === 501) {
            dmConsec404 += 1;
            if (dmConsec404 >= 2) dmPollingStopped = true;
            nextDelay = 15000;
          } else {
            dmFailCount += 1;
            nextDelay = Math.min(30000, 5000 * Math.pow(2, Math.min(3, dmFailCount - 1)));
          }
        }
      }
      try {
        const st = await syncSocialState(true);
        if (reqSeq !== dmReqSeq) return { nextDelay };
        if (st?.ok) socialData = st;
      } catch (_) {}
      if (reqSeq !== dmReqSeq) return { nextDelay };
      const sig = JSON.stringify([
        activePeerId,
        dmUnavailable,
        dmErrorMsg,
        activeDmMeta.canMessage,
        activeDmMeta.friendState,
        activeDmMeta.peerTyping,
        activeDmMeta.settings?.expirySec,
        (socialData.requests || []).length,
        (socialData.friends || []).map((f) => `${f.uid}:${f.presenceState}:${f.unread || 0}`),
        (socialData.threads || []).map((t) => `${t.peer?.uid}:${t.unreadCount || 0}:${t.lastMessage?.id || ''}`),
        activeMessages.map((m) => `${m.id}:${m.readAt || 0}:${JSON.stringify(m.reactions || {})}`),
      ]);
      const isPlayingDmAudio = isAnyVoiceNotePlaying() || Array.from(msgListEl.querySelectorAll('audio')).some((el) => !el.paused);
      if ((sig !== lastRenderSig || forceScroll) && !isRecordingDmVoice && !isPlayingDmAudio) {
        const hadFocus = document.activeElement === dmInp;
        lastRenderSig = sig;
        renderParts(forceScroll);
        if (hadFocus && dmInp.isConnected) dmInp.focus();
      }
    } finally {
      dmInFlight = false;
      if (pendingRefreshArgs && root.isConnected) {
        const nextArgs = pendingRefreshArgs;
        pendingRefreshArgs = null;
        queueMicrotask(() => {
          if (root.isConnected) refreshAll(nextArgs.peerId, nextArgs.forceScroll, { isPoll: nextArgs.isPoll });
        });
      }
    }
    return { nextDelay };
  };

  const rightCol = h('div', { class: 'wl-dm-right-col' },
    peerHeaderEl,
    msgListEl,
    typingBarEl,
    replyBarEl,
    composerWrap
  );
  root.append(topBarWrap, requestsWrap, h('div', { class: 'wl-dm-split' }, threadsCol, rightCol));

  const cleanupDmModal = () => {
    _activeDmModal = null;
    dmPollingStopped = true;
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    if (dmVisHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', dmVisHandler);
      dmVisHandler = null;
    }
    if (dmVoiceRec) {
      try { dmVoiceRec.stop(false); } catch (_) {}
      dmVoiceRec = null;
    }
    isRecordingDmVoice = false;
    stopActiveVoiceNoteGlobal();
  };

  msgListEl.replaceChildren(h('div', { class: 'wl-dm-empty-placeholder' }, '⏳ Mesajlar yükleniyor...'));

  dmModal = popup({
    title: '💬 Özel Mesajlar (DM) & Arkadaş Sohbeti',
    content: root,
    dismissable: true,
    wide: true,
    onClose: cleanupDmModal,
    options: [{ label: 'Kapat', class: 'btn' }],
  });
  _activeDmModal = dmModal;

  await refreshAll(activePeerId, true);

  const scheduleNextDmPoll = (delayMs = 2800) => {
    clearTimeout(pollTimer);
    if (dmPollingStopped || !root.isConnected) return;
    pollTimer = setTimeout(async () => {
      if (dmPollingStopped || !root.isConnected) {
        cleanupDmModal();
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) {
        scheduleNextDmPoll(15000);
        return;
      }
      const res = await refreshAll(activePeerId, false, { isPoll: true }).catch(() => ({ nextDelay: 10000 }));
      scheduleNextDmPoll(res?.nextDelay || 2800);
    }, delayMs);
  };
  if (typeof document !== 'undefined') {
    dmVisHandler = () => {
      if (!dmPollingStopped && root.isConnected && !document.hidden) {
        scheduleNextDmPoll(150);
      }
    };
    document.addEventListener('visibilitychange', dmVisHandler);
  }
  scheduleNextDmPoll(2800);
}

// ============================================================================
// RAVE.IO PARITY: Moderation & Abuse Report Modal (ReportPopUp)
// ============================================================================
export function openReportModal({ targetType = 'room', targetId = '', targetLabel = '' } = {}) {
  const reasons = [
    'Spam veya yanıltıcı bağlantı',
    'Taciz, küfür veya nefret söylemi',
    'İzinsiz +18 / Yetişkin içerik',
    'Telif veya bozuk yayın suistimali',
  ];
  let selectedReason = reasons[0];
  const detailsInp = h('textarea', {
    class: 'input',
    rows: '3',
    placeholder: 'Ek açıklama (isteğe bağlı)...',
    style: { width: '100%', resize: 'vertical', marginTop: '6px' },
  });
  const reasonWrap = h('div', { class: 'ReportPopUp__report-reasons', style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
    ...reasons.map((rText) => h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '.85rem', padding: '6px 8px', borderRadius: '8px', background: 'rgba(255,255,255,0.04)' } },
      h('input', {
        type: 'radio',
        name: 'rave_report_reason',
        checked: rText === selectedReason ? 'checked' : null,
        onchange: () => { selectedReason = rText; },
      }),
      h('span', {}, rText))));

  const modal = popup({
    title: `🚩 Bildir / Şikayet Et (${targetLabel || targetId || targetType})`,
    content: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 'min(420px, 86vw)' } },
      h('div', { style: { fontSize: '.8rem', color: 'rgba(255,255,255,0.68)' } }, 'Bildiriminiz Rave/Watchlivo moderasyon ekibi tarafından incelenecektir:'),
      reasonWrap,
      detailsInp),
    options: [
      { label: 'İptal', class: 'btn' },
      {
        label: '🚩 Şikayeti Gönder',
        class: 'btn primary',
        action: async () => {
          try {
            const r = await api('/api/rave/report', {
              method: 'POST',
              body: {
                targetType,
                targetId: targetId || state.mesh?.id || 'general',
                reason: selectedReason,
                details: detailsInp.value.trim(),
                reporter: state.self?.name || 'İzleyici',
              },
            });
            if (r?.ok === false) {
              throw Object.assign(new Error(r.error || 'report_failed'), { status: 503, data: r });
            }
            toast('✓ Bildiriminiz moderasyon ekibine iletildi. Teşekkürler!');
          } catch (e) {
            if (isEdgeUnavailable(e)) {
              toast('⚠️ Şikayet servisi şu an kullanılamıyor. Acil bildirimler için iletişim e-postasını kullanabilirsiniz.', 4000);
            } else {
              toast(humanApiError(e, '⚠️ Bildirim gönderilemedi, lütfen tekrar deneyin.'));
              return true;
            }
          }
          modal?.close?.();
        },
      },
    ],
  });
}

// ============================================================================
// RAVE.IO PARITY: WebGL GLSL SDF Fire & Heat-Wave Shader Badge
// ============================================================================
export function attachFireShader(canvas) {
  if (!canvas || canvas.__fireAttached) return;
  canvas.__fireAttached = true;
  const ctx2d = canvas.getContext('2d');
  let t = 0;
  const tick = () => {
    if (!canvas.isConnected) return;
    t += 0.08;
    const w = canvas.width || 120;
    const hgt = canvas.height || 32;
    if (ctx2d) {
      ctx2d.clearRect(0, 0, w, hgt);
      const grad = ctx2d.createLinearGradient(0, hgt, w, 0);
      grad.addColorStop(0, `rgba(255, 69, 0, ${0.45 + 0.2 * Math.sin(t)})`);
      grad.addColorStop(0.5, `rgba(255, 140, 0, ${0.4 + 0.2 * Math.cos(t * 1.3)})`);
      grad.addColorStop(1, `rgba(255, 215, 0, ${0.35 + 0.2 * Math.sin(t * 1.7)})`);
      ctx2d.strokeStyle = grad;
      ctx2d.lineWidth = 2.2;
      ctx2d.strokeRect(1.5, 1.5, w - 3, hgt - 3);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

if (typeof window !== 'undefined') {
  window.vortexOpenDmModal = openDmModal;
  window.vortexOpenReportModal = openReportModal;
  window.vortexAttachFireShader = attachFireShader;
}


// ============================================================================
// PUBLIC / ROOM PARTICIPANT PROFILE CARD VIEWER (Respects hideWatching & hideFriends)
// ============================================================================
export function openUserProfileModal(targetUser) {
  if (!targetUser) return;
  const me = state.self || loadProfile() || {};
  const targetCleanHandle = String(targetUser.handle || '').replace(/^@+/, '').trim().toLowerCase();
  const meCleanHandle = String(me.handle || '').replace(/^@+/, '').trim().toLowerCase();
  const isMe = Boolean(
    (targetUser.id && (targetUser.id === state.clientId || targetUser.id === me.id)) ||
    (targetUser.uid && me.uid && targetUser.uid === me.uid) ||
    (targetCleanHandle && meCleanHandle && targetCleanHandle === meCleanHandle)
  );
  if (isMe) {
    profileSetup({ current: me, initialTab: 'account', dismissable: true });
    return;
  }
  const root = h('div', { class: 'wl-auth-modal', style: { width: '100%' } });
  let userModal = null;
  const needsHydration = Boolean(
    targetCleanHandle &&
    !targetUser.uid &&
    !targetUser.bio &&
    targetUser.watchMinutes === undefined &&
    !targetUser.friendsPreview
  );

  const renderProfileCard = (u, isLoading = false) => {
    const uName = u.name || 'İzleyici';
    const uHandle = normalizeHandle(u.handle || '', uName);
    const safeSocialUid = String(u.uid || (/^(u_wl_|guest_|u_)/i.test(String(u.id || '')) ? u.id : '') || '').trim();
    const uBio = String(u.bio || '').trim();
    const uStatusEmoji = u.statusEmoji || '🍿';
    const uStatusText = String(u.statusText || u.status || '').trim();
    const uHideWatching = asBool(u.hideWatching);
    const uHideFriends = asBool(u.hideFriends);
    const uMedal = u.medal || '🍿 İzleyici';
    const uMins = Math.max(0, Number(u.watchMinutes || 0));
    const inCurrentMesh = Boolean(state.mesh && Array.isArray(state.mesh.participants) && state.mesh.participants.some((p) =>
      (u.id && p.id === u.id) || (safeSocialUid && p.uid && p.uid === safeSocialUid)
    ));
    const activeMediaTitle = u.nowWatching || u.watchingRoom?.mediaTitle || u.mediaTitle || (inCurrentMesh ? (state.mesh?.media?.title || '') : '');
    const friendList = Array.isArray(u.friendsPreview) ? u.friendsPreview : [];

    root.replaceChildren(
      h('div', { class: 'wl-user-header' },
        avatar(u, 62, { online: Boolean(u.online || inCurrentMesh) }),
        h('div', { class: 'wl-user-meta', style: { flex: '1' } },
          h('div', { class: 'wl-user-title-row' },
            h('strong', {}, uName),
            h('span', { class: 'wl-verified-pill', style: { background: 'rgba(245,158,11,0.18)', color: '#fbbf24', borderColor: 'rgba(245,158,11,0.4)' } }, uMedal)),
          h('div', { class: 'wl-user-handle' }, `@${uHandle} · ⏱️ ${uMins} dk izleme`),
          (uStatusText || uStatusEmoji) ? h('div', {
            style: {
              display: 'inline-flex', alignItems: 'center', gap: '5px', marginTop: '4px',
              padding: '3px 9px', borderRadius: '99px', fontSize: '.74rem', fontWeight: '600',
              background: 'rgba(39,220,200,0.14)', border: '1px solid rgba(39,220,200,0.35)', color: '#5eead4',
            },
          }, `${uStatusEmoji} ${uStatusText || 'Odada aktif'}`) : null)),
      h('div', {
        style: {
          fontSize: '.82rem', color: 'rgba(255,255,255,0.88)', lineHeight: '1.45',
          background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: '11px', padding: '9px 11px',
        },
      }, isLoading ? '⏳ Profil bilgileri sunucudan yükleniyor...' : (uBio || 'Bu kullanıcı henüz biyografi eklemedi.')),
      uHideWatching
        ? h('div', {
            style: {
              padding: '8px 11px', borderRadius: '11px', background: 'rgba(255,255,255,0.03)',
              border: '1px dashed rgba(255,255,255,0.14)', fontSize: '.78rem', color: 'rgba(255,255,255,0.58)',
            },
          }, '🔒 Kullanıcı "Şu An İzliyor" durumunu gizledi.')
        : h('div', {
            style: {
              display: 'flex', alignItems: 'center', gap: '10px', padding: '9px 11px',
              borderRadius: '12px', background: 'linear-gradient(135deg, rgba(39,220,200,0.1), rgba(99,102,241,0.1))',
              border: '1px solid rgba(39,220,200,0.3)',
            },
          },
          h('span', { style: { fontSize: '1.2rem' } }, '🎬'),
          h('div', { style: { flex: '1', minWidth: '0' } },
            h('div', { style: { fontSize: '.68rem', fontWeight: '800', color: '#27dcc8', textTransform: 'uppercase' } }, 'ŞU AN İZLİYOR'),
            h('div', { style: { fontSize: '.84rem', fontWeight: '700', color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, activeMediaTitle || 'Lobide geziyor'))),
      uHideFriends
        ? h('div', {
            style: {
              padding: '8px 11px', borderRadius: '11px', background: 'rgba(255,255,255,0.03)',
              border: '1px dashed rgba(255,255,255,0.14)', fontSize: '.78rem', color: 'rgba(255,255,255,0.58)',
            },
          }, '🔒 Kullanıcı arkadaş listesini gizledi.')
        : h('div', {
            style: {
              padding: '9px 11px', borderRadius: '12px', background: 'rgba(255,255,255,0.035)',
              border: '1px solid rgba(255,255,255,0.08)',
            },
          },
          h('div', { style: { fontSize: '.76rem', fontWeight: '700', color: 'rgba(255,255,255,0.85)', marginBottom: '6px' } }, `👥 Arkadaşları (${friendList.length})`),
          friendList.length
            ? h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                friendList.map((f) => h('span', {
                  style: {
                    display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '3px 8px',
                    borderRadius: '99px', background: 'rgba(255,255,255,0.06)', fontSize: '.74rem',
                  },
                }, avatar(f, 18), f.name)))
            : h('div', { style: { fontSize: '.75rem', color: 'rgba(255,255,255,0.5)' } }, 'Açık arkadaş listesi boş.')),
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '4px', flexWrap: 'wrap' } },
        (() => {
          const matchedFriend = (state.social?.friends || []).find((f) =>
            (safeSocialUid && f.uid === safeSocialUid) ||
            (f.handle && normalizeHandle(f.handle) === uHandle)
          );
          const matchedOutReq = (state.social?.outgoingRequests || []).find((o) =>
            (safeSocialUid && o.toUid === safeSocialUid) ||
            (o.toHandle && normalizeHandle(o.toHandle) === uHandle)
          );
          const matchedInReq = (state.social?.requests || []).find((req) =>
            (safeSocialUid && req.fromUid === safeSocialUid) ||
            (req.fromHandle && normalizeHandle(req.fromHandle) === uHandle)
          );
          let targetUid = safeSocialUid || matchedFriend?.uid || matchedOutReq?.toUid || matchedInReq?.fromUid || '';
          let isMutual = Boolean(matchedFriend) || u.friendshipState === 'FRIENDS' || isFriend(u);
          let isPendingOut = Boolean(matchedOutReq) || u.friendshipState === 'OUTGOING_PENDING';
          let isPendingIn = Boolean(matchedInReq) || u.friendshipState === 'INCOMING_PENDING';
          const friendActionBtn = h('button', {
            type: 'button',
            class: `btn ${isMutual || isPendingOut ? '' : 'primary'}`,
            style: { flex: '1', justifyContent: 'center' },
            onclick: async (e) => {
              const btn = e.currentTarget;
              if (isMutual && targetUid) {
                const res = await updateFriendAction('remove', { targetUid });
                if (res?.ok !== false) {
                  isMutual = false;
                  isPendingOut = false;
                  btn.classList.add('primary');
                  btn.textContent = '👥 + Arkadaş Ekle';
                  toast(`${uName} arkadaş listesinden çıkarıldı`);
                } else {
                  toast(res?.error || 'Arkadaş listesinden çıkarılamadı.');
                }
                return;
              }
              if (isPendingOut && targetUid) {
                const res = await updateFriendAction('cancel', { targetUid });
                if (res?.ok !== false) {
                  isPendingOut = false;
                  isMutual = false;
                  btn.classList.add('primary');
                  btn.textContent = '👥 + Arkadaş Ekle';
                  toast('Arkadaşlık isteği geri çekildi');
                } else {
                  toast(res?.error || 'Arkadaşlık isteği geri çekilemedi.');
                }
                return;
              }
              if (isPendingIn && targetUid) {
                const res = await updateFriendAction('accept', { requestId: matchedInReq?.id, targetUid });
                if (res?.ok !== false) {
                  isPendingIn = false;
                  isMutual = true;
                  isPendingOut = false;
                  btn.classList.remove('primary');
                  btn.textContent = '✓ Arkadaşsınız';
                  toast(`🎉 ${uName} ile artık arkadaşsınız!`);
                } else {
                  toast(res?.error || 'İstek kabul edilemedi.');
                }
                return;
              }
              const r = await sendFriendRequest(targetUid || `@${uHandle}`);
              if (r?.ok) {
                if (r.friend?.uid || r.target?.uid) targetUid = r.friend?.uid || r.target?.uid || targetUid;
                isMutual = r.status === 'FRIENDS';
                isPendingOut = r.status !== 'FRIENDS';
                btn.classList.remove('primary');
                btn.textContent = isMutual ? '✓ Arkadaşsınız' : '⏳ Onay Bekleniyor';
                toast(isMutual ? `🎉 ${uName} ile artık arkadaşsınız!` : `📩 ${uName} kişisine arkadaşlık isteği gönderildi`);
              } else {
                toast(r?.error || 'İstek gönderilemedi');
              }
            },
          }, isMutual ? '✓ Arkadaşsınız' : (isPendingOut ? '⏳ Onay Bekleniyor' : (isPendingIn ? '✓ İsteği Kabul Et' : '👥 + Arkadaş Ekle')));
          return friendActionBtn;
        })(),
        state.mesh?.id ? h('button', {
          type: 'button',
          class: 'btn',
          style: { flex: '1', justifyContent: 'center', background: 'rgba(39,220,200,0.14)', border: '1px solid rgba(39,220,200,0.35)', color: '#5eead4' },
          onclick: async (e) => {
            const btn = e.currentTarget;
            const r = await sendRoomInvite(safeSocialUid || `@${uHandle}`, 'send');
            if (r?.ok) {
              btn.textContent = '✓ Odaya Davet Edildi';
              toast(`📩 ${uName} kişisine oda daveti gönderildi!`);
            } else {
              toast(r?.error || 'Davet gönderilemedi');
            }
          },
        }, '📩 Odaya Davet Et') : null,
        h('button', {
          type: 'button',
          class: 'btn',
          style: { flex: '1', justifyContent: 'center' },
          onclick: () => {
            userModal?.close?.();
            openDmModal(safeSocialUid || `@${uHandle}`);
          },
        }, '💬 Özel Mesaj'),
        h('button', {
          type: 'button',
          class: 'btn danger',
          style: { flex: '1', justifyContent: 'center' },
          onclick: async () => {
            const r = await updateFriendAction('block', { targetUid: safeSocialUid || `@${uHandle}`, targetName: uName });
            if (!r?.ok) { toast(r?.error || 'Kullanıcı engellenemedi.'); return; }
            toast(`🚫 ${uName} engellendi`);
            userModal?.close?.();
          },
        }, '🚫 Engelle'),
        h('button', {
          type: 'button',
          class: 'btn ghost',
          style: { flex: '1', justifyContent: 'center' },
          onclick: () => {
            userModal?.close?.();
            openReportModal({ targetType: 'user', targetId: safeSocialUid || u.id || uHandle, targetLabel: `${uName} (@${uHandle})` });
          },
        }, '🚩 Bildir'))
    );
  };

  renderProfileCard(targetUser, needsHydration);

  const initialName = targetUser.name || 'İzleyici';
  const initialHandle = normalizeHandle(targetUser.handle || '', initialName);
  userModal = popup({
    title: `${initialName} (@${initialHandle})`,
    dismissable: true,
    content: root,
    options: [{ label: 'Kapat' }],
  });

  if (needsHydration) {
    searchUsersServer(`@${targetCleanHandle}`).then((users) => {
      if (!root.isConnected) return;
      const match = Array.isArray(users)
        ? users.find((u) => String(u?.handle || '').replace(/^@+/, '').trim().toLowerCase() === targetCleanHandle)
        : null;
      if (match) {
        const hydrated = {
          ...targetUser,
          ...match,
          id: match.uid || targetUser.id,
          uid: match.uid || targetUser.uid,
          name: match.name || targetUser.name,
          handle: match.handle || targetUser.handle,
          avatar: match.avatarUrl || targetUser.avatar || '',
          nowWatching: match.watchingRoom?.mediaTitle || match.nowWatching || '',
          statusText: match.status || match.statusText || '',
        };
        renderProfileCard(hydrated, false);
        const titleEl = root.closest('.popup')?.querySelector('.popup-head h3, .popup-title');
        if (titleEl) {
          titleEl.textContent = `${hydrated.name || 'İzleyici'} (@${normalizeHandle(hydrated.handle || '', hydrated.name || '')})`;
        }
      } else {
        renderProfileCard(targetUser, false);
      }
    }).catch(() => {
      if (root.isConnected) renderProfileCard(targetUser, false);
    });
  }
}
if (typeof window !== 'undefined') {
  window.vortexOpenUserProfile = openUserProfileModal;
}
export async function syncGoogleYoutubeOAuth(expectedPassword = '', expectedEmail = '') {
  if (isEmbeddedInAppWebView()) {
    throw new Error('Google güvenliği uygulama içi tarayıcıdan girişe izin vermez. Lütfen Chrome veya Safari ile açın.');
  }
  const cleanPw = String(expectedPassword || '').trim();
  const cleanEmail = String(expectedEmail || '').trim().toLowerCase();
  const fb = (_resolvedFb?.auth && _resolvedFb?.signInWithPopup) ? _resolvedFb : await getFirebaseAuth();
  if (!fb?.auth || !fb?.GoogleAuthProvider || !fb?.signInWithPopup) {
    throw new Error('Google kimlik doğrulama modülü yüklenemedi.');
  }
  const gProv = new fb.GoogleAuthProvider();
  gProv.addScope('https://www.googleapis.com/auth/youtube.readonly');
  const customParams = { prompt: 'select_account' };
  if (cleanEmail) customParams.login_hint = cleanEmail;
  gProv.setCustomParameters(customParams);
  const cred = await fb.signInWithPopup(fb.auth, gProv);
  const oauthCred = fb.GoogleAuthProvider.credentialFromResult(cred);
  const ytAccessToken = oauthCred?.accessToken || '';
  const fbEmail = (cred?.user?.email || '').trim().toLowerCase();
  const fbName = cred?.user?.displayName || '';
  if (cleanEmail && fbEmail && cleanEmail !== fbEmail) {
    try { await fb.auth.signOut?.(); } catch (_) {}
    throw new Error(`Yazdığınız e-posta (${cleanEmail}) ile seçtiğiniz Google hesabı (${fbEmail}) eşleşmiyor!`);
  }
  const idToken = await cred.user.getIdToken(true);
  const authRes = await api('/api/auth/oauth', {
    method: 'POST',
    body: { provider: 'google', idToken, email: cleanEmail || fbEmail, name: fbName, password: cleanPw.length >= 6 ? cleanPw : '' },
  });
  if (authRes?.ok && authRes.user) {
    saveProfile({ ...authRes.user, authToken: authRes.authToken, isGuest: false, verified: true });
    await syncCloudUserMedia(true);
  }
  const syncRes = await pushYtPrefsAction({
    action: 'import_oauth',
    ytAccessToken,
    googleConnected: true,
    googleEmail: fbEmail,
    googleChannelTitle: fbName,
  });
  invalidateYtFeedCache();
  return {
    ok: true,
    email: fbEmail,
    name: fbName,
    importedSubs: Number(syncRes?.importedSubs || 0),
    importedLikes: Number(syncRes?.importedLikes || 0),
  };
}
