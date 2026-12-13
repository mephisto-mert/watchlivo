/**
 * Shared edge security helpers: trusted origins, scoped CORS, hardened CSP,
 * HttpOnly auth cookie serialization, and persistent auth rate limiting.
 */

export const TRUSTED_WEB_ORIGINS = new Set([
  "https://watchlivo.online",
  "https://www.watchlivo.online",
  "https://watchlivo.vercel.app",
  "https://watchlivo-origin-eu.onrender.com",
  "https://player.watchlivo.local",
  "https://appassets.androidplatform.net",
]);

export function isTrustedOrigin(origin) {
  const o = String(origin || "").trim();
  if (!o || o === "null") return false;
  if (TRUSTED_WEB_ORIGINS.has(o)) return true;
  if (/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(o)) return true;
  return false;
}

export function buildCorsHeaders(request, baseHeaders = {}) {
  const origin = request?.headers?.get?.("Origin") || "";
  const allowOrigin = isTrustedOrigin(origin) ? origin : "https://watchlivo.online";
  return {
    ...baseHeaders,
    "Access-Control-Allow-Origin": allowOrigin,
    Vary: "Origin",
  };
}

export function buildHardenedAppCsp(nonce, opts = {}) {
  const allowLocalLoopback = Boolean(opts.allowLocalLoopback);
  const connectSrc = allowLocalLoopback
    ? "connect-src 'self' https: wss: blob: data: http://127.0.0.1:* http://localhost:*"
    : "connect-src 'self' https: wss: blob: data:";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://www.gstatic.com https://apis.google.com https://www.youtube.com https://s.ytimg.com https://player.vimeo.com https://www.googletagmanager.com https://www.google-analytics.com https://ssl.google-analytics.com`,
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    connectSrc,
    "frame-src 'self' https:",
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

export function makeAuthCookieHeader(token, maxAgeSec = 2592000) {
  if (!token || maxAgeSec <= 0) {
    return "wl_auth=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
  }
  return `wl_auth=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

export async function bumpAuthRateLimit(env, rlKey, memMap, limit = 30) {
  const memCount = Number(memMap.get(rlKey) || 0);
  if (memCount >= limit) return { limited: true, count: memCount };

  let persistedCount = memCount;
  const kvKey = `rl_auth:${rlKey}`;
  if (env?.WATCHLIVO_KV && typeof env.WATCHLIVO_KV.get === "function") {
    try {
      const raw = await env.WATCHLIVO_KV.get(kvKey, "text").catch(() => null);
      if (raw !== null) {
        const n = Number(raw);
        if (Number.isFinite(n) && n > persistedCount) persistedCount = n;
      }
    } catch {}
  }
  if (persistedCount >= limit) {
    memMap.set(rlKey, persistedCount);
    return { limited: true, count: persistedCount };
  }
  const next = persistedCount + 1;
  memMap.set(rlKey, next);
  if (env?.WATCHLIVO_KV && typeof env.WATCHLIVO_KV.put === "function" && (next === 1 || next % 5 === 0 || next >= limit)) {
    const putP = env.WATCHLIVO_KV.put(kvKey, String(next), { expirationTtl: 120 }).catch(() => {});
    if (typeof env?.__activeWaitUntil === "function") env.__activeWaitUntil(putP);
    else await putP;
  }
  return { limited: false, count: next };
}
