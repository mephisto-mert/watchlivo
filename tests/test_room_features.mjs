import test from "node:test";
import assert from "node:assert/strict";
import {
  WatchlivoRoomDO,
  handleEdgeRoomCreate,
  handleEdgeRoomInfo,
  handleEdgeRoomSync,
  handleEdgeRoomVoiceRelay,
} from "../workers/ha-gateway/edge_rooms.js";

function makeMemEnv() {
  const kvStore = new Map();
  const doInstances = new Map();
  const env = {
    ROOM_TOKEN_SECRET: "test_secret_watchlivo_v224_rooms",
    WATCHLIVO_KV: {
      async get(k, type) {
        const v = kvStore.get(k);
        if (v === undefined) return null;
        return type === "json" ? JSON.parse(v) : v;
      },
      async put(k, v) { kvStore.set(k, String(v)); },
      async delete(k) { kvStore.delete(k); },
    },
    ROOM_DO: {
      idFromName(name) { return name; },
      get(id) {
        if (!doInstances.has(id)) {
          const storageMap = new Map();
          const state = {
            storage: {
              async get(k) { return storageMap.has(k) ? structuredClone(storageMap.get(k)) : undefined; },
              async put(k, v) { storageMap.set(k, structuredClone(v)); },
              async delete(k) { storageMap.delete(k); },
            },
          };
          const inst = new WatchlivoRoomDO(state, env);
          doInstances.set(id, {
            fetch(input, init) {
              const req = input instanceof Request ? input : new Request(String(input), init);
              return inst.fetch(req);
            },
          });
        }
        return doInstances.get(id);
      },
    },
  };
  return env;
}

const jsonResp = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

async function syncPost(env, roomId, body) {
  const req = new Request(`https://watchlivo.online/api/rooms/${roomId}/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = await handleEdgeRoomSync(roomId, req, env, jsonResp);
  return { status: res.status, data: await res.json() };
}

test("room voice/camera/screen/inCall state persists across polls, chat, and heartbeats", async () => {
  const env = makeMemEnv();
  const createRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Test Odası", username: "HostAli", clientId: "h_host01" }),
    }),
    env,
    jsonResp
  );
  const created = await createRes.json();
  assert.equal(created.ok, true);
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;

  // Peer 2 joins
  const p2Init = await syncPost(env, roomId, { type: "init", clientId: "h_peer02", username: "Veli" });
  const p2Cid = p2Init.data.clientId;
  const p2Tok = p2Init.data.clientToken;

  // Host enables camera + mic + screen + inCall
  const vs1 = await syncPost(env, roomId, {
    type: "voice_state",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    inCall: true,
    muted: false,
    speaking: true,
    cam: true,
    screen: true,
    deafened: false,
  });
  assert.equal(vs1.status, 200);
  let hostP = vs1.data.room.participants.find((p) => p.id === hostCid);
  assert.equal(hostP.cam, true);
  assert.equal(hostP.screen, true);
  assert.equal(hostP.muted, false);
  assert.equal(hostP.inCall, true);
  assert.equal(hostP.speaking, true);

  // Subsequent poll WITHOUT cam/screen/inCall/speaking MUST NOT wipe voice/camera state!
  const poll1 = await syncPost(env, roomId, { type: "poll", clientId: hostCid, clientToken: hostTok, username: "HostAli" });
  hostP = poll1.data.room.participants.find((p) => p.id === hostCid);
  assert.equal(hostP.cam, true, "poll must preserve cam=true");
  assert.equal(hostP.screen, true, "poll must preserve screen=true");
  assert.equal(hostP.muted, false, "poll must preserve muted=false");
  assert.equal(hostP.inCall, true, "poll must preserve inCall=true");
  assert.equal(hostP.speaking, true, "poll must preserve speaking=true");

  // Chat message & heartbeat also MUST preserve cam/screen/mic/inCall
  await syncPost(env, roomId, { type: "chat", clientId: hostCid, clientToken: hostTok, username: "HostAli", text: "Selam!" });
  const hb = await syncPost(env, roomId, { type: "heartbeat", clientId: hostCid, clientToken: hostTok, username: "HostAli", currentTime: 42 });
  hostP = hb.data.room.participants.find((p) => p.id === hostCid);
  assert.equal(hostP.cam, true);
  assert.equal(hostP.screen, true);
  assert.equal(hostP.inCall, true);

  // Peer 2 sees HostAli's active voice/cam/screen state
  const p2Poll = await syncPost(env, roomId, { type: "poll", clientId: p2Cid, clientToken: p2Tok, username: "Veli" });
  const hostSeenByP2 = p2Poll.data.room.participants.find((p) => p.id === hostCid);
  assert.equal(hostSeenByP2.cam, true);
  assert.equal(hostSeenByP2.screen, true);
  assert.equal(hostSeenByP2.inCall, true);
  assert.equal(hostSeenByP2.muted, false);
});

test("rich chat (gif, snapshot, audioNote, replyTo), msg_react, live polls, and clear_chat work end-to-end", async () => {
  const env = makeMemEnv();
  const created = await (await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Chat Odası", username: "HostAli", clientId: "h_host01" }),
    }),
    env,
    jsonResp
  )).json();
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;

  // 1. GIF with empty text
  const gifRes = await syncPost(env, roomId, {
    type: "chat",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    text: "",
    gif: "https://media.giphy.com/media/abc123/giphy.gif",
  });
  assert.equal(gifRes.data.room.chat.length, 1);
  assert.equal(gifRes.data.room.chat[0].gif, "https://media.giphy.com/media/abc123/giphy.gif");

  // 2. Voice note with empty text
  const vnRes = await syncPost(env, roomId, {
    type: "chat",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    text: "",
    audioNote: { url: "/api/rave/voice-note/vn_12345678", mime: "audio/webm", duration: 3.4, peaks: [0.2, 0.8] },
  });
  assert.equal(vnRes.data.room.chat.length, 2);
  assert.equal(vnRes.data.room.chat[1].audioNote.url, "/api/rave/voice-note/vn_12345678");

  // 3. Snapshot + replyTo + videoTime
  const snapRes = await syncPost(env, roomId, {
    type: "chat",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    text: "Bu sahne efsane",
    snapshot: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/",
    videoTime: 125,
    replyTo: { id: gifRes.data.room.chat[0].id, user: "HostAli", text: "GIF Gönderdi", color: "#27DCC8" },
  });
  assert.equal(snapRes.data.room.chat.length, 3);
  assert.equal(snapRes.data.room.chat[2].videoTime, 125);
  assert.equal(snapRes.data.room.chat[2].replyTo.id, gifRes.data.room.chat[0].id);

  // 4. msg_react emits msg_reacted with Name#tail
  const msgId = snapRes.data.room.chat[2].id;
  const reactRes = await syncPost(env, roomId, {
    type: "msg_react",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    msgId,
    emoji: "🔥",
  });
  const reactEv = reactRes.data.room.events.find((e) => e.type === "msg_reacted");
  assert.ok(reactEv, "msg_reacted event must be emitted");
  assert.deepEqual(reactEv.reactions["🔥"], [`HostAli#${hostCid.slice(-4)}`]);

  // 5. Live Poll create & vote
  const pollCreateRes = await syncPost(env, roomId, {
    type: "poll_create",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    question: "Ne izleyelim?",
    options: ["Gassal", "Interstellar"],
  });
  assert.equal(pollCreateRes.data.room.polls.length, 1);
  const pollId = pollCreateRes.data.room.polls[0].id;
  assert.ok(pollCreateRes.data.room.chat.some((m) => m.pollId === pollId), "poll must create chat card message");

  const pollVoteRes = await syncPost(env, roomId, {
    type: "poll_vote",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    pollId,
    optionIndex: 0,
  });
  assert.equal(pollVoteRes.data.room.polls[0].options[0].votes.length, 1);
  assert.ok(pollVoteRes.data.room.events.some((e) => e.type === "poll_updated"));

  // 6. clear_chat clears chat, records chatClearedAt, preserves active polls, and emits chat_cleared
  const clearRes = await syncPost(env, roomId, {
    type: "clear_chat",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
  });
  assert.equal(clearRes.data.room.chat.length, 0);
  assert.equal(clearRes.data.room.polls.length, 1, "active live polls must survive clear_chat (v239 fix)");
  assert.ok(clearRes.data.room.events.some((e) => e.type === "chat_cleared" && Number(e.chatClearedAt || 0) > 0));
});

test("queue, voting, skip_votes, break_request, stage mode, hand_raise, WebRTC 60-signal buffer, and DO voice-relay", async () => {
  const env = makeMemEnv();
  const created = await (await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Sahne Odası", username: "HostAli", clientId: "h_host01" }),
    }),
    env,
    jsonResp
  )).json();
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;

  const p2 = (await syncPost(env, roomId, { type: "init", clientId: "h_peer02", username: "Veli" })).data;
  const p2Cid = p2.clientId;
  const p2Tok = p2.clientToken;

  // Queue add + vote + play
  const q1 = await syncPost(env, roomId, {
    type: "queue_add",
    clientId: p2Cid,
    clientToken: p2Tok,
    username: "Veli",
    item: { title: "Film A", url: "https://example.com/a.m3u8", provider: "hls" },
  });
  assert.equal(q1.data.room.queue.length, 1);
  const qItemId = q1.data.room.queue[0].id;

  const qVote = await syncPost(env, roomId, {
    type: "vote_video",
    clientId: p2Cid,
    clientToken: p2Tok,
    username: "Veli",
    index: 0,
    id: qItemId,
  });
  assert.deepEqual(qVote.data.room.queue[0].votes, [p2Cid]);

  const qPlay = await syncPost(env, roomId, {
    type: "queue_play_index",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    index: 0,
    id: qItemId,
  });
  assert.equal(qPlay.data.room.queue.length, 0);
  assert.equal(qPlay.data.room.media.title, "Film A");

  // Break request from peer 2
  const brk = await syncPost(env, roomId, {
    type: "break_request",
    clientId: p2Cid,
    clientToken: p2Tok,
    username: "Veli",
    actionId: "brk_test_1",
    videoTime: 77,
  });
  const brkEv = brk.data.room.events.find((e) => e.type === "break_request" && e.id === "brk_test_1");
  assert.ok(brkEv);
  assert.equal(brkEv.user, "Veli");

  // Stage mode toggle -> peer 2 raises hand -> host grants stage speaker -> peer 2 can unmute
  const stgOn = await syncPost(env, roomId, {
    type: "host_action",
    action: "toggle_stage_mode",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
  });
  assert.equal(stgOn.data.room.voipMode, "stage");

  // Peer 2 tries to unmute before stage grant -> server blocks muted=true
  const p2TryUnmute = await syncPost(env, roomId, {
    type: "voice_state",
    clientId: p2Cid,
    clientToken: p2Tok,
    username: "Veli",
    muted: false,
    cam: true,
    inCall: true,
  });
  const p2Blocked = p2TryUnmute.data.room.participants.find((p) => p.id === p2Cid);
  assert.equal(p2Blocked.muted, true);
  assert.equal(p2Blocked.cam, false);

  // Peer 2 raises hand
  const hr = await syncPost(env, roomId, {
    type: "hand_raise",
    clientId: p2Cid,
    clientToken: p2Tok,
    username: "Veli",
    raised: true,
  });
  assert.equal(hr.data.room.participants.find((p) => p.id === p2Cid).handRaised, true);
  assert.ok(hr.data.room.events.some((e) => e.type === "hand_raised" && e.user === "Veli"));

  // Host grants stage speaker
  const grant = await syncPost(env, roomId, {
    type: "host_action",
    action: "toggle_stage_speaker",
    targetId: p2Cid,
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
  });
  const p2Granted = grant.data.room.participants.find((p) => p.id === p2Cid);
  assert.equal(p2Granted.isStageSpeaker, true);
  assert.equal(p2Granted.handRaised, false);

  // Now peer 2 CAN unmute and open camera!
  const p2NowSpeak = await syncPost(env, roomId, {
    type: "voice_state",
    clientId: p2Cid,
    clientToken: p2Tok,
    username: "Veli",
    muted: false,
    cam: true,
    inCall: true,
  });
  assert.equal(p2NowSpeak.data.room.participants.find((p) => p.id === p2Cid).muted, false);
  assert.equal(p2NowSpeak.data.room.participants.find((p) => p.id === p2Cid).cam, true);

  // Host sets playMode=autoplay and voipMode=all
  const privRes = await syncPost(env, roomId, {
    type: "host_action",
    action: "set_privacy",
    playMode: "autoplay",
    voipMode: "all",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
  });
  assert.equal(privRes.data.room.playMode, "autoplay");
  assert.equal(privRes.data.room.voipMode, "all");

  // WebRTC signaling buffer: send 1 offer + 55 ICE candidates -> offer MUST still be retained!
  await syncPost(env, roomId, {
    type: "webrtc_offer",
    signalId: "sg_offer_keep",
    clientId: hostCid,
    clientToken: hostTok,
    targetId: p2Cid,
    sdp: { type: "offer", sdp: "v=0" },
  });
  const iceItems = Array.from({ length: 55 }, (_, i) => ({
    type: "webrtc_ice",
    signalId: `sg_ice_${i}`,
    targetId: p2Cid,
    candidate: { candidate: `cand-${i}` },
  }));
  await syncPost(env, roomId, { type: "batch", clientId: hostCid, clientToken: hostTok, items: iceItems });
  const p2SigPoll = await syncPost(env, roomId, { type: "poll", clientId: p2Cid, clientToken: p2Tok, username: "Veli" });
  assert.ok(p2SigPoll.data.room.signals.some((s) => s.id === "sg_offer_keep"), "WebRTC offer must not be evicted by 55 ICE candidates");
  assert.equal(p2SigPoll.data.room.signals.length, 56);

  // DO Voice Relay round-trip
  const vrPost = await handleEdgeRoomVoiceRelay(
    roomId,
    new Request(`https://watchlivo.online/api/rave/voice-relay/${roomId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: hostCid, clientToken: hostTok, seq: 1, mime: "audio/wav", b64: "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=" }),
    }),
    env,
    jsonResp
  );
  assert.equal(vrPost.status, 200);
  const vrGet = await handleEdgeRoomVoiceRelay(
    roomId,
    new Request(`https://watchlivo.online/api/rave/voice-relay/${roomId}?clientId=${p2Cid}&clientToken=${encodeURIComponent(p2Tok)}&sinceTs=0`, { method: "GET" }),
    env,
    jsonResp
  );
  assert.equal(vrGet.status, 200);
  const vrData = await vrGet.json();
  assert.equal(vrData.packets.length, 1);
  assert.equal(vrData.packets[0].fromId, hostCid);
});

function createFakeWsPairClass() {
  return class FakeWebSocketPair {
    constructor() {
      const makeEnd = () => {
        const listeners = new Map();
        return {
          accepted: false,
          closed: false,
          closeCode: 0,
          closeReason: "",
          peer: null,
          accept() { this.accepted = true; },
          addEventListener(ev, fn) {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev).add(fn);
          },
          _emit(ev, payload) {
            for (const fn of listeners.get(ev) || []) fn(payload);
          },
          send(data) {
            if (this.closed || !this.peer || this.peer.closed) return;
            this.peer._emit("message", { data });
          },
          close(code = 1000, reason = "") {
            if (this.closed) return;
            this.closed = true;
            this.closeCode = code;
            this.closeReason = reason;
            this._emit("close", { code, reason });
          },
        };
      };
      const client = makeEnd();
      const server = makeEnd();
      client.peer = server;
      server.peer = client;
      this[0] = client;
      this[1] = server;
    }
  };
}

test("v225 audit fixes: friends privacy, customName rename, voteEndsAt countdown, WS kick eject, transferred WS close_room, scoped attachRoom", async () => {
  const origWsPair = globalThis.WebSocketPair;
  const OrigResponse = globalThis.Response;
  globalThis.WebSocketPair = createFakeWsPairClass();
  globalThis.Response = class extends OrigResponse {
    constructor(body, init) {
      if (init && init.status === 101 && init.webSocket) {
        return { status: 101, ok: true, webSocket: init.webSocket, headers: new Headers(init.headers || {}) };
      }
      super(body, init);
    }
  };
  try {
    const env = makeMemEnv();
    // 1. friends privacy preserved on create
    const cr = await (await handleEdgeRoomCreate(
      new Request("https://watchlivo.online/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Arkadas Sinema", username: "HostA", clientId: "h_hostA", privacy: "friends" }),
      }),
      env,
      jsonResp
    )).json();
    assert.equal(cr.room.privacy, "friends", "friends privacy must not downgrade to public");
    const roomId = cr.room.id;
    const hostCid = cr.clientId;
    const hostTok = cr.clientToken;

    // 2. Rename sets customName=true, whitespace-only password clears password cleanly
    const ren = await syncPost(env, roomId, {
      type: "host_action",
      action: "set_privacy",
      name: "Özel Film Gecesi",
      password: "   ",
      playMode: "vote",
      clientId: hostCid,
      clientToken: hostTok,
    });
    assert.equal(ren.data.room.name, "Özel Film Gecesi");
    assert.equal(ren.data.room.customName, true);
    assert.equal(ren.data.room.hasPassword, false, "whitespace-only password must not set password");
    assert.equal(ren.data.room.playMode, "vote");

    // 3. vote playMode video_ended triggers 8-second voteEndsAt countdown
    await syncPost(env, roomId, {
      type: "queue_add",
      clientId: hostCid,
      clientToken: hostTok,
      item: { title: "Aday Film 1", url: "https://example.com/1.m3u8", provider: "hls" },
    });
    const endedRes = await syncPost(env, roomId, {
      type: "video_ended",
      clientId: hostCid,
      clientToken: hostTok,
    });
    assert.ok(endedRes.data.room.voteEndsAt > Date.now() / 1000, "vote mode video_ended must set voteEndsAt countdown");
    assert.ok(endedRes.data.room.events.some((e) => e.type === "vote_updated"));

    // 4. WS connections: host + guest1 (no pre-existing token) + guest2 (to be kicked)
    const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(roomId));
    const wsHostRes = await stub.fetch(`https://do.local/ws?roomId=${roomId}&clientId=${hostCid}&clientToken=${encodeURIComponent(hostTok)}&username=HostA`, { headers: { Upgrade: "websocket" } });
    const wsGuest1Res = await stub.fetch(`https://do.local/ws?roomId=${roomId}&clientId=h_guest1&username=Guest1`, { headers: { Upgrade: "websocket" } });
    const wsGuest2Res = await stub.fetch(`https://do.local/ws?roomId=${roomId}&clientId=h_guest2&username=Guest2`, { headers: { Upgrade: "websocket" } });
    const hostSock = wsHostRes.webSocket;
    const g1Sock = wsGuest1Res.webSocket;
    const g2Sock = wsGuest2Res.webSocket;

    const hostInbox = [];
    const g1Inbox = [];
    const g2Inbox = [];
    hostSock.addEventListener("message", (e) => hostInbox.push(JSON.parse(e.data)));
    g1Sock.addEventListener("message", (e) => g1Inbox.push(JSON.parse(e.data)));
    g2Sock.addEventListener("message", (e) => g2Inbox.push(JSON.parse(e.data)));

    // Promote guest2 to co-host then kick guest2 -> guest2 receives kicked + socket closes + cannot re-insert!
    hostSock.send(JSON.stringify({ type: "host_action", action: "promote", targetId: "h_guest2" }));
    await new Promise((r) => setTimeout(r, 15));
    // Verify attachRoom broadcast kept hostSock's viewer-scoped isHost=true!
    const hostPromoteEvt = hostInbox.find((m) => m.type === "host_action" && m.subAction === "promote");
    assert.equal(hostPromoteEvt?.room?.isHost, true, "attachRoom WS broadcast must preserve viewer-scoped isHost for host");

    hostSock.send(JSON.stringify({ type: "host_action", action: "kick", targetId: "h_guest2" }));
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(g2Inbox.some((m) => m.type === "kicked"), "kicked WS user must receive kicked event");
    // Attempt to send message on kicked socket -> must NOT re-add to participants
    g2Sock.send(JSON.stringify({ type: "chat", text: "I should be blocked" }));
    await new Promise((r) => setTimeout(r, 15));
    const afterKickPoll = await syncPost(env, roomId, { type: "poll", clientId: hostCid, clientToken: hostTok });
    assert.ok(!afterKickPoll.data.room.participants.some((p) => p.id === "h_guest2"), "kicked user must stay ejected");

    // 5. Transfer host to guest1 (who joined WS without pre-existing token) -> guest1 CAN close_room over WS!
    hostSock.send(JSON.stringify({ type: "host_action", action: "transfer_host", targetId: "h_guest1" }));
    await new Promise((r) => setTimeout(r, 15));
    const g1TransferEvt = g1Inbox.find((m) => m.type === "host_action" && m.subAction === "transfer_host");
    assert.equal(g1TransferEvt?.room?.isHost, true, "new host must see isHost=true on transfer_host broadcast");

    g1Sock.send(JSON.stringify({ type: "close_room" }));
    await new Promise((r) => setTimeout(r, 20));
    const afterClose = await syncPost(env, roomId, { type: "poll", clientId: hostCid, clientToken: hostTok });
    assert.equal(afterClose.status, 410, "transferred WS host must be able to close_room cleanly");
  } finally {
    if (origWsPair === undefined) delete globalThis.WebSocketPair;
    else globalThis.WebSocketPair = origWsPair;
    globalThis.Response = OrigResponse;
  }
});

test("v226: guest SyncEngine zero-stutter tolerance, heartbeat transit/playing sync, and reaction actionId dedup", async () => {
  // 1. Edge room heartbeat & reaction actionId preservation
  const env = makeMemEnv();
  const createRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Sync Test", username: "Host", clientId: "h_hsync1" }),
    }),
    env,
    jsonResp
  );
  const created = await createRes.json();
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;

  // Heartbeat with slight transit delay + playing flag updates server anchor smoothly
  const tSent = Date.now() / 1000 - 0.25;
  const hbPlay = await syncPost(env, roomId, {
    type: "heartbeat",
    clientId: hostCid,
    clientToken: hostTok,
    currentTime: 120.0,
    playing: true,
    atTime: tSent,
  });
  assert.equal(hbPlay.status, 200);
  assert.ok(hbPlay.data.room.media.currentTime >= 120.15 && hbPlay.data.room.media.currentTime <= 120.9, "heartbeat should compensate small upload transit delay");

  // Reaction with explicit actionId preserves id so P2P + HTTP poll dedupe cleanly
  const rAct = await syncPost(env, roomId, {
    type: "reaction",
    clientId: hostCid,
    clientToken: hostTok,
    emoji: "🍿",
    actionId: "ev_popcorn_dedup_1",
  });
  assert.equal(rAct.status, 200);
  assert.ok(rAct.data.room.events.some((e) => e.id === "ev_popcorn_dedup_1" && e.emoji === "🍿"), "reaction event must keep actionId");

  // 2. SyncEngine follower stability test (zero seeks & zero playbackRate thrashing under <=1.0s drift!)
  const { SyncEngine, clock } = await import("../static/js/sync.js");
  clock.offset = 0;
  clock.samples = 10;
  clock.bestRtt = 0.05;

  const seeks = [];
  const rateChanges = [];
  let curTime = 100.0;
  let curRate = 1.0;
  let isBuf = false;
  const fakeAd = {
    caps: { seek: true, rate: true, live: false },
    video: { readyState: 4, seeking: false, ended: false },
    getTime: () => curTime,
    getDuration: () => 5400,
    getBuffered: () => curTime + 25,
    isBuffered: (t) => t >= curTime - 5 && t <= curTime + 25,
    isPaused: () => false,
    isBuffering: () => isBuf,
    isEnded: () => false,
    seek: (t) => { seeks.push(t); curTime = t; },
    getRate: () => curRate,
    setRate: (r) => { rateChanges.push(r); curRate = r; },
    play: () => {},
    pause: () => {},
  };
  let media = {
    provider: "hls",
    url: "https://cdn.example/movie.m3u8",
    meshStateStatus: "PLAYING",
    meshStatePosition: 100.0,
    meshStateTime: Date.now() / 1000,
    meshStatePlaybackSpeed: 1,
    duration: 5400,
  };
  const eng = new SyncEngine({
    getMedia: () => media,
    getAdapter: () => fakeAd,
    isLeader: () => false,
    isSolo: () => false,
  });
  eng.enabled = true;
  eng.didInitialSync = true;
  eng.mediaIdSig = "hls||https://cdn.example/movie.m3u8|1|1";
  eng.lastStatus = "PLAYING";
  eng.lastExpected = 100.0;
  eng.lastStepAt = performance.now() - 1000;

  // Simulate 10 steps with 0.9s drift (previously triggered hard-seek every 2.6s AND 380ms rate thrashing!)
  for (let i = 0; i < 10; i += 1) {
    const nowS = Date.now() / 1000;
    media.meshStatePosition = 100.9 + i;
    media.meshStateTime = nowS;
    curTime = 100.0 + i;
    eng.lastStepAt = performance.now() - 1000;
    eng.lastExpected = 99.9 + i;
    const nextMs = eng.step();
    assert.ok(nextMs >= 900, `steady sync step must NOT drop to 380ms thrashing (got ${nextMs}ms)`);
  }
  assert.equal(seeks.length, 0, "guest MUST NOT hard-seek for 0.9s drift");
  assert.equal(rateChanges.length, 0, "guest MUST NOT thrash playbackRate for 0.9s drift");

  // Brief buffering recovery with 1.2s drift MUST NOT trigger a hard seek
  isBuf = true;
  eng.step();
  isBuf = false;
  media.meshStatePosition = curTime + 1.2;
  media.meshStateTime = Date.now() / 1000;
  eng.step();
  assert.equal(seeks.length, 0, "recovering from brief buffer with 1.2s drift must NOT hard-seek");

  // Large host seek (+45s) MUST still snap guest promptly
  media.meshStatePosition = curTime + 45;
  media.meshStateTime = Date.now() / 1000;
  eng.seekUntil = 0;
  eng.step();
  assert.equal(seeks.length, 1, "explicit large host seek (+45s) must sync guest");
  assert.ok(Math.abs(seeks[0] - media.meshStatePosition) < 1.0);
});

test("v226: chat playEmojiSfx and playRoomSfx wait for suspended AudioContext.resume() before scheduling nodes", async () => {
  const prevWin = globalThis.window;
  const startedWhileSuspended = [];
  const startedWhileRunning = [];
  let resumeCalled = 0;

  class MockAudioContext {
    constructor() {
      this.state = "suspended";
      this.currentTime = 0;
      this.sampleRate = 44100;
      this.destination = {};
    }
    resume() {
      resumeCalled += 1;
      return Promise.resolve().then(() => {
        this.state = "running";
        this.currentTime = 0.25;
      });
    }
    createOscillator() {
      const ctx = this;
      return {
        type: "sine",
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect(n) { return n; },
        disconnect() {},
        start(t) {
          if (ctx.state !== "running") startedWhileSuspended.push(t);
          else startedWhileRunning.push(t);
        },
        stop() {},
      };
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect(n) { return n; },
        disconnect() {},
      };
    }
    createBiquadFilter() {
      return {
        type: "bandpass",
        frequency: { setValueAtTime() {} },
        Q: { setValueAtTime() {} },
        connect(n) { return n; },
        disconnect() {},
      };
    }
    createBuffer(_ch, len) {
      return { getChannelData: () => new Float32Array(len) };
    }
    createBufferSource() {
      const ctx = this;
      return {
        buffer: null,
        connect(n) { return n; },
        disconnect() {},
        start(t) {
          if (ctx.state !== "running") startedWhileSuspended.push(t);
          else startedWhileRunning.push(t);
        },
      };
    }
  }

  try {
    globalThis.window = {
      AudioContext: MockAudioContext,
      __vortexVoiceDeafened: false,
      addEventListener() {},
      removeEventListener() {},
    };
    const { playEmojiSfx, playRoomSfx } = await import(`../static/js/views/chat.js?t=${Date.now()}`);
    // Burst coalescing check: 5 simultaneous calls while suspended coalesce cleanly (no audio blast)
    for (let i = 0; i < 5; i += 1) playEmojiSfx("❤️");
    await new Promise((r) => setTimeout(r, 45));
    const afterBurstCount = startedWhileRunning.length;
    assert.equal(startedWhileSuspended.length, 0, "NO audio nodes may be scheduled while AudioContext is suspended");
    assert.ok(afterBurstCount > 0 && afterBurstCount <= 8, `burst must coalesce instead of blasting (got ${afterBurstCount} nodes)`);

    // Normal spaced calls: all distinct emojis + bare heart + soundboard play cleanly
    for (const em of ["❤", "😂", "😮", "😢", "🔥", "👏", "🍿", "☕", "👍"]) {
      await new Promise((r) => setTimeout(r, 45));
      playEmojiSfx(em);
    }
    await new Promise((r) => setTimeout(r, 45));
    playRoomSfx("suspense");
    await new Promise((r) => setTimeout(r, 45));
    playRoomSfx("fanfare");
    await new Promise((r) => setTimeout(r, 30));

    assert.ok(resumeCalled >= 1, "suspended AudioContext must call resume()");
    assert.equal(startedWhileSuspended.length, 0, "NO audio nodes may be scheduled while AudioContext is suspended");
    assert.ok(startedWhileRunning.length >= 25, `expected all emoji/soundboard nodes scheduled after resume, got ${startedWhileRunning.length}`);
    assert.ok(startedWhileRunning.every((t) => t === 0 || t >= 0.25), "scheduled times must use post-resume ac.currentTime (or 1-sample silent primer)");
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test("v227: SyncEngine didInitialSync finite-attempt cap, edge_rooms msg_reacted added flag, and iOS audioSession call guard", async () => {
  // 1. edge_rooms.js msg_react includes added=true on add and added=false on remove
  const env = makeMemEnv();
  const cRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "v227 React Test", username: "Host", clientId: "h_r227" }),
    }),
    env,
    jsonResp
  );
  const created = await cRes.json();
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;
  const chatRes = await syncPost(env, roomId, { type: "chat", clientId: hostCid, clientToken: hostTok, text: "Test msg" });
  const msgId = chatRes.data.room.chat.at(-1).id;
  const addRes = await syncPost(env, roomId, { type: "msg_react", clientId: hostCid, clientToken: hostTok, msgId, emoji: "🔥" });
  const addEv = addRes.data.room.events.filter((e) => e.type === "msg_reacted").at(-1);
  assert.equal(addEv?.added, true, "adding reaction must emit added=true");
  const remRes = await syncPost(env, roomId, { type: "msg_react", clientId: hostCid, clientToken: hostTok, msgId, emoji: "🔥" });
  const remEv = remRes.data.room.events.filter((e) => e.type === "msg_reacted").at(-1);
  assert.equal(remEv?.added, false, "removing reaction must emit added=false");

  // 2. SyncEngine does NOT loop forever in !didInitialSync on coarse-GOP HLS (3.0s keyframe snap)
  const { SyncEngine, clock } = await import("../static/js/sync.js");
  clock.offset = 0;
  clock.samples = 10;
  clock.bestRtt = 0.05;
  let seeks = 0;
  let curTime = 50.0;
  const fakeAd = {
    caps: { seek: true, rate: true, live: false },
    video: { readyState: 4, seeking: false, ended: false },
    getTime: () => curTime,
    getDuration: () => 5000,
    getBuffered: () => curTime + 30,
    isBuffered: () => true,
    isPaused: () => false,
    isBuffering: () => false,
    isEnded: () => false,
    // Simulate coarse 6s HLS keyframe: seeking to 100 lands at 97.0 (3.0s behind expected, < JUMP_DELTA=4.2s)
    seek: (t) => { seeks += 1; curTime = Math.max(0, t - 3.0); },
    getRate: () => 1.0,
    setRate: () => {},
    play: () => {},
    pause: () => {},
  };
  const media = {
    provider: "hls",
    url: "https://cdn.example/coarse-gop.m3u8",
    meshStateStatus: "PLAYING",
    meshStatePosition: 100.0,
    meshStateTime: Date.now() / 1000,
    meshStatePlaybackSpeed: 1,
    duration: 5000,
  };
  const eng = new SyncEngine({
    getMedia: () => media,
    getAdapter: () => fakeAd,
    isLeader: () => false,
    isSolo: () => false,
  });
  eng.enabled = true;
  eng.mediaIdSig = "hls||https://cdn.example/coarse-gop.m3u8|1|1";
  eng.lastStatus = "PLAYING";
  eng.lastExpected = 100.0;
  eng.loadedAt = performance.now();
  eng.seekUntil = 0;

  for (let i = 0; i < 6; i += 1) {
    media.meshStatePosition = 100.0 + i * 5;
    media.meshStateTime = Date.now() / 1000;
    if (i > 0) curTime += 5;
    eng.seekUntil = 0;
    eng.lastStepAt = performance.now() - 1000;
    eng.lastExpected = media.meshStatePosition;
    eng.step();
  }
  assert.equal(seeks, 1, "coarse-GOP 3.0s keyframe snap must NOT cause infinite initial-sync re-seek loop");
  assert.equal(eng.didInitialSync, true, "didInitialSync must settle true after first snap within JUMP_DELTA");

  // 3. ensureIosPlaybackAudioSession MUST NOT clobber play-and-record while voice call is active
  const prevWin = globalThis.window;
  const origAudioSessionDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "audioSession");
  try {
    const fakeSession = { type: "play-and-record" };
    Object.defineProperty(globalThis.navigator, "audioSession", { configurable: true, value: fakeSession });
    globalThis.window = { __kinoxVoice: { inCall: true, micOn: true } };
    const { ensureIosPlaybackAudioSession } = await import(`../static/js/players/audio-gain.js?t=${Date.now()}`);
    ensureIosPlaybackAudioSession();
    assert.equal(fakeSession.type, "play-and-record", "active voice call must NOT be overwritten to playback");
    globalThis.window.__kinoxVoice = { inCall: false, micOn: false };
    ensureIosPlaybackAudioSession();
    assert.equal(fakeSession.type, "playback", "leaving voice call must allow returning to playback");
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (origAudioSessionDesc) Object.defineProperty(globalThis.navigator, "audioSession", origAudioSessionDesc);
    else delete globalThis.navigator.audioSession;
  }
});

test("v239 M2 edge_rooms security & sync: malformed JSON 400, transfer_host revokes old creator kick, hideLocation masks country, delete_msg, GIF allowlist, set_rate persistence, and profile_update blocks SVG", async () => {
  const env = makeMemEnv();

  // 1. Malformed JSON / non-object body on create returns HTTP 400
  const badJsonRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-valid-json",
    }),
    env,
    jsonResp
  );
  assert.equal(badJsonRes.status, 400, "Malformed JSON on /api/rooms must return 400");

  const arrBodyRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([1, 2, 3]),
    }),
    env,
    jsonResp
  );
  assert.equal(arrBodyRes.status, 400, "Array body on /api/rooms must return 400");

  // 2. Create room with hideLocation: true -> country masked
  const created = await (await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-IPCountry": "TR" },
      body: JSON.stringify({
        name: "M2 Security Oda",
        username: "HostAli",
        clientId: "h_m2host",
        privacy: "private",
        hideLocation: true,
        playMode: "cohost",
        voipMode: "stage",
      }),
    }),
    env,
    jsonResp
  )).json();
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;
  assert.equal(created.room.playMode, "cohost");
  assert.equal(created.room.voipMode, "stage");
  const hostPart = created.room.participants.find((p) => p.id === hostCid);
  assert.equal(hostPart?.country || "", "", "hideLocation: true must mask country");

  // 3. Peer joins -> set_rate syncs meshStatePlaybackSpeed
  const p2 = (await syncPost(env, roomId, { type: "init", clientId: "h_m2peer", username: "PeerVeli" })).data;
  const p2Cid = p2.clientId;
  const p2Tok = p2.clientToken;

  const rateRes = await syncPost(env, roomId, {
    type: "rate",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    rate: 1.5,
  });
  assert.equal(rateRes.status, 200);
  assert.equal(rateRes.data.room.media.rate, 1.5);
  assert.equal(rateRes.data.room.media.meshStatePlaybackSpeed, 1.5, "rate must update meshStatePlaybackSpeed for reload persistence");

  // 4. GIF allowlist: untrusted GIF host stripped, trusted Giphy allowed; delete_msg removes single message
  const badGifRes = await syncPost(env, roomId, {
    type: "chat",
    clientId: p2Cid,
    clientToken: p2Tok,
    username: "PeerVeli",
    text: "gif test",
    gif: "https://evil-tracker.example/pixel.gif",
  });
  assert.equal(badGifRes.status, 200);
  const badGifMsg = badGifRes.data.room.chat[badGifRes.data.room.chat.length - 1];
  assert.ok(!badGifMsg.gif, "Untrusted GIF URL must be stripped");

  const delRes = await syncPost(env, roomId, {
    type: "delete_msg",
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
    msgId: badGifMsg.id,
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.room.chat.some((m) => m.id === badGifMsg.id), false, "Host delete_msg must remove target message");

  // 5. profile_update blocks .svg avatar
  const svgProfRes = await syncPost(env, roomId, {
    type: "profile_update",
    clientId: p2Cid,
    clientToken: p2Tok,
    username: "PeerVeli",
    avatarUrl: "https://cdn.example.com/xss.svg",
  });
  assert.equal(svgProfRes.status, 200);
  const p2AfterSvg = svgProfRes.data.room.participants.find((p) => p.id === p2Cid);
  assert.equal(p2AfterSvg?.avatarUrl || "", "", "profile_update must block .svg avatar URLs");

  // 6. transfer_host transfers creatorCid so former host CANNOT kick the new host!
  const xferRes = await syncPost(env, roomId, {
    type: "host_action",
    subAction: "transfer_host",
    targetId: p2Cid,
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
  });
  assert.equal(xferRes.status, 200);

  const oldHostKickRes = await syncPost(env, roomId, {
    type: "host_action",
    subAction: "kick",
    targetId: p2Cid,
    clientId: hostCid,
    clientToken: hostTok,
    username: "HostAli",
  });
  assert.equal(oldHostKickRes.status, 403, "Former host must NOT be able to kick new host after transfer_host");
});

test("v240 worker audit regressions: forged room_invite blocked on friends room, voice-relay enforces kick/participant, and _closeRoom marks D1 closed", async () => {
  let d1ClosedIds = [];
  const env = makeMemEnv();
  env.ROOMS_DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() { return null; },
            async run() {
              if (/UPDATE edge_rooms SET closed = 1|INSERT INTO edge_rooms .*VALUES \(\?, '\{\}', 1/i.test(sql) && args[0]) {
                d1ClosedIds.push(args[0]);
              }
              return { success: true };
            },
          };
        },
        async run() { return { success: true }; },
      };
    },
  };

  // Seed creator & outsider accounts in WATCHLIVO_KV for session-based resolveRoomCallerUid
  await env.WATCHLIVO_KV.put("session:tok_creator_1234567890", JSON.stringify({ uid: "u_creator1" }));
  await env.WATCHLIVO_KV.put("session:tok_outsider_123456789", JSON.stringify({ uid: "u_outsider1" }));
  await env.WATCHLIVO_KV.put("session:tok_friend_12345678901", JSON.stringify({ uid: "u_friend1" }));
  await env.WATCHLIVO_KV.put("soc:u:u_creator1", JSON.stringify({ uid: "u_creator1", friends: [{ uid: "u_friend1" }] }));

  const created = await (await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_creator_1234567890" },
      body: JSON.stringify({ name: "Friends Vault", username: "Creator", clientId: "h_fhost", privacy: "friends" }),
    }),
    env,
    jsonResp
  )).json();
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;

  // 1. Forged room_invite from outsider (not creator, not participant, not creator's friend) must NOT grant access
  await env.WATCHLIVO_KV.put("soc:ntf:u_outsider1", JSON.stringify([
    { type: "room_invite", roomId, fromUid: "u_random_attacker", expiresAt: Math.floor(Date.now() / 1000) + 1800 },
  ]));
  const forgedInfo = await handleEdgeRoomInfo(
    roomId,
    new Request(`https://watchlivo.online/api/rooms/${roomId}`, {
      headers: { Authorization: "Bearer tok_outsider_123456789" },
    }),
    env,
    jsonResp
  );
  assert.equal(forgedInfo.status, 403, "Forged room_invite from unauthorized sender must be rejected");

  // 2. Legitimate room_invite from creator's friend grants access
  await env.WATCHLIVO_KV.put("soc:ntf:u_outsider1", JSON.stringify([
    { type: "room_invite", roomId, fromUid: "u_friend1", expiresAt: Math.floor(Date.now() / 1000) + 1800 },
  ]));
  const legitInfo = await handleEdgeRoomInfo(
    roomId,
    new Request(`https://watchlivo.online/api/rooms/${roomId}`, {
      headers: { Authorization: "Bearer tok_outsider_123456789" },
    }),
    env,
    jsonResp
  );
  assert.equal(legitInfo.status, 200, "Valid room_invite from creator's friend must grant access");

  // 3. Voice relay rejects kicked participant with 410
  const p2Resp = await handleEdgeRoomSync(
    roomId,
    new Request(`https://watchlivo.online/api/rooms/${roomId}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_friend_12345678901" },
      body: JSON.stringify({ type: "init", clientId: "h_vrpeer", username: "VRPeer", uid: "u_friend1" }),
    }),
    env,
    jsonResp
  );
  assert.equal(p2Resp.status, 200);
  const p2 = await p2Resp.json();
  const p2Cid = p2.clientId;
  const p2Tok = p2.clientToken;
  await syncPost(env, roomId, { type: "host_action", subAction: "kick", targetId: p2Cid, clientId: hostCid, clientToken: hostTok });
  const kickedVr = await handleEdgeRoomVoiceRelay(
    roomId,
    new Request(`https://watchlivo.online/api/rave/voice-relay/${roomId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok_friend_12345678901" },
      body: JSON.stringify({ clientId: p2Cid, clientToken: p2Tok, seq: 1, mime: "audio/wav", b64: "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=" }),
    }),
    env,
    jsonResp
  );
  assert.equal(kickedVr.status, 410, "Kicked client must be rejected from DO /voice-relay with 410");

  // 4. Closing room calls d1MarkRoomClosed
  const closeRes = await syncPost(env, roomId, { type: "close_room", clientId: hostCid, clientToken: hostTok });
  assert.equal(closeRes.status, 200);
  assert.ok(d1ClosedIds.includes(roomId), "WatchlivoRoomDO._closeRoom must mark room closed in D1 ROOMS_DB");
});

test("v322 room moderation: blockLinks rejects guest URLs (403) while allowing host, public chat flood guard returns 429, and lobbyMode knock -> approve_knock grants access", async () => {
  const env = makeMemEnv();
  const cRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "v322 Mod Test", username: "Host", clientId: "h_mod322", privacy: "public", blockLinks: true, lobbyMode: true }),
    }),
    env,
    jsonResp
  );
  assert.equal(cRes.status, 200);
  const created = await cRes.json();
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;
  assert.equal(created.room.blockLinks, true, "blockLinks must persist on create");
  assert.equal(created.room.lobbyMode, true, "lobbyMode must persist on create");

  // 1. Guest trying to enter lobbyMode room is held at doorbell (403 lobby_pending)
  const guestKnock = await syncPost(env, roomId, { type: "init", clientId: "g_knock1", username: "Ali" });
  assert.equal(guestKnock.status, 403, "lobbyMode must hold unapproved guest");
  assert.equal(guestKnock.data.error, "lobby_pending");
  assert.equal(guestKnock.data.pendingApproval, true);

  // 2. Host sees pendingKnocks and approves guest
  const hostPoll = await syncPost(env, roomId, { type: "poll", clientId: hostCid, clientToken: hostTok });
  assert.ok(Array.isArray(hostPoll.data.room.pendingKnocks) && hostPoll.data.room.pendingKnocks.some((k) => k.cid === "g_knock1"), "Host must see guest in pendingKnocks");
  const approveRes = await syncPost(env, roomId, { type: "host_action", subAction: "approve_knock", targetId: "g_knock1", clientId: hostCid, clientToken: hostTok });
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.data.room.pendingKnocks.length, 0, "Approved knock must clear from pendingKnocks");

  // 3. Approved guest now enters cleanly
  const guestJoin = await syncPost(env, roomId, { type: "init", clientId: "g_knock1", username: "Ali" });
  assert.equal(guestJoin.status, 200, "Approved guest must enter room");
  const guestCid = guestJoin.data.clientId;
  const guestTok = guestJoin.data.clientToken;

  // 4. Guest link is rejected with 403 while normal message succeeds and host link succeeds
  const guestLink = await syncPost(env, roomId, { type: "chat", clientId: guestCid, clientToken: guestTok, text: "Bak şuna https://spam.example.com" });
  assert.equal(guestLink.status, 403, "Guest link must be blocked when blockLinks=true");
  const guestOk = await syncPost(env, roomId, { type: "chat", clientId: guestCid, clientToken: guestTok, text: "Selam millet!" });
  assert.equal(guestOk.status, 200, "Normal guest message must succeed");
  const hostLink = await syncPost(env, roomId, { type: "chat", clientId: hostCid, clientToken: hostTok, text: "Resmi link https://watchlivo.online" });
  assert.equal(hostLink.status, 200, "Host link must be allowed even when blockLinks=true");

  // 5. Public room chat flood guard (>= 6 msgs in 4s) returns 429 (test directly via applyRoomAction so 2s bucket doesn't mask 4s guard)
  const { makeRoomSkeleton, applyRoomAction } = await import("../workers/ha-gateway/edge_rooms.js");
  const floodRm = makeRoomSkeleton("rm_flood", { privacy: "public", clientId: "h_fl" });
  applyRoomAction(floodRm, "h_fl", { type: "init", username: "Host" });
  applyRoomAction(floodRm, "g_fl", { type: "init", username: "Flooder" });
  const nowTs = Date.now() / 1000;
  floodRm.chat = Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, cid: "g_fl", text: `hi ${i}`, ts: nowTs - 1 }));
  const floodRes = applyRoomAction(floodRm, "g_fl", { type: "chat", text: "7th msg" });
  assert.ok(Boolean(floodRes.rateLimitedError), "7th message in 4s in public room must trigger rateLimitedError");
  assert.ok(Array.isArray(floodRes.pushedEvents), "applyRoomAction rateLimited return must preserve pushedEvents array contract");
});

test("v322 stream resilience: reportBrokenStreamSource demotes broken sources for 6h", async () => {
  const { reportBrokenStreamSource, isBrokenStreamSource } = await import("../workers/ha-gateway/edge_streams.js");
  assert.equal(isBrokenStreamSource({ tmdbId: "15260", mtype: "tv", season: 8, episode: 1, source: "VidMoly" }), false);
  const ok = reportBrokenStreamSource({ tmdbId: "15260", mtype: "tv", season: 8, episode: 1, source: "VidMoly" });
  assert.equal(ok, true);
  assert.equal(isBrokenStreamSource({ tmdbId: "15260", mtype: "tv", season: 8, episode: 1, source: "VidMoly" }), true, "Reported source must be flagged broken");
  assert.equal(isBrokenStreamSource({ tmdbId: "15260", mtype: "tv", season: 8, episode: 1, source: "Drive HD 1" }), false, "Other healthy sources on same episode must remain unaffected");
});

test("v338 quota guard: D1-backed room lifecycle incurs ZERO KV puts and WatchlivoRoomDO supports WS Hibernation wake", async () => {
  const kvStore = new Map();
  let kvPutCalls = 0;
  const d1Rows = new Map();
  const makeD1Mock = () => ({
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...vals) { args = vals; return stmt; },
        async run() {
          if (/INSERT INTO edge_rooms/i.test(sql)) {
            const isClosed = /closed\s*=\s*1/i.test(sql) || /\(\?, '\{\}', 1, \?\)/i.test(sql);
            const id = String(args[0]);
            const data = isClosed ? "{}" : String(args[1]);
            const updatedAt = isClosed ? Number(args[1]) : Number(args[2]);
            d1Rows.set(id, { id, data, closed: isClosed ? 1 : 0, updated_at: updatedAt });
          } else if (/DELETE FROM edge_rooms/i.test(sql)) {
            d1Rows.delete(String(args[0]));
          }
          return { success: true };
        },
        async first() {
          if (/SELECT data, closed, updated_at FROM edge_rooms/i.test(sql)) {
            return d1Rows.get(String(args[0])) || null;
          }
          return null;
        },
      };
      return stmt;
    },
  });

  const hibSockets = new Set();
  const storageMap = new Map();
  const sentMessages = [];
  const makeFakeServerWs = () => {
    let attachment = null;
    return {
      accepted: false,
      closedCode: null,
      accept() { this.accepted = true; },
      serializeAttachment(v) { attachment = structuredClone(v); },
      deserializeAttachment() { return attachment ? structuredClone(attachment) : null; },
      send(msg) { sentMessages.push(JSON.parse(msg)); },
      close(code) { this.closedCode = code; hibSockets.delete(this); },
    };
  };

  const env = {
    ROOM_TOKEN_SECRET: "test_secret_watchlivo_v338_hibernation",
    ROOMS_DB: makeD1Mock(),
    WATCHLIVO_KV: {
      async get(k, type) {
        const v = kvStore.get(k);
        if (v === undefined) return null;
        return type === "json" ? JSON.parse(v) : v;
      },
      async put(k, v) { kvPutCalls += 1; kvStore.set(k, String(v)); },
      async delete(k) { kvStore.delete(k); },
    },
  };

  // 1. Create room + sync + close in D1 fallback mode -> 0 KV puts
  const createRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Zero KV Odası", username: "HostTest", privacy: "public", clientId: "h_z1" }),
    }),
    env,
    jsonResp
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  const roomId = created.room.id;
  await syncPost(env, roomId, { type: "heartbeat", clientId: created.clientId, clientToken: created.clientToken, currentTime: 15 });
  await syncPost(env, roomId, { type: "close_room", clientId: created.clientId, clientToken: created.clientToken });
  assert.equal(kvPutCalls, 0, "D1-backed room lifecycle + close must incur ZERO KV puts");

  // 2. Hibernating WatchlivoRoomDO wakes up with this.room === null and processes ping & chat via webSocketMessage
  const state = {
    storage: {
      async get(k) { return storageMap.has(k) ? structuredClone(storageMap.get(k)) : undefined; },
      async put(k, v) { storageMap.set(k, structuredClone(v)); },
      async delete(k) { storageMap.delete(k); },
    },
    acceptWebSocket(ws) { hibSockets.add(ws); },
    getWebSockets() { return Array.from(hibSockets); },
  };
  const roomDo = new WatchlivoRoomDO(state, env);
  const doRoomId = "hib_room_test";
  await roomDo.fetch(new Request(`https://do.local/create?roomId=${doRoomId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Hib Oda", username: "HibHost", privacy: "public", clientId: "h_hib1" }),
  }));

  const serverWs = makeFakeServerWs();
  const origWsPair = globalThis.WebSocketPair;
  const OrigResponse = globalThis.Response;
  globalThis.WebSocketPair = function MockWebSocketPair() {
    return { 0: { client: true }, 1: serverWs };
  };
  globalThis.Response = class extends OrigResponse {
    constructor(body, init) {
      if (init && init.status === 101 && init.webSocket) {
        return { status: 101, ok: true, webSocket: init.webSocket, headers: new Headers(init.headers || {}) };
      }
      super(body, init);
    }
  };
  try {
    const wsResp = await roomDo.fetch(new Request(`https://do.local/ws?roomId=${doRoomId}&clientId=h_hib2&username=Misafir2`, {
      headers: { Upgrade: "websocket" },
    }));
    assert.equal(wsResp.status, 101);
    assert.equal(serverWs.accepted, false, "Hibernation mode MUST NOT call server.accept() after state.acceptWebSocket()");
    assert.equal(hibSockets.size, 1);
    const meta = serverWs.deserializeAttachment();
    assert.equal(meta.roomId, doRoomId);
    assert.ok(meta.cid);

    // Simulate Durable Object waking from hibernation (in-memory fields wiped)
    roomDo.room = null;
    sentMessages.length = 0;

    await roomDo.webSocketMessage(serverWs, JSON.stringify({ type: "ping", t0: 123, t0Epoch: Date.now() }));
    assert.ok(sentMessages.some((m) => m.type === "pong" && m.t0 === 123), "Woken DO must answer ping with pong");

    sentMessages.length = 0;
    await roomDo.webSocketMessage(serverWs, JSON.stringify({ type: "chat", text: "Hibernation mesajı!" }));
    assert.ok(sentMessages.some((m) => m.type === "chat" && m.message?.text === "Hibernation mesajı!"), "Woken DO must broadcast chat after hibernation");

    hibSockets.delete(serverWs);
    await roomDo.webSocketClose(serverWs);
    assert.equal(hibSockets.size, 0);
    assert.ok(roomDo.room.participants[meta.cid].wsDisconnectedAt > 0, "webSocketClose must persist disconnect timestamp");
  } finally {
    if (origWsPair === undefined) delete globalThis.WebSocketPair;
    else globalThis.WebSocketPair = origWsPair;
    globalThis.Response = OrigResponse;
  }
});
