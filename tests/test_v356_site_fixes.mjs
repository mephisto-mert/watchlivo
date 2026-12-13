import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { translateVttCues } from "../workers/ha-gateway/edge_streams.js";
import { handleAutonomousEdge } from "../workers/ha-gateway/edge_autonomous.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("v356: next-ep-banner and skip-intro-pill sit above controls in CSS and DOM order", () => {
  const css = fs.readFileSync(path.join(ROOT, "static/css/mesh.css"), "utf8");
  const ctlJs = fs.readFileSync(path.join(ROOT, "static/js/views/controls.js"), "utf8");

  const nextEpCssM = css.match(/\.next-ep-banner\s*\{[^}]*z-index:\s*(\d+)/);
  const skipCssM = css.match(/\.skip-intro-pill\s*\{[^}]*z-index:\s*(\d+)/);
  assert.ok(nextEpCssM && Number(nextEpCssM[1]) >= 35, "next-ep-banner z-index must be >= 35 (above .controls 30)");
  assert.ok(skipCssM && Number(skipCssM[1]) >= 35, "skip-intro-pill z-index must be >= 35 (above .controls 30)");
  assert.ok(css.includes(".video-frame.fullscreen:has(.controls.ui-active) .rave-subtitle-overlay"), "fullscreen subtitle overlap rule must be present");

  const appendM = ctlJs.match(/frame\.append\(([^)]*nextEpBanner[^)]+)\);/);
  assert.ok(appendM, "frame.append(...) with nextEpBanner must exist in controls.js");
  const appendArgs = appendM[1];
  assert.ok(appendArgs.indexOf("controls") < appendArgs.indexOf("nextEpBanner"), "nextEpBanner must be appended after controls");
  assert.ok(appendArgs.indexOf("controls") < appendArgs.indexOf("skipIntroBtn"), "skipIntroBtn must be appended after controls");
});

test("v356: translateVttCues recovers via sub-batching when Google Translate drops ||| delimiter", async () => {
  const cues = Array.from({ length: 8 }, (_, i) => `${i + 1}\n00:00:0${i}.000 --> 00:00:0${i + 1}.000\nLine ${i + 1}`).join("\n\n");
  const vtt = `WEBVTT\n\n${cues}\n`;

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const parsed = new URL(String(u));
    const q = parsed.searchParams.get("q") || "";
    const items = q.split(/\n\s*\|\|\|\s*\n/);
    if (items.length > 4) {
      // Simulate upstream dropping delimiter on large batch
      return new Response(JSON.stringify([[["merged text without delimiter"]]]), { status: 200 });
    }
    const tr = items.map((t) => `TR:${t}`).join(" ||| ");
    return new Response(JSON.stringify([[[tr]]]), { status: 200 });
  };

  try {
    const res = await translateVttCues(vtt, "tr");
    assert.equal(res.totalCues, 8);
    assert.equal(res.translatedCount, 8);
    assert.equal(res.failedBatches, 0);
    assert.ok(res.vtt.includes("TR:Line 1"));
    assert.ok(res.vtt.includes("TR:Line 8"));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("v356: /api/rave/subtitles synthesizes auto-translate Turkish track when only English subtitles exist", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const urlStr = String(u);
    if (urlStr.includes("opensubtitles-v3.strem.io")) {
      return new Response(JSON.stringify({
        subtitles: [
          { lang: "eng", url: "https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/12345", subtitleFileName: "Show.S01E01.BluRay.srt" },
        ],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (urlStr.includes("subs5.strem.io")) {
      return new Response("1\n00:00:01,000 --> 00:00:04,000\nHello world, what are you doing here?\n", { status: 200 });
    }
    if (urlStr.includes("rest.opensubtitles.org") || urlStr.includes("api.gestdown.info") || urlStr.includes("sub.wyzie.ru")) {
      return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  };

  try {
    const req = new Request("https://watchlivo.online/api/rave/subtitles?tmdbId=15260&imdbId=tt1305826&mediaType=tv&season=1&episode=1&refresh=1", {
      headers: { Origin: "https://watchlivo.online", Referer: "https://watchlivo.online/" },
    });
    const resp = await handleAutonomousEdge(req, new URL(req.url), "/api/rave/subtitles", { TEST_MODE: "1" }, { waitUntil() {} });
    assert.equal(resp.status, 200);
    const data = await resp.json();
    assert.ok(Array.isArray(data.subtitles) && data.subtitles.length >= 2);
    const autoTr = data.subtitles.find((s) => s.lang === "tr" && s.source === "auto-translate");
    assert.ok(autoTr, "Auto-translate Turkish subtitle must be synthesized when no native TR track exists");
    assert.ok(autoTr.url.includes("translate=tr"), "Auto-translate URL must pass translate=tr");
  } finally {
    globalThis.fetch = origFetch;
  }
});
