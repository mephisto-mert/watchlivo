import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("v359: controls.js matches Watchlivo Desktop studio bar and OLED modals without clutter", () => {
  const ctlJs = fs.readFileSync(path.join(ROOT, "static/js/views/controls.js"), "utf8");
  const meshCss = fs.readFileSync(path.join(ROOT, "static/css/mesh.css"), "utf8");

  assert.ok(ctlJs.includes("id: 'ctl-nf-strip-pill'"), "controls.js must define ctl-nf-strip-pill");
  assert.ok(ctlJs.includes("id: 'ctl-nf-episodes'"), "controls.js must define ctl-nf-episodes");
  assert.ok(ctlJs.includes("id: 'ctl-nf-next-ep'"), "controls.js must define ctl-nf-next-ep");
  assert.ok(ctlJs.includes("openNfAudioSubModal"), "controls.js must implement openNfAudioSubModal");
  assert.ok(ctlJs.includes("openNfSpeedModal"), "controls.js must implement openNfSpeedModal");
  assert.ok(ctlJs.includes("openNfEpisodesModal"), "controls.js must implement openNfEpisodesModal");
  assert.ok(ctlJs.includes("Ses ve Altyazılar") && ctlJs.includes("Zamanlama:") && ctlJs.includes("SRT/VTT Yükle"), "2-column Desktop Audio/Sub modal footer must exist");
  assert.ok(ctlJs.includes("Oynatma Hızı"), "Desktop Speed modal must exist");
  assert.ok(ctlJs.includes("max: '100'"), "Volume slider max must be 100");

  const barRowM = ctlJs.match(/const barRow = h\('div', \{ class: 'ctl-bar-row' \},[\s\S]*?\)\);/);
  assert.ok(barRowM, "barRow definition must exist");
  const barRowSrc = barRowM[0];
  assert.ok(barRowSrc.includes("nfStripPill"), "barRow must mount nfStripPill");
  for (const removed of ["snapBtn", "gearBtn", "castBtn", "fitBtn", "pipBtn", "skipBtn"]) {
    assert.equal(barRowSrc.includes(removed), false, `barRow must NOT mount ${removed}`);
  }

  const topM = ctlJs.match(/h\('div', \{ class: 'ctl-top' \},[\s\S]*?\),\s*mid,/);
  assert.ok(topM, "ctl-top definition must exist");
  for (const removedTop of ["thumb", "kickerBadge", "artist", "qualityBadge", "subPillBtn", "breakTopBtn", "origBtn", "provLogo"]) {
    assert.equal(topM[0].includes(removedTop), false, `ctl-top must NOT mount ${removedTop}`);
  }

  assert.ok(meshCss.includes(".wl-nf-strip-pill"), "mesh.css must style .wl-nf-strip-pill");
  assert.ok(meshCss.includes(".wl-nf-modal-card"), "mesh.css must style .wl-nf-modal-card");
  assert.ok(meshCss.includes(".wl-nf-two-col"), "mesh.css must style .wl-nf-two-col");
  assert.ok(meshCss.includes("#e50914"), "mesh.css must style Netflix red timeline/accents");
});
