/* 리센느 보드 서비스워커 (v1.7.117 · v1.7.119 PWA + 🔔 웹 푸시 · v1.7.131 알림 URL 안전 검증)
   - HTML 문서(내비게이션·*.html): Network-First → 배포 즉시 최신본, 오프라인일 때만 캐시 폴백
   - 정적 자산(manifest·아이콘·assets/*): Stale-While-Revalidate(캐시 우선 + 백그라운드 갱신)
   - 외부 도메인(YouTube, 폰트 CDN, 이미지 CDN 등) 요청은 가로채지 않고 그대로 통과
   - push: Cloudflare Worker(rescene-push)가 보낸 JSON { title, body, url, tag }로 알림 표시
   - notificationclick: 이미 열린 /rescene-board/ 창을 포커스하거나 새 창으로 이동
*/
const CACHE_PREFIX = 'rescene-board-';
const CACHE_NAME = 'rescene-board-v3';
const SCOPE = '/rescene-board/';

/* 첫 설치 시 미리 받아 둘 핵심 자산 (오프라인에서도 바로 열리도록) */
const PRECACHE_URLS = [
  '/rescene-board/',
  '/rescene-board/index.html',
  '/rescene-board/calendar.html',
  '/rescene-board/archive.html',
  '/rescene-board/manifest.json',
  '/rescene-board/assets/icon-192.png',
  '/rescene-board/assets/icon-512.png',
  '/rescene-board/assets/icon-maskable-512.png',
  '/rescene-board/assets/apple-touch-icon.png',
  '/rescene-board/assets/og-board.png',
  '/rescene-board/assets/og-calendar.png',
  '/rescene-board/assets/rescene-cc/group.jpg',
  '/rescene-board/assets/rescene-cc/woni.jpg',
  '/rescene-board/assets/rescene-cc/liv.jpg',
  '/rescene-board/assets/rescene-cc/minami.jpg',
  '/rescene-board/assets/rescene-cc/may.jpg',
  '/rescene-board/assets/rescene-cc/zena.jpg'
];

/* ---------- install ---------- */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(
        PRECACHE_URLS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
        )
      ))
      .then(() => self.skipWaiting())
  );
});

/* ---------- activate: 구버전 캐시 정리 + 즉시 제어 ---------- */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

/* ---------- helpers ---------- */
function isHtmlRequest(request, url) {
  if (request.mode === 'navigate') return true;
  if (request.destination === 'document') return true;
  const p = url.pathname;
  return p === SCOPE || p === SCOPE.slice(0, -1) || p.endsWith('.html') || p.endsWith('/');
}

/* HTML: Network-First (항상 최신 버전 시도 → 성공 시 캐시 갱신, 실패 시 캐시 폴백) */
async function networkFirst(request, url) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request, { cache: 'no-store' });
    if (response && response.ok) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    /* 내비게이션 오프라인 폴백: 요청 문서가 없으면 index.html */
    const fallback =
      (await cache.match(SCOPE)) ||
      (await cache.match('/rescene-board/index.html'));
    if (fallback && request.mode === 'navigate') return fallback;
    return new Response(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>오프라인</title><p style="font-family:sans-serif;padding:24px">지금은 오프라인 상태예요. 연결된 뒤 다시 열어 주세요.</p>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

/* 정적 자산: Stale-While-Revalidate (캐시 즉시 응답 + 백그라운드 최신화) */
async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  const network = fetch(request)
    .then((response) => {
      if (response && response.ok) {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  const fresh = await network;
  if (fresh) return fresh;
  return new Response('', { status: 504, statusText: 'Offline' });
}

/* ---------- fetch ---------- */
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }

  /* 외부 도메인(유튜브·폰트·이미지 CDN 등)은 가로채지 않고 그대로 통과 */
  if (url.origin !== self.location.origin) return;

  /* 이 앱 범위(/rescene-board/) 밖의 요청도 그대로 통과 */
  if (!url.pathname.startsWith(SCOPE) && url.pathname !== SCOPE.slice(0, -1)) return;

  if (isHtmlRequest(request, url)) {
    event.respondWith(networkFirst(request, url));
  } else {
    event.respondWith(staleWhileRevalidate(event, request));
  }
});

/* v1.7.131 · 알림 클릭 URL 안전 검증: 같은 오리진의 /rescene-board/ 경로만 허용(외부 URL·javascript: 등 차단) */
const NOTIFY_DEFAULT_URL = '/rescene-board/';
function safeNotificationUrl(raw) {
  if (typeof raw !== 'string' || !raw) return NOTIFY_DEFAULT_URL;
  try {
    const u = new URL(raw, self.location.origin);
    if (u.origin !== self.location.origin) return NOTIFY_DEFAULT_URL;
    if (u.pathname !== '/rescene-board' && u.pathname.indexOf('/rescene-board/') !== 0) return NOTIFY_DEFAULT_URL;
    return u.pathname + u.search + u.hash;
  } catch (err) {
    return NOTIFY_DEFAULT_URL;
  }
}

/* ---------- Web Push 수신 (v1.7.117 · 🔔 알림 / v1.7.119 · renotify·vibrate 보강 / v1.7.131 URL·문자열 검증) ---------- */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    if (event.data) data = event.data.json();
  } catch (err) {
    try { data = { body: event.data.text() }; } catch (e) { data = {}; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  const title = (typeof data.title === 'string' && data.title) ? data.title.slice(0, 120) : '🔔 리센느 보드 알림';
  const body = typeof data.body === 'string' ? data.body.slice(0, 300) : '';
  const url = safeNotificationUrl(data.url);
  const tag = (typeof data.tag === 'string' && data.tag) ? data.tag.slice(0, 64) : 'rescene-board';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: body,
      icon: '/rescene-board/assets/icon-192.png',
      badge: '/rescene-board/assets/icon-192.png',
      tag: tag,
      data: { url: url },
      silent: false,
      renotify: true,
      vibrate: [200, 100, 200]
    })
  );
});

/* ---------- 알림 탭: 열린 보드 창 포커스 → 없으면 새 창 ---------- */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = safeNotificationUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.indexOf('/rescene-board/') !== -1 && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      return undefined;
    })
  );
});
