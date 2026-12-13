import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("v360: fast MEDIA_ATTACHED load, non-blocking subtitle restore, Önceki button, and 1:1 Desktop Studio CSS", () => {
  const html5Js = fs.readFileSync(path.join(ROOT, "static/js/players/html5.js"), "utf8");
  const subsJs = fs.readFileSync(path.join(ROOT, "static/js/players/subtitles.js"), "utf8");
  const ctlJs = fs.readFileSync(path.join(ROOT, "static/js/views/controls.js"), "utf8");
  const meshCss = fs.readFileSync(path.join(ROOT, "static/css/mesh.css"), "utf8");

  assert.ok(html5Js.includes("window.Hls.Events.MEDIA_ATTACHED"), "html5.js must loadSource after MEDIA_ATTACHED");
  assert.ok(html5Js.includes("this._fastSwitchOnce = true"), "switchStreamSource must enable _fastSwitchOnce");
  assert.ok(html5Js.includes("!opts?.isUserSwitch"), "user audio track switch must not trigger room stream-fallback");
  assert.ok(subsJs.includes("let deferredSubRestoreId = ''"), "setAudioTrack must defer subtitle restore until after stream switch");
  assert.ok(ctlJs.includes("id: 'ctl-nf-prev-ep'"), "controls.js must include Önceki episode button");
  assert.ok(meshCss.includes("#mesh-root .video-frame .ctl-bar-row #ctl-play"), "mesh.css must beat liquid-glass.css specificity for #ctl-play");
  assert.ok(meshCss.includes("#mesh-root .video-frame #ctl-theater .ctl-btn-lbl"), "mesh.css must hide #ctl-theater text label");
});
