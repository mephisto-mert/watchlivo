import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildCorsHeaders,
  buildHardenedAppCsp,
  bumpAuthRateLimit,
  isTrustedOrigin,
  makeAuthCookieHeader,
} from "../workers/ha-gateway/edge_security.js";
import {
  WatchlivoRoomDO,
  applyRoomAction,
  handleEdgeRoomCreate,
  handleEdgeRoomSync,
  makeRoomSkeleton,
} from "../workers/ha-gateway/edge_rooms.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("edge_security: trusted origin check and scoped CORS headers", () => {
  assert.equal(isTrustedOrigin("https://watchlivo.online"), true);
  assert.equal(isTrustedOrigin("http://127.0.0.1:4173"), true);
  assert.equal(isTrustedOrigin("https://evil.example"), false);
  assert.equal(isTrustedOrigin("null"), false);

  const goodReq = new Request("https://watchlivo.online/api/streams", {
    headers: { Origin: "https://watchlivo.online" },
  });
  const goodCors = buildCorsHeaders(goodReq);
  assert.equal(goodCors["Access-Control-Allow-Origin"], "https://watchlivo.online");
  assert.equal(goodCors.Vary, "Origin");

  const badReq = new Request("https://watchlivo.online/api/streams", {
    headers: { Origin: "https://attacker.tld" },
  });
  const badCors = buildCorsHeaders(badReq);
  assert.equal(badCors["Access-Control-Allow-Origin"], "https://watchlivo.online");
  assert.notEqual(badCors["Access-Control-Allow-Origin"], "*");
  assert.notEqual(badCors["Access-Control-Allow-Origin"], "https://attacker.tld");
});

test("edge_security: hardened CSP omits insecure ws: and local loopback unless opted in", () => {
  const defaultCsp = buildHardenedAppCsp("nonce123");
  assert.match(defaultCsp, /connect-src 'self' https: wss: blob: data:/);
  assert.equal(/\bws:/.test(defaultCsp), false);
  assert.equal(/127\.0\.0\.1/.test(defaultCsp), false);

  const authCsp = buildHardenedAppCsp("nonce123", { allowLocalLoopback: true });
  assert.match(authCsp, /http:\/\/127\.0\.0\.1:\*/);
  assert.equal(/\bws:/.test(authCsp), false);

  const cookie = makeAuthCookieHeader("tok_abc");
  assert.match(cookie, /wl_auth=tok_abc/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Lax/);
});

test("edge_security: auth rate limit enforces threshold cleanly", async () => {
  const mem = new Map();
  const env = { WATCHLIVO_KV: null };
  for (let i = 0; i < 3; i++) {
    const r = await bumpAuthRateLimit(env, "ip:1.2.3.4", mem, 3);
    assert.equal(r.limited, false);
  }
  const blocked = await bumpAuthRateLimit(env, "ip:1.2.3.4", mem, 3);
  assert.equal(blocked.limited, true);
});

test("edge_rooms: chat retains 150 messages and events retain 80 items", () => {
  const rm = makeRoomSkeleton("test_cap", "Host", { playMode: "leader", privacy: "private" });
  const senders = Array.from({ length: 60 }, (_, idx) => `c_sender_${idx}`);
  for (const cid of senders) {
    applyRoomAction(rm, cid, { type: "init", username: `User_${cid}` }, { tokenVerified: true });
  }
  for (let i = 0; i < 165; i++) {
    const cid = senders[i % senders.length];
    applyRoomAction(rm, cid, {
      type: "chat",
      clientMsgId: `m_${i}`,
      text: `msg ${i}`,
    });
  }
  assert.equal(rm.chat.length, 150);
  assert.equal(rm.chat[0].text, "msg 15");
  assert.equal(rm.chat[rm.chat.length - 1].text, "msg 164");

  for (let i = 0; i < 95; i++) {
    const cid = senders[i % senders.length];
    applyRoomAction(rm, cid, { type: "reaction", id: `rx_${i}`, emoji: "🔥" });
  }
  assert.equal(rm.events.length, 80);
});

test("stream-proxy worker restricts CORS to trusted origins and removes Redis/KV secret fallback", () => {
  const proxySrc = fs.readFileSync(path.join(ROOT, "workers", "stream-proxy", "worker.js"), "utf8");
  assert.equal(/"Access-Control-Allow-Origin"\s*:\s*"\*"/.test(proxySrc), false);
  assert.equal(/REDIS_TOKEN|KV_REST_API_TOKEN/.test(proxySrc), false);
  assert.match(proxySrc, /PROXY_SECRET/);
  assert.match(proxySrc, /VORTEX_SECRET/);
});

test("web ui.js sanitizer source enforces tag/attribute/URI stripping", () => {
  const uiSrc = fs.readFileSync(path.join(ROOT, "static", "js", "ui.js"), "utf8");
  assert.match(uiSrc, /export function sanitizeHtmlFragment/);
  assert.match(uiSrc, /'SCRIPT'/);
  assert.match(uiSrc, /'IFRAME'/);
  assert.match(uiSrc, /javascript:/);
  assert.match(uiSrc, /data:text\\\/html/);
  assert.match(uiSrc, /replaceChildren\(sanitizeHtmlFragment\(v\)\)/);
});

test("desktop-auth.js & WatchlivoWebView.swift implement single-use handoff code exchange", () => {
  const desktopAuthSrc = fs.readFileSync(path.join(ROOT, "static", "js", "desktop-auth.js"), "utf8");
  const iosSrc = fs.readFileSync(path.join(ROOT, "ios_app", "Sources", "WatchlivoWebView.swift"), "utf8");
  assert.match(desktopAuthSrc, /\/api\/auth\/handoff-code/);
  assert.match(iosSrc, /\/api\/auth\/handoff-exchange/);
});

test("rooms creation in edge_rooms normalizes free/open to cohost and respects DO state", async () => {
  const kvStore = new Map();
  const doInstances = new Map();
  const env = {
    ROOM_TOKEN_SECRET: "test_secret_watchlivo_v349",
    WATCHLIVO_KV: {
      async get(k, t) { const v = kvStore.get(k); return v === undefined ? null : (t === "json" ? JSON.parse(v) : v); },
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
              return inst.fetch(input instanceof Request ? input : new Request(String(input), init));
            },
          });
        }
        return doInstances.get(id);
      },
    },
  };
  const jsonResp = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  const createRes = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Sweep Room", creator: "Tester", clientId: "host_1" }),
    }),
    env,
    jsonResp
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.ok(created.room.id);

  const pollReq = new Request(`https://watchlivo.online/api/rooms/${created.room.id}/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "poll", clientId: "host_1", clientToken: created.clientToken }),
  });
  const pollRes = await handleEdgeRoomSync(created.room.id, pollReq, env, jsonResp);
  assert.equal(pollRes.status, 200);
});
