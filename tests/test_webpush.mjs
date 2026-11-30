import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bytesToBase64Url,
  base64UrlToBytes,
  getOrCreateVapidKeys,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  saveUserPushSubscription,
  getUserPushSubscriptions,
  dispatchWebPushToUser,
  isValidPushEndpoint,
} from '../workers/ha-gateway/edge_webpush.js';
import { handleAutonomousEdge } from '../workers/ha-gateway/edge_autonomous.js';

function createMemKv() {
  const map = new Map();
  return {
    map,
    async get(k, mode) {
      if (!map.has(k)) return null;
      const v = map.get(k);
      if (mode === 'json' || mode?.type === 'json') {
        return typeof v === 'string' ? JSON.parse(v) : structuredClone(v);
      }
      return typeof v === 'string' ? v : JSON.stringify(v);
    },
    async put(k, v) {
      map.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    },
    async delete(k) {
      map.delete(k);
    },
  };
}

async function generateSubscriberFixture(endpoint = 'https://fcm.googleapis.com/fcm/send/sub_1') {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    privateKey: kp.privateKey,
    uaPublic: rawPub,
    authSecret: auth,
    subscription: {
      endpoint,
      keys: {
        p256dh: bytesToBase64Url(rawPub),
        auth: bytesToBase64Url(auth),
      },
    },
  };
}

async function decryptAes128GcmPayload(encryptedBytes, subscriberPrivateKey, uaPublic, authSecret) {
  const enc = new TextEncoder();
  assert.ok(encryptedBytes.length > 86 + 16, 'encrypted payload must exceed 86-byte header + 16-byte GCM tag');

  const salt = encryptedBytes.subarray(0, 16);
  const rs = new DataView(encryptedBytes.buffer, encryptedBytes.byteOffset + 16, 4).getUint32(0, false);
  const idlen = encryptedBytes[20];
  assert.equal(rs, 4096, 'record size must be 4096');
  assert.equal(idlen, 65, 'keyid length must be 65');

  const asPublic = encryptedBytes.subarray(21, 86);
  assert.equal(asPublic[0], 0x04, 'ephemeral server public key must be uncompressed P-256');
  const ciphertext = encryptedBytes.subarray(86);

  const asPubKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: asPubKey }, subscriberPrivateKey, 256)
  );

  const hkdf = async (ikm, s, info, len) => {
    const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, k, len * 8));
  };

  const prefix = enc.encode('WebPush: info\0');
  const keyInfo = new Uint8Array(prefix.length + uaPublic.length + asPublic.length);
  keyInfo.set(prefix, 0);
  keyInfo.set(uaPublic, prefix.length);
  keyInfo.set(asPublic, prefix.length + uaPublic.length);

  const ikm = await hkdf(ecdhSecret, authSecret, keyInfo, 32);
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
  const paddedPlain = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, ciphertext)
  );

  // Strip trailing zero padding and the 0x02 final-record delimiter per RFC 8188
  let end = paddedPlain.length - 1;
  while (end >= 0 && paddedPlain[end] === 0x00) end -= 1;
  assert.equal(paddedPlain[end], 0x02, 'final record delimiter must be 0x02');

  const jsonStr = new TextDecoder().decode(paddedPlain.subarray(0, end));
  return JSON.parse(jsonStr);
}

test('VAPID key generation persists in KV and exports 65-byte uncompressed P-256 key', async () => {
  const kv = createMemKv();
  const env = { WATCHLIVO_KV: kv };

  const first = await getOrCreateVapidKeys(env);
  const pubBytes = base64UrlToBytes(first.publicKey);
  assert.equal(pubBytes.length, 65, 'VAPID public key must be 65 bytes');
  assert.equal(pubBytes[0], 0x04, 'VAPID public key must start with 0x04 uncompressed point marker');
  assert.ok(kv.map.has('sys:vapid_keys_v1'), 'VAPID keys must be persisted under sys:vapid_keys_v1');

  // Fresh KV object seeded with same stored data verifies KV reload path
  const kv2 = createMemKv();
  kv2.map.set('sys:vapid_keys_v1', kv.map.get('sys:vapid_keys_v1'));
  const reloaded = await getOrCreateVapidKeys({ WATCHLIVO_KV: kv2 });
  assert.equal(reloaded.publicKey, first.publicKey, 'reloaded VAPID public key must match persisted KV key');
});

test('RFC 8292 VAPID ES256 JWT header signs and verifies with crypto.subtle.verify', async () => {
  const kv = createMemKv();
  const vapid = await getOrCreateVapidKeys({ WATCHLIVO_KV: kv });
  const endpoint = 'https://fcm.googleapis.com/fcm/send/example-token-123';
  const authHeader = await buildVapidAuthHeader(endpoint, 'mailto:push@watchlivo.online', vapid);

  assert.ok(authHeader.startsWith('vapid t='), 'Authorization header must use vapid scheme');
  const match = authHeader.match(/^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/);
  assert.ok(match, 'Authorization header must match vapid t=<jwt>, k=<publicKey>');
  const [, jwt, kParam] = match;
  assert.equal(kParam, vapid.publicKey);

  const [hdrB64, payB64, sigB64] = jwt.split('.');
  const hdr = JSON.parse(new TextDecoder().decode(base64UrlToBytes(hdrB64)));
  const pay = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payB64)));
  assert.deepEqual(hdr, { typ: 'JWT', alg: 'ES256' });
  assert.equal(pay.aud, 'https://fcm.googleapis.com');
  assert.equal(pay.sub, 'mailto:push@watchlivo.online');
  assert.ok(pay.exp > Math.floor(Date.now() / 1000) + 40000);

  const sigBytes = base64UrlToBytes(sigB64);
  assert.equal(sigBytes.length, 64, 'ES256 raw IEEE P1363 signature must be 64 bytes');

  const verifyKey = await crypto.subtle.importKey(
    'raw',
    base64UrlToBytes(kParam),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );
  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    verifyKey,
    sigBytes,
    new TextEncoder().encode(`${hdrB64}.${payB64}`)
  );
  assert.equal(valid, true, 'VAPID JWT ES256 signature must verify cleanly');
});

test('RFC 8291 aes128gcm encryption + full decryption round-trip preserves exact JSON payload', async () => {
  const fixture = await generateSubscriberFixture('https://updates.push.services.mozilla.com/wpush/v2/test1');
  const payload = {
    title: 'Watchlivo — Sinema Daveti 🎬',
    body: 'Çağrı seni "Gece Yarısı Gösterimi" odasına davet etti!',
    url: '/#/mesh/room_42',
    roomId: 'room_42',
    type: 'room_invite',
    tag: 'ntf_abc123',
  };

  const encrypted = await encryptWebPushPayload(fixture.subscription, payload);
  assert.ok(encrypted instanceof Uint8Array);

  const decrypted = await decryptAes128GcmPayload(
    encrypted,
    fixture.privateKey,
    fixture.uaPublic,
    fixture.authSecret
  );
  assert.deepEqual(decrypted, payload, 'decrypted payload must match original JSON exactly');
});

test('dispatchWebPushToUser sends in parallel and auto-prunes 410 Gone subscriptions', async () => {
  const kv = createMemKv();
  const env = { WATCHLIVO_KV: kv };
  const subAlive = await generateSubscriberFixture('https://fcm.googleapis.com/fcm/send/alive_1');
  const subGone = await generateSubscriberFixture('https://fcm.googleapis.com/fcm/send/expired_410');

  await saveUserPushSubscription(env, 'u_demo1', subAlive.subscription, 'Chrome/130');
  await saveUserPushSubscription(env, 'u_demo1', subGone.subscription, 'Firefox/131');

  const before = await getUserPushSubscriptions(env, 'u_demo1');
  assert.equal(before.length, 2);

  const seenCalls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    seenCalls.push({ url: u, headers: init?.headers || {}, body: init?.body });
    if (u.endsWith('/expired_410')) {
      return new Response('Gone', { status: 410 });
    }
    return new Response('', { status: 201 });
  };

  try {
    const res = await dispatchWebPushToUser(env, 'u_demo1', {
      title: 'Watchlivo',
      body: 'Test bildirimi',
      url: '/#/',
      type: 'system',
    });
    assert.equal(res.ok, true);
    assert.equal(res.total, 2);
    assert.equal(res.sent, 1);
    assert.equal(res.failed, 1);
    assert.equal(res.pruned, 1);
    assert.equal(seenCalls.length, 2);

    // Verify headers & decrypt the live call body
    const liveCall = seenCalls.find((c) => c.url.endsWith('/alive_1'));
    assert.equal(liveCall.headers['Content-Encoding'], 'aes128gcm');
    assert.equal(liveCall.headers['Content-Type'], 'application/octet-stream');
    assert.equal(liveCall.headers['TTL'], '86400');
    assert.equal(liveCall.headers['Urgency'], 'high');
    assert.ok(String(liveCall.headers['Authorization']).startsWith('vapid t='));

    const decoded = await decryptAes128GcmPayload(
      liveCall.body,
      subAlive.privateKey,
      subAlive.uaPublic,
      subAlive.authSecret
    );
    assert.equal(decoded.title, 'Watchlivo');
    assert.equal(decoded.body, 'Test bildirimi');

    // Verify 410 subscription was pruned from KV while alive subscription remains
    const after = await getUserPushSubscriptions(env, 'u_demo1');
    assert.equal(after.length, 1);
    assert.equal(after[0].endpoint, subAlive.subscription.endpoint);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Push endpoint SSRF guard blocks non-HTTPS and private IP endpoints', () => {
  assert.equal(isValidPushEndpoint('http://fcm.googleapis.com/fcm/send/abc'), false);
  assert.equal(isValidPushEndpoint('https://127.0.0.1/push'), false);
  assert.equal(isValidPushEndpoint('https://192.168.1.5/push'), false);
  assert.equal(isValidPushEndpoint('https://10.0.0.1/push'), false);
  assert.equal(isValidPushEndpoint('https://localhost/push'), false);
  assert.equal(isValidPushEndpoint('https://[::1]/push'), false);
  assert.equal(isValidPushEndpoint('https://fcm.googleapis.com/fcm/send/ok123'), true);
});

test('Worker /api/rave/push/* routes serve VAPID key, subscribe, test, and unsubscribe', async () => {
  const kv = createMemKv();
  const env = {
    WATCHLIVO_KV: kv,
    PROXY_SECRET: 'test_secret_key_for_webpush_routes_123456',
  };

  // 1. GET /api/rave/push/vapid-key
  const vkReq = new Request('https://watchlivo.online/api/rave/push/vapid-key', { method: 'GET' });
  const vkResp = await handleAutonomousEdge(vkReq, new URL(vkReq.url), '/api/rave/push/vapid-key', env);
  assert.equal(vkResp.status, 200);
  const vkData = await vkResp.json();
  assert.equal(vkData.ok, true);
  assert.equal(base64UrlToBytes(vkData.publicKey).length, 65);

  // 2. Seed an authenticated session in KV
  const token = 'test_session_tok_1234567890abcdef';
  await kv.put(`session:${token}`, JSON.stringify({ uid: 'u_push_tester', name: 'Push Tester', handle: 'pushtester' }));

  const fixture = await generateSubscriberFixture('https://fcm.googleapis.com/fcm/send/route_sub_1');

  // 3. POST /api/rave/push/subscribe
  const subReq = new Request('https://watchlivo.online/api/rave/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ subscription: fixture.subscription }),
  });
  const subResp = await handleAutonomousEdge(subReq, new URL(subReq.url), '/api/rave/push/subscribe', env);
  assert.equal(subResp.status, 200);
  const subData = await subResp.json();
  assert.equal(subData.ok, true);
  assert.equal(subData.count, 1);

  // 4. POST /api/rave/push/test
  const origFetch = globalThis.fetch;
  let capturedBody = null;
  globalThis.fetch = async (_u, init) => {
    capturedBody = init?.body;
    return new Response('', { status: 201 });
  };
  try {
    const testReq = new Request('https://watchlivo.online/api/rave/push/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    const testResp = await handleAutonomousEdge(testReq, new URL(testReq.url), '/api/rave/push/test', env);
    assert.equal(testResp.status, 200);
    const testData = await testResp.json();
    assert.deepEqual(testData, { ok: true, sent: 1, failed: 0, total: 1 });
    const dec = await decryptAes128GcmPayload(capturedBody, fixture.privateKey, fixture.uaPublic, fixture.authSecret);
    assert.equal(dec.title, 'Watchlivo');
    assert.equal(dec.body, 'Arka plan bildirimleri aktif!');
  } finally {
    globalThis.fetch = origFetch;
  }

  // 5. POST /api/rave/push/unsubscribe
  const unsubReq = new Request('https://watchlivo.online/api/rave/push/unsubscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ endpoint: fixture.subscription.endpoint }),
  });
  const unsubResp = await handleAutonomousEdge(unsubReq, new URL(unsubReq.url), '/api/rave/push/unsubscribe', env);
  assert.equal(unsubResp.status, 200);
  const unsubData = await unsubResp.json();
  assert.equal(unsubData.ok, true);
  assert.equal(unsubData.removed, 1);
  assert.equal(unsubData.remaining, 0);
});
