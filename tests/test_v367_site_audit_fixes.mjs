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

const selectionSrc = read('static/js/views/selection.js');
const selectionKindsSrc = read('static/js/views/selection-kinds.js');
const voiceNoteSrc = read('static/js/voice-note.js');
const profileSrc = read('static/js/profile.js');
const voiceSrc = read('static/js/voice.js');
const html5Src = read('static/js/players/html5.js');
const controlsSrc = read('static/js/views/controls.js');
const syncSrc = read('static/js/sync.js');
const edgeRoomsSrc = read('workers/ha-gateway/edge_rooms.js');
const edgeAutoSrc = read('workers/ha-gateway/edge_autonomous.js');
const edgeStreamsSrc = read('workers/ha-gateway/edge_streams.js');

await test('Bug #1: Trending TV click calls openCatalogTvSeriesModal instead of undefined openTvSeriesModal', () => {
  const trendIdx = selectionSrc.indexOf('root.openTrending');
  assert.ok(trendIdx >= 0);
  const trendSlice = selectionSrc.slice(trendIdx, trendIdx + 3500);
  assert.ok(!trendSlice.includes('openTvSeriesModal('), 'openTvSeriesModal is not in scope in openTrending');
  assert.ok(trendSlice.includes('openCatalogTvSeriesModal(item, prov, pickSafe)'), 'must call openCatalogTvSeriesModal');
});

await test('Bug #2 & #10: voice-note enables cloned tracks & exports isAnyVoiceNotePlaying; profile DM poll uses it', () => {
  assert.ok(voiceNoteSrc.includes('ct.enabled = true'), 'cloned live tracks must be re-enabled for recording');
  assert.ok(voiceNoteSrc.includes('export function isAnyVoiceNotePlaying()'), 'must export isAnyVoiceNotePlaying');
  assert.ok(profileSrc.includes('isAnyVoiceNotePlaying()'), 'DM poll guard must check isAnyVoiceNotePlaying()');
});

await test('Bug #5, #7, #13, #18b: html5.js fixes setMedia->load, _authorizeInternalSeek, quality dedupe, state.mesh.media', () => {
  assert.ok(!html5Src.includes('this.setMedia('), 'Html5Adapter must not call nonexistent this.setMedia()');
  assert.ok(html5Src.includes('_authorizeInternalSeek(targetPos)'), 'Html5Adapter must define _authorizeInternalSeek');
  assert.ok(html5Src.includes('[?&]max_h='), 'normDedupeKey must include max_h');
  assert.ok(html5Src.includes('isRoomMediaPlaying(state?.mesh?.media)'), 'switchStreamSource must read state.mesh.media');
  assert.ok(!html5Src.includes('state?.room?.media'), 'stale state.room.media must be gone');
});

await test('Bug #11, #15, #7b: controls.js fixes sendChat, destroy() cleanup, episode room guard, A-B loop seek auth', () => {
  assert.ok(!controlsSrc.includes('actions.chat?.('), 'star-rating must not call nonexistent actions.chat');
  assert.ok(controlsSrc.includes('actions.sendChat?.('), 'star-rating must call actions.sendChat');
  assert.ok(controlsSrc.includes("window.removeEventListener('keyup', onKeyUp)"), 'destroy() must remove keyup listener');
  assert.ok(controlsSrc.includes('clearTimeout(sleepTimerId)'), 'destroy() must clear sleepTimerId');
  assert.ok(controlsSrc.includes('host.adapter._authorizeInternalSeek?.(abLoopA)'), 'A-B loop must authorize internal seek');
  assert.ok(controlsSrc.includes("const startRoomId = state.mesh?.id || ''"), 'async episode handlers must guard room changes');
});

await test('Bug #18a: sync.js dead JUMP_DELTA guard replaced with abs <= 10.0', () => {
  assert.ok(syncSrc.includes('!stateChanged && delta < 0 && abs <= 10.0 && fwdBuf > 4.0'), 'must allow natural drift up to 10s ahead');
});

await test('Bug #17: selection-kinds.js loadMorePage applies passesAdvFilter', () => {
  assert.ok(selectionKindsSrc.includes('.filter(passesAdvFilter)'), 'loadMorePage must apply passesAdvFilter');
});

await test('Bug #6, #12, #19a: voice.js handles screen audio, _waFallbackGain, SFU destroy/deafen, micPending lock', () => {
  assert.ok(voiceSrc.includes('_screenAudioSender'), 'voice.js must attach/track screen-share audio sender');
  assert.ok(voiceSrc.includes('st._waFallbackGain.gain.value = (!this.inCall || this.deafened || val === 0) ? 0 : Math.min(2.0, val / 100)'), 'setPeerVolume must update _waFallbackGain');
  assert.ok(voiceSrc.includes('this.sfu?.disconnect?.()'), 'destroy() must disconnect SFU');
  assert.ok(voiceSrc.includes('this.sfu?._remoteAudioEls'), 'toggleDeafen() must mute SFU remote audio elements');
  const micIdx = voiceSrc.indexOf('async toggleMic(');
  const micSlice = voiceSrc.slice(micIdx, micIdx + 2000);
  assert.ok(micSlice.indexOf('this.micPending = true') >= 0 && micSlice.indexOf('this.micPending = true') < micSlice.indexOf('_waitIceReady'), 'micPending must be set before _waitIceReady');
});

await test('Bug #19b: profile.js oninput uses refreshLiveCardHeader without syncSocialState(true)', () => {
  assert.ok(profileSrc.includes('const refreshLiveCardHeader = ()'), 'must define lightweight refreshLiveCardHeader');
  assert.ok(profileSrc.includes("nameInp.addEventListener('input', refreshLiveCardHeader)"), 'nameInp must use refreshLiveCardHeader');
});

await test('Bug #3: edge_rooms.js eliminates triple chat media duplication and prunes rm.events', () => {
  assert.ok(!edgeRoomsSrc.includes('pushEv({ type: "chat", message: msg, ...msg })'), 'must not triple-duplicate chat media');
  assert.ok(edgeRoomsSrc.includes('pushEv({ type: "chat", message: evMsg })'), 'must push single message payload');
  assert.ok(edgeRoomsSrc.includes('inlineSnapCount > 4') && edgeRoomsSrc.includes('inlineAudioCount > 3'), 'must cap inline chat media');
});

await test('Bug #4, #14, #16: edge_autonomous.js durable vn:, TURN guard, handoff CSRF, uniform reset, EDGE_RES_CACHE_VER, d1Raw.found', () => {
  const ephSlice = edgeAutoSrc.slice(edgeAutoSrc.indexOf('function isEphemeralStoreKey'), edgeAutoSrc.indexOf('function getEdgeCacheDefault'));
  assert.ok(!ephSlice.includes('vn:'), 'vn: must be durable, not ephemeral');
  assert.ok(edgeAutoSrc.includes('const EDGE_RES_CACHE_VER = "v367"'), 'must define shared EDGE_RES_CACHE_VER');
  assert.ok(edgeAutoSrc.includes('if (rec.state && rec.state !== reqState)'), 'handoff-exchange must enforce rec.state even when reqState is omitted');
  assert.ok(!edgeAutoSrc.includes('d1Raw?.ok'), 'd1KvGet returns .found, not .ok');
  assert.ok(edgeAutoSrc.includes('d1Raw?.found && d1Raw.value'), 'notifications must check d1Raw?.found');
  assert.ok(edgeAutoSrc.includes('ice:${ipHash}:${bucket}'), 'TURN ice-servers must be rate-limited & gated');
});

await test('Bug #8, #9, #14b: edge_streams.js fixes br= inflight key, tsp= cache isolation, Animecix season fallback, translate subreq cap', () => {
  assert.ok(edgeStreamsSrc.includes('const inflightKey = br ? `${target}|br=${br}` : target'), 'must include br= in inflightKey');
  assert.ok(edgeStreamsSrc.includes('&tsp=${encodeURIComponent(tspRaw.slice(0, 80))}'), 'segCacheKey must isolate tsp=');
  assert.ok(!edgeStreamsSrc.includes('seCandidates.push([s - 1, e], [s + 1, e])'), 'must not silently play wrong season in Animecix');
  assert.ok(edgeStreamsSrc.includes('SUBREQ_CAP = 28'), 'translateVttCues must cap subrequests');
});

console.log(`\n${passed}/11 tests passed`);
