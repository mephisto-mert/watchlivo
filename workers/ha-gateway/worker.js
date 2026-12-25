/**
 * Watchlivo Multi-Cloud High-Availability Edge Gateway + Keep-Alive Cron (v135)
 *
 * Routes: watchlivo.online/*, www.watchlivo.online/*
 * Primary Origin:   Vercel (via Cloudflare Zone DNS -> 216.198.79.1)
 * Secondary Origin: Render EU Frankfurt (https://watchlivo-origin-eu.onrender.com)
 * Stream Proxy:     Cloudflare Service Binding STREAM_PROXY (watchlivo-stream-proxy)
 */

import { handleAutonomousEdge, runScheduledCleanup } from "./edge_autonomous.js";
import { handleEdgeResolveDub, isEdgeDubOriginAllowed, isBlockedTmdbDub } from "./edge_streams.js";
export { WatchlivoRoomDO } from "./edge_rooms.js";

const DEFAULT_SECONDARY_ORIGIN = "https://watchlivo-origin-eu.onrender.com";
const DEFAULT_STREAM_PROXY_ORIGIN = "https://watchlivo-stream-proxy.watchlivo-edge.workers.dev";
const VERCEL_VM_ORIGIN = "https://rave-web-platform.vercel.app";
const VM_BRIDGE_HOST_RE = /(?:^|\.)(?:vidmoly|vmeas|vmpx|vmbox|vmnow|vmget|vmptp|vmcdn)\.[a-z0-9-]+$/i;

function decodeB64UrlStr(raw) {
  let b64 = String(raw || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  const bin = atob(b64);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function isVmBridgeUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    return u.protocol === "https:" && VM_BRIDGE_HOST_RE.test(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}
const BYPASS_WORKER_HOSTS = [
  "hakunaymatata.com",
  "vidmoly.",
  "vmbox.",
  "vmnow.",
  "vmpx.",
  "vmget.",
  "vmeas.",
  "sprintcdn",
  "r66nv9ed",
  "owphbf24",
  "filemoon.",
  "byse",
  "webteizle.",
  "dizibox.",
  "sezonlukdizi.",
  "hdfilmcehennemi.",
  "fullhdfilmizlesene.",
  "rapidrame.",
  "rapidvid.",
  "ag2m5.cfd",
  "uk-traffic-",
  "fastplay.",
  "radyotvonline.com",
  "radyotvonline.net",
  "nexa.mov",
  "dplayer",
  "playmix.",
  "makesomthingup.",
  "cdnimages.",
  "ercdn.net",
  "daioncdn.net",
  "dragonballzfans",
  "molystream.org",
  "irtau1.",
  "tau-video.",
  "niko-",
  "pilavyer",
  "ddizimag.",
  "imgsapi.pro",
  "ytenconline.xyz",
  "filmmodu.",
  "lightspeed.st",
  "bright67.",
  "centralodsseyproud",
  "5d06cffcf9563c",
  "gamma.",
  "diziyou.",
  "ksdpictures.",
  "filmizle.in",
  "monacesfofestom",
  "vixsrc.",
  "vix-content.",
  "blackpuma",
  "twimg.com",
  "cdnimg",
  "planetaryodyssey.xyz",
  "vidzee.wtf",
  "rezesubs.com",
  "mntplayer.com",
  "dizipal1.rest",
  "cizgimax.online",
  "streamruby.net",
  "nuvorel.top",
  "pixeldrain.com",
  "sibnet.ru",
  "okcdn.ru",
  "dzen.ru",
  "fpgvjbo5k8c8rd.org",
  "drive.usercontent.google.com",
  "googleusercontent.com",
  "duhnet.tv",
  "kanald.com.tr",
];
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

const EDGE_SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "SAMEORIGIN",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
};

function normalizeSafePath(pathname) {
  const raw = typeof pathname === "string" ? pathname : "/";
  const collapsed = raw.replace(/^\/+/, "/");
  return collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
}

function buildSafeOriginUrl(baseOrigin, pathname, searchStr = "") {
  const target = new URL(baseOrigin);
  target.pathname = normalizeSafePath(pathname);
  target.search = searchStr ? (searchStr.startsWith("?") ? searchStr : `?${searchStr}`) : "";
  return target;
}

const FAILOVER_STATUSES = new Set([
  402, 429, 451, 500, 502, 503, 504,
  520, 521, 522, 523, 524, 525, 526, 530,
]);

const VERCEL_PAUSE_TOKENS = [
  "DEPLOYMENT_PAUSED",
  "DEPLOYMENT_DISABLED",
  "DEPLOYMENT_NOT_FOUND",
  "PROJECT_PAUSED",
  "ACCOUNT_BLOCKED",
  "PAYMENT_REQUIRED",
  "FUNCTION_INVOCATION_FAILED",
  "FUNCTION_INVOCATION_TIMEOUT",
  "FUNCTION_THROTTLED",
  "EDGE_FUNCTION_INVOCATION_FAILED",
];

let primaryCircuitOpenUntil = 0;
let secondaryCircuitOpenUntil = 0;
let tunnelOfflineUntil = 0;

function hasAutonomousEdge(env) {
  return Boolean(env && (env.ASSETS || env.WATCHLIVO_KV || env.ROOM_DO));
}

async function runAutonomousFallback(request, url, safePath, bodyBuf, env, ctx = null) {
  const init = { method: request.method, headers: request.headers };
  if (bodyBuf !== null && bodyBuf !== undefined && request.method !== "GET" && request.method !== "HEAD") {
    init.body = bodyBuf;
  }
  const edgeReq = new Request(request.url, init);
  return await handleAutonomousEdge(edgeReq, url, safePath, env, ctx);
}

const MAX_BUFFER_BYTES = 262_144;

function timingSafeEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isAdminEdge(request, env) {
  const secret = (env.ADMIN_SECRET || env.EDGE_ORIGIN_SECRET || "").trim();
  if (!secret) return false;
  const hdr = (request.headers.get("x-admin-secret") || "").trim();
  const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  return timingSafeEq(hdr, secret) || timingSafeEq(bearer, secret);
}

function isAppManagedError(resp) {
  if (!resp) return false;
  const ct = (resp.headers.get("content-type") || "").toLowerCase();
  return ct.includes("application/json");
}

function shouldFailoverResponse(resp) {
  if (!resp) return true;
  const vercelErr = (resp.headers.get("x-vercel-error") || "").toUpperCase();
  if (vercelErr && VERCEL_PAUSE_TOKENS.some((tok) => vercelErr.includes(tok))) {
    return true;
  }
  if (!vercelErr && resp.status === 429 && isAppManagedError(resp)) {
    return false;
  }
  return FAILOVER_STATUSES.has(resp.status);
}

function buildForwardHeaders(originalHeaders, clientIp, originalHost, targetHost, env, keepHost = false) {
  const h = new Headers(originalHeaders);
  if (!keepHost && targetHost) {
    h.set("Host", targetHost);
    if (targetHost.toLowerCase().includes("pinggy")) {
      h.set("X-Pinggy-No-Screen", "1");
    }
  }
  h.set("X-Forwarded-Host", originalHost);
  h.set("X-Forwarded-Proto", "https");
  h.delete("x-forwarded-for");
  h.delete("x-vercel-forwarded-for");
  h.delete("x-real-ip");
  h.delete("x-watchlivo-client-ip");
  h.delete("x-watchlivo-edge-secret");
  h.delete("cf-connecting-ip");
  h.delete("cf-ipcountry");
  h.delete("cf-ray");
  h.delete("cf-visitor");
  if (clientIp) {
    h.set("X-Real-IP", clientIp);
    h.set("X-Forwarded-For", clientIp);
    h.set("X-Watchlivo-Client-IP", clientIp);
    const edgeSecret = (env?.EDGE_ORIGIN_SECRET || env?.ADMIN_SECRET || "").trim();
    if (edgeSecret) {
      h.set("X-Watchlivo-Edge-Secret", edgeSecret);
    }
  }
  return h;
}

function originTimeoutMs(pathname) {
  if (
    pathname.startsWith("/api/rave/resolve") ||
    pathname.startsWith("/api/rave/subtitles") ||
    pathname.startsWith("/api/rave/stream") ||
    pathname === "/api/upload"
  ) {
    return 12_000;
  }
  return 5_500;
}

function isStaticCacheablePath(pathname) {
  const p = normalizeSafePath(pathname);
  const pl = p.toLowerCase();
  if (
    pl === "/static/desktop-auth.html" ||
    pl === "/desktop-auth.html" ||
    pl === "/static/sw.js" ||
    pl === "/sw.js" ||
    pl === "/manifest.json" ||
    pl === "/manifest.webmanifest" ||
    pl.endsWith(".json")
  ) {
    return false;
  }
  return (
    p.startsWith("/static/") ||
    p === "/favicon.ico" ||
    p === "/apple-touch-icon.png" ||
    p === "/apple-touch-icon-precomposed.png"
  );
}

function getEdgeCache() {
  try {
    return typeof caches !== "undefined" && caches?.default ? caches.default : null;
  } catch {
    return null;
  }
}

function buildGracefulOverloadResponse(request, url) {
  const accept = (request?.headers?.get?.("accept") || "").toLowerCase();
  const safePath = url ? normalizeSafePath(url.pathname) : "";
  if (safePath.startsWith("/api/") || accept.includes("application/json")) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Sunucu şu an yoğun, lütfen birkaç saniye içinde tekrar deneyin.",
        retryable: true,
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Retry-After": "2",
          "X-Watchlivo-Origin": "edge-fallback",
          ...EDGE_SECURITY_HEADERS,
        },
      }
    );
  }
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  const nonce = btoa(String.fromCharCode(...nonceBytes));
  const retryHref = url ? `${normalizeSafePath(url.pathname)}${url.search ? `${url.search}&_r=${Date.now()}` : `?_r=${Date.now()}`}` : `/?_r=${Date.now()}`;
  const html = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Watchlivo — Bağlanıyor...</title><style>body{margin:0;background:#06090e;color:#e6edf3;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center}.box{padding:28px;max-width:360px}.sp{width:36px;height:36px;border:3px solid rgba(39,220,200,.2);border-top-color:#27DCC8;border-radius:50%;animation:s .8s linear infinite;margin:0 auto 16px}@keyframes s{to{transform:rotate(360deg)}}h1{font-size:18px;margin:0 0 8px}p{font-size:13px;color:#8b949e;margin:0 0 18px}.btn{display:inline-block;padding:10px 20px;border-radius:10px;background:#27DCC8;color:#041014;font-weight:700;font-size:14px;text-decoration:none}</style></head><body><div class="box"><div class="sp"></div><h1>Watchlivo'ya bağlanılıyor...</h1><p>Yayın sunucusu hazırlanıyor, sayfa otomatik açılacak.</p><a class="btn" href="${retryHref}">Şimdi Bağlan</a></div><script nonce="${nonce}">(function(){var busy=false;function p(){if(busy)return;busy=true;fetch('/api/health?_t='+Date.now(),{cache:'no-store'}).then(function(r){if(r&&r.ok){var u=new URL(location.href);u.searchParams.set('_r',String(Date.now()));location.replace(u.toString());return;}busy=false;}).catch(function(){busy=false;});}setInterval(p,1500);setTimeout(p,600);})();</script></body></html>`;
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
      "Retry-After": "2",
      "X-Watchlivo-Origin": "edge-fallback",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'`,
      ...EDGE_SECURITY_HEADERS,
    },
  });
}

async function fetchOriginBase(baseOrigin, request, url, bodyBuf, env, originTag = "render-eu-failover") {
  const cleanBase = (baseOrigin || DEFAULT_SECONDARY_ORIGIN).replace(/\/+$/, "");
  const cleanSearch = new URLSearchParams(url.search);
  cleanSearch.delete("__simulate_vercel_pause");
  const qs = cleanSearch.toString();
  const safePath = normalizeSafePath(url.pathname);
  const secUrl = buildSafeOriginUrl(cleanBase, safePath, qs);
  const clientIp = request.headers.get("CF-Connecting-IP") || "";
  const headers = buildForwardHeaders(request.headers, clientIp, "watchlivo.online", secUrl.host, env, false);

  const init = {
    method: request.method,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(originTimeoutMs(safePath)),
  };
  if (bodyBuf !== null && request.method !== "GET" && request.method !== "HEAD") {
    init.body = bodyBuf;
  }
  const resp = await fetch(secUrl.toString(), init);
  if (resp.status === 101) {
    return resp;
  }
  const outHeaders = new Headers(resp.headers);
  outHeaders.set("X-Watchlivo-Origin", originTag);
  const safeBody = NULL_BODY_STATUSES.has(resp.status) || request.method === "HEAD" ? null : resp.body;
  return new Response(safeBody, {
    status: resp.status,
    statusText: resp.statusText,
    headers: outHeaders,
  });
}

async function fetchSecondaryFast429(request, url, bodyBuf, env, originTag = "render-eu-429-failover", timeoutMs = 6000) {
  const secondaryBase = (env.SECONDARY_ORIGIN || "").trim().replace(/\/+$/, "");
  if (!secondaryBase) return null;
  const cleanSearch = new URLSearchParams(url.search);
  cleanSearch.delete("__simulate_vercel_pause");
  const safePath = normalizeSafePath(url.pathname);
  const secUrl = buildSafeOriginUrl(secondaryBase, safePath, cleanSearch.toString());
  const clientIp = request.headers.get("CF-Connecting-IP") || "";
  const headers = buildForwardHeaders(request.headers, clientIp, "watchlivo.online", secUrl.host, env, false);
  const init = { method: request.method, headers, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) };
  if (bodyBuf !== null && request.method !== "GET" && request.method !== "HEAD") init.body = bodyBuf;
  const resp = await fetch(secUrl.toString(), init);
  if (!resp.ok) { resp.body?.cancel?.(); return null; }
  const outHeaders = new Headers(resp.headers);
  outHeaders.set("X-Watchlivo-Origin", originTag);
  const safeBody = NULL_BODY_STATUSES.has(resp.status) || request.method === "HEAD" ? null : resp.body;
  return new Response(safeBody, { status: resp.status, statusText: resp.statusText, headers: outHeaders });
}

async function fetchSecondary(request, url, bodyBuf, env, originTag = "render-eu-failover") {
  const secondaryBase = (env.SECONDARY_ORIGIN || DEFAULT_SECONDARY_ORIGIN).replace(/\/+$/, "");
  const tertiaryBase = (env.TERTIARY_ORIGIN || "").trim().replace(/\/+$/, "");
  try {
    const resp = await fetchOriginBase(secondaryBase, request, url, bodyBuf, env, originTag);
    if (tertiaryBase && tertiaryBase !== secondaryBase && shouldFailoverResponse(resp)) {
      resp.body?.cancel?.();
      return await fetchOriginBase(tertiaryBase, request, url, bodyBuf, env, "tertiary-lhr-failover");
    }
    return resp;
  } catch (err) {
    if (tertiaryBase && tertiaryBase !== secondaryBase) {
      return await fetchOriginBase(tertiaryBase, request, url, bodyBuf, env, "tertiary-lhr-failover");
    }
    throw err;
  }
}

const BOT_UA_RE = /bot|crawl|spider|slurp|mediapartners|inspection|lighthouse|headless|facebookexternalhit|discordbot|telegrambot|whatsapp|twitterbot/i;

function canCloneForEdgeCache(resp) {
  const cc = (resp.headers.get("cache-control") || "").toLowerCase();
  if (cc.includes("private") || cc.includes("no-store")) return false;
  const clRaw = resp.headers.get("content-length");
  if (clRaw !== null) {
    const cl = Number(clRaw);
    if (!Number.isFinite(cl) || cl < 0 || cl > 8_388_608) return false;
    return true;
  }
  const ct = (resp.headers.get("content-type") || "").toLowerCase();
  return (
    ct.includes("text/") ||
    ct.includes("javascript") ||
    ct.includes("json") ||
    ct.includes("svg") ||
    ct.includes("manifest")
  );
}

async function readBoundedBody(request, maxBytes) {
  if (!request.body) return { buf: new ArrayBuffer(0), overflowStream: null };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    chunks.push(value);
    if (total > maxBytes) {
      let idx = 0;
      const overflowStream = new ReadableStream({
        pull(controller) {
          if (idx < chunks.length) {
            controller.enqueue(chunks[idx++]);
            return;
          }
          return reader.read().then(({ done: rDone, value: rVal }) => {
            if (rDone) controller.close();
            else controller.enqueue(rVal);
          });
        },
        cancel(reason) {
          return reader.cancel(reason);
        },
      });
      return { buf: null, overflowStream };
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { buf: merged.buffer, overflowStream: null };
}

async function fetchPrimary(request, url, bodyBuf, env) {
  const safePath = normalizeSafePath(url.pathname);
  const clientIp = request.headers.get("CF-Connecting-IP") || "";
  const primaryHeaders = buildForwardHeaders(
    request.headers,
    clientIp,
    "watchlivo.online",
    url.host,
    env,
    true
  );
  const primaryInit = {
    method: request.method,
    headers: primaryHeaders,
    redirect: "manual",
    signal: AbortSignal.timeout(originTimeoutMs(safePath)),
  };
  if (bodyBuf !== null && request.method !== "GET" && request.method !== "HEAD") {
    primaryInit.body = bodyBuf;
  }
  const primaryResp = await fetch(request.url, primaryInit);
  if (primaryResp.status === 101) {
    return primaryResp;
  }
  const outHeaders = new Headers(primaryResp.headers);
  outHeaders.set("X-Watchlivo-Origin", "vercel-primary");
  const safePrimaryBody = NULL_BODY_STATUSES.has(primaryResp.status) || request.method === "HEAD" ? null : primaryResp.body;
  return new Response(safePrimaryBody, {
    status: primaryResp.status,
    statusText: primaryResp.statusText,
    headers: outHeaders,
  });
}

async function safeFetchSecondary(
  request,
  url,
  bodyBuf,
  env,
  originTag = "render-eu-failover",
  ctx = null,
  allowPrimaryFallback = true
) {
  const isIdempotent = request.method === "GET" || request.method === "HEAD";
  const maxAttempts = isIdempotent ? 2 : 1;
  const cache = getEdgeCache();
  const safePath = normalizeSafePath(url.pathname);
  const edgeOnlyOverride = isAdminEdge(request, env) && url.searchParams.get("__edge_only") === "1";
  if (hasAutonomousEdge(env) && (edgeOnlyOverride || Date.now() < tunnelOfflineUntil)) {
    return await runAutonomousFallback(request, url, safePath, bodyBuf, env, ctx);
  }
  const ua = request.headers.get("user-agent") || "";
  const isBotUa = BOT_UA_RE.test(ua);
  const rootCacheKey = isIdempotent && safePath === "/" && !isBotUa ? new Request("https://watchlivo.online/__wl_edge_cache__/v348/__root_shell__", { method: "GET" }) : null;
  const staticCacheKey = isIdempotent && isStaticCacheablePath(safePath) && !request.headers.get("range") ? new Request(`https://watchlivo.online/__wl_edge_cache__/v348/static${safePath}${url.search}`, { method: "GET" }) : null;

  let sawExplicitSuspension = false;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const resp = await fetchSecondary(request, url, bodyBuf, env, originTag);
      const renderRouting = (resp.headers.get("x-render-routing") || "").toLowerCase();
      if (renderRouting.includes("suspend") || resp.status === 530) {
        sawExplicitSuspension = true;
        resp.body?.cancel?.();
        break;
      }
      if (resp.status >= 502 && resp.status <= 504 && attempt + 1 < maxAttempts) {
        resp.body?.cancel?.();
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      if (shouldFailoverResponse(resp)) {
        if (resp.status === 503) sawExplicitSuspension = true;
        resp.body?.cancel?.();
        break;
      }
      if (cache && request.method === "GET" && resp.status === 200 && canCloneForEdgeCache(resp)) {
        try {
          if (staticCacheKey) {
            const clone = resp.clone();
            const cHdrs = new Headers(clone.headers);
            const hasVersion = url.search.includes("v=");
            cHdrs.set(
              "Cache-Control",
              hasVersion
                ? "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400"
                : "public, max-age=300, s-maxage=900, stale-while-revalidate=600"
            );
            const cachePut = cache.put(staticCacheKey, new Response(clone.body, { status: 200, headers: cHdrs })).catch(() => {});
            ctx?.waitUntil?.(cachePut);
          } else if (rootCacheKey && !resp.headers.get("set-cookie")) {
            const clone = resp.clone();
            const cHdrs = new Headers(clone.headers);
            cHdrs.set("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400");
            const cachePut = cache.put(rootCacheKey, new Response(clone.body, { status: 200, headers: cHdrs })).catch(() => {});
            ctx?.waitUntil?.(cachePut);
          }
        } catch {}
      }
      tunnelOfflineUntil = 0;
      return resp;
    } catch (_err) {
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
    }
  }

  if (env.FORCE_SECONDARY !== "1") {
    if (sawExplicitSuspension) {
      secondaryCircuitOpenUntil = Date.now() + 60_000;
    } else if (!safePath.startsWith("/api/rave/resolve") && !safePath.startsWith("/api/rave/stream")) {
      secondaryCircuitOpenUntil = Date.now() + 15_000;
    }
  }

  if (allowPrimaryFallback && env.FORCE_SECONDARY !== "1" && !url.hostname.endsWith(".workers.dev") && Date.now() >= primaryCircuitOpenUntil) {
    try {
      const primaryFallbackResp = await fetchPrimary(request, url, bodyBuf, env);
      if (!shouldFailoverResponse(primaryFallbackResp)) {
        return primaryFallbackResp;
      }
      primaryFallbackResp.body?.cancel?.();
      primaryCircuitOpenUntil = Date.now() + 60_000;
    } catch {
      primaryCircuitOpenUntil = Date.now() + 60_000;
    }
  }

  if (hasAutonomousEdge(env)) {
    tunnelOfflineUntil = Date.now() + (sawExplicitSuspension ? 300_000 : 25_000);
    return await runAutonomousFallback(request, url, safePath, bodyBuf, env, ctx);
  }

  if (cache && isIdempotent) {
    try {
      const fallbackKey = staticCacheKey || rootCacheKey;
      if (fallbackKey) {
        const hit = await cache.match(fallbackKey);
        if (hit) {
          const h = new Headers(hit.headers);
          h.set("X-Watchlivo-Origin", "edge-stale-cache");
          return new Response(request.method === "HEAD" ? null : hit.body, { status: 200, headers: h });
        }
      }
    } catch {}
  }
  return buildGracefulOverloadResponse(request, url);
}

export default {
  async fetch(request, env, ctx) {
    let url = null;
    try {
      url = new URL(request.url);
      const safePath = normalizeSafePath(url.pathname);

      // 1. Canonical www -> apex redirect
      if (url.hostname === "www.watchlivo.online") {
        const redirectUrl = new URL("https://watchlivo.online");
        redirectUrl.pathname = safePath;
        redirectUrl.search = url.search;
        return Response.redirect(redirectUrl.toString(), 308);
      }

      // 2. Gateway diagnostic endpoint
      if (safePath === "/api/ha-status") {
        const adminOk = isAdminEdge(request, env);
        const statusPayload = {
          ok: true,
          gateway: "watchlivo-ha-gateway-v196",
          primaryCircuitOpen: Date.now() < primaryCircuitOpenUntil,
          secondaryCircuitOpen: Date.now() < secondaryCircuitOpenUntil,
          hasStreamBinding: Boolean(env.STREAM_PROXY),
        };
        if (adminOk) {
          statusPayload.secondaryOrigin = env.SECONDARY_ORIGIN || DEFAULT_SECONDARY_ORIGIN;
          statusPayload.streamProxyOrigin = env.STREAM_PROXY_ORIGIN || DEFAULT_STREAM_PROXY_ORIGIN;
        }
        return new Response(JSON.stringify(statusPayload), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            ...EDGE_SECURITY_HEADERS,
          },
        });
      }

      // 2b. Fast Edge Cache hit for static assets (/static/*, icons)
      const edgeCache = getEdgeCache();
      if (edgeCache && (request.method === "GET" || request.method === "HEAD") && !request.headers.get("range") && isStaticCacheablePath(safePath)) {
        try {
          const staticKey = new Request(`https://watchlivo.online/__wl_edge_cache__/v348/static${safePath}${url.search}`, { method: "GET" });
          const cachedStatic = await edgeCache.match(staticKey);
          if (cachedStatic) {
            const h = new Headers(cachedStatic.headers);
            h.set("X-Watchlivo-Origin", "edge-static-cache");
            return new Response(request.method === "HEAD" ? null : cachedStatic.body, { status: 200, headers: h });
          }
        } catch {}
      }

      // 3. Direct zero-egress offload via Service Binding (0ms RPC) for APK/IPA, stream-proxy, and edge-fetch
      const isIpaDownload =
        safePath === "/download/ipa" ||
        /^\/download\/Watchlivo.*\.ipa$/i.test(safePath);
      if (isIpaDownload && env.ASSETS) {
        try {
          const ipaAsset = await env.ASSETS.fetch(new Request("https://assets.local/static/Watchlivo.ipa"));
          if (ipaAsset.ok) {
            const h = new Headers(ipaAsset.headers);
            h.set("Content-Type", "application/octet-stream");
            h.set("Content-Disposition", 'attachment; filename="Watchlivo.ipa"');
            h.set("Cache-Control", "no-store");
            h.set("X-Watchlivo-Origin", "cf-ha-assets-ipa");
            for (const [k, v] of Object.entries(EDGE_SECURITY_HEADERS)) h.set(k, v);
            return new Response(request.method === "HEAD" ? null : ipaAsset.body, { status: 200, headers: h });
          }
        } catch {}
      }
      const isApkDownload =
        safePath === "/download/apk" ||
        /^\/download\/Watchlivo.*\.apk$/i.test(safePath);
      if (isApkDownload && env.ASSETS) {
        try {
          const apkAsset = await env.ASSETS.fetch(new Request("https://assets.local/static/Watchlivo-v2.0.apk"));
          if (apkAsset.ok) {
            const h = new Headers(apkAsset.headers);
            h.set("Content-Type", "application/vnd.android.package-archive");
            h.set("Content-Disposition", 'attachment; filename="Watchlivo-v2.0.apk"');
            h.set("Cache-Control", "no-store");
            h.set("X-Watchlivo-Origin", "cf-ha-assets-apk");
            for (const [k, v] of Object.entries(EDGE_SECURITY_HEADERS)) h.set(k, v);
            return new Response(request.method === "HEAD" ? null : apkAsset.body, { status: 200, headers: h });
          }
        } catch {}
      }
      const isBinaryDownload = isApkDownload || isIpaDownload;
      const isEdgeFetchPath = safePath === "/api/rave/edge-fetch";
      const isStreamProxyPath =
        safePath === "/api/rave/stream-proxy" ||
        safePath === "/api/rave/stream_chunk" ||
        isEdgeFetchPath;
      if (isBinaryDownload || isStreamProxyPath) {
        const rawSig = (url.searchParams.get("sig") || "").trim();
        const hasSigParam = Boolean(rawSig);
        if (isStreamProxyPath && !isEdgeFetchPath) {
          const rawTargetVm = (url.searchParams.get("url") || url.searchParams.get("u") || "").trim();
          let rawHostVm = "";
          try {
            rawHostVm = new URL(rawTargetVm).hostname.toLowerCase();
          } catch {}
          if (url.searchParams.get("vm_v") === "1" || (rawHostVm && VM_BRIDGE_HOST_RE.test(rawHostVm))) {
            if (!isVmBridgeUrl(rawTargetVm)) {
              return new Response("Blocked target URL", { status: 403, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
            }
            const edgeCache = request.method === "GET" ? getEdgeCache() : null;
            const rangeHdr = request.headers.get("Range") || "";
            const segCacheKey = edgeCache
              ? new Request(`${url.origin}/__wl_vm_seg__/v1?u=${encodeURIComponent(rawTargetVm)}&r=${encodeURIComponent(rangeHdr)}`, { method: "GET" })
              : null;
            if (segCacheKey) {
              try {
                const hit = await edgeCache.match(segCacheKey);
                if (hit) return hit;
              } catch {}
            }
            const cleanParams = new URLSearchParams(url.searchParams);
            cleanParams.delete("vm_v");
            const fwdHdrs = {
              "User-Agent": request.headers.get("User-Agent") || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
              Referer: "https://watchlivo.online/",
              Origin: "https://watchlivo.online",
              Accept: "*/*",
            };
            if (rangeHdr) fwdHdrs.Range = rangeHdr;
            try {
              const sr = await fetch(`${VERCEL_VM_ORIGIN}/api/rave/stream-proxy?${cleanParams.toString()}`, {
                method: request.method,
                headers: fwdHdrs,
                signal: AbortSignal.timeout(16000),
              });
              if (!sr.ok && sr.status !== 206) {
                const st = sr.status;
                sr.body?.cancel?.();
                return new Response(`Upstream ${st}`, {
                  status: 502,
                  headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "X-Watchlivo-Upstream-Status": String(st) },
                });
              }
              const outH = new Headers();
              for (const k of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"]) {
                const val = sr.headers.get(k);
                if (val) outH.set(k, val);
              }
              outH.set("Access-Control-Allow-Origin", "*");
              outH.set("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");
              outH.set("Cache-Control", "public, max-age=1800, s-maxage=1800");
              outH.set("X-Watchlivo-Origin", "vercel-vm-seg");
              const outResp = new Response(request.method === "HEAD" ? null : sr.body, { status: sr.status, headers: outH });
              if (segCacheKey && (sr.status === 200 || sr.status === 206)) {
                ctx?.waitUntil?.(edgeCache.put(segCacheKey, outResp.clone()).catch(() => {}));
              }
              return outResp;
            } catch {
              return new Response("Upstream segment fetch failed", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
            }
          }
        }
        const cfFallback = url.searchParams.get("cf_fb") === "1" && (hasSigParam || isAdminEdge(request, env));
        let bypassWorker = cfFallback || Boolean(url.searchParams.get("br")) || Boolean(url.searchParams.get("cvd_k")) || rawSig.startsWith("p1.");
        if (!bypassWorker && isStreamProxyPath && !isEdgeFetchPath) {
          const rawTarget = (url.searchParams.get("url") || url.searchParams.get("u") || "").trim();
          let rawHost = "";
          try {
            rawHost = new URL(rawTarget).hostname.toLowerCase();
          } catch {}
          if (rawHost) {
            bypassWorker = rawHost === "video.cizgivedizi.org" || rawHost === "video.cizgivedizi.net" || rawHost.endsWith(".shop") || BYPASS_WORKER_HOSTS.some((h) => {
              const pat = String(h || "").toLowerCase();
              if (!pat) return false;
              return pat.endsWith(".") ? rawHost.includes(pat) : (rawHost === pat || rawHost.endsWith(`.${pat}`) || rawHost.includes(pat));
            });
          }
          const reqRef = url.searchParams.get("referer") || "";
          if (
            !bypassWorker &&
            (rawTarget.includes("/sheila_") ||
              rawTarget.includes("/file/tau-video/") ||
              reqRef.includes("cizgivedizi.org") ||
              reqRef.includes("cizgivedizi.net") ||
              reqRef.includes("sibnet.ru") ||
              reqRef.includes("rapidvid.org") ||
              reqRef.includes("molystream.org") ||
              reqRef.includes("tau-video.xyz") ||
              reqRef.includes("filmmodu.") ||
              reqRef.includes("filmizle.in") ||
              reqRef.includes("vixsrc.") ||
              reqRef.includes("mntplayer.com") ||
              reqRef.includes("diziyou.") ||
              reqRef.includes("ksdpictures."))
          ) {
            bypassWorker = true;
          }
        }
        if (!bypassWorker) {
          if (env.STREAM_PROXY) {
            try {
              const spResp = await env.STREAM_PROXY.fetch(request);
              if (spResp.status !== 503 && !(hasSigParam && spResp.status === 403)) return spResp;
              spResp.body?.cancel?.();
            } catch {}
            if (isEdgeFetchPath) {
              return new Response(JSON.stringify({ ok: false, error: "Kenar servisi geçici olarak meşgul." }), {
                status: 502,
                headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...EDGE_SECURITY_HEADERS },
              });
            }
            if (hasAutonomousEdge(env)) {
              return await runAutonomousFallback(request, url, safePath, null, env, ctx);
            }
            return await safeFetchSecondary(request, url, null, env, "render-eu-stream-fallback", ctx, false);
          }
          if (hasAutonomousEdge(env)) {
            return await runAutonomousFallback(request, url, safePath, null, env, ctx);
          }
          return await safeFetchSecondary(request, url, null, env, "tunnel-stream-proxy", ctx, false);
        }
        if (bypassWorker) {
          if (hasAutonomousEdge(env) && (env.EDGE_PRIMARY === "1" || Date.now() < tunnelOfflineUntil || env.FORCE_SECONDARY === "1")) {
            const edgeResp = await runAutonomousFallback(request, url, safePath, null, env, ctx);
            // v318: Fast 8.5s single-attempt failover to Secondary Origin on 429 (never hangs 35s+ on sleeping Render!).
            if (edgeResp.status === 502 && ["427", "429"].includes(edgeResp.headers.get("X-Watchlivo-Upstream-Status") || "") && env.SECONDARY_ORIGIN) {
              try {
                const secResp = await fetchSecondaryFast429(request, url, null, env, "render-eu-429-failover", 8500);
                if (secResp) {
                  edgeResp.body?.cancel?.();
                  return secResp;
                }
              } catch {}
            }
            return edgeResp;
          }
          return await safeFetchSecondary(request, url, null, env, "tunnel-stream-proxy", ctx, false);
        }
      }

      // 4. Native WebSockets (/ws/*) -> route directly to stateful ASGI Secondary Origin (Render)
      const upgrade = (request.headers.get("Upgrade") || "").toLowerCase();
      if (upgrade === "websocket") {
        if (request.method !== "GET") {
          return new Response("Method Not Allowed", {
            status: 405,
            headers: { Allow: "GET", "Cache-Control": "no-store", ...EDGE_SECURITY_HEADERS },
          });
        }
        const edgeOnlyWs = isAdminEdge(request, env) && url.searchParams.get("__edge_only") === "1";
        if (hasAutonomousEdge(env) && (env.EDGE_PRIMARY === "1" || edgeOnlyWs || Date.now() < tunnelOfflineUntil)) {
          return await handleAutonomousEdge(request, url, safePath, env);
        }
        if (env.FORCE_SECONDARY !== "1" && Date.now() < secondaryCircuitOpenUntil) {
          if (hasAutonomousEdge(env)) {
            return await handleAutonomousEdge(request, url, safePath, env);
          }
          return new Response("WebSocket origin temporarily unavailable", {
            status: 503,
            headers: { "Cache-Control": "no-store", "Retry-After": "5", ...EDGE_SECURITY_HEADERS },
          });
        }
        const secondaryBase = (env.SECONDARY_ORIGIN || DEFAULT_SECONDARY_ORIGIN).replace(/\/+$/, "");
        const tertiaryBase = (env.TERTIARY_ORIGIN || "").trim().replace(/\/+$/, "");
        const wsCandidates = [secondaryBase];
        if (tertiaryBase && tertiaryBase !== secondaryBase) wsCandidates.push(tertiaryBase);
        const clientIp = request.headers.get("CF-Connecting-IP") || "";
        for (let wi = 0; wi < wsCandidates.length; wi++) {
          const wsTarget = buildSafeOriginUrl(wsCandidates[wi], safePath, url.search);
          const wsHeaders = buildForwardHeaders(
            request.headers,
            clientIp,
            "watchlivo.online",
            wsTarget.host,
            env,
            false
          );
          wsHeaders.set("Upgrade", "websocket");
          try {
            const wsResp = await fetch(wsTarget.toString(), {
              method: "GET",
              headers: wsHeaders,
            });
            if (wsResp.status >= 502) {
              const wsRenderRouting = (wsResp.headers.get("x-render-routing") || "").toLowerCase();
              const wsExplicitDown = wsRenderRouting.includes("suspend") || wsResp.status === 503 || wsResp.status === 530;
              wsResp.body?.cancel?.();
              if (wi + 1 < wsCandidates.length) continue;
              if (hasAutonomousEdge(env)) {
                tunnelOfflineUntil = Date.now() + (wsExplicitDown ? 300_000 : 25_000);
                return await handleAutonomousEdge(request, url, safePath, env);
              }
              if (safePath.startsWith("/ws/") && env.FORCE_SECONDARY !== "1") {
                secondaryCircuitOpenUntil = Date.now() + 15_000;
              }
              return new Response("WebSocket origin unreachable", { status: 503, headers: { "Cache-Control": "no-store", ...EDGE_SECURITY_HEADERS } });
            }
            tunnelOfflineUntil = 0;
            return wsResp;
          } catch {
            if (wi + 1 < wsCandidates.length) continue;
          }
        }
        if (hasAutonomousEdge(env)) {
          tunnelOfflineUntil = Date.now() + 25_000;
          return await handleAutonomousEdge(request, url, safePath, env);
        }
        if (safePath.startsWith("/ws/") && env.FORCE_SECONDARY !== "1") {
          secondaryCircuitOpenUntil = Date.now() + 15_000;
        }
        return new Response("WebSocket origin unreachable", {
          status: 503,
          headers: { "Cache-Control": "no-store", "Retry-After": "5", ...EDGE_SECURITY_HEADERS },
        });
      }

      // 5. Buffer small non-streaming request bodies (<= 256 KB) safely; stream larger/chunked payloads directly
      let bodyBuf = null;
      if (request.method !== "GET" && request.method !== "HEAD") {
        const contentLen = parseInt(request.headers.get("content-length") || "0", 10);
        const allowVoiceNoteEdgeBuf =
          safePath === "/api/rave/voice-note" &&
          hasAutonomousEdge(env);
        const allowRoomSyncEdgeBuf =
          /^\/api\/rooms\/[^/]+\/sync$/i.test(safePath) &&
          hasAutonomousEdge(env);
        const maxBufBytes = allowVoiceNoteEdgeBuf ? 1_572_864 : (allowRoomSyncEdgeBuf ? 655_360 : MAX_BUFFER_BYTES);
        const streamLargeToSecondary = async (streamBody) => {
          const secondaryBase = (env.SECONDARY_ORIGIN || DEFAULT_SECONDARY_ORIGIN).replace(/\/+$/, "");
          const secUrl = buildSafeOriginUrl(secondaryBase, safePath, url.search);
          const headers = buildForwardHeaders(
            request.headers,
            request.headers.get("CF-Connecting-IP") || "",
            "watchlivo.online",
            secUrl.host,
            env,
            false
          );
          try {
            const resp = await fetch(secUrl.toString(), {
              method: request.method,
              headers,
              body: streamBody,
              redirect: "manual",
              signal: AbortSignal.timeout(12_000),
            });
            if (resp.status === 101) return resp;
            const outH = new Headers(resp.headers);
            outH.set("X-Watchlivo-Origin", "render-eu-stream-upload");
            return new Response(NULL_BODY_STATUSES.has(resp.status) ? null : resp.body, {
              status: resp.status,
              statusText: resp.statusText,
              headers: outH,
            });
          } catch {
            return buildGracefulOverloadResponse(request, url);
          }
        };

        if (!Number.isNaN(contentLen) && contentLen > maxBufBytes) {
          return await streamLargeToSecondary(request.body);
        }
        try {
          const { buf, overflowStream } = await readBoundedBody(request, maxBufBytes);
          if (overflowStream) {
            return await streamLargeToSecondary(overflowStream);
          }
          bodyBuf = buf;
        } catch {
          return new Response(JSON.stringify({ ok: false, error: "İstek gövdesi okunamadı." }), {
            status: 400,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...EDGE_SECURITY_HEADERS },
          });
        }
      }

      // 6. Deterministic failover chaos-test hook (admin-gated) or workers.dev direct test
      if (url.searchParams.get("__simulate_vercel_pause") === "1" && isAdminEdge(request, env)) {
        const simulatedPaused = new Response("Deployment is paused", {
          status: 503,
          headers: { "x-vercel-error": "DEPLOYMENT_PAUSED" },
        });
        if (shouldFailoverResponse(simulatedPaused)) {
          return await safeFetchSecondary(request, url, bodyBuf, env, "render-eu-failover", ctx);
        }
      }

      // 6a. Phase 2 background TR dubbing resolver (Edge-native with fresh subrequest budget)
      if (request.method === "GET" && safePath === "/api/rave/resolve-dub") {
        if (!(await isEdgeDubOriginAllowed(request, env, true))) {
          return new Response(JSON.stringify({ ok: false, error: "Forbidden: cross-site origin, missing client token, or automated crawler not allowed" }), {
            status: 403,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store, private", ...EDGE_SECURITY_HEADERS },
          });
        }
        const rawReqId = (url.searchParams.get("id") || "").trim();
        const rawReqIdMatch = rawReqId.match(/^(?:tmdb-(?:tv|movie)-)?(\d+)$/i);
        const reqTid = (url.searchParams.get("tmdbId") || (rawReqIdMatch ? rawReqIdMatch[1] : rawReqId)).trim();
        const reqMt = (url.searchParams.get("type") || url.searchParams.get("mediaType") || url.searchParams.get("mtype") || "movie").trim().toLowerCase() === "tv" ? "tv" : "movie";
        if (await isBlockedTmdbDub(reqTid, reqMt, env)) {
          return new Response(JSON.stringify({ ok: false, error: "Bu içerik kaldırma talebi nedeniyle erişime kapatıldı." }), {
            status: 404,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store, private", ...EDGE_SECURITY_HEADERS },
          });
        }
        return await handleEdgeResolveDub(url, env, ctx);
      }

      // 6a-bis. Vercel fra1 VidMoly HLS manifest bridge (bypasses CF ASN 13335 blocks)
      const isStreamManifestRoute =
        (request.method === "GET" || request.method === "HEAD") &&
        (safePath === "/api/rave/stream" || safePath === "/api/rave/stream-manifest" || safePath === "/api/rave/stream_manifest") &&
        (url.searchParams.get("vm_v") === "1" || url.searchParams.get("ref") === "vm");
      if (isStreamManifestRoute) {
        const sidRaw = (url.searchParams.get("sid") || "").trim();
        let sidTarget = "";
        try { sidTarget = sidRaw ? decodeB64UrlStr(sidRaw) : (url.searchParams.get("url") || url.searchParams.get("u") || "").trim(); } catch {}
        if (sidTarget && isVmBridgeUrl(sidTarget)) {
          const qs = new URLSearchParams();
          for (const k of ["provider", "tmdbId", "s", "e", "aud"]) {
            const v = url.searchParams.get(k);
            if (v) qs.set(k, v);
          }
          if (sidRaw) qs.set("sid", sidRaw);
          else qs.set("url", sidTarget);
          qs.set("proxy_segs", "1");
          qs.set("ref", "vm");
          qs.set("ext", ".m3u8");
          try {
            const vr = await fetch(`${VERCEL_VM_ORIGIN}/api/rave/stream?${qs.toString()}`, {
              method: "GET",
              headers: {
                "User-Agent": request.headers.get("User-Agent") || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
                Referer: "https://watchlivo.online/",
                Origin: "https://watchlivo.online",
                Accept: "*/*",
              },
              signal: AbortSignal.timeout(12000),
            });
            if (!vr.ok) {
              const st = vr.status;
              vr.body?.cancel?.();
              return new Response(`Upstream HLS ${st}`, {
                status: 502,
                headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "X-Watchlivo-Upstream-Status": String(st) },
              });
            }
            const rawM3u8 = await vr.text();
            if (!rawM3u8.trimStart().startsWith("#EXTM3U")) {
              return new Response("Upstream returned invalid HLS", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
            }
            const rewritten = rawM3u8
              .split(/\r?\n/)
              .map((line) => {
                const tr = line.trim();
                if (!tr || tr.startsWith("#")) return line;
                let outLine = tr.replace(/https?:\/\/[^/\s]+\/api\/rave\/stream-proxy\?/i, "/api/rave/stream-proxy?vm_v=1&");
                if (/\/api\/rave\/stream\?/i.test(outLine) && !/[?&]vm_v=1\b/.test(outLine)) {
                  outLine = outLine.includes("&ext=.m3u8")
                    ? outLine.replace("&ext=.m3u8", "&vm_v=1&ext=.m3u8")
                    : `${outLine}&vm_v=1`;
                }
                return outLine;
              })
              .join("\n");
            return new Response(request.method === "HEAD" ? null : rewritten, {
              status: 200,
              headers: {
                "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
                "Cache-Control": "no-store",
                "Access-Control-Allow-Origin": "*",
                "X-Watchlivo-Origin": "vercel-vm-bridge",
              },
            });
          } catch {
            return new Response("Upstream HLS fetch failed", { status: 502, headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
          }
        }
      }

      // 6b. Stateful Origin Affinity (rooms, voice-relay, uploads, stream/catalog caches) -> Render EU primary with instant Vercel fallback
      const isStreamOrResolveRoute =
        safePath === "/api/rave/resolve-catalog" ||
        safePath === "/api/rave/resolve-dub" ||
        safePath === "/api/rave/resolve-stream" ||
        safePath === "/api/rave/stream" ||
        safePath === "/api/rave/stream-manifest" ||
        safePath === "/api/rave/stream_manifest" ||
        safePath === "/api/rave/stream-proxy" ||
        safePath === "/api/rave/stream_chunk" ||
        safePath === "/api/rave/hls-proxy";

      const prefersStatefulOrigin =
        safePath === "/api/rooms" ||
        safePath.startsWith("/api/rooms/") ||
        safePath === "/api/rave/meshes" ||
        safePath.startsWith("/api/rave/meshes/") ||
        safePath === "/api/rave/voice-relay" ||
        safePath.startsWith("/api/rave/voice-relay/") ||
        safePath.startsWith("/api/rave/social/voice-relay") ||
        safePath === "/api/rave/voice-note" ||
        safePath.startsWith("/api/rave/voice-note/") ||
        safePath.startsWith("/r/") ||
        safePath.startsWith("/join/") ||
        isStreamOrResolveRoute ||
        safePath === "/api/upload" ||
        safePath.startsWith("/uploads/");

      const edgeOnlyHttp = isAdminEdge(request, env) && url.searchParams.get("__edge_only") === "1";
      const isDirectEdgeAuthRoute =
        safePath === "/api/auth/oauth" ||
        safePath === "/api/auth/login" ||
        safePath === "/api/auth/register" ||
        safePath === "/api/auth/me" ||
        safePath === "/api/auth/profile" ||
        safePath === "/api/auth/password" ||
        safePath === "/api/auth/change-password" ||
        safePath === "/api/auth/email-action" ||
        safePath === "/api/auth/reset-password" ||
        safePath === "/api/auth/logout" ||
        safePath === "/api/auth/delete" ||
        safePath === "/api/auth/account/delete" ||
        safePath === "/api/auth/account" ||
        safePath === "/api/auth/export" ||
        safePath === "/api/auth/sessions" ||
        safePath === "/api/user/preferences" ||
        safePath === "/api/user/watch-minutes" ||
        safePath === "/api/rave/social/claim-guest" ||
        safePath === "/api/app/version" ||
        safePath === "/api/ios/version" ||
        safePath === "/api/ios/manifest.plist";
      // Mirror auth logout to stateful secondary origin so in-memory token caches evict immediately across origins
      if (request.method === "POST" && safePath === "/api/auth/logout" && Date.now() >= secondaryCircuitOpenUntil) {
        ctx?.waitUntil?.(
          fetchSecondary(request, url, bodyBuf, env, "render-eu-logout-mirror").catch(() => null)
        );
      }

      const isLargeUploadPath = safePath === "/api/upload" || safePath.startsWith("/uploads/");
      if (hasAutonomousEdge(env) && (edgeOnlyHttp || isDirectEdgeAuthRoute || (env.EDGE_PRIMARY === "1" && !isLargeUploadPath) || Date.now() < tunnelOfflineUntil)) {
        const edgeResp = await runAutonomousFallback(request, url, safePath, bodyBuf, env, ctx);
        if ((request.method === "GET" || request.method === "HEAD") && safePath.startsWith("/api/rave/voice-note/") && edgeResp.status === 404 && env.SECONDARY_ORIGIN) {
          try {
            const secResp = await fetchSecondary(request, url, bodyBuf, env, "render-eu-voice-note-fallback");
            if (secResp && secResp.status < 400) {
              edgeResp.body?.cancel?.();
              return secResp;
            }
          } catch {}
        }
        if (safePath === "/api/rave/resolve-catalog" && edgeResp.status === 404 && env.SECONDARY_ORIGIN && Date.now() >= secondaryCircuitOpenUntil) {
          try {
            const secResp = await fetchSecondary(request, url, bodyBuf, env, "render-eu-resolve-fallback");
            if (secResp && secResp.status < 400) {
              edgeResp.body?.cancel?.();
              return secResp;
            }
          } catch {}
        }
        if (safePath === "/api/rave/stream" && edgeResp.status === 502 && edgeResp.headers.get("X-Watchlivo-Upstream-Status") === "429" && env.SECONDARY_ORIGIN) {
          try {
            const secResp = await fetchSecondaryFast429(request, url, bodyBuf, env, "render-eu-stream-429-failover", 8500);
            if (secResp) {
              edgeResp.body?.cancel?.();
              return secResp;
            }
          } catch {}
        }
        return edgeResp;
      }

      let alreadyTriedSecondary = false;
      if (prefersStatefulOrigin && (env.FORCE_SECONDARY === "1" || Date.now() >= secondaryCircuitOpenUntil)) {
        alreadyTriedSecondary = true;
        try {
          const statefulResp = await fetchSecondary(request, url, bodyBuf, env, "render-eu-stateful");
          if ((request.method === "GET" || request.method === "HEAD") && safePath.startsWith("/api/rave/voice-note/") && statefulResp.status === 404 && hasAutonomousEdge(env)) {
            const edgeVnResp = await runAutonomousFallback(request, url, safePath, bodyBuf, env, ctx);
            if (edgeVnResp && edgeVnResp.status < 400) {
              statefulResp.body?.cancel?.();
              return edgeVnResp;
            }
          }
          if (!shouldFailoverResponse(statefulResp)) {
            tunnelOfflineUntil = 0;
            return statefulResp;
          }
          const renderRouting = (statefulResp.headers.get("x-render-routing") || "").toLowerCase();
          const isExplicitlyDown =
            renderRouting.includes("suspend") || statefulResp.status === 503 || statefulResp.status === 530;
          statefulResp.body?.cancel?.();
          if (hasAutonomousEdge(env)) {
            tunnelOfflineUntil = Date.now() + (isExplicitlyDown ? 300_000 : 25_000);
            return await runAutonomousFallback(request, url, safePath, bodyBuf, env, ctx);
          }
          if (env.FORCE_SECONDARY !== "1") {
            if (isExplicitlyDown) {
              secondaryCircuitOpenUntil = Date.now() + 60_000;
            } else if (!isStreamOrResolveRoute) {
              secondaryCircuitOpenUntil = Date.now() + 15_000;
            }
          }
        } catch {
          if (hasAutonomousEdge(env)) {
            tunnelOfflineUntil = Date.now() + 25_000;
            return await runAutonomousFallback(request, url, safePath, bodyBuf, env, ctx);
          }
          if (env.FORCE_SECONDARY !== "1") {
            secondaryCircuitOpenUntil = Date.now() + 15_000;
          }
        }
      }

      if (
        url.hostname.endsWith(".workers.dev") ||
        env.FORCE_SECONDARY === "1" ||
        (Date.now() < primaryCircuitOpenUntil && Date.now() >= secondaryCircuitOpenUntil)
      ) {
        return await safeFetchSecondary(request, url, bodyBuf, env, "render-eu-failover", ctx, true);
      }

      // 7. Try Primary (Vercel via Cloudflare Zone DNS -> 216.198.79.1), failover to Secondary on pause/5xx
      let primaryResp = null;
      try {
        primaryResp = await fetchPrimary(request, url, bodyBuf, env);
      } catch (_err) {
        primaryCircuitOpenUntil = Date.now() + 60_000;
        if (alreadyTriedSecondary) {
          return buildGracefulOverloadResponse(request, url);
        }
        return await safeFetchSecondary(request, url, bodyBuf, env, "render-eu-failover", ctx, false);
      }

      if (shouldFailoverResponse(primaryResp)) {
        primaryResp.body?.cancel?.();
        primaryCircuitOpenUntil = Date.now() + 60_000;
        if (alreadyTriedSecondary) {
          return buildGracefulOverloadResponse(request, url);
        }
        return await safeFetchSecondary(request, url, bodyBuf, env, "render-eu-failover", ctx, false);
      }

      return primaryResp;
    } catch (_topErr) {
      try { console.error("[ha-gateway topErr]", url?.pathname || "", String(_topErr?.message || _topErr || "")); } catch {}
      return buildGracefulOverloadResponse(request, url);
    }
  },

  async scheduled(_event, env, ctx) {
    const secondaryBase = (env.SECONDARY_ORIGIN || DEFAULT_SECONDARY_ORIGIN).replace(/\/+$/, "");
    const pingOnce = () =>
      fetch(`${secondaryBase}/api/health`, {
        method: "GET",
        headers: { "User-Agent": "Watchlivo-KeepAlive-Cron/1.1" },
        signal: AbortSignal.timeout(12_000),
      });
    ctx.waitUntil(
      Promise.allSettled([
        pingOnce().catch(() => pingOnce()),
        runScheduledCleanup(env),
      ])
    );
  },
};
