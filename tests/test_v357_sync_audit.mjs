import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SyncEngine, clock } from "../static/js/sync.js";
import { handleEdgeRoomCreate, handleEdgeRoomSync } from "../workers/ha-gateway/edge_rooms.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeMemEnv() {
  const kv = new Map();
  return {
    WATCHLIVO_KV: {
      async get(k, type) {
        const v = kv.get(k);
        if (v === undefined) return null;
        return type === "json" ? JSON.parse(v) : v;
      },
      async put(k, v) { kv.set(k, typeof v === "string" ? v : JSON.stringify(v)); },
      async delete(k) { kv.delete(k); },
      async list() { return { keys: [...kv.keys()].map((name) => ({ name })) }; },
    },
  };
}

const jsonResp = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

test("v357: SyncEngine desktop gentle rate catch-up with hysteresis and 3.5s ahead snap", () => {
  const prevNav = globalThis.navigator;
  const prevWin = globalThis.window;
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0", maxTouchPoints: 0 },
    configurable: true,
  });
  globalThis.window = { matchMedia: () => ({ matches: false }) };

  try {
    clock.offset = 0;
    clock.samples = 10;
    clock.bestRtt = 0.04;
    let curTime = 100.0;
    let curRate = 1.0;
    const seeks = [];
    const ad = {
      caps: { seek: true, rate: true, live: false },
      video: { readyState: 4, seeking: false, ended: false },
      getTime: () => curTime,
      getDuration: () => 5000,
      getBuffered: () => curTime + 25,
      isBuffered: () => true,
      isPaused: () => false,
      isBuffering: () => false,
      isEnded: () => false,
      seek: (t) => { seeks.push(t); curTime = t; },
      getRate: () => curRate,
      setRate: (r) => { curRate = r; },
      play: () => {},
      pause: () => {},
    };
    const media = {
      provider: "hls",
      url: "https://cdn.example/v357.m3u8",
      meshStateStatus: "PLAYING",
      meshStatePosition: 100.9,
      meshStateTime: Date.now() / 1000,
      meshStatePlaybackSpeed: 1,
      duration: 5000,
    };
    const eng = new SyncEngine({
      getMedia: () => media,
      getAdapter: () => ad,
      isLeader: () => false,
      isSolo: () => false,
    });
    eng.enabled = true;
    eng.didInitialSync = true;
    eng.mediaIdSig = "hls||https://cdn.example/v357.m3u8|1|1";
    eng.lastStatus = "PLAYING";
    eng.lastExpected = 100.9;
    eng.lastStepAt = performance.now() - 1000;
    eng.seekUntil = 0;

    // 0.9s drift -> zero seeks, zero rate nudge
    eng.step();
    assert.equal(seeks.length, 0);
    assert.equal(curRate, 1.0);

    // +1.6s behind -> gentle 1.03x catch-up, zero seeks
    media.meshStatePosition = curTime + 1.6;
    media.meshStateTime = Date.now() / 1000;
    eng.lastStepAt = performance.now() - 1000;
    eng.step();
    assert.equal(seeks.length, 0);
    assert.equal(curRate, 1.03);
    assert.equal(eng.mode, "rateSync");

    // Hysteresis keeps 1.03x at 0.7s, stops <= 0.4s
    media.meshStatePosition = curTime + 0.7;
    media.meshStateTime = Date.now() / 1000;
    eng.lastStepAt = performance.now() - 1000;
    eng.step();
    assert.equal(curRate, 1.03);

    media.meshStatePosition = curTime + 0.3;
    media.meshStateTime = Date.now() / 1000;
    eng.lastStepAt = performance.now() - 1000;
    eng.step();
    assert.equal(curRate, 1.0);
    assert.equal(eng.mode, "inSync");

    // -1.6s ahead -> gentle 0.97x catch-up
    media.meshStatePosition = curTime - 1.6;
    media.meshStateTime = Date.now() / 1000;
    eng.lastStepAt = performance.now() - 1000;
    eng.step();
    assert.equal(curRate, 0.97);

    // > 3.5s ahead -> hard snap back instead of 10s drift
    media.meshStatePosition = curTime - 4.2;
    media.meshStateTime = Date.now() / 1000;
    eng.lastStepAt = performance.now() - 1000;
    eng.seekUntil = 0;
    eng.step();
    assert.equal(seeks.length, 1);
  } finally {
    if (prevNav === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, "navigator", { value: prevNav, configurable: true });
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test("v357: edge_rooms heartbeat broadcasts >=1.0s drift and propagates host failover URL", async () => {
  const env = makeMemEnv();
  const cRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "v357 Sync Room",
        username: "Host",
        clientId: "h_v357",
        media: { title: "Test", url: "https://watchlivo.online/api/rave/stream?sid=srv1", provider: "hls" },
      }),
    }),
    env,
    jsonResp
  );
  const created = await cRes.json();
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;

  // First join host as participant via init, set playing=true at 0s, then 1.2s drift (>= 1.0s) triggers heartbeat broadcast
  await handleEdgeRoomSync(
    roomId,
    new Request(`https://watchlivo.online/api/rooms/${roomId}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "init", clientId: hostCid, clientToken: hostTok, username: "Host" }),
    }),
    env,
    jsonResp
  );
  await handleEdgeRoomSync(
    roomId,
    new Request(`https://watchlivo.online/api/rooms/${roomId}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "play", clientId: hostCid, clientToken: hostTok, currentTime: 0 }),
    }),
    env,
    jsonResp
  );
  const hb1Res = await handleEdgeRoomSync(
    roomId,
    new Request(`https://watchlivo.online/api/rooms/${roomId}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "heartbeat", clientId: hostCid, clientToken: hostTok, currentTime: 1.2, playing: true }),
    }),
    env,
    jsonResp
  );
  const hb1 = await hb1Res.json();
  assert.ok(hb1.room.media.currentTime >= 1.1 && hb1.room.media.currentTime <= 2.0, "1.2s drift heartbeat must update room media currentTime");
  assert.ok(hb1.room.rev >= 2, "1.2s drift heartbeat must bump room revision");

  // Anchor heartbeat with failover activeMedia.url updates rm.media.url
  const hb2Res = await handleEdgeRoomSync(
    roomId,
    new Request(`https://watchlivo.online/api/rooms/${roomId}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "heartbeat",
        clientId: hostCid,
        clientToken: hostTok,
        currentTime: 15.0,
        playing: true,
        anchor: true,
        activeMedia: { url: "https://watchlivo.online/api/rave/stream?sid=srv2" },
      }),
    }),
    env,
    jsonResp
  );
  const hb2 = await hb2Res.json();
  assert.equal(hb2.room.media.url, "https://watchlivo.online/api/rave/stream?sid=srv2");
});

test("v357: structural anti-freeze and failover wiring across host, html5, mesh, and edge_streams", () => {
  const hostSrc = fs.readFileSync(path.join(ROOT, "static/js/players/host.js"), "utf8");
  const html5Src = fs.readFileSync(path.join(ROOT, "static/js/players/html5.js"), "utf8");
  const meshSrc = fs.readFileSync(path.join(ROOT, "static/js/views/mesh.js"), "utf8");
  const edgeStreamsSrc = fs.readFileSync(path.join(ROOT, "workers/ha-gateway/edge_streams.js"), "utf8");

  assert.ok(hostSrc.includes("onStreamFallback"), "host.js must wire onStreamFallback");
  assert.ok(html5Src.includes("this.events?.onStreamFallback?.("), "html5.js must emit onStreamFallback on mirror switch");
  assert.ok(html5Src.includes("(curT - this._audioSilentStartPos) >= 9.0"), "decoderAudioDead must wait >= 9.0s");
  assert.ok(html5Src.includes("this.hls.startLoad(curT);"), "Stage 1 audio recovery must reload at curT without +0.25s video jump");
  assert.ok(html5Src.includes("state.clientId !== roomHostCid"), "isViewerNow must compare state.clientId to roomHostCid");
  assert.ok(meshSrc.includes("canonicalStreamUrl"), "mesh.js must include canonicalStreamUrl");
  assert.ok(meshSrc.includes("ev === 'stream-fallback'"), "mesh.js must broadcast host stream-fallback");
  assert.ok(edgeStreamsSrc.includes("setTimeout(r, 2200)"), "edge_streams.js coalescing wait must be 2200ms");
});
