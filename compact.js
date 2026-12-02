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

/* v21 — على الموبايل/التابلت: شريط تنقل تحت زي الأبلكيشن + تثبيت السيستم كأبلكيشن (PWA) */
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

  // ---------- تثبيت كأبلكيشن ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => { }));
  }
  let deferred = null;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; setupInstall(); });
  window.addEventListener('appinstalled', () => { deferred = null; document.querySelectorAll('.app-install').forEach(x => x.remove()); });
  function setupInstall() {
    // v25: زرار التثبيت بيودّي لصفحة التثبيت الاحترافية (فيها زرار بضغطة واحدة + الخطوات)
    const sb = document.getElementById('sidebar');
    if (!sb || standalone() || sb.querySelector('.app-install')) return;
    const a = document.createElement('a');
    a.href = './install.html'; a.className = 'nav-item v-ok app-install';
    a.innerHTML = '<i class="fas fa-download"></i><span>ثبّت البرنامج على جهازك</span>';
    const out = sb.querySelector('a.nav-item[onclick*="logout"]');
    out ? sb.insertBefore(a, out) : sb.appendChild(a);
  }
  // ---------- v23: اسم المطور تحت كل صفحة ----------
  const DEV = 'Eng_Saad_Elmrjawi', DEV_TEL = '+201001190450';
  function credit() {
    if (document.querySelector('.dev-credit')) return;
    document.querySelectorAll('footer span, .footer span').forEach(s => { if (/الإصدار/.test(s.textContent)) s.textContent = 'الإصدار 28'; });
    const d = document.createElement('div');
    d.className = 'dev-credit';
    d.innerHTML = `<i class="fas fa-code"></i><span>تصميم وتطوير</span><b dir="ltr">${DEV}</b><span>·</span><a href="tel:${DEV_TEL}" dir="ltr">${DEV_TEL}</a>`;
    const lf = document.getElementById('loginForm');
    const host = document.querySelector('.main') || (lf && lf.parentElement) || document.body;
    if (!document.getElementById('sidebar')) {
      d.classList.add('login-credit');
      if (lf && !standalone() && !/ApacheApp|Electron/.test(navigator.userAgent)) { const ins = document.createElement('a'); ins.href = './install.html'; ins.className = 'login-install'; ins.innerHTML = '<i class="fas fa-download"></i> ثبّت البرنامج على جهازك'; lf.after(ins); }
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
    ['fa-file-excel', 'تصدير وطباعة وتثبيت', 'أي جدول تقدر تصدّره إكسيل أو تطبعه. ولو لسه ما ثبّتش البرنامج، دوس «ثبّت البرنامج على جهازك» من القايمة.'],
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
  const isAct = td => !txt(td) && td.querySelector('i') && td.querySelector('button,.ic-btn,[onclick],a,.del');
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
      c.innerHTML = (b.querySelector('i') ? b.querySelector('i').outerHTML : '') + '<span>' + (b.title || (del ? 'حذف' : 'تعديل')) + '</span>';
      c.onclick = () => { close(); b.click(); }; F.appendChild(c);
    }));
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

  const all = () => { strips(); range(); shortBtns(); document.querySelectorAll('table.rt').forEach(rows); };
  let pend = false;
  const run = () => { if (pend) return; pend = true; requestAnimationFrame(() => { pend = false; all(); }); };
  new MutationObserver(muts => { if (muts.some(m => !(m.target.closest && m.target.closest('.ic-strip,.ic-tip,.rt-pop')))) run(); })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });
  MQ.addEventListener ? MQ.addEventListener('change', all) : MQ.addListener(all);
  window.addEventListener('load', all); document.addEventListener('DOMContentLoaded', all);
  window.addEventListener('scroll', () => { const t = document.querySelector('.ic-tip'); if (t) t.style.display = 'none'; }, { passive: true });
})();
