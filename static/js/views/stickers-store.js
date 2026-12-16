// Persistent WhatsApp-style Sticker Vault (IndexedDB + localStorage fallback).
const DB_NAME = 'watchlivo_stickers_v1';
const DB_VERSION = 1;
const STORE_NAME = 'stickers';
const LS_FALLBACK_KEY = 'wl_saved_stickers_v1';
const MAX_IDB_STICKERS = 150;
const MAX_LS_STICKERS = 24;

const _cacheMap = new Map();
const _favIds = new Set();
let _dbPromise = null;
let _preloaded = false;
let _preloadPromise = null;

export function hashStickerId(dataUrl) {
  const s = String(dataUrl || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (ch + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `stk_${p1}${p2}_${s.length.toString(36)}`;
}

function _syncInMemoryFromList(items) {
  _cacheMap.clear();
  _favIds.clear();
  for (const it of items) {
    if (!it || !it.id || !it.dataUrl) continue;
    _cacheMap.set(it.id, it);
    if (it.favorite) _favIds.add(it.id);
  }
}

function _readLsFallback() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x && x.id && x.dataUrl) : [];
  } catch (_) {
    return [];
  }
}

function _writeLsFallback(items) {
  try {
    if (typeof localStorage === 'undefined') return;
    const sorted = [...items]
      .sort((a, b) => ((b.favorite ? 1 : 0) - (a.favorite ? 1 : 0)) || ((b.lastUsedAt || b.createdAt || 0) - (a.lastUsedAt || a.createdAt || 0)))
      .slice(0, MAX_LS_STICKERS);
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(sorted));
  } catch (_) {}
}

function _openDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const st = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          st.createIndex('createdAt', 'createdAt', { unique: false });
          st.createIndex('lastUsedAt', 'lastUsedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
  return _dbPromise;
}

async function _idbGetAll() {
  const db = await _openDb();
  if (!db) return _readLsFallback();
  return await new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve(_readLsFallback());
    } catch (_) {
      resolve(_readLsFallback());
    }
  });
}

async function _idbPut(item) {
  const db = await _openDb();
  if (!db) {
    const ls = _readLsFallback().filter((x) => x.id !== item.id);
    ls.unshift(item);
    _writeLsFallback(ls);
    return true;
  }
  return await new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch (_) {
      resolve(false);
    }
  });
}

async function _idbDelete(id) {
  const db = await _openDb();
  if (!db) {
    const ls = _readLsFallback().filter((x) => x.id !== id);
    _writeLsFallback(ls);
    return true;
  }
  return await new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch (_) {
      resolve(false);
    }
  });
}

async function _pruneOverflow() {
  if (_cacheMap.size <= MAX_IDB_STICKERS) return;
  const all = Array.from(_cacheMap.values());
  const nonFav = all
    .filter((x) => !x.favorite)
    .sort((a, b) => (a.lastUsedAt || a.createdAt || 0) - (b.lastUsedAt || b.createdAt || 0));
  while (_cacheMap.size > MAX_IDB_STICKERS && nonFav.length) {
    const victim = nonFav.shift();
    if (!victim) break;
    _cacheMap.delete(victim.id);
    _favIds.delete(victim.id);
    await _idbDelete(victim.id);
  }
}

export async function preloadStickersCache() {
  if (_preloaded) return Array.from(_cacheMap.values());
  if (_preloadPromise) return await _preloadPromise;
  _preloadPromise = (async () => {
    const items = await _idbGetAll();
    _syncInMemoryFromList(items);
    _preloaded = true;
    return Array.from(_cacheMap.values());
  })();
  return await _preloadPromise;
}

export async function listStickers() {
  await preloadStickersCache();
  return Array.from(_cacheMap.values());
}

export function isStickerFavorited(dataUrl) {
  const s = String(dataUrl || '').trim();
  if (!s) return false;
  return _favIds.has(hashStickerId(s));
}

export async function saveSticker(dataUrl, { favorite = true, pack = 'custom', touchUsed = false } = {}) {
  const cleanUrl = String(dataUrl || '').trim();
  if (!cleanUrl || !cleanUrl.startsWith('data:image/')) {
    return { item: null, created: false };
  }
  await preloadStickersCache();
  const id = hashStickerId(cleanUrl);
  const existing = _cacheMap.get(id);
  const now = Date.now();
  const next = existing
    ? {
        ...existing,
        favorite: favorite ? true : Boolean(existing.favorite),
        lastUsedAt: touchUsed ? now : (existing.lastUsedAt || 0),
        pack: existing.pack || pack,
      }
    : {
        id,
        dataUrl: cleanUrl,
        favorite: Boolean(favorite),
        createdAt: now,
        lastUsedAt: touchUsed ? now : 0,
        pack,
      };
  _cacheMap.set(id, next);
  if (next.favorite) _favIds.add(id);
  else _favIds.delete(id);
  await _idbPut(next);
  await _pruneOverflow();
  return { item: next, created: !existing };
}

export async function toggleFavoriteSticker(idOrDataUrl) {
  const raw = String(idOrDataUrl || '').trim();
  if (!raw) return { saved: false, favorite: false, item: null };
  await preloadStickersCache();
  const isUrl = raw.startsWith('data:image/');
  const id = isUrl ? hashStickerId(raw) : raw;
  const existing = _cacheMap.get(id);
  if (!existing) {
    if (!isUrl) return { saved: false, favorite: false, item: null };
    const { item } = await saveSticker(raw, { favorite: true, pack: 'saved', touchUsed: false });
    return { saved: true, favorite: true, item };
  }
  const nextFav = !existing.favorite;
  if (!nextFav && !existing.lastUsedAt) {
    _cacheMap.delete(id);
    _favIds.delete(id);
    await _idbDelete(id);
    return { saved: false, favorite: false, item: null };
  }
  const updated = { ...existing, favorite: nextFav };
  _cacheMap.set(id, updated);
  if (nextFav) _favIds.add(id);
  else _favIds.delete(id);
  await _idbPut(updated);
  return { saved: true, favorite: nextFav, item: updated };
}

export async function touchStickerUsed(dataUrl) {
  const cleanUrl = String(dataUrl || '').trim();
  if (!cleanUrl || !cleanUrl.startsWith('data:image/')) return null;
  await preloadStickersCache();
  const id = hashStickerId(cleanUrl);
  const existing = _cacheMap.get(id);
  const now = Date.now();
  const next = existing
    ? { ...existing, lastUsedAt: now }
    : {
        id,
        dataUrl: cleanUrl,
        favorite: false,
        createdAt: now,
        lastUsedAt: now,
        pack: 'recent',
      };
  _cacheMap.set(id, next);
  if (next.favorite) _favIds.add(id);
  await _idbPut(next);
  await _pruneOverflow();
  return next;
}

export async function deleteSticker(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return false;
  await preloadStickersCache();
  _cacheMap.delete(cleanId);
  _favIds.delete(cleanId);
  return await _idbDelete(cleanId);
}
