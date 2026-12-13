import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function makeCues(count, startAt, step = 4, dur = 2.5) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const st = startAt + i * step;
    out.push({ idx: i, start: st, end: st + dur, maxEnd: st + dur, text: `Line ${i + 1}`, norm: `line ${i + 1}` });
  }
  return out;
}

const storageMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
};
globalThis.document = {
  fullscreenElement: null,
  webkitFullscreenElement: null,
  pictureInPictureElement: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  createElement: () => ({ dataset: {}, track: null, removeAttribute: () => {}, setAttribute: () => {} }),
};

const { SubtitleDubController } = await import('../static/js/players/subtitles.js');
const { formatStreamSubTracks } = await import('../workers/ha-gateway/edge_streams.js');

const edgeAutoSrc = fs.readFileSync(path.join(rootDir, 'workers/ha-gateway/edge_autonomous.js'), 'utf8');
const edgeStreamsSrc = fs.readFileSync(path.join(rootDir, 'workers/ha-gateway/edge_streams.js'), 'utf8');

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

await test('formatStreamSubTracks drops broken src-api URLs without file ID', () => {
  const res = formatStreamSubTracks([
    { lang: 'tr', url: 'https://dl.opensubtitles.org/en/download/src-api/', source: 'fansub' },
    { lang: 'tr', url: 'https://storage.diziyou.love/subtitles/10551/tr.vtt', source: 'diziyou_love' },
    { lang: 'en', url: 'https://ha.vixolity.com/sub/en.vtt', source: 'vidmody' },
  ], 'diziyou_love');
  assert.equal(res.length, 2);
  assert.equal(res[0].lang, 'tr');
  assert.ok(res[0].url.includes('diziyou.love'));
  assert.equal(res[1].source, 'vidmody');
  assert.ok(res[1].label.includes('Vidmody'));
});

await test('edge_autonomous uses subs:v5 duration-bucketed cache and WEB-DL > BluRay > DVD scoring', () => {
  assert.ok(edgeAutoSrc.includes('subs:v5:'), 'expected subs:v5 cache key');
  assert.ok(edgeAutoSrc.includes('durBucket'), 'expected duration bucket in cache key');
  assert.ok(edgeAutoSrc.includes('Math.floor(fullSpans.length * 0.4)'), 'expected 0.4 lower-median refSpanSec');
  assert.ok(edgeAutoSrc.includes('c.lastEndSec > reqDurSec + 8'), 'expected strict reqDurSec + 8 overrun penalty');
  assert.ok(edgeStreamsSrc.includes('synced: Boolean(srcSub?.synced)'), 'expected auto-tr to inherit stream synced flag');
  assert.ok(edgeStreamsSrc.includes('subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/'), 'expected OpenSubtitles subs5 fallback');
});

await test('SubtitleDubController _autoAlignWithStreamRef fixes +12s delayed OpenSubtitles track against stream-en', async () => {
  storageMap.clear();
  const adapter = {
    currentUrl: 'https://watchlivo.online/api/rave/stream?source=vidzee',
    video: { textTracks: [], querySelectorAll: () => [], querySelector: () => null },
    getTime: () => 20,
    getDuration: () => 660,
    events: {},
  };
  const ctrl = new SubtitleDubController(adapter);
  const streamEn = makeCues(40, 2.5, 16, 2.5); // starts at 2.5s, ends ~629s
  const osTrDelayed = makeCues(40, 14.5, 16, 2.5); // +12.0s late!

  ctrl.media = { tmdbId: '15260', mediaType: 'tv', season: 3, episode: 10, title: 'Adventure Time' };
  ctrl.subtitleTracks = [
    { id: 'os-tr-1', lang: 'tr', source: 'opensubtitles', url: 'https://sub.test/os-tr.vtt' },
    { id: 'stream-en', lang: 'en', source: 'vidzee', synced: true, url: 'https://sub.test/stream-en.vtt' },
  ];
  ctrl.cuesCache.set('https://sub.test/os-tr.vtt', { vtt: '', cues: osTrDelayed, failedAt: 0 });
  ctrl.cuesCache.set('https://sub.test/stream-en.vtt', { vtt: '', cues: streamEn, failedAt: 0 });

  await ctrl.setSubtitleTrack('os-tr-1', true);
  // Wait microtask for async _autoAlignWithStreamRef
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctrl.fpsScale, 1.0);
  assert.equal(ctrl.offsetSec, -12);
});

await test('SubtitleDubController _autoAlignWithStreamRef detects PAL 25fps vs 23.976fps scale + intro shift', async () => {
  storageMap.clear();
  const adapter = {
    currentUrl: 'https://watchlivo.online/api/rave/stream?source=dl_embed',
    video: { textTracks: [], querySelectorAll: () => [], querySelector: () => null },
    getTime: () => 100,
    getDuration: () => 2700,
    events: {},
  };
  const ctrl = new SubtitleDubController(adapter);
  const streamEn = makeCues(100, 10.0, 25.0, 2.0); // span ~2475s
  const osTrPal = makeCues(100, (10.0 * 1.042709) + 20.0, 25.0 * 1.042709, 2.0); // 1.042709x slower + 20s late

  ctrl.media = { tmdbId: '1396', mediaType: 'tv', season: 1, episode: 1, title: 'Breaking Bad' };
  ctrl.subtitleTracks = [
    { id: 'os-tr-1', lang: 'tr', source: 'opensubtitles', url: 'https://sub.test/pal.vtt' },
    { id: 'stream-en', lang: 'en', source: 'dl_embed', synced: true, url: 'https://sub.test/stream-en2.vtt' },
  ];
  ctrl.cuesCache.set('https://sub.test/pal.vtt', { vtt: '', cues: osTrPal, failedAt: 0 });
  ctrl.cuesCache.set('https://sub.test/stream-en2.vtt', { vtt: '', cues: streamEn, failedAt: 0 });

  await ctrl.setSubtitleTrack('os-tr-1', true);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(Math.abs(ctrl.fpsScale - 1.042709) < 0.0001, `expected PAL scale, got ${ctrl.fpsScale}`);
  assert.equal(ctrl.offsetSec, -20);
});

await test('SubtitleDubController _autoAlignWithStreamRef respects manual user sync prefs', async () => {
  storageMap.clear();
  const adapter = {
    currentUrl: 'https://watchlivo.online/api/rave/stream?source=vidzee',
    video: { textTracks: [], querySelectorAll: () => [], querySelector: () => null },
    getTime: () => 20,
    getDuration: () => 660,
    events: {},
  };
  const ctrl = new SubtitleDubController(adapter);
  ctrl.media = { tmdbId: '15260', mediaType: 'tv', season: 3, episode: 10, title: 'Adventure Time' };
  storageMap.set(ctrl._syncStorageKey(ctrl.media, 'os-tr-1'), JSON.stringify({ offsetSec: 3.5, fpsScale: 1.0 }));

  ctrl.subtitleTracks = [
    { id: 'os-tr-1', lang: 'tr', source: 'opensubtitles', url: 'https://sub.test/os-tr2.vtt' },
    { id: 'stream-en', lang: 'en', source: 'vidzee', synced: true, url: 'https://sub.test/stream-en3.vtt' },
  ];
  ctrl.cuesCache.set('https://sub.test/os-tr2.vtt', { vtt: '', cues: makeCues(40, 14.5, 16, 2.5), failedAt: 0 });
  ctrl.cuesCache.set('https://sub.test/stream-en3.vtt', { vtt: '', cues: makeCues(40, 2.5, 16, 2.5), failedAt: 0 });

  await ctrl.setSubtitleTrack('os-tr-1', true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctrl.offsetSec, 3.5);
});

await test('onVideoDurationKnown triggers for 11-min cartoon (dur=660) and swaps +35s overrun track', async () => {
  storageMap.clear();
  const adapter = {
    currentUrl: 'https://watchlivo.online/api/rave/stream?source=cizgimax',
    video: { textTracks: [], querySelectorAll: () => [], querySelector: () => null },
    getTime: () => 10,
    getDuration: () => 660,
    events: {},
  };
  const ctrl = new SubtitleDubController(adapter);
  ctrl.media = { tmdbId: '15260', mediaType: 'tv', season: 3, episode: 10, title: 'Adventure Time' };
  ctrl.subtitleTracks = [
    { id: 'os-tr-1', lang: 'tr', source: 'opensubtitles', url: 'https://sub.test/long.vtt' },
    { id: 'os-tr-2', lang: 'tr', source: 'opensubtitles', url: 'https://sub.test/exact.vtt' },
  ];
  ctrl.cuesCache.set('https://sub.test/long.vtt', { vtt: '', cues: makeCues(50, 45, 13, 2.5), failedAt: 0 }); // lastEnd ~684.5 > 660+12
  ctrl.cuesCache.set('https://sub.test/exact.vtt', { vtt: '', cues: makeCues(50, 5, 12.8, 2.5), failedAt: 0 }); // lastEnd ~634.7

  await ctrl.setSubtitleTrack('os-tr-1', true);
  assert.equal(ctrl.selectedSubId, 'os-tr-2');
});

console.log(`\n${passed}/6 tests passed`);
