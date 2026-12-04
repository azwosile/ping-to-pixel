/**
 * Ping2Pixel · ZBP-204 Real HTTP 204 No Content Service Worker
 * Intercepts ONLY same-origin /zbp204 probe requests so Chrome DevTools (F12 -> Network)
 * shows genuine HTTP 204 No Content (0 B body) timing waterfalls without external latency.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' && req.method !== 'HEAD') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (!url.pathname.endsWith('/zbp204')) return;

  const rawDelay = Number(url.searchParams.get('d') || '0');
  const delayMs = Number.isFinite(rawDelay) ? Math.max(0, Math.min(400, Math.round(rawDelay))) : 0;

  event.respondWith(
    new Promise((resolve) => {
      setTimeout(() => {
        resolve(
          new Response(null, {
            status: 204,
            statusText: 'No Content',
            headers: {
              'Cache-Control': 'no-store',
              'X-ZBP-204': 'service-worker',
              'X-ZBP-Delay-Ms': String(delayMs),
            },
          })
        );
      }, delayMs);
    })
  );
});
