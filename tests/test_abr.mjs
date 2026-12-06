import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AdaptiveQualityController,
  buildHlsAbrConfig,
  withEdgeAbrParams,
} from '../static/js/players/abr.js';
import { adaptMasterM3u8Variants, applyMasterAudioPreference, buildEdgeAudioTracks } from '../workers/ha-gateway/edge_streams.js';
import { extractDizipalRest, mergeResolvedResults } from '../workers/ha-gateway/edge_extractors.js';
import { SyncEngine } from '../static/js/sync.js';

const MOCK_LEVELS = [
  { width: 640, height: 360, bitrate: 800_000 },
  { width: 854, height: 480, bitrate: 1_400_000 },
  { width: 1280, height: 720, bitrate: 2_800_000 },
  { width: 1920, height: 1080, bitrate: 5_200_000 },
];

test('buildHlsAbrConfig adapts startLevel, timeouts, and EWMA conservatively on slow mountain mobile networks', () => {
  const slowCfg = buildHlsAbrConfig({
    isMobileScreen: true,
    netSnap: { effectiveType: '2g', downlinkMbps: 0.6, rttMs: 750, saveData: false, lowBwPref: false, rememberedBps: 0, isVerySlow: true, isSlow: true, isFast: false },
  });
  assert.equal(slowCfg.startLevel, 0);
  assert.ok(slowCfg.abrEwmaDefaultEstimate <= 550_000);
  assert.equal(slowCfg.fragLoadingTimeOut, 12000);
  assert.ok(slowCfg.abrBandWidthUpFactor <= 0.55);

  const fastCfg = buildHlsAbrConfig({
    isMobileScreen: false,
    netSnap: { effectiveType: '4g', downlinkMbps: 25, rttMs: 40, saveData: false, lowBwPref: false, rememberedBps: 0, isVerySlow: false, isSlow: false, isFast: true },
  });
  assert.equal(fastCfg.startLevel, -1);
  assert.ok(fastCfg.abrEwmaDefaultEstimate >= 2_000_000);
  assert.equal(fastCfg.progressive, false, 'v244 disables progressive chunk streaming to prevent cloaked TS fragParsingError freezes');
  assert.ok(fastCfg.maxBufferSize >= 100_000_000, 'Desktop buffer size must accommodate large opening keyframes');
  assert.ok(fastCfg.fragLoadingMaxRetry >= 4, 'Fragment retries must survive transient CDN blips');
  assert.equal(slowCfg.progressive, false);
  assert.ok(slowCfg.maxBufferSize >= 50_000_000, 'Mobile buffer size must hold multi-MB segments without thrashing');
  assert.equal(slowCfg.stretchShortVideoTrack, false, 'v292 disables stretchShortVideoTrack to stop segment-seam video freezes');
  assert.ok(slowCfg.maxAudioFramesDrift <= 2, 'v292 keeps tight A/V PTS lock to prevent audio-ahead desync');
  assert.ok(slowCfg.maxMaxBufferLength <= 45, 'v292 caps mobile buffer length to prevent MSE quota eviction');
  assert.ok(fastCfg.maxBufferHole >= 1.0, 'v293 tolerates >=1.0s Turkish HLS segment-seam PTS gaps without freezing at 4.88s');
  assert.ok(fastCfg.nudgeOffset * fastCfg.nudgeMaxRetry >= 1.4, 'v293 gives >=1.4s total stall nudge reach across PTS seams');
});

test('AdaptiveQualityController downshifts immediately on stall/timeout and smoothly recovers back to HD when speed returns', () => {
  let t = 1_000_000;
  const abr = new AdaptiveQualityController({
    isMobileScreen: false,
    netSnap: { effectiveType: '4g', downlinkMbps: 10, rttMs: 50, saveData: false, lowBwPref: false, rememberedBps: 0, isVerySlow: false, isSlow: false, isFast: true },
  });
  const initCap = abr.setLevels(MOCK_LEVELS, { now: t, netSnap: { isVerySlow: false, isSlow: false, isFast: true, saveData: false } });
  assert.equal(initCap, 3); // 1080p allowed initially on fast link

  // Signal suddenly collapses in the mountains -> severe stall with near-empty buffer
  t += 5000;
  const down1 = abr.handleStall({ reason: 'timeout', bufAheadSec: 0.4, currentHlsLevel: 3, now: t });
  assert.equal(down1.changed, true);
  assert.equal(down1.direction, 'down');
  assert.equal(down1.targetHlsIndex, 1); // dropped 2 tiers (1080p -> 480p)
  assert.equal(down1.abortCurrent, true);

  // Another stall quickly -> drops all the way to 360p (lowest)
  t += 4000;
  const down2 = abr.handleStall({ reason: 'stall', bufAheadSec: 0.5, currentHlsLevel: 1, now: t });
  assert.equal(down2.changed, true);
  assert.equal(down2.targetHlsIndex, 0); // 360p

  // During cooldown, even a fast burst does NOT yo-yo back up
  t += 5000;
  for (let i = 0; i < 4; i += 1) {
    abr.recordFragmentLoad({ bytes: 1_500_000, durationMs: 1000, now: t + i * 500 }); // 12 Mbps
  }
  const blockedUp = abr.evaluateTick({ now: t + 3000, playing: true, bufAheadSec: 18, currentHlsLevel: 0, hlsBwEstimate: 10_000_000 });
  assert.equal(blockedUp.changed, false);

  // After cooldown + sustained smooth playback + full buffer + strong throughput -> climbs smoothly 360p -> 480p -> 720p -> 1080p
  t += 35_000;
  for (let i = 0; i < 6; i += 1) {
    abr.recordFragmentLoad({ bytes: 2_000_000, durationMs: 1200, now: t + i * 1000 }); // ~13.3 Mbps
  }
  const up1 = abr.evaluateTick({ now: t + 6000, playing: true, bufAheadSec: 18, currentHlsLevel: 0, hlsBwEstimate: 12_000_000 });
  assert.equal(up1.changed, true);
  assert.equal(up1.direction, 'up');
  assert.equal(up1.targetHlsIndex, 1); // 480p

  const up2 = abr.evaluateTick({ now: t + 16_000, playing: true, bufAheadSec: 20, currentHlsLevel: 1, hlsBwEstimate: 12_000_000 });
  assert.equal(up2.changed, true);
  assert.equal(up2.targetHlsIndex, 2); // 720p

  const up3 = abr.evaluateTick({ now: t + 26_000, playing: true, bufAheadSec: 20, currentHlsLevel: 2, hlsBwEstimate: 12_000_000 });
  assert.equal(up3.changed, true);
  assert.equal(up3.targetHlsIndex, 3); // 1080p restored!
});

test('AdaptiveQualityController proactively downshifts on draining buffer, respects manual lock, and handles bogus identical bitrates', () => {
  let t = 2_000_000;
  const bogusLevels = [
    { width: 1920, height: 1080, bitrate: 2_000_000 },
    { width: 854, height: 480, bitrate: 2_000_000 },
    { width: 1280, height: 720, bitrate: 2_000_000 },
  ];
  const abr = new AdaptiveQualityController({ isMobileScreen: false });
  abr.setLevels(bogusLevels, { now: t, netSnap: { isVerySlow: false, isSlow: false, isFast: true, saveData: false } });
  // Ladder must sort 480p (idx 1) < 720p (idx 2) < 1080p (idx 0)
  assert.deepEqual(abr.ladder.map((l) => l.height), [480, 720, 1080]);

  // Feed slow 1.1 Mbps fragments while playing 1080p with draining buffer (3.1s) -> proactive downshift BEFORE freeze
  t += 6000;
  for (let i = 0; i < 4; i += 1) {
    abr.recordFragmentLoad({ bytes: 140_000, durationMs: 1000, now: t + i * 200 });
  }
  const proactive = abr.evaluateTick({ now: t + 1000, playing: true, bufAheadSec: 3.1, currentHlsLevel: 0, hlsBwEstimate: 1_100_000 });
  assert.equal(proactive.changed, true);
  assert.equal(proactive.direction, 'down');
  assert.equal(proactive.targetHlsIndex, 2); // 720p

  // Manual user lock freezes ABR completely until Auto is re-selected
  abr.setManualLevel(0);
  const locked = abr.handleStall({ reason: 'timeout', bufAheadSec: 0.2, currentHlsLevel: 0, now: t + 3000 });
  assert.equal(locked.changed, false);

  abr.setAutoMode(t + 4000);
  const unlocked = abr.handleStall({ reason: 'timeout', bufAheadSec: 0.2, currentHlsLevel: 0, now: t + 5000 });
  assert.equal(unlocked.changed, true);
  assert.equal(unlocked.direction, 'down');
});

test('edge_streams adaptMasterM3u8Variants filters maxHeight, orders lowStart first for iOS AVPlayer, and preserves #EXT-X-MEDIA', () => {
  const sampleMaster = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Türkçe",URI="/api/rave/stream?sid=aud_tr"',
    '#EXT-X-STREAM-INF:BANDWIDTH=5500000,RESOLUTION=1920x1080,AUDIO="aud"',
    '/api/rave/stream?sid=1080',
    '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,AUDIO="aud"',
    '/api/rave/stream?sid=720',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480,AUDIO="aud"',
    '/api/rave/stream?sid=480',
    '#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=640x360,AUDIO="aud"',
    '/api/rave/stream?sid=360',
  ];

  // 1. lowStart=true keeps ALL 4 variants (so Apple AVPlayer can ramp up to 1080p) but puts 360p FIRST!
  const lowOrdered = adaptMasterM3u8Variants(sampleMaster, { maxHeight: 0, lowStart: true });
  assert.deepEqual(lowOrdered.heights, [360, 480, 720, 1080]);
  assert.ok(lowOrdered.body.includes('#EXT-X-MEDIA:TYPE=AUDIO'));
  const idx360 = lowOrdered.body.indexOf('sid=360');
  const idx1080 = lowOrdered.body.indexOf('sid=1080');
  assert.ok(idx360 > 0 && idx1080 > idx360);

  // 2. maxHeight=480 filters out 720p/1080p while keeping 360p and 480p
  const capped = adaptMasterM3u8Variants(sampleMaster, { maxHeight: 480, lowStart: true });
  assert.ok(capped.body.includes('sid=360'));
  assert.ok(capped.body.includes('sid=480'));
  assert.ok(!capped.body.includes('sid=720'));
  assert.ok(!capped.body.includes('sid=1080'));

  // 3. Requesting maxHeight=240 never returns an empty playlist (keeps 360p lowest fallback)
  const fallback = adaptMasterM3u8Variants(sampleMaster, { maxHeight: 240, lowStart: true });
  assert.ok(fallback.body.includes('sid=360'));

  // 4. Fake ABR aliases (e.g. Diziyou 480p/720p pointing to identical 1080p sid) deduplicate to honest 1080p only
  const fakeDiziyou = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=854x480',
    '/api/rave/stream?sid=SAME1080&sig=a&ext=.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1600000,RESOLUTION=1280x720',
    '/api/rave/stream?sid=SAME1080&sig=a&ext=.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3600000,RESOLUTION=1920x1080',
    '/api/rave/stream?sid=SAME1080&sig=a&ext=.m3u8',
  ];
  const deduped = adaptMasterM3u8Variants(fakeDiziyou, { maxHeight: 0, lowStart: true });
  assert.deepEqual(deduped.heights, [1080]);
  assert.equal((deduped.body.match(/#EXT-X-STREAM-INF/g) || []).length, 1);
  assert.ok(deduped.body.includes('RESOLUTION=1920x1080'));

  // 5. URL helper cleanly adds/removes params on edge stream URLs and leaves external URLs untouched
  assert.equal(
    withEdgeAbrParams('/api/rave/stream?sid=abc&ext=.m3u8', { maxHeight: 480, lowStart: true }),
    '/api/rave/stream?sid=abc&ext=.m3u8&max_h=480&abr_low=1',
  );
  assert.equal(
    withEdgeAbrParams('https://cdn.example.com/master.m3u8', { maxHeight: 480, lowStart: true }),
    'https://cdn.example.com/master.m3u8',
  );
});

test('SyncEngine defers aggressive guest hard-seek during active ABR quality-downshift grace window', () => {
  let seeks = 0;
  const nowPerf = performance.now();
  const mockAdapter = {
    caps: { seek: true, rate: true },
    abrGraceUntil: nowPerf + 8000,
    video: { readyState: 4, seeking: false, ended: false },
    getTime: () => 100.0,
    getDuration: () => 3600,
    getRate: () => 1.0,
    setRate: () => {},
    isPaused: () => false,
    isBuffering: () => false,
    isBuffered: () => false,
    getBuffered: () => 104,
    seek: () => { seeks += 1; },
  };
  const mockMedia = {
    provider: 'hls',
    url: '/api/rave/stream?sid=test',
    meshStateStatus: 'PLAYING',
    meshStatePosition: 108.5, // 8.5s ahead (> JUMP_DELTA 5.5s, < 14s ABR grace threshold)
    meshStateUpdatedAt: Date.now() / 1000,
    meshStatePlaybackSpeed: 1,
  };
  const engine = new SyncEngine({
    getMedia: () => mockMedia,
    getAdapter: () => mockAdapter,
    isLeader: () => false,
    onStatus: () => {},
  });
  engine.enabled = true;
  engine.didInitialSync = true;
  engine.mediaIdSig = 'hls||/api/rave/stream?sid=test|1|1';
  engine.lastStatus = 'PLAYING';
  engine.lastExpected = 108.5;
  engine.lastStepAt = nowPerf - 500;
  engine.step();
  assert.equal(seeks, 0, 'SyncEngine must not hard-seek and wipe freshly downshifted guest buffer during ABR grace window');
});

test('v286 Turkish Dublaj: extractDizipalRest parses Montana 1080p dual audio + VTT subs, rejects German-only, and outranks Vidzee', async () => {
  // 1. applyMasterAudioPreference never leaves German `de` as DEFAULT=YES when English or Turkish exists
  const deEnLines = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="de",NAME="Almanca",DEFAULT=YES,AUTOSELECT=YES,URI="audio-0.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="en",NAME="İngilizce",DEFAULT=NO,AUTOSELECT=NO,URI="audio-1.m3u8"',
  ];
  const fixedDefault = applyMasterAudioPreference(deEnLines, '');
  const deLine = fixedDefault.find((l) => l.includes('LANGUAGE="de"'));
  const enLine = fixedDefault.find((l) => l.includes('LANGUAGE="en"'));
  assert.ok(deLine.includes('DEFAULT=NO'), 'German track must be demoted from DEFAULT=YES');
  assert.ok(enLine.includes('DEFAULT=YES'), 'English track must be promoted to DEFAULT=YES');

  // 2. extractDizipalRest resolves Sürekli Dizi dual TR+EN + embedded VTT subtitle
  const mockFetch = async (targetUrl) => {
    const u = String(targetUrl);
    if (u.includes('/search?q=')) {
      return {
        resp: new Response(JSON.stringify({
          results: [{ title: 'Sürekli Dizi', slug: 'surekli-dizi', year: 2010, type: 'dizi', url: 'https://dizipal1.rest/dizi/surekli-dizi' }],
        }), { status: 200 }),
        finalUrl: u,
      };
    }
    if (u.endsWith('/1-sezon/1-bolum')) {
      return {
        resp: new Response('<iframe src="https://vod.mntplayer.com:8443/ep/abc/1"></iframe>', { status: 200 }),
        finalUrl: u,
      };
    }
    if (u.includes('vod.mntplayer.com:8443/ep/')) {
      return {
        resp: new Response('<div id="player" data-src="/p/tok1/master.m3u8"></div>', { status: 200 }),
        finalUrl: u,
      };
    }
    if (u.endsWith('/master.m3u8')) {
      return {
        resp: new Response([
          '#EXTM3U',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="tr",NAME="Türkçe",DEFAULT=YES,AUTOSELECT=YES,URI="audio-0.m3u8"',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="en",NAME="İngilizce",DEFAULT=NO,AUTOSELECT=NO,URI="audio-1.m3u8"',
          '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="tr",NAME="Türkçe",DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI="subs-0.m3u8"',
          '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,AUDIO="aud"',
          'video.m3u8',
        ].join('\n'), { status: 200 }),
        finalUrl: u,
      };
    }
    if (u.endsWith('/subs-0.m3u8')) {
      return {
        resp: new Response('#EXTM3U\n#EXTINF:680,\nsubs-0.vtt\n#EXT-X-ENDLIST\n', { status: 200 }),
        finalUrl: u,
      };
    }
    return { resp: new Response('Not Found', { status: 404 }), finalUrl: u };
  };

  const dpRes = await extractDizipalRest(
    { title: 'Sürekli Dizi', displayTitle: 'Sürekli Dizi', originalTitle: 'Regular Show', year: '2010', mtype: 'tv', s: 1, e: 1 },
    mockFetch,
  );
  assert.ok(dpRes && dpRes.url === 'https://vod.mntplayer.com:8443/p/tok1/master.m3u8');
  assert.deepEqual(dpRes.streams[0].audioLangs, ['tr', 'en']);
  assert.equal(dpRes.subs.length, 1);
  assert.equal(dpRes.subs[0].url, 'https://vod.mntplayer.com:8443/p/tok1/subs-0.vtt');

  // 3. mergeResolvedResults ranks dizipal_rest TR-only (Gumball) above Vidzee and buildEdgeAudioTracks pairs both
  const merged = mergeResolvedResults([
    { url: 'https://planetaryodyssey.xyz/v/1/master.m3u8', referer: 'https://player.vidzee.wtf/', streams: [{ url: 'https://planetaryodyssey.xyz/v/1/master.m3u8', audioLangs: ['orig'], source: 'vidzee', tag: 'hls_vidzee', label: 'Vidzee' }], subs: [] },
    { url: 'https://vod.mntplayer.com:8443/p/gb/master.m3u8', referer: 'https://vod.mntplayer.com:8443/', streams: [{ url: 'https://vod.mntplayer.com:8443/p/gb/master.m3u8', audioLangs: ['tr'], source: 'dizipal_rest', tag: 'hls_dizipal_rest', label: 'Dizipal · Türkçe Dublaj' }], subs: [] },
  ]);
  assert.equal(merged.streams[0].source, 'dizipal_rest', 'TR-dub dizipal_rest must outrank EN-only vidzee');
  const tracks = buildEdgeAudioTracks(merged.streams, merged.streams[0].url, 'en');
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].id, 'tr-dub');
  assert.equal(tracks[1].id, 'orig');

  // 4. German-only Montana film (e.g. Shrek tagged LANGUAGE="de") is strictly rejected
  const mockGermanOnly = async (targetUrl) => {
    const u = String(targetUrl);
    if (u.includes('/search?q=')) {
      return { resp: new Response(JSON.stringify({ results: [{ title: 'Shrek', slug: 'shrek', year: 2001, type: 'film', url: 'https://dizipal1.rest/film/shrek' }] }), { status: 200 }), finalUrl: u };
    }
    if (u.endsWith('/film/shrek')) return { resp: new Response('<iframe src="https://vod.mntplayer.com:8443/movie/a/1"></iframe>', { status: 200 }), finalUrl: u };
    if (u.includes('/movie/a/1')) return { resp: new Response('<div data-src="/p/de1/master.m3u8"></div>', { status: 200 }), finalUrl: u };
    if (u.endsWith('/master.m3u8')) {
      return { resp: new Response('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="de",NAME="Almanca",DEFAULT=YES,URI="audio-0.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\nvideo.m3u8', { status: 200 }), finalUrl: u };
    }
    return { resp: new Response('Not Found', { status: 404 }), finalUrl: u };
  };
  const deRes = await extractDizipalRest({ title: 'Shrek', originalTitle: 'Shrek', year: '2001', mtype: 'movie' }, mockGermanOnly);
  assert.equal(deRes, null, 'German-only Montana film must return null');
});

test('v301 ABR: fake-low CDN BANDWIDTH on 1080p is floored and proactive downshift triggers early at buf < 7.5s', () => {
  const abr = new AdaptiveQualityController({
    isMobileScreen: false,
    netSnap: { effectiveType: '4g', downlinkMbps: 10, rttMs: 40, isFast: true, isSlow: false, isVerySlow: false },
  });
  // Upstream CDN lies and labels 1080p as 1.5 Mbps while real 1080p needs ~5.2 Mbps (floored to >= 3.74 Mbps)
  const fakeLowLevels = [
    { width: 854, height: 480, bitrate: 700_000 },
    { width: 1280, height: 720, bitrate: 1_100_000 },
    { width: 1920, height: 1080, bitrate: 1_500_000 },
  ];
  const t0 = 500_000;
  abr.setLevels(fakeLowLevels, { now: t0 });
  // User speed drops to 3.0 Mbps and buffer drains to 6.0s (< 7.5s)
  abr.fastEwmaBps = 3_000_000;
  abr.slowEwmaBps = 3_000_000;
  const down = abr.evaluateTick({ now: t0 + 6000, playing: true, bufAheadSec: 6.0, currentHlsLevel: 2, hlsBwEstimate: 3_000_000 });
  assert.equal(down.changed, true, 'Must proactively downshift before buffer empties even with fake-low 1080p BANDWIDTH');
  assert.equal(down.direction, 'down');
  assert.equal(down.targetHlsIndex, 1, 'Should step down from 1080p (idx 2) to 720p (idx 1)');
});

test('v306 long-movie resilience: tight MSE buffers, fast frag timeout, no dead audioStreamController calls, and universal edge retries', async () => {
  const fs = await import('node:fs');
  const fastDesktop = buildHlsAbrConfig({
    isMobileScreen: false,
    netSnap: { effectiveType: '4g', downlinkMbps: 25, rttMs: 40, saveData: false, lowBwPref: false, rememberedBps: 0, isVerySlow: false, isSlow: false, isFast: true },
  });
  const mobileCfg = buildHlsAbrConfig({
    isMobileScreen: true,
    netSnap: { effectiveType: '4g', downlinkMbps: 10, rttMs: 60, saveData: false, lowBwPref: false, rememberedBps: 0, isVerySlow: false, isSlow: false, isFast: true },
  });
  assert.ok(fastDesktop.maxMaxBufferLength <= 48, 'Desktop maxMaxBufferLength capped to avoid 3h movie MSE quota evictions');
  assert.ok(fastDesktop.backBufferLength <= 12, 'Desktop backBufferLength trimmed for long 1080p movies');
  assert.ok(mobileCfg.maxMaxBufferLength <= 36, 'Mobile maxMaxBufferLength capped for long movies');
  assert.ok(fastDesktop.fragLoadingTimeOut <= 16000, 'Desktop fragLoadingTimeOut capped at 16s to avoid 100s+ dead-CDN hangs');
  assert.ok(fastDesktop.maxBufferHole >= 1.2, 'maxBufferHole >= 1.2s tolerates long-movie segment-seam PTS gaps');

  const html5Src = fs.readFileSync(new URL('../static/js/players/html5.js', import.meta.url), 'utf8');
  assert.equal(html5Src.includes('audioStreamController?.startLoad'), false, 'Dead hls.audioStreamController.startLoad() no-op must be removed');
  assert.ok(html5Src.includes('isQuotaOrFullErr'), 'Proactive MSE QuotaExceededError / bufferFullError back-buffer flush must exist');
  assert.ok(html5Src.includes('decoderAudioDead'), 'Continuous decoded audio byte watchdog must detect silent audio while video plays');
  assert.ok(html5Src.includes('getDecodedVideoFrames'), 'Video-freeze detector must support both getVideoPlaybackQuality and webkitDecodedFrameCount');
  assert.ok(html5Src.includes('consecutiveMidStalls >= 10'), 'Total-freeze recovery must escalate within ~20s instead of waiting 45s');
  assert.ok(html5Src.includes('isStuckSeek'), 'v307 stuck-seek guard must prevent hung CDN seeks from blinding playbackWatchdog');
  assert.ok(html5Src.includes('popNextFallbackAlt'), 'v307 failover must skip same-sid dead mirrors before trying audio variants');

  const edgeStreamsSrc = fs.readFileSync(new URL('../workers/ha-gateway/edge_streams.js', import.meta.url), 'utf8');
  assert.ok(edgeStreamsSrc.includes('isTransientSegErr'), 'Edge stream proxy must retry transient 429/5xx across all HLS movie CDNs');

  // v308: iOS AVPlayer monolithic VTT subtitle buffer-bar poison prevention + no_sub=1 stripping
  const subMaster = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",LANGUAGE="tr",NAME="Türkçe",DEFAULT=YES,AUTOSELECT=YES,URI="/api/rave/stream?sid=aud_tr"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="tr",NAME="Türkçe",DEFAULT=YES,AUTOSELECT=YES,URI="/api/rave/stream?sid=sub_tr"',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,AUDIO="audio",SUBTITLES="subs"',
    '/api/rave/stream?sid=vid_720',
  ];
  const defSub = adaptMasterM3u8Variants(subMaster, { stripSubtitles: false });
  assert.ok(defSub.body.includes('TYPE=SUBTITLES') && defSub.body.includes('DEFAULT=NO,AUTOSELECT=NO'), 'Default master must disable auto-selected subtitle renditions');
  const iosStripped = adaptMasterM3u8Variants(subMaster, { stripSubtitles: true });
  assert.equal(iosStripped.body.includes('TYPE=SUBTITLES'), false, 'no_sub=1 must strip #EXT-X-MEDIA:TYPE=SUBTITLES for iOS AVPlayer');
  assert.equal(iosStripped.body.includes('SUBTITLES="subs"'), false, 'no_sub=1 must strip SUBTITLES= attribute from #EXT-X-STREAM-INF');
  assert.ok(withEdgeAbrParams('/api/rave/stream?sid=abc&ext=.m3u8', { lowStart: true, noSub: true }).includes('no_sub=1'), 'withEdgeAbrParams must attach no_sub=1 for iOS Native HLS');
});
