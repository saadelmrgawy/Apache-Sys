/**
 * fin/fincore.js (v40) — حسابات نظام «الحسابات» المشتركة بين الصفحات
 *  finMoves : [{id, date, month, kind: rev|com|loss, amount, source, note, by, at}]
 *     rev = إيرادات (زي فلوس طلبات عن الساعات والأوردرات) ، com = عمولات وبونص ، loss = خسائر (عهدة مفقودة، غرامات، ديون...)
 *  finCfg   : {rev:[], com:[], loss:[]} أسماء المصادر/البنود
 *  المصروفات (expenses / expTemplates / expOverrides) نفس بيانات صفحة المصروفات، والمرتبات من شهور الموارد البشرية المقفولة.
 */
(function (g) {
    const r2 = v => Math.round((+v || 0) * 100) / 100;
    const arr = v => Array.isArray(v) ? v : [];
    const pad = n => String(n).padStart(2, '0');
    const KINDS = { rev: { t: 'إيرادات', ic: 'fa-sack-dollar', c: '#10b981' }, com: { t: 'عمولات وبونص', ic: 'fa-percent', c: '#3b82f6' }, loss: { t: 'خسائر', ic: 'fa-triangle-exclamation', c: '#ef4444' } };
    const DEFCFG = { rev: ['طلبات — الساعات والأوردرات', 'إيرادات أخرى'], com: ['بونص تارجت طلبات', 'عمولة توريد مناديب', 'عمولات أخرى'], loss: ['عهدة مفقودة أو تالفة', 'غرامات وجزاءات على الشركة', 'ديون مناديب مش هتترجع', 'خسائر أخرى'] };
    const MN = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
    const mlabel = m => MN[+m.slice(5) - 1] + ' ' + m.slice(0, 4);
    const shift = (m, d) => { let y = +m.slice(0, 4), k = +m.slice(5) - 1 + d; y += Math.floor(k / 12); k = ((k % 12) + 12) % 12; return y + '-' + pad(k + 1); };
    const monthOf = x => x.month || String(x.date || '').slice(0, 7);
    let D = { T: [], X: [], OV: {}, SAL: {}, M: [], CFG: DEFCFG };
    async function load() {
        const [t, x, ov, m, c, sl] = await Promise.all([DB.get('expTemplates', []), DB.get('expenses', []), DB.get('expOverrides', {}), DB.get('finMoves', []), DB.get('finCfg', null),
            AuthModule.call('GET', '/api/hr/finsal').catch(() => ({ sal: {} }))]);
        const cfg = JSON.parse(JSON.stringify(DEFCFG)); if (c && typeof c === 'object') Object.keys(DEFCFG).forEach(k => { if (Array.isArray(c[k])) cfg[k] = c[k]; });
        D = { T: arr(t), X: arr(x), OV: ov || {}, SAL: (sl && sl.sal) || {}, M: arr(m), CFG: cfg };
        return D;
    }
    // نفس حساب صفحة المصروفات: البنود الثابتة (المستحق) + المتغيرة والمكتب
    function expOf(mo) {
        const T = D.T, X = D.X, OV = D.OV;
        const fixed = T.filter(t => (t.start || '0000-00') <= mo).map(t => {
            const amt = r2(OV[mo] && OV[mo][t.id] != null ? OV[mo][t.id] : t.amount);
            const paid = r2(X.filter(x => x.tmplId === t.id && monthOf(x) === mo).reduce((s, x) => s + (+x.amount || 0), 0));
            return { t, amt, paid };
        }).filter(r => r.t.active !== false || r.paid > 0);
        const others = X.filter(x => monthOf(x) === mo && (!x.tmplId || !T.find(t => t.id === x.tmplId)));
        const f = r2(fixed.reduce((s, r) => s + r.amt, 0)), o = r2(others.reduce((s, x) => s + (+x.amount || 0), 0));
        const cat = {}; fixed.forEach(r => { const k = r.t.cat || 'أخرى'; cat[k] = r2((cat[k] || 0) + r.amt); }); others.forEach(x => { const k = x.cat || 'أخرى'; cat[k] = r2((cat[k] || 0) + (+x.amount || 0)); });
        return { fixed: f, other: o, total: r2(f + o), cat };
    }
    function movesOf(mo, kind) { return D.M.filter(x => monthOf(x) === mo && (!kind || x.kind === kind)); }
    const sumK = (mo, k) => r2(movesOf(mo, k).reduce((s, x) => s + (+x.amount || 0), 0));
    function pl(mo) {
        const rev = sumK(mo, 'rev'), com = sumK(mo, 'com'), loss = sumK(mo, 'loss'), e = expOf(mo), s = D.SAL[mo] || null, sal = s ? r2(s.cost) : 0;
        const income = r2(rev + com), out = r2(e.total + sal + loss), net = r2(income - out);
        return { mo, rev, com, loss, exp: e.total, expFixed: e.fixed, expOther: e.other, cat: e.cat, sal, salClosed: !!s, salN: s ? s.n : 0, income, out, net, margin: income > 0 ? net / income : null };
    }
    g.Fin = { KINDS, DEFCFG, load, pl, expOf, movesOf, data: () => D, mlabel, shift, monthOf, r2, pad };
})(window);
