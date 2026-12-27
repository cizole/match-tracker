// Keeps a copy of the page on the device so it opens with no signal.
// Scores never go through here; the page looks after those itself.
const CACHE = 'match-tracker-3';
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
  const home = new URL(self.registration.scope), here = url.origin === home.origin;
  const page = here && url.pathname === home.pathname && e.request.mode === 'navigate';
  const icon = here && url.pathname === home.pathname + 'icon.png' && e.request.mode !== 'navigate';
  const font = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  // Nothing else in the folder may ever be saved in place of the page.
  if (e.request.method !== 'GET' || !(page || icon || font)) return;
  e.respondWith(caches.open(CACHE).then(cache => page ? openPage(cache, e.request) : asset(e, cache)));
});

// The page itself: newest version if the signal is good, saved copy after 2.5 seconds or with no signal.
async function openPage(cache, request) {
  const saved = await cache.match('./');
  const fresh = fetch(request, { cache: 'no-cache' }).then(r => { if (r.ok && !r.redirected) cache.put('./', r.clone()); return r; });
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
