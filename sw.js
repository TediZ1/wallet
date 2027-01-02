// Keeps the app working offline and sends reminder notifications. Bump VERSION when files change.
// Cache names start with this copy's address, so a second copy of the app on the same site
// (for example a live copy next to the test copy) never deletes this one's files, or the other way round.
const APP_PATH = new URL(self.registration.scope).pathname;
const VERSION = APP_PATH + 'app-v0.8.4';
const SCANNER = APP_PATH + 'scanner-v1'; // the big receipt-reading files, kept across app updates. Bump if vendor/ changes.
const DB_NAME = APP_PATH === '/' || APP_PATH === '/wallet/' ? 'wallet-brain' : 'wallet-brain' + APP_PATH;
// Names used before 0.7.1, when only one copy existed.
const OLD = (k) => /^wallet-(v\d|scanner-v)/.test(k);
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'js/app.js', 'js/theme.js', 'js/store.js', 'js/brain.js', 'js/dictionary.js', 'js/receipt.js', 'js/extras.js', 'js/i18n.js', 'js/kupon.js', 'js/kupon-ui.js', 'js/camera.js', 'js/fuel.js', 'js/fuel-ui.js', 'js/amounts.js', 'js/prices-ui.js', 'js/bills.js', 'js/bills-ui.js',
  'fonts/bricolage-grotesque-latin-wght-normal.woff2', 'fonts/bricolage-grotesque-latin-ext-wght-normal.woff2',
  'fonts/figtree-latin-400-normal.woff2', 'fonts/figtree-latin-500-normal.woff2', 'fonts/figtree-latin-600-normal.woff2', 'fonts/figtree-latin-700-normal.woff2',
  'fonts/figtree-latin-ext-400-normal.woff2', 'fonts/figtree-latin-ext-500-normal.woff2', 'fonts/figtree-latin-ext-600-normal.woff2', 'fonts/figtree-latin-ext-700-normal.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'manifest-test.webmanifest', 'icons/test-icon-192.png', 'icons/test-icon-512.png', 'icons/test-apple-touch-icon.png',
];
const DAY = 86400000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith(APP_PATH) && k !== VERSION && k !== SCANNER) || (OLD(k) && APP_PATH === '/wallet/')).map((k) => caches.delete(k))))
      .then(() => self.registration.navigationPreload?.enable())
      .catch(() => {})
      .then(() => self.clients.claim())
  );
});

// Opening the app: try the network for a moment (so updates arrive), then use the saved copy.
async function page(e) {
  const cache = await caches.open(VERSION);
  const net = (async () => {
    const res = (await e.preloadResponse) || (await fetch(e.request));
    if (res.ok) cache.put('index.html', res.clone());
    return res;
  })();
  const timeout = new Promise((resolve) => setTimeout(resolve, 2500));
  try {
    const res = await Promise.race([net, timeout]);
    if (res) return res;
  } catch {}
  return (await cache.match('index.html')) || net;
}

// App files: answer instantly from the saved copy. A new version is installed in the
// background by the service worker update and offered with a "Reload" button.
async function appFile(req) {
  const hit = (await (await caches.open(VERSION)).match(req, { ignoreSearch: true })) || (await (await caches.open(SCANNER)).match(req, { ignoreSearch: true }));
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) (await caches.open(VERSION)).put(req, res.clone());
  return res;
}

// Scanner files (several MB): download once, the first time you scan, then keep.
async function scannerFile(req) {
  const cache = await caches.open(SCANNER);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') return e.respondWith(page(e));
  if (url.pathname.includes('/vendor/')) return e.respondWith(scannerFile(e.request));
  e.respondWith(appFile(e.request));
});

// ---- Reminders ----
function kv(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('kv', mode);
      const r = fn(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(r && r.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}
const startOfDay = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };

async function checkReminders() {
  const digest = await kv('readonly', (s) => s.get('digest'));
  if (!digest || !digest.list) return;
  const today = startOfDay(Date.now());
  const meta = (await kv('readonly', (s) => s.get('digest-meta'))) || {};
  if (meta.lastDay === today) return; // at most one notification a day
  const due = digest.list.filter((r) => startOfDay(r.next) <= today && !(r.snoozeUntil > Date.now()));
  if (!due.length) return;
  await kv('readwrite', (s) => s.put({ lastDay: today }, 'digest-meta'));
  const titles = due.map((r) => r.title);
  const sq = digest.lang === 'sq';
  const many = sq ? `${due.length} gjëra kanë afatin sot` : `${due.length} things are due`;
  const one = sq ? 'Ka afatin sot. Hap Wallet për ta shënuar si të bërë.' : 'Due today. Open Wallet to mark it done.';
  await self.registration.showNotification(due.length === 1 ? titles[0] : many, {
    body: due.length === 1 ? one : titles.join(' · '),
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: 'wallet-reminders',
  });
}

self.addEventListener('periodicsync', (e) => {
  if (e.tag === 'wallet-reminders') e.waitUntil(checkReminders());
});
self.addEventListener('message', (e) => {
  if (e.data === 'check-reminders') e.waitUntil(checkReminders());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((list) => (list[0] ? list[0].focus() : self.clients.openWindow('./'))));
});
