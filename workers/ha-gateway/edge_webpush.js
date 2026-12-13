// Watchlivo Pure Web Crypto Web Push Engine
// RFC 8292 (VAPID ES256) + RFC 8291 / RFC 8188 (aes128gcm)
// Zero external dependencies — runs identically on Cloudflare Workers and Node 20+.

const VAPID_KV_KEY = "sys:vapid_keys_v1";
const PUSH_KV_PREFIX = "soc:push:";
const MAX_SUBS_PER_USER = 5;
const DEFAULT_VAPID_SUBJECT = "mailto:push@watchlivo.online";
const DEFAULT_RECORD_SIZE = 4096;

const _textEncoder = new TextEncoder();
const _kvVapidCache = new WeakMap();
let _envVapidCache = null;
let _memVapidFallback = null;

export function bytesToBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(str) {
  const clean = String(str || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!clean) return new Uint8Array(0);
  const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function concatBytes(...parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function uint32BE(n) {
  const out = new Uint8Array(4);
  const view = new DataView(out.buffer);
  view.setUint32(0, n >>> 0, false);
  return out;
}

function derToP1363(sig) {
  if (sig.length === 64) return sig;
  // Minimal ASN.1 SEQUENCE { INTEGER r, INTEGER s } -> 64-byte raw r||s fallback
  if (sig.length < 8 || sig[0] !== 0x30) {
    throw new Error("Unexpected ECDSA signature format");
  }
  let idx = 2;
  if (sig[1] & 0x80) idx += sig[1] & 0x7f;
  if (sig[idx] !== 0x02) throw new Error("Invalid DER r marker");
  const rLen = sig[idx + 1];
  const rBytes = sig.subarray(idx + 2, idx + 2 + rLen);
  idx += 2 + rLen;
  if (sig[idx] !== 0x02) throw new Error("Invalid DER s marker");
  const sLen = sig[idx + 1];
  const sBytes = sig.subarray(idx + 2, idx + 2 + sLen);

  const out = new Uint8Array(64);
  const rTrim = rBytes.length > 32 ? rBytes.subarray(rBytes.length - 32) : rBytes;
  const sTrim = sBytes.length > 32 ? sBytes.subarray(sBytes.length - 32) : sBytes;
  out.set(rTrim, 32 - rTrim.length);
  out.set(sTrim, 64 - sTrim.length);
  return out;
}

async function hkdfSha256(ikm, salt, info, lengthBytes) {
  const baseKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt,
      info,
    },
    baseKey,
    lengthBytes * 8
  );
  return new Uint8Array(bits);
}

function isPrivateOrBlockedHost(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::" ||
    host === "::1"
  ) {
    return true;
  }
  // IPv4 literal check
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    const c = Number(ipv4[3]);
    const d = Number(ipv4[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  // IPv6 literal check (ULA fc00::/7, link-local fe80::/10, mapped IPv4 ::ffff:)
  if (host.includes(":")) {
    if (
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe8") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb") ||
      host.startsWith("::ffff:")
    ) {
      return true;
    }
  }
  return false;
}

const ALLOWED_PUSH_EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "android.googleapis.com",
]);

const ALLOWED_PUSH_HOST_SUFFIXES = [
  ".push.services.mozilla.com",
  ".push.apple.com",
  ".notify.windows.com",
  ".push.opera.com",
  ".push.samsungosp.com",
  ".push.brave.com",
];

function isAllowedPushHost(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  if (ALLOWED_PUSH_EXACT_HOSTS.has(host)) return true;
  return ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

export function isValidPushEndpoint(endpoint) {
  const raw = String(endpoint || "").trim();
  if (!raw || raw.length > 2048) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    if (isPrivateOrBlockedHost(u.hostname)) return false;
    if (!isAllowedPushHost(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function validatePushSubscription(sub) {
  if (!sub || typeof sub !== "object") {
    return { ok: false, error: "Geçersiz abonelik nesnesi." };
  }
  const endpoint = String(sub.endpoint || "").trim();
  if (!isValidPushEndpoint(endpoint)) {
    return { ok: false, error: "Geçersiz veya güvensiz push endpoint adresi." };
  }
  const p256dhStr = String(sub.keys?.p256dh || "").trim();
  const authStr = String(sub.keys?.auth || "").trim();
  if (!p256dhStr || !authStr) {
    return { ok: false, error: "Push şifreleme anahtarları (p256dh / auth) eksik." };
  }
  let p256dhBytes;
  let authBytes;
  try {
    p256dhBytes = base64UrlToBytes(p256dhStr);
    authBytes = base64UrlToBytes(authStr);
  } catch {
    return { ok: false, error: "Push anahtarları geçersiz base64url formatında." };
  }
  if (p256dhBytes.length !== 65 || p256dhBytes[0] !== 0x04) {
    return { ok: false, error: "Geçersiz p256dh anahtarı (65 bayt sıkıştırılmamış P-256 bekleniyor)." };
  }
  if (authBytes.length !== 16) {
    return { ok: false, error: "Geçersiz auth anahtarı (16 bayt bekleniyor)." };
  }
  return {
    ok: true,
    subscription: {
      endpoint,
      keys: {
        p256dh: bytesToBase64Url(p256dhBytes),
        auth: bytesToBase64Url(authBytes),
      },
    },
  };
}

export async function getOrCreateVapidKeys(env = {}) {
  const envPub = String(env?.VAPID_PUBLIC_KEY || "").trim();
  const envPrivRaw = env?.VAPID_PRIVATE_JWK;
  if (envPub && envPrivRaw) {
    const cacheKey = `${envPub}::${typeof envPrivRaw === "string" ? envPrivRaw : JSON.stringify(envPrivRaw)}`;
    if (_envVapidCache && _envVapidCache.cacheKey === cacheKey) {
      return _envVapidCache.value;
    }
    const privateJwk = typeof envPrivRaw === "string" ? JSON.parse(envPrivRaw) : envPrivRaw;
    const pubBytes = base64UrlToBytes(envPub);
    if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
      throw new Error("VAPID_PUBLIC_KEY must be 65-byte uncompressed P-256 base64url");
    }
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      privateJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
    const value = { publicKey: bytesToBase64Url(pubBytes), privateKey, privateJwk };
    _envVapidCache = { cacheKey, value };
    return value;
  }

  const kv = env?.WATCHLIVO_KV || null;
  if (kv && _kvVapidCache.has(kv)) {
    return _kvVapidCache.get(kv);
  }
  if (!kv && _memVapidFallback) {
    return _memVapidFallback;
  }

  if (kv && typeof kv.get === "function") {
    try {
      const stored = await kv.get(VAPID_KV_KEY, "json");
      if (stored?.publicKey && stored?.privateJwk) {
        const pubBytes = base64UrlToBytes(stored.publicKey);
        if (pubBytes.length === 65 && pubBytes[0] === 0x04) {
          const privateKey = await crypto.subtle.importKey(
            "jwk",
            stored.privateJwk,
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["sign"]
          );
          const value = {
            publicKey: bytesToBase64Url(pubBytes),
            privateKey,
            privateJwk: stored.privateJwk,
          };
          _kvVapidCache.set(kv, value);
          return value;
        }
      }
    } catch {
      // Fall through and generate fresh keys
    }
  }

  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  const publicKey = bytesToBase64Url(rawPub);
  const privateJwk = await crypto.subtle.exportKey("jwk", keyPair.privateKey);

  if (kv && typeof kv.put === "function") {
    await kv
      .put(
        VAPID_KV_KEY,
        JSON.stringify({
          publicKey,
          privateJwk,
          createdAt: Math.floor(Date.now() / 1000),
        })
      )
      .catch(() => {});
  }

  const value = { publicKey, privateKey: keyPair.privateKey, privateJwk };
  if (kv) _kvVapidCache.set(kv, value);
  else _memVapidFallback = value;
  return value;
}

export async function buildVapidAuthHeader(endpoint, subject, vapid) {
  const aud = new URL(endpoint).origin;
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = bytesToBase64Url(_textEncoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payloadB64 = bytesToBase64Url(
    _textEncoder.encode(
      JSON.stringify({
        aud,
        exp: nowSec + 43200,
        sub: subject || DEFAULT_VAPID_SUBJECT,
      })
    )
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const rawSig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      vapid.privateKey,
      _textEncoder.encode(signingInput)
    )
  );
  const p1363Sig = derToP1363(rawSig);
  const jwt = `${signingInput}.${bytesToBase64Url(p1363Sig)}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

export async function encryptWebPushPayload(subscription, payloadObj) {
  const check = validatePushSubscription(subscription);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const uaPublic = base64UrlToBytes(check.subscription.keys.p256dh);
  const authSecret = base64UrlToBytes(check.subscription.keys.auth);

  // Ephemeral application server ECDH P-256 keypair
  const asKeyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", asKeyPair.publicKey));

  const uaPubKey = await crypto.subtle.importKey(
    "raw",
    uaPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaPubKey }, asKeyPair.privateKey, 256)
  );

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, IKM=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, L=32)
  const keyInfo = concatBytes(_textEncoder.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdfSha256(ecdhSecret, authSecret, keyInfo, 32);

  // RFC 8188 Section 2.2 & 2.3: CEK (16 bytes) and Nonce (12 bytes)
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfSha256(ikm, salt, _textEncoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfSha256(ikm, salt, _textEncoder.encode("Content-Encoding: nonce\0"), 12);

  const plaintextStr = typeof payloadObj === "string" ? payloadObj : JSON.stringify(payloadObj ?? {});
  const plaintext = concatBytes(_textEncoder.encode(plaintextStr), new Uint8Array([0x02]));

  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, plaintext)
  );

  // 86-byte aes128gcm header: salt(16) || rs(4, 4096 BE) || idlen(1, 65) || asPublic(65)
  const header = concatBytes(salt, uint32BE(DEFAULT_RECORD_SIZE), new Uint8Array([65]), asPublic);
  return concatBytes(header, ciphertext);
}

export async function sendWebPush(env, subscription, payloadObj) {
  const check = validatePushSubscription(subscription);
  if (!check.ok) {
    return { ok: false, status: 400, gone: false, error: check.error };
  }
  try {
    const vapid = await getOrCreateVapidKeys(env);
    const subject = String(env?.VAPID_SUBJECT || DEFAULT_VAPID_SUBJECT).trim() || DEFAULT_VAPID_SUBJECT;
    const authHeader = await buildVapidAuthHeader(check.subscription.endpoint, subject, vapid);
    const encryptedBody = await encryptWebPushPayload(check.subscription, payloadObj);

    const resp = await fetch(check.subscription.endpoint, {
      method: "POST",
      headers: {
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": "86400",
        "Urgency": "high",
        "Authorization": authHeader,
      },
      body: encryptedBody,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const status = Number(resp?.status || 0);
    const ok = Boolean(resp?.ok);
    await resp?.body?.cancel?.().catch(() => {});
    return {
      ok,
      status,
      gone: status === 404 || status === 410,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      gone: false,
      error: String(err?.message || err || "push_send_failed"),
    };
  }
}

function normalizeUid(uid) {
  return String(uid || "").trim().toLowerCase().slice(0, 64);
}

function parseStoredSubs(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw)
    ? raw
    : (Array.isArray(raw.subscriptions)
        ? raw.subscriptions
        : (raw.subscription && typeof raw.subscription === "object" ? [raw.subscription] : []));
  const dedup = new Map();
  for (const item of list) {
    const check = validatePushSubscription(item);
    if (!check.ok) continue;
    dedup.set(check.subscription.endpoint, {
      ...check.subscription,
      ua: String(item.ua || "").slice(0, 180),
      updatedAt: Number(item.updatedAt || 0) || Math.floor(Date.now() / 1000),
    });
  }
  return Array.from(dedup.values()).slice(-MAX_SUBS_PER_USER);
}

export async function getUserPushSubscriptions(env, uid) {
  const tUid = normalizeUid(uid);
  if (!tUid || !env?.WATCHLIVO_KV) return [];
  const raw = await env.WATCHLIVO_KV.get(`${PUSH_KV_PREFIX}${tUid}`, "json").catch(() => null);
  return parseStoredSubs(raw);
}

export async function saveUserPushSubscription(env, uid, sub, ua = "") {
  const tUid = normalizeUid(uid);
  if (!tUid) return { ok: false, error: "Geçersiz kullanıcı." };
  const check = validatePushSubscription(sub);
  if (!check.ok) return { ok: false, error: check.error };
  if (!env?.WATCHLIVO_KV) return { ok: false, error: "storage_unavailable" };

  const cur = await getUserPushSubscriptions(env, tUid);
  const filtered = cur.filter((x) => x.endpoint !== check.subscription.endpoint);
  const nowS = Math.floor(Date.now() / 1000);
  filtered.push({
    ...check.subscription,
    ua: String(ua || "").slice(0, 180),
    updatedAt: nowS,
  });
  const next = filtered.slice(-MAX_SUBS_PER_USER);
  await env.WATCHLIVO_KV.put(
    `${PUSH_KV_PREFIX}${tUid}`,
    JSON.stringify({ uid: tUid, subscriptions: next, updatedAt: nowS }),
    { expirationTtl: 2592000 }
  );
  return { ok: true, count: next.length, endpoint: check.subscription.endpoint };
}

export async function removeUserPushSubscription(env, uid, endpoint = "") {
  const tUid = normalizeUid(uid);
  if (!tUid || !env?.WATCHLIVO_KV) return { ok: true, removed: 0, remaining: 0 };
  const targetEndpoint = String(endpoint || "").trim();
  const cur = await getUserPushSubscriptions(env, tUid);
  const next = targetEndpoint ? cur.filter((x) => x.endpoint !== targetEndpoint) : [];
  const removed = cur.length - next.length;
  const key = `${PUSH_KV_PREFIX}${tUid}`;
  if (next.length === 0) {
    if (typeof env.WATCHLIVO_KV.delete === "function") {
      await env.WATCHLIVO_KV.delete(key).catch(() => {});
    } else {
      await env.WATCHLIVO_KV.put(key, JSON.stringify({ uid: tUid, subscriptions: [], updatedAt: Math.floor(Date.now() / 1000) }), { expirationTtl: 60 }).catch(() => {});
    }
  } else if (removed > 0) {
    await env.WATCHLIVO_KV.put(
      key,
      JSON.stringify({ uid: tUid, subscriptions: next, updatedAt: Math.floor(Date.now() / 1000) }),
      { expirationTtl: 2592000 }
    ).catch(() => {});
  }
  return { ok: true, removed, remaining: next.length };
}

export async function dispatchWebPushToUser(env, uid, payloadObj) {
  const tUid = normalizeUid(uid);
  if (!tUid || !env?.WATCHLIVO_KV) {
    return { ok: true, sent: 0, failed: 0, pruned: 0, total: 0 };
  }
  const subs = await getUserPushSubscriptions(env, tUid);
  if (!subs.length) {
    return { ok: true, sent: 0, failed: 0, pruned: 0, total: 0 };
  }

  const results = await Promise.all(
    subs.map(async (sub) => {
      const res = await sendWebPush(env, sub, payloadObj);
      return { endpoint: sub.endpoint, ...res };
    })
  );

  let sent = 0;
  let failed = 0;
  const goneSet = new Set();
  for (const r of results) {
    if (r.ok) sent += 1;
    else {
      failed += 1;
      if (r.gone) goneSet.add(r.endpoint);
    }
  }

  if (goneSet.size > 0) {
    const remaining = subs.filter((s) => !goneSet.has(s.endpoint));
    const key = `${PUSH_KV_PREFIX}${tUid}`;
    if (remaining.length === 0) {
      if (typeof env.WATCHLIVO_KV.delete === "function") {
        await env.WATCHLIVO_KV.delete(key).catch(() => {});
      } else {
        await env.WATCHLIVO_KV.put(key, JSON.stringify({ uid: tUid, subscriptions: [], updatedAt: Math.floor(Date.now() / 1000) }), { expirationTtl: 60 }).catch(() => {});
      }
    } else {
      await env.WATCHLIVO_KV.put(
        key,
        JSON.stringify({ uid: tUid, subscriptions: remaining, updatedAt: Math.floor(Date.now() / 1000) }),
        { expirationTtl: 2592000 }
      ).catch(() => {});
    }
  }

  return { ok: true, sent, failed, pruned: goneSet.size, total: subs.length };
}
