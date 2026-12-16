// Watchlivo Service Worker v20261216_v407
// Watchlivo Rave-Parity Service Worker (Versioned Static Cache + Network-Only HTML/API + Offline Fallback + Push)
const STATIC_CACHE = 'watchlivo-static-20261216_v407';
const OFFLINE_HTML = `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Çevrimdışı: Watchlivo</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; background:#070912; color:#f4f4f6; font-family:system-ui,-apple-system,sans-serif; padding:24px; text-align:center; }
    .card { max-width:420px; padding:28px; border-radius:12px; background:#121521; border:1px solid #2b3042; }
    h1 { margin:0 0 10px; font-size:1.25rem; }
    p { margin:0 0 18px; font-size:.92rem; color:#9ba3b8; line-height:1.55; }
    button, .btn { border:none; border-radius:8px; padding:12px 22px; background:#df3333; color:#fafafa; font-weight:700; font-size:.95rem; cursor:pointer; }
  </style>
</head>
<body>
  <main class="card">
    <h1>İnternet Bağlantısı Yok</h1>
    <p>Watchlivo canlı senkronizasyon odalarına bağlanmak için internet bağlantınızı kontrol edip tekrar deneyin.</p>
    <a href="/" onclick="location.reload();return false" class="btn" style="display:inline-block;text-decoration:none;border-radius:8px;padding:12px 22px;background:#df3333;color:#fafafa;font-weight:700;font-size:.95rem;">Yeniden Dene</a>
  </main>
</body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('message', (event) => {
  if (event?.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      .catch(() => {})
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => new Response(OFFLINE_HTML, {
        status: 503,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      }))
    );
    return;
  }
  try {
    const u = new URL(req.url);
    if (u.origin === self.location.origin && u.pathname.startsWith('/static/')) {
      if (/\.(?:mp4|webm)$/i.test(u.pathname)) return;
      if (u.searchParams.has('v')) {
        event.respondWith(
          caches.open(STATIC_CACHE).then(async (cache) => {
            const hit = await cache.match(req);
            if (hit) return hit;
            try {
              const resp = await fetch(req);
              if (resp && resp.ok && resp.status === 200) {
                cache.put(req, resp.clone()).catch(() => {});
              }
              return resp;
            } catch (_) {
              return new Response('Offline', { status: 503 });
            }
          })
        );
      } else if (/\.(?:png|svg|webp|jpg|jpeg|woff2)$/i.test(u.pathname)) {
        event.respondWith(
          caches.open(STATIC_CACHE).then(async (cache) => {
            const hit = await cache.match(req);
            const netPromise = fetch(req).then((resp) => {
              if (resp && resp.ok && resp.status === 200) {
                return cache.put(req, resp.clone()).catch(() => {}).then(() => resp);
              }
              return resp;
            }).catch(() => null);
            if (hit) {
              event.waitUntil(netPromise);
              return hit;
            }
            const netResp = await netPromise;
            return netResp || new Response('Offline', { status: 503 });
          })
        );
      }
    }
  } catch (_) {}
});

function buildNotificationOptions(payload = {}) {
  const title = String(payload.title || 'Watchlivo — Birlikte İzle');
  const body = String(payload.body || 'Arkadaşın seni sinema odasına davet ediyor!');
  let fallbackRoomUrl = '/#/';
  if (payload.roomId) {
    const rawR = String(payload.roomId);
    const qIdx = rawR.indexOf('?');
    fallbackRoomUrl = qIdx >= 0
      ? `/#/mesh/${encodeURIComponent(rawR.slice(0, qIdx))}${rawR.slice(qIdx)}`
      : `/#/mesh/${encodeURIComponent(rawR)}`;
  }
  const roomUrl = String(payload.url || fallbackRoomUrl);
  return {
    title,
    options: {
      body,
      icon: payload.icon || '/static/watchlivo-icon-192.png',
      badge: payload.badge || '/static/watchlivo-icon-192.png',
      tag: payload.tag || `watchlivo-${payload.id || Date.now()}`,
      renotify: true,
      vibrate: [180, 80, 180],
      data: {
        url: roomUrl,
        roomId: payload.roomId || '',
        fromName: payload.fromName || '',
      },
      actions: [
        { action: 'join', title: '🎬 Odaya Katıl' },
        { action: 'dismiss', title: 'Kapat' },
      ],
    },
  };
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const { title, options } = buildNotificationOptions(data);
  event.waitUntil(self.registration.showNotification(title, options).catch(() => {}));
});

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'WATCHLIVO_SHOW_NOTIFICATION') {
    const { title, options } = buildNotificationOptions(msg.payload || {});
    event.waitUntil(self.registration.showNotification(title, options).catch(() => {}));
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;
  let targetUrl = '/#/';
  try {
    const parsed = new URL(String(event.notification.data?.url || '/#/'), self.location.origin);
    if (parsed.origin === self.location.origin) targetUrl = parsed.pathname + parsed.search + parsed.hash;
  } catch (_) {}
  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        if ('focus' in client) {
          try { await client.focus(); } catch (_) {}
          client.postMessage({ type: 'VORTEX_NAVIGATE', url: targetUrl });
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })().catch(() => {})
  );
});
