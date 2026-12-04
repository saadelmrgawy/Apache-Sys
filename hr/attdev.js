/* v45 — قراءة ملف جهاز البصمة (حضور وانصراف) مباشرة:
   أعمدة الجهاز: Name · Date · Timetable · On duty · Off duty · Clock In · Clock Out · Absent · Work Time · Department
   كل صف بيتاخد زي ما هو: الحضور = Clock In والانصراف = Clock Out في نفس اليوم.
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
  const wkKey = ds => { const [y, m, d] = ds.split('-').map(Number), x = new Date(y, m - 1, d); x.setDate(x.getDate() - ((x.getDay() + 1) % 7)); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()); };

  // صف العناوين بتاع الجهاز
  function head(h) {
    const m = {};
    h.forEach((x, i) => { const k = key(x); const set = (n, c) => { if (c && m[n] === undefined) m[n] = i; };
      set('name', k === 'name' || k === 'employeename'); set('date', k === 'date'); set('cin', k === 'clockin'); set('cout', k === 'clockout');
      set('on', k === 'onduty'); set('off', k === 'offduty'); set('tt', k === 'timetable'); set('dep', k === 'department'); set('abs', k === 'absent'); });
    return m.name !== undefined && m.date !== undefined && m.cin !== undefined && m.cout !== undefined ? m : null;
  }
  /* rows: كل صفوف الجدول (صف العناوين رقم hi). opt.fix = [{ds, min}] تصحيح ساعة الجهاز في يوم معيّن (مثلاً -60)
     v45.3: نفس بصمات الجهاز بالظبط — كل صف بيومه، الحضور = Clock In والانصراف = Clock Out (مفيش نقل بصمات بين الأيام) */
  function convert(rows, hi, H, opt) {
    opt = opt || {};
    const fix = {}; (opt.fix || []).forEach(f => { if (f && f.ds) fix[f.ds] = +f.min || 0; });
    const out = [], info = { emps: 0, fixed: 0, odd: 0, wo: 0, ae: 0, p: 0 }, seen = new Set(), weekOff = {};
    rows.slice(hi + 1).forEach(r => {
      const g = k => H[k] === undefined ? '' : String(r[H[k]] == null ? '' : r[H[k]]).trim();
      const name = g('name').replace(/\s+/g, ' '), ds = ymd(g('date'));
      if (!name || !ds) return;
      if (!seen.has(name)) { seen.add(name); info.emps++; }
      let ti = tmin(g('cin')), to = tmin(g('cout'));
      const f = fix[ds], notes = [];
      if (f && (ti != null || to != null)) {   // تصحيح ساعة الجهاز (التوقيت الصيفي/الشتوي) — على نفس اليوم
        if (ti != null) { ti = (ti + f + 1440) % 1440; info.fixed++; }
        if (to != null) { to = (to + f + 1440) % 1440; info.fixed++; }
        notes.push('اتصلحت ساعة الجهاز (' + (f > 0 ? '+' : '') + f + ' دقيقة)');
      }
      const o = { dateRaw: ds, ds, name, shift: '', shIn: '', shOut: '', absType: '', adv: '', ded: '', dedWhy: '', bonus: '', comm: '', ot: '', note: '' };
      if (ti != null || to != null) {
        o.status = 'حاضر'; o.in = { t: ti != null ? hm(ti) : '' }; o.out = { t: to != null ? hm(to) : '' };
        if (ti == null) notes.push('مفيش بصمة حضور'); if (to == null) notes.push('مفيش بصمة انصراف');
        info.p++;
      } else {
        o.in = { t: '' }; o.out = { t: '' };
        const wk = name + '|' + wkKey(ds);
        if (!weekOff[wk]) { weekOff[wk] = ds; o.status = 'إجازة'; notes.unshift('إجازة أسبوعية — مبصمش'); info.wo++; }
        else { o.status = 'غائب'; o.absType = 'بعذر'; notes.unshift('مبصمش — غياب (راجعه: بعذر ولا بخصم)'); info.ae++; }
      }
      o.note = notes.join(' — ');
      out.push(o);
    });
    out.forEach((o, i) => { o.ln = i + 2; });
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
