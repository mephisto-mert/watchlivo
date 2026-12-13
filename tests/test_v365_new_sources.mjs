import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  extractVidmody,
  extractVidlink,
  mergeResolvedResults,
} from '../workers/ha-gateway/edge_extractors.js';
import { inferStreamReferer } from '../workers/ha-gateway/edge_streams.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('v365 extractVidmody parses dual TR+EN audio and cloaked .gif/.jpg VTT subtitles', async () => {
  const mockFetch = async (u) => {
    const s = String(u);
    if (s === 'https://ha.vixolity.com/vs/tt1375666') {
      return {
        resp: new Response([
          '#EXTM3U',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio0",NAME="Türkçe",LANGUAGE="tr",DEFAULT=NO,URI="https://ha.vixolity.com/mm/tt1375666/main/index-a1.gif"',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio0",NAME="English",LANGUAGE="en",DEFAULT=NO,URI="https://ha.vixolity.com/mm/tt1375666/main/index-a2.gif"',
          '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs0",NAME="Türkçe",LANGUAGE="tr",URI="https://ha.vixolity.com/vtt/tt1375666/sub_tr.gif"',
          '#EXT-X-STREAM-INF:BANDWIDTH=2607035,RESOLUTION=1920x800,AUDIO="audio0"',
          'https://ha.vixolity.com/mm/tt1375666/main/index-v1-a1.gif',
        ].join('\n'), { status: 200 }),
      };
    }
    if (s === 'https://ha.vixolity.com/vtt/tt1375666/sub_tr.gif') {
      return {
        resp: new Response('#EXTM3U\n#EXTINF:8464,\nhttps://ha.vixolity.com/vtt/tt1375666/sub_tr.jpg\n#EXT-X-ENDLIST\n', { status: 200 }),
      };
    }
    return { resp: new Response('Not Found', { status: 404 }) };
  };

  const res = await extractVidmody({ imdbId: 'tt1375666', mtype: 'movie' }, mockFetch);
  assert.ok(res && res.url === 'https://ha.vixolity.com/vs/tt1375666');
  assert.deepEqual(res.streams[0].audioLangs, ['tr', 'en']);
  assert.equal(res.streams[0].source, 'vidmody');
  assert.equal(res.subs.length, 1);
  assert.equal(res.subs[0].lang, 'tr');
  assert.equal(res.subs[0].url, 'https://ha.vixolity.com/vtt/tt1375666/sub_tr.jpg');
});

test('v365 extractVidlink picks H.264 MP4 over HEVC/HTML pages and extracts captions', async () => {
  const mockFetch = async (u) => {
    const s = String(u);
    if (s.includes('enc-dec.app/api/enc-vidlink?text=15260')) {
      return { resp: new Response(JSON.stringify({ status: 200, result: 'TOK_15260' }), { status: 200 }) };
    }
    if (s === 'https://vidlink.pro/api/b/tv/TOK_15260/3/11') {
      return {
        resp: new Response(JSON.stringify({
          stream: {
            qualities: {
              '1080': { type: 'mp4', url: 'https://www.fzmovies.cms/bad-html-page', codecName: 'hevc' },
              '720': { type: 'mp4', url: 'https://bcdn4.hakunaymatata.com/resource/ep11.mp4?t=1', codecName: 'h264' },
            },
            captions: [
              { language: 'Turkish', url: 'https://subs.vidlink.pro/tr.vtt' },
            ],
          },
        }), { status: 200 }),
      };
    }
    return { resp: new Response('Not Found', { status: 404 }) };
  };

  const res = await extractVidlink({ tmdbId: '15260', mtype: 'tv', s: 3, e: 11 }, mockFetch);
  assert.ok(res && res.url.includes('hakunaymatata.com/resource/ep11.mp4'));
  assert.equal(res.streams[0].streamType, 'mp4');
  assert.equal(res.subs.length, 1);
  assert.equal(res.subs[0].lang, 'tr');
});

test('v365 inferStreamReferer, mergeResolvedResults ranking, and edge_autonomous Live TV M3U', () => {
  assert.equal(inferStreamReferer('https://ha.vixolity.com/vs/tt1375666'), 'https://pl.vixolity.com/');
  assert.equal(inferStreamReferer('https://speedtest.storagegridlink.top/img/a.jpg'), 'https://pl.vixolity.com/');
  assert.equal(inferStreamReferer('https://vidlink.pro/api/b/movie/x'), 'https://vidlink.pro/');

  const merged = mergeResolvedResults([
    { url: 'https://planetaryodyssey.xyz/movie/1', streams: [{ url: 'https://planetaryodyssey.xyz/movie/1', audioLangs: ['orig'], source: 'vidzee' }] },
    { url: 'https://ha.vixolity.com/vs/tt1375666', streams: [{ url: 'https://ha.vixolity.com/vs/tt1375666', audioLangs: ['tr', 'en'], source: 'vidmody' }] },
  ]);
  assert.equal(merged.url, 'https://ha.vixolity.com/vs/tt1375666', 'Dual-audio Vidmody must outrank Vidzee');

  const autoSrc = fs.readFileSync(path.join(ROOT, 'workers/ha-gateway/edge_autonomous.js'), 'utf8');
  assert.ok(autoSrc.includes('canli.m3u') && (/\/__wl_edge_cache__\/(?:v36[5-9]|\$\{EDGE_RES_CACHE_VER\})\/res\?/.test(autoSrc) && (!autoSrc.includes('EDGE_RES_CACHE_VER') || /EDGE_RES_CACHE_VER\s*=\s*["']v36[5-9]["']/.test(autoSrc))));
});
