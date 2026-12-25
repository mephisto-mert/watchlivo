/**
 * Edge Direct Turkish & Embed Stream Extractors + Ad/Betting Blocklist (Cloudflare Workers Safe, Zero eval())
 * Replaces popup-ad iframe fallbacks (vidlink.pro -> 1xbet redirects) with direct ad-free HLS/MP4 resolution.
 */

import { extractCizgivediziImpl, extractTurkceCizgiImpl } from "./edge_extractors_dub.js";

const UA_EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";

const BLOCKED_AD_BETTING_RE =
  /(?:^|\.)(?:1xbet|onebahis|melbet|mostbet|pinup|betwinner|casibom|grandpashabet|stake|meritking|jojobet|betway|bets10|mobilbahis|bahis|casino|popads|adsterra|propellerads|exoclick|juicyads|hilltopads|trafficjunky|onclickalgo|doubleclick|acscdn|vidsrc|2embed|multiembed|autoembed|smashystream|flixer|vidfast|vidora|rivestream|pstream|cinejoy|vidbinge|superembed|streamtape|uqload|sendvid|dood)\b|(?:^|\.)(?:embed\.su|vidy\.st|nexa\.mov|moviesapi\.club|nontongo\.win|voe\.sx)$/i;

const AD_SEGMENT_OR_URL_RE =
  /(?:preroll|midroll|\/ads?\/|reklam|promo|sponsor|bumper|1xbet|onebahis|melbet|mostbet|pinup|betwinner|casibom|grandpashabet|meritking|jojobet|betway)/i;

export function isBlockedAdHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (!h) return false;
  if (BLOCKED_AD_BETTING_RE.test(h)) return true;
  return /(?:1xbet|onebahis|melbet|mostbet|casibom|grandpashabet|meritking|jojobet)/.test(h);
}

function isPublicHttpUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  let host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host || isBlockedAdHost(host)) return false;
  if (
    host === "localhost" ||
    host === "localhost.localdomain" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".arpa") ||
    host.endsWith(".lan") ||
    host.endsWith(".home") ||
    host.includes("metadata")
  ) {
    return false;
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]), c = Number(m[3]), d = Number(m[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 0 && c === 0) return false;
    if (a === 192 && b === 168) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a >= 224) return false;
    return true;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return false;
  if (/^(0\d+|\d+|0x[0-9a-f]+)\./i.test(host) && !/[g-wyz]/i.test(host.replace(/x/gi, ""))) return false;
  if (host.includes(":")) {
    if (host === "::" || host === "::1" || host.startsWith("::ffff:")) return false;
    const firstHex = parseInt(host.split(":")[0] || "0", 16);
    if (!Number.isNaN(firstHex) && ((firstHex & 0xfe00) === 0xfc00 || (firstHex & 0xffc0) === 0xfe80)) return false;
  }
  return true;
}

export function isAdSegmentOrPlaylistUrl(rawUrl) {
  return AD_SEGMENT_OR_URL_RE.test(String(rawUrl || ""));
}

export function isDirectEmbedPageUrl(rawUrl) {
  const s = String(rawUrl || "").trim().toLowerCase();
  if (!s.startsWith("http")) return false;
  if (/(?:vidmoly|vmbox|vmnow|vmpx|vmget)\.[a-z]+.*(?:\/embed-|\/w\/)/i.test(s)) return true;
  if (s.includes("hdfilmcehennemi.mobi/video/embed/")) return true;
  if (/hdfilmcehennemi\.[a-z]+\/rplayer\//i.test(s)) return true;
  if (/rapidvid\.[a-z]+\/(?:vx|e)\//i.test(s)) return true;
  if (/(?:filemoon|byse[a-z0-9-]*)\.[a-z0-9-]+\/(?:e|d)\/[a-z0-9_-]+/i.test(s)) return true;
  return false;
}

export function filterM3u8AdDiscontinuities(playlistText) {
  const text = String(playlistText || "");
  if (!text.includes("#EXTM3U") || !text.includes("#EXT-X-DISCONTINUITY")) return text;
  const lines = text.split(/\r?\n/);
  const out = [];
  let inAdBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const trimmedLn = ln.trim();
    if (trimmedLn.startsWith("#EXT-X-ENDLIST")) {
      inAdBlock = false;
      out.push(ln);
      continue;
    }
    if (trimmedLn === "#EXT-X-DISCONTINUITY") {
      // Peek ahead up to next discontinuity to see if any URI inside this segment slice matches known ad/betting markers.
      let sliceHasAd = false;
      for (let j = i + 1; j < lines.length; j++) {
        const probe = lines[j].trim();
        if (probe === "#EXT-X-DISCONTINUITY" || probe.startsWith("#EXT-X-ENDLIST")) break;
        if (probe && !probe.startsWith("#") && AD_SEGMENT_OR_URL_RE.test(probe)) {
          sliceHasAd = true;
          break;
        }
      }
      if (sliceHasAd) {
        inAdBlock = true;
        continue;
      }
      if (inAdBlock) {
        inAdBlock = false;
        out.push(ln);
        continue;
      }
    }
    if (!inAdBlock) out.push(ln);
  }
  return out.join("\n");
}

function encodeBaseA(n, radix) {
  let num = n;
  const alpha = "0123456789abcdefghijklmnopqrstuvwxyz";
  if (radix <= 36) {
    let s = "";
    do {
      s = alpha[num % radix] + s;
      num = Math.floor(num / radix);
    } while (num > 0);
    return s;
  }
  let s = "";
  do {
    const rem = num % radix;
    num = Math.floor(num / radix);
    s = (rem > 35 ? String.fromCharCode(rem + 29) : alpha[rem]) + s;
  } while (num > 0);
  return s;
}

export function unpackDeanEdwards(src) {
  const text = String(src || "");
  const m = text.match(
    /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('((?:\\.|[^'])*)',(\d+),(\d+),'((?:\\.|[^'])*)'\.split\('\|'\)/
  );
  if (!m) return "";
  const p = m[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\");
  const a = parseInt(m[2], 10);
  const c = parseInt(m[3], 10);
  const k = m[4].split("|");
  if (!Number.isFinite(a) || !Number.isFinite(c) || a < 2 || a > 62 || c < 0 || c > 20000) return "";
  const dict = Object.create(null);
  for (let i = c - 1; i >= 0; i--) {
    const key = encodeBaseA(i, a);
    dict[key] = (i < k.length && k[i]) ? k[i] : key;
  }
  return p.replace(/\b\w+\b/g, (w) => (Object.prototype.hasOwnProperty.call(dict, w) ? dict[w] : w));
}

function decodeHdfcBlock(srcHtml, callMatch, appendMobiDomain = false) {
  try {
    const fnName = callMatch[2];
    const arr = callMatch[3]
      ? JSON.parse(callMatch[3])
      : callMatch[4].split(callMatch[5]);
    if (!Array.isArray(arr) || arr.length < 3) return "";
    let fnIdx = srcHtml.indexOf(`var ${fnName} = function`);
    if (fnIdx < 0) fnIdx = srcHtml.indexOf(`var ${fnName}=function`);
    if (fnIdx < 0) fnIdx = srcHtml.indexOf(`function ${fnName}`);
    if (fnIdx < 0 || fnIdx >= callMatch.index) return "";
    const fnBody = srcHtml.slice(fnIdx, callMatch.index);

    const mSp = fnBody.match(/%\s*(\d+)\s*,\s*[a-zA-Z0-9_]+\s*=\s*(\d+)\s*\+\s*\([a-zA-Z0-9_]+\s*%\s*(\d+)\)/);
    const mod1 = mSp ? parseInt(mSp[1], 10) : 7;
    const off2 = mSp ? parseInt(mSp[2], 10) : 8;
    const mod2 = mSp ? parseInt(mSp[3], 10) : 5;
    const cf4 = arr.length - 2;
    const idx1 = mod2 ? off2 + (cf4 % mod2) : off2;
    if (idx1 < 0 || idx1 >= arr.length) return "";
    const jve5 = arr.splice(idx1, 1)[0];
    const idx2 = mod1 ? (cf4 % mod1) : 0;
    if (idx2 < 0 || idx2 >= arr.length) return "";
    const rawSeed = arr.splice(idx2, 1)[0];
    const d46 = (appendMobiDomain || fnBody.includes("hdfilmcehennemi.mobi"))
      ? `${rawSeed}hdfilmcehennemi.mobi`
      : rawSeed;
    let z81u = arr.join("");

    const mH1 = fnBody.match(/\*\s*(\d+)\s*\+\s*[a-zA-Z0-9_]+\)\s*%\s*(\d+)/);
    const hMul = mH1 ? parseInt(mH1[1], 10) : 37;
    const hMod = mH1 ? parseInt(mH1[2], 10) : 241;
    const isShiftAdd = fnBody.split("charAt")[0].includes("<<");
    let p8l = 0;
    let s51k1 = 0;
    for (let i = 0; i < d46.length; i++) {
      const c = d46.charCodeAt(i);
      p8l = (p8l * hMul + c) % hMod;
      s51k1 = isShiftAdd ? ((s51k1 + ((c << 1) ^ i)) & 255) : ((s51k1 ^ (c + i)) & 255);
    }

    const mK = fnBody.match(
      /=\s*\([a-zA-Z0-9_]+(?:\s*\*\s*(\d+))?\s*\+\s*[a-zA-Z0-9_]+\)\s*%\s*256\s*,\s*[a-zA-Z0-9_]+\s*=\s*\(([a-zA-Z0-9_]+)\s*%\s*(\d+)\)\s*\+\s*(\d+)\s*,\s*[a-zA-Z0-9_]+\s*=\s*\(\(([a-zA-Z0-9_]+)\s*\*\s*(\d+)\s*\+\s*[a-zA-Z0-9_]+\)\s*%\s*(\d+)\)\s*\+\s*1/
    );
    const kMul = mK && mK[1] ? parseInt(mK[1], 10) : 3;
    const vMod = mK ? parseInt(mK[3], 10) : 11;
    const vAdd = mK ? parseInt(mK[4], 10) : 5;
    const sMul = mK ? parseInt(mK[6], 10) : 251;
    const sMod = mK ? parseInt(mK[7], 10) : 65519;

    const mHvars = fnBody.match(/var\s+([a-zA-Z0-9_]+)\s*=\s*0\s*,\s*([a-zA-Z0-9_]+)\s*=\s*0/);
    const p8lName = mHvars ? mHvars[1] : "";
    const vVarVal = mK && mK[2] === p8lName ? p8l : s51k1;
    const sVar1Val = mK && mK[5] === p8lName ? p8l : s51k1;
    const sVar2Val = sVar1Val === p8l ? s51k1 : p8l;

    const g84k = (p8l * kMul + s51k1) % 256;
    const v9nc = (vVarVal % vMod) + vAdd;
    let sv3 = ((sVar1Val * sMul + sVar2Val) % sMod) + 1;

    const mChars = fnBody.match(
      /===\s*'([^']+)'\)\s*\{\s*[a-zA-Z0-9_]+\s*=\s*atob[\s\S]*?===\s*'([^']+)'\)\s*\{\s*[a-zA-Z0-9_]+\s*=\s*[a-zA-Z0-9_]+\.split\(''\)\.reverse[\s\S]*?charCodeAt\(0\)\s*-\s*(\d+)\)/
    );
    const chB64 = mChars ? mChars[1] : "7";
    const chRev = mChars ? mChars[2] : "3";
    const caesarSub = mChars ? parseInt(mChars[3], 10) : 96;

    for (let idx = jve5.length - 1; idx >= 0; idx--) {
      const op = jve5[idx];
      if (op === chB64) {
        z81u = atob(z81u);
      } else if (op === chRev) {
        z81u = z81u.split("").reverse().join("");
      } else {
        const shift = (26 - ((op.charCodeAt(0) - caesarSub) % 26)) % 26;
        z81u = z81u.replace(/[a-zA-Z]/g, (ch) => {
          const code = ch.charCodeAt(0);
          const base = code <= 90 ? 65 : 97;
          return String.fromCharCode(((code - base + shift) % 26) + base);
        });
      }
    }

    const mPrng = fnBody.match(/=\s*\([a-zA-Z0-9_]+\s*\*\s*(\d+)\s*\+\s*(\d+)\)\s*%\s*(\d+)\s*;/);
    const pMul = mPrng ? parseInt(mPrng[1], 10) : 97;
    const pAdd = mPrng ? parseInt(mPrng[2], 10) : 41;
    const pMod = mPrng ? parseInt(mPrng[3], 10) : 65519;

    const nLen = z81u.length;
    const swaps = new Int32Array(nLen);
    for (let i = nLen - 1; i >= 1; i--) {
      sv3 = (sv3 * pMul + pAdd) % pMod;
      swaps[i] = sv3 % (i + 1);
    }
    const arrChars = z81u.split("");
    for (let i = 1; i < nLen; i++) {
      const j = swaps[i];
      const tmp = arrChars[i];
      arrChars[i] = arrChars[j];
      arrChars[j] = tmp;
    }
    z81u = arrChars.join("");

    const afterJoin = fnBody.split("join('')").pop() || "";
    const mXmul = afterJoin.match(/\*\s*(\d+)\s*\+/);
    const xMul = mXmul ? parseInt(mXmul[1], 10) : 1;

    let q6h = g84k;
    const resBytes = new Uint8Array(z81u.length);
    for (let i = 0; i < z81u.length; i++) {
      const c = z81u.charCodeAt(i);
      q6h = (q6h * xMul + v9nc) % 256;
      resBytes[i] = (c ^ q6h) & 255;
      q6h = (q6h + c) % 256;
    }
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(resBytes).trim();
    if (decoded.startsWith("https://")) {
      const uObj = new URL(decoded);
      if (!isBlockedAdHost(uObj.hostname)) return decoded;
    }
  } catch {}
  return "";
}

export function decodeHdfcEmbedHtml(rawHtml) {
  const candidates = [];
  const unpacked = unpackDeanEdwards(rawHtml);
  if (unpacked) candidates.push(unpacked);
  if (rawHtml) candidates.push(String(rawHtml));

  for (const srcHtml of candidates) {
    const calls = [
      ...srcHtml.matchAll(
        /var\s+([a-zA-Z0-9_]+)\s*=\s*([a-zA-Z0-9_]+)\((?:(\[[^\]]+\])|"([^"]+)"\.split\("([^"]+)"\))\);/g
      ),
    ];
    for (let i = calls.length - 1; i >= 0; i--) {
      const call = calls[i];
      const decoded = decodeHdfcBlock(srcHtml, call, srcHtml.includes("hdfilmcehennemi.mobi"));
      if (decoded) return decoded;
    }
    const directM3u8 = srcHtml.match(/https?:\/\/[^\s'"<>]+\.m3u8[^\s'"<>]*/i);
    if (directM3u8) {
      try {
        const uObj = new URL(directM3u8[0]);
        if (!isBlockedAdHost(uObj.hostname)) return directM3u8[0];
      } catch {}
    }
  }
  return "";
}

function inferExtractorSubLang(rawLang, rawLabel = "", rawUrl = "") {
  const norm = (s) => String(s || "").replace(/İ/g, "i").replace(/I/g, "i").trim().toLowerCase();
  const l = norm(rawLang);
  const lbl = norm(rawLabel);
  const u = norm(rawUrl);
  const combo = `${l} ${lbl}`.trim();
  if (!combo && !u) return "";
  if (/(?:forced|foreign\s*only|signs)/i.test(combo) || /forced/i.test(u)) return "";
  if (/(?:^|[\s_\-[/(])(?:tr|tur|türk|turk|turkish|türkçe|turkce)(?:$|[\s_\-\])])/i.test(combo) || /(?:sub_tur|turkish|\.tur\.|\/tr\.vtt)/i.test(u)) return "tr";
  if (/(?:^|[\s_\-[/(])(?:en|eng|ing|english|ingilizce)(?:$|[\s_\-\])])/i.test(combo) || /(?:sub_eng|english|\.eng\.|\/en\.vtt)/i.test(u)) return "en";
  const map3 = { ger: "de", deu: "de", fre: "fr", fra: "fr", spa: "es", por: "pt", pob: "pt", ita: "it", rus: "ru", ara: "ar", nld: "nl", dut: "nl", pol: "pl", jpn: "ja", kor: "ko", zho: "zh", chi: "zh", aze: "az" };
  const tok = (l || lbl).split(/[-_\s]/)[0];
  if (map3[tok]) return map3[tok];
  if (/^[a-z]{2}$/.test(tok)) return tok;
  if (/\/1\.vtt(?:\?|$)/i.test(u) && !lbl) return "tr";
  if (/\/2\.vtt(?:\?|$)/i.test(u) && !lbl) return "en";
  return "";
}

function parseEmbedVttTracks(rhtml, sourceTag = "fhd_embed") {
  const subs = [];
  const seen = new Set();
  const cleanH = String(rhtml || "").replace(/\\\//g, "/");
  for (const m of cleanH.matchAll(/\{[^{}]*"file"\s*:\s*"(https?:\/\/[^"]+\.vtt[^"]*)"[^{}]*\}/gi)) {
    const blk = m[0];
    const u = m[1].trim();
    if (!u || seen.has(u) || /forced/i.test(u)) continue;
    const lm = blk.match(/"label"\s*:\s*"([^"]+)"/i);
    const lbl = lm ? lm[1] : "";
    const lang = inferExtractorSubLang("", lbl, u);
    if (lang) {
      seen.add(u);
      subs.push({ url: u, lang, source: sourceTag });
    }
  }
  return subs;
}

function decodeRapidvidToken(enc) {
  const t = atob(String(enc || "").split("").reverse().join(""));
  const key = "K9L";
  let o = "";
  for (let i = 0; i < t.length; i++) {
    o += String.fromCharCode(t.charCodeAt(i) - ((key.charCodeAt(i % 3) % 5) + 1));
  }
  const raw = atob(o);
  const bytes = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes).trim();
}

function parseRapidvidHtml(rhtml) {
  const subs = parseEmbedVttTracks(rhtml, "fhd_embed");
  const mP8 = String(rhtml || "").match(/window\._p8\s*=\s*'([^']+)'/);
  if (mP8) {
    try {
      const decObj = JSON.parse(decodeRapidvidToken(mP8[1]));
      const cmU = String(decObj?.cm || decObj?.tm || "").trim();
      for (const ct of decObj?.ct || []) {
        const su = String(ct?.file || "").trim();
        const sl = String(ct?.label || "").replace(/İ/g, "i").replace(/I/g, "i").toLowerCase();
        if (!su.startsWith("http") || sl.includes("forced")) continue;
        const lang = sl.includes("turk") || sl.includes("türk")
          ? "tr"
          : sl.includes("ing") || sl.includes("eng")
          ? "en"
          : sl.slice(0, 2);
        if (lang && !subs.some((x) => x.url === su)) subs.push({ url: su, lang, source: "fhd_embed" });
      }
      if (cmU.startsWith("http")) return { url: cmU, subs };
    } catch {}
  }
  const mFile = String(rhtml || "").match(/(?:["']?file["']?\s*:\s*)?av\(\s*['"]([^'"]+)['"]\s*\)/);
  if (mFile) {
    try {
      const decU = decodeRapidvidToken(mFile[1]);
      if (decU.startsWith("http")) return { url: decU, subs };
    } catch {}
  }
  return { url: "", subs };
}

const _EXTRACTOR_HOST_FAILS = new Map();
const _EXTRACTOR_HOST_OPEN_UNTIL = new Map();
const _CIRCUIT_ELIGIBLE_RE = /(?:sezonlukdizi\.|dizibox\.|diziyou\.|ddizimag\.|filmmodu\.|fullhdfilmizlesene\.|hdfilmcehennemi\.|webteizle\.|dizi\d*\.(?:life|plus)|dizipal\d+\.)/i;

async function fetchTextSafe(targetUrl, hdrs, fetchPublicFn, timeoutMs = 4500) {
  let hostKey = "";
  try {
    const h = new URL(targetUrl).hostname.toLowerCase();
    if (_CIRCUIT_ELIGIBLE_RE.test(h)) hostKey = h;
  } catch {}
  if (hostKey && Number(_EXTRACTOR_HOST_OPEN_UNTIL.get(hostKey) || 0) > Date.now()) {
    return "";
  }
  try {
    const { resp } = await fetchPublicFn(targetUrl, hdrs, 4, timeoutMs);
    if (!resp || !resp.ok) {
      const st = Number(resp?.status || 0);
      resp?.body?.cancel?.();
      if (hostKey && (st === 403 || (st >= 520 && st <= 530))) {
        const nextFails = (Number(_EXTRACTOR_HOST_FAILS.get(hostKey) || 0)) + 1;
        _EXTRACTOR_HOST_FAILS.set(hostKey, nextFails);
        if (nextFails >= 2) {
          _EXTRACTOR_HOST_OPEN_UNTIL.set(hostKey, Date.now() + 300_000);
          _EXTRACTOR_HOST_FAILS.set(hostKey, 0);
        }
      }
      return "";
    }
    if (hostKey) _EXTRACTOR_HOST_FAILS.delete(hostKey);
    return await resp.text();
  } catch {
    return "";
  }
}

function b64UrlToBytes(str) {
  const norm = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? 0 : 4 - (norm.length % 4);
  const bin = atob(norm + "=".repeat(pad));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Decrypt FileMoon/Byse AES-256-GCM playback payload using WebCrypto. */
export async function decryptFilemoonPlayback(pb) {
  if (!pb || typeof pb !== "object" || !pb.payload || !pb.iv) return null;
  const parts = Array.isArray(pb.key_parts) ? pb.key_parts : [];
  if (!parts.length) return null;
  const ver = String(pb.version || "").trim();
  const vNum = Number(ver);
  let selected = parts;
  if (Number.isInteger(vNum) && vNum >= 1 && vNum <= 20) {
    const a = vNum;
    const b = 31 - vNum;
    if (a >= 1 && b >= 1 && a <= parts.length && b <= parts.length && parts[a - 1] && parts[b - 1]) {
      selected = [parts[a - 1], parts[b - 1]];
    }
  }
  const keyChunks = selected.filter((p) => typeof p === "string" && p.length > 0).map(b64UrlToBytes);
  const totalLen = keyChunks.reduce((acc, c) => acc + c.length, 0);
  const rawKey = new Uint8Array(totalLen);
  let off = 0;
  for (const c of keyChunks) {
    rawKey.set(c, off);
    off += c.length;
  }
  const cryptoKey = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64UrlToBytes(pb.iv) },
    cryptoKey,
    b64UrlToBytes(pb.payload)
  );
  return JSON.parse(new TextDecoder().decode(decrypted));
}

async function extractFilemoonStream(embedUrl, u, _fetchPublicFn) {
  const mCode = u.pathname.match(/\/(?:e|d)\/([a-z0-9_-]+)/i);
  if (!mCode || u.protocol !== "https:") return null;
  if (!/^(?:[a-z0-9-]+\.)?(?:filemoon|byse[a-z0-9-]*)\.(?:sx|to|in|wf|nl|biz|org|com|net|cc|xyz|pro|site|online)$/i.test(u.hostname)) return null;
  const code = mCode[1];
  const embRef = `${u.origin}/e/${code}`;

  if (typeof _fetchPublicFn !== "function") return null;

  let targetOrigin = u.origin;
  let targetRef = embRef;
  let apiUrl = `${u.origin}/api/videos/${encodeURIComponent(code)}`;
  // Byse v2026 two-step embed_frame_url resolution (avoids 404 honeypot URL on main host)
  if (/byse/i.test(u.hostname)) {
    try {
      const detailsUrl = `${u.origin}/api/videos/${encodeURIComponent(code)}/embed/details`;
      if (isPublicHttpUrl(detailsUrl)) {
        const { resp: detResp } = await _fetchPublicFn(
          detailsUrl,
          { "User-Agent": UA_EDGE, Referer: embRef, Accept: "application/json, text/plain, */*" },
          0,
          4000
        );
        if (detResp?.ok) {
          const detJson = await detResp.json().catch(() => null);
          const frameUrl = String(detJson?.embed_frame_url || "").trim();
          if (frameUrl.startsWith("https://") && isPublicHttpUrl(frameUrl)) {
            const fu = new URL(frameUrl);
            if (!isBlockedAdHost(fu.hostname)) {
              targetOrigin = fu.origin;
              targetRef = frameUrl;
              apiUrl = `${fu.origin}/api/videos/${encodeURIComponent(code)}`;
            }
          }
        } else {
          detResp?.body?.cancel?.();
        }
      }
    } catch {}
  }

  if (!isPublicHttpUrl(apiUrl)) return null;
  let rawJson = "";
  try {
    const reqHdrs = {
      "User-Agent": UA_EDGE,
      Referer: targetRef,
      Accept: "application/json, text/plain, */*",
    };
    if (targetOrigin !== u.origin) {
      reqHdrs.Origin = targetOrigin;
      reqHdrs["X-Embed-Parent"] = embRef;
    }
    const { resp } = await _fetchPublicFn(apiUrl, reqHdrs, 0, 5500);
    if (resp?.ok) rawJson = await resp.text();
    else resp?.body?.cancel?.();
  } catch {
    return null;
  }
  if (!rawJson) return null;
  let data;
  try {
    data = JSON.parse(rawJson);
  } catch {
    return null;
  }
  const decoded = await decryptFilemoonPlayback(data?.playback).catch(() => null);
  const sources = Array.isArray(decoded?.sources) ? decoded.sources : [];
  const hlsSrc = sources.find((s) => /master/i.test(String(s?.url || "")) && /mpegurl|\.m3u8/i.test(String(s?.mime_type || s?.url || "")))
    || sources.find((s) => /mpegurl|\.m3u8/i.test(String(s?.mime_type || s?.url || "")))
    || sources[0];
  if (!hlsSrc?.url) return null;
  try {
    if (isBlockedAdHost(new URL(hlsSrc.url).hostname)) return null;
  } catch {
    return null;
  }
  const subs = (Array.isArray(decoded?.tracks) ? decoded.tracks : Array.isArray(data?.tracks) ? data.tracks : [])
    .filter((t) => t?.url && (!t.kind || t.kind === "captions" || t.kind === "subtitles"))
    .map((t) => {
      const lang = inferExtractorSubLang(t.lang || t.language || "", t.label || "", t.url);
      return lang ? { lang, url: t.url, source: "hls_filemoon" } : null;
    })
    .filter(Boolean);
  return { url: hlsSrc.url, referer: `${targetOrigin}/`, subs, tag: "hls_filemoon" };
}

export async function resolveEmbedHtmlToHls(embedUrl, fetchPublicFn) {
  const raw = String(embedUrl || "").trim();
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (/(?:filemoon|byse[a-z0-9-]*)\.[a-z0-9-]+/i.test(u.hostname)) {
    return await extractFilemoonStream(raw, u, fetchPublicFn);
  }
  if (isBlockedAdHost(u.hostname)) return null;
  const low = raw.toLowerCase();

  // 1. Vidmoly (.biz / vmbox / vmnow / vmpx / vmget)
  if (/(?:vidmoly|vmbox|vmnow|vmpx|vmget)\.[a-z]+/i.test(u.hostname)) {
    const vmUrl = raw.replace(/(?:vidmoly|vmbox|vmnow|vmpx|vmget)\.[a-z]+/i, "vidmoly.biz");
    const refHdr = low.includes("webteizle") ? "https://webteizle.info/" : (low.includes("cizgimax") ? "https://cizgimax.online/" : "https://www.dizibox.live/");
    let html = await fetchTextSafe(
      raw,
      { "User-Agent": UA_EDGE, Referer: refHdr, "Accept-Language": "tr-TR,tr;q=0.9" },
      fetchPublicFn,
      5000
    );
    const pickBestM3u8 = (srcHtml) => {
      if (!srcHtml) return null;
      const all = [...srcHtml.matchAll(/https?:\/\/[^\s'"<>]+\.m3u8[^\s'"<>]*/gi)]
        .map((x) => x[0])
        .filter((uStr) => {
          try { return !isBlockedAdHost(new URL(uStr).hostname); } catch { return false; }
        });
      if (!all.length) return null;
      return all.find((uStr) => /master/i.test(uStr)) || all[0];
    };
    let bestM3 = pickBestM3u8(html);
    if (!bestM3 && vmUrl !== raw) {
      html = await fetchTextSafe(
        vmUrl,
        { "User-Agent": UA_EDGE, Referer: refHdr, "Accept-Language": "tr-TR,tr;q=0.9" },
        fetchPublicFn,
        4500
      );
      bestM3 = pickBestM3u8(html);
    }
    if (bestM3) {
      return { url: bestM3, referer: `${u.origin}/`, subs: [], tag: "hls" };
    }
    return null;
  }

  // 2. HDFilmcehennemi rplayer / mobi
  if (low.includes("hdfilmcehennemi.mobi/video/embed/") || /hdfilmcehennemi\.[a-z]+\/rplayer\//i.test(low)) {
    const isMobi = low.includes("hdfilmcehennemi.mobi");
    const hdfcOrigin = isMobi ? "https://www.hdfilmcehennemi.land" : u.origin;
    const html = await fetchTextSafe(
      raw,
      { "User-Agent": UA_EDGE, Referer: `${hdfcOrigin}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
      fetchPublicFn,
      4500
    );
    if (!html) return null;
    const dec = decodeHdfcEmbedHtml(html);
    if (dec) {
      return {
        url: dec,
        referer: isMobi ? "https://hdfilmcehennemi.mobi/" : `${hdfcOrigin}/`,
        subs: parseEmbedVttTracks(html, "hfnl_embed"),
        tag: "hls_hfnl_multi",
      };
    }
    return null;
  }

  // 3. Rapidvid
  if (/rapidvid\.[a-z]+/i.test(u.hostname)) {
    const html = await fetchTextSafe(
      raw,
      { "User-Agent": UA_EDGE, Referer: "https://www.fullhdfilmizlesene.now/", "Accept-Language": "tr-TR,tr;q=0.9" },
      fetchPublicFn,
      4500
    );
    if (!html) return null;
    const parsed = parseRapidvidHtml(html);
    if (parsed.url) {
      try {
        if (!isBlockedAdHost(new URL(parsed.url).hostname)) {
          return { url: parsed.url, referer: "https://rapidvid.org/", subs: parsed.subs, tag: "hls_fhd_multi" };
        }
      } catch {}
    }
    return null;
  }

  return null;
}

function normTitleTokens(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function normTitleTokensJoined(s) {
  return normTitleTokens(String(s || "").replace(/['’`´]/g, ""));
}

function rot13Decode(s) {
  return String(s || "").replace(/[a-zA-Z]/g, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - b + 13) % 26) + b);
  });
}

async function extractFullhdMoviePage(pageUrl, fetchPublicFn) {
  const html = await fetchTextSafe(
    pageUrl,
    { "User-Agent": UA_EDGE, Referer: "https://www.fullhdfilmizlesene.now/", "Accept-Language": "tr-TR,tr;q=0.9" },
    fetchPublicFn,
    4500
  );
  if (!html) return null;
  const scxM = html.match(/scx\s*=\s*(\{[\s\S]*?\});/);
  if (!scxM) return null;
  let scx;
  try {
    scx = JSON.parse(scxM[1]);
  } catch {
    return null;
  }
  const vodCandidates = [];
  for (const val of Object.values(scx)) {
    const tList = val?.sx?.t;
    if (!Array.isArray(tList)) continue;
    for (const tok of tList) {
      if (typeof tok !== "string" || !tok) continue;
      try {
        let b64 = rot13Decode(tok);
        while (b64.length % 4 !== 0) b64 += "=";
        const u = new TextDecoder("utf-8", { fatal: false })
          .decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))
          .trim();
        if (u.startsWith("http") && /rapidvid/i.test(u) && !vodCandidates.includes(u)) {
          vodCandidates.push(u);
        }
      } catch {}
    }
  }
  for (const vodU of vodCandidates.slice(0, 3)) {
    const out = await resolveEmbedHtmlToHls(vodU, fetchPublicFn);
    if (out?.url) {
      const fhdRef = out.referer || "https://rapidvid.org/";
      const m3Txt = await fetchTextSafe(
        out.url,
        { "User-Agent": UA_EDGE, Referer: fhdRef, Accept: "*/*" },
        fetchPublicFn,
        2500
      );
      const fhdAud = detectM3u8AudioLangs(m3Txt);
      const audioLangs = fhdAud.langs.length ? fhdAud.langs : ["orig"];
      const label = fhdAud.hasTr && fhdAud.hasOrig
        ? "📡 FullHDFilm · Türkçe Dublaj + Orijinal (1080p HLS)"
        : fhdAud.hasTr
        ? "📡 FullHDFilm · Türkçe Dublaj (1080p HLS)"
        : "📡 FullHDFilm · Orijinal / Altyazılı (1080p HLS)";
      return {
        ...out,
        streams: [{ url: out.url, referer: fhdRef, label, audioLangs }],
      };
    }
  }
  return null;
}

export async function extractFullhdSearchMovie({ title, displayTitle, originalTitle, year = "" }, fetchPublicFn) {
  const FHD_ORIGIN = "https://www.fullhdfilmizlesene.now";
  const reqTitles = [originalTitle, displayTitle, title]
    .map((x) => String(x || "").replace(/\(\d{4}\)/g, "").trim())
    .filter(Boolean);
  if (!reqTitles.length) return null;
  const qList = [];
  for (const t of reqTitles) {
    if (!qList.includes(t)) qList.push(t);
  }
  for (const t of reqTitles) {
    if (t.includes(":")) {
      const pre = t.split(":")[0].trim();
      if (pre.length >= 3 && !qList.includes(pre)) qList.push(pre);
    }
  }

  const fhdHost = "www.fullhdfilmizlesene.now";
  if (Number(_EXTRACTOR_HOST_OPEN_UNTIL.get(fhdHost) || 0) > Date.now()) return null;

  let bestUrl = "";
  let bestScore = 0;
  for (const q of qList.slice(0, 3)) {
    let html = "";
    try {
      const { resp } = await fetchPublicFn(
        `${FHD_ORIGIN}/arama/${encodeURIComponent(q)}`,
        { "User-Agent": UA_EDGE, Referer: `${FHD_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
        4,
        4000
      );
      if (!resp || !resp.ok) {
        const st = Number(resp?.status || 0);
        resp?.body?.cancel?.();
        if (st === 403 || st === 429 || (st >= 520 && st <= 530)) {
          _EXTRACTOR_HOST_OPEN_UNTIL.set(fhdHost, Date.now() + 300_000);
          break;
        }
        continue;
      }
      _EXTRACTOR_HOST_FAILS.delete(fhdHost);
      html = await resp.text();
    } catch {
      continue;
    }
    if (!html) continue;
    const itemRe = /<li[^>]+class=["'][^"']*\bfilm\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
    let m;
    while ((m = itemRe.exec(html)) !== null) {
      const block = m[1];
      const hrefM = block.match(/href=["'](https?:\/\/(?:www\.)?fullhdfilmizlesene\.[a-z]+\/film\/[^"']+)["']/i);
      if (!hrefM?.[1]) continue;
      const trTitle = decodeHtmlEntitiesBasic(block.match(/<span[^>]+class=["']film-title["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || "");
      const origTitle = decodeHtmlEntitiesBasic(block.match(/<span[^>]+class=["']kt["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || "");
      const yrM = block.match(/<span[^>]+class=["']film-yil["'][^>]*>\s*(\d{4})\s*<\/span>/i);
      const cardYear = yrM ? yrM[1] : "";
      const cands = [trTitle, origTitle].filter(Boolean);
      for (const ct of cands) {
        const sc = titlesMatchScore(cardYear ? `${ct} (${cardYear})` : ct, reqTitles, year);
        if (sc > bestScore) {
          bestScore = sc;
          bestUrl = hrefM[1];
        }
      }
    }
    if (bestScore >= 90) break;
  }
  if (!bestUrl || bestScore < 45) return null;
  return await extractFullhdMoviePage(bestUrl, fetchPublicFn);
}

async function extractHdfcPage(pageUrl, mtype, s, e, fetchPublicFn) {
  let targetUrl = String(pageUrl || "").trim().replace(/^(https?:\/\/(?:www\.)?)hdfilmcehennemi\.nl\b/i, "$1hdfilmcehennemi.land");
  if (!targetUrl.startsWith("http")) return null;
  if (mtype === "tv" && /\/dizi\/[^/]+\/?$/i.test(targetUrl)) {
    targetUrl = `${targetUrl.replace(/\/+$/, "")}/sezon-${s}/bolum-${e}/`;
  }
  let hdfcOrigin = "https://www.hdfilmcehennemi.land";
  try {
    hdfcOrigin = new URL(targetUrl).origin;
  } catch {}
  const baseHdrs = {
    "User-Agent": UA_EDGE,
    Referer: `${hdfcOrigin}/`,
    "Accept-Language": "tr-TR,tr;q=0.9",
  };
  const html = await fetchTextSafe(targetUrl, baseHdrs, fetchPublicFn, 4500);
  if (!html) return null;

  // 1. Collect AJAX buttons first, ordering Rapidrame before Close because Rapidrame rplayer is actively served.
  const btnMatches = [
    ...html.matchAll(/<button[^>]+class="[^"]*alternative-link[^"]*"[^>]+data-video="(\d+)"[^>]*>([\s\S]*?)<\/button>/gi),
  ];
  btnMatches.sort((a, b) => {
    const la = a[2].toLowerCase().includes("rapidrame") ? 0 : 1;
    const lb = b[2].toLowerCase().includes("rapidrame") ? 0 : 1;
    return la - lb;
  });

  const embedUrls = [];
  for (const bm of btnMatches.slice(0, 3)) {
    const vid = bm[1];
    try {
      const ajJson = await fetchTextSafe(
        `${hdfcOrigin}/video/${vid}/`,
        {
          "User-Agent": UA_EDGE,
          Referer: targetUrl,
          Origin: hdfcOrigin,
          Accept: "*/*",
          "X-Requested-With": "fetch",
        },
        fetchPublicFn,
        4000
      );
      if (!ajJson) continue;
      const obj = JSON.parse(ajJson);
      const frag = String(obj?.data?.html || "").replace(/\\\//g, "/");
      const mSrc = frag.match(/(?:data-src|src)=["']([^"']+)["']/i);
      if (mSrc?.[1]?.startsWith("http") && !embedUrls.includes(mSrc[1])) embedUrls.push(mSrc[1]);
    } catch {}
  }

  // 2. Also collect inline iframe src/data-src in page HTML as backup (including .land WP oldmovie iframes).
  const cleanPage = html.replace(/\\\//g, "/");
  for (const mInl of cleanPage.matchAll(
    /https:\/\/(?:www\.hdfilmcehennemi\.(?:nl|land)\/rplayer\/|hdfilmcehennemi\.mobi\/video\/embed\/)[^\s"'<>]+/gi
  )) {
    if (!embedUrls.includes(mInl[0])) embedUrls.push(mInl[0]);
  }
  if (!embedUrls.length) {
    for (const mIfr of cleanPage.matchAll(/<iframe[^>]+(?:data-src|src)=["'](https?:\/\/[^"']+)["']/gi)) {
      const u = mIfr[1];
      if (!/(?:youtube\.com|youtu\.be|googletagmanager|facebook\.com)/i.test(u) && !embedUrls.includes(u)) {
        embedUrls.push(u);
      }
    }
  }

  for (const eu of embedUrls) {
    const out = await resolveEmbedHtmlToHls(eu, fetchPublicFn);
    if (out?.url) return out;
  }
  return null;
}

const WT_ALLOWED_HOST_RE = /^webteizle\.[a-z]+$/i;

function slugifyAscii(s) {
  return String(s || "")
    .replace(/\(\d{4}\)/g, " ")
    .toLowerCase()
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function extractSequelTag(str) {
  const s = String(str || "").replace(/\(\d{4}\)/g, "").toLowerCase();
  const m = s.match(/(?:part\s*([2-9]|ii|iii|iv|v|vi)|bolum\s*([2-9])|\b([2-9]|ii|iii|iv|v|vi)\b)/i);
  if (!m) return "";
  const raw = (m[1] || m[2] || m[3] || "").toLowerCase();
  const rom = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6" };
  return rom[raw] || raw;
}

function scoreTitleCandidateWithToks(rtNoYear, rToks, candToks, candSeq, candYearM, reqYear) {
  if (!rToks.length) return -1;
  const hits = rToks.filter((t) => candToks.includes(t)).length;
  if (hits === 0) return -1;
  if (reqYear && candYearM) {
    const diff = Math.abs(Number(reqYear) - Number(candYearM[1]));
    if (diff > 2) return -1;
  }
  const rSeq = extractSequelTag(rtNoYear);
  if (candSeq && rSeq && candSeq !== rSeq) return -1;
  if (rToks.length >= 3 && hits < Math.ceil(rToks.length * 0.8)) return -1;
  if (rToks.length === 2 && hits < 2) return -1;
  if (rToks.length === 1 && candToks.length > 2) return -1;
  const missing = rToks.length - hits;
  const extra = Math.max(0, candToks.length - hits);
  let score = (hits / Math.max(rToks.length, candToks.length)) * 100 - missing * 35 - extra * 12;
  if ((candSeq && !rSeq) || (!candSeq && rSeq)) {
    score -= 30;
  }
  if (reqYear && candYearM) {
    const diff = Math.abs(Number(reqYear) - Number(candYearM[1]));
    score += diff === 0 ? 15 : 5;
  }
  return score;
}

function scoreTitleCandidate(rtNoYear, candToks, candSeq, candYearM, reqYear, candToksJoined = null) {
  let best = scoreTitleCandidateWithToks(rtNoYear, normTitleTokens(rtNoYear), candToks, candSeq, candYearM, reqYear);
  if (candToksJoined && /['’`´]/.test(rtNoYear)) {
    const scJ = scoreTitleCandidateWithToks(rtNoYear, normTitleTokensJoined(rtNoYear), candToksJoined, candSeq, candYearM, reqYear);
    if (scJ > best) best = scJ;
  }
  return best;
}

function scoreDualSlugMatch(slugClean, reqTitles, candYear = "", reqYear = "") {
  const slugToks = normTitleTokensJoined(slugClean);
  if (slugToks.length < 3) return -1;
  const candYrNum = /^\d{4}$/.test(String(candYear || "")) ? Number(candYear) : 0;
  const reqYrNum = /^\d{4}/.test(String(reqYear || "")) ? Number(String(reqYear).slice(0, 4)) : 0;
  if (candYrNum && reqYrNum && Math.abs(candYrNum - reqYrNum) > 2) return -1;
  const candSeq = extractSequelTag(slugClean);
  let best = -1;
  for (const rt of reqTitles) {
    const rtNoYear = String(rt || "").replace(/\(\d{4}\)/g, "").trim();
    if (!rtNoYear) continue;
    const rSeq = extractSequelTag(rtNoYear);
    if (candSeq && rSeq && candSeq !== rSeq) continue;
    const tokVariants = [normTitleTokens(rtNoYear), normTitleTokensJoined(rtNoYear)];
    for (const rToks of tokVariants) {
      if (rToks.length < 2 || rToks.length >= slugToks.length) continue;
      const prefixMatch = rToks.every((t, idx) => slugToks[idx] === t);
      const suffixOff = slugToks.length - rToks.length;
      const suffixMatch = rToks.every((t, idx) => slugToks[suffixOff + idx] === t);
      if (!prefixMatch && !suffixMatch) continue;
      let sc = 82;
      if ((candSeq && !rSeq) || (!candSeq && rSeq)) sc -= 30;
      if (candYrNum && reqYrNum) {
        const diff = Math.abs(candYrNum - reqYrNum);
        sc += diff === 0 ? 15 : 5;
      }
      if (sc > best) best = sc;
    }
  }
  return best;
}

function titlesMatchScore(candRaw, reqTitles, reqYear = "") {
  const candClean = String(candRaw || "").replace(/\s+\d+\.\s*Sezon.*$/i, "").trim();
  const candYearM = candClean.match(/\((\d{4})\)/);
  const candNoYear = candClean.replace(/\(\d{4}\)/g, "").trim();
  const candToks = normTitleTokens(candNoYear);
  const candToksJoined = normTitleTokensJoined(candNoYear);
  if (!candToks.length) return -1;
  const candSeq = extractSequelTag(candNoYear);
  let best = -1;
  for (const rt of reqTitles) {
    const rtNoYear = String(rt || "").replace(/\(\d{4}\)/g, "").trim();
    const sc = scoreTitleCandidate(rtNoYear, candToks, candSeq, candYearM, reqYear, candToksJoined);
    if (sc > best) best = sc;
    if (rtNoYear.includes(":")) {
      const pre = rtNoYear.split(":")[0].trim();
      const reqYrNum = /^\d{4}/.test(String(reqYear || "").trim()) ? Number(String(reqYear).trim().slice(0, 4)) : 0;
      const yearMismatch = Boolean(reqYrNum && (!candYearM || reqYrNum !== Number(candYearM[1])));
      if (!yearMismatch && normTitleTokens(pre).length >= 2 && extractSequelTag(rtNoYear) === candSeq) {
        const preSc = scoreTitleCandidate(pre, candToks, candSeq, candYearM, reqYear, candToksJoined);
        if (preSc >= 0 && preSc - 18 > best) best = preSc - 18;
      }
    }
  }
  return best;
}

async function postWebteizleForm(path, bodyStr, referer, timeoutMs = 4500, _fetchPublicFn = null) {
  const u = new URL(`https://webteizle.info${path}`);
  const hostKey = u.hostname.toLowerCase();
  if (!WT_ALLOWED_HOST_RE.test(hostKey)) return "";
  if (Number(_EXTRACTOR_HOST_OPEN_UNTIL.get(hostKey) || 0) > Date.now()) return null;
  try {
    const r = await fetch(u.toString(), {
      method: "POST",
      headers: {
        "User-Agent": UA_EDGE,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        Referer: referer,
        Origin: "https://webteizle.info",
      },
      body: bodyStr,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) {
      const st = Number(r.status || 0);
      r.body?.cancel?.();
      if (st === 403 || st === 429 || (st >= 520 && st <= 530)) {
        _EXTRACTOR_HOST_OPEN_UNTIL.set(hostKey, Date.now() + 300_000);
        return null;
      }
      return "";
    }
    _EXTRACTOR_HOST_FAILS.delete(hostKey);
    const buf = await r.arrayBuffer();
    return decodeTurkishLegacyText(buf);
  } catch {
    return "";
  }
}

const CP1254_HIGH = {
  0x80: "\u20ac", 0x82: "\u201a", 0x83: "\u0192", 0x84: "\u201e", 0x85: "\u2026", 0x86: "\u2020", 0x87: "\u2021",
  0x88: "\u02c6", 0x89: "\u2030", 0x8a: "\u0160", 0x8b: "\u2039", 0x8c: "\u0152", 0x91: "\u2018", 0x92: "\u2019",
  0x93: "\u201c", 0x94: "\u201d", 0x95: "\u2022", 0x96: "\u2013", 0x97: "\u2014", 0x98: "\u02dc", 0x99: "\u2122",
  0x9a: "\u0161", 0x9b: "\u203a", 0x9c: "\u0153", 0x9f: "\u0178",
  0xd0: "\u011e", 0xdd: "\u0130", 0xde: "\u015e", 0xf0: "\u011f", 0xfd: "\u0131", 0xfe: "\u015f",
};

export function decodeTurkishLegacyText(buf) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {}
  try {
    return new TextDecoder("windows-1254").decode(buf);
  } catch {}
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += b < 0x80 ? String.fromCharCode(b) : (CP1254_HIGH[b] || String.fromCharCode(b));
  }
  return out;
}

async function extractWebteizleMovie({ title, displayTitle, originalTitle, year }, fetchPublicFn) {
  const fullTitles = [];
  const searchQueries = [];
  for (const qRaw of [originalTitle, title, displayTitle]) {
    const clean = String(qRaw || "").replace(/\(\d{4}\)/g, "").trim();
    if (!clean) continue;
    if (!fullTitles.includes(clean)) fullTitles.push(clean);
    if (!searchQueries.includes(clean)) searchQueries.push(clean);
  }
  for (const clean of [...fullTitles]) {
    if (clean.includes(":")) {
      const parts = clean.split(":");
      const pre = parts[0].trim();
      const post = parts.slice(1).join(":").trim();
      if (pre.length >= 4 && !searchQueries.includes(pre)) searchQueries.push(pre);
      if (post.length >= 4 && !searchQueries.includes(post)) searchQueries.push(post);
    }
    if (/[\-–—]/.test(clean)) {
      const segs = clean.split(/[\-–—]/).map((s) => s.trim()).filter((s) => s.length >= 4);
      for (const seg of segs) {
        if (!searchQueries.includes(seg)) searchQueries.push(seg);
        const noArt = seg.replace(/^(?:the|a|an)\s+/i, "").trim();
        if (noArt.length >= 4 && !searchQueries.includes(noArt)) searchQueries.push(noArt);
      }
    }
    const firstWord = clean.split(/\s+/)[0].trim();
    if (firstWord.length >= 4 && !searchQueries.includes(firstWord)) searchQueries.push(firstWord);
  }
  if (!searchQueries.length) return null;

  let pickedPath = "";
  let bestScore = -1;
  const searchRaws = await Promise.all(
    searchQueries.slice(0, 5).map((q) =>
      postWebteizleForm("/ajax/arama.asp", `q=${encodeURIComponent(q)}`, "https://webteizle.info/", 3800, fetchPublicFn).catch(() => null)
    )
  );
  for (const raw of searchRaws) {
    if (!raw) continue;
    let items = [];
    try {
      items = JSON.parse(raw)?.results?.filmler?.results || [];
    } catch {
      continue;
    }
    for (const it of items) {
      const u = String(it?.url || "").trim();
      if (!u.startsWith("/hakkinda/")) continue;
      const itTitle = String(it?.title || "").trim();
      const itDesc = String(it?.description || "").trim();
      const ym = itTitle.match(/\((\d{4})\)/);
      const sc1 = titlesMatchScore(itTitle, fullTitles, year);
      const sc2 = itDesc ? titlesMatchScore(ym ? `${itDesc} (${ym[1]})` : itDesc, fullTitles, year) : -1;
      const sc = Math.max(sc1, sc2);
      if (sc > bestScore) {
        bestScore = sc;
        pickedPath = u;
      }
    }
  }
  if (!pickedPath || bestScore < 40) return null;

  const hakkindaHtml = await fetchTextSafe(
    `https://webteizle.info${pickedPath}`,
    { "User-Agent": UA_EDGE, Referer: "https://webteizle.info/" },
    fetchPublicFn,
    4500
  );
  if (!hakkindaHtml) return null;

  const slug = pickedPath.split("/").pop() || "";
  const allWatchLinks = [];
  for (const m of hakkindaHtml.matchAll(/href="(\/izle\/(?:altyazi|dublaj)\/[a-z0-9-]+)"/gi)) {
    if (!allWatchLinks.includes(m[1])) allWatchLinks.push(m[1]);
  }
  const slugWords = slug.split("-").filter((w) => w.length >= 3);
  const ownLinks = slug
    ? allWatchLinks.filter((u) => u.endsWith(`/${slug}`) || u.includes(`/${slug}-`) || (slugWords.length >= 2 && slugWords.every((w) => u.includes(w))))
    : [];
  const candPool = ownLinks;
  const dubLink = candPool.find((u) => u.includes("/dublaj/"));
  const subLink = candPool.find((u) => u.includes("/altyazi/"));
  const watchLinks = [dubLink, subLink, ...candPool].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx).slice(0, 2);
  if (!watchLinks.length) return null;

  const resolvedStreams = [];
  const seenStreamPaths = new Set();
  let primarySubs = [];
  await Promise.all(watchLinks.map(async (wl) => {
    const izUrl = `https://webteizle.info${wl}`;
    const izHtml = await fetchTextSafe(izUrl, { "User-Agent": UA_EDGE, Referer: "https://webteizle.info/" }, fetchPublicFn, 3800);
    const idM = izHtml.match(/data-id=["'](\d+)["']/i);
    if (!idM) return;
    const isDub = wl.includes("/dublaj/");
    const activeDilM = izHtml.match(/active[^>]{0,80}data-dil=["']?(\d+)["']?|data-dil=["']?(\d+)["']?[^>]{0,80}active/i);
    const dilVal = isDub ? "0" : (activeDilM?.[1] || activeDilM?.[2] || "1");
    const altRaw = await postWebteizleForm("/ajax/dataAlternatif3.asp", `filmid=${idM[1]}&dil=${dilVal}&s=&b=&bot=0`, izUrl, 3800, fetchPublicFn);
    let alts = [];
    try {
      alts = JSON.parse(altRaw)?.data || [];
    } catch {
      return;
    }
    const candidates = [
      { alt: alts.find((a) => /vidmoly/i.test(String(a?.baslik || ""))), kind: "vidmoly" },
      { alt: alts.find((a) => /filemoon/i.test(String(a?.baslik || ""))), kind: "filemoon" },
    ].filter((c) => c.alt?.id);
    await Promise.all(candidates.map(async (cand) => {
      const embRaw = await postWebteizleForm("/ajax/dataEmbed.asp", `id=${cand.alt.id}`, izUrl, 3800, fetchPublicFn);
      if (!embRaw) return;
      let embedTarget = "";
      if (cand.kind === "vidmoly") {
        const vmId =
          embRaw.match(/vidmoly\(\s*['"]([a-z0-9_-]+)['"]/i)?.[1] ||
          embRaw.match(/(?:vidmoly|vmbox|vmnow|vmpx|vmget)\.[a-z]+\/(?:embed-|w\/)([a-z0-9_-]+)/i)?.[1];
        if (vmId) embedTarget = `https://vidmoly.biz/embed-${vmId}.html`;
      } else {
        const fmFullM = embRaw.match(/https?:\/\/(?:filemoon|byse[a-z0-9-]*)\.[a-z0-9-]+\/(?:e|d)\/[a-z0-9_-]+/i);
        const fmId =
          embRaw.match(/filemoon\(\s*['"]([a-z0-9_-]+)['"]/i)?.[1] ||
          embRaw.match(/(?:filemoon|byse[a-z0-9-]*)\.[a-z0-9-]+\/(?:e|d)\/([a-z0-9_-]+)/i)?.[1];
        if (fmFullM?.[0]) embedTarget = fmFullM[0];
        else if (fmId) embedTarget = `https://filemoon.sx/e/${fmId}`;
      }
      if (!embedTarget) return;
      if (cand.kind === "vidmoly") {
        const vmEmbed = await verifyVidmolyViaVercel(embedTarget, "webteizle", fetchPublicFn);
        if (vmEmbed && !resolvedStreams.some((x) => x.url === vmEmbed)) {
          resolvedStreams.push({
            url: vmEmbed,
            referer: "https://vidmoly.biz/",
            label: isDub ? "📡 Webteizle · Türkçe Dublaj · VidMoly" : "📡 Webteizle · Türkçe Altyazılı · VidMoly",
            audioLangs: isDub ? ["tr"] : ["orig"],
            source: "webteizle",
            tag: "hls_wt_vm",
          });
        }
        return;
      }
      const res = await resolveEmbedHtmlToHls(embedTarget, fetchPublicFn);
      let pathKey = res?.url || "";
      try {
        const pu = new URL(res.url);
        pathKey = `${pu.hostname}${pu.pathname}`;
      } catch {}
      if (res?.url && !resolvedStreams.some((x) => x.url === res.url) && !seenStreamPaths.has(pathKey)) {
        seenStreamPaths.add(pathKey);
        const srvTag = cand.kind === "filemoon" ? "FileMoon" : "VidMoly";
        const refOut = res.referer || (cand.kind === "vidmoly" ? "https://vidmoly.biz/" : "https://filemoon.sx/");
        const m3Txt = await fetchTextSafe(res.url, { "User-Agent": UA_EDGE, Referer: refOut, Accept: "*/*" }, fetchPublicFn, 2500);
        const wtAud = detectM3u8AudioLangs(m3Txt);
        let audioLangs = isDub ? ["tr"] : ["orig"];
        let label = isDub ? `📡 Webteizle · Türkçe Dublaj · ${srvTag}` : `📡 Webteizle · Türkçe Altyazılı · ${srvTag}`;
        if (wtAud.hasTr && wtAud.hasOrig) {
          audioLangs = wtAud.langs;
          label = `📡 Webteizle · Türkçe Dublaj + Orijinal · ${srvTag}`;
        } else if (!wtAud.hasTr && wtAud.hasOrig) {
          audioLangs = wtAud.langs;
          label = `📡 Webteizle · Türkçe Altyazılı · ${srvTag}`;
        } else if (wtAud.hasTr) {
          audioLangs = ["tr"];
          label = `📡 Webteizle · Türkçe Dublaj · ${srvTag}`;
        }
        resolvedStreams.push({
          url: res.url,
          referer: refOut,
          label,
          audioLangs,
        });
        if (!primarySubs.length && res.subs?.length) primarySubs = res.subs;
      }
    }));
  }));
  if (!resolvedStreams.length) return null;
  resolvedStreams.sort((a, b) => {
    const aVm = isVmpxOrVidmolyUrl(a.url) ? 1 : 0;
    const bVm = isVmpxOrVidmolyUrl(b.url) ? 1 : 0;
    return aVm - bVm;
  });
  return {
    url: resolvedStreams[0].url,
    referer: resolvedStreams[0].referer,
    subs: primarySubs,
    streams: resolvedStreams,
    tag: "hls_wt_vm",
  };
}

function isVmpxOrVidmolyUrl(rawUrl) {
  return /(?:vmpx\.|vidmoly\.|vmbox\.|vmnow\.|vmget\.)/i.test(String(rawUrl || ""));
}

function isCfPoisonedVmpxUrl(rawUrl) {
  const s = String(rawUrl || "");
  return /vmpx\./i.test(s) && /(?:[?&])asn=(?:132892|13335)\b/i.test(s);
}

function decodeHtmlEntitiesBasic(s) {
  return String(s || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeMolyObfuscation(mHtml) {
  const raw = String(mHtml || "");
  const decodedParts = [];
  for (const obfM of raw.matchAll(/atob\(\s*unescape\(\s*["']([^"']+)["']\s*\)\s*\)/gi)) {
    if (!obfM?.[1]) continue;
    try {
      let esc = obfM[1];
      try {
        esc = decodeURIComponent(esc);
      } catch {
        esc = unescape(esc);
      }
      const bin = atob(esc.replace(/\s+/g, ""));
      const decoded = new TextDecoder("utf-8", { fatal: false }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
      if (decoded) decodedParts.push(decoded);
    } catch {
      // Safe fallback: skip malformed block and continue checking remaining blocks
    }
  }
  return decodedParts.length ? decodedParts.join("\n") : raw;
}

async function extractDiziboxEpisode({ title, displayTitle, originalTitle, sourceUrl, year, s, e }, fetchPublicFn) {
  const hdrs = {
    "User-Agent": UA_EDGE,
    Referer: "https://www.dizibox.live/",
    "Accept-Language": "tr-TR,tr;q=0.9",
    Cookie: `LockUser=true; isTrustedUser=true; dbxu=${Date.now()}`,
  };
  const reqTitles = [originalTitle, title, displayTitle].filter((x) => String(x || "").trim());
  const slugs = [];
  if (sourceUrl && /dizibox\./i.test(sourceUrl)) {
    const sm = sourceUrl.match(/dizibox\.[a-z.]+\/(?:diziler\/)?([a-z0-9-]+?)(?:-\d+-sezon.*)?\/?$/i);
    if (sm?.[1]) slugs.push(sm[1]);
  }
  for (const rt of reqTitles) {
    const sl = slugifyAscii(rt);
    if (sl && !slugs.includes(sl)) slugs.push(sl);
    if (sl && !slugs.includes(`${sl}-izle`)) slugs.push(`${sl}-izle`);
  }

  const extractFromEpUrl = async (epUrl, skipTitleCheck = false) => {
    const html = await fetchTextSafe(epUrl, hdrs, fetchPublicFn, 5000);
    if (!html) return null;
    if (!skipTitleCheck && !String(sourceUrl || "").includes("dizibox.")) {
      const tM = html.match(/<title>([^<]+)<\/title>/i);
      if (tM && titlesMatchScore(tM[1], reqTitles, year) < 0) return null;
    }

    const streams = [];
    let mUrl = html.match(/<iframe[^>]+src=["']((?:https?:)?\/\/www\.dizibox\.live\/player\/moly\/moly\.php\?[^"']+)["']/i)?.[1] || "";
    if (!mUrl) {
      const h2 = await fetchTextSafe(`${epUrl}2/`, { ...hdrs, Referer: epUrl }, fetchPublicFn, 4500);
      mUrl = h2.match(/<iframe[^>]+src=["']((?:https?:)?\/\/www\.dizibox\.live\/player\/moly\/moly\.php\?[^"']+)["']/i)?.[1] || "";
    }
    if (mUrl) {
      const fullM = mUrl.startsWith("//") ? `https:${mUrl}` : mUrl;
      const mHtml = await fetchTextSafe(fullM, { ...hdrs, Referer: epUrl }, fetchPublicFn, 4500);
      const decodedM = decodeMolyObfuscation(mHtml);
      const vmU = decodedM.match(/https?:\/\/(?:vidmoly|vmbox|vmnow|vmpx|vmget)\.[a-z]+\/(?:embed-|w\/)[a-zA-Z0-9_-]+(?:\.html)?/i)?.[0];
      if (vmU) {
        const vmRes = await resolveEmbedHtmlToHls(vmU, fetchPublicFn);
        if (vmRes?.url) {
          streams.push({ url: vmRes.url, referer: vmRes.referer || "https://vidmoly.biz/", label: "📡 Sunucu 1 · VidMoly (HD HLS)" });
        }
      }
    }

    const kUrl = html.match(/<iframe[^>]+src=["']((?:https?:)?\/\/www\.dizibox\.live\/player\/king\/king\.php\?v=[^"']+)["']/i)?.[1] || "";
    if (kUrl) {
      const fullK = kUrl.startsWith("//") ? `https:${kUrl}` : kUrl;
      const kHtml = await fetchTextSafe(fullK, { ...hdrs, Referer: epUrl }, fetchPublicFn, 4500);
      const em = kHtml.match(/https?:\/\/dbx\.molystream\.org\/embed\/([a-zA-Z0-9_-]+)/i);
      if (em?.[1]) {
        const sheilaU = `https://dbx.molystream.org/embed/sheila/${em[1]}`;
        streams.push({ url: sheilaU, referer: "https://dbx.molystream.org/", label: "📡 Sunucu 2 · Molystream (1080p HLS)" });
      }
    }
    if (streams.length > 1) {
      const sheilaIdx = streams.findIndex((st) => /dbx\.molystream\.org/i.test(String(st?.url || "")));
      const hasVmbox = streams.some((st) => /vmbox\./i.test(String(st?.url || "")));
      if (!hasVmbox && sheilaIdx > 0 && streams.slice(0, sheilaIdx).every((st) => /(?:vmpx\.|vidmoly\.|vmnow\.|vmget\.)/i.test(String(st?.url || "")))) {
        const [sheila] = streams.splice(sheilaIdx, 1);
        streams.unshift(sheila);
      }
    }
    if (streams.length) {
      return { url: streams[0].url, referer: streams[0].referer, subs: [], streams, tag: "hls_dbx_live" };
    }
    return null;
  };

  const results = await Promise.allSettled(
    slugs.slice(0, sourceUrl && /dizibox\./i.test(sourceUrl) ? 1 : 2).map((sl) => extractFromEpUrl(`https://www.dizibox.live/${sl}-${s}-sezon-${e}-bolum-izle/`, false))
  );
  for (const r of results) {
    if (r.status === "fulfilled" && r.value?.url) return r.value;
  }

  // A caller-provided DiziBOX URL already identifies the series.
  // Skip the broad search fallback to avoid duplicate requests and wrong-title matches.
  if (sourceUrl && /dizibox\./i.test(sourceUrl)) return null;

  // Search fallback via dizibox.live/?s=... (parse ONLY <article>...</article> blocks)
  const searchQueries = [];
  for (const rt of reqTitles) {
    const clean = String(rt || "").replace(/\(\d{4}\)/g, "").trim();
    if (!clean) continue;
    if (!searchQueries.includes(clean)) searchQueries.push(clean);
    if (clean.includes(":")) {
      const pre = clean.split(":")[0].trim();
      if (pre.length >= 3 && !searchQueries.includes(pre)) searchQueries.push(pre);
    }
  }

  let bestSeriesSlug = "";
  let bestSeriesScore = -1;
  for (const q of searchQueries.slice(0, 2)) {
    const sHtml = await fetchTextSafe(`https://www.dizibox.live/?s=${encodeURIComponent(q)}`, hdrs, fetchPublicFn, 4500);
    if (!sHtml) continue;
    for (const artM of sHtml.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)) {
      const block = artM[1];
      const linkM = block.match(/<a[^>]+href=["'](https?:\/\/www\.dizibox\.live\/diziler\/([a-z0-9-]+)\/?)["']/i);
      if (!linkM?.[2]) continue;
      const slugCand = linkM[2];
      const h3M = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
      const attrM = block.match(/(?:title|alt)=["']([^"']+)["']/i);
      const yrM =
        block.match(/<i[^>]*icon-globe[^>]*><\/i>[^<]*?\b((?:19|20)\d{2})\b/i) ||
        block.match(/<span[^>]*class=["'][^"']*year[^"']*["'][^>]*>\s*((?:19|20)\d{2})\s*<\/span>/i);
      const baseTitle = decodeHtmlEntitiesBasic(h3M?.[1] || attrM?.[1] || slugCand.replace(/-/g, " "));
      const candTitle = yrM?.[1] && !/\(\d{4}\)/.test(baseTitle) ? `${baseTitle} (${yrM[1]})` : baseTitle;
      const sc = titlesMatchScore(candTitle, reqTitles, year);
      if (sc >= 40 && sc > bestSeriesScore) {
        bestSeriesScore = sc;
        bestSeriesSlug = slugCand;
      }
    }
    if (bestSeriesScore >= 90) break;
  }

  if (bestSeriesSlug) {
    const epSlugs = [];
    const noHd = bestSeriesSlug.replace(/-hd$/i, "");
    if (noHd) epSlugs.push(noHd);
    if (!epSlugs.includes(bestSeriesSlug)) epSlugs.push(bestSeriesSlug);
    for (const epSlug of epSlugs) {
      const hit = await extractFromEpUrl(`https://www.dizibox.live/${epSlug}-${s}-sezon-${e}-bolum-izle/`, true);
      if (hit?.url) return hit;
    }
    const seriesHtml = await fetchTextSafe(`https://www.dizibox.live/diziler/${bestSeriesSlug}/`, hdrs, fetchPublicFn, 4500);
    if (seriesHtml) {
      const epLinkRe = new RegExp(`href=["'](https?:\\/\\/www\\.dizibox\\.live\\/[^"']*?-${s}-sezon-${e}-bolum(?:-[a-z0-9-]*)?\\/)["']`, "i");
      const epLinkM = seriesHtml.match(epLinkRe);
      if (epLinkM?.[1]) {
        const hit = await extractFromEpUrl(epLinkM[1], true);
        if (hit?.url) return hit;
      }
    }
  }
  return null;
}

// Pure-JS RFC 1321 MD5 for OpenSSL EVP_BytesToKey (Node & CF Workers lack crypto.subtle MD5)
const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

function md5Bytes(inputBytes) {
  const src = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes || 0);
  const bitLen = src.length * 8;
  const padLen = ((56 - ((src.length + 1) % 64)) + 64) % 64;
  const buf = new Uint8Array(src.length + 1 + padLen + 8);
  buf.set(src, 0);
  buf[src.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(buf.length - 8, bitLen >>> 0, true);
  dv.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const M = new Uint32Array(16);

  for (let off = 0; off < buf.length; off += 64) {
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      const sum = (A + F + MD5_K[i] + M[g]) >>> 0;
      const s = MD5_SHIFTS[i];
      const rot = ((sum << s) | (sum >>> (32 - s))) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rot) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, a0, true);
  outDv.setUint32(4, b0, true);
  outDv.setUint32(8, c0, true);
  outDv.setUint32(12, d0, true);
  return out;
}

function evpBytesToKeyMd5(pwBytes, saltBytes, totalLen = 48) {
  const out = new Uint8Array(totalLen);
  let off = 0;
  let prev = new Uint8Array(0);
  while (off < totalLen) {
    const inp = new Uint8Array(prev.length + pwBytes.length + saltBytes.length);
    inp.set(prev, 0);
    inp.set(pwBytes, prev.length);
    inp.set(saltBytes, prev.length + pwBytes.length);
    prev = md5Bytes(inp);
    const take = Math.min(prev.length, totalLen - off);
    out.set(prev.subarray(0, take), off);
    off += take;
  }
  return { key: out.slice(0, 32), iv: out.slice(32, 48) };
}

function b64ToUint8(b64Str) {
  const bin = atob(String(b64Str || "").replace(/\s+/g, ""));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function extractDizilife({ title, displayTitle, originalTitle, sourceUrl, year, mtype, s, e }, fetchPublicFn) {
  const rawCands = [displayTitle, title, originalTitle]
    .map((x) => String(x || "").replace(/\(\d{4}\)/g, "").trim())
    .filter(Boolean);
  const qCands = [];
  const validTitles = [];
  for (const x of rawCands) {
    if (!validTitles.includes(x)) validTitles.push(x);
    if (x.includes(":")) {
      const sp = x.replace(/:/g, " ").replace(/\s+/g, " ").trim();
      if (sp && !validTitles.includes(sp)) validTitles.push(sp);
      const pre = x.split(":")[0].trim();
      if (pre.length >= 3 && !qCands.includes(pre)) qCands.push(pre);
      if (sp && !qCands.includes(sp)) qCands.push(sp);
    }
    if (!qCands.includes(x)) qCands.push(x);
  }
  for (const vt of [displayTitle, title, originalTitle]) {
    const clean = String(vt || "").trim();
    if (clean && !validTitles.includes(clean)) validTitles.push(clean);
  }
  if (!validTitles.length) return null;
  const wantKore = validTitles.some((vt) => /kore|korea/i.test(String(vt || "")));
  const seg = mtype === "tv" ? "dizi" : "film";

  const directDl = sourceUrl && /dizi\d*\.(?:life|plus)\/(?:dizi|film)\//i.test(sourceUrl)
    ? sourceUrl.replace(/https?:\/\/dizi\d*\.(?:life|plus)/i, "https://dizi89.life")
    : "";

  const slugSteps = [];
  for (const x of [originalTitle, title, displayTitle]) {
    const sl = slugifyAscii(x);
    if (sl && sl.length >= 3) {
      const u = `https://dizi89.life/${seg}/${sl}`;
      if (!slugSteps.some((st) => st.val === u)) slugSteps.push({ mode: "SLUG", val: u });
    }
    if (slugSteps.length >= 2) break;
  }

  const steps = [
    ...(directDl ? [{ mode: "DIRECT", val: directDl }] : []),
    ...slugSteps,
    ...qCands.slice(0, 2).map((q) => ({ mode: "SEARCH", val: q })),
  ];

  const fetchHtmlWithBase = async (targetUrl, refUrl, timeoutMs = 4500) => {
    let dlHostKey = "";
    try {
      dlHostKey = new URL(targetUrl).hostname.toLowerCase();
    } catch {}
    if (dlHostKey && Number(_EXTRACTOR_HOST_OPEN_UNTIL.get(dlHostKey) || 0) > Date.now()) {
      return null;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { resp, finalUrl } = await fetchPublicFn(
          targetUrl,
          { "User-Agent": UA_EDGE, Referer: refUrl, "Accept-Language": "tr-TR,tr;q=0.9" },
          4,
          timeoutMs
        );
        if (!resp || !resp.ok) {
          const status = resp?.status || 0;
          resp?.body?.cancel?.();
          if (dlHostKey && (status === 403 || (status >= 520 && status <= 530))) {
            _EXTRACTOR_HOST_OPEN_UNTIL.set(dlHostKey, Date.now() + 300_000);
            return null;
          }
          if (status === 429 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 650));
            continue;
          }
          return status === 429 ? { rateLimited: true } : null;
        }
        if (dlHostKey) _EXTRACTOR_HOST_FAILS.delete(dlHostKey);
        const html = await resp.text();
        return { html, baseDom: new URL(finalUrl).origin, finalUrl };
      } catch {
        if (dlHostKey) {
          const nextFails = (Number(_EXTRACTOR_HOST_FAILS.get(dlHostKey) || 0)) + 1;
          _EXTRACTOR_HOST_FAILS.set(dlHostKey, nextFails);
          if (nextFails >= 2) {
            _EXTRACTOR_HOST_OPEN_UNTIL.set(dlHostKey, Date.now() + 300_000);
            _EXTRACTOR_HOST_FAILS.set(dlHostKey, 0);
          }
        }
        return null;
      }
    }
    return null;
  };

  for (const step of steps) {
    let matchedUrl = "";
    let baseDom = "https://dizi89.life";
    if (step.mode === "DIRECT" || step.mode === "SLUG") {
      matchedUrl = step.val;
      try { baseDom = new URL(matchedUrl).origin; } catch {}
    } else {
      let sRes = null;
      for (const dlHost of ["https://dizi89.life", "https://dizi88.life", "https://dizi87.life"]) {
        sRes = await fetchHtmlWithBase(`${dlHost}/ara?q=${encodeURIComponent(step.val)}`, `${dlHost}/`, 3500);
        if (sRes?.rateLimited) return null;
        if (sRes?.html) break;
      }
      if (!sRes?.html) continue;
      baseDom = sRes.baseDom;
      const cardRe = new RegExp(`<a[^>]+href=["']((?:https?:\\/\\/[^"'\\s/]+)?\\/${seg}\\/[a-z0-9-]+)["'][^>]*>([\\s\\S]*?)<\\/a>`, "gi");
      let bestCardUrl = "";
      let bestCardScore = -1;
      for (const m of sRes.html.matchAll(cardRe)) {
        const href = m[1];
        const inner = m[2];
        const slugPart = href.split("/").pop() || "";
        if (!wantKore && (slugPart.includes("-kore") || slugPart.includes("korea"))) continue;
        const tm = inner.match(/data-fallback-title=["']([^"']+)["']/i) || inner.match(/alt=["']([^"']+)["']/i);
        const slugTitle = slugPart.replace(/-/g, " ");
        const cTitle = decodeHtmlEntitiesBasic(tm?.[1] || slugTitle);
        const ym = inner.match(/<span>\s*((?:19|20)\d{2})\s*<\/span>/i);
        const cYear = ym?.[1] || "";
        const reqYrNum = /^\d{4}/.test(String(year || "")) ? Number(String(year).slice(0, 4)) : 0;
        if (cYear && reqYrNum) {
          const tol = mtype === "movie" ? 1 : 4;
          if (Math.abs(Number(cYear) - reqYrNum) > tol) continue;
        }
        const passYear = cYear && reqYrNum && Math.abs(Number(cYear) - reqYrNum) <= 2 ? String(reqYrNum) : "";
        const titleInput1 = passYear ? `${cTitle} (${cYear})` : cTitle;
        const titleInput2 = passYear ? `${slugTitle} (${cYear})` : slugTitle;
        const sc = Math.max(
          titlesMatchScore(titleInput1, validTitles, passYear),
          titlesMatchScore(titleInput2, validTitles, passYear)
        );
        if (sc >= 50 && sc > bestCardScore) {
          bestCardScore = sc;
          bestCardUrl = href.startsWith("http") ? href : `${baseDom}${href}`;
        }
      }
      matchedUrl = bestCardUrl;
    }

    if (!matchedUrl) continue;
    let epUrl = matchedUrl;
    if (mtype === "tv") {
      if (epUrl.includes("/sezon/")) {
        epUrl = epUrl.replace(/\/+$/, "").replace(/\/sezon\/\d+\/bolum\/\d+.*$/, `/sezon/${s}/bolum/${e}`);
      } else {
        epUrl = `${epUrl.replace(/\/+$/, "")}/sezon/${s}/bolum/${e}`;
      }
    }

    let epRes = await fetchHtmlWithBase(epUrl, `${baseDom}/`, 4500);
    if (epRes?.rateLimited) return null;
    if (!epRes && mtype === "tv" && !matchedUrl.includes("/sezon/")) {
      const sRes = await fetchHtmlWithBase(matchedUrl, `${baseDom}/`, 4000);
      if (sRes?.rateLimited) return null;
      if (sRes?.html) {
        baseDom = sRes.baseDom;
        const altRe = new RegExp(`href=["']((?:https?:\\/\\/[^"'\\s/]+)?\\/${seg}\\/[a-z0-9-]+\\/sezon\\/${s}\\/bolum\\/${e})["']`, "i");
        const altM = sRes.html.match(altRe);
        if (altM?.[1]) {
          epUrl = altM[1].startsWith("http") ? altM[1] : `${baseDom}${altM[1]}`;
          epRes = await fetchHtmlWithBase(epUrl, `${baseDom}/`, 4500);
          if (epRes?.rateLimited) return null;
        }
      }
    }
    if (!epRes?.html) continue;

    if (step.mode === "SLUG") {
      const pageTitleM = epRes.html.match(/<title>([^<]+)<\/title>/i);
      const cleanPt = pageTitleM?.[1]
        ? pageTitleM[1]
            .replace(/\s*[-–—|]\s*\d+\.\s*Sezon.*$/i, "")
            .replace(/\s+\d+\.\s*Sezon.*$/i, "")
            .replace(/\s*(?:Dizisi|Filmi|Full|HD|1080p|Türkçe|Dublaj|Altyazılı|İzle|Izle|Dizi\.life).*$/gi, "")
            .trim()
        : "";
      const reqYrNum = /^\d{4}/.test(String(year || "")) ? Number(String(year).slice(0, 4)) : 0;
      if (mtype === "movie" && reqYrNum) {
        const pageYrM = epRes.html.match(/(?:datePublished|releaseYear|Yapım\s*Yılı|Yıl)[^0-9]{0,40}((?:19|20)\d{2})/i)
          || epRes.html.match(/<meta[^>]+name=["']keywords["'][^>]+content=["'][^"']*\b((?:19|20)\d{2})\s+izle\b/i);
        const pageYr = pageYrM?.[1] ? Number(pageYrM[1]) : 0;
        if (pageYr && Math.abs(pageYr - reqYrNum) > 2) {
          continue;
        }
      }
      if (cleanPt && titlesMatchScore(cleanPt, validTitles, mtype === "movie" ? year : "") < 40) {
        continue;
      }
    }

    const ifrM = epRes.html.match(/<iframe[^>]+src=["']((?:https?:)?\/\/[^"']+\/player\/[^"']+)["']/i);
    if (!ifrM?.[1]) continue;
    const pu = ifrM[1].startsWith("//") ? `https:${ifrM[1]}` : ifrM[1];
    const pHtml = await fetchTextSafe(pu, { "User-Agent": UA_EDGE, Referer: epRes.finalUrl || epUrl }, fetchPublicFn, 4200);
    if (!pHtml) continue;

    const fnM = pHtml.match(/var\s+([a-zA-Z0-9_$]+)\s*=\s*function\(s\)\{return atob/);
    if (!fnM?.[1]) continue;
    const escapedFn = fnM[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const sMatches = [...pHtml.matchAll(new RegExp(`${escapedFn}\\("([^"]+)"\\)`, "g"))].map((m) => m[1]);
    if (sMatches.length < 2) continue;

    try {
      const cB64 = atob(sMatches[0].split("").reverse().join(""));
      const pwBytes = b64ToUint8(sMatches[1].split("").reverse().join(""));
      const raw = b64ToUint8(cB64);
      if (raw.length <= 16 || String.fromCharCode(...raw.subarray(0, 8)) !== "Salted__") continue;
      const salt = raw.subarray(8, 16);
      const ct = raw.subarray(16);
      const { key, iv } = evpBytesToKeyMd5(pwBytes, salt, 48);
      const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "AES-CBC" }, false, ["decrypt"]);
      const ptBuf = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, cryptoKey, ct);
      const pt = new TextDecoder("utf-8", { fatal: false }).decode(ptBuf);
      const fm = pt.match(/file:\s*"([^"]+)"/);
      if (!fm?.[1]) continue;
      const rawFile = fm[1].trim();
      const cleanMu = rawFile.split("?")[0].trim();
      let workingMu = "";
      let pOrigin = "";
      try { pOrigin = new URL(pu).origin; } catch {}

      let workingM3Txt = "";
      for (const candMu of cleanMu === rawFile ? [cleanMu] : [cleanMu, rawFile]) {
        if (!candMu.startsWith("https://")) continue;
        try {
          if (isBlockedAdHost(new URL(candMu).hostname)) continue;
        } catch {
          continue;
        }
        try {
          const refHdr = `${pOrigin}/`;
          const { resp: mResp } = await fetchPublicFn(candMu, { "User-Agent": UA_EDGE, Referer: refHdr }, 4, 3500);
          if (mResp?.ok) {
            const mTxt = await mResp.text();
            if (mTxt.includes("#EXTM3U")) {
              workingMu = candMu;
              workingM3Txt = mTxt;
              break;
            }
          } else {
            mResp?.body?.cancel?.();
          }
        } catch {}
      }
      if (!workingMu) continue;

      const dlAudio = detectM3u8AudioLangs(workingM3Txt);
      const dlLabel = dlAudio.hasTr && dlAudio.hasOrig
        ? "📡 Dizilife · Türkçe Dublaj + Orijinal (1080p HLS)"
        : dlAudio.hasTr
        ? "📡 Dizilife · Türkçe Dublaj (1080p HLS)"
        : dlAudio.hasOrig
        ? "📡 Dizilife · Orijinal / Altyazılı (1080p HLS)"
        : "📡 Sunucu · Dizilife (1080p HLS)";

      const baseM = workingMu.replace(/\/[^/]*$/, "");
      const outRef = /makesomthingup|centralodsseyproud|\/r6\//i.test(workingMu) ? "https://one.makesomthingup.click/" : `${pOrigin}/`;
      const manifestSubMap = new Map();
      for (const rawLine of workingM3Txt.split(/\r?\n/)) {
        const ln = rawLine.trim();
        if (!ln.startsWith("#EXT-X-MEDIA") || !/TYPE=SUBTITLES/i.test(ln)) continue;
        const uriM = ln.match(/URI=["']([^"']+)["']/i);
        if (!uriM?.[1]) continue;
        const langM = ln.match(/LANGUAGE=["']([^"']+)["']/i);
        const nameM = ln.match(/NAME=["']([^"']+)["']/i);
        const lang = inferExtractorSubLang(langM?.[1] || "", nameM?.[1] || "", uriM[1]);
        if (lang !== "tr" && lang !== "en") continue;
        if (!manifestSubMap.has(lang)) {
          try {
            manifestSubMap.set(lang, new URL(uriM[1], workingMu).toString());
          } catch {}
        }
      }
      const checkSub = async (lang, subUrl) => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const sr = await fetch(subUrl, {
              method: "HEAD",
              headers: { "User-Agent": UA_EDGE, Referer: outRef },
              redirect: "manual",
              signal: AbortSignal.timeout(2200),
            });
            sr.body?.cancel?.();
            if (sr.ok) return { lang, url: subUrl, source: "dl_embed" };
            if (sr.status >= 500 && attempt === 0) {
              await new Promise((r) => setTimeout(r, 250));
              continue;
            }
            return null;
          } catch {
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 250));
              continue;
            }
            return null;
          }
        }
        return null;
      };
      const resolveDlSub = async (lang, directVttUrl) => {
        const directHit = await checkSub(lang, directVttUrl);
        if (directHit) return directHit;
        const plUrl = manifestSubMap.get(lang);
        if (!plUrl) return null;
        try {
          const plTxt = await fetchTextSafe(plUrl, { "User-Agent": UA_EDGE, Referer: outRef }, fetchPublicFn, 2200);
          const vttRel = plTxt ? plTxt.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith("#")) : "";
          if (vttRel) {
            const vttAbs = new URL(vttRel.trim(), plUrl).toString();
            return await checkSub(lang, vttAbs);
          }
        } catch {}
        return null;
      };
      const subChecks = await Promise.all([
        resolveDlSub("tr", `${baseM}/sub_turkish/turkish.vtt`),
        resolveDlSub("en", `${baseM}/sub_english/english.vtt`),
      ]);
      const subs = subChecks.filter(Boolean);
      return {
        url: workingMu,
        referer: outRef,
        subs,
        streams: [{ url: workingMu, referer: outRef, label: dlLabel, audioLangs: dlAudio.langs }],
        tag: "hls_dl",
      };
    } catch {
      continue;
    }
  }
  return null;
}

const _HEXA_CAP = { token: "", uses: 0, exp: 0, deadUntil: 0 };

function randomHexBytes(nBytes = 32) {
  const arr = new Uint8Array(nBytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function fetchJsonPostSafe(targetUrl, bodyObj, hdrs, timeoutMs = 4000) {
  try {
    const r = await fetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...hdrs },
      body: JSON.stringify(bodyObj),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) {
      r.body?.cancel?.();
      return { status: r.status, data: null };
    }
    return { status: r.status, data: await r.json().catch(() => null) };
  } catch {
    return { status: 0, data: null };
  }
}

async function extractHexa({ tmdbId, mtype, s, e }, fetchPublicFn) {
  const tid = String(tmdbId || "").trim();
  if (!/^\d+$/.test(tid)) return null;
  const now = Date.now();
  if (now < _HEXA_CAP.deadUntil) return null;

  const hxCapHdrs = {
    "User-Agent": UA_EDGE,
    Origin: "https://hexa.su",
    Referer: "https://hexa.su/",
  };

  let tok = _HEXA_CAP.token || "";
  if (!tok || _HEXA_CAP.uses >= 18 || now > _HEXA_CAP.exp) {
    tok = "";
    const chRes = await fetchJsonPostSafe("https://cap.hexa.su/15d2cf0395/challenge", {}, hxCapHdrs, 2500);
    if (chRes.status === 403 || chRes.status === 429 || chRes.status === 503) {
      _HEXA_CAP.deadUntil = now + 180_000;
      return null;
    }
    if (chRes.data?.token) {
      const encRes = await fetchJsonPostSafe("https://enc-dec.app/api/enc-hexa", { challenge_data: chRes.data }, {}, 4000);
      const sol = encRes.data?.result;
      if (sol?.token) {
        const redRes = await fetchJsonPostSafe("https://cap.hexa.su/15d2cf0395/redeem", sol, hxCapHdrs, 3500);
        const redeemedTok = String(redRes.data?.token || "").trim();
        if (redeemedTok) {
          tok = redeemedTok;
          _HEXA_CAP.token = tok;
          _HEXA_CAP.uses = 0;
          _HEXA_CAP.exp = now + 540_000;
        }
      }
    }
  }
  if (!tok) return null;

  _HEXA_CAP.uses += 1;
  const apiKey = randomHexBytes(32);
  const ep = mtype === "tv"
    ? `https://theemoviedb.hexa.su/api/tmdb/tv/${tid}/season/${s}/episode/${e}/images`
    : `https://theemoviedb.hexa.su/api/tmdb/movie/${tid}/images`;
  const encTxt = await fetchTextSafe(
    ep,
    {
      "User-Agent": UA_EDGE,
      Referer: "https://hexa.su/",
      Origin: "https://hexa.su",
      Accept: "text/plain",
      "X-Fingerprint-Lite": "e9136c41504646444",
      "X-Api-Key": apiKey,
      "X-Cap-Token": tok,
    },
    fetchPublicFn,
    4500
  );
  if (!encTxt || encTxt.length <= 20) return null;

  const decRes = await fetchJsonPostSafe("https://enc-dec.app/api/dec-hexa", { text: encTxt, key: apiKey }, {}, 4500);
  const srcs = Array.isArray(decRes.data?.result?.sources) ? [...decRes.data.result.sources] : [];
  if (!srcs.length) return null;

  srcs.sort((a, b) => {
    const aFav = String(a?.url || "").includes("fuckme.dragonballzfans") ? 0 : 1;
    const bFav = String(b?.url || "").includes("fuckme.dragonballzfans") ? 0 : 1;
    return aFav - bFav;
  });

  const candUrls = [];
  for (const src of srcs) {
    const u = String(src?.url || "").trim();
    if (!u.startsWith("https://")) continue;
    if (u.includes("serve.dragonballzfans.xyz") || u.includes("shrek.dragonballzfans.xyz") || u.includes("sun.dragonballzfans.xyz")) continue;
    try {
      if (isBlockedAdHost(new URL(u).hostname)) continue;
    } catch {
      continue;
    }
    if (!candUrls.includes(u)) candUrls.push(u);
  }
  if (!candUrls.length) return null;

  const probeHexa = async (uCand) => {
    if (!uCand.includes("dragonballzfans")) return uCand;
    try {
      const { resp } = await fetchPublicFn(
        uCand,
        { "User-Agent": UA_EDGE, Referer: "https://hexa.su/", Origin: "https://hexa.su" },
        4,
        2500
      );
      if (!resp?.ok) {
        resp?.body?.cancel?.();
        return null;
      }
      const txt = await resp.text();
      return txt.includes("#EXTM3U") ? uCand : null;
    } catch {
      return null;
    }
  };

  const probed = await Promise.all(candUrls.slice(0, 4).map(probeHexa));
  const validUrls = probed.filter(Boolean);
  if (!validUrls.length) return null;

  const streams = validUrls.map((u, idx) => ({
    url: u,
    referer: "https://hexa.su/",
    label: `📡 Hexa · Sunucu ${idx + 1} (1080p HLS)`,
  }));
  return {
    url: streams[0].url,
    referer: "https://hexa.su/",
    subs: [],
    streams,
    tag: "hls_hexa",
  };
}

export function detectM3u8AudioLangs(m3Txt) {
  const txt = String(m3Txt || "");
  if (!txt.includes("#EXT-X-MEDIA")) return { hasTr: false, hasOrig: false, langs: [] };
  let hasTr = false;
  let hasOrig = false;
  const langs = [];
  const pushLang = (c) => { if (c && !langs.includes(c)) langs.push(c); };
  for (const rawLine of txt.split(/\r?\n/)) {
    const ln = rawLine.trim();
    if (!ln.startsWith("#EXT-X-MEDIA") || !/TYPE=AUDIO/i.test(ln)) continue;
    const langM = ln.match(/LANGUAGE=["']([^"']+)["']/i);
    const nameM = ln.match(/NAME=["']([^"']+)["']/i);
    const assocM = ln.match(/ASSOC-LANGUAGE=["']([^"']+)["']/i);
    const grpM = ln.match(/GROUP-ID=["']([^"']+)["']/i);
    const uriM = ln.match(/URI=["']([^"']+)["']/i);
    const rawLang = String(langM?.[1] || assocM?.[1] || "").replace(/İ/g, "i").replace(/I/g, "i").trim().toLowerCase();
    const rawName = String(nameM?.[1] || "").replace(/İ/g, "i").replace(/I/g, "i").trim().toLowerCase();
    let uriHint = "";
    if (uriM?.[1]) {
      try { uriHint = decodeURIComponent(uriM[1]).replace(/İ/g, "i").replace(/I/g, "i").toLowerCase(); } catch { uriHint = String(uriM[1]).toLowerCase(); }
    }
    const explicit = `${rawLang} ${rawName}`.trim();
    const info = `${rawLang} ${rawName} ${grpM?.[1] || ""} ${uriHint}`.replace(/İ/g, "i").replace(/I/g, "i").trim().toLowerCase();
    const isSubName = /altyaz|sub(?:title)?/i.test(rawName || info) && !/dublaj/i.test(info);
    const trWordRe = /(?<![a-z0-9çğıöşü])(?:tr|tur|turk|türk|turkish|türkçe|turkce|dublaj)(?![a-z0-9çğıöşü])/i;
    const trCompRe = /(?:turkcedublaj|türkçedublaj|trdub|audiotr|tracktr|turkishdub|audio[_-]?tr)/i;
    const enWordRe = /(?<![a-z0-9çğıöşü])(?:en|eng|english|ingilizce)(?![a-z0-9çğıöşü])/i;
    const enCompRe = /(?:audio[_-]?en|engdub)/i;

    const explicitIsTr = !isSubName && (trWordRe.test(explicit) || trCompRe.test(explicit));
    const explicitIsEn = enWordRe.test(explicit) || enCompRe.test(explicit);
    const explicitOtherLang = rawLang && rawLang !== "und" && !/^(?:tr|tur|en|eng)(?:$|[-_])/i.test(rawLang);

    if (explicitIsTr) {
      hasTr = true;
      pushLang("tr");
    } else if (explicitIsEn) {
      hasOrig = true;
      pushLang("en");
    } else if (explicitOtherLang) {
      hasOrig = true;
      const base = rawLang.split(/[-_]/)[0];
      pushLang(base || "orig");
    } else if (!isSubName && (trWordRe.test(info) || trCompRe.test(info))) {
      hasTr = true;
      pushLang("tr");
    } else if (enWordRe.test(info) || enCompRe.test(info)) {
      hasOrig = true;
      pushLang("en");
    } else if (info) {
      hasOrig = true;
      const base = rawLang.split(/[-_]/)[0];
      pushLang(base && base !== "und" ? base : "orig");
    } else {
      hasOrig = true;
      pushLang("orig");
    }
  }
  return { hasTr, hasOrig, langs };
}

function isStreamDualAudio(st) {
  const arr = Array.isArray(st?.audioLangs) ? st.audioLangs : [];
  const hasTr = arr.includes("tr");
  const hasOrig = arr.some((l) => l && l !== "tr");
  return hasTr && hasOrig;
}

function getStreamAudioCoverage(streams) {
  let hasTr = false;
  let hasOrig = false;
  for (const st of (Array.isArray(streams) ? streams : [])) {
    const arr = Array.isArray(st?.audioLangs) ? st.audioLangs : [];
    if (arr.includes("tr")) hasTr = true;
    if (arr.some((l) => l && l !== "tr")) hasOrig = true;
    if (!arr.length) {
      const lbl = String(st?.label || "").toLowerCase();
      if (/dublaj\s*\+\s*orijinal/i.test(lbl)) {
        hasTr = true;
        hasOrig = true;
      } else if (/dublaj/i.test(lbl)) {
        hasTr = true;
      } else if (/altyaz|orijinal/i.test(lbl)) {
        hasOrig = true;
      }
    }
  }
  return { hasTr, hasOrig };
}

export function inferStreamSubSource(st) {
  const explicit = String(st?.source || "").trim().toLowerCase();
  if (explicit) return explicit;
  const tag = String(st?.tag || "").trim().toLowerCase();
  const u = String(st?.url || "").toLowerCase();
  const lbl = String(st?.label || "").toLowerCase();
  if (tag === "hls_dl" || /makesomthingup|centralodsseyproud|dizi\d*\.life/.test(u) || lbl.includes("dizilife")) return "dl_embed";
  if (tag === "hls_dynet" || /ksdpictures\.site|yabancidizim|diziyou\.net/.test(u) || lbl.includes("diziyounet")) return "diziyou_net";
  if (tag === "hls_dylove" || /storage\.diziyou\.love|diziyou\.love/.test(u) || /diziyou\s*·/.test(lbl)) return "diziyou_love";
  if (tag === "hls_sinemacc" || /filmizle\.in|sinemacc/.test(u) || lbl.includes("sinemacc")) return "sinemacc";
  if (tag === "hls_fhd" || /fullhdfilmizlesene|rapidvid/.test(u) || lbl.includes("fullhd")) return "fhd_embed";
  if (tag === "hls_hdfc" || /hdfilmcehennemi/.test(u) || lbl.includes("hdfc")) return "hfnl_embed";
  if (tag === "hls_filmmodu" || /filmmodu/.test(u) || lbl.includes("filmmodu")) return "filmmodu";
  if (tag === "hls_ddizimag" || /ddizimag/.test(u) || lbl.includes("dizimag")) return "ddizimag";
  if (tag === "hls_sezonluk" || lbl.includes("sezonlukdizi")) return "sezonlukdizi";
  if (tag === "hls_wt_vm" || /webteizle|filemoon|byse/.test(u) || lbl.includes("webteizle") || lbl.includes("filemoon")) return "hls_filemoon";
  if (tag === "hls_vidzee" || /planetaryodyssey\.xyz|vidzee\.wtf/.test(u) || lbl.includes("vidzee")) return "vidzee";
  if (tag === "hls_dizipal_rest" || /vod\.mntplayer\.com|dizipal1\.rest/.test(u) || lbl.includes("dizipal")) return "dizipal_rest";
  if (tag === "mp4_cizgivedizi" || /video\.cizgivedizi\.(?:org|net)|cizgivedizi\.(?:org|net)/.test(u) || lbl.includes("çizgivedizi") || lbl.includes("cizgivedizi")) return "cizgivedizi";
  if (tag === "hls_turkcecizgi" || tag === "mp4_turkcecizgi" || /turkcecizgifilmarsivi\.online/.test(u) || lbl.includes("türkçeçizgi") || lbl.includes("turkcecizgi")) return "turkcecizgi";
  if (tag === "hls_cizgimax" || /cizgimax\.online|okcdn\.ru|drive\.usercontent\.google\.com/.test(u) || lbl.includes("çizgimax") || lbl.includes("cizgimax")) return "cizgimax";
  if (tag === "hls_kanald" || /duhnet\.tv|kanald\.com\.tr/.test(u)) return "kanald_hls";
  if (tag === "hls_vidmody" || /vixolity\.com/.test(u)) return "vidmody";
  if (tag === "hls_vidlink" || /vidlink\.pro/.test(u)) return "vidlink";
  if (tag === "hls_vixsrc" || /vixsrc\.to/.test(u) || lbl.includes("vixsrc")) return "vixsrc";
  return "";
}

export function mergeResolvedResults(resultList) {
  const rawStreams = [];
  const subs = [];
  const seenUrls = new Set();
  const seenSubs = new Set();
  for (const res of resultList) {
    if (!res) continue;
    const list = Array.isArray(res.streams) && res.streams.length
      ? res.streams
      : (res.url ? [{ url: res.url, referer: res.referer, label: "", tag: res.tag || "", audioLangs: res.audioLangs || [] }] : []);
    for (const st of list) {
      const u = String(st?.url || "").trim();
      if (!u || seenUrls.has(u)) continue;
      seenUrls.add(u);
      const stObj = {
        url: u,
        referer: st.referer || res.referer || "",
        label: st.label || "",
        tag: st.tag || res.tag || "",
        audioLangs: Array.isArray(st.audioLangs) ? st.audioLangs : [],
        ...(st.source ? { source: st.source } : {}),
        ...(st.streamType ? { streamType: st.streamType } : {}),
        ...(st.tsHls ? { tsHls: st.tsHls } : {}),
        ...(st.cvdKey ? { cvdKey: st.cvdKey } : {}),
      };
      stObj.source = inferStreamSubSource(stObj);
      rawStreams.push(stObj);
    }
    for (const sb of res.subs || []) {
      const su = String(sb?.url || "").trim();
      if (!su || seenSubs.has(su)) continue;
      seenSubs.add(su);
      subs.push(sb);
    }
  }
  if (!rawStreams.length) return null;

  const hasNonVmpx = rawStreams.some((st) => !isVmpxOrVidmolyUrl(st.url));
  const filtered = hasNonVmpx
    ? rawStreams.filter((st) => !isCfPoisonedVmpxUrl(st.url))
    : rawStreams;

  const isTopFastHost = (u) =>
    /ha\.vixolity\.com|kanaldvod\.duhnet\.tv|dbx\.molystream\.org|player\.filmizle\.in|storage\.diziyou\.love|video\.twimg\.com|pixeldrain\.com|cizgimax\.online/.test(u);
  const isFastReliableHost = (u) =>
    isTopFastHost(u) || /vod\.mntplayer\.com|okcdn\.ru|ksdpictures\.site|sprintcdn|owphbf24|r66nv9ed|vmeas\.cloud/.test(u);
  const fastDualSources = new Set();
  const byFastSource = new Map();
  for (const st of filtered) {
    const u = String(st.url || "").toLowerCase();
    if (!isFastReliableHost(u) || !st.source) continue;
    if (!byFastSource.has(st.source)) byFastSource.set(st.source, []);
    byFastSource.get(st.source).push(st);
  }
  for (const [srcName, srcStreams] of byFastSource.entries()) {
    const cov = getStreamAudioCoverage(srcStreams);
    if (cov.hasTr && cov.hasOrig) fastDualSources.add(srcName);
  }

  const hasAnyCleanOrig = filtered.some((x) => {
    if (isVmpxOrVidmolyUrl(x.url)) return false;
    const langs = Array.isArray(x.audioLangs) ? x.audioLangs : [];
    if (langs.some((l) => l && l !== "tr")) return true;
    return /altyaz|orijinal/i.test(String(x.label || ""));
  });

  const rankStream = (st) => {
    const u = String(st.url || "").toLowerCase();
    const isVm = isVmpxOrVidmolyUrl(u);
    const isCizgiSprintTr =
      st.source === "cizgimax" &&
      Array.isArray(st.audioLangs) &&
      st.audioLangs.includes("tr") &&
      !/okcdn\.ru/.test(u);
    const hasFullSourceDual = Boolean(st.source && fastDualSources.has(st.source));
    const dualBonus = (!isVm && (isStreamDualAudio(st) || hasFullSourceDual || (isCizgiSprintTr && hasAnyCleanOrig))) ? 0 : 10;
    let hostRank = 4;
    if (/vmbox\./.test(u)) hostRank = 0;
    else if (isTopFastHost(u)) hostRank = 0;
    else if (st.source === "turkcecizgi") hostRank = 0.05;
    else if (isCizgiSprintTr) hostRank = 0.1;
    else if (/vod\.mntplayer\.com/.test(u)) hostRank = (Array.isArray(st.audioLangs) && st.audioLangs.includes("tr")) ? 0.2 : 3.2;
    else if (st.source === "cizgimax" && Array.isArray(st.audioLangs) && st.audioLangs.includes("tr")) hostRank = 0.25;
    else if (/ksdpictures\.site/.test(u)) hostRank = 0.5;
    else if (/okcdn\.ru/.test(u)) hostRank = 0.8;
    else if (/sprintcdn|r66nv9ed|owphbf24|filemoon|byse|cdnimg|rapidvid/.test(u)) hostRank = 1;
    else if (st.source === "cizgivedizi" || /video\.cizgivedizi\.(?:org|net)/.test(u)) hostRank = 2.5;
    else if (/makesomthingup|centralodsseyproud|\/r6\//.test(u)) hostRank = 4.5;
    else if (/tau-video|irtau1/.test(u)) hostRank = 2;
    else if (/imgsapi\.pro|pilavyer/.test(u)) hostRank = 3;
    else if (st.source === "vidlink" || /vidlink\.pro/.test(u)) hostRank = 3.4;
    else if (/planetaryodyssey\.xyz|vidzee\.wtf/.test(u)) hostRank = 3.5;
    else if (/vixsrc\.to|dragonballzfans/.test(u)) hostRank = 4;
    else if (!isVm) hostRank = 4;
    else hostRank = isCfPoisonedVmpxUrl(u) ? 6 : 5;
    return dualBonus + hostRank;
  };
  filtered.sort((a, b) => rankStream(a) - rankStream(b));

  // Align subtitle priority to the winning primary video stream's source so synced VTTs match the playing encode!
  const sourceRank = new Map();
  for (const st of filtered) {
    if (st.source && !sourceRank.has(st.source)) sourceRank.set(st.source, sourceRank.size);
  }
  if (subs.length > 1 && sourceRank.size > 0) {
    subs.sort((a, b) => {
      const ra = sourceRank.has(a?.source) ? sourceRank.get(a.source) : 99;
      const rb = sourceRank.has(b?.source) ? sourceRank.get(b.source) : 99;
      return ra - rb;
    });
  }

  const pairedHit = resultList.find((r) => r && (r.pairedHalf === 1 || r.pairedHalf === 2));
  return {
    url: filtered[0].url,
    referer: filtered[0].referer,
    source: filtered[0].source || "",
    subs,
    streams: filtered,
    tag: filtered[0].tag || resultList.find((r) => r?.tag)?.tag || "hls_edge",
    ...(pairedHit ? { pairedHalf: pairedHit.pairedHalf, pairedDurationSec: pairedHit.pairedDurationSec } : {}),
  };
}

async function extractFilmmoduMovie({ title, displayTitle, originalTitle, year, imdbId = "" }, fetchPublicFn) {
  const FM_ORIGIN = "https://www.filmmodu.one";
  const reqTitles = [originalTitle, title, displayTitle]
    .map((x) => String(x || "").replace(/\(\d{4}\)/g, "").trim())
    .filter(Boolean);
  if (!reqTitles.length) return null;
  const qList = [];
  for (const t of reqTitles) {
    if (!qList.includes(t)) qList.push(t);
    if (t.includes(":")) {
      const pre = t.split(":")[0].trim();
      if (pre.length >= 3 && !qList.includes(pre)) qList.push(pre);
    }
    if (/^(?:the|a|an)\s+/i.test(t)) {
      const noArt = t.replace(/^(?:the|a|an)\s+/i, "").trim();
      if (noArt.length >= 3 && !qList.includes(noArt)) qList.push(noArt);
    }
  }

  let pageHtml = "";
  let pageUrl = "";
  const directSlugs = [];
  for (const t of reqTitles) {
    const sl = slugifyAscii(t);
    if (sl && sl.length >= 2 && !directSlugs.includes(sl)) directSlugs.push(sl);
  }
  const directUrls = [];
  const cleanImdb = String(imdbId || "").trim().toLowerCase();
  if (/^tt\d{5,10}$/.test(cleanImdb)) {
    directUrls.push(`${FM_ORIGIN}/${cleanImdb}-film-izle`);
  }
  for (const sl of directSlugs.slice(0, 2)) {
    directUrls.push(`${FM_ORIGIN}/${sl}-hd-film-izle`, `${FM_ORIGIN}/${sl}-film-izle`);
  }
  if (directUrls.length) {
    const reqYPre = year && /^\d{4}/.test(String(year)) ? Number(String(year).slice(0, 4)) : 0;
    const directHits = await Promise.all(
      directUrls.slice(0, 5).map(async (du) => {
        const h = await fetchTextSafe(
          du,
          { "User-Agent": UA_EDGE, Referer: `${FM_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
          fetchPublicFn,
          3500
        );
        if (!h || !/videoId/i.test(h)) return null;
        if (reqYPre) {
          const ym = h.match(/<a[^>]+href="[^"]*\/yil\/(\d{4})"[^>]*>/i) || h.match(/"datePublished"\s*:\s*"(\d{4})/i);
          if (ym && Math.abs(Number(ym[1]) - reqYPre) > 2) return null;
        }
        return { u: du, h };
      })
    );
    const dHit = directHits.find(Boolean);
    if (dHit) {
      pageHtml = dHit.h;
      pageUrl = dHit.u;
    }
  }
  for (const q of (pageHtml ? [] : qList.slice(0, 3))) {
    let resp, finalUrl;
    try {
      ({ resp, finalUrl } = await fetchPublicFn(
        `${FM_ORIGIN}/film-ara?term=${encodeURIComponent(q)}`,
        { "User-Agent": UA_EDGE, Referer: `${FM_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
        4,
        4000
      ));
    } catch {
      continue;
    }
    if (!resp || !resp.ok) {
      resp?.body?.cancel?.();
      continue;
    }
    const html = await resp.text();
    const isDirectMovie =
      /-film-izle$/i.test(finalUrl) &&
      !/\/(?:turkce-dublaj|turkce-altyazili|film-tur|hd-populer|arsiv)/i.test(finalUrl);
    if (isDirectMovie) {
      const tm = html.match(/<title>([^<]+)<\/title>/i);
      const rawT = tm ? tm[1].replace(/\s*(?:HD\s*)?(?:Türkçe\s*)?(?:Dublaj|Altyazılı|Film\s*İzle|İzle).*$/i, "").trim() : "";
      if (!rawT || titlesMatchScore(rawT, reqTitles, year) >= 40) {
        pageHtml = html;
        pageUrl = finalUrl;
        break;
      }
      continue;
    }

    // Parse search result cards (both relative and absolute hrefs ending in -film-izle)
    let bestUrl = "";
    let bestScore = 0;
    const linkRe = /<a[^>]+href=["']((?:https?:\/\/(?:www\.)?filmmodu\.one)?\/[a-z0-9-]+-film-izle)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRe.exec(html)) !== null) {
      const href = m[1].startsWith("http") ? m[1] : `${FM_ORIGIN}${m[1]}`;
      if (/\/(?:turkce-dublaj|turkce-altyazili|film-tur|4k-film-izle|1080p-film-izle)/i.test(href)) continue;
      const slugTitle = href
        .replace(/^https?:\/\/[^/]+\//i, "")
        .replace(/-(?:hd|4k|turkce-dublaj|turkce-altyazili|altyazili|dublaj)?-?film-izle$/i, "")
        .replace(/-/g, " ")
        .trim();
      const innerText = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      const sc = Math.max(
        titlesMatchScore(slugTitle, reqTitles, year),
        innerText ? titlesMatchScore(innerText, reqTitles, year) : 0
      );
      if (sc > bestScore) {
        bestScore = sc;
        bestUrl = href;
      }
    }
    if (bestUrl && bestScore >= 40) {
      const pHtml = await fetchTextSafe(
        bestUrl,
        { "User-Agent": UA_EDGE, Referer: `${FM_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
        fetchPublicFn,
        4000
      );
      if (pHtml) {
        pageHtml = pHtml;
        pageUrl = bestUrl;
        break;
      }
    }
  }
  if (!pageHtml) return null;

  // Verify year on page if requested
  if (year && /^\d{4}/.test(String(year))) {
    const reqY = Number(String(year).slice(0, 4));
    const ym = pageHtml.match(/<a[^>]+href="[^"]*\/yil\/(\d{4})"[^>]*>/i) || pageHtml.match(/"datePublished"\s*:\s*"(\d{4})/i);
    if (ym && Math.abs(Number(ym[1]) - reqY) > 2) return null;
  }

  const vidM = pageHtml.match(/var\s+videoId\s*=\s*['"](\d+)['"]/i) || pageHtml.match(/videoId['"]?\s*[:=]\s*['"]?(\d+)/i);
  if (!vidM) return null;
  const vidId = vidM[1];

  const fetchSrc = async (langType) => {
    const raw = await fetchTextSafe(
      `${FM_ORIGIN}/get-source?movie_id=${vidId}&type=${langType}`,
      { "User-Agent": UA_EDGE, Referer: pageUrl || `${FM_ORIGIN}/`, "X-Requested-With": "XMLHttpRequest", Accept: "application/json, */*" },
      fetchPublicFn,
      4000
    );
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };

  const [trRes, enRes] = await Promise.all([fetchSrc("tr"), fetchSrc("en")]);
  const rawCands = [];
  const subs = [];
  const collectFromData = (data, tag) => {
    if (!data || typeof data !== "object") return;
    if (typeof data.subtitle === "string" && data.subtitle.trim()) {
      const subU = data.subtitle.startsWith("http") ? data.subtitle : `${FM_ORIGIN}${data.subtitle.startsWith("/") ? "" : "/"}${data.subtitle}`;
      if (!subs.some((x) => x.url === subU)) subs.push({ lang: "tr", url: subU, source: "filmmodu" });
    }
    const srcs = Array.isArray(data.sources) ? [...data.sources] : [];
    srcs.sort((a, b) => Number(b?.res || 0) - Number(a?.res || 0));
    const best = srcs.find((s) => typeof s?.src === "string" && s.src.startsWith("http"));
    if (best && !rawCands.some((x) => x.url === best.src)) {
      const isTr = tag === "hls_fm_tr";
      rawCands.push({
        url: best.src,
        referer: `${FM_ORIGIN}/`,
        tag,
        label: isTr ? "📡 FilmModu · Türkçe Dublaj (1080p HLS)" : "📡 FilmModu · Türkçe Altyazılı / Orijinal (1080p HLS)",
        audioLangs: isTr ? ["tr"] : ["orig"],
      });
    }
  };
  const pickBestSrcUrl = (data) => {
    const srcs = Array.isArray(data?.sources) ? [...data.sources] : [];
    srcs.sort((a, b) => Number(b?.res || 0) - Number(a?.res || 0));
    return srcs.find((s) => typeof s?.src === "string" && s.src.startsWith("http"))?.src || "";
  };
  const trBestUrl = pickBestSrcUrl(trRes);
  const enBestUrl = pickBestSrcUrl(enRes);
  const sameFallbackUrl = Boolean(trBestUrl && enBestUrl && trBestUrl === enBestUrl);
  if (!sameFallbackUrl) collectFromData(trRes, "hls_fm_tr");
  collectFromData(enRes, "hls_fm_en");
  if (!rawCands.length) return null;

  // Verify the first HLS segment actually resolves (filters dead NXDOMAIN shards like ytconvertor.click / canvopics.life)
  const FM_DEAD_SEG_RE = /(?:ytconvertor\.click|canvopics\.life|ytenconline\.xyz)/i;
  const verifyFmStream = async (cand) => {
    try {
      const m3Txt = await fetchTextSafe(
        cand.url,
        { "User-Agent": UA_EDGE, Referer: `${FM_ORIGIN}/`, Origin: FM_ORIGIN, Accept: "*/*" },
        fetchPublicFn,
        3000
      );
      if (!m3Txt || !m3Txt.includes("#EXTM3U")) return null;
      const fmAud = detectM3u8AudioLangs(m3Txt);
      if (fmAud.hasTr && fmAud.hasOrig) {
        cand.audioLangs = fmAud.langs;
        cand.label = "📡 FilmModu · Türkçe Dublaj + Orijinal (1080p HLS)";
      } else if (!fmAud.hasTr && fmAud.hasOrig) {
        cand.audioLangs = fmAud.langs;
        cand.label = "📡 FilmModu · Türkçe Altyazılı / Orijinal (1080p HLS)";
      } else if (fmAud.hasTr) {
        cand.audioLangs = ["tr"];
        cand.label = "📡 FilmModu · Türkçe Dublaj (1080p HLS)";
      }
      const firstLine = m3Txt.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith("#"));
      if (!firstLine) return null;
      const firstSeg = new URL(firstLine.trim(), cand.url).toString();
      if (FM_DEAD_SEG_RE.test(firstSeg)) return null;
      const { resp: segResp } = await fetchPublicFn(
        firstSeg,
        { "User-Agent": UA_EDGE, Referer: `${FM_ORIGIN}/`, Origin: FM_ORIGIN, Range: "bytes=0-63" },
        2,
        2500
      );
      const ok = Boolean(segResp && (segResp.ok || segResp.status === 206));
      segResp?.body?.cancel?.();
      return ok ? cand : null;
    } catch {
      return null;
    }
  };
  const verified = (await Promise.all(rawCands.map(verifyFmStream))).filter(Boolean);
  if (!verified.length) return null;
  return { url: verified[0].url, referer: verified[0].referer, subs, streams: verified, tag: verified[0].tag };
}

async function extractDdizimag({ title, displayTitle, originalTitle, sourceUrl, year, mtype, s, e }, fetchPublicFn) {
  let dmBase = "https://ddizimag2.icu";
  const reqTitles = [originalTitle, title, displayTitle]
    .map((x) => String(x || "").replace(/\(\d{4}\)/g, "").trim())
    .filter(Boolean);
  if (!reqTitles.length) return null;

  const tryEpisodePage = async (epUrl, preVerified = false) => {
    let html = "";
    let finalEpUrl = epUrl;
    try {
      const { resp, finalUrl } = await fetchPublicFn(
        epUrl,
        { "User-Agent": UA_EDGE, Referer: `${dmBase}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
        4,
        4000
      );
      if (!resp || !resp.ok) {
        resp?.body?.cancel?.();
        return null;
      }
      finalEpUrl = finalUrl || epUrl;
      try {
        const uo = new URL(finalEpUrl);
        if (/ddizimag\d*\./i.test(uo.hostname)) dmBase = uo.origin;
      } catch {}
      html = await resp.text();
    } catch {
      return null;
    }
    if (!html || /data-player-type=["']none["']/i.test(html)) return null;
    const pvM = html.match(/data-pv=["']([^"']+)["']/);
    if (!pvM) return null;
    if (!preVerified) {
      const tm = html.match(/<title>([^<]+)<\/title>/i);
      const pt = tm
        ? tm[1]
            .replace(/\s+\d+\.\s*Sezon.*$/i, "")
            .replace(/\s+(?:izle|Full|HD|ddizimag|Dizimag).*$/i, "")
            .trim()
        : "";
      if (pt && titlesMatchScore(pt, reqTitles, year) < 40) return null;
    }
    const coreM = html.match(/src=["']https:\/\/([^/"']+)\/assets\/js\/core\.js(?:\?[^"']*)?["']/i);
    const pvDom = coreM ? coreM[1] : "play2.pilavyerplay.top";
    const sJs = await fetchTextSafe(
      `https://${pvDom}/assets/js/s.php?s=${encodeURIComponent(pvM[1])}`,
      { "User-Agent": UA_EDGE, Referer: finalEpUrl, Accept: "*/*" },
      fetchPublicFn,
      4200
    );
    if (!sJs) return null;
    const plM = sJs.match(/window\.__PLAYER__\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
    if (!plM) return null;
    let pl;
    try {
      pl = JSON.parse(plM[1]);
    } catch {
      return null;
    }
    const stUrl = String(pl?.stream || "").trim();
    if (!stUrl.startsWith("https://")) return null;
    if (mtype === "tv") {
      const seM = String(pl?.title || "").match(/S(\d{1,2})\s*E(\d{1,3})/i);
      if (seM && (Number(seM[1]) !== Number(s) || Number(seM[2]) !== Number(e))) return null;
    }
    const subs = [];
    if (Array.isArray(pl?.subs)) {
      for (const sub of pl.subs) {
        if (!sub || typeof sub !== "object") continue;
        const su = String(sub.src || "").trim();
        const sl = String(sub.lang || "").toLowerCase().trim();
        const slbl = String(sub.label || "").toLowerCase();
        const normL = inferExtractorSubLang(sl, slbl, su);
        if (su.startsWith("https://") && (normL === "tr" || normL === "en") && !slbl.includes("forced")) {
          if (!subs.some((x) => x.url === su)) subs.push({ lang: normL, url: su, source: "ddizimag" });
        }
      }
    }
    const ref = `https://${pvDom}/`;
    return { url: stUrl, referer: ref, subs, streams: [{ url: stUrl, referer: ref, tag: "hls_pv" }], tag: "hls_pv" };
  };

  // 1. Direct sourceUrl or slug attempt
  const slugCands = [];
  if (sourceUrl && /ddizimag\d*\./i.test(sourceUrl)) {
    const clean = sourceUrl.replace(/^https?:\/\/(?:www\.)?ddizimag\d*\.[a-z]{2,8}/i, dmBase).replace(/\/+$/, "");
    slugCands.push({ url: mtype === "tv" && !/\/sezon-\d+/i.test(clean) ? `${clean}/sezon-${s}/bolum-${e}` : clean, pre: true });
  }
  const seg = mtype === "tv" ? "dizi" : "film";
  for (const t of reqTitles.slice(0, 2)) {
    const sl = slugifyAscii(t);
    if (sl && sl.length >= 3) {
      const u = mtype === "tv" ? `${dmBase}/${seg}/${sl}/sezon-${s}/bolum-${e}` : `${dmBase}/${seg}/${sl}`;
      if (!slugCands.some((c) => c.url === u)) slugCands.push({ url: u, pre: false });
    }
  }
  for (const cand of slugCands.slice(0, 2)) {
    const out = await tryEpisodePage(cand.url, cand.pre);
    if (out?.url) return out;
  }

  // 2. Fallback search via /ara?q=
  const sHtml = await fetchTextSafe(
    `${dmBase}/ara?q=${encodeURIComponent(reqTitles[0])}`,
    { "User-Agent": UA_EDGE, Referer: `${dmBase}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
    fetchPublicFn,
    3800
  );
  if (!sHtml) return null;
  let bestHref = "";
  let bestScore = 0;
  const hitRe = /href=["']((?:https?:\/\/(?:www\.)?ddizimag\d*\.[a-z]{2,8})?\/(dizi|film|anime)\/([a-z0-9-]+))\/?["']/gi;
  let hm;
  while ((hm = hitRe.exec(sHtml)) !== null) {
    const kind = hm[2].toLowerCase();
    if (mtype === "movie" && kind !== "film") continue;
    if (mtype === "tv" && kind === "film") continue;
    const sc = titlesMatchScore(hm[3].replace(/-/g, " "), reqTitles, year);
    if (sc > bestScore) {
      bestScore = sc;
      bestHref = hm[1].startsWith("http") ? hm[1] : `${dmBase}${hm[1]}`;
    }
  }
  if (bestHref && bestScore >= 40) {
    const epU = mtype === "tv" ? `${bestHref}/sezon-${s}/bolum-${e}` : bestHref;
    const out = await tryEpisodePage(epU, false);
    if (out?.url) return out;
  }
  return null;
}

export const ANIMECIX_KNOWN_TMDB = {
  "tv:35935": 7791, "tv:66053": 7792,
  "tv:46260": 80, "tv:31910": 7490, "tv:70881": 52, "tv:37854": 66, "tv:1429": 25, "tv:30984": 82,
  "tv:12971": 84, "tv:65930": 90, "tv:61374": 17, "tv:63926": 8, "tv:60863": 29, "tv:45782": 60,
  "tv:46261": 58, "tv:37863": 23, "tv:57041": 23, "tv:31911": 235, "tv:37865": 234, "tv:46298": 238, "tv:73223": 258,
  "tv:13916": 7585, "tv:95479": 7352, "tv:85937": 7394, "tv:127532": 10995,
  "tv:114410": 11884, "tv:240411": 11737, "tv:209867": 11130, "tv:120089": 9383,
  "tv:131041": 9851, "tv:207468": 11289, "tv:105248": 10535, "tv:88803": 7809,
  "tv:94664": 7350, "tv:203737": 11014, "tv:45790": 7696, "tv:129600": 9770, "tv:138357": 10799,
  "movie:810693": 8718, "movie:916224": 9940, "movie:635302": 7457, "movie:1159311": 11793, "movie:1311031": 12251,
  "tv:42988": 8103, "tv:1293": 7771, "tv:100565": 8609, "tv:61459": 7697, "tv:116716": 8602, "tv:91990": 11212,
  "tv:30981": 8175, "tv:83100": 7541, "tv:72636": 225, "tv:220542": 11131, "tv:31724": 7257, "tv:30991": 8177,
  "tv:890": 8106, "tv:67075": 6817, "tv:75214": 7756, "tv:200875": 10906, "tv:136400": 9271, "tv:43865": 7997,
  "tv:34904": 8522, "tv:94624": 7607, "tv:112613": 7356, "tv:114138": 9266, "tv:80564": 7539, "tv:83097": 7501,
  "tv:31562": 7762, "tv:32315": 8074, "tv:42823": 7822, "tv:60809": 198, "tv:61223": 46, "tv:59141": 7921,
  "tv:31926": 8331, "tv:65942": 7325, "tv:63613": 70, "tv:86031": 7258, "tv:88046": 7259, "tv:61663": 21,
  "tv:85249": 7544, "tv:206559": 11266, "tv:138502": 8092,
};

async function extractAnimecix({ title, displayTitle, originalTitle, tmdbId = "", year, mtype, s, e }, fetchPublicFn) {
  const AC_HDRS = {
    "User-Agent": UA_EDGE,
    Referer: "https://animecix.tv/",
    Accept: "application/json",
    "X-Requested-With": "XMLHttpRequest",
  };
  const reqTitles = [originalTitle, title, displayTitle]
    .map((x) => String(x || "").replace(/\(\d{4}\)/g, "").trim())
    .filter(Boolean);
  const tidClean = String(tmdbId || "").trim();
  const acMtype = mtype === "tv" ? "tv" : "movie";
  let acId = ANIMECIX_KNOWN_TMDB[`${acMtype}:${tidClean}`] || 0;
  if (!acId && !reqTitles.length) return null;

  // If all titles contain non-Latin scripts (e.g. Japanese Kanji/Kana), fetch English title from TMDB once.
  const hasLatinTitle = reqTitles.some((t) => /[a-zA-Z]{3,}/.test(t));
  if (!acId && !hasLatinTitle && /^\d+$/.test(tidClean)) {
    const tmdbKind = mtype === "tv" ? "tv" : "movie";
    const enRaw = await fetchTextSafe(
      `https://api.themoviedb.org/3/${tmdbKind}/${tidClean}?api_key=4f042878f22ef63cb94f25e60cb4ec6e&language=en-US`,
      { "User-Agent": UA_EDGE, Accept: "application/json" },
      fetchPublicFn,
      2800
    );
    if (enRaw) {
      try {
        const enObj = JSON.parse(enRaw);
        const enTitle = String(enObj?.name || enObj?.title || "").trim();
        if (enTitle && !reqTitles.includes(enTitle)) reqTitles.unshift(enTitle);
      } catch {}
    }
  }

  for (const q of (acId ? [] : reqTitles.slice(0, 2))) {
    const raw = await fetchTextSafe(
      `https://animecix.tv/secure/search/${encodeURIComponent(q)}?limit=6`,
      AC_HDRS,
      fetchPublicFn,
      3500
    );
    if (!raw) continue;
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch {
      continue;
    }
    const results = Array.isArray(obj?.results) ? obj.results : [];
    let bestId = 0;
    let bestScore = 0;
    for (const item of results) {
      if (!item || !item.id) continue;
      if (mtype === "tv" && item.is_series === false) continue;
      if (mtype === "movie" && item.is_series === true) continue;
      const itemYear = String(item.year || "").slice(0, 4);
      const sc = Math.max(
        titlesMatchScore(String(item.name || ""), reqTitles, year || itemYear),
        item.original_title ? titlesMatchScore(String(item.original_title), reqTitles, year || itemYear) : 0,
        item.name_english ? titlesMatchScore(String(item.name_english), reqTitles, year || itemYear) : 0
      );
      if (sc > bestScore) {
        bestScore = sc;
        bestId = Number(item.id);
      }
    }
    if (bestId && bestScore >= 40) {
      acId = bestId;
      break;
    }
  }
  if (!acId) return null;

  let vids = [];
  if (mtype === "tv") {
    const rawV = await fetchTextSafe(
      `https://animecix.tv/secure/episode-videos?titleId=${acId}&episode=${e}&season=${s}`,
      AC_HDRS,
      fetchPublicFn,
      3500
    );
    try {
      const parsed = JSON.parse(rawV || "[]");
      if (Array.isArray(parsed)) vids = parsed;
    } catch {}
  } else {
    const rawV = await fetchTextSafe(
      `https://animecix.tv/secure/videos?titleId=${acId}`,
      AC_HDRS,
      fetchPublicFn,
      3500
    );
    try {
      const parsed = JSON.parse(rawV || "{}");
      const arr = parsed?.pagination?.data;
      if (Array.isArray(arr)) {
        vids = arr.filter(
          (v) =>
            v &&
            Number(v.title_id || 0) === acId &&
            !["teaser", "trailer", "clip", "opening", "ending"].includes(String(v.category || "").toLowerCase())
        );
      }
    } catch {}
  }
  if (!vids.length) return null;

  const tauCands = [];
  for (const v of vids) {
    const mTau = String(v?.url || "").match(/tau-video\.xyz\/embed\/([a-zA-Z0-9_-]+)/);
    if (!mTau) continue;
    const extraLow = String(v?.extra || "").toLowerCase();
    const isDub = extraLow.includes("dublaj") && !/altyaz/i.test(extraLow);
    if (!tauCands.some((c) => c.id === mTau[1])) tauCands.push({ id: mTau[1], isDub });
  }
  tauCands.sort((a, b) => (a.isDub === b.isDub ? 0 : a.isDub ? -1 : 1));

  const streams = [];
  for (const cand of tauCands.slice(0, 2)) {
    let tRaw = "";
    const tauUrl = `https://tau-video.xyz/api/video/${cand.id}`;
    const tauHdrs = { "User-Agent": UA_EDGE, Referer: `https://tau-video.xyz/embed/${cand.id}`, Accept: "application/json" };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { resp } = await fetchPublicFn(tauUrl, tauHdrs, 3, 3800);
        if (resp?.status === 429 && attempt === 0) {
          resp.body?.cancel?.();
          await new Promise((r) => setTimeout(r, 550));
          continue;
        }
        if (resp?.ok) tRaw = await resp.text();
        else resp?.body?.cancel?.();
      } catch {}
      break;
    }
    if (!tRaw) continue;
    let tObj;
    try {
      tObj = JSON.parse(tRaw);
    } catch {
      continue;
    }
    const uList = (Array.isArray(tObj?.urls) ? tObj.urls : []).filter(
      (x) => x && typeof x.url === "string" && x.url.startsWith("https://")
    );
    uList.sort((a, b) => {
      const la = String(a.label || "");
      const lb = String(b.label || "");
      const ra = la.includes("1080") ? 0 : la.includes("720") ? 1 : 2;
      const rb = lb.includes("1080") ? 0 : lb.includes("720") ? 1 : 2;
      return ra - rb;
    });
    if (uList[0]?.url && !streams.some((st) => st.url === uList[0].url)) {
      streams.push({
        url: uList[0].url,
        referer: "https://tau-video.xyz/",
        label: cand.isDub ? "📡 AnimeciX · Türkçe Dublaj (HD MP4)" : "📡 AnimeciX · Orijinal / Altyazılı (HD MP4)",
        audioLangs: cand.isDub ? ["tr"] : ["orig"],
        tag: cand.isDub ? "mp4_ac_dub" : "mp4_ac_sub",
      });
    }
  }
  if (!streams.length) return null;
  const driveDubStreams = streams.filter((x) => /Drive HD\)/.test(String(x.label || "")));
  if (driveDubStreams.length > 1) {
    driveDubStreams.forEach((st, idx) => {
      st.label = String(st.label).replace(/\(Drive HD\)/, `(Drive HD ${idx + 1})`);
    });
  }
  return { url: streams[0].url, referer: streams[0].referer, subs: [], streams, tag: streams[0].tag };
}

const FILMIZLE_IN_HOST_RE = /^(?:[a-z0-9-]+\.)?filmizle\.in$/i;

export async function extractSinemaccMovie({ title, displayTitle, originalTitle, sourceUrl = "", year = "" }, fetchPublicFn) {
  const SC_ORIGIN = "https://sinemacc.com";
  const reqTitles = [originalTitle, displayTitle, title]
    .map((x) => String(x || "").replace(/\(\d{4}\)/g, "").trim())
    .filter(Boolean);
  const directScUrl = /^https?:\/\/(?:www\.)?sinemacc\.com\/film\/[a-z0-9-]+\/?$/i.test(String(sourceUrl || "").trim())
    ? String(sourceUrl).trim()
    : "";
  if (!reqTitles.length && !directScUrl) return null;

  const qList = [];
  for (const t of reqTitles) {
    if (!qList.includes(t)) qList.push(t);
  }
  for (const t of reqTitles) {
    if (t.includes(":")) {
      const pre = t.split(":")[0].trim();
      if (pre.length >= 3 && !qList.includes(pre)) qList.push(pre);
    }
  }

  const reqYrNum = /^\d{4}/.test(String(year || "")) ? Number(String(year).slice(0, 4)) : 0;

  const extractFromSinemaccPage = async (pageUrl, skipYearCheck = false, knownYear = "") => {
    const pageHtml = await fetchTextSafe(
      pageUrl,
      { "User-Agent": UA_EDGE, Referer: `${SC_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
      fetchPublicFn,
      4000
    );
    if (!pageHtml) return null;
    if (!skipYearCheck && !knownYear && reqYrNum) {
      const pYrM = pageHtml.match(/<title>[^<]*\((\d{4})\)[^<]*<\/title>/i)
        || pageHtml.match(/\/yil\/((?:19|20)\d{2})\//i)
        || pageHtml.match(/(?:datePublished|Yapım\s*Yılı|Vizyon\s*Tarihi)[^0-9]{0,40}((?:19|20)\d{2})/i);
      const pYr = pYrM?.[1] ? Number(pYrM[1]) : 0;
      if (pYr && Math.abs(pYr - reqYrNum) > 2) return null;
    }

    const playerCands = [];
    const candByHash = new Map();
    for (const bm of pageHtml.matchAll(/aHR0c[A-Za-z0-9+/=]{16,}/g)) {
      try {
        let b64 = bm[0];
        while (b64.length % 4 !== 0) b64 += "=";
        const decoded = atob(b64).trim();
        const pu = new URL(decoded);
        if (pu.protocol !== "https:" || !FILMIZLE_IN_HOST_RE.test(pu.hostname)) continue;
        const hm = pu.pathname.match(/^\/(?:video|embed)\/([a-z0-9_-]{6,})/i);
        if (!hm) continue;
        const hash = hm[1];
        const afterBtnM = pageHtml.slice(bm.index, Math.min(pageHtml.length, bm.index + 260)).match(/^[^<]*>([^<]{2,60})<\/button>/i);
        const beforeCtx = pageHtml.slice(Math.max(0, bm.index - 180), bm.index).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        const labelHint = (afterBtnM?.[1] || beforeCtx.slice(-120)).trim();
        const btnTextDub = /(?:türkçe\s*dublaj|türkçe\s*dub\b|tr\s*dublaj)/i.test(labelHint);
        const btnTextSub = /(?:türkçe\s*altyaz|tr\s*altyaz|orijinal\s*dil)/i.test(labelHint);
        const isNumericLegacy = /^\d+$/.test(hash);
        const isDub = decoded.includes("lng=tur") || (btnTextDub && !btnTextSub);
        const isSub = decoded.includes("lng=trsub") || decoded.includes("lng=orig") || decoded.includes("lng=eng") || (btnTextSub && !btnTextDub);
        const isTur = isDub || isSub;
        const existing = candByHash.get(hash);
        if (existing) {
          if (isDub) existing.isDub = true;
          if (isSub) existing.isSub = true;
          if (isTur) existing.isTur = true;
          continue;
        }
        const entry = { url: decoded, origin: pu.origin, hash, isNumericLegacy, isTur, isDub, isSub };
        candByHash.set(hash, entry);
        playerCands.push(entry);
      } catch {}
    }
    if (!playerCands.length) return null;
    playerCands.sort((a, b) => {
      if (a.isNumericLegacy !== b.isNumericLegacy) return a.isNumericLegacy ? 1 : -1;
      if (a.isTur !== b.isTur) return a.isTur ? -1 : 1;
      if (a.isDub !== b.isDub) return a.isDub ? -1 : 1;
      return 0;
    });

    const pickedCands = [];
    const dubCand = playerCands.find((c) => c.isDub && !c.isNumericLegacy) || playerCands.find((c) => c.isDub);
    const subCand = playerCands.find((c) => c.isSub && !c.isNumericLegacy && c.hash !== dubCand?.hash) || playerCands.find((c) => c.isSub && c.hash !== dubCand?.hash);
    if (dubCand) pickedCands.push(dubCand);
    if (subCand) pickedCands.push(subCand);
    for (const c of playerCands) {
      if (pickedCands.length >= 4) break;
      if (!pickedCands.some((x) => x.hash === c.hash)) pickedCands.push(c);
    }

    const resolveCand = async (cand) => {
      const apiUrl = `${cand.origin}/player/index.php?data=${encodeURIComponent(cand.hash)}&do=getVideo`;
      const postPromise = (async () => {
        try {
          const r = await fetch(apiUrl, {
            method: "POST",
            headers: {
              "User-Agent": UA_EDGE,
              "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
              "X-Requested-With": "XMLHttpRequest",
              Origin: cand.origin,
              Referer: cand.url,
            },
            body: `hash=${encodeURIComponent(cand.hash)}&r=${encodeURIComponent(`${SC_ORIGIN}/`)}`,
            redirect: "manual",
            signal: AbortSignal.timeout(4200),
          });
          if (!r.ok) {
            r.body?.cancel?.();
            return null;
          }
          return await r.json().catch(() => null);
        } catch {
          return null;
        }
      })();
      const htmlPromise = fetchTextSafe(
        cand.url,
        { "User-Agent": UA_EDGE, Referer: pageUrl, "Accept-Language": "tr-TR,tr;q=0.9" },
        fetchPublicFn,
        3800
      );

      const [vidJson, playerHtml] = await Promise.all([postPromise, htmlPromise]);
      const masterUrl = String(vidJson?.securedLink || vidJson?.videoSource || "").trim();
      if (!masterUrl.startsWith("https://")) return null;
      try {
        if (isBlockedAdHost(new URL(masterUrl).hostname)) return null;
      } catch {
        return null;
      }

      const m3Txt = await fetchTextSafe(
        masterUrl,
        { "User-Agent": UA_EDGE, Referer: `${cand.origin}/`, Accept: "*/*" },
        fetchPublicFn,
        3200
      );
      if (!m3Txt || !m3Txt.includes("#EXTM3U")) return null;

      const subs = [];
      const subRef = `${cand.origin}/`;
      const pushSinemaSub = (lang, rawU) => {
        const su = String(rawU || "").trim();
        if (!su || !su.startsWith("https://") || subs.some((x) => x.url === su)) return;
        subs.push({ lang, url: su, referer: subRef, source: "sinemacc" });
      };
      if (playerHtml) {
        const mJsSub = playerHtml.match(/playerjsSubtitle\s*=\s*(["'])([\s\S]*?)\1/i);
        if (mJsSub?.[2]) {
          const rawSubStr = mJsSub[2].replace(/\\\//g, "/").trim();
          const rawParts = rawSubStr.split(/,(?=\s*(?:\[[^\]]+\])?\s*https?:\/\/)/i).map((p) => p.trim()).filter(Boolean);
          const parsedParts = [];
          for (const part of rawParts) {
            const pm = part.match(/^(?:\[([^\]]+)\])?\s*(https?:\/\/\S+)$/i);
            if (!pm) continue;
            const tagLbl = String(pm[1] || "").trim();
            const su = pm[2].trim();
            if (/forced/i.test(tagLbl) || /forced/i.test(su)) continue;
            const detected = inferExtractorSubLang("", tagLbl, su);
            parsedParts.push({ tagLbl, url: su, lang: detected });
          }
          const hasTaggedTr = parsedParts.some((p) => p.lang === "tr");
          const hasTaggedEn = parsedParts.some((p) => p.lang === "en");
          for (const p of parsedParts) {
            const finalLang = p.lang || (parsedParts.length === 1 ? "tr" : (hasTaggedTr && !hasTaggedEn ? "en" : (!hasTaggedTr ? "tr" : "")));
            if (finalLang) pushSinemaSub(finalLang, p.url);
          }
        }
        if (!subs.length) {
          const unp = unpackDeanEdwards(playerHtml).replace(/\\\//g, "/");
          for (const tm of unp.matchAll(/\{[^{}]*"file"\s*:\s*"(https?:\/\/[^"]+)"[^{}]*\}/gi)) {
            const blk = tm[0];
            if (!/"kind"\s*:\s*"(?:captions|subtitles)"/i.test(blk) && !/"label"\s*:\s*"(?:Turkish|Türkçe|English|İngilizce)/i.test(blk)) continue;
            const su = tm[1].trim();
            const lm = blk.match(/"label"\s*:\s*"([^"]+)"/i);
            const lang = inferExtractorSubLang("", lm?.[1] || "", su) || "tr";
            pushSinemaSub(lang, su);
          }
        }
      }

      const scAudio = detectM3u8AudioLangs(m3Txt);
      let audioLangs = scAudio.langs;
      if (!audioLangs.length) {
        audioLangs = cand.isDub ? ["tr"] : ["orig"];
      }
      const label = scAudio.hasTr && scAudio.hasOrig
        ? "📡 SinemaCC · Türkçe Dublaj + Orijinal (Dual 1080p HLS)"
        : scAudio.hasTr
        ? "📡 SinemaCC · Türkçe Dublaj (1080p HLS)"
        : scAudio.hasOrig
        ? "📡 SinemaCC · Orijinal / Altyazılı (1080p HLS)"
        : cand.isDub
        ? "📡 SinemaCC · Türkçe Dublaj (1080p HLS)"
        : "📡 SinemaCC · Orijinal / Altyazılı (1080p HLS)";
      return {
        url: masterUrl,
        referer: `${cand.origin}/`,
        subs,
        stream: { url: masterUrl, referer: `${cand.origin}/`, label, audioLangs },
      };
    };

    const resolved = (await Promise.all(pickedCands.map(resolveCand))).filter(Boolean);
    if (!resolved.length) return null;
    const streams = [];
    const subs = [];
    for (const item of resolved) {
      if (!streams.some((s) => s.url === item.stream.url)) streams.push(item.stream);
      for (const sb of item.subs) {
        if (!subs.some((x) => x.url === sb.url)) subs.push(sb);
      }
    }
    return {
      url: streams[0].url,
      referer: streams[0].referer,
      subs,
      streams,
      tag: "hls_sinemacc",
    };
  };

  // Direct fast-path when caller already passes a verified sinemacc.com film URL
  if (directScUrl) {
    const directHit = await extractFromSinemaccPage(directScUrl, true, "");
    if (directHit?.url) return directHit;
    if (!reqTitles.length) return null;
  }

  let bestUrl = "";
  let bestScore = 0;
  let bestSlugYear = "";
  for (const q of qList.slice(0, 3)) {
    const html = await fetchTextSafe(
      `${SC_ORIGIN}/arama/?s=${encodeURIComponent(q)}`,
      { "User-Agent": UA_EDGE, Referer: `${SC_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
      fetchPublicFn,
      4000
    );
    if (!html) continue;
    const resIdx = html.indexOf("Arama Sonu");
    const scoped = resIdx >= 0 ? html.slice(resIdx) : html;
    const cardRe = /<div[^>]+class=["'][^"']*\bfilm_kutusu\b[^"']*["'][^>]*>([\s\S]{0,1200}?)<\/a>/gi;
    let m;
    while ((m = cardRe.exec(scoped)) !== null) {
      const block = m[1];
      const hrefM = block.match(/href=["'](https?:\/\/(?:www\.)?sinemacc\.com\/film\/([a-z0-9-]+)\/?)["']/i);
      if (!hrefM?.[1] || !hrefM?.[2]) continue;
      const href = hrefM[1];
      const slug = hrefM[2];
      const rawAttrM = block.match(/<a[^>]+title=["']([^"']+)["']/i);
      const rawSpanM = block.match(/<span[^>]+class=["']text["'][^>]*>([\s\S]*?)<\/span>/i);
      const rawTitleAttr = decodeHtmlEntitiesBasic(rawAttrM?.[1] || "").replace(/\s*(?:İzle|izle|HD|Full)\s*$/i, "").trim();
      const rawSpanTitle = decodeHtmlEntitiesBasic(rawSpanM?.[1] || "").replace(/\s*(?:İzle|izle|HD|Full)\s*$/i, "").trim();
      const yrM = slug.match(/(?:^|-)((?:19|20)\d{2})$/) || block.match(/<span[^>]+class=["']years["'][^>]*>\s*((?:19|20)\d{2})\b/i);
      const slugYear = yrM ? yrM[1] : "";
      if (slugYear && reqYrNum && Math.abs(Number(slugYear) - reqYrNum) > 2) continue;
      const slugClean = slug.replace(/-(?:19|20)\d{2}$/, "").replace(/-/g, " ").trim();
      const cands = [rawTitleAttr, rawSpanTitle, slugClean].filter(Boolean);
      const yrBonus = (slugYear && reqYrNum && Math.abs(Number(slugYear) - reqYrNum) <= 1) ? 35 : 0;
      const playableBonus = /icon_tr|icon_subtitle|icon_dublaj|flg/i.test(block) ? 10 : 0;
      for (const ct of cands) {
        const baseSc = titlesMatchScore(slugYear ? `${ct} (${slugYear})` : ct, reqTitles, year);
        if (baseSc < 45) continue;
        const sc = baseSc + yrBonus + playableBonus;
        if (sc > bestScore) {
          bestScore = sc;
          bestUrl = href;
          bestSlugYear = slugYear;
        }
      }
      const dualSc = scoreDualSlugMatch(slugClean, reqTitles, slugYear, year);
      if (dualSc >= 45) {
        const sc = dualSc + yrBonus + playableBonus;
        if (sc > bestScore) {
          bestScore = sc;
          bestUrl = href;
          bestSlugYear = slugYear;
        }
      }
    }
    if (bestScore >= 120) break;
  }
  if (!bestUrl || bestScore < 45) return null;
  if (bestUrl === directScUrl) return null;
  return await extractFromSinemaccPage(bestUrl, false, bestSlugYear);
}

export async function extractDiziyouLove({ title, displayTitle, originalTitle, year = "", s, e }, fetchPublicFn) {
  const DY_ORIGIN = "https://www.diziyou.love";
  const reqTitles = [originalTitle, title, displayTitle]
    .map((x) => String(x || "").replace(/\(\d{4}\)/g, "").trim())
    .filter(Boolean);
  if (!reqTitles.length || !s || !e) return null;

  const tryEpisodeUrl = async (epUrl, preVerified = false) => {
    const epHtml = await fetchTextSafe(
      epUrl,
      { "User-Agent": UA_EDGE, Referer: `${DY_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
      fetchPublicFn,
      3800
    );
    if (!epHtml) return null;
    if (!preVerified) {
      const tm = epHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const rawPt = tm
        ? decodeHtmlEntitiesBasic(tm[1])
            .replace(/\s+\d+\.\s*Sezon.*$/i, "")
            .replace(/\s*(?:izle|Diziyou|\|).*$/i, "")
            .trim()
        : "";
      if (rawPt && titlesMatchScore(rawPt, reqTitles, year) < 40) return null;
    }
    const pm = epHtml.match(/\/player\/(\d+)\.html/i);
    if (!pm?.[1]) return null;
    const pid = pm[1];
    const origM3u8 = `https://storage.diziyou.love/episodes/${pid}/play.m3u8`;
    const dubM3u8 = `https://storage.diziyou.love/episodes/${pid}_tr/play.m3u8`;
    const hasDubBtn = /id=["']turkceDublaj["']/i.test(epHtml);

    const probeM3 = async (u) => {
      const txt = await fetchTextSafe(
        u,
        { "User-Agent": UA_EDGE, Referer: `${DY_ORIGIN}/`, Accept: "*/*" },
        fetchPublicFn,
        3000
      );
      return txt && txt.includes("#EXTM3U") ? u : "";
    };
    const checkSub = async (lang, subUrl) => {
      try {
        const sr = await fetch(subUrl, {
          method: "HEAD",
          headers: { "User-Agent": UA_EDGE, Referer: `${DY_ORIGIN}/` },
          redirect: "manual",
          signal: AbortSignal.timeout(1500),
        });
        sr.body?.cancel?.();
        return sr.ok ? { lang, url: subUrl, referer: `${DY_ORIGIN}/`, source: "diziyou_love" } : null;
      } catch {
        return null;
      }
    };

    const [origOk, dubOk, trSub, enSub] = await Promise.all([
      probeM3(origM3u8),
      hasDubBtn ? probeM3(dubM3u8) : Promise.resolve(""),
      checkSub("tr", `https://storage.diziyou.love/subtitles/${pid}/tr.vtt`),
      checkSub("en", `https://storage.diziyou.love/subtitles/${pid}/en.vtt`),
    ]);

    const streams = [];
    if (dubOk) {
      streams.push({ url: dubOk, referer: `${DY_ORIGIN}/`, label: "📡 Diziyou · Türkçe Dublaj (HD HLS)", audioLangs: ["tr"] });
    }
    if (origOk) {
      streams.push({ url: origOk, referer: `${DY_ORIGIN}/`, label: "📡 Diziyou · Türkçe Altyazılı / Orijinal (HD HLS)", audioLangs: ["orig"] });
    }
    if (!streams.length) return null;
    const subs = [trSub, enSub].filter(Boolean);
    return {
      url: streams[0].url,
      referer: `${DY_ORIGIN}/`,
      subs,
      streams,
      tag: "hls_dylove",
    };
  };

  // 1. Direct slug fast path (1 hop)
  const triedUrls = new Set();
  for (const t of reqTitles.slice(0, 2)) {
    const sl = slugifyAscii(t);
    if (!sl || sl.length < 2) continue;
    const epU = `${DY_ORIGIN}/${sl}-${s}-sezon-${e}-bolum/`;
    if (triedUrls.has(epU)) continue;
    triedUrls.add(epU);
    const hit = await tryEpisodeUrl(epU, false);
    if (hit?.url) return hit;
  }

  // 2. WordPress AJAX live-search fallback (POST /wp-admin/admin-ajax.php action=data_fetch) -> series page -> episode link
  let sHtml = "";
  try {
    const ajR = await fetch(`${DY_ORIGIN}/wp-admin/admin-ajax.php`, {
      method: "POST",
      headers: {
        "User-Agent": UA_EDGE,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        Origin: DY_ORIGIN,
        Referer: `${DY_ORIGIN}/`,
        "Accept-Language": "tr-TR,tr;q=0.9",
      },
      body: `action=data_fetch&keyword=${encodeURIComponent(reqTitles[0])}`,
      redirect: "manual",
      signal: AbortSignal.timeout(3800),
    });
    if (ajR.ok) sHtml = await ajR.text();
    else ajR.body?.cancel?.();
  } catch {}
  if (!sHtml) {
    sHtml = await fetchTextSafe(
      `${DY_ORIGIN}/?s=${encodeURIComponent(reqTitles[0])}`,
      { "User-Agent": UA_EDGE, Referer: `${DY_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
      fetchPublicFn,
      3200
    );
  }
  if (!sHtml) return null;

  let bestSeriesUrl = "";
  let bestScore = 0;
  const linkRe = /<a[^>]+(?:title=["']([^"']*)["'][^>]+)?href=["'](https:\/\/www\.diziyou\.love\/([a-z0-9-]+)\/)["'](?:[^>]+title=["']([^"']*)["'])?[^>]*>/gi;
  let lm;
  while ((lm = linkRe.exec(sHtml)) !== null) {
    const href = lm[2];
    const sl = lm[3];
    if (!sl || /(?:sezon|bolum|dizi-arsivi|iletisim|gizlilik|hakkimizda|wp-|feed|page|category|etiket|tur|arama)/i.test(sl)) continue;
    const tAttr = decodeHtmlEntitiesBasic(lm[1] || lm[4] || "").trim();
    const slClean = sl.replace(/\d+$/, "").replace(/-/g, " ").trim();
    const sc = Math.max(
      tAttr ? titlesMatchScore(tAttr, reqTitles, year) : -1,
      titlesMatchScore(slClean, reqTitles, year)
    );
    if (sc > bestScore) {
      bestScore = sc;
      bestSeriesUrl = href;
    }
  }
  if (!bestSeriesUrl || bestScore < 45) return null;

  const seriesHtml = await fetchTextSafe(
    bestSeriesUrl,
    { "User-Agent": UA_EDGE, Referer: `${DY_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
    fetchPublicFn,
    3800
  );
  if (!seriesHtml) return null;
  const epRe = new RegExp(`href=["'](https:\\/\\/www\\.diziyou\\.love\\/[a-z0-9-]+-${s}-sezon-${e}-bolum\\/?)["']`, "i");
  const em = seriesHtml.match(epRe);
  if (!em?.[1] || triedUrls.has(em[1])) return null;
  return await tryEpisodeUrl(em[1], true);
}

export async function extractDiziyouNet({ title, displayTitle, originalTitle, year = "", s, e }, fetchPublicFn) {
  const DN_ORIGIN = "https://diziyou.net";
  const reqTitles = [originalTitle, title, displayTitle]
    .map((x) => String(x || "").replace(/\(\d{4}\)/g, "").trim())
    .filter(Boolean);
  if (!reqTitles.length || !s || !e) return null;

  const tryEpisodeUrl = async (epUrl, preVerified = false) => {
    const epHtml = await fetchTextSafe(
      epUrl,
      { "User-Agent": UA_EDGE, Referer: `${DN_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
      fetchPublicFn,
      3800
    );
    if (!epHtml) return null;
    if (!preVerified) {
      const tm = epHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const rawPt = tm
        ? decodeHtmlEntitiesBasic(tm[1])
            .replace(/\s+\d+\.\s*Sezon.*$/i, "")
            .replace(/\s*(?:izle|Diziyou|\||-).*$/i, "")
            .trim()
        : "";
      if (rawPt && titlesMatchScore(rawPt, reqTitles, year) < 40) return null;
    }

    const ifrUrls = [];
    for (const im of epHtml.matchAll(/<iframe[^>]+(?:src|data-src)=["']([^"']+)["']/gi)) {
      let u = String(im[1] || "").trim();
      if (!u || u.startsWith("about:")) continue;
      if (u.startsWith("//")) u = `https:${u}`;
      if (u.startsWith("https://") && !ifrUrls.includes(u)) ifrUrls.push(u);
    }

    for (const ifrUrl of ifrUrls.slice(0, 2)) {
      if (isDirectEmbedPageUrl(ifrUrl)) {
        const directOut = await resolveEmbedHtmlToHls(ifrUrl, fetchPublicFn);
        if (directOut?.url) return directOut;
        continue;
      }

      if (/ksdpictures\.site/i.test(ifrUrl)) {
        const embHtml = await fetchTextSafe(
          ifrUrl,
          { "User-Agent": UA_EDGE, Referer: epUrl, "Accept-Language": "tr-TR,tr;q=0.9" },
          fetchPublicFn,
          3800
        );
        if (!embHtml) continue;
        const m3M = embHtml.match(/https?:\/\/[^\s'"<>\\]+\.m3u8[^\s'"<>\\]*/i);
        if (!m3M?.[0]) continue;
        const masterUrl = m3M[0].replace(/\\\//g, "/");
        try {
          if (isBlockedAdHost(new URL(masterUrl).hostname)) continue;
        } catch {
          continue;
        }
        const ksdRef = "https://ksdpictures.site/";
        const m3Txt = await fetchTextSafe(
          masterUrl,
          { "User-Agent": UA_EDGE, Referer: ksdRef, Accept: "*/*" },
          fetchPublicFn,
          3000
        );
        if (!m3Txt || !m3Txt.includes("#EXTM3U")) continue;

        const dnAudio = detectM3u8AudioLangs(m3Txt);
        const dnLabel = dnAudio.hasTr && dnAudio.hasOrig
          ? "📡 DiziyouNet · Türkçe Dublaj + Orijinal (HD HLS)"
          : dnAudio.hasTr
          ? "📡 DiziyouNet · Türkçe Dublaj (HD HLS)"
          : "📡 DiziyouNet · Orijinal / Altyazılı (HD HLS)";

        const subs = [];
        const seenSubs = new Set();
        for (const vm of embHtml.replace(/\\\//g, "/").matchAll(/https?:\/\/[^\s'"<>]+\.vtt[^\s'"<>]*/gi)) {
          const su = vm[0].trim();
          if (!su || seenSubs.has(su) || /forced/i.test(su)) continue;
          seenSubs.add(su);
          const lang = /(?:sub_tur|turkish|[/_-]tr(?:[._-]|$))/i.test(su)
            ? "tr"
            : /(?:sub_eng|english|[/_-]en(?:[._-]|$))/i.test(su)
            ? "en"
            : "";
          if (lang) subs.push({ lang, url: su, referer: ksdRef, source: "diziyou_net" });
        }
        return {
          url: masterUrl,
          referer: ksdRef,
          subs,
          streams: [{ url: masterUrl, referer: ksdRef, label: dnLabel, audioLangs: dnAudio.langs.length ? dnAudio.langs : ["orig"] }],
          tag: "hls_dynet",
        };
      }

      if (/yabancidizim\./i.test(ifrUrl)) continue;
    }
    return null;
  };

  // 1. Direct slug fast path (1 hop)
  const triedUrls = new Set();
  for (const t of reqTitles.slice(0, 2)) {
    const sl = slugifyAscii(t);
    if (!sl || sl.length < 2) continue;
    const epU = `${DN_ORIGIN}/bolum/${sl}-${s}-sezon-${e}-bolum/`;
    if (triedUrls.has(epU)) continue;
    triedUrls.add(epU);
    const hit = await tryEpisodeUrl(epU, false);
    if (hit?.url) return hit;
  }

  // 2. WordPress search fallback -> matched series slug -> episode URL
  const sHtml = await fetchTextSafe(
    `${DN_ORIGIN}/?s=${encodeURIComponent(reqTitles[0])}`,
    { "User-Agent": UA_EDGE, Referer: `${DN_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
    fetchPublicFn,
    3800
  );
  if (!sHtml) return null;

  let bestSlug = "";
  let bestScore = 0;
  const linkRe = /<a[^>]+href=["'](https:\/\/diziyou\.net\/dizi\/([a-z0-9-]+)\/)["'](?:[^>]+title=["']([^"']*)["'])?[^>]*>/gi;
  let lm;
  while ((lm = linkRe.exec(sHtml)) !== null) {
    const sl = lm[2];
    const tAttr = decodeHtmlEntitiesBasic(lm[3] || "").replace(/\s*(?:izle|İzle)\s*$/i, "").trim();
    const sc = Math.max(
      tAttr ? titlesMatchScore(tAttr, reqTitles, year) : -1,
      titlesMatchScore(sl.replace(/-/g, " "), reqTitles, year)
    );
    if (sc > bestScore) {
      bestScore = sc;
      bestSlug = sl;
    }
  }
  if (!bestSlug || bestScore < 45) return null;

  const candEp = `${DN_ORIGIN}/bolum/${bestSlug}-${s}-sezon-${e}-bolum/`;
  if (!triedUrls.has(candEp)) {
    const hit = await tryEpisodeUrl(candEp, true);
    if (hit?.url) return hit;
  }
  const seriesHtml = await fetchTextSafe(
    `${DN_ORIGIN}/dizi/${bestSlug}/`,
    { "User-Agent": UA_EDGE, Referer: `${DN_ORIGIN}/`, "Accept-Language": "tr-TR,tr;q=0.9" },
    fetchPublicFn,
    3800
  );
  if (!seriesHtml) return null;
  const epRe = new RegExp(`href=["'](https:\\/\\/diziyou\\.net\\/bolum\\/[a-z0-9-]+-${s}-sezon-${e}-bolum\\/?)["']`, "i");
  const em = seriesHtml.match(epRe);
  if (!em?.[1] || triedUrls.has(em[1])) return null;
  return await tryEpisodeUrl(em[1], true);
}

export async function extractSezonlukDizi({ title, displayTitle, originalTitle, year = "", s, e }, fetchPublicFn) {
  const SZ = "https://sezonlukdizi.cc";
  const sNum = Math.max(1, Number(s || 1) || 1);
  const eNum = Math.max(1, Number(e || 1) || 1);
  const reqTitles = [originalTitle, title, displayTitle]
    .map((x) => String(x || "").replace(/\(\d{4}\)/g, "").trim())
    .filter(Boolean);
  if (!reqTitles.length) return null;

  const hdrs = { "User-Agent": UA_EDGE, Referer: `${SZ}/`, "Accept-Language": "tr-TR,tr;q=0.9" };
  const tryEpisodePage = async (slug) => {
    if (!slug) return null;
    const epUrl = `${SZ}/${slug}/${sNum}-sezon-${eNum}-bolum.html`;
    const html = await fetchTextSafe(epUrl, hdrs, fetchPublicFn, 3200);
    if (!html || html.length < 3000) return null;
    const bidM =
      html.match(/id=["']dilsec["'][^>]*data-id=["'](\d+)["']/i) ||
      html.match(/data-id=["'](\d+)["'][^>]*id=["']dilsec["']/i);
    const bid = bidM?.[1] || bidM?.[2] || "";
    if (!bid) return null;
    const dilSecBlock = html.match(/<div[^>]*id=["']dilsec["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || "";
    let dubDil = "";
    let subDil = "";
    for (const am of dilSecBlock.matchAll(/<a[^>]*data-dil=["'](\d+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const dVal = am[1];
      const txt = am[2].replace(/<[^>]+>/g, " ").replace(/İ/g, "i").replace(/I/g, "i").toLowerCase();
      if (/dublaj/i.test(txt) && !/altyaz/i.test(txt)) {
        if (!dubDil) dubDil = dVal;
      } else if (/altyaz|orijinal/i.test(txt)) {
        if (!subDil) subDil = dVal;
      }
    }
    const parsedTabs = Boolean(dubDil || subDil);
    const hasDubTab = parsedTabs ? Boolean(dubDil) : true;
    const hasSubTab = parsedTabs ? Boolean(subDil) : true;
    if (!parsedTabs) {
      dubDil = "0";
      subDil = "1";
    }
    return { epUrl, bid, dubDil, subDil, hasDubTab, hasSubTab };
  };

  // 1. Direct slug fast-path (including well-known SezonlukDizi cartoon slug aliases)
  const rawSlugs = [originalTitle, title, displayTitle]
    .map((x) => slugifyAscii(x))
    .filter((sl) => sl && sl.length >= 2);
  const slugCands = [];
  const pushSlug = (sl) => { if (sl && !slugCands.includes(sl)) slugCands.push(sl); };
  for (const sl of rawSlugs) {
    pushSlug(sl);
    if (sl === "adventure-time" || sl === "macera-zamani") {
      pushSlug("adventure-time");
      pushSlug("adventure-time-with-finn-jake");
    }
    if (sl === "gumball" || sl === "gumballin-muhtesem-dunyasi") pushSlug("the-amazing-world-of-gumball");
    if (sl === "surekli-dizi") pushSlug("regular-show");
    if (sl === "sungerbob-karepantolon") pushSlug("spongebob-squarepants");
    if (sl === "esrarengiz-kasaba") pushSlug("gravity-falls");
  }

  let epInfo = null;
  const directTry = await Promise.all(slugCands.slice(0, 3).map(tryEpisodePage));
  epInfo = directTry.find(Boolean) || null;

  // 2. Fallback: POST /ajax/arama.asp JSON search
  if (!epInfo) {
    const qList = [];
    for (const t of reqTitles) {
      if (!qList.includes(t)) qList.push(t);
    }
    const reqJoinedLow = reqTitles.join(" ").toLowerCase();
    const SPINOFF_WORDS = ["lost-tapes", "side-quests", "fionna", "distant-lands", "chronicles", "yearbook", "wonderfully-weird", "omniverse", "ultimate-alien", "alien-force", "go"];
    for (const q of qList.slice(0, 2)) {
      let sJson = null;
      try {
        const sr = await fetch(`${SZ}/ajax/arama.asp`, {
          method: "POST",
          headers: {
            "User-Agent": UA_EDGE,
            Referer: `${SZ}/`,
            Origin: SZ,
            "X-Requested-With": "XMLHttpRequest",
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            Accept: "application/json, */*",
          },
          body: `q=${encodeURIComponent(q)}`,
          redirect: "manual",
          signal: AbortSignal.timeout(3200),
        });
        if (sr.ok) sJson = await sr.json().catch(() => null);
        else sr.body?.cancel?.();
      } catch {}
      const items = Array.isArray(sJson?.results?.diziler?.results) ? sJson.results.diziler.results : [];
      let bestSlug = "";
      let bestScore = 0;
      for (const it of items) {
        const uPath = String(it?.url || "").trim();
        const sm = uPath.match(/^\/diziler\/([a-z0-9-]+)\.html$/i);
        if (!sm?.[1]) continue;
        const sl = sm[1];
        const titleRaw = String(it?.title || "").trim();
        const descRaw = String(it?.description || "").trim();
        let sc = Math.max(
          titlesMatchScore(titleRaw, reqTitles, year),
          descRaw ? titlesMatchScore(descRaw, reqTitles, year) : 0,
          titlesMatchScore(sl.replace(/-/g, " "), reqTitles, year)
        );
        if (sc < 40) continue;
        // Penalize spin-offs unless explicitly requested
        for (const sp of SPINOFF_WORDS) {
          if (sl.includes(sp) && !reqJoinedLow.includes(sp.replace(/-/g, " "))) {
            sc -= 35;
          }
        }
        if (sc > bestScore) {
          bestScore = sc;
          bestSlug = sl;
        }
      }
      if (bestSlug && bestScore >= 40) {
        epInfo = await tryEpisodePage(bestSlug);
        if (epInfo) break;
      }
    }
  }
  if (!epInfo?.bid) return null;

  // 3. Query non-CAPTCHA Filemoon/Byse alternatives for TR Dub and TR Sub using parsed #dilsec tabs (default: 0=Dublaj, 1=Altyazı)
  const fetchAlts = async (dil) => {
    try {
      const r = await fetch(`${SZ}/ajax/dataAlternatif22.asp`, {
        method: "POST",
        headers: {
          "User-Agent": UA_EDGE,
          Referer: epInfo.epUrl,
          Origin: SZ,
          "X-Requested-With": "XMLHttpRequest",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          Accept: "application/json, */*",
        },
        body: `bid=${encodeURIComponent(epInfo.bid)}&dil=${dil}`,
        redirect: "manual",
        signal: AbortSignal.timeout(3000),
      });
      if (!r.ok) {
        r.body?.cancel?.();
        return null;
      }
      const j = await r.json().catch(() => null);
      const list = Array.isArray(j?.data) ? j.data : [];
      return list.find((a) => a?.id && /(?:filemoon|byse|ruby)/i.test(String(a?.baslik || ""))) || null;
    } catch {
      return null;
    }
  };

  const [dubFm, subFm] = await Promise.all([
    epInfo.hasDubTab && epInfo.dubDil ? fetchAlts(epInfo.dubDil) : Promise.resolve(null),
    epInfo.hasSubTab && epInfo.subDil ? fetchAlts(epInfo.subDil) : Promise.resolve(null),
  ]);
  const targets = [];
  if (dubFm?.id && subFm?.id && String(dubFm.id) === String(subFm.id)) {
    targets.push({ id: subFm.id, isDub: Boolean(epInfo.hasDubTab && !epInfo.hasSubTab) });
  } else {
    if (dubFm?.id) targets.push({ id: dubFm.id, isDub: true });
    if (subFm?.id) targets.push({ id: subFm.id, isDub: false });
  }
  if (!targets.length) return null;

  const streams = [];
  const subs = [];
  for (const t of targets) {
    try {
      const er = await fetch(`${SZ}/ajax/dataEmbed22.asp`, {
        method: "POST",
        headers: {
          "User-Agent": UA_EDGE,
          Referer: epInfo.epUrl,
          Origin: SZ,
          "X-Requested-With": "XMLHttpRequest",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          Accept: "text/html, */*",
        },
        body: `id=${encodeURIComponent(t.id)}`,
        redirect: "manual",
        signal: AbortSignal.timeout(3200),
      });
      if (!er.ok) {
        er.body?.cancel?.();
        continue;
      }
      const eHtml = await er.text();
      const ifrM = eHtml.match(/<iframe[^>]+src=["'](https:\/\/[^"']+)["']/i);
      if (!ifrM?.[1] || /reCAPTCHA/i.test(ifrM[1])) continue;
      const embU = new URL(ifrM[1]);
      const fmRes = await extractFilemoonStream(ifrM[1], embU, fetchPublicFn);
      if (!fmRes?.url) continue;
      // Verify HLS playlist resolves cleanly
      const m3Txt = await fetchTextSafe(
        fmRes.url,
        { "User-Agent": UA_EDGE, Referer: fmRes.referer || `${embU.origin}/`, Accept: "*/*" },
        fetchPublicFn,
        2800
      );
      if (!m3Txt || !m3Txt.includes("#EXTM3U")) continue;
      const m3Aud = detectM3u8AudioLangs(m3Txt);
      let audioLangs = t.isDub ? ["tr"] : ["orig"];
      let label = t.isDub ? "📡 SezonlukDizi · Türkçe Dublaj (HD HLS)" : "📡 SezonlukDizi · Türkçe Altyazılı / Orijinal (HD HLS)";
      if (m3Aud.hasTr && m3Aud.hasOrig) {
        audioLangs = m3Aud.langs;
        label = "📡 SezonlukDizi · Türkçe Dublaj + Orijinal (HD HLS)";
      } else if (!m3Aud.hasTr && m3Aud.hasOrig) {
        audioLangs = m3Aud.langs;
        label = "📡 SezonlukDizi · Türkçe Altyazılı / Orijinal (HD HLS)";
      } else if (m3Aud.hasTr) {
        audioLangs = ["tr"];
        label = "📡 SezonlukDizi · Türkçe Dublaj (HD HLS)";
      }
      streams.push({
        url: fmRes.url,
        referer: fmRes.referer || `${embU.origin}/`,
        label,
        audioLangs,
        source: "sezonlukdizi",
        tag: "hls_sezonluk",
      });
      for (const sb of fmRes.subs || []) {
        if (sb?.url && !subs.some((x) => x.url === sb.url)) {
          subs.push({ ...sb, source: "sezonlukdizi" });
        }
      }
    } catch {}
  }
  if (!streams.length) return null;
  const driveDubStreams = streams.filter((x) => /Drive HD\)/.test(String(x.label || "")));
  if (driveDubStreams.length > 1) {
    driveDubStreams.forEach((st, idx) => {
      st.label = String(st.label).replace(/\(Drive HD\)/, `(Drive HD ${idx + 1})`);
    });
  }
  return {
    url: streams[0].url,
    referer: streams[0].referer,
    subs,
    streams,
    tag: "hls_sezonluk",
    source: "sezonlukdizi",
  };
}

export async function extractVixsrc({ tmdbId = "", mtype, s, e }, fetchPublicFn) {
  const tid = String(tmdbId || "").trim();
  if (!/^\d+$/.test(tid)) return null;
  const VIX_ORIGIN = "https://vixsrc.to";
  const apiUrl = mtype === "tv"
    ? `${VIX_ORIGIN}/api/tv/${tid}/${Number(s || 1)}/${Number(e || 1)}`
    : `${VIX_ORIGIN}/api/movie/${tid}`;

  const rawJson = await fetchTextSafe(
    apiUrl,
    { "User-Agent": UA_EDGE, Referer: `${VIX_ORIGIN}/`, Accept: "application/json, */*" },
    fetchPublicFn,
    3500
  );
  if (!rawJson) return null;
  let obj;
  try {
    obj = JSON.parse(rawJson);
  } catch {
    return null;
  }
  const embedPath = String(obj?.src || "").trim();
  if (!embedPath.startsWith("/embed/")) return null;

  const embHtml = await fetchTextSafe(
    `${VIX_ORIGIN}${embedPath}`,
    { "User-Agent": UA_EDGE, Referer: `${VIX_ORIGIN}/`, Accept: "text/html, */*" },
    fetchPublicFn,
    3800
  );
  if (!embHtml) return null;

  const mpIdx = embHtml.indexOf("window.masterPlaylist");
  if (mpIdx < 0) return null;
  const blk = embHtml.slice(mpIdx, mpIdx + 950);
  const urlM = blk.match(/url\s*:\s*['"](https:\/\/vixsrc\.to\/playlist\/[^'"]+)['"]/i);
  const tokM = blk.match(/['"]token['"]\s*:\s*['"]([^'"]+)['"]/i);
  const expM = blk.match(/['"]expires['"]\s*:\s*['"]([^'"]+)['"]/i);
  const asnM = blk.match(/['"]asn['"]\s*:\s*['"]([^'"]*)['"]/i);
  if (!urlM?.[1] || !tokM?.[1] || !expM?.[1]) return null;

  const canPlayFhd = /window\.canPlayFHD\s*=\s*true\b/i.test(blk);
  const basePl = urlM[1];
  const sep = basePl.includes("?") ? "&" : "?";
  const asnPart = asnM?.[1] ? `&asn=${encodeURIComponent(asnM[1])}` : "";
  const baseQuery = `${basePl}${sep}token=${encodeURIComponent(tokM[1])}&expires=${encodeURIComponent(expM[1])}&lang=en${asnPart}`;
  let fullPl = canPlayFhd ? `${baseQuery}&h=1` : baseQuery;

  let m3Txt = await fetchTextSafe(
    fullPl,
    { "User-Agent": UA_EDGE, Referer: `${VIX_ORIGIN}/`, Accept: "*/*" },
    fetchPublicFn,
    3200
  );
  if ((!m3Txt || !m3Txt.includes("#EXTM3U")) && canPlayFhd) {
    fullPl = baseQuery;
    m3Txt = await fetchTextSafe(
      fullPl,
      { "User-Agent": UA_EDGE, Referer: `${VIX_ORIGIN}/`, Accept: "*/*" },
      fetchPublicFn,
      3200
    );
  }
  if (!m3Txt || !m3Txt.includes("#EXTM3U")) return null;

  const vixAudio = detectM3u8AudioLangs(m3Txt);
  const vixLangs = vixAudio.langs.length ? vixAudio.langs : ["orig"];
  return {
    url: fullPl,
    referer: `${VIX_ORIGIN}/`,
    subs: [],
    streams: [{ url: fullPl, referer: `${VIX_ORIGIN}/`, label: "📡 VixSrc · Orijinal Ses (Global HD HLS)", audioLangs: vixLangs, source: "vixsrc", tag: "hls_vixsrc" }],
    tag: "hls_vixsrc",
    source: "vixsrc",
  };
}

export async function extractVidzee({ tmdbId = "", mtype, s, e }, fetchPublicFn) {
  const tid = String(tmdbId || "").trim();
  if (!/^\d+$/.test(tid)) return null;
  const isTv = mtype === "tv";
  const path = isTv ? `tv/${tid}/${Number(s || 1)}/${Number(e || 1)}` : `movie/${tid}`;
  const VZ_PLAYER = "https://player.vidzee.wtf";
  const vzHeaders = {
    "User-Agent": UA_EDGE,
    Origin: VZ_PLAYER,
    Referer: `${VZ_PLAYER}/`,
    Accept: "application/json, */*",
  };

  const [streamRaw, subsRaw] = await Promise.all([
    fetchTextSafe(`https://core.vidzee.wtf/streams/${path}?s=peak`, vzHeaders, fetchPublicFn, 3800),
    fetchTextSafe(`https://core.vidzee.wtf/subs/${path}`, vzHeaders, fetchPublicFn, 3200),
  ]);
  if (!streamRaw) return null;

  let streamObj = null;
  try {
    streamObj = JSON.parse(streamRaw);
  } catch {
    return null;
  }
  const streamUrl = String(streamObj?.url || "").trim();
  if (!streamUrl.startsWith("https://")) return null;
  try {
    const uObj = new URL(streamUrl);
    if (isBlockedAdHost(uObj.hostname)) return null;
  } catch {
    return null;
  }

  const m3Txt = await fetchTextSafe(
    streamUrl,
    { "User-Agent": UA_EDGE, Origin: VZ_PLAYER, Referer: `${VZ_PLAYER}/`, Accept: "*/*" },
    fetchPublicFn,
    3500
  );
  if (!m3Txt || !m3Txt.includes("#EXTM3U")) return null;

  // Guard against dead Vidzee streams (e.g. planetaryodyssey.xyz serving 72-byte RIFF/WEBP placeholder images instead of TS)
  let deadVidzeeStream = false;
  if (/planetaryodyssey\.xyz/i.test(streamUrl)) {
    try {
      const firstLine = m3Txt.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
      if (firstLine) {
        const subM3Url = new URL(firstLine, streamUrl).toString();
        const subM3 = subM3Url.includes(".m3u8") || subM3Url.includes("/seg/")
          ? await fetchTextSafe(subM3Url, { "User-Agent": UA_EDGE, Origin: VZ_PLAYER, Referer: `${VZ_PLAYER}/`, Accept: "*/*" }, fetchPublicFn, 2500)
          : m3Txt;
        const segLine = (subM3 && subM3.includes("#EXTM3U") ? subM3 : m3Txt).split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
        if (segLine) {
          const segUrl = new URL(segLine, subM3Url).toString();
          const { resp: segR } = await fetchPublicFn(
            segUrl,
            { "User-Agent": UA_EDGE, Origin: VZ_PLAYER, Referer: `${VZ_PLAYER}/`, Range: "bytes=0-255" },
            0,
            2500
          );
          if (segR) {
            const segCt = String(segR.headers.get("content-type") || "").toLowerCase();
            const segLen = Number(segR.headers.get("content-length") || 0);
            const buf = new Uint8Array(await segR.arrayBuffer().catch(() => new ArrayBuffer(0)));
            const isWebp = buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50;
            if (isWebp || (segCt.startsWith("image/") && buf.length < 512) || (segLen > 0 && segLen < 512)) {
              deadVidzeeStream = true;
            }
          }
        }
      }
    } catch {}
  }

  const subs = [];
  if (subsRaw) {
    try {
      const parsed = JSON.parse(subsRaw);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.subtitles) ? parsed.subtitles : []);
      let trCount = 0;
      let enCount = 0;
      const seenSub = new Set();
      for (const item of list) {
        const su = String(item?.file || item?.url || "").trim();
        if (!su.startsWith("https://") || seenSub.has(su)) continue;
        const rawLbl = String(item?.label || item?.lang || "").trim();
        const lang = inferExtractorSubLang(item?.lang || "", rawLbl, su);
        if (lang === "tr") {
          if (trCount >= 3) continue;
          trCount += 1;
        } else if (lang === "en") {
          if (enCount >= 2) continue;
          enCount += 1;
        } else {
          continue;
        }
        seenSub.add(su);
        subs.push({
          url: su,
          lang,
          label: lang === "tr" ? "🇹🇷 Türkçe" : "🇬🇧 İngilizce",
          referer: `${VZ_PLAYER}/`,
          source: "vidzee",
        });
      }
    } catch {}
  }

  if (deadVidzeeStream) {
    if (!subs.length) return null;
    return {
      url: "",
      referer: `${VZ_PLAYER}/`,
      subs,
      streams: [],
      tag: "hls_vidzee",
      source: "vidzee",
    };
  }

  const vzAudio = detectM3u8AudioLangs(m3Txt);
  const vzLangs = vzAudio.langs.length ? vzAudio.langs : ["orig"];
  const vzCamHint = `${streamUrl} ${streamObj?.title || ""} ${streamObj?.quality || ""} ${streamObj?.source || ""} ${m3Txt.slice(0, 600)}`;
  const isCamStream = /(?:camrip|hdcam|telesync|cinemacity|\bcam\b|\bts\b)/i.test(vzCamHint);
  const vzLabel = isCamStream
    ? "📡 Vidzee · Sinema Çekimi (CAM)"
    : "📡 Vidzee · Orijinal Ses (Global HD HLS)";
  return {
    url: streamUrl,
    referer: `${VZ_PLAYER}/`,
    subs,
    streams: [{
      url: streamUrl,
      referer: `${VZ_PLAYER}/`,
      label: vzLabel,
      audioLangs: vzLangs,
      source: "vidzee",
      tag: "hls_vidzee",
    }],
    tag: "hls_vidzee",
    source: "vidzee",
  };
}

export async function extractDizipalRest({ title, displayTitle, originalTitle, origLang = "", year = "", mtype, s, e }, fetchPublicFn) {
  const DP_ORIGIN = "https://dizipal1.rest";
  const reqTitles = [];
  for (const rawT of [displayTitle, title, originalTitle]) {
    const clean = String(rawT || "").replace(/\(\d{4}\)/g, "").trim();
    if (clean && !reqTitles.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      reqTitles.push(clean);
    }
  }
  if (!reqTitles.length) return null;

  const qList = [];
  const pushQ = (q) => {
    const sClean = String(q || "").trim();
    if (sClean.length >= 2 && !qList.some((x) => x.toLowerCase() === sClean.toLowerCase())) {
      qList.push(sClean);
    }
  };
  for (const t of reqTitles) pushQ(t);
  for (const t of reqTitles) {
    if (t.includes(":")) pushQ(t.split(":")[0].trim());
    if (/['’]/.test(t)) {
      const preApos = t.split(/['’]/)[0].trim();
      if (preApos.length >= 4) pushQ(preApos);
    }
  }

  const reqYrNum = Number(String(year || "").match(/(19|20)\d{2}/)?.[0] || 0);
  const wantTv = mtype === "tv";
  let bestItem = null;
  let bestScore = -1;

  for (const q of qList.slice(0, 4)) {
    const rawJson = await fetchTextSafe(
      `${DP_ORIGIN}/search?q=${encodeURIComponent(q)}`,
      {
        "User-Agent": UA_EDGE,
        Referer: `${DP_ORIGIN}/`,
        "X-Requested-With": "XMLHttpRequest",
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "tr-TR,tr;q=0.9",
      },
      fetchPublicFn,
      3200
    );
    if (!rawJson) continue;
    let items = [];
    try {
      const parsed = JSON.parse(rawJson);
      items = Array.isArray(parsed?.results) ? parsed.results : [];
    } catch {
      continue;
    }
    for (const it of items) {
      const itType = String(it?.type || "").trim().toLowerCase();
      const itSlug = String(it?.slug || "").trim();
      const itTitle = String(it?.title || "").trim();
      if (!itSlug || !itTitle) continue;
      if (wantTv ? (itType !== "dizi" && itType !== "anime") : itType !== "film") continue;
      const itYear = Number(it?.year || 0);
      if (reqYrNum && itYear && Math.abs(itYear - reqYrNum) > 2) continue;
      const candWithYear = itYear ? `${itTitle} (${itYear})` : itTitle;
      const slugClean = itSlug.replace(/-\d+$/, "").replace(/-/g, " ").trim();
      const slugWithYear = itYear ? `${slugClean} (${itYear})` : slugClean;
      const sc1 = titlesMatchScore(candWithYear, reqTitles, year);
      const sc2 = slugClean ? titlesMatchScore(slugWithYear, reqTitles, year) : -1;
      const baseSc = Math.max(sc1, sc2);
      if (baseSc < 45) continue;
      const yrBonus = reqYrNum && itYear && Math.abs(itYear - reqYrNum) <= 1 ? 25 : 0;
      const sc = baseSc + yrBonus;
      if (sc > bestScore) {
        bestScore = sc;
        bestItem = it;
      }
    }
    if (bestScore >= 110) break;
  }
  if (!bestItem || bestScore < 45) return null;

  let baseItemUrl = String(bestItem.url || "").trim();
  if (!baseItemUrl.startsWith(`${DP_ORIGIN}/`)) {
    const kindPath = wantTv ? "dizi" : "film";
    baseItemUrl = `${DP_ORIGIN}/${kindPath}/${bestItem.slug}`;
  }
  const pageUrl = wantTv
    ? `${baseItemUrl.replace(/\/+$/, "")}/${Number(s || 1)}-sezon/${Number(e || 1)}-bolum`
    : baseItemUrl.replace(/\/+$/, "");

  const docHeaders = {
    "User-Agent": UA_EDGE,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
  };
  const pageHtml = await fetchTextSafe(pageUrl, docHeaders, fetchPublicFn, 3600);
  if (!pageHtml) return null;

  const mntUrl = pageHtml.match(/https:\/\/vod\.mntplayer\.com(?::\d+)?\/[^\s"'<>]+/i)?.[0] || "";
  if (!mntUrl) return null;
  let mntOrigin = "https://vod.mntplayer.com:8443";
  try {
    mntOrigin = new URL(mntUrl).origin;
  } catch {
    return null;
  }

  const mntHtml = await fetchTextSafe(
    mntUrl,
    {
      "User-Agent": UA_EDGE,
      Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      "Accept-Language": "tr-TR,tr;q=0.9",
      Referer: pageUrl,
      "Sec-Fetch-Dest": "iframe",
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Site": "cross-site",
    },
    fetchPublicFn,
    3600
  );
  if (!mntHtml) return null;

  const rawSrc = mntHtml.match(/data-src=["']([^"']+\.m3u8[^"']*)["']/i)?.[1] || "";
  if (!rawSrc) return null;
  let m3u8Url = "";
  try {
    m3u8Url = rawSrc.startsWith("http") ? rawSrc : new URL(rawSrc, mntOrigin).toString();
    if (isBlockedAdHost(new URL(m3u8Url).hostname)) return null;
  } catch {
    return null;
  }

  const mntMediaHeaders = {
    "User-Agent": UA_EDGE,
    Referer: `${mntOrigin}/`,
    Origin: mntOrigin,
    Accept: "*/*",
  };
  const m3Txt = await fetchTextSafe(m3u8Url, mntMediaHeaders, fetchPublicFn, 3400);
  if (!m3Txt || !m3Txt.includes("#EXTM3U")) return null;

  const normOrig = String(origLang || "").trim().toLowerCase().split(/[-_]/)[0];
  const AUTHENTIC_ORIG_LANGS = new Set(["ko", "ja", "es", "fr", "it", "zh", "pt", "hi", "th", "ar", "sv", "da", "no", "fi", "pl", "nl", "ru"]);
  const mntAudio = detectM3u8AudioLangs(m3Txt);
  const hasEn = mntAudio.langs.includes("en");
  const hasAllowedOrig = mntAudio.langs.some((l) => l && ((normOrig && l === normOrig) || AUTHENTIC_ORIG_LANGS.has(l)));
  // Never serve German-only or unrelated foreign-dub-only encodes (e.g. Montana films tagged LANGUAGE="de" with no TR/EN/original)
  if (!mntAudio.hasTr && !hasEn && !hasAllowedOrig && mntAudio.langs.some((l) => l && l !== "orig")) {
    return null;
  }
  const audioLangs = mntAudio.hasTr && mntAudio.hasOrig
    ? mntAudio.langs
    : mntAudio.hasTr
    ? ["tr"]
    : hasEn
    ? ["en"]
    : (mntAudio.langs.length ? mntAudio.langs : ["orig"]);

  const label = mntAudio.hasTr && mntAudio.hasOrig
    ? "📡 Dizipal · Türkçe Dublaj + Orijinal (Dual 1080p HLS)"
    : mntAudio.hasTr
    ? "📡 Dizipal · Türkçe Dublaj (1080p HLS)"
    : "📡 Dizipal · Orijinal Ses (1080p HLS)";

  // Resolve embedded Montana TR/EN HLS subtitle tracks (.m3u8 -> .vtt) so Watchlivo's subtitle UI gets 100% synced cues
  const subM3u8Cands = [];
  for (const rawLine of m3Txt.split(/\r?\n/)) {
    const ln = rawLine.trim();
    if (!ln.startsWith("#EXT-X-MEDIA") || !/TYPE=SUBTITLES/i.test(ln) || /FORCED=YES/i.test(ln)) continue;
    const uriM = ln.match(/URI=["']([^"']+)["']/i);
    if (!uriM?.[1]) continue;
    const langM = ln.match(/LANGUAGE=["']([^"']+)["']/i);
    const nameM = ln.match(/NAME=["']([^"']+)["']/i);
    const lang = inferExtractorSubLang(langM?.[1] || "", nameM?.[1] || "", uriM[1]);
    if (lang !== "tr" && lang !== "en") continue;
    if (subM3u8Cands.some((c) => c.lang === lang)) continue;
    try {
      subM3u8Cands.push({ lang, subPlUrl: new URL(uriM[1], m3u8Url).toString() });
    } catch {}
    if (subM3u8Cands.length >= 2) break;
  }
  const subs = [];
  if (subM3u8Cands.length) {
    const resolvedSubs = await Promise.all(
      subM3u8Cands.map(async (c) => {
        if (/\.vtt(\?|$)/i.test(c.subPlUrl)) return { lang: c.lang, url: c.subPlUrl };
        const plTxt = await fetchTextSafe(c.subPlUrl, mntMediaHeaders, fetchPublicFn, 2200);
        if (!plTxt || !plTxt.includes("#EXTM3U")) return null;
        const vttRel = plTxt.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith("#")) || "";
        if (!vttRel) return null;
        try {
          return { lang: c.lang, url: new URL(vttRel.trim(), c.subPlUrl).toString() };
        } catch {
          return null;
        }
      })
    );
    for (const sItem of resolvedSubs) {
      if (!sItem?.url || subs.some((x) => x.url === sItem.url)) continue;
      subs.push({
        url: sItem.url,
        lang: sItem.lang,
        label: sItem.lang === "tr" ? "🇹🇷 Türkçe" : "🇬🇧 İngilizce",
        referer: `${mntOrigin}/`,
        source: "dizipal_rest",
      });
    }
  }

  return {
    url: m3u8Url,
    referer: `${mntOrigin}/`,
    subs,
    streams: [{
      url: m3u8Url,
      referer: `${mntOrigin}/`,
      label,
      audioLangs,
      source: "dizipal_rest",
      tag: "hls_dizipal_rest",
    }],
    tag: "hls_dizipal_rest",
    source: "dizipal_rest",
  };
}

export async function extractCizgiMax({ title, displayTitle, originalTitle, year = "", mtype, s, e }, fetchPublicFn) {
  const CM_ORIGIN = "https://cizgimax.online";
  const reqTitles = [];
  for (const rawT of [displayTitle, title, originalTitle]) {
    const clean = String(rawT || "").replace(/\(\d{4}\)/g, "").trim();
    if (clean && !reqTitles.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      reqTitles.push(clean);
    }
  }
  if (!reqTitles.length) return null;

  const qList = [];
  const pushQ = (q) => {
    const clean = String(q || "").trim();
    if (clean.length >= 2 && !qList.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      qList.push(clean);
    }
  };
  for (const t of reqTitles) pushQ(t);
  for (const t of reqTitles) {
    if (t.includes(":")) pushQ(t.split(":")[0].trim());
    if (/['’]/.test(t)) {
      const pre = t.split(/['’]/)[0].trim();
      if (pre.length >= 4) pushQ(pre);
    }
  }

  const docHdrs = {
    "User-Agent": UA_EDGE,
    Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
    "Accept-Language": "tr-TR,tr;q=0.9",
    Referer: `${CM_ORIGIN}/`,
  };
  const wantTv = mtype === "tv";
  let epUrl = "";
  let epHtml = "";

  // 1. Direct-slug fast-path for TV episodes (skips /ara/?q= round-trip -> ~0.7s total resolution!)
  if (wantTv) {
    const rawSlugs = [];
    const pushSlug = (sl) => {
      const sClean = String(sl || "").trim();
      if (sClean.length >= 2 && !rawSlugs.includes(sClean)) rawSlugs.push(sClean);
    };
    for (const t of reqTitles) {
      const sl = slugifyAscii(t);
      pushSlug(sl);
      const CM_ALIASES = {
        "gumballin-muhtesem-dunyasi": "gumball",
        "the-amazing-world-of-gumball": "gumball",
        "regular-show": "surekli-dizi",
        "gravity-falls": "esrarengiz-kasaba",
        "genc-titanlar": "teen-titans",
        "genc-titanlar-is-basinda": "teen-titans-go",
        "sungerbob-karepantolon": "sunger-bob-kare-pantolon",
        "spongebob-squarepants": "sunger-bob-kare-pantolon",
        "macera-zamani": "adventure-time",
        "rick-ve-morty": "rick-and-morty",
        "avatar-son-havabukucu": "avatar-the-last-airbender",
        "korra-efsanesi": "the-legend-of-korra",
        "samuray-jack": "samurai-jack",
        "kafadar-ayilar": "we-bare-bears",
        "bahce-duvarinin-otesinde": "over-the-garden-wall",
        "cesur-korkak-kopek": "courage-the-cowardly-dog",
        "dexterin-laboratuvari": "dexters-laboratory",
        "powerpuff-girls": "the-powerpuff-girls",
        "fosterin-hayali-dostlar-mekani": "fosters-home-for-imaginary-friends",
        "fineas-ve-forb": "phineas-and-ferb",
        "ed-edd-ve-eddy": "ed-edd-n-eddy",
        "kamp-lazlo": "camp-lazlo",
        "kod-adi-afacanlar": "codename-kids-next-door",
        "simpsonlar": "the-simpsons",
        "aile-babasi": "family-guy",
        "yildiz-savaslari-klon-savaslari": "star-wars-the-clone-wars",
        "ejderha-prens": "the-dragon-prince",
        "baykus-evi": "the-owl-house",
        "amfibya": "amphibia",
        "ben-10-alien-force": "ben-10-alien-force",
        "ben-10-ultimate-alien": "ben-10-ultimate-alien",
        "ben-10-omniverse": "ben-10-omniverse",
        "steven-evreni": "steven-universe",
        "trollhunters": "trollhunters-tales-of-arcadia",
        "bojack-horseman": "bojack-horseman",
      };
      if (CM_ALIASES[sl]) pushSlug(CM_ALIASES[sl]);
    }
    const directHits = await Promise.all(
      rawSlugs.slice(0, 3).map(async (sl) => {
        const u = `${CM_ORIGIN}/${sl}-${Number(s || 1)}-sezon-${Number(e || 1)}-bolum-izle/`;
        const h = await fetchTextSafe(u, docHdrs, fetchPublicFn, 5000);
        return h && h.includes("var servers") ? { u, h } : null;
      })
    );
    const hit = directHits.find(Boolean);
    if (hit) {
      epUrl = hit.u;
      epHtml = hit.h;
    }
  }

  // 2. Fallback: /ara/?q= search
  if (!epHtml) {
    let bestHref = "";
    let bestScore = -1;
    for (const q of qList.slice(0, 3)) {
      const sHtml = await fetchTextSafe(`${CM_ORIGIN}/ara/?q=${encodeURIComponent(q)}`, docHdrs, fetchPublicFn, 3200);
      if (!sHtml) continue;
      for (const m of sHtml.matchAll(/<a\b[^>]*class=["'][^"']*film-name[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
        const hrefRaw = m[0].match(/href=["']([^"']+)["']/i)?.[1] || "";
        if (!hrefRaw) continue;
        const isFilmHref = /\/film\//i.test(hrefRaw);
        if (wantTv ? isFilmHref : !isFilmHref) continue;
        const cardTitle = decodeHtmlEntitiesBasic(m[1]);
        const slugClean = hrefRaw
          .replace(/^https?:\/\/[^/]+/i, "")
          .replace(/^\/(?:diziler|film)\//i, "")
          .replace(/-izle\/?$/i, "")
          .replace(/-/g, " ")
          .trim();
        const sc1 = titlesMatchScore(cardTitle, reqTitles, year);
        const sc2 = slugClean ? titlesMatchScore(slugClean, reqTitles, year) : -1;
        const sc = Math.max(sc1, sc2);
        if (sc >= 45 && sc > bestScore) {
          bestScore = sc;
          bestHref = hrefRaw.startsWith("http") ? hrefRaw : `${CM_ORIGIN}${hrefRaw.startsWith("/") ? "" : "/"}${hrefRaw}`;
        }
      }
      if (bestScore >= 95) break;
    }
    if (!bestHref || bestScore < 45) return null;

    epUrl = bestHref;
    if (wantTv) {
      const slugM = bestHref.match(/\/diziler\/([a-z0-9-]+?)(?:-izle)?\/?$/i);
      if (slugM?.[1]) {
        const directEp = `${CM_ORIGIN}/${slugM[1]}-${Number(s || 1)}-sezon-${Number(e || 1)}-bolum-izle/`;
        const tryHtml = await fetchTextSafe(directEp, docHdrs, fetchPublicFn, 3200);
        if (tryHtml && tryHtml.includes("var servers")) {
          epUrl = directEp;
          epHtml = tryHtml;
        }
      }
      if (!epHtml) {
        const seriesHtml = await fetchTextSafe(bestHref, docHdrs, fetchPublicFn, 3200);
        if (!seriesHtml) return null;
        const targetS = Number(s || 1);
        const targetE = Number(e || 1);
        const paneRe = /<div[^>]+class=["'][^"']*ep-grid-numbers[^"']*["'][^>]*data-season-pane=["']([^"']+)["'][^>]*>([\s\S]*?)<\/div>/gi;
        let foundEp = "";
        for (const pm of seriesHtml.matchAll(paneRe)) {
          const sNum = Number(String(pm[1] || "").match(/\d+/)?.[0] || 1);
          if (sNum !== targetS) continue;
          for (const am of pm[2].matchAll(/<a\b[^>]*class=["'][^"']*ep-num-btn[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
            const eNum = Number(decodeHtmlEntitiesBasic(am[1]).match(/\d+/)?.[0] || 0);
            if (eNum !== targetE) continue;
            const eh = am[0].match(/href=["']([^"']+)["']/i)?.[1] || "";
            if (eh) {
              foundEp = eh.startsWith("http") ? eh : `${CM_ORIGIN}${eh.startsWith("/") ? "" : "/"}${eh}`;
              break;
            }
          }
          if (foundEp) break;
        }
        if (!foundEp) return null;
        epUrl = foundEp;
        epHtml = await fetchTextSafe(epUrl, docHdrs, fetchPublicFn, 3200);
      }
    } else {
      epHtml = await fetchTextSafe(bestHref, docHdrs, fetchPublicFn, 3200);
    }
  }
  if (!epHtml || !epHtml.includes("var servers")) return null;

  const parseB64Json = (raw) => {
    try {
      let str = String(raw || "").replace(/\\\//g, "/").replace(/\\/g, "").trim();
      while (str.length % 4 !== 0) str += "=";
      const bin = atob(str);
      return JSON.parse(new TextDecoder("utf-8", { fatal: false }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    } catch {
      return null;
    }
  };

  const rawSrvs = [];
  const m2 = epHtml.match(/var\s+serversByLang\s*=\s*JSON\.parse\(atob\((["'])(.*?)\1\)\)/);
  if (m2?.[2]) {
    const mp = parseB64Json(m2[2]);
    if (mp && typeof mp === "object") {
      for (const [k, v] of Object.entries(mp)) {
        if (Array.isArray(v)) {
          for (const it of v) rawSrvs.push({ ...it, lang: k });
        }
      }
    }
  }
  const m1 = epHtml.match(/var\s+servers\s*=\s*JSON\.parse\(atob\((["'])(.*?)\1\)\)/);
  if (m1?.[2]) {
    const arr = parseB64Json(m1[2]);
    if (Array.isArray(arr)) rawSrvs.push(...arr);
  }
  if (!rawSrvs.length) return null;

  const seenKey = new Set();
  const dedupSrvs = [];
  for (const srv of rawSrvs) {
    const k = String(srv?.src || srv?.fallbackSrc || srv?.metaUrl || srv?.resolveUrl || srv?.streamUrl || "").trim();
    if (!k || seenKey.has(k)) continue;
    seenKey.add(k);
    dedupSrvs.push(srv);
  }

  const isSubSrv = (srv) => {
    const l = String(srv?.lang || "").toLowerCase();
    const lbl = String(srv?.label || "").toLowerCase();
    return /^(?:sub|altyaz|orig|en)/i.test(l) || /altyaz/i.test(lbl);
  };
  const isDubSrv = (srv) => {
    if (isSubSrv(srv)) return false;
    const l = String(srv?.lang || "").toLowerCase();
    const lbl = String(srv?.label || "").toLowerCase();
    return /^(?:dub|dublaj|tr)/i.test(l) || (/dublaj/i.test(lbl) && !/altyaz/i.test(lbl));
  };
  const srvPriority = (srv) => {
    const lbl = String(srv?.label || "").toLowerCase();
    let p = isDubSrv(srv) ? 0 : 10;
    if (srv?.type === "media" && srv?.streamUrl) p += 0;
    else if (/dzen|byse|filemoon/i.test(lbl) || srv?.fallbackSrc) p += 0.2;
    else if (/drive/i.test(lbl)) p += 1;
    else if (/vidmoly/i.test(lbl)) p += 2;
    else if (/sibnet/i.test(lbl)) p += 3;
    else p += 5;
    return p;
  };
  dedupSrvs.sort((a, b) => srvPriority(a) - srvPriority(b));

  const dubPool = dedupSrvs.filter(isDubSrv).slice(0, 4);
  const subPool = dedupSrvs.filter(isSubSrv).slice(0, 2);
  const picked = [...dubPool, ...subPool];
  if (!picked.length) return null;

  const resolveOynatLocation = async (rawPath) => {
    const fullU = rawPath.startsWith("http") ? rawPath : `${CM_ORIGIN}${rawPath.startsWith("/") ? "" : "/"}${rawPath}`;
    if (!fullU.includes("/oynat/")) return fullU;
    try {
      const r = await fetch(fullU, {
        headers: { "User-Agent": UA_EDGE, Referer: epUrl, "Accept-Language": "tr-TR,tr;q=0.9" },
        redirect: "manual",
        signal: AbortSignal.timeout(4500),
      });
      const loc = r.headers.get("location") || "";
      r.body?.cancel?.();
      if (!loc) return "";
      return loc.startsWith("http") ? loc : `${CM_ORIGIN}${loc.startsWith("/") ? "" : "/"}${loc}`;
    } catch {
      return "";
    }
  };

  const resolveOneSrv = async (srv) => {
    const dub = isDubSrv(srv);
    if (srv?.type === "media" && srv?.streamUrl) {
      const mediaPath = String(srv.streamUrl || "").trim();
      if (mediaPath) {
        const mediaUrl = mediaPath.startsWith("http")
          ? mediaPath
          : `${CM_ORIGIN}${mediaPath.startsWith("/") ? "" : "/"}${mediaPath}`;
        const m3Txt = await fetchTextSafe(
          mediaUrl,
          { "User-Agent": UA_EDGE, Referer: epUrl, Accept: "*/*" },
          fetchPublicFn,
          3500
        );
        if (m3Txt && m3Txt.includes("#EXTM3U")) {
          const cmAud = detectM3u8AudioLangs(m3Txt);
          const audioLangs = cmAud.hasTr && cmAud.hasOrig
            ? cmAud.langs
            : cmAud.hasTr
            ? ["tr"]
            : !cmAud.hasTr && cmAud.hasOrig
            ? cmAud.langs
            : dub
            ? ["tr"]
            : ["orig"];
          return {
            stream: {
              url: mediaUrl,
              referer: epUrl,
              label: dub ? "📡 ÇizgiMax · Türkçe Dublaj (HD HLS)" : "📡 ÇizgiMax · Orijinal / Altyazılı (HD HLS)",
              audioLangs,
              source: "cizgimax",
              tag: "hls_cizgimax",
            },
            subs: [],
          };
        }
      }
    }
    const candPaths = [srv?.src, srv?.fallbackSrc].map((x) => String(x || "").trim()).filter((x, i, a) => x && a.indexOf(x) === i);
    if (!candPaths.length) return null;
    const resolveTargetPath = async (targetPath) => {
      const loc = await resolveOynatLocation(targetPath);
      if (!loc || !loc.startsWith("https://")) return null;
      let lu;
      try {
        lu = new URL(loc);
      } catch {
        return null;
      }

      // 1. Byse / FileMoon (e.g. bysejikuar.com -> embed_frame_url -> sprintcdn 1080p HLS)
      if (/(?:filemoon|byse[a-z0-9-]*)\.[a-z0-9-]+/i.test(lu.hostname)) {
        const fm = await extractFilemoonStream(loc, lu, fetchPublicFn);
        if (!fm?.url) return null;
        const fmRef = fm.referer || `${lu.origin}/`;
        const m3Txt = await fetchTextSafe(fm.url, { "User-Agent": UA_EDGE, Referer: fmRef, Accept: "*/*" }, fetchPublicFn, 2500);
        const cmAud = detectM3u8AudioLangs(m3Txt);
        let audioLangs = dub ? ["tr"] : ["orig"];
        let label = dub ? "📡 ÇizgiMax · Türkçe Dublaj (1080p HLS)" : "📡 ÇizgiMax · Orijinal / Altyazılı (1080p HLS)";
        if (cmAud.hasTr && cmAud.hasOrig) {
          audioLangs = cmAud.langs;
          label = "📡 ÇizgiMax · Türkçe Dublaj + Orijinal (1080p HLS)";
        } else if (!cmAud.hasTr && cmAud.hasOrig) {
          audioLangs = cmAud.langs;
          label = "📡 ÇizgiMax · Orijinal / Altyazılı (1080p HLS)";
        } else if (cmAud.hasTr) {
          audioLangs = ["tr"];
          label = "📡 ÇizgiMax · Türkçe Dublaj (1080p HLS)";
        }
        return {
          stream: {
            url: fm.url,
            referer: fmRef,
            label,
            audioLangs,
            source: "cizgimax",
            tag: "hls_cizgimax",
          },
          subs: (fm.subs || []).map((sb) => ({ ...sb, source: "cizgimax" })),
        };
      }
      if (isBlockedAdHost(lu.hostname)) return null;

    // 2. Dzen.ru -> okcdn.ru direct multi-ABR HLS (Ben 10, Sürekli Dizi, Teen Titans, etc.)
    if (/(?:^|\.)dzen\.ru$/i.test(lu.hostname)) {
      const dh = await fetchTextSafe(
        loc,
        { "User-Agent": UA_EDGE, "X-Requested-With": "XMLHttpRequest", Referer: "https://dzen.ru/", Accept: "text/html,*/*;q=0.8" },
        fetchPublicFn,
        3400
      );
      const sm = dh.match(/"streams"\s*:\s*(\[[\s\S]*?\])/);
      if (!sm?.[1]) return null;
      let dStreams = [];
      try {
        dStreams = JSON.parse(sm[1]);
      } catch {
        return null;
      }
      const hlsItem = dStreams.find((x) => x?.type === "hls" && typeof x?.url === "string" && x.url.startsWith("https://"));
      if (!hlsItem?.url) return null;
      return {
        stream: {
          url: hlsItem.url,
          referer: "",
          label: dub ? "📡 ÇizgiMax · Türkçe Dublaj (HD HLS)" : "📡 ÇizgiMax · Orijinal / Altyazılı (HD HLS)",
          audioLangs: dub ? ["tr"] : ["orig"],
          source: "cizgimax",
          tag: "hls_cizgimax",
        },
        subs: [],
      };
    }

    // 3. Google Drive direct stream (Adventure Time S1-S10 & cartoon archives on ÇizgiMax -> HTTP 206 MPEG-TS or MP4!)
    if (/(?:^|\.)drive\.google\.com$/i.test(lu.hostname)) {
      const gdm = loc.match(/\/file\/d\/([A-Za-z0-9_-]{15,})/);
      const fid = gdm?.[1] || lu.searchParams.get("id") || "";
      if (!fid) return null;
      const dlUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fid)}&export=download&confirm=t`;
      try {
        const probeR = await fetch(dlUrl, {
          headers: { "User-Agent": UA_EDGE, Range: "bytes=0-8191" },
          redirect: "follow",
          signal: AbortSignal.timeout(4000),
        });
        if (!probeR.ok) {
          probeR.body?.cancel?.();
          return null;
        }
        const cr = probeR.headers.get("content-range") || "";
        const ct = (probeR.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("text/html")) {
          probeR.body?.cancel?.();
          return null;
        }
        const buf = new Uint8Array(await probeR.arrayBuffer());
        if (buf.length < 512) return null;
        if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
          return {
            stream: {
              url: dlUrl,
              referer: "",
              streamType: "mp4",
              label: dub ? "📡 ÇizgiMax · Türkçe Dublaj (Drive HD MP4)" : "📡 ÇizgiMax · Orijinal (Drive HD MP4)",
              audioLangs: dub ? ["tr"] : ["orig"],
              source: "cizgimax",
              tag: "hls_cizgimax",
            },
            subs: [],
          };
        }
        if (buf[0] === 0x47 && buf[188] === 0x47 && buf[376] === 0x47) {
          const totalM = cr.match(/\/(\d+)$/);
          const totalBytes = totalM ? Number(totalM[1]) : 0;
          if (!Number.isFinite(totalBytes) || totalBytes < 188 * 200) return null;
          const scanPts = (arr) => {
            let minP = Infinity;
            let maxP = -1;
            for (let off = 0; off + 188 <= arr.length; off += 188) {
              if (arr[off] !== 0x47) continue;
              const pusi = (arr[off + 1] >> 6) & 1;
              const afc = (arr[off + 3] >> 4) & 3;
              let pay = off + 4;
              if (afc === 2 || afc === 3) pay = off + 5 + arr[off + 4];
              if ((afc === 1 || afc === 3) && pusi && pay + 14 <= off + 188) {
                if (arr[pay] === 0 && arr[pay + 1] === 0 && arr[pay + 2] === 1) {
                  const sid = arr[pay + 3];
                  if (sid >= 0xc0 && sid <= 0xef && (arr[pay + 7] & 0x80)) {
                    const p0 = arr[pay + 9], p1 = arr[pay + 10], p2 = arr[pay + 11], p3 = arr[pay + 12], p4 = arr[pay + 13];
                    const pts = ((((p0 & 0x0e) * 536870912) + (p1 * 4194304) + ((p2 & 0xfe) * 16384) + (p3 * 128) + (p4 >> 1)) / 90000);
                    if (Number.isFinite(pts)) {
                      if (pts < minP) minP = pts;
                      if (pts > maxP) maxP = pts;
                    }
                  }
                }
              }
            }
            return { minP, maxP };
          };
          let patPkt = null;
          let pmtPid = -1;
          let pmtPkt = null;
          for (let off = 0; off + 188 <= buf.length; off += 188) {
            if (buf[off] !== 0x47) continue;
            const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
            if (pid === 0 && !patPkt) {
              patPkt = buf.slice(off, off + 188);
              const afc = (buf[off + 3] >> 4) & 3;
              let p = off + 4;
              if (afc === 3) p = off + 5 + buf[off + 4];
              if (p < off + 180) {
                const ptr = buf[p];
                const secStart = p + 1 + ptr;
                const secLen = ((buf[secStart + 1] & 0x0f) << 8) | buf[secStart + 2];
                for (let j = secStart + 8; j + 4 <= Math.min(off + 184, secStart + 3 + secLen - 4); j += 4) {
                  const progNum = (buf[j] << 8) | buf[j + 1];
                  const candidatePid = ((buf[j + 2] & 0x1f) << 8) | buf[j + 3];
                  if (progNum !== 0 && candidatePid > 0) {
                    pmtPid = candidatePid;
                    break;
                  }
                }
              }
            } else if (pmtPid > 0 && pid === pmtPid && !pmtPkt) {
              pmtPkt = buf.slice(off, off + 188);
              break;
            }
          }
          let patPmtB64 = "";
          if (patPkt && pmtPkt) {
            const pair = new Uint8Array(376);
            pair.set(patPkt, 0);
            pair.set(pmtPkt, 188);
            let bin = "";
            for (let i = 0; i < pair.length; i++) bin += String.fromCharCode(pair[i]);
            patPmtB64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
          }
          const headPts = scanPts(buf);
          let durSec = Math.max(60, Math.round(totalBytes / 180000));
          try {
            const tailStart = Math.max(0, Math.floor((totalBytes - 8192) / 188) * 188);
            const tailR = await fetch(dlUrl, {
              headers: { "User-Agent": UA_EDGE, Range: `bytes=${tailStart}-${totalBytes - 1}` },
              redirect: "follow",
              signal: AbortSignal.timeout(850),
            });
            if (tailR.ok) {
              const tailBuf = new Uint8Array(await tailR.arrayBuffer());
              const tailPts = scanPts(tailBuf);
              if (Number.isFinite(headPts.minP) && tailPts.maxP > headPts.minP + 15) {
                durSec = Math.max(30, Math.min(28800, Math.round(tailPts.maxP - headPts.minP)));
              }
            } else {
              tailR.body?.cancel?.();
            }
          } catch {}
          return {
            stream: {
              url: dlUrl,
              referer: "",
              label: dub ? "📡 ÇizgiMax · Türkçe Dublaj (Drive HD)" : "📡 ÇizgiMax · Orijinal (Drive HD)",
              audioLangs: dub ? ["tr"] : ["orig"],
              source: "cizgimax",
              tag: "hls_cizgimax",
              tsHls: { totalBytes, durSec, patPmtB64 },
            },
            subs: [],
          };
        }
      } catch {}
      return null;
    }

    // 4. VidMoly embed fallback on ÇizgiMax (e.g. Adventure Time S3/S7 episodes) via Vercel fra1 bridge
    if (/(?:^|\.)(?:vidmoly|vmbox|vmnow|vmpx|vmget)\.[a-z0-9-]+$/i.test(lu.hostname)) {
      const vmEmbed = await verifyVidmolyViaVercel(loc, "cizgimax", fetchPublicFn);
      if (!vmEmbed) return null;
      return {
        stream: {
          url: vmEmbed,
          referer: "https://vidmoly.biz/",
          label: dub ? "📡 ÇizgiMax · Türkçe Dublaj (VidMoly HD)" : "📡 ÇizgiMax · Orijinal (VidMoly HD)",
          audioLangs: dub ? ["tr"] : ["orig"],
          source: "cizgimax",
          tag: "hls_cizgimax",
        },
        subs: [],
      };
    }

    // 5. Sibnet.ru MP4 fallback on ÇizgiMax
    if (/(?:^|\.)sibnet\.ru$/i.test(lu.hostname)) {
      const sibHtml = await fetchTextSafe(
        loc,
        { "User-Agent": UA_EDGE, Referer: `${CM_ORIGIN}/`, Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
        fetchPublicFn,
        3500
      );
      const srcM = sibHtml ? sibHtml.match(/player\.src\(\s*\[\s*\{\s*src\s*:\s*["'](\/v\/[^"']+)["']/i) : null;
      if (srcM?.[1]) {
        const sibMp4 = `https://video.sibnet.ru${srcM[1]}`;
        try {
          const { resp } = await fetchPublicFn(
            sibMp4,
            { "User-Agent": UA_EDGE, Range: "bytes=0-0", Referer: "https://video.sibnet.ru/" },
            2,
            3000
          );
          const ok = Boolean(resp && (resp.ok || resp.status === 206));
          const ct = String(resp?.headers?.get("content-type") || "").toLowerCase();
          resp?.body?.cancel?.();
          if (ok && (!ct || ct.includes("video/") || ct.includes("octet-stream"))) {
            return {
              stream: {
                url: sibMp4,
                referer: "https://video.sibnet.ru/",
                streamType: "mp4",
                label: dub ? "📡 ÇizgiMax · Türkçe Dublaj (Sibnet MP4)" : "📡 ÇizgiMax · Orijinal (Sibnet MP4)",
                audioLangs: dub ? ["tr"] : ["orig"],
                source: "cizgimax",
                tag: "hls_cizgimax",
              },
              subs: [],
            };
          }
        } catch {}
      }
      return null;
    }

    return null;
    };
    for (const targetPath of candPaths) {
      const out = await resolveTargetPath(targetPath);
      if (out) return out;
    }
    return null;
  };

  const resolved = (await Promise.all(picked.map(resolveOneSrv))).filter(Boolean);
  if (!resolved.length) return null;

  const streams = [];
  const subs = [];
  for (const item of resolved) {
    if (item.stream?.url && !streams.some((x) => x.url === item.stream.url)) {
      streams.push(item.stream);
    }
    for (const sb of item.subs || []) {
      if (sb?.url && !subs.some((x) => x.url === sb.url)) subs.push(sb);
    }
  }
  if (!streams.length) return null;
  const driveDubStreams = streams.filter((x) => /Drive HD\)/.test(String(x.label || "")));
  if (driveDubStreams.length > 1) {
    driveDubStreams.forEach((st, idx) => {
      st.label = String(st.label).replace(/\(Drive HD\)/, `(Drive HD ${idx + 1})`);
    });
  }
  return {
    url: streams[0].url,
    referer: streams[0].referer,
    subs,
    streams,
    tag: "hls_cizgimax",
    source: "cizgimax",
  };
}

export async function extractKanalD({ title, displayTitle, originalTitle, s, e, seasonCounts = [] }, fetchPublicFn) {
  const slugifyTr = (raw) =>
    String(raw || "")
      .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, "")
      .replace(/İ/g, "i")
      .replace(/I/g, "i")
      .replace(/ı/g, "i")
      .replace(/Ç/g, "c")
      .replace(/ç/g, "c")
      .replace(/Ğ/g, "g")
      .replace(/ğ/g, "g")
      .replace(/Ö/g, "o")
      .replace(/ö/g, "o")
      .replace(/Ş/g, "s")
      .replace(/ş/g, "s")
      .replace(/Ü/g, "u")
      .replace(/ü/g, "u")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  const slugs = [];
  for (const cand of [displayTitle, title, originalTitle]) {
    const sl = slugifyTr(cand);
    if (sl && sl.length >= 3 && !slugs.includes(sl)) slugs.push(sl);
  }
  if (!slugs.length) return null;

  const sNum = Number(s || 1);
  const eNum = Number(e || 1);
  let absEp = eNum;
  if (sNum > 1) {
    const counts =
      Array.isArray(seasonCounts) && seasonCounts.length
        ? seasonCounts
        : (slugs.includes("poyraz-karayel") ? [{ s: 1, n: 24 }, { s: 2, n: 38 }, { s: 3, n: 20 }] : []);
    const priorEps = counts
      .filter((x) => Number(x?.s) >= 1 && Number(x?.s) < sNum)
      .reduce((acc, x) => acc + (Number(x?.n) || 0), 0);
    if (priorEps > 0) absEp = priorEps + eNum;
  }

  const kdHeaders = {
    "User-Agent": UA_EDGE,
    "Accept-Language": "tr-TR,tr;q=0.9",
  };
  const extractContentUrlFromHtml = (html) => {
    if (!html) return "";
    let raw = "";
    const m = html.match(/"contentUrl"\s*:\s*"([^"]+\.m3u8[^"]*)"/i);
    if (m?.[1]) {
      raw = m[1].trim();
    } else {
      const m2 = html.match(/https?:\/\/kanaldvod\.duhnet\.tv\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*/i);
      if (m2?.[0]) raw = m2[0].trim();
    }
    if (!raw) return "";
    raw = raw.replace(/^\/+/, "");
    if (/^https?:\/\//i.test(raw)) return raw.replace(/^http:\/\//i, "https://");
    return `https://kanaldvod.duhnet.tv/${raw}`;
  };

  const slug = slugs[0];
  let masterUrl = "";
  const primaryPage = `https://www.kanald.com.tr/${slug}/bolumler/${slug}-${absEp}-bolum`;
  const hPrimary = await fetchTextSafe(primaryPage, kdHeaders, fetchPublicFn, 2800);
  masterUrl = extractContentUrlFromHtml(hPrimary);

  if (!masterUrl) {
    const altPages = [
      `https://www.kanald.com.tr/${slug}/bolumler/${slug}-${absEp}-bolum-sezon-finali`,
      `https://www.kanald.com.tr/${slug}/bolumler/${slug}-${absEp}-bolum-veda`,
      `https://www.kanald.com.tr/${slug}/bolumler/${slug}-${absEp}-bolum-final`,
    ];
    const altHtmls = await Promise.all(altPages.map((u) => fetchTextSafe(u, kdHeaders, fetchPublicFn, 2600)));
    for (const ah of altHtmls) {
      const found = extractContentUrlFromHtml(ah);
      if (found) {
        masterUrl = found;
        break;
      }
    }
    if (!masterUrl) {
      const listUrl = `https://www.kanald.com.tr/${slug}/bolumler`;
      const listHtml = await fetchTextSafe(listUrl, kdHeaders, fetchPublicFn, 2600);
      if (listHtml) {
        const slugEsc = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const epPathRe = new RegExp(`/${slugEsc}/bolumler/${slugEsc}-${absEp}-bolum[a-z0-9-]*`, "gi");
        const foundPaths = [...new Set((listHtml.match(epPathRe) || []).map((p) => p.toLowerCase()))];
        foundPaths.sort((a, b) => (a.includes("uzun-versiyon") ? 1 : 0) - (b.includes("uzun-versiyon") ? 1 : 0));
        for (const fp of foundPaths.slice(0, 2)) {
          const discHtml = await fetchTextSafe(`https://www.kanald.com.tr${fp}`, kdHeaders, fetchPublicFn, 2600);
          const found = extractContentUrlFromHtml(discHtml);
          if (found) {
            masterUrl = found;
            break;
          }
        }
      }
    }
  }

  if (!masterUrl) return null;

  const masterText = await fetchTextSafe(
    masterUrl,
    { "User-Agent": UA_EDGE, Referer: "https://www.kanald.com.tr/" },
    fetchPublicFn,
    2200
  );
  if (!masterText || !masterText.includes("#EXTM3U")) return null;

  const lines = masterText.split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = String(lines[i] || "").trim();
    if (!ln.startsWith("#EXT-X-STREAM-INF")) continue;
    const resM = ln.match(/RESOLUTION=\d+x(\d+)/i);
    const bwM = ln.match(/BANDWIDTH=(\d+)/i);
    const height = resM ? Number(resM[1]) : 0;
    const bandwidth = bwM ? Number(bwM[1]) : 0;
    let uri = "";
    for (let j = i + 1; j < lines.length; j++) {
      const nxt = String(lines[j] || "").trim();
      if (!nxt) continue;
      if (nxt.startsWith("#")) {
        if (nxt.startsWith("#EXT-X-STREAM-INF")) break;
        continue;
      }
      uri = nxt;
      break;
    }
    if (!uri) continue;
    try {
      const absVar = new URL(uri, masterUrl).toString();
      variants.push({ url: absVar, height, bandwidth });
    } catch {}
  }

  variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
  const best = variants[0] || null;
  const bestUrl = best?.url || "";
  const bestHeight = best?.height || (best?.bandwidth >= 2400000 ? 720 : 0);

  const streams = [];
  if (bestUrl && bestUrl !== masterUrl) {
    streams.push({
      url: bestUrl,
      referer: "https://www.kanald.com.tr/",
      label: bestHeight >= 1000 ? "📡 Sunucu 1 · Direkt HD (1080p Full HD)" : "📡 Sunucu 1 · Direkt HD (720p Yüksek Kalite)",
      audioLangs: ["tr"],
      source: "kanald_hls",
      tag: "hls_kanald",
    });
    streams.push({
      url: masterUrl,
      referer: "https://www.kanald.com.tr/",
      label: bestHeight >= 1000 ? "📡 Sunucu 2 · Otomatik Kalite (1080p ABR)" : "📡 Sunucu 2 · Otomatik Kalite (HD ABR)",
      audioLangs: ["tr"],
      source: "kanald_hls_abr",
      tag: "hls_kanald",
    });
  } else {
    streams.push({
      url: masterUrl,
      referer: "https://www.kanald.com.tr/",
      label: "📡 Sunucu 1 · Direkt HD (1080p HLS)",
      audioLangs: ["tr"],
      source: "kanald_hls",
      tag: "hls_kanald",
    });
  }

  return {
    url: streams[0].url,
    referer: "https://www.kanald.com.tr/",
    subs: [],
    streams,
    tag: "hls_kanald",
    source: "kanald_hls",
  };
}

export async function extractVidmody({ imdbId = "", tmdbId = "", mtype = "movie", s = 1, e = 1 }, fetchPublicFn) {
  let imdb = String(imdbId || "").trim();
  const tid = String(tmdbId || "").trim();
  if (!/^tt\d+$/i.test(imdb) && /^\d+$/.test(tid)) {
    const kind = mtype === "tv" ? "tv" : "movie";
    const extRaw = await fetchTextSafe(
      `https://api.themoviedb.org/3/${kind}/${tid}/external_ids?api_key=4f042878f22ef63cb94f25e60cb4ec6e`,
      { "User-Agent": UA_EDGE, Accept: "application/json" },
      fetchPublicFn,
      2000
    );
    try {
      const ej = extRaw ? JSON.parse(extRaw) : null;
      if (ej?.imdb_id && /^tt\d+$/i.test(String(ej.imdb_id).trim())) {
        imdb = String(ej.imdb_id).trim();
      }
    } catch {}
  }
  if (!/^tt\d+$/i.test(imdb)) return null;

  const isTv = mtype === "tv";
  const sNum = Math.max(1, Number(s) || 1);
  const eNum = Math.max(1, Number(e) || 1);
  const ePad = String(eNum).padStart(2, "0");
  const targetUrl = isTv
    ? `https://ha.vixolity.com/vs/${imdb}/s${sNum}/e${ePad}`
    : `https://ha.vixolity.com/vs/${imdb}`;
  const ref = "https://pl.vixolity.com/";
  const hdrs = { "User-Agent": UA_EDGE, Referer: ref, Origin: "https://pl.vixolity.com", Accept: "*/*" };
  const m3Txt = await fetchTextSafe(targetUrl, hdrs, fetchPublicFn, 2800);
  if (!m3Txt || !m3Txt.includes("#EXTM3U")) return null;

  const vmAudio = detectM3u8AudioLangs(m3Txt);
  const audioLangs = vmAudio.langs.length ? vmAudio.langs : ["orig"];
  const label = vmAudio.hasTr && vmAudio.hasOrig
    ? "📡 Vidmody · Türkçe Dublaj + Orijinal (1080p HLS)"
    : vmAudio.hasTr
    ? "📡 Vidmody · Türkçe Dublaj (1080p HLS)"
    : "📡 Vidmody · Orijinal / Altyazılı (1080p HLS)";

  const subCands = [];
  for (const rawLine of m3Txt.split(/\r?\n/)) {
    const ln = rawLine.trim();
    if (!ln.startsWith("#EXT-X-MEDIA") || !/TYPE=SUBTITLES/i.test(ln)) continue;
    const uriM = ln.match(/URI=["']([^"']+)["']/i);
    if (!uriM?.[1]) continue;
    const langM = ln.match(/LANGUAGE=["']([^"']+)["']/i);
    const nameM = ln.match(/NAME=["']([^"']+)["']/i);
    const lang = inferExtractorSubLang(langM?.[1] || "", nameM?.[1] || "", uriM[1]);
    if (lang !== "tr" && lang !== "en") continue;
    if (subCands.some((c) => c.lang === lang)) continue;
    try {
      subCands.push({ lang, plUrl: new URL(uriM[1], targetUrl).toString() });
    } catch {}
  }

  const resolvedSubs = await Promise.all(
    subCands.map(async (c) => {
      const subPl = await fetchTextSafe(c.plUrl, hdrs, fetchPublicFn, 2000);
      if (!subPl || !subPl.includes("#EXTM3U")) return null;
      const vttRel = subPl.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith("#"));
      if (!vttRel) return null;
      try {
        const vttAbs = new URL(vttRel.trim(), c.plUrl).toString();
        return { lang: c.lang, url: vttAbs, referer: ref, source: "vidmody" };
      } catch {
        return null;
      }
    })
  );
  const subs = resolvedSubs.filter(Boolean);
  return {
    url: targetUrl,
    referer: ref,
    subs,
    streams: [{ url: targetUrl, referer: ref, label, audioLangs, source: "vidmody", tag: "hls_vidmody" }],
    tag: "hls_vidmody",
    source: "vidmody",
  };
}

export async function extractVidlink({ tmdbId = "", mtype = "movie", s = 1, e = 1 }, fetchPublicFn) {
  const tid = String(tmdbId || "").trim();
  if (!/^\d+$/.test(tid)) return null;
  const encRaw = await fetchTextSafe(
    `https://enc-dec.app/api/enc-vidlink?text=${tid}`,
    { "User-Agent": UA_EDGE, Accept: "application/json" },
    fetchPublicFn,
    2200
  );
  let encTok = "";
  try { encTok = String(JSON.parse(encRaw || "{}")?.result || "").trim(); } catch {}
  if (!encTok) return null;

  const isTv = mtype === "tv";
  const sNum = Math.max(1, Number(s) || 1);
  const eNum = Math.max(1, Number(e) || 1);
  const apiUrl = isTv
    ? `https://vidlink.pro/api/b/tv/${encodeURIComponent(encTok)}/${sNum}/${eNum}`
    : `https://vidlink.pro/api/b/movie/${encodeURIComponent(encTok)}`;
  const ref = "https://vidlink.pro/";
  const rawJson = await fetchTextSafe(
    apiUrl,
    { "User-Agent": UA_EDGE, Referer: ref, Origin: "https://vidlink.pro", Accept: "application/json" },
    fetchPublicFn,
    3200
  );
  if (!rawJson) return null;
  let data = null;
  try { data = JSON.parse(rawJson); } catch { return null; }
  const st = data?.stream;
  if (!st || typeof st !== "object") return null;

  let streamUrl = "";
  let streamType = "hls";
  if (typeof st.playlist === "string" && st.playlist.startsWith("http")) {
    streamUrl = st.playlist.trim();
    streamType = "hls";
  } else if (st.qualities && typeof st.qualities === "object") {
    const qEntries = Object.entries(st.qualities)
      .map(([k, q]) => ({ res: Number(k) || 0, url: String(q?.url || "").trim(), codec: String(q?.codecName || "").toLowerCase(), type: String(q?.type || "").toLowerCase() }))
      .filter((x) => x.url.startsWith("http") && (x.type === "hls" || /\.m3u8(\?|$)|\.mp4(\?|$)/i.test(x.url)) && !/(?:fzmovies\.cms|hakunaymatata\.com)/i.test(x.url));
    const h264Only = qEntries.filter((x) => !x.codec.includes("hevc") && !x.codec.includes("h265"));
    const pool = h264Only.length ? h264Only : qEntries;
    pool.sort((a, b) => b.res - a.res);
    if (pool[0]?.url) {
      streamUrl = pool[0].url;
      streamType = (pool[0].type === "hls" || /\.m3u8(\?|$)/i.test(streamUrl)) ? "hls" : "mp4";
    }
  }
  if (!streamUrl) return null;
  try {
    if (isBlockedAdHost(new URL(streamUrl).hostname)) return null;
  } catch {
    return null;
  }

  const subs = [];
  for (const cap of (Array.isArray(st.captions) ? st.captions : [])) {
    const cu = String(cap?.url || "").trim();
    if (!cu.startsWith("http")) continue;
    const lang = inferExtractorSubLang("", String(cap?.language || cap?.label || ""), cu);
    if ((lang === "tr" || lang === "en") && !subs.some((x) => x.url === cu)) {
      subs.push({ lang, url: cu, referer: ref, source: "vidlink" });
    }
  }

  const streamRef = /hakunaymatata\.com/i.test(streamUrl) ? "" : ref;
  return {
    url: streamUrl,
    referer: streamRef,
    subs,
    streams: [{ url: streamUrl, referer: streamRef, label: "📡 VidLink · Orijinal Ses (Global HD)", audioLangs: ["orig"], streamType, source: "vidlink", tag: "hls_vidlink" }],
    tag: "hls_vidlink",
    source: "vidlink",
  };
}

async function verifyVidmolyViaVercel(rawEmbedUrl, providerTag, fetchPublicFn) {
  const vmEmbed = String(rawEmbedUrl || "")
    .trim()
    .replace(/(?:vidmoly|vmbox|vmnow|vmpx|vmget)\.[a-z0-9-]+/i, "vidmoly.biz");
  if (!/^https:\/\/vidmoly\.biz\/(?:embed-|w\/)[a-z0-9_-]+/i.test(vmEmbed)) return "";
  try {
    const bytes = new TextEncoder().encode(vmEmbed);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const sid = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const bridgeUrl = `https://rave-web-platform.vercel.app/api/rave/stream?provider=${encodeURIComponent(providerTag || "cizgimax")}&sid=${sid}&ref=vm&proxy_segs=1&ext=.m3u8`;
    const m3Txt = await fetchTextSafe(
      bridgeUrl,
      {
        "User-Agent": UA_EDGE,
        Referer: "https://watchlivo.online/",
        Origin: "https://watchlivo.online",
        Accept: "*/*",
      },
      fetchPublicFn,
      4200
    );
    return m3Txt && m3Txt.trimStart().startsWith("#EXTM3U") ? vmEmbed : "";
  } catch {
    return "";
  }
}

const DUB_EXTRACTOR_DEPS = {
  fetchTextSafe,
  slugifyAscii,
  titlesMatchScore,
  decodeHtmlEntitiesBasic,
  extractFilemoonStream,
  resolveEmbedHtmlToHls,
  verifyVidmolyViaVercel,
  detectM3u8AudioLangs,
  UA_EDGE,
};

export async function extractCizgivedizi(params, fetchPublicFn) {
  return await extractCizgivediziImpl(params, fetchPublicFn, DUB_EXTRACTOR_DEPS);
}

export async function extractTurkceCizgi(params, fetchPublicFn) {
  return await extractTurkceCizgiImpl(params, fetchPublicFn, DUB_EXTRACTOR_DEPS);
}

function isAnimationLike(isAnimation, genres) {
  if (isAnimation) return true;
  if (!Array.isArray(genres)) return false;
  return genres.some((g) => {
    if (typeof g === "number" || typeof g === "string") {
      return Number(g) === 16 || /animat|animasyon|cartoon|çizgi/i.test(String(g));
    }
    return Number(g?.id) === 16 || /animat|animasyon|cartoon|çizgi/i.test(String(g?.name || ""));
  });
}

function buildExcludeSet(excludeSources) {
  const out = new Set();
  if (!excludeSources) return out;
  const list = Array.isArray(excludeSources)
    ? excludeSources
    : typeof excludeSources === "string"
    ? excludeSources.split(",")
    : Array.from(excludeSources);
  for (const item of list) {
    const k = String(item || "").trim().toLowerCase();
    if (k) out.add(k);
  }
  return out;
}

function createBudgetedFetcher(fetchPublicFn, hardCap = 42) {
  const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
  let subreqCount = 0;
  const fetchBudgeted = async (targetUrl, hdrs, maxRedirects = 4, timeoutMs = 4500, ...rest) => {
    if (ac?.signal?.aborted || subreqCount >= hardCap) {
      throw new Error("subrequest_budget_exhausted");
    }
    subreqCount += 1;
    if (ac?.signal) {
      if (rest[0] && typeof rest[0] === "object" && !rest[0].signal) {
        rest[0] = { ...rest[0], signal: ac.signal };
      } else if (rest.length === 0) {
        rest.push({ signal: ac.signal });
      }
    }
    return await fetchPublicFn(targetUrl, hdrs, maxRedirects, timeoutMs, ...rest);
  };
  return {
    ac,
    fetchBudgeted,
    getCount: () => subreqCount,
  };
}

function settleWithFastClean(promises, graceMs = 1500, singleLangGraceMs = 2400) {
  const results = new Array(promises.length).fill(null);
  let remaining = promises.length;
  if (!remaining) return Promise.resolve(results);
  return new Promise((resolve) => {
    let done = false;
    let graceTimer = null;
    let graceMode = "";
    const finish = () => {
      if (done) return;
      done = true;
      if (graceTimer !== null) clearTimeout(graceTimer);
      resolve(results);
    };
    const scheduleGrace = (ms, mode) => {
      if (done) return;
      if (graceMode === "both") return;
      if (graceTimer !== null) clearTimeout(graceTimer);
      graceMode = mode;
      graceTimer = setTimeout(finish, ms);
    };
    promises.forEach((p, idx) => {
      Promise.resolve(p)
        .then((val) => {
          results[idx] = val || null;
          if (!done && val?.url) {
            const allClean = [];
            for (const r of results) {
              if (!r) continue;
              const list = Array.isArray(r.streams) && r.streams.length ? r.streams : (r.url ? [{ url: r.url, label: "", audioLangs: r.audioLangs || [] }] : []);
              for (const st of list) {
                if (st?.url && !isVmpxOrVidmolyUrl(st.url)) allClean.push(st);
              }
            }
            if (allClean.length) {
              const cov = getStreamAudioCoverage(allClean);
              const hasReliableNonDl = allClean.some((st) => !/makesomthingup|centralodsseyproud/i.test(String(st.url || "")));
              const hasNonVidzee = allClean.some((st) => st.source && st.source !== "vidzee");
              if (cov.hasTr && cov.hasOrig && hasReliableNonDl) {
                scheduleGrace(graceMs, "both");
              } else if (!graceMode) {
                const waitMs = hasNonVidzee ? Math.max(graceMs, singleLangGraceMs) : Math.max(graceMs, singleLangGraceMs, 4800);
                scheduleGrace(waitMs, "single");
              }
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          remaining -= 1;
          if (remaining <= 0) finish();
        });
    });
  });
}

export async function resolveTurkishCatalogStream({
  title,
  displayTitle,
  originalTitle,
  trTitle = "",
  sourceUrl,
  year = "",
  mtype,
  s,
  e,
  tmdbId = "",
  imdbId = "",
  origLang = "",
  genres = [],
  isAnimation = false,
  seasonCounts = [],
  excludeSources = [],
  fetchPublicFn,
}) {
  const budget = createBudgetedFetcher(fetchPublicFn, 56);
  const fetchBudgeted = budget.fetchBudgeted;
  const effIsAnim = isAnimationLike(isAnimation, genres);
  const excl = buildExcludeSet(excludeSources);
  const allow = (name) => !excl.has(name) && Promise.resolve(true);
  const runIf = (name, fn) => (excl.has(name) ? Promise.resolve(null) : fn());

  try {
    const src = String(sourceUrl || "").trim();
    const isDirectFhd = /fullhdfilmizlesene\./i.test(src);
    const isDirectHdfc = /hdfilmcehennemi\./i.test(src);
    const isDirectSc = /^https?:\/\/(?:www\.)?sinemacc\.com\/film\/[a-z0-9-]+\/?$/i.test(src);

    if (mtype === "tv" && isDirectHdfc) {
      const hdfcRes = await extractHdfcPage(src, mtype, s, e, fetchBudgeted);
      if (hdfcRes?.url) return hdfcRes;
    }

    const runMovieWaves = async (tInfo) => {
      let scDirect = null;
      if (isDirectSc && !excl.has("sinemacc")) {
        scDirect = await extractSinemaccMovie({ ...tInfo, sourceUrl: src, year }, fetchBudgeted);
        if (scDirect?.url) {
          const covSc = getStreamAudioCoverage(scDirect.streams || [scDirect]);
          if (covSc.hasTr && covSc.hasOrig) return scDirect;
        }
      }

      const wave1Tasks = effIsAnim
        ? [
            runIf("cizgimax", () => extractCizgiMax({ ...tInfo, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("turkcecizgi", () => extractTurkceCizgi({ ...tInfo, year, mtype: "movie", s, e }, fetchBudgeted)),
            isDirectSc ? Promise.resolve(scDirect) : runIf("sinemacc", () => extractSinemaccMovie({ ...tInfo, sourceUrl: src, year }, fetchBudgeted)),
            runIf("vidmody", () => extractVidmody({ imdbId, tmdbId, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("filmmodu", () => extractFilmmoduMovie({ ...tInfo, year, imdbId }, fetchBudgeted)),
            runIf("dizipal_rest", () => extractDizipalRest({ ...tInfo, origLang, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("vidzee", () => extractVidzee({ tmdbId, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("vixsrc", () => extractVixsrc({ tmdbId, mtype: "movie", s, e }, fetchBudgeted)),
            isDirectFhd ? extractFullhdMoviePage(src, fetchBudgeted) : Promise.resolve(null),
            isDirectHdfc ? extractHdfcPage(src, mtype, s, e, fetchBudgeted) : Promise.resolve(null),
          ]
        : [
            isDirectSc ? Promise.resolve(scDirect) : runIf("sinemacc", () => extractSinemaccMovie({ ...tInfo, sourceUrl: src, year }, fetchBudgeted)),
            runIf("vidmody", () => extractVidmody({ imdbId, tmdbId, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("filmmodu", () => extractFilmmoduMovie({ ...tInfo, year, imdbId }, fetchBudgeted)),
            runIf("dizipal_rest", () => extractDizipalRest({ ...tInfo, origLang, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("fhd_embed", () => extractFullhdSearchMovie({ ...tInfo, year }, fetchBudgeted)),
            runIf("vidzee", () => extractVidzee({ tmdbId, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("vixsrc", () => extractVixsrc({ tmdbId, mtype: "movie", s, e }, fetchBudgeted)),
            isDirectFhd ? extractFullhdMoviePage(src, fetchBudgeted) : Promise.resolve(null),
            isDirectHdfc ? extractHdfcPage(src, mtype, s, e, fetchBudgeted) : Promise.resolve(null),
          ];

      const wave1Vals = await settleWithFastClean(wave1Tasks, 1500, 4200);
      const firstMerged = mergeResolvedResults(wave1Vals);
      const hasCleanStream = Boolean(firstMerged?.streams?.some((st) => !isVmpxOrVidmolyUrl(st?.url)));
      const hasNonVidzeeMovie = Boolean(firstMerged?.streams?.some((st) => st?.source && st.source !== "vidzee" && !isVmpxOrVidmolyUrl(st?.url)));
      const wave1Cov = getStreamAudioCoverage(firstMerged?.streams || []);
      if (firstMerged?.url && hasCleanStream && hasNonVidzeeMovie && wave1Cov.hasTr && (firstMerged?.streams?.length || 0) >= 2) return firstMerged;

      const wave2Tasks = effIsAnim
        ? [
            runIf("fhd_embed", () => extractFullhdSearchMovie({ ...tInfo, year }, fetchBudgeted)),
            runIf("hls_filemoon", () => extractWebteizleMovie({ ...tInfo, year }, fetchBudgeted)),
            runIf("dl_embed", () => extractDizilife({ ...tInfo, sourceUrl: src, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("ddizimag", () => extractDdizimag({ ...tInfo, sourceUrl: src, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("animecix", () => extractAnimecix({ ...tInfo, tmdbId, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("vidlink", () => extractVidlink({ tmdbId, mtype: "movie", s, e }, fetchBudgeted)),
          ]
        : [
            runIf("hls_filemoon", () => extractWebteizleMovie({ ...tInfo, year }, fetchBudgeted)),
            runIf("dl_embed", () => extractDizilife({ ...tInfo, sourceUrl: src, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("ddizimag", () => extractDdizimag({ ...tInfo, sourceUrl: src, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("cizgimax", () => extractCizgiMax({ ...tInfo, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("animecix", () => extractAnimecix({ ...tInfo, tmdbId, year, mtype: "movie", s, e }, fetchBudgeted)),
            runIf("vidlink", () => extractVidlink({ tmdbId, mtype: "movie", s, e }, fetchBudgeted)),
          ];

      const wave2Vals = await settleWithFastClean(wave2Tasks, 1600, 3400);
      const secondMerged = mergeResolvedResults([firstMerged, ...wave2Vals]);
      return secondMerged?.url ? secondMerged : null;
    };

    const runTvWaves = async (tInfo) => {
      const isTrNative =
        String(origLang || "").trim().toLowerCase() === "tr" ||
        /poyraz\s*karayel/i.test(`${tInfo.displayTitle || ""} ${tInfo.title || ""}`);

      const wave1Tasks = effIsAnim
        ? [
            runIf("cizgimax", () => extractCizgiMax({ ...tInfo, year, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("turkcecizgi", () => extractTurkceCizgi({ ...tInfo, year, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("vidmody", () => extractVidmody({ imdbId, tmdbId, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("diziyou_love", () => extractDiziyouLove({ ...tInfo, year, s, e }, fetchBudgeted)),
            runIf("dizipal_rest", () => extractDizipalRest({ ...tInfo, origLang, year, mtype: "tv", s, e }, fetchBudgeted)),
          ]
        : [
            isTrNative ? runIf("kanald_hls", () => extractKanalD({ ...tInfo, s, e, seasonCounts }, fetchBudgeted)) : Promise.resolve(null),
            runIf("vidmody", () => extractVidmody({ imdbId, tmdbId, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("diziyou_love", () => extractDiziyouLove({ ...tInfo, year, s, e }, fetchBudgeted)),
            runIf("diziyou_net", () => extractDiziyouNet({ ...tInfo, year, s, e }, fetchBudgeted)),
            runIf("dizipal_rest", () => extractDizipalRest({ ...tInfo, origLang, year, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("vidzee", () => extractVidzee({ tmdbId, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("vixsrc", () => extractVixsrc({ tmdbId, mtype: "tv", s, e }, fetchBudgeted)),
          ];

      const wave1Vals = await settleWithFastClean(wave1Tasks, 600, 4200);
      const firstMerged = mergeResolvedResults(wave1Vals);
      const hasCleanTv = Boolean(firstMerged?.streams?.some((st) => !isVmpxOrVidmolyUrl(st?.url)));
      const hasNonVidzeeTv = Boolean(firstMerged?.streams?.some((st) => st?.source && st.source !== "vidzee" && !isVmpxOrVidmolyUrl(st?.url)));
      const wave1TvCov = getStreamAudioCoverage(firstMerged?.streams || []);
      if (firstMerged?.url && hasCleanTv && hasNonVidzeeTv && wave1TvCov.hasTr) return firstMerged;

      const wave2Tasks = effIsAnim
        ? [
            runIf("animecix", () => extractAnimecix({ ...tInfo, tmdbId, year, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("dl_embed", () => extractDizilife({ ...tInfo, sourceUrl: src, year, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("sezonlukdizi", () => extractSezonlukDizi({ ...tInfo, year, s, e }, fetchBudgeted)),
            runIf("vidzee", () => extractVidzee({ tmdbId, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("vixsrc", () => extractVixsrc({ tmdbId, mtype: "tv", s, e }, fetchBudgeted)),
          ]
        : [
            runIf("dizibox", () => extractDiziboxEpisode({ ...tInfo, sourceUrl: src, year, s, e }, fetchBudgeted)),
            runIf("dl_embed", () => extractDizilife({ ...tInfo, sourceUrl: src, year, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("sezonlukdizi", () => extractSezonlukDizi({ ...tInfo, year, s, e }, fetchBudgeted)),
            runIf("ddizimag", () => extractDdizimag({ ...tInfo, sourceUrl: src, year, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("animecix", () => extractAnimecix({ ...tInfo, tmdbId, year, mtype: "tv", s, e }, fetchBudgeted)),
            runIf("vidlink", () => extractVidlink({ tmdbId, mtype: "tv", s, e }, fetchBudgeted)),
          ];

      const wave2Vals = await settleWithFastClean(wave2Tasks, 1600, 3400);
      const secondMerged = mergeResolvedResults([firstMerged, ...wave2Vals]);
      return secondMerged?.url ? secondMerged : null;
    };

    const cleanTail = (v) => String(v || "").replace(/[.!?…]+$/g, "").trim();
    const baseInfo = {
      title: cleanTail(title) || String(title || "").trim(),
      displayTitle: cleanTail(trTitle || displayTitle) || String(trTitle || displayTitle || "").trim(),
      originalTitle: cleanTail(originalTitle) || String(originalTitle || "").trim(),
      trTitle: cleanTail(trTitle) || String(trTitle || "").trim(),
    };
    const firstTry = mtype === "movie"
      ? await runMovieWaves(baseInfo)
      : (mtype === "tv" ? await runTvWaves(baseInfo) : null);
    if (firstTry?.url) return firstTry;

    // Bilingual TMDB title recovery on miss (e.g. "Vikings" -> "Vikingler", "Taht Oyunları" -> "Game of Thrones")
    const tidClean = String(tmdbId || "").trim();
    if (budget.getCount() < 32 && (mtype === "movie" || mtype === "tv") && /^\d+$/.test(tidClean)) {
      const kind = mtype === "tv" ? "tv" : "movie";
      const [trRaw, enRaw] = await Promise.all([
        fetchTextSafe(`https://api.themoviedb.org/3/${kind}/${tidClean}?api_key=4f042878f22ef63cb94f25e60cb4ec6e&language=tr-TR`, { "User-Agent": UA_EDGE, Accept: "application/json" }, fetchBudgeted, 2200),
        fetchTextSafe(`https://api.themoviedb.org/3/${kind}/${tidClean}?api_key=4f042878f22ef63cb94f25e60cb4ec6e&language=en-US`, { "User-Agent": UA_EDGE, Accept: "application/json" }, fetchBudgeted, 2200),
      ]);
      let trName = "";
      let enName = "";
      let origName = "";
      try {
        const tj = trRaw ? JSON.parse(trRaw) : null;
        trName = String(tj?.title || tj?.name || "").trim();
        origName = String(tj?.original_title || tj?.original_name || "").trim();
      } catch {}
      try {
        const ej = enRaw ? JSON.parse(enRaw) : null;
        enName = String(ej?.title || ej?.name || "").trim();
        if (!origName) origName = String(ej?.original_title || ej?.original_name || "").trim();
      } catch {}
      const prevSet = new Set([title, displayTitle, originalTitle, trTitle].map((x) => String(x || "").trim().toLowerCase()).filter(Boolean));
      const hasNewTitle = [trName, enName, origName].some((x) => x && !prevSet.has(x.toLowerCase()));
      if (hasNewTitle) {
        const altInfo = {
          title: trName || enName || title,
          displayTitle: trName || displayTitle || title,
          originalTitle: origName || enName || originalTitle,
          trTitle: trName || trTitle || "",
        };
        const retryHit = mtype === "movie" ? await runMovieWaves(altInfo) : await runTvWaves(altInfo);
        if (retryHit?.url) return retryHit;
      }
    }
  } catch {} finally {
    budget.ac?.abort();
  }
  return null;
}

/**
 * Phase 2 deep Turkish-dub resolver (/api/rave/resolve-dub).
 * Uses a fresh subrequest budget and prioritizes TR-dub sources (especially animation extractors when isAnimation is true).
 */
export async function resolveTurkishDubDeep({
  title,
  displayTitle,
  originalTitle,
  trTitle = "",
  year = "",
  mtype,
  s,
  e,
  tmdbId = "",
  imdbId = "",
  origLang = "",
  genres = [],
  isAnimation = false,
  seasonCounts = [],
  excludeSources = [],
  fetchPublicFn,
}) {
  if (mtype !== "tv" && mtype !== "movie") return null;
  const budget = createBudgetedFetcher(fetchPublicFn, 56);
  const fetchBudgeted = budget.fetchBudgeted;
  const effIsAnim = isAnimationLike(isAnimation, genres);
  const excl = buildExcludeSet(excludeSources);
  const runIf = (name, fn) => (excl.has(name) ? Promise.resolve(null) : fn());

  const hasTrDubStream = (res) => {
    if (!res?.url) return false;
    const list = Array.isArray(res.streams) && res.streams.length ? res.streams : [res];
    return getStreamAudioCoverage(list).hasTr;
  };

  try {
    const cleanTail = (v) => String(v || "").replace(/[.!?…]+$/g, "").trim();
    const baseInfo = {
      title: cleanTail(title) || String(title || "").trim(),
      displayTitle: cleanTail(trTitle || displayTitle) || String(trTitle || displayTitle || "").trim(),
      originalTitle: cleanTail(originalTitle) || String(originalTitle || "").trim(),
      trTitle: cleanTail(trTitle) || String(trTitle || "").trim(),
    };

    const runDeepPass = async (tInfo) => {
      if (mtype === "tv" && effIsAnim) {
        const animWave1 = [
          runIf("cizgimax", () => extractCizgiMax({ ...tInfo, year, mtype: "tv", s, e }, fetchBudgeted)),
          runIf("turkcecizgi", () => extractTurkceCizgi({ ...tInfo, year, mtype: "tv", s, e }, fetchBudgeted)),
          runIf("vidmody", () => extractVidmody({ imdbId, tmdbId, mtype: "tv", s, e }, fetchBudgeted)),
        ];
        const w1Vals = await settleWithFastClean(animWave1, 2200, 4800);
        const w1Merged = mergeResolvedResults(w1Vals);
        if (hasTrDubStream(w1Merged)) return w1Merged;

        const animWave2 = [
          runIf("diziyou_love", () => extractDiziyouLove({ ...tInfo, year, s, e }, fetchBudgeted)),
          runIf("dizipal_rest", () => extractDizipalRest({ ...tInfo, origLang, year, mtype: "tv", s, e }, fetchBudgeted)),
          runIf("animecix", () => extractAnimecix({ ...tInfo, tmdbId, year, mtype: "tv", s, e }, fetchBudgeted)),
          runIf("dl_embed", () => extractDizilife({ ...tInfo, year, mtype: "tv", s, e }, fetchBudgeted)),
        ];
        const w2Vals = await settleWithFastClean(animWave2, 800, 3500);
        const w2Merged = mergeResolvedResults([w1Merged, ...w2Vals]);
        return hasTrDubStream(w2Merged) ? w2Merged : null;
      }

      let tasks = [];
      if (mtype === "tv") {
        tasks = [
          runIf("diziyou_love", () => extractDiziyouLove({ ...tInfo, year, s, e }, fetchBudgeted)),
          runIf("diziyou_net", () => extractDiziyouNet({ ...tInfo, year, s, e }, fetchBudgeted)),
          runIf("dizipal_rest", () => extractDizipalRest({ ...tInfo, origLang, year, mtype: "tv", s, e }, fetchBudgeted)),
          runIf("vidmody", () => extractVidmody({ imdbId, tmdbId, mtype: "tv", s, e }, fetchBudgeted)),
          runIf("dl_embed", () => extractDizilife({ ...tInfo, year, mtype: "tv", s, e }, fetchBudgeted)),
          runIf("dizibox", () => extractDiziboxEpisode({ ...tInfo, year, s, e }, fetchBudgeted)),
          runIf("sezonlukdizi", () => extractSezonlukDizi({ ...tInfo, year, s, e }, fetchBudgeted)),
          runIf("ddizimag", () => extractDdizimag({ ...tInfo, year, mtype: "tv", s, e }, fetchBudgeted)),
          runIf("cizgimax", () => extractCizgiMax({ ...tInfo, year, mtype: "tv", s, e }, fetchBudgeted)),
        ];
      } else {
        tasks = [
          ...(effIsAnim
            ? [
                runIf("cizgimax", () => extractCizgiMax({ ...tInfo, year, mtype: "movie", s, e }, fetchBudgeted)),
                runIf("turkcecizgi", () => extractTurkceCizgi({ ...tInfo, year, mtype: "movie", s, e }, fetchBudgeted)),
              ]
            : []),
          runIf("sinemacc", () => extractSinemaccMovie({ ...tInfo, year }, fetchBudgeted)),
          runIf("filmmodu", () => extractFilmmoduMovie({ ...tInfo, year }, fetchBudgeted)),
          runIf("fhd_embed", () => extractFullhdSearchMovie({ ...tInfo, year }, fetchBudgeted)),
          runIf("dizipal_rest", () => extractDizipalRest({ ...tInfo, origLang, year, mtype: "movie", s, e }, fetchBudgeted)),
          runIf("vidmody", () => extractVidmody({ imdbId, tmdbId, mtype: "movie", s, e }, fetchBudgeted)),
          runIf("hls_filemoon", () => extractWebteizleMovie({ ...tInfo, year }, fetchBudgeted)),
          runIf("dl_embed", () => extractDizilife({ ...tInfo, year, mtype: "movie", s, e }, fetchBudgeted)),
          runIf("ddizimag", () => extractDdizimag({ ...tInfo, year, mtype: "movie", s, e }, fetchBudgeted)),
        ];
      }

      const vals = await settleWithFastClean(tasks, 800, 4200);
      const merged = mergeResolvedResults(vals);
      return hasTrDubStream(merged) ? merged : null;
    };

    const firstHit = await runDeepPass(baseInfo);
    if (firstHit) return firstHit;

    // Bilingual TMDB title recovery if trTitle was not already tried
    const tidClean = String(tmdbId || "").trim();
    if (!trTitle && budget.getCount() < 30 && /^\d+$/.test(tidClean)) {
      const kind = mtype === "tv" ? "tv" : "movie";
      const trRaw = await fetchTextSafe(
        `https://api.themoviedb.org/3/${kind}/${tidClean}?api_key=4f042878f22ef63cb94f25e60cb4ec6e&language=tr-TR`,
        { "User-Agent": UA_EDGE, Accept: "application/json" },
        fetchBudgeted,
        2200
      );
      let trName = "";
      try {
        const tj = trRaw ? JSON.parse(trRaw) : null;
        trName = String(tj?.title || tj?.name || "").trim();
      } catch {}
      const prevSet = new Set([title, displayTitle, originalTitle].map((x) => String(x || "").trim().toLowerCase()).filter(Boolean));
      if (trName && !prevSet.has(trName.toLowerCase())) {
        const altHit = await runDeepPass({ ...baseInfo, displayTitle: trName, trTitle: trName });
        if (altHit) return altHit;
      }
    }
  } catch {} finally {
    budget.ac?.abort();
  }
  return null;
}
