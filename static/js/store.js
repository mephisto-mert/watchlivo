// Minimal reactive store (mirrors Rave's redux slices: self, view, mesh, selection, uiPrefs/theme schemas).
import { api, getEdgeToken, refreshEdgeToken, isEdgeUnavailable, humanApiError } from './api.js?v=20261216_v407';
const _STORE_SINGLETON = (typeof window !== 'undefined' && window.__wlStoreSingleton) || null;
const listeners = _STORE_SINGLETON ? _STORE_SINGLETON.listeners : new Set();
const UI_PREFS_KEY = 'vortex_ui_prefs_v1';

export function safeStorageSet(storage, key, val) {
  if (!storage || !key) return false;
  try {
    storage.setItem(key, val);
    return true;
  } catch (err) {
    if (err && (err.name === 'QuotaExceededError' || err.code === 22)) {
      try {
        const pruneKeys = [];
        for (let i = 0; i < storage.length; i += 1) {
          const k = storage.key(i);
          if (k && k !== key && (k.startsWith('vortex_chat_') || k === 'wl_rooms_swr_v1' || k.startsWith('vortex_hist_'))) {
            pruneKeys.push(k);
          }
        }
        for (const k of pruneKeys.slice(0, 6)) storage.removeItem(k);
        storage.setItem(key, val);
        return true;
      } catch (_) {}
    }
    return false;
  }
}

export const THEME_SCHEMAS = [
  { id: 'crimson-salon',   name: 'Kızıl Salon',        badge: 'Varsayılan · Stüdyo', desc: 'Arduvaz zemin & sinema kızılı odak',        swatch: 'linear-gradient(135deg, #070912 0%, #2a1216 100%)', bg: '#070912', accent: '#df3333', accent2: '#ef4444', ink: '#fafafa' },
  { id: 'oled-cinema',     name: 'Saf OLED Sinema',    badge: 'Gerçek Siyah',        desc: 'Koyu OLED kontrast & sinema kızılı',        swatch: 'linear-gradient(135deg, #000000 0%, #1c1014 100%)', bg: '#000000', accent: '#e53935', accent2: '#f87171', ink: '#fafafa' },
  { id: 'amber-projector', name: 'Kehribar Projektör', badge: 'Sıcak Sinema',        desc: 'Sıcak projektör kehribarı & koyu arduvaz', swatch: 'linear-gradient(135deg, #0d0b08 0%, #2b1e0e 100%)', bg: '#0d0b08', accent: '#d98a1c', accent2: '#f0a83a', ink: '#120c03' },
  { id: 'arctic-studio',   name: 'Gece Stüdyo',        badge: 'Derin Arduvaz',       desc: 'Soğuk arduvaz zemin & kobalt vurgu',        swatch: 'linear-gradient(135deg, #070a12 0%, #11203d 100%)', bg: '#070a12', accent: '#2563eb', accent2: '#3b82f6', ink: '#fafafa' },
];

const LEGACY_THEME_MAP = {
  indigo: 'crimson-salon',
  crimson: 'crimson-salon',
  t3chat: 'crimson-salon',
  midnight: 'crimson-salon',
  vercel: 'oled-cinema',
  oled: 'oled-cinema',
  obsidian: 'oled-cinema',
  amber: 'amber-projector',
  graphite: 'amber-projector',
  supabase: 'arctic-studio',
  mint: 'arctic-studio',
  emerald: 'arctic-studio',
  catppuccin: 'arctic-studio',
};

function normalizeThemeId(id) {
  if (!id) return 'crimson-salon';
  const mapped = LEGACY_THEME_MAP[id] || id;
  return THEME_SCHEMAS.some((t) => t.id === mapped) ? mapped : 'crimson-salon';
}

function loadUiPrefs() {
  const defaults = {
    theme: 'crimson-salon',
    ambient: 'medium',
    density: 'comfortable',
    cardStyle: 'glass',
    subSize: 'md',
    subColor: 'white',
    subDual: false,
    subOffsetSec: 0,
    audioLangPref: 'tr-sub',
    autoNextQueue: true,
    voiceDucking: true,
    notifChime: true,
  };
  try {
    const raw = JSON.parse(localStorage.getItem(UI_PREFS_KEY) || '{}');
    const merged = { ...defaults, ...raw };
    if (raw.voiceDucking === undefined) {
      const vd = String(localStorage.getItem('vortex_voice_duck') || '').trim().toLowerCase();
      if (['0', 'off', 'false'].includes(vd)) merged.voiceDucking = false;
    }
    if (raw.notifChime === undefined) {
      const nc = String(localStorage.getItem('vortex_notif_chime') || '').trim().toLowerCase();
      if (['0', 'off', 'false'].includes(nc)) merged.notifChime = false;
    }
    merged.theme = normalizeThemeId(merged.theme);
    return merged;
  } catch (e) {
    return defaults;
  }
}

export function applyUiPrefs(prefs = state?.uiPrefs) {
  if (typeof document === 'undefined' || !prefs) return;
  const root = document.documentElement;
  const themeId = normalizeThemeId(prefs.theme);
  root.dataset.theme = themeId;
  root.dataset.ambient = prefs.ambient || 'low';
  root.dataset.density = prefs.density || 'comfortable';
  root.dataset.cardStyle = prefs.cardStyle || 'glass';
  root.dataset.subSize = prefs.subSize || 'md';
  root.dataset.subColor = prefs.subColor || 'white';
  const schema = THEME_SCHEMAS.find((t) => t.id === themeId) || THEME_SCHEMAS[0];
  if (schema) {
    root.style.setProperty('--theme-accent', schema.accent);
    root.style.setProperty('--theme-accent-2', schema.accent2 || schema.accent);
    root.style.setProperty('--accent-ink', schema.ink || '#041014');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme && schema.bg) metaTheme.setAttribute('content', schema.bg);
  }
  const sizeMap = { sm: '0.92rem', md: '1.15rem', lg: '1.42rem', xl: '1.72rem' };
  const colorMap = { white: '#ffffff', yellow: '#fde047', cyan: '#6366f1', box: '#ffffff' };
  const bgMap = { white: 'rgba(7, 8, 13, 0.72)', yellow: 'rgba(7, 8, 13, 0.78)', cyan: 'rgba(7, 8, 13, 0.82)', box: 'rgba(0, 0, 0, 0.92)' };
  root.style.setProperty('--sub-font-size', sizeMap[prefs.subSize] || sizeMap.md);
  root.style.setProperty('--sub-color', colorMap[prefs.subColor] || '#ffffff');
  root.style.setProperty('--sub-bg', bgMap[prefs.subColor] || 'rgba(7, 8, 13, 0.75)');
  if (typeof window !== 'undefined') {
    window.__kinoxVoiceDuckEnabled = prefs.voiceDucking !== false;
    window.__wlAudioLangPref = prefs.audioLangPref || 'tr-sub';
    window.__wlAutoNextQueue = prefs.autoNextQueue !== false;
    try {
      localStorage.setItem('vortex_voice_duck', prefs.voiceDucking === false ? '0' : '1');
      localStorage.setItem('vortex_notif_chime', prefs.notifChime === false ? '0' : '1');
    } catch (e) { /* ignore */ }
  }
}

export const state = _STORE_SINGLETON ? _STORE_SINGLETON.state : {
  self: null,                         // { id, name, color, emoji }
  route: { name: 'home', params: {} },
  view: { left: 'Collapsed', right: 'Collapsed' },   // Rave mesh/view: Search, Vote, Friends, Participants, Globe, Settings, MeshList, Collapsed
  mesh: null,                         // serialized room from server
  clientId: null,
  connection: 'offline',              // offline | connecting | online
  voice: { inCall: false, micOn: false, camOn: false, screenOn: false, deafened: false, speaking: false },
  selection: { provider: null, query: '' },
  chatVisible: true,
  unseenChat: 0,
  uiPrefs: loadUiPrefs(),
  social: {
    friends: [],
    onlineCount: 0,
    requests: [],
    requestCount: 0,
    outgoingRequests: [],
    blocked: [],
    totalUnread: 0,
    privacy: { presenceVisibility: 'friends', hideWatching: false, hideLocation: false, hideFriends: false, allowInvites: 'friends' },
    loaded: false,
  },
};
if (typeof window !== 'undefined' && !window.__wlStoreSingleton) {
  window.__wlStoreSingleton = { state, listeners };
}

applyUiPrefs(state.uiPrefs);

let _activeAccountScope = '';

export function set(patch) {
  const prevSelf = state.self;
  const prevScope = _activeAccountScope || getAccountStorageScope();
  const resolvedPatch = typeof patch === 'function' ? patch(state) : patch;
  Object.assign(state, resolvedPatch);
  if (resolvedPatch && Object.prototype.hasOwnProperty.call(resolvedPatch, 'self')) {
    const sObj = resolvedPatch.self;
    if (sObj && typeof sObj === 'object' && state.social && !(resolvedPatch.social && resolvedPatch.social.privacy)) {
      const nextPriv = { ...(state.social.privacy || { presenceVisibility: 'friends', hideWatching: false, hideLocation: false, hideFriends: false, allowInvites: 'friends' }) };
      if (sObj.hideWatching !== undefined) nextPriv.hideWatching = Boolean(sObj.hideWatching);
      if (sObj.hideLocation !== undefined) nextPriv.hideLocation = Boolean(sObj.hideLocation);
      if (sObj.hideFriends !== undefined) nextPriv.hideFriends = Boolean(sObj.hideFriends);
      state.social = { ...state.social, privacy: nextPriv };
    }
    const nextScope = getAccountStorageScope();
    if (nextScope !== _activeAccountScope) {
      if (prevScope && prevScope.startsWith('guest_') && prevScope !== nextScope && (nextScope.startsWith('acct_') || nextScope.startsWith('guest_'))) {
        const isAcctUpgrade = nextScope.startsWith('acct_');
        const guestUid = (prevSelf?.isGuest ? (prevSelf.uid || prevSelf.id) : '') || prevScope.replace(/^guest_/, '');
        const guestToken = (prevSelf?.isGuest ? prevSelf.guestToken : '') || (() => {
          try { return JSON.parse(sessionStorage.getItem('vortex_temp_guest_v1') || 'null')?.guestToken || ''; } catch (_) { return ''; }
        })();
        try {
          const nowTs = Date.now();
          const safeJson = (raw, fb) => { try { return raw ? JSON.parse(raw) : fb; } catch (_) { return fb; } };

          // 1. Merge watch history (preserve both guest & account progress)
          const gHistKey = _historyKey(prevScope);
          const aHistKey = _historyKey(nextScope);
          const gHist = safeJson(localStorage.getItem(gHistKey), []);
          const aHist = safeJson(localStorage.getItem(aHistKey), []);
          if (Array.isArray(gHist) && gHist.length) {
            const hMap = new Map();
            const hKeyFor = (it) => _boundProgressKey(it?.historyId || it?.key || (it?.tmdbId ? `${it.mediaType === 'tv' ? 'tv' : 'movie'}:${it.tmdbId}` : it?.videoId || it?.title || ''));
            for (const it of (Array.isArray(aHist) ? aHist : [])) {
              const k = hKeyFor(it);
              if (k) hMap.set(k, it);
            }
            for (const it of gHist) {
              if (!it || typeof it !== 'object') continue;
              const k = hKeyFor(it);
              if (!k) continue;
              const prev = hMap.get(k);
              const gTs = _normTs(it.updatedAt) || nowTs;
              const pTs = _normTs(prev?.updatedAt);
              const { mergedEp, epChanged } = _mergeEpMaps(prev?.epProgress, it.epProgress, pTs, gTs);
              if (!prev || gTs > pTs) {
                hMap.set(k, { ...prev, ...it, historyId: k, key: k, epProgress: mergedEp, cloudSynced: false, updatedAt: gTs });
              } else {
                hMap.set(k, { ...prev, epProgress: mergedEp, ...(epChanged ? { cloudSynced: false } : {}) });
              }
            }
            const mergedHist = [...hMap.values()].sort((a, b) => _normTs(b.updatedAt) - _normTs(a.updatedAt)).slice(0, 50);
            localStorage.setItem(aHistKey, JSON.stringify(mergedHist));
          }
          localStorage.removeItem(gHistKey);

          // 2. Merge favorites / watchlist
          const gFavKey = _favKey(prevScope);
          const aFavKey = _favKey(nextScope);
          const gFavs = safeJson(localStorage.getItem(gFavKey), []);
          const aFavs = safeJson(localStorage.getItem(aFavKey), []);
          if (Array.isArray(gFavs) && gFavs.length) {
            const fMap = new Map();
            const fKeyFor = (f) => _boundProgressKey(f?.key || (f?.tmdbId ? `${f.mediaType === 'tv' ? 'tv' : 'movie'}:${f.tmdbId}` : f?.favId || f?.videoId || f?.title || ''));
            for (const f of (Array.isArray(aFavs) ? aFavs : [])) {
              const k = fKeyFor(f);
              if (k) fMap.set(k, f);
            }
            for (const f of gFavs) {
              if (!f || typeof f !== 'object') continue;
              const k = fKeyFor(f);
              if (k && !fMap.has(k)) {
                fMap.set(k, { ...f, key: k, cloudSynced: false, addedAt: _normTs(f.addedAt) || nowTs });
              }
            }
            const mergedFavs = [...fMap.values()].sort((a, b) => _normTs(b.addedAt) - _normTs(a.addedAt)).slice(0, 60);
            localStorage.setItem(aFavKey, JSON.stringify(mergedFavs));
          }
          localStorage.removeItem(gFavKey);

          // 3. Merge music history
          const gMusKey = _musicKey(prevScope);
          const aMusKey = _musicKey(nextScope);
          const gMus = safeJson(localStorage.getItem(gMusKey), []);
          const aMus = safeJson(localStorage.getItem(aMusKey), []);
          if (Array.isArray(gMus) && gMus.length) {
            const mMap = new Map();
            const mKeyFor = (m) => {
              const pair = `${String(m?.artist || '').toLowerCase()}|${String(m?.songTitle || '').toLowerCase()}`;
              return pair !== '|' ? pair : String(m?.videoId || m?.id || m?.title || '').toLowerCase();
            };
            for (const m of (Array.isArray(aMus) ? aMus : [])) {
              const k = mKeyFor(m);
              if (k) mMap.set(k, m);
            }
            for (const m of gMus) {
              if (!m || typeof m !== 'object') continue;
              const k = mKeyFor(m);
              if (!k) continue;
              const prev = mMap.get(k);
              if (!prev || _normTs(m.playedAt) > _normTs(prev.playedAt)) mMap.set(k, m);
            }
            const mergedMus = [...mMap.values()].sort((a, b) => _normTs(b.playedAt) - _normTs(a.playedAt)).slice(0, 20);
            localStorage.setItem(aMusKey, JSON.stringify(mergedMus));
          }
          localStorage.removeItem(gMusKey);

          // 4. Merge YouTube preferences
          const gYtKey = _ytPrefsKey(prevScope);
          const aYtKey = _ytPrefsKey(nextScope);
          const gYt = safeJson(localStorage.getItem(gYtKey), null);
          const aYt = safeJson(localStorage.getItem(aYtKey), {});
          if (gYt && typeof gYt === 'object') {
            const subMap = new Map();
            for (const s of [...(aYt.subscriptions || []), ...(gYt.subscriptions || [])]) {
              if (!s) continue;
              const k = s.channelId || String(s.name || '').toLowerCase();
              if (k && !subMap.has(k)) subMap.set(k, s);
            }
            const likeMap = new Map();
            for (const l of [...(aYt.likedVideos || []), ...(gYt.likedVideos || [])]) {
              if (l?.videoId && !likeMap.has(l.videoId)) likeMap.set(l.videoId, l);
            }
            const searchSeen = new Set();
            const mergedSearch = [];
            for (const q of [...(aYt.searchHistory || []), ...(gYt.searchHistory || [])]) {
              const kl = String(q || '').trim().toLowerCase();
              if (kl && !searchSeen.has(kl)) { searchSeen.add(kl); mergedSearch.push(q); }
            }
            const uniqStr = (arrA = [], arrB = []) => [...new Set([...(Array.isArray(arrA) ? arrA : []), ...(Array.isArray(arrB) ? arrB : [])].filter(Boolean))];
            const mergedYt = {
              ...gYt,
              ...aYt,
              subscriptions: [...subMap.values()].slice(0, 120),
              likedVideos: [...likeMap.values()].slice(0, 120),
              searchHistory: mergedSearch.slice(0, 40),
              dismissedVideoIds: uniqStr(aYt.dismissedVideoIds, gYt.dismissedVideoIds).slice(0, 200),
              blockedChannels: uniqStr(aYt.blockedChannels, gYt.blockedChannels).slice(0, 100),
              topics: uniqStr(aYt.topics, gYt.topics).slice(0, 40),
              updatedAt: nowTs,
            };
            localStorage.setItem(aYtKey, JSON.stringify(mergedYt));
          }
          localStorage.removeItem(gYtKey);

          // 5. Merge friends, recent rooms, room snapshots & provider accounts
          const gFrKey = _friendsKey(prevScope);
          const aFrKey = _friendsKey(nextScope);
          const gFr = safeJson(localStorage.getItem(gFrKey), []);
          const aFr = safeJson(localStorage.getItem(aFrKey), []);
          if (Array.isArray(gFr) && gFr.length) {
            const frMap = new Map();
            for (const f of [...(Array.isArray(aFr) ? aFr : []), ...gFr]) {
              const k = f?.uid || f?.id;
              if (k && !frMap.has(k)) frMap.set(k, f);
            }
            localStorage.setItem(aFrKey, JSON.stringify([...frMap.values()]));
          }
          localStorage.removeItem(gFrKey);

          const gRecKey = `vortex_recent_rooms_v2:${prevScope}`;
          const aRecKey = `vortex_recent_rooms_v2:${nextScope}`;
          const gRec = safeJson(localStorage.getItem(gRecKey), []);
          const aRec = safeJson(localStorage.getItem(aRecKey), []);
          if (Array.isArray(gRec) && gRec.length) {
            const mergedRec = [...new Set([...(Array.isArray(aRec) ? aRec : []), ...gRec].filter(Boolean))].slice(0, 20);
            localStorage.setItem(aRecKey, JSON.stringify(mergedRec));
          }
          localStorage.removeItem(gRecKey);

          const gSnapKey = `vortex_room_snapshots_v2:${prevScope}`;
          const aSnapKey = `vortex_room_snapshots_v2:${nextScope}`;
          const gSnap = safeJson(localStorage.getItem(gSnapKey), null);
          const aSnap = safeJson(localStorage.getItem(aSnapKey), {});
          if (gSnap && typeof gSnap === 'object') {
            localStorage.setItem(aSnapKey, JSON.stringify({ ...gSnap, ...(aSnap && typeof aSnap === 'object' ? aSnap : {}) }));
          }
          localStorage.removeItem(gSnapKey);

          const nextUid = String(state.self?.uid || state.self?.id || '').trim().toLowerCase();
          if (isAcctUpgrade && nextUid) {
            const gAccKey = 'vortex_accounts_v7:guest';
            const aAccKey = `vortex_accounts_v7:${nextUid}`;
            const gAcc = safeJson(localStorage.getItem(gAccKey), null);
            const aAcc = safeJson(localStorage.getItem(aAccKey), {});
            if (gAcc && typeof gAcc === 'object' && Object.keys(gAcc).length) {
              localStorage.setItem(aAccKey, JSON.stringify({ ...gAcc, ...(aAcc && typeof aAcc === 'object' ? aAcc : {}) }));
            }
            localStorage.removeItem(gAccKey);
          }
          if (isAcctUpgrade) {
            try { sessionStorage.removeItem('vortex_temp_guest_v1'); } catch (_) {}
          }
        } catch (_) {}
        if (isAcctUpgrade && guestUid && guestUid.startsWith('guest_') && isCloudAuthenticated() && typeof fetch === 'function') {
          fetch('/api/rave/social/claim-guest', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', ..._authHdrs() },
            body: JSON.stringify({ guestUid, guestToken }),
          }).then(() => syncSocialState(true).catch(() => {})).catch(() => {});
        }
      }
      _activeAccountScope = nextScope;
      _lastCloudSyncAt = 0;
      _lastCloudProgPush.clear();
      purgeLegacySharedHistoryKeys();
      if (isCloudAuthenticated()) {
        Promise.resolve().then(() => syncCloudUserMedia(true).catch(() => {}));
      }
    }
  }
  for (const fn of listeners) {
    try { fn(state); } catch (e) { console.error('[store listener]', e); }
  }
}

export function setUiPref(patch, val) {
  const patchObj = typeof patch === 'string' ? { [patch]: val } : (patch && typeof patch === 'object' ? patch : {});
  const next = { ...state.uiPrefs, ...patchObj };
  try { localStorage.setItem(UI_PREFS_KEY, JSON.stringify(next)); } catch (e) { /* ignore */ }
  applyUiPrefs(next);
  set({ uiPrefs: next });
}

export function transitionTheme(themeId, evt = null) {
  const target = normalizeThemeId(themeId);
  if (state.uiPrefs?.theme === target) return;
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (typeof document !== 'undefined' && typeof document.startViewTransition === 'function' && !reduced) {
    const x = Number.isFinite(evt?.clientX) ? evt.clientX : window.innerWidth / 2;
    const y = Number.isFinite(evt?.clientY) ? evt.clientY : 48;
    const endRadius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    document.documentElement.style.setProperty('--vt-x', `${x}px`);
    document.documentElement.style.setProperty('--vt-y', `${y}px`);
    document.documentElement.style.setProperty('--vt-r', `${Math.ceil(endRadius)}px`);
    try {
      const vt = document.startViewTransition(() => {
        setUiPref({ theme: target });
      });
      vt.ready.then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${Math.ceil(endRadius)}px at ${x}px ${y}px)`] },
          { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
        );
      }).catch(() => {});
      return;
    } catch (e) { /* fallback */ }
  }
  setUiPref({ theme: target });
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setView(side, value) {
  const cur = state.view[side];
  const next = cur === value ? 'Collapsed' : value;
  const other = side === 'left' ? 'right' : 'left';
  const collapseOther = next !== 'Collapsed' && typeof window !== 'undefined' && window.innerWidth <= 1180;
  set({ view: { ...state.view, [side]: next, ...(collapseOther ? { [other]: 'Collapsed' } : {}) } });
}

export const isCreatorSelf = () => {
  if (!state.mesh || state.mesh.curated) return false;
  const myCid = state.clientId;
  if (!myCid) return false;
  if (state.mesh.isHost === false) {
    try { sessionStorage.removeItem(`vortex_creator_${state.mesh.id}`); } catch (e) { /* ignore */ }
    return false;
  }
  if (state.mesh.creatorCid && state.mesh.creatorCid !== myCid) return false;
  const meP = Array.isArray(state.mesh.participants) ? state.mesh.participants.find((p) => p.id === myCid) : null;
  if (meP?.isCreator) return true;
  if (state.mesh.creatorCid && state.mesh.creatorCid === myCid) return true;
  try {
    const savedCreator = sessionStorage.getItem(`vortex_creator_${state.mesh.id}`);
    if (!state.mesh.creatorCid && savedCreator && savedCreator === myCid) return true;
  } catch (e) { /* ignore */ }
  return false;
};
export const isActiveTimeKeeper = () => {
  if (!state.mesh || state.mesh.curated) return false;
  if (state.mesh.isHost === false) {
    try { sessionStorage.removeItem(`vortex_creator_${state.mesh.id}`); } catch (e) { /* ignore */ }
    return false;
  }
  const myCid = state.clientId;
  const hostId = state.mesh.host_id;
  if (hostId && myCid && hostId === myCid) return true;
  const meP = Array.isArray(state.mesh.participants) ? state.mesh.participants.find((p) => p.id === myCid) : null;
  if (meP?.isHost) return true;
  if ((!hostId || String(hostId).startsWith('bot_')) && isCreatorSelf()) return true;
  return false;
};
export const isHostOnly = () => {
  if (!state.mesh || state.mesh.curated) return false;
  if (isActiveTimeKeeper() || isCreatorSelf()) return true;
  return false;
};
export const isLeader = () => {
  if (!state.mesh) return false;
  if (state.mesh.curated) return false;
  if (isHostOnly()) return true;
  if (state.mesh.playMode === 'cohost') return true;
  if (Array.isArray(state.mesh.co_hosts) && state.clientId && state.mesh.co_hosts.includes(state.clientId)) return true;
  const meCoP = Array.isArray(state.mesh.participants) ? state.mesh.participants.find((p) => p.id === state.clientId) : null;
  if (meCoP?.isCoHost) return true;
  return false;
};
export function isRoomMediaPlaying(media) {
  if (!media) return false;
  if (media.meshStateStatus === 'PAUSED') return false;
  if (media.meshStateStatus === 'PLAYING') return true;
  return Boolean(media.playing);
}

export function normalizeRoomMediaState(prev, patch) {
  const merged = { ...(prev || {}), ...(patch || {}) };
  if (patch && typeof patch.meshStateStatus === 'string' && patch.meshStateStatus) {
    merged.meshStateStatus = patch.meshStateStatus;
    merged.playing = patch.meshStateStatus === 'PLAYING';
  } else if (patch && typeof patch.playing === 'boolean') {
    merged.playing = patch.playing;
    merged.meshStateStatus = patch.playing ? 'PLAYING' : 'PAUSED';
  } else if (merged.meshStateStatus === 'PLAYING' || merged.meshStateStatus === 'PAUSED') {
    merged.playing = merged.meshStateStatus === 'PLAYING';
  } else if (typeof merged.playing === 'boolean') {
    merged.meshStateStatus = merged.playing ? 'PLAYING' : 'PAUSED';
  }
  return merged;
}

export const canSelectVideo = () => {
  if (!state.mesh) return true;
  if (state.mesh.curated) return false;
  if (state.mesh.playMode !== 'leader') return true;
  return isLeader();
};

const CLOUD_UID_KEY = 'vortex_cloud_uid_v1';
let _lastCloudSyncAt = 0;
let _cloudSyncInFlight = null;
const _lastCloudProgPush = new Map();

export function purgeLegacySharedHistoryKeys() {
  try {
    for (const k of [
      'vortex_watch_history_v1',
      'vortex_favorites_v1',
      'kinox_music_recent_v3',
      'kinox_friends_v1',
      'vortex_recent_rooms',
      'vortex_room_snapshots_v1',
      'vortex_yt_account_v1',
    ]) {
      localStorage.removeItem(k);
    }
  } catch (e) { /* ignore */ }
}
purgeLegacySharedHistoryKeys();

export function isCloudAuthenticated() {
  const s = state.self;
  return Boolean(s && !s.isGuest && s.authToken && (s.uid || s.id || s.email));
}

export function getAccountStorageScope() {
  const s = state.self;
  if (s && !s.isGuest) {
    const raw = s.uid || s.id || s.email || s.handle || '';
    const clean = String(raw).trim().toLowerCase().replace(/[^a-z0-9_.@-]/g, '').slice(0, 64);
    if (clean && !clean.startsWith('guest_')) return `acct_${clean}`;
  }
  const gId = String((s && (s.id || s.uid)) || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 48);
  if (gId) return `guest_${gId}`;
  try {
    let dev = localStorage.getItem(CLOUD_UID_KEY);
    if (!dev) {
      dev = `u_dev_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(CLOUD_UID_KEY, dev);
    }
    return `guest_${dev}`;
  } catch (e) {
    return 'guest_anon';
  }
}

const _historyKey = (scope = getAccountStorageScope()) => `vortex_watch_history_v2:${scope}`;
const _favKey = (scope = getAccountStorageScope()) => `vortex_favorites_v2:${scope}`;
const _musicKey = (scope = getAccountStorageScope()) => `vortex_music_recent_v4:${scope}`;
const _friendsKey = (scope = getAccountStorageScope()) => `vortex_friends_v2:${scope}`;
export const getRecentRoomsKey = () => `vortex_recent_rooms_v2:${getAccountStorageScope()}`;
export const getRoomSnapshotsKey = () => `vortex_room_snapshots_v2:${getAccountStorageScope()}`;
export const getYtAccountKey = () => `vortex_yt_account_v2:${getAccountStorageScope()}`;
const _ytPrefsKey = (scope = getAccountStorageScope()) => `vortex_yt_prefs_v2:${scope}`;
const _ytFeedCache = new Map();
export function invalidateYtFeedCache() { _ytFeedCache.clear(); }

export function resetCloudSyncState() {
  _lastCloudSyncAt = 0;
  _lastCloudProgPush.clear();
  _ytFeedCache.clear();
}

const _normTs = (v) => {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
};

const _authHdrs = () => {
  const s = state.self;
  const tok = s?.isGuest ? s?.guestToken : s?.authToken;
  const edgeTok = getEdgeToken();
  const hdrs = {};
  if (tok) hdrs.Authorization = `Bearer ${tok}`;
  if (edgeTok) hdrs['X-Watchlivo-Token'] = edgeTok;
  return hdrs;
};

function _boundProgressKey(raw) {
  const s = String(raw || '').trim();
  if (s.length <= 120) return s;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${s.slice(0, 96)}_${(h >>> 0).toString(16).padStart(8, '0')}`;
}

export function getCloudUid() {
  const s = state.self;
  if (!isCloudAuthenticated()) return '';
  const raw = s.uid || s.id || s.email || s.handle || '';
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_.@-]/g, '').slice(0, 64);
}

function parseSeasonNum(val, fallback = 1) {
  if (val === undefined || val === null || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  return (Number.isFinite(n) && n >= 0) ? Math.floor(n) : fallback;
}

const _normEpMap = (epObj) => {
  if (!epObj || typeof epObj !== 'object') return {};
  const out = {};
  for (const [ek, ev] of Object.entries(epObj)) {
    if (!ev || typeof ev !== 'object') continue;
    const sec = Math.max(0, Math.floor(Number(ev.currentTime ?? ev.position ?? ev.pos ?? 0)));
    const dur = Math.max(0, Math.floor(Number(ev.duration ?? ev.dur ?? 0)));
    const pct = Number(ev.percent ?? ev.pct ?? 0);
    out[ek] = { currentTime: sec, position: sec, pos: sec, duration: dur, dur, percent: pct, pct, updatedAt: _normTs(ev.updatedAt) };
  }
  return out;
};

const _mergeEpMaps = (baseEpObj, incomingEpObj, baseItemTs = 0, incomingItemTs = 0) => {
  const pEp = _normEpMap(baseEpObj);
  const gEp = _normEpMap(incomingEpObj);
  const mergedEp = { ...pEp };
  let epChanged = false;
  for (const [epKey, gVal] of Object.entries(gEp)) {
    const pVal = pEp[epKey];
    if (!pVal) {
      mergedEp[epKey] = gVal;
      epChanged = true;
    } else {
      const gEpTs = _normTs(gVal.updatedAt);
      const pEpTs = _normTs(pVal.updatedAt);
      if (gEpTs > pEpTs || (gEpTs === pEpTs && incomingItemTs > baseItemTs)) {
        mergedEp[epKey] = gVal;
        epChanged = true;
      }
    }
  }
  return { mergedEp, epChanged };
};

export function pushCloudUserPrefs(patch = {}) {
  if (typeof fetch !== 'function' || !isCloudAuthenticated() || !patch || typeof patch !== 'object') return Promise.resolve(false);
  return fetch('/api/user/preferences', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ..._authHdrs() },
    body: JSON.stringify({ preferences: patch }),
  }).then((r) => r.ok).catch(() => false);
}

export function applyCloudUserPrefs(prefs) {
  if (!prefs || typeof prefs !== 'object') return false;
  let changed = false;
  try {
    if (typeof prefs.oledMode === 'boolean') {
      const want = prefs.oledMode ? 'on' : 'off';
      if (localStorage.getItem('vortex_oled_mode') !== want) changed = true;
      localStorage.setItem('vortex_oled_mode', want);
      if (typeof document !== 'undefined') document.documentElement.classList.toggle('wl-oled-mode', prefs.oledMode);
    }
    if (typeof prefs.dndMode === 'boolean') {
      const want = prefs.dndMode ? 'on' : 'off';
      if (localStorage.getItem('vortex_dnd_mode') !== want) changed = true;
      localStorage.setItem('vortex_dnd_mode', want);
    }
    if (typeof prefs.mediaLangProfile === 'string' && ['tr_dub', 'tr_sub', 'orig'].includes(prefs.mediaLangProfile)) {
      if (localStorage.getItem('vortex_media_lang_profile') !== prefs.mediaLangProfile) changed = true;
      localStorage.setItem('vortex_media_lang_profile', prefs.mediaLangProfile);
      if (prefs.mediaLangProfile === 'tr_dub') {
        localStorage.setItem('vortex_audio_lang', 'tr');
        localStorage.setItem('vortex_sub_pref', 'off');
      } else if (prefs.mediaLangProfile === 'tr_sub') {
        localStorage.setItem('vortex_audio_lang', 'orig');
        localStorage.setItem('vortex_sub_pref', 'tr');
      } else {
        localStorage.setItem('vortex_audio_lang', 'orig');
        localStorage.setItem('vortex_sub_pref', 'en');
      }
    }
    if (typeof prefs.nightMode === 'boolean') {
      const want = prefs.nightMode ? 'on' : 'off';
      if (localStorage.getItem('vortex_night_audio') !== want) changed = true;
      localStorage.setItem('vortex_night_audio', want);
    }
    if (typeof prefs.dataSaver === 'boolean') {
      const want = prefs.dataSaver ? 'on' : 'off';
      if (localStorage.getItem('vortex_low_bw_mode') !== want) changed = true;
      localStorage.setItem('vortex_low_bw_mode', want);
    }
    if (typeof prefs.emojiFx === 'string' && ['on', 'minimal', 'off'].includes(prefs.emojiFx)) {
      if (localStorage.getItem('vortex_emoji_fx') !== prefs.emojiFx) changed = true;
      localStorage.setItem('vortex_emoji_fx', prefs.emojiFx);
    }
    if (prefs.watchlistFolders && typeof prefs.watchlistFolders === 'object' && Array.isArray(prefs.watchlistFolders.folders) && prefs.watchlistFolders.folders.length) {
      const serialized = JSON.stringify({
        folders: prefs.watchlistFolders.folders,
        map: prefs.watchlistFolders.map && typeof prefs.watchlistFolders.map === 'object' ? prefs.watchlistFolders.map : {},
      });
      if (localStorage.getItem('vortex_watchlist_folders_v1') !== serialized) changed = true;
      localStorage.setItem('vortex_watchlist_folders_v1', serialized);
    }
  } catch (_) {}
  return changed;
}

export async function syncCloudUserMedia(force = false) {
  if (_cloudSyncInFlight) return _cloudSyncInFlight;
  if (typeof fetch !== 'function' || !isCloudAuthenticated()) return { historyChanged: false, favsChanged: false, musicChanged: false };
  const now = Date.now();
  if (!force && now - _lastCloudSyncAt < 8000) return { historyChanged: false, favsChanged: false, musicChanged: false };
  _lastCloudSyncAt = now;
  const startScope = getAccountStorageScope();
  const startUid = getCloudUid();
  if (!startUid) return { historyChanged: false, favsChanged: false, musicChanged: false };
  _cloudSyncInFlight = (async () => {
  let historyChanged = false;
  let favsChanged = false;
  let musicChanged = false;
  try {
    const reqOpts = { credentials: 'same-origin', cache: 'no-store', headers: _authHdrs() };
    const [pRes, wRes, mRes, yRes, prefRes] = await Promise.allSettled([
      fetch('/api/user/progress', reqOpts).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/user/watchlist', reqOpts).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/user/music-history', reqOpts).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/user/yt-preferences', reqOpts).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/user/preferences', reqOpts).then((r) => (r.ok ? r.json() : null)),
    ]);
    if (getAccountStorageScope() !== startScope || !isCloudAuthenticated()) {
      return { historyChanged: false, favsChanged: false, musicChanged: false };
    }
    const verifiedUid = String(pRes.value?.uid || wRes.value?.uid || mRes.value?.uid || '').trim().toLowerCase();
    if (verifiedUid && state.self && !state.self.isGuest && String(state.self.uid || '').toLowerCase() !== verifiedUid) {
      state.self.uid = verifiedUid;
      state.self.id = verifiedUid;
      _activeAccountScope = getAccountStorageScope();
      try {
        const rawProf = JSON.parse(localStorage.getItem('vortex_profile_v2') || 'null');
        if (rawProf && !rawProf.isGuest) {
          rawProf.uid = verifiedUid;
          rawProf.id = verifiedUid;
          localStorage.setItem('vortex_profile_v2', JSON.stringify(rawProf));
        }
      } catch (_) {}
    }
    const effScope = getAccountStorageScope();
    if (effScope !== startScope) {
      try {
        for (const keyFn of [_historyKey, _favKey, _musicKey, _ytPrefsKey]) {
          const oldKey = keyFn(startScope);
          const newKey = keyFn(effScope);
          const oldVal = localStorage.getItem(oldKey);
          const newVal = localStorage.getItem(newKey);
          if (oldVal && oldVal !== '[]' && oldVal !== '{}' && (!newVal || newVal === '[]' || newVal === '{}')) {
            localStorage.setItem(newKey, oldVal);
          }
          localStorage.removeItem(oldKey);
        }
      } catch (_) {}
    }
    const validP = pRes.status === 'fulfilled' && pRes.value?.authenticated === true && Array.isArray(pRes.value?.items) ? pRes.value.items : null;
    if (validP) {
      const cloudProg = validP;
      const cloudKeys = new Set();
      for (const c of cloudProg) {
        const mtype = c.mediaType === 'tv' ? 'tv' : 'movie';
        const ck = _boundProgressKey(c.key || (c.tmdbId ? `${mtype}:${c.tmdbId}` : c.title || ''));
        if (ck) cloudKeys.add(ck);
      }
      const localList = getWatchHistory();
      const byKey = new Map();
      const toPush = [];
      for (const loc of localList) {
        const k = _boundProgressKey(loc.historyId || loc.key || '');
        if (!k) continue;
        if (!cloudKeys.has(k) && loc.cloudSynced) {
          historyChanged = true;
          continue;
        }
        if (!cloudKeys.has(k) && !loc.cloudSynced) {
          toPush.push({ ...loc, key: k, historyId: k });
        }
        byKey.set(k, loc);
      }
      for (const c of cloudProg) {
        const mtype = c.mediaType === 'tv' ? 'tv' : 'movie';
        const k = _boundProgressKey(c.key || (c.tmdbId ? `${mtype}:${c.tmdbId}` : c.title || ''));
        if (!k) continue;
        const cTs = _normTs(c.updatedAt);
        const prev = byKey.get(k);
        const pTs = _normTs(prev?.updatedAt);
        if (!prev || cTs >= pTs) {
          const syncedPos = Math.max(0, Math.floor(Number(c.currentTime ?? c.position ?? prev?.currentTime ?? 0)));
          const { mergedEp: mergedEpProg } = _mergeEpMaps(prev?.epProgress, c.epProgress, pTs, cTs);
          const localHasNewerEp = Boolean(prev && !prev.cloudSynced && _mergeEpMaps(c.epProgress, prev?.epProgress, cTs, pTs).epChanged);
          const syncedPct = Number(c.percent ?? prev?.percent ?? 0);
          const nextEntry = {
            ...(prev || {}),
            historyId: k,
            key: k,
            title: c.title || prev?.title || 'Sinema',
            originalTitle: c.originalTitle || prev?.originalTitle || '',
            seriesTitle: c.seriesTitle || prev?.seriesTitle || '',
            videoId: c.videoId || prev?.videoId || '',
            channel: c.channel || prev?.channel || '',
            channelId: c.channelId || prev?.channelId || '',
            channelAvatar: c.channelAvatar || prev?.channelAvatar || '',
            thumbnail: c.thumbnail || c.poster || c.backdrop || prev?.thumbnail || '',
            poster: c.poster || c.thumbnail || prev?.poster || prev?.thumbnail || '',
            backdrop: c.backdrop || prev?.backdrop || '',
            provider: c.provider || prev?.provider || 'cinema',
            catalogProvider: c.catalogProvider || c.provider || prev?.catalogProvider || 'cinema',
            streamType: c.streamType || prev?.streamType || '',
            tmdbId: c.tmdbId || prev?.tmdbId || '',
            imdbId: c.imdbId || prev?.imdbId || '',
            mediaType: mtype,
            season: parseSeasonNum(c.season, parseSeasonNum(prev?.season, 1)),
            episode: Number(c.episode || prev?.episode || 1),
            url: c.url || c.sourceUrl || prev?.url || '',
            officialUrl: c.sourceUrl || prev?.officialUrl || '',
            currentTime: syncedPos,
            position: syncedPos,
            duration: Math.max(0, Math.floor(Number(c.duration ?? prev?.duration ?? 0))),
            percent: syncedPct,
            completed: Boolean(c.completed || syncedPct >= 95),
            epProgress: mergedEpProg,
            year: c.year || prev?.year || '',
            cloudSynced: true,
            updatedAt: cTs || now,
          };
          if (localHasNewerEp) {
            toPush.push(nextEntry);
          }
          byKey.set(k, nextEntry);
          historyChanged = true;
        } else if (prev && !prev.cloudSynced) {
          const { mergedEp: mergedEpProg } = _mergeEpMaps(c.epProgress, prev.epProgress, cTs, pTs);
          const nextEntry = { ...prev, key: k, historyId: k, epProgress: mergedEpProg, cloudSynced: false };
          toPush.push(nextEntry);
          byKey.set(k, nextEntry);
          historyChanged = true;
        }
      }
      if (toPush.length) {
        const batchItems = toPush.slice(0, 20).map((item) => ({
          key: item.key,
          tmdbId: String(item.tmdbId || ''),
          imdbId: String(item.imdbId || ''),
          mediaType: item.mediaType === 'tv' ? 'tv' : 'movie',
          provider: item.catalogProvider || item.provider || 'cinema',
          catalogProvider: item.catalogProvider || item.provider || 'cinema',
          streamType: item.streamType || '',
          videoId: String(item.videoId || ''),
          title: item.title || 'Video',
          originalTitle: item.originalTitle || '',
          seriesTitle: item.seriesTitle || '',
          channel: String(item.channel || ''),
          channelId: String(item.channelId || ''),
          channelAvatar: String(item.channelAvatar || ''),
          thumbnail: item.thumbnail || item.poster || '',
          poster: item.poster || item.thumbnail || '',
          backdrop: item.backdrop || '',
          year: String(item.year || ''),
          season: parseSeasonNum(item.season, 1),
          episode: Number(item.episode || 1),
          position: Math.max(0, Math.floor(Number(item.currentTime ?? item.position ?? 0))),
          currentTime: Math.max(0, Math.floor(Number(item.currentTime ?? item.position ?? 0))),
          duration: Math.max(0, Math.floor(Number(item.duration || 0))),
          percent: Number(item.percent || 0),
          completed: Boolean(item.completed),
          epProgress: item.epProgress || {},
          url: item.url || '',
          sourceUrl: item.officialUrl || item.url || '',
          updatedAt: _normTs(item.updatedAt) || Date.now(),
        }));
        const pushedKeys = new Set(batchItems.map((b) => b.key));
        fetch('/api/user/progress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ..._authHdrs() },
          body: JSON.stringify({ action: 'bulk_upsert', items: batchItems }),
          keepalive: true,
        }).then((r) => {
          if (!r?.ok) return;
          try {
            const curList = JSON.parse(localStorage.getItem(_historyKey(effScope)) || '[]');
            let changed = false;
            for (const item of curList) {
              const ik = _boundProgressKey(item.historyId || item.key || '');
              if (ik && pushedKeys.has(ik) && !item.cloudSynced) {
                item.cloudSynced = true;
                changed = true;
              }
            }
            if (changed) localStorage.setItem(_historyKey(effScope), JSON.stringify(curList.slice(0, 50)));
          } catch (_) {}
        }).catch(() => {});
      }
      if (historyChanged || effScope !== startScope) {
        const merged = [...byKey.values()].sort((a, b) => _normTs(b.updatedAt) - _normTs(a.updatedAt)).slice(0, 50);
        try { localStorage.setItem(_historyKey(effScope), JSON.stringify(merged)); } catch (e) { /* ignore */ }
      }
    }
    const validW = wRes.status === 'fulfilled' && wRes.value?.authenticated === true && Array.isArray(wRes.value?.items) ? wRes.value.items : null;
    if (Array.isArray(validW)) {
      const cloudWlist = validW;
      const cloudFavKeys = new Set();
      for (const cw of cloudWlist) {
        const mtype = cw.mediaType === 'tv' ? 'tv' : 'movie';
        const fk = _boundProgressKey(cw.key || (cw.tmdbId ? `${mtype}:${cw.tmdbId}` : cw.title || ''));
        if (fk) cloudFavKeys.add(fk);
      }
      const localFavs = getFavorites();
      const byFav = new Map();
      const favsToPush = [];
      for (const f of localFavs) {
        const fk = _boundProgressKey(f.key || (f.tmdbId ? `${f.mediaType || 'movie'}:${f.tmdbId}` : f.favId || ''));
        if (!fk) continue;
        if (!cloudFavKeys.has(fk) && f.cloudSynced) {
          favsChanged = true;
          continue;
        }
        if (!cloudFavKeys.has(fk) && !f.cloudSynced) {
          favsToPush.push({ ...f, key: fk });
        }
        byFav.set(fk, { ...f, key: fk });
      }
      for (const cw of cloudWlist) {
        const mtype = cw.mediaType === 'tv' ? 'tv' : 'movie';
        const fk = _boundProgressKey(cw.key || (cw.tmdbId ? `${mtype}:${cw.tmdbId}` : cw.title || ''));
        if (!fk) continue;
        const prevFav = byFav.get(fk);
        if (!prevFav) {
          const favId = String(cw.tmdbId || fk.split(':')[1] || fk);
          byFav.set(fk, {
            favId,
            key: fk,
            tmdbId: cw.tmdbId || '',
            videoId: cw.videoId || '',
            imdbId: cw.imdbId || '',
            mediaType: mtype,
            title: cw.title || 'Yapım',
            originalTitle: cw.originalTitle || cw.title || '',
            channel: cw.channel || '',
            channelId: cw.channelId || '',
            channelAvatar: cw.channelAvatar || '',
            duration: Number(cw.duration || 0) || 0,
            url: cw.url || cw.sourceUrl || '',
            year: cw.year || '',
            rating: Number(cw.rating || 8.0) || 8.0,
            thumbnail: cw.thumbnail || cw.poster || '',
            poster: cw.poster || cw.thumbnail || '',
            backdrop: cw.backdrop || cw.poster || cw.thumbnail || '',
            provider: cw.provider || 'cinema',
            cloudSynced: true,
            addedAt: _normTs(cw.addedAt) || now,
          });
          favsChanged = true;
        } else {
          const mergedRating = Number(prevFav.rating || 0) > 0 ? Number(prevFav.rating) : (Number(cw.rating || 0) > 0 ? Number(cw.rating) : 8.0);
          byFav.set(fk, {
            ...prevFav,
            key: fk,
            title: cw.title || prevFav.title || 'Yapım',
            originalTitle: prevFav.originalTitle || cw.originalTitle || cw.title || '',
            backdrop: prevFav.backdrop || cw.backdrop || cw.poster || cw.thumbnail || '',
            poster: cw.poster || cw.thumbnail || prevFav.poster || prevFav.thumbnail || '',
            thumbnail: cw.thumbnail || cw.poster || prevFav.thumbnail || prevFav.poster || '',
            rating: mergedRating,
            cloudSynced: true,
          });
          if (!prevFav.cloudSynced) favsChanged = true;
        }
      }
      for (const fav of favsToPush.slice(0, 30)) {
        fetch('/api/user/watchlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ..._authHdrs() },
          body: JSON.stringify({
            action: 'add',
            key: fav.key,
            tmdbId: String(fav.tmdbId || fav.favId || ''),
            videoId: String(fav.videoId || ''),
            imdbId: String(fav.imdbId || ''),
            mediaType: fav.mediaType === 'tv' ? 'tv' : 'movie',
            provider: fav.provider || 'cinema',
            title: fav.title || 'Yapım',
            channel: String(fav.channel || ''),
            channelId: String(fav.channelId || ''),
            channelAvatar: String(fav.channelAvatar || ''),
            duration: Number(fav.duration || 0) || 0,
            url: String(fav.url || ''),
            thumbnail: fav.thumbnail || fav.poster || '',
            poster: fav.poster || fav.thumbnail || '',
            year: String(fav.year || ''),
            rating: Number(fav.rating || 8.0) || 8.0,
          }),
          keepalive: true,
        }).then((r) => {
          if (!r?.ok) return;
          try {
            const curFavs = JSON.parse(localStorage.getItem(_favKey(effScope)) || '[]');
            let changed = false;
            for (const item of curFavs) {
              const ik = _boundProgressKey(item.key || (item.tmdbId ? `${item.mediaType || 'movie'}:${item.tmdbId}` : item.favId || ''));
              if (ik === fav.key && !item.cloudSynced) {
                item.cloudSynced = true;
                changed = true;
              }
            }
            if (changed) localStorage.setItem(_favKey(effScope), JSON.stringify(curFavs.slice(0, 60)));
          } catch (_) {}
        }).catch(() => {});
      }
      if (favsChanged || effScope !== startScope) {
        const mergedFavs = [...byFav.values()].sort((a, b) => _normTs(b.addedAt) - _normTs(a.addedAt)).slice(0, 60);
        try { localStorage.setItem(_favKey(effScope), JSON.stringify(mergedFavs)); } catch (e) { /* ignore */ }
      }
    }
    const validM = mRes.status === 'fulfilled' && mRes.value?.authenticated === true && Array.isArray(mRes.value?.items) ? mRes.value.items : null;
    if (validM && validM.length) {
      const localMus = (() => { try { return JSON.parse(localStorage.getItem(_musicKey(effScope)) || '[]'); } catch (e) { return []; } })();
      const byMus = new Map();
      for (const lm of (Array.isArray(localMus) ? localMus : [])) {
        const mk = `${(lm.artist || '').toLowerCase()}|${(lm.songTitle || '').toLowerCase()}`;
        if (mk !== '|') byMus.set(mk, lm);
      }
      for (const cm of validM) {
        const mk = `${(cm.artist || '').toLowerCase()}|${(cm.songTitle || '').toLowerCase()}`;
        if (mk === '|') continue;
        if (!byMus.has(mk)) {
          byMus.set(mk, cm);
          musicChanged = true;
        }
      }
      if (musicChanged) {
        const mergedMus = [...byMus.values()].sort((a, b) => _normTs(b.playedAt) - _normTs(a.playedAt)).slice(0, 20);
        try { localStorage.setItem(_musicKey(effScope), JSON.stringify(mergedMus)); } catch (e) { /* ignore */ }
      }
    }
    let ytPrefsChanged = false;
    const validY = yRes?.status === 'fulfilled' && yRes.value?.authenticated === true && yRes.value?.prefs ? yRes.value.prefs : null;
    if (validY) {
      const localY = getYtPrefs();
      if (_normTs(validY.updatedAt) >= _normTs(localY.updatedAt) || !(localY.subscriptions?.length || localY.likedVideos?.length)) {
        try {
          localStorage.setItem(_ytPrefsKey(effScope), JSON.stringify(validY));
          _ytFeedCache.clear();
          ytPrefsChanged = true;
        } catch (e) { /* ignore */ }
      }
    }
    let prefsChanged = false;
    const validPrefs = prefRes?.status === 'fulfilled' && prefRes.value?.authenticated === true && prefRes.value?.preferences ? prefRes.value.preferences : null;
    if (validPrefs && Number(validPrefs.updatedAt || 0) > 0) {
      prefsChanged = applyCloudUserPrefs(validPrefs);
    }
    if (historyChanged || favsChanged || musicChanged || ytPrefsChanged || prefsChanged) set({ cloudSyncedAt: Date.now(), ytPrefsUpdated: Date.now() });
  } catch (e) { /* ignore */ }
  return { historyChanged, favsChanged, musicChanged };
  })().finally(() => {
    _cloudSyncInFlight = null;
  });
  return _cloudSyncInFlight;
}

export function getWatchHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(_historyKey()) || '[]');
    if (!Array.isArray(raw)) return [];
    let modified = false;
    const sanitized = raw.map((item) => {
      if (!item || typeof item !== 'object') return item;
      let itMod = false;
      let poster = typeof item.poster === 'string' ? item.poster.trim() : '';
      let thumb = typeof item.thumbnail === 'string' ? item.thumbnail.trim() : '';
      let bdrop = typeof item.backdrop === 'string' ? item.backdrop.trim() : '';
      const titleStr = String(item.title || '');

      // Fix Solo Leveling mismatched One Piece backdrop/poster or invalid hash
      if (/solo leveling/i.test(titleStr) && (bdrop.includes('4Mt7WHox67uJ1yErwTBFcV8KWgG') || thumb.includes('4Mt7WHox67uJ1yErwTBFcV8KWgG') || poster.includes('4Mt7WHox67uJ1yErwTBFcV8KWgG') || bdrop.includes('od5S7r2v306B2eR0E5t6vP8K2wG') || thumb.includes('od5S7r2v306B2eR0E5t6vP8K2wG') || poster.includes('od5S7r2v306B2eR0E5t6vP8K2wG'))) {
        poster = 'https://image.tmdb.org/t/p/w500/geCRueV3ElhRTr0xtJuEWJt6dJ1.jpg';
        bdrop = 'https://image.tmdb.org/t/p/w780/xMNH87maNLt9n2bMDYeI6db5VFm.jpg';
        thumb = poster;
        itMod = true;
      }

      // Purge dark fallback svg / undefined strings so dynamic poster route takes over
      if (poster.includes('watchlivo-poster.svg') || poster === 'undefined' || poster === 'null') {
        poster = '';
        itMod = true;
      }
      if (thumb.includes('watchlivo-poster.svg') || thumb === 'undefined' || thumb === 'null') {
        thumb = '';
        itMod = true;
      }
      if (bdrop.includes('watchlivo-poster.svg') || bdrop === 'undefined' || bdrop === 'null') {
        bdrop = '';
        itMod = true;
      }

      // If all images are missing/blank, populate authentic dynamic poster route
      if (!poster && !thumb && !bdrop && titleStr) {
        const cleanT = titleStr.replace(/\s*(?:[—–-]\s*)?(?:S\d+\s*:\s*B\d+|\d+\.\s*Sezon\s*\d+\.\s*Bölüm).*$/i, '').split(' — ')[0].replace(/\s*\(\s*(?:19|20)\d{2}\s*\)\s*$/, '').trim();
        const yr = item.year || (titleStr.match(/\((19\d{2}|20\d{2})\)/) || [])[1] || '';
        const mt = item.mediaType || (/sezon|bölüm|s\d+:b\d+/i.test(titleStr) ? 'tv' : 'movie');
        const qp = `tid=${encodeURIComponent(item.tmdbId || '')}&t=${encodeURIComponent(cleanT || titleStr)}&y=${encodeURIComponent(yr)}&mt=${encodeURIComponent(mt)}`;
        poster = `/api/rave/poster?${qp}`;
        thumb = poster;
        itMod = true;
      }

      if (itMod) {
        modified = true;
        return { ...item, poster, thumbnail: thumb || poster, backdrop: bdrop || poster };
      }
      return item;
    });
    if (modified) {
      try { localStorage.setItem(_historyKey(), JSON.stringify(sanitized)); } catch (e) { /* ignore */ }
    }
    return sanitized;
  } catch (e) {
    return [];
  }
}

export function getContinueWatching() {
  return getWatchHistory().filter((it) => it && !it.completed && Number(it.percent || 0) < 95);
}

export function clearWatchHistory() {
  try {
    localStorage.setItem(_historyKey(), '[]');
    set({});
  } catch (e) { /* ignore */ }
  if (typeof fetch === 'function' && isCloudAuthenticated()) {
    fetch('/api/user/progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHdrs() },
      body: JSON.stringify({ action: 'clear' }),
      keepalive: true,
    }).catch(() => {});
  }
}

export function removeWatchProgress(itemKey) {
  const k = _boundProgressKey(itemKey);
  if (!k) return;
  let removedCloudKey = k;
  try {
    const prev = getWatchHistory();
    const matched = prev.find((it) => String(it.historyId || it.key || '') === k || String(it.tmdbId || '') === k);
    if (matched) {
      const mtype = matched.mediaType === 'tv' ? 'tv' : 'movie';
      removedCloudKey = matched.tmdbId
        ? _boundProgressKey(`${mtype}:${matched.tmdbId}`)
        : _boundProgressKey(matched.historyId || matched.key || k);
    }
    _lastCloudProgPush.delete(removedCloudKey);
    _lastCloudProgPush.delete(k);
    const next = prev.filter((it) => {
      const itKey = _boundProgressKey(it.historyId || it.key || '');
      const itCanon = it.tmdbId ? _boundProgressKey(`${it.mediaType === 'tv' ? 'tv' : 'movie'}:${it.tmdbId}`) : '';
      return itKey !== k && itKey !== removedCloudKey && String(it.tmdbId || '') !== k && (!itCanon || itCanon !== removedCloudKey);
    });
    localStorage.setItem(_historyKey(), JSON.stringify(next));
    set({});
  } catch (e) { /* ignore */ }
  if (typeof fetch === 'function' && isCloudAuthenticated()) {
    fetch('/api/user/progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHdrs() },
      body: JSON.stringify({ action: 'remove', key: removedCloudKey }),
      keepalive: true,
    }).catch(() => {});
  }
}

export function findSavedProgress(mediaOrItem, season = null, episode = null, opts = {}) {
  if (!mediaOrItem) return null;
  const includeCompleted = Boolean(opts?.includeCompleted);
  const list = getWatchHistory();
  if (!list.length) return null;
  const mtype = (mediaOrItem.mediaType === 'tv' || mediaOrItem.type === 'SHOW') ? 'tv' : 'movie';
  const tid = String(mediaOrItem.tmdbId || (/^\d+$/.test(String(mediaOrItem.id || '')) ? mediaOrItem.id : '') || '').trim();
  const baseTitle = String(mediaOrItem.seriesTitle || mediaOrItem.originalTitle || mediaOrItem.title || '').split(' — ')[0].trim().toLowerCase();
  const hit = list.find((it) => {
    if (!it) return false;
    const itType = it.mediaType === 'tv' ? 'tv' : 'movie';
    if (tid && String(it.tmdbId || '').trim() === tid && itType === mtype) return true;
    if (mediaOrItem.videoId && it.videoId && String(it.videoId) === String(mediaOrItem.videoId)) return true;
    const itBase = String(it.seriesTitle || it.originalTitle || it.title || '').split(' — ')[0].trim().toLowerCase();
    return Boolean(!tid && baseTitle && baseTitle.length >= 2 && itBase === baseTitle && itType === mtype);
  });
  if (!hit) return null;
  const effSeason = season ?? mediaOrItem.season ?? null;
  const effEpisode = episode ?? mediaOrItem.episode ?? null;
  const parsedEffS = (effSeason != null && effSeason !== '' && typeof effSeason !== 'boolean') ? Number(effSeason) : NaN;
  if (mtype === 'tv' && Number.isFinite(parsedEffS) && parsedEffS >= 0 && effEpisode != null && Number(effEpisode) > 0) {
    const sNum = Math.floor(parsedEffS);
    const eNum = Math.max(1, Number(effEpisode) || 1);
    const hitS = (hit.season !== undefined && hit.season !== null && hit.season !== '' && typeof hit.season !== 'boolean' && Number.isFinite(Number(hit.season))) ? Math.floor(Number(hit.season)) : 1;
    if (hitS === sNum && Number(hit.episode || 1) === eNum) {
      if (hit.completed || Number(hit.percent || 0) >= 95) {
        return includeCompleted ? { ...hit, completed: true, percent: Math.max(95, Number(hit.percent || 100)) } : null;
      }
      return hit;
    }
    const epSaved = hit.epProgress && typeof hit.epProgress === 'object' ? hit.epProgress[`${sNum}:${eNum}`] : null;
    const epPctVal = Number(epSaved?.pct ?? epSaved?.percent ?? 0);
    if (epSaved && (epSaved.completed || epPctVal >= 95)) {
      if (!includeCompleted) return null;
      return {
        ...hit,
        season: sNum,
        episode: eNum,
        currentTime: 0,
        position: 0,
        duration: Math.max(0, Math.floor(Number(epSaved.duration || epSaved.dur || hit.duration || 0))),
        percent: Math.max(95, epPctVal || 100),
        completed: true,
      };
    }
    const epSec = Math.floor(Number(epSaved?.currentTime ?? epSaved?.position ?? epSaved?.pos ?? 0));
    if (epSaved && epSec > 3) {
      return {
        ...hit,
        season: sNum,
        episode: eNum,
        currentTime: epSec,
        position: epSec,
        duration: Math.max(0, Math.floor(Number(epSaved.duration || epSaved.dur || hit.duration || 0))),
        percent: epPctVal,
      };
    }
    return null;
  }
  if (hit.completed || Number(hit.percent || 0) >= 95) {
    return includeCompleted ? { ...hit, completed: true, percent: Math.max(95, Number(hit.percent || 100)) } : null;
  }
  return hit;
}

export function saveWatchProgress(media, currentTime, duration, opts = {}) {
  if (!media || (!media.url && !media.videoId && !media.tmdbId)) return;
  const rawDur = Math.floor(Number(duration || media.duration || 0));
  const rawTime = Number.isFinite(Number(currentTime)) && Number(currentTime) > 3 ? Math.floor(Number(currentTime)) : 0;
  const mtype = media.mediaType === 'tv' ? 'tv' : 'movie';
  const isSeries = mtype === 'tv';
  const id = _boundProgressKey(media.tmdbId ? `${mtype}:${media.tmdbId}` : String(media.key || media.videoId || media.url || media.title || ''));
  const existingList = getWatchHistory();
  const prev = existingList.find((item) => String(item.historyId || item.key || '') === id);
  const parsedMediaS = (media.season !== undefined && media.season !== null && media.season !== '' && typeof media.season !== 'boolean') ? Number(media.season) : NaN;
  const sNum = (Number.isFinite(parsedMediaS) && parsedMediaS >= 0) ? Math.floor(parsedMediaS) : 1;
  const eNum = Math.max(1, Number(media.episode || 1));
  const prevS = (prev?.season !== undefined && prev?.season !== null && prev?.season !== '' && typeof prev?.season !== 'boolean' && Number.isFinite(Number(prev.season))) ? Math.floor(Number(prev.season)) : 1;
  const sameEp = Boolean(prev && (!isSeries || (prevS === sNum && Number(prev.episode || 1) === eNum)));
  const prevEpObj = (!sameEp && isSeries && prev?.epProgress) ? prev.epProgress[`${sNum}:${eNum}`] : null;
  const prevTime = sameEp
    ? Math.max(0, Math.floor(Number(prev.currentTime ?? prev.position ?? prev.pos ?? 0)))
    : Math.max(0, Math.floor(Number(prevEpObj?.currentTime ?? prevEpObj?.position ?? prevEpObj?.pos ?? 0)));
  const preserveExistingPos = !opts?.resetPosition && opts?.preserveExistingPos !== false;
  const resumeTime = ((rawTime === 0 && prevTime > 3 && preserveExistingPos) || (prevTime > 30 && rawTime > 0 && rawTime < 15 && preserveExistingPos && !opts?.allowRewind))
    ? prevTime
    : rawTime;
  const dur = rawDur > 0 ? rawDur : (sameEp ? Math.max(0, Math.floor(Number(prev?.duration || 0))) : Math.max(0, Math.floor(Number(prevEpObj?.duration || 0))));
  const prevEpPct = sameEp ? Number(prev?.percent || 0) : Number(prevEpObj?.percent || 0);
  const pct = resumeTime <= 0
    ? 0
    : (dur > 30
      ? Math.max(1, Math.min(100, Math.round((resumeTime / dur) * 100)))
      : (prevEpPct > 0 ? Math.min(99, Math.round(prevEpPct)) : 1));
  const epFinished = Boolean(opts?.completed || (dur > 180 && pct >= 95) || (isSeries && pct >= 95));
  const completed = isSeries ? false : Boolean(opts?.completed || (dur > 180 && pct >= 95));
  const epMap = { ...(prev?.epProgress && typeof prev.epProgress === 'object' ? prev.epProgress : {}) };
  if (isSeries) {
    epMap[`${sNum}:${eNum}`] = {
      currentTime: resumeTime,
      position: resumeTime,
      pos: resumeTime,
      duration: dur,
      dur,
      percent: epFinished ? 100 : pct,
      pct: epFinished ? 100 : pct,
      updatedAt: Date.now(),
    };
  }
  const savedSeason = sNum;
  const savedEpisode = isSeries && epFinished ? eNum + 1 : eNum;
  const savedTime = isSeries && epFinished ? 0 : resumeTime;
  const savedPct = isSeries && epFinished ? 0 : pct;
  const origTitle = media.originalTitle || prev?.originalTitle || '';
  const serTitle = isSeries ? (media.seriesTitle || prev?.seriesTitle || String(media.title || prev?.title || '').split(' — ')[0].trim()) : '';
  const catProv = media.catalogProvider || media.provider || prev?.catalogProvider || 'cinema';
  const sType = media.streamType || prev?.streamType || '';
  const now = Date.now();
  const prevPush = _lastCloudProgPush.get(id) || 0;
  const shouldPushCloud = Boolean(typeof fetch === 'function' && isCloudAuthenticated() && (opts?.forceCloud || completed || epFinished || now - prevPush >= 12000));
  try {
    const list = existingList.filter((item) => String(item.historyId || item.key || '') !== id);
    const effSavedPoster = media.poster || media.thumbnail || prev?.poster || prev?.thumbnail || (media.title ? `/api/rave/poster?tid=${encodeURIComponent(media.tmdbId || '')}&t=${encodeURIComponent(media.title || '')}&y=${encodeURIComponent(media.year || '')}&mt=${encodeURIComponent(mtype)}` : '');
    const effSavedBackdrop = media.backdrop || prev?.backdrop || effSavedPoster || '';
    list.unshift({
      historyId: id,
      key: id,
      title: media.title || prev?.title || 'Video',
      originalTitle: origTitle,
      seriesTitle: serTitle,
      channel: media.channel || media.artist || prev?.channel || '',
      channelId: media.channelId || prev?.channelId || '',
      channelAvatar: media.channelAvatar || prev?.channelAvatar || '',
      thumbnail: effSavedPoster,
      poster: effSavedPoster,
      backdrop: effSavedBackdrop,
      provider: catProv,
      catalogProvider: catProv,
      streamType: sType,
      tmdbId: media.tmdbId || prev?.tmdbId || '',
      imdbId: media.imdbId || prev?.imdbId || '',
      mediaType: mtype,
      season: savedSeason,
      episode: savedEpisode,
      year: media.year || prev?.year || '',
      url: media.url || prev?.url || '',
      officialUrl: media.officialUrl || prev?.officialUrl || '',
      videoId: media.videoId || prev?.videoId || '',
      currentTime: savedTime,
      position: savedTime,
      duration: dur,
      percent: savedPct,
      completed,
      epProgress: epMap,
      cloudSynced: false,
      updatedAt: now,
    });
    localStorage.setItem(_historyKey(), JSON.stringify(list.slice(0, 50)));
  } catch (e) { /* ignore */ }
  if (shouldPushCloud) {
    _lastCloudProgPush.set(id, now);
    fetch('/api/user/progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHdrs() },
      body: JSON.stringify({
        action: 'upsert',
        key: id,
        tmdbId: String(media.tmdbId || ''),
        imdbId: String(media.imdbId || ''),
        mediaType: mtype,
        provider: catProv,
        catalogProvider: catProv,
        streamType: sType,
        videoId: String(media.videoId || prev?.videoId || ''),
        title: media.title || 'Video',
        originalTitle: origTitle,
        seriesTitle: serTitle,
        channel: String(media.channel || media.artist || prev?.channel || ''),
        channelId: String(media.channelId || prev?.channelId || ''),
        channelAvatar: String(media.channelAvatar || prev?.channelAvatar || ''),
        thumbnail: media.thumbnail || media.poster || '',
        poster: media.poster || media.thumbnail || '',
        backdrop: media.backdrop || '',
        year: String(media.year || ''),
        season: savedSeason,
        episode: savedEpisode,
        position: savedTime,
        currentTime: savedTime,
        duration: dur,
        percent: savedPct,
        completed,
        epProgress: epMap,
        url: media.url || prev?.url || '',
        sourceUrl: media.officialUrl || prev?.officialUrl || media.url || '',
        updatedAt: now,
      }),
      keepalive: true,
    }).then((r) => {
      if (!r?.ok) return;
      try {
        const curList = getWatchHistory();
        const idx = curList.findIndex((x) => String(x.historyId || x.key || '') === id);
        if (idx >= 0 && !curList[idx].cloudSynced) {
          curList[idx] = { ...curList[idx], cloudSynced: true };
          localStorage.setItem(_historyKey(), JSON.stringify(curList.slice(0, 50)));
        }
      } catch (_) {}
    }).catch(() => {});
  }
}

export function getFavorites() {
  try { return JSON.parse(localStorage.getItem(_favKey()) || '[]'); } catch (e) { return []; }
}

export function isFavoriteMedia(item) {
  if (!item) return false;
  const mtype = item.mediaType === 'tv' || item.type === 'SHOW' ? 'tv' : 'movie';
  const id = String(item.tmdbId || item.id || item.videoId || item.url || item.title || '').trim();
  if (!id) return false;
  const ikey = _boundProgressKey(item.key || (item.tmdbId || item.id ? `${mtype}:${item.tmdbId || item.id}` : `${mtype}:${id}`));
  return getFavorites().some((f) => (id && String(f.favId || '').trim() === id) || (ikey && _boundProgressKey(f.key || '') === ikey));
}

export function toggleFavoriteMedia(item) {
  if (!item) return false;
  const mtype = item.mediaType === 'tv' || item.type === 'SHOW' ? 'tv' : 'movie';
  const id = String(item.tmdbId || item.id || item.videoId || item.url || item.title || '').trim();
  if (!id) return false;
  const ikey = _boundProgressKey(item.key || `${mtype}:${id}`);
  const list = getFavorites();
  const exists = list.some((f) => String(f.favId) === id || _boundProgressKey(f.key || '') === ikey);
  const next = exists
    ? list.filter((f) => String(f.favId) !== id && _boundProgressKey(f.key || '') !== ikey)
    : [{
        favId: id,
        key: ikey,
        tmdbId: item.tmdbId || item.id || '',
        videoId: item.videoId || '',
        channel: item.channel || '',
        channelId: item.channelId || '',
        channelAvatar: item.channelAvatar || '',
        duration: Number(item.duration || 0) || 0,
        url: item.url || '',
        thumbnail: item.thumbnail || item.poster || '',
        imdbId: item.imdbId || '',
        mediaType: mtype,
        title: item.title || 'Yapım',
        originalTitle: item.originalTitle || item.title || '',
        year: item.year || '',
        rating: item.rating || 8.0,
        poster: item.poster || item.thumbnail || '',
        backdrop: item.backdrop || item.poster || item.thumbnail || '',
        provider: item.catalogProvider || item.provider || 'netflix',
        cloudSynced: false,
        addedAt: Date.now(),
      }, ...list].slice(0, 60);
  try { localStorage.setItem(_favKey(), JSON.stringify(next)); } catch (e) { /* ignore */ }
  if (typeof fetch === 'function' && isCloudAuthenticated()) {
    fetch('/api/user/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHdrs() },
      body: JSON.stringify({
        action: exists ? 'remove' : 'add',
        key: ikey,
        tmdbId: String(item.tmdbId || item.id || ''),
        videoId: String(item.videoId || ''),
        imdbId: String(item.imdbId || ''),
        mediaType: mtype,
        provider: item.catalogProvider || item.provider || 'cinema',
        title: item.title || 'Yapım',
        channel: String(item.channel || ''),
        channelId: String(item.channelId || ''),
        channelAvatar: String(item.channelAvatar || ''),
        duration: Number(item.duration || 0) || 0,
        url: String(item.url || ''),
        thumbnail: item.thumbnail || item.poster || '',
        poster: item.poster || item.thumbnail || '',
        year: String(item.year || ''),
        rating: Number(item.rating || 8.0) || 8.0,
      }),
      keepalive: true,
    }).then((r) => {
      if (!r?.ok || exists) return;
      try {
        const curFavs = getFavorites();
        const idx = curFavs.findIndex((f) => String(f.favId) === id || _boundProgressKey(f.key || '') === ikey);
        if (idx >= 0 && !curFavs[idx].cloudSynced) {
          curFavs[idx] = { ...curFavs[idx], cloudSynced: true };
          localStorage.setItem(_favKey(), JSON.stringify(curFavs.slice(0, 60)));
        }
      } catch (_) {}
    }).catch(() => {});
  }
  return !exists;
}

let _lastSocialSyncAt = 0;

function _socialUidParam() {
  const s = state.self;
  return String(s?.uid || s?.id || s?.handle || '').trim();
}

function _syncSelfWatchStats(data) {
  if (!data || typeof data !== 'object' || !state.self) return false;
  const rawWm = data.watchMinutes !== undefined ? data.watchMinutes : (data.self?.watchMinutes ?? data.profile?.watchMinutes);
  const rawMedal = data.medal !== undefined ? data.medal : (data.self?.medal ?? data.profile?.medal);
  const hasWm = rawWm !== undefined && rawWm !== null && Number.isFinite(Number(rawWm));
  const hasMedal = rawMedal !== undefined && rawMedal !== null;
  if (!hasWm && !hasMedal) return false;

  let changed = false;
  const nextSelf = { ...state.self };
  if (hasWm) {
    const wm = Math.max(0, Math.floor(Number(rawWm)));
    if (state.self.watchMinutes !== wm) {
      nextSelf.watchMinutes = wm;
      changed = true;
    }
  }
  if (hasMedal) {
    let sameMedal = state.self.medal === rawMedal;
    if (!sameMedal && typeof state.self.medal === 'object' && typeof rawMedal === 'object') {
      try { sameMedal = JSON.stringify(state.self.medal) === JSON.stringify(rawMedal); } catch (_) {}
    }
    if (!sameMedal) {
      nextSelf.medal = rawMedal;
      changed = true;
    }
  }
  if (!changed) return false;

  state.self = nextSelf;
  if (!state.self.isGuest) {
    try {
      const stored = JSON.parse(localStorage.getItem('vortex_profile_v2') || 'null');
      if (stored && typeof stored === 'object') {
        if (hasWm) stored.watchMinutes = nextSelf.watchMinutes;
        if (hasMedal) stored.medal = nextSelf.medal;
        localStorage.setItem('vortex_profile_v2', JSON.stringify(stored));
      }
    } catch (_) {}
  }
  return true;
}

function _applySocialPayload(data) {
  if (!data || typeof data !== 'object') return;
  const statsChanged = _syncSelfWatchStats(data);
  const prev = state.social || {};
  const friends = Array.isArray(data.friends) ? data.friends : (prev.friends || []);
  const requests = Array.isArray(data.requests) ? data.requests : (prev.requests || []);
  const outgoingRequests = Array.isArray(data.outgoingRequests) ? data.outgoingRequests : (prev.outgoingRequests || []);
  const blocked = Array.isArray(data.blocked) ? data.blocked : (prev.blocked || []);
  const privacy = (data.privacy && typeof data.privacy === 'object')
    ? { presenceVisibility: 'friends', hideWatching: false, hideLocation: false, hideFriends: false, allowInvites: 'friends', ...(prev.privacy || {}), ...data.privacy }
    : (prev.privacy || { presenceVisibility: 'friends', hideWatching: false, hideLocation: false, hideFriends: false, allowInvites: 'friends' });
  if (state.self && data.privacy && typeof data.privacy === 'object') {
    let selfChanged = false;
    for (const k of ['hideWatching', 'hideLocation', 'hideFriends']) {
      if (data.privacy[k] !== undefined && Boolean(state.self[k]) !== Boolean(data.privacy[k])) {
        state.self[k] = Boolean(data.privacy[k]);
        selfChanged = true;
      }
    }
    if (selfChanged && !state.self.isGuest) {
      try {
        const stored = JSON.parse(localStorage.getItem('vortex_profile_v2') || 'null');
        if (stored && typeof stored === 'object') {
          if (data.privacy.hideWatching !== undefined) stored.hideWatching = Boolean(data.privacy.hideWatching);
          if (data.privacy.hideLocation !== undefined) stored.hideLocation = Boolean(data.privacy.hideLocation);
          if (data.privacy.hideFriends !== undefined) stored.hideFriends = Boolean(data.privacy.hideFriends);
          localStorage.setItem('vortex_profile_v2', JSON.stringify(stored));
        }
      } catch (_) {}
    }
  }
  const onlineCount = Number.isFinite(Number(data.onlineCount)) ? Number(data.onlineCount) : friends.filter((f) => f?.online).length;
  const totalUnread = Number.isFinite(Number(data.totalUnread)) ? Number(data.totalUnread) : (prev.totalUnread || 0);
  try {
    localStorage.setItem(_friendsKey(), JSON.stringify(friends.map((f) => ({ ...f, id: f.uid || f.id }))));
  } catch (e) { /* ignore */ }
  set({
    ...(statsChanged ? { self: state.self } : {}),
    social: {
      ok: true,
      friends,
      onlineCount,
      requests,
      requestCount: requests.length,
      outgoingRequests,
      blocked,
      totalUnread,
      privacy,
      threads: Array.isArray(data.threads) ? data.threads : (prev.threads || []),
      loaded: true,
    },
    friendsUpdated: Date.now(),
  });
}

export async function syncSocialState(force = false) {
  if (typeof fetch !== 'function') return state.social;
  const now = Date.now();
  if (!force && state.social?.loaded && now - _lastSocialSyncAt < 4500) return state.social;
  _lastSocialSyncAt = now;
  try {
    const s = state.self || {};
    const qs = new URLSearchParams({
      uid: _socialUidParam(),
      name: s.name || '',
      handle: s.handle || '',
      color: s.color || '',
      avatarUrl: s.avatarUrl || '',
    });
    const r = await fetch(`/api/rave/social/state?${qs}`, { credentials: 'same-origin', cache: 'no-store', headers: _authHdrs() });
    if (r.ok) {
      const data = await r.json();
      if (data?.ok) _applySocialPayload(data);
    }
  } catch (e) { /* ignore */ }
  return state.social;
}

async function _edgeFetchWithRetry(url, initFactory) {
  if (!getEdgeToken()) await refreshEdgeToken().catch(() => '');
  let r = await fetch(url, initFactory());
  if ((r.status === 401 || r.status === 403)) {
    const cloned = r.clone();
    const errD = await cloned.json().catch(() => null);
    if (!errD || /edge|token|oturum|session/i.test(String(errD?.error || ''))) {
      await refreshEdgeToken({ force: true, prevToken: getEdgeToken() }).catch(() => '');
      r = await fetch(url, initFactory());
    }
  }
  return r;
}

export async function searchUsersServer(query) {
  const q = String(query || '').trim();
  if (!q || typeof fetch !== 'function') return [];
  try {
    const s = state.self || {};
    const qs = new URLSearchParams({
      q,
      uid: _socialUidParam(),
      name: s.name || '',
      handle: s.handle || '',
    });
    const r = await _edgeFetchWithRetry(`/api/rave/social/search?${qs}`, () => ({
      credentials: 'same-origin',
      cache: 'no-store',
      headers: _authHdrs(),
    }));
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data?.ok === false) {
      const out = [];
      const errObj = { status: r.status || 503, data };
      out._unavailable = isEdgeUnavailable(errObj);
      out._error = humanApiError(errObj, 'Kullanıcı araması şu an yanıt vermiyor.', 'Kullanıcı arama servisi şu an kenar sunucuda kullanılamıyor.');
      return out;
    }
    return Array.isArray(data?.users) ? data.users : [];
  } catch (e) {
    const out = [];
    out._unavailable = true;
    out._error = humanApiError(e, 'Kullanıcı araması başarısız oldu.');
    return out;
  }
}

export async function sendFriendRequest(targetIdent, extra = {}) {
  const s = state.self || {};
  const cleanIdent = String(targetIdent || '').trim();
  try {
    const payload = {
      action: 'request',
      uid: _socialUidParam(),
      fromName: s.name || 'İzleyici',
      fromHandle: s.handle || '',
      color: s.color || '#27DCC8',
      avatarUrl: s.avatarUrl || '',
      target: cleanIdent,
      targetName: cleanIdent,
      ...(cleanIdent.startsWith('@') ? { targetHandle: cleanIdent } : {}),
      ...extra,
    };
    const r = await _edgeFetchWithRetry('/api/rave/social/friends', () => ({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ..._authHdrs() },
      body: JSON.stringify(payload),
    }));
    const data = await r.json().catch(() => ({ ok: false, error: 'Sunucu yanıtı alınamadı.' }));
    if (!r.ok || !data?.ok) {
      const errObj = { status: r.status || 503, data };
      return {
        ok: false,
        status: r.status,
        unavailable: isEdgeUnavailable(errObj),
        error: humanApiError(errObj, 'Arkadaşlık isteği gönderilemedi.', 'Sosyal servisler şu an kenar sunucuda kullanılamıyor.'),
      };
    }
    _applySocialPayload(data);
    return data;
  } catch (e) {
    return { ok: false, status: 0, unavailable: true, error: humanApiError(e, 'Arkadaşlık isteği gönderilemedi.') };
  }
}

export async function updateFriendAction(action, payload = {}) {
  const s = state.self || {};
  try {
    const bodyObj = {
      action,
      uid: _socialUidParam(),
      fromName: s.name || 'İzleyici',
      fromHandle: s.handle || '',
      color: s.color || '#27DCC8',
      avatarUrl: s.avatarUrl || '',
      ...payload,
    };
    const r = await _edgeFetchWithRetry('/api/rave/social/friends', () => ({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ..._authHdrs() },
      body: JSON.stringify(bodyObj),
    }));
    const data = await r.json().catch(() => ({ ok: false }));
    if (!r.ok || !data?.ok) {
      const errObj = { status: r.status || 503, data };
      return {
        ok: false,
        status: r.status,
        unavailable: isEdgeUnavailable(errObj),
        error: humanApiError(errObj, 'Sosyal işlem tamamlanamadı.', 'Sosyal servisler şu an kenar sunucuda kullanılamıyor.'),
      };
    }
    _applySocialPayload(data);
    return data;
  } catch (e) {
    return { ok: false, status: 0, unavailable: true, error: humanApiError(e, 'Sosyal işlem tamamlanamadı.') };
  }
}

export async function sendRoomInvite(targetOrPayload = {}, actionArg = 'send') {
  const payload = (typeof targetOrPayload === 'string')
    ? { targetUid: targetOrPayload, action: actionArg || 'send' }
    : (targetOrPayload || {});
  const s = state.self || {};
  const m = state.mesh;
  const rid = payload.roomId || m?.id || state.route?.params?.id || '';
  let pwd = payload.password || state.route?.params?.pwd || '';
  let syncTok = payload.syncToken || m?.syncToken || '';
  let cTok = '';
  try {
    if (!pwd && rid) pwd = sessionStorage.getItem('vortex_pwd_' + rid) || '';
    if (!syncTok && rid) syncTok = sessionStorage.getItem('vortex_st_' + rid) || '';
    if (rid) cTok = sessionStorage.getItem('vortex_ct_' + rid) || '';
  } catch (_) {}
  try {
    const r = await fetch('/api/rave/social/invite', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ..._authHdrs() },
      body: JSON.stringify({
        action: payload.action || actionArg || 'send',
        uid: _socialUidParam(),
        fromName: s.name || 'İzleyici',
        roomId: rid,
        clientId: state.clientId || '',
        clientToken: cTok || undefined,
        roomName: payload.roomName || m?.name || 'Watchlivo Odası',
        mediaTitle: payload.mediaTitle || m?.media?.title || '',
        mediaPoster: payload.mediaPoster || m?.media?.poster || m?.media?.backdrop || m?.media?.thumbnail || '',
        mediaProvider: payload.mediaProvider || m?.media?.provider || 'cinema',
        password: pwd,
        syncToken: syncTok,
        ...payload,
      }),
    });
    const data = await r.json().catch(() => ({ ok: false }));
    if (!r.ok || data?.ok === false) {
      const errObj = { status: r.status || 503, data };
      return {
        ok: false,
        status: r.status,
        unavailable: isEdgeUnavailable(errObj),
        error: humanApiError(errObj, 'Davet gönderilemedi.', 'Oda davet servisi şu an kenar sunucuda kullanılamıyor.'),
      };
    }
    return data;
  } catch (e) {
    return { ok: false, status: 0, unavailable: true, error: humanApiError(e, 'Davet gönderilemedi.') };
  }
}

export async function pushPresenceHeartbeat(override = {}) {
  if (typeof fetch !== 'function' || !state.self) return null;
  const authHdrs = _authHdrs();
  if (!authHdrs.Authorization) return null;
  const s = state.self;
  const m = state.mesh;
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const hideWatchFlag = Boolean(override.hideWatching ?? state.social?.privacy?.hideWatching ?? s.hideWatching);
  const visMode = state.social?.privacy?.presenceVisibility || 'friends';
  const isInRoom = Boolean(m?.id);
  const shareWatch = Boolean(isInRoom && !hideWatchFlag && visMode !== 'nobody' && (m?.privacy || 'public') !== 'private' && !m?.hasPassword);
  const mediaPlaying = isRoomMediaPlaying(m?.media);
  const activeVideo = (typeof document !== 'undefined')
    ? document.querySelector('.player-host video')
    : null;
  const isPlayingNow = Boolean(mediaPlaying && (!activeVideo || (!activeVideo.paused && !activeVideo.ended)));
  const defState = override.state || (shareWatch ? 'watching' : (hidden ? 'idle' : 'online'));
  try {
    const r = await fetch('/api/rave/social/presence', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', ...authHdrs },
      body: JSON.stringify({
        uid: _socialUidParam(),
        name: s.name || 'İzleyici',
        handle: s.handle || '',
        color: s.color || '#27DCC8',
        avatarUrl: s.avatarUrl || '',
        state: defState,
        isPlaying: Boolean(isInRoom && isPlayingNow),
        roomId: shareWatch ? (m?.id || '') : '',
        roomName: shareWatch ? (m?.name || '') : '',
        roomPrivacy: shareWatch ? (m?.privacy || 'public') : 'private',
        mediaTitle: shareWatch ? (m?.media?.title || '') : '',
        mediaPoster: shareWatch ? (m?.media?.poster || m?.media?.thumbnail || '') : '',
        mediaProvider: shareWatch ? (m?.media?.provider || '') : '',
        statusText: s.statusText || '',
        statusEmoji: s.statusEmoji || '🍿',
        hideWatching: Boolean(hideWatchFlag),
        visibility: visMode,
        ...override,
      }),
    });
    if (!r.ok) return null;
    const data = await r.json();
    if (data?.ok) {
      const statsChanged = _syncSelfWatchStats(data);
      const patch = {};
      if (statsChanged) patch.self = state.self;
      if (state.social) {
        const rc = Number.isFinite(Number(data.requestCount)) ? Number(data.requestCount) : state.social.requestCount;
        const tu = Number.isFinite(Number(data.totalUnread)) ? Number(data.totalUnread) : state.social.totalUnread;
        if (rc !== state.social.requestCount || tu !== state.social.totalUnread) {
          patch.social = { ...state.social, requestCount: rc, totalUnread: tu };
        }
      }
      if (patch.self || patch.social) {
        set(patch);
      }
    }
    return data;
  } catch (e) {
    return null;
  }
}

export function getFriends() {
  if (state.social?.loaded && Array.isArray(state.social.friends)) {
    return state.social.friends;
  }
  try { return JSON.parse(localStorage.getItem(_friendsKey()) || '[]'); } catch (e) { return []; }
}

const _foldTrStore = (s = '') => String(s || '')
  .replace(/[İIı]/g, 'i').replace(/[Şş]/g, 's').replace(/[Ğğ]/g, 'g')
  .replace(/[Üü]/g, 'u').replace(/[Öö]/g, 'o').replace(/[Çç]/g, 'c')
  .replace(/\u0307/g, '').toLowerCase();

export function isFriend(userOrName) {
  if (!userOrName) return false;
  const name = _foldTrStore(typeof userOrName === 'string' ? userOrName.trim() : String(userOrName.name || '').trim());
  const handle = typeof userOrName === 'object' ? _foldTrStore(String(userOrName.handle || '').trim().replace(/^@+/, '').replace(/#\d{2,6}$/, '')) : '';
  const rawId = typeof userOrName === 'object' ? String(userOrName.uid || (!/^h_/i.test(String(userOrName.id || '')) ? userOrName.id : '') || '').trim() : '';
  return getFriends().some((f) =>
    (rawId && (f.uid === rawId || f.id === rawId)) ||
    (handle && _foldTrStore(String(f.handle || '').replace(/^@+/, '').replace(/#\d{2,6}$/, '')) === handle) ||
    (name && !rawId && !handle && _foldTrStore(String(f.name || '')) === name)
  );
}

export function toggleFriend(user) {
  if (!user) return false;
  const name = (typeof user === 'string' ? user : (user.name || '')).trim().slice(0, 24);
  if (!name) return false;
  const id = (typeof user === 'object' && (user.id || user.uid)) ? String(user.id || user.uid) : `f_${name.toLowerCase()}`;
  const color = (typeof user === 'object' && user.color) || '#6366f1';
  const list = getFriends();
  const exists = isFriend(user);
  const next = exists
    ? list.filter((f) => f.id !== id && String(f.name || '').toLowerCase() !== name.toLowerCase())
    : [{ id, name, color, addedAt: Date.now() }, ...list].slice(0, 50);
  try { localStorage.setItem(_friendsKey(), JSON.stringify(next)); } catch (e) { /* ignore */ }
  set({ friendsUpdated: Date.now() });
  return !exists;
}

export function addFriendByName(name, color = '#6366f1') {
  const clean = String(name || '').trim().slice(0, 24);
  if (!clean) return false;
  if (isFriend(clean)) return true;
  return toggleFriend({ id: `f_${clean.toLowerCase()}`, name: clean, color });
}

// Account-scoped music history (v4)
const DEFAULT_MUSIC_RECENT = [];

export function getMusicHistory() {
  try {
    const rawStr = localStorage.getItem(_musicKey());
    if (rawStr === '[]') return [];
    const parsed = JSON.parse(rawStr || '[]');
    return Array.isArray(parsed) && parsed.length ? parsed : DEFAULT_MUSIC_RECENT;
  } catch (e) {
    return DEFAULT_MUSIC_RECENT;
  }
}

export function clearMusicHistory() {
  try {
    localStorage.setItem(_musicKey(), '[]');
    set({ musicHistoryUpdated: Date.now() });
  } catch (e) { /* ignore */ }
  if (typeof fetch === 'function' && isCloudAuthenticated()) {
    fetch('/api/user/music-history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ..._authHdrs() },
      body: JSON.stringify({ action: 'clear' }),
      keepalive: true,
    }).catch(() => {});
  }
}

export function saveMusicHistory(item) {
  if (!item || (!item.songTitle && !item.title)) return;
  try {
    const rawTitle = String(item.title || '').replace(/^🎵\s*/, '').trim();
    const artist = item.artist || (rawTitle.includes('—') ? rawTitle.split('—')[0].trim() : 'Sanatçı');
    const songTitle = item.songTitle || (rawTitle.includes('—') ? rawTitle.split('—')[1].trim() : rawTitle);
    const key = `${artist.toLowerCase()}|${songTitle.toLowerCase()}`;
    const list = getMusicHistory().filter((x) => `${(x.artist || '').toLowerCase()}|${(x.songTitle || '').toLowerCase()}` !== key);
    list.unshift({
      id: item.id || item.videoId || `m_${Date.now()}`,
      videoId: item.videoId || '',
      title: `${artist} — ${songTitle}`,
      songTitle,
      artist,
      genre: item.genre || item.categoryLabel || 'Müzik & Klip',
      duration: item.duration || 200,
      poster: item.poster || item.thumbnail || '/static/watchlivo-poster.svg',
      thumbnail: item.poster || item.thumbnail || '/static/watchlivo-poster.svg',
      audioPreviewUrl: item.audioPreviewUrl || '',
      isMusic: true,
      playedAt: Date.now(),
    });
    const entry = list[0];
    localStorage.setItem(_musicKey(), JSON.stringify(list.slice(0, 20)));
    set({ musicHistoryUpdated: Date.now() });
    if (typeof fetch === 'function' && isCloudAuthenticated() && entry) {
      fetch('/api/user/music-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ..._authHdrs() },
        body: JSON.stringify({ action: 'upsert', ...entry }),
        keepalive: true,
      }).catch(() => {});
    }
  } catch (e) { /* ignore */ }
}
// ---------------------------------------------------------------------------
// Account-Bound YouTube Personalization Graph & Feed Client (v91)
// ---------------------------------------------------------------------------
export function getYtPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(_ytPrefsKey()) || 'null');
    if (raw && typeof raw === 'object') {
      return {
        subscriptions: Array.isArray(raw.subscriptions) ? raw.subscriptions : [],
        likedVideos: Array.isArray(raw.likedVideos) ? raw.likedVideos : [],
        searchHistory: Array.isArray(raw.searchHistory) ? raw.searchHistory : [],
        dismissedVideoIds: Array.isArray(raw.dismissedVideoIds) ? raw.dismissedVideoIds : [],
        blockedChannels: Array.isArray(raw.blockedChannels) ? raw.blockedChannels : [],
        topics: Array.isArray(raw.topics) ? raw.topics : [],
        googleConnected: Boolean(raw.googleConnected),
        googleEmail: String(raw.googleEmail || ''),
        googleChannelTitle: String(raw.googleChannelTitle || ''),
        updatedAt: Number(raw.updatedAt || 0),
      };
    }
  } catch (e) { /* ignore */ }
  return {
    subscriptions: [], likedVideos: [], searchHistory: [],
    dismissedVideoIds: [], blockedChannels: [], topics: [],
    googleConnected: false, googleEmail: '', googleChannelTitle: '', updatedAt: 0,
  };
}

function _saveLocalYtPrefs(nextPrefs) {
  const merged = { ...getYtPrefs(), ...nextPrefs, updatedAt: Date.now() };
  try { localStorage.setItem(_ytPrefsKey(), JSON.stringify(merged)); } catch (e) { /* ignore */ }
  _ytFeedCache.clear();
  set({ ytPrefsUpdated: Date.now() });
  return merged;
}

export async function pushYtPrefsAction(payload) {
  if (typeof fetch !== 'function' || !isCloudAuthenticated()) return null;
  try {
    const r = await fetch('/api/user/yt-preferences', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ..._authHdrs() },
      body: JSON.stringify(payload),
    });
    if (!r.ok) return null;
    const data = await r.json();
    if (data?.ok && data.prefs) {
      try { localStorage.setItem(_ytPrefsKey(), JSON.stringify(data.prefs)); } catch (e) { /* ignore */ }
      _ytFeedCache.clear();
      set({ ytPrefsUpdated: Date.now() });
    }
    return data;
  } catch (e) {
    return null;
  }
}

export function isYtChannelFollowed(channelId, channelName) {
  const subs = getYtPrefs().subscriptions;
  const cid = String(channelId || '').trim();
  const cn = String(channelName || '').trim().toLowerCase();
  return subs.some((s) => (cid && String(s.channelId || '') === cid) || (cn && String(s.name || '').toLowerCase() === cn));
}

export function toggleYtChannelFollow(ch) {
  const cid = String(ch?.channelId || '').trim();
  const cname = String(ch?.name || ch?.channel || '').trim();
  if (!cid && !cname) return false;
  const cur = getYtPrefs();
  const existed = isYtChannelFollowed(cid, cname);
  const subs = cur.subscriptions.filter((s) => !((cid && String(s.channelId || '') === cid) || (cname && String(s.name || '').toLowerCase() === cname.toLowerCase())));
  if (!existed) {
    subs.unshift({
      channelId: cid,
      name: cname || cid,
      avatar: String(ch?.avatar || ch?.channelAvatar || ''),
      handle: String(ch?.handle || ''),
      addedAt: Date.now(),
    });
  }
  _saveLocalYtPrefs({ subscriptions: subs.slice(0, 60) });
  pushYtPrefsAction({ action: existed ? 'unfollow_channel' : 'follow_channel', channel: { channelId: cid, name: cname, avatar: ch?.avatar || ch?.channelAvatar || '' } });
  return !existed;
}

export function isYtVideoLiked(videoId) {
  const vid = String(videoId || '').trim();
  if (!vid) return false;
  return getYtPrefs().likedVideos.some((x) => String(x.videoId || '') === vid)
    || getFavorites().some((f) => String(f.videoId || f.favId || '') === vid);
}

export function toggleYtVideoLike(media) {
  const vid = String(media?.videoId || '').trim();
  if (!vid) return false;
  const cur = getYtPrefs();
  const existed = cur.likedVideos.some((x) => String(x.videoId || '') === vid);
  const likes = cur.likedVideos.filter((x) => String(x.videoId || '') !== vid);
  if (!existed) {
    likes.unshift({
      videoId: vid,
      title: String(media.title || 'YouTube Videosu'),
      channel: String(media.channel || 'YouTube'),
      channelId: String(media.channelId || ''),
      channelAvatar: String(media.channelAvatar || ''),
      thumbnail: String(media.thumbnail || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`),
      duration: Number(media.duration || 0) || 0,
      likedAt: Date.now(),
    });
  }
  _saveLocalYtPrefs({ likedVideos: likes.slice(0, 80) });
  pushYtPrefsAction({ action: existed ? 'unlike_video' : 'like_video', video: media });
  return !existed;
}

export function dismissYtVideo(videoId) {
  const vid = String(videoId || '').trim();
  if (!vid) return;
  const cur = getYtPrefs();
  const next = [vid, ...cur.dismissedVideoIds.filter((x) => x !== vid)].slice(0, 200);
  _saveLocalYtPrefs({ dismissedVideoIds: next });
  pushYtPrefsAction({ action: 'dismiss_video', videoId: vid });
}

export function undoDismissYtVideo(videoId) {
  const vid = String(videoId || '').trim();
  if (!vid) return;
  const cur = getYtPrefs();
  _saveLocalYtPrefs({ dismissedVideoIds: cur.dismissedVideoIds.filter((x) => x !== vid) });
  pushYtPrefsAction({ action: 'undo_dismiss', videoId: vid });
}

export function blockYtChannel(channelIdent) {
  const bch = String(channelIdent || '').trim();
  if (!bch) return;
  const cur = getYtPrefs();
  const next = [bch, ...cur.blockedChannels.filter((x) => x.toLowerCase() !== bch.toLowerCase())].slice(0, 80);
  _saveLocalYtPrefs({ blockedChannels: next });
  pushYtPrefsAction({ action: 'block_channel', channel: bch });
}

export function recordYtSearchQuery(query) {
  const q = String(query || '').trim();
  if (!q || q.length < 2 || /^https?:\/\//i.test(q)) return;
  const cur = getYtPrefs();
  const next = [q, ...cur.searchHistory.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 25);
  _saveLocalYtPrefs({ searchHistory: next });
  pushYtPrefsAction({ action: 'add_search', query: q });
}

export async function fetchPersonalizedYtFeed(chip = 'all', forceRefresh = false) {
  const scope = getAccountStorageScope();
  const ck = `${scope}|${chip}`;
  const now = Date.now();
  if (!forceRefresh && _ytFeedCache.has(ck)) {
    const hit = _ytFeedCache.get(ck);
    if (now - hit.ts < 45000) return hit.data;
  }
  const prefs = getYtPrefs();
  const watchHist = getWatchHistory();
  const musicHist = getMusicHistory();
  const seedVideoIds = [];
  const seenV = new Set();
  for (const lv of prefs.likedVideos.slice(0, 4)) {
    if (lv?.videoId && !seenV.has(lv.videoId)) { seenV.add(lv.videoId); seedVideoIds.push({ videoId: lv.videoId, title: lv.title || '' }); }
  }
  for (const w of watchHist) {
    const vid = String(w?.videoId || '').trim();
    if (vid && vid.length === 11 && !seenV.has(vid)) { seenV.add(vid); seedVideoIds.push({ videoId: vid, title: w.title || '' }); }
    if (seedVideoIds.length >= 6) break;
  }
  for (const m of musicHist.slice(0, 3)) {
    const vid = String(m?.videoId || '').trim();
    if (vid && vid.length === 11 && !seenV.has(vid)) { seenV.add(vid); seedVideoIds.push({ videoId: vid, title: m.title || '' }); }
  }
  const seedQueries = [...prefs.searchHistory.slice(0, 4)];
  const data = await api('/api/rave/yt-personalized-feed', {
    method: 'POST',
    timeout: 10000,
    body: {
      chip,
      refresh: Boolean(forceRefresh),
      seedVideoIds: seedVideoIds.slice(0, 6),
      seedChannels: prefs.subscriptions.slice(0, 8),
      seedQueries: seedQueries.slice(0, 4),
      dismissedVideoIds: prefs.dismissedVideoIds.slice(0, 120),
      blockedChannels: prefs.blockedChannels.slice(0, 50),
    },
  });
  if (data?.ok && Array.isArray(data.items) && data.items.length) {
    _ytFeedCache.set(ck, { ts: now, data });
  } else if (data && data.ok === false && (!Array.isArray(data.items) || !data.items.length)) {
    data.unavailable = isEdgeUnavailable({ status: 200, data });
  }
  return data;
}
