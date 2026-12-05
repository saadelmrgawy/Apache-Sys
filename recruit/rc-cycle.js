/* rc-cycle.js (v48) — دورة الترشيح الجديدة: أزرار كل مرحلة
   الحضور (حضر / محضرش + السبب) ← مكالمة تأكيد 1 ← الاستلام عند المشرف الماسك الزون (استلم / مستلمش + السبب)
   ← مكالمة تأكيد 2 ← مرحلة التعيين (زرار «ربط» بالإيدي اللي ظهر في السحبة من غير بيانات) ← المناديب في إدارة طلبات.
   بيتحمّل بعد rc.js وبيستبدل RC.acts بس. */
(function () {
  if (!window.RC) return;
  const RC = window.RC;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // أسماء المراحل الجديدة
  const LBL = { ps1: 'مكالمة تأكيد 1', ho: 'الاستلام (المشرف)', ps2: 'مكالمة تأكيد 2', done: 'التعيين — مستني ربط ID' };
  try { if (RC.ST) Object.keys(LBL).forEach(k => { if (RC.ST[k] && typeof RC.ST[k] === 'object') RC.ST[k].l = LBL[k]; }); } catch (e) {}

  // نحتفظ بدوال إعادة التحميل اللي الصفحة بتسجلها
  const CBS = [], oldOn = RC.onAct;
  RC.onAct = f => { CBS.push(f); try { return oldOn && oldOn.call(RC, f); } catch (e) {} };
  const reload = () => CBS.forEach(f => { try { f(); } catch (e) {} });

  const role = () => (RC.B && RC.B.me && RC.B.me.r) || '';
  const boss = () => ['admin', 'mgr'].includes(role());
  const today = () => (RC.B && RC.B.today) || new Date().toISOString().slice(0, 10);
  const find = id => (window.RC_FIND && window.RC_FIND(id)) || null;
  const B = (a, id, ic, t, cls) => `<button type="button" class="ic-btn rcx ${cls || ''}" data-rcx="${a}" data-id="${id}" title="${esc(t)}"><i class="fas ${ic}"></i><span class="rcx-t">${esc(t)}</span></button>`;

  RC.acts = function (c) {
    const r = role(), b = boss(), h = [];
    if (!c) return '';
    if (c.stage === 'att' && (b || r === 'prep') && String(c.attDate || '') <= today()) { h.push(B('att1', c.id, 'fa-check', 'حضر', 'ok')); h.push(B('att0', c.id, 'fa-xmark', 'محضرش', 'no')); }
    if (c.stage === 'ps1' && (b || r === 'comm')) { h.push(B('ps1ok', c.id, 'fa-phone', 'حضر — سجّل الاستلام', 'ok')); h.push(B('ps1no', c.id, 'fa-phone-slash', 'طلع محضرش', 'no')); }
    if (c.stage === 'ho') {
      if (b || r === 'prep' || (r === 'ent' && c.myHo)) { h.push(B('ho1', c.id, 'fa-box', 'استلم', 'ok')); h.push(B('ho0', c.id, 'fa-xmark', 'مستلمش', 'no')); }
      if (b || r === 'comm') h.push(B('hoat', c.id, 'fa-clock', 'غيّر الميعاد'));
    }
    if (c.stage === 'ps2' && (b || r === 'comm')) { h.push(B('ps2ok', c.id, 'fa-phone-volume', 'استلم — للتعيين', 'ok')); h.push(B('ps2no', c.id, 'fa-phone-slash', 'مستلمش', 'no')); }
    if (c.stage === 'done' && b) h.push(B('link', c.id, 'fa-link', 'ربط ID', 'ok'));
    if (c.stage === 'frz' && (b || r === 'mk')) h.push(B('unfrz', c.id, 'fa-rotate-left', 'رجّعه'));
    return h.join('');
  };

  // ستايل بسيط للأزرار
  const st = document.createElement('style');
  st.textContent = `.rcx{width:auto!important;padding:0 9px!important;gap:5px;display:inline-flex;align-items:center;white-space:nowrap}.rcx .rcx-t{font:800 .72rem Cairo,sans-serif}
  .rcx.ok{color:#34d399;border-color:rgba(16,185,129,.45)}.rcx.no{color:#ff6b6b;border-color:rgba(255,26,26,.4)}
  .rcx-list{max-height:300px;overflow:auto;border:1px solid #2a2a2a;border-radius:10px;margin-top:6px}
  .rcx-row{display:flex;gap:8px;align-items:center;padding:8px 10px;border-bottom:1px solid #222;cursor:pointer}.rcx-row:hover,.rcx-row.on{background:rgba(255,200,0,.08)}
  .rcx-row b{direction:ltr}.rcx-row small{color:#999;display:block}.rcx-sug{color:#facc15;font-size:.7rem;font-weight:800}
  .rcx-f{display:grid;gap:8px;margin:10px 0}.rcx-f label{font-size:.8rem;color:#bbb;font-weight:700}`;
  document.head.appendChild(st);

  // قفل أي نافذة الزرار جواها
  function closeHost(btn) {
    let m = btn; while (m && m.parentElement && m.parentElement !== document.body) m = m.parentElement;
    if (m && m.parentElement === document.body && !m.matches('.main,.sidebar,.sidebar-overlay,.bg-mesh,script')) m.remove();
  }
  async function post(id, act, extra) {
    const r = await RC.api('POST', '/api/rc/act', Object.assign({ id, act }, extra || {}));
    RC.toast((r && r.msg) || 'اتسجل'); reload(); return r;
  }
  function form(title, body, okTxt, onOk) {
    const m = RC.modal(`<h4>${title}</h4>${body}<div class="rc-hint" id="rcxErr" style="color:#ff6b6b"></div>
      <div class="modal-actions"><button class="btn btn-ghost" data-x>إلغاء</button><button class="btn btn-primary" id="rcxOk">${okTxt}</button></div>`, true);
    const ok = m.querySelector('#rcxOk');
    ok.onclick = () => RC.busy(ok, async () => { try { await onOk(m); m.remove(); } catch (e) { m.querySelector('#rcxErr').textContent = e.message; } }).catch(() => {});
    return m;
  }
  const reasonBox = (ph) => `<div class="rcx-f"><label>السبب</label><input class="rc-in" id="rcxWhy" maxlength="200" placeholder="${esc(ph)}"></div>`;
  const dtNow = (d) => (d || today()) + 'T' + '12:00';

  async function run(a, id, btn) {
    const c = find(id) || { id, nameAr: '' }, nm = esc(c.nameAr || '');
    const why = m => { const v = m.querySelector('#rcxWhy').value.trim(); if (!v) throw new Error('اكتب السبب'); return v; };
    if (a === 'att1') { if (await RC.confirmBox('حضر المحاضرة؟', (c.nameAr || '') + ' — هيتحول لمكالمة تأكيد 1', 'حضر')) await post(id, 'att1'); return; }
    if (a === 'att0') return form('<i class="fas fa-xmark" style="color:#ff6b6b"></i> محضرش — ' + nm, '<p class="rc-hint">هيتحسب يوم غياب ويتسأل عليه تاني بكرة. بعد ' + ((RC.B && RC.B.maxMiss) || 4) + ' أيام غياب بيدخل الفريز.</p>' + reasonBox('مثلاً: مردش — تعبان — ظرف — مش مهتم'), 'سجّل الغياب', m => post(id, 'att0', { reason: why(m) }));
    if (a === 'ps1no') return form('<i class="fas fa-phone-slash" style="color:#ff6b6b"></i> مكالمة تأكيد 1: طلع محضرش — ' + nm, '<p class="rc-hint">هيرجع لمرحلة الحضور بكرة ويتبعت تحذير لمسؤول التحضير.</p>' + reasonBox('اللي قاله المرشح'), 'سجّل', m => post(id, 'ps1no', { reason: why(m) }));
    if (a === 'ps1ok') {
      const items = (RC.B && RC.B.items) || ['البوتش', 'التيشيرت', 'الجاكيت', 'الخوذة'];
      return form('<i class="fas fa-phone" style="color:#34d399"></i> مكالمة تأكيد 1 — بيانات الاستلام — ' + nm,
        `<p class="rc-hint">اتأكدت إنه حضر؟ سجّل ميعاد استلامه — هيوصل رسالة للمشرف الماسك زون <b>${esc(c.zone || '')}</b> يأكد استلم ولا لأ.</p>
        <div class="rcx-f"><label>ميعاد الاستلام</label><input type="datetime-local" class="rc-in" id="rcxAt" value="${dtNow()}">
        <label>مرفقات العمل</label><div>${items.map(x => `<label style="margin-inline-end:12px"><input type="checkbox" class="rcxIt" value="${esc(x)}" checked> ${esc(x)}</label>`).join('')}</div>
        <label>ملاحظة (اختياري)</label><input class="rc-in" id="rcxNote" maxlength="300"></div>`, 'ابعت للمشرف',
        m => post(id, 'ps1ok', { hoAt: m.querySelector('#rcxAt').value, items: [...m.querySelectorAll('.rcxIt:checked')].map(x => x.value), note: m.querySelector('#rcxNote').value }));
    }
    if (a === 'hoat') return form('<i class="fas fa-clock"></i> ميعاد استلام جديد — ' + nm, `<div class="rcx-f"><label>الميعاد</label><input type="datetime-local" class="rc-in" id="rcxAt" value="${esc(String(c.hoAt || dtNow()).slice(0, 16))}"></div>`, 'حفظ', m => post(id, 'hoat', { hoAt: m.querySelector('#rcxAt').value }));
    if (a === 'ho1') { if (await RC.confirmBox('المندوب استلم؟', (c.nameAr || '') + ' — هيتحول لمكالمة تأكيد 2', 'استلم')) await post(id, 'ho1'); return; }
    if (a === 'ho0') return form('<i class="fas fa-xmark" style="color:#ff6b6b"></i> مستلمش — ' + nm, '<p class="rc-hint">هيفضل في مرحلة الاستلام ويتسأل عليه تاني بكرة، ومسؤول التواصل هيكلمه.</p>' + reasonBox('مثلاً: مجاش — مفيش مقاس — اتأخر'), 'سجّل', m => post(id, 'ho0', { reason: why(m) }));
    if (a === 'ps2ok') { if (await RC.confirmBox('مكالمة تأكيد 2: استلم فعلاً؟', (c.nameAr || '') + ' — هيتحول لمرحلة التعيين ومستني ربط الإيدي', 'استلم')) await post(id, 'ps2ok'); return; }
    if (a === 'ps2no') { if (await RC.confirmBox('مكالمة تأكيد 2: مستلمش؟', (c.nameAr || '') + ' — هيرجع لمرحلة الاستلام ويتبعت تحذير للمشرف', 'مستلمش', true)) await post(id, 'ps2no'); return; }
    if (a === 'unfrz') return form('<i class="fas fa-rotate-left"></i> رجوع من الفريز — ' + nm, `<div class="rcx-f"><label>تاريخ المحاضرة الجديدة</label><input type="date" class="rc-in" id="rcxLec" value="${today()}"></div>`, 'رجّعه', m => post(id, 'unfrz', { lec: m.querySelector('#rcxLec').value }));
    if (a === 'link') return linkForm(c);
  }

  /* ---------- مرحلة التعيين: ربط بالإيدي اللي ظهر في السحبة ---------- */
  async function linkForm(c) {
    const org = (RC.B && RC.B.org) || { sups: [], offices: [] }, zk = RC.nkey(c.zone || '');
    const units = [].concat((org.sups || []).map(u => ({ t: 'supervisor', n: u.name, z: u.zones || [] })), (org.offices || []).map(u => ({ t: 'office', n: u.name, z: u.zones || [] })))
      .filter(u => u.z.some(z => RC.nkey(z) === zk));
    const pre = units.find(u => u.t === c.refType && RC.nkey(u.n) === RC.nkey(c.refName)) || (units.length === 1 ? units[0] : null);
    let L = [], PICK = '';
    const m = form('<i class="fas fa-link" style="color:var(--apache-yellow)"></i> ربط ' + esc(c.nameAr) + ' بإيدي طلبات',
      `<p class="rc-hint"><span dir="ltr">${esc(c.nameEn || '')}</span> · الزون: <b>${esc(c.zone || '')}</b> · اتعيّن ${esc(c.doneOn || '')}<br>اختار الإيدي بتاعه من اللي ظهروا في السحبة ومالهمش بيانات (المقترح فوق)، أو اكتبه بإيدك.</p>
      <div class="rcx-f"><input type="search" class="rc-in" id="rcxQ" placeholder="بحث بالإيدي أو الاسم..."><div class="rcx-list" id="rcxL"><div style="padding:12px"><i class="fas fa-spinner fa-spin"></i> جاري التحميل...</div></div>
      <label>الإيدي</label><input class="rc-in" id="rcxId" inputmode="numeric" dir="ltr" placeholder="مثلاً 123456">
      <label>المركبة</label><select class="rc-in" id="rcxVeh"><option value="">اختار</option><option value="Bike">موتوسيكل (Bike)</option><option value="Bicycle">عجلة (Bicycle)</option></select>
      <label>المشرف / المكتب</label><select class="rc-in" id="rcxU"><option value="">اختار</option>${units.map(u => `<option value="${esc(u.t + '|' + u.n)}"${pre === u ? ' selected' : ''}>${u.t === 'office' ? 'مكتب' : 'مشرف'}: ${esc(u.n)}</option>`).join('')}</select>
      ${units.length ? '' : '<small style="color:#f59e0b">مفيش مشرف أو مكتب ماسك الزون ده — ضيفه في إدارة طلبات الأول.</small>'}</div>`,
      'حفظ — انقله للمناديب', async mm => {
        const id = mm.querySelector('#rcxId').value.trim().replace(/\s+/g, ''), veh = mm.querySelector('#rcxVeh').value, un = mm.querySelector('#rcxU').value;
        if (!/^\d{3,12}$/.test(id)) throw new Error('اختار أو اكتب إيدي طلبات صحيح (أرقام بس)');
        if (!veh) throw new Error('اختار المركبة');
        if (!un) throw new Error('اختار المشرف أو المكتب');
        const [unitType, ...nm] = un.split('|');
        const r = await RC.api('POST', '/api/rc/link2', { id: c.id, courierId: id, vehicle: veh, unitType, unitName: nm.join('|') });
        RC.toast((r && r.msg) || 'اتربط واتنقل للمناديب'); reload();
      });
    const draw = () => {
      const q = RC.nkey(m.querySelector('#rcxQ').value), box = m.querySelector('#rcxL');
      const list = L.filter(x => !q || RC.nkey(x.id + ' ' + x.name).includes(q)).slice(0, 150);
      box.innerHTML = list.length ? list.map(x => `<div class="rcx-row${x.id === PICK ? ' on' : ''}" data-id="${esc(x.id)}"><div style="flex:1"><b>${esc(x.id)}</b> — ${esc(x.name || 'من غير اسم')}${x.score >= 3 ? ' <span class="rcx-sug">⭐ مقترح</span>' : ''}
        <small>${esc(x.zone || '—')} · أول ظهور ${esc(x.firstDate || '—')} · ${x.days || 0} يوم · ${x.orders || 0} أوردر${x.vehicle ? ' · ' + esc(x.vehicle) : ''}</small></div></div>`).join('')
        : '<div style="padding:12px;color:#999">مفيش إيديهات في السحبة من غير بيانات' + (q ? ' بالبحث ده' : '') + '.</div>';
    };
    m.querySelector('#rcxQ').addEventListener('input', draw);
    m.querySelector('#rcxL').addEventListener('click', e => {
      const r = e.target.closest('.rcx-row'); if (!r) return; PICK = r.dataset.id; m.querySelector('#rcxId').value = PICK;
      const x = L.find(y => y.id === PICK); if (x && /^(bike|bicycle)$/i.test(x.vehicle || '')) m.querySelector('#rcxVeh').value = /^bike$/i.test(x.vehicle) ? 'Bike' : 'Bicycle';
      draw();
    });
    try { L = (await RC.api('GET', '/api/rc/unreg', { id: c.id })).list || []; } catch (e) { m.querySelector('#rcxL').innerHTML = '<div style="padding:12px;color:#ff6b6b">' + esc(e.message) + '</div>'; return; }
    draw();
  }

  document.addEventListener('click', e => {
    const b = e.target.closest('button[data-rcx]'); if (!b) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    const a = b.dataset.rcx, id = Number(b.dataset.id);
    closeHost(b);
    run(a, id, b).catch(er => RC.toast(er.message, 'error'));
  }, true);
})();
