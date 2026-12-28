/* NARAPEO FLOOD CARE — service worker: ออฟไลน์ + Web Push + ส่ง SOS ที่ค้าง */
importScripts('/queue.js');

const VERSION = 'fc-v70';
const SHELL = `shell-${VERSION}`;
const DATA = 'data-v1';
const TILES = 'tiles-v1';
const MAX_TILES = 400;

const PRECACHE = [
  '/', '/index.html', '/manual.html', '/privacy.html', '/survey.html', '/survey.js', '/app.css', '/app.js', '/queue.js', '/manifest.webmanifest',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png', '/icons/apple-touch-icon.png', '/icons/badge-96.png', '/icons/logo.png', '/login-helper.js', '/icons/flood-severe.svg', '/icons/flood-risk.svg', '/icons/flood-normal.svg', '/icons/water-high.svg', '/icons/water-watch.svg', '/icons/water-normal.svg', '/icons/water-overflow.svg', '/icons/favicon-48.png',
  '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css',
  '/vendor/leaflet/images/marker-icon.png', '/vendor/leaflet/images/marker-shadow.png', '/vendor/leaflet/images/layers.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('shell-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function timeout(ms) {
  return new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
}

/** เครือข่ายก่อน (รอไม่เกิน ms) ถ้าไม่ได้ใช้ของในแคช */
async function networkFirst(req, cacheName, ms = 6000) {
  const cache = await caches.open(cacheName);
  try {
    const res = await Promise.race([fetch(req), timeout(ms)]);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(req, { ignoreSearch: cacheName === DATA && new URL(req.url).pathname.startsWith('/api/radar') });
    if (hit) return hit;
    throw e;
  }
}

async function tileCache(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req);
  const net = fetch(req).then(async (res) => {
    if (res.ok || res.type === 'opaque') {
      await cache.put(req, res.clone());
      const keys = await cache.keys();
      if (keys.length > MAX_TILES) await Promise.all(keys.slice(0, keys.length - MAX_TILES).map((k) => cache.delete(k)));
    }
    return res;
  }).catch(() => hit || Response.error());
  return hit || net;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/auth') || url.pathname.startsWith('/api/admin')) return;
    if (['/api/snapshot', '/api/flood-summary', '/api/shelters', '/api/config', '/api/districts', '/api/hotlines', '/api/alerts'].includes(url.pathname) || url.pathname.startsWith('/api/radar')) {
      e.respondWith(networkFirst(req, DATA));
      return;
    }
    if (req.mode === 'navigate') {
      e.respondWith(
        networkFirst(req, SHELL, 4000).catch(async () => (await caches.match('/index.html')) || Response.error())
      );
      return;
    }
    if (PRECACHE.includes(url.pathname)) {
      // ใช้ของในแคชทันที แล้วอัปเดตเบื้องหลัง
      e.respondWith(
        caches.match(req).then((hit) => {
          const net = fetch(req).then((res) => { if (res.ok) caches.open(SHELL).then((c) => c.put(req, res.clone())); return res; }).catch(() => hit);
          return hit || net;
        })
      );
    }
    return;
  }
  if (url.hostname === 'api-v3.thaiwater.net') {
    e.respondWith(networkFirst(req, DATA, 10000));
    return;
  }
  if (url.hostname === 'tile.openstreetmap.org') {
    e.respondWith(tileCache(req));
  }
});

/* ---------- ส่ง SOS ที่ค้าง ---------- */
async function flushQueue() {
  const n = await self.FCQueue.flush();
  if (n) {
    const clients = await self.clients.matchAll({ includeUncontrolled: true });
    clients.forEach((c) => c.postMessage({ type: 'sos-sent', count: n }));
    await self.registration.showNotification('ส่งคำขอ SOS แล้ว', {
      body: `ส่งคำขอที่ค้างไว้ ${n} รายการถึงเจ้าหน้าที่แล้ว`,
      icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', tag: 'sos-sent',
    });
  }
}
self.addEventListener('sync', (e) => {
  if (e.tag === 'sos-sync') e.waitUntil(flushQueue());
});

/* ---------- Web Push ---------- */
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'NARAPEO FLOOD CARE', body: e.data?.text() }; }
  const severe = d.level === 'severe';
  e.waitUntil(
    self.registration.showNotification(d.title || 'NARAPEO FLOOD CARE', {
      body: d.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag: d.tag || undefined,
      renotify: !!d.tag,
      requireInteraction: severe,
      vibrate: severe ? [300, 120, 300, 120, 600] : [200, 100, 200],
      data: { url: d.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.split('#')[0] === target.split('#')[0] && 'focus' in c) { c.navigate(target); return c.focus(); }
      }
      return self.clients.openWindow(target);
    })
  );
});
