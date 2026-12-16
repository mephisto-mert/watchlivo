// Realtime transport: WebSocket first (Rave mesh socket parity), HTTP polling fallback + P2P DataChannel/BroadcastChannel bridge.
import { clock } from './sync.js?v=20261216_v402';
import { api } from './api.js?v=20261216_v402';
import { state } from './store.js?v=20261216_v402';
import { isRoomMediaPlaying, normalizeRoomMediaState } from './store.js?v=20261216_v402';

const COUNTRY = ((navigator.language || '').split('-')[1] || '').toUpperCase().slice(0, 2);

export class MeshConnection {
  constructor({ roomId, profile, password = '', device = 'Web', onMessage, onStatus }) {
    profile = profile || state.self || { id: 'guest_user', name: 'Misafir İzleyici', color: '#27DCC8', isGuest: true };
    Object.assign(this, { roomId, profile, password, device, onMessage, onStatus });
    this.ws = null; this.mode = null; this.closed = false; this.retry = 0;
    this.everOpenedWs = false; this.wsUpgradeTimer = null; this.lobbyPending = false;
    this.pollTimer = null; this.pingTimer = null; this.clientId = null; this.lastRoomStamp = '';
    this.status = '';
    this.syncToken = '';
    this.clientToken = '';
    this.isCreator = false;
    this.needsMediaPush = false;
    try {
      this.syncToken = sessionStorage.getItem(`vortex_st_${roomId}`) || '';
      this.clientToken = sessionStorage.getItem(`vortex_ct_${roomId}`) || '';
      const creatorCid = sessionStorage.getItem(`vortex_creator_${roomId}`) || '';
      const sessionCid = creatorCid || sessionStorage.getItem('vortex_cid') || '';
      const guestSeedCid = (profile?.isGuest && /^guest_[a-z0-9_-]{6,28}$/i.test(String(profile.id || ''))) ? String(profile.id) : null;
      this.clientId = sessionCid || null;
      this.isCreator = Boolean(creatorCid && this.clientId === creatorCid);
      const nowMs = Date.now();
      const REJOIN_TTL_MS = 6 * 3600 * 1000;
      const rejoinKey = `vortex_rejoin_${roomId}`;
      const rejoinRaw = localStorage.getItem(rejoinKey);
      if (rejoinRaw) {
        try {
          const snap = JSON.parse(rejoinRaw);
          const ageMs = nowMs - Number(snap?.ts || 0);
          if (snap && Number.isFinite(ageMs) && ageMs >= 0 && ageMs < REJOIN_TTL_MS) {
            if (!this.clientId && snap.cid) {
              this.clientId = String(snap.cid);
              try { sessionStorage.setItem('vortex_cid', this.clientId); } catch (_) {}
            }
            if (!this.clientToken && snap.ct) {
              this.clientToken = String(snap.ct);
              try { sessionStorage.setItem(`vortex_ct_${roomId}`, this.clientToken); } catch (_) {}
            }
            if (!this.syncToken && snap.st) {
              this.syncToken = String(snap.st);
              try { sessionStorage.setItem(`vortex_st_${roomId}`, this.syncToken); } catch (_) {}
            }
            if (!this.password && snap.pwd) {
              this.password = String(snap.pwd);
              try { sessionStorage.setItem(`vortex_pwd_${roomId}`, this.password); } catch (_) {}
            }
            if (!this.isCreator && snap.creator && this.clientId && snap.cid === this.clientId) {
              this.isCreator = true;
              try { sessionStorage.setItem(`vortex_creator_${roomId}`, this.clientId); } catch (_) {}
            }
          } else {
            localStorage.removeItem(rejoinKey);
          }
        } catch (_) {
          localStorage.removeItem(rejoinKey);
        }
      }
      if (!this.clientId && guestSeedCid) {
        this.clientId = guestSeedCid;
      }
      if (!this.clientId) {
        this.clientId = 'h_' + Math.random().toString(36).slice(2, 10);
      }
      try { sessionStorage.setItem('vortex_cid', this.clientId); } catch (_) {}
      for (const k of Object.keys(localStorage)) {
        if (!k.startsWith('vortex_rejoin_') || k === rejoinKey) continue;
        try {
          const other = JSON.parse(localStorage.getItem(k) || 'null');
          if (!other || !Number.isFinite(Number(other.ts)) || (nowMs - Number(other.ts) >= REJOIN_TTL_MS)) {
            localStorage.removeItem(k);
          }
        } catch (_) {
          localStorage.removeItem(k);
        }
      }
    } catch (e) { /* ignore */ }
    this.seenEventIds = new Set();
    this.seenSignalIds = new Set();
    this.seenP2pIds = new Set();
    this._inFlightAborts = new Set();
    this.instanceId = 'inst_' + Math.random().toString(36).slice(2, 10);
    this.outQueue = [];
    this.flushing = false;
    this._inFlightCount = 0;
    this.lastRev = 0;
    this.p2pBroadcast = null;
    this.bc = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        this.bc = new BroadcastChannel(`vortex_mesh_${roomId}`);
        this.bc.onmessage = (ev) => {
          const d = ev.data;
          if (!d) return;
          if (d._cidProbe && d.cid === this.clientId && d.inst !== this.instanceId) {
            try { this.bc.postMessage({ _cidConflict: true, cid: this.clientId, targetInst: d.inst }); } catch (e) { /* ignore */ }
            return;
          }
          if (d._cidConflict && d.targetInst === this.instanceId && d.cid === this.clientId) {
            const newCid = 'h_' + Math.random().toString(36).slice(2, 10);
            this.clientId = newCid;
            this.clientToken = '';
            this.isCreator = false;
            try {
              sessionStorage.setItem('vortex_cid', newCid);
              sessionStorage.removeItem(`vortex_ct_${roomId}`);
              sessionStorage.removeItem(`vortex_creator_${roomId}`);
            } catch (e) { /* ignore */ }
            if (!this.closed) {
              if (this.mode === 'http') {
                this.httpSend({ type: 'init' }, true);
              } else if (this.mode === 'ws') {
                this.startWs();
              }
            }
            return;
          }
          this.onP2pPacket(d);
        };
        if (this.clientId) {
          this.bc.postMessage({ _cidProbe: true, cid: this.clientId, inst: this.instanceId });
        }
      }
    } catch (e) { /* ignore */ }
  }

  get inFlight() {
    return this._inFlightCount > 0;
  }

  _addBounded(set, val, max = 600) {
    if (!val) return;
    if (set.size >= max && !set.has(val)) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    set.add(val);
  }

  emitStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.onStatus?.(s);
  }

  _emitP2p(pkt) {
    if (!pkt || this.closed) return;
    const msg = { ...pkt, _id: pkt._id || ('p_' + Math.random().toString(36).slice(2, 10)), fromCid: this.clientId, syncToken: this.syncToken, rev: this.lastRev };
    this._addBounded(this.seenP2pIds, msg._id);
    try { this.bc?.postMessage(msg); } catch (e) { /* ignore */ }
    try { this.p2pBroadcast?.(msg); } catch (e) { /* ignore */ }
  }

  onP2pPacket(pkt) {
    if (!pkt || this.closed) return;
    if (pkt._cidProbe || pkt._cidConflict) return;
    if (!this.clientId || !pkt.fromCid || pkt.fromCid === this.clientId) return;
    if (pkt._id && this.seenP2pIds.has(pkt._id)) return;
    if (pkt._id) this._addBounded(this.seenP2pIds, pkt._id);
    if (pkt.event) {
      const ev = pkt.event;
      const P2P_EPHEMERAL_ALLOWLIST = new Set(['reaction', 'typing', 'cursor']);
      if (!ev || typeof ev.type !== 'string' || !P2P_EPHEMERAL_ALLOWLIST.has(ev.type)) return;
      if (ev.targetId && ev.targetId !== this.clientId) return;
      if (ev.id) {
        if (this.seenEventIds.has(ev.id)) return;
        this._addBounded(this.seenEventIds, ev.id);
      }
      const safeEv = { ...ev, viaP2p: true };
      if (pkt.fromCid) safeEv.cid = pkt.fromCid;
      this.onMessage?.(safeEv);
    }
  }

  _persistRejoinSnapshot() {
    if (!this.roomId) return;
    try {
      localStorage.setItem(`vortex_rejoin_${this.roomId}`, JSON.stringify({
        cid: this.clientId || '',
        ct: this.clientToken || '',
        st: this.syncToken || '',
        pwd: this.password || '',
        creator: Boolean(this.isCreator),
        ts: Date.now(),
      }));
    } catch (e) { /* ignore */ }
  }

  _rememberToken(token, cid) {
    if (token) {
      this.clientToken = token;
      try { sessionStorage.setItem(`vortex_ct_${this.roomId}`, token); } catch (e) { /* ignore */ }
    }
    if (cid) {
      this.clientId = cid;
      try { sessionStorage.setItem('vortex_cid', cid); } catch (e) { /* ignore */ }
    }
    if (token || cid) this._persistRejoinSnapshot();
  }

  start() {
    if (typeof window !== 'undefined') window.__vortexActiveConn = this;
    if (!this._visHandler) {
      this._visHandler = (ev) => {
        if (this.closed || document.hidden) return;
        this.retry = 0;
        this.httpFailCount = 0;
        if (this.mode === 'http') {
          const stale = !this.lastRoom || !this._lastPollOkAt || (Date.now() - this._lastPollOkAt > 12000);
          if (ev?.type === 'focus' && !stale) {
            if (!this.inFlight) this.httpSend({ type: 'poll' }, false);
          } else {
            this.httpSend({ type: 'init' }, true);
          }
        } else if (this.mode === 'ws' && (!this.ws || this.ws.readyState > 1)) {
          this.startWs();
        }
      };
      document.addEventListener('visibilitychange', this._visHandler);
      window.addEventListener('pageshow', this._visHandler);
      window.addEventListener('focus', this._visHandler);
    }
    if (!this._pageHideHandler && typeof window !== 'undefined') {
      this._pageHideHandler = (ev) => {
        if (this.closed) return;
        this._persistRejoinSnapshot();
        const isMobileOrIos = typeof navigator !== 'undefined' && (
          /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')
          || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
        );
        if (ev?.persisted || isMobileOrIos) return;
        if (!this.clientId) return;
        try {
          const leaveAuthTok = this.profile?.authToken || this.profile?.guestToken || state.self?.authToken || state.self?.guestToken || '';
          const leaveHeaders = { 'Content-Type': 'application/json', 'X-Watchlivo-Transport': 'http-poll' };
          if (leaveAuthTok) leaveHeaders.Authorization = `Bearer ${leaveAuthTok}`;
          fetch(`/api/rooms/${encodeURIComponent(this.roomId)}/sync`, {
            method: 'POST',
            keepalive: true,
            headers: leaveHeaders,
            body: JSON.stringify({
              type: 'leave',
              clientId: this.clientId,
              username: this.profile?.name || '',
              clientToken: this.clientToken || undefined,
              gracefulClose: true,
            }),
          }).catch(() => {});
        } catch (e) { /* ignore */ }
      };
      window.addEventListener('pagehide', this._pageHideHandler);
    }
    const preferHttp = /\.vercel\.app$/i.test(location.hostname) || localStorage.getItem('vortex_transport') === 'http';
    if (preferHttp) this.startHttp(); else this.startWs();
  }

  nudgeIfDisconnected() {
    if (this.closed) return;
    const now = Date.now();
    if (now - (this._lastBgNudgeAt || 0) < 3500) return;
    this._lastBgNudgeAt = now;
    if (this.mode === 'ws' && (!this.ws || this.ws.readyState > 1)) {
      this.startWs();
    } else if (this.mode === 'http' && !this.inFlight) {
      this.httpSend({ type: 'poll' }, false);
    }
  }

  startWs() {
    clearInterval(this.pingTimer);
    clearTimeout(this.wsRetryTimer);
    clearTimeout(this.wsUpgradeTimer);
    clearTimeout(this.pollTimer);
    clearInterval(this.pollTimer);
    if (this._inFlightAborts?.size) {
      for (const ctl of this._inFlightAborts) {
        try { ctl.abort(); } catch (_) {}
      }
      this._inFlightAborts.clear();
    }
    if (this.ws) {
      const prevWs = this.ws;
      this.ws = null;
      prevWs.onopen = null;
      prevWs.onmessage = null;
      prevWs.onerror = null;
      prevWs.onclose = null;
      if (prevWs.readyState <= 1) {
        try { prevWs.close(); } catch (_) {}
      }
    }
    this.mode = 'ws';
    this.emitStatus('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = new URLSearchParams({
      username: this.profile.name,
      uid: this.profile.uid || this.profile.id || '',
      handle: this.profile.handle || '',
      avatarUrl: this.profile.avatarUrl || this.profile.avatar || '',
      bio: this.profile.bio || '',
      statusText: this.profile.statusText || '',
      statusEmoji: this.profile.statusEmoji || '🍿',
      medal: this.profile.medal || '',
      watchMinutes: String(this.profile.watchMinutes || 0),
      hideWatching: this.profile.hideWatching ? '1' : '0',
      hideFriends: this.profile.hideFriends ? '1' : '0',
      hideLocation: this.profile.hideLocation ? '1' : '0',
      color: this.profile.color,
      device: this.device,
      pwd: this.password,
      country: COUNTRY,
    });
    const wsAuthTok = this.profile.authToken || this.profile.guestToken || state.self?.authToken || state.self?.guestToken || '';
    if (wsAuthTok) q.set('authToken', wsAuthTok);
    if (this.clientId) q.set('clientId', this.clientId);
    if (this.clientToken) q.set('clientToken', this.clientToken);
    if (this.syncToken) q.set('syncToken', this.syncToken);
    if (this.isCreator) q.set('isCreator', '1');
    let opened = false;
    let ws;
    try {
      ws = new WebSocket(`${proto}://${location.host}/ws/${encodeURIComponent(this.roomId)}?${q}`);
    } catch (e) {
      this.startHttp();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      opened = true;
      this.everOpenedWs = true;
      this.retry = 0;
      this.emitStatus('online');
      this.ping();
      setTimeout(() => !this.closed && this.ws === ws && this.ws.readyState === 1 && this.ping(), 700);
      setTimeout(() => !this.closed && this.ws === ws && this.ws.readyState === 1 && this.ping(), 2000);
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.ping(), 18000);
      while (this.outQueue.length && this.ws?.readyState === 1) {
        try { this.ws.send(JSON.stringify(this.outQueue.shift())); } catch (e) { break; }
      }
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      let data; try { data = JSON.parse(ev.data); } catch (e) { return; }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      if (data.type === 'pong' && data.t0Epoch) clock.sample(Number(data.t0Epoch), Number(data.serverTime));
      if (data.type === 'init') {
        this.lastRev = Math.max(this.lastRev, Number(data.room?.rev || 0));
        const initSrvNow = Number(data.serverTime || data.room?.serverNow || data.room?.media?.serverNow || 0);
        if (initSrvNow > 0) clock.seedServerNow(initSrvNow);
        if (data.room?.syncToken) {
          this.syncToken = data.room.syncToken;
          try { sessionStorage.setItem(`vortex_st_${this.roomId}`, this.syncToken); } catch (e) { /* ignore */ }
        }
        this._rememberToken(data.clientToken, data.clientId);
        this._persistRejoinSnapshot();
        this._markRoomEventsSeen(data.room);
      } else if (data.type === 'room_state') {
        this.lastRev = Math.max(this.lastRev, Number(data.room?.rev || 0));
      }
      if (data.type === 'password_required') this.close();
      if (data.id) {
        const seenSet = ['webrtc_offer', 'webrtc_answer', 'webrtc_ice'].includes(data.type) ? this.seenSignalIds : this.seenEventIds;
        if (seenSet.has(data.id)) return;
        this._addBounded(seenSet, data.id);
      }
      this.onMessage?.(data);
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      clearInterval(this.pingTimer);
      clearTimeout(this.wsRetryTimer);
      if (this.closed) return;
      if (ev?.code === 4008 || ev?.reason === 'kicked') {
        this.close(false);
        this.onMessage?.({ type: 'kicked', roomId: this.roomId });
        return;
      }
      if (ev?.code === 4010 || ev?.reason === 'room_closed') {
        this.close(false);
        this.onMessage?.({ type: 'room_closed', roomId: this.roomId, roomClosed: true });
        return;
      }
      if (!opened && !this.everOpenedWs) { this.startHttp(); return; }
      this.retry += 1;
      if (this.retry > 3) {
        this.startHttp();
        return;
      }
      const retryDelays = [600, 1500, 3000];
      const delayMs = retryDelays[this.retry - 1] || 3000;
      this.emitStatus('connecting');
      this.wsRetryTimer = setTimeout(() => !this.closed && this.startWs(), delayMs);
    };
    ws.onerror = () => {
      if (this.ws !== ws) return;
      /* onclose handles retry/fallback */
    };
  }

  ping() { this.sendRaw({ type: 'ping', t0: performance.now(), t0Epoch: Date.now() / 1000 }); }

  startHttp() {
    clearInterval(this.pingTimer);
    clearTimeout(this.wsRetryTimer);
    clearTimeout(this.wsUpgradeTimer);
    if (this.ws) {
      const prevWs = this.ws;
      this.ws = null;
      prevWs.onopen = null;
      prevWs.onmessage = null;
      prevWs.onerror = null;
      prevWs.onclose = null;
      if (prevWs.readyState <= 1) {
        try { prevWs.close(); } catch (_) {}
      }
    }
    this.mode = 'http';
    this.emitStatus('connecting');
    if (this.everOpenedWs && !this.closed && !this.lobbyPending) {
      this.wsUpgradeTimer = setTimeout(() => {
        if (this.closed || this.mode !== 'http' || this.lobbyPending) return;
        this.retry = 0;
        this.startWs();
      }, 45000);
    }
    if (!this.clientId) {
      let savedCid = '';
      try { savedCid = sessionStorage.getItem('vortex_cid') || ''; } catch (e) { /* ignore */ }
      this.clientId = savedCid || ('h_' + Math.random().toString(36).slice(2, 10));
      try { sessionStorage.setItem('vortex_cid', this.clientId); } catch (e) { /* ignore */ }
    }
    this._inFlightCount = 0;
    this.actionSeq = 0;
    this.participantCount = 1;
    this.httpSend({ type: 'init' }, true);
    clearTimeout(this.pollTimer);
    clearInterval(this.pollTimer);
    const scheduleNextPoll = () => {
      if (this.closed || this.mode !== 'http') return;
      const pCnt = Math.max(this.participantCount || 1, this.lastRoom?.largeRoomMode ? 25 : 1);
      const inFastBurst = Boolean(this._fastPollUntil && Date.now() < this._fastPollUntil);
      const inActiveCall = Boolean(state.voice?.inCall && pCnt >= 2 && pCnt < 25);
      const rawBaseMs = inFastBurst ? 380 : (inActiveCall ? 750 : (pCnt > 400 ? 2900 : pCnt > 100 ? 2200 : pCnt >= 25 ? 1850 : 1700));
      const baseMs = (typeof document !== 'undefined' && document.hidden) ? Math.round(rawBaseMs * 1.6) : rawBaseMs;
      const backoffMs = Math.min(4000, (this.httpFailCount || 0) * 650);
      const jitterMs = inFastBurst ? Math.floor(Math.random() * 60) : (pCnt >= 25 ? Math.floor(Math.random() * 550) : Math.floor(Math.random() * 140));
      const pollDelay = this.lobbyPending ? 4000 : (baseMs + backoffMs + jitterMs);
      this.pollTimer = setTimeout(async () => {
        if (this.closed) return;
        if (this.outQueue.length && !this.flushing) {
          await this._flushOutQueue();
        } else if (!this.inFlight && !this.outQueue.length) {
          await this.httpSend({ type: 'poll' });
        }
        scheduleNextPoll();
      }, pollDelay);
    };
    scheduleNextPoll();
  }

  _markRoomEventsSeen(room) {
    if (!room) return;
    for (const ev of room.events || []) if (ev.id) this._addBounded(this.seenEventIds, ev.id);
    for (const sg of room.signals || []) if (sg.id) this._addBounded(this.seenSignalIds, sg.id);
  }

  _dispatchHttpEvents(room, isInit) {
    if (!room) return;
    const selfAllowedTypes = new Set(['chat', 'break_request', 'media_changed', 'poll_updated', 'msg_reacted', 'msg_deleted', 'profile_updated', 'chat_cleared', 'skip_votes', 'hand_raised', 'queue_updated', 'vote_updated']);
    for (const ev of room.events || []) {
      if (!ev.id || this.seenEventIds.has(ev.id)) continue;
      this._addBounded(this.seenEventIds, ev.id);
      if (!isInit && (ev.cid !== this.clientId || selfAllowedTypes.has(ev.type))) {
        this.onMessage?.(ev);
      }
    }
    for (const sg of room.signals || []) {
      if (!sg.id || this.seenSignalIds.has(sg.id)) continue;
      this._addBounded(this.seenSignalIds, sg.id);
      if (sg.targetId === this.clientId && sg.fromId !== this.clientId) {
        this._fastPollUntil = Date.now() + 12000;
        this.onMessage?.(sg);
      }
    }
  }

  async _flushOutQueue() {
    if (this.flushing || this.closed || !this.outQueue.length) return;
    this.flushing = true;
    try {
      while (this.outQueue.length && !this.closed) {
        const items = this.outQueue.splice(0, 20);
        const payload = items.length === 1 ? items[0] : { type: 'batch', items };
        const ok = await this.httpSend(payload, false);
        if (!ok && !this.closed) {
          const retryTypes = [
            'chat', 'clear_chat', 'delete_msg', 'msg_react', 'poll_create', 'poll_vote', 'profile_update',
            'change_media', 'play', 'pause', 'seek', 'rate', 'resolve_media', 'host_action',
            'voice_state', 'webrtc_offer', 'webrtc_answer', 'webrtc_ice',
            'queue_add', 'queue_add_batch', 'queue_vote', 'vote_video', 'queue_play', 'queue_play_index', 'queue_remove',
            'break_request', 'hand_raise', 'vote_skip',
          ];
          const retryable = items.filter((it) => it && retryTypes.includes(it.type) && (it._retries = (it._retries || 0) + 1) <= 3);
          if (retryable.length) {
            const hasNewerPlayPauseSeek = this.outQueue.some((q) => q && ['play', 'pause', 'seek', 'change_media'].includes(q.type));
            const dedupedRetry = [];
            let seenPlayPause = false;
            let seenSeek = false;
            for (let i = retryable.length - 1; i >= 0; i -= 1) {
              const it = retryable[i];
              if (['play', 'pause'].includes(it.type)) {
                if (hasNewerPlayPauseSeek || seenPlayPause) continue;
                seenPlayPause = true;
              } else if (it.type === 'seek') {
                if (hasNewerPlayPauseSeek || seenSeek) continue;
                seenSeek = true;
              }
              dedupedRetry.unshift(it);
            }
            if (dedupedRetry.length) {
              this.outQueue.unshift(...dedupedRetry);
              await new Promise((r) => setTimeout(r, 800));
            }
          }
        }
        if (this.outQueue.length) await new Promise((r) => setTimeout(r, 15));
      }
    } finally {
      this.flushing = false;
    }
  }

  async httpSend(payload, isInit = false) {
    const isPoll = payload.type === 'poll';
    if (isPoll && (this.inFlight || this.flushing)) return true;
    const reqSeq = this.actionSeq || 0;
    this._inFlightCount += 1;
    const t0 = Date.now() / 1000;
    try {
      const curMedia = this.lastRoom?.media;
      const curMediaUrl = String(curMedia?.url || curMedia?.videoId || '');
      const chatArr = Array.isArray(this.lastRoom?.chat) ? this.lastRoom.chat : [];
      const lastChatId = chatArr.length ? String(chatArr[chatArr.length - 1]?.id || '') : '';
      const partArr = Array.isArray(this.lastRoom?.participants) ? this.lastRoom.participants : [];
      const reqBody = {
        ...payload,
        clientId: this.clientId,
        clientToken: this.clientToken,
        uid: this.profile.uid || this.profile.id || '',
        username: this.profile.name,
        handle: this.profile.handle || '',
        avatarUrl: this.profile.avatarUrl || this.profile.avatar || '',
        bio: this.profile.bio || '',
        statusText: this.profile.statusText || '',
        statusEmoji: this.profile.statusEmoji || '🍿',
        hideWatching: Boolean(this.profile.hideWatching),
        hideFriends: Boolean(this.profile.hideFriends),
        hideLocation: Boolean(this.profile.hideLocation),
        medal: this.profile.medal || '',
        watchMinutes: this.profile.watchMinutes || 0,
        color: this.profile.color,
        device: this.device,
        pwd: this.password,
        country: COUNTRY,
        isCreator: Boolean(this.isCreator),
        mediaUrl: curMediaUrl,
        chatCount: chatArr.length,
        lastChatId,
        participantCount: partArr.length || this.participantCount || 0,
      };
      const initialCreatorSeed = Boolean(isInit && this.isCreator && this.lastRev === 0);
      if ((initialCreatorSeed || this.needsMediaPush || (this.lastMediaPushAt && Date.now() - this.lastMediaPushAt < 10000)) && curMedia && (curMedia.url || curMedia.videoId)) {
        reqBody.activeMedia = curMedia;
        this.needsMediaPush = false;
      }
      if (isPoll && this.lastRev > 0) {
        reqBody.sinceRev = this.lastRev;
      }
      if (this.syncToken) {
        reqBody.syncToken = this.syncToken;
      }
      const reqAbort = new AbortController();
      this._inFlightAborts.add(reqAbort);
      let res;
      try {
        res = await api(`/api/rooms/${encodeURIComponent(this.roomId)}/sync`, {
          method: 'POST', timeout: 12000,
          headers: { 'X-Watchlivo-Transport': 'http-poll' },
          body: reqBody,
          signal: reqAbort.signal,
        });
      } finally {
        this._inFlightAborts.delete(reqAbort);
      }
      if (this.closed || this.mode === 'ws') return false;
      this.httpFailCount = 0;
      this._lastPollOkAt = Date.now();
      if (res?.roomClosed) {
        this.close(false);
        this.onMessage?.({ type: 'room_closed', roomId: this.roomId, roomClosed: true, error: res.error || '' });
        return false;
      }
      if (res.clientToken || (res.clientId && res.clientId !== this.clientId)) {
        const cidChanged = Boolean(res.clientId && res.clientId !== this.clientId);
        this._rememberToken(res.clientToken, res.clientId);
        if (cidChanged) {
          this.onMessage?.({ type: 'client_id_sync', clientId: this.clientId });
        }
        if (!isPoll) {
          try { sessionStorage.setItem('vortex_cid', this.clientId); } catch (e) { /* ignore */ }
        }
      }
      const srvClockNow = Number(res.serverTime || res.room?.serverNow || res.media?.serverNow || 0);
      if (srvClockNow > 0) clock.sample(t0, srvClockNow);
      this.emitStatus('online');
      if (Array.isArray(res.errors) && res.errors.length) {
        for (const err of res.errors) {
          if (!err) continue;
          if (typeof err === 'object') {
            this.onMessage?.({
              type: 'error',
              error: err.error || 'error',
              message: err.message || err.error || 'İşlem başarısız',
              ...(err.clientMsgId ? { clientMsgId: String(err.clientMsgId) } : {}),
            });
          } else {
            this.onMessage?.({ type: 'error', message: String(err) });
          }
        }
      }
      if (isPoll && (reqSeq !== this.actionSeq || this.outQueue.length > 0)) {
        this._dispatchHttpEvents(res.unchanged ? res : res.room, false);
        return true;
      }
      if (res.unchanged && this.lastRoom) {
        this.lastRoom = { ...this.lastRoom, media: { ...(this.lastRoom.media || {}) } };
        if (res.syncToken) {
          this.syncToken = res.syncToken;
          try { sessionStorage.setItem(`vortex_st_${this.roomId}`, this.syncToken); } catch (e) { /* ignore */ }
          this._persistRejoinSnapshot();
        }
        this._dispatchHttpEvents(res, false);
        const newCnt = Number(res.participantCount || (Array.isArray(res.participants) ? res.participants.length : 0) || this.participantCount || 1);
        this.participantCount = newCnt;
        let stateMutated = false;
        if (Array.isArray(res.participants)) {
          const partKey = (p) => `${p.id}:${p.uid || ''}:${p.name || ''}:${p.handle || ''}:${p.color || ''}:${p.avatarUrl || ''}:${p.isHost}:${p.isCoHost}:${p.isCreator}:${p.isStageSpeaker}:${p.muted}:${p.speaking}:${p.cam}:${p.screen}:${p.inCall}:${p.deafened}:${p.handRaised}:${p.statusText || ''}`;
          const prevPIds = (this.lastRoom.participants || []).map(partKey).sort().join('|');
          const nextPIds = res.participants.map(partKey).sort().join('|');
          if (prevPIds !== nextPIds) {
            this.lastRoom.participants = res.participants;
            stateMutated = true;
          }
        }
        if (Array.isArray(res.chat) && res.chat.length) {
          const existingIds = new Set((this.lastRoom.chat || []).map((m) => m.id));
          for (const m of res.chat) {
            if (m && m.id && !existingIds.has(m.id)) {
              existingIds.add(m.id);
              this.lastRoom.chat = [...(this.lastRoom.chat || []), m].slice(-80);
              this.onMessage?.({ type: 'chat', message: m });
              stateMutated = true;
            }
          }
        }
        if (res.media && !(isPoll && (reqSeq !== this.actionSeq || (this.lastMediaPushAt && Date.now() - this.lastMediaPushAt < 5000)))) {
          const prevMedia = this.lastRoom.media || {};
          const prevUrl = String(prevMedia.url || prevMedia.videoId || '');
          const srvUrl = String(res.media.url || res.media.videoId || '');
          const srvUnresolved = srvUrl.startsWith('/api/rave/resolve-catalog');
          const prevResolved = prevUrl && !prevUrl.startsWith('/api/rave/resolve-catalog');
          if (prevUrl && (!srvUrl || (prevResolved && srvUnresolved))) {
            this.needsMediaPush = true;
            this.lastRev = 0;
            return true;
          }
          const sameIdentity = Boolean(
            (res.media.tmdbId && prevMedia.tmdbId && String(res.media.tmdbId) === String(prevMedia.tmdbId) && Number(res.media.season || 1) === Number(prevMedia.season || 1) && Number(res.media.episode || 1) === Number(prevMedia.episode || 1)) ||
            (res.media.title && prevMedia.title && String(res.media.title) === String(prevMedia.title))
          );
          if (srvUrl && srvUrl !== prevUrl && !sameIdentity) {
            this.lastRev = 0;
            this.syncToken = '';
            setTimeout(() => !this.closed && this.httpSend({ type: 'poll' }, false), 60);
            return true;
          }
          const urlChanged = Boolean(srvUrl && srvUrl !== prevUrl);
          const statusChanged = Boolean(res.media.meshStateStatus && res.media.meshStateStatus !== prevMedia.meshStateStatus);
          const nowSec = clock.now();
          const normNext = normalizeRoomMediaState(prevMedia, res.media);
          const prevPlaying = isRoomMediaPlaying(prevMedia);
          const nextPlaying = isRoomMediaPlaying(normNext);
          const rawPrevT0 = Number(prevMedia.meshStateTime ?? prevMedia.updatedAt ?? nowSec);
          const prevT0 = rawPrevT0 > 1e11 ? rawPrevT0 / 1000 : rawPrevT0;
          const rawNextT0 = Number(res.media.meshStateTime ?? res.media.updatedAt ?? nowSec);
          const nextT0 = rawNextT0 > 1e11 ? rawNextT0 / 1000 : rawNextT0;
          const prevExp = Number(prevMedia.meshStatePosition ?? prevMedia.currentTime ?? 0) + (prevPlaying ? Math.max(0, nowSec - prevT0) * Number(prevMedia.meshStatePlaybackSpeed ?? prevMedia.rate ?? 1) : 0);
          const nextExp = Number(res.media.meshStatePosition ?? res.media.currentTime ?? 0) + (nextPlaying ? Math.max(0, nowSec - nextT0) * Number(res.media.meshStatePlaybackSpeed ?? res.media.rate ?? 1) : 0);
          const posDiff = Math.abs(nextExp - prevExp);
          const isPaused = !nextPlaying;
          const significantJump = isPaused ? (posDiff > 0.35) : (posDiff > 2.2);
          const speedChanged = Boolean(res.media.meshStatePlaybackSpeed && Math.abs(Number(res.media.meshStatePlaybackSpeed) - Number(prevMedia.meshStatePlaybackSpeed || prevMedia.rate || 1)) > 0.01);
          this.lastRoom.media = normalizeRoomMediaState(this.lastRoom.media, res.media);
          if (statusChanged || significantJump || speedChanged || urlChanged) {
            this.onMessage?.({ type: 'sync', action: 'poll_sync', media: this.lastRoom.media });
          } else if (state.mesh?.media) {
            const isSelfHost = Boolean((res.host_id || this.lastRoom.host_id) && this.clientId && (res.host_id || this.lastRoom.host_id) === this.clientId);
            if (!isSelfHost || Number(res.media.meshStateTime || 0) >= Number(state.mesh.media.meshStateTime || 0) - 0.2) {
              state.mesh.media.meshStatePosition = this.lastRoom.media.meshStatePosition;
              state.mesh.media.meshStateTime = this.lastRoom.media.meshStateTime;
              state.mesh.media.currentTime = this.lastRoom.media.currentTime;
              state.mesh.media.liveTime = this.lastRoom.media.liveTime;
              state.mesh.media.serverNow = this.lastRoom.media.serverNow;
              state.mesh.media.updatedAt = this.lastRoom.media.updatedAt;
            }
          }
        }
        if (Array.isArray(res.polls)) {
          const prevPollsJson = JSON.stringify(this.lastRoom.polls || []);
          const nextPollsJson = JSON.stringify(res.polls);
          if (prevPollsJson !== nextPollsJson) {
            this.lastRoom.polls = res.polls;
            stateMutated = true;
          }
        }
        if (Array.isArray(res.queue) && JSON.stringify(res.queue) !== JSON.stringify(this.lastRoom.queue || [])) {
          this.lastRoom.queue = res.queue;
          stateMutated = true;
        }
        const lockedChanged = typeof res.locked === 'boolean' && res.locked !== Boolean(this.lastRoom.locked);
        const clearedChanged = Number(res.chatClearedAt || 0) > Number(this.lastRoom.chatClearedAt || 0);
        if (stateMutated || lockedChanged || clearedChanged || this.lastRoom.participantCount !== newCnt || (res.host_id && res.host_id !== this.lastRoom.host_id) || (res.privacy && res.privacy !== this.lastRoom.privacy) || (res.playMode && res.playMode !== this.lastRoom.playMode) || (res.voipMode && res.voipMode !== this.lastRoom.voipMode)) {
          this.lastRoom.participantCount = newCnt;
          this.lastRoom.count = newCnt;
          if (res.privacy) this.lastRoom.privacy = res.privacy;
          if (res.playMode) this.lastRoom.playMode = res.playMode;
          if (res.voipMode) this.lastRoom.voipMode = res.voipMode;
          if (typeof res.locked === 'boolean') this.lastRoom.locked = res.locked;
          if (clearedChanged) {
            const cSec = Number(res.chatClearedAt) > 1e11 ? Number(res.chatClearedAt) / 1000 : Number(res.chatClearedAt);
            this.lastRoom.chatClearedAt = Number(res.chatClearedAt);
            this.lastRoom.chat = (this.lastRoom.chat || []).filter((m) => {
              const ms = Number(m?.ts || 0);
              return (ms > 1e11 ? ms / 1000 : ms) > cSec;
            });
          }
          if (Array.isArray(res.stage_speakers)) this.lastRoom.stage_speakers = res.stage_speakers;
          if (Array.isArray(res.skip_votes)) this.lastRoom.skip_votes = res.skip_votes;
          if (res.name) this.lastRoom.name = res.name;
          if (res.host_id) this.lastRoom.host_id = res.host_id;
          this.onMessage?.({ type: 'room_state', room: this.lastRoom, viaHttp: true });
        }
        return true;
      }
      if (res.room) {
        this.lobbyPending = false;
        // Guard preempted background polls BEFORE overwriting this.lastRoom!
        if (isPoll && reqSeq !== this.actionSeq) return true;
        const prevRoomMedia = this.lastRoom?.media || state.mesh?.media || null;
        if ((isInit || payload.type === 'init') && reqSeq !== this.actionSeq && this.lastRoom?.media && (this.lastRoom.media.url || this.lastRoom.media.videoId)) {
          res.room = { ...res.room, media: this.lastRoom.media };
        }
        this.lastRoom = res.room;
        this.participantCount = Number(res.room.participantCount || res.room.count || (res.room.participants || []).length || 1);
        this._dispatchHttpEvents(res.room, isInit);
        this.lastRev = Math.max(this.lastRev, Number(res.room.rev || 0));
        if (res.room.syncToken && res.room.syncToken !== this.syncToken) {
          this.syncToken = res.room.syncToken;
          try { sessionStorage.setItem(`vortex_st_${this.roomId}`, this.syncToken); } catch (e) { /* ignore */ }
          this._persistRejoinSnapshot();
        }
        const chatArrRoom = Array.isArray(res.room.chat) ? res.room.chat : [];
        const srvLastChat = chatArrRoom.length ? chatArrRoom[chatArrRoom.length - 1] : null;
        const srvLastChatId = srvLastChat ? String(srvLastChat.id || '') : '';
        const srvLastChatTs = srvLastChat ? Number(srvLastChat.ts || 0) : 0;
        let reactSig = 0;
        for (let i = 0; i < chatArrRoom.length; i += 1) {
          const r = chatArrRoom[i]?.reactions;
          if (!r || typeof r !== 'object') continue;
          for (const em of Object.keys(r)) {
            const cnt = Array.isArray(r[em]) ? r[em].length : 0;
            if (cnt > 0) {
              const c0 = em.codePointAt(0) || 0;
              reactSig = ((reactSig * 31) + ((i + 1) * 7) + (c0 & 0xff) + (cnt * 13)) >>> 0;
            }
          }
        }
        const pollSig = (res.room.polls || []).map((pl) => `${pl?.id || ''}:${(pl?.options || []).map((o) => (Array.isArray(o?.votes) ? o.votes.length : 0)).join(',')}`).join(';');
        const pVoiceSig = (res.room.participants || []).map((p) => `${p.id}:${p.name || ''}:${p.avatarUrl || ''}:${p.muted}:${p.cam}:${p.screen}:${p.inCall}:${p.speaking}:${p.handRaised}:${p.isStageSpeaker}`).sort().join(',');
        const mSpeed = Number(res.room.media?.meshStatePlaybackSpeed ?? res.room.media?.rate ?? 1).toFixed(2);
        const coHostsSig = (res.room.co_hosts || []).join(',');
        const stageSig = (res.room.stage_speakers || []).join(',');
        const stamp = `${Number(res.room.rev || 0)}|${res.room.privacy}|${res.room.playMode}|${res.room.voipMode}|${Boolean(res.room.locked)}|${Boolean(res.room.lobbyMode)}|${Boolean(res.room.blockLinks)}|${(res.room.pendingKnocks || []).length}|${coHostsSig}|${stageSig}|${Number(res.room.chatClearedAt || 0)}|${String(res.room.pinnedMessage || '')}|${res.room.name}|${res.room.participantCount || (res.room.participants || []).length}|${res.room.media?.meshStateStatus}|${mSpeed}|${res.room.media?.url}|${res.room.media?.videoId || ''}|${res.room.media?.title || ''}|${chatArrRoom.length}|${srvLastChatId}|${srvLastChatTs}|${reactSig}|${pollSig}|${res.room.host_id}|${(res.room.polls || []).length}|${(res.room.queue || []).length}|${(res.room.skip_votes || []).length}|${pVoiceSig}`;
        if (isInit) {
          this.onMessage?.({ type: 'init', clientId: this.clientId, room: res.room });
          this.lastRoomStamp = stamp;
        } else if (stamp !== this.lastRoomStamp) {
          this.lastRoomStamp = stamp;
          this.onMessage?.({ type: 'room_state', room: res.room, viaHttp: isPoll });
        } else if (isPoll && res.room.media && prevRoomMedia) {
          const nowSec = clock.now();
          const normNext = normalizeRoomMediaState(prevRoomMedia, res.room.media);
          const prevPlaying = isRoomMediaPlaying(prevRoomMedia);
          const nextPlaying = isRoomMediaPlaying(normNext);
          const rawPrevT0 = Number(prevRoomMedia.meshStateTime ?? prevRoomMedia.updatedAt ?? nowSec);
          const prevT0 = rawPrevT0 > 1e11 ? rawPrevT0 / 1000 : rawPrevT0;
          const rawNextT0 = Number(normNext.meshStateTime ?? normNext.updatedAt ?? nowSec);
          const nextT0 = rawNextT0 > 1e11 ? rawNextT0 / 1000 : rawNextT0;
          const prevExp = Number(prevRoomMedia.meshStatePosition ?? prevRoomMedia.currentTime ?? 0) + (prevPlaying ? Math.max(0, nowSec - prevT0) * Number(prevRoomMedia.meshStatePlaybackSpeed ?? prevRoomMedia.rate ?? 1) : 0);
          const nextExp = Number(normNext.meshStatePosition ?? normNext.currentTime ?? 0) + (nextPlaying ? Math.max(0, nowSec - nextT0) * Number(normNext.meshStatePlaybackSpeed ?? normNext.rate ?? 1) : 0);
          const posDiff = Math.abs(nextExp - prevExp);
          const isSelfHost = Boolean(res.room.isHost || (res.room.host_id && this.clientId && res.room.host_id === this.clientId));
          if ((nextPlaying !== prevPlaying) || (nextPlaying ? posDiff > 2.5 : posDiff > 0.4)) {
            this.onMessage?.({ type: 'sync', action: 'poll_sync', media: normNext });
          } else if (state.mesh?.media && !isSelfHost) {
            state.mesh.media.meshStatePosition = normNext.meshStatePosition;
            state.mesh.media.meshStateTime = normNext.meshStateTime;
            state.mesh.media.currentTime = normNext.currentTime;
            state.mesh.media.liveTime = normNext.liveTime;
            state.mesh.media.serverNow = normNext.serverNow;
            state.mesh.media.updatedAt = normNext.updatedAt;
          }
        }
        this.lastRoomStamp = stamp;
      }
      return true;
    } catch (e) {
      if (this.closed || this.mode === 'ws' || e?.name === 'AbortError') return false;
      if (e.data?.error === 'kicked' || (e.status === 403 && e.data?.error === 'kicked')) {
        this.close(false);
        this.onMessage?.({ type: 'kicked', roomId: this.roomId });
      } else if (e.status === 410 || e.status === 404) {
        this.close(false);
        this.onMessage?.({
          type: 'room_closed',
          roomId: this.roomId,
          status: e.status,
          roomClosed: Boolean(e.data?.roomClosed || e.status === 410),
          error: e.data?.error || '',
        });
      } else if (e.status === 403) {
        const errCode = e.data?.error || '';
        if (!errCode || errCode === 'password_required') {
          this.emitStatus('denied');
          this.close(false);
          this.onMessage?.({ type: 'password_required', roomId: this.roomId });
        } else if (errCode === 'room_locked' || errCode === 'friends_only' || errCode === 'lobby_rejected') {
          this.onMessage?.({ type: 'error', error: errCode, message: String(e.data.message || errCode) });
          this.close(false);
        } else if (errCode === 'lobby_pending') {
          if (e.data?.clientId && e.data.clientId !== this.clientId) {
            this._rememberToken('', String(e.data.clientId));
          }
          if (!this.lobbyPending) {
            this.lobbyPending = true;
            clearTimeout(this.wsUpgradeTimer);
            this.onMessage?.({ type: 'error', error: 'lobby_pending', message: String(e.data.message || errCode) });
          }
          return true;
        } else {
          this.onMessage?.({
            type: 'error',
            clientMsgId: e?.data?.clientMsgId || '',
            message: String(e.data?.message || errCode),
          });
          return true;
        }
      } else if (e.status === 429) {
        this.onMessage?.({
          type: 'error',
          error: 'rate_limited',
          clientMsgId: payload?.clientMsgId || '',
          message: String(e.data?.message || 'Çok hızlı işlem yapıyorsunuz, lütfen bekleyin.'),
        });
        return true;
      } else {
        this.httpFailCount = (this.httpFailCount || 0) + 1;
        if (!this.lastRoom || this.httpFailCount >= 5) {
          this.emitStatus('connecting');
        }
      }
      return false;
    } finally {
      this._inFlightCount = Math.max(0, this._inFlightCount - 1);
    }
  }

  sendRaw(obj) {
    if (!obj || obj.type === 'ping') {
      if (this.mode === 'ws' && this.ws?.readyState === 1) this.ws.send(JSON.stringify(obj));
      return;
    }
    if (['reaction', 'soundfx', 'typing', 'break_request'].includes(obj.type)) {
      const actId = obj.actionId || ('ev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6));
      obj.actionId = actId;
      this._addBounded(this.seenEventIds, actId);
      this._emitP2p({ event: { ...obj, id: actId, user: this.profile.name, cid: this.clientId } });
    } else if (['webrtc_offer', 'webrtc_answer', 'webrtc_ice'].includes(obj.type)) {
      this._fastPollUntil = Date.now() + 12000;
      const sigId = obj.signalId || ('sg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6));
      obj.signalId = sigId;
      this._addBounded(this.seenSignalIds, sigId);
      this._emitP2p({ event: { ...obj, id: sigId, fromId: this.clientId } });
    } else if (obj.type === 'voice_state') {
      this._fastPollUntil = Date.now() + 10000;
    } else if (['change_media', 'resolve_media'].includes(obj.type)) {
      this.needsMediaPush = true;
      this.lastMediaPushAt = Date.now();
      const actId = obj.actionId || ('ev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6));
      obj.actionId = actId;
      this._addBounded(this.seenEventIds, actId);
    } else if (['play', 'pause', 'seek', 'rate', 'heartbeat'].includes(obj.type)) {
      const actId = obj.actionId || ('ev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6));
      obj.actionId = actId;
      this._addBounded(this.seenEventIds, actId);
    }
    if (!this.mode) {
      this.outQueue.push(obj);
      return;
    }
    if (this.mode === 'ws') {
      if (this.ws?.readyState === 1) {
        this.ws.send(JSON.stringify(obj));
      } else {
        this.outQueue.push(obj);
      }
    } else if (this.mode === 'http') {
      this.actionSeq = (this.actionSeq || 0) + 1;
      this.outQueue.push(obj);
      this._flushOutQueue();
    }
  }

  send(type, payload = {}) { this.sendRaw({ ...payload, type }); }

  close(explicitLeave = false, closeRoomForAll = false) {
    if (this.closed) return;
    if (this._inFlightAborts?.size) {
      for (const ctl of this._inFlightAborts) {
        try { ctl.abort(); } catch (_) {}
      }
      this._inFlightAborts.clear();
    }
    if (explicitLeave) {
      const shouldCloseRoom = Boolean(closeRoomForAll);
      try {
        if (shouldCloseRoom) {
          localStorage.removeItem(`vortex_st_${this.roomId}`);
          localStorage.removeItem(`vortex_room_${this.roomId}`);
          localStorage.removeItem(`vortex_creator_flag_${this.roomId}`);
          localStorage.removeItem(`vortex_rejoin_${this.roomId}`);
          sessionStorage.removeItem(`vortex_st_${this.roomId}`);
          sessionStorage.removeItem(`vortex_room_${this.roomId}`);
          sessionStorage.removeItem(`vortex_creator_${this.roomId}`);
        }
      } catch (e) { /* ignore */ }
      try {
        if (this.ws && this.ws.readyState === 1) {
          this.ws.send(JSON.stringify({ type: shouldCloseRoom ? 'close_room' : 'leave', clientId: this.clientId, gracefulClose: true }));
        }
      } catch (e) { /* ignore */ }
      try {
        const leaveAuthTok = this.profile?.authToken || this.profile?.guestToken || state.self?.authToken || state.self?.guestToken || '';
        const leaveHeaders = { 'Content-Type': 'application/json', 'X-Watchlivo-Transport': 'http-poll' };
        if (leaveAuthTok) leaveHeaders.Authorization = `Bearer ${leaveAuthTok}`;
        fetch(`/api/rooms/${encodeURIComponent(this.roomId)}/sync`, {
          method: 'POST',
          keepalive: true,
          headers: leaveHeaders,
          body: JSON.stringify({
            type: shouldCloseRoom ? 'close_room' : 'leave',
            clientId: this.clientId,
            username: this.profile?.name || '',
            clientToken: this.clientToken || undefined,
            gracefulClose: true,
          }),
        }).catch(() => {});
      } catch (e) { /* ignore */ }
    }
    this.closed = true;
    this.outQueue = [];
    if (typeof window !== 'undefined' && window.__vortexActiveConn === this) {
      window.__vortexActiveConn = null;
    }
    if (this._visHandler) {
      document.removeEventListener('visibilitychange', this._visHandler);
      window.removeEventListener('pageshow', this._visHandler);
      window.removeEventListener('focus', this._visHandler);
      this._visHandler = null;
    }
    if (this._pageHideHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this._pageHideHandler);
      this._pageHideHandler = null;
    }
    clearInterval(this.pingTimer); clearInterval(this.pollTimer); clearTimeout(this.pollTimer); clearTimeout(this.wsRetryTimer); clearTimeout(this.wsUpgradeTimer);
    try { this.bc?.close(); } catch (e) { /* ignore */ }
    if (this.ws) {
      const closingWs = this.ws;
      this.ws = null;
      closingWs.onopen = null;
      closingWs.onmessage = null;
      closingWs.onclose = null;
      closingWs.onerror = null;
      // v302: Give an explicit leave/close_room WS frame 120ms to flush to WatchlivoRoomDO before closing TCP socket so Host's participant list updates immediately!
      if (explicitLeave && closingWs.readyState === 1) {
        setTimeout(() => { try { closingWs.close(); } catch (e) { /* ignore */ } }, 120);
      } else {
        try { closingWs.close(); } catch (e) { /* ignore */ }
      }
    }
  }
}
