// Service worker: offline app shell, runtime cache for CDN libraries / OCR data,
// and the Android "Share to Expenses" target.
const VERSION = 'v1.0.0';
const SHELL_CACHE = 'shell-' + VERSION;
const RUNTIME_CACHE = 'runtime-v1';
const INBOX_CACHE = 'share-inbox';

const SHELL = [
  './',
  './index.html',
  './app.js',
  './manifest.webmanifest',
  './form_header.jpg',
  './form_footer.jpg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(k => k.startsWith('shell-') && k !== SHELL_CACHE)
      .map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);

  // Android share sheet -> stash the shared files, then open the app.
  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(handleShare(req));
    return;
  }
  if (req.method !== 'GET') return;

  // Never cache calls to the Anthropic API.
  if (url.hostname === 'api.anthropic.com') return;

  // App pages: network first so updates arrive, fall back to cache offline.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(SHELL_CACHE);
        cache.put('./index.html', fresh.clone());
        return fresh;
      } catch (e) {
        return (await caches.match('./index.html')) || (await caches.match('./'));
      }
    })());
    return;
  }

  // Everything else (own files, CDN libs, OCR language data): cache first.
  event.respondWith((async () => {
    const hit = await caches.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res && (res.ok || res.type === 'opaque')) {
      const cache = await caches.open(RUNTIME_CACHE);
      cache.put(req, res.clone());
    }
    return res;
  })());
});

async function handleShare(req) {
  try {
    const form = await req.formData();
    const files = form.getAll('receipt').filter(f => f && typeof f === 'object' && f.size);
    const cache = await caches.open(INBOX_CACHE);
    let i = 0;
    for (const f of files) {
      const key = './__inbox/' + Date.now() + '-' + (i++);
      await cache.put(key, new Response(f, {
        headers: {
          'Content-Type': f.type || 'application/octet-stream',
          'X-File-Name': encodeURIComponent(f.name || 'shared-receipt')
        }
      }));
    }
  } catch (e) { /* fall through and open the app anyway */ }
  return Response.redirect('./?shared=1', 303);
}
