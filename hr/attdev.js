/* v45 — قراءة ملف جهاز البصمة (حضور وانصراف) مباشرة:
   أعمدة الجهاز: Name · Date · Timetable · On duty · Off duty · Clock In · Clock Out · Absent · Work Time · Department
   مشكلة الجهاز: الشيفت المتسجل عليه مش دايماً مظبوط (مثلاً 19:00→04:00 لناس بتشتغل 10→19)، فبيحط بصمة الحضور في خانة
   الانصراف أو العكس، وبصمة بعد نص الليل بتتسجل على اليوم اللي قبله. فبنجمع كل بصمات الموظف بتاريخها الحقيقي،
   ونعرف ميعاد حضوره وانصرافه الفعلي من البصمات نفسها، ونرجّع كل بصمة ليومها الصح.
   الأيام اللي مفيهاش أي بصمة: أول يوم في كل أسبوع (سبت → جمعة) = إجازة أسبوعية، والباقي = غياب بعذر (للمراجعة). */
(function (G) {
  const pad = n => String(n).padStart(2, '0');
  const dig = s => String(s == null ? '' : s).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).trim();
  const key = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  const tmin = v => { const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(dig(v)); if (!m) return null; let h = +m[1]; const mi = +m[2], ap = (m[3] || '').toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0; return h > 23 || mi > 59 ? null : h * 60 + mi; };
  const hm = t => pad(Math.floor(t / 60)) + ':' + pad(t % 60);
  function ymd(v) {
    v = dig(v); let m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/.exec(v), y, mo, d;
    if (m) { d = +m[1]; mo = +m[2]; y = +m[3]; } else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(v))) { y = +m[1]; mo = +m[2]; d = +m[3]; } else return '';
    const t = new Date(y, mo - 1, d); if (t.getMonth() !== mo - 1 || t.getDate() !== d) return '';
    return y + '-' + pad(mo) + '-' + pad(d);
  }
  const addDay = (ds, n) => { const [y, m, d] = ds.split('-').map(Number), t = new Date(y, m - 1, d + n); return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); };
  const wkKey = ds => { const [y, m, d] = ds.split('-').map(Number), x = new Date(y, m - 1, d); x.setDate(x.getDate() - ((x.getDay() + 1) % 7)); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()); };
  const cd = (a, b) => { const d = Math.abs(a - b) % 1440; return Math.min(d, 1440 - d); };   // فرق دايري بالدقايق
  const cmean = ts => { let s = 0, c = 0; ts.forEach(t => { const a = t / 1440 * 2 * Math.PI; s += Math.sin(a); c += Math.cos(a); }); let a = Math.atan2(s, c); if (a < 0) a += 2 * Math.PI; return Math.round(a / (2 * Math.PI) * 1440) % 1440; };

  // صف العناوين بتاع الجهاز
  function head(h) {
    const m = {};
    h.forEach((x, i) => { const k = key(x); const set = (n, c) => { if (c && m[n] === undefined) m[n] = i; };
      set('name', k === 'name' || k === 'employeename'); set('date', k === 'date'); set('cin', k === 'clockin'); set('cout', k === 'clockout');
      set('on', k === 'onduty'); set('off', k === 'offduty'); set('tt', k === 'timetable'); set('dep', k === 'department'); set('abs', k === 'absent'); });
    return m.name !== undefined && m.date !== undefined && m.cin !== undefined && m.cout !== undefined ? m : null;
  }
  // ميعاد الحضور والانصراف الفعلي من البصمات (أقرب مجموعتين)
  function centers(ts, on, off) {
    const fb = () => { const a = on == null ? 540 : on; let span = off == null ? 540 : ((off - a) + 1440) % 1440; if (span < 240 || span > 780) span = 540; return { a, l: (a + span) % 1440, fb: 1 }; };
    if (ts.length < 4) return fb();
    let best = null;
    const inits = [...new Set(ts)].slice(0, 40);
    inits.forEach(c0 => [300, 420, 540, 660].forEach(gap => {
      let c = [c0, (c0 + gap) % 1440];
      for (let it = 0; it < 12; it++) {
        const g = [[], []]; ts.forEach(t => g[cd(t, c[0]) <= cd(t, c[1]) ? 0 : 1].push(t));
        if (!g[0].length || !g[1].length) return;
        c = [cmean(g[0]), cmean(g[1])];
      }
      const sse = ts.reduce((s, t) => s + Math.min(cd(t, c[0]), cd(t, c[1])) ** 2, 0);
      if (!best || sse < best.sse) best = { c, sse };
    }));
    if (!best) return fb();
    const [x, y] = best.c, s1 = ((y - x) + 1440) % 1440, ok = s => s >= 240 && s <= 780;
    if (ok(s1) && !ok(1440 - s1)) return { a: x, l: y };
    if (ok(1440 - s1) && !ok(s1)) return { a: y, l: x };
    if (on != null) return cd(x, on) <= cd(y, on) ? { a: x, l: y } : { a: y, l: x };
    return fb();
  }
  /* rows: كل صفوف الجدول (أول صف فيهم العناوين في الصف رقم hi). opt.fix = [{ds, min}] تصحيح ساعة الجهاز في يوم معيّن (مثلاً -60) */
  function convert(rows, hi, H, opt) {
    opt = opt || {};
    const fix = {}; (opt.fix || []).forEach(f => { if (f && f.ds) fix[f.ds] = +f.min || 0; });
    const emps = new Map();
    rows.slice(hi + 1).forEach((r, i) => {
      const g = k => H[k] === undefined ? '' : String(r[H[k]] == null ? '' : r[H[k]]).trim();
      const name = g('name').replace(/\s+/g, ' '), ds = ymd(g('date'));
      if (!name || !ds) return;
      let e = emps.get(name); if (!e) { e = { name, days: new Set(), p: [], on: null, off: null, ln: hi + 2 + i, dep: g('dep') }; emps.set(name, e); }
      e.days.add(ds);
      const on = tmin(g('on')), off = tmin(g('off')); if (on != null && e.on == null) { e.on = on; e.off = off; }
      const cross = on != null && off != null && off <= on;
      const ti = tmin(g('cin')), to = tmin(g('cout'));
      if (ti != null) e.p.push({ ds, t: ti });
      if (to != null) e.p.push({ ds: cross && to < on ? addDay(ds, 1) : ds, t: to });   // بصمة بعد نص الليل = اليوم اللي بعده
    });
    const out = [], info = { emps: 0, fixed: 0, odd: 0, wo: 0, ae: 0, p: 0 };
    emps.forEach(e => {
      info.emps++;
      // تصحيح ساعة الجهاز (زي تغيير التوقيت الصيفي/الشتوي)
      e.p.forEach(p => { const f = fix[p.ds]; if (!f) return; let t = p.t + f; if (t < 0) { t += 1440; p.ds = addDay(p.ds, -1); } else if (t >= 1440) { t -= 1440; p.ds = addDay(p.ds, 1); } p.t = t; info.fixed++; });
      // الميعاد الفعلي بيتحسب من بصمات ±5 أيام حوالين كل يوم (عشان لو الموظف غيّر شيفته في نص الشهر)
      const dn = ds => Date.UTC(+ds.slice(0, 4), +ds.slice(5, 7) - 1, +ds.slice(8, 10)) / 864e5, CC = {};
      const Cat = ds => CC[ds] || (CC[ds] = centers(e.p.filter(q => Math.abs(dn(q.ds) - dn(ds)) <= 5).map(q => q.t), e.on, e.off));
      const day = {};
      const D = ds => day[ds] || (day[ds] = { ins: [], outs: [], odd: [] });
      e.p.forEach(p => {
        const C = Cat(p.ds), cross = C.l < C.a;
        const da = cd(p.t, C.a), dl = cd(p.t, C.l);
        if (Math.min(da, dl) > 200) { D(p.ds).odd.push(p.t); info.odd++; return; }   // بصمة بعيدة عن الميعادين
        if (da <= dl) D(p.ds).ins.push(p.t);
        else D(cross && p.t < C.a ? addDay(p.ds, -1) : p.ds).outs.push(p.t);
      });
      const weekOff = {};
      [...e.days].sort().forEach(ds => {
        const C = Cat(ds), rel = t => ((t - C.a) + 1440) % 1440;   // ترتيب الوقت من بداية الشيفت
        const x = day[ds] || { ins: [], outs: [], odd: [] };
        const o = { ln: e.ln, dateRaw: ds, ds, name: e.name, shift: '', shIn: '', shOut: '', absType: '', adv: '', ded: '', dedWhy: '', bonus: '', comm: '', ot: '', note: '' };
        const ti = x.ins.length ? x.ins.reduce((a, b) => rel(b) < rel(a) ? b : a) : null;
        const to = x.outs.length ? x.outs.reduce((a, b) => rel(b) > rel(a) ? b : a) : null;
        const notes = [];
        if (fix[ds] && (x.ins.length || x.outs.length)) notes.push('اتصلحت ساعة الجهاز (' + (fix[ds] > 0 ? '+' : '') + fix[ds] + ' دقيقة)');
        if (x.odd.length) notes.push('بصمة زيادة: ' + x.odd.map(hm).join('، '));
        if (ti != null || to != null) {
          o.status = 'حاضر'; o.in = { t: ti != null ? hm(ti) : '' }; o.out = { t: to != null ? hm(to) : '' };
          if (ti == null) notes.push('بصمة الحضور ناقصة'); if (to == null) notes.push('بصمة الانصراف ناقصة');
          info.p++;
        } else {
          o.in = { t: '' }; o.out = { t: '' };
          const wk = wkKey(ds);
          if (!weekOff[wk]) { weekOff[wk] = ds; o.status = 'إجازة'; notes.unshift('إجازة أسبوعية — مفيش بصمة'); info.wo++; }
          else { o.status = 'غائب'; o.absType = 'بعذر'; notes.unshift('مفيش بصمة — غياب (راجعه: بعذر ولا بخصم)'); info.ae++; }
        }
        o.note = notes.join(' — ');
        o.dev = { a: hm(C.a), l: hm(C.l), fb: !!C.fb };
        out.push(o);
      });
    });
    out.forEach((o, i) => { o.ln = i + 2; });   // رقم سطر لكل يوم (للتعديل من المعاينة)
    return { raw: out, info };
  }
  // مطابقة الاسم الإنجليزي (اسم الجهاز) مع الاسم الإنجليزي في ملف الموظف: Mohammed = Mohamed …
  const sk = w => w.replace(/3/g, 'a').replace(/7/g, 'h').replace(/2/g, 'a').replace(/[^a-z]/g, '').replace(/^(el|al)(?=...)/, '').replace(/[aeiouy]/g, '').replace(/(.)\1+/g, '$1').replace(/q/g, 'k');
  const toks = s => String(s || '').toLowerCase().replace(/[._\-]+/g, ' ').split(/\s+/).map(sk).filter(Boolean);
  function enMatch(list, name, getEn) {
    const a = toks(name); if (a.length < 2) return null;
    const hit = list.filter(e => { const b = toks(getEn(e)); if (b.length < 2) return false; const [x, y] = a.length <= b.length ? [a, b] : [b, a]; return x.every(w => y.includes(w)); });
    return hit.length === 1 ? hit[0] : hit.length > 1 ? { amb: hit } : null;
  }
  G.AttDev = { head, convert, ymd, hm, tmin, enMatch };
})(window);
