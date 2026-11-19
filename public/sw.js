// Offline support for Park Mystic.
// - Page and parking data: network first, so a weekly refresh shows up as soon
//   as you're online; the last copy is used when you're not.
// - Built assets (hashed file names): cache first; they never change in place.
// - Map tiles, fonts and sprites: cache first with a size cap, so streets you've
//   looked at still draw underground or in a dead zone.

const APP = 'pm-app-v1';
const TILES = 'pm-tiles-v1';
const TILE_LIMIT = 1500;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (![APP, TILES].includes(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (url.pathname.includes('/assets/')) event.respondWith(cacheFirst(req, APP));
    else event.respondWith(networkFirst(req, APP));
    return;
  }
  if (url.hostname === 'tiles.openfreemap.org') {
    event.respondWith(cacheFirst(req, TILES, TILE_LIMIT));
  }
  // Everything else (address search, LA's live data check) goes straight to the network.
});

async function networkFirst(req, name) {
  const cache = await caches.open(name);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw new Error('offline and not cached');
  }
}

async function cacheFirst(req, name, limit) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') {
    await cache.put(req, res.clone());
    if (limit) trim(cache, limit);
  }
  return res;
}

async function trim(cache, limit) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - limit; i++) await cache.delete(keys[i]);
}
