/**
 * Turkish-dubbed animation & catalog extractors:
 * - cizgivedizi.net -> video.cizgivedizi.net/yetki.php -> direct MP4
 * - turkcecizgifilmarsivi.online -> /api/movies/suggest + /api/episodes/{id}
 */

const CVD_ORIGIN = "https://cizgivedizi.org";
const CVD_VIDEO_ORIGIN = "https://video.cizgivedizi.org";
const TC_ORIGIN = "https://turkcecizgifilmarsivi.online";

// Fast-path known show code + slug pairs on cizgivedizi.net to skip catalog fetch on popular cartoons.
const CVD_KNOWN_SHOWS = {
  "adventure-time": { code: "at", slug: "adventure_time" },
  "macera-zamani": { code: "at", slug: "adventure_time" },
  "regular-show": { code: "rs", slug: "surekli_dizi" },
  "surekli-dizi": { code: "rs", slug: "surekli_dizi" },
  "the-amazing-world-of-gumball": { code: "gumball", slug: "gumball" },
  "gumballin-muhtesem-dunyasi": { code: "gumball", slug: "gumball" },
  "gumball": { code: "gumball", slug: "gumball" },
  "gravity-falls": { code: "ek", slug: "esrarengiz_kasaba" },
  "esrarengiz-kasaba": { code: "ek", slug: "esrarengiz_kasaba" },
  "steven-universe": { code: "su", slug: "steven_universe" },
  "steven-evreni": { code: "su", slug: "steven_universe" },
  "we-bare-bears": { code: "wbb", slug: "kafadar_ayilar" },
  "kafadar-ayilar": { code: "wbb", slug: "kafadar_ayilar" },
  "teen-titans-go": { code: "ttg", slug: "teen_titans_go" },
  "genc-titanlar-is-basinda": { code: "ttg", slug: "teen_titans_go" },
  "spongebob-squarepants": { code: "sb", slug: "sunger_bob" },
  "sungerbob-karepantolon": { code: "sb", slug: "sunger_bob" },
  "avatar-the-last-airbender": { code: "atla", slug: "avatar_son_havabukucu" },
  "avatar-son-havabukucu": { code: "atla", slug: "avatar_son_havabukucu" },
  "over-the-garden-wall": { code: "otgw", slug: "bahce_duvarinin_otesinde" },
  "bahce-duvarinin-otesinde": { code: "otgw", slug: "bahce_duvarinin_otesinde" },
  "samurai-jack": { code: "sj", slug: "samurai_jack" },
  "samuray-jack": { code: "sj", slug: "samurai_jack" },
  "ben-10": { code: "ben10", slug: "ben_10" },
  "rick-and-morty": { code: "rm", slug: "rick_and_morty" },
  "rick-ve-morty": { code: "rm", slug: "rick_and_morty" },
};

let _cvdCatalogCache = null;
let _cvdCatalogFetchedAt = 0;
const CVD_CATALOG_TTL_MS = 30 * 60 * 1000;

function collectReqTitles({ title, displayTitle, originalTitle, trTitle }) {
  const out = [];
  for (const raw of [trTitle, displayTitle, title, originalTitle]) {
    const clean = String(raw || "").replace(/\(\d{4}\)/g, "").trim();
    if (clean && !out.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      out.push(clean);
    }
  }
  return out;
}

function computeAbsoluteEpisode(s, e, seasonCounts) {
  const sNum = Math.max(1, Number(s) || 1);
  const eNum = Math.max(1, Number(e) || 1);
  if (sNum <= 1 || !Array.isArray(seasonCounts) || seasonCounts.length === 0) {
    return eNum;
  }
  let prior = 0;
  if (typeof seasonCounts[0] === "object" && seasonCounts[0] !== null) {
    for (const item of seasonCounts) {
      const sn = Number(item?.s ?? item?.season_number ?? 0);
      const cnt = Number(item?.n ?? item?.episode_count ?? 0);
      if (sn > 0 && sn < sNum && cnt > 0) {
        prior += cnt;
      }
    }
    return prior > 0 ? prior + eNum : eNum;
  }
  if (seasonCounts.length < sNum - 1) {
    return eNum;
  }
  for (let i = 0; i < sNum - 1; i += 1) {
    const cnt = Number(seasonCounts[i] || 0);
    if (cnt <= 0) return eNum;
    prior += cnt;
  }
  return prior + eNum;
}

/**
 * Validate whether an episode page represents a 2-in-1 (22-min) paired episode
 * when the requested episode is one half of the pair.
 * Never guesses blindly: requires explicit paired numbering (e.g. "1-2. Bölüm")
 * or two distinct titles separated by "/" or "&" when the page season matches.
 */
function detectValidatedPairedEpisode(pageHtml, sNum, eNum) {
  if (!pageHtml || !sNum || !eNum) return null;
  const titleM = pageHtml.match(/<title>([^<]+)<\/title>/i);
  const h1M = pageHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const combined = `${titleM?.[1] || ""} ${h1M?.[1] || ""}`.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (!combined) return null;

  // Check explicit paired range e.g. "1-2. Bölüm" or "19-20. Bölüm"
  const pairRangeRe = new RegExp(`\\b(${eNum - 1})\\s*[-/&]\\s*(${eNum})\\s*\\.?\\s*b[öo]l[üu]m`, "i");
  const pairRangeNextRe = new RegExp(`\\b(${eNum})\\s*[-/&]\\s*(${eNum + 1})\\s*\\.?\\s*b[öo]l[üu]m`, "i");
  if (pairRangeRe.test(combined)) {
    return { pairedHalf: 2, pairedDurationSec: 1320 };
  }
  if (pairRangeNextRe.test(combined)) {
    return { pairedHalf: 1, pairedDurationSec: 1320 };
  }
  return null;
}

function validateCvdEpisodePage(epHtml, sNum, eNum, epTitle = "") {
  if (!epHtml) return { ok: false, paired: null };
  const paired = detectValidatedPairedEpisode(epHtml, sNum, eNum);
  if (paired) return { ok: true, paired };

  const titleM = epHtml.match(/<title>([^<]+)<\/title>/i);
  const h1M = epHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const text = `${titleM?.[1] || ""} ${h1M?.[1] || ""}`.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  // If page explicitly states a season and episode, verify they match (unless paired)
  const seM = text.match(/(\d+)\s*\.\s*sezon\s*(\d+)\s*\.\s*b[öo]l[üu]m/i);
  if (seM) {
    const pS = Number(seM[1]);
    const pE = Number(seM[2]);
    if (pS !== sNum || pE !== eNum) {
      // Allow only if epTitle clearly appears in page text
      if (epTitle && text.toLowerCase().includes(String(epTitle).trim().toLowerCase())) {
        return { ok: true, paired: null };
      }
      return { ok: false, paired: null };
    }
  }
  return { ok: true, paired: null };
}

async function getCvdCatalog(fetchPublicFn, deps) {
  const now = Date.now();
  if (_cvdCatalogCache && now - _cvdCatalogFetchedAt < CVD_CATALOG_TTL_MS) {
    return _cvdCatalogCache;
  }
  const html = await deps.fetchTextSafe(
    `${CVD_ORIGIN}/`,
    { "User-Agent": deps.UA_EDGE, Accept: "text/html,application/xhtml+xml,*/*;q=0.8", "Accept-Language": "tr-TR,tr;q=0.9" },
    fetchPublicFn,
    3800
  );
  if (!html) return _cvdCatalogCache || [];
  const entries = [];
  const seen = new Set();
  for (const m of html.matchAll(/<a\b[^>]*href=["'](?:https?:\/\/cizgivedizi\.(?:org|net))?\/dizi\/([a-z0-9_-]+)\/([a-z0-9_-]+)(?:\/[^"']*)?["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const code = String(m[1] || "").trim();
    const slug = String(m[2] || "").trim();
    if (!code || !slug) continue;
    const key = `${code}/${slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = deps.decodeHtmlEntitiesBasic(m[3] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    entries.push({ code, slug, label: label || slug.replace(/_/g, " ") });
  }
  if (entries.length > 0) {
    _cvdCatalogCache = entries;
    _cvdCatalogFetchedAt = now;
  }
  return entries;
}

export async function extractCizgivediziImpl(
  { title, displayTitle, originalTitle, trTitle = "", year = "", mtype = "tv", s = 1, e = 1, seasonCounts = [], epTitle = "" },
  fetchPublicFn,
  deps
) {
  if (mtype !== "tv") return null;
  const reqTitles = collectReqTitles({ title, displayTitle, originalTitle, trTitle });
  if (!reqTitles.length) return null;

  const sNum = Math.max(1, Number(s) || 1);
  const eNum = Math.max(1, Number(e) || 1);
  const absEp = computeAbsoluteEpisode(sNum, eNum, seasonCounts);

  let show = null;
  for (const t of reqTitles) {
    const sl = deps.slugifyAscii(t);
    if (sl && CVD_KNOWN_SHOWS[sl]) {
      show = CVD_KNOWN_SHOWS[sl];
      break;
    }
  }

  if (!show) {
    const catalog = await getCvdCatalog(fetchPublicFn, deps);
    let bestScore = -1;
    for (const item of catalog) {
      const slugReadable = item.slug.replace(/_/g, " ");
      const sc1 = deps.titlesMatchScore(item.label, reqTitles, year);
      const sc2 = deps.titlesMatchScore(slugReadable, reqTitles, year);
      const sc = Math.max(sc1, sc2);
      if (sc >= 50 && sc > bestScore) {
        bestScore = sc;
        show = { code: item.code, slug: item.slug };
      }
      if (bestScore >= 95) break;
    }
  }
  if (!show) return null;

  const epUrlGuess = `${CVD_ORIGIN}/dizi/${show.code}/${show.slug}/${absEp}/${sNum}-sezon-${eNum}-bolum`;
  let epHtml = "";
  let canonicalEpUrl = epUrlGuess;
  try {
    const { resp, finalUrl } = await fetchPublicFn(
      epUrlGuess,
      { "User-Agent": deps.UA_EDGE, Referer: `${CVD_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
      4,
      4000
    );
    if (resp && resp.ok) {
      epHtml = await resp.text();
      if (finalUrl) canonicalEpUrl = finalUrl;
    } else {
      resp?.body?.cancel?.();
    }
  } catch {
    return null;
  }
  if (!epHtml) return null;

  const check = validateCvdEpisodePage(epHtml, sNum, eNum, epTitle);
  if (!check.ok) return null;

  const showSlugM = canonicalEpUrl.match(/\/dizi\/([^/]+)\/([^/]+)\/(\d+)\//i);
  if (showSlugM?.[2] && showSlugM[2].toLowerCase() !== show.slug.toLowerCase()) {
    const redirectedTitle = showSlugM[2].replace(/_/g, " ");
    if (deps.titlesMatchScore(redirectedTitle, reqTitles, year) < 45) {
      return null;
    }
  }
  const resolvedAbsEp = showSlugM?.[3] ? Number(showSlugM[3]) : absEp;

  const srcJsonRaw = await deps.fetchTextSafe(
    `${CVD_ORIGIN}/diziyeni/video_sources.php?s=${encodeURIComponent(show.code)}&b=${encodeURIComponent(resolvedAbsEp)}`,
    { "User-Agent": deps.UA_EDGE, Referer: canonicalEpUrl, Accept: "application/json, */*" },
    fetchPublicFn,
    3500
  );
  if (!srcJsonRaw) return null;

  let sources = [];
  try {
    const parsed = JSON.parse(srcJsonRaw);
    if (parsed?.ok && Array.isArray(parsed.sources)) sources = parsed.sources;
  } catch {
    return null;
  }
  if (!sources.length) return null;

  // Prefer Cartoon Network, HBO Max, Netflix order
  const rankSource = (src) => {
    const name = String(src?.ad || src?.kanal || "").toLowerCase();
    if (name.includes("cartoon")) return 0;
    if (name.includes("hbo")) return 1;
    if (name.includes("netflix")) return 2;
    return 3;
  };
  const sortedSources = [...sources].sort((a, b) => rankSource(a) - rankSource(b)).slice(0, 3);

  const resolvedStreams = await Promise.all(
    sortedSources.map(async (src) => {
      const embed = String(src?.embed || "").trim();
      if (!embed) return null;
      let bridgeKey = "";
      try {
        const eu = new URL(embed, CVD_ORIGIN);
        bridgeKey = eu.searchParams.get("k") || "";
      } catch {}
      if (!bridgeKey) {
        const playerUrl = embed.startsWith("http") ? embed : `${CVD_ORIGIN}${embed.startsWith("/") ? "" : "/"}${embed}`;
        const pHtml = await deps.fetchTextSafe(playerUrl, { "User-Agent": deps.UA_EDGE, Referer: canonicalEpUrl }, fetchPublicFn, 3000);
        bridgeKey = pHtml.match(/cvdBridgeKey\s*=\s*["']([^"']+)["']/)?.[1] || "";
      }
      if (!bridgeKey) return null;

      try {
        const { resp } = await fetchPublicFn(
          `${CVD_VIDEO_ORIGIN}/yetki.php?k=${encodeURIComponent(bridgeKey)}`,
          {
            "User-Agent": deps.UA_EDGE,
            Accept: "*/*",
            "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8",
            Origin: CVD_ORIGIN,
            Referer: `${CVD_ORIGIN}/`,
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-site",
          },
          2,
          3500
        );
        if (!resp || !resp.ok) {
          resp?.body?.cancel?.();
          return null;
        }
        const opaquePath = String(resp.headers.get("X-CVD-Video-URL") || "").trim();
        resp.body?.cancel?.();
        if (!/^\/[A-Za-z0-9_-]{43}$/.test(opaquePath)) return null;
        const kanalName = String(src?.ad || src?.kanal || "Türkçe Dublaj").trim();
        return {
          url: `${CVD_VIDEO_ORIGIN}${opaquePath}`,
          referer: `${CVD_ORIGIN}/`,
          label: `📡 ÇizgiveDizi · ${kanalName} · Türkçe Dublaj (MP4)`,
          audioLangs: ["tr"],
          source: "cizgivedizi",
          tag: "mp4_cizgivedizi",
          streamType: "mp4",
          cvdKey: bridgeKey,
        };
      } catch {
        return null;
      }
    })
  );

  const streams = resolvedStreams.filter(Boolean);
  if (!streams.length) return null;

  return {
    url: streams[0].url,
    referer: `${CVD_ORIGIN}/`,
    subs: [],
    streams,
    tag: "mp4_cizgivedizi",
    source: "cizgivedizi",
    ...(check.paired ? check.paired : {}),
  };
}

export async function extractTurkceCizgiImpl(
  { title, displayTitle, originalTitle, trTitle = "", year = "", mtype = "tv", s = 1, e = 1 },
  fetchPublicFn,
  deps
) {
  const reqTitles = collectReqTitles({ title, displayTitle, originalTitle, trTitle });
  if (!reqTitles.length) return null;

  const qList = [];
  for (const t of reqTitles) {
    if (!qList.includes(t)) qList.push(t);
    if (t.includes(":")) {
      const pre = t.split(":")[0].trim();
      if (pre.length >= 3 && !qList.includes(pre)) qList.push(pre);
    }
  }

  const wantTv = mtype === "tv";
  let bestItem = null;
  let bestScore = -1;

  for (const q of qList.slice(0, 3)) {
    const raw = await deps.fetchTextSafe(
      `${TC_ORIGIN}/api/movies/suggest?q=${encodeURIComponent(q)}`,
      { "User-Agent": deps.UA_EDGE, Referer: `${TC_ORIGIN}/`, Accept: "application/json, */*" },
      fetchPublicFn,
      3200
    );
    if (!raw) continue;
    let items = [];
    try {
      const parsed = JSON.parse(raw);
      items = Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
    } catch {
      continue;
    }
    for (const it of items) {
      const ct = String(it?.content_type || "").toLowerCase();
      if (ct) {
        const isSeries = ct === "dizi" || ct === "series";
        if (wantTv ? !isSeries : isSeries) continue;
      }
      const itYear = it?.year ? String(it.year) : "";
      const cands = [
        it?.title,
        it?.subtitle,
        String(it?.slug || "").replace(/-\d{4}$/, "").replace(/-/g, " "),
      ].filter(Boolean);
      for (const ctTitle of cands) {
        const sc = deps.titlesMatchScore(itYear ? `${ctTitle} (${itYear})` : ctTitle, reqTitles, year);
        if (sc >= 45 && sc > bestScore) {
          bestScore = sc;
          bestItem = it;
        }
      }
    }
    if (bestScore >= 95) break;
  }
  if (!bestItem?.id) return null;

  let rawSources = [];
  if (wantTv) {
    const epRaw = await deps.fetchTextSafe(
      `${TC_ORIGIN}/api/episodes/${encodeURIComponent(bestItem.id)}`,
      { "User-Agent": deps.UA_EDGE, Referer: `${TC_ORIGIN}/`, Accept: "application/json, */*" },
      fetchPublicFn,
      3500
    );
    if (!epRaw) return null;
    try {
      const epJson = JSON.parse(epRaw);
      const seasons = Array.isArray(epJson?.seasons) ? epJson.seasons : [];
      const sNum = Math.max(1, Number(s) || 1);
      const eNum = Math.max(1, Number(e) || 1);
      const seasonObj = seasons.find((sn) => Number(sn?.season_no) === sNum);
      const epObj = Array.isArray(seasonObj?.episodes)
        ? seasonObj.episodes.find((ep) => Number(ep?.episode_no) === eNum)
        : null;
      if (epObj && Array.isArray(epObj.sources)) {
        rawSources = epObj.sources;
      }
    } catch {
      return null;
    }
  } else {
    const mvRaw = await deps.fetchTextSafe(
      `${TC_ORIGIN}/api/movies/${encodeURIComponent(bestItem.id)}`,
      { "User-Agent": deps.UA_EDGE, Referer: `${TC_ORIGIN}/`, Accept: "application/json, */*" },
      fetchPublicFn,
      3500
    );
    if (mvRaw) {
      try {
        const mvJson = JSON.parse(mvRaw);
        if (Array.isArray(mvJson?.sources)) rawSources = mvJson.sources;
      } catch {}
    }
  }
  if (!rawSources.length) return null;

  const isUsableSource = (src) => {
    const t = String(src?.type || "").toLowerCase();
    const u = String(src?.url || "").toLowerCase();
    if (/abstream\.to/i.test(u)) return false;
    if (/pixeldrain\.com\/(?:u|api\/file)\//i.test(u)) return true;
    return !t || t === "embed";
  };
  const rankSrc = (src) => {
    const n = String(src?.name || "").toLowerCase();
    const u = String(src?.url || "").toLowerCase();
    if (n.includes("filemoon") || /byse|filemoon/.test(u)) return 0;
    if (n.includes("pixeldrain") || /pixeldrain\.com/.test(u)) return 1;
    if (/ok\.ru/.test(u)) return 2;
    if (n.includes("vidmoly") || /vidmoly/.test(u)) return 3;
    if (n.includes("streamruby") || /nuvorel\.top|streamruby|rubystm|rubyvid/.test(u)) return 4;
    return 5;
  };
  const seenSrcKeys = new Set();
  const picked = rawSources
    .filter(isUsableSource)
    .filter((src) => {
      const u = String(src?.url || "").trim();
      const pdM = u.match(/pixeldrain\.com\/(?:u|api\/file)\/([A-Za-z0-9]+)/i);
      const key = pdM ? `pd:${pdM[1]}` : u;
      if (!key || seenSrcKeys.has(key)) return false;
      seenSrcKeys.add(key);
      return true;
    })
    .sort((a, b) => rankSrc(a) - rankSrc(b))
    .slice(0, 4);

  const resolved = await Promise.all(
    picked.map(async (src) => {
      const embedUrl = String(src?.url || "").trim();
      if (!embedUrl.startsWith("http")) return null;
      let u;
      try {
        u = new URL(embedUrl);
      } catch {
        return null;
      }
      const pdM = embedUrl.match(/pixeldrain\.com\/(?:u|api\/file)\/([A-Za-z0-9]+)/i);
      if (pdM?.[1]) {
        const pdApiUrl = `https://pixeldrain.com/api/file/${pdM[1]}`;
        try {
          const { resp } = await fetchPublicFn(
            pdApiUrl,
            { "User-Agent": deps.UA_EDGE, Range: "bytes=0-0", Referer: "https://pixeldrain.com/" },
            2,
            3000
          );
          const ok = Boolean(resp && (resp.ok || resp.status === 206));
          const ct = String(resp?.headers?.get("content-type") || "").toLowerCase();
          resp?.body?.cancel?.();
          if (!ok || (ct && !ct.includes("video/") && !ct.includes("octet-stream"))) return null;
          return {
            url: pdApiUrl,
            referer: "https://pixeldrain.com/",
            label: "📡 TürkçeÇizgi · Pixeldrain · Türkçe Dublaj (MP4)",
            audioLangs: ["tr"],
            source: "turkcecizgi",
            tag: "mp4_turkcecizgi",
            streamType: "mp4",
          };
        } catch {
          return null;
        }
      }
      if (/(?:^|\.)ok\.ru$/i.test(u.hostname)) {
        const okHtml = await deps.fetchTextSafe(
          embedUrl,
          { "User-Agent": deps.UA_EDGE, Referer: `${TC_ORIGIN}/`, Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
          fetchPublicFn,
          3500
        );
        if (!okHtml) return null;
        const hlsM =
          okHtml.match(/hlsManifestUrl\\?&quot;:\\?&quot;(https?:[^&"\\]+)/i) ||
          okHtml.match(/https?:\/\/[^"'\s\\&]+okcdn\.ru[^"'\s\\&]+/i);
        const rawOkUrl = hlsM?.[1] || hlsM?.[0] || "";
        if (!rawOkUrl) return null;
        const okHls = rawOkUrl
          .replace(/\\u0026/gi, "&")
          .replace(/&amp;/gi, "&")
          .replace(/\\\//g, "/")
          .trim();
        const m3Txt = await deps.fetchTextSafe(okHls, { "User-Agent": deps.UA_EDGE, Accept: "*/*" }, fetchPublicFn, 2500);
        if (!m3Txt || !m3Txt.includes("#EXTM3U")) return null;
        return {
          url: okHls,
          referer: "",
          label: "📡 TürkçeÇizgi · OK.ru · Türkçe Dublaj (HD HLS)",
          audioLangs: ["tr"],
          source: "turkcecizgi",
          tag: "hls_turkcecizgi",
        };
      }
      if (/(?:filemoon|byse[a-z0-9-]*)\.[a-z0-9-]+/i.test(u.hostname)) {
        const fm = await deps.extractFilemoonStream(embedUrl, u, fetchPublicFn);
        if (!fm?.url) return null;
        return {
          url: fm.url,
          referer: fm.referer || `${u.origin}/`,
          label: "📡 TürkçeÇizgi · Türkçe Dublaj (1080p HLS)",
          audioLangs: ["tr"],
          source: "turkcecizgi",
          tag: "hls_turkcecizgi",
        };
      }
      if (/(?:^|\.)(?:vidmoly|vmbox|vmnow|vmpx|vmget)\.[a-z0-9-]+$/i.test(u.hostname)) {
        const vmEmbed = await deps.verifyVidmolyViaVercel(embedUrl, "turkcecizgi", fetchPublicFn);
        if (!vmEmbed) return null;
        return {
          url: vmEmbed,
          referer: "https://vidmoly.biz/",
          label: "📡 TürkçeÇizgi · VidMoly · Türkçe Dublaj (HD HLS)",
          audioLangs: ["tr"],
          source: "turkcecizgi",
          tag: "hls_turkcecizgi",
        };
      }
      if (/(?:^|\.)(?:nuvorel\.top|streamruby\.[a-z0-9-]+|rubystm\.[a-z0-9-]+|rubyvid\.[a-z0-9-]+)$/i.test(u.hostname)) {
        const srHtml = await deps.fetchTextSafe(
          embedUrl,
          { "User-Agent": deps.UA_EDGE, Referer: `${TC_ORIGIN}/`, Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
          fetchPublicFn,
          3500
        );
        const m3M = srHtml?.match(/https?:\/\/[^"'\s\\]+\.m3u8[^"'\s\\]*/i);
        if (!m3M?.[0]) return null;
        const m3Url = m3M[0].replace(/\\\//g, "/").trim();
        const m3Txt = await deps.fetchTextSafe(
          m3Url,
          { "User-Agent": deps.UA_EDGE, Referer: `${u.origin}/`, Accept: "*/*" },
          fetchPublicFn,
          3000
        );
        if (!m3Txt || !m3Txt.includes("#EXTM3U")) return null;
        return {
          url: m3Url,
          referer: `${u.origin}/`,
          label: "📡 TürkçeÇizgi · StreamRuby · Türkçe Dublaj (HD HLS)",
          audioLangs: ["tr"],
          source: "turkcecizgi",
          tag: "hls_turkcecizgi",
        };
      }
      const res = await deps.resolveEmbedHtmlToHls(embedUrl, fetchPublicFn);
      if (!res?.url) return null;
      return {
        url: res.url,
        referer: res.referer || `${u.origin}/`,
        label: "📡 TürkçeÇizgi · Türkçe Dublaj (HD HLS)",
        audioLangs: ["tr"],
        source: "turkcecizgi",
        tag: "hls_turkcecizgi",
      };
    })
  );

  const streams = resolved.filter(Boolean);
  if (!streams.length) return null;

  return {
    url: streams[0].url,
    referer: streams[0].referer,
    subs: [],
    streams,
    tag: "hls_turkcecizgi",
    source: "turkcecizgi",
  };
}
