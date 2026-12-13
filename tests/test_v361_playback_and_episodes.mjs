import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const controlsJs = fs.readFileSync(path.join(root, 'static/js/views/controls.js'), 'utf8');
const html5Js = fs.readFileSync(path.join(root, 'static/js/players/html5.js'), 'utf8');
const subtitlesJs = fs.readFileSync(path.join(root, 'static/js/players/subtitles.js'), 'utf8');
const meshCss = fs.readFileSync(path.join(root, 'static/css/mesh.css'), 'utf8');
const edgeAutoJs = fs.readFileSync(path.join(root, 'workers/ha-gateway/edge_autonomous.js'), 'utf8');

test('v361: controls.js resets stale brightness/filter and never allows brightness(0) blackout', () => {
  assert.match(controlsJs, /let currentBrightness = 100;/);
  assert.match(controlsJs, /let curFilter = 'normal';/);
  assert.match(controlsJs, /let ambilightEnabled = false;/);
  assert.match(controlsJs, /Math\.max\(35,\s*Math\.min\(100/);
  assert.match(controlsJs, /localStorage\.removeItem\('vortex_brightness'\)/);
  assert.match(controlsJs, /localStorage\.removeItem\('vortex_video_filter'\)/);
  assert.doesNotMatch(controlsJs, /if \(swipeMode === 'brightness'\)/);
});

test('v361: html5.js prevents reload storm, preserves user audio lock, and aborts stale load on unbuffered seek', () => {
  assert.match(html5Js, /urlLoadCounts/);
  assert.match(html5Js, /_userLockedAudioUrl/);
  assert.match(html5Js, /isAltAudioMismatch/);
  assert.match(html5Js, /lastMediaRecoverAt/);
  assert.match(html5Js, /_lastLevelSwitchedAt/);
  assert.match(html5Js, /unbufferedSeek/);
  assert.match(html5Js, /this\.hls\.stopLoad\?\.\(\)/);
  assert.match(html5Js, /this\.hls\.startLoad\?\.\(target\)/);
});

test('v361: subtitles.js warms auto-tr rapidly and controls.js caches modal seasons', () => {
  assert.match(subtitlesJs, /_loadCuesForTrack\(autoTrWarm, false\)[\s\S]{0,60}500\)/);
  assert.match(controlsJs, /const modalCacheKey = `\$\{normSeriesIdKey\(m, cleanTitle\)\}:\$\{sNum\}`;/);
});

test('v361: edge_autonomous.js /api/rave/seasons falls back to en-US when tr-TR returns generic episode titles', () => {
  assert.match(edgeAutoJs, /seasons:v4:/);
  assert.match(edgeAutoJs, /isGenericEpName/);
  assert.match(edgeAutoJs, /!isGenericEpName\(trEpName\) \? trEpName : \(!isGenericEpName\(enEpName\) \? enEpName/);
});

test('v361: mesh.css centers modals cleanly, hides fullscreen reactions, and prevents narrow bar overflow', () => {
  assert.match(meshCss, /\.wl-nf-modal-bg\s*\{[\s\S]*align-items:\s*center;/);
  assert.match(meshCss, /#mesh-root \.video-frame \.ctl-fs-reactions[\s\S]*display:\s*none\s*!important;/);
  assert.match(meshCss, /container-name:\s*wl-stage;/);
  assert.match(meshCss, /@container wl-stage \(max-width:\s*820px\)/);
  assert.match(meshCss, /@container wl-stage \(max-width:\s*640px\)/);
  const stageContainerMatches = meshCss.match(/container-name:\s*wl-stage;/g) || [];
  assert.equal(stageContainerMatches.length, 1, 'mesh.css must contain exactly one wl-stage block');
  assert.match(meshCss, /#mesh-root \.video-frame \.ctl-top[\s\S]*?margin:\s*0\s*!important;[\s\S]*?width:\s*100%\s*!important;/);
  assert.match(meshCss, /#mesh-root \.video-frame \.ctl-bottom[\s\S]*?margin:\s*0\s*!important;[\s\S]*?width:\s*100%\s*!important;/);
  assert.match(meshCss, /#mesh-root #video-frame \.ctl-bar-row \.wl-nf-strip-pill \.ctl-action\.wl-nf-btn:not\(#__wl_none\)/);
  assert.match(meshCss, /#mesh-root #video-frame \.timeline[\s\S]*?min-height:\s*18px\s*!important;/);
  assert.match(meshCss, /max-height:\s*76dvh\s*!important;/);
});
