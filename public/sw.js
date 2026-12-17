// Offline-first service worker for gymlog.
//
// The app is a set of static shells: every page is the same HTML for every
// user, and the data lives in OPFS. So the whole build is precached and then
// served cache-first — pages included. Opening the app or moving between
// screens never waits on the network, which matters in a gym with one bar of
// signal (a network-first page load there hangs until the request times out).
//
// `BUILD_ID` and `PRECACHE` are filled in at build time by the `sw-precache`
// integration in astro.config.mjs. A new deploy changes this file, the browser
// installs it in the background, and the next navigation gets the new build.
// In `astro dev` both stay as below and the worker caches nothing at all.
//
// Google APIs (Drive, OAuth, userinfo) are never touched: always network.

const BUILD_ID = '__BUILD_ID__';
const PRECACHE = /*__PRECACHE__*/ [];

const IS_DEV = BUILD_ID.startsWith('__');
const CACHE = `gymlog-${BUILD_ID}`;

/** A response that followed a redirect can't answer a navigation request;
 *  rebuild it as a plain one. */
async function clean(res) {
  if (!res.redirected) return res;
  return new Response(await res.blob(), {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

self.addEventListener('install', (event) => {
  if (IS_DEV) { self.skipWaiting(); return; }
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      // One missing file must not fail the install: it's fetched on demand.
      Promise.allSettled(PRECACHE.map(async (url) => {
        // Hashed files are identical across builds: reuse the copy the
        // previous version already downloaded instead of fetching it again,
        // so an update only costs the files that actually changed.
        if (url.startsWith('/_astro/')) {
          const kept = await caches.match(url);
          if (kept) { await cache.put(url, kept); return; }
        }
        const res = await fetch(url, { cache: 'reload' });
        if (res.ok) await cache.put(url, await clean(res));
      })),
    ).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

/** Files whose content never changes under the same URL for one build. */
function isStaticAsset(url) {
  return (
    url.pathname.startsWith('/_astro/') ||
    /\.(wasm|woff2?|ttf|svg|png|webmanifest)$/.test(url.pathname)
  );
}

/** Cache key of a page: no query, no trailing slash ("/day?d=…" → "/day"). */
function pageKey(url) {
  return url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '/';
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || IS_DEV) return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Google APIs, GIS script

  if (isStaticAsset(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(url.pathname);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(url.pathname, res.clone());
      return res;
    })());
    return;
  }

  // Pages: the precached shell, whatever the query string. Network only for
  // a route this build doesn't know (then fall back to the home shell).
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(pageKey(url));
    if (hit) return hit;
    try {
      return await fetch(req);
    } catch {
      return (await cache.match('/')) ?? Response.error();
    }
  })());
});
