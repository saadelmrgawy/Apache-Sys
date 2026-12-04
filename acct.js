/* v43 — حسابي في كل الأنظمة:
   - أول دخول (أو بعد ما المدير يعمل باسورد جديد): رسالة إجبارية تغيّر فيها الباسورد (واسم المستخدم لو حابب)
   - «حسابي»: أي حد يغيّر اسم المستخدم والباسورد بتوعه في أي وقت (وبيتسجل في سجل العمليات)
   - نص رسالة اليوزر والباسورد الرسمي (واتساب) — واحد لكل الأنظمة */
(function () {
  if (window.ApacheAccount) return;
  const API = window.APACHE_API_URL || 'https://vapzbbivmambpfqbeavg.supabase.co/functions/v1/api';
  const SITE = 'https://apache-system.vercel.app/';
  const tok = () => { try { return sessionStorage.getItem('apache_hr_token') || ''; } catch (e) { return ''; } };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function call(method, path, data) {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ method, path, data: data || {}, token: tok() }) });
    const j = await r.json().catch(() => ({ error: 'السيرفر مردّش' }));
    if (!j.ok) throw new Error(j.error || 'حصلت مشكلة');
    return j.result;
  }
  const enc = new TextEncoder(), hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  async function hashPw(p) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey('raw', enc.encode(String(p)), 'PBKDF2', false, ['deriveBits']);
    return hex(salt) + ':' + hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, key, 256));
  }

  function welcomeText(name, username, password) {
    return `السلام عليكم ورحمة الله وبركاته\n` +
      `أهلاً بيك يا ${name || username} في منظومة أباتشي الإلكترونية 🌟\n` +
      `(إدارة شركة طلبات — شركة أباتشي)\n\n` +
      `━━━━━━━━━━━━━━\n` +
      `🔐 بيانات دخولك\n` +
      `👤 اسم المستخدم: ${username}\n` +
      `🔑 كلمة المرور المؤقتة: ${password}\n` +
      `🌐 رابط الدخول: ${SITE}\n` +
      `📱 تنزيل الأبلكيشن: ${SITE}install.html\n` +
      `━━━━━━━━━━━━━━\n\n` +
      `⚠️ تعليمات مهمة:\n` +
      `1️⃣ أول ما تدخل، السيستم هيطلب منك تغيّر كلمة المرور — اختار كلمة سر قوية وخاصة بيك.\n` +
      `2️⃣ تقدر تغيّر اسم المستخدم وكلمة المرور في أي وقت من «حسابي».\n` +
      `3️⃣ البيانات دي شخصية وممنوع مشاركتها مع أي حد، وكل عملية على السيستم بتتسجل باسمك.\n` +
      `4️⃣ لو قابلتك أي مشكلة كلّم مدير النظام.\n\n` +
      `مع خالص التحيات،\n` +
      `▫️ مدير النظام: م. سعد المرجاوي\n` +
      `▫️ رئيس مجلس الإدارة: مستر محمود محمد نصار\n` +
      `▫️ نائب رئيس مجلس الإدارة: أ. أحمد كمال خليفة\n` +
      `شركة أباتشي 🟡`;
  }

  /* ---------- النافذة ---------- */
  function css() {
    if (document.getElementById('acct-css')) return;
    const s = document.createElement('style'); s.id = 'acct-css';
    s.textContent = `.acct-ov{position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.78);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;font-family:'Cairo',sans-serif;direction:rtl}
.acct-box{width:100%;max-width:420px;background:#121212;border:1px solid #2a2a2a;border-radius:18px;padding:20px;color:#eee;box-shadow:0 20px 60px rgba(0,0,0,.6)}
.acct-box h3{margin:0 0 4px;font-size:1.05rem;font-weight:900;display:flex;align-items:center;gap:8px}.acct-box h3 i{color:#FFC72C}
.acct-box p{margin:0 0 14px;color:#9a9a9a;font-size:.78rem;line-height:1.7}
.acct-box label{display:block;font-size:.72rem;color:#bbb;font-weight:700;margin:10px 0 5px}
.acct-box input{width:100%;box-sizing:border-box;background:#0a0a0a;border:1px solid #2f2f2f;border-radius:11px;color:#fff;padding:10px 12px;font:inherit;font-size:.85rem;outline:none}
.acct-box input:focus{border-color:#FFC72C}
.acct-box .row{display:flex;gap:8px;margin-top:16px}.acct-box button{flex:1;border:0;border-radius:11px;padding:11px;font:inherit;font-weight:800;cursor:pointer;font-size:.85rem}
.acct-box .ok{background:#FFC72C;color:#111}.acct-box .no{background:#1f1f1f;color:#ddd;border:1px solid #2f2f2f}
.acct-box .msg{min-height:18px;font-size:.74rem;margin-top:8px;color:#f87171;font-weight:700}.acct-box .msg.g{color:#34d399}
.acct-box .warn{background:rgba(255,199,44,.1);border:1px solid rgba(255,199,44,.35);color:#fde68a;border-radius:11px;padding:9px 11px;font-size:.75rem;font-weight:700;margin-bottom:6px}
.acct-box small{display:block;color:#777;font-size:.66rem;margin-top:4px}`;
    document.head.appendChild(s);
  }
  async function open(force, nidOnly) {
    if (!tok() || document.querySelector('.acct-ov')) return;
    css();
    let st = {};
    try { st = await call('GET', '/api/mystate'); keep(st); } catch (e) { st = { username: '' }; }
    if (nidOnly) return openNid(st);
    const ov = document.createElement('div'); ov.className = 'acct-ov';
    ov.innerHTML = `<div class="acct-box" role="dialog" aria-modal="true">
      <h3><i class="fas fa-user-shield"></i> ${force ? 'غيّر كلمة المرور الأول' : 'حسابي — اسم المستخدم والباسورد'}</h3>
      ${force ? '<div class="warn">انت داخل بكلمة مرور مؤقتة (رقم موبايلك). لازم تختار كلمة مرور جديدة خاصة بيك عشان تكمّل.</div>' : ''}
      <p>${force ? 'وتقدر كمان تغيّر اسم المستخدم لو حابب.' : 'غيّر اللي انت عاوزه وسيب الباقي زي ما هو. أي تغيير بيتسجل في سجل العمليات.'}</p>
      <label>اسم المستخدم</label><input id="acU" dir="ltr" autocomplete="username" value="${esc(st.username || '')}">
      <label>كلمة المرور الجديدة ${force ? '' : '(سيبها فاضية لو مش عاوز تغيّرها)'}</label><input id="acP" type="password" dir="ltr" autocomplete="new-password" placeholder="6 حروف أو أرقام على الأقل">
      <label>اكتبها تاني</label><input id="acP2" type="password" dir="ltr" autocomplete="new-password">
      <small>متستخدمش رقم موبايلك أو اسمك ككلمة مرور.</small>
      ${st.needNid ? '<label>الرقم القومي (14 رقم) — إجباري</label><input id="acN" dir="ltr" inputmode="numeric" maxlength="14" autocomplete="off" placeholder="2xxxxxxxxxxxxx"><small>بيتطلب منك لو نسيت الباسورد عشان تغيّره بنفسك من صفحة الدخول.</small>' : (st.hasNid ? '<small style="color:#34d399">✓ الرقم القومي متسجل — تقدر تسترجع الباسورد بيه لو نسيته.</small>' : '')}
      <div class="msg" id="acM"></div>
      ${force ? '' : '<div id="acBio"></div>'}
      <div class="row"><button class="ok" id="acOk">حفظ</button>${force ? '<button class="no" id="acOut">خروج</button>' : '<button class="no" id="acNo">إلغاء</button>'}</div></div>`;
    document.body.appendChild(ov);
    const $ = id => ov.querySelector('#' + id), msg = (t, g) => { $('acM').textContent = t; $('acM').className = 'msg' + (g ? ' g' : ''); };
    if ($('acNo')) $('acNo').onclick = () => ov.remove();
    if ($('acBio')) bioRow($('acBio'), st.username, msg);
    if ($('acOut')) $('acOut').onclick = async () => { try { await call('POST', '/api/logout'); } catch (e) {} try { sessionStorage.clear(); } catch (e) {} location.href = (window.APP_BASE || './') + 'index.html'; };
    $('acOk').onclick = async () => {
      const u = $('acU').value.trim(), p = $('acP').value, p2 = $('acP2').value, body = {};
      if (!u) return msg('اكتب اسم المستخدم');
      if (u !== st.username) body.username = u;
      if (force && !p) return msg('اختار كلمة مرور جديدة');
      if (p) {
        if (p.length < 6) return msg('كلمة المرور لازم 6 حروف أو أرقام على الأقل');
        if (p !== p2) return msg('كلمتين المرور مش زي بعض');
        if (st.phone && p.replace(/\D/g, '') && st.phone.replace(/\D/g, '').endsWith(p.replace(/\D/g, '').replace(/^0/, ''))) return msg('متستخدمش رقم موبايلك — اختار كلمة مرور تانية');
        msg('ثانية واحدة...', true);
        body.passHash = await hashPw(p); body.passPlain = p;
      }
      if ($('acN')) { const n = nidVal($('acN').value); if (!/^[23]\d{13}$/.test(n)) return msg('اكتب الرقم القومي صح (14 رقم)'); body.nationalId = n; }
      if (!body.username && !body.passHash && !body.nationalId) return msg('مفيش حاجة اتغيرت');
      $('acOk').disabled = true;
      try {
        const r = await call('POST', '/api/mycred', body);
        try { sessionStorage.setItem('apache_mc_ok', tok().slice(0, 16)); ['apache_hr_me', 'apache_hr_session'].forEach(k => { const v = JSON.parse(sessionStorage.getItem(k) || 'null'); if (v && v.user) { v.user.username = r.username; delete v.user.mustChange; sessionStorage.setItem(k, JSON.stringify(v)); } }); } catch (e) {}
        if (body.nationalId) { st.needNid = false; st.hasNid = true; keep(st); }
        msg('اتحفظ ✓' + (body.username ? ' — اسم المستخدم الجديد: ' + r.username : ''), true);
        setTimeout(() => ov.remove(), 1400);
      } catch (e) { $('acOk').disabled = false; msg(e.message); }
    };
  }
  // v45: الرقم القومي إجباري لأي حد مالوش رقم قومي (لا في حسابه ولا في ملفه في الموارد البشرية)
  const nidVal = v => String(v || '').replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, '');
  function openNid(st) {
    const ov = document.createElement('div'); ov.className = 'acct-ov';
    ov.innerHTML = `<div class="acct-box" role="dialog" aria-modal="true">
      <h3><i class="fas fa-id-card"></i> سجّل رقمك القومي</h3>
      <div class="warn">لازم تسجّل رقمك القومي مرة واحدة عشان تكمّل.</div>
      <p>لو نسيت الباسورد في أي وقت، بتغيّره بنفسك من صفحة الدخول باسم المستخدم + الرقم القومي. محدش بيشوفه غير مدير النظام.</p>
      <label>الرقم القومي (14 رقم)</label><input id="acN" dir="ltr" inputmode="numeric" maxlength="14" autocomplete="off" placeholder="2xxxxxxxxxxxxx">
      <div class="msg" id="acM"></div>
      <div class="row"><button class="ok" id="acOk">حفظ</button><button class="no" id="acOut">خروج</button></div></div>`;
    document.body.appendChild(ov);
    const $ = id => ov.querySelector('#' + id), msg = (t, g) => { $('acM').textContent = t; $('acM').className = 'msg' + (g ? ' g' : ''); };
    $('acOut').onclick = async () => { try { await call('POST', '/api/logout'); } catch (e) {} try { sessionStorage.clear(); } catch (e) {} location.href = (window.APP_BASE || './') + 'index.html'; };
    $('acN').focus();
    $('acOk').onclick = async () => {
      const n = nidVal($('acN').value);
      if (!/^[23]\d{13}$/.test(n)) return msg('اكتب الرقم القومي صح (14 رقم بيبدأ بـ 2 أو 3)');
      $('acOk').disabled = true;
      try { await call('POST', '/api/mycred', { nationalId: n }); st.needNid = false; st.hasNid = true; keep(st); msg('اتسجل ✓ شكراً', true); setTimeout(() => ov.remove(), 1100); }
      catch (e) { $('acOk').disabled = false; msg(e.message); }
    };
  }
  // v45: الدخول بالبصمة / الوش على الجهاز ده
  function loadPK() {
    if (window.ApachePK) return Promise.resolve(window.ApachePK);
    return new Promise(res => { const s = document.createElement('script'); s.src = (window.APP_BASE || './') + 'passkey.js?v=45'; s.onload = () => res(window.ApachePK); s.onerror = () => res(null); document.head.appendChild(s); });
  }
  async function bioRow(box, username, msg) {
    const PK = await loadPK(); if (!PK || !username || !await PK.supported()) return;
    const draw = () => {
      const on = !!PK.credOf(username);
      box.innerHTML = `<div class="warn" style="display:flex;align-items:center;gap:8px;background:rgba(52,211,153,.08);border-color:rgba(52,211,153,.35);color:#a7f3d0;margin-top:10px"><i class="fas fa-fingerprint" style="font-size:1.2rem"></i><span style="flex:1">${on ? 'الدخول بالبصمة / الوش متفعّل على الجهاز ده' : 'ادخل بالبصمة أو الوش بدل الباسورد على الجهاز ده'}</span><button type="button" id="acBioB" style="flex:none;padding:7px 12px;border-radius:9px;border:0;font:inherit;font-weight:800;cursor:pointer;background:${on ? '#1f1f1f;color:#f87171' : '#34d399;color:#062'}">${on ? 'إلغاء' : 'فعّل'}</button></div>`;
      if (!on) PK.prep('reg').catch(() => {});
      box.querySelector('#acBioB').onclick = async () => {
        try {
          if (on) { await PK.remove(username); msg('اتلغى الدخول بالبصمة على الجهاز ده', true); }
          else { await PK.register(username); msg('اتفعّل الدخول بالبصمة ✓', true); }
        } catch (e) { msg(e.message); }
        draw();
      };
    };
    draw();
  }
  const SK = 'apache_mc_st';
  function keep(st) { try { sessionStorage.setItem(SK, JSON.stringify({ t: tok().slice(0, 16), role: st.role || (st.user && st.user.role) || '', needNid: !!st.needNid, hasNid: !!st.hasNid })); } catch (e) {} }
  function kept() { try { const v = JSON.parse(sessionStorage.getItem(SK) || 'null'); return v && v.t === tok().slice(0, 16) ? v : null; } catch (e) { return null; } }
  // أول ما يدخل: لو لازم يغيّر الباسورد أو يسجّل رقمه القومي
  async function check() {
    const t = tok(); if (!t || /(^|\/)index\.html?$|\/$/.test(location.pathname) && document.getElementById('loginForm')) return;
    let k = kept();
    if (k && (sessionStorage.getItem('apache_mc_ok') === t.slice(0, 16))) { tidy(k.role); if (k.needNid) open(false, true); return; }
    try {
      const st = await call('GET', '/api/mystate'); keep(st); tidy(st.role || (st.user && st.user.role));
      if (st.mustChange) open(true); else { sessionStorage.setItem('apache_mc_ok', t.slice(0, 16)); if (st.needNid) open(false, true); }
    } catch (e) {}
  }
  // v45: من غير تكرار — المدير عنده «الإعدادات» (فيها حسابه)، وأي حد تاني عنده «حسابي» بس
  let ROLE = '';
  function tidy(role) {
    ROLE = role || ''; if (!ROLE) return;
    const sb = document.querySelector('#sidebar, .sidebar'); if (!sb) return;
    if (ROLE === 'admin') { sb.querySelectorAll('.acct-link').forEach(a => a.remove()); return; }
    navItem();
    if (!/\/(hr|fin|recruit)\//.test(location.pathname)) {   // إعدادات التشغيل = حسابي بس لغير المدير
      document.querySelectorAll('a.nav-item[href="./settings.html"], a.ni[href="./settings.html"], .icon-btn[onclick*="settings.html"]').forEach(a => { a.style.display = 'none'; a.classList.add('acct-dup'); });
    }
  }
  // «حسابي» في القائمة الجانبية لكل نظام
  function navItem() {
    const sb = document.querySelector('#sidebar, .sidebar'); if (!sb || sb.querySelector('.acct-link') || !ROLE || ROLE === 'admin') return;
    const a = document.createElement('a'); a.href = '#'; a.className = (sb.querySelector('a.ni') && !sb.querySelector('a.nav-item') ? 'ni' : 'nav-item') + ' v-ok acct-link';
    a.innerHTML = '<i class="fas fa-user-lock"></i><span>حسابي</span>';
    a.onclick = e => { e.preventDefault(); open(false); };
    const out = sb.querySelector('a[onclick*="logout"], a[href*="logout"], #logoutBtn, .logout');
    out && out.parentElement === sb ? sb.insertBefore(a, out) : (sb.querySelector('nav') || sb).appendChild(a);
  }
  window.ApacheAccount = { open, welcomeText, hashPw, SITE, bioRow };
  const go = () => { check(); setTimeout(() => tidy(ROLE), 1500); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();
