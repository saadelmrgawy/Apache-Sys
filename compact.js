/* v46: مقاس الشاشة الحقيقي على كل الموبايلات والتابلت والأبلكيشن
   --app-h = الارتفاع الظاهر فعلاً (بيصغر لما الكيبورد يفتح على الآيفون والأندرويد)
   --sab / --sat = مسافة أمان تحت/فوق لو الأبلكيشن مرسوم تحت شريط النظام ومفيش env(safe-area) */
(function () {
  const R = document.documentElement, V = window.visualViewport;
  const native = !!window.ApacheApp;
  function set() {
    const h = V ? V.height : innerHeight;
    R.style.setProperty('--app-h', Math.round(h) + 'px');
    R.style.setProperty('--kb', Math.max(0, Math.round(innerHeight - h)) + 'px');
    // أبلكيشن الأندرويد (edge-to-edge): الصفحة واخدة الشاشة كلها تحت شريط الإشعارات وشريط الأزرار
    const full = native && screen && Math.abs(innerHeight * (devicePixelRatio || 1) - screen.height * (devicePixelRatio || 1)) < 6 * (devicePixelRatio || 1);
    R.style.setProperty('--sab', full ? '32px' : '0px');
    R.style.setProperty('--sat', full ? '28px' : '0px');
    R.classList.toggle('kb-open', !!V && innerHeight - V.height > 120);
  }
  set();
  (V || window).addEventListener('resize', set);
  window.addEventListener('orientationchange', () => setTimeout(set, 250));
  // الآيفون بيزق الصفحة لفوق لما الكيبورد يفتح — نرجّعها عشان خانة الكتابة وزرار الإرسال يفضلوا ظاهرين
  if (V) V.addEventListener('scroll', () => { if (document.body && getComputedStyle(document.body).overflow === 'hidden' && scrollY) scrollTo(0, 0); });
})();
/* compact.js (v9) — على الموبايل كل صف في الجداول بيتعرض ككارت (اسم العمود جنب القيمة) بدل الأعمدة المزنوقة */
(function () {
  function label(t) {
    if (t.classList.contains('no-cards')) return;
    const hr = t.querySelector('thead tr:last-child'); if (!hr) return;
    const names = [];
    [...hr.children].forEach(th => { const n = (th.innerText || th.textContent || '').replace(/[▲▼]/g, '').replace(/\s+/g, ' ').trim(); for (let k = 0; k < (th.colSpan || 1); k++) names.push(n); });
    t.classList.add('rt');
    t.querySelectorAll('tbody tr, tfoot tr').forEach(tr => {
      let i = 0;
      [...tr.children].forEach(td => { if (!td.hasAttribute('data-l')) td.setAttribute('data-l', td.colSpan > 1 ? '' : (names[i] || '')); i += td.colSpan || 1; });
    });
  }
  // v15: صف التابات يفضل سطر واحد: بنقيس العرض اللي محتاجه الكلام، ولو مش مكفّي بنصغّر (fit1) وبعدين أيقونات بس (fit2)
  function fit(bar) {
    const tabs = [...bar.children]; if (!tabs.length || !bar.clientWidth) return;
    tabs.forEach(t => {
      [...t.childNodes].forEach(n => { if (n.nodeType === 3 && n.textContent.trim()) { const s = document.createElement('span'); s.className = 'tl'; s.textContent = n.textContent.trim(); n.replaceWith(s); } });
      if (!t.title) t.title = (t.textContent || '').replace(/\s+/g, ' ').trim();
    });
    // فيه كلام متقصوص (…) أو التابات أعرض من الصف؟
    const cut = () => bar.scrollWidth > bar.clientWidth + 1 || [...bar.querySelectorAll('.tl')].some(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1);
    bar.classList.remove('fit1', 'fit2', 'tabs-wrap');
    if (cut()) bar.classList.add('fit1');
    if (cut()) { bar.classList.remove('fit1'); bar.classList.add('tabs-wrap'); }   // v23: بتتلف بأسمائها بدل أيقونات بس
  }
  const fitAll = () => document.querySelectorAll('.otabs,.tabs,.ptabs,.seg').forEach(fit);
  window.addEventListener('resize', () => requestAnimationFrame(fitAll));
  /* v45.9: مفيش «إظهار المزيد» تاني — كل الصفوف ظاهرة. الجدول الطويل (أكتر من 12 صف) بيتحط في إطار بسلايدر
     (شريط تمرير) احترافي والعناوين ثابتة فوق وانت بتنزل. الجداول اللي ليها نظام خاص عليها data-pg="own". */
  const PG = 12;
  const HOSTS = '.tbl-wrap,.table-wrap,.tw,.f-scroll,.an-scroll,.day-tbl,.sc,.tscroll';
  function pager(t) {
    if (t.dataset.pg === 'own' || t.closest('[data-pg="own"]')) return;
    const tb = t.tBodies[0]; if (!tb) return;
    if (tb.querySelector('tr.pg-h')) tb.querySelectorAll('tr.pg-h').forEach(r => r.classList.remove('pg-h'));
    if (t.closest('.tscroll-on') && t.closest('.tscroll-on') !== t.closest(HOSTS)) return;   // جدول جوه جدول
    let host = t.closest(HOSTS);
    if (tb.rows.length <= PG) { if (host && host.classList.contains('tscroll-on')) host.classList.remove('tscroll-on'); return; }
    if (!host) { host = document.createElement('div'); host.className = 'tscroll'; t.parentNode.insertBefore(host, t); host.appendChild(t); }
    if (!host.classList.contains('tscroll-on')) host.classList.add('tscroll-on');
  }
  /* v44 (السرعة): بدل ما نلف على كل جداول الصفحة مع أي تغيير صغير، بنشتغل على الجدول اللي اتغير بس
     (ده كان بيعمل تقطيع/لاج أول ما الصفحة تفتح وهي بترسم الجداول الكبيرة) */
  const TABS_SEL = '.otabs,.tabs,.ptabs,.seg';
  let FULL = true, TABS = false; const DIRTY = new Set();
  const all = () => {
    document.querySelectorAll('.pg-more').forEach(b => b.remove());
    const list = FULL ? document.querySelectorAll('table') : [...DIRTY].filter(t => t.isConnected);
    list.forEach(t => { label(t); pager(t); });
    if (FULL || TABS) fitAll();
    FULL = false; TABS = false; DIRTY.clear();
  };
  const note = (n, isTarget) => {
    if (!n || n.nodeType !== 1) return;
    const t = n.tagName === 'TABLE' ? n : n.closest('table');
    if (t) DIRTY.add(t);
    else if (!isTarget && n.getElementsByTagName) { const ts = n.getElementsByTagName('table'); for (let i = 0; i < ts.length; i++) DIRTY.add(ts[i]); }
    if (!TABS && (n.closest(TABS_SEL) || (!isTarget && n.querySelector && n.querySelector(TABS_SEL)))) TABS = true;
  };
  let pend = false;
  const run = () => { if (pend) return; pend = true; requestAnimationFrame(() => { pend = false; all(); }); };
  new MutationObserver(muts => { for (const m of muts) { note(m.target, true); m.addedNodes.forEach(n => note(n, false)); } run(); })
    .observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', () => { FULL = true; all(); });
})();

/* v30 — إكسيل منسّق: أي ملف بيتصدّر بيطلع بعناوين ملونة وحدود واتجاه عربي وعرض أعمدة مظبوط */
(function () {
  const URL_ = (window.APP_BASE || './') + 'vendor/xlsx.full.min.js';   // v38: الصفحات اللي جوه فولدر (زي /recruit) بتحدد APP_BASE
  const B = { style: 'thin', color: { rgb: 'D4D4D4' } }, BORDER = { top: B, bottom: B, left: B, right: B };
  const HB = { style: 'thin', color: { rgb: 'B8901A' } }, HBORDER = { top: HB, bottom: HB, left: HB, right: HB };
  const F = (o) => Object.assign({ name: 'Arial', sz: 10, color: { rgb: '1F1F1F' } }, o);
  const TOTAL = /^(الإجمالي|الاجمالي|إجمالي|اجمالي|المجموع)/;
  function load() {
    if (window.XLSX && XLSX.utils) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = URL_; s.onload = res; s.onerror = () => rej(new Error('مقدرتش أحمّل مكتبة الإكسيل')); document.head.appendChild(s); });
  }
  function styleSheet(ws) {
    const X = XLSX; if (!ws || !ws['!ref']) return;
    const R = X.utils.decode_range(ws['!ref']);
    const at = (r, c) => ws[X.utils.encode_cell({ r, c })];
    const filled = r => { let n = 0, s = 0; for (let c = R.s.c; c <= R.e.c; c++) { const x = at(r, c); if (x && x.v !== '' && x.v != null) { n++; if (x.t === 's') s++; } } return [n, s]; };
    const big = (R.e.r - R.s.r + 1) * (R.e.c - R.s.c + 1) > 60000;
    const merges = ws['!merges'] = ws['!merges'] || [];
    const rows = ws['!rows'] = ws['!rows'] || [];
    let hr = -1, heads = [], prevEmpty = true, zebra = 0;
    for (let r = R.s.r; r <= R.e.r; r++) {
      const [n, s] = filled(r);
      if (!n) { prevEmpty = true; continue; }
      let kind = 'body';
      if (hr < 0 && n === 1) kind = 'title';
      else if (hr < 0) { kind = 'head'; hr = r; }
      else if (prevEmpty && n === 1 && s === 1) kind = 'title';
      else if (prevEmpty && n >= 2 && s === n && r < R.e.r && filled(r + 1)[0]) kind = 'head';
      prevEmpty = false;
      if (kind === 'head') { heads.push(r); zebra = 0; }
      if (big && kind === 'body') continue;
      if (kind === 'title') {
        const c0 = (() => { for (let c = R.s.c; c <= R.e.c; c++) { const x = at(r, c); if (x && x.v !== '') return c; } return R.s.c; })();
        if (!merges.some(m => m.s.r === r) && R.e.c > c0) merges.push({ s: { r, c: c0 }, e: { r, c: Math.min(R.e.c, c0 + 7) } });
        const x = at(r, c0); x.s = { font: F({ bold: true, sz: 13, color: { rgb: 'FFC72C' } }), fill: { patternType: 'solid', fgColor: { rgb: '111111' } }, alignment: { horizontal: 'right', vertical: 'center', readingOrder: 2 } };
        for (let c = c0 + 1; c <= Math.min(R.e.c, c0 + 7); c++) { const k = X.utils.encode_cell({ r, c }); ws[k] = ws[k] || { t: 's', v: '' }; ws[k].s = x.s; }
        rows[r] = { hpt: 26 }; continue;
      }
      const tot = (() => { for (let c = R.s.c; c <= R.e.c; c++) { const x = at(r, c); if (x && x.v !== '' && x.v != null) return x.t === 's' && TOTAL.test(String(x.v).trim()); } return false; })();
      if (kind === 'head') rows[r] = { hpt: 30 };
      const z = kind === 'body' ? zebra++ % 2 : 0;
      for (let c = R.s.c; c <= R.e.c; c++) {
        const k = X.utils.encode_cell({ r, c }); let x = ws[k];
        if (!x) { if (kind === 'body' && c > (ws['!lastHead'] || R.e.c)) continue; x = ws[k] = { t: 's', v: '' }; }
        const num = x.t === 'n';
        if (num && !x.z) x.z = Number.isInteger(x.v) ? '#,##0' : '#,##0.0#';
        x.s = kind === 'head'
          ? { font: F({ bold: true, color: { rgb: '000000' } }), fill: { patternType: 'solid', fgColor: { rgb: 'FFC72C' } }, border: HBORDER, alignment: { horizontal: 'center', vertical: 'center', wrapText: true, readingOrder: 2 } }
          : { font: F({ bold: tot, color: { rgb: x.l ? '1155CC' : '1F1F1F' }, underline: !!x.l }), border: BORDER,
              fill: tot ? { patternType: 'solid', fgColor: { rgb: 'FFF2C4' } } : z ? { patternType: 'solid', fgColor: { rgb: 'F6F6F6' } } : undefined,
              alignment: { horizontal: num ? 'center' : 'right', vertical: 'center', wrapText: !big, readingOrder: 2 } };
      }
    }
    if (!ws['!cols']) {
      const w = [];
      const lim = Math.min(R.e.r, R.s.r + 400);
      for (let c = R.s.c; c <= R.e.c; c++) { let m = 6; for (let r = R.s.r; r <= lim; r++) { const x = at(r, c); if (!x || x.v == null || x.v === '') continue; if (merges.some(g => g.s.r === r && g.e.c > g.s.c)) continue; const t = x.w || String(x.v); m = Math.max(m, Math.min(48, t.length + (heads.includes(r) ? 3 : 2))); } w[c] = { wch: m }; }
      ws['!cols'] = w;
    }
    if (heads.length === 1 && !ws['!autofilter']) ws['!autofilter'] = { ref: X.utils.encode_range({ s: { r: heads[0], c: R.s.c }, e: { r: R.e.r, c: R.e.c } }) };
  }
  function styleBook(wb) {
    if (wb._styled) return; wb._styled = true;
    wb.Workbook = wb.Workbook || {}; wb.Workbook.Views = [{ RTL: true }];
    (wb.SheetNames || []).forEach(n => { try { styleSheet(wb.Sheets[n]); } catch (e) { console.warn('xl style', n, e); } });
    wb.Props = Object.assign({ Author: 'Apache — Eng_Saad_Elmrjawi', Company: 'شركة أباتشي' }, wb.Props || {});
  }
  // أي XLSX.writeFile في السيستم بيتنسّق لوحده
  function patch(X) {
    if (!X || !X.writeFile || X._apPatched) return; X._apPatched = true;
    const w = X.writeFile; X.writeFile = function (wb, name, o) { styleBook(wb); return w.call(this, wb, name, Object.assign({ compression: true, cellStyles: true }, o || {})); };
  }
  let _X = window.XLSX;
  try { Object.defineProperty(window, 'XLSX', { configurable: true, get() { if (_X && _X.writeFile && !_X._apPatched) patch(_X); return _X; }, set(v) { _X = v; } }); } catch (e) { }
  // ورقة من صفوف: كل خانة ممكن تكون قيمة أو {v, link:'#شيت!A5'}
  function sheet(rows, cols) {
    const X = XLSX;
    const aoa = rows.map(r => r.map(c => c && typeof c === 'object' && !(c instanceof Date) ? c.v : c));
    const ws = X.utils.aoa_to_sheet(aoa);
    rows.forEach((r, i) => r.forEach((c, j) => {
      const k = X.utils.encode_cell({ r: i, c: j }), x = ws[k]; if (!x) return;
      if (typeof c === 'string' && /^\d{8,}$/.test(c)) { x.t = 's'; x.v = c; }
      if (c && typeof c === 'object' && c.link) x.l = { Target: c.link, Tooltip: c.tip || 'افتح' };
    }));
    if (cols) ws['!cols'] = cols.map(w => ({ wch: w }));
    return ws;
  }
  async function save(name, sheets) {
    await load();
    const X = XLSX, wb = X.utils.book_new(), used = new Set();
    sheets.forEach(s => {
      let n = String(s.name).replace(/[\\/?*\[\]:]/g, ' ').slice(0, 31) || 'Sheet', k = 2; while (used.has(n)) n = String(s.name).slice(0, 28) + ' ' + k++; used.add(n);
      X.utils.book_append_sheet(wb, s.ws || sheet(s.rows, s.cols), n);
    });
    X.writeFile(wb, /\.xlsx$/i.test(name) ? name : name + '.xlsx');
  }
  window.ApacheXL = { load, save, sheet, styleBook };
})();

/* v21 — على الموبايل/التابلت: شريط تنقل تحت زي الأبلكيشن + تثبيت السيستم كأبلكيشن (PWA) */
(function () {
  const ITEMS = window.APP_NAV_ITEMS || [   // v38: نظام الاستقطاب ليه شريطه
    ['dashboard.html', 'fa-chart-pie', 'الرئيسية'],
    ['couriers.html', 'fa-sitemap', 'طلبات'],
    ['shifts.html', 'fa-file-lines', 'السحبة'],
    ['supervisors.html', 'fa-ranking-star', 'الأداء'],
    ['month-targets.html', 'fa-bullseye', 'التارجت'],
    ['chat.html', 'fa-comments', 'الشات'],
  ];
  const page = () => (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  // الصنف ده بيظهر للمستخدم؟ (المشاهد مثلاً مش بيشوف كل الصفحات) — بنقرا ده من القائمة الجانبية نفسها
  function allowed(href) {
    const a = document.querySelector('.sidebar a.nav-item[href$="' + href + '"], .sidebar a.ni[href$="' + href + '"]');   // v41.1: .ni = قالب الموارد البشرية المختصر
    return a && getComputedStyle(a).display !== 'none';
  }
  function openMore(e) {
    if (e) e.preventDefault();
    if (typeof window.toggleSidebar === 'function') window.toggleSidebar();
    else {
      const sb = document.getElementById('sidebar') || document.querySelector('.sidebar'); if (!sb) return;
      let ov = document.querySelector('.hrx-ov');
      if (!ov) { ov = document.createElement('div'); ov.className = 'hrx-ov'; ov.onclick = () => { sb.classList.remove('open'); ov.classList.remove('on'); }; document.body.appendChild(ov); }
      ov.classList.toggle('on', sb.classList.toggle('open'));
    }
  }
  let sig = '';
  function build() {
    if (!document.getElementById('sidebar') && !document.querySelector('.sidebar')) return; // صفحة الدخول ملهاش شريط
    const cur = page();
    const list = ITEMS.filter(i => allowed(i[0]));
    const s = list.map(i => i[0]).join(',') + '|' + cur;
    let nav = document.querySelector('.app-nav');
    if (nav && s === sig) return;
    sig = s;
    if (!nav) { nav = document.createElement('nav'); nav.className = 'app-nav'; nav.setAttribute('aria-label', 'التنقل'); document.body.appendChild(nav); }
    nav.innerHTML = list.map(i => `<a href="./${i[0]}" class="${cur === i[0] ? 'on' : ''}"><i class="fas ${i[1]}"></i><span>${i[2]}</span></a>`).join('')
      + `<a href="#" class="${cur === 'settings.html' ? 'on' : ''}" data-more><i class="fas fa-bars"></i><span>المزيد</span></a>`;
    nav.querySelector('[data-more]').addEventListener('click', openMore);
  }
  // الصلاحيات (is-viewer) بتتحدد بعد ما الصفحة تحمل، فبنعيد البناء لما تتغير
  new MutationObserver(() => requestAnimationFrame(build)).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('load', build);

  // ---------- تثبيت كأبلكيشن ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
    window.addEventListener('load', () => navigator.serviceWorker.register((window.APP_BASE || './') + 'sw.js').catch(() => { }));
  }
  let deferred = null;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; setupInstall(); });
  window.addEventListener('appinstalled', () => { deferred = null; document.querySelectorAll('.app-install').forEach(x => x.remove()); });
  function setupInstall() {
    // v25: زرار التثبيت بيودّي لصفحة التثبيت الاحترافية (فيها زرار بضغطة واحدة + الخطوات)
    const sb = document.getElementById('sidebar');
    if (!sb || standalone() || /ApacheApp|Electron/.test(navigator.userAgent) || sb.querySelector('.app-install')) return;
    const a = document.createElement('a');
    a.href = (window.APP_BASE || './') + 'install.html'; a.className = 'nav-item v-ok app-install';
    a.innerHTML = '<i class="fas fa-download"></i><span>ثبّت البرنامج على جهازك</span>';
    const out = sb.querySelector('a.nav-item[onclick*="logout"]');
    out ? sb.insertBefore(a, out) : sb.appendChild(a);
  }
  // ---------- v23: اسم المطور تحت كل صفحة ----------
  const DEV = 'Eng_Saad_Elmrjawi', DEV_TEL = '+201001190450';
  function credit() {
    // v43: مرة واحدة بس في كل صفحة — نشيل أي نسخة تانية (فوتر قديم أو متكرر)
    document.querySelectorAll('.foot,footer span.dev-credit').forEach(f => { if (/Elmrjawi/.test(f.textContent) && f.id !== 'devCredit') f.remove(); });
    const ex = [...document.querySelectorAll('.dev-credit:not(.loader-credit)')];
    if (ex.length) { ex.slice(1).forEach(x => x.remove()); return; }
    document.querySelectorAll('footer span, .footer span').forEach(s => { if (/الإصدار/.test(s.textContent)) s.textContent = 'الإصدار 38'; });
    const d = document.createElement('div');
    d.className = 'dev-credit'; d.id = 'devCredit';
    d.innerHTML = `<i class="fas fa-code"></i><span>تصميم وتطوير</span><b dir="ltr">${DEV}</b><span>·</span><a href="tel:${DEV_TEL}" dir="ltr">${DEV_TEL}</a>`;
    const lf = document.getElementById('loginForm');
    const host = document.querySelector('.main') || (lf && lf.parentElement) || document.body;
    if (!document.getElementById('sidebar')) {
      d.classList.add('login-credit');
      if (lf && !standalone() && !/ApacheApp|Electron/.test(navigator.userAgent)) { const ins = document.createElement('a'); ins.href = (window.APP_BASE || './') + 'install.html'; ins.className = 'login-install'; ins.innerHTML = '<i class="fas fa-download"></i> ثبّت البرنامج على جهازك'; lf.after(ins); }
    }
    host.appendChild(d);
    const lc = document.querySelector('.loader-content');
    if (lc && !lc.querySelector('.dev-credit')) { const l = d.cloneNode(true); l.className = 'dev-credit loader-credit'; lc.appendChild(l); }
  }
  // v30: برنامج الكمبيوتر بس: أزرار رجوع وتقدّم ورئيسية فوق على الشمال
  function apNav() {

  if (!/Electron/.test(navigator.userAgent) || document.querySelector('.ap-nav')) return;
  if (!document.getElementById('ap-nav-css')) {
    var st = document.createElement('style'); st.id = 'ap-nav-css';
    st.textContent = '.ap-nav{display:inline-flex;gap:4px;direction:ltr;flex:none;align-items:center;z-index:9000}.ap-nav.fx{position:fixed;top:10px;left:10px}.ap-nav button{width:32px;height:32px;border-radius:9px;border:1px solid #2a2a2a;background:#121212;color:#ddd;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:15px;line-height:1;padding:0;font-family:Arial,sans-serif}.ap-nav button:hover{border-color:#FFC72C;color:#FFC72C}.ap-nav button svg{width:15px;height:15px;fill:currentColor}';
    document.head.appendChild(st);
  }
  var I = { b: '<svg viewBox="0 0 24 24"><path d="M15.4 4.6 8 12l7.4 7.4 1.4-1.4-6-6 6-6z"/></svg>', f: '<svg viewBox="0 0 24 24"><path d="M8.6 19.4 16 12 8.6 4.6 7.2 6l6 6-6 6z"/></svg>', h: '<svg viewBox="0 0 24 24"><path d="M12 3 2 12h3v8h6v-6h2v6h6v-8h3z"/></svg>' };
  var n = document.createElement('div'); n.className = 'ap-nav';
  n.innerHTML = '<button type="button" data-a="b" title="رجوع (Alt + ←)">' + I.b + '</button><button type="button" data-a="f" title="تقدّم (Alt + →)">' + I.f + '</button><button type="button" data-a="h" title="الرئيسية">' + I.h + '</button>';
  n.addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; var a = b.getAttribute('data-a');
    if (a === 'b') { if (history.length > 1) history.back(); else location.href = window.APP_HOME || './dashboard.html'; } else if (a === 'f') history.forward(); else location.href = window.APP_HOME || './dashboard.html'; });
  var tb = document.querySelector('.topbar');
  if (tb) tb.appendChild(n); else { n.classList.add('fx'); document.body.appendChild(n); }

  }
  // v43: «حسابي» + تغيير الباسورد الإجباري أول دخول (ملف واحد لكل الأنظمة)
  function acct() { if (window.ApacheAccount || document.getElementById('acctJs')) return; const s = document.createElement('script'); s.id = 'acctJs'; s.src = (window.APP_BASE || './') + 'acct.js?v=45'; document.head.appendChild(s); }
  // v43: رابط المحادثات بيفضل جوه النظام اللي انت فيه (chat.html?sys=...)
  function curSys() { const p = location.pathname.toLowerCase(); if (window.APP_CHAT_SYS) return window.APP_CHAT_SYS; if (/\/hr\//.test(p)) return 'hr'; if (/\/fin\//.test(p)) return 'fin'; if (/\/recruit\//.test(p)) return 'rc'; if (/custody\.html$/.test(p)) return 'wh'; return 'ops'; }
  function chatLinks() { const sy = curSys(); document.querySelectorAll('a[href]').forEach(a => { const h = a.getAttribute('href'); if (/(^|\/)chat\.html(\?(?!sys=)[^#]*)?$/.test(h) && !/[?&]sys=/.test(h)) a.setAttribute('href', h + (h.indexOf('?') < 0 ? '?' : '&') + 'sys=' + sy); }); }
  const ready = () => { build(); setupInstall(); credit(); acct(); chatLinks(); setTimeout(chatLinks, 1200); setTimeout(chatLinks, 3500); if (document.getElementById('sidebar') || !document.getElementById('loginForm')) apNav(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();

/* v45 — جولة تعريفية مفصلة لكل نظام لوحده (بتظهر أول مرة تدخل النظام على الجهاز، وتقدر تشوفها تاني من «جولة تعريفية» في القايمة) */
(function () {
  const T = {
    ops: ['نظام تشغيل طلبات', [
      ['img', 'أهلاً بيك في تشغيل طلبات', 'هنا كل حاجة عن المناديب والمشرفين والسحبة اليومية والتارجت والمحافظ في مكان واحد. الجولة دي بتعرّفك على كل صفحة في أقل من دقيقتين.'],
      ['fa-chart-pie', 'لوحة التحكم', 'أول ما تدخل بتشوف ملخص اليوم: عدد المناديب الشغالين، الساعات والأوردرات، ومين محقق ومين متأخر. دوس على أي رقم يفتحلك تفاصيله.'],
      ['fa-sitemap', 'إدارة طلبات', 'المناديب والمشرفين والمقرات وفريق المتابعة والمكاتب ومديرين المقرات. كل مندوب بكوده ومشرفه ومقره وحالته.'],
      ['fa-file-lines', 'سحبة طلبات (كل يوم)', 'كل يوم ارفع ملف أداء طلبات من «إضافة سحبة». السيستم بيعرف التاريخ لوحده، وتقدر تختار أي يوم من الفلتر أو تمسح يوم غلط.'],
      ['fa-ranking-star', 'الأداء والتارجت الشهري', 'في «الأداء» تشوف أداء كل جهة ومناديبها من السحبة مقابل التارجت. وفي «التارجت الشهري» تحط تارجت كل جهة شهر بشهر، والمحقق بيتحسب لوحده.'],
      ['fa-calendar-check', 'إدارة الحجوزات', 'حجز المناديب لكل مشرف ومكتب من السحبة — بترجعله وانت بتحط التارجت.'],
      ['fa-wallet', 'المحافظ الإلكترونية (كل يوم)', 'ارفع ملف المحافظ بيومه. من «يوم المحافظ» تختار أي يوم، و + تضيف يوم، وسلة المهملات تمسحه. الموجب = على المندوب.'],
      ['fa-comments', 'المحادثات وفريق العمل', 'المحادثات للكلام مع أي حد في الشركة (مشفّرة)، و«فريق العمل» فيه كل الفريق وأرقامهم.'],
      ['fa-file-excel', 'تصدير وتثبيت', 'أي جدول تقدر تصدّره إكسيل أو تطبعه. وثبّت البرنامج على موبايلك من «ثبّت البرنامج على جهازك» عشان يفتح أسرع وتجيلك الإشعارات.']]],
    rc: ['نظام الاستقطاب', [
      ['img', 'أهلاً بيك في الاستقطاب', 'هنا بتتابع المرشحين الجداد من أول ما يتسجلوا لحد ما يشتغلوا مناديب، وأداء كل مسوّق وتارجته.'],
      ['fa-house', 'الرئيسية', 'ملخص سريع للمرشحين والتعيينات والمحقق من التارجت.'],
      ['fa-user-plus', 'المرشحين والمراحل', 'كل مرشح من التسجيل لحد التعيين: الحضور ← البري سكريننج ← التسليم ← التعيين. حرّكه من مرحلة للتانية، ودوّر بالاسم أو الموبايل أو الرقم القومي.'],
      ['fa-chart-line', 'الأداء الشهري', 'التعيينات مقابل التارجت لكل مسوّق ومشرف ومكتب ومدير مقر.'],
      ['fa-bullseye', 'التارجت الشهري', 'عدد التعيينات المطلوبة من كل مسوّق ومشرف ومكتب ومدير مقر، والمحقق بيتحسب لوحده.'],
      ['fa-users-gear', 'السجلات والحسابات', 'المسوقين ومسؤولين التحضير والتواصل والتسويق، وبونص كل زون.'],
      ['fa-comments', 'المحادثات', 'كلّم أي حد من الفريق من غير ما تخرج من النظام.']]],
    hr: ['نظام الموارد البشرية', [
      ['img', 'أهلاً بيك في الموارد البشرية', 'هنا ملفات الموظفين والمرتبات والأداء والعقود واللوائح. الجولة دي بتوريك كل حاجة بالترتيب.'],
      ['fa-chart-pie', 'لوحة التحكم', 'ملخص الموظفين والمرتبات والتنبيهات المهمة في مكان واحد.'],
      ['fa-users', 'إدارة الموظفين', 'قاعدة بيانات الموظفين اللي كل صفحات النظام بتاخد منها: بيانات كل موظف ورقمه القومي ووظيفته ومرتبه.'],
      ['fa-money-bill-wave', 'إدارة المرتبات', 'مرتبات كل شهر بالحركات المالية (خصومات وسلف وبدلات)، وأرصدة الإجازات حسب قانون العمل.'],
      ['fa-star', 'إدارة الأداء', 'أداء فريق المتابعة من تشغيل طلبات، وفريق التسويق من الاستقطاب.'],
      ['fa-file-contract', 'التقارير والعقود', 'عقود الموظفين جاهزة من قاعدة البيانات، وعقود المكاتب الخارجية، والتقارير للطباعة.'],
      ['fa-scale-balanced', 'اللوائح والسياسات', 'مكتبة المواد واللوائح الداخلية للشركة.'],
      ['fa-gear', 'الإعدادات', 'حسابات الموظفين والتخزين والنسخ الاحتياطي. أي موظف ليه حساب تاني في السيستم بيتربط بيه لوحده من غير تكرار.']]],
    emp: ['صفحتي', [
      ['img', 'أهلاً بيك', 'دي صفحتك الشخصية في الموارد البشرية.'],
      ['fa-id-card', 'بياناتي وحضوري', 'بياناتك زي ما هي متسجلة في الشركة، وأيام حضورك.'],
      ['fa-money-bill-wave', 'مرتباتي وخصوماتي وأدائي', 'مرتبك كل شهر بالتفاصيل، والخصومات والسلف، وتقييم أدائك.'],
      ['fa-key', 'حسابي', 'من «حسابي» تغيّر اسم المستخدم والباسورد، وتسجّل رقمك القومي عشان لو نسيت الباسورد.']]],
    wh: ['نظام المخازن', [
      ['img', 'أهلاً بيك في المخازن', 'هنا العهدة اللي مع المناديب، ورصيد المخزن، وكل حركة دخول وخروج.'],
      ['fa-box-open', 'لوحة العهدة', 'عهدة المشرفين والمناديب بالقطعة والفلوس: مين معاه إيه وقيمته.'],
      ['fa-warehouse', 'المخزن', 'رصيد المخزن الحالي لكل صنف.'],
      ['fa-right-left', 'الحركات', 'كل تسليم واستلام ومدفوعات بتاريخها واسم اللي عملها. تضيف حركة من «حركة جديدة».'],
      ['fa-tags', 'الأصناف والأسعار', 'تضيف الأصناف وتحدد سعر كل صنف، والأسعار بتتحسب في العهدة لوحدها.']]],
    fin: ['نظام الحسابات', [
      ['img', 'أهلاً بيك في الحسابات', 'هنا الإيرادات والمصروفات والأرباح والخسائر لكل شهر.'],
      ['fa-chart-line', 'الأرباح والخسائر', 'صافي الشهر، والمصروفات حسب البند، ومقارنة الشهور ببعض.'],
      ['fa-sack-dollar', 'الإيرادات والعمولات والخسائر', 'تسجل الإيرادات والعمولات والخسائر كحركات بتاريخها.'],
      ['fa-receipt', 'المصروفات', 'المصروفات حسب الموقع والنوع، والبنود الثابتة كل شهر، والمستحقات المتبقية.']]],
    acc: ['إدارة الحسابات والصلاحيات', [
      ['fa-user-shield', 'إدارة الحسابات والصلاحيات', 'ده نظام لمدير النظام بس: كل حسابات الشركة وصلاحياتها في مكان واحد.'],
      ['fa-users-gear', 'اليوزرز والصلاحيات', 'تضيف حساب، تعدّل صلاحياته والأنظمة اللي يدخلها، تعمله باسورد جديد، أو تمسحه.'],
      ['fa-people-arrows', 'حساب واحد لكل شخص', 'أي حد يتضاف في أكتر من نظام بيبقى ليه حساب واحد بس تلقائي، والباسوردات مبتتغيرش واليوزر القديم بيفضل شغال.'],
      ['fa-mobile-screen', 'الأجهزة والدخول', 'مين داخل من كام جهاز وآخر مرة دخل إمتى، وتقدر تخرّج أي حد من كل أجهزته.'],
      ['fa-clock-rotate-left', 'سجل التغييرات', 'كل تغيير حصل في أي حساب: مين عمله وإمتى وإيه اللي اتغير.'],
      ['fa-cloud-arrow-down', 'النسخ الاحتياطي وإعادة الضبط', 'نزّل نسخة من كل البيانات في أي وقت. وإعادة الضبط بتمسح كل حاجة — استخدمها بحذر.']]]
  };
  function sysNow() {
    const p = location.pathname.toLowerCase();
    if (window.ACC_SYS) return 'acc';
    if (/\/hr\/me\.html$/.test(p)) return 'emp';
    if (/\/hr\//.test(p)) return 'hr';
    if (/\/fin\//.test(p)) return 'fin';
    if (/\/recruit\//.test(p)) return 'rc';
    if (/custody\.html$/.test(p)) return 'wh';
    if (/(chat|team|systems|index|install)\.html$|\/$/.test(p)) { const q = (location.search.match(/[?&]sys=(\w+)/) || [])[1]; return /chat\.html$/.test(p) && q && T[q] ? q : ''; }
    return 'ops';
  }
  const KEY = k => 'apache_tour45_' + k;
  const BASE = (document.currentScript && /compact\.js/.test(document.currentScript.src) ? document.currentScript.src.replace(/compact\.js.*$/, '') : '') || window.APP_BASE || './';
  function open(sys) {
    sys = sys || sysNow() || 'ops';
    if (document.querySelector('.tour') || !T[sys]) return;
    const SLIDES = T[sys][1];
    let i = 0;
    const el = document.createElement('div'); el.className = 'tour';
    el.innerHTML = '<div class="tour-card" role="dialog" aria-modal="true"><button class="tour-x" aria-label="تخطي">تخطي</button><div class="tour-sys"></div><div class="tour-ic"></div><h3></h3><p></p><div class="tour-dots"></div><div class="tour-act"><button class="tour-prev">السابق</button><button class="tour-next"></button></div><div class="tour-dev">تصميم وتطوير <b dir="ltr">Eng_Saad_Elmrjawi</b></div></div>';
    document.body.appendChild(el);
    const $ = s => el.querySelector(s);
    $('.tour-sys').textContent = T[sys][0];
    $('.tour-dots').innerHTML = SLIDES.map(() => '<i></i>').join('');
    const done = () => { try { localStorage.setItem(KEY(sys), '1'); } catch (e) { } el.classList.remove('on'); setTimeout(() => el.remove(), 250); };
    const draw = () => {
      const [ic, t, d] = SLIDES[i];
      $('.tour-ic').innerHTML = ic === 'img' ? '<img src="' + BASE + 'assets/apache.png" alt="Apache">' : `<i class="fas ${ic}"></i>`;
      $('.tour-ic').classList.toggle('logo', ic === 'img');
      $('h3').textContent = t; $('p').textContent = d;
      el.querySelectorAll('.tour-dots i').forEach((x, k) => x.classList.toggle('on', k === i));
      $('.tour-prev').style.display = i ? '' : 'none';
      $('.tour-next').textContent = i === SLIDES.length - 1 ? 'يلا نبدأ' : 'التالي (' + (i + 1) + '/' + SLIDES.length + ')';
    };
    $('.tour-next').onclick = () => { if (i < SLIDES.length - 1) { i++; draw(); } else done(); };
    $('.tour-prev').onclick = () => { if (i) { i--; draw(); } };
    $('.tour-x').onclick = done;
    el.addEventListener('keydown', e => { if (e.key === 'Escape') done(); });
    draw(); requestAnimationFrame(() => el.classList.add('on')); $('.tour-next').focus();
  }
  window.apacheTour = open;
  function init() {
    const sb = document.querySelector('#sidebar, .sidebar'); if (!sb || document.getElementById('loginForm')) return;   // بس بعد تسجيل الدخول (v45: كل نظام ليه جولته)
    const sys = sysNow(); if (!sys) return;
    if (!sb.querySelector('.app-tour')) {
      const a = document.createElement('a'); a.href = '#';
      a.className = (sb.querySelector('a.ni') && !sb.querySelector('a.nav-item') ? 'ni' : 'nav-item') + ' v-ok app-tour';
      a.innerHTML = '<i class="fas fa-circle-question"></i><span>جولة تعريفية</span>';
      a.onclick = e => { e.preventDefault(); if (typeof window.toggleSidebar === 'function' && sb.classList.contains('open')) window.toggleSidebar(); open(sys); };
      const out = sb.querySelector('a[onclick*="logout"]'); out && out.parentNode ? out.parentNode.insertBefore(a, out) : (sb.querySelector('nav') || sb).appendChild(a);
    }
    let seen = '1'; try { seen = localStorage.getItem(KEY(sys)); } catch (e) { }
    if (!seen) setTimeout(() => { if (!document.querySelector('.acct-ov')) open(sys); }, 1200);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(init, 300)); else setTimeout(init, 300);
})();

/* v28 — موبايل: شريط أيقونات فوق بدل القايمة، صف واحد لكل سطر في الجداول (عين/تعديل/حذف)، مراحل بأرقام، أزرار في صف واحد */
(function () {
  const MQ = matchMedia('(max-width:700px)');
  const mob = () => MQ.matches;
  const inModal = el => !!el.closest('.modal,.modal-overlay,.tour,.rt-pop,.tp-sheet');

  // ---------- فقاعة الاسم لما تدوس على أيقونة ----------
  let tipT = 0;
  function tip(anchor, text) {
    let t = document.querySelector('.ic-tip');
    if (!t) { t = document.createElement('div'); t.className = 'ic-tip'; document.body.appendChild(t); }
    t.textContent = text; t.style.display = 'block';
    const r = anchor.getBoundingClientRect(), w = t.offsetWidth;
    let x = r.left + r.width / 2 - w / 2; x = Math.max(8, Math.min(innerWidth - w - 8, x));
    t.style.left = x + 'px'; t.style.top = (r.bottom + 6) + 'px';
    clearTimeout(tipT); tipT = setTimeout(() => { t.style.display = 'none'; }, 1600);
  }
  window.apacheTip = tip;

  // ---------- التابات: شريط أيقونات ----------
  const isTab = c => !/^(SELECT|INPUT|LABEL)$/.test(c.tagName) && c.querySelector('i');
  const tabsOf = bar => [...bar.children].filter(isTab);
  const shown = c => c.style.display !== 'none';
  const labelOf = c => { const x = c.cloneNode(true); x.querySelectorAll('.n,.cnt,.badge').forEach(n => n.remove()); return (x.textContent || '').replace(/\s+/g, ' ').trim(); };
  const isOn = c => c.classList.contains('on') || c.classList.contains('active') || c.getAttribute('aria-selected') === 'true';
  function strip(bar, first) {
    const tabs = tabsOf(bar).filter(shown);
    let s = bar._strip;
    const use = mob() && tabs.length >= 3 && !inModal(bar) && bar.parentElement && bar.parentElement.offsetParent !== null;
    if (!use) { if (s) { s.remove(); bar._strip = null; } bar.classList.remove('tp-off'); return; }
    if (!s) {
      s = document.createElement('div'); s.className = 'ic-strip'; s.setAttribute('role', 'tablist'); bar._strip = s;
      s.addEventListener('click', e => { const b = e.target.closest('button'); if (!b || !b._tab) return; b._tab.click(); tip(b, b._lbl); });
    }
    const tb = document.querySelector('.topbar');
    const host = first && tb && !inModal(bar) ? tb : null;
    if (host ? s.parentElement !== host : s.nextElementSibling !== bar) { host ? host.appendChild(s) : bar.before(s); }
    s.classList.toggle('in-top', !!host);
    bar.classList.add('tp-off');
    bar.classList.toggle('tp-empty', tabsOf(bar).length === bar.children.length);
    const sig = tabs.map(c => (isOn(c) ? '1' : '0') + c.innerHTML).join('|');
    if (s._sig === sig) return; s._sig = sig;
    s.innerHTML = '';
    tabs.forEach(c => {
      const b = document.createElement('button'); b.type = 'button'; b._tab = c;
      const n = c.querySelector('.n,.cnt,.badge'), nv = n ? n.textContent.trim() : '';
      b._lbl = labelOf(c) + (nv && nv !== '0' ? ' (' + nv + ')' : '');
      b.title = b._lbl; b.setAttribute('aria-label', b._lbl);
      b.className = (isOn(c) ? 'on ' : '') + (c.classList.contains('alert') ? 'al' : '');
      const ic = c.querySelector('i'); b.innerHTML = ic ? ic.outerHTML : '';
      if (c.classList.contains('alert') && nv && nv !== '0') b.innerHTML += '<em>' + nv + '</em>';
      s.appendChild(b);
    });
  }
  function strips() {
    let first = true;
    document.querySelectorAll('.otabs,.tabs,.ptabs').forEach(bar => {
      if (bar.closest('.topbar')) return;
      strip(bar, first && !inModal(bar) && bar.parentElement && bar.parentElement.offsetParent !== null && tabsOf(bar).filter(shown).length >= 3 ? (first = false, true) : false);
    });
  }

  // ---------- فترة النشاط: صغيرة جوه الشريط اللي فوق ----------
  function range() {
    const sel = document.getElementById('fRange'), rb = document.querySelector('.range-bar'), tb = document.querySelector('.topbar');
    if (!sel || !rb || !tb) return;
    let w = document.querySelector('.tb-range');
    if (mob()) {
      if (!w) { w = document.createElement('label'); w.className = 'tb-range'; w.innerHTML = '<i class="fas fa-calendar-days"></i>'; const ib = tb.querySelector('.icon-btn'); ib ? tb.insertBefore(w, ib) : tb.appendChild(w); }
      if (sel.parentElement !== w) w.appendChild(sel);
      rb.classList.add('rb-off');
    } else if (w) { const t = document.getElementById('rangeTxt'); t ? rb.insertBefore(sel, t) : rb.appendChild(sel); w.remove(); rb.classList.remove('rb-off'); }
  }

  // ---------- أزرار بأسماء قصيرة على الموبايل ----------
  function shortBtns() {
    document.querySelectorAll('.topbar .btn,.toolbar .btn,.tb-row .btn').forEach(b => {
      if (b.querySelector('.bs') || inModal(b)) return;
      const full = [...b.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
      if (!full || [...b.children].some(e => e.tagName !== 'I')) return;
      let sh = b.dataset.s || full.replace(/\s*\(.*?\)\s*/g, ' ').trim();
      if (!b.dataset.s && sh.split(' ').length > 2) sh = sh.split(' ').slice(0, 2).join(' ');
      if (sh === full) return;
      [...b.childNodes].forEach(n => { if (n.nodeType === 3) n.remove(); });
      const l = document.createElement('span'); l.className = 'bl'; l.textContent = full;
      const k = document.createElement('span'); k.className = 'bs'; k.textContent = sh;
      b.append(l, k);
    });
  }

  // ---------- الجداول: سطر واحد + عين بتفتح التفاصيل ----------
  const txt = td => (td.textContent || '').replace(/\s+/g, ' ').trim();
  // v37: خانة أزرار = فيها زرار وكل الكلام اللي فيها جوه الزراير (زي زرار «تعديل» المكتوب) — عشان الزرار يفضل شغال من الموبايل
  const BTN = 'button,.ic-btn,[onclick],a,.del';
  const isAct = td => { if (!td.querySelector(BTN)) return false; if (!txt(td)) return !!td.querySelector('i'); const x = td.cloneNode(true); x.querySelectorAll(BTN).forEach(n => n.remove()); return !txt(x); };
  function rows(t) {
    if (t.classList.contains('no-cards') || !t.classList.contains('rt') || inModal(t)) { t.classList.remove('r1'); return; }
    const hr = t.querySelector('thead tr:last-child');
    const cols = hr ? [...hr.children].filter(th => { const n = txt(th).replace(/[▲▼]/g, '').trim(); return n && n !== '#'; }).length : 0;
    if (cols < 4) { t.classList.remove('r1'); return; }
    t.classList.add('r1');
    t.querySelectorAll('tbody>tr,tfoot>tr').forEach(tr => {
      const tds = [...tr.children].filter(c => c.tagName === 'TD');
      if (tr._r1 === tr.innerHTML.length + ':' + tds.length) return;
      if (tds.length <= 1) { tds.forEach(td => td.classList.add('rt-name', 'rt-solo')); tr._r1 = tr.innerHTML.length + ':' + tds.length; return; }
      let nm = tds.find(td => td.classList.contains('nm') || td.classList.contains('sup'))
        || tds.find(td => { const v = txt(td); return v && td.getAttribute('data-l') !== '#' && /[A-Za-z؀-ۿ]/.test(v) && !td.querySelector('.badge'); }) || tds[0];
      tds.forEach(td => td.classList.toggle('rt-name', td === nm));
      let act = tds.filter(isAct);
      act.forEach(td => td.classList.add('rt-act'));
      const hasEye = act.some(td => td.querySelector('.fa-eye'));
      if (!hasEye) {
        let host = act[0];
        if (!host) { host = document.createElement('td'); host.className = 'rt-act rt-gen'; host.setAttribute('data-l', ''); tr.appendChild(host); }
        if (!host.querySelector('.rt-eye')) {
          const e = document.createElement('button'); e.type = 'button'; e.className = 'rt-eye'; e.title = 'عرض البيانات'; e.innerHTML = '<i class="fas fa-eye"></i>';
          e.addEventListener('click', ev => { ev.stopPropagation(); ev.preventDefault(); pop(tr); });
          const box = host.querySelector('.act') || host; box.insertBefore(e, box.firstChild);
        }
      }
      tr._r1 = tr.innerHTML.length + ':' + [...tr.children].filter(c => c.tagName === 'TD').length;
    });
  }
  function pop(tr) {
    const tds = [...tr.children].filter(c => c.tagName === 'TD');
    const nm = tds.find(td => td.classList.contains('rt-name')) || tds[0];
    const el = document.createElement('div'); el.className = 'rt-pop';
    const items = tds.filter(td => td !== nm && !td.classList.contains('rt-act') && txt(td) && td.getAttribute('data-l') !== '#');
    el.innerHTML = '<div class="rt-card" role="dialog" aria-modal="true"><div class="rt-h"><b></b><button type="button" class="rt-x" aria-label="قفل"><i class="fas fa-xmark"></i></button></div><div class="rt-list"></div><div class="rt-f"></div></div>';
    el.querySelector('.rt-h b').innerHTML = nm ? nm.innerHTML : '';
    const L = el.querySelector('.rt-list');
    items.forEach(td => { const r = document.createElement('div'); r.className = 'rt-i'; const l = td.getAttribute('data-l') || ''; r.innerHTML = (l ? '<span></span>' : '') + '<div></div>'; if (l) r.firstChild.textContent = l; r.lastChild.innerHTML = td.innerHTML; L.appendChild(r); });
    if (!items.length) L.innerHTML = '<div class="rt-i"><div style="color:#777">مفيش بيانات تانية</div></div>';
    const F = el.querySelector('.rt-f');
    tds.filter(td => td.classList.contains('rt-act')).forEach(td => td.querySelectorAll('button,.ic-btn,[onclick],.del').forEach(b => {
      if (b.classList.contains('rt-eye') || b.querySelector('.fa-eye') || b.parentElement.closest('button,.ic-btn,[onclick]') !== null && b.parentElement.closest('td') === td && b.parentElement.closest('button,.ic-btn,[onclick]') !== b) return;
      const c = document.createElement('button'); c.type = 'button';
      const del = b.querySelector('.fa-trash,.fa-trash-can'); c.className = 'rt-fb' + (del ? ' d' : '');
      const bl = document.createElement('span'); bl.textContent = b.title || txt(b) || (del ? 'حذف' : 'تعديل');
      c.innerHTML = b.querySelector('i') ? b.querySelector('i').outerHTML : ''; c.appendChild(bl);
      c.onclick = () => { close(); b.click(); }; F.appendChild(c);
    }));
    // v29: ابعت بيانات الصف في الشات بدوسة
    if (window.ApacheChat) {
      const sh = document.createElement('button'); sh.type = 'button'; sh.className = 'rt-fb';
      sh.innerHTML = '<i class="fas fa-share"></i><span>ابعت في الشات</span>';
      sh.onclick = () => { const t = [txt(nm)].concat(items.map(td => (td.getAttribute('data-l') ? td.getAttribute('data-l') + ': ' : '') + txt(td))).join('\n'); close(); window.ApacheChat.share(t); };
      F.appendChild(sh);
    }
    if (!F.children.length) F.remove();
    const close = () => el.remove();
    el.addEventListener('click', e => { if (e.target === el || e.target.closest('.rt-x')) close(); });
    document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', k); } });
    document.body.appendChild(el);
  }

  // ---------- المراحل: تايم لاين بأرقام ----------
  document.addEventListener('click', e => {
    const st = e.target.closest('.steps-line .st'); if (!st || !mob()) return;
    tip(st, st.dataset.tip || txt(st));
    if (st.dataset.go === 'report') { e.stopImmediatePropagation(); setTimeout(() => { location.href = './shifts.html'; }, 900); }
  }, true);

  // ---------- v30: الفلاتر الكتير (3 أو أكتر) بتتلم في زرار «فلترة» جنب البحث ----------
  function filters() {
    document.querySelectorAll('.tb-row,.gbar,.toolbar,.filters,.f-grid').forEach(C => {
      if (inModal(C) || C.closest('.topbar')) return;
      const sels = [...C.children].filter(x => x.tagName === 'SELECT');
      if (sels.length < 3) return;
      if (!mob()) { C.classList.remove('flt-c', 'flt-open'); if (C._tg) C._tg.style.display = 'none'; return; }
      C.classList.add('flt-c');
      const keep = C.classList.contains('gbar') ? sels[0] : null;
      sels.forEach(x => x.classList.toggle('flt-keep', x === keep));
      let tg = C._tg;
      if (!tg) {
        tg = C._tg = document.createElement('button'); tg.type = 'button'; tg.className = 'flt-tg';
        tg.addEventListener('click', () => { C.classList.toggle('flt-open'); tg.classList.toggle('on', C.classList.contains('flt-open')); });
        const prev = C.previousElementSibling, srch = prev && prev.classList.contains('tb-row') ? prev.querySelector(':scope>.search') : null;
        if (srch) { srch.after(tg); prev.classList.add('has-flt'); } else if (keep) keep.after(tg); else C.before(tg);
        sels.forEach(x => x.addEventListener('change', () => filters()));
      }
      tg.style.display = '';
      const n = sels.filter(x => x !== keep && x.value !== '').length;
      const h = `<i class="fas fa-sliders"></i><span>فلترة</span>${n ? `<em>${n}</em>` : ''}`;
      if (tg._h !== h) { tg._h = h; tg.innerHTML = h; }
    });
  }
  // v44 (السرعة): الجداول اللي اتغيرت بس (مش كل جداول الصفحة مع كل تغيير)
  let FULL = true; const DIRTY = new Set();
  const all = () => {
    strips(); range(); shortBtns(); filters();
    (FULL ? document.querySelectorAll('table.rt') : [...DIRTY].filter(t => t.isConnected && t.classList.contains('rt'))).forEach(rows);
    FULL = false; DIRTY.clear();
  };
  const allFull = () => { FULL = true; all(); };
  const note = (n, isTarget) => {
    if (!n || n.nodeType !== 1) return;
    const t = n.tagName === 'TABLE' ? n : n.closest('table');
    if (t) DIRTY.add(t);
    else if (!isTarget && n.getElementsByTagName) { const ts = n.getElementsByTagName('table'); for (let i = 0; i < ts.length; i++) DIRTY.add(ts[i]); }
  };
  let pend = false;
  const run = () => { if (pend) return; pend = true; requestAnimationFrame(() => { pend = false; all(); }); };
  new MutationObserver(muts => {
    let any = false;
    for (const m of muts) {
      if (m.target.closest && m.target.closest('.ic-strip,.ic-tip,.rt-pop')) continue;
      any = true;
      if (m.type === 'attributes') { if (m.target.tagName === 'TABLE') DIRTY.add(m.target); continue; }   // تغيير شكل صف (زي إظهار المزيد) مش محتاج نعيد الجدول
      note(m.target, true); m.addedNodes.forEach(n => note(n, false));
    }
    if (any) run();
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });
  MQ.addEventListener ? MQ.addEventListener('change', allFull) : MQ.addListener(allFull);
  window.addEventListener('load', allFull); document.addEventListener('DOMContentLoaded', allFull);
  window.addEventListener('scroll', () => { const t = document.querySelector('.ic-tip'); if (t) t.style.display = 'none'; }, { passive: true });
})();

/* v44 — السرعة في التنقل: أول ما تدوس على أي صفحة في القايمة بيبان إنها بتفتح فوراً (شريط تحميل فوق + الزرار بيتعلّم)،
   ولما الماوس يقف على لينك بنجيب بيانات الصفحة دي مقدماً. ولو فيه نسخة جديدة من السيستم اتنزلت بيظهر تنبيه صغير. */
(function () {
  const NAV = '.sidebar a[href], .app-nav a[href], .ic-strip a[href], a.nav-item[href], a.ni[href]';
  const internal = a => { const h = a.getAttribute('href') || ''; if (!h || h[0] === '#' || /^(javascript:|mailto:|tel:)/i.test(h) || a.target === '_blank' || a.hasAttribute('download')) return false; try { const u = new URL(a.href, location.href); return u.origin === location.origin && !/\/download\//.test(u.pathname) && !(u.pathname === location.pathname && u.search === location.search); } catch (e) { return false; } };
  function bar() {
    let b = document.getElementById('navProg');
    if (!b) { b = document.createElement('div'); b.id = 'navProg'; b.style.cssText = 'position:fixed;top:0;right:0;left:0;height:3px;z-index:100000;pointer-events:none;background:linear-gradient(90deg,#FFC72C,#ff8c00);transform-origin:right;transform:scaleX(0);transition:transform 8s cubic-bezier(.1,.7,.2,1);box-shadow:0 0 8px rgba(255,199,44,.6)'; document.body.appendChild(b); }
    b.style.transition = 'none'; b.style.transform = 'scaleX(0)'; b.offsetWidth; b.style.transition = ''; b.style.transform = 'scaleX(.92)';
  }
  document.addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest(NAV); if (!a || !internal(a) || a.hasAttribute('onclick')) return;
    const box = a.closest('.sidebar,.app-nav');
    if (box) { box.querySelectorAll('a.active,a.on').forEach(x => { if (x !== a) x.classList.remove('active', 'on'); }); a.classList.add(box.classList.contains('app-nav') ? 'on' : 'active'); }
    bar();
  }, true);
  // لو رجع للصفحة من زرار الرجوع (الصفحة متخزنة) نشيل الشريط
  window.addEventListener('pageshow', () => { const b = document.getElementById('navProg'); if (b) b.style.transform = 'scaleX(0)'; });
  // بيانات الصفحة قبل ما تدوس (الماوس واقف على اللينك)
  let hv = 0;
  document.addEventListener('mouseover', e => {
    const a = e.target.closest && e.target.closest(NAV); if (!a || !internal(a) || !window.Store || !Store.warm) return;
    clearTimeout(hv); hv = setTimeout(() => Store.warm(a.href), 70);
  }, { passive: true });
  document.addEventListener('mouseout', e => { if (e.target.closest && e.target.closest(NAV)) clearTimeout(hv); }, { passive: true });
  // نسخة جديدة من السيستم
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
    if (!e.data || e.data.t !== 'apache-updated' || document.getElementById('updBar')) return;
    const d = document.createElement('div'); d.id = 'updBar';
    d.style.cssText = 'position:fixed;bottom:calc(76px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);z-index:99999;background:#141414;border:1px solid rgba(255,199,44,.5);color:#eee;border-radius:30px;padding:8px 8px 8px 14px;display:flex;gap:10px;align-items:center;font:700 .78rem Cairo,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.5);max-width:92vw';
    d.innerHTML = '<i class="fas fa-rotate" style="color:#FFC72C"></i><span>فيه تحديث جديد للسيستم</span><button type="button" style="background:#FFC72C;color:#000;border:0;border-radius:20px;padding:6px 14px;font:900 .75rem Cairo,sans-serif;cursor:pointer">تحديث</button><button type="button" aria-label="قفل" style="background:none;border:0;color:#888;cursor:pointer;padding:0 6px">✕</button>';
    d.children[2].onclick = () => location.reload(); d.children[3].onclick = () => d.remove();
    document.body.appendChild(d);
  });
})();
