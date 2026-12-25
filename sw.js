/* เปิดแอพได้แม้ไม่มีเน็ต: ใช้ของใหม่จากเน็ตก่อน ถ้าไม่ได้ใน 3 วินาทีใช้ที่เก็บไว้ */
const C = 'soil-v1';
const FILES = ['./', 'index.html', 'style.css', 'serial.js', 'app.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'fonts/anuphan-latin-wght-normal.woff2', 'fonts/anuphan-thai-wght-normal.woff2'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C && x.startsWith('soil-')).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(C), old = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (!old) return net;
    net.catch(() => {});
    return Promise.race([net.catch(() => old), new Promise(f => setTimeout(() => f(old), 3000))]);
  })());
});
