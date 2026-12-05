/* v45.4 — قراءة ملف جهاز البصمة (حضور وانصراف) مباشرة:
   أعمدة الجهاز: Name · Date · Timetable · On duty · Off duty · Clock In · Clock Out · Absent · Work Time · Department
   كل صف بيتاخد زي ما هو: الحضور = Clock In والانصراف = Clock Out في نفس اليوم.
   v45.4: مفيش أي تعديل تلقائي — لا تصحيح ساعة ولا تخمين إجازات. الأيام اللي مفيهاش بصمة بتتعلّم devAbs والمستخدم يقرر. */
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

  // صف العناوين بتاع الجهاز
  function head(h) {
    const m = {};
    h.forEach((x, i) => { const k = key(x); const set = (n, c) => { if (c && m[n] === undefined) m[n] = i; };
      set('name', k === 'name' || k === 'employeename'); set('date', k === 'date'); set('cin', k === 'clockin'); set('cout', k === 'clockout');
      set('on', k === 'onduty'); set('off', k === 'offduty'); set('tt', k === 'timetable'); set('dep', k === 'department'); set('abs', k === 'absent'); });
    return m.name !== undefined && m.date !== undefined && m.cin !== undefined && m.cout !== undefined ? m : null;
  }
  /* rows: كل صفوف الجدول (صف العناوين رقم hi). كل صف بيومه زي الملف بالظبط: الحضور = Clock In والانصراف = Clock Out */
  function convert(rows, hi, H) {
    const out = [], info = { emps: 0, odd: 0, abs: 0, p: 0 }, seen = new Set();
    rows.slice(hi + 1).forEach(r => {
      const g = k => H[k] === undefined ? '' : String(r[H[k]] == null ? '' : r[H[k]]).trim();
      const name = g('name').replace(/\s+/g, ' '), ds = ymd(g('date'));
      if (!name || !ds) return;
      if (!seen.has(name)) { seen.add(name); info.emps++; }
      const ti = tmin(g('cin')), to = tmin(g('cout')), notes = [];
      const on = tmin(g('on')), off = tmin(g('off'));   // شيفت اليوم من الملف (On duty / Off duty)
      const o = { dateRaw: ds, ds, name, dev: true, shift: g('tt'), shIn: on != null ? hm(on) : '', shOut: off != null ? hm(off) : '', absType: '', adv: '', ded: '', dedWhy: '', bonus: '', comm: '', ot: '', note: '' };
      if (ti != null || to != null) {
        o.status = 'حاضر'; o.in = { t: ti != null ? hm(ti) : '' }; o.out = { t: to != null ? hm(to) : '' };
        if (ti == null || to == null) info.odd++;
        info.p++;
      } else {
        o.status = 'غائب'; o.devAbs = true; o.in = { t: '' }; o.out = { t: '' };
        notes.push('الجهاز: مبصمش'); info.abs++;
      }
      o.note = notes.join(' — ');
      out.push(o);
    });
    out.forEach((o, i) => { o.ln = i + 2; });
    return { raw: out, info };
  }

  /* ===== v45.7: سجل بصمات خام (Name · Time · State) — كل بصمة في سطر لوحدها =====
     مثال: «01/11/2026 06:16 م» . عمود State (C/In / C/Out) مش بيتاخد بيه لأن الجهاز بيغلط فيه.
     كل بصمة بتتنسب لليوم اللي بدأ فيه الشيفت (شيفت 6م → 3ص: خروج 3:10 ص يوم 2 = انصراف يوم 1). */
  function logHead(h) {
    const m = {};
    h.forEach((x, i) => { const k = key(x); if (m.name === undefined && (k === 'name' || k === 'employeename')) m.name = i;
      if (m.time === undefined && (k === 'time' || k === 'datetime' || k === 'checktime' || k === 'punchtime')) m.time = i;
      if (m.state === undefined && k === 'state') m.state = i; });
    return m.name !== undefined && m.time !== undefined ? m : null;
  }
  function stamp(v) {
    v = dig(v).replace(/\s+/g, ' ');
    let m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}) (\d{1,2}):(\d{2})(?::\d{2})?\s*(.*)$/.exec(v), ds;
    if (m) ds = ymd(m[1] + '/' + m[2] + '/' + m[3]);
    else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::\d{2})?\s*(.*)$/.exec(v))) ds = ymd(m[1] + '-' + m[2] + '-' + m[3]);
    if (!m || !ds) return null;
    let h = +m[4]; const mi = +m[5], ap = (m[6] || '').trim().toLowerCase();
    const am = /^(am|ص|õ)/.test(ap), pm = /^(pm|م|ã)/.test(ap);   // õ / ã = ص / م لما الملف يتقرا بترميز غلط
    if (pm && h < 12) h += 12; if (am && h === 12) h = 0;
    if (h > 23 || mi > 59) return null;
    return { ds, t: h * 60 + mi };
  }
  const dnum = ds => { const [y, m, d] = ds.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
  const dstr = n => { const t = new Date(n * 864e5); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); };
  /* P = [{ds,t}] ، shOf(ds) = {st,len} شيفت اليوم ده. بيرجع أيام: {ds, in, out, raw:[...]} */
  function logDays(P, shOf) {
    const G = {};
    P.forEach(p => {
      const n = dnum(p.ds), a = n * 1440 + p.t; let best = null;
      [n - 1, n].forEach(d => { const S = shOf(dstr(d)); if (!S) return; const st = d * 1440 + S.st, lo = st - 240, hi = st + S.len + 480;
        if (a >= lo && a < hi) { const dist = Math.min(Math.abs(a - st), Math.abs(a - st - S.len)); if (!best || dist < best.dist) best = { d, dist }; } });
      const d = best ? best.d : n; (G[d] = G[d] || []).push(a);
    });
    return Object.keys(G).map(Number).sort((x, y) => x - y).map(d => {
      const ds = dstr(d), S = shOf(ds) || { st: 0, len: 1440 }, st = d * 1440 + S.st, A = [...new Set(G[d])].sort((x, y) => x - y);
      const lab = a => { const k = Math.floor(a / 1440); return hm(a - k * 1440) + (k !== d ? ' (' + dstr(k).slice(8) + '/' + dstr(k).slice(5, 7) + ')' : ''); };
      let i = '', o = '';
      if (A.length >= 2 && A[A.length - 1] - A[0] >= 30) { i = hm(((A[0] % 1440) + 1440) % 1440); o = hm(((A[A.length - 1] % 1440) + 1440) % 1440); }
      else { const a = A[0], t = hm(((a % 1440) + 1440) % 1440); if (a - st < S.len / 2) i = t; else o = t; }
      return { ds, in: i, out: o, raw: A.map(lab) };
    });
  }

  /* v45.9: تقسيم البصمات على الأيام والشيفت بيتحدد من البصمات نفسها (الموظف ممكن يكون صباحي أول الشهر وليلي آخره).
     SH = [{id, st, len}] الشيفتات (من غير المرن)، pref = شيفت الموظف. بيختار التقسيم اللي أقرب لمواعيد الشيفتات. */
  function logAuto(P, SH, pref) {
    const A = [...new Set(P.map(p => dnum(p.ds) * 1440 + p.t))].sort((x, y) => x - y), n = A.length;
    if (!n || !SH.length) return [];
    const K = SH.length, pk = Math.max(0, SH.findIndex(s => s.id === pref));
    const best = Array.from({ length: n + 1 }, () => Array(K).fill(null));
    best[0][pk] = { c: 0, day: -1e9 };
    for (let i = 0; i < n; i++) for (let k = 0; k < K; k++) {
      const b = best[i][k]; if (!b) continue;
      for (let j = i; j < Math.min(n, i + 8); j++) {
        if (A[j] - A[i] > 1200) break;
        let any = false;
        for (let s = 0; s < K; s++) {
          const S = SH[s], d0 = Math.floor(A[i] / 1440);
          for (const d of [d0 - 1, d0]) {
            const st = d * 1440 + S.st, en = st + S.len;
            if (A[i] < st - 300 || A[j] > en + 600 || d <= b.day) continue;
            let c, io;
            if (j === i) { const di = Math.abs(A[i] - st), de = Math.abs(A[i] - en); c = Math.min(di, de) + 240; io = di <= de ? 'in' : 'out'; }
            else { c = Math.abs(A[i] - st) + Math.abs(A[j] - en) + (j - i - 1) * 5; io = 'both'; }
            c += b.c + (s !== k ? 90 : 0); any = true;
            const cur = best[j + 1][s]; if (!cur || c < cur.c) best[j + 1][s] = { c, day: d, i, k, s, io };
          }
        }
        if (j === i && !any) {   // بصمة مش راكبة على أي شيفت — بتتحط في يومها وتتعلم للمراجعة
          const d = Math.floor(A[i] / 1440), c = b.c + 900, cur = best[j + 1][k];
          if (!cur || c < cur.c) best[j + 1][k] = { c, day: Math.max(d, b.day), i, k, s: k, io: 'odd' };
        }
      }
    }
    let k = 0; for (let x = 1; x < K; x++) if (best[n][x] && (!best[n][k] || best[n][x].c < best[n][k].c)) k = x;
    const segs = []; let j = n;
    while (j > 0 && best[j][k]) { const b = best[j][k]; segs.unshift({ a: A.slice(b.i, j), d: b.day, s: b.s, io: b.io }); j = b.i; k = b.k; }
    const T = a => hm(((a % 1440) + 1440) % 1440), out = {};
    segs.forEach(g => {
      const ds = dstr(g.d), lab = a => { const q = Math.floor(a / 1440); return T(a) + (q !== g.d ? ' (' + dstr(q).slice(8) + '/' + dstr(q).slice(5, 7) + ')' : ''); };
      const r = { ds, sh: SH[g.s].id, in: '', out: '', raw: g.a.map(lab), odd: g.io === 'odd' };
      if (g.io === 'both') { r.in = T(g.a[0]); r.out = T(g.a[g.a.length - 1]); } else if (g.io === 'out') r.out = T(g.a[0]); else r.in = T(g.a[0]);
      if (out[ds]) { const o = out[ds]; o.raw = o.raw.concat(r.raw); if (!o.in) o.in = r.in; if (r.out) o.out = r.out; o.odd = true; } else out[ds] = r;
    });
    return Object.values(out).sort((x, y) => x.ds < y.ds ? -1 : 1);
  }
  // مطابقة الاسم الإنجليزي (اسم الجهاز) مع الاسم الإنجليزي في ملف الموظف: Mohammed = Mohamed …
  const sk = w => w.replace(/3/g, 'a').replace(/7/g, 'h').replace(/2/g, 'a').replace(/[^a-z]/g, '').replace(/^(el|al)(?=...)/, '').replace(/[aeiouy]/g, '').replace(/(.)\1+/g, '$1').replace(/q/g, 'k');
  const toks = s => String(s || '').toLowerCase().replace(/[._\-]+/g, ' ').split(/\s+/).map(sk).filter(Boolean);
  function enMatch(list, name, getEn) {
    const a = toks(name); if (a.length < 2) return null;
    const hit = list.filter(e => { const b = toks(getEn(e)); if (b.length < 2) return false; const [x, y] = a.length <= b.length ? [a, b] : [b, a]; return x.every(w => y.includes(w)); });
    return hit.length === 1 ? hit[0] : hit.length > 1 ? { amb: hit } : null;
  }
  G.AttDev = { head, convert, ymd, hm, tmin, enMatch, logHead, stamp, logDays, logAuto };
})(window);
