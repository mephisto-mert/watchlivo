import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const homeSrc = read('static/js/views/home.js');
const mainSrc = read('static/js/main.js');
const storeSrc = read('static/js/store.js');
const lobbySrc = read('static/js/views/lobby.js');
const ytSrc = read('static/js/players/youtube.js');
const abrSrc = read('static/js/players/abr.js');
const edgeExtSrc = read('workers/ha-gateway/edge_extractors.js');
const edgeRoomsSrc = read('workers/ha-gateway/edge_rooms.js');

const { AdaptiveQualityController } = await import('../static/js/players/abr.js');

await test('Bug #1: extractCizgiMax handles filemoon/byse before isBlockedAdHost', () => {
  const fnSlice = edgeExtSrc.slice(edgeExtSrc.indexOf('const resolveTargetPath'), edgeExtSrc.indexOf('const resolveTargetPath') + 1800);
  const fmIdx = fnSlice.indexOf('filemoon|byse');
  const adIdx = fnSlice.indexOf('isBlockedAdHost(');
  assert.ok(fmIdx >= 0 && adIdx >= 0 && fmIdx < adIdx, 'filemoon|byse must run before isBlockedAdHost');
});

await test('Bug #2: home.js minimized-room onPick awaits _resolvePromise before pickMedia', () => {
  const idx = homeSrc.lastIndexOf('mesh-minimized');
  const slice = homeSrc.slice(idx, idx + 1200);
  assert.ok(slice.includes('_resolvePromise'), 'minimized-room branch must await _resolvePromise');
  assert.ok(slice.includes('delete cleanMedia._resolvePromise'), 'must strip _resolvePromise');
});

await test('Bug #3: youtube.js handles post-settled mid-playback errors via iframe fallback', () => {
  assert.ok(ytSrc.includes('triggerMidPlaybackFallback'), 'youtube.js must define triggerMidPlaybackFallback');
  assert.ok(ytSrc.includes('this._midFallbackTriggered'), 'must guard mid-playback fallback');
});

await test('Bug #4 & #5: edge_rooms.js remints colliding cids before lobby gate and tracks rejectedKnocks', () => {
  const wsIdx = edgeRoomsSrc.indexOf('if (rm.locked && !rm.curated && !isExistingOrCreator)');
  const wsSlice = edgeRoomsSrc.slice(wsIdx, wsIdx + 1200);
  assert.ok(wsSlice.indexOf('isCidOccupiedOrReferenced') < wsSlice.indexOf('checkLobbyModeGate'), 'collision remint must run before checkLobbyModeGate');
  assert.ok(edgeRoomsSrc.includes('rm.rejectedKnocks'), 'reject_knock must persist rejectedKnocks');
  assert.ok(edgeRoomsSrc.includes('error: "lobby_rejected"'), 'rejected knock must return lobby_rejected');
});

await test('Bug #6 & #12: main.js guards async route() with routeGen and fixes Share Target selector; lobby removes dead global', () => {
  assert.ok(mainSrc.includes('let routeGen = 0'), 'main.js must track routeGen');
  assert.ok(mainSrc.includes('routeGen !== myRouteGen'), 'main.js must bail if route changed during import');
  assert.ok(mainSrc.includes('.wl-search-input'), 'Share Target must target .wl-search-input');
  assert.ok(!lobbySrc.includes('vortexSyncRoomProfile'), 'dead vortexSyncRoomProfile call must be removed');
});

await test('Bug #7: abr.js getAutoLevelCapping returns -1 on descending/non-ascending HLS manifests', () => {
  const ctrl = new AdaptiveQualityController();
  ctrl.setLevels([
    { height: 1080, width: 1920, bitrate: 4000000 },
    { height: 720, width: 1280, bitrate: 2000000 },
    { height: 480, width: 854, bitrate: 900000 },
  ]);
  assert.equal(ctrl.isAscendingHlsOrder(), false);
  ctrl.setLowBwMode(true);
  assert.equal(ctrl.getAutoLevelCapping(), -1);
});

await test('Bug #8: edge_extractors.js resolveTurkishCatalogStream bounds subrequests with AbortController', () => {
  const idx = edgeExtSrc.indexOf('export async function resolveTurkishCatalogStream');
  const slice = edgeExtSrc.slice(idx, idx + 4500);
  assert.ok(slice.includes('SUBREQ_HARD_CAP') && slice.includes('AbortController'), 'must bound subrequests with AbortController');
});

await test('Bug #9 & #10: edge_rooms.js allows co-host knock actions, checks D1 closed in DO._load, persists fallback knocks', () => {
  assert.ok(edgeRoomsSrc.includes('"approve_knock", "reject_knock"'), 'co-hosts must be allowed to approve/reject knocks');
  assert.ok(edgeRoomsSrc.includes('d1IsRoomClosed(this.env, roomId)'), 'DO._load must check D1 closed status');
  assert.ok(edgeRoomsSrc.includes('if (fbKnock.added)') && edgeRoomsSrc.includes('await d1PutRoom(env, roomId, rm)'), 'fallback knock must persist to D1');
});

await test('Bug #11: store.js writes cloudSynced: false first and flips true only after r?.ok', () => {
  const progStart = storeSrc.indexOf('export function saveWatchProgress');
  const favStart = storeSrc.indexOf('export function toggleFavoriteMedia');
  const progSlice = storeSrc.slice(progStart, favStart);
  assert.ok(progSlice.includes('cloudSynced: false') && progSlice.includes('if (!r?.ok) return;'), 'saveWatchProgress must confirm r?.ok before cloudSynced: true');
  const favSlice = storeSrc.slice(favStart, favStart + 4500);
  assert.ok(favSlice.includes('cloudSynced: false') && favSlice.includes('if (!r?.ok || exists) return;'), 'toggleFavoriteMedia must confirm r?.ok before cloudSynced: true');
});

console.log(`\n${passed}/9 tests passed`);
