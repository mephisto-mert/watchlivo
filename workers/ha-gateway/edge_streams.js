import {
  ANIMECIX_KNOWN_TMDB,
  detectM3u8AudioLangs,
  isBlockedAdHost,
  isAdSegmentOrPlaylistUrl,
  isDirectEmbedPageUrl,
  filterM3u8AdDiscontinuities,
  resolveEmbedHtmlToHls,
  resolveTurkishCatalogStream,
  resolveTurkishDubDeep,
} from "./edge_extractors.js";

const UA_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36";
const DEFAULT_TMDB_KEY = "4f042878f22ef63cb94f25e60cb4ec6e";
const _TMDB_TR_META_CACHE = new Map();
const _BROKEN_SOURCE_UNTIL = new Map();

export function reportBrokenStreamSource({ tmdbId = "", mtype = "movie", season = 1, episode = 1, source = "" } = {}) {
  const tid = String(tmdbId || "").trim();
  const src = String(source || "").trim().toLowerCase();
  if (!tid || !src) return false;
  const key = `${mtype === "tv" ? "tv" : "movie"}:${tid}:${Number(season || 1)}:${Number(episode || 1)}:${src}`;
  if (_BROKEN_SOURCE_UNTIL.size > 500) _BROKEN_SOURCE_UNTIL.clear();
  _BROKEN_SOURCE_UNTIL.set(key, Date.now() + 6 * 3600_000);
  return true;
}

export function isBrokenStreamSource({ tmdbId = "", mtype = "movie", season = 1, episode = 1, source = "" } = {}) {
  const tid = String(tmdbId || "").trim();
  const src = String(source || "").trim().toLowerCase();
  if (!tid || !src) return false;
  const key = `${mtype === "tv" ? "tv" : "movie"}:${tid}:${Number(season || 1)}:${Number(episode || 1)}:${src}`;
  const until = Number(_BROKEN_SOURCE_UNTIL.get(key) || 0);
  if (until > Date.now()) return true;
  if (until) _BROKEN_SOURCE_UNTIL.delete(key);
  return false;
}

function fnv1aBucket(key, buckets = 64) {
  let h = 0x811c9dc5;
  const bytes = new TextEncoder().encode(key);
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % buckets;
}

function b64UrlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64UrlDecode(sid) {
  const norm = String(sid || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm + "=".repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function inferStreamReferer(u) {
  if (!u || u.includes("hakunaymatata.com") || u.includes("twimg.com") || u.includes("okcdn.ru")) return "";
  if (u.includes("diziyou.love")) return "https://www.diziyou.love/";
  if (u.includes("ksdpictures.")) return "https://ksdpictures.site/";
  if (u.includes("filmizle.in") || u.includes("monacesfofestom") || /newmoviescenas\d*\.shop/i.test(u)) return "https://player.filmizle.in/";
  if (u.includes("vixsrc.") || u.includes("vix-content.") || u.includes("blackpuma")) return "https://vixsrc.to/";
  if (u.includes("planetaryodyssey.") || u.includes("vidzee.") || u.includes("rezesubs.")) return "https://player.vidzee.wtf/";
  if (u.includes("mntplayer.com")) return "https://vod.mntplayer.com:8443/";
  if (u.includes("pilavyer")) return "https://pilavyerplay.top/";
  if (/ddizimag\d*\./i.test(u)) return "https://ddizimag2.icu/";
  if (u.includes("cizgimax.online")) return "https://cizgimax.online/";
  if (u.includes("sibnet.ru")) return "https://video.sibnet.ru/";
  if (u.includes("cizgivedizi.org") || u.includes("cizgivedizi.net")) return "https://cizgivedizi.org/";
  if (u.includes("turkcecizgifilmarsivi.online")) return "https://turkcecizgifilmarsivi.online/";
  if (u.includes("streamruby.net") || u.includes("nuvorel.top")) return "https://nuvorel.top/";
  if (u.includes("pixeldrain.com")) return "https://pixeldrain.com/";
  if (u.includes("roketdizi.life")) return "https://roketdizi.life/";
  if (u.includes("webteizle.")) return "https://webteizle.info/";
  if (u.includes("filmmodu.cafe")) return "https://www.filmmodu.cafe/";
  if (u.includes("imgsapi.pro") || u.includes("ytenconline.xyz") || u.includes("filmmodu.")) return "https://www.filmmodu.one/";
  if (u.includes("dragonballzfans") || u.includes("hexa.su")) return "https://hexa.su/";
  if (u.includes("filmboom")) return "https://filmboom.top/";
  if (u.includes("tau-video") || u.includes("irtau1.") || u.includes("niko-")) return "https://tau-video.xyz/";
  if (u.includes("fastplay.") || u.includes(".cfd/")) {
    return u.includes("ag2m5.cfd") ? "https://x.ag2m5.cfd/" : "https://fastplay.mom/";
  }
  if (u.includes("uk-traffic-") || u.includes("cdn77s.com")) return "https://x.ag2m5.cfd/";
  if (u.includes("molystream") || u.includes("/sheila_")) return "https://dbx.molystream.org/";
  if (u.includes("hdfilmcehennemi.nl")) return "https://www.hdfilmcehennemi.nl/";
  if ((u.includes("cdnimages") && u.includes("/hls/")) || u.includes("playmix.uno") || u.includes("hdfilmcehennemi") || u.includes("rapidrame.")) return "https://www.hdfilmcehennemi.land/";
  if (u.includes("fullhdfilmizlesene")) return "https://www.fullhdfilmizlesene.now/";
  if (u.includes("dizibox")) return "https://www.dizibox.live/";
  if (u.includes("cdnimg") || u.includes("rapidvid") || /https:\/\/s\d+\.[^/]+\.shop\//.test(u)) return "https://rapidvid.org/";
  if (u.includes("makesomthingup") || u.includes("centralodsseyproud") || u.includes("/r6/")) return "https://one.makesomthingup.click/";
  if (u.includes("duhnet.tv") || u.includes("kanald.com.tr")) return "https://www.kanald.com.tr/";
  if (u.includes("daioncdn.net/startv")) return "https://www.startv.com.tr/";
  if (u.includes("daioncdn.net/ntv")) return "https://www.ntv.com.tr/";
  if (u.includes("daioncdn.net/halktv")) return "https://halktv.com.tr/";
  if (u.includes("ercdn.net")) {
    if (u.includes("showtv")) return "https://www.showtv.com.tr/";
    if (u.includes("haberturk")) return "https://www.haberturk.com/";
    if (u.includes("bloomberght")) return "https://www.bloomberght.com/";
    return "https://www.ercdn.net/";
  }
  if (u.includes("sprintcdn") || u.includes("r66nv9ed") || u.includes("owphbf24") || u.includes("filemoon") || u.includes("byse")) return "https://filemoon.sx/";
  if (u.includes("vmeas.") || u.includes("vidmoly") || u.includes("vmnow") || u.includes("vmpx") || u.includes("vmbox") || u.includes("vmget")) return "https://vidmoly.biz/";
  if (u.includes("tmgrup.com.tr") || u.includes("atv.com.tr")) return "https://www.atv.com.tr/";
  if (u.includes("radyotvonline.")) return "https://www.radyotvonline.com/";
  if (u.includes("trt.com.tr") || u.includes("trtizle.") || u.includes("trthaber")) return "https://www.trtizle.com/";
  if (u.includes("ensonhaber.com")) return "https://www.ensonhaber.com/";
  if (u.includes("powerapp.com.tr")) return "https://www.powerapp.com.tr/";
  if (u.includes("cdnvideo11.") || u.includes("streamingcdn5.") || u.includes("kisskh.")) return "https://kisskh.co/";
  if (u.includes("vixolity.com") || u.includes("storagegridlink.top")) return "https://pl.vixolity.com/";
  if (u.includes("vidlink.pro")) return "https://vidlink.pro/";
  if (["vidmoly.", "vmbox.", "vmnow.", "vmpx.", "vmget."].some((d) => u.includes(d))) return "https://vidmoly.biz/";
  return "";
}

export function isPublicHttpUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  let host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  host = host.replace(/\.+$/, "");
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
    if (!Number.isNaN(firstHex)) {
      if ((firstHex & 0xfe00) === 0xfc00) return false;
      if ((firstHex & 0xffc0) === 0xfe80) return false;
      if ((firstHex & 0xff00) === 0xff00) return false;
    }
    return false;
  }
  if (!host.includes(".")) return false;
  return true;
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const _hmacKeyCache = new Map();
const _derivedSecretCache = new Map();
async function importEdgeHmacKey(secretStr, usage = "sign") {
  const s = String(secretStr || "").trim();
  if (!s) return null;
  const cacheKey = `${s}:${usage}`;
  if (_hmacKeyCache.has(cacheKey)) return _hmacKeyCache.get(cacheKey);
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(s), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
  if (_hmacKeyCache.size >= 16) _hmacKeyCache.clear();
  _hmacKeyCache.set(cacheKey, k);
  return k;
}

async function deriveEdgeFallbackProxySecret(env) {
  for (const k of ["VORTEX_SECRET", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_TOKEN", "REDIS_URL"]) {
    const cand = String(env?.[k] || "").trim();
    if (cand.length >= 24) {
      if (_derivedSecretCache.has(cand)) return _derivedSecretCache.get(cand);
      const key = await importEdgeHmacKey(cand, "sign");
      if (!key) continue;
      const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("watchlivo-shared-secret-v4:PROXY_SECRET"));
      const derived = Array.from(new Uint8Array(mac)).slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
      if (_derivedSecretCache.size >= 8) _derivedSecretCache.clear();
      _derivedSecretCache.set(cand, derived);
      return derived;
    }
  }
  return "";
}

async function getEdgeProxyCryptoKeys(env) {
  const secrets = [];
  const explicit = String(env?.PROXY_SECRET || "").trim();
  if (explicit.length >= 16) secrets.push(explicit);
  const derived = await deriveEdgeFallbackProxySecret(env);
  if (derived && !secrets.includes(derived)) secrets.push(derived);
  const rawFallback = String(env?.PROXY_SECRET || env?.VORTEX_SECRET || "").trim();
  if (rawFallback && !secrets.includes(rawFallback)) secrets.push(rawFallback);
  const keys = [];
  for (const s of secrets) {
    const k = await importEdgeHmacKey(s, "sign");
    if (k) keys.push(k);
  }
  return keys;
}

function getQuantizedProxyExp() {
  // Quantize to 1-hour boundaries (always 6-7h valid) so all room peers share deterministic segment URLs & edge cache entries.
  return Math.ceil((Math.floor(Date.now() / 1000) + 21600) / 3600) * 3600;
}

const _SIG_ENCODER = new TextEncoder();

function getUrlDirPrefix(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    const p = u.pathname || "/";
    const idx = p.lastIndexOf("/");
    const dir = idx >= 0 ? p.slice(0, idx + 1) : "/";
    return `${u.origin}${dir}`;
  } catch {
    return "";
  }
}

async function signProxySigWithKey(targetUrl, ref, key, exp) {
  if (!key) return "";
  const mac = await crypto.subtle.sign("HMAC", key, _SIG_ENCODER.encode(`${targetUrl}|${ref || ""}|${exp}`));
  const u8 = new Uint8Array(mac);
  let hex = "";
  for (let i = 0; i < 12; i++) hex += u8[i].toString(16).padStart(2, "0");
  return `${hex}.${exp}`;
}

async function signPrefixSigWithKey(dirPrefix, ref, key, exp) {
  if (!key || !dirPrefix) return "";
  const mac = await crypto.subtle.sign("HMAC", key, _SIG_ENCODER.encode(`p1|${dirPrefix}|${ref || ""}|${exp}`));
  const u8 = new Uint8Array(mac);
  let hex = "";
  for (let i = 0; i < 12; i++) hex += u8[i].toString(16).padStart(2, "0");
  return `p1.${hex}.${exp}`;
}

export async function signProxySig(targetUrl, ref, env) {
  const keys = await getEdgeProxyCryptoKeys(env);
  if (!keys.length) return "";
  return await signProxySigWithKey(targetUrl, ref, keys[0], getQuantizedProxyExp());
}

export async function verifyProxySig(targetUrl, ref, sig, env) {
  if (!targetUrl || !sig || typeof sig !== "string") return false;
  const parts = sig.split(".");
  let isPrefix = false;
  let hex = "";
  let expRaw = "";
  if (parts.length === 2) {
    [hex, expRaw] = parts;
  } else if (parts.length === 3 && parts[0] === "p1") {
    isPrefix = true;
    [, hex, expRaw] = parts;
  } else {
    return false;
  }
  if (!/^[a-f0-9]{24}$/.test(hex) || !/^\d{9,12}$/.test(expRaw)) return false;
  if (parseInt(expRaw, 10) < Math.floor(Date.now() / 1000)) return false;
  const keys = await getEdgeProxyCryptoKeys(env);
  if (!keys.length) return false;
  let payload = "";
  if (isPrefix) {
    const dirPrefix = getUrlDirPrefix(targetUrl);
    if (!dirPrefix) return false;
    payload = `p1|${dirPrefix}|${ref || ""}|${expRaw}`;
  } else {
    payload = `${targetUrl}|${ref || ""}|${expRaw}`;
  }
  const msg = _SIG_ENCODER.encode(payload);
  for (const key of keys) {
    const mac = await crypto.subtle.sign("HMAC", key, msg);
    const u8 = new Uint8Array(mac);
    let expectedHex = "";
    for (let i = 0; i < 12; i++) expectedHex += u8[i].toString(16).padStart(2, "0");
    if (timingSafeEqualStr(hex, expectedHex)) return true;
  }
  return false;
}

const GREEK_MIRROR_RE = /^(alpha|beta|gamma|delta|epsilon)\.([0-9a-f]{10,}\.[a-z]{2,8})$/i;
const GREEK_MIRROR_POOL = ["gamma", "beta", "alpha", "epsilon", "delta"];
const _deadGreekPrefixUntil = new Map();

export function resetGreekMirrorHealth() {
  _deadGreekPrefixUntil.clear();
}

function buildGreekMirrorCandidates(targetUrl) {
  let u;
  try { u = new URL(targetUrl); } catch { return null; }
  const m = u.hostname.match(GREEK_MIRROR_RE);
  if (!m) return null;
  const origPrefix = m[1].toLowerCase();
  const baseDomain = m[2].toLowerCase();
  const now = Date.now();
  const healthy = [];
  const dead = [];
  const ordered = [origPrefix, ...GREEK_MIRROR_POOL.filter((p) => p !== origPrefix)];
  for (const p of ordered) {
    if (Number(_deadGreekPrefixUntil.get(p) || 0) > now) dead.push(p);
    else healthy.push(p);
  }
  return [...healthy, ...dead].map((prefix) => {
    const cu = new URL(u.toString());
    cu.hostname = `${prefix}.${baseDomain}`;
    return { prefix, url: cu.toString() };
  });
}

async function fetchOneAttempt(targetUrl, curHeaders, timeoutMs, cfOpts, headersOnlyTimeout, method) {
  if (!isPublicHttpUrl(targetUrl)) throw new Error("Blocked redirect target");
  const extSig = cfOpts?.signal;
  if (extSig?.aborted) throw extSig.reason || new DOMException("Aborted", "AbortError");
  let cleanCf = null;
  if (cfOpts && typeof cfOpts === "object") {
    const { signal: _ignoredSignal, ...restCf } = cfOpts;
    if (Object.keys(restCf).length > 0) cleanCf = restCf;
  }
  let ac = null;
  let timer = null;
  let sig;
  if (headersOnlyTimeout) {
    ac = new AbortController();
    timer = setTimeout(() => ac.abort(new DOMException("Connect timeout", "TimeoutError")), timeoutMs);
    sig = ac.signal;
  } else {
    sig = AbortSignal.timeout(timeoutMs);
  }
  let linkCleanup = null;
  if (extSig) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
      sig = AbortSignal.any([sig, extSig]);
    } else {
      const linkAc = new AbortController();
      const baseSig = sig;
      const onBaseAbort = () => linkAc.abort(baseSig.reason);
      const onExtAbort = () => linkAc.abort(extSig.reason);
      if (baseSig.aborted) linkAc.abort(baseSig.reason);
      else if (extSig.aborted) linkAc.abort(extSig.reason);
      else {
        baseSig.addEventListener("abort", onBaseAbort, { once: true });
        extSig.addEventListener("abort", onExtAbort, { once: true });
        linkCleanup = () => {
          baseSig.removeEventListener("abort", onBaseAbort);
          extSig.removeEventListener("abort", onExtAbort);
        };
      }
      sig = linkAc.signal;
    }
  }
  const init = { method: method === "HEAD" ? "HEAD" : "GET", headers: curHeaders, redirect: "manual", signal: sig };
  if (cleanCf) init.cf = cleanCf;
  try {
    return await fetch(targetUrl, init);
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (linkCleanup) linkCleanup();
  }
}

async function fetchPublicWithRedirects(initialUrl, headers, maxHops = 4, timeoutMs = 15000, cfOpts = undefined, headersOnlyTimeout = false, method = "GET", subreqRef = null) {
  let curUrl = String(initialUrl || "").trim();
  let curHeaders = headers instanceof Headers ? new Headers(headers) : new Headers(headers || {});
  for (let hop = 0; hop <= maxHops; hop++) {
    if (!isPublicHttpUrl(curUrl)) throw new Error("Blocked redirect target");
    const greekCands = hop > 0 || GREEK_MIRROR_RE.test((() => { try { return new URL(curUrl).hostname; } catch { return ""; } })())
      ? buildGreekMirrorCandidates(curUrl)
      : null;
    let resp;
    if (greekCands && greekCands.length > 1) {
      const perAttemptMs = Math.min(timeoutMs, 6000);
      const DEAD_TTL_MS = 60_000;
      const tryCand = async (cand) => {
        if (subreqRef) subreqRef.count += 1;
        const r = await fetchOneAttempt(cand.url, curHeaders, perAttemptMs, cfOpts, headersOnlyTimeout, method);
        if (r.status < 500 && r.status !== 404) {
          return { ok: true, cand, r };
        }
        if (r.status >= 500) {
          _deadGreekPrefixUntil.set(cand.prefix, Date.now() + DEAD_TTL_MS);
        }
        return { ok: false, cand, r };
      };

      // Hedged race on top 2 mirrors: if primary mirror hangs >550ms (e.g. dead delta 522 timeout), race backup gamma/beta immediately!
      let lastResp = null;
      let lastErr = null;
      const c0 = greekCands[0];
      const c1 = greekCands[1];
      let p0Settled = false;
      const p0 = tryCand(c0)
        .then((res) => { p0Settled = true; return res; })
        .catch((err) => { p0Settled = true; _deadGreekPrefixUntil.set(c0.prefix, Date.now() + DEAD_TTL_MS); return { ok: false, cand: c0, err }; });

      let hedgeTimer = null;
      let p1 = null;
      const firstHit = await new Promise((resolve) => {
        let resolved = false;
        let pending = 1;
        const finishWith = (winner) => {
          if (resolved) {
            if (winner?.r) winner.r.body?.cancel?.().catch?.(() => {});
            return;
          }
          resolved = true;
          if (hedgeTimer !== null) clearTimeout(hedgeTimer);
          resolve(winner);
        };
        const onOutcome = (res, isPrimary) => {
          if (resolved) {
            res?.r?.body?.cancel?.().catch?.(() => {});
            return;
          }
          pending -= 1;
          if (res?.ok) {
            if (!isPrimary && !p0Settled) {
              _deadGreekPrefixUntil.set(c0.prefix, Date.now() + DEAD_TTL_MS);
            }
            finishWith(res);
            return;
          }
          if (res?.r) {
            if (lastResp) lastResp.body?.cancel?.();
            lastResp = res.r;
          }
          if (res?.err) lastErr = res.err;
          if (isPrimary && !p1 && c1) {
            // Primary failed fast (e.g. immediate 522) -> fire backup immediately without waiting for hedge timer
            if (hedgeTimer !== null) { clearTimeout(hedgeTimer); hedgeTimer = null; }
            pending += 1;
            p1 = tryCand(c1)
              .catch((err) => { _deadGreekPrefixUntil.set(c1.prefix, Date.now() + DEAD_TTL_MS); return { ok: false, cand: c1, err }; });
            p1.then((r1) => onOutcome(r1, false));
            return;
          }
          if (pending <= 0) finishWith(null);
        };
        p0.then((r0) => onOutcome(r0, true));
        hedgeTimer = setTimeout(() => {
          hedgeTimer = null;
          if (resolved || p1 || !c1) return;
          pending += 1;
          p1 = tryCand(c1)
            .catch((err) => { _deadGreekPrefixUntil.set(c1.prefix, Date.now() + DEAD_TTL_MS); return { ok: false, cand: c1, err }; });
          p1.then((r1) => onOutcome(r1, false));
        }, 550);
      });

      if (firstHit?.ok) {
        curUrl = firstHit.cand.url;
        resp = firstHit.r;
      } else {
        for (let gi = 2; gi < Math.min(greekCands.length, 4); gi++) {
          const cand = greekCands[gi];
          try {
            const res = await tryCand(cand);
            if (res.ok) {
              curUrl = cand.url;
              resp = res.r;
              break;
            }
            if (lastResp) lastResp.body?.cancel?.();
            lastResp = res.r;
          } catch (err) {
            _deadGreekPrefixUntil.set(cand.prefix, Date.now() + DEAD_TTL_MS);
            lastErr = err;
          }
        }
      }
      if (!resp) {
        if (lastResp) resp = lastResp;
        else throw (lastErr || new Error("Greek mirror failover exhausted"));
      } else if (lastResp && lastResp !== resp) {
        lastResp.body?.cancel?.();
      }
    } else {
      if (subreqRef) subreqRef.count += 1;
      resp = await fetchOneAttempt(curUrl, curHeaders, timeoutMs, cfOpts, headersOnlyTimeout, method);
    }
    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const loc = resp.headers.get("Location");
      if (!loc) return { resp, finalUrl: curUrl };
      resp.body?.cancel?.();
      const nextUrl = new URL(loc, curUrl).toString();
      try {
        if (new URL(nextUrl).origin !== new URL(curUrl).origin) {
          curHeaders.delete("Origin");
        }
      } catch {}
      curUrl = nextUrl;
      continue;
    }
    return { resp, finalUrl: curUrl };
  }
  throw new Error("Too many redirects");
}

const OFFLOAD_PROXY_ORIGIN = "https://watchlivo-stream-proxy.watchlivo-edge.workers.dev";
const OFFLOAD_BYPASS_HOSTS = [
  "hakunaymatata.com", "vidmoly.", "vmbox.", "vmnow.", "vmpx.", "vmget.", "vmeas.",
  "sprintcdn", "r66nv9ed", "owphbf24", "filemoon.", "byse",
  "webteizle.", "dizibox.", "sezonlukdizi.", "diziyou.", "ksdpictures.",
  "hdfilmcehennemi.", "fullhdfilmizlesene.", "rapidrame.", "rapidvid.", "cdnimg",
  "filmizle.in", "monacesfofestom", "vixsrc.", "vix-content.", "blackpuma", "twimg.com",
  "ag2m5.cfd", "uk-traffic-", "fastplay.",
  "radyotvonline.com", "radyotvonline.net", "nexa.mov", "dplayer", "playmix.",
  "makesomthingup.", "cdnimages.", "ercdn.net", "daioncdn.net",
  "dragonballzfans", "molystream.org", "irtau1.", "tau-video.", "niko-", "lightspeed.st",
  "pilavyer", "ddizimag.", "imgsapi.pro", "ytenconline.xyz", "filmmodu.",
  "bright67.", "centralodsseyproud", "5d06cffcf9563c", "gamma.",
  "planetaryodyssey.xyz", "vidzee.wtf", "rezesubs.com",
  "mntplayer.com", "dizipal1.rest", "cizgimax.online", "okcdn.ru", "dzen.ru", "fpgvjbo5k8c8rd.org",
  "streamruby.net", "nuvorel.top", "pixeldrain.com", "sibnet.ru",
  "drive.usercontent.google.com", "googleusercontent.com",
];

function isLocalBypassProxyTarget(targetHost, targetUrl, cleanRef) {
  return (targetHost ? OFFLOAD_BYPASS_HOSTS.some((h) => h.endsWith(".") ? targetHost.includes(h) : (targetHost === h || targetHost.endsWith(`.${h}`) || targetHost.includes(h))) : false)
    || targetUrl.includes("/sheila_")
    || targetUrl.includes("/file/tau-video/")
    || String(cleanRef || "").includes("molystream.org")
    || String(cleanRef || "").includes("tau-video.xyz")
    || String(cleanRef || "").includes("filmmodu.")
    || String(cleanRef || "").includes("filmizle.in")
    || String(cleanRef || "").includes("vixsrc.")
    || String(cleanRef || "").includes("vidzee.wtf")
    || String(cleanRef || "").includes("mntplayer.com")
    || String(cleanRef || "").includes("cizgimax.online")
    || String(cleanRef || "").includes("fpgvjbo5k8c8rd.org")
    || String(cleanRef || "").includes("diziyou.")
    || String(cleanRef || "").includes("ksdpictures.")
    || String(cleanRef || "").includes("rapidvid.")
    || String(cleanRef || "").includes("byse")
    || String(cleanRef || "").includes("sezonlukdizi.")
    || String(cleanRef || "").includes("sibnet.ru")
    || targetHost === "video.cizgivedizi.org"
    || targetHost === "video.cizgivedizi.net"
    || String(cleanRef || "").includes("cizgivedizi.org")
    || String(cleanRef || "").includes("cizgivedizi.net")
    || /^s\d+\.[a-z0-9-]+\.shop$/i.test(targetHost);
}

async function buildSignedProxyPath(targetUrl, ref, ext, env, signCtx = null) {
  const cleanRef = ref !== undefined ? ref : inferStreamReferer(targetUrl);
  let targetHost = "";
  let dirPrefix = "";
  try {
    const uObj = new URL(targetUrl);
    targetHost = uObj.hostname.toLowerCase();
    const p = uObj.pathname || "/";
    const idx = p.lastIndexOf("/");
    dirPrefix = `${uObj.origin}${idx >= 0 ? p.slice(0, idx + 1) : "/"}`;
  } catch {}
  let useLocal;
  if (signCtx?.localHostCache && targetHost && !targetUrl.includes("/sheila_") && !targetUrl.includes("/file/tau-video/")) {
    const cacheKey = `${targetHost}|${cleanRef || ""}`;
    if (signCtx.localHostCache.has(cacheKey)) {
      useLocal = signCtx.localHostCache.get(cacheKey);
    } else {
      useLocal = isLocalBypassProxyTarget(targetHost, targetUrl, cleanRef);
      signCtx.localHostCache.set(cacheKey, useLocal);
    }
  } else {
    useLocal = isLocalBypassProxyTarget(targetHost, targetUrl, cleanRef);
  }

  let sig = "";
  if (useLocal && signCtx?.key && signCtx?.prefixSigs && dirPrefix) {
    // Prefix-scoped HMAC (p1.<hex>.<exp>) signs 1 time per directory instead of 5,072 times per playlist -> 5,000x lower Worker CPU!
    const pKey = `${dirPrefix}|${cleanRef || ""}`;
    sig = signCtx.prefixSigs.get(pKey) || "";
    if (!sig) {
      sig = await signPrefixSigWithKey(dirPrefix, cleanRef, signCtx.key, signCtx.exp);
      signCtx.prefixSigs.set(pKey, sig);
    }
  } else if (signCtx?.key) {
    sig = await signProxySigWithKey(targetUrl, cleanRef, signCtx.key, signCtx.exp);
  } else {
    sig = await signProxySig(targetUrl, cleanRef, env);
  }

  const base = useLocal ? "" : OFFLOAD_PROXY_ORIGIN;
  const extEnc = encodeURIComponent(ext || ".ts");
  const refPart = cleanRef ? `&referer=${encodeURIComponent(cleanRef)}` : "";
  const cvdPart = signCtx?.cvdKey ? `&cvd_k=${encodeURIComponent(signCtx.cvdKey)}` : "";
  return `${base}/api/rave/stream-proxy?url=${encodeURIComponent(targetUrl)}&sig=${sig}&ext=${extEnc}${refPart}${cvdPart}`;
}

export async function buildSignedStreamPath(targetUrl, ref, extraParams = {}, env = null, signCtx = null) {
  const cleanRef = String(ref || "").trim();
  let sig = "";
  if (signCtx?.key) {
    sig = await signProxySigWithKey(targetUrl, cleanRef, signCtx.key, signCtx.exp);
  } else {
    sig = await signProxySig(targetUrl, cleanRef, env);
  }
  const qp = [];
  if (extraParams && typeof extraParams === "object") {
    for (const [k, v] of Object.entries(extraParams)) {
      if (k === "proxy_segs" || k === "ext") continue;
      if (v !== undefined && v !== null && v !== "") {
        qp.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
      }
    }
  }
  qp.push(`sid=${b64UrlEncode(targetUrl)}`);
  if (cleanRef) qp.push(`ref=${b64UrlEncode(cleanRef)}`);
  if (sig) qp.push(`sig=${sig}`);
  if (extraParams?.proxy_segs) qp.push(`proxy_segs=${encodeURIComponent(String(extraParams.proxy_segs))}`);
  qp.push(`ext=${encodeURIComponent(String(extraParams?.ext || ".m3u8"))}`);
  return `/api/rave/stream?${qp.join("&")}`;
}

export async function buildSignedSubtitlePath(targetUrl, ref = "", extraParams = {}, env = null, signCtx = null) {
  const cleanRef = String(ref || "").trim();
  const effRef = cleanRef || inferStreamReferer(targetUrl);
  let sig = "";
  if (signCtx?.key) {
    sig = await signProxySigWithKey(targetUrl, effRef, signCtx.key, signCtx.exp);
  } else {
    sig = await signProxySig(targetUrl, effRef, env);
  }
  const qp = [`url=${encodeURIComponent(targetUrl)}`];
  if (cleanRef) qp.push(`ref=${b64UrlEncode(cleanRef)}`);
  if (extraParams && typeof extraParams === "object") {
    for (const [k, v] of Object.entries(extraParams)) {
      if (v !== undefined && v !== null && v !== "") {
        qp.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
      }
    }
  }
  if (sig) qp.push(`sig=${sig}`);
  return `/api/rave/subtitle.vtt?${qp.join("&")}`;
}

export async function signSubtitleTracks(tracks, env = null, signCtx = null) {
  if (!Array.isArray(tracks) || !tracks.length || !env) return tracks;
  const keyList = signCtx?.key ? null : await getEdgeProxyCryptoKeys(env);
  const ctxObj = signCtx?.key ? signCtx : (keyList?.length ? { key: keyList[0], exp: getQuantizedProxyExp() } : null);
  if (!ctxObj?.key) return tracks;
  return await Promise.all(tracks.map(async (tr) => {
    if (!tr || typeof tr.url !== "string" || !tr.url.startsWith("/api/rave/subtitle.vtt?")) return tr;
    try {
      const uo = new URL(tr.url, "https://watchlivo.local");
      if (uo.searchParams.get("sig")) return tr;
      const target = (uo.searchParams.get("url") || "").trim();
      if (!target) return tr;
      let ref = "";
      const rawRef = (uo.searchParams.get("ref") || "").trim();
      if (rawRef) {
        try {
          const dec = rawRef.startsWith("https://") ? rawRef : b64UrlDecode(rawRef).trim();
          if (dec.startsWith("https://")) ref = dec;
        } catch {}
      }
      const effRef = ref || inferStreamReferer(target);
      const sig = await signProxySigWithKey(target, effRef, ctxObj.key, ctxObj.exp);
      if (!sig) return tr;
      uo.searchParams.set("sig", sig);
      return { ...tr, url: `${uo.pathname}${uo.search}` };
    } catch {
      return tr;
    }
  }));
}

export async function signStreamUrlIfNeeded(rawUrl, env) {
  const s = String(rawUrl || "").trim();
  if (!s.startsWith("/api/rave/stream?") && !s.startsWith("/api/rave/hls-proxy?")) return s;
  try {
    const u = new URL(`https://watchlivo.online${s}`);
    if (u.searchParams.get("sig")) return s;
    let target = (u.searchParams.get("url") || u.searchParams.get("u") || "").trim();
    const sid = (u.searchParams.get("sid") || "").trim();
    if (!target && sid) target = b64UrlDecode(sid);
    if (!target) return s;
    let explicitRef = "";
    const rawRef = (u.searchParams.get("ref") || u.searchParams.get("referer") || "").trim();
    if (rawRef) {
      try {
        const decRef = rawRef.startsWith("https://") ? rawRef : b64UrlDecode(rawRef).trim();
        if (decRef.startsWith("https://")) explicitRef = decRef;
      } catch {}
    }
    const sig = await signProxySig(target, explicitRef, env);
    if (!sig) return s;
    return `${s}&sig=${sig}`;
  } catch {
    return s;
  }
}

async function lookupVaultStream(keys, env, expectedType = "") {
  if (!env?.ASSETS) return null;
  const uniqueKeys = [];
  const seenKeys = new Set();
  const buckets = new Set();
  for (const k of keys) {
    if (!k || seenKeys.has(k)) continue;
    seenKeys.add(k);
    uniqueKeys.push(k);
    buckets.add(fnv1aBucket(k).toString(16).padStart(2, "0"));
  }
  if (!uniqueKeys.length) return null;
  const shardMap = new Map();
  await Promise.all([...buckets].map(async (hex) => {
    try {
      const r = await env.ASSETS.fetch(new Request(`https://assets.local/_edge/streams/b${hex}.json`));
      if (r.ok) shardMap.set(hex, await r.json());
    } catch {}
  }));
  for (const k of uniqueKeys) {
    const hex = fnv1aBucket(k).toString(16).padStart(2, "0");
    const shard = shardMap.get(hex);
    const entry = shard && shard[k];
    if (entry && Array.isArray(entry.streams) && entry.streams.length) {
      if (expectedType && entry.mediaType && entry.mediaType !== expectedType) continue;
      return entry;
    }
  }
  return null;
}

function slugVaultTitle(s) {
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

export function buildVaultTitleSlugKeys({ id = "", title = "", displayTitle = "", originalTitle = "", year = "", mtype = "movie" } = {}) {
  const keys = [];
  const addKey = (k) => {
    if (k && !keys.includes(k)) keys.push(k);
  };
  const cleanId = String(id || "").trim();
  if (cleanId && !/^\d+$/.test(cleanId)) addKey(`id:${cleanId}`);
  if (mtype === "movie") {
    const slugs = [];
    for (const t of [displayTitle, title, originalTitle]) {
      const sl = slugVaultTitle(t);
      if (sl && sl.length >= 2 && !slugs.includes(sl)) slugs.push(sl);
    }
    const yr = String(year || "").trim().slice(0, 4);
    for (const sl of slugs) {
      addKey(`id:fhd-${sl}`);
      if (/^\d{4}$/.test(yr)) addKey(`id:hfnl-${sl}-${yr}`);
      addKey(`id:hfnl-${sl}`);
    }
    if (slugs.length >= 2) {
      addKey(`id:fhd-${slugs[0]}-${slugs[1]}`);
      addKey(`id:fhd-${slugs[1]}-${slugs[0]}`);
    }
  }
  return keys;
}

export async function lookupVaultSubtitlesByTitle(opts, env) {
  const keys = Array.isArray(opts) ? opts : buildVaultTitleSlugKeys(opts);
  if (!keys.length || !env?.ASSETS) return [];
  const entry = await lookupVaultStream(keys, env, opts?.mtype || "");
  if (!entry || !Array.isArray(entry.subs) || !entry.subs.length) return [];
  return await signSubtitleTracks(formatStreamSubTracks(entry.subs), env);
}

function buildEmbedServers() {
  // Foreign popup-ad embed fallbacks (vidlink.pro, vidsrc, 2embed) are permanently disabled to prevent betting/popunder redirects.
  return [];
}

function appendStreamAudParam(streamUrl, audCode) {
  const u = String(streamUrl || "").trim();
  const aud = String(audCode || "").trim().toLowerCase();
  if (!u || !aud || !u.includes("/api/rave/stream")) return u;
  const cleaned = u.replace(/([?&])aud=[^&]*/gi, (_, sep) => (sep === "?" ? "?" : "")).replace(/\?&/, "?").replace(/[?&]$/, "");
  if (cleaned.includes("&ext=.m3u8")) {
    return cleaned.replace("&ext=.m3u8", `&aud=${encodeURIComponent(aud)}&ext=.m3u8`);
  }
  return `${cleaned}${cleaned.includes("?") ? "&" : "?"}aud=${encodeURIComponent(aud)}`;
}

export function buildEdgeAudioTracks(servers, primaryUrl = "", reqOrigLang = "") {
  const list = Array.isArray(servers) ? servers.filter((s) => s && s.url) : [];
  if (!list.length) return [];
  const origCode = (String(reqOrigLang || "").trim().toLowerCase() || "orig");
  const isDualSrv = (s) => {
    const langs = Array.isArray(s.audioLangs) ? s.audioLangs : [];
    if (langs.includes("tr") && langs.some((l) => l && l !== "tr")) return true;
    return /dublaj\s*\+\s*orijinal/i.test(String(s.label || ""));
  };
  const isTrOnlySrv = (s) => {
    const langs = Array.isArray(s.audioLangs) ? s.audioLangs : [];
    if (langs.length) return langs.includes("tr") && !langs.some((l) => l !== "tr");
    return /türkçe\s*dublaj|tr\s*dublaj/i.test(String(s.label || "")) && !/orijinal|altyaz/i.test(String(s.label || ""));
  };
  const isOrigOnlySrv = (s) => {
    const langs = Array.isArray(s.audioLangs) ? s.audioLangs : [];
    if (langs.length) return !langs.includes("tr") && langs.some((l) => Boolean(l));
    return /altyaz|orijinal/i.test(String(s.label || "")) && !/dublaj/i.test(String(s.label || ""));
  };

  const findBestIdx = (pred) => {
    const healthy = list.findIndex((s) => !s.broken && pred(s));
    return healthy >= 0 ? healthy : list.findIndex(pred);
  };
  const dualIdx = findBestIdx(isDualSrv);
  const trOnlyIdx = findBestIdx(isTrOnlySrv);
  const origOnlyIdx = findBestIdx(isOrigOnlySrv);
  const dualSrv = dualIdx >= 0 ? list[dualIdx] : null;
  const trOnlySrv = trOnlyIdx >= 0 ? list[trOnlyIdx] : null;
  const origOnlySrv = origOnlyIdx >= 0 ? list[origOnlyIdx] : null;
  const preferSplitPair = Boolean(
    trOnlySrv && origOnlySrv && (dualIdx < 0 || Math.min(trOnlyIdx, origOnlyIdx) < dualIdx)
  );
  const preferTrWithDualOrig = Boolean(
    trOnlySrv && dualSrv && !origOnlySrv && trOnlyIdx < dualIdx
  );

  if (preferTrWithDualOrig) {
    const dualLangs = Array.isArray(dualSrv.audioLangs) ? dualSrv.audioLangs : [];
    const nonTrLang = dualLangs.find((l) => l && l !== "tr") || origCode;
    const origLabel = nonTrLang === "en" ? "🇬🇧 İngilizce (Orijinal Ses · 1080p)" : "🎬 Orijinal Ses (1080p HD)";
    return [
      {
        id: "tr-dub",
        lang: "tr",
        targetLang: "tr",
        audioLang: "tr",
        label: "🇹🇷 Türkçe (Stüdyo Dublaj · 1080p)",
        mode: "stream",
        source: trOnlySrv.source || "",
        url: appendStreamAudParam(trOnlySrv.url, "tr"),
      },
      {
        id: "orig",
        lang: "orig",
        targetLang: "orig",
        audioLang: nonTrLang || "orig",
        label: origLabel,
        mode: "stream",
        source: dualSrv.source || "",
        url: appendStreamAudParam(dualSrv.url, "orig"),
      },
    ];
  }

  if (dualSrv && !preferSplitPair) {
    const dualLangs = Array.isArray(dualSrv.audioLangs) ? dualSrv.audioLangs : [];
    const nonTrLang = dualLangs.find((l) => l && l !== "tr") || origCode;
    const origLabel = nonTrLang === "en" ? "🇬🇧 İngilizce (Orijinal Ses · 1080p)" : "🎬 Orijinal Ses (1080p HD)";
    return [
      {
        id: "tr-dub",
        lang: "tr",
        targetLang: "tr",
        audioLang: "tr",
        label: "🇹🇷 Türkçe (Stüdyo Dublaj · 1080p)",
        mode: "stream",
        source: dualSrv.source || "",
        url: appendStreamAudParam(dualSrv.url, "tr"),
      },
      {
        id: "orig",
        lang: "orig",
        targetLang: "orig",
        audioLang: nonTrLang || "orig",
        label: origLabel,
        mode: "stream",
        source: dualSrv.source || "",
        url: appendStreamAudParam(dualSrv.url, "orig"),
      },
    ];
  }

  if (trOnlySrv && origOnlySrv) {
    const nonTrLang = (Array.isArray(origOnlySrv.audioLangs) ? origOnlySrv.audioLangs.find((l) => l && l !== "tr") : "") || origCode;
    const origLabel = nonTrLang === "en" ? "🇬🇧 İngilizce (Orijinal Ses · 1080p)" : "🎬 Orijinal Ses (1080p HD)";
    return [
      {
        id: "tr-dub",
        lang: "tr",
        targetLang: "tr",
        audioLang: "tr",
        label: "🇹🇷 Türkçe (Stüdyo Dublaj · 1080p)",
        mode: "stream",
        source: trOnlySrv.source || "",
        url: appendStreamAudParam(trOnlySrv.url, "tr"),
      },
      {
        id: "orig",
        lang: "orig",
        targetLang: "orig",
        audioLang: nonTrLang || "orig",
        label: origLabel,
        mode: "stream",
        source: origOnlySrv.source || "",
        url: origOnlySrv.url,
      },
    ];
  }

  if (trOnlySrv && !origOnlySrv) {
    const isNativeTr = origCode === "tr";
    return [
      {
        id: isNativeTr ? "tr-orig" : "tr-dub",
        lang: "tr",
        targetLang: "tr",
        audioLang: "tr",
        label: isNativeTr ? "🇹🇷 Türkçe (Orijinal Ses · 1080p)" : "🇹🇷 Türkçe (Stüdyo Dublaj · 1080p)",
        mode: "stream",
        source: trOnlySrv.source || "",
        url: appendStreamAudParam(trOnlySrv.url, "tr"),
      },
    ];
  }

  if (origOnlySrv) {
    const nonTrLang = (Array.isArray(origOnlySrv.audioLangs) ? origOnlySrv.audioLangs.find((l) => l && l !== "tr") : "") || origCode;
    const origLabel = nonTrLang === "en" ? "🇬🇧 İngilizce (Orijinal Ses · 1080p)" : "🎬 Orijinal Ses (1080p HD)";
    return [
      {
        id: "orig",
        lang: "orig",
        targetLang: "orig",
        audioLang: nonTrLang || "orig",
        label: origLabel,
        mode: "stream",
        source: origOnlySrv.source || "",
        url: origOnlySrv.url,
      },
    ];
  }

  const fallbackUrl = primaryUrl || list[0].url;
  return [
    {
      id: "orig",
      lang: "orig",
      targetLang: "orig",
      audioLang: origCode,
      label: origCode === "en" ? "🇬🇧 İngilizce (Orijinal Ses · 1080p)" : "🎬 Orijinal Ses (1080p HD)",
      mode: "stream",
      source: list[0]?.source || "",
      url: fallbackUrl,
    },
  ];
}

async function enrichMissingResolveSubtitles({ tmdbId = "", imdbId = "", mtype = "movie", s = 1, e = 1, origLang = "", existingSubs = [], env = null }) {
  const cur = Array.isArray(existingSubs) ? [...existingSubs] : [];
  if (cur.some((x) => String(x?.lang || "").toLowerCase().startsWith("tr") && !/sinemacc|vidzee/i.test(String(x?.source || "")))) return cur;
  const tid = String(tmdbId || "").trim();
  let iid = String(imdbId || "").trim();
  if (!/^\d+$/.test(tid) && !/^tt\d{5,10}$/i.test(iid)) return cur;

  const mergeAndSignSubs = async (extra) => {
    const merged = [...cur];
    const seenU = new Set(merged.map((x) => String(x?.url || "").trim()).filter(Boolean));
    for (const item of (Array.isArray(extra) ? extra : [])) {
      const u = String(item?.url || "").trim();
      if (!u || seenU.has(u)) continue;
      seenU.add(u);
      merged.push(item);
    }
    const langRank = (x) => {
      const l = String(x?.lang || "").toLowerCase();
      if (l.startsWith("tr")) return 0;
      if (l.startsWith("en")) return 1;
      return 2;
    };
    merged.sort((a, b) => langRank(a) - langRank(b));
    return await signSubtitleTracks(merged, env);
  };

  try {
    if (env?.WATCHLIVO_KV) {
      const kvKey = `subs:v6:${mtype}:${tid || iid}:${s}:${e}`;
      const cached = await env.WATCHLIVO_KV.get(kvKey, "json").catch(() => null);
      if (cached && Array.isArray(cached.subtitleTracks) && cached.subtitleTracks.length) {
        return await mergeAndSignSubs(cached.subtitleTracks);
      }
    }

    if (!iid && /^\d+$/.test(tid)) {
      const mapKey = `tmdb:imdb:${mtype}:${tid}`;
      if (env?.WATCHLIVO_KV) {
        const cachedImdb = await env.WATCHLIVO_KV.get(mapKey, "text").catch(() => null);
        if (cachedImdb && /^tt\d{5,10}$/i.test(String(cachedImdb).trim())) {
          iid = String(cachedImdb).trim();
        }
      }
      if (!iid) {
        const apiKey = String(env?.TMDB_API_KEY || DEFAULT_TMDB_KEY).trim();
        const extR = await fetch(
          `https://api.themoviedb.org/3/${mtype}/${tid}/external_ids?api_key=${encodeURIComponent(apiKey)}`,
          { signal: AbortSignal.timeout(2800) }
        ).catch(() => null);
        if (extR?.ok) {
          const extJ = await extR.json().catch(() => null);
          if (extJ?.imdb_id && /^tt\d{5,10}$/i.test(String(extJ.imdb_id).trim())) {
            iid = String(extJ.imdb_id).trim();
            if (env?.WATCHLIVO_KV) {
              await env.WATCHLIVO_KV.put(mapKey, iid, { expirationTtl: 604800 }).catch(() => {});
            }
          }
        } else {
          extR?.body?.cancel?.();
        }
      }
    }
    if (!iid) return cur;

    const stremioUrl = mtype === "tv"
      ? `https://opensubtitles-v3.strem.io/subtitles/series/${encodeURIComponent(iid)}:${s}:${e}.json`
      : `https://opensubtitles-v3.strem.io/subtitles/movie/${encodeURIComponent(iid)}.json`;
    const stR = await fetch(stremioUrl, {
      headers: { "User-Agent": UA_CHROME },
      signal: AbortSignal.timeout(3800),
    }).catch(() => null);
    if (!stR?.ok) {
      stR?.body?.cancel?.();
      return cur;
    }
    const stJ = await stR.json().catch(() => null);
    const rawSubs = Array.isArray(stJ?.subtitles) ? stJ.subtitles : [];
    if (!rawSubs.length) return cur;

    const scoreCandidate = (it) => {
      let sc = 0;
      const fn = String(it?.subtitleFileName || it?.movieReleaseName || "").toLowerCase();
      const fmt = String(it?.releaseFormat || "").toLowerCase();
      const fps = Number(it?.fpsMilli || 0) > 0 ? Number(it.fpsMilli) / 1000 : Number(it?.SubFPS || 0);
      if (/\b(?:forced|foreign[\s._-]*only|trailer|sample|cd\s*1|cd\s*2)\b|\b25\s*fps\b|\bpal\b/i.test(fn)) sc -= 80;
      if (/(?:web[-.]?dl|webrip|\bweb\b|amzn|nf\b|dsnp|bluray|bdrip)/i.test(`${fmt} ${fn}`)) sc += 30;
      if (fps >= 23.9 && fps <= 24.05) sc += 14;
      else if (fps >= 24.9 && fps <= 25.1) sc -= 26;
      return sc;
    };

    const trCands = [];
    const enCands = [];
    const seenRaw = new Set();
    for (const it of rawSubs) {
      const rawU = String(it?.url || "").trim();
      if (!rawU || !isPublicHttpUrl(rawU) || seenRaw.has(rawU)) continue;
      const lRaw = String(it?.lang || "").trim().toLowerCase();
      let normLang = "";
      if (lRaw === "tr" || lRaw === "tur" || lRaw === "turkish") normLang = "tr";
      else if (lRaw === "en" || lRaw === "eng" || lRaw === "english") normLang = "en";
      if (!normLang) continue;
      seenRaw.add(rawU);
      const entry = { rawU, sc: scoreCandidate(it) };
      if (normLang === "tr") trCands.push(entry);
      else enCands.push(entry);
    }

    trCands.sort((a, b) => b.sc - a.sc);
    enCands.sort((a, b) => b.sc - a.sc);
    const topTr = trCands.slice(0, 4);
    const topEn = enCands.slice(0, 2);
    if (!topTr.length && !topEn.length) return cur;

    const built = [];
    for (let i = 0; i < topTr.length; i++) {
      built.push({
        id: `os-tr-${i + 1}`,
        lang: "tr",
        label: `🇹🇷 Türkçe (Seçenek ${i + 1})`,
        url: await buildSignedSubtitlePath(topTr[i].rawU, "", { lang: "tr", mt: mtype }, env),
        source: "opensubtitles",
      });
    }
    if (!topTr.length && topEn.length && String(origLang || "").toLowerCase() !== "tr") {
      built.push({
        id: "os-tr-auto",
        lang: "tr",
        label: "🇹🇷 Türkçe (Otomatik Çeviri)",
        url: await buildSignedSubtitlePath(topEn[0].rawU, "", { lang: "tr", translate: "tr", mt: mtype }, env),
        source: "auto-translate",
      });
    }
    for (let i = 0; i < topEn.length; i++) {
      built.push({
        id: `os-en-${i + 1}`,
        lang: "en",
        label: `🇬🇧 İngilizce (Seçenek ${i + 1})`,
        url: await buildSignedSubtitlePath(topEn[i].rawU, "", { lang: "en", mt: mtype }, env),
        source: "opensubtitles",
      });
    }
    return await mergeAndSignSubs(built);
  } catch {
    return cur;
  }
}

async function hmacEdgeClientTokenHex(payload, env) {
  const secret = String(env?.PROXY_SECRET || env?.VORTEX_SECRET || env?.ADMIN_SECRET || "").trim();
  if (!secret) return "";
  const key = await importEdgeHmacKey(secret, "sign");
  if (!key) return "";
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

async function verifyEdgeDubClientToken(token, env) {
  const parts = String(token || "").trim().split(".");
  if (parts.length !== 3) return false;
  const [expStr, jti, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || !jti || !sig) return false;
  if (exp < Math.floor(Date.now() / 1000)) return false;
  const expected = await hmacEdgeClientTokenHex(`${expStr}.${jti}`, env);
  if (!expected) return false;
  return timingSafeEqualStr(sig, expected);
}

export async function isEdgeDubOriginAllowed(request, env, requireToken = true) {
  const secSite = (request.headers.get("Sec-Fetch-Site") || "").toLowerCase();
  if (secSite === "cross-site") return false;
  const hostAllowed = (h) =>
    h === "watchlivo.online" || h === "www.watchlivo.online" || h === "localhost" || h === "127.0.0.1";
  const orig = (request.headers.get("Origin") || "").trim();
  if (orig) {
    if (!/^(?:android-app|capacitor|ionic):\/\//i.test(orig)) {
      try {
        if (!hostAllowed(new URL(orig).hostname.toLowerCase())) return false;
      } catch { return false; }
    }
  }
  const ref = (request.headers.get("Referer") || "").trim();
  if (ref) {
    if (!/^(?:android-app|capacitor|ionic):\/\//i.test(ref)) {
      try {
        if (!hostAllowed(new URL(ref).hostname.toLowerCase())) return false;
      } catch { return false; }
    }
  }
  const adminSec = String(env?.ADMIN_SECRET || "").trim();
  const adminHdr = (request.headers.get("X-Admin-Secret") || "").trim();
  if (adminSec && adminHdr && timingSafeEqualStr(adminHdr, adminSec)) {
    return true;
  }
  const tok = (request.headers.get("X-Watchlivo-Token") || "").trim();
  if (tok) {
    return await verifyEdgeDubClientToken(tok, env);
  }
  if (requireToken) return false;
  if (!orig && !ref) {
    const ua = (request.headers.get("User-Agent") || "").toLowerCase();
    if (/(?:bot|crawler|spider|scrapy|curl\/|wget\/|python-urllib|python-requests|httpx|aiohttp|go-http-client|dmca|abuse)/i.test(ua)) {
      return false;
    }
  }
  return true;
}

const _DUB_BLOCKED_CACHE = { ts: 0, set: new Set() };
export async function isBlockedTmdbDub(tmdbId, mtype, env) {
  const tid = String(tmdbId || "").trim();
  if (!tid) return false;
  const now = Date.now();
  if (now - _DUB_BLOCKED_CACHE.ts >= 60_000) {
    let arr = [];
    if (env?.WATCHLIVO_KV) {
      try {
        const v = await env.WATCHLIVO_KV.get("blocked:tmdb_ids", "json");
        if (Array.isArray(v)) arr = v;
      } catch {}
    }
    _DUB_BLOCKED_CACHE.ts = now;
    _DUB_BLOCKED_CACHE.set = new Set(arr.map((x) => String(x || "").trim()).filter(Boolean));
  }
  const mt = mtype === "tv" ? "tv" : "movie";
  return _DUB_BLOCKED_CACHE.set.has(tid) || _DUB_BLOCKED_CACHE.set.has(`${mt}:${tid}`);
}

function parseGenresParam(raw) {
  const s = String(raw || "").trim();
  if (!s) return [];
  if (s.startsWith("[")) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.map((x) => (typeof x === "object" ? x?.id ?? x?.name : x)).filter(Boolean);
    } catch {}
  }
  return s.split(",").map((x) => x.trim()).filter(Boolean).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
}

function hasAnimationGenre(genres) {
  if (!Array.isArray(genres)) return false;
  return genres.some((g) => {
    const val = typeof g === "object" ? (g?.id ?? g?.name ?? "") : g;
    return Number(val) === 16 || /animat|animasyon/i.test(String(val || ""));
  });
}

async function fetchTmdbTrMeta(tmdbId, mtype, env, timeoutMs = 1800) {
  const tid = String(tmdbId || "").trim();
  if (!/^\d+$/.test(tid)) return null;
  const mt = mtype === "tv" ? "tv" : "movie";
  const tmKey = `${mt}:${tid}`;
  const cachedTm = _TMDB_TR_META_CACHE.get(tmKey);
  if (cachedTm && cachedTm.exp > Date.now() && Array.isArray(cachedTm.val?.genres) && (mt !== "tv" || Array.isArray(cachedTm.val?.seasonCounts))) {
    return cachedTm.val;
  }
  try {
    const apiKey = String(env?.TMDB_API_KEY || DEFAULT_TMDB_KEY).trim();
    const tmResp = await fetch(
      `https://api.themoviedb.org/3/${mt}/${tid}?api_key=${encodeURIComponent(apiKey)}&language=tr-TR`,
      { signal: AbortSignal.timeout(timeoutMs) }
    );
    if (!tmResp.ok) {
      tmResp.body?.cancel?.();
      return cachedTm?.val || null;
    }
    const tj = await tmResp.json().catch(() => null);
    if (!tj || typeof tj !== "object") return null;
    const genres = Array.isArray(tj?.genres) ? tj.genres.map((g) => Number(g?.id)).filter((n) => Number.isFinite(n) && n > 0) : [];
    const isAnimation = genres.includes(16);
    const meta = {
      trTitle: String(tj?.title || tj?.name || "").trim(),
      origTitle: String(tj?.original_title || tj?.original_name || "").trim(),
      origLang: String(tj?.original_language || "").trim().toLowerCase(),
      year: String(tj?.release_date || tj?.first_air_date || "").slice(0, 4),
      genres,
      seasonCounts: Array.isArray(tj?.seasons)
        ? tj.seasons.filter((x) => Number(x?.season_number) > 0).map((x) => ({ s: Number(x.season_number), n: Number(x.episode_count) || 0 }))
        : [],
      isAnimation,
      isJaOrAnim: tj?.original_language === "ja" || isAnimation,
    };
    if (_TMDB_TR_META_CACHE.size > 400) _TMDB_TR_META_CACHE.clear();
    _TMDB_TR_META_CACHE.set(tmKey, { val: meta, exp: Date.now() + 86400_000 });
    return meta;
  } catch {
    return cachedTm?.val || null;
  }
}

function buildDubKvKey({ mtype, tmdbId, title, origTitle, id, s, e }) {
  const mt = mtype === "tv" ? "tv" : "movie";
  const slug = String(title || origTitle || id || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "unknown";
  return `dub_v6:${mt}:${tmdbId || slug}:${s}:${e}`;
}

function isVercelVidmolyEmbed(rawUrl) {
  return /^https:\/\/(?:[a-z0-9-]+\.)*(?:vidmoly|vmbox|vmnow|vmpx|vmget)\.[a-z0-9-]+\/(?:embed-|w\/)/i.test(String(rawUrl || "").trim());
}

async function signResolvedStreams(rawCandList, { tmdbId, id, mtype, s, e, env }) {
  const isVmpxCand = (u) => /(?:vmpx\.|vidmoly\.|vmbox\.|vmnow\.|vmget\.)/i.test(String(u || ""));
  const isCfVmpxCand = (u) => /vmpx\./i.test(String(u || "")) && /(?:[?&])asn=(?:132892|13335)\b/i.test(String(u || ""));
  const hasNonVmpx = rawCandList.some((c) => c?.url && isPublicHttpUrl(c.url) && !isVmpxCand(c.url));
  const isBrokenCand = (c) => isBrokenStreamSource({ tmdbId: tmdbId || id, mtype, season: s, episode: e, source: c?.source || "" });
  const candList = (hasNonVmpx ? rawCandList.filter((c) => !isCfVmpxCand(c?.url)) : [...rawCandList])
    .sort((a, b) => (isBrokenCand(a) ? 10 : 0) - (isBrokenCand(b) ? 10 : 0) || (isVmpxCand(a?.url) ? 1 : 0) - (isVmpxCand(b?.url) ? 1 : 0));
  const urls = [];
  const servers = [];
  const keptRaw = [];
  for (const cItem of candList) {
    const rawC = String(cItem?.url || "").trim();
    if (!rawC || !isPublicHttpUrl(rawC)) continue;
    const cIsTsHls = Boolean(cItem?.tsHls && Number(cItem.tsHls.totalBytes) > 0);
    const cIsMp4 = !cIsTsHls && (cItem?.streamType === "mp4" || /\.mp4(\?|$)/i.test(rawC));
    const cRef = cItem.referer || inferStreamReferer(rawC);
    const cProxied = cIsTsHls
      ? await buildSignedStreamPath(rawC, "", {
          tmdbId: tmdbId || id,
          mtype,
          ts_hls: "1",
          sz: String(cItem.tsHls.totalBytes),
          dur: String(cItem.tsHls.durSec || 660),
          ...(cItem.tsHls.patPmtB64 ? { tsp: String(cItem.tsHls.patPmtB64) } : {}),
          ext: ".m3u8",
        }, env)
      : (cIsMp4
          ? await buildSignedProxyPath(rawC, cRef, ".mp4", env, cItem?.cvdKey ? { cvdKey: cItem.cvdKey } : null)
          : await buildSignedStreamPath(
              rawC,
              cRef,
              {
                tmdbId: tmdbId || id,
                mtype,
                proxy_segs: "1",
                ...(isVercelVidmolyEmbed(rawC) ? { vm_v: "1" } : {}),
                ext: ".m3u8",
              },
              env
            ));
    if (!urls.includes(cProxied)) {
      urls.push(cProxied);
      servers.push({
        id: `srv-${servers.length + 1}`,
        label: cItem.label || `📡 Sunucu ${servers.length + 1} · Edge Direct (${cIsMp4 ? "MP4 HD" : "1080p HLS"})`,
        url: cProxied,
        streamType: cIsMp4 ? "mp4" : "hls",
        source: cItem.source || "",
        audioLangs: Array.isArray(cItem.audioLangs) ? cItem.audioLangs : [],
        broken: isBrokenCand(cItem),
      });
      keptRaw.push({
        url: rawC,
        referer: cRef || "",
        label: cItem.label || "",
        streamType: cIsMp4 ? "mp4" : "hls",
        source: cItem.source || "",
        audioLangs: Array.isArray(cItem.audioLangs) ? cItem.audioLangs : [],
        ...(cItem?.cvdKey ? { cvdKey: cItem.cvdKey } : {}),
        ...(cItem.tsHls ? { tsHls: cItem.tsHls } : {}),
      });
    }
  }
  return { urls, servers, keptRaw };
}

function buildDubJsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "X-Watchlivo-Origin": "cf-autonomous-edge",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Frame-Options": "SAMEORIGIN",
    },
  });
}

export async function handleEdgeResolveDub(url, env, ctx = null) {
  const id = (url.searchParams.get("id") || "").trim();
  const rawIdM = id.match(/^tmdb-(?:tv|movie)-(\d+)$/i);
  const tmdbId = (url.searchParams.get("tmdbId") || (rawIdM ? rawIdM[1] : "")).trim();
  const imdbId = (url.searchParams.get("imdbId") || url.searchParams.get("imdb_id") || "").trim();
  const mtype = (url.searchParams.get("type") || url.searchParams.get("mediaType") || url.searchParams.get("mtype") || "movie").trim().toLowerCase() === "tv" ? "tv" : "movie";
  const s = Math.max(1, Number(url.searchParams.get("season") || url.searchParams.get("s") || 1) || 1);
  const e = Math.max(1, Number(url.searchParams.get("episode") || url.searchParams.get("e") || 1) || 1);
  const reqDisplayTitle = (url.searchParams.get("displayTitle") || url.searchParams.get("title") || "").trim();
  const reqTitle = (url.searchParams.get("title") || reqDisplayTitle).trim();
  const reqOrigTitle = (url.searchParams.get("originalTitle") || url.searchParams.get("origTitle") || "").trim();
  const reqYear = (url.searchParams.get("year") || "").trim();
  const reqOrigLang = (url.searchParams.get("origLang") || "").trim().toLowerCase();
  const reqGenres = parseGenresParam(url.searchParams.get("genres"));
  const reqIsAnimParam = url.searchParams.get("isAnimation") === "1" || url.searchParams.get("isAnimation") === "true";
  const excludeSources = (url.searchParams.get("excludeSources") || "").split(",").map((x) => x.trim()).filter(Boolean);
  const bypassCache = url.searchParams.get("refresh") === "1";

  const emptyResp = () => buildDubJsonResp({
    ok: true,
    found: false,
    url: "",
    streamType: "",
    servers: [],
    audioTracks: [],
    subtitleTracks: [],
    pairedHalf: 0,
    pairedDurationSec: 0,
  });

  if (mtype !== "tv" && mtype !== "movie") return emptyResp();

  let tmdbMeta = null;
  const needsTmdbMeta =
    /^\d+$/.test(tmdbId) &&
    (!reqTitle || !reqOrigTitle || !reqOrigLang || !reqGenres.length || (mtype === "tv" && !reqIsAnimParam) || mtype === "tv");
  if (needsTmdbMeta) {
    tmdbMeta = await fetchTmdbTrMeta(tmdbId, mtype, env, 2000);
  }

  const effTrTitle = tmdbMeta?.trTitle || reqDisplayTitle || reqTitle;
  const effOrigTitle = tmdbMeta?.origTitle || reqOrigTitle || reqTitle;
  const effOrigLang = String(tmdbMeta?.origLang || reqOrigLang || "").trim().toLowerCase();
  const effYear = reqYear || tmdbMeta?.year || "";
  const effGenres = reqGenres.length ? reqGenres : (tmdbMeta?.genres || []);
  const effIsAnimation = Boolean(reqIsAnimParam || tmdbMeta?.isAnimation || hasAnimationGenre(effGenres));

  const dubKvKey = buildDubKvKey({ mtype, tmdbId, title: effTrTitle || reqTitle, origTitle: effOrigTitle, id, s, e });
  const exclSet = new Set(excludeSources.map((x) => x.toLowerCase()));

  if (env?.WATCHLIVO_KV && !bypassCache) {
    try {
      const cached = await env.WATCHLIVO_KV.get(dubKvKey, "json");
      if (cached && cached.found === false) {
        return emptyResp();
      }
      if (cached && cached.found === true && Array.isArray(cached.rawStreams) && cached.rawStreams.length) {
        const usableStreams = exclSet.size
          ? cached.rawStreams.filter((st) => !exclSet.has(String(st?.source || "").toLowerCase()))
          : cached.rawStreams;
        if (usableStreams.length) {
          const { urls, servers } = await signResolvedStreams(usableStreams, { tmdbId, id, mtype, s, e, env });
          if (urls.length) {
            const audioTracks = buildEdgeAudioTracks(servers, urls[0], effOrigLang);
            for (const sv of servers) delete sv.broken;
            const trTrack = audioTracks.find((t) => t.id === "tr-dub" && t.url);
            const chosenUrl = trTrack ? trTrack.url : urls[0];
            const stripAudQ = (u) => String(u || "").replace(/([?&])aud=[^&]*/gi, (_, sep) => (sep === "?" ? "?" : "")).replace(/\?&/, "?").replace(/[?&]$/, "");
            const matchedSrv = servers.find((sv) => sv.url === chosenUrl || stripAudQ(sv.url) === stripAudQ(chosenUrl));
            const chosenStreamType = matchedSrv?.streamType || servers[0].streamType;
            const primarySubSource = matchedSrv?.source || servers[0]?.source || "";
            const subtitleTracks = await signSubtitleTracks(formatStreamSubTracks(cached.rawSubs || [], primarySubSource), env);
            return buildDubJsonResp({
              ok: true,
              found: true,
              url: chosenUrl,
              streamType: chosenStreamType,
              servers,
              audioTracks,
              subtitleTracks,
              pairedHalf: Number(cached.pairedHalf || 0) || 0,
              pairedDurationSec: Number(cached.pairedDurationSec || 0) || 0,
            });
          }
        }
      }
    } catch {}
  }

  const dubRes = await resolveTurkishDubDeep({
    title: effTrTitle || reqTitle,
    displayTitle: effTrTitle || reqDisplayTitle || reqTitle,
    originalTitle: effOrigTitle,
    trTitle: effTrTitle,
    year: effYear,
    mtype,
    s,
    e,
    tmdbId,
    imdbId,
    origLang: effOrigLang,
    genres: effGenres,
    isAnimation: effIsAnimation,
    seasonCounts: tmdbMeta?.seasonCounts || [],
    excludeSources,
    fetchPublicFn: fetchPublicWithRedirects,
  });

  if (!dubRes?.url || !isPublicHttpUrl(dubRes.url)) {
    if (env?.WATCHLIVO_KV && !excludeSources.length) {
      const putNeg = env.WATCHLIVO_KV.put(dubKvKey, JSON.stringify({ found: false, ts: Date.now() }), { expirationTtl: 1800 }).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(putNeg);
      else await putNeg;
    }
    return emptyResp();
  }

  const rawCandList = Array.isArray(dubRes.streams) && dubRes.streams.length
    ? dubRes.streams
    : [{ url: dubRes.url, referer: dubRes.referer, label: "", streamType: dubRes.streamType, source: dubRes.source, audioLangs: dubRes.audioLangs }];
  const { urls, servers, keptRaw } = await signResolvedStreams(rawCandList, { tmdbId, id, mtype, s, e, env });
  if (!urls.length) return emptyResp();

  const audioTracks = buildEdgeAudioTracks(servers, urls[0], effOrigLang);
  for (const sv of servers) delete sv.broken;
  const trTrack = audioTracks.find((t) => t.id === "tr-dub" && t.url);
  const chosenUrl = trTrack ? trTrack.url : urls[0];
  const stripAudQ = (u) => String(u || "").replace(/([?&])aud=[^&]*/gi, (_, sep) => (sep === "?" ? "?" : "")).replace(/\?&/, "?").replace(/[?&]$/, "");
  const matchedSrv = servers.find((sv) => sv.url === chosenUrl || stripAudQ(sv.url) === stripAudQ(chosenUrl));
  const chosenStreamType = matchedSrv?.streamType || servers[0].streamType;
  const primarySubSource = matchedSrv?.source || servers[0]?.source || dubRes.source || "";
  const subtitleTracks = await signSubtitleTracks(formatStreamSubTracks(dubRes.subs || [], primarySubSource), env);
  const pairedHalf = Number(dubRes.pairedHalf || 0) || 0;
  const pairedDurationSec = Number(dubRes.pairedDurationSec || 0) || 0;

  if (env?.WATCHLIVO_KV) {
    const putPos = env.WATCHLIVO_KV.put(
      dubKvKey,
      JSON.stringify({
        found: true,
        rawStreams: keptRaw,
        rawSubs: Array.isArray(dubRes.subs) ? dubRes.subs : [],
        pairedHalf,
        pairedDurationSec,
        origLang: effOrigLang,
        ts: Date.now(),
      }),
      { expirationTtl: 14400 }
    ).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(putPos);
    else await putPos;
  }

  return buildDubJsonResp({
    ok: true,
    found: true,
    url: chosenUrl,
    streamType: chosenStreamType,
    servers,
    audioTracks,
    subtitleTracks,
    pairedHalf,
    pairedDurationSec,
  });
}

export async function handleEdgeResolveCatalog(url, env, jsonResp) {
  const id = (url.searchParams.get("id") || "").trim();
  const rawIdM = id.match(/^tmdb-(?:tv|movie)-(\d+)$/i);
  const tmdbId = (url.searchParams.get("tmdbId") || (rawIdM ? rawIdM[1] : "")).trim();
  const mtype = (url.searchParams.get("type") || url.searchParams.get("mediaType") || "movie").trim().toLowerCase() === "tv" ? "tv" : "movie";
  const s = Number(url.searchParams.get("season") || url.searchParams.get("s") || 1) || 1;
  const e = Number(url.searchParams.get("episode") || url.searchParams.get("e") || 1) || 1;
  const offUrl = (url.searchParams.get("officialUrl") || url.searchParams.get("sourceUrl") || url.searchParams.get("url") || "").trim();
  const reqDisplayTitle = (url.searchParams.get("displayTitle") || url.searchParams.get("title") || "").trim();
  const reqTitle = (url.searchParams.get("title") || reqDisplayTitle).trim();
  const reqOrigTitle = (url.searchParams.get("originalTitle") || url.searchParams.get("origTitle") || "").trim();
  const rawReqPoster = (url.searchParams.get("poster") || "").trim();
  const reqPoster = rawReqPoster || (/^\d+$/.test(tmdbId) ? `/api/rave/poster?tid=${tmdbId}&mt=${mtype}` : "");
  const reqYear = (url.searchParams.get("year") || "").trim();

  const isFirstEp = mtype !== "tv" || (s === 1 && e === 1);
  const bypassCache = url.searchParams.get("refresh") === "1";
  const reqGenres = parseGenresParam(url.searchParams.get("genres"));
  const reqIsAnimParam = url.searchParams.get("isAnimation") === "1" || url.searchParams.get("isAnimation") === "true";
  const dubKvKey = buildDubKvKey({ mtype, tmdbId, title: reqTitle, origTitle: reqOrigTitle, id, s, e });
  let cachedDubHit = null;
  if (env?.WATCHLIVO_KV && !bypassCache) {
    try {
      const cd = await env.WATCHLIVO_KV.get(dubKvKey, "json");
      if (cd && cd.found === true && Array.isArray(cd.rawStreams) && cd.rawStreams.length) {
        cachedDubHit = cd;
      }
    } catch {}
  }
  const finalizeCatalogResp = async (payload) => {
    const reqAudFin = (url.searchParams.get("aud") || "").trim().toLowerCase();
    const effOrigLangFin = String(payload.origLang || url.searchParams.get("origLang") || "").trim().toLowerCase();
    let serversFin = Array.isArray(payload.servers) ? payload.servers.map((sv) => ({ ...sv })) : [];
    let altUrlsFin = Array.isArray(payload.altUrls) ? [...payload.altUrls] : [];
    let urlFin = payload.url || "";
    let streamTypeFin = payload.streamType || "hls";
    let subsFin = Array.isArray(payload.subtitleTracks) ? [...payload.subtitleTracks] : [];
    let pairedHalfFin = Number(payload.pairedHalf || 0) || 0;
    let pairedDurFin = Number(payload.pairedDurationSec || 0) || 0;

    if (cachedDubHit?.rawStreams?.length) {
      const { urls: dubUrls, servers: dubServers } = await signResolvedStreams(cachedDubHit.rawStreams, { tmdbId, id, mtype, s, e, env });
      if (dubUrls.length) {
        const hadTrBefore = serversFin.some((sv) => Array.isArray(sv?.audioLangs) && sv.audioLangs.includes("tr"));
        const seenSrc = new Set(serversFin.map((sv) => String(sv?.source || "").toLowerCase()).filter(Boolean));
        const seenUrl = new Set(serversFin.map((sv) => String(sv?.url || "")).filter(Boolean));
        const addedServers = [];
        for (const dsv of dubServers) {
          const dSrc = String(dsv?.source || "").toLowerCase();
          if ((dSrc && seenSrc.has(dSrc)) || seenUrl.has(dsv.url)) continue;
          if (dSrc) seenSrc.add(dSrc);
          seenUrl.add(dsv.url);
          const cleanSv = { ...dsv };
          delete cleanSv.broken;
          addedServers.push(cleanSv);
          if (!altUrlsFin.includes(cleanSv.url) && cleanSv.url !== urlFin) altUrlsFin.push(cleanSv.url);
        }
        if (addedServers.length) {
          serversFin = [...addedServers, ...serversFin].map((sv, idx) => ({ ...sv, id: `srv-${idx + 1}` }));
        }
        const mergedAudio = buildEdgeAudioTracks(serversFin, urlFin || addedServers[0]?.url || "", effOrigLangFin);
        if (!hadTrBefore && reqAudFin !== "orig" && addedServers.length) {
          const trTrk = mergedAudio.find((t) => t.id === "tr-dub" && t.url);
          if (trTrk) {
            if (urlFin && !altUrlsFin.includes(urlFin)) altUrlsFin.push(urlFin);
            urlFin = trTrk.url;
            streamTypeFin = addedServers[0].streamType || streamTypeFin;
            if (cachedDubHit.pairedHalf) pairedHalfFin = Number(cachedDubHit.pairedHalf) || 0;
            if (cachedDubHit.pairedDurationSec) pairedDurFin = Number(cachedDubHit.pairedDurationSec) || 0;
          } else if (!urlFin) {
            urlFin = addedServers[0].url;
            streamTypeFin = addedServers[0].streamType || streamTypeFin;
          }
        }
        if (Array.isArray(cachedDubHit.rawSubs) && cachedDubHit.rawSubs.length && !subsFin.some((sb) => String(sb?.lang || "").toLowerCase().startsWith("tr"))) {
          const extraSubs = await signSubtitleTracks(formatStreamSubTracks(cachedDubHit.rawSubs, addedServers[0]?.source || ""), env);
          if (extraSubs.length) subsFin = [...extraSubs, ...subsFin];
        }
      }
    }

    const finalAudioTracks = buildEdgeAudioTracks(serversFin, urlFin, effOrigLangFin);
    const hasTrDub =
      finalAudioTracks.some((t) => t?.id === "tr-dub" || t?.id === "tr-orig") ||
      serversFin.some((sv) => Array.isArray(sv?.audioLangs) && sv.audioLangs.includes("tr"));
    const dubSearchPending = Boolean(!hasTrDub && effOrigLangFin !== "tr" && (mtype === "tv" || mtype === "movie"));
    return jsonResp({
      ...payload,
      url: urlFin,
      streamType: streamTypeFin,
      altUrls: altUrlsFin.filter((u) => u && u !== urlFin),
      servers: serversFin,
      audioTracks: finalAudioTracks,
      subtitleTracks: subsFin,
      ...(pairedHalfFin ? { pairedHalf: pairedHalfFin, pairedDurationSec: pairedDurFin } : {}),
      dubSearchPending,
    });
  };
  const knownAcForTmdb = /^\d+$/.test(tmdbId) ? (ANIMECIX_KNOWN_TMDB[`${mtype === "tv" ? "tv" : "movie"}:${tmdbId}`] || 0) : 0;
  const lookupKeys = [];
  if (id) {
    if (mtype === "tv") lookupKeys.push(`id:${id}:s${s}e${e}`);
    if (isFirstEp && !/^\d+$/.test(id)) lookupKeys.push(`id:${id}`);
  }
  if (knownAcForTmdb && mtype === "tv") {
    lookupKeys.push(`id:ac-${knownAcForTmdb}:s${s}e${e}`);
  }
  if (tmdbId) {
    if (mtype === "tv") {
      lookupKeys.push(
        `tmdb:tv:${tmdbId}:s${s}e${e}`,
        `tmdb:tv:${tmdbId}:${s}:${e}`,
        `tv:${tmdbId}:s${s}e${e}`,
        `tv:${tmdbId}:${s}:${e}`,
        `tmdb:${tmdbId}:s${s}e${e}`,
        `tmdb:${tmdbId}:${s}:${e}`
      );
      if (isFirstEp) {
        lookupKeys.push(`tmdb:tv:${tmdbId}`, `tv:${tmdbId}`);
      }
    } else {
      lookupKeys.push(
        `tmdb:movie:${tmdbId}:1:1`,
        `tmdb:movie:${tmdbId}`,
        `movie:${tmdbId}:1:1`,
        `movie:${tmdbId}`
      );
    }
  }
  if (offUrl && isFirstEp) lookupKeys.push(`url:${offUrl}`);
  if (isFirstEp) {
    for (const sk of buildVaultTitleSlugKeys({ id, title: reqTitle, displayTitle: reqDisplayTitle, originalTitle: reqOrigTitle, year: reqYear, mtype })) {
      if (!lookupKeys.includes(sk)) lookupKeys.push(sk);
    }
  }

async function resolveAnimecixLive(id, mtype, s, e, env, reqTitle = "", reqOrigTitle = "", tmdbId = "", bypassCache = false) {
  const m = String(id || "").match(/^ac-(\d+)(?:-\d+)?$/);
  const tidClean = String(tmdbId || "").trim();
  const acMtype = mtype === "tv" ? "tv" : "movie";
  const knownByTmdb = tidClean && ANIMECIX_KNOWN_TMDB[`${acMtype}:${tidClean}`] ? String(ANIMECIX_KNOWN_TMDB[`${acMtype}:${tidClean}`]) : "";
  let acId = knownByTmdb || (m ? m[1] : "");
  const hdrs = {
    "User-Agent": UA_CHROME,
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://animecix.tv/",
  };
  try {
    const tidNum = Number(tmdbId || 0);
    const acKvKey = `ac_tmdb_v3:${acMtype}:${tidNum}`;
    if (!acId && tidNum && env?.WATCHLIVO_KV && !bypassCache) {
      const cachedAc = await env.WATCHLIVO_KV.get(acKvKey).catch(() => null);
      if (cachedAc) acId = String(cachedAc).trim();
    }
    if (!acId) {
      const isLatin = (str) => Boolean(str && !/[\u3040-\u30ff\u4e00-\u9faf\u0400-\u04ff]/.test(str));
      const queries = [];
      if (isLatin(reqTitle)) queries.push(reqTitle);
      if (isLatin(reqOrigTitle) && reqOrigTitle !== reqTitle) queries.push(reqOrigTitle);
      if (!queries.length && tidNum) {
        const apiKey = String(env?.TMDB_API_KEY || DEFAULT_TMDB_KEY).trim();
        const tr = await fetch(`https://api.themoviedb.org/3/${mtype === "tv" ? "tv" : "movie"}/${tidNum}?api_key=${encodeURIComponent(apiKey)}&language=en-US`, { signal: AbortSignal.timeout(2500) });
        if (tr.ok) {
          const tj = await tr.json().catch(() => null);
          if (tj?.name || tj?.title) queries.push(tj.name || tj.title);
        }
      }
      for (const qRaw of queries) {
        const sr = await fetch(`https://animecix.tv/secure/search/${encodeURIComponent(qRaw)}?limit=20`, { headers: hdrs, signal: AbortSignal.timeout(3500) });
        if (!sr.ok) {
          sr.body?.cancel?.();
          continue;
        }
        const sd = await sr.json().catch(() => null);
        const results = Array.isArray(sd?.results) ? sd.results : [];
        const isAcId = String(id || "").startsWith("ac-");
        const exactTmdb = tidNum ? results.find((x) => Number(x?.tmdb_id) === tidNum && (x?.title_type === "anime" || x?.is_series)) : null;
        const picked = exactTmdb || ((!isAcId && tidNum > 0) ? null : (
          results.find((x) => x?.title_type === "anime" && (mtype !== "tv" || x?.is_series) && (!tidNum || !x?.tmdb_id || Number(x.tmdb_id) === tidNum)) ||
          results.find((x) => x?.title_type === "anime" && (!tidNum || !x?.tmdb_id || Number(x.tmdb_id) === tidNum))
        ));
        if (picked?.id) {
          acId = String(picked.id);
          if (tidNum && env?.WATCHLIVO_KV) {
            await env.WATCHLIVO_KV.put(acKvKey, acId, { expirationTtl: 86400 }).catch(() => {});
          }
          break;
        }
      }
    }
    if (!acId) return null;
    if (env?.WATCHLIVO_KV && !bypassCache) {
      const cachedEp = await env.WATCHLIVO_KV.get(`ac_ep:${acId}:${mtype}:${s}:${e}`).catch(() => null);
      if (cachedEp && cachedEp.startsWith("https://")) {
        const proxied = await buildSignedProxyPath(cachedEp, "https://tau-video.xyz/", ".mp4", env);
        return { url: proxied, streamType: "mp4" };
      }
    }
    let vids = null;
    if (mtype === "tv") {
      const seCandidates = [[s, e]];
      if (tidNum === 85937 && s >= 2) {
        seCandidates.push([s + 1, e]);
        if (s === 2 && e > 7) seCandidates.push([3, e - 7]);
        if (s === 3) seCandidates.push([2, e + 7]);
      }
      const seenSe = new Set();
      for (const [cs, ce] of seCandidates) {
        if (cs < 1 || ce < 1) continue;
        const keySe = `${cs}:${ce}`;
        if (seenSe.has(keySe)) continue;
        seenSe.add(keySe);
        const r = await fetch(`https://animecix.tv/secure/episode-videos?titleId=${acId}&episode=${ce}&season=${cs}`, { headers: hdrs, signal: AbortSignal.timeout(4500) });
        if (r.ok) {
          const d = await r.json().catch(() => null);
          if (Array.isArray(d) && d.length) {
            vids = d;
            break;
          }
        } else {
          r.body?.cancel?.();
        }
      }
    } else {
      const r = await fetch(`https://animecix.tv/secure/videos?titleId=${acId}`, { headers: hdrs, signal: AbortSignal.timeout(4500) });
      if (r.ok) {
        const d = await r.json().catch(() => null);
        const list = d?.pagination?.data;
        if (Array.isArray(list) && list.length) {
          vids = list.filter((v) => !["teaser", "trailer", "clip", "opening", "ending"].includes(String(v?.category || "").toLowerCase()));
        }
      } else {
        r.body?.cancel?.();
      }
    }
    if (!Array.isArray(vids) || !vids.length) return null;
    for (const v of vids) {
      const tm = String(v?.url || "").match(/tau-video\.xyz\/embed\/([a-zA-Z0-9_-]+)/);
      if (!tm) continue;
      const tauId = tm[1];
      const tr = await fetch(`https://tau-video.xyz/api/video/${tauId}`, {
        headers: { "User-Agent": UA_CHROME, "Referer": `https://tau-video.xyz/embed/${tauId}` },
        signal: AbortSignal.timeout(4500),
      });
      if (!tr.ok) {
        tr.body?.cancel?.();
        continue;
      }
      const tj = await tr.json().catch(() => null);
      const urls = (tj?.urls || []).filter((x) => String(x?.url || "").startsWith("https://"));
      urls.sort((a, b) => {
        const ra = /1080|fhd/i.test(a.label || "") ? 0 : (/720/i.test(a.label || "") ? 1 : 2);
        const rb = /1080|fhd/i.test(b.label || "") ? 0 : (/720/i.test(b.label || "") ? 1 : 2);
        return ra - rb;
      });
      if (urls.length) {
        const mp4 = urls[0].url;
        if (env?.WATCHLIVO_KV) {
          await env.WATCHLIVO_KV.put(`ac_ep:${acId}:${mtype}:${s}:${e}`, mp4, { expirationTtl: 14400 }).catch(() => {});
        }
        const proxied = await buildSignedProxyPath(mp4, "https://tau-video.xyz/", ".mp4", env);
        return { url: proxied, streamType: "mp4" };
      }
    }
  } catch {}
  return null;
}

  const SKIP_VAULT_MOVIE_TMDB = new Set(["438631"]);
  const skipStaticVault = mtype === "movie" && SKIP_VAULT_MOVIE_TMDB.has(String(tmdbId || "").trim());
  const hitRaw = (bypassCache || skipStaticVault) ? null : await lookupVaultStream(lookupKeys, env, mtype);
  const hitStreams = Array.isArray(hitRaw?.streams) ? hitRaw.streams : [];
  const isDeadShardPair = (pair) => {
    const u = String(Array.isArray(pair) ? pair[0] : pair?.url || "").toLowerCase();
    const k = String(Array.isArray(pair) ? pair[1] || "" : pair?.kind || "").toLowerCase();
    return (
      k === "yt" ||
      u.includes("youtube.com/") ||
      u.includes("youtu.be/") ||
      u.includes("pilavyer") ||
      u.includes("dragonballzfans") ||
      u.includes("dplayer") ||
      u.includes("playmix.uno") ||
      (u.includes("cdnimages") && (u.includes("/hls/") || u.includes("/master.txt"))) ||
      /^https?:\/\/(?:s10|s14|s15|s17|s18)\.[a-z0-9-]+\.shop\//i.test(u) ||
      /^https?:\/\/srv\d+\.cdnimages\d*\.(?:cyou|shop)\//i.test(u) ||
      u.includes(".cyou/") ||
      u.includes(".shop/mo/") ||
      u.includes(".shop/mj/") ||
      u.includes("hdfilmcehennemi.mobi") ||
      u.includes("lightspeed.st") ||
      u.includes(".asia/") ||
      u.includes("ytconvertor.") ||
      u.includes("canvopics.") ||
      u.includes("ytenconline.xyz") ||
      u.includes("ineedskin.cfd") ||
      (u.includes("vmpx.") && (u.includes("asn=") || u.includes("&i=")))
    );
  };
  const aliveStreams = hitStreams.filter((pair) => !isDeadShardPair(pair));
  let hit = hitRaw && aliveStreams.length ? { ...hitRaw, streams: aliveStreams } : null;
  const vaultOnlyFlakyDl = Boolean(
    hit && aliveStreams.every((pair) => /makesomthingup|centralodsseyproud/i.test(String(Array.isArray(pair) ? pair[0] : pair?.url || "")))
  );
  let prefetchedVaultM3u = null;
  if (hit && !vaultOnlyFlakyDl) {
    const probedAlive = [];
    let hasEmbedOrMp4 = false;
    for (const pair of hit.streams.slice(0, 3)) {
      const rawU = Array.isArray(pair) ? pair[0] : pair?.url;
      const knd = String(Array.isArray(pair) ? pair[1] || "" : pair?.kind || "").toLowerCase();
      if (!rawU || !isPublicHttpUrl(rawU)) continue;
      const isEmbedOrYt = knd === "yt" || /youtube\.com\/|youtu\.be\//i.test(rawU) || isDirectEmbedPageUrl(rawU) || (!isDirectEmbedPageUrl(rawU) && (knd.includes("embed") || rawU.includes("/embed/")));
      const isMp4 = knd.includes("mp4") || /\.mp4(\?|$)/i.test(rawU) || rawU.includes("hakunaymatata.com") || rawU.includes("/file/tau-video/");
      if (isEmbedOrYt || isMp4) {
        hasEmbedOrMp4 = true;
        probedAlive.push(pair);
        continue;
      }
      try {
        const refP = inferStreamReferer(rawU);
        const hP = { "User-Agent": UA_CHROME, Accept: "*/*", ...(refP ? { Referer: refP } : {}) };
        const { resp: pResp } = await fetchPublicWithRedirects(rawU, hP, 3, 2200);
        if (pResp.ok) {
          const pTxt = await pResp.text();
          if (pTxt.includes("#EXTM3U")) {
            probedAlive.push(pair);
            if (!prefetchedVaultM3u) prefetchedVaultM3u = { rawUrl: rawU, mTxt: pTxt };
            break;
          }
        } else {
          pResp.body?.cancel?.();
        }
      } catch {}
    }
    if (probedAlive.length) {
      hit = { ...hit, streams: [...probedAlive, ...hit.streams.filter((x) => !probedAlive.includes(x))] };
    } else if (!hasEmbedOrMp4) {
      hit = null;
    }
  }
  if (!hit || vaultOnlyFlakyDl) {
    const buildAnimeResp = async (liveAc) => await finalizeCatalogResp({
      id: tmdbId || id,
      provider: "netflix",
      catalogProvider: "anime",
      tmdbId,
      imdbId: (url.searchParams.get("imdbId") || url.searchParams.get("imdb_id") || "").trim(),
      origLang: (url.searchParams.get("origLang") || "ja").trim(),
      mediaType: mtype,
      season: mtype === "tv" ? s : 0,
      episode: mtype === "tv" ? e : 0,
      title: reqDisplayTitle || reqTitle,
      seriesTitle: reqDisplayTitle || reqTitle,
      originalTitle: reqOrigTitle || reqTitle,
      year: reqYear,
      poster: reqPoster,
      thumbnail: reqPoster,
      backdrop: reqPoster,
      streamType: liveAc.streamType,
      url: liveAc.url,
      embedUrl: "",
      altUrls: [],
      servers: [{ id: "srv-1", label: "📡 Sunucu 1 · Cloudflare 7/24 (MP4 HD)", url: liveAc.url, streamType: liveAc.streamType }],
      audioTracks: [{ id: "orig", lang: "orig", targetLang: "orig", audioLang: "ja", label: "🎬 Orijinal Ses (Japonca · HD)", mode: "stream", url: liveAc.url }],
      subtitleTracks: [],
    });
    const reqProv = (url.searchParams.get("provider") || "").trim().toLowerCase();
    const reqOrigLang = (url.searchParams.get("origLang") || "").trim().toLowerCase();
    const isAnimeCandidate =
      id.startsWith("ac-") ||
      url.searchParams.get("isAnime") === "1" ||
      url.searchParams.get("catalogProvider") === "anime" ||
      reqProv === "anime" ||
      reqOrigLang === "ja" ||
      hitRaw?.catalogProvider === "anime";
    const liveAc = isAnimeCandidate
      ? await resolveAnimecixLive(id, mtype, s, e, env, reqTitle, reqOrigTitle, tmdbId, bypassCache)
      : null;
    if (liveAc) return await buildAnimeResp(liveAc);

    let effectiveSourceUrl = offUrl;
    if (!effectiveSourceUrl && mtype === "movie") {
      if (/^sc-[a-z0-9-]+$/i.test(id)) {
        effectiveSourceUrl = `https://sinemacc.com/film/${id.slice(3)}/`;
      } else if (/^fhd-[a-z0-9-]+$/i.test(id)) {
        effectiveSourceUrl = `https://www.fullhdfilmizlesene.now/film/${id.slice(4)}/`;
      }
    }

    const resolveTurkishOfficialYoutubeEpisode = async ({ dispTitle, sNum, eNum, seasonCounts }) => {
      if (!dispTitle) return null;
      let absEp = eNum;
      if (sNum > 1 && Array.isArray(seasonCounts) && seasonCounts.length) {
        const priorEps = seasonCounts
          .filter((x) => Number(x?.s) >= 1 && Number(x?.s) < sNum)
          .reduce((acc, x) => acc + (Number(x?.n) || 0), 0);
        if (priorEps > 0) absEp = priorEps + eNum;
      }
      const normTr = (str) => String(str || "")
        .toLowerCase()
        .replace(/ı/g, "i").replace(/İ/g, "i").replace(/ğ/g, "g")
        .replace(/ü/g, "u").replace(/ş/g, "s").replace(/ö/g, "o").replace(/ç/g, "c");
      const wantWords = normTr(dispTitle).split(/\s+/).filter((w) => w.length >= 3);
      const absEpRe = new RegExp(`(?:^|\\D)${absEp}\\s*\\.?\\s*bolum\\b`, "i");
      const seEpRe = sNum > 1 ? new RegExp(`(?:^|\\D)${sNum}\\s*\\.?\\s*sezon[^\\d]{0,12}${eNum}\\s*\\.?\\s*bolum\\b`, "i") : null;
      const badRe = /\b(fragman|ozet|sahne|klip|tepki|reaksiyon|kesit|short|shorts|teaser|trailer|ozel\s+bolum|kamera\s+arkasi|setten)\b/i;
      const officialChRe = /(?:kanal\s*d|atv|show\s*tv|star\s*tv|trt\s*1|now|fox\s*tv|ay\s*yapim|limon\s*film|medyapim|surec\s*film|ogm|pana\s*film|tims|gold\s*film|d\s*productions|poyraz\s*karayel|ezel|kurtlar\s*vadisi|behzat|leyla\s*ile\s*mecnun|kuzey\s*guney|ask-i\s*memnu)/i;
      const parseDurSec = (dStr) => {
        const parts = String(dStr || "").trim().split(":").map((n) => Number(n));
        if (parts.some((n) => !Number.isFinite(n))) return 0;
        if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
        if (parts.length === 2) return parts[0] * 60 + parts[1];
        return 0;
      };
      const queries = sNum > 1 && absEp > eNum
        ? [`${dispTitle} ${absEp}. Bölüm Full Bölüm`, `${dispTitle} ${sNum}. Sezon ${eNum}. Bölüm Full`]
        : [`${dispTitle} ${eNum}. Bölüm Full Bölüm`];
      for (const ytQ of queries) {
        try {
          const ytR = await fetch("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", {
            method: "POST",
            headers: { "Content-Type": "application/json", "User-Agent": UA_CHROME, "Accept-Language": "tr-TR,tr;q=0.9" },
            body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: "2.20250201.01.00", hl: "tr", gl: "TR" } }, query: ytQ }),
            signal: AbortSignal.timeout(2600),
          });
          if (!ytR.ok) { ytR.body?.cancel?.(); continue; }
          const ytJson = await ytR.json().catch(() => null);
          const sections = ytJson?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
          let bestYt = null;
          let bestScore = -1;
          for (const sec of sections) {
            for (const item of (sec?.itemSectionRenderer?.contents || [])) {
              const vr = item?.videoRenderer;
              const vid = String(vr?.videoId || "").trim();
              if (!/^[A-Za-z0-9_-]{11}$/.test(vid)) continue;
              const titleTxt = (vr?.title?.runs || []).map((x) => x.text || "").join("") || vr?.title?.simpleText || "";
              const nTitle = normTr(titleTxt);
              const durTxt = vr?.lengthText?.simpleText || "";
              const durSec = parseDurSec(durTxt);
              if (durSec < 1500) continue;
              if (badRe.test(nTitle)) continue;
              if (!(absEpRe.test(nTitle) || (seEpRe && seEpRe.test(nTitle)))) continue;
              if (wantWords.length && !wantWords.every((w) => nTitle.includes(w))) continue;
              const chTxt = normTr((vr?.ownerText?.runs || []).map((x) => x.text || "").join("") || "");
              const sc = 10 + (officialChRe.test(chTxt) ? 10 : 0) + (/\bfull\b|\btam\b|\bhd\b/i.test(nTitle) ? 3 : 0) + (durSec >= 2100 ? 2 : 0);
              if (sc > bestScore) {
                bestScore = sc;
                bestYt = { vid, title: titleTxt, durTxt };
                if (sc >= 24) break;
              }
            }
            if (bestScore >= 24) break;
          }
          if (bestYt) return bestYt;
        } catch {}
      }
      return null;
    };

    const buildTrLiveResp = async (trRes, dispTitleOverride = "", origTitleOverride = "", origLangOverride = "") => {
      if (!trRes?.url || !isPublicHttpUrl(trRes.url)) return null;
      const rawCandList = Array.isArray(trRes.streams) && trRes.streams.length
        ? trRes.streams
        : [{ url: trRes.url, referer: trRes.referer, label: "" }];
      const isVmpxCand = (u) => /(?:vmpx\.|vidmoly\.|vmbox\.|vmnow\.|vmget\.)/i.test(String(u || ""));
      const isCfVmpxCand = (u) => /vmpx\./i.test(String(u || "")) && /(?:[?&])asn=(?:132892|13335)\b/i.test(String(u || ""));
      const hasNonVmpx = rawCandList.some((c) => c?.url && isPublicHttpUrl(c.url) && !isVmpxCand(c.url));
      const isBrokenCand = (c) => isBrokenStreamSource({ tmdbId: tmdbId || id, mtype, season: s, episode: e, source: c?.source || "" });
      const candList = (hasNonVmpx ? rawCandList.filter((c) => !isCfVmpxCand(c?.url)) : [...rawCandList])
        .sort((a, b) => (isBrokenCand(a) ? 10 : 0) - (isBrokenCand(b) ? 10 : 0) || (isVmpxCand(a?.url) ? 1 : 0) - (isVmpxCand(b?.url) ? 1 : 0));
      const trUrls = [];
      const trServers = [];
      for (const cItem of candList) {
        const rawC = String(cItem?.url || "").trim();
        if (!rawC || !isPublicHttpUrl(rawC)) continue;
        const cIsTsHls = Boolean(cItem?.tsHls && Number(cItem.tsHls.totalBytes) > 0);
        const cIsMp4 = !cIsTsHls && (cItem?.streamType === "mp4" || /\.mp4(\?|$)/i.test(rawC));
        const cRef = cItem.referer || inferStreamReferer(rawC);
        const cProxied = cIsTsHls
          ? await buildSignedStreamPath(rawC, "", {
              tmdbId: tmdbId || id,
              mtype,
              ts_hls: "1",
              sz: String(cItem.tsHls.totalBytes),
              dur: String(cItem.tsHls.durSec || 660),
              ...(cItem.tsHls.patPmtB64 ? { tsp: String(cItem.tsHls.patPmtB64) } : {}),
              ext: ".m3u8",
            }, env)
          : (cIsMp4
              ? await buildSignedProxyPath(rawC, cRef, ".mp4", env, cItem?.cvdKey ? { cvdKey: cItem.cvdKey } : null)
              : await buildSignedStreamPath(
                  rawC,
                  cRef,
                  {
                    tmdbId: tmdbId || id,
                    mtype,
                    proxy_segs: "1",
                    ...(isVercelVidmolyEmbed(rawC) ? { vm_v: "1" } : {}),
                    ext: ".m3u8",
                  },
                  env
                ));
        if (!trUrls.includes(cProxied)) {
          trUrls.push(cProxied);
          trServers.push({
            id: `srv-${trServers.length + 1}`,
            label: cItem.label || `📡 Sunucu ${trServers.length + 1} · Edge Direct (${cIsMp4 ? "MP4 HD" : "1080p HLS"})`,
            url: cProxied,
            streamType: cIsMp4 ? "mp4" : "hls",
            source: cItem.source || "",
            audioLangs: Array.isArray(cItem.audioLangs) ? cItem.audioLangs : [],
            broken: isBrokenCand(cItem),
          });
        }
      }
      if (!trUrls.length) return null;
      const reqAud = (url.searchParams.get("aud") || "").trim().toLowerCase();
      const effOrigLang = String(origLangOverride || reqOrigLang || "").trim().toLowerCase();
      const trAudioTracks = buildEdgeAudioTracks(trServers, trUrls[0], effOrigLang);
      for (const sv of trServers) delete sv.broken;
      let chosenUrl = trUrls[0];
      let chosenStreamType = trServers[0].streamType;
      if (reqAud === "tr" || reqAud === "tr-dub" || reqAud === "dub") {
        const trTrack = trAudioTracks.find((t) => t.id === "tr-dub" && t.url);
        if (trTrack) chosenUrl = trTrack.url;
      } else if (reqAud === "orig" || reqAud === "en" || reqAud === "eng") {
        const origTrack = trAudioTracks.find((t) => t.id === "orig" && t.url);
        if (origTrack) chosenUrl = origTrack.url;
      } else {
        const trTrack = trAudioTracks.find((t) => t.id === "tr-dub" && t.url);
        if (trTrack) chosenUrl = trTrack.url;
      }
      const stripAudQ = (u) => String(u || "").replace(/([?&])aud=[^&]*/gi, (_, sep) => (sep === "?" ? "?" : "")).replace(/\?&/, "?").replace(/[?&]$/, "");
      const matchedChosenSrv = trServers.find((sv) => sv.url === chosenUrl || stripAudQ(sv.url) === stripAudQ(chosenUrl));
      if (matchedChosenSrv) chosenStreamType = matchedChosenSrv.streamType;
      const primarySubSource = matchedChosenSrv?.source || trServers[0]?.source || trRes.source || "";
      let trSubs = formatStreamSubTracks(trRes.subs || [], primarySubSource);
      if (!trSubs.some((sb) => String(sb?.lang || "").toLowerCase().startsWith("tr") && !/sinemacc|vidzee/i.test(String(sb?.source || "")))) {
        trSubs = await enrichMissingResolveSubtitles({
          tmdbId,
          imdbId: (url.searchParams.get("imdbId") || url.searchParams.get("imdb_id") || "").trim(),
          mtype,
          s,
          e,
          origLang: effOrigLang,
          existingSubs: trSubs,
          env,
        });
      }
      if (!trSubs.some((sb) => String(sb?.lang || "").toLowerCase() === "tr") && trSubs.length > 0) {
        const srcSub = trSubs.find((sb) => String(sb?.lang || "").toLowerCase() === "en") || trSubs[0];
        let rawSrcUrl = String(srcSub?.url || "").trim();
        try {
          const parsedU = new URL(rawSrcUrl, "https://watchlivo.local");
          const innerU = parsedU.searchParams.get("url");
          if (innerU) rawSrcUrl = innerU;
        } catch {}
        if (rawSrcUrl && /^https?:\/\//i.test(rawSrcUrl)) {
          trSubs.unshift({
            id: "auto-tr",
            lang: "tr",
            label: "🇹🇷 Türkçe (Otomatik Çeviri)",
            url: await buildSignedSubtitlePath(rawSrcUrl, "", { lang: "tr", translate: "tr", mt: mtype }, env),
            source: "auto-translate",
            synced: Boolean(srcSub?.synced),
          });
        }
      }
      trSubs = await signSubtitleTracks(trSubs, env);
      const effDisp = dispTitleOverride || reqDisplayTitle || reqTitle;
      const effOrig = origTitleOverride || reqOrigTitle || reqTitle;
      // v318: For Turkish TV series with only 1 server (e.g. rate-limited single-bitrate vod.mntplayer.com), attach Official YouTube Full Episode as Server 2 (never for Kanal D native HLS).
      if (mtype === "tv" && effOrigLang === "tr" && trServers.length <= 1 && effDisp && !trServers.some((sv) => sv.source === "kanald_hls" || sv.source === "kanald_hls_abr")) {
        const bestYt = await resolveTurkishOfficialYoutubeEpisode({ dispTitle: effDisp, sNum: s, eNum: e, seasonCounts: preTmdbMeta?.seasonCounts });
        if (bestYt) {
          trServers.push({
            id: `srv-${trServers.length + 1}`,
            label: `▶ Sunucu ${trServers.length + 1} · YouTube Resmi HD (${bestYt.durTxt})`,
            url: `https://www.youtube.com/watch?v=${bestYt.vid}`,
            videoId: bestYt.vid,
            streamType: "youtube",
            source: "youtube_official",
            audioLangs: ["tr"],
          });
        }
      }
      return await finalizeCatalogResp({
        id: tmdbId || id,
        provider: "netflix",
        catalogProvider: "cinema",
        tmdbId,
        imdbId: (url.searchParams.get("imdbId") || url.searchParams.get("imdb_id") || "").trim(),
        origLang: effOrigLang,
        mediaType: mtype,
        season: mtype === "tv" ? s : 0,
        episode: mtype === "tv" ? e : 0,
        title: effDisp,
        seriesTitle: effDisp,
        originalTitle: effOrig,
        year: reqYear,
        poster: reqPoster,
        thumbnail: reqPoster,
        backdrop: reqPoster,
        streamType: chosenStreamType,
        url: chosenUrl,
        embedUrl: "",
        altUrls: trUrls.filter((u) => u !== chosenUrl),
        servers: trServers,
        audioTracks: trAudioTracks,
        subtitleTracks: trSubs,
        ...(trRes.pairedHalf ? { pairedHalf: Number(trRes.pairedHalf) || 0, pairedDurationSec: Number(trRes.pairedDurationSec || 0) || 0 } : {}),
      });
    };

    // Pre-enrich cold missing bilingual title via TMDB tr-TR (1 subrequest, ~80ms) BEFORE burning wave1/wave2 subrequests
    // Fixes cold English-only requests (e.g. title="Five Feet Apart" -> "Beş Adım Uzakta") that otherwise exhaust the Worker subrequest cap before retry.
    let preTmdbMeta = null;
    const needsBilingualPreEnrich =
      /^\d+$/.test(tmdbId) &&
      (!reqOrigTitle || !reqTitle || !reqOrigLang || !reqGenres.length || reqOrigTitle.toLowerCase() === reqTitle.toLowerCase() || (mtype === "tv" && s > 1));
    if (needsBilingualPreEnrich) {
      preTmdbMeta = await fetchTmdbTrMeta(tmdbId, mtype, env, 1800);
    }

    const effTrTitle = preTmdbMeta?.trTitle || reqTitle;
    const effTrDisplay = preTmdbMeta?.trTitle || reqDisplayTitle || reqTitle;
    const effTrOrig =
      preTmdbMeta?.origTitle ||
      reqOrigTitle ||
      (preTmdbMeta?.trTitle && preTmdbMeta.trTitle.toLowerCase() !== String(reqTitle || "").toLowerCase() ? reqTitle : "");
    const effTrYear = reqYear || preTmdbMeta?.year || "";
    const effOrigLangPre = String(preTmdbMeta?.origLang || reqOrigLang || "").trim().toLowerCase();
    const effGenresPre = reqGenres.length ? reqGenres : (preTmdbMeta?.genres || []);
    const effIsAnimPre = Boolean(reqIsAnimParam || preTmdbMeta?.isAnimation || hasAnimationGenre(effGenresPre));

    const trLive = await resolveTurkishCatalogStream({
      title: effTrTitle,
      displayTitle: effTrDisplay,
      originalTitle: effTrOrig,
      trTitle: preTmdbMeta?.trTitle || "",
      sourceUrl: effectiveSourceUrl,
      year: effTrYear,
      mtype,
      s,
      e,
      tmdbId,
      imdbId: (url.searchParams.get("imdbId") || url.searchParams.get("imdb_id") || "").trim(),
      origLang: effOrigLangPre,
      genres: effGenresPre,
      isAnimation: effIsAnimPre,
      seasonCounts: preTmdbMeta?.seasonCounts || [],
      fetchPublicFn: fetchPublicWithRedirects,
    });
    const trPrimaryResp = await buildTrLiveResp(trLive, preTmdbMeta?.trTitle || "", effTrOrig, preTmdbMeta?.origLang || "");
    if (trPrimaryResp) return trPrimaryResp;

    if (!hit && /^\d+$/.test(tmdbId)) {
      try {
        const meta = preTmdbMeta || (await fetchTmdbTrMeta(tmdbId, mtype, env, 2500));
        if (meta && !isAnimeCandidate && meta.isJaOrAnim) {
          const fbAc = await resolveAnimecixLive(id, mtype, s, e, env, meta.trTitle || reqTitle, meta.origTitle || reqOrigTitle, tmdbId, bypassCache);
          if (fbAc) return await buildAnimeResp(fbAc);
        }
      } catch {}
    }
    if (!hit) {
      if (cachedDubHit?.rawStreams?.length) {
        return await finalizeCatalogResp({
          id: tmdbId || id,
          provider: "netflix",
          catalogProvider: "cinema",
          tmdbId,
          imdbId: (url.searchParams.get("imdbId") || url.searchParams.get("imdb_id") || "").trim(),
          origLang: effOrigLangPre,
          mediaType: mtype,
          season: mtype === "tv" ? s : 0,
          episode: mtype === "tv" ? e : 0,
          title: effTrDisplay,
          seriesTitle: effTrDisplay,
          originalTitle: effTrOrig || reqOrigTitle || reqTitle,
          year: effTrYear,
          poster: reqPoster,
          thumbnail: reqPoster,
          backdrop: reqPoster,
          streamType: "hls",
          url: "",
          embedUrl: "",
          altUrls: [],
          servers: [],
          audioTracks: [],
          subtitleTracks: [],
        });
      }
      return jsonResp({ ok: false, error: "Bu içerik için doğrudan akış kaynağı şu an bulunamadı." }, 404);
    }
  }

  const urls = [];
  const servers = [];
  for (let i = 0; i < hit.streams.length; i++) {
    const pair = hit.streams[i];
    const rawU = Array.isArray(pair) ? pair[0] : pair?.url;
    const kind = String(Array.isArray(pair) ? pair[1] || "" : pair?.kind || "").toLowerCase();
    if (!rawU) continue;
    const isYt = kind === "yt" || /youtube\.com\/|youtu\.be\//i.test(rawU);
    const isDirectEmbedPage = isDirectEmbedPageUrl(rawU);
    const isEmbed = !isDirectEmbedPage && (kind.includes("embed") || rawU.includes("/embed/"));
    if (isYt) {
      const mYt = rawU.match(/(?:v=|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
      const vid = mYt ? mYt[1] : "";
      const embU = vid ? `https://www.youtube.com/embed/${vid}?autoplay=1&enablejsapi=1&origin=${encodeURIComponent(url.origin)}` : rawU;
      urls.push({ url: embU, streamType: "embed", label: `▶ Sunucu ${i + 1} · YouTube HD` });
      servers.push({ id: `srv-${i + 1}`, label: `▶ Sunucu ${i + 1} · YouTube HD`, url: embU, streamType: "embed" });
      continue;
    }
    if (isEmbed) {
      if (!isPublicHttpUrl(rawU)) continue;
      urls.push({ url: rawU, streamType: "embed", label: `🌐 Sunucu ${i + 1} · Embed HD` });
      servers.push({ id: `srv-${i + 1}`, label: `🌐 Sunucu ${i + 1} · Embed HD`, url: rawU, streamType: "embed" });
      continue;
    }
    const isMp4 = kind.includes("mp4") || /\.mp4(\?|$)/i.test(rawU) || rawU.includes("hakunaymatata.com") || rawU.includes("/file/tau-video/");
    const proxied = isMp4
      ? await buildSignedProxyPath(rawU, inferStreamReferer(rawU), ".mp4", env)
      : await buildSignedStreamPath(rawU, "", { tmdbId: tmdbId || id, mtype, proxy_segs: "1", ext: ".m3u8" }, env);
    urls.push({ url: proxied, streamType: isMp4 ? "mp4" : "hls", label: `📡 Sunucu ${i + 1} · Edge Direct (${isMp4 ? "MP4 HD" : "1080p HLS"})`, rawUrl: rawU });
    servers.push({ id: `srv-${i + 1}`, source: "fansub", label: `📡 Sunucu ${i + 1} · Cloudflare 7/24 (${isMp4 ? "MP4 HD" : "1080p HLS"})`, url: proxied, streamType: isMp4 ? "mp4" : "hls", _rawUrl: rawU });
  }

  let subs = await signSubtitleTracks(formatStreamSubTracks(hit.subs || []), env);

  if (!urls.length) {
    return jsonResp({ ok: false, error: "Bu içerik için güvenli doğrudan akış kaynağı bulunamadı." }, 404);
  }
  const vaultServers = servers.slice(0, 8);
  const enrichSubsP = enrichMissingResolveSubtitles({
    tmdbId: tmdbId || hit.tmdbId || "",
    imdbId: (url.searchParams.get("imdbId") || url.searchParams.get("imdb_id") || hit.imdbId || "").trim(),
    mtype: hit.mediaType || mtype,
    s,
    e,
    origLang: (url.searchParams.get("origLang") || hit.origLang || "").trim(),
    existingSubs: subs,
    env,
  });
  // Inspect primary static-vault HLS manifest (e.g. Dune: Part Two) to expose embedded Dual TR+EN audio tracks
  const primarySrv = vaultServers[0];
  if (primarySrv && primarySrv.streamType === "hls" && primarySrv._rawUrl && isPublicHttpUrl(primarySrv._rawUrl)) {
    try {
      let mTxt = prefetchedVaultM3u && prefetchedVaultM3u.rawUrl === primarySrv._rawUrl ? prefetchedVaultM3u.mTxt : "";
      if (!mTxt) {
        const ref0 = inferStreamReferer(primarySrv._rawUrl);
        const h0 = { "User-Agent": UA_CHROME, Accept: "*/*", ...(ref0 ? { Referer: ref0 } : {}) };
        const { resp: mResp } = await fetchPublicWithRedirects(primarySrv._rawUrl, h0, 3, 2200);
        if (mResp.ok) {
          mTxt = await mResp.text();
        } else {
          mResp.body?.cancel?.();
        }
      }
      if (mTxt) {
        const det = detectM3u8AudioLangs(mTxt);
        if (det.langs.length) {
          primarySrv.audioLangs = det.langs;
          if (det.hasTr && det.hasOrig) {
            primarySrv.label = "📡 Sunucu 1 · Türkçe Dublaj + Orijinal (1080p HLS)";
          } else if (det.hasTr) {
            primarySrv.label = "📡 Sunucu 1 · Türkçe Dublaj (1080p HLS)";
          }
        }
      }
    } catch {}
  }
  for (const sv of vaultServers) delete sv._rawUrl;
  subs = await enrichSubsP;

  const primary = urls[0];
  const resolvedTitle = reqDisplayTitle || reqTitle || hit.title || "";
  const backupAltUrls = urls.slice(1).filter((x) => x.url && x.streamType !== "embed").map((x) => x.url);
  const vaultAudioTracks = buildEdgeAudioTracks(vaultServers, primary.url, (url.searchParams.get("origLang") || hit.origLang || "").trim());
  const reqAudVault = (url.searchParams.get("aud") || "").trim().toLowerCase();
  let chosenVaultUrl = primary.url;
  if (reqAudVault === "orig" || reqAudVault === "en" || reqAudVault === "eng") {
    const oTrk = vaultAudioTracks.find((t) => t.id === "orig" && t.url);
    if (oTrk) chosenVaultUrl = oTrk.url;
  } else {
    const trTrk = vaultAudioTracks.find((t) => t.id === "tr-dub" && t.url);
    if (trTrk && trTrk.url) chosenVaultUrl = trTrk.url;
  }
  return await finalizeCatalogResp({
    id: tmdbId || id,
    provider: primary.streamType === "embed" ? "embed" : "netflix",
    catalogProvider: "netflix",
    tmdbId: tmdbId || hit.tmdbId || "",
    imdbId: (url.searchParams.get("imdbId") || url.searchParams.get("imdb_id") || hit.imdbId || "").trim(),
    origLang: (url.searchParams.get("origLang") || hit.origLang || "").trim(),
    mediaType: hit.mediaType || mtype,
    season: mtype === "tv" ? s : 0,
    episode: mtype === "tv" ? e : 0,
    title: resolvedTitle,
    seriesTitle: reqDisplayTitle || hit.title || resolvedTitle,
    originalTitle: hit.originalTitle || reqOrigTitle || resolvedTitle,
    year: hit.year || reqYear || "",
    poster: reqPoster,
    thumbnail: reqPoster,
    backdrop: reqPoster,
    streamType: primary.streamType,
    url: chosenVaultUrl,
    embedUrl: primary.streamType === "embed" ? primary.url : "",
    altUrls: backupAltUrls,
    servers: vaultServers,
    audioTracks: vaultAudioTracks,
    subtitleTracks: subs,
  });
}

function getStreamEdgeCache() {
  try {
    return typeof caches !== "undefined" && caches?.default ? caches.default : null;
  } catch {
    return null;
  }
}

function getOnZoneCacheOrigin(url) {
  // Cloudflare Workers caches.default requires an active on-zone custom domain hostname
  // (synthetic .internal / .local / .workers.dev hostnames are ignored by Cloudflare Cache API).
  const host = String(url?.hostname || "").toLowerCase();
  if (host === "watchlivo.online" || host === "www.watchlivo.online") {
    return "https://watchlivo.online";
  }
  if (host && host !== "localhost" && !host.endsWith(".workers.dev") && !host.endsWith(".internal") && !host.endsWith(".local")) {
    return `${url.protocol}//${url.host}`;
  }
  return "https://watchlivo.online";
}

const _SEG_LIST_MEM = new Map();
const _INFLIGHT_PREFETCH = new Map();

function fastPlaylistHash(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return h1.toString(36).padStart(7, "0").slice(-7) + h2.toString(36).padStart(5, "0").slice(-5);
}

function cacheSegListInMem(ph, entry) {
  if (!ph || !entry) return;
  if (_SEG_LIST_MEM.has(ph)) _SEG_LIST_MEM.delete(ph);
  _SEG_LIST_MEM.set(ph, entry);
  while (_SEG_LIST_MEM.size > 24) {
    const oldest = _SEG_LIST_MEM.keys().next().value;
    _SEG_LIST_MEM.delete(oldest);
  }
}

function storePlaylistSegList(ph, ref, segs, cacheOrigin, edgeCache, ctx) {
  if (!ph || !Array.isArray(segs) || segs.length < 2) return;
  const entry = { ref: String(ref || ""), segs };
  cacheSegListInMem(ph, entry);
  if (edgeCache && cacheOrigin) {
    const key = new Request(`${cacheOrigin}/__wl_edge_cache__/v278/seglist?ph=${encodeURIComponent(ph)}`, { method: "GET" });
    const putP = edgeCache.put(key, new Response(JSON.stringify(entry), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=1800" },
    })).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(putP);
  }
}

async function warmOneSegmentToEdge(segItem, ref, cacheOrigin, edgeCache) {
  const segUrl = typeof segItem === "string" ? segItem : segItem?.u;
  const extHint = typeof segItem === "string" ? ".ts" : (segItem?.e || ".ts");
  if (!segUrl || !edgeCache || !isPublicHttpUrl(segUrl)) return;
  if (_INFLIGHT_PREFETCH.has(segUrl) || _INFLIGHT_PREFETCH.size >= 15) return;
  const segCacheKey = new Request(`${cacheOrigin}/__wl_edge_cache__/v237/seg?u=${encodeURIComponent(segUrl)}`, { method: "GET" });
  try {
    const already = await edgeCache.match(segCacheKey);
    if (already) return;
  } catch {}
  const runWarm = (async () => {
    try {
      const hdrs = new Headers({ "User-Agent": UA_CHROME, Accept: "*/*" });
      const effRef = (ref || inferStreamReferer(segUrl)).trim();
      if (effRef) {
        hdrs.set("Referer", effRef);
        try { hdrs.set("Origin", new URL(effRef).origin); } catch {}
      }
      const { resp: up } = await fetchPublicWithRedirects(segUrl, hdrs, 4, 15000, { cacheEverything: true, cacheTtl: 1800 }, true, "GET");
      if (!up || up.status !== 200 || !up.body) {
        up?.body?.cancel?.();
        return;
      }
      const clBytes = Number(up.headers.get("Content-Length") || 0);
      if (Number.isFinite(clBytes) && clBytes > 32 * 1024 * 1024) {
        up.body?.cancel?.();
        return;
      }
      const upCt = (up.headers.get("Content-Type") || "").toLowerCase();
      if (upCt.includes("application/xhtml+xml") || upCt.includes("image/svg+xml")) {
        up.body?.cancel?.();
        return;
      }
      let outBody = up.body;
      let cloakedMime = "";
      let stripOffset = 0;
      const needsCloakSniff =
        upCt.includes("text/html") ||
        upCt.includes("text/css") ||
        upCt.includes("javascript") ||
        upCt.includes("ecmascript") ||
        upCt.includes("text/plain") ||
        upCt.includes("font") ||
        (upCt.startsWith("image/") && (extHint === ".ts" || extHint === ".m4s" || extHint === ".mp4" || extHint === ".aac" || extHint === ".m4a" || extHint === ".mp3"));
      if (needsCloakSniff) {
        const reader = up.body.getReader();
        const headBuf = await readNonEmptyHeadChunk(reader);
        const sniff = detectCloakedMediaInfo(headBuf, extHint, false);
        cloakedMime = sniff.mime;
        stripOffset = sniff.stripOffset || 0;
        if (!cloakedMime) {
          try { await reader.cancel(); } catch {}
          return;
        }
        const firstOutChunk = headBuf ? (stripOffset > 0 ? headBuf.subarray(stripOffset) : headBuf) : null;
        outBody = new ReadableStream({
          start(controller) {
            if (firstOutChunk && firstOutChunk.length > 0) controller.enqueue(firstOutChunk);
          },
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) { controller.close(); return; }
              if (value && value.length > 0) controller.enqueue(value);
            } catch (e) {
              try { controller.error(e); } catch {}
            }
          },
          cancel(reason) {
            try { reader.cancel(reason); } catch {}
          },
        });
      }
      const cacheHdrs = new Headers();
      for (const k of ["Content-Type", "Content-Length", "Accept-Ranges", "ETag", "Last-Modified"]) {
        const v = up.headers.get(k);
        if (v) cacheHdrs.set(k, v);
      }
      if (stripOffset > 0) cacheHdrs.delete("Content-Length");
      const rawCt = (cacheHdrs.get("Content-Type") || "").toLowerCase();
      if (cloakedMime) cacheHdrs.set("Content-Type", cloakedMime);
      else if (!rawCt || rawCt.includes("octet-stream") || rawCt.includes("text/plain") || rawCt.includes("font") || rawCt.startsWith("image/")) {
        cacheHdrs.set("Content-Type", resolveFallbackContentType(extHint, segUrl));
      }
      cacheHdrs.set("Access-Control-Allow-Origin", "*");
      cacheHdrs.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, X-Watchlivo-Seg-Cache");
      cacheHdrs.set("X-Content-Type-Options", "nosniff");
      cacheHdrs.set("Content-Security-Policy", "sandbox");
      cacheHdrs.set("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600");
      cacheHdrs.set("X-Watchlivo-Seg-Cache", "HIT");
      await edgeCache.put(segCacheKey, new Response(outBody, { status: 200, headers: cacheHdrs })).catch(() => {});
    } catch {
    } finally {
      _INFLIGHT_PREFETCH.delete(segUrl);
    }
  })();
  _INFLIGHT_PREFETCH.set(segUrl, runWarm);
  await runWarm;
}

function triggerEdgeLookaheadPrefetch(ph, startIdx, cacheOrigin, edgeCache, ctx, count = 5) {
  if (!ph || !edgeCache || !cacheOrigin || !ctx?.waitUntil || !Number.isInteger(startIdx) || startIdx < -1) return;
  const task = (async () => {
    let entry = _SEG_LIST_MEM.get(ph);
    if (!entry) {
      try {
        const key = new Request(`${cacheOrigin}/__wl_edge_cache__/v278/seglist?ph=${encodeURIComponent(ph)}`, { method: "GET" });
        const hit = await edgeCache.match(key);
        if (hit) {
          entry = await hit.json().catch(() => null);
          if (entry && Array.isArray(entry.segs)) cacheSegListInMem(ph, entry);
        }
      } catch {}
    }
    if (!entry || !Array.isArray(entry.segs) || !entry.segs.length) return;
    const jobs = [];
    for (let k = 1; k <= count; k++) {
      const idx = startIdx + k;
      if (idx >= 0 && idx < entry.segs.length) {
        jobs.push(warmOneSegmentToEdge(entry.segs[idx], entry.ref, cacheOrigin, edgeCache));
      }
    }
    if (jobs.length) await Promise.allSettled(jobs);
  })().catch(() => {});
  ctx.waitUntil(task);
}

export async function handleEdgeHlsManifest(url, env, ctx = null) {
  let target = (url.searchParams.get("url") || url.searchParams.get("u") || "").trim();
  const sid = (url.searchParams.get("sid") || "").trim();
  if (!target && sid) {
    try { target = b64UrlDecode(sid); } catch { return new Response("Invalid sid", { status: 400, headers: { "Cache-Control": "no-store" } }); }
  }
  if (!target) return new Response("Missing stream URL", { status: 400, headers: { "Cache-Control": "no-store" } });
  const isDirectEmbed = isDirectEmbedPageUrl(target);
  if (!isDirectEmbed && !isPublicHttpUrl(target)) {
    return new Response("Blocked target URL", { status: 403, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }
  let explicitRef = "";
  const rawRefParam = (url.searchParams.get("ref") || url.searchParams.get("referer") || "").trim();
  if (rawRefParam) {
    try {
      const decRef = rawRefParam.startsWith("https://") ? rawRefParam : b64UrlDecode(rawRefParam).trim();
      if (decRef.startsWith("https://") && isPublicHttpUrl(decRef)) explicitRef = decRef;
    } catch {}
  }
  let ref = explicitRef || inferStreamReferer(target);
  const sig = (url.searchParams.get("sig") || "").trim();
  const sigOk = (await verifyProxySig(target, explicitRef, sig, env))
    || (!explicitRef && ref ? await verifyProxySig(target, ref, sig, env) : false);
  if (!sigOk) {
    return new Response("Invalid or expired stream signature", { status: 403, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }
  const maxHeightParam = Math.max(0, Math.min(2160, Number(url.searchParams.get("max_h") || 0) || 0));
  const abrLowStart = url.searchParams.get("abr_low") === "1";
  const noSubParam = url.searchParams.get("no_sub") === "1";
  const audParam = (url.searchParams.get("aud") || "").trim().toLowerCase();
  const startParam = Math.max(0, Math.min(43200, Math.floor(Number(url.searchParams.get("start") || 0) || 0)));
  // v319: Synthetic seekable HLS VOD manifest for raw MPEG-TS direct files (e.g. Google Drive cartoon dub archives on ÇizgiMax)
  if (url.searchParams.get("ts_hls") === "1") {
    const totalBytes = Math.floor(Number(url.searchParams.get("sz") || 0));
    const durSec = Math.max(30, Math.min(28800, Number(url.searchParams.get("dur") || 660) || 660));
    const tspParam = (url.searchParams.get("tsp") || "").trim();
    if (!Number.isFinite(totalBytes) || totalBytes < 188 * 200) {
      return new Response("Invalid TS size", { status: 400, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
    }
    const alignedTotal = Math.floor(totalBytes / 188) * 188;
    const targetSegCount = Math.max(12, Math.min(360, Math.round(durSec / 8)));
    const rawSegBytes = Math.floor((alignedTotal / targetSegCount) / 188) * 188;
    const segBytes = Math.max(188 * 2200, Math.min(188 * 14000, rawSegBytes));
    // v320: Fast ~3.5s opening chunk so playback starts in <1s, followed by ~8s chunks with 2-chunk Edge lookahead hints (&nbr=).
    const firstSegBytes = Math.min(segBytes, Math.max(188 * 1400, Math.floor((segBytes / 2) / 188) * 188));
    const baseProxy = await buildSignedProxyPath(target, "", ".ts", env);
    const chunks = [];
    for (let off = 0; off < alignedTotal;) {
      const step = off === 0 ? firstSegBytes : segBytes;
      const end = Math.min(alignedTotal - 1, off + step - 1);
      chunks.push({ off, end, len: end - off + 1 });
      off = end + 1;
    }
    const segLines = [];
    let maxSegDur = 1;
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      const segDur = Math.max(0.25, (c.len / alignedTotal) * durSec);
      if (segDur > maxSegDur) maxSegDur = segDur;
      const tspQ = tspParam ? `&tsp=${encodeURIComponent(tspParam)}` : "";
      const nextPairs = chunks.slice(i + 1, i + 3).map((nc) => `${nc.off}-${nc.end}`).join(",");
      const nbrQ = nextPairs ? `&nbr=${nextPairs}` : "";
      segLines.push(`#EXTINF:${segDur.toFixed(3)},`, `${baseProxy}&br=${c.off}-${c.end}${tspQ}${nbrQ}`);
    }
    const lines = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      `#EXT-X-TARGETDURATION:${Math.max(4, Math.ceil(maxSegDur))}`,
      "#EXT-X-MEDIA-SEQUENCE:0",
      "#EXT-X-PLAYLIST-TYPE:VOD",
      ...(startParam >= 2 ? [`#EXT-X-START:TIME-OFFSET=${startParam}.0,PRECISE=YES`] : []),
      ...segLines,
      "#EXT-X-ENDLIST",
    ];
    return new Response(lines.join("\n"), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
        "Cache-Control": "public, max-age=1800, s-maxage=3600",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
  const applyHlsStartOffset = (bodyText, sec) => {
    if (!sec || sec < 2 || !bodyText) return bodyText;
    let txt = bodyText;
    if (!txt.includes("#EXT-X-START:")) {
      txt = txt.replace(/^#EXTM3U\r?\n/i, `#EXTM3U\n#EXT-X-START:TIME-OFFSET=${sec}.0,PRECISE=YES\n`);
    }
    if (txt.includes("#EXT-X-STREAM-INF")) {
      txt = txt.replace(/(\/api\/rave\/stream\?[^\s"']+)/g, (m) => {
        if (m.includes("start=")) return m;
        return m.includes("&ext=.m3u8") ? m.replace("&ext=.m3u8", `&start=${sec}&ext=.m3u8`) : `${m}&start=${sec}`;
      });
    }
    return txt;
  };
  const expBucket = getQuantizedProxyExp();
  const edgeCache = getStreamEdgeCache();
  const cacheOrigin = getOnZoneCacheOrigin(url);
  const manCacheKey = (!isDirectEmbed && edgeCache)
    ? new Request(
        `${cacheOrigin}/__wl_edge_cache__/v365/man?u=${encodeURIComponent(target)}&r=${encodeURIComponent(ref)}&a=${encodeURIComponent(audParam)}&mh=${maxHeightParam}&ls=${abrLowStart ? 1 : 0}&ns=${noSubParam ? 1 : 0}&eb=${expBucket}`,
        { method: "GET" }
      )
    : null;
  if (manCacheKey) {
    try {
      const cachedMan = await edgeCache.match(manCacheKey);
      if (cachedMan) {
        if (startParam < 2 && ctx && edgeCache && !/mntplayer\.com/i.test(target)) {
          triggerEdgeLookaheadPrefetch(fastPlaylistHash(target), -1, cacheOrigin, edgeCache, ctx, 3);
        }
        if (startParam < 2) return cachedMan;
        const baseTxt = await cachedMan.text();
        const shiftedTxt = applyHlsStartOffset(baseTxt, startParam);
        const h = new Headers(cachedMan.headers);
        h.set("Cache-Control", "no-store");
        h.delete("Content-Length");
        return new Response(shiftedTxt, { status: 200, headers: h });
      }
    } catch {}
  }
  if (isDirectEmbed) {
    const unwrapped = await resolveEmbedHtmlToHls(target, fetchPublicWithRedirects).catch(() => null);
    if (!unwrapped?.url || !isPublicHttpUrl(unwrapped.url)) {
      return new Response("Upstream embed stream unavailable", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
    }
    target = unwrapped.url;
    ref = unwrapped.referer || inferStreamReferer(target) || ref;
  }
  const hdrs = { "User-Agent": UA_CHROME, Accept: "*/*" };
  if (ref) { hdrs.Referer = ref; try { hdrs.Origin = new URL(ref).origin; } catch {} }

  let up, finalBase;
  try {
    ({ resp: up, finalUrl: finalBase } = await fetchPublicWithRedirects(target, hdrs, 4, 14000));
    const isOkcdnHost = /okcdn\.ru/i.test(target);
    const isSprintHost = /sprintcdn|r66nv9ed|owphbf24|filemoon|byse/i.test(target);
    const isRateLimitHost = /mntplayer\.com/i.test(target);
    const maxRetries = (isOkcdnHost || isRateLimitHost || up.status === 429) ? 3 : (isSprintHost ? 2 : 1);
    for (let rTry = 0; rTry < maxRetries; rTry++) {
      const shouldRetry = isOkcdnHost
        ? (up.status === 400 || up.status === 403 || up.status === 429 || (up.status >= 500 && up.status <= 504))
        : (isSprintHost
          ? (up.status === 404 || up.status === 429 || (up.status >= 500 && up.status <= 504))
          : (up.status === 429 || (up.status >= 500 && up.status <= 504)));
      if (!shouldRetry) break;
      const is429 = up.status === 429;
      up.body?.cancel?.();
      const baseWait = is429 ? [380, 920, 1700][rTry] || 1700 : 180 * (rTry + 1);
      const jitter = Math.floor(Math.random() * 140);
      await new Promise((r) => setTimeout(r, baseWait + jitter));
      ({ resp: up, finalUrl: finalBase } = await fetchPublicWithRedirects(target, hdrs, 4, 14000));
    }
  } catch (err) {
    const msg = String(err?.message || "").includes("Blocked") ? "Blocked target URL" : "Upstream HLS fetch failed";
    return new Response(msg, { status: msg.startsWith("Blocked") ? 403 : 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }
  if (!up.ok) {
    const failStatus = up.status;
    up.body?.cancel?.();
    return new Response(`Upstream HLS ${failStatus}`, {
      status: 502,
      headers: {
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
        "X-Watchlivo-Upstream-Status": String(failStatus),
      },
    });
  }
  if (!isPublicHttpUrl(finalBase)) {
    up.body?.cancel?.();
    return new Response("Blocked redirect URL", { status: 403, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }

  const ct = (up.headers.get("Content-Type") || "").toLowerCase();
  const cl = Number(up.headers.get("Content-Length") || 0);
  if (ct.includes("svg") || ct.includes("javascript") || ct.includes("ecmascript") || (ct.includes("html") && cl > 2 * 1024 * 1024)) {
    up.body?.cancel?.();
    return new Response("Upstream returned non-playlist document", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }
  if (ct.includes("video/") || ct.includes("audio/") || (cl > 4 * 1024 * 1024 && !ct.includes("mpegurl"))) {
    up.body?.cancel?.();
    const loc = await buildSignedProxyPath(finalBase, ref, ct.includes("mp4") ? ".mp4" : ".ts", env);
    return new Response(null, { status: 302, headers: { Location: loc, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }

  const text = await up.text();
  const trimmedHead = text.trimStart();
  if (/^(?:<!doctype|<html|<script|<svg)/i.test(trimmedHead)) {
    return new Response("Upstream returned HTML instead of HLS", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }
  if (!trimmedHead.startsWith("#EXTM3U")) {
    if (ct.includes("html")) {
      return new Response("Upstream returned non-playlist document", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
    }
    const loc = await buildSignedProxyPath(finalBase, ref, ".mp4", env);
    return new Response(null, { status: 302, headers: { Location: loc, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }
  const cleanText = filterM3u8AdDiscontinuities(text);
  const isMaster = cleanText.includes("#EXT-X-STREAM-INF");
  const isVodComplete = isMaster || cleanText.includes("#EXT-X-ENDLIST");
  const primaryKeys = await getEdgeProxyCryptoKeys(env);
  const signCtx = primaryKeys.length
    ? { key: primaryKeys[0], exp: expBucket, prefixSigs: new Map(), localHostCache: new Map() }
    : null;
  const lines = cleanText.split(/\r?\n/);
  const out = [];
  const plHash = (!isMaster && isVodComplete) ? fastPlaylistHash(target) : "";
  const segList = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }
    if (trimmed.startsWith("#")) {
      if (/\bURI=["']/i.test(trimmed)) {
        const rewLine = await replaceAsyncUri(line, finalBase, ref, env, trimmed.startsWith("#EXT-X-MEDIA"), signCtx, audParam);
        if (rewLine !== null) out.push(rewLine);
      } else {
        out.push(line);
      }
      continue;
    }
    const popOrphanedSegTags = () => {
      while (out.length > 0) {
        const prev = String(out[out.length - 1] || "").trim();
        if (prev.startsWith("#EXTINF:") || prev.startsWith("#EXT-X-BYTERANGE:")) {
          out.pop();
        } else {
          break;
        }
      }
    };
    let abs = "";
    try { abs = new URL(trimmed, finalBase).toString(); } catch { popOrphanedSegTags(); out.push("# blocked-invalid-uri"); continue; }
    if (!isPublicHttpUrl(abs)) { popOrphanedSegTags(); out.push("# blocked-non-public-uri"); continue; }
    if (isAdSegmentOrPlaylistUrl(abs)) { popOrphanedSegTags(); out.push("# filtered-ad-uri"); continue; }
    if (isMaster || /\.m3u8(\?|$)/i.test(abs) || (/vixolity\.com/i.test(abs) && /\.gif(\?|$)/i.test(abs))) {
      const childExtra = { proxy_segs: "1", ext: ".m3u8" };
      if (audParam) childExtra.aud = audParam;
      out.push(await buildSignedStreamPath(abs, ref, childExtra, env, signCtx));
      continue;
    }
    const ext = /\.m4s(\?|$)/i.test(abs)
      ? ".m4s"
      : /\.mp4(\?|$)/i.test(abs)
      ? ".mp4"
      : /\.aac(\?|$)/i.test(abs)
      ? ".aac"
      : /\.m4a(\?|$)/i.test(abs)
      ? ".m4a"
      : /\.mp3(\?|$)/i.test(abs)
      ? ".mp3"
      : /\.vtt(\?|$)/i.test(abs)
      ? ".vtt"
      : ".ts";
    let proxiedPath = await buildSignedProxyPath(abs, ref, ext, env, signCtx);
    if (plHash && ext !== ".vtt") {
      const segIdx = segList.length;
      segList.push({ u: abs, e: ext });
      proxiedPath = `${proxiedPath}&ph=${plHash}&si=${segIdx}`;
    }
    out.push(proxiedPath);
  }
  if (plHash && segList.length >= 2 && !/mntplayer\.com/i.test(target)) {
    storePlaylistSegList(plHash, ref, segList, cacheOrigin, edgeCache, ctx);
    if (startParam < 2 && ctx && edgeCache) {
      triggerEdgeLookaheadPrefetch(plHash, -1, cacheOrigin, edgeCache, ctx, 4);
    }
  }
  let finalBody = out.join("\n");
  if (!isMaster && isVodComplete && !/#EXT-X-PLAYLIST-TYPE:/i.test(finalBody)) {
    finalBody = finalBody.replace(/^#EXTM3U\r?\n/i, "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n");
  }
  let variantHeader = "";
  if (isMaster) {
    const adapted = adaptMasterM3u8Variants(out, { maxHeight: maxHeightParam, lowStart: abrLowStart, aud: audParam, stripSubtitles: noSubParam });
    finalBody = adapted.body;
    variantHeader = adapted.heights.join(",");
  }
  const respHeaders = {
    "Content-Type": "application/vnd.apple.mpegurl",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": (isVodComplete && startParam < 2) ? "public, max-age=180" : "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (variantHeader) {
    respHeaders["X-Watchlivo-Variants"] = variantHeader;
    respHeaders["Access-Control-Expose-Headers"] = "X-Watchlivo-Variants, X-Watchlivo-Man-Cache";
  } else {
    respHeaders["Access-Control-Expose-Headers"] = "X-Watchlivo-Man-Cache";
  }
  if (manCacheKey && isVodComplete) {
    const bodyBytes = _SIG_ENCODER.encode(finalBody);
    const cacheResp = new Response(bodyBytes, {
      status: 200,
      headers: {
        ...respHeaders,
        "Content-Length": String(bodyBytes.byteLength),
        "Cache-Control": "public, max-age=300",
        "X-Watchlivo-Man-Cache": "HIT",
      },
    });
    const putP = edgeCache.put(manCacheKey, cacheResp).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(putP);
    respHeaders["X-Watchlivo-Man-Cache"] = "MISS";
  } else {
    respHeaders["X-Watchlivo-Man-Cache"] = "BYPASS";
  }
  const servedBody = startParam >= 2 ? applyHlsStartOffset(finalBody, startParam) : finalBody;
  return new Response(servedBody, {
    status: 200,
    headers: respHeaders,
  });
}

function setHlsMediaAttr(line, attr, value) {
  const re = new RegExp(`\\b${attr}=(?:"?(?:YES|NO)"?)`, "i");
  if (re.test(line)) return line.replace(re, `${attr}=${value}`);
  return `${String(line || "").replace(/[,\s]+$/, "")},${attr}=${value}`;
}

function extractAudioMediaInfo(line) {
  const langM = line.match(/LANGUAGE=["']([^"']+)["']/i);
  const nameM = line.match(/NAME=["']([^"']+)["']/i);
  const assocM = line.match(/ASSOC-LANGUAGE=["']([^"']+)["']/i);
  const grpM = line.match(/GROUP-ID=["']([^"']+)["']/i);
  const uriM = line.match(/\bURI=["']([^"']+)["']/i);
  let uriHint = uriM?.[1] || "";
  const sidM = uriHint.match(/[?&]sid=([^&#]+)/i);
  if (sidM?.[1]) {
    try {
      const b64 = sidM[1].replace(/-/g, "+").replace(/_/g, "/");
      uriHint = atob(b64);
    } catch {}
  }
  const rawLang = String(langM?.[1] || assocM?.[1] || "").replace(/İ/g, "i").replace(/I/g, "i").trim().toLowerCase();
  const rawName = String(nameM?.[1] || "").replace(/İ/g, "i").replace(/I/g, "i").trim().toLowerCase();
  const explicit = `${rawLang} ${rawName}`.trim();
  const info = `${rawLang} ${rawName} ${grpM?.[1] || ""} ${uriHint}`
    .replace(/İ/g, "i").replace(/I/g, "i").toLowerCase();
  return { rawLang, rawName, explicit, info };
}

const TR_AUDIO_WORD_RE = /(?<![a-z0-9çğıöşü])(?:tr|tur|turk|türk|turkish|türkçe|turkce|dublaj)(?![a-z0-9çğıöşü])/i;
const TR_AUDIO_COMPOUND_RE = /(?:turkcedublaj|türkçedublaj|trdub|audiotr|tracktr|turkishdub|audio[_-]?tr)/i;
const EN_AUDIO_WORD_RE = /(?<![a-z0-9çğıöşü])(?:en|eng|english|ingilizce)(?![a-z0-9çğıöşü])/i;
const EN_AUDIO_COMPOUND_RE = /(?:audio[_-]?en|engdub)/i;

function isTrAudioMediaLine(line) {
  const { rawLang, rawName, explicit, info } = extractAudioMediaInfo(line);
  if (/altyaz|sub(?:title)?/i.test(rawName || info) && !/dublaj/i.test(info)) return false;
  if (TR_AUDIO_WORD_RE.test(explicit) || TR_AUDIO_COMPOUND_RE.test(explicit)) return true;
  if (EN_AUDIO_WORD_RE.test(explicit) || EN_AUDIO_COMPOUND_RE.test(explicit)) return false;
  if (rawLang && rawLang !== "und" && !/^(?:tr|tur)(?:$|[-_])/i.test(rawLang)) return false;
  return TR_AUDIO_WORD_RE.test(info) || TR_AUDIO_COMPOUND_RE.test(info);
}

function isEnAudioMediaLine(line) {
  const { rawLang, explicit, info } = extractAudioMediaInfo(line);
  if (EN_AUDIO_WORD_RE.test(explicit) || EN_AUDIO_COMPOUND_RE.test(explicit)) return true;
  if (TR_AUDIO_WORD_RE.test(explicit) || TR_AUDIO_COMPOUND_RE.test(explicit)) return false;
  if (rawLang && rawLang !== "und" && !/^(?:en|eng)(?:$|[-_])/i.test(rawLang)) return false;
  return EN_AUDIO_WORD_RE.test(info) || EN_AUDIO_COMPOUND_RE.test(info);
}

export function applyMasterAudioPreference(lines, audParam = "") {
  const aud = String(audParam || "").trim().toLowerCase();
  const wantTr = aud === "tr" || aud === "tr-dub" || aud === "dub" || aud === "tur";
  const wantOrig = aud === "orig" || aud === "en" || aud === "eng" || aud === "original";
  const groups = new Map();
  lines.forEach((ln, idx) => {
    const t = String(ln || "").trim();
    if (!t.startsWith("#EXT-X-MEDIA") || !/TYPE=AUDIO/i.test(t)) return;
    const gm = t.match(/GROUP-ID=["']([^"']+)["']/i);
    const gid = gm?.[1] || "__default__";
    if (!groups.has(gid)) groups.set(gid, []);
    groups.get(gid).push({ idx, line: ln, isTr: isTrAudioMediaLine(t), isEn: isEnAudioMediaLine(t), isDefault: /\bDEFAULT=(?:"?YES"?)\b/i.test(t) });
  });
  if (!groups.size) return lines;
  const out = [...lines];
  for (const entries of groups.values()) {
    if (entries.length === 0) continue;
    if (entries.length === 1) {
      let nextLn = entries[0].line;
      if (!entries[0].isDefault) nextLn = setHlsMediaAttr(nextLn, "DEFAULT", "YES");
      if (!/\bAUTOSELECT=(?:"?YES"?)\b/i.test(nextLn)) nextLn = setHlsMediaAttr(nextLn, "AUTOSELECT", "YES");
      out[entries[0].idx] = nextLn;
      continue;
    }
    let targetEntry = null;
    const defCount = entries.filter((e) => e.isDefault).length;
    if (wantTr) {
      targetEntry = entries.find((e) => e.isTr) || null;
    } else if (wantOrig) {
      targetEntry = entries.find((e) => !e.isTr && e.isEn) || entries.find((e) => !e.isTr) || null;
    } else {
      const trEntry = entries.find((e) => e.isTr);
      const curDef = entries.find((e) => e.isDefault);
      if (trEntry) {
        // Prefer Turkish audio when no explicit aud=orig is requested, and normalize duplicate/missing DEFAULT=YES
        targetEntry = trEntry;
      } else if (!curDef || defCount !== 1) {
        targetEntry = entries.find((e) => e.isEn) || entries[0];
      } else if (!curDef.isTr && !curDef.isEn) {
        // Never leave a foreign dub (e.g. German `de` Almanca) as default when EN is available
        targetEntry = entries.find((e) => e.isEn) || null;
      }
    }
    if (!targetEntry) continue;
    for (const e of entries) {
      const isWinner = e.idx === targetEntry.idx;
      let nextLn = setHlsMediaAttr(e.line, "DEFAULT", isWinner ? "YES" : "NO");
      nextLn = setHlsMediaAttr(nextLn, "AUTOSELECT", isWinner ? "YES" : "NO");
      out[e.idx] = nextLn;
    }
  }
  return out;
}

export function adaptMasterM3u8Variants(rewrittenLines, { maxHeight = 0, lowStart = false, aud = "", stripSubtitles = false } = {}) {
  const lines = Array.isArray(rewrittenLines) ? rewrittenLines : String(rewrittenLines || "").split(/\r?\n/);
  const prefix = [];
  const variants = [];
  const tail = [];
  let seenFirstVariant = false;

  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    const trimmed = String(ln || "").trim();
    if (trimmed.startsWith("#EXT-X-MEDIA") || trimmed.startsWith("#EXT-X-SESSION-KEY")) {
      prefix.push(ln);
      continue;
    }
    if (trimmed.startsWith("#EXT-X-STREAM-INF")) {
      seenFirstVariant = true;
      const block = [ln];
      let j = i + 1;
      while (j < lines.length) {
        const nxt = String(lines[j] || "").trim();
        if (nxt.startsWith("#EXT-X-MEDIA") || nxt.startsWith("#EXT-X-SESSION-KEY")) {
          prefix.push(lines[j]);
          j += 1;
          continue;
        }
        if (nxt.startsWith("#EXT-X-STREAM-INF") || nxt.startsWith("# filtered-") || nxt.startsWith("# blocked-")) {
          j -= 1;
          break;
        }
        block.push(lines[j]);
        if (nxt && !nxt.startsWith("#")) {
          break;
        }
        j += 1;
      }
      const hasVariantUri = block.some((b) => {
        const bt = String(b || "").trim();
        return bt && !bt.startsWith("#");
      });
      if (hasVariantUri) {
        const resM = trimmed.match(/RESOLUTION=\d+x(\d+)/i);
        const bwM = trimmed.match(/BANDWIDTH=(\d+)/i);
        const height = resM ? Number(resM[1]) : 0;
        const bandwidth = bwM ? Number(bwM[1]) : 0;
        variants.push({ lines: block, height, bandwidth, order: variants.length });
      }
      i = j;
      continue;
    }
    if (!seenFirstVariant) prefix.push(ln);
    else tail.push(ln);
  }

  // Deduplicate fake ABR variants whose URI/sid+AUDIO group points to the exact same upstream playlist
  const dedupedByTarget = new Map();
  for (const v of variants) {
    const uriLine = String(v.lines?.[v.lines.length - 1] || "").trim();
    const sidM = uriLine.match(/[?&]sid=([^&#]+)/);
    const infAudM = String(v.lines?.[0] || "").match(/\bAUDIO=["']([^"']+)["']/i);
    const audGrpKey = infAudM?.[1] || "";
    const baseKey = sidM ? `sid:${sidM[1]}` : uriLine;
    const targetKey = baseKey ? `${baseKey}|aud:${audGrpKey}` : "";
    const prev = targetKey ? dedupedByTarget.get(targetKey) : null;
    if (!prev) {
      dedupedByTarget.set(targetKey || `idx:${v.order}`, v);
    } else if ((v.height > prev.height) || (v.height === prev.height && v.bandwidth > prev.bandwidth)) {
      dedupedByTarget.set(targetKey, v);
    }
  }
  const uniqueVariants = Array.from(dedupedByTarget.values());

  const heights = [...new Set(uniqueVariants.map((v) => v.height).filter((h) => h > 0))].sort((a, b) => a - b);

  const sortAsc = (arr) => [...arr].sort((a, b) => {
    const ha = a.height || Math.round(a.bandwidth / 4500);
    const hb = b.height || Math.round(b.bandwidth / 4500);
    return (ha - hb) || (a.bandwidth - b.bandwidth) || (a.order - b.order);
  });

  let selected = uniqueVariants;
  if (uniqueVariants.length > 1 && maxHeight > 0) {
    const maxBwFallback = maxHeight <= 360 ? 1_100_000 : maxHeight <= 480 ? 1_900_000 : maxHeight <= 720 ? 3_800_000 : 7_500_000;
    const filtered = uniqueVariants.filter((v) => (v.height > 0 ? v.height <= maxHeight + 40 : (v.bandwidth > 0 && v.bandwidth <= maxBwFallback)));
    if (filtered.length > 0) {
      selected = filtered;
    } else {
      // Never empty the master playlist: fall back to the single lowest variant available.
      selected = [sortAsc(uniqueVariants)[0]];
    }
  }

  if (selected.length > 1) {
    // Always sort variants ascending (lowest -> highest) so hls.js level indices and autoLevelCapping/startLevel: 0
    // are never inverted, and Apple AVPlayer (iOS Safari / IPA) starts cleanly from the lowest variant.
    selected = sortAsc(selected);
  }

  // Prune orphaned #EXT-X-MEDIA:TYPE=AUDIO groups when variant filtering removed all variants referencing them
  const usedAudioGroups = new Set();
  for (const v of selected) {
    const inf = String(v.lines?.[0] || "");
    const am = inf.match(/\bAUDIO=["']([^"']+)["']/i);
    if (am?.[1]) usedAudioGroups.add(am[1]);
  }
  const survivingAudioGroups = new Set();
  const filteredPrefix = prefix
    .filter((ln) => {
      const t = String(ln || "").trim();
      if (stripSubtitles && t.startsWith("#EXT-X-MEDIA") && /TYPE=SUBTITLES/i.test(t)) {
        // v308: Strip monolithic VTT subtitle renditions for iOS AVPlayer so video.buffered never falsely jumps to 100% or stalls on subtitle sync.
        return false;
      }
      if (t.startsWith("#EXT-X-MEDIA") && /TYPE=AUDIO/i.test(t)) {
        const gm = t.match(/GROUP-ID=["']([^"']+)["']/i);
        const gid = gm?.[1] || "";
        if (usedAudioGroups.size && gid && !usedAudioGroups.has(gid)) {
          return false;
        }
        if (gid) survivingAudioGroups.add(gid);
      }
      return true;
    })
    .map((ln) => {
      const t = String(ln || "").trim();
      // v308: Never leave upstream TYPE=SUBTITLES as DEFAULT=YES/AUTOSELECT=YES (Watchlivo renders subtitles cleanly via SubtitleDubController).
      if (t.startsWith("#EXT-X-MEDIA") && /TYPE=SUBTITLES/i.test(t)) {
        let nextLn = setHlsMediaAttr(ln, "DEFAULT", "NO");
        nextLn = setHlsMediaAttr(nextLn, "AUTOSELECT", "NO");
        return nextLn;
      }
      return ln;
    });

  // Strip dangling AUDIO="<group>" (and stripped SUBTITLES="<group>") attributes on variants
  const cleanedSelected = selected.map((v) => {
    if (!v.lines?.length) return v;
    let inf = String(v.lines[0] || "");
    let changed = false;
    const am = inf.match(/,?\s*AUDIO=["']([^"']+)["']/i);
    if (am && !survivingAudioGroups.has(am[1])) {
      inf = inf.replace(/,?\s*AUDIO=["'][^"']+["']/i, "");
      changed = true;
    }
    if (stripSubtitles && /\bSUBTITLES=["'][^"']+["']/i.test(inf)) {
      inf = inf.replace(/,?\s*SUBTITLES=["'][^"']+["']/i, "");
      changed = true;
    }
    if (changed) {
      return { ...v, lines: [inf, ...v.lines.slice(1)] };
    }
    return v;
  });

  const styledPrefix = applyMasterAudioPreference(filteredPrefix, aud);
  const audNorm = String(aud || "").trim().toLowerCase();
  const wantTrVar = audNorm === "tr" || audNorm === "tr-dub" || audNorm === "dub" || audNorm === "tur";
  const wantOrigVar = audNorm === "orig" || audNorm === "en" || audNorm === "eng" || audNorm === "original";
  let finalSelected = cleanedSelected;
  if ((wantTrVar || wantOrigVar) && survivingAudioGroups.size > 1) {
    const trGrpIds = new Set();
    const origGrpIds = new Set();
    for (const ln of styledPrefix) {
      const t = String(ln || "").trim();
      if (!t.startsWith("#EXT-X-MEDIA") || !/TYPE=AUDIO/i.test(t)) continue;
      const gm = t.match(/GROUP-ID=["']([^"']+)["']/i);
      const gid = gm?.[1] || "";
      if (!gid) continue;
      if (isTrAudioMediaLine(t)) trGrpIds.add(gid);
      else origGrpIds.add(gid);
    }
    const targetGrpSet = wantTrVar ? trGrpIds : origGrpIds;
    if (targetGrpSet.size > 0 && targetGrpSet.size < survivingAudioGroups.size) {
      const filteredVars = cleanedSelected.filter((v) => {
        const am = String(v.lines?.[0] || "").match(/\bAUDIO=["']([^"']+)["']/i);
        return am?.[1] && targetGrpSet.has(am[1]);
      });
      if (filteredVars.length > 0) finalSelected = filteredVars;
    }
  }
  const rebuilt = [
    ...styledPrefix,
    ...finalSelected.flatMap((v) => v.lines),
    ...tail,
  ];
  return { body: rebuilt.join("\n"), heights };
}

async function replaceAsyncUri(line, base, ref, env, isMediaPlaylist, signCtx = null, audParam = "") {
  const m = line.match(/\bURI=["']([^"']+)["']/i);
  if (!m) return line;
  const rawUriVal = String(m[1] || "").trim();
  const isMediaTag = line.trim().startsWith("#EXT-X-MEDIA");
  if (!rawUriVal || /^(?:undefined|null)$/i.test(rawUriVal)) {
    return isMediaTag ? null : line;
  }
  let abs = "";
  try { abs = new URL(rawUriVal, base).toString(); } catch { return isMediaTag ? null : line.replace(m[0], 'URI="#blocked"'); }
  if (!isPublicHttpUrl(abs)) return isMediaTag ? null : line.replace(m[0], 'URI="#blocked"');
  const isDirectSubFile = /\.(?:vtt|srt|ttml|dfxp)(\?|$)/i.test(abs);
  if (isMediaTag && /TYPE=SUBTITLES/i.test(line) && isDirectSubFile) {
    const subRew = await buildSignedSubtitlePath(abs, ref, {}, env, signCtx);
    return line.replace(m[0], `URI="${subRew}"`);
  }
  const isKeyLine = line.includes("#EXT-X-KEY") || line.includes("#EXT-X-SESSION-KEY");
  const childExtra = { proxy_segs: "1", ext: ".m3u8" };
  if (audParam) childExtra.aud = audParam;
  const rew = (!isKeyLine && (isMediaPlaylist || /\.m3u8(\?|$)/i.test(abs) || (/vixolity\.com/i.test(abs) && /\.gif(\?|$)/i.test(abs))))
    ? await buildSignedStreamPath(abs, ref, childExtra, env, signCtx)
    : await buildSignedProxyPath(abs, ref, isKeyLine ? ".key" : ".mp4", env, signCtx);
  return line.replace(m[0], `URI="${rew}"`);
}

function resolveFallbackContentType(extHint, target) {
  const hint = `${String(extHint || "").toLowerCase()} ${String(target || "").toLowerCase()}`;
  if (hint.includes(".mp4")) return "video/mp4";
  if (hint.includes(".m4s")) return "video/iso.segment";
  if (hint.includes(".webm")) return "video/webm";
  if (hint.includes(".mp3")) return "audio/mpeg";
  if (hint.includes(".m4a") || hint.includes(".aac")) return "audio/mp4";
  if (hint.includes(".m3u8")) return "application/vnd.apple.mpegurl";
  if (hint.includes(".vtt")) return "text/vtt; charset=utf-8";
  if (hint.includes(".srt")) return "application/x-subrip; charset=utf-8";
  if (hint.includes(".key")) return "application/octet-stream";
  return "video/mp2t";
}

export function detectCloakedMediaInfo(buf, extHint = "", hasRange = false) {
  if (!buf || buf.length < 2) return { mime: "", stripOffset: 0 };
  const sampleLen = Math.min(buf.length, 64);
  let hasBin = false;
  let binCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i];
    if (b < 0x09 || (b > 0x0d && b < 0x20) || b >= 0x7f) {
      hasBin = true;
      binCount++;
    }
  }
  if (buf[0] === 0x47 && ((buf.length >= 189 && buf[188] === 0x47) || hasBin)) {
    return { mime: "video/mp2t", stripOffset: 0 };
  }
  if (buf.length >= 3 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    return { mime: String(extHint || "").toLowerCase() === ".aac" ? "audio/aac" : "video/mp2t", stripOffset: 0 };
  }
  if (buf[0] === 0xff && (buf[1] & 0xf0) === 0xf0 && hasBin) {
    return { mime: "audio/aac", stripOffset: 0 };
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { mime: "video/webm", stripOffset: 0 };
  }
  if (buf.length >= 8) {
    const box = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
    if (box === "ftyp" || box === "moof" || box === "styp" || box === "sidx" || box === "mdat") {
      return {
        mime: String(extHint || "").toLowerCase() === ".m4s" ? "video/iso.segment" : "video/mp4",
        stripOffset: 0,
      };
    }
  }
  // Scan first 1024 bytes for prepended fake image/PNG/CSS header before 3 consecutive MPEG-TS 0x47 sync bytes
  const hasCloakedWrapper =
    (buf[0] === 0x89 && buf[1] === 0x50) ||
    (buf[0] === 0xff && buf[1] === 0xd8) ||
    (buf.length >= 3 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) ||
    (buf[0] === 0x52 && buf[1] === 0x49) ||
    (buf[0] === 0x42 && buf[1] === 0x4d) ||
    (buf.length >= 4 && buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) ||
    buf[0] === 0x3c ||
    (buf[0] === 0x2f && buf[1] === 0x2a) ||
    buf[0] === 0x40 ||
    (buf.length >= 4 && String.fromCharCode(buf[0], buf[1], buf[2], buf[3]).toLowerCase() === "body");
  const scanMax = Math.min(buf.length - 377, 1024);
  if (hasCloakedWrapper && scanMax >= 1) {
    for (let i = 1; i <= scanMax; i++) {
      if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) {
        return { mime: "video/mp2t", stripOffset: i };
      }
    }
  }
  // Reject genuine RIFF/WEBP images (e.g. Vidzee planetaryodyssey.xyz 72-byte WebP placeholders) when no TS sync bytes were found.
  if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    return { mime: "", stripOffset: 0 };
  }
  // Allow encrypted AES-128 HLS segments/keys or audio/mid-file Range MP4 chunks if clearly binary and NOT HTML/JS/SVG
  const lowExt = String(extHint || "").toLowerCase();
  const headTxt = new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(0, Math.min(buf.length, 96))).trimStart();
  const isMarkupOrJs = /^(?:<!doctype|<html|<script|<svg|function\s|\(function|var\s|const\s|let\s|\{")/i.test(headTxt);
  if (lowExt === ".key" && buf.length >= 8 && buf.length <= 256 && !isMarkupOrJs) {
    return { mime: "application/octet-stream", stripOffset: 0 };
  }
  if ((lowExt === ".ts" || lowExt === ".m4s" || lowExt === ".mp4" || lowExt === ".aac" || lowExt === ".m4a" || lowExt === ".mp3") && (binCount >= 6 || (hasRange && hasBin)) && !isMarkupOrJs) {
    return { mime: resolveFallbackContentType(lowExt, ""), stripOffset: 0 };
  }
  return { mime: "", stripOffset: 0 };
}

export function detectCloakedMediaMime(buf, extHint = "", hasRange = false) {
  return detectCloakedMediaInfo(buf, extHint, hasRange).mime;
}

async function readNonEmptyHeadChunk(reader) {
  let first = null;
  for (let i = 0; i < 4; i++) {
    const { done, value } = await reader.read();
    if (value && value.length > 0) {
      first = value;
      break;
    }
    if (done) return null;
  }
  if (!first || first.length >= 1408) return first;
  // First chunk is small (< 1408B); accumulate up to ~1408 bytes so cloaked PNG/CSS headers and full 3-sync-byte TS scans work cleanly
  const chunks = [first];
  let total = first.length;
  for (let i = 0; i < 16 && total < 1408; i++) {
    const { done, value } = await reader.read();
    if (value && value.length > 0) {
      chunks.push(value);
      total += value.length;
    }
    if (done) break;
  }
  if (chunks.length === 1) return first;
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.length;
  }
  return merged;
}

const _CVD_AUTH_CACHE = new Map();
async function resolveCvdAuth(cvdKey, forceRefresh = false) {
  const k = String(cvdKey || "").trim();
  if (!k) return null;
  const cached = _CVD_AUTH_CACHE.get(k);
  if (!forceRefresh && cached && cached.exp > Date.now()) {
    return cached;
  }
  try {
    const { resp } = await fetchPublicWithRedirects(
      `https://video.cizgivedizi.org/yetki.php?k=${encodeURIComponent(k)}`,
      {
        "User-Agent": UA_CHROME,
        Accept: "*/*",
        "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8",
        Origin: "https://cizgivedizi.org",
        Referer: "https://cizgivedizi.org/",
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
    const rawSetCookies = typeof resp.headers.getSetCookie === "function"
      ? resp.headers.getSetCookie()
      : String(resp.headers.get("set-cookie") || "").split(/,(?=\s*[A-Za-z0-9_-]+=)/);
    resp.body?.cancel?.();
    if (!/^\/[A-Za-z0-9_-]{43}$/.test(opaquePath)) return null;
    const cookiePairs = [];
    for (const sc of rawSetCookies) {
      const nv = String(sc || "").split(";")[0].trim();
      if (nv && nv.includes("=")) cookiePairs.push(nv);
    }
    const cookie = cookiePairs.join("; ");
    if (!cookie) return null;
    const entry = {
      cookie,
      targetUrl: `https://video.cizgivedizi.org${opaquePath}`,
      exp: Date.now() + 40_000,
    };
    if (_CVD_AUTH_CACHE.size > 200) _CVD_AUTH_CACHE.clear();
    _CVD_AUTH_CACHE.set(k, entry);
    return entry;
  } catch {
    return null;
  }
}

export async function handleEdgeStreamProxy(request, url, env, ctx = null) {
  if (request?.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range, Content-Type",
        "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  const target = (url.searchParams.get("url") || url.searchParams.get("u") || "").trim();
  if (!target) return new Response("Missing stream URL", { status: 400, headers: { "Cache-Control": "no-store" } });
  if (!isPublicHttpUrl(target)) {
    return new Response("Blocked target URL", { status: 403, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }
  const explicitRef = (url.searchParams.get("referer") || url.searchParams.get("ref") || "").trim();
  const ref = (explicitRef || inferStreamReferer(target)).trim();
  const sig = (url.searchParams.get("sig") || "").trim();
  const sigOk = (await verifyProxySig(target, explicitRef, sig, env))
    || (!explicitRef && ref ? await verifyProxySig(target, ref, sig, env) : false);
  if (!sigOk) {
    return new Response("Invalid or expired stream signature", { status: 403, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
  }

  let extHint = (url.searchParams.get("ext") || "").toLowerCase();
  if (!extHint) {
    try {
      const pm = new URL(target).pathname.match(/\.(ts|m4s|mp4|aac|m4a|mp3|key|vtt|srt|m3u8)$/i);
      if (pm) extHint = `.${pm[1].toLowerCase()}`;
    } catch {}
  }

  const reqMethod = request?.method === "HEAD" ? "HEAD" : "GET";
  const rawBr = (url.searchParams.get("br") || "").trim();
  const brMatch = rawBr.match(/^(\d+)-(\d+)$/);
  const brStart = brMatch ? Number(brMatch[1]) : -1;
  const brEnd = brMatch ? Number(brMatch[2]) : -1;
  const hasSyntheticBr = Boolean(brMatch && brStart >= 0 && brEnd >= brStart && (brEnd - brStart) <= 8_000_000);
  const br = hasSyntheticBr ? `${brStart}-${brEnd}` : "";
  const inflightKey = br ? `${target}|br=${br}` : target;
  const tspRaw = (url.searchParams.get("tsp") || "").trim();
  const tspParam = hasSyntheticBr ? tspRaw : "";
  const tspCacheQ = tspRaw ? `&tsp=${encodeURIComponent(tspRaw.slice(0, 80))}` : "";
  const nbrParam = hasSyntheticBr ? (url.searchParams.get("nbr") || "").trim() : "";
  const rangeHdr = hasSyntheticBr ? `bytes=${brStart}-${brEnd}` : request?.headers?.get("Range");
  const isUnrangedGet = reqMethod === "GET" && (!request?.headers?.get("Range") || hasSyntheticBr);
  const phParam = (url.searchParams.get("ph") || "").trim();
  const siRaw = url.searchParams.get("si");
  const siParam = (siRaw !== null && siRaw !== "") ? Number(siRaw) : -1;
  const isHlsMediaSeg =
    hasSyntheticBr ||
    Boolean(phParam) ||
    extHint === ".ts" ||
    extHint === ".m4s" ||
    extHint === ".aac" ||
    extHint === ".m4a" ||
    extHint === ".key" ||
    /\.(?:ts|m4s|aac|m4a|key)(\?|$)/i.test(target) ||
    target.includes("/r6/s/") ||
    target.includes("/hls/");
  const edgeCache = getStreamEdgeCache();
  const cacheOrigin = getOnZoneCacheOrigin(url);
  if (phParam && Number.isInteger(siParam) && siParam >= 0 && isUnrangedGet && isHlsMediaSeg && edgeCache && ctx && !/mntplayer\.com/i.test(target)) {
    triggerEdgeLookaheadPrefetch(phParam, siParam, cacheOrigin, edgeCache, ctx, 4);
  }
  // v320: Background 2-chunk Edge Cache lookahead prefetch for synthetic Google Drive MPEG-TS HLS segments!
  if (hasSyntheticBr && nbrParam && reqMethod === "GET" && edgeCache && ctx?.waitUntil) {
    const nextRanges = nbrParam.split(",").slice(0, 2).map((p) => p.match(/^(\d+)-(\d+)$/)).filter(Boolean);
    if (nextRanges.length) {
      let patPrefixBytes = null;
      if (tspParam) {
        try {
          const norm = tspParam.replace(/-/g, "+").replace(/_/g, "/");
          const pad = norm + "=".repeat((4 - (norm.length % 4)) % 4);
          const bin = atob(pad);
          if (bin.length === 188 || bin.length === 376) {
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            if (arr[0] === 0x47) patPrefixBytes = arr;
          }
        } catch {}
      }
      ctx.waitUntil((async () => {
        for (const m of nextRanges) {
          const ns = Number(m[1]), ne = Number(m[2]);
          if (ne < ns || ne - ns > 8_000_000) continue;
          const nKeyStr = `${target}|br=${ns}-${ne}`;
          if (_INFLIGHT_PREFETCH.has(nKeyStr) || _INFLIGHT_PREFETCH.size >= 40) continue;
          const nCacheKey = new Request(`${cacheOrigin}/__wl_edge_cache__/v237/seg?u=${encodeURIComponent(target)}&br=${ns}-${ne}${tspCacheQ}`, { method: "GET" });
          try {
            if (await edgeCache.match(nCacheKey)) continue;
          } catch {}
          const pfP = (async () => {
            try {
              const pHdrs = new Headers({ "User-Agent": UA_CHROME, Accept: "*/*", Range: `bytes=${ns}-${ne}` });
              const { resp: pr } = await fetchPublicWithRedirects(target, pHdrs, 4, 8000, undefined, true, "GET");
              if (!pr || (pr.status !== 200 && pr.status !== 206)) { pr?.body?.cancel?.(); return; }
              const pCt = (pr.headers.get("Content-Type") || "").toLowerCase();
              const pCl = Number(pr.headers.get("Content-Length") || 0);
              if (pCt.includes("text/html") || pCt.includes("application/xhtml+xml") || (pr.status === 200 && pCl > 12_000_000)) {
                pr.body?.cancel?.();
                return;
              }
              let pBuf = new Uint8Array(await pr.arrayBuffer());
              if (pBuf.length === 0 || (pr.status === 200 && pBuf.length > 12_000_000)) return;
              if (pBuf.length >= 15) {
                const pHead = new TextDecoder("utf-8", { fatal: false }).decode(pBuf.subarray(0, 64)).trimStart().toLowerCase();
                if (pHead.startsWith("<!doctype") || pHead.startsWith("<html")) return;
              }
              if (ns > 0 && patPrefixBytes && pBuf.length >= 188) {
                const hasPat = pBuf[0] === 0x47 && (pBuf[1] & 0x1f) === 0 && pBuf[2] === 0;
                if (!hasPat) {
                  const comb = new Uint8Array(patPrefixBytes.length + pBuf.length);
                  comb.set(patPrefixBytes, 0);
                  comb.set(pBuf, patPrefixBytes.length);
                  pBuf = comb;
                }
              }
              await edgeCache.put(nCacheKey, new Response(pBuf, {
                status: 200,
                headers: {
                  "Content-Type": "video/mp2t",
                  "Content-Length": String(pBuf.length),
                  "Access-Control-Allow-Origin": "*",
                  "Access-Control-Expose-Headers": "Content-Length, X-Watchlivo-Seg-Cache",
                  "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600",
                  "X-Watchlivo-Seg-Cache": "HIT",
                },
              }));
            } catch {}
          })();
          _INFLIGHT_PREFETCH.set(nKeyStr, pfP);
          pfP.finally(() => { if (_INFLIGHT_PREFETCH.get(nKeyStr) === pfP) _INFLIGHT_PREFETCH.delete(nKeyStr); });
          await pfP;
        }
      })());
    }
  }
  // Key segment cache by upstream target URL on active Cloudflare zone (ignoring per-user sig/exp) so Host + all Guests hit Edge Cache!
  const segCacheKey = (edgeCache && isUnrangedGet && isHlsMediaSeg)
    ? new Request(`${cacheOrigin}/__wl_edge_cache__/v237/seg?u=${encodeURIComponent(target)}${hasSyntheticBr ? `&br=${brStart}-${brEnd}${tspCacheQ}` : ""}`, { method: "GET" })
    : null;
  if (segCacheKey) {
    try {
      const cachedSeg = await edgeCache.match(segCacheKey);
      if (cachedSeg) return cachedSeg;
      // Coalesce with an already-running Edge prefetch or concurrent peer segment fetch so 10+ room viewers don't stampede origin!
      const inflightP = _INFLIGHT_PREFETCH.get(inflightKey);
      if (inflightP) {
        await Promise.race([inflightP, new Promise((r) => setTimeout(r, 2200))]).catch(() => {});
        const coalescedHit = await edgeCache.match(segCacheKey);
        if (coalescedHit) return coalescedHit;
      }
    } catch {}
  }

  let releaseInflight = null;
  if (segCacheKey && !_INFLIGHT_PREFETCH.has(inflightKey) && _INFLIGHT_PREFETCH.size < 40) {
    const p = new Promise((resolve) => { releaseInflight = resolve; });
    _INFLIGHT_PREFETCH.set(inflightKey, p);
    p.finally(() => {
      if (_INFLIGHT_PREFETCH.get(inflightKey) === p) _INFLIGHT_PREFETCH.delete(inflightKey);
    });
  }
  const doneInflight = () => {
    if (releaseInflight) {
      const fn = releaseInflight;
      releaseInflight = null;
      fn();
    }
  };

  const isHakuna = /hakunaymatata\.com/i.test(target);
  const hdrs = new Headers({
    "User-Agent": isHakuna
      ? "com.community.oneroom/50020115 (Linux; U; Android 15; en_US; OPPO CPH2579; Build/AP3A.240905.015.A2; Cronet/140.0.7339.51)"
      : UA_CHROME,
    Accept: "*/*",
  });
  if (ref && !isHakuna) {
    hdrs.set("Referer", ref);
    try { hdrs.set("Origin", new URL(ref).origin); } catch {}
  }
  if (rangeHdr) hdrs.set("Range", rangeHdr);
  const cvdK = (url.searchParams.get("cvd_k") || "").trim();
  const isCvdVideo = /^https:\/\/video\.cizgivedizi\.(?:org|net)\//i.test(target) && Boolean(cvdK);
  let effectiveTarget = target;
  if (isCvdVideo) {
    const cvdAuth = await resolveCvdAuth(cvdK, false);
    if (cvdAuth) {
      effectiveTarget = cvdAuth.targetUrl;
      hdrs.set("Cookie", cvdAuth.cookie);
      hdrs.set("Referer", "https://cizgivedizi.org/");
      hdrs.delete("Origin");
      hdrs.set("Sec-Fetch-Dest", "video");
      hdrs.set("Sec-Fetch-Mode", "no-cors");
      hdrs.set("Sec-Fetch-Site", "same-site");
    }
  }
  let handedOffToCachePut = false;
  const segFirstTimeoutMs = isHlsMediaSeg ? 9000 : 18000;
  const segRetryTimeoutMs = isHlsMediaSeg ? 11000 : 18000;
  try {
    const cfOpts = (isUnrangedGet && isHlsMediaSeg && !hasSyntheticBr) ? { cacheEverything: true, cacheTtl: 1800 } : undefined;
    let up;
    try {
      ({ resp: up } = await fetchPublicWithRedirects(effectiveTarget, hdrs, 4, segFirstTimeoutMs, cfOpts, true, reqMethod));
    } catch (firstFetchErr) {
      if (!isHlsMediaSeg || String(firstFetchErr?.message || "").includes("Blocked")) throw firstFetchErr;
      await new Promise((r) => setTimeout(r, 220));
      ({ resp: up } = await fetchPublicWithRedirects(effectiveTarget, hdrs, 4, segRetryTimeoutMs, undefined, true, reqMethod));
    }
    if (isCvdVideo && up.status === 403) {
      up.body?.cancel?.();
      const freshCvd = await resolveCvdAuth(cvdK, true);
      if (freshCvd) {
        effectiveTarget = freshCvd.targetUrl;
        hdrs.set("Cookie", freshCvd.cookie);
        ({ resp: up } = await fetchPublicWithRedirects(effectiveTarget, hdrs, 4, segRetryTimeoutMs, undefined, true, reqMethod));
      }
    }
    const isTransientSegErr = (st) =>
      (isHlsMediaSeg && (st === 429 || (st >= 500 && st <= 504) || (st >= 520 && st <= 526))) ||
      (st === 404 && isHlsMediaSeg && /sprintcdn|r66nv9ed|owphbf24|filemoon|byse|vmbox/i.test(target)) ||
      (st === 400 && /okcdn\.ru/i.test(target));
    // v317 + v407: On 429 rate-limit bursts (e.g. vod.mntplayer.com:8443 1080p Turkish series), retry up to 3x with jittered backoff before failing over!
    const segMaxRetries = (up.status === 429 || /mntplayer\.com/i.test(target)) ? 3 : 1;
    for (let sTry = 0; sTry < segMaxRetries && isTransientSegErr(up.status); sTry++) {
      const was429 = up.status === 429;
      up.body?.cancel?.();
      const baseWait = was429 ? ([420, 1050, 1900][sTry] || 1900) : (/mntplayer\.com/i.test(target) ? 320 * (sTry + 1) : 180);
      const jitter = Math.floor(Math.random() * 160);
      await new Promise((r) => setTimeout(r, baseWait + jitter));
      ({ resp: up } = await fetchPublicWithRedirects(effectiveTarget, hdrs, 4, segRetryTimeoutMs, undefined, true, reqMethod));
    }
    const upCt = (up.headers.get("Content-Type") || "").toLowerCase();
    if (!up.ok && (up.status === 429 || upCt.includes("html") || upCt.includes("javascript") || upCt.includes("ecmascript") || upCt.includes("xml") || upCt.includes("text/plain"))) {
      const failStatus = up.status;
      up.body?.cancel?.();
      return new Response(`Upstream ${failStatus}`, {
        status: 502,
        headers: {
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
          "X-Watchlivo-Upstream-Status": String(failStatus),
        },
      });
    }
    if (upCt.includes("application/xhtml+xml") || upCt.includes("image/svg+xml")) {
      up.body?.cancel?.();
      return new Response("Disallowed upstream content type", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
    }
    let outBody = up.body;
    let cloakedMime = "";
    let stripOffset = 0;
    const needsCloakSniff =
      upCt.includes("text/html") ||
      upCt.includes("text/css") ||
      upCt.includes("javascript") ||
      upCt.includes("ecmascript") ||
      upCt.includes("text/plain") ||
      upCt.includes("font") ||
      (upCt.startsWith("image/") && (extHint === ".ts" || extHint === ".m4s" || extHint === ".mp4" || extHint === ".aac" || extHint === ".m4a" || extHint === ".mp3"));
    if (needsCloakSniff) {
      if (request?.method === "HEAD") {
        const isAllowedHeadExt = extHint === ".ts" || extHint === ".m4s" || extHint === ".mp4" || extHint === ".aac" || extHint === ".m4a" || extHint === ".mp3" || extHint === ".key";
        if (!isAllowedHeadExt) {
          up.body?.cancel?.();
          return new Response("Disallowed upstream content type", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
        }
        cloakedMime = resolveFallbackContentType(extHint, target);
      } else if (up.body) {
        const reader = up.body.getReader();
        const headBuf = await readNonEmptyHeadChunk(reader);
        const sniff = detectCloakedMediaInfo(headBuf, extHint, Boolean(rangeHdr));
        cloakedMime = sniff.mime;
        stripOffset = sniff.stripOffset || 0;
        const headAscii = headBuf
          ? new TextDecoder("utf-8", { fatal: false }).decode(headBuf.subarray(0, Math.min(headBuf.length, 64))).replace(/^\ufeff/, "").trimStart()
          : "";
        const isValidTextMedia = upCt.includes("text/plain") && /^(?:#extm3u|webvtt|\d+\r?\n\d{2}:\d{2})/i.test(headAscii);
        if (!cloakedMime && !isValidTextMedia) {
          try { await reader.cancel(); } catch {}
          return new Response("Disallowed upstream content type", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
        }
        if (isValidTextMedia && !cloakedMime) {
          cloakedMime = resolveFallbackContentType(extHint, target);
        }
        const firstOutChunk = headBuf ? (stripOffset > 0 ? headBuf.subarray(stripOffset) : headBuf) : null;
        outBody = new ReadableStream({
          start(controller) {
            if (firstOutChunk && firstOutChunk.length > 0) controller.enqueue(firstOutChunk);
          },
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) controller.close();
              else controller.enqueue(value);
            } catch (err) {
              try { await reader.cancel(); } catch {}
              controller.error(err);
            }
          },
          cancel(reason) {
            return reader.cancel(reason);
          },
        });
      }
    }
    const outHdrs = new Headers();
    for (const k of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"]) {
      const v = up.headers.get(k);
      if (v) outHdrs.set(k, v);
    }
    if (stripOffset > 0) {
      outHdrs.delete("Content-Length");
    }
    const rawOutCt = (outHdrs.get("Content-Type") || "").toLowerCase();
    if (cloakedMime) {
      outHdrs.set("Content-Type", cloakedMime);
    } else if (
      !outHdrs.has("Content-Type") ||
      rawOutCt.includes("octet-stream") ||
      rawOutCt.includes("font") ||
      rawOutCt.includes("text/css") ||
      rawOutCt.includes("javascript") ||
      rawOutCt.includes("ecmascript")
    ) {
      outHdrs.set("Content-Type", resolveFallbackContentType(extHint, target));
    }
    outHdrs.set("Access-Control-Allow-Origin", "*");
    outHdrs.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, X-Watchlivo-Seg-Cache");
    outHdrs.set("Vary", "Range");
    outHdrs.set("X-Content-Type-Options", "nosniff");
    outHdrs.set("Content-Security-Policy", "sandbox");
    const isPartial = Boolean(rangeHdr || up.status === 206);
    outHdrs.set(
      "Cache-Control",
      !up.ok ? "no-store" : (isPartial ? "private, max-age=300" : (isHlsMediaSeg ? "public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600" : "public, max-age=300"))
    );
    if (reqMethod === "HEAD") {
      up.body?.cancel?.();
      return new Response(null, { status: up.status, headers: outHdrs });
    }
    // v319: Synthetic byte-range MPEG-TS HLS segment -> return 200 OK video/mp2t (prepend PAT+PMT on mid-file seeks so any random seek decodes immediately) & cache on Edge!
    if (hasSyntheticBr && (up.status === 200 || up.status === 206)) {
      const segHdrs = new Headers({
        "Content-Type": "video/mp2t",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Length, X-Watchlivo-Seg-Cache",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600",
      });
      if (reqMethod === "HEAD") {
        up.body?.cancel?.();
        return new Response(null, { status: 200, headers: segHdrs });
      }
      const synCl = Number(up.headers.get("Content-Length") || 0);
      if ((upCt.includes("text/html") && !cloakedMime) || (up.status === 200 && synCl > 12_000_000)) {
        outBody?.cancel?.();
        return new Response("Disallowed upstream response", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
      }
      const rawBuf = new Uint8Array(await (outBody ? new Response(outBody).arrayBuffer() : up.arrayBuffer()));
      if (rawBuf.length === 0 || (up.status === 200 && rawBuf.length > 12_000_000)) {
        return new Response("Disallowed upstream response size", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
      }
      if (rawBuf.length >= 15) {
        const synHead = new TextDecoder("utf-8", { fatal: false }).decode(rawBuf.subarray(0, 64)).trimStart().toLowerCase();
        if (synHead.startsWith("<!doctype") || synHead.startsWith("<html")) {
          return new Response("Disallowed upstream HTML response", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
        }
      }
      let finalBuf = rawBuf;
      if (brStart > 0 && tspParam && rawBuf.length >= 188) {
        const startsWithPat = rawBuf[0] === 0x47 && (rawBuf[1] & 0x1f) === 0 && rawBuf[2] === 0;
        if (!startsWithPat) {
          try {
            const norm = tspParam.replace(/-/g, "+").replace(/_/g, "/");
            const pad = norm + "=".repeat((4 - (norm.length % 4)) % 4);
            const bin = atob(pad);
            if (bin.length === 188 || bin.length === 376) {
              const prefix = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) prefix[i] = bin.charCodeAt(i);
              if (prefix[0] === 0x47) {
                const combined = new Uint8Array(prefix.length + rawBuf.length);
                combined.set(prefix, 0);
                combined.set(rawBuf, prefix.length);
                finalBuf = combined;
              }
            }
          } catch {}
        }
      }
      segHdrs.set("Content-Length", String(finalBuf.length));
      if (segCacheKey && (!tspRaw || sigOk)) {
        const cacheHdrs = new Headers(segHdrs);
        cacheHdrs.set("X-Watchlivo-Seg-Cache", "HIT");
        handedOffToCachePut = true;
        const cachePut = edgeCache.put(segCacheKey, new Response(finalBuf.slice(), { status: 200, headers: cacheHdrs })).catch(() => {}).finally(doneInflight);
        if (ctx?.waitUntil) ctx.waitUntil(cachePut);
        segHdrs.set("X-Watchlivo-Seg-Cache", "MISS");
      }
      return new Response(finalBuf, { status: 200, headers: segHdrs });
    }
    const rawCl = up.headers.get("Content-Length");
    const clBytes = rawCl !== null ? Number(rawCl) : NaN;
    const sizeOkForEdgeCache = Number.isFinite(clBytes) ? (clBytes > 0 && clBytes <= 32 * 1024 * 1024) : isHlsMediaSeg;
    if (segCacheKey && up.status === 200 && outBody && sizeOkForEdgeCache && typeof outBody.tee === "function") {
      const [bodyClient, bodyCache] = outBody.tee();
      const cacheHdrs = new Headers(outHdrs);
      cacheHdrs.delete("Vary");
      cacheHdrs.set("X-Watchlivo-Seg-Cache", "HIT");
      handedOffToCachePut = true;
      const cachePut = edgeCache.put(segCacheKey, new Response(bodyCache, { status: 200, headers: cacheHdrs })).catch(() => {}).finally(doneInflight);
      if (ctx?.waitUntil) ctx.waitUntil(cachePut);
      outHdrs.set("X-Watchlivo-Seg-Cache", "MISS");
      return new Response(bodyClient, { status: up.status, headers: outHdrs });
    }
    return new Response(outBody, { status: up.status, headers: outHdrs });
  } catch (err) {
    const blocked = String(err?.message || "").includes("Blocked");
    return new Response(blocked ? "Blocked redirect URL" : "Stream proxy upstream timeout", {
      status: blocked ? 403 : 502,
      headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
    });
  } finally {
    if (!handedOffToCachePut) doneInflight();
  }
}

function assTimeToVtt(t) {
  const m = String(t || "").trim().match(/^(\d+):(\d{2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return "";
  return `${m[1].padStart(2, "0")}:${m[2]}:${m[3]}.${m[4].padEnd(3, "0").slice(0, 3)}`;
}

const SUB_LANG_ALIASES = {
  tr: "tr", tur: "tr", turkish: "tr", turkce: "tr", "türkçe": "tr", "tr-tr": "tr",
  en: "en", eng: "en", english: "en", ingilizce: "en", "en-us": "en", "en-gb": "en",
  de: "de", deu: "de", ger: "de", german: "de", almanca: "de", deutsch: "de",
  fr: "fr", fra: "fr", fre: "fr", french: "fr", "fransızca": "fr", francais: "fr",
  es: "es", spa: "es", spanish: "es", ispanyolca: "es", espanol: "es", "español": "es",
  pt: "pt", por: "pt", pob: "pt", "pt-br": "pt", "pt-pt": "pt", portuguese: "pt", portekizce: "pt",
  it: "it", ita: "it", italian: "it", italyanca: "it", italiano: "it",
  ru: "ru", rus: "ru", russian: "ru", "rusça": "ru", rusca: "ru",
  ar: "ar", ara: "ar", arabic: "ar", "arapça": "ar", arapca: "ar",
  nl: "nl", nld: "nl", dut: "nl", dutch: "nl", "felemenkçe": "nl", nederlands: "nl",
  pl: "pl", pol: "pl", polish: "pl", "lehçe": "pl",
  ja: "ja", jpn: "ja", japanese: "ja", japonca: "ja",
  ko: "ko", kor: "ko", korean: "ko", korece: "ko",
  zh: "zh", zho: "zh", chi: "zh", zht: "zh", zhe: "zh", chinese: "zh", "çince": "zh",
  az: "az", aze: "az", azerbaijani: "az", azerice: "az",
  sv: "sv", swe: "sv", swedish: "sv",
  no: "no", nor: "no", nob: "no", norwegian: "no",
  da: "da", dan: "da", danish: "da",
  fi: "fi", fin: "fi", finnish: "fi",
  el: "el", ell: "el", gre: "el", greek: "el",
  cs: "cs", cze: "cs", ces: "cs", czech: "cs",
  ro: "ro", ron: "ro", rum: "ro", romanian: "ro",
  hu: "hu", hun: "hu", hungarian: "hu",
  bg: "bg", bul: "bg", bulgarian: "bg",
  hr: "hr", hrv: "hr", croatian: "hr",
  sr: "sr", srp: "sr", scc: "sr", serbian: "sr",
  uk: "uk", ukr: "uk", ukrainian: "uk",
  fa: "fa", per: "fa", fas: "fa", persian: "fa",
  hi: "hi", hin: "hi", hindi: "hi",
  he: "he", heb: "he", hebrew: "he",
  id: "id", ind: "id", indonesian: "id",
  vi: "vi", vie: "vi", vietnamese: "vi",
};

const SUB_LANG_DISPLAY = {
  tr: "🇹🇷 Türkçe",
  en: "🇬🇧 İngilizce",
  de: "🇩🇪 Almanca",
  fr: "🇫🇷 Fransızca",
  es: "🇪🇸 İspanyolca",
  pt: "🇵🇹 Portekizce",
  it: "🇮🇹 İtalyanca",
  ru: "🇷🇺 Rusça",
  ar: "🇸🇦 Arapça",
  nl: "🇳🇱 Felemenkçe",
  pl: "🇵🇱 Lehçe",
  ja: "🇯🇵 Japonca",
  ko: "🇰🇷 Korece",
  zh: "🇨🇳 Çince",
  az: "🇦🇿 Azerice",
  sv: "🇸🇪 İsveççe",
  no: "🇳🇴 Norveççe",
  da: "🇩🇰 Danca",
  fi: "🇫🇮 Fince",
  el: "🇬🇷 Yunanca",
  cs: "🇨🇿 Çekçe",
  ro: "🇷🇴 Rumence",
  hu: "🇭🇺 Macarca",
  bg: "🇧🇬 Bulgarca",
  hr: "🇭🇷 Hırvatça",
  sr: "🇷🇸 Sırpça",
  uk: "🇺🇦 Ukraynaca",
  fa: "🇮🇷 Farsça",
  hi: "🇮🇳 Hintçe",
  he: "🇮🇱 İbranice",
  id: "🇮🇩 Endonezce",
  vi: "🇻🇳 Vietnamca",
};

export function normalizeSubLang(rawLang, rawLabel = "", rawUrl = "") {
  const cleanToken = (v) => String(v || "").replace(/İ/g, "i").replace(/I/g, "i").trim().toLowerCase();
  const l = cleanToken(rawLang);
  const lbl = cleanToken(rawLabel);
  const u = cleanToken(rawUrl);

  // Explicit Turkish filename/label override (catches mislabeled OpenSubtitles/player uploads)
  if (/(?:^|[._\s\-[/(])(?:türkçe|turkce|turkish)(?:$|[._\s\-\])])/i.test(lbl) || /(?:sub_turkish|sub_tur|\/tr\.vtt|\/turkish\.vtt|\.tur\.vtt)/i.test(u)) {
    return "tr";
  }
  if (SUB_LANG_ALIASES[l]) return SUB_LANG_ALIASES[l];
  const baseL = l.split(/[-_\s]/)[0];
  if (SUB_LANG_ALIASES[baseL]) return SUB_LANG_ALIASES[baseL];
  if (lbl) {
    if (/(?:türk|turk)/i.test(lbl)) return "tr";
    if (/(?:ingiliz|english|\beng\b)/i.test(lbl)) return "en";
    for (const [k, v] of Object.entries(SUB_LANG_ALIASES)) {
      if (k.length >= 4 && lbl.includes(k)) return v;
    }
  }
  if (/(?:sub_english|sub_eng|\/en\.vtt|\/english\.vtt|\.eng\.vtt)/i.test(u)) return "en";
  return baseL ? baseL.slice(0, 6) : "tr";
}

export function formatSubLabel(lang, suffix = "") {
  const code = normalizeSubLang(lang);
  const base = SUB_LANG_DISPLAY[code] || `🌐 ${code.toUpperCase()}`;
  return suffix ? `${base} (${suffix})` : base;
}

const _SUB_TR_WORDS = new Set([
  "bir", "bu", "ve", "de", "da", "ne", "ben", "sen", "biz", "ama", "için", "değil", "var", "yok",
  "evet", "hayır", "gibi", "daha", "çok", "neden", "burada", "şimdi", "tamam", "şey", "beni",
  "seni", "onu", "bana", "sana", "olan", "olarak", "nasıl", "kadar", "sonra", "önce", "bunu",
  "onun", "benim", "senin", "bizim", "lütfen", "hadi", "sadece", "her", "hiç", "bile", "öyle",
]);
const _SUB_EN_WORDS = new Set([
  "the", "and", "you", "that", "this", "with", "what", "have", "they", "from", "are", "was",
  "for", "not", "but", "your", "just", "know", "here", "there", "she", "him", "her", "about",
  "don", "can", "will", "all", "one", "out", "get", "who", "how", "why", "now", "come", "back",
  "been", "were", "would", "could", "should", "their", "them", "into", "then", "when", "where",
]);

export function detectSubtitleTextLang(vttOrSrt) {
  let body = String(vttOrSrt || "").replace(/^WEBVTT[^\n]*\n/i, "");
  body = body.replace(/(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3}[^\n]*/g, " ");
  body = body.replace(/<[^>]+>/g, " ").replace(/\{\\[^}]*\}/g, " ").slice(0, 7000);
  const words = body.toLowerCase().match(/[a-zçğıöşü]+/gi) || [];
  if (words.length < 18) return "";
  let trW = 0;
  let enW = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i].toLowerCase();
    if (_SUB_TR_WORDS.has(w)) trW += 1;
    if (_SUB_EN_WORDS.has(w)) enW += 1;
  }
  const trChars = (body.match(/[çğıöşüÇĞİÖŞÜ]/g) || []).length;
  const nonTrExtChars = (body.match(/[ñáéíóúãõäëïßàèìòùčřžšěůłńśźżåæø]/gi) || []).length;
  const cyrOrAra = (body.match(/[\u0400-\u04FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g) || []).length;
  if (cyrOrAra > 20 || nonTrExtChars > trChars * 1.5 + 12) return "";
  if (trW >= 8 && trChars >= 10 && trW >= enW * 2) return "tr";
  if (enW >= 14 && trChars <= 3 && enW >= trW * 2.5) return "en";
  return "";
}

export function isCorruptOrForeignSubtitleText(vttOrSrt) {
  let body = String(vttOrSrt || "").replace(/^WEBVTT[^\n]*\n/i, "");
  body = body.replace(/(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3}[^\n]*/g, " ");
  body = body.replace(/<[^>]+>/g, " ").replace(/\{\\[^}]*\}/g, " ").slice(0, 7000);
  const nonLatin = (body.match(/[\u0370-\u03FF\u0400-\u05FF\u0600-\u06FF\u0900-\u0E7F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g) || []).length;
  if (nonLatin > 20) return true;
  // Detect UTF-8 multi-byte Tamil/Indic/Arabic/Cyrillic double-decoded as Latin-1 (e.g. "à®¨à¯€à®™à¯")
  const mojiPairs = (body.match(/(?:à[®¯¤¥¦§¨©ª«¬­]|Ã[\x80-\xBF]|Ð[\x80-\xBF]|Ñ[\x80-\xBF]|Ø[\x80-\xBF]|Ù[\x80-\xBF])/g) || []).length;
  if (mojiPairs >= 14) return true;
  // Detect legacy font-encoded Indic/TSCII/mojibake garbage in Latin-1 high bytes (e.g. Joker Tamil "¾¢È¿ÎÉÁ")
  const corruptSym = (body.match(/[¡¢£¤¥¦§¨©ª«¬®¯±²³´µ¶·¸¹º»¼½¾¿×÷ÐÞðþ\uFFFD]/g) || []).length;
  if (corruptSym >= 6) return true;
  const nonTrHigh = (body.match(/[¡-ÿ\uFFFD]/g) || []).filter((ch) => !/[çğıöşüÇĞİÖŞÜ]/.test(ch)).length;
  const textChars = body.replace(/[\s\d.,!?'"():;\/\\\-–—\[\]]+/g, "").length;
  if (nonTrHigh >= 10 && textChars > 0 && (nonTrHigh / textChars) > 0.25) return true;
  return false;
}

export function decodeSubtitleBytes(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) {
    return new TextDecoder("utf-16le", { fatal: false }).decode(u8);
  }
  if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff) {
    return new TextDecoder("utf-16be", { fatal: false }).decode(u8);
  }
  const utf8Str = new TextDecoder("utf-8", { fatal: false }).decode(u8);
  const replCount = (utf8Str.match(/\uFFFD/g) || []).length;
  if (replCount === 0) return utf8Str;
  // Valid UTF-8 Turkish files occasionally have 1-2 stray corrupt bytes; don't turn the whole file into Win-1254 mojibake!
  let winStr = "";
  try {
    winStr = new TextDecoder("windows-1254", { fatal: false }).decode(u8);
  } catch {
    const trMap = { 0xd0: "\u011e", 0xdd: "\u0130", 0xde: "\u015e", 0xf0: "\u011f", 0xfd: "\u0131", 0xfe: "\u015f" };
    for (let i = 0; i < u8.length; i++) winStr += trMap[u8[i]] || String.fromCharCode(u8[i]);
  }
  const utf8TrChars = (utf8Str.match(/[çğıöşüÇĞİÖŞÜ]/g) || []).length;
  const winFffdMojibake = (winStr.match(/ï¿½/g) || []).length;
  if (winFffdMojibake >= 3) {
    return utf8Str;
  }
  const winMojibake = (winStr.match(/Ä±|Ä°|ÄŸ|Äž|Ã§|Ã‡|Ã¶|Ã–|Ã¼|Ãœ|ÅŸ|Åž/g) || []).length;
  if (utf8TrChars >= 6 && winMojibake >= Math.max(4, replCount * 2)) {
    return utf8Str.replace(/\uFFFD/g, "");
  }
  return winStr;
}

const STREAM_SOURCE_NAMES = {
  dl_embed: "Dizilife",
  sinemacc: "SinemaCC",
  fhd_embed: "FullHD",
  hfnl_embed: "HDFC",
  diziyou_net: "DiziyouNet",
  diziyou_love: "Diziyou",
  dylove: "Diziyou",
  filmmodu: "FilmModu",
  ddizimag: "DiziMag",
  hls_filemoon: "FileMoon",
  vidzee: "Vidzee",
  dizipal_rest: "Dizipal",
  cizgimax: "ÇizgiMax",
  cizgivedizi: "ÇizgiveDizi",
  turkcecizgi: "TürkçeÇizgi",
  sezonlukdizi: "SezonlukDizi",
  vidmody: "Vidmody",
  vidlink: "Vidlink",
  animecix: "Animecix",
  kanald_hls: "DirectHD",
  kanald_hls_abr: "DirectABR",
};

export function formatStreamSubTracks(rawList, primarySource = "") {
  const seen = new Set();
  const norm = [];
  for (const t of (Array.isArray(rawList) ? rawList : [])) {
    const rawU = String(t?.url || "").trim();
    if (!rawU || !isPublicHttpUrl(rawU) || seen.has(rawU)) continue;
    if (/opensubtitles\.org\/[^?#]*\/src-api\/?$/i.test(rawU)) continue;
    // subs.rapidvid.org is behind Cloudflare Bot Fight (HTTP 403 to Worker fetches); skip dead tracks so client falls back to Stremio/OpenSubtitles
    if (/^https?:\/\/subs\.rapidvid\.org\//i.test(rawU)) continue;
    seen.add(rawU);
    const lang = normalizeSubLang(t.lang, t.label, rawU);
    const src = String(t.source || "stream").trim();
    norm.push({
      lang,
      source: src,
      referer: String(t.referer || "").trim(),
      rawUrl: rawU,
    });
  }
  const rankLang = (l) => (l === "tr" ? 0 : (l === "en" ? 1 : 2));
  const primSrc = String(primarySource || "").trim();
  norm.sort((a, b) => {
    const lDiff = rankLang(a.lang) - rankLang(b.lang);
    if (lDiff !== 0) return lDiff;
    if (primSrc) {
      const pa = a.source === primSrc ? 0 : 1;
      const pb = b.source === primSrc ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    return 0;
  });
  const countsByLang = {};
  for (const item of norm) countsByLang[item.lang] = (countsByLang[item.lang] || 0) + 1;
  const idxByLang = {};
  return norm.map((item) => {
    idxByLang[item.lang] = (idxByLang[item.lang] || 0) + 1;
    const n = idxByLang[item.lang];
    const total = countsByLang[item.lang];
    const srcNice = STREAM_SOURCE_NAMES[item.source] || "";
    const suffix = total > 1 ? (srcNice ? `${srcNice} · ${n}` : `Kaynak ${n}`) : srcNice;
    return {
      id: n === 1 ? `stream-${item.lang}` : `stream-${item.lang}-${n}`,
      lang: item.lang,
      label: formatSubLabel(item.lang, suffix),
      url: `/api/rave/subtitle.vtt?url=${encodeURIComponent(item.rawUrl)}${item.referer ? `&ref=${b64UrlEncode(item.referer)}` : ""}&sv=405`,
      source: item.source || "stream",
      synced: true,
    };
  });
}

function decodeBasicHtmlEntities(s) {
  return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|nbsp|quot|apos|lt|gt|amp);/gi, (full, ent) => {
    const low = ent.toLowerCase();
    if (low === "nbsp") return " ";
    if (low === "quot") return '"';
    if (low === "apos") return "'";
    if (low === "lt") return "<";
    if (low === "gt") return ">";
    if (low === "amp") return "&";
    if (low.startsWith("#x")) {
      const code = parseInt(low.slice(2), 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (low.startsWith("#")) {
      const code = parseInt(low.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return full;
  });
}

const SUB_SPAM_UNAMBIGUOUS_RE = /(?:ai\.opensubtitles\.com|opensubtitles\.(?:org|com)|osdb\.link|\bopensubtitles\b|advertise your product or brand here|support us and become vip|do you want subtitles for any video|çevrimiçi filmleri ve dizileri ücretsiz izleyin|subtitles downloaded from|synced and corrected by|yutukluklar\.xyz|turkcealtyazi\.org|(?:www\.)?altyazi\.org|\bsubscene(?:\.com)?\b|\byify(?:\s*subtitles)?\b|yifysubtitles|yts-subs|podnapisi\.net|addic7ed\.com|forumiptv(?:\.[a-z]{2,5})?|\b1xbet\b|\bmelbet\b|\bmostbet\b|\bbetwinner\b|\bmarsbahis\b|\bbets10\b|\bmobilbahis\b|\btipobet\b|\bsuperbetin\b|\bgrandpashabet\b|\bjojobet\b|\bholiganbet\b|\bmatadorbet\b|\bcasibom\b|\bpashagaming\b|dizipal\d*|dizibox|hdfilmcehennemi|fullhdfilmizlesene|dizilla|dizigom|sezonlukdizi|yabancidizi|jetfilmizle|filmmodu|tbcpl\.lol|flickystream\.[a-z]+|meowtv\.ru|visit\s+[a-z0-9-]+\.(?:lol|xyz|top|site|to|dad)\s+for\s+free|watch\s+free\s+movies\s*(?:&|and)\s*tv\s+shows\s+at\s+\S+|para\s+yat[ıi]rma\s+bonusu|ho[şs]geldin\s+bonusu|deneme\s*bonusu|yat[ıi]r[ıi]m\s+bonusu|kay[ıi]p\s+bonusu|canl[ıi]\s+bahis|\bfreespin\b|g[üu]ncel\s+giri[şs]\s+adresi|(?:^|\s)(?:çeviri|senkron)\s*:|iyi seyirler dileriz)/i;

const SUB_SPAM_CONTEXT_RE = /(?:(?:bahis|casino|poker|slot|betting|\bbet\b|iptv|telegram|t\.me\/|whatsapp)[\s\S]{0,120}?(?:https?:\/\/|www\.|@[a-z0-9_]{3,}|\.(?:com|net|org|xyz|bet|io|tv|cc|vip|club|pro|live)|bonus|freespin|g[üu]ncel\s*giri[şs]|kay[ıi]t\s*ol|hemen\s*kazan|[üu]ye\s*ol|%\d{2,3}|\btl\b)|(?:https?:\/\/|www\.|t\.me\/|bonus|freespin|g[üu]ncel\s*giri[şs]|%\d{2,3}|\d+\s*tl)[\s\S]{0,120}?(?:bahis|casino|poker|slot|betting|\bbet\b|iptv))/i;

function isSpamSubtitleText(s) {
  const txt = String(s || "");
  if (!txt) return false;
  if (SUB_SPAM_UNAMBIGUOUS_RE.test(txt) || SUB_SPAM_CONTEXT_RE.test(txt)) return true;
  const trFold = txt.replace(/İ/g, "i").replace(/I/g, "ı").toLowerCase();
  if (SUB_SPAM_UNAMBIGUOUS_RE.test(trFold) || SUB_SPAM_CONTEXT_RE.test(trFold)) return true;
  const asciiFold = txt.replace(/İ/g, "i").replace(/I/g, "i").toLowerCase();
  return SUB_SPAM_UNAMBIGUOUS_RE.test(asciiFold) || SUB_SPAM_CONTEXT_RE.test(asciiFold);
}

function cleanCuePayloadLines(rawLines) {
  const joined = (Array.isArray(rawLines) ? rawLines : [String(rawLines || "")])
    .join("\n")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n");
  const cleanedLines = [];
  for (const rawLn of joined.split("\n")) {
    let ln = rawLn.replace(/\{\\[^}]*\}/g, "");
    ln = decodeBasicHtmlEntities(ln);
    ln = ln.replace(/<\/?(?:[a-zA-Z!][^>\n]*|\d{1,2}:\d{2}[^>\n]*)>/g, "");
    ln = ln.replace(/[ \t]{2,}/g, " ").trim();
    if (!ln || isSpamSubtitleText(ln)) continue;
    cleanedLines.push(ln);
  }
  if (!cleanedLines.length || isSpamSubtitleText(cleanedLines.join(" "))) return "";
  return cleanedLines.join("\n");
}

function normalizeVttTimestampToken(tok) {
  const m = String(tok || "").trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!m) return "";
  const hh = (m[1] !== undefined ? m[1] : "00").padStart(2, "0");
  const mm = m[2].padStart(2, "0");
  const ss = m[3];
  const ms = (m[4] || "0").padEnd(3, "0").slice(0, 3);
  return `${hh}:${mm}:${ss}.${ms}`;
}

const VTT_TS_LINE_RE = /^((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)(.*)$/;

function normalizeVttTimestampLine(line) {
  const m = String(line || "").trim().match(VTT_TS_LINE_RE);
  if (!m) return "";
  const start = normalizeVttTimestampToken(m[1]);
  const end = normalizeVttTimestampToken(m[2]);
  if (!start || !end) return "";
  const settings = String(m[3] || "").replace(/[<>"]/g, "").trim();
  return settings ? `${start} --> ${end} ${settings}` : `${start} --> ${end}`;
}

function secToVttTime(secNum) {
  const totalMs = Math.max(0, Math.round((Number(secNum) || 0) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60);
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

function ttmlTimeToVtt(rawTime) {
  const s = String(rawTime || "").trim();
  if (!s) return "";
  const hms = s.match(/^(\d{1,2}):(\d{2}):(\d{2})(?:[.,:](\d{1,3}))?$/);
  if (hms) {
    return `${hms[1].padStart(2, "0")}:${hms[2]}:${hms[3]}.${(hms[4] || "0").padEnd(3, "0").slice(0, 3)}`;
  }
  const msM = s.match(/^([\d.]+)ms$/i);
  if (msM) return secToVttTime(Number(msM[1]) / 1000);
  const sM = s.match(/^([\d.]+)s?$/i);
  if (sM) return secToVttTime(Number(sM[1]));
  return "";
}

export function normalizeSubtitleToVtt(raw) {
  let txt = String(raw || "").replace(/\uFEFF/g, "").replace(/\x00/g, "").replace(/\r\n?/g, "\n").trimStart();
  if (!txt) return "WEBVTT\n\n";

  if (/<p\b(?=[^>]*\bbegin=["'][^"']+["'])(?=[^>]*\bend=["'][^"']+["'])[^>]*>/i.test(txt)) {
    const cues = [];
    const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let m;
    while ((m = pRe.exec(txt)) !== null) {
      const attrs = m[1] || "";
      const bMatch = attrs.match(/\bbegin=["']([^"']+)["']/i);
      const eMatch = attrs.match(/\bend=["']([^"']+)["']/i);
      if (!bMatch || !eMatch) continue;
      const start = ttmlTimeToVtt(bMatch[1]);
      const end = ttmlTimeToVtt(eMatch[1]);
      if (!start || !end) continue;
      const body = cleanCuePayloadLines([m[2] || ""]);
      if (body) cues.push(`${start} --> ${end}\n${body}`);
    }
    return cues.length ? ("WEBVTT\n\n" + cues.join("\n\n") + "\n") : "";
  }

  if (/<text\b[^>]*\bstart=["'][\d.]+["']/i.test(txt)) {
    const cues = [];
    const tRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
    let m;
    while ((m = tRe.exec(txt)) !== null) {
      const attrs = m[1] || "";
      const stMatch = attrs.match(/\bstart=["']([\d.]+)["']/i);
      if (!stMatch) continue;
      const durMatch = attrs.match(/\bdur=["']([\d.]+)["']/i);
      const startSec = Number(stMatch[1]);
      const durSec = durMatch ? Math.max(0.2, Number(durMatch[1]) || 0) : 3.0;
      if (!Number.isFinite(startSec)) continue;
      const body = cleanCuePayloadLines([m[2] || ""]);
      if (body) cues.push(`${secToVttTime(startSec)} --> ${secToVttTime(startSec + durSec)}\n${body}`);
    }
    return cues.length ? ("WEBVTT\n\n" + cues.join("\n\n") + "\n") : "";
  }

  if (/^(?:<!doctype|<html|<script|<svg|<\?xml)/i.test(txt)) return "";

  if (/^\[Script Info\]/im.test(txt) || /^Dialogue:/im.test(txt)) {
    const cues = [];
    const skipStyleRe = /(?:^|[\s_-])(?:sign|signs|drawing|rune|fx|karaoke|shape|logo)(?:$|[\s_-]|\d)/i;
    for (const line of txt.split("\n")) {
      if (!line.startsWith("Dialogue:")) continue;
      const parts = line.slice(9).split(",");
      if (parts.length < 10) continue;
      const styleName = String(parts[3] || "").trim();
      if (styleName && skipStyleRe.test(styleName)) continue;
      const start = assTimeToVtt(parts[1]);
      const end = assTimeToVtt(parts[2]);
      if (!start || !end) continue;
      const rawBody = parts.slice(9).join(",");
      if (/\{[^}]*\\p[1-9]\d*\b/i.test(rawBody)) continue;
      const bodyText = rawBody.replace(/\\N/gi, "\n").replace(/\\n/gi, "\n").replace(/\\h/gi, " ");
      const body = cleanCuePayloadLines([bodyText]);
      if (body) cues.push(`${start} --> ${end}\n${body}`);
    }
    return cues.length ? ("WEBVTT\n\n" + cues.join("\n\n") + "\n") : "";
  }

  const isWebVtt = txt.startsWith("WEBVTT");
  if (isWebVtt && !/-->/.test(txt)) {
    return txt.length <= 20 ? "WEBVTT\n\n" : "";
  }
  if (!/(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?\s*-->\s*(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?/.test(txt)) {
    return "";
  }

  const lines = txt.split("\n");
  const headerLines = ["WEBVTT"];
  let seenFirstCue = false;
  let inSkipBlock = false;
  let curTs = "";
  let curPayload = [];
  const cues = [];

  const flushCue = () => {
    if (!curTs) return;
    const body = cleanCuePayloadLines(curPayload);
    if (body) cues.push(`${curTs}\n${body}`);
    curTs = "";
    curPayload = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (VTT_TS_LINE_RE.test(trimmed)) {
      if (curTs && curPayload.length > 0 && /^\d+$/.test(curPayload[curPayload.length - 1].trim())) {
        curPayload.pop();
      }
      flushCue();
      seenFirstCue = true;
      inSkipBlock = false;
      curTs = normalizeVttTimestampLine(trimmed);
      curPayload = [];
      continue;
    }
    if (!seenFirstCue) {
      if (/^X-TIMESTAMP-MAP\s*=/i.test(trimmed)) {
        headerLines.push(trimmed);
      }
      continue;
    }
    if (!trimmed) {
      flushCue();
      inSkipBlock = false;
      continue;
    }
    if (!curTs) {
      if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(trimmed)) {
        inSkipBlock = true;
      } else if (inSkipBlock) {
        continue;
      }
      continue;
    }
    curPayload.push(line);
  }
  flushCue();
  return cues.length ? (headerLines.join("\n") + "\n\n" + cues.join("\n\n") + "\n") : "";
}

function countVttCues(vtt) {
  const m = String(vtt || "").match(/-->/g);
  return m ? m.length : 0;
}

async function fetchAndNormalizeSubtitle(subUrl, ref, timeoutMs = 10000, subreqRef = null) {
  if (!isPublicHttpUrl(subUrl)) throw new Error("Blocked subtitle URL");
  const subUa = /opensubtitles\.org/i.test(subUrl)
    ? "TemporaryUserAgent"
    : (/youtube\.com\/api\/timedtext/i.test(subUrl) ? "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X)" : UA_CHROME);
  const hdrs = { "User-Agent": subUa, Accept: "text/vtt,text/plain,*/*" };
  if (ref) {
    hdrs.Referer = ref;
    if (subUrl.includes("mntplayer.com")) {
      try { hdrs.Origin = new URL(ref).origin; } catch {}
    }
  }
  const osIdM = subUrl.match(/opensubtitles\.org\/[^?#]*\/file(?:ad)?\/(\d+)/i);
  let r = null;
  // dl.opensubtitles.org often blocks Worker IPs with 403/502; try Stremio UTF-8 mirror first for dl.opensubtitles.org
  if (osIdM && /dl\.opensubtitles\.org/i.test(subUrl)) {
    try {
      ({ resp: r } = await fetchPublicWithRedirects(
        `https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/${osIdM[1]}`,
        { "User-Agent": UA_CHROME, Accept: "*/*" },
        4,
        Math.min(timeoutMs, 5500),
        undefined,
        false,
        "GET",
        subreqRef
      ));
      if (!r?.ok) {
        r?.body?.cancel?.();
        r = null;
      }
    } catch {
      r = null;
    }
  }
  if (!r) {
    ({ resp: r } = await fetchPublicWithRedirects(subUrl, hdrs, 4, timeoutMs, undefined, false, "GET", subreqRef));
    if (!r.ok && ref) {
      r.body?.cancel?.();
      ({ resp: r } = await fetchPublicWithRedirects(subUrl, { "User-Agent": subUa, Accept: "*/*" }, 4, Math.min(timeoutMs, 8000), undefined, false, "GET", subreqRef));
    }
    if (!r.ok && osIdM) {
      r.body?.cancel?.();
      ({ resp: r } = await fetchPublicWithRedirects(`https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/${osIdM[1]}`, { "User-Agent": UA_CHROME, Accept: "*/*" }, 4, Math.min(timeoutMs, 8000), undefined, false, "GET", subreqRef));
    }
  }
  if (!r.ok) {
    r.body?.cancel?.();
    return { ok: false, status: r.status, vtt: "", cues: 0 };
  }
  let buf = await r.arrayBuffer();
  const u8Head = new Uint8Array(buf);
  if (u8Head.length >= 2 && u8Head[0] === 0x1f && u8Head[1] === 0x8b && typeof DecompressionStream !== "undefined") {
    try {
      buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    } catch {}
  }
  const raw = decodeSubtitleBytes(buf);
  const vtt = normalizeSubtitleToVtt(raw);
  const cues = countVttCues(vtt);
  const corruptCount = (vtt.match(/\uFFFD|ï¿½/g) || []).length;
  if (cues >= 50 && corruptCount >= Math.max(30, Math.floor(cues * 0.25))) {
    return { ok: false, status: 502, vtt: "", cues: 0 };
  }
  return { ok: Boolean(vtt && cues > 0), status: vtt && cues > 0 ? 200 : 502, vtt, cues };
}

export async function translateVttCues(vtt, targetLang, maxSubreqs = 42) {
  const tlCode = String(targetLang || "").trim().toLowerCase().replace(/[^a-z-]/g, "").slice(0, 5);
  if (!tlCode) return { vtt, translatedCount: 0, totalCues: countVttCues(vtt) };
  const rawBlocks = String(vtt || "").split(/\n{2,}/);
  const blocks = [];
  const cueMeta = [];

  for (let bIdx = 0; bIdx < rawBlocks.length; bIdx++) {
    const blk = rawBlocks[bIdx];
    const lines = blk.split("\n");
    const tsIdx = lines.findIndex((l) => l.includes("-->"));
    if (tsIdx >= 0 && tsIdx + 1 < lines.length) {
      const hdrLines = lines.slice(0, tsIdx + 1);
      const origText = lines.slice(tsIdx + 1).map((l) => l.replace(/<\/?(?:[a-zA-Z!][^>\n]*|\d{1,2}:\d{2}[^>\n]*)>/g, "").trim()).filter(Boolean).join(" ");
      blocks.push({ isCue: true, hdrLines, origText, translated: "" });
      if (origText) {
        cueMeta.push({ blockIdx: bIdx, queryText: origText.replace(/\|\|\|/g, "|") });
      }
    } else {
      blocks.push({ isCue: false, raw: blk });
    }
  }

  if (!cueMeta.length) return { vtt, translatedCount: 0, totalCues: 0 };

  const batches = [];
  let curTexts = [];
  let curIndices = [];
  let curLen = 0;
  let truncated = false;
  for (const cm of cueMeta) {
    if (curTexts.length > 0 && (curLen + cm.queryText.length > 3800 || curTexts.length >= 65)) {
      batches.push({ texts: curTexts, indices: curIndices });
      if (batches.length >= 90) {
        truncated = true;
        break;
      }
      curTexts = [];
      curIndices = [];
      curLen = 0;
    }
    if (batches.length >= 90) {
      truncated = true;
      break;
    }
    curTexts.push(cm.queryText);
    curIndices.push(cm.blockIdx);
    curLen += cm.queryText.length + 7;
  }
  if (curTexts.length > 0 && batches.length < 90) {
    batches.push({ texts: curTexts, indices: curIndices });
  } else if (curTexts.length > 0 && batches.length >= 90) {
    truncated = true;
  }

  let translatedCount = 0;
  let failedBatches = 0;
  let subreqCount = 0;
  const SUBREQ_CAP = Math.max(0, Math.min(42, Number.isFinite(Number(maxSubreqs)) ? Math.floor(Number(maxSubreqs)) : 42));
  const runBatch = async (batch) => {
    if (subreqCount >= SUBREQ_CAP) {
      truncated = true;
      failedBatches += 1;
      return;
    }
    subreqCount += 1;
    try {
      const q = batch.texts.join("\n ||| \n");
      const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tlCode)}&dt=t`;
      const resp = await fetch(gtxUrl, {
        method: "POST",
        headers: {
          "User-Agent": UA_CHROME,
          Accept: "application/json,*/*",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        },
        body: `q=${encodeURIComponent(q)}`,
        signal: AbortSignal.timeout(5500),
      });
      if (!resp.ok) {
        resp.body?.cancel?.();
        failedBatches += 1;
        return;
      }
      const data = await resp.json();
      const segs = Array.isArray(data?.[0]) ? data[0] : null;
      if (!segs) {
        failedBatches += 1;
        return;
      }
      const joined = segs.map((s) => (Array.isArray(s) && typeof s[0] === "string" ? s[0] : "")).join("");
      const parts = joined.split(/\s*\|\|\|\s*/);
      if (parts.length !== batch.indices.length) {
        if (batch.indices.length > 4 && subreqCount + 2 <= SUBREQ_CAP) {
          const mid = Math.ceil(batch.indices.length / 2);
          await Promise.all([
            runBatch({ texts: batch.texts.slice(0, mid), indices: batch.indices.slice(0, mid) }),
            runBatch({ texts: batch.texts.slice(mid), indices: batch.indices.slice(mid) }),
          ]);
          return;
        }
        if (batch.indices.length <= 4 && subreqCount + batch.indices.length <= SUBREQ_CAP) {
          // Small sub-batch fallback: translate line-by-line so delimiters never drop cues
          let okAny = false;
          await Promise.allSettled(batch.indices.map(async (bIdx, k) => {
            if (subreqCount >= SUBREQ_CAP) return;
            subreqCount += 1;
            try {
              const singleU = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tlCode)}&dt=t&q=${encodeURIComponent(batch.texts[k])}`;
              const sr = await fetch(singleU, {
                headers: { "User-Agent": UA_CHROME, Accept: "application/json,*/*" },
                signal: AbortSignal.timeout(3000),
              });
              if (!sr.ok) { sr.body?.cancel?.(); return; }
              const sd = await sr.json().catch(() => null);
              const sSegs = Array.isArray(sd?.[0]) ? sd[0] : null;
              const trTxt = sSegs ? sSegs.map((s) => (Array.isArray(s) && typeof s[0] === "string" ? s[0] : "")).join("").trim() : "";
              if (trTxt) {
                blocks[bIdx].translated = trTxt;
                translatedCount += 1;
                okAny = true;
              }
            } catch {}
          }));
          if (!okAny) failedBatches += 1;
          return;
        }
        failedBatches += 1;
        return;
      }
      for (let i = 0; i < batch.indices.length; i++) {
        const bIdx = batch.indices[i];
        const trTxt = String(parts[i] || "").trim();
        if (trTxt) {
          blocks[bIdx].translated = trTxt;
          translatedCount += 1;
        }
      }
    } catch {
      failedBatches += 1;
    }
  };

  for (let i = 0; i < batches.length; i += 10) {
    if (subreqCount >= SUBREQ_CAP) {
      truncated = true;
      break;
    }
    const wave = batches.slice(i, i + 10);
    await Promise.allSettled(wave.map((b) => runBatch(b)));
  }

  const outBlocks = blocks.map((b) => {
    if (!b.isCue) return b.raw;
    const textOut = b.translated || b.origText;
    return textOut ? `${b.hdrLines.join("\n")}\n${textOut}` : b.hdrLines.join("\n");
  });
  return {
    vtt: outBlocks.join("\n\n").trimEnd() + "\n",
    translatedCount,
    totalCues: cueMeta.length,
    failedBatches,
    hasPartialFailure: failedBatches > 0 || truncated,
  };
}

const ALLOWED_SUBTITLE_HOST_RE =
  /^(?:subs5\.strem\.io|(?:[a-z0-9-]+\.)*strem\.io|(?:[a-z0-9-]+\.)*opensubtitles\.(?:org|com)|(?:[a-z0-9-]+\.)*subdl\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*subsource\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*subf2m\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*yifysubtitles\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*gestdown\.info|(?:[a-z0-9-]+\.)*wyzie\.(?:ru|io)|(?:[a-z0-9-]+\.)*makesomthingup\.click|(?:[a-z0-9-]+\.)*centralodsseyproud\.com|(?:[a-z0-9-]+\.)*rezesubs\.com|(?:[a-z0-9-]+\.)*febbox\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*vidlink\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*vidsrc\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*embed\.su|(?:[a-z0-9-]+\.)*2embed\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*moviesapi\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*autoembed\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*youtube\.com|(?:[a-z0-9-]+\.)*watchlivo\.online|(?:[a-z0-9-]+\.)*vidzee\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*hdfilmcehennemi\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*fullhdfilmizlesene\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*filmmodu\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizipal\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizibox\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*diziyou\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizilife\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizilla\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*yabancidizi\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizigom\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*cizgimax\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*ddizimag\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*webteizle\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*sezonlukdizi\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*animecix\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*tranime\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*rapidvid\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*rapidrame\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*molystream\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*tau-video\.xyz|(?:[a-z0-9-]+\.)*vixsrc\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*filemoon\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*byse[a-z0-9-]*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*mntplayer\.com|(?:[a-z0-9-]+\.)*shegu\.net|(?:[a-z0-9-]+\.)*vidmoly\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*sibnet\.ru|(?:[a-z0-9-]+\.)*ok\.ru|(?:[a-z0-9-]+\.)*vk\.com|(?:[a-z0-9-]+\.)*bunny\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*b-cdn\.net|(?:[a-z0-9-]+\.)*cloudflare[a-z0-9-]*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*workers\.dev|(?:[a-z0-9-]+\.)*r2\.dev|(?:[a-z0-9-]+\.)*cdnimg\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*sinema\.cc|(?:[a-z0-9-]+\.)*github(?:usercontent)?\.com|(?:[a-z0-9-]+\.)*jsdelivr\.net)$/i;

function isAllowedSubtitleHost(rawUrl) {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, "");
    return Boolean(h && ALLOWED_SUBTITLE_HOST_RE.test(h));
  } catch {
    return false;
  }
}

export async function handleEdgeSubtitle(url, env, ctx = null) {
  const target = (url.searchParams.get("url") || "").trim();
  if (!target) {
    return new Response("WEBVTT\n\n", {
      status: 200,
      headers: { "Content-Type": "text/vtt; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  }
  if (!isPublicHttpUrl(target)) {
    return new Response("Invalid subtitle URL", {
      status: 403,
      headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff" },
    });
  }
  const fb = (url.searchParams.get("fb") || "").trim();
  const lang = (url.searchParams.get("lang") || "").trim().toLowerCase();
  const translateRaw = (url.searchParams.get("translate") || "").trim().toLowerCase();
  const mtype = (url.searchParams.get("mtype") || "").trim().toLowerCase();
  const sig = (url.searchParams.get("sig") || "").trim();
  const reqTranslate = (translateRaw === "tr" || translateRaw === "tur")
    ? "tr"
    : ((translateRaw === "en" || translateRaw === "eng") ? "en" : "");

  let ref = "";
  const rawSubRef = (url.searchParams.get("ref") || "").trim();
  if (rawSubRef) {
    try {
      const decSubRef = rawSubRef.startsWith("https://") ? rawSubRef : b64UrlDecode(rawSubRef).trim();
      if (decSubRef.startsWith("https://") && isPublicHttpUrl(decSubRef)) ref = decSubRef;
    } catch {}
  }
  if (!ref) ref = inferStreamReferer(target);

  const targetHostAllowed = isAllowedSubtitleHost(target);
  const targetSigOk = sig
    ? ((await verifyProxySig(target, ref, sig, env)) || (ref ? await verifyProxySig(target, "", sig, env) : false))
    : false;
  if (!targetHostAllowed && !targetSigOk) {
    return new Response("Blocked subtitle URL", {
      status: 403,
      headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff" },
    });
  }
  if (reqTranslate && !targetHostAllowed && !targetSigOk) {
    return new Response("Blocked subtitle translation host", {
      status: 403,
      headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff" },
    });
  }

  const edgeCache = getStreamEdgeCache();
  const cacheOrigin = getOnZoneCacheOrigin(url);
  const subCacheKey = edgeCache
    ? new Request(
        `${cacheOrigin}/__wl_edge_cache__/v405/sub?u=${encodeURIComponent(target)}&fb=${encodeURIComponent(fb)}&tr=${encodeURIComponent(reqTranslate)}&l=${encodeURIComponent(lang)}&mt=${encodeURIComponent(mtype)}&r=${encodeURIComponent(ref)}`,
        { method: "GET" }
      )
    : null;
  if (subCacheKey) {
    try {
      const cached = await edgeCache.match(subCacheKey);
      if (cached) return cached;
    } catch {}
  }

  const subreqCounter = { count: 0 };
  let primary = null;
  try {
    primary = await fetchAndNormalizeSubtitle(target, ref, 10000, subreqCounter);
  } catch (err) {
    const blocked = String(err?.message || "").includes("Blocked");
    if (blocked) {
      return new Response("Blocked subtitle URL", {
        status: 403,
        headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
      });
    }
    primary = { ok: false, status: 502, vtt: "", cues: 0 };
  }

  const minCues = mtype === "tv" ? 20 : 35;
  let vtt = primary?.vtt || "";
  let cueCount = primary?.cues || 0;
  let usedFb = false;
  let autoNeedTr = false;

  const fbAllowed = fb && fb !== target && isPublicHttpUrl(fb) && (
    isAllowedSubtitleHost(fb) ||
    (sig ? await verifyProxySig(fb, inferStreamReferer(fb), sig, env) : false)
  );
  if (cueCount < minCues && fbAllowed) {
    try {
      const fbRes = await fetchAndNormalizeSubtitle(fb, inferStreamReferer(fb), 8000, subreqCounter);
      if (fbRes?.vtt && fbRes.cues > cueCount) {
        vtt = fbRes.vtt;
        cueCount = fbRes.cues;
        usedFb = true;
        if (lang === "tr" && !reqTranslate && /(?:english|sublanguageid-eng)/i.test(fb)) {
          autoNeedTr = true;
        }
      }
    } catch {}
  }

  if (!vtt || cueCount < 1) {
    return new Response(primary?.status && primary.status !== 200 ? "Upstream subtitle error" : "Invalid subtitle document", {
      status: 502,
      headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
    });
  }

  if (lang === "tr" && !reqTranslate && !autoNeedTr && cueCount >= 2) {
    const det = detectSubtitleTextLang(vtt);
    if (det === "en") {
      autoNeedTr = true;
    } else {
      const sample = vtt.slice(0, 6000);
      if (!/[ğşıöüçĞŞİÖÜÇ]/.test(sample)) {
        const enHits = (sample.match(/\b(?:the|you|what|that|have|with|this|from|they|would|there)\b/gi) || []).length;
        if (enHits >= 4) autoNeedTr = true;
      }
    }
  }

  const wantTranslateLang = reqTranslate || (autoNeedTr ? "tr" : "");
  let translatedOk = false;
  let translationFallback = false;
  if (wantTranslateLang && detectSubtitleTextLang(vtt) !== wantTranslateLang) {
    const maxSubreqs = Math.max(0, Math.min(42, 46 - subreqCounter.count));
    const trRes = await translateVttCues(vtt, wantTranslateLang, maxSubreqs);
    if (trRes.translatedCount > 0) {
      vtt = trRes.vtt;
      translatedOk = true;
    }
    if (trRes.hasPartialFailure || trRes.translatedCount === 0) {
      translationFallback = true;
    }
  }

  const detectedLang = translatedOk ? wantTranslateLang : detectSubtitleTextLang(vtt);
  const respHdrs = {
    "Content-Type": "text/vtt; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "X-Watchlivo-Sub-Lang, X-Watchlivo-Sub-Translated, X-Watchlivo-Sub-Fallback",
    "Cache-Control": translationFallback ? "no-store" : (translatedOk ? "public, max-age=86400, s-maxage=604800" : "public, max-age=60, s-maxage=86400"),
    "X-Content-Type-Options": "nosniff",
  };
  if (detectedLang) respHdrs["X-Watchlivo-Sub-Lang"] = detectedLang;
  if (translatedOk) respHdrs["X-Watchlivo-Sub-Translated"] = "1";
  if (usedFb) respHdrs["X-Watchlivo-Sub-Fallback"] = "1";

  const resp = new Response(vtt, { status: 200, headers: respHdrs });
  if (subCacheKey && !translationFallback) {
    try {
      const putP = edgeCache.put(subCacheKey, resp.clone()).catch(() => {});
      if (typeof ctx?.waitUntil === "function") ctx.waitUntil(putP);
      else await putP;
    } catch {}
  }
  return resp;
}

const ALLOWED_POSTER_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif", "image/avif"]);
function isSafeRasterImageType(ct) {
  const clean = String(ct || "").split(";")[0].trim().toLowerCase();
  return ALLOWED_POSTER_TYPES.has(clean);
}

const ALLOWED_POSTER_HOST_RE =
  /^(?:image\.tmdb\.org|(?:[a-z0-9-]+\.)*tmdb\.org|(?:[a-z0-9-]+\.)*ytimg\.com|(?:[a-z0-9-]+\.)*ggpht\.com|(?:[a-z0-9-]+\.)*googleusercontent\.com|(?:[a-z0-9-]+\.)*wp\.com|(?:[a-z0-9-]+\.)*imdb\.com|(?:[a-z0-9-]+\.)*media-amazon\.com|(?:[a-z0-9-]+\.)*cloudinary\.com|(?:[a-z0-9-]+\.)*imgur\.com|(?:[a-z0-9-]+\.)*b-cdn\.net|(?:[a-z0-9-]+\.)*bunny\.net|(?:[a-z0-9-]+\.)*diziyou\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizipal\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizibox\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*filmmodu\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*jetfilmizle\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*yabancidizi\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizilla\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizigom\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*cdnimg\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*rapidvid\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*rapidrame\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*hdfilmizle\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*hdfilmcehennemi\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*fullhdfilmizlesene\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*webteizle\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*sinemalar\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*beyazperde\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*mntplayer\.com|(?:[a-z0-9-]+\.)*sezonlukdizi\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*animecix\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*tranime\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*vidzee\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*watchlivo\.online|(?:[a-z0-9-]+\.)*cizgimax\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*ddizimag\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*dizilife\d*\.[a-z0-9-]+|(?:[a-z0-9-]+\.)*sinema\.cc)$/i;

function isAllowedPosterHost(rawUrl) {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, "");
    return Boolean(h && ALLOWED_POSTER_HOST_RE.test(h));
  } catch {
    return false;
  }
}

export async function handleEdgePoster(url, env) {
  const rawTarget = (url.searchParams.get("u") || url.searchParams.get("url") || "").trim();
  let target = rawTarget;
  if (target && /image\.tmdb\.org\/t\/p\/original\//i.test(target)) {
    target = target.replace(/\/t\/p\/original\//i, "/t/p/w342/");
  }
  const tid = (url.searchParams.get("tid") || url.searchParams.get("tmdbId") || "").trim();
  const title = (url.searchParams.get("t") || url.searchParams.get("ot") || "").trim();
  const sig = (url.searchParams.get("sig") || "").trim();
  if (target) {
    if (!isPublicHttpUrl(target)) {
      return new Response("Blocked poster URL", { status: 403, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    }
    const ref = inferStreamReferer(target);
    const sigOk = sig
      ? ((await verifyProxySig(rawTarget, ref, sig, env)) || (await verifyProxySig(rawTarget, "", sig, env)) || (target !== rawTarget && (await verifyProxySig(target, ref, sig, env))))
      : false;
    const targetAllowed = isAllowedPosterHost(target) || sigOk;
    if (!targetAllowed && !tid && !title) {
      return new Response("Blocked poster URL", { status: 403, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    }
    if (targetAllowed) {
      try {
        const hdrs = { "User-Agent": UA_CHROME, Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif" };
        if (ref) {
          hdrs.Referer = ref;
          if (target.includes("mntplayer.com")) {
            try { hdrs.Origin = new URL(ref).origin; } catch {}
          }
        }
        const { resp: r } = await fetchPublicWithRedirects(target, hdrs, 4, 6000, { cacheTtl: 86400, cacheEverything: true });
        const ct = r.headers.get("Content-Type") || "";
        if (r.ok && ct.trim().toLowerCase().startsWith("image/") && isSafeRasterImageType(ct)) {
          return new Response(r.body, {
            status: r.status,
            headers: {
              "Content-Type": ct.split(";")[0].trim(),
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "public, max-age=86400",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy": "sandbox",
            },
          });
        }
        r.body?.cancel?.();
      } catch {}
    }
  }

  // Fallback: resolve poster via TMDB ID or Title
  const mt = (url.searchParams.get("mt") || "movie").trim().toLowerCase() === "tv" ? "tv" : "movie";
  const apiKey = String(env?.TMDB_API_KEY || DEFAULT_TMDB_KEY).trim();
  try {
    let posterPath = "";
    if (/^\d+$/.test(tid)) {
      const dr = await fetch(`https://api.themoviedb.org/3/${mt}/${tid}?api_key=${encodeURIComponent(apiKey)}&language=tr-TR`, { signal: AbortSignal.timeout(3500) });
      if (dr.ok) {
        const dj = await dr.json();
        posterPath = dj.poster_path || "";
      }
    }
    if (!posterPath && title) {
      const sr = await fetch(`https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(apiKey)}&language=tr-TR&query=${encodeURIComponent(title)}&page=1`, { signal: AbortSignal.timeout(3500) });
      if (sr.ok) {
        const sj = await sr.json();
        const hit = (sj.results || []).find((x) => x.poster_path);
        if (hit) posterPath = hit.poster_path;
      }
    }
    if (posterPath) {
      const imgResp = await fetch(`https://image.tmdb.org/t/p/w342${posterPath}`, { cf: { cacheTtl: 86400, cacheEverything: true }, signal: AbortSignal.timeout(5000) });
      const ict = imgResp.headers.get("Content-Type") || "";
      if (imgResp.ok && isSafeRasterImageType(ict)) {
        return new Response(imgResp.body, {
          status: 200,
          headers: {
            "Content-Type": ict.split(";")[0].trim(),
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=86400",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
          },
        });
      }
      imgResp.body?.cancel?.();
    }
  } catch {}

  if (env?.ASSETS) {
    const fallback = await env.ASSETS.fetch(new Request("https://assets.local/static/watchlivo-poster.svg"));
    if (fallback.ok) {
      return new Response(fallback.body, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=3600",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
        },
      });
    }
  }
  return new Response("Poster unavailable", { status: 404, headers: { "Cache-Control": "no-store" } });
}
