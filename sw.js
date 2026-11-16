// Keeps the app working offline and sends reminder notifications. Bump VERSION when files change.
const VERSION = 'wallet-v0.3.0';
const SHELL = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'js/app.js', 'js/store.js', 'js/brain.js', 'js/dictionary.js', 'js/receipt.js', 'js/extras.js', 'fonts/bricolage-grotesque-latin-wght-normal.woff2', 'fonts/figtree-latin-400-normal.woff2', 'fonts/figtree-latin-600-normal.woff2', 'fonts/figtree-latin-700-normal.woff2', 'icons/icon-192.png', 'icons/icon-512.png', 'vendor/tesseract/tesseract.min.js'];
const DAY = 86400000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Network first so updates arrive; fall back to the cache when offline.
  e.respondWith(
    fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html')))
  );
});

// ---- Reminders ----
function kv(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('wallet-brain', 1);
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
  await self.registration.showNotification(due.length === 1 ? titles[0] : `${due.length} things are due`, {
    body: due.length === 1 ? 'Due today. Open Wallet to mark it done.' : titles.join(' · '),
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
