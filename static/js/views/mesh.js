// Mesh controller: connection, server messages, playback actions, play-mode rules (Rave Mesh parity).
import { h, popup, toast, setBackground } from '../ui.js?v=20261216_v405';
import { api } from '../api.js?v=20261216_v405';
import { state, set, isLeader, isHostOnly, isCreatorSelf, isActiveTimeKeeper, isRoomMediaPlaying, normalizeRoomMediaState, saveWatchProgress, saveMusicHistory, getMusicHistory, pushPresenceHeartbeat, safeStorageSet } from '../store.js?v=20261216_v405';
import { resolveMusicItem } from './selection-kinds.js?v=20261216_v405';
import { MeshConnection } from '../realtime.js?v=20261216_v405';
import { PlayerHost, mediaKey } from '../players/host.js?v=20261216_v405';
import { SyncEngine, clock, expectedPosition } from '../sync.js?v=20261216_v405';
import { buildLayout } from './mesh-layout.js?v=20261216_v405';
import { thumbFor, rememberRoom, getRememberedRoom, forgetRoom } from './lobby.js?v=20261216_v405';
import { Voice } from '../voice.js?v=20261216_v405';
import { playRoomSfx, playEmojiSfx } from './chat.js?v=20261216_v405';
import { ensureHlsJs } from '../players/hls-loader.js?v=20261216_v405';
import { closeSharedAudioContext } from '../players/audio-gain.js?v=20261216_v405';

let ctx = null;

function canonicalStreamUrl(u) {
  const raw = String(u || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw, 'https://watchlivo.online');
    for (const k of ['rc', 'start', 'max_h', 'abr_low', 'low_start', 'no_sub', 'proxy_segs', 'aud']) parsed.searchParams.delete(k);
    return `${parsed.origin}${parsed.pathname}?${parsed.searchParams.toString()}`.replace(/\?$/, '');
  } catch (_) {
    return raw.replace(/([?&])(rc|start|max_h|abr_low|low_start|no_sub|proxy_segs|aud)=[^&#]*(&?)/gi, (_m, p1, _k, p3) => (p1 === '?' && p3 ? '?' : (p3 ? p1 : ''))).replace(/[?&]$/, '');
  }
}

clock.onOffsetJump((delta) => {
  const m = state.mesh?.media;
  if (m && m._localTimeStamp && Number.isFinite(Number(m.meshStateTime))) {
    m.meshStateTime = Number(m.meshStateTime) + delta;
  }
  const lm = ctx?.conn?.lastRoom?.media;
  if (lm && lm !== m && lm._localTimeStamp && Number.isFinite(Number(lm.meshStateTime))) {
    lm.meshStateTime = Number(lm.meshStateTime) + delta;
  }
});

// Sohbet yenilemede ve uygulama geçişlerinde korunur (sessionStorage + localStorage).
const chatKey = (id) => `vortex_chat_${id}`;
const toSec = (v) => {
  const n = Number(v || 0);
  return n > 1e11 ? n / 1000 : n;
};
export function loadSavedChat(id) {
  if (!id) return [];
  try {
    const nowSec = Date.now() / 1000;
    const rawS = JSON.parse(sessionStorage.getItem(chatKey(id)) || '[]');
    const rawL = JSON.parse(localStorage.getItem(chatKey(id)) || '[]');
    const byId = new Map();
    for (const m of [...(Array.isArray(rawL) ? rawL : []), ...(Array.isArray(rawS) ? rawS : [])]) {
      if (m && m.id && !m.system) {
        const ts = toSec(m.ts || nowSec);
        if (nowSec - ts < 86400) {
          byId.set(m.id, { ...m, ts });
        }
      }
    }
    return Array.from(byId.values()).sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)).slice(-80);
  } catch (e) { return []; }
}
function stripLocalAudioDataUrls(list) {
  return (list || []).map((m) => {
    if (!m || !m.audioNote || typeof m.audioNote !== 'object') return m;
    if (m.audioNote.url) {
      const { dataUrl: _drop, ...slimAudio } = m.audioNote;
      return { ...m, audioNote: slimAudio };
    }
    const { audioNote: _dropWhole, ...rest } = m;
    return rest;
  });
}

function removeSavedChatMsg(id, msgId) {
  try {
    if (!id || !msgId) return;
    const filtered = loadSavedChat(id).filter((m) => m && m.id !== msgId);
    const serialized = JSON.stringify(filtered);
    try { sessionStorage.setItem(chatKey(id), serialized); } catch (_) {}
    const localSafe = serialized.length > 160000
      ? JSON.stringify(stripLocalAudioDataUrls(filtered))
      : serialized;
    try { localStorage.setItem(chatKey(id), localSafe); } catch (_) {}
  } catch (_) {}
}
const _saveChatTimers = new Map();
const _pendingChatRooms = new Map();

function flushSavedChat(room) {
  try {
    if (!room?.id || room.curated) return;
    const t = _saveChatTimers.get(room.id);
    if (t) { clearTimeout(t); _saveChatTimers.delete(room.id); }
    _pendingChatRooms.delete(room.id);
    const effectiveClearedSec = Math.max(toSec(room.chatClearedAt), toSec(ctx?.chatClearedAt));
    const deletedSet = ctx?.deletedMsgIds;
    const nowSec = Date.now() / 1000;
    const existing = loadSavedChat(room.id).filter((m) => (!deletedSet || !deletedSet.has(m.id)) && (effectiveClearedSec <= 0 || toSec(m.ts) > effectiveClearedSec));
    const incoming = (room.chat || []).filter((m) => m && m.id && !m.system && (!deletedSet || !deletedSet.has(m.id)) && (effectiveClearedSec <= 0 || toSec(m.ts) > effectiveClearedSec));
    if (effectiveClearedSec > 0 && !existing.length && !incoming.length) {
      safeStorageSet(typeof sessionStorage !== 'undefined' ? sessionStorage : null, chatKey(room.id), '[]');
      safeStorageSet(typeof localStorage !== 'undefined' ? localStorage : null, chatKey(room.id), '[]');
      return;
    }
    const byId = new Map();
    for (const m of [...existing, ...incoming]) {
      if (m && m.id && !m.system) {
        const ts = toSec(m.ts || nowSec);
        if (nowSec - ts < 86400) {
          const { snapshot, ...lite } = m;
          byId.set(m.id, { ...lite, ts });
        }
      }
    }
    const merged = Array.from(byId.values()).sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)).slice(-80);
    const serialized = JSON.stringify(merged);
    safeStorageSet(typeof sessionStorage !== 'undefined' ? sessionStorage : null, chatKey(room.id), serialized);
    const localSafe = serialized.length > 160000
      ? JSON.stringify(stripLocalAudioDataUrls(merged))
      : serialized;
    safeStorageSet(typeof localStorage !== 'undefined' ? localStorage : null, chatKey(room.id), localSafe);
  } catch (e) { /* ignore */ }
}

function saveChat(room) {
  if (!room?.id || room.curated) return;
  _pendingChatRooms.set(room.id, room);
  if (_saveChatTimers.has(room.id)) return;
  _saveChatTimers.set(room.id, setTimeout(() => {
    _saveChatTimers.delete(room.id);
    const latest = _pendingChatRooms.get(room.id) || room;
    flushSavedChat(latest);
  }, 260));
}
function clearSavedChat(id) {
  try {
    if (id) {
      const t = _saveChatTimers.get(id);
      if (t) { clearTimeout(t); _saveChatTimers.delete(id); }
      _pendingChatRooms.delete(id);
      sessionStorage.removeItem(chatKey(id));
      localStorage.removeItem(chatKey(id));
    }
  } catch (e) { /* ignore */ }
}

const isTimeKeeper = () => isActiveTimeKeeper();

function reconcileSelfVoiceState(room) {
  if (!ctx?.voice || !room) return;
  const parts = Array.isArray(room.participants) ? room.participants : [];
  const meP = parts.find((x) => x && x.id === state.clientId);
  const voipMode = room.voipMode || 'all';
  const hasVoipPriv = isHostOnly() || (room.co_hosts || []).includes(state.clientId) || Boolean(meP?.isCoHost);
  const blockedByMode = voipMode === 'off'
    || (voipMode === 'leader' && !hasVoipPriv)
    || (voipMode === 'stage' && meP && !hasVoipPriv && !meP.isStageSpeaker);
  const lastLocalMs = Number(ctx.voice.lastLocalVoiceAt || 0);
  const inLocalGrace = Boolean(lastLocalMs && (Date.now() - lastLocalMs) < 4500);
  const hostMutedMe = Boolean(meP && Number(meP.hostMutedAt || 0) > 0 && Number(meP.hostMutedAt) * 1000 > lastLocalMs);

  if (ctx.voice.micOn && !ctx.voice.micPending) {
    if (blockedByMode || hostMutedMe || (!inLocalGrace && meP && meP.muted === true)) {
      ctx.voice.toggleMic();
    }
  }
  if (ctx.voice.camOn && !ctx.voice.camPending) {
    if (blockedByMode || (!inLocalGrace && meP && meP.cam === false)) {
      ctx.voice.toggleCamera();
    }
  }
  if (ctx.voice.screenOn && !ctx.voice.screenPending) {
    if (blockedByMode || (!inLocalGrace && meP && meP.screen === false)) {
      ctx.voice.toggleScreenShare();
    }
  }
}

const deviceLabel = () => {
  const ua = navigator.userAgent || '';
  if (/WatchlivoApp/i.test(ua) || (/Android/i.test(ua) && /;\s*wv\b/i.test(ua))) return 'Mobil Uygulama';
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) return 'Tablet';
  if (/iPad|Tablet/i.test(ua)) return 'Tablet';
  if (/iPhone|Android|Mobile/i.test(ua)) return 'Mobil';
  return window.vortexDesktop ? 'Masaüstü' : 'Web';
};

function applyRoom(room, { reload = false, viaPoll = false, fromInit = false } = {}) {
  if (!room) return;
  const hasCustomRoomName = Boolean(room.customName && room.name && !/^Watchlivo (Sinema )?Odası$/i.test(String(room.name).trim()));
  if (!room.curated && !hasCustomRoomName && room.media?.title && !/içerik seçilmedi|medya seçilmedi|hazır/i.test(String(room.media.title))) {
    room = { ...room, name: String(room.media.title).trim().slice(0, 80) };
  }
  const curRoom = state.mesh;
  const prevKey = mediaKey(curRoom?.media);
  let nextKey = mediaKey(room.media);
  // Anti-dropout guard: If currently playing media exists, never drop to empty state from polling glich or race condition
  const curHasMedia = Boolean(curRoom?.media && (curRoom.media.url || curRoom.media.videoId || curRoom.media.tmdbId));
  const nextHasMedia = Boolean(room?.media && (room.media.url || room.media.videoId || room.media.tmdbId));
  if (curHasMedia && !nextHasMedia) {
    // Preserve current media instead of letting stage-empty take over
    room = {
      ...room,
      media: curRoom.media,
      participants: (Array.isArray(room.participants) && room.participants.length >= (curRoom.participants?.length || 0))
        ? room.participants
        : (curRoom.participants || room.participants || []),
      chat: (room.chat && room.chat.length) ? room.chat : (curRoom.chat || []),
    };
    nextKey = mediaKey(room.media);
    if (ctx?.conn) ctx.conn.lastRoom = room;
    if (isTimeKeeper() && (!ctx?.lastMediaRestoreAt || Date.now() - ctx.lastMediaRestoreAt > 2500)) {
      if (ctx) ctx.lastMediaRestoreAt = Date.now();
      const localCtx = ctx;
      const curPos = ctx?.host.adapter?.getTime?.() ?? expectedPosition(curRoom.media);
      setTimeout(() => {
        if (!localCtx || ctx !== localCtx) return;
        localCtx.conn?.send('change_media', { ...curRoom.media, currentTime: curPos });
      }, 120);
    }
  }
  if (ctx && curRoom && viaPoll && isTimeKeeper() && ctx.lastMediaPickKey && ctx.lastMediaPickAt && (Date.now() - ctx.lastMediaPickAt < 5000) && nextKey && nextKey !== ctx.lastMediaPickKey) {
    // Ignore stale HTTP poll carrying previous episode/movie while Host's newly picked episode is propagating
    room = { ...room, media: curRoom.media };
    nextKey = mediaKey(room.media);
  }
  if (ctx && curRoom) {
    const prevHost = (curRoom.participants || []).find((p) => p?.isHost)?.id || curRoom.hostId || curRoom.host_id || '';
    const nextHost = (room.participants || []).find((p) => p?.isHost)?.id || room.hostId || room.host_id || '';
    if (prevHost && nextHost && prevHost !== nextHost) {
      ctx.lastLeaderActionAt = 0;
    }
  }
  if (nextKey && nextKey === prevKey && curRoom?.media?.url && !String(curRoom.media.url).startsWith('/api/rave/resolve-catalog') && String(room.media?.url || '').startsWith('/api/rave/resolve-catalog')) {
    const useLocalClock = Boolean(!fromInit && isTimeKeeper() && ctx?.host?.adapter && !ctx.host.loading);
    const livePos = useLocalClock
      ? (ctx.host.adapter.getTime?.() ?? expectedPosition(curRoom.media))
      : Number(room.media.meshStatePosition ?? room.media.currentTime ?? 0);
    const keepPaused = useLocalClock
      ? Boolean(ctx?.userPaused || curRoom.media.meshStateStatus === 'PAUSED' || curRoom.media.playing === false)
      : !isRoomMediaPlaying(room.media);
    room = {
      ...room,
      media: {
        ...room.media,
        provider: curRoom.media.provider || room.media.provider,
        streamType: curRoom.media.streamType || room.media.streamType,
        url: curRoom.media.url,
        altUrls: curRoom.media.altUrls || room.media.altUrls,
        servers: (curRoom.media.servers && curRoom.media.servers.length) ? curRoom.media.servers : room.media.servers,
        audioTracks: (curRoom.media.audioTracks && curRoom.media.audioTracks.length) ? curRoom.media.audioTracks : room.media.audioTracks,
        subtitleTracks: (curRoom.media.subtitleTracks && curRoom.media.subtitleTracks.length) ? curRoom.media.subtitleTracks : room.media.subtitleTracks,
        intro: curRoom.media.intro || room.media.intro,
        duration: curRoom.media.duration || room.media.duration,
        ...(useLocalClock ? {
          playing: !keepPaused,
          currentTime: livePos,
          meshStateStatus: keepPaused ? 'PAUSED' : 'PLAYING',
          meshStatePosition: livePos,
          meshStateTime: clock.now(),
          _localTimeStamp: true,
        } : {}),
      },
    };
    if (ctx && isTimeKeeper() && (!ctx.lastResolvePushAt || Date.now() - ctx.lastResolvePushAt > 4000)) {
      ctx.lastResolvePushAt = Date.now();
      const localCtx = ctx;
      const pushMedia = room.media;
      const pushPos = useLocalClock ? livePos : expectedPosition(room.media);
      setTimeout(() => {
        if (!localCtx || ctx !== localCtx) return;
        localCtx.conn?.send('resolve_media', { ...pushMedia, currentTime: pushPos });
      }, 60);
    }
  }
  if (nextKey && nextKey === prevKey && curRoom?.media?.similar?.length && !(room.media?.similar?.length)) {
    room = { ...room, media: { ...room.media, similar: curRoom.media.similar } };
  }
  if (curRoom && isTimeKeeper() && nextKey && nextKey === prevKey) {
    const curMedia = curRoom.media || {};
    const nextMedia = room.media || {};
    const otherPeerActed = Boolean(
      room.playMode === 'cohost' &&
      nextMedia.lastActionBy &&
      state.self?.name &&
      nextMedia.lastActionBy !== state.self.name &&
      Number(nextMedia.updatedAt || 0) > (Number(ctx?.lastLeaderActionAt || 0) / 1000)
    );
    if (!otherPeerActed && ((ctx?.lastLeaderActionAt && Date.now() - ctx.lastLeaderActionAt < 4500) || (ctx?.userPaused && room.playMode !== 'cohost'))) {
      const inSeekGrace = Boolean(ctx?.lastSeekAt && Date.now() - ctx.lastSeekAt < 4500 && Number.isFinite(ctx.lastSeekTarget));
      const rawAdPos = Number(ctx?.host.adapter?.getTime?.() ?? NaN);
      const savedPos = Math.max(0, Number(curMedia.meshStatePosition ?? curMedia.currentTime ?? 0));
      const explicitZeroSeek = Boolean(ctx?.lastSeekAt && Date.now() - ctx.lastSeekAt < 6000 && Number(ctx.lastSeekTarget || 0) < 3);
      const suspiciousZeroPos = !explicitZeroSeek && (!Number.isFinite(rawAdPos) || rawAdPos < 1.5) && savedPos > 8;
      const pos = inSeekGrace ? expectedPosition(curMedia) : (suspiciousZeroPos ? savedPos : (Number.isFinite(rawAdPos) ? rawAdPos : savedPos));
      const isPausedNow = Boolean(ctx?.userPaused || curMedia.meshStateStatus === 'PAUSED' || curMedia.playing === false);
      room = {
        ...room,
        media: {
          ...nextMedia,
          intro: nextMedia.intro || curMedia.intro,
          playing: !isPausedNow,
          currentTime: pos,
          meshStateStatus: isPausedNow ? 'PAUSED' : 'PLAYING',
          meshStatePosition: pos,
          meshStateTime: clock.now(),
          _localTimeStamp: true,
          meshStatePlaybackSpeed: curMedia.meshStatePlaybackSpeed || 1,
        },
      };
    }
    if (ctx?.lastPrivacy && ctx.lastPrivacyAt && Date.now() - ctx.lastPrivacyAt < 10000) {
      room = { ...room, privacy: ctx.lastPrivacy };
    }
  }
  if (ctx && isHostOnly()) {
    let savedPriv = ctx.lastPrivacy || '';
    if (!savedPriv && room.id) {
      try { savedPriv = sessionStorage.getItem(`vortex_priv_${room.id}`) || ''; } catch (e) { /* ignore */ }
    }
    if (savedPriv && room.privacy !== savedPriv) {
      room = { ...room, privacy: savedPriv };
      if (!ctx.lastPrivacySyncAt || Date.now() - ctx.lastPrivacySyncAt > 3500) {
        ctx.lastPrivacySyncAt = Date.now();
        const localCtx = ctx;
        setTimeout(() => {
          if (!localCtx || ctx !== localCtx) return;
          localCtx.conn?.send('host_action', { action: 'set_privacy', privacy: savedPriv });
        }, 80);
      }
    }
  }
  if (!room.curated) {
    const srvClearedSec = toSec(room.chatClearedAt);
    if (ctx && srvClearedSec > (ctx.lastSrvClearedSec || 0)) {
      ctx.lastSrvClearedSec = srvClearedSec;
      ctx.chatClearedAt = Math.max(Number(ctx.chatClearedAt || 0), srvClearedSec * 1000);
      clearSavedChat(room.id);
      ctx.seenChatIds?.clear();
      ctx.layout?.clearChatDom?.();
    }
    const effectiveClearedSec = Math.max(srvClearedSec, toSec(ctx?.chatClearedAt));
    const deletedSet = ctx?.deletedMsgIds;
    const nowSec = Date.now() / 1000;
    const saved = loadSavedChat(room.id).filter((m) =>
      (!deletedSet || !deletedSet.has(m.id)) &&
      (effectiveClearedSec <= 0 || toSec(m.ts) > effectiveClearedSec)
    );
    const localCur = (Array.isArray(curRoom?.chat) ? curRoom.chat : []).filter((m) =>
      m &&
      (!m.system || (nowSec - toSec(m.ts) <= 1800)) &&
      (!deletedSet || !deletedSet.has(m.id)) &&
      (effectiveClearedSec <= 0 || toSec(m.ts) > effectiveClearedSec)
    );
    const srvChat = (Array.isArray(room.chat) ? room.chat : []).filter((m) =>
      m &&
      (!m.system || (nowSec - toSec(m.ts) <= 1800)) &&
      (!deletedSet || !deletedSet.has(m.id)) &&
      (effectiveClearedSec <= 0 || toSec(m.ts) > effectiveClearedSec)
    );
    const mergedMap = new Map();
    for (const m of [...saved, ...localCur, ...srvChat]) {
      if (m && m.id) {
        const prev = mergedMap.get(m.id);
        mergedMap.set(m.id, prev ? { ...prev, ...m, reactions: m.reactions || prev.reactions } : m);
      }
    }
    const sorted = Array.from(mergedMap.values()).sort((a, b) => (Number(a.ts || 0) - Number(b.ts || 0)));
    let presCnt = 0;
    let seenMed = false;
    const dedupRev = [];
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const m = sorted[i];
      if (m.system) {
        const txt = String(m.text || '');
        if (/katıldı|ayrıldı/i.test(txt)) {
          if (presCnt >= 6) continue;
          presCnt += 1;
        } else if (/oynatılıyor|başlatıldı/i.test(txt)) {
          if (seenMed) continue;
          seenMed = true;
        }
      }
      dedupRev.push(m);
    }
    dedupRev.reverse();
    room = { ...room, chat: dedupRev.slice(-200) };
  }
  if (ctx) {
    if (!ctx.seenParticipantIds) {
      ctx.seenParticipantIds = new Set((room.participants || []).map((p) => p.id));
    } else {
      for (const p of (room.participants || [])) {
        if (p && p.id && !ctx.seenParticipantIds.has(p.id)) {
          ctx.seenParticipantIds.add(p.id);
          if (p.id !== state.clientId && p.transport !== 'bot') {
            toast(`🟢 ${p.name || 'Bir izleyici'} odaya katıldı`);
          }
        }
      }
    }
    if (!ctx.seenChatIds) {
      ctx.seenChatIds = new Set((room.chat || []).map((m) => m.id));
    } else {
      for (const m of (room.chat || [])) {
        if (m && m.id && !ctx.seenChatIds.has(m.id)) {
          ctx.seenChatIds.add(m.id);
          ctx.layout?.chatAppended?.(m);
          if (viaPoll && !m.system) ctx.layout?.danmaku?.(m);
        }
      }
    }
  }
  if (curRoom?.media && room?.media && mediaKey(curRoom.media) === mediaKey(room.media)) {
    const prevMUrl = String(curRoom.media.url || '');
    const nextMUrl = String(room.media.url || '');
    if ((!nextMUrl || nextMUrl.startsWith('/api/rave/resolve-catalog')) && prevMUrl && !prevMUrl.startsWith('/api/rave/resolve-catalog')) {
      room = {
        ...room,
        media: {
          ...room.media,
          url: prevMUrl,
          altUrls: room.media.altUrls?.length ? room.media.altUrls : (curRoom.media.altUrls || []),
          subtitleTracks: room.media.subtitleTracks?.length ? room.media.subtitleTracks : (curRoom.media.subtitleTracks || []),
          audioTracks: room.media.audioTracks?.length ? room.media.audioTracks : (curRoom.media.audioTracks || []),
          servers: room.media.servers?.length ? room.media.servers : (curRoom.media.servers || []),
          intro: room.media.intro || curRoom.media.intro || null,
        },
      };
    }
  }
  if (!room?.media?.url && !room?.media?.videoId && (state.route?.params?.tmdbId || state.route?.params?.t)) {
    const rp = state.route.params;
    const isTvParam = rp.mt === 'tv' || Number(rp.s || 0) > 0 || Number(rp.e || 0) > 0;
    const sNum = Math.max(1, Number(rp.s || 1));
    const eNum = Math.max(1, Number(rp.e || 1));
    const cleanTid = String(rp.tmdbId || '').trim().match(/^(?:tmdb-(?:tv|movie)-)?(\d+)$/i)?.[1] || String(rp.tmdbId || '').trim();
    const qStr = new URLSearchParams({
      provider: rp.p || 'cinema',
      title: rp.ot || rp.t || '',
      originalTitle: rp.ot || '',
      displayTitle: rp.t || '',
      year: rp.y || rp.year || '',
      tmdbId: cleanTid,
      imdbId: rp.imdbId || '',
      origLang: rp.ol || rp.origLang || '',
      mediaType: isTvParam ? 'tv' : 'movie',
      season: isTvParam ? String(sNum) : '',
      episode: isTvParam ? String(eNum) : '',
    }).toString();
    room = {
      ...room,
      media: {
        provider: 'hls',
        catalogProvider: rp.p || 'cinema',
        streamType: 'hls',
        url: `/api/rave/resolve-catalog?${qStr}`,
        title: rp.t || room.name || 'Sinema Odası',
        originalTitle: rp.ot || '',
        year: rp.y || rp.year || '',
        tmdbId: cleanTid,
        imdbId: rp.imdbId || '',
        origLang: rp.ol || rp.origLang || '',
        mediaType: isTvParam ? 'tv' : 'movie',
        season: isTvParam ? sNum : 0,
        episode: isTvParam ? eNum : 0,
        playing: true,
        currentTime: 0,
        meshStateStatus: 'PLAYING',
        meshStatePosition: 0,
        meshStateTime: clock.now(),
        _localTimeStamp: true,
      },
    };
  }
  set({ mesh: room });
  try {
    const dynTitle = String((room?.customName ? room?.name : '') || room?.media?.title || room?.name || '').trim();
    if (dynTitle && !/içerik seçilmedi|medya seçilmedi|hazır/i.test(dynTitle)) {
      document.title = `🎬 ${dynTitle} — Watchlivo İzleme Odası`;
    } else if (room?.name) {
      document.title = `🍿 ${room.name} — Watchlivo Sinema Odası`;
    }
  } catch (_) {}
  if (ctx?.conn) ctx.conn.lastRoom = room;
  // v302: Only merge previous media fields when it is the SAME movie/episode; never bleed S1E1 position/servers/alts onto S1E2!
  const sameMediaKey = Boolean(nextKey && prevKey && nextKey === prevKey);
  const srvMediaIn = room?.media ? { ...room.media, _localTimeStamp: Boolean(room.media._localTimeStamp) } : room?.media;
  if (room?.media) room.media = normalizeRoomMediaState(sameMediaKey ? curRoom?.media : null, srvMediaIn);
  saveChat(room);
  rememberRoom(room);
  reconcileSelfVoiceState(room);
  const key = mediaKey(room.media);
  const prevUrl = String(curRoom?.media?.url || '');
  const nextUrl = String(room.media?.url || '');
  const stripSrvNoise = (u) => String(u || '')
    .replace(/([?&])(aud|proxy_segs|max_h|abr_low|sig|exp|start|ts|_t|nc)=[^&]*/g, '$1')
    .replace(/[?&]+$/, '')
    .replace(/\?&/, '?');
  const urlResolved = Boolean(nextUrl && !nextUrl.startsWith('/api/rave/resolve-catalog') && (!prevUrl || prevUrl.startsWith('/api/rave/resolve-catalog') || !ctx?.host?.adapter));
  const leaderSwitchedServer = Boolean(
    !isTimeKeeper()
    && nextUrl && prevUrl
    && !nextUrl.startsWith('/api/rave/resolve-catalog')
    && !prevUrl.startsWith('/api/rave/resolve-catalog')
    && stripSrvNoise(nextUrl) !== stripSrvNoise(prevUrl)
    && ctx?.host?.adapter
    && stripSrvNoise(ctx.host.loadedUrl || '') !== stripSrvNoise(nextUrl)
  );
  if (reload || key !== prevKey || urlResolved || leaderSwitchedServer) {
    loadMedia(room.media);
  } else {
    if (!isTimeKeeper() && ctx?.host?.adapter && room.media) {
      const target = expectedPosition(room.media);
      if (ctx.host.loading) {
        if (!room.curated && !room.media.live && target >= 0.8) {
          ctx.host.adapter.updateInitialSeek?.(target);
        }
      } else {
        const isPaused = !isRoomMediaPlaying(room.media);
        if (isPaused) {
          ctx.userPaused = true;
          ctx.host.adapter.pause?.();
          const curT = Number(ctx.host.adapter.getTime?.() || 0);
          const suspiciousZeroTarget = target < 1.5 && curT > 8;
          if (!room.curated && !room.media.live && !suspiciousZeroTarget && Math.abs(curT - target) > 1.8) {
            ctx.host.adapter.seek?.(target);
          }
        } else {
          ctx.userPaused = false;
          if (ctx.host.adapter.isPaused?.() && !ctx.host.adapter.autoplayHardBlocked) ctx.host.adapter.play?.();
          const vEl = ctx.host.adapter.video;
          const nowP = performance.now();
          if (!room.curated && !room.media.live && fromInit && target >= 1.5 && Math.abs((ctx.host.adapter.getTime?.() || 0) - target) > 3.5 && (!vEl || (!vEl.seeking && vEl.readyState >= 1)) && nowP >= (ctx.sync?.seekUntil || 0)) {
            if (ctx.host?.adapter) {
              ctx.host.adapter.initialSeekPending = 0;
              ctx.host.adapter._clearInitSeekListeners?.();
            }
            ctx.host.adapter.seek?.(target);
            if (ctx.sync) {
              ctx.sync.lastSeekTarget = target;
              ctx.sync.lastSeekWallAt = nowP;
              ctx.sync.seekUntil = nowP + 5500;
            }
          }
        }
      }
    }
    const prevPlaying = isRoomMediaPlaying(curRoom?.media);
    const nextPlaying = isRoomMediaPlaying(room.media);
    if (!viaPoll || prevPlaying !== nextPlaying || fromInit) {
      ctx?.sync.kick(false);
    }
  }
  const nextBgThumb = thumbFor(room.media);
  if (ctx._lastBgThumb !== nextBgThumb) {
    ctx._lastBgThumb = nextBgThumb;
    setBackground(nextBgThumb);
  }
  ctx?.layout.update();
  ctx?.layout?.pollsUpdated?.();
  ctx?.layout?.reactionsUpdated?.();
  ctx?.voice?.syncPeers(room.participants || []);
}

async function loadMedia(media) {
  if (!ctx || !media) return;
  const mKey = mediaKey(media);
  const sig = `${mKey}|${media.url || ''}`;
  if (ctx.loadingSig === sig) return;
  const alreadyLoadedResolved = Boolean(
    mKey && ctx.host?.key === mKey && ctx.host?.adapter
    && ctx.host?.loadedUrl && !String(ctx.host.loadedUrl).startsWith('/api/rave/resolve-catalog')
    && (
      (String(media.url || '').startsWith('/api/rave/resolve-catalog') && !/[?&]aud=/i.test(String(media.url || '')))
      || canonicalStreamUrl(ctx.host.loadedUrl) === canonicalStreamUrl(media.url)
    )
  );
  if (alreadyLoadedResolved) {
    ctx.loadingSig = sig;
    if (ctx.host.loading) {
      ctx.host.loading = false;
      ctx.layout?.playerEvent?.('loaded');
    }
    if ((!isTimeKeeper() || !ctx.sync?.didInitialSync) && !state.mesh?.curated && !media?.live) {
      const liveExp = expectedPosition(state.mesh?.media || media);
      const vEl = ctx.host.adapter.video;
      const nowP = performance.now();
      if (liveExp >= 1.5 && Math.abs((ctx.host.adapter.getTime?.() || 0) - liveExp) > 3.5 && (!vEl || (!vEl.seeking && vEl.readyState >= 1)) && (!ctx.sync || nowP >= (ctx.sync.seekUntil || 0))) {
        if (ctx.host?.adapter) {
          ctx.host.adapter.initialSeekPending = 0;
          ctx.host.adapter._clearInitSeekListeners?.();
        }
        ctx.host.adapter.seek?.(liveExp);
        if (ctx.sync) {
          ctx.sync.lastSeekTarget = liveExp;
          ctx.sync.lastSeekWallAt = nowP;
          ctx.sync.seekUntil = nowP + 5500;
        }
      }
    }
    ctx.sync?.kick();
    return;
  }
  ctx.loadingSig = sig;
  ctx.loadSeq = (ctx.loadSeq || 0) + 1;
  const mySeq = ctx.loadSeq;
  ctx.lastEndedKey = '';
  ctx.userPaused = !isRoomMediaPlaying(media);
  if (ctx.sync) ctx.sync.didInitialSync = false;
  const wasNewCreatorRoom = Boolean(ctx.isNew && isTimeKeeper());
  const initialPos = Math.max(0, Number(media?.meshStatePosition ?? media?.currentTime ?? 0));
  const exp = expectedPosition(media);
  const start = !isTimeKeeper()
    ? (media?.live ? 0 : (exp >= 0.8 ? exp : initialPos))
    : ((wasNewCreatorRoom && initialPos < 3.0 && exp < 3.0) ? 0 : Math.max(initialPos, exp >= 0.8 ? exp : 0));
  ctx.isNew = false;
  const playing = isRoomMediaPlaying(media);
  if (!media.url && !media.videoId && media.tmdbId && /^\d+$/.test(String(media.tmdbId))) {
    const q = new URLSearchParams({
      id: String(media.tmdbId),
      tmdbId: String(media.tmdbId),
      type: media.mediaType === 'tv' ? 'tv' : 'movie',
      s: String(media.season || 1),
      e: String(media.episode || 1),
      title: String(media.seriesTitle || media.title || ''),
    });
    media = { ...media, url: `/api/rave/resolve-catalog?${q.toString()}` };
  }
  if (String(media.url || '').startsWith('/api/rave/resolve-catalog')) {
    ctx.layout?.playerEvent?.('loading');
    if (!isTimeKeeper()) {
      for (let w = 0; w < 6; w += 1) {
        await new Promise((r) => setTimeout(r, 200));
        if (!ctx || ctx.loadSeq !== mySeq) return;
        const latest = state.mesh?.media;
        if (latest?.url && !String(latest.url).startsWith('/api/rave/resolve-catalog') && mediaKey(latest) === mKey) {
          media = latest;
          break;
        }
      }
    }
    if (String(media.url || '').startsWith('/api/rave/resolve-catalog')) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const res = await api(media.url, { timeout: 12000 });
          if (!ctx || ctx.loadSeq !== mySeq) return;
          if (res && res.url) {
            const refMedia = state.mesh?.media || media;
            const freshExp = expectedPosition(refMedia);
            const resolvedStart = (wasNewCreatorRoom && initialPos < 3.0 && freshExp < 3.0)
              ? 0
              : Math.max(initialPos, freshExp >= 0.8 ? freshExp : 0);
            const keepServerClockAnchor = !isTimeKeeper() && Number(refMedia?.meshStateTime || refMedia?.updatedAt || 0) > 1000000000;
            media = {
              ...media,
              provider: res.provider || 'hls',
              catalogProvider: res.catalogProvider || media.catalogProvider || 'cinema',
              streamType: res.streamType || 'hls',
              url: res.url,
              videoId: res.videoId || media.videoId || '',
              embedUrl: res.embedUrl || media.embedUrl || '',
              title: res.title || media.title || '',
              seriesTitle: res.seriesTitle || media.seriesTitle || '',
              originalTitle: res.originalTitle || media.originalTitle || '',
              year: res.year || media.year || '',
              tmdbId: res.tmdbId || media.tmdbId || '',
              imdbId: res.imdbId || media.imdbId || '',
              origLang: res.origLang || media.origLang || '',
              mediaType: res.mediaType || media.mediaType || 'movie',
              season: res.season || media.season || 0,
              episode: res.episode || media.episode || 0,
              channel: res.channel || media.channel || '',
              thumbnail: res.thumbnail || media.thumbnail || '',
              altUrls: res.altUrls || [],
              servers: (res.servers && res.servers.length) ? res.servers : (media.servers || []),
              audioTracks: (res.audioTracks && res.audioTracks.length) ? res.audioTracks : media.audioTracks,
              subtitleTracks: (res.subtitleTracks && res.subtitleTracks.length) ? res.subtitleTracks : (res.subtitles || media.subtitleTracks),
              intro: res.intro || media.intro,
              duration: res.duration || media.duration,
              meshStatePosition: keepServerClockAnchor ? Number(refMedia.meshStatePosition ?? refMedia.currentTime ?? resolvedStart) : resolvedStart,
              meshStateTime: keepServerClockAnchor ? Number(refMedia.meshStateTime ?? refMedia.updatedAt ?? clock.now()) : clock.now(),
              _localTimeStamp: !keepServerClockAnchor,
            };
            if (state.mesh) {
              const updatedMesh = { ...state.mesh, media };
              set({ mesh: updatedMesh });
              if (ctx?.conn) ctx.conn.lastRoom = updatedMesh;
              rememberRoom(updatedMesh);
            }
            if (ctx) ctx.lastResolvePushAt = Date.now();
            ctx.conn?.send('resolve_media', { ...media, currentTime: resolvedStart });
            break;
          }
        } catch (e) { /* retry */ }
      }
    }
  }
  if (!ctx || ctx.loadSeq !== mySeq) return;
  if (String(media.url || '').startsWith('/api/rave/resolve-catalog')) {
    ctx.host.loading = false;
    ctx.loadingSig = '';
    ctx.layout?.playerEvent?.('error', 'Yayın kaynağı şu an çözümlenemedi, lütfen yenileyin.');
    return;
  }
  ctx.loadingSig = `${mediaKey(media)}|${media.url || ''}`;
  const finalExp = expectedPosition(state.mesh?.media || media);
  const finalStart = media?.live
    ? 0
    : (!isTimeKeeper()
      ? (finalExp >= 0.8 ? finalExp : (start >= 0.5 ? start : 0))
      : ((wasNewCreatorRoom && initialPos < 3.0 && finalExp < 5.0)
        ? 0
        : (finalExp >= 1.5 ? finalExp : (start >= 0.5 ? start : 0))));
  if (!state.mesh?.curated && !media?.live) {
    if (media?.isMusic || media?.mediaType === 'music') {
      saveMusicHistory(media);
    } else {
      saveWatchProgress(media, finalStart > 3 ? finalStart : 0, media?.duration || 0, { forceCloud: true, resetPosition: true });
    }
  }
  pushPresenceHeartbeat().catch(() => {});
  try {
    await ctx.host.setMedia(media, finalStart, playing);
  } catch (err) {
    if (ctx && ctx.loadSeq === mySeq) ctx.loadingSig = '';
    return;
  }
  if (!ctx || ctx.loadSeq !== mySeq) return;
  if (!isTimeKeeper()) {
    const ad = ctx.host?.adapter;
    const vEl = ad?.video;
    let guestSnapped = false;
    const snapGuestToLive = () => {
      if (guestSnapped || !ctx || ctx.loadSeq !== mySeq || isTimeKeeper() || media?.live) return;
      const nowP = performance.now();
      if (ctx.sync && nowP < (ctx.sync.seekUntil || 0)) return;
      const liveExp = expectedPosition(state.mesh?.media || media);
      const curPos = ad?.getTime?.() || 0;
      if (liveExp >= 1.5 && Math.abs(liveExp - curPos) > 3.5 && (!vEl || (!vEl.seeking && vEl.readyState >= 1))) {
        guestSnapped = true;
        ad?.seek?.(liveExp);
        if (ctx.sync) {
          ctx.sync.lastSeekTarget = liveExp;
          ctx.sync.lastSeekWallAt = nowP;
          ctx.sync.seekUntil = nowP + 5500;
        }
      } else if (vEl && vEl.readyState >= 2 && Math.abs(liveExp - curPos) <= 3.5) {
        guestSnapped = true;
      }
    };
    snapGuestToLive();
    if (vEl && !guestSnapped) {
      vEl.addEventListener('loadedmetadata', snapGuestToLive, { once: true });
      vEl.addEventListener('canplay', snapGuestToLive, { once: true });
      vEl.addEventListener('playing', snapGuestToLive, { once: true });
    }
  } else {
    const k = mediaKey(media);
    const ad = ctx.host?.adapter;
    const vEl = ad?.video;
    const fireLeaderAnchor = () => {
      if (!ctx || ctx.loadSeq !== mySeq || !isTimeKeeper() || ctx.anchoredKey === k) return;
      if (ad && !ad.isPaused?.() && (!vEl || (vEl.readyState >= 2 && !vEl.seeking))) {
        ctx.anchoredKey = k;
        actions.heartbeat(ad.getTime?.() ?? 0, true);
      }
    };
    if (vEl) {
      vEl.addEventListener('playing', fireLeaderAnchor, { once: true });
      if (vEl.readyState >= 3 && !vEl.paused) fireLeaderAnchor();
    } else {
      fireLeaderAnchor();
    }
  }
  if (ctx.sync) {
    ctx.sync.seekUntil = Math.max(ctx.sync.seekUntil || 0, performance.now() + (isTimeKeeper() ? 1800 : 2800));
    ctx.sync.deferStartedAt = 0;
    ctx.sync.kick(false);
  }
  ctx.layout.update();
}

function onMessage(data) {
  const room = state.mesh;
  switch (data.type) {
    case 'client_id_sync':
      if (data.clientId && data.clientId !== state.clientId) {
        set({ clientId: data.clientId });
      }
      break;
    case 'init': {
      if (ctx?.initFallbackTimer) {
        clearTimeout(ctx.initFallbackTimer);
        ctx.initFallbackTimer = null;
      }
      if (ctx) ctx.initReceived = true;
      set({ clientId: data.clientId });
      const needReload = !ctx?.host?.adapter || mediaKey(data.room?.media) !== mediaKey(room?.media);
      applyRoom(data.room, { reload: needReload, fromInit: true });
      persistRejoinSnapshot(data.room?.id || state.route?.params?.id);
      break;
    }
    case 'room_state': case 'media_changed': case 'user_joined': case 'user_left':
      if (data.room) applyRoom(data.room, { viaPoll: !!data.viaHttp });
      if (data.type === 'user_joined' && data.user?.id !== state.clientId) {
        ctx?.voice?.onPeerJoined(data.user.id);
        if (isTimeKeeper()) actions.heartbeat(undefined, true);
      }
      break;
    case 'sync': {
      const isPassiveSync = data.action === 'heartbeat' || data.action === 'poll_sync';
      if (data.cid && data.cid === state.clientId) break;
      if (room && room.playMode !== 'cohost' && data.cid && data.cid !== 'kinox_bot') {
        const senderP = (room.participants || []).find((p) => p && p.id === data.cid);
        const senderPriv = Boolean(
          senderP?.isHost || senderP?.isCoHost || senderP?.isCreator ||
          data.cid === (room.hostId || room.host_id) ||
          data.cid === room.creatorCid ||
          (room.coHosts || room.co_hosts || []).includes(data.cid)
        );
        if (!senderPriv) break;
      }
      if (isTimeKeeper() && data.action === 'seek' && data.cid && data.cid !== state.clientId && room?.playMode !== 'cohost') {
        const senderP = (room.participants || []).find((p) => p && p.id === data.cid);
        const senderPriv = Boolean(
          senderP?.isHost || senderP?.isCoHost || senderP?.isCreator ||
          data.cid === (room.hostId || room.host_id) ||
          (room.coHosts || room.co_hosts || []).includes(data.cid)
        );
        if (!senderPriv) break;
      }
      const isCohostOverride = Boolean(
        room?.playMode === 'cohost' &&
        data.media?.lastActionBy &&
        state.self?.name &&
        data.media.lastActionBy !== state.self.name &&
        Number(data.media.updatedAt || 0) > (Number(ctx?.lastLeaderActionAt || 0) / 1000)
      );
      if (isTimeKeeper() && !isCohostOverride && isPassiveSync && ((ctx?.userPaused && room?.playMode !== 'cohost') || (ctx?.lastLeaderActionAt && Date.now() - ctx.lastLeaderActionAt < 4500))) break;
      if (room && data.media) {
        const incTime = Number(data.media.meshStateTime || data.media.updatedAt || 0);
        const curTime = Number(room.media?.meshStateTime || room.media?.updatedAt || 0);
        if (isPassiveSync && incTime > 0 && curTime > 0 && incTime < curTime - 0.05) {
          break;
        }
        const prevKey = mediaKey(room.media);
        const incomingKey = mediaKey(data.media);
        if (data.viaP2p && prevKey && incomingKey && incomingKey !== prevKey) {
          break;
        }
        const safeIncomingMedia = data.viaP2p
          ? {
              ...data.media,
              _localTimeStamp: false,
              url: room.media?.url || '',
              embedUrl: room.media?.embedUrl || '',
              videoId: room.media?.videoId || '',
              provider: room.media?.provider || '',
            }
          : { ...data.media, _localTimeStamp: false };
        const mergedMedia = normalizeRoomMediaState(room.media, safeIncomingMedia);
        const prevUrl = String(room.media?.url || '');
        const nextUrl = String(safeIncomingMedia?.url || '');
        const sameMediaTarget = !incomingKey || prevKey === incomingKey;
        if ((!nextUrl || nextUrl.startsWith('/api/rave/resolve-catalog')) && prevUrl && !prevUrl.startsWith('/api/rave/resolve-catalog') && sameMediaTarget) {
          mergedMedia.url = prevUrl;
          if (!mergedMedia.altUrls?.length && room.media?.altUrls?.length) mergedMedia.altUrls = room.media.altUrls;
          if (!mergedMedia.subtitleTracks?.length && room.media?.subtitleTracks?.length) mergedMedia.subtitleTracks = room.media.subtitleTracks;
          if (!mergedMedia.audioTracks?.length && room.media?.audioTracks?.length) mergedMedia.audioTracks = room.media.audioTracks;
          if (!mergedMedia.servers?.length && room.media?.servers?.length) mergedMedia.servers = room.media.servers;
        }
        if (!mergedMedia.servers?.length && room.media?.servers?.length && prevKey === mediaKey(mergedMedia)) {
          mergedMedia.servers = room.media.servers;
        }
        if (sameMediaTarget) {
          if (!mergedMedia.url && room.media?.url) mergedMedia.url = room.media.url;
          if (!mergedMedia.videoId && room.media?.videoId) mergedMedia.videoId = room.media.videoId;
          if (!mergedMedia.title && room.media?.title) mergedMedia.title = room.media.title;
          if (!mergedMedia.provider && room.media?.provider) mergedMedia.provider = room.media.provider;
        }
        const nextKey = mediaKey(mergedMedia);
        const urlResolved = Boolean(nextUrl && !nextUrl.startsWith('/api/rave/resolve-catalog') && (!prevUrl || prevUrl.startsWith('/api/rave/resolve-catalog') || !ctx?.host?.adapter));
        const curLoadedUrl = String(ctx?.host?.adapter?.currentUrl || ctx?.host?.loadedUrl || '');
        const viewerCustomAud = Boolean(/[?&]aud=/i.test(curLoadedUrl) && !/[?&]aud=/i.test(nextUrl));
        const streamUrlSwitched = Boolean(
          !isTimeKeeper()
          && !viewerCustomAud
          && nextUrl && prevUrl
          && !nextUrl.startsWith('/api/rave/resolve-catalog')
          && !prevUrl.startsWith('/api/rave/resolve-catalog')
          && canonicalStreamUrl(nextUrl) !== canonicalStreamUrl(prevUrl)
        );
        const prevPlayingSync = isRoomMediaPlaying(room.media);
        const nextPlayingSync = isRoomMediaPlaying(mergedMedia);
        const isSilentHeartbeat = Boolean(
          (data.action === 'heartbeat' || data.action === 'poll_sync')
          && nextKey === prevKey
          && !urlResolved
          && !streamUrlSwitched
          && ctx?.host?.adapter
          && prevPlayingSync === nextPlayingSync
          && (room.media?.title || '') === (mergedMedia?.title || '')
          && Number(room.media?.meshStatePlaybackSpeed || 1) === Number(mergedMedia?.meshStatePlaybackSpeed || 1)
        );
        if (isSilentHeartbeat && room.media) {
          // v296: Update authoritative sync clock in-place without triggering full-room store/DOM re-renders every 5s on Viewers.
          room.media.meshStatePosition = mergedMedia.meshStatePosition;
          room.media.meshStateTime = mergedMedia.meshStateTime;
          room.media.currentTime = mergedMedia.currentTime;
          room.media.updatedAt = mergedMedia.updatedAt;
          if (mergedMedia.serverNow) room.media.serverNow = mergedMedia.serverNow;
          if (ctx?.conn?.lastRoom?.media) {
            ctx.conn.lastRoom.media.meshStatePosition = mergedMedia.meshStatePosition;
            ctx.conn.lastRoom.media.meshStateTime = mergedMedia.meshStateTime;
          }
          if (nextPlayingSync && ctx?.host?.adapter?.isPaused?.() && !ctx.host.adapter.autoplayHardBlocked && !isTimeKeeper()) {
            ctx.host.adapter.play?.();
          }
          if (ctx?.sync) ctx.sync.kick(false);
          break;
        }
        const updatedRoom = { ...room, media: mergedMedia };
        set({ mesh: updatedRoom });
        if (ctx?.conn) ctx.conn.lastRoom = updatedRoom;
        if (nextKey && (nextKey !== prevKey || urlResolved || streamUrlSwitched || !ctx?.host?.adapter)) {
          loadMedia(mergedMedia);
          break;
        }
        const isExplicitAction = ['play', 'pause', 'seek', 'rate'].includes(data.action);
        if (!isRoomMediaPlaying(mergedMedia)) {
          if (ctx) ctx.userPaused = true;
          ctx?.host?.adapter?.pause?.();
          const target = Number(mergedMedia.meshStatePosition || 0);
          const curT = Number(ctx?.host?.adapter?.getTime?.() || 0);
          const isSuspiciousZeroPause = data.action !== 'seek' && target < 1.5 && curT > 8;
          const minPauseSeekDiff = (isTimeKeeper() && data.action === 'pause') ? 3.5 : 1.8;
          if (!isSuspiciousZeroPause && Math.abs(curT - target) > minPauseSeekDiff) {
            if (ctx?.sync) {
              ctx.sync.lastSeekTarget = target;
              ctx.sync.lastSeekWallAt = performance.now();
              ctx.sync.seekUntil = performance.now() + 1800;
            }
            ctx?.host?.adapter?.seek?.(target);
          }
        } else if (data.action === 'play' || (!isTimeKeeper() && (data.action === 'heartbeat' || data.action === 'poll_sync'))) {
          if (ctx) ctx.userPaused = false;
          if (ctx?.host?.adapter?.isPaused?.() && !ctx.host.adapter.autoplayHardBlocked) {
            ctx?.host?.adapter?.play?.();
          }
          if (!isTimeKeeper() && ctx?.sync && data.action === 'play') {
            ctx.sync.seekUntil = 0;
          }
        } else if (data.action === 'seek') {
          const target = isRoomMediaPlaying(mergedMedia)
            ? expectedPosition(mergedMedia)
            : Number(mergedMedia.meshStatePosition || 0);
          if (ctx?.sync) {
            ctx.sync.lastSeekTarget = target;
            ctx.sync.lastSeekWallAt = performance.now();
            ctx.sync.seekUntil = performance.now() + 3200;
          }
          if (ctx?.host?.adapter) {
            ctx.host.adapter.initialSeekPending = 0;
            ctx.host.adapter._clearInitSeekListeners?.();
          }
          ctx?.host?.adapter?.seek?.(target);
        } else if (data.action === 'rate') {
          const nextRate = Number(mergedMedia.meshStatePlaybackSpeed || 1);
          if (Number.isFinite(nextRate) && nextRate > 0) ctx?.host?.adapter?.setRate?.(nextRate);
        }
        if (ctx?.sync) {
          ctx.sync.kick(isExplicitAction && data.action !== 'seek' && data.action !== 'pause');
        }
        ctx?.layout?.update?.();
      }
      break;
    }
    case 'chat':
      if (room && data.message) {
        if (data.message.id && ctx?.seenChatIds?.has(data.message.id)) {
          const curChat = room.chat || [];
          const idx = curChat.findIndex((c) => c && c.id === data.message.id);
          if (idx >= 0) {
            const existing = curChat[idx];
            const patched = { ...existing, ...data.message, reactions: data.message.reactions || existing.reactions };
            const patchedChat = curChat.slice();
            patchedChat[idx] = patched;
            const patchedRoom = { ...room, chat: patchedChat };
            set({ mesh: patchedRoom });
            if (ctx?.conn) ctx.conn.lastRoom = patchedRoom;
            saveChat(patchedRoom);
          }
          break;
        }
        if (data.message.id) ctx?.seenChatIds?.add(data.message.id);
        const updatedChat = [...(room.chat || []).filter((c) => c && c.id !== data.message.id), data.message].slice(-200);
        const updatedRoom = { ...room, chat: updatedChat };
        set({ mesh: updatedRoom });
        if (ctx?.conn) ctx.conn.lastRoom = updatedRoom;
        saveChat(updatedRoom);
        ctx?.layout?.chatAppended?.(data.message);
        if (!data.message.system) ctx?.layout?.danmaku?.(data.message);
      }
      break;
    case 'chat_cleared':
      if (room) {
        if (ctx) {
          ctx.chatClearedAt = Number(data.chatClearedAt || Date.now());
          if (data.chatClearedAt) ctx.lastSrvClearedSec = toSec(data.chatClearedAt);
        }
        clearSavedChat(room.id);
        ctx?.seenChatIds?.clear();
        ctx?.layout?.clearChatDom?.();
        const clearedRoom = {
          ...room,
          chat: [],
          ...(Array.isArray(data.polls) ? { polls: data.polls } : {}),
          chatClearedAt: data.chatClearedAt || ctx?.chatClearedAt || Date.now(),
        };
        set({ mesh: clearedRoom });
        if (ctx?.conn) ctx.conn.lastRoom = clearedRoom;
        ctx?.layout?.update?.();
      }
      break;
    case 'msg_deleted':
      if (room) {
        const msgId = String(data.msgId || data.id || '');
        if (msgId) {
          ctx?.deletedMsgIds?.add(msgId);
          ctx?.seenChatIds?.delete(msgId);
          removeSavedChatMsg(room.id, msgId);
          const updatedChat = (room.chat || []).filter((m) => m && m.id !== msgId);
          const updatedRoom = { ...room, chat: updatedChat };
          set({ mesh: updatedRoom });
          if (ctx?.conn) ctx.conn.lastRoom = updatedRoom;
          ctx?.layout?.msgDeleted?.(msgId);
          ctx?.layout?.update?.();
        }
      }
      break;
    case 'pin_updated':
      if (room) {
        const nextPin = String(data.pinnedMessage ?? data.room?.pinnedMessage ?? '');
        const pinnedRoom = { ...room, pinnedMessage: nextPin };
        set({ mesh: pinnedRoom });
        if (ctx?.conn) ctx.conn.lastRoom = pinnedRoom;
        ctx?.layout?.update?.();
      }
      break;
    case 'profile_updated':
      if (room && data.cid) {
        const patch = data.profile && typeof data.profile === 'object' ? data.profile : data;
        const nextParts = (room.participants || []).map((p) => {
          if (!p || p.id !== data.cid) return p;
          return {
            ...p,
            name: patch.username || patch.name || p.name,
            handle: patch.handle !== undefined ? patch.handle : p.handle,
            color: patch.color || p.color,
            avatarUrl: patch.avatarUrl !== undefined ? patch.avatarUrl : p.avatarUrl,
            bio: patch.bio !== undefined ? patch.bio : p.bio,
            statusText: patch.statusText !== undefined ? patch.statusText : p.statusText,
            statusEmoji: patch.statusEmoji !== undefined ? patch.statusEmoji : p.statusEmoji,
            medal: patch.medal !== undefined ? patch.medal : p.medal,
            hideWatching: patch.hideWatching !== undefined ? Boolean(patch.hideWatching) : p.hideWatching,
            hideFriends: patch.hideFriends !== undefined ? Boolean(patch.hideFriends) : p.hideFriends,
            hideLocation: patch.hideLocation !== undefined ? Boolean(patch.hideLocation) : p.hideLocation,
          };
        });
        const nextRoom = { ...room, participants: nextParts };
        set({ mesh: nextRoom });
        if (ctx?.conn) ctx.conn.lastRoom = nextRoom;
        ctx?.layout?.update?.();
        ctx?.voice?.syncPeers?.(nextParts);
      }
      break;
    case 'poll_updated':
      if (room) {
        const polls = Array.isArray(data.polls) ? data.polls : (room.polls || []);
        set({ mesh: { ...room, polls } });
        ctx?.layout?.pollsUpdated?.();
      }
      break;
    case 'msg_reacted':
      if (room && data.msgId) {
        const chatList = (room.chat || []).map((m) => (m.id === data.msgId ? { ...m, reactions: data.reactions || {} } : m));
        set({ mesh: { ...room, chat: chatList } });
        ctx?.layout?.reactionsUpdated?.();
        if (data.added !== false && data.emoji && data.cid && data.cid !== state.clientId && !ctx?.voice?.deafened) {
          playEmojiSfx(data.emoji);
        }
      }
      break;
    case 'typing': ctx?.layout?.showTyping?.(data.user); break;
    case 'reaction':
      if (!ctx?.voice?.deafened) playEmojiSfx(data.emoji);
      ctx?.layout?.floatEmoji?.(data.emoji, data.user);
      break;
    case 'soundfx':
      if (!ctx?.voice?.deafened) playRoomSfx(data.sfx);
      ctx?.layout?.floatEmoji?.(data.sfx === 'clap' ? '👏' : data.sfx === 'laugh' ? '😂' : data.sfx === 'suspense' ? '🥁' : '🎉', data.user);
      break;
    case 'break_request': {
      if (ctx) {
        if (!ctx.seenBreakIds) ctx.seenBreakIds = new Set();
        if (data.id && ctx.seenBreakIds.has(data.id)) break;
        if (data.id) ctx.seenBreakIds.add(data.id);
      }
      const senderName = data.user || 'Bir izleyici';
      if (data.cid !== state.clientId) {
        if (!ctx?.voice?.deafened) playEmojiSfx('☕');
        ctx?.layout?.floatEmoji?.('☕', senderName);
      }
      if (isLeader()) {
        ctx?.layout?.showBreakRequestBanner?.(senderName);
        if (data.cid !== state.clientId) {
          toast(`☕ ${senderName} mola zamanı (duraklatma isteği) gönderdi!`);
        }
      } else if (data.cid !== state.clientId) {
        toast(`☕ ${senderName} oda kurucusuna duraklatma isteği gönderdi`);
      }
      break;
    }
    case 'queue_updated': case 'vote_updated': if (room) { set({ mesh: { ...room, queue: data.queue, voteEndsAt: data.voteEndsAt ?? room.voteEndsAt } }); ctx?.layout?.update?.(); } break;
    case 'skip_votes': if (room) { set({ mesh: { ...room, skip_votes: data.votes, skipNeeded: data.needed } }); ctx?.layout?.update?.(); } break;
    case 'hand_raised': {
      const isRaised = Boolean(data.raised);
      if (room && data.cid) {
        const nextParts = (room.participants || []).map((p) => (p && p.id === data.cid ? { ...p, handRaised: isRaised } : p));
        const nextRoom = { ...room, participants: nextParts };
        set({ mesh: nextRoom });
        if (ctx?.conn) ctx.conn.lastRoom = nextRoom;
        ctx?.layout?.update?.();
      }
      const canGrant = isHostOnly() || (room?.co_hosts || []).includes(state.clientId) || Boolean((room?.participants || []).find((p) => p && p.id === state.clientId)?.isCoHost);
      if (isRaised && data.cid && data.cid !== state.clientId && canGrant) {
        const uName = data.user || 'Bir izleyici';
        toast(`✋ ${uName} konuşmak için söz istiyor!`, 6000, {
          actionLabel: '🎤 Söz Ver',
          onAction: () => actions.toggleStageSpeaker(data.cid),
        });
      }
      break;
    }
    case 'participants_updated':
      if (room) {
        const pList = Array.isArray(data.participants) ? data.participants : [];
        const nextRoom = { ...room, participants: pList, participantCount: pList.length, count: pList.length };
        set({ mesh: nextRoom });
        reconcileSelfVoiceState(nextRoom);
        ctx?.layout?.update?.();
        ctx?.voice?.syncPeers?.(data.participants);
      }
      break;
    case 'voice_state':
      if (room && data.cid) {
        const prevP = (room.participants || []).find((p) => p && p.id === data.cid);
        const nextMuted = data.muted !== undefined ? Boolean(data.muted) : Boolean(prevP?.muted);
        const nextSpeaking = data.speaking !== undefined ? Boolean(data.speaking) : Boolean(prevP?.speaking);
        const nextCam = data.cam !== undefined ? Boolean(data.cam) : Boolean(prevP?.cam);
        const nextScreen = data.screen !== undefined ? Boolean(data.screen) : Boolean(prevP?.screen);
        const nextInCall = data.inCall !== undefined ? Boolean(data.inCall) : Boolean(prevP?.inCall);
        const nextDeaf = data.deafened !== undefined ? Boolean(data.deafened) : Boolean(prevP?.deafened);
        const onlySpeakingFlip = Boolean(
          prevP
          && nextMuted === Boolean(prevP.muted)
          && nextCam === Boolean(prevP.cam)
          && nextScreen === Boolean(prevP.screen)
          && nextInCall === Boolean(prevP.inCall)
          && nextDeaf === Boolean(prevP.deafened)
        );
        const nextParts = (room.participants || []).map((p) => {
          if (!p || p.id !== data.cid) return p;
          return {
            ...p,
            muted: nextMuted,
            speaking: nextSpeaking,
            cam: nextCam,
            screen: nextScreen,
            inCall: nextInCall,
            deafened: nextDeaf,
          };
        });
        if (onlySpeakingFlip) {
          room.participants = nextParts;
          if (ctx?.conn?.lastRoom) ctx.conn.lastRoom.participants = nextParts;
          ctx?.voice?.syncPeers?.(nextParts);
        } else {
          const nextRoom = { ...room, participants: nextParts };
          set({ mesh: nextRoom });
          if (ctx?.conn) ctx.conn.lastRoom = nextRoom;
          ctx?.layout?.update?.();
          ctx?.voice?.syncPeers?.(nextParts);
        }
        // v302: If another peer starts speaking while local viewer hasn't joined voice channel yet, surface a clear hint
        if (data.cid !== state.clientId && (!nextMuted || nextSpeaking) && ctx?.voice && !ctx.voice.inCall && !ctx.voice.deafened) {
          const nowHint = Date.now();
          if (!ctx._lastVoiceJoinHintAt || (nowHint - ctx._lastVoiceJoinHintAt) > 45000) {
            ctx._lastVoiceJoinHintAt = nowHint;
            const speakerName = prevP?.name || 'Bir katılımcı';
            toast(`🎙️ ${speakerName} konuşuyor — duymak için "Sesliye Katıl"a tıkla`);
          }
        }
      }
      break;
    case 'host_action':
      if (data.room) applyRoom(data.room);
      break;
    case 'room_closed': {
      document.body.classList.remove('mesh-minimized');
      try {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
      } catch (_) {}
      const wasInitialized = Boolean(ctx?.initReceived);
      const rawErr = String(data?.error || '').trim();
      const closedMsg = rawErr
        ? `🚪 ${rawErr}`
        : (wasInitialized ? '🚪 Oda kurucusu odayı kapattı' : '🚪 Bu oda kapatılmış veya artık aktif değil.');
      const closedId = data.roomId || room?.id || state.route?.params?.id;
      if (closedId) {
        forgetRoom(closedId);
        clearSavedChat(closedId);
      }
      ctx?.conn?.close(false);
      leaveMeshView(true);
      try {
        for (const ovId of ['popup-root', 'toast-root']) {
          const ov = document.getElementById(ovId);
          if (ov && ov.parentElement !== document.body) document.body.appendChild(ov);
        }
      } catch (_) {}
      window.vortexNavigate('/');
      toast(closedMsg, 4500);
      break;
    }
    case 'password_required': askPassword(); break;
    case 'knock_request': {
      const kName = data.username || 'Bir misafir';
      toast(`🚪 ${kName} odaya girmek için kapı zilini çaldı!`, 5000);
      ctx?.layout?.update?.();
      break;
    }
    case 'kicked': {
      document.body.classList.remove('mesh-minimized');
      const kickedId = data.roomId || room?.id || state.route?.params?.id;
      if (typeof document !== 'undefined') {
        try {
          if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
          if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
        } catch (_) {}
      }
      if (kickedId) {
        forgetRoom(kickedId);
        clearSavedChat(kickedId);
      }
      ctx?.conn?.close(false);
      leaveMeshView(true);
      window.vortexNavigate('/');
      popup({ title: 'Odadan Çıkarıldın', message: 'Bu oda kapatıldı veya oda lideri tarafından çıkarıldın.', persistOnNavigate: true, options: [{ label: 'Ana Sayfa', primary: true, onClick: () => window.vortexNavigate('/') }], dismissable: false });
      break;
    }
    case 'webrtc_offer': case 'webrtc_answer': case 'webrtc_ice': ctx?.voice?.onSignal(data); break;
    case 'error': {
      const failedMsgId = String(data.clientMsgId || '');
      if (failedMsgId && room) {
        ctx?.seenChatIds?.delete(failedMsgId);
        removeSavedChatMsg(room.id, failedMsgId);
        const updatedChat = (room.chat || []).filter((m) => m && m.id !== failedMsgId);
        const updatedRoom = { ...room, chat: updatedChat };
        set({ mesh: updatedRoom });
        if (ctx?.conn) ctx.conn.lastRoom = updatedRoom;
        ctx?.layout?.msgDeleted?.(failedMsgId);
        ctx?.layout?.update?.();
      }
      toast(data.message || data.error || 'İşlem reddedildi');
      if (data.error === 'room_locked' || data.error === 'friends_only' || data.error === 'lobby_rejected') {
        ctx?.conn?.close?.(false);
        leaveMeshView(true);
        location.hash = '#/';
      }
      break;
    }
    default: break;
  }
}

function askPassword() {
  if (typeof document !== 'undefined') {
    const existingPwd = document.getElementById('wl-room-pwd-input');
    if (existingPwd && !existingPwd.closest('.popup-backdrop.is-closing')) return;
  }
  if (typeof document !== 'undefined') {
    const meshRootEl = document.getElementById('mesh-root');
    for (const ovId of ['popup-root', 'toast-root']) {
      const ov = document.getElementById(ovId);
      if (ov && meshRootEl && meshRootEl.contains(ov) && document.body) {
        document.body.appendChild(ov);
      }
    }
    if (document.pictureInPictureElement) {
      try { document.exitPictureInPicture().catch(() => {}); } catch (_) {}
    }
  }
  const submitPwd = () => {
    const id = state.route.params.id;
    const val = input.value;
    try { if (id && val) sessionStorage.setItem(`vortex_pwd_${id}`, val); } catch (_) {}
    leaveMeshView();
    enterMesh(document.getElementById('mesh-root') || document.getElementById('app'), { id, pwd: val });
  };
  const input = h('input', {
    class: 'input',
    id: 'wl-room-pwd-input',
    type: 'password',
    placeholder: 'Oda şifresi',
    'aria-label': 'Oda şifresi',
    onkeydown: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const bd = document.querySelector('.popup-backdrop');
        if (bd?._closePopup) bd._closePopup(); else bd?.remove();
        submitPwd();
      }
    },
  });
  popup({ title: 'Bu oda şifreli', content: input, dismissable: false, options: [
    { label: 'Katıl', primary: true, onClick: submitPwd },
    { label: 'Ana Sayfa', onClick: () => { leaveMeshView(false); window.vortexNavigate('/'); } },
  ] });
}

// Optimistic local mesh-state update, then broadcast (Rave sends meshState* to the mesh server).
function localState(patch) {
  if (!ctx || !ctx.conn) return;
  const m = state.mesh?.media;
  if (!m) return;
  const status = patch.meshStateStatus || m.meshStateStatus || (m.playing !== false ? 'PLAYING' : 'PAUSED');
  const pos = patch.meshStatePosition ?? m.meshStatePosition ?? m.currentTime ?? 0;
  const media = { ...m, ...patch, meshStateStatus: status, meshStatePosition: pos, meshStateTime: clock.now(), _localTimeStamp: true };
  media.playing = media.meshStateStatus === 'PLAYING';
  media.currentTime = media.meshStatePosition;
  const updatedRoom = { ...state.mesh, media };
  set({ mesh: updatedRoom });
  if (ctx?.conn) ctx.conn.lastRoom = updatedRoom;
  ctx.sync?.kick?.();
  ctx.layout?.update?.();
}

const actions = {
  heartbeat(explicitTime, forceAnchor = false) {
    if (!ctx || !ctx.conn || !isTimeKeeper()) return;
    const ad = ctx.host?.adapter;
    if (!ad || ctx.host.loading || ad.isBuffering?.() || ad.video?.seeking) return;
    if (ad.video && ad.video.readyState < 2) return;
    if (ctx.lastSeekAt && Date.now() - ctx.lastSeekAt < 3500 && Math.abs((ad.video?.currentTime || 0) - (ctx.lastSeekTarget || 0)) > 2.5) return;
    const t = Math.max(0, Number.isFinite(explicitTime) ? explicitTime : (ad.getTime?.() ?? 0));
    const expNow = expectedPosition(state.mesh?.media);
    if ((!forceAnchor && t < 0.15) || (expNow > 30 && t < 2 && ad.initialSeekPending > 5)) return;
    const playing = !ctx.userPaused;
    if (ctx.sync) ctx.sync.lastLeaderBroadcast = performance.now();
    localState({ meshStateStatus: playing ? 'PLAYING' : 'PAUSED', meshStatePosition: t });
    const curM = state.mesh?.media;
    const resolvedActive = (curM?.url && !String(curM.url).startsWith('/api/rave/resolve-catalog'))
      ? {
          url: curM.url,
          provider: curM.provider || 'hls',
          streamType: curM.streamType || 'hls',
          duration: curM.duration || ad.getDuration?.() || 0,
          title: curM.title || '',
          tmdbId: curM.tmdbId || '',
          imdbId: curM.imdbId || '',
          mediaType: curM.mediaType || '',
          season: curM.season || 0,
          episode: curM.episode || 0,
          videoId: curM.videoId || '',
        }
      : undefined;
    ctx.conn.send('heartbeat', {
      currentTime: t,
      playing,
      atTime: clock.now(),
      anchor: Boolean(forceAnchor),
      privacy: state.mesh?.privacy || undefined,
      activeMedia: resolvedActive,
    });
  },
  play() {
    if (!ctx || !ctx.conn) return;
    if (!isLeader()) {
      ctx.host.adapter?.play?.();
      ctx.sync?.kick();
      return;
    }
    ctx.userPaused = false;
    if (isActiveTimeKeeper()) ctx.lastLeaderActionAt = Date.now();
    const ad = ctx.host.adapter;
    const rawAdTime = Number(ad?.getTime?.() ?? NaN);
    const expPos = Math.max(0, Number(expectedPosition(state.mesh?.media) || 0));
    const adReady = ad?.video ? ad.video.readyState >= 2 : true;
    const adDur = Number(ad?.getDuration?.() || state.mesh?.media?.duration || 0);
    const suspiciousZero = (!adReady || (Number.isFinite(rawAdTime) && rawAdTime < 1.5)) && expPos > 8;
    let t = (Number.isFinite(rawAdTime) && !suspiciousZero) ? rawAdTime : expPos;
    if (adDur > 10 && t >= adDur - 1.5) {
      t = 0;
      ctx.lastEndedKey = '';
      ad?.seek?.(0);
    } else if (suspiciousZero && t > 2) {
      ad?.updateInitialSeek?.(t);
    }
    ad?.play?.();
    if (ctx.sync) ctx.sync.lastLeaderBroadcast = performance.now();
    localState({ meshStateStatus: 'PLAYING', meshStatePosition: t });
    ctx.conn.send('play', { currentTime: t, atTime: clock.now() });
  },
  pause() {
    if (!ctx || !ctx.conn) return;
    if (!isLeader()) {
      toast('Videoyu yalnızca oda lideri duraklatabilir');
      return;
    }
    ctx.userPaused = true;
    if (isActiveTimeKeeper()) ctx.lastLeaderActionAt = Date.now();
    const ad = ctx.host.adapter;
    const rawAdTime = Number(ad?.getTime?.() ?? NaN);
    const expPos = Math.max(0, Number(expectedPosition(state.mesh?.media) || 0));
    const adReady = ad?.video ? ad.video.readyState >= 2 : true;
    const suspiciousZero = (!adReady || (Number.isFinite(rawAdTime) && rawAdTime < 1.5)) && expPos > 8;
    const t = (Number.isFinite(rawAdTime) && !suspiciousZero) ? rawAdTime : expPos;
    ad?.pause?.();
    if (ctx.sync) ctx.sync.lastLeaderBroadcast = performance.now();
    localState({ meshStateStatus: 'PAUSED', meshStatePosition: t });
    ctx.conn.send('pause', { currentTime: t, atTime: clock.now() });
  },
  toggle() {
    if (!ctx || !ctx.conn) return;
    if (!isLeader()) {
      toast('Videoyu yalnızca oda başkanı duraklatabilir veya başlatabilir');
      return;
    }
    const roomStatusPlaying = (state.mesh?.media?.meshStateStatus || (state.mesh?.media?.playing !== false ? 'PLAYING' : 'PAUSED')) === 'PLAYING';
    const adapterPlaying = ctx?.host?.adapter ? !ctx.host.adapter.isPaused() : roomStatusPlaying;
    const isCurrentlyPlaying = !ctx?.userPaused && (roomStatusPlaying || adapterPlaying);
    isCurrentlyPlaying ? actions.pause() : actions.play();
  },
  seek(t) {
    if (!ctx || !ctx.conn) return;
    if (state.mesh?.curated) { toast('7/24 canlı yayın akışı ileri/geri sarılamaz'); return; }
    if (!isLeader()) { toast('Videoyu yalnızca oda başkanı sarabilir'); return; }
    const d = Number(ctx.host.adapter?.getDuration?.() || state.mesh?.media?.duration || 0);
    const target = d > 0 ? Math.max(0, Math.min(d - 0.5, Number(t) || 0)) : Math.max(0, Number(t) || 0);
    if (isActiveTimeKeeper()) ctx.lastLeaderActionAt = Date.now();
    ctx.lastEndedKey = '';
    ctx.lastSeekTarget = target;
    ctx.lastSeekAt = Date.now();
    if (ctx.sync) {
      ctx.sync.lastSeekTarget = target;
      ctx.sync.lastExpected = target;
      ctx.sync.seekUntil = performance.now() + 2400;
      ctx.sync.lastLeaderBroadcast = performance.now();
    }
    localState({ meshStatePosition: target });
    ctx.conn.send('seek', { currentTime: target, atTime: clock.now() });
    ctx.host.adapter?.seek?.(target);
  },
  setRate(r) {
    if (!ctx || !ctx.conn) return;
    if (!isLeader()) { toast('Oynatma hızını yalnızca oda lideri değiştirebilir'); return; }
    const t = ctx.host.adapter?.getTime() ?? 0;
    if (isActiveTimeKeeper()) ctx.lastLeaderActionAt = Date.now();
    ctx.host.adapter?.setRate?.(r);
    localState({ meshStatePlaybackSpeed: r, meshStatePosition: t });
    ctx.conn.send('rate', { rate: r, currentTime: t, atTime: clock.now() });
  },
  skip() { if (!ctx || !ctx.conn) return; ctx.conn.send('vote_skip'); },
  // Rave play-mode rules for a selection made inside the mesh.
  pickMedia(media) {
    if (!ctx || !ctx.conn || !media) return;
    const mode = state.mesh?.playMode || 'leader';
    if (mode === 'leader' && !isLeader()) {
      ctx.conn.send('queue_add', { item: media });
      toast(`${media.title || 'Video'} sıraya önerildi — oda lideri başlatabilir`);
      set({ view: { ...state.view, left: 'Collapsed' } });
      ctx.layout?.update?.();
      return;
    }
    if (isLeader() || mode === 'cohost') {
      ctx.userPaused = false;
      if (isActiveTimeKeeper()) ctx.lastLeaderActionAt = Date.now();
      const startPos = Number.isFinite(Number(media.currentTime)) && Number(media.currentTime) > 0 ? Number(media.currentTime) : 0;
      const nextMedia = { ...media, playing: true, currentTime: startPos, meshStateStatus: 'PLAYING', meshStatePosition: startPos, meshStateTime: clock.now(), _localTimeStamp: true };
      ctx.lastMediaPickAt = Date.now();
      ctx.lastMediaPickKey = mediaKey(nextMedia);
      if (state.mesh) {
        const nextName = (!state.mesh.curated && nextMedia.title) ? String(nextMedia.title).trim().slice(0, 80) : state.mesh.name;
        const updatedRoom = { ...state.mesh, name: nextName || state.mesh.name, media: nextMedia };
        if (typeof document !== 'undefined' && nextMedia.title) document.title = `${nextMedia.title} — Watchlivo`;
        set({ mesh: updatedRoom });
        if (ctx?.conn) ctx.conn.lastRoom = updatedRoom;
        rememberRoom(updatedRoom);
      }
      loadMedia(nextMedia);
      ctx.conn.send('change_media', { ...media, currentTime: startPos });
      set({ view: { ...state.view, left: 'Collapsed' } });
      ctx.layout?.update?.();
      return;
    }
    ctx.conn.send('queue_add', { item: media });
    toast(`${media.title} ${mode === 'vote' ? 'oylamaya' : 'sıraya'} eklendi`);
  },
  queueMusic(media) {
    if (!ctx || !ctx.conn || !media) return;
    ctx.conn.send('queue_add', { item: media });
    toast(`🎵 Sıraya eklendi: ${media.songTitle || media.title}`);
  },
  queueBatch(items) {
    if (!ctx || !ctx.conn || !Array.isArray(items) || !items.length) return;
    ctx.conn.send('queue_add_batch', { items });
  },
  voteQueue(index, id = state.mesh?.queue?.[index]?.id) { if (!ctx || !ctx.conn) return; ctx.conn.send('queue_vote', { index, id }); },
  removeQueue(index, id = state.mesh?.queue?.[index]?.id) { if (!ctx || !ctx.conn) return; ctx.conn.send('queue_remove', { index, id }); },
  playQueue(index, id = state.mesh?.queue?.[index]?.id) { if (!ctx || !ctx.conn) return; ctx.conn.send('queue_play', { index, id }); },
  voteVideo(index, id = state.mesh?.queue?.[index]?.id) { if (!ctx || !ctx.conn) return; ctx.conn.send('vote_video', { index, id }); },
  playQueueIndex(index, id = state.mesh?.queue?.[index]?.id) { if (!ctx || !ctx.conn) return; ctx.conn.send('queue_play_index', { index, id }); },
  removeQueueItem(index, id = state.mesh?.queue?.[index]?.id) { if (!ctx || !ctx.conn) return; ctx.conn.send('queue_remove', { index, id }); },
  sendChat(text, extra = {}) {
    if (!ctx || !ctx.conn) return;
    const cleanText = String(text || '').trim().slice(0, 1000);
    if (!cleanText && !extra.gif && !extra.snapshot && !extra.audioNote) return;
    const msgId = extra.id || ('m_' + Math.random().toString(36).slice(2, 10));
    const nowDate = new Date();
    const hh = String(nowDate.getHours()).padStart(2, '0');
    const mm = String(nowDate.getMinutes()).padStart(2, '0');
    const self = state.self || { name: 'İzleyici', color: '#27DCC8' };
    const optimisticMsg = {
      id: msgId,
      cid: state.clientId || ctx?.conn?.clientId || '',
      user: self.name || 'İzleyici',
      uid: self.uid || self.id || '',
      handle: self.handle || '',
      avatarUrl: self.avatarUrl || self.avatar || '',
      color: self.color || '#27DCC8',
      text: cleanText,
      gif: extra.gif || '',
      snapshot: extra.snapshot || null,
      audioNote: extra.audioNote || null,
      videoTime: extra.videoTime ?? null,
      replyTo: extra.replyTo || null,
      reactions: {},
      time: `${hh}:${mm}`,
      ts: Date.now() / 1000,
    };
    if (state.mesh) {
      ctx?.seenChatIds?.add(msgId);
      const updatedChat = [...(state.mesh.chat || []).filter((c) => c && c.id !== msgId), optimisticMsg].slice(-200);
      const updatedRoom = { ...state.mesh, chat: updatedChat };
      set({ mesh: updatedRoom });
      if (ctx?.conn) ctx.conn.lastRoom = updatedRoom;
      saveChat(updatedRoom);
      ctx?.layout?.chatAppended?.(optimisticMsg);
      ctx?.layout?.danmaku?.(optimisticMsg);
    }
    ctx.conn.send('chat', { id: msgId, clientMsgId: msgId, text: cleanText, ...extra });
  },
  deleteMsg(msgId) {
    if (!ctx || !ctx.conn || !msgId) return;
    const room = state.mesh;
    const targetId = String(msgId);
    ctx.deletedMsgIds?.add(targetId);
    ctx.seenChatIds?.delete(targetId);
    if (room) {
      removeSavedChatMsg(room.id, targetId);
      const updatedChat = (room.chat || []).filter((m) => m && m.id !== targetId);
      const updatedRoom = { ...room, chat: updatedChat };
      set({ mesh: updatedRoom });
      if (ctx.conn) ctx.conn.lastRoom = updatedRoom;
      ctx.layout?.msgDeleted?.(targetId);
      ctx.layout?.update?.();
    }
    ctx.conn?.send('delete_msg', { msgId: targetId });
  },
  pinMsg(text) {
    if (!ctx?.conn) return;
    const cleanText = String(text || '').trim().slice(0, 280);
    if (state.mesh) {
      const nextRoom = { ...state.mesh, pinnedMessage: cleanText };
      set({ mesh: nextRoom });
      if (ctx.conn) ctx.conn.lastRoom = nextRoom;
      ctx.layout?.update?.();
    }
    ctx.conn.send('pin_msg', { text: cleanText });
  },
  updateProfile(patch = {}) {
    if (!ctx?.conn || !patch || typeof patch !== 'object') return;
    const p = state.self || {};
    const payload = {
      username: patch.username ?? patch.name ?? p.name ?? '',
      handle: patch.handle ?? p.handle ?? '',
      color: patch.color ?? p.color ?? '#27DCC8',
      avatarUrl: patch.avatarUrl ?? p.avatarUrl ?? p.avatar ?? '',
      bio: patch.bio ?? p.bio ?? '',
      statusText: patch.statusText ?? p.statusText ?? '',
      statusEmoji: patch.statusEmoji ?? p.statusEmoji ?? '🍿',
      medal: patch.medal ?? p.medal ?? '',
      hideWatching: patch.hideWatching ?? Boolean(p.hideWatching),
      hideFriends: patch.hideFriends ?? Boolean(p.hideFriends),
      hideLocation: patch.hideLocation ?? Boolean(p.hideLocation),
    };
    ctx.conn.profile = { ...(ctx.conn.profile || {}), ...payload, name: payload.username || ctx.conn.profile?.name };
    ctx.conn.send('profile_update', payload);
  },
  clearChat() {
    if (!ctx || !ctx.conn) return;
    if (state.mesh?.curated) {
      toast('7/24 canlı yayın odalarında sohbet temizlenemez');
      return;
    }
    const coHosts = state.mesh?.co_hosts || state.mesh?.coHosts || [];
    const meP = (state.mesh?.participants || []).find((p) => p && p.id === state.clientId);
    const myUid = state.self?.uid || state.self?.id;
    if (!isHostOnly() && !coHosts.includes(state.clientId) && !meP?.isCoHost && !(myUid && state.mesh?.creatorId === myUid)) {
      toast('Sohbeti yalnızca oda lideri temizleyebilir');
      return;
    }
    ctx.chatClearedAt = Date.now();
    clearSavedChat(state.mesh?.id);
    ctx.seenChatIds?.clear();
    ctx.layout?.clearChatDom?.();
    if (state.mesh) {
      const clearedRoom = { ...state.mesh, chat: [], chatClearedAt: ctx.chatClearedAt };
      set({ mesh: clearedRoom });
      if (ctx.conn) ctx.conn.lastRoom = clearedRoom;
    }
    ctx.conn.send('clear_chat');
  },
  createPoll(question, options) {
    if (!ctx || !ctx.conn || !question || !Array.isArray(options) || options.length < 2) return;
    ctx.conn.send('poll_create', { question: String(question).trim().slice(0, 140), options: options.map((o) => String(o).trim().slice(0, 80)).filter(Boolean) });
  },
  votePoll(pollId, optionIndex) {
    if (!ctx || !ctx.conn || !pollId || typeof optionIndex !== 'number') return;
    const room = state.mesh;
    const mePart = (room?.participants || []).find((p) => p && p.id && p.id === state.clientId);
    const myName = String(mePart?.name || state.self?.name || 'Misafir').trim();
    const myBase = myName.split('#')[0].trim() || 'Misafir';
    const selfBase = String(state.self?.name || 'Misafir').split('#')[0].trim() || 'Misafir';
    const myCid = String(state.clientId || ctx?.conn?.clientId || '').trim();
    const myCidTail = myCid ? myCid.slice(-4) : '';
    const myVoteKey = myCidTail ? `${myBase}#${myCidTail}` : myBase;
    const isMyVote = (u) => {
      const s = String(u || '').trim();
      if (!s) return false;
      if (s === myVoteKey || s === myCid) return true;
      if (myCidTail && s.endsWith(`#${myCidTail}`)) return true;
      if (!s.includes('#') && (s === myBase || s === selfBase || s === myName)) return true;
      return !myCidTail && (s.startsWith(`${myBase}#`) || s.startsWith(`${selfBase}#`));
    };
    if (room && Array.isArray(room.polls)) {
      const nextPolls = room.polls.map((p) => {
        if (!p || p.id !== pollId) return p;
        const nextOpts = (p.options || []).map((opt, idx) => {
          const curVotes = Array.isArray(opt.votes) ? [...opt.votes] : [];
          const hasMe = curVotes.some(isMyVote);
          if (idx === optionIndex) {
            return { ...opt, votes: hasMe ? curVotes.filter((u) => !isMyVote(u)) : [...curVotes, myVoteKey] };
          }
          return { ...opt, votes: curVotes.filter((u) => !isMyVote(u)) };
        });
        return { ...p, options: nextOpts };
      });
      set({ mesh: { ...room, polls: nextPolls } });
      ctx?.layout?.pollsUpdated?.();
    }
    ctx?.conn?.send('poll_vote', { pollId, optionIndex });
  },
  reactMessage(msgId, emoji) {
    if (!ctx || !ctx.conn || !msgId || !emoji) return;
    const room = state.mesh;
    const myName = state.self?.name || 'Misafir';
    const myBaseName = String(myName).replace(/\s*#[a-z0-9_-]{3,8}$/i, '').trim();
    const myCidTail = state.clientId ? String(state.clientId).slice(-4) : '';
    const myReactTag = myCidTail ? `${myBaseName || myName}#${myCidTail}` : myName;
    if (room && Array.isArray(room.chat)) {
      const chatList = room.chat.map((m) => {
        if (m.id !== msgId) return m;
        const reacts = { ...(m.reactions || {}) };
        const users = Array.isArray(reacts[emoji]) ? [...reacts[emoji]] : [];
        let idx = users.indexOf(myReactTag);
        if (idx < 0) idx = users.indexOf(myName);
        if (idx < 0 && myBaseName) {
          idx = users.findIndex((u) => {
            const s = String(u || '');
            return s === state.clientId || (!s.includes('#') && s.trim() === myBaseName);
          });
        }
        let addedReaction = false;
        if (idx >= 0) users.splice(idx, 1);
        else { users.push(myReactTag); addedReaction = true; }
        if (addedReaction && !ctx?.voice?.deafened) playEmojiSfx(emoji);
        if (users.length) reacts[emoji] = users;
        else delete reacts[emoji];
        return { ...m, reactions: reacts };
      });
      set({ mesh: { ...room, chat: chatList } });
      ctx?.layout?.reactionsUpdated?.();
    }
    ctx.conn.send('msg_react', { msgId, emoji });
  },
  typing() { if (!ctx || !ctx.conn) return; ctx.conn.send('typing', { user: state.self.name }); },
  reaction(emoji) { if (!ctx || !ctx.conn) return; playEmojiSfx(emoji); ctx.layout?.floatEmoji?.(emoji, state.self?.name); ctx.conn.send('reaction', { emoji }); },
  soundfx(sfx) { if (!ctx || !ctx.conn) return; playRoomSfx(sfx); ctx.layout?.floatEmoji?.(sfx === 'clap' ? '👏' : sfx === 'laugh' ? '😂' : sfx === 'suspense' ? '🥁' : '🎉', state.self?.name); ctx.conn.send('soundfx', { sfx }); },
  requestBreak() {
    if (!ctx || !ctx.conn) return;
    const nowMs = Date.now();
    if (ctx.lastBreakReqAt && nowMs - ctx.lastBreakReqAt < 350) return;
    if (ctx.lastBreakReqAt && nowMs - ctx.lastBreakReqAt < 2000) {
      toast('☕ Duraklatma isteği zaten gönderildi');
      return;
    }
    ctx.lastBreakReqAt = nowMs;
    const actId = 'brk_' + nowMs.toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    if (!ctx.seenBreakIds) ctx.seenBreakIds = new Set();
    ctx.seenBreakIds.add(actId);
    const myName = state.self?.name || 'İzleyici';
    playEmojiSfx('☕');
    ctx.layout?.floatEmoji?.('☕', myName);
    ctx.layout?.showBreakSentOverlay?.();
    toast('☕ Mola Zamanı: Duraklatma isteği oda kurucusuna gönderildi!');
    if (isLeader() || isHostOnly()) {
      ctx.layout?.showBreakRequestBanner?.(myName);
    }
    const curPos = Number(ctx.host?.adapter?.getTime?.() || state.mesh?.media?.currentTime || 0);
    ctx.conn.send('break_request', { actionId: actId, videoTime: curPos });
  },
  hostAction(action, extra = {}) {
    if (!ctx || !ctx.conn) return;
    const cleanExtra = { ...extra };
    if (action === 'set_privacy' && state.mesh) {
      if (!isHostOnly()) {
        toast('Bu ayarları yalnızca oda lideri değiştirebilir');
        return;
      }
      const patch = {};
      if (cleanExtra.privacy) {
        patch.privacy = cleanExtra.privacy;
        if (ctx) { ctx.lastPrivacy = cleanExtra.privacy; ctx.lastPrivacyAt = Date.now(); }
        try { sessionStorage.setItem(`vortex_priv_${state.mesh.id}`, cleanExtra.privacy); } catch (e) { /* ignore */ }
        const privNotice = {
          public: '🌐 Oda gizliliği "Herkese Açık" olarak ayarlandı',
          friends: '👥 Oda gizliliği "Sadece Arkadaşlar" olarak ayarlandı',
          private: '🔒 Oda gizliliği "Gizli Oda (Sadece Davet)" olarak ayarlandı',
        }[cleanExtra.privacy];
        if (privNotice) toast(privNotice);
      }
      if (cleanExtra.playMode) patch.playMode = cleanExtra.playMode;
      if (cleanExtra.voipMode) patch.voipMode = cleanExtra.voipMode;
      if (cleanExtra.blockLinks !== undefined) {
        patch.blockLinks = Boolean(cleanExtra.blockLinks);
        toast(patch.blockLinks ? '🔗 Sohbette bağlantı paylaşımı engellendi' : '🔗 Sohbette bağlantı paylaşımı açıldı');
      }
      if (cleanExtra.lobbyMode !== undefined) {
        patch.lobbyMode = Boolean(cleanExtra.lobbyMode);
        if (!patch.lobbyMode) patch.pendingKnocks = [];
        toast(patch.lobbyMode ? '🚪 Kapı Zili Onay Modu açıldı — yeni misafirler onayını bekler' : '🚪 Kapı Zili Onay Modu kapatıldı');
      }
      if (typeof cleanExtra.name === 'string' && cleanExtra.name.trim()) {
        patch.name = cleanExtra.name.trim();
        patch.customName = true;
      }
      if (typeof cleanExtra.password === 'string') {
        const cleanPwd = cleanExtra.password.trim();
        cleanExtra.password = cleanPwd;
        patch.hasPassword = Boolean(cleanPwd);
        if (ctx?.conn) ctx.conn.password = cleanPwd;
        try {
          if (cleanPwd) sessionStorage.setItem(`vortex_pwd_${state.mesh.id}`, cleanPwd);
          else sessionStorage.removeItem(`vortex_pwd_${state.mesh.id}`);
          persistRejoinSnapshot(state.mesh.id);
        } catch (_) {}
      }
      if (Object.keys(patch).length) {
        const updatedRoom = { ...state.mesh, ...patch };
        set({ mesh: updatedRoom });
        rememberRoom(updatedRoom);
        ctx?.layout.update();
      }
    }
    ctx.conn.send('host_action', { action, ...cleanExtra });
  },
  toggleStageMode() {
    if (!ctx || !ctx.conn) return;
    const meP = (state.mesh?.participants || []).find((p) => p && p.id === state.clientId);
    const canStage = isHostOnly() || (state.mesh?.co_hosts || []).includes(state.clientId) || Boolean(meP?.isCoHost);
    if (!canStage) {
      toast('Sahne Modunu yalnızca oda lideri veya ortak lider açıp kapatabilir');
      return;
    }
    const nextMode = state.mesh?.voipMode === 'stage' ? 'all' : 'stage';
    if (state.mesh) {
      set({ mesh: { ...state.mesh, voipMode: nextMode } });
      ctx?.layout?.update?.();
    }
    ctx?.conn?.send('host_action', { action: 'toggle_stage_mode' });
    toast(nextMode === 'stage' ? "🎤 Sahne Modu açıldı — dinleyiciler '✋ Söz İste' ile mikrofon alabilir" : '🎙️ Serbest Ses Modu açıldı');
  },
  raiseHand() {
    if (!ctx || !ctx.conn) return;
    const myId = state.clientId;
    const meP = (state.mesh?.participants || []).find((p) => p.id === myId);
    const nextRaised = !Boolean(meP?.handRaised);
    if (state.mesh) {
      const nextParts = (state.mesh.participants || []).map((p) => (p.id === myId ? { ...p, handRaised: nextRaised } : p));
      set({ mesh: { ...state.mesh, participants: nextParts } });
      ctx?.layout?.update?.();
    }
    ctx.conn.send('hand_raise', { raised: nextRaised });
    toast(nextRaised ? '✋ Söz isteğin oda liderine gönderildi!' : '✋ Söz isteğin geri çekildi');
  },
  toggleStageSpeaker(targetId) {
    if (!ctx || !ctx.conn) return;
    const meP = (state.mesh?.participants || []).find((p) => p && p.id === state.clientId);
    const canStage = isHostOnly() || (state.mesh?.co_hosts || []).includes(state.clientId) || Boolean(meP?.isCoHost);
    if (!targetId || !canStage) return;
    ctx?.conn?.send('host_action', { action: 'toggle_stage_speaker', targetId });
  },
  async ended() {
    if (!ctx || !ctx.conn) return;
    const m = state.mesh?.media;
    if (!m) return;
    ctx.userPaused = true;
    localState({ meshStateStatus: 'PAUSED', meshStatePosition: Number(m.duration || ctx?.host?.adapter?.getDuration?.() || 0) });
    const q = state.mesh?.queue || [];
    if (q.length > 0) {
      if (isLeader() && state.mesh?.playMode !== 'vote') {
        if (state.uiPrefs?.autoNextQueue === false) {
          toast('Sıradaki içerik hazır (otomatik geçiş kapalı).');
          return;
        }
        actions.playQueueIndex(0);
        return;
      }
      ctx.conn.send('video_ended', { key: mediaKey(m) });
      return;
    }
    if ((m.isMusic || m.mediaType === 'music') && (isTimeKeeper() || (state.mesh?.participants || []).length <= 1)) {
      let simPool = (Array.isArray(m.similar) && m.similar.length)
        ? m.similar
        : (Array.isArray(window.__kinoxCachedSimilar) && window.__kinoxCachedSimilar.length ? window.__kinoxCachedSimilar : []);
      if (!simPool.length) {
        try {
          const qs = new URLSearchParams({ artist: m.artist || '', title: m.songTitle || m.title || '' });
          const d = await api(`/api/rave/music-similar?${qs}`, { timeout: 8000 });
          if (!ctx || !ctx.conn) return;
          if (Array.isArray(d?.items) && d.items.length) simPool = d.items;
        } catch (e) { /* ignore */ }
      }
      if (!ctx || !ctx.conn) return;
      if (simPool.length) {
        const curNorm = `${(m.artist || '').toLowerCase()}|${(m.songTitle || m.title || '').toLowerCase()}`;
        const histKeys = new Set([
          curNorm,
          ...getMusicHistory().slice(0, 6).map((x) => `${(x.artist || '').toLowerCase()}|${(x.songTitle || x.title || '').toLowerCase()}`),
        ]);
        const nextCand = simPool.find((s) => !histKeys.has(`${(s.artist || '').toLowerCase()}|${(s.songTitle || s.title || '').toLowerCase()}`))
          || simPool.find((s) => `${(s.artist || '').toLowerCase()}|${(s.songTitle || s.title || '').toLowerCase()}` !== curNorm)
          || simPool[0];
        if (nextCand) {
          toast(`⏭️ Sıradaki Şarkı Başlıyor: ${nextCand.artist || ''} — ${nextCand.songTitle || nextCand.title}`);
          const resolved = await resolveMusicItem(nextCand);
          if (!ctx || !ctx.conn) return;
          if (resolved) {
            actions.pickMedia(resolved);
            return;
          }
        }
      }
    }
    if (!ctx || !ctx.conn) return;
    ctx.conn.send('video_ended', { key: mediaKey(m) });
  },
  async leave(closeForAll = false) {
    document.body.classList.remove('mesh-minimized');
    try {
      const mNow = state.mesh?.media;
      if (mNow && ctx?.host?.adapter) {
        const curT = ctx.host.adapter.getTime?.() || 0;
        const durT = ctx.host.adapter.getDuration?.() || mNow.duration || 0;
        if (curT > 3) saveWatchProgress(mNow, curT, durT);
      }
    } catch (_) {}
    if (typeof document !== 'undefined' && document.pictureInPictureElement) {
      try { document.exitPictureInPicture().catch(() => {}); } catch (_) {}
    }
    const leavingId = state.mesh?.id || state.route?.params?.id;
    const isCurated = Boolean(state.mesh?.curated);
    const shouldCloseRoom = Boolean(!isCurated && closeForAll && (isHostOnly() || isCreatorSelf() || ctx?.conn?.isCreator));
    if (closeForAll && leavingId) {
      try { localStorage.removeItem(`vortex_rejoin_${leavingId}`); } catch (_) {}
    }
    if (shouldCloseRoom && leavingId && !isCurated) {
      forgetRoom(leavingId);
    }
    if (shouldCloseRoom && leavingId && ctx?.conn) {
      const cid = ctx.conn.clientId || state.clientId;
      const ctok = ctx.conn.clientToken || '';
      const uname = state.self?.name || '';
      const authTok = state.self?.authToken || state.self?.guestToken || '';
      const closeHeaders = { 'Content-Type': 'application/json', 'X-Watchlivo-Transport': 'http-poll' };
      if (authTok) closeHeaders.Authorization = `Bearer ${authTok}`;
      clearSavedChat(leavingId);
      try { ctx.conn._emitP2p?.({ event: { type: 'room_closed', roomId: leavingId } }); } catch (e) { /* ignore */ }
      try { ctx.conn.close(false, false); } catch (e) { /* ignore */ }
      try {
        await Promise.race([
          fetch(`/api/rooms/${encodeURIComponent(leavingId)}/sync`, {
            method: 'POST',
            keepalive: true,
            headers: closeHeaders,
            body: JSON.stringify({ type: 'close_room', clientId: cid, username: uname, clientToken: ctok || undefined, gracefulClose: true }),
          }),
          new Promise((r) => setTimeout(r, 350)),
        ]);
      } catch (e) { /* ignore */ }
      toast('🚪 Oda kapatıldı');
    } else {
      try { ctx?.conn?.close(true, false); } catch (e) { /* ignore */ }
    }
    leaveMeshView(true);
    window.vortexNavigate('/');
  },
};

const REJOIN_SNAPSHOT_TTL_MS = 6 * 3600 * 1000;

function persistRejoinSnapshot(roomId) {
  if (!roomId) return;
  try {
    const cid = sessionStorage.getItem('vortex_cid') || state.clientId || ctx?.conn?.clientId || '';
    const creator = sessionStorage.getItem(`vortex_creator_${roomId}`) || '';
    const ct = sessionStorage.getItem(`vortex_ct_${roomId}`) || ctx?.conn?.clientToken || '';
    const st = sessionStorage.getItem(`vortex_st_${roomId}`) || state.mesh?.syncToken || ctx?.conn?.syncToken || '';
    const pwd = sessionStorage.getItem(`vortex_pwd_${roomId}`) || '';
    if (!cid && !creator && !ct && !st && !pwd) return;
    localStorage.setItem(`vortex_rejoin_${roomId}`, JSON.stringify({
      ts: Date.now(),
      cid,
      creator,
      ct,
      st,
      pwd,
    }));
  } catch (_) {}
}

function ensureMeshCss() {
  if (typeof document === 'undefined') return Promise.resolve();
  const existingId = document.getElementById('wl-mesh-css');
  if (existingId && existingId.rel === 'stylesheet') return Promise.resolve();
  const existing = document.querySelector('link[rel="stylesheet"][href*="/static/css/mesh.css"]');
  if (existing) {
    existing.id = 'wl-mesh-css';
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const link = document.createElement('link');
    link.id = 'wl-mesh-css';
    link.rel = 'stylesheet';
    link.href = '/static/css/mesh.css?v=20261216_v405';
    link.onload = () => resolve();
    link.onerror = () => resolve();
    const lg = document.querySelector('link[rel="stylesheet"][href*="/static/css/liquid-glass.css"]');
    if (lg && lg.parentNode) lg.parentNode.insertBefore(link, lg);
    else document.head.appendChild(link);
    setTimeout(resolve, 1500);
  });
}

export async function enterMesh(app, params) {
  ensureMeshCss();
  if (typeof window !== 'undefined' && !window.Hls && !(typeof navigator !== 'undefined' && (/iP(hone|ad|od)/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)))) {
    ensureHlsJs().catch(() => {});
  }
  leaveMeshView();
  const targetRoot = (!app || app.id === 'app') ? (document.getElementById('mesh-root') || app) : app;
  if (targetRoot) targetRoot.classList.remove('hidden');
  app = targetRoot;
  let initialCid = null;
  try {
    if (params.id) {
      try {
        const rawRejoin = localStorage.getItem(`vortex_rejoin_${params.id}`);
        if (rawRejoin) {
          const snap = JSON.parse(rawRejoin);
          const snapTs = Number(snap?.ts || snap?.savedAt || snap?.updatedAt || 0);
          if (snap && snapTs > 0 && (Date.now() - snapTs) < REJOIN_SNAPSHOT_TTL_MS) {
            const snapCid = snap.cid || snap.clientId || '';
            const snapCreator = snap.creator || snap.creatorCid || snap[`vortex_creator_${params.id}`] || '';
            const snapCt = snap.ct || snap.clientToken || snap[`vortex_ct_${params.id}`] || '';
            const snapSt = snap.st || snap.syncToken || snap[`vortex_st_${params.id}`] || '';
            const snapPwd = snap.pwd || snap.password || snap[`vortex_pwd_${params.id}`] || '';
            if (snapCid && !sessionStorage.getItem('vortex_cid')) sessionStorage.setItem('vortex_cid', String(snapCid));
            if (snapCreator && !sessionStorage.getItem(`vortex_creator_${params.id}`)) sessionStorage.setItem(`vortex_creator_${params.id}`, String(snapCreator));
            if (snapCt && !sessionStorage.getItem(`vortex_ct_${params.id}`)) sessionStorage.setItem(`vortex_ct_${params.id}`, String(snapCt));
            if (snapSt && !sessionStorage.getItem(`vortex_st_${params.id}`)) sessionStorage.setItem(`vortex_st_${params.id}`, String(snapSt));
            if (snapPwd && !sessionStorage.getItem(`vortex_pwd_${params.id}`)) sessionStorage.setItem(`vortex_pwd_${params.id}`, String(snapPwd));
          } else {
            localStorage.removeItem(`vortex_rejoin_${params.id}`);
          }
        }
      } catch (_) {}
    }
    if (params.r_tok && params.id) {
      sessionStorage.setItem(`vortex_st_${params.id}`, String(params.r_tok));
    }
    if (params.pwd && params.id) {
      sessionStorage.setItem(`vortex_pwd_${params.id}`, String(params.pwd));
    }
    if (params.new === '1' && params.id) {
      const existingCreatorCid = params.cid || sessionStorage.getItem(`vortex_creator_${params.id}`) || sessionStorage.getItem('vortex_cid') || ('h_' + Math.random().toString(36).slice(2, 10));
      sessionStorage.setItem('vortex_cid', existingCreatorCid);
      sessionStorage.setItem(`vortex_creator_${params.id}`, existingCreatorCid);
    }
    if (params.id && location.hash.includes('?')) {
      window.history.replaceState(null, '', `#/mesh/${encodeURIComponent(params.id)}`);
    }
    localStorage.removeItem(`vortex_creator_${params.id}`);
    localStorage.removeItem(`vortex_creator_flag_${params.id}`);
    localStorage.removeItem(`vortex_ct_${params.id}`);
    initialCid = sessionStorage.getItem(`vortex_creator_${params.id}`)
      || sessionStorage.getItem('vortex_cid')
      || null;
    if (initialCid) sessionStorage.setItem('vortex_cid', initialCid);
    if (params.id) persistRejoinSnapshot(params.id);
  } catch (e) { /* ignore */ }
  set({ mesh: null, clientId: initialCid, view: { left: 'Collapsed', right: 'Collapsed' }, connection: 'connecting', unseenChat: 0, chatVisible: true });
  const host = new PlayerHost(h('div'), { onEvent: (ev, arg) => onPlayerEvent(ev, arg) });
  const sync = new SyncEngine({
    getMedia: () => state.mesh?.media,
    getAdapter: () => (host.loading ? null : host.adapter),
    isLeader: () => isTimeKeeper(),
    isSolo: () => !state.mesh?.curated && (state.mesh?.participants || []).length <= 1,
    onLeaderSync: (t) => actions.heartbeat(t, false),
    onStatus: (s) => ctx?.layout.syncStatus(s),
  });
  ctx = { host, sync, actions, conn: null, layout: null, voice: null, isNew: params.new === '1', deletedMsgIds: new Set(), lastSrvClearedSec: 0 };
  ctx.voice = new Voice({
    send: (type, payload) => ctx.conn?.send(type, payload),
    getSelfId: () => state.clientId,
    getRoomId: () => state.mesh?.id || params.id,
    getSelfProfile: () => state.self,
    getRoom: () => state.mesh,
    isLeader: () => isLeader(),
    onDuckChange: (ducked) => host.setDucked(ducked),
    onMicLevel: (lvl) => ctx?.layout?.setMicLevel?.(lvl),
    onP2pData: (pkt) => ctx?.conn?.onP2pPacket?.(pkt),
  });
  ctx.layout = buildLayout(app, ctx);
  const cachedRoom = getRememberedRoom(params.id);
  const initialSavedChat = loadSavedChat(params.id);
  let savedRoomPwd = params.pwd || '';
  if (!savedRoomPwd && params.id) {
    try { savedRoomPwd = sessionStorage.getItem(`vortex_pwd_${params.id}`) || ''; } catch (_) {}
  }
  ctx.conn = new MeshConnection({
    roomId: params.id, profile: state.self, password: savedRoomPwd, device: deviceLabel(),
    onMessage, onStatus: (s) => { set({ connection: s }); ctx?.layout.update(); },
  });
  if (cachedRoom && cachedRoom.id === params.id) {
    ctx.conn.lastRoom = cachedRoom;
    if (initialSavedChat.length && !(cachedRoom.chat && cachedRoom.chat.length)) {
      cachedRoom.chat = initialSavedChat;
    }
    if (params.new === '1') {
      applyRoom(cachedRoom, { reload: true });
    } else {
      set({ mesh: cachedRoom });
      ctx.seenChatIds = new Set((cachedRoom.chat || []).map((m) => m?.id).filter(Boolean));
      for (const m of (cachedRoom.chat || [])) ctx.layout?.chatAppended?.(m);
      setBackground(thumbFor(cachedRoom.media));
      ctx.layout?.playerEvent?.('loading');
      ctx.layout?.update?.();
      ctx.initFallbackTimer = setTimeout(() => {
        if (ctx && !ctx.initReceived && !ctx.host?.adapter && cachedRoom.media) {
          applyRoom(cachedRoom, { reload: true });
        }
      }, 2800);
    }
  } else {
    if (initialSavedChat.length) {
      ctx.conn.lastRoom = { id: params.id, chat: initialSavedChat };
      ctx.seenChatIds = new Set(initialSavedChat.map((m) => m.id));
      for (const m of initialSavedChat) ctx.layout?.chatAppended?.(m);
    }
    ctx.layout.playerEvent?.('loading');
  }
  sync.start();
  ctx.conn.p2pBroadcast = (pkt) => ctx?.voice?.broadcastP2p?.(pkt);
  if (params.autocall === '1') {
    const localCtx = ctx;
    setTimeout(() => {
      if (!localCtx || ctx !== localCtx) return;
      if (!localCtx.voice?.destroyed && !localCtx.voice?.inCall) localCtx.voice.joinCall({ withMic: true });
    }, 450);
  }
  const localMeshCtx = ctx;
  const meshBgTickListener = () => {
    if (!localMeshCtx || ctx !== localMeshCtx) return;
    localMeshCtx.sync?.tickFromMedia?.();
    localMeshCtx.conn?.nudgeIfDisconnected?.();
  };
  ctx._bgTickListener = meshBgTickListener;
  if (typeof window !== 'undefined') {
    if (!(window.__watchlivoBgTickListeners instanceof Set)) {
      window.__watchlivoBgTickListeners = new Set();
    }
    window.__watchlivoBgTickListeners.add(meshBgTickListener);
    window.__watchlivoBgSyncTick = () => {
      for (const fn of Array.from(window.__watchlivoBgTickListeners || [])) {
        try { fn(); } catch (_) {}
      }
    };
  }
  ctx.progressTimer = setInterval(() => {
    const m = state.mesh?.media;
    const ad = ctx?.host?.adapter;
    if (m && ad && !state.mesh?.curated && !m.live && !ctx.host.loading && !(ad.initialSeekPending > 3) && !(m.isMusic || m.mediaType === 'music')) {
      const rawPos = ad.getTime?.() || 0;
      const expPos = expectedPosition(m) || 0;
      const pos = rawPos > 3 ? rawPos : (expPos > 10 ? expPos : 0);
      const dur = ad.getDuration?.() || m.duration || 0;
      if (pos > 8 && (!ad.isPaused?.() || isTimeKeeper())) {
        saveWatchProgress(m, pos, dur);
      }
    }
  }, 15000);
  ctx.conn.start();
  window.vortexActions = actions;
  window.__wlIsLeader = isLeader;
  window.__kinoxVoice = ctx.voice;
  // Diagnostics hook used by automated two-browser sync tests (God's Eye).
  window.vortexDebug = () => {
    const m = state.mesh?.media;
    const ad = ctx?.host.adapter;
    return {
      roomId: state.mesh?.id, clientId: state.clientId, isLeader: isLeader(), connection: state.connection, transport: ctx?.conn.mode,
      key: mediaKey(m), status: m?.meshStateStatus, expected: expectedPosition(m), time: ad && !ctx.host.loading ? ad.getTime() : null,
      paused: ad ? ad.isPaused() : null, rate: ad ? ad.getRate() : null, syncMode: ctx?.sync.mode, participants: (state.mesh?.participants || []).length,
      chat: (state.mesh?.chat || []).map((c) => c.text), privacy: state.mesh?.privacy, playMode: state.mesh?.playMode, queue: (state.mesh?.queue || []).length,
      intro: ad?.subs?.intro || m?.intro || null,
      voicePeers: ctx?.voice ? Array.from(ctx.voice.peers.keys()) : [],
      camBubbles: document.querySelectorAll('.cam-bubble').length,
      audioEls: document.querySelectorAll('#vortex-audio-host audio').length,
    };
  };
}

function onPlayerEvent(ev, arg) {
  if (!ctx) return;
  if (ev === 'ready' || ev === 'loaded' || ev === 'play') {
    if (!isTimeKeeper()) {
      const m = state.mesh?.media;
      if (m && !state.mesh?.curated && !m.live) {
        const liveExp = expectedPosition(m);
        const curTime = ctx.host?.adapter?.getTime?.() || 0;
        const vEl = ctx.host?.adapter?.video;
        const nowP = performance.now();
        const snapThreshold = (ev === 'play' && ctx.sync?.didInitialSync) ? 4.2 : 2.4;
        if (liveExp >= 0.8 && Math.abs(curTime - liveExp) > snapThreshold && ctx.host?.adapter && (!vEl || (!vEl.seeking && vEl.readyState >= 1)) && (!ctx.sync || nowP >= (ctx.sync.seekUntil || 0))) {
          ctx.host.adapter.initialSeekPending = 0;
          ctx.host.adapter._clearInitSeekListeners?.();
          ctx.host.adapter.seek?.(liveExp);
          if (ctx.sync) {
            ctx.sync.lastSeekTarget = liveExp;
            ctx.sync.lastSeekWallAt = nowP;
            ctx.sync.seekUntil = nowP + 4500;
            ctx.sync.deferStartedAt = 0;
          }
        }
        if (ctx.sync && ev === 'loaded') {
          ctx.sync.deferStartedAt = 0;
          ctx.sync.kick(false);
        }
      }
    } else if (!ctx.host.loading) {
      const m = state.mesh?.media;
      const k = mediaKey(m);
      const ad = ctx.host.adapter;
      const vEl = ad?.video;
      if (m && k && ad && !ad.isPaused() && (!vEl || (vEl.readyState >= 2 && !vEl.seeking)) && ctx.anchoredKey !== k) {
        ctx.anchoredKey = k;
        const t = ad.getTime?.() ?? 0;
        actions.heartbeat(t, true);
      }
    }
  }
  if (ev === 'pause' && arg?.userFullscreenPause && isLeader() && !ctx.host.loading && !ctx.userPaused) {
    actions.pause();
  }
  if (ev === 'play' && arg?.native && isLeader() && !ctx.host.loading && ctx.userPaused) {
    actions.play();
  }
  if (ev === 'ended') {
    const endMedia = state.mesh?.media;
    if (endMedia && !state.mesh?.curated && !endMedia.live && !(endMedia.isMusic || endMedia.mediaType === 'music')) {
      const endDur = ctx.host?.adapter?.getDuration?.() || endMedia.duration || 0;
      saveWatchProgress(endMedia, endDur, endDur, { completed: true, forceCloud: true });
    }
    const curKey = mediaKey(state.mesh?.media);
    const playMode = state.mesh?.playMode || 'leader';
    if (ctx.lastEndedKey !== curKey && (isLeader() || isHostOnly() || ['cohost', 'vote', 'autoplay'].includes(playMode))) {
      ctx.lastEndedKey = curKey;
      actions.ended();
    }
  }
  if (ev === 'tracks-changed' || ev === 'dub-found') {
    const m = state.mesh?.media;
    const ad = ctx.host?.adapter;
    if (m) {
      const nextSrvs = (Array.isArray(arg?.servers) && arg.servers.length)
        ? arg.servers
        : (Array.isArray(ad?.media?.servers) && ad.media.servers.length ? ad.media.servers : null);
      if (nextSrvs) m.servers = [...nextSrvs];
      const nextAuds = (Array.isArray(arg?.audioTracks) && arg.audioTracks.length)
        ? arg.audioTracks
        : (Array.isArray(ad?.subs?.audioTracks) && ad.subs.audioTracks.length ? ad.subs.audioTracks : null);
      if (nextAuds) m.audioTracks = [...nextAuds];
      const nextSubs = (Array.isArray(arg?.subtitleTracks) && arg.subtitleTracks.length)
        ? arg.subtitleTracks
        : (Array.isArray(ad?.subs?.subtitleTracks) && ad.subs.subtitleTracks.length ? ad.subs.subtitleTracks : null);
      if (nextSubs) m.subtitleTracks = [...nextSubs];
    }
    ctx.layout?.update?.();
    return;
  }
  if (ev === 'select-similar-music' && arg) {
    actions.pickMedia(arg);
    return;
  }
  if (ev === 'stream-fallback' && arg?.url) {
    if (isTimeKeeper() && state.mesh?.media && !state.mesh.curated) {
      const prevCanon = canonicalStreamUrl(state.mesh.media.url);
      const nextCanon = canonicalStreamUrl(arg.url);
      if (nextCanon && nextCanon !== prevCanon) {
        state.mesh.media.url = arg.url;
        if (ctx.host) ctx.host.loadedUrl = arg.url;
        actions.heartbeat(ctx.host.adapter?.getTime?.(), true);
      }
    }
    return;
  }
  if (ev === 'duration-reset' && arg) {
    const nextDur = Number(arg.duration || 0);
    const resetPos = Math.max(0, Number(arg.resetTo || 0));
    if (state.mesh?.media && nextDur > 10) {
      state.mesh.media.duration = nextDur;
    }
    if (isTimeKeeper() && state.mesh?.media && !state.mesh.curated) {
      localState({
        meshStateStatus: ctx.userPaused ? 'PAUSED' : 'PLAYING',
        meshStatePosition: resetPos,
      });
      if (ctx.sync) {
        ctx.sync.lastLeaderBroadcast = performance.now();
        ctx.sync.didInitialSync = true;
      }
      ctx.conn?.send('heartbeat', {
        currentTime: resetPos,
        playing: !ctx.userPaused,
        atTime: clock.now(),
        anchor: true,
        privacy: state.mesh?.privacy || undefined,
        activeMedia: {
          url: state.mesh.media.url || '',
          provider: state.mesh.media.provider || 'hls',
          streamType: state.mesh.media.streamType || 'hls',
          duration: nextDur,
        },
      });
    }
    ctx.layout?.update?.();
    return;
  }
  if (ev === 'autoplay-blocked') ctx.layout.showUnmute(true);
  if (ev === 'unmuted') ctx.layout.showUnmute(false);
  ctx.layout.playerEvent(ev, arg);
}

export function leaveMeshView(explicitLeave = false) {
  const prevMesh = state.mesh;
  if (!ctx) {
    if (explicitLeave && prevMesh?.id && !prevMesh?.curated) {
      forgetRoom(prevMesh.id);
    } else if (prevMesh?.id && _pendingChatRooms.has(prevMesh.id)) {
      flushSavedChat(_pendingChatRooms.get(prevMesh.id));
    }
    if (prevMesh) set({ mesh: null, clientId: null });
    return;
  }
  try {
    const m = prevMesh?.media;
    const ad = ctx?.host?.adapter;
    if (m && ad && !prevMesh?.curated && !m.live && !ctx.host.loading && !(ad.initialSeekPending > 3) && !(m.isMusic || m.mediaType === 'music')) {
      const rawPos = ad.getTime?.() || 0;
      const expPos = expectedPosition(m) || 0;
      const pos = rawPos > 3 ? rawPos : (expPos > 10 ? expPos : 0);
      const dur = ad.getDuration?.() || m.duration || 0;
      if (pos > 8) saveWatchProgress(m, pos, dur, { forceCloud: true });
    }
  } catch (e) { /* ignore */ }
  if (typeof document !== 'undefined') {
    const meshRootEl = document.getElementById('mesh-root');
    for (const ovId of ['popup-root', 'toast-root']) {
      const ov = document.getElementById(ovId);
      if (ov && meshRootEl && meshRootEl.contains(ov) && document.body) {
        document.body.appendChild(ov);
      }
    }
    if (document.pictureInPictureElement) {
      try { document.exitPictureInPicture().catch(() => {}); } catch (_) {}
    }
  }
  const shouldClose = false;
  if (explicitLeave && prevMesh?.id && !prevMesh?.curated) {
    forgetRoom(prevMesh.id);
  } else if (prevMesh?.id && _pendingChatRooms.has(prevMesh.id)) {
    flushSavedChat(_pendingChatRooms.get(prevMesh.id));
  }
  if (typeof window !== 'undefined' && ctx._bgTickListener && window.__watchlivoBgTickListeners instanceof Set) {
    window.__watchlivoBgTickListeners.delete(ctx._bgTickListener);
  }
  if (ctx.initFallbackTimer) {
    clearTimeout(ctx.initFallbackTimer);
    ctx.initFallbackTimer = null;
  }
  clearInterval(ctx.progressTimer);
  try { ctx.conn?.close(Boolean(explicitLeave), shouldClose); } catch (e) { /* ignore */ }
  try { ctx.sync?.stop?.(); } catch (_) {}
  try { ctx.host?.destroy?.(); } catch (_) {}
  try { ctx.voice?.destroy?.(); } catch (_) {}
  try { closeSharedAudioContext(); } catch (_) {}
  try { ctx.layout?.destroy?.(); } catch (_) {}
  if (typeof window !== 'undefined') {
    if (window.__kinoxVoice) window.__kinoxVoice = null;
    if (window.vortexActions === actions) window.vortexActions = null;
    if (window.__wlIsLeader === isLeader) window.__wlIsLeader = null;
    window.vortexDebug = null;
  }
  ctx = null;
  set({ mesh: null, clientId: null, unseenChat: 0, chatVisible: true });
  setTimeout(() => pushPresenceHeartbeat({ state: 'online', roomId: '', roomName: '', mediaTitle: '' }).catch(() => {}), 40);
}
