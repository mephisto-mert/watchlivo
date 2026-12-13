// Optional SFU (Selective Forwarding Unit) backend for large rooms, via LiveKit.
//
// Watchlivo's default voice/video path (voice.js) is full P2P mesh: every participant opens a
// direct WebRTC connection to every other participant. That is O(n^2) connections and is why
// mesh.js/voice.js cap active mic/cam users at 8 and peer connections at 12 — past that, CPU and
// bandwidth cost per client grows too fast to be usable. Competing apps (e.g. Rave/WeMesh) solve
// this with a central SFU: every client connects once to a media server, which fans tracks out.
//
// This module is additive and strictly opt-in:
//   - If the server has no LIVEKIT_URL/API_KEY/API_SECRET configured, fetchToken() fails and
//     isAvailable() resolves false — voice.js's existing mesh path is used unchanged.
//   - Only voice.js's 8/12 mesh-limit guard rails call into this module, so a room small enough
//     for mesh never touches LiveKit at all.
//
// It renders into the same DOM primitives as mesh (the attachVideoBubble/ensureAudioHost
// callbacks passed in), so UI code elsewhere doesn't need to know which transport is active.

let _livekitModPromise = null;
function loadLivekitClient() {
  if (!_livekitModPromise) {
    // Loaded from jsdelivr's ESM build only when a room actually needs the SFU path, so rooms
    // that never exceed the mesh cap pay zero extra bytes.
    _livekitModPromise = import('https://cdn.jsdelivr.net/npm/livekit-client@2/dist/livekit-client.esm.mjs').catch((err) => {
      _livekitModPromise = null;
      throw err;
    });
  }
  return _livekitModPromise;
}

export class SfuVoice {
  constructor({ getRoomId, getClientId, getClientToken, attachVideoBubble, removeVideoBubble, ensureAudioHost, onParticipantCountChange, onDisconnected } = {}) {
    this.getRoomId = getRoomId || (() => '');
    this.getClientId = getClientId || (() => '');
    this.getClientToken = getClientToken || (() => '');
    this.attachVideoBubble = attachVideoBubble || (() => {});
    this.removeVideoBubble = removeVideoBubble || (() => {});
    this.ensureAudioHost = ensureAudioHost || (() => document.body);
    this.onParticipantCountChange = onParticipantCountChange || (() => {});
    this.onDisconnected = onDisconnected || (() => {});
    this.room = null;
    this._available = null; // null = unknown, true/false once probed
    this._connectingPromise = null;
    this._remoteAudioEls = new Map(); // identity -> <audio>
  }

  async fetchToken() {
    const roomId = this.getRoomId();
    if (!roomId) return null;
    try {
      const resp = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/livekit-token`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: this.getClientId(), clientToken: this.getClientToken() }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.ok) {
        this._available = false;
        return null;
      }
      this._available = true;
      return data;
    } catch (_) {
      this._available = false;
      return null;
    }
  }

  /** Probe once (cached) whether this server has SFU configured at all, without connecting. */
  async isAvailable() {
    if (this._available === null) await this.fetchToken();
    return Boolean(this._available);
  }

  _attachRemoteAudio(identity, track) {
    this._detachRemoteAudio(identity);
    const isDeafened = typeof window !== 'undefined' && Boolean(window.__vortexVoiceDeafened);
    const el = document.createElement('audio');
    el.autoplay = !isDeafened;
    el.muted = isDeafened;
    el.playsInline = true;
    el.setAttribute('playsinline', '');
    el.srcObject = new MediaStream([track.mediaStreamTrack]);
    this.ensureAudioHost().appendChild(el);
    this._remoteAudioEls.set(identity, el);
    if (!isDeafened) el.play?.().catch(() => {});
  }

  _detachRemoteAudio(identity) {
    const el = this._remoteAudioEls.get(identity);
    if (!el) return;
    try {
      el.pause?.();
      el.srcObject = null;
      el.remove?.();
    } catch (_) {}
    this._remoteAudioEls.delete(identity);
  }

  async connect({ publishMic = false, publishCam = false, participantLabel = 'Katılımcı' } = {}) {
    if (this.room) return true;
    if (this._connectingPromise) return this._connectingPromise;
    this._connectingPromise = (async () => {
      try {
        const tokenData = await this.fetchToken();
        if (!tokenData) return false;
        let LK;
        try {
          LK = await loadLivekitClient();
        } catch (_) {
          this._available = false;
          return false;
        }
        const room = new LK.Room({ adaptiveStream: true, dynacast: true });
        room.on(LK.RoomEvent.TrackSubscribed, (track, _pub, participant) => {
          if (track.kind === 'video') {
            this.attachVideoBubble(participant.identity, new MediaStream([track.mediaStreamTrack]), participant.name || participantLabel, false);
          } else if (track.kind === 'audio') {
            this._attachRemoteAudio(participant.identity, track);
          }
        });
        room.on(LK.RoomEvent.TrackUnsubscribed, (track, _pub, participant) => {
          if (track.kind === 'video') this.removeVideoBubble(participant.identity);
          else if (track.kind === 'audio') this._detachRemoteAudio(participant.identity);
        });
        room.on(LK.RoomEvent.ParticipantDisconnected, (participant) => {
          this.removeVideoBubble(participant.identity);
          this._detachRemoteAudio(participant.identity);
          this.onParticipantCountChange(room.numParticipants);
        });
        room.on(LK.RoomEvent.ParticipantConnected, () => this.onParticipantCountChange(room.numParticipants));
        room.on(LK.RoomEvent.Disconnected, () => {
          for (const identity of Array.from(this._remoteAudioEls.keys())) {
            this._detachRemoteAudio(identity);
            this.removeVideoBubble(identity);
          }
          if (room.remoteParticipants) {
            for (const p of room.remoteParticipants.values()) {
              this.removeVideoBubble(p.identity);
            }
          }
          this.room = null;
          this.onDisconnected?.();
        });
        try {
          await room.connect(tokenData.url, tokenData.token);
        } catch (_) {
          try { room.disconnect(); } catch (__) {}
          return false;
        }
        this.room = room;
        if (publishMic) {
          try { await room.localParticipant.setMicrophoneEnabled(true); } catch (_) {}
        }
        if (publishCam) {
          try { await room.localParticipant.setCameraEnabled(true); } catch (_) {}
        }
        return true;
      } finally {
        this._connectingPromise = null;
      }
    })();
    return this._connectingPromise;
  }

  async setMicEnabled(on) {
    if (!this.room) return false;
    try {
      await this.room.localParticipant.setMicrophoneEnabled(Boolean(on));
      return true;
    } catch (_) {
      return false;
    }
  }

  async setCameraEnabled(on) {
    if (!this.room) return false;
    try {
      await this.room.localParticipant.setCameraEnabled(Boolean(on));
      return true;
    } catch (_) {
      return false;
    }
  }

  get participantCount() {
    return this.room ? this.room.numParticipants : 0;
  }

  disconnect() {
    for (const identity of Array.from(this._remoteAudioEls.keys())) {
      this._detachRemoteAudio(identity);
      this.removeVideoBubble(identity);
    }
    if (this.room) {
      if (this.room.remoteParticipants) {
        for (const p of this.room.remoteParticipants.values()) {
          this.removeVideoBubble(p.identity);
        }
      }
      try { this.room.disconnect(); } catch (_) {}
      this.room = null;
    }
  }
}
