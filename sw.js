const CACHE_NAME = 'lich-lam-viec-pwa-v15';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './tailwind.css',
  './instant.js',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(APP_SHELL.map((u) => cache.add(u))))
      .catch((err) => console.warn('[SW] Precache warning:', err))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  let reqUrl;
  try {
    reqUrl = new URL(event.request.url);
  } catch (_) {
    return;
  }

  // Luôn lấy dữ liệu trực tiếp từ Google Sheets & Apps Script (Network-Only, không cache)
  if (reqUrl.hostname.endsWith('google.com') || reqUrl.hostname.endsWith('googleusercontent.com')) {
    if (reqUrl.href.includes('docs.google.com/spreadsheets') || reqUrl.hostname === 'script.google.com') {
      event.respondWith(fetch(event.request, { cache: 'no-store' }));
      return;
    }
  }

  // Chỉ cache tài nguyên same-origin (chống Cache Poisoning cross-origin)
  if (reqUrl.origin !== self.location.origin) {
    return;
  }

  const isNav = event.request.mode === 'navigate'
    || reqUrl.pathname.endsWith('/')
    || reqUrl.pathname.endsWith('/index.html')
    || reqUrl.pathname.endsWith('/manifest.json');

  // Network-First cho HTML/manifest để cập nhật nhanh khi đẩy bản mới
  if (isNav) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(event.request).then((c) => c || caches.match('./index.html')))
    );
    return;
  }

  // Stale-While-Revalidate cho tài nguyên tĩnh same-origin (icon, ảnh...)
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const net = fetch(event.request).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || net;
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./index.html?source=pwa');
    })
  );
});

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'check-schedule-updates') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        if (clients.length > 0) {
          clients.forEach((c) => c.postMessage({ type: 'SYNC_NOW' }));
        }
      })
    );
  }
});
