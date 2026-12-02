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
  // v21: أي جدول فيه أكتر من 10 أسماء بيظهر أول 10 وتحته «إظهار المزيد» (الجداول اللي ليها زرار خاص بيها عليها data-pg="own")
  const PG = 10;
  function pager(t) {
    if (t.dataset.pg === 'own' || t.closest('[data-pg="own"]')) return;
    const tb = t.tBodies[0]; if (!tb) return;
    const first = tb.rows[0];
    if (t._pgFirst !== first) { t._pgFirst = first; t._pgLim = PG; } // الجدول اتعمل من جديد (تاب تاني / فلتر) → نرجع لأول 10
    const rows = [...tb.rows].filter(r => !(r.style.display === 'none'));
    const lim = t._pgLim || PG;
    rows.forEach((r, i) => r.classList.toggle('pg-h', i >= lim));
    const host = t.closest('.tbl-wrap,.table-wrap,.tw,.f-scroll,.an-scroll,.day-tbl') || t;
    let box = host.nextElementSibling && host.nextElementSibling.classList.contains('pg-more') ? host.nextElementSibling : null;
    const left = rows.length - lim;
    if (rows.length <= PG) { if (box) box.remove(); return; }
    if (!box) { box = document.createElement('div'); box.className = 'pg-more'; host.after(box); }
    box._t = t;
    const sig = rows.length + '|' + lim;
    if (box._sig === sig) return; box._sig = sig;
    box.innerHTML = (left > 0 ? `<button type="button" data-a="more"><i class="fas fa-chevron-down"></i> إظهار المزيد (${Math.min(PG, left)})</button>` : '')
      + (lim > PG ? '<button type="button" class="ghost" data-a="less"><i class="fas fa-chevron-up"></i> إظهار أقل</button>' : '')
      + `<small>ظاهر ${Math.min(lim, rows.length)} من ${rows.length}</small>`;
    box.onclick = e => { const b = e.target.closest('button'); if (!b) return; const T = box._t;
      T._pgLim = b.dataset.a === 'more' ? (T._pgLim || PG) + PG : PG; box._sig = ''; pager(T);
      if (b.dataset.a === 'less') host.scrollIntoView({ block: 'nearest' }); };
  }
  const all = () => {
    document.querySelectorAll('.pg-more').forEach(b => { if (!b._t || !b._t.isConnected) b.remove(); });
    document.querySelectorAll('table').forEach(t => { label(t); pager(t); }); fitAll();
  };
  let pend = false;
  const run = () => { if (pend) return; pend = true; requestAnimationFrame(() => { pend = false; all(); }); };
  new MutationObserver(run).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', all);
})();

/* v21 — على الموبايل/التابلت: شريط تنقل تحت زي الأبلكيشن + تسطيب السيستم كأبلكيشن (PWA) */
(function () {
  const ITEMS = [
    ['dashboard.html', 'fa-chart-pie', 'الرئيسية'],
    ['couriers.html', 'fa-sitemap', 'طلبات'],
    ['shifts.html', 'fa-file-lines', 'السحبة'],
    ['supervisors.html', 'fa-ranking-star', 'الأداء'],
    ['month-targets.html', 'fa-bullseye', 'التارجت'],
  ];
  const page = () => (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  // الصنف ده بيظهر للمستخدم؟ (المشاهد مثلاً مش بيشوف كل الصفحات) — بنقرا ده من القائمة الجانبية نفسها
  function allowed(href) {
    const a = document.querySelector('.sidebar a.nav-item[href$="' + href + '"]');
    return a && getComputedStyle(a).display !== 'none';
  }
  function openMore(e) {
    if (e) e.preventDefault();
    if (typeof window.toggleSidebar === 'function') window.toggleSidebar();
    else { const sb = document.getElementById('sidebar'); sb && sb.classList.toggle('open'); }
  }
  let sig = '';
  function build() {
    if (!document.getElementById('sidebar')) return; // صفحة الدخول ملهاش شريط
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

  // ---------- تسطيب كأبلكيشن ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => { }));
  }
  let deferred = null;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; setupInstall(); });
  window.addEventListener('appinstalled', () => { deferred = null; document.querySelectorAll('.app-install').forEach(x => x.remove()); });
  function setupInstall() {
    // v25: زرار التسطيب بيودّي لصفحة التسطيب الاحترافية (فيها زرار بضغطة واحدة + الخطوات)
    const sb = document.getElementById('sidebar');
    if (!sb || standalone() || sb.querySelector('.app-install')) return;
    const a = document.createElement('a');
    a.href = './install.html'; a.className = 'nav-item v-ok app-install';
    a.innerHTML = '<i class="fas fa-download"></i><span>سطّب البرنامج على جهازك</span>';
    const out = sb.querySelector('a.nav-item[onclick*="logout"]');
    out ? sb.insertBefore(a, out) : sb.appendChild(a);
  }
  // ---------- v23: اسم المطور تحت كل صفحة ----------
  const DEV = 'Eng_Saad_Elmrjawi', DEV_TEL = '+201001190450';
  function credit() {
    if (document.querySelector('.dev-credit')) return;
    document.querySelectorAll('footer span, .footer span').forEach(s => { if (/الإصدار/.test(s.textContent)) s.textContent = 'الإصدار 27'; });
    const d = document.createElement('div');
    d.className = 'dev-credit';
    d.innerHTML = `<i class="fas fa-code"></i><span>تصميم وتطوير</span><b dir="ltr">${DEV}</b><span>·</span><a href="tel:${DEV_TEL}" dir="ltr">${DEV_TEL}</a>`;
    const lf = document.getElementById('loginForm');
    const host = document.querySelector('.main') || (lf && lf.parentElement) || document.body;
    if (!document.getElementById('sidebar')) {
      d.classList.add('login-credit');
      if (lf && !standalone() && !/ApacheApp|Electron/.test(navigator.userAgent)) { const ins = document.createElement('a'); ins.href = './install.html'; ins.className = 'login-install'; ins.innerHTML = '<i class="fas fa-download"></i> سطّب البرنامج على جهازك'; lf.after(ins); }
    }
    host.appendChild(d);
    const lc = document.querySelector('.loader-content');
    if (lc && !lc.querySelector('.dev-credit')) { const l = d.cloneNode(true); l.className = 'dev-credit loader-credit'; lc.appendChild(l); }
  }
  const ready = () => { build(); setupInstall(); credit(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();

/* v25 — جولة تعريفية أول مرة حد يفتح السيستم (بتظهر مرة واحدة على الجهاز، وتقدر تشوفها تاني من القايمة) */
(function () {
  const KEY = 'apache_tour_v25';
  const SLIDES = [
    ['img', 'أهلاً بيك في أباتشي', 'السيستم ده بيجمع كل حاجة عن المناديب والمشرفين والسحبة والتارجت في مكان واحد. خلّينا نوريك أهم الحاجات في أقل من دقيقة.'],
    ['fa-compass', 'التنقل بين الصفحات', 'من القايمة الجانبية على الكمبيوتر، أو الشريط اللي تحت على الموبايل، بتروح لـ: الرئيسية، طلبات، السحبة، الأداء، والتارجت.'],
    ['fa-file-arrow-up', 'السحبة كل يوم', 'كل يوم أو يومين ارفع ملف أداء طلبات من صفحة «السحبة» ← «إضافة سحبة». السيستم بيعرف التاريخ لوحده، وبينبّهك على أي مندوب مش متسجل.'],
    ['fa-bullseye', 'التارجت والأداء', 'في «التارجت» بتحط الساعات والبونص لكل جهة، وفي «الأداء» بتشوف مين محقق ومين متأخر. وتحت كل رسم فيه شرح بسيط.'],
    ['fa-file-excel', 'تصدير وطباعة وتسطيب', 'أي جدول تقدر تصدّره إكسيل أو تطبعه. ولو لسه مسطّبتش البرنامج، دوس «سطّب البرنامج على جهازك» من القايمة.'],
  ];
  function open() {
    if (document.querySelector('.tour')) return;
    let i = 0;
    const el = document.createElement('div'); el.className = 'tour';
    el.innerHTML = '<div class="tour-card" role="dialog" aria-modal="true"><button class="tour-x" aria-label="تخطي">تخطي</button><div class="tour-ic"></div><h3></h3><p></p><div class="tour-dots"></div><div class="tour-act"><button class="tour-prev">السابق</button><button class="tour-next"></button></div><div class="tour-dev">تصميم وتطوير <b dir="ltr">Eng_Saad_Elmrjawi</b></div></div>';
    document.body.appendChild(el);
    const $ = s => el.querySelector(s);
    $('.tour-dots').innerHTML = SLIDES.map(() => '<i></i>').join('');
    const done = () => { try { localStorage.setItem(KEY, '1'); } catch (e) { } el.classList.remove('on'); setTimeout(() => el.remove(), 250); };
    const draw = () => {
      const [ic, t, d] = SLIDES[i];
      $('.tour-ic').innerHTML = ic === 'img' ? '<img src="./assets/apache.png" alt="Apache">' : `<i class="fas ${ic}"></i>`;
      $('.tour-ic').classList.toggle('logo', ic === 'img');
      $('h3').textContent = t; $('p').textContent = d;
      el.querySelectorAll('.tour-dots i').forEach((x, k) => x.classList.toggle('on', k === i));
      $('.tour-prev').style.display = i ? '' : 'none';
      $('.tour-next').textContent = i === SLIDES.length - 1 ? 'يلا نبدأ' : 'التالي';
    };
    $('.tour-next').onclick = () => { if (i < SLIDES.length - 1) { i++; draw(); } else done(); };
    $('.tour-prev').onclick = () => { if (i) { i--; draw(); } };
    $('.tour-x').onclick = done;
    el.addEventListener('keydown', e => { if (e.key === 'Escape') done(); });
    draw(); requestAnimationFrame(() => el.classList.add('on')); $('.tour-next').focus();
  }
  window.apacheTour = open;
  function init() {
    const sb = document.getElementById('sidebar'); if (!sb) return; // بس بعد تسجيل الدخول
    if (!sb.querySelector('.app-tour')) {
      const a = document.createElement('a'); a.href = '#'; a.className = 'nav-item v-ok app-tour';
      a.innerHTML = '<i class="fas fa-circle-question"></i><span>جولة تعريفية</span>';
      a.onclick = e => { e.preventDefault(); if (typeof window.toggleSidebar === 'function' && sb.classList.contains('open')) window.toggleSidebar(); open(); };
      const out = sb.querySelector('a.nav-item[onclick*="logout"]'); out ? sb.insertBefore(a, out) : sb.appendChild(a);
    }
    let seen = '1'; try { seen = localStorage.getItem(KEY); } catch (e) { }
    if (!seen && /dashboard\.html$/i.test(location.pathname)) setTimeout(open, 900);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();

/* v26 — على الموبايل: التابات الكتير بتبقى زرار واحد مرتب بيفتح قايمة من تحت (بدل صفوف أزرار مش متساوية) */
(function () {
  const MQ = matchMedia('(max-width:700px)');
  const SEL = '.otabs.tabs-wrap,.tabs.tabs-wrap,.ptabs.tabs-wrap';
  const items = bar => [...bar.children].filter(c => c.offsetParent !== null || c.dataset.tpHidden === '1').filter(c => getComputedStyle(c).display !== 'none' || c.dataset.tpHidden === '1');
  const active = bar => [...bar.children].find(c => c.classList.contains('on') || c.classList.contains('active') || c.getAttribute('aria-selected') === 'true') || bar.children[0];
  function closeSheet() { const s = document.querySelector('.tp-sheet'); if (s) { s.classList.remove('on'); setTimeout(() => s.remove(), 200); } }
  function openSheet(bar) {
    closeSheet();
    const s = document.createElement('div'); s.className = 'tp-sheet';
    const cur = active(bar);
    const list = [...bar.children].filter(c => c.style.display !== 'none');
    s.innerHTML = '<div class="tp-box"><div class="tp-grab"></div><div class="tp-list"></div></div>';
    const L = s.querySelector('.tp-list');
    list.forEach(c => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'tp-item' + (c === cur ? ' on' : '');
      b.innerHTML = c.innerHTML; b.onclick = () => { closeSheet(); c.click(); };
      L.appendChild(b);
    });
    s.addEventListener('click', e => { if (e.target === s) closeSheet(); });
    document.body.appendChild(s); requestAnimationFrame(() => s.classList.add('on'));
  }
  function sync(bar) {
    let btn = bar.previousElementSibling && bar.previousElementSibling.classList.contains('tp-btn') ? bar.previousElementSibling : null;
    const n = [...bar.children].filter(c => c.style.display !== 'none').length;
    const use = MQ.matches && n > 4 && bar.offsetParent !== null || (btn && MQ.matches && n > 4 && bar.classList.contains('tp-off'));
    if (!use) { if (btn) btn.remove(); bar.classList.remove('tp-off'); return; }
    if (!btn) { btn = document.createElement('button'); btn.type = 'button'; btn.className = 'tp-btn'; bar.before(btn); btn.onclick = () => openSheet(bar); }
    bar.classList.add('tp-off');
    const cur = active(bar); const html = (cur ? cur.innerHTML : '') + '<i class="fas fa-chevron-down tp-caret"></i>';
    if (btn._h !== html) { btn._h = html; btn.innerHTML = html; }
  }
  const all = () => document.querySelectorAll(SEL).forEach(sync);
  let pend = false;
  const run = () => { if (pend) return; pend = true; setTimeout(() => { pend = false; all(); }, 60); };
  new MutationObserver(muts => { if (muts.some(m => !(m.target.closest && m.target.closest('.tp-btn,.tp-sheet')))) run(); }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });
  MQ.addEventListener ? MQ.addEventListener('change', all) : MQ.addListener(all);
  window.addEventListener('load', all); document.addEventListener('DOMContentLoaded', all);
})();
