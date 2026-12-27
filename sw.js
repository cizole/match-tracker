// Keeps a copy of the page on the device so it opens with no signal.
// Scores never go through here; the page looks after those itself.
const CACHE = 'match-tracker-2';
const SHELL = ['./', './icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('match-tracker-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const mine = url.origin === self.location.origin && url.pathname.startsWith(new URL(self.registration.scope).pathname) && !url.pathname.endsWith('/api');
  const font = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (e.request.method !== 'GET' || !(mine || font)) return;
  e.respondWith(caches.open(CACHE).then(cache => e.request.mode === 'navigate' ? page(cache, e.request) : asset(e, cache)));
});

// The page itself: newest version if the signal is good, saved copy after 2.5 seconds or with no signal.
async function page(cache, request) {
  const saved = await cache.match('./');
  const fresh = fetch(request, { cache: 'no-cache' }).then(r => { if (r.ok) cache.put('./', r.clone()); return r; });
  if (!saved) return fresh;
  return Promise.race([
    fresh.then(r => r.ok ? r : saved.clone(), () => saved.clone()),
    new Promise(done => setTimeout(() => done(saved.clone()), 2500)),
  ]);
}

// Font and icon: saved copy first, refreshed in the background.
async function asset(e, cache) {
  const saved = await cache.match(e.request);
  const fresh = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
  if (!saved) return fresh;
  e.waitUntil(fresh.catch(() => {}));
  return saved;
}
