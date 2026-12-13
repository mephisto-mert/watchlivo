import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  adaptMasterM3u8Variants,
  applyMasterAudioPreference,
  buildEdgeAudioTracks,
} from '../workers/ha-gateway/edge_streams.js';
import {
  detectM3u8AudioLangs,
} from '../workers/ha-gateway/edge_extractors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('v364 detectM3u8AudioLangs rejects Türkçe Altyazılı as TR dub and detects concatenated/URI hints', () => {
  const fakeSubM3u8 = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="en",NAME="Türkçe Altyazılı",DEFAULT=YES,URI="en.m3u8"',
  ].join('\n');
  const subDet = detectM3u8AudioLangs(fakeSubM3u8);
  assert.equal(subDet.hasTr, false, 'Türkçe Altyazılı audio label must not be classified as TR dub');
  assert.equal(subDet.hasOrig, true);

  const concatM3u8 = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="und",NAME="TürkçeDublaj",DEFAULT=NO,URI="audio_tr.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="en",NAME="English",DEFAULT=YES,URI="audio_en.m3u8"',
  ].join('\n');
  const concatDet = detectM3u8AudioLangs(concatM3u8);
  assert.equal(concatDet.hasTr, true);
  assert.equal(concatDet.hasOrig, true);
  assert.deepEqual(concatDet.langs, ['tr', 'en']);
});

test('v364 applyMasterAudioPreference sets AUTOSELECT=NO on non-winners, promotes TR on empty aud, handles quoted DEFAULT', () => {
  const lines = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="en",NAME="English",DEFAULT="YES",AUTOSELECT="YES",URI="en.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="tr",NAME="Türkçe",DEFAULT="NO",AUTOSELECT="YES",URI="tr.m3u8"',
  ];

  const trOut = applyMasterAudioPreference(lines, 'tr');
  const trLine = trOut.find((l) => l.includes('LANGUAGE="tr"'));
  const enLine = trOut.find((l) => l.includes('LANGUAGE="en"'));
  assert.ok(trLine.includes('DEFAULT=YES') && trLine.includes('AUTOSELECT=YES'));
  assert.ok(enLine.includes('DEFAULT=NO') && enLine.includes('AUTOSELECT=NO'), 'Loser must get AUTOSELECT=NO for AVPlayer');

  const emptyOut = applyMasterAudioPreference(lines, '');
  const emptyTr = emptyOut.find((l) => l.includes('LANGUAGE="tr"'));
  const emptyEn = emptyOut.find((l) => l.includes('LANGUAGE="en"'));
  assert.ok(emptyTr.includes('DEFAULT=YES') && emptyTr.includes('AUTOSELECT=YES'), 'Empty aud must prefer TR when present');
  assert.ok(emptyEn.includes('DEFAULT=NO') && emptyEn.includes('AUTOSELECT=NO'));

  const origOut = applyMasterAudioPreference(lines, 'orig');
  const origTr = origOut.find((l) => l.includes('LANGUAGE="tr"'));
  const origEn = origOut.find((l) => l.includes('LANGUAGE="en"'));
  assert.ok(origEn.includes('DEFAULT=YES') && origEn.includes('AUTOSELECT=YES'));
  assert.ok(origTr.includes('DEFAULT=NO') && origTr.includes('AUTOSELECT=NO'));
});

test('v364 adaptMasterM3u8Variants preserves separate AUDIO groups sharing same video sid', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud_en",LANGUAGE="en",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="/api/rave/stream?sid=a1&ext=.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud_tr",LANGUAGE="tr",NAME="Türkçe",DEFAULT=NO,AUTOSELECT=YES,URI="/api/rave/stream?sid=a2&ext=.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,AUDIO="aud_en"',
    '/api/rave/stream?sid=SAME_VID&ext=.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,AUDIO="aud_tr"',
    '/api/rave/stream?sid=SAME_VID&ext=.m3u8',
  ];
  const adaptedTr = adaptMasterM3u8Variants(master, { aud: 'tr' });
  assert.ok(adaptedTr.body.includes('GROUP-ID="aud_tr"'), 'TR audio group must survive variant dedup');
  assert.ok(!adaptedTr.body.includes('AUDIO="aud_en"'), 'aud=tr must select the aud_tr variant group');

  const adaptedOrig = adaptMasterM3u8Variants(master, { aud: 'orig' });
  assert.ok(adaptedOrig.body.includes('GROUP-ID="aud_en"'));
  assert.ok(!adaptedOrig.body.includes('AUDIO="aud_tr"'));
});

test('v364 buildEdgeAudioTracks appends aud=tr on tr-dub HLS tracks and ignores Çoklu Ses fallback label', () => {
  const fakeMulti = [
    { id: 'srv-1', label: '📡 DiziyouNet · Çoklu Ses (HD HLS)', url: '/api/rave/stream?sid=x&ext=.m3u8', audioLangs: [] },
  ];
  const tracksFake = buildEdgeAudioTracks(fakeMulti, '/api/rave/stream?sid=x&ext=.m3u8', 'en');
  assert.equal(tracksFake.some((t) => t.id === 'tr-dub'), false, 'Empty audioLangs + Çoklu Ses must not fabricate tr-dub');

  const splitSrvs = [
    { id: 'srv-1', label: '📡 SezonlukDizi · Türkçe Dublaj (HD HLS)', url: '/api/rave/stream?sid=dub1&ext=.m3u8', audioLangs: ['tr'] },
    { id: 'srv-2', label: '📡 SezonlukDizi · Türkçe Altyazılı / Orijinal (HD HLS)', url: '/api/rave/stream?sid=sub1&ext=.m3u8', audioLangs: ['orig'] },
  ];
  const tracksSplit = buildEdgeAudioTracks(splitSrvs, splitSrvs[0].url, 'en');
  const trT = tracksSplit.find((t) => t.id === 'tr-dub');
  assert.ok(trT && trT.url.includes('&aud=tr'), 'tr-dub HLS track must include aud=tr');
});

test('v364 edge_extractors.js & edge_autonomous.js invariants for SezonlukDizi, ÇizgiMax, SinemaCC, and cache key', () => {
  const extSrc = fs.readFileSync(path.join(ROOT, 'workers/ha-gateway/edge_extractors.js'), 'utf8');
  assert.ok(extSrc.includes('epInfo.dubDil') && extSrc.includes('epInfo.hasDubTab'), 'SezonlukDizi must parse #dilsec data-dil tabs');
  assert.ok(!extSrc.includes('fetchAlts("1"), fetchAlts("0")'), 'SezonlukDizi inverted hardcoded dil=1/0 must be gone');
  assert.ok(!extSrc.includes('pageLooksDub'), 'SinemaCC global pageLooksDub header regex must be removed');
  assert.ok(extSrc.indexOf('serversByLang') < extSrc.indexOf('var\\s+servers\\s*='), 'ÇizgiMax must parse serversByLang before var servers');

  const autoSrc = fs.readFileSync(path.join(ROOT, 'workers/ha-gateway/edge_autonomous.js'), 'utf8');
  assert.ok(/\/__wl_edge_cache__\/(?:v36[4-9]|\$\{EDGE_RES_CACHE_VER\})\/res\?/.test(autoSrc) && (!autoSrc.includes('EDGE_RES_CACHE_VER') || /EDGE_RES_CACHE_VER\s*=\s*["']v36[4-9]["']/.test(autoSrc)), 'resolve-catalog edge cache key must be bumped >= v364');
});

test('v364 client audio selector invariants in subtitles.js, html5.js, selection-kinds.js, and mesh.js', () => {
  const subSrc = fs.readFileSync(path.join(ROOT, 'static/js/players/subtitles.js'), 'utf8');
  assert.ok(subSrc.includes('_canonAudioUrl(u)'), 'subtitles.js must define _canonAudioUrl');
  const mergeHlsBlock = subSrc.slice(subSrc.indexOf('mergeHlsAudioTracks(hlsTracks)'), subSrc.indexOf('mergeNativeAudioTracks(nativeTracks)'));
  assert.ok(mergeHlsBlock.includes('const seq = this._mediaSeq;'), 'mergeHlsAudioTracks must declare seq before setTimeout');
  const mergeNatBlock = subSrc.slice(subSrc.indexOf('mergeNativeAudioTracks(nativeTracks)'), subSrc.indexOf('_applyNativeAudioSelection()'));
  assert.ok(mergeNatBlock.includes('const seq = this._mediaSeq;'), 'mergeNativeAudioTracks must declare seq before setTimeout');

  const html5Src = fs.readFileSync(path.join(ROOT, 'static/js/players/html5.js'), 'utf8');
  assert.ok(html5Src.includes('this.subs?.resetStreamAudioBindings?.()'), 'loadCandidateUrl must reset stale audio bindings on fallback');
  assert.equal((html5Src.match(/alts\[nativeAltIdx\+\+\]/g) || []).length <= 2, true, 'Fallback paths must route through popNextFallbackAlt()');

  const skSrc = fs.readFileSync(path.join(ROOT, 'static/js/views/selection-kinds.js'), 'utf8');
  assert.ok(skSrc.includes('delete copy.hlsIndex'), '_resolveMemCache must strip mutable hlsIndex/nativeIndex');

  const meshSrc = fs.readFileSync(path.join(ROOT, 'static/js/views/mesh.js'), 'utf8');
  assert.ok(meshSrc.includes("'proxy_segs', 'aud'") || meshSrc.includes("proxy_segs|aud"), 'mesh.js canonicalStreamUrl must strip aud');
});
