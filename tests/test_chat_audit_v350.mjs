import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  WatchlivoRoomDO,
  applyRoomAction,
  handleEdgeRoomCreate,
  handleEdgeRoomSync,
  makeRoomSkeleton,
} from "../workers/ha-gateway/edge_rooms.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jsonResp = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

function makeMemEnv() {
  const kvStore = new Map();
  const doInstances = new Map();
  const env = {
    ROOM_TOKEN_SECRET: "test_secret_watchlivo_v350_chat",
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

async function syncPost(env, roomId, body) {
  const req = new Request(`https://watchlivo.online/api/rooms/${roomId}/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = await handleEdgeRoomSync(roomId, req, env, jsonResp);
  return { status: res.status, data: await res.json() };
}

async function createRoom(env, username = "HostUser", clientId = "h_host-1") {
  const res = await handleEdgeRoomCreate(
    new Request("https://watchlivo.online/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Chat Audit Room", username, clientId, privacy: "private", playMode: "leader" }),
    }),
    env,
    jsonResp
  );
  return res.json();
}

test("edge_rooms: accepts 190 KB data-URI photo across DO sync and peer polling", async () => {
  const env = makeMemEnv();
  const created = await createRoom(env, "HostUser", "h_host-1");
  assert.equal(created.ok, true);
  const rid = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;

  const p2 = await syncPost(env, rid, { type: "init", clientId: "h_peer-2", username: "PeerB" });
  const p2Cid = p2.data.clientId;
  const p2Tok = p2.data.clientToken;

  const b64 = "A".repeat(190_000);
  const snap = `data:image/jpeg;base64,${b64}`;
  const sendRes = await syncPost(env, rid, {
    type: "chat",
    clientId: hostCid,
    clientToken: hostTok,
    clientMsgId: "m_190k",
    text: "",
    snapshot: snap,
  });

  assert.equal(sendRes.status, 200);
  assert.equal(sendRes.data.ok, true);
  const p2Poll = await syncPost(env, rid, { type: "poll", clientId: p2Cid, clientToken: p2Tok });
  const hit = p2Poll.data.room.chat.find((m) => m.id === "m_190k");
  assert.ok(hit, "Peer B must receive the 190 KB photo message");
  assert.equal(hit.snapshot, snap);
});

test("edge_rooms: explicitly rejects >240 KB photo with 403/clientMsgId instead of silent drop", async () => {
  const rm = makeRoomSkeleton("photo_reject", "HostUser", { playMode: "leader", privacy: "private" });
  const hostId = "c_host-2";
  rm.host_id = hostId;
  applyRoomAction(rm, hostId, { type: "init", username: "HostUser" }, { tokenVerified: true });

  const oversized = `data:image/jpeg;base64,${"B".repeat(250_000)}`;
  const res = applyRoomAction(rm, hostId, {
    type: "chat",
    clientMsgId: "m_big",
    text: "",
    snapshot: oversized,
  });

  assert.equal(rm.chat.length, 0);
  assert.ok(res.forbiddenError && res.forbiddenError.length > 0, "Expected explicit forbiddenError");
  assert.equal(res.rejectedClientMsgId, "m_big");
});

test("edge_rooms: pin_msg persists across sync, delete_msg removes message, clear_chat clears pin", async () => {
  const env = makeMemEnv();
  const created = await createRoom(env, "HostUser", "h_host-3");
  const rid = created.room.id;
  const hostCid = created.clientId;
  const hostTok = created.clientToken;

  const chatRes = await syncPost(env, rid, {
    type: "chat",
    clientId: hostCid,
    clientToken: hostTok,
    clientMsgId: "m_pin_1",
    text: "ilk mesaj",
  });
  assert.equal(chatRes.data.room.chat.length, 1);

  const pinRes = await syncPost(env, rid, {
    type: "pin_msg",
    clientId: hostCid,
    clientToken: hostTok,
    text: "Kurallara uyun @Ayşe_1",
  });
  assert.equal(pinRes.status, 200);
  assert.equal(pinRes.data.room.pinnedMessage, "Kurallara uyun @Ayşe_1");

  const delRes = await syncPost(env, rid, {
    type: "delete_msg",
    clientId: hostCid,
    clientToken: hostTok,
    msgId: "m_pin_1",
  });
  assert.equal(delRes.data.room.chat.length, 0);

  const clearRes = await syncPost(env, rid, {
    type: "clear_chat",
    clientId: hostCid,
    clientToken: hostTok,
  });
  assert.equal(clearRes.data.room.pinnedMessage, "");
});

test("edge_rooms: normalize video/mp4 voice notes and cap inline audioNote dataUrls at 6", () => {
  const rm = makeRoomSkeleton("vnote_cap", "HostUser", { playMode: "leader", privacy: "private" });
  const senders = ["c_vn_1", "c_vn_2", "c_vn_3", "c_vn_4"];
  rm.host_id = senders[0];
  for (const sid of senders) {
    applyRoomAction(rm, sid, { type: "init", username: `User_${sid}` }, { tokenVerified: true });
  }

  const b64Valid = "QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB";
  for (let i = 0; i < 8; i++) {
    const sid = senders[i % senders.length];
    rm.participants[sid]._rl = {};
    for (const old of rm.chat) old.ts = Number(old.ts || 0) - 5;
    applyRoomAction(rm, sid, {
      type: "chat",
      clientMsgId: `vn_${i}`,
      text: "",
      audioNote: {
        dataUrl: `data:video/mp4;base64,${b64Valid}`,
        mime: "video/mp4",
        duration: 2.5,
      },
    });
  }
  const withData = rm.chat.filter((m) => m.audioNote?.dataUrl);
  const expired = rm.chat.filter((m) => m.audioNote?.audioExpired);
  assert.equal(rm.chat.length, 8);
  assert.equal(withData.length, 6);
  assert.equal(expired.length, 2);
  assert.equal(rm.chat[rm.chat.length - 1].audioNote.mime, "audio/mp4");
  assert.ok(rm.chat[rm.chat.length - 1].audioNote.dataUrl.includes(";base64,"));
});

test("worker & edge_autonomous: sync maxBufBytes raised and vn: keys marked ephemeral", () => {
  const workerSrc = fs.readFileSync(path.join(ROOT, "workers", "ha-gateway", "worker.js"), "utf8");
  const autoSrc = fs.readFileSync(path.join(ROOT, "workers", "ha-gateway", "edge_autonomous.js"), "utf8");
  assert.match(workerSrc, /655_360/);
  assert.match(workerSrc, /\/api\/rave\/voice-note/);
  assert.match(autoSrc, /k\.startsWith\("vn:"\)/);
  assert.match(autoSrc, /isEdgeOriginAllowed/);
});

test("ui.js: sanitizeHtmlFragment strips camelCase foreignObject case-insensitively", async () => {
  let removedForeign = false;
  let removedScript = false;
  const fakeNodes = [
    {
      tagName: "foreignObject",
      attributes: [],
      remove() { removedForeign = true; },
      removeAttribute() {},
    },
    {
      tagName: "script",
      attributes: [],
      remove() { removedScript = true; },
      removeAttribute() {},
    },
    {
      tagName: "div",
      attributes: [{ name: "onclick", value: "alert(1)" }],
      removedAttr: "",
      remove() {},
      removeAttribute(n) { this.removedAttr = n; },
    },
  ];
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} };
  globalThis.document = {
    documentElement: { dataset: {}, classList: { toggle() {} }, style: { setProperty() {} } },
    body: { dataset: {}, classList: { toggle() {} }, style: { setProperty() {} } },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    getElementById() { return null; },
    createElement() {
      return {
        innerHTML: "",
        content: {
          querySelectorAll() { return fakeNodes; },
        },
      };
    },
  };
  try {
    const { sanitizeHtmlFragment } = await import("../static/js/ui.js");
    sanitizeHtmlFragment("<svg><foreignObject><script>alert(1)</script></foreignObject></svg>");
    assert.equal(removedForeign, true);
    assert.equal(removedScript, true);
    assert.equal(fakeNodes[2].removedAttr, "onclick");
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test("worker.js: voice-note GET/HEAD includes cross-store 404 fallback", () => {
  const workerSrc = fs.readFileSync(path.join(ROOT, "workers", "ha-gateway", "worker.js"), "utf8");
  const idx = workerSrc.lastIndexOf("/api/rave/voice-note");
  assert.ok(idx !== -1, "voice-note route missing in worker.js");
  const slice = workerSrc.slice(Math.max(0, idx - 600), idx + 3500);
  assert.match(slice, /404/);
  assert.match(slice, /fetchSecondary|safeFetchSecondary/);
  assert.match(slice, /runAutonomousFallback/);
});

test("desktop & android ui/index.html: no netflix fallback in getProvider, joinRoomByObject, or openCreateRoomModal", () => {
  const candidates = [
    path.join(ROOT, "desktop_wpf", "ui", "index.html"),
    path.join(ROOT, "android_gradle_src", "app", "src", "main", "assets", "app_ui", "index.html"),
  ];
  for (const fp of candidates) {
    if (!fs.existsSync(fp)) continue;
    const html = fs.readFileSync(fp, "utf8");
    const gpMatch = html.match(/function getProvider\([^)]*\)\s*\{[\s\S]*?\n\}/);
    assert.ok(gpMatch, `getProvider missing in ${fp}`);
    assert.doesNotMatch(gpMatch[0], /PROVIDERS\[0\]/, `getProvider must NOT fall back to PROVIDERS[0] (Netflix) in ${fp}`);
    assert.match(gpMatch[0], /WATCHLIVO_PROVIDER/);

    const ocrMatch = html.match(/function openCreateRoomModal\([^)]*\)\s*\{[\s\S]*?\n\}/);
    assert.ok(ocrMatch, `openCreateRoomModal missing in ${fp}`);
    assert.doesNotMatch(ocrMatch[0], /:\s*'netflix'/, `openCreateRoomModal must NOT default to netflix in ${fp}`);
    assert.match(ocrMatch[0], /'watchlivo'/);

    const jrbMatch = html.match(/function joinRoomByObject\([^)]*\)\s*\{[\s\S]*?\n\}/);
    assert.ok(jrbMatch, `joinRoomByObject missing in ${fp}`);
    assert.doesNotMatch(jrbMatch[0], /openPlatform\(\s*prov\s*===\s*'web'\s*\?\s*'youtube'/, `joinRoomByObject must NOT force youtube/netflix fallback in ${fp}`);

    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(scriptMatches.length > 0);
    const js = scriptMatches.map((m) => m[1]).join("\n");
    assert.doesNotThrow(() => new Function(js));
    assert.match(js, /function avatarColorForName\(/);
    assert.doesNotMatch(js, /color:\s*avatarBgFor\(/);
    const catMatch = html.match(/function isWatchlivoCatalogStreamUrl\([^)]*\)\s*\{[\s\S]*?\n\}/);
    assert.ok(catMatch);
    assert.match(catMatch[0], /stream-proxy/);

    const crMatch = html.match(/async function submitCreateRoom\([^)]*\)\s*\{[\s\S]*?\n\}/);
    assert.ok(crMatch);
    assert.match(crMatch[0], /normalizeWatchlivoUrl\(/);
  }
});

test("v352 regressions: static/index.html loads mesh.css stylesheet, desktop Auto-PiP disabled, worker resolve-catalog fallback", () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, "static", "index.html"), "utf8");
  assert.match(indexHtml, /<link id="wl-mesh-css" rel="stylesheet" href="\/static\/css\/mesh\.css/);

  const meshJs = fs.readFileSync(path.join(ROOT, "static", "js", "views", "mesh.js"), "utf8");
  assert.match(meshJs, /link\[rel="stylesheet"\]\[href\*="\/static\/css\/mesh\.css"\]/);

  const html5Js = fs.readFileSync(path.join(ROOT, "static", "js", "players", "html5.js"), "utf8");
  assert.match(html5Js, /function isAutoPipEnabledForDevice\(\)/);

  const workerJs = fs.readFileSync(path.join(ROOT, "workers", "ha-gateway", "worker.js"), "utf8");
  assert.match(workerJs, /render-eu-resolve-fallback/);
});

test("v4.5.5 regressions: Desktop fullscreen rcMonitor, 60fps camera/relay cadence, and room_closed stage exit", () => {
  const voiceJs = fs.readFileSync(path.join(ROOT, "static", "js", "voice.js"), "utf8");
  assert.match(voiceJs, /const maxFramerate = isScreen \? prof\.fps : 60;/);
  assert.match(voiceJs, /const maxBitrate = isScreen \? prof\.maxBitrate : 2200000;/);
  assert.match(voiceJs, /contentHint\s*=\s*'motion'/);
  assert.match(voiceJs, /\},\s*75\);/);

  const meshJs = fs.readFileSync(path.join(ROOT, "static", "js", "views", "mesh.js"), "utf8");
  const closedBlock = meshJs.match(/case 'room_closed':[\s\S]*?break;/);
  assert.ok(closedBlock);
  assert.match(closedBlock[0], /document\.exitFullscreen/);
  assert.match(closedBlock[0], /document\.exitPictureInPicture/);

  const deskCs = fs.readFileSync(path.join(ROOT, "desktop_wpf", "MainWindow.xaml.cs"), "utf8");
  assert.match(deskCs, /_theaterMode \? mi\.rcMonitor : mi\.rcWork/);
  assert.match(deskCs, /UiWebView\.Visibility = _theaterMode \? Visibility\.Collapsed : Visibility\.Visible/);
  assert.match(deskCs, /SetWindowPos/);
  assert.match(deskCs, /WS_CAPTION/);
  assert.match(deskCs, /WindowChrome\.SetWindowChrome\(this,\s*null\)/);
  assert.match(deskCs, /Interval = TimeSpan\.FromMilliseconds\(65\)/);
  assert.match(deskCs, /res\.Status == 410 \|\| res\.Status == 404/);

  const deskUi = fs.readFileSync(path.join(ROOT, "desktop_wpf", "ui", "index.html"), "utf8");
  assert.match(deskUi, /function goHome\(targetView = 'home', sendNativeCmd = true\)/);
  assert.match(deskUi, /if \(state\.stageOpen\) goHome\('home', false\);/);
  assert.match(deskUi, /now - __wlCam\.lastRelayTs >= 65/);

  const androidJava = fs.readFileSync(
    path.join(ROOT, "android_gradle_src", "app", "src", "main", "java", "online", "watchlivo", "app", "MainActivity.java"),
    "utf8"
  );
  assert.match(androidJava, /nativeNetflixPlayer\.stopAndHide\(\)/);
  assert.match(androidJava, /latestB64ByPeer/);

  const edgeStreamsJs = fs.readFileSync(path.join(ROOT, "workers", "ha-gateway", "edge_streams.js"), "utf8");
  assert.doesNotMatch(edgeStreamsJs, /\/\^https\?:\\\/\\\/s\\d\+\\\.\[a-z0-9-\]\+\\\.shop\\\//);
  assert.match(edgeStreamsJs, /s10\|s14\|s15\|s17\|s18/);
  assert.match(edgeStreamsJs, /srv\\d\+\\\.cdnimages/);
  assert.match(edgeStreamsJs, /prefetchedVaultM3u/);

  const edgeExtJs = fs.readFileSync(path.join(ROOT, "workers", "ha-gateway", "edge_extractors.js"), "utf8");
  assert.match(edgeExtJs, /const cleanTail =/);

  const gwWorkerJs = fs.readFileSync(path.join(ROOT, "workers", "ha-gateway", "worker.js"), "utf8");
  assert.match(gwWorkerJs, /rawSig\.startsWith\("p1\."\)/);
  assert.match(gwWorkerJs, /!\(hasSigParam && spResp\.status === 403\)/);
  assert.doesNotMatch(edgeStreamsJs, /"Access-Control-Allow-Origin":\s*"https:\/\/watchlivo\.online"/);

  const resolverCs = fs.readFileSync(path.join(ROOT, "desktop_wpf", "WatchlivoCatalogResolver.cs"), "utf8");
  assert.match(resolverCs, /EnrichTracksAsync/);
  assert.match(resolverCs, /\/api\/rave\/subtitles\?/);
  assert.match(deskCs, /catalog_tracks_updated/);
  const localPlayerHtml = fs.readFileSync(path.join(ROOT, "desktop_wpf", "ui", "player", "local_player.html"), "utf8");
  assert.match(localPlayerHtml, /AUDIO_TRACKS_UPDATED/);
  assert.match(localPlayerHtml, /activeHls\.audioTrack\s*=/);
  assert.match(localPlayerHtml, /catalog_tracks_updated/);

  const iosYml = fs.readFileSync(path.join(ROOT, "ios_app", "project.yml"), "utf8");
  assert.match(iosYml, /MARKETING_VERSION:\s*4\.5\.5/);
  assert.match(iosYml, /CURRENT_PROJECT_VERSION:\s*455/);
  const iosSwift = fs.readFileSync(path.join(ROOT, "ios_app", "Sources", "WatchlivoWebView.swift"), "utf8");
  assert.match(iosSwift, /WatchlivoIOS\/4\.5\.5/);
  assert.match(iosSwift, /watchlivoNativeVersion = '4\.5\.5'/);
});
