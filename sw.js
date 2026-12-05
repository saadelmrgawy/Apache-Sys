/* sw.js (v44) — بيخلي السيستم يتثبّت كأبلكيشن + السرعة في التنقل بين الصفحات.
   v44: ملفات الموقع (الصفحات و js و css والخطوط) بتفتح على طول من الجهاز، والنسخة الجديدة بتتجاب من النت في الخلفية
   (وأول ما تتغير على GitHub بتظهر من الفتحة اللي بعدها). قبل كده كل ضغطة في القايمة كانت بتستنى النت يجيب كل الملفات من الأول.
   البيانات (Supabase) عمرها ما بتتخزن هنا: دايماً بتيجي من السيرفر مباشرة. */
const CACHE = 'apache-shell-v47-3';
const SHELL = ['./', './index.html', './dashboard.html', './couriers.html', './shifts.html', './supervisors.html', './month-targets.html', './settings.html', './chat.html', './bookings.html', './custody.html', './wallets.html', './install.html', './chat.js',
  './recruit/index.html', './recruit/home.html', './recruit/cands.html', './recruit/perf.html', './recruit/targets.html', './recruit/staff.html', './recruit/rc.js', './recruit/rc.css',
  './systems.html', './team.html', './photo.js', './hr/dashboard.html', './hr/hrx.css', './hr/employees.html', './hr/payroll.html', './hr/payroll2.html', './hr/me.html', './hr/clock.html', './hr/attapp.html', './hr/kiosk.html', './vendor/qr/jsQR.js', './vendor/qr/qrcode.js', './hr/performance.html', './hr/perfview.js', './fin/dashboard.html', './fin/income.html', './fin/expenses.html', './fin/auth.js', './fin/fincore.js', './hr/reports.html', './hr/policies.html', './hr/settings.html', './hr/storage.js', './hr/auth.js', './hr/db.js', './hr/paycore.js', './hr/printkit.js',
  './compact.css', './ops.css', './ops.js', './compact.js', './acct.js', './passkey.js', './auth.js', './storage.js', './db.js', './structure.js', './report.js', './targets.js', './manifest.json', './icons/icon-192.png', './icons/icon-512.png', './icons/favicon.png', './assets/apache.png',
  './vendor/fonts/g.css', './vendor/fa/css/all.min.css', './vendor/fa/webfonts/fa-solid-900.woff2', './vendor/fa/webfonts/fa-brands-400.woff2', './vendor/fa/webfonts/fa-regular-400.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => null))))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });

// النسخة اللي على الجهاز بتفتح فوراً، وفي نفس الوقت بنجيب الجديدة من النت ونحفظها
const sameFile = (a, b) => { const ea = a.headers.get('etag'), eb = b.headers.get('etag'); if (ea && eb) return ea === eb; const la = a.headers.get('last-modified'), lb = b.headers.get('last-modified'); return !!(la && lb && la === lb); };
async function fresh(req, key, cached, clientId) {
  try {
    // طلب الصفحة نفسها (navigate) مينفعش يتعمل بيه طلب جديد بإعدادات — فبنعمل طلب عادي لنفس الرابط
    const res = req.mode === 'navigate' ? await fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })) : await fetch(req, { cache: 'no-cache' });
    if (res && res.ok && res.type === 'basic' && !res.redirected) {
      const c = await caches.open(CACHE);
      await c.put(key, res.clone());
      // الصفحة اتغيرت على السيرفر (تحديث جديد) — نبلّغ الصفحة المفتوحة
      if (cached && req.mode === 'navigate' && !sameFile(cached, res) && clientId) { const cl = await self.clients.get(clientId); if (cl) cl.postMessage({ t: 'apache-updated' }); }
    }
    return res;
  } catch (e) { return null; }
}
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;                  // السيرفر (Supabase) وأي حاجة برّه الموقع ملهاش دعوة بالكاش
  if (url.pathname.includes('/download/')) return;                   // ملفات التحميل (APK وبرنامج الكمبيوتر) من غير كاش
  if (req.cache === 'reload' || req.cache === 'no-store') return;    // Ctrl + F5 = من النت على طول
  const nav = req.mode === 'navigate';
  // الصفحة نفسها (settings.html?sys=acc ...) بتتخزن من غير الـ ? عشان أي رابط ليها يفتح فوراً
  const key = nav ? new Request(url.origin + url.pathname) : req;
  e.respondWith((async () => {
    const cached = await caches.match(key, { ignoreSearch: nav });
    const net = fresh(req, key, cached, e.resultingClientId || e.clientId);
    if (cached) { e.waitUntil(net); return cached; }
    const r = await net;
    return r || (await caches.match('./index.html')) || new Response('', { status: 504 });
  })());
});

/* v29: إشعارات الشات والبرنامج مقفول (Web Push) — المحتوى بيوصل متشفّر من السيرفر لحد الجهاز */
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { t: 'أباتشي', b: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    // الشات مفتوح قدامك = الصفحة نفسها بتنبّهك (من غير إشعار مكرر)
    if (list.some(c => c.visibilityState === 'visible' && c.focused)) return;
    return self.registration.showNotification(d.t || 'أباتشي', {
      body: d.b || 'رسالة جديدة', icon: './icons/icon-192.png', badge: './icons/favicon.png', tag: d.tag || 'chat', renotify: true,
      dir: 'rtl', lang: 'ar', vibrate: [120, 60, 120], data: { url: './chat.html' + (d.c ? '?c=' + d.c : '') }
    });
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './chat.html', self.location.href).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const w = list.find(c => c.url.startsWith(self.location.origin));
    if (w) return w.navigate(url).then(c => (c || w).focus()).catch(() => w.focus());
    return self.clients.openWindow(url);
  }));
});
