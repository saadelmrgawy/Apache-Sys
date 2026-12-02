/* sw.js (v22) — بيخلي السيستم يتثبّت كأبلكيشن. بيجيب أحدث نسخة من النت دايماً، ولو النت قطع بيفتح آخر نسخة متخزنة من الصفحات بس.
   البيانات (Supabase) عمرها ما بتتخزن هنا: دايماً بتيجي من السيرفر مباشرة. */
const CACHE = 'apache-shell-v28';
const SHELL = ['./', './index.html', './dashboard.html', './couriers.html', './shifts.html', './supervisors.html', './month-targets.html', './settings.html', './install.html',
  './compact.css', './compact.js', './auth.js', './storage.js', './db.js', './structure.js', './report.js', './manifest.json', './icons/icon-192.png', './icons/icon-512.png', './vendor/fa/css/all.min.css', './vendor/fonts/g.css', './assets/apache.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => null))))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/download/')) return; // ملفات التحميل (APK وبرنامج الكمبيوتر) من غير كاش // أي حاجة برا الموقع (السيرفر، الخطوط) ملهاش دعوة بالكاش
  e.respondWith(
    fetch(req).then(res => { if (res && res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(req, cp)); } return res; })
      .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
  );
});
