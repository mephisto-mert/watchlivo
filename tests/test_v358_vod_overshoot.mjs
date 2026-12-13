import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

test("v358: edge_rooms heartbeat persists activeMedia.duration and resets overshoot on anchor", async () => {
  const env = makeMemEnv();
  const cRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "v358 Duration Room",
        username: "Host",
        clientId: "h_v358",
        media: { title: "Adventure Time S3E8", url: "https://watchlivo.online/api/rave/stream?sid=at38", provider: "hls" },
      }),
    }),
    env,
    jsonResp
  );
  const created = await cRes.json();
  const roomId = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;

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

  // Overshot position at 758s (> 674.48s)
  await handleEdgeRoomSync(
    roomId,
    new Request(`https://watchlivo.online/api/rooms/${roomId}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "play", clientId: hostCid, clientToken: hostTok, currentTime: 758 }),
    }),
    env,
    jsonResp
  );

  // Anchor heartbeat resets to 0 and persists duration 674.48
  const hbRes = await handleEdgeRoomSync(
    roomId,
    new Request(`https://watchlivo.online/api/rooms/${roomId}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "heartbeat",
        clientId: hostCid,
        clientToken: hostTok,
        currentTime: 0,
        playing: true,
        anchor: true,
        activeMedia: { url: "https://watchlivo.online/api/rave/stream?sid=at38", duration: 674.48 },
      }),
    }),
    env,
    jsonResp
  );
  const hb = await hbRes.json();
  assert.equal(hb.room.media.duration, 674.48, "heartbeat must persist activeMedia.duration");
  assert.ok(hb.room.media.currentTime < 5, "anchor heartbeat must reset overshot currentTime to 0");
});

test("v358: structural VOD overshoot guards across html5.js, host.js, and mesh.js", () => {
  const html5Src = fs.readFileSync(path.join(ROOT, "static/js/players/html5.js"), "utf8");
  const hostSrc = fs.readFileSync(path.join(ROOT, "static/js/players/host.js"), "utf8");
  const meshSrc = fs.readFileSync(path.join(ROOT, "static/js/views/mesh.js"), "utf8");

  assert.ok(html5Src.includes("window.Hls.Events.LEVEL_LOADED"), "html5.js must handle LEVEL_LOADED");
  assert.ok(html5Src.includes("_hlsKnownDuration"), "html5.js must track _hlsKnownDuration");
  assert.ok(html5Src.includes("onDurationReset"), "html5.js must emit onDurationReset");
  assert.ok(html5Src.includes("knownDur > 10 && target >= knownDur - 1.5"), "updateInitialSeek must guard against overshoot");
  assert.ok(hostSrc.includes("onDurationReset"), "host.js must wire onDurationReset");
  assert.ok(meshSrc.includes("ev === 'duration-reset'"), "mesh.js must handle duration-reset");
  assert.ok(meshSrc.includes("adDur > 10 && t >= adDur - 1.5"), "mesh.js play() must restart from 0 when past EOF");
});
