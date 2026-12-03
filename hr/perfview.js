/**
 * hr/perfview.js (v40) — عرض أداء موظف الموارد البشرية (مشترك بين «إدارة الأداء» وصفحة الموظف)
 *  - موظف المتابعة / مسؤول التشغيل / مسؤول الأداء: من إدارة تشغيل طلبات (الساعات والأوردرات والتارجت من السحبة)
 *  - المسوّق: من إدارة مرشحين طلبات (التعيينات والتارجت والبونص)
 * لازم يتحمّل ../targets.js قبل الملف ده.
 */
(function (g) {
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const f0 = v => Math.round(+v || 0).toLocaleString('en-US');
    const f1 = v => (Math.round((+v || 0) * 10) / 10).toLocaleString('en-US');
    const pc = v => v == null ? '—' : Math.round(v * 100) + '%';
    const ST_C = { t2: '#10b981', t1: '#10b981', ok: '#22c55e', near: '#f59e0b', bad: '#ef4444', na: '#8a8a8a' };
    const bar = (v, c) => `<div class="pv-bar"><i style="width:${Math.max(0, Math.min(100, (v || 0) * 100))}%;background:${c}"></i></div>`;
    const box = (l, v, sub) => `<div class="pv-k"><span>${l}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;

    function opsCard(L, D) {
        const r = L.row;
        if (!r) return `<div class="pv-card"><div class="pv-h"><b>${esc(L.label)} — ${esc(L.name)}</b></div><div class="pv-note">لسه مفيش أرقام للجهة دي في الشهر ده (يا إما مفيش سحبة، يا إما الجهة مالهاش مناديب).</div></div>`;
        const c = g.Tgt.calc(r, D), col = ST_C[c.st] || '#8a8a8a';
        let note;
        if (!c.days) note = 'لسه مفيش سحبة اترفعت للشهر ده، أول ما تترفع الأرقام هتظهر هنا.';
        else if (c.st === 't2') note = `برافو! حققت التارجت التاني 👏 والبونص ${f0(c.bonus)} ج.`;
        else if (c.st === 't1') note = `حققت التارجت الأول 👍${c.t2M ? ` فاضلك ${f0(c.rem2)} ساعة للتارجت التاني.` : ''}`;
        else if (!(c.t1M > 0)) note = `مفيش تارجت متسجّل للشهر ده لسه. اللي اتحقق لحد دلوقتي ${f0(c.hours)} ساعة.`;
        else if (c.st === 'ok') note = `ماشي صح 💪 لو كملت بنفس المعدل هتقفل الشهر على حوالي ${f0(c.projected)} ساعة من ${f0(c.t1M)}.`;
        else note = `محتاج تزوّد: فاضل ${f0(c.rem1)} ساعة${c.o1M > 0 ? ` و${f0(c.remO1)} أوردر` : ''} — يعني حوالي ${f1(c.need1)} ساعة في اليوم في الـ ${c.daysLeft} يوم الباقيين.`;
        const a = r.ach || {};
        return `<div class="pv-card" style="--pc:${col}">
          <div class="pv-h"><b>${esc(L.label)} — ${esc(L.name)}</b>${L.shift ? `<small>${esc(L.shift)}</small>` : ''}<span class="pv-st" style="background:${col}">${esc(c.stL)}</span></div>
          <div class="pv-row"><span>الساعات</span><b>${f0(c.hours)}${c.t1M ? ` / ${f0(c.t1M)}` : ''}</b><em>${pc(c.pH1)}</em></div>${c.t1M ? bar(c.pH1, col) : ''}
          ${c.o1M > 0 || c.ord > 0 ? `<div class="pv-row"><span>الأوردرات المكتملة</span><b>${f0(c.ord)}${c.o1M ? ` / ${f0(c.o1M)}` : ''}</b><em>${pc(c.pO1)}</em></div>${c.o1M ? bar(c.pO1, '#60a5fa') : ''}` : ''}
          <div class="pv-ks">${box('المناديب اللي اشتغلوا', f0(a.riders))}${box('متوسط ساعات اليوم', f1(a.avgDaily))}${box('المتوقع آخر الشهر', f0(c.projected) + ' س')}${box('البونص', c.bonus ? f0(c.bonus) + ' ج' : (r.bonus1 ? 'لو حققت: ' + f0(r.bonus1) + ' ج' : '—'))}</div>
          <div class="pv-note">${note}</div></div>`;
    }
    function rcCard(L) {
        const r = L.row;
        if (!r) return `<div class="pv-card"><div class="pv-h"><b>${esc(L.label)} — ${esc(L.name)}</b></div><div class="pv-note">الأداء الشهري بيتحسب للمسوّقين بس (التعيينات والتارجت). دورك (${esc(L.label)}) لسه مالوش قياس أداء.</div></div>`;
        const pct = r.target ? r.hires / r.target : null, col = pct == null ? '#8a8a8a' : pct >= 1 ? '#10b981' : pct >= 0.7 ? '#f59e0b' : '#ef4444';
        const note = !r.target ? `مفيش تارجت تعيينات متسجّل للشهر ده. اتعيّن لحد دلوقتي ${f0(r.hires)} مندوب.`
            : pct >= 1 ? `برافو! حققت التارجت 👏 ${f0(r.hires)} تعيين من ${f0(r.target)}.`
            : `فاضلك ${f0(r.target - r.hires)} تعيين عشان توصل للتارجت (${f0(r.target)}).`;
        return `<div class="pv-card" style="--pc:${col}">
          <div class="pv-h"><b>${esc(L.label)} — ${esc(L.name)}</b>${L.shift ? `<small>${esc(L.shift)}</small>` : ''}<span class="pv-st" style="background:${col}">${pct == null ? 'مفيش تارجت' : pc(pct)}</span></div>
          <div class="pv-row"><span>التعيينات</span><b>${f0(r.hires)}${r.target ? ` / ${f0(r.target)}` : ''}</b><em>${pc(pct)}</em></div>${r.target ? bar(pct, col) : ''}
          <div class="pv-ks">${box('مرشحين جداد', f0(r.added))}${box('حضروا', f0(r.att))}${box('لسه في المراحل', f0(r.active))}${box('بونص التعيينات', f0(r.bonus) + ' ج')}</div>
          <div class="pv-note">${note}</div></div>`;
    }
    function person(p, D, opt) {
        const cards = p.ops.map(L => opsCard(L, D)).concat(p.rc.map(rcCard));
        const body = cards.length ? cards.join('') : `<div class="pv-card"><div class="pv-note">${opt && opt.self ? 'أداءك لسه مش مربوط بحسابك. الإدارة بتربطك من «فريق المتابعة» في إدارة تشغيل طلبات أو من «سجلات الاستقطاب» في إدارة مرشحين طلبات.' : 'الموظف ده مش مربوط لسه بجهة في إدارة تشغيل طلبات أو بسجل في الاستقطاب، فمفيش أداء يتحسب.'}</div></div>`;
        return opt && opt.self ? body : `<div class="pv-p"><div class="pv-ph"><b>${esc(p.name)}</b><small>${esc([p.title, p.department].filter(Boolean).join(' — '))}</small></div>${body}</div>`;
    }
    const CSS = `.pv-p{margin-bottom:16px}.pv-ph{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;margin:0 2px 8px}.pv-ph b{font-size:1rem}.pv-ph small{color:#8a8a8a;font-size:.75rem;font-weight:700}
.pv-card{background:#0f0f0f;border:1px solid #2a2a2a;border-top:3px solid var(--pc,#444);border-radius:16px;padding:14px;margin-bottom:10px}
.pv-h{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}.pv-h b{font-size:.92rem;flex:1;min-width:0}.pv-h small{color:#8a8a8a;font-size:.72rem;font-weight:700}
.pv-st{color:#000;font-size:.7rem;font-weight:900;border-radius:20px;padding:2px 10px}
.pv-row{display:flex;align-items:center;gap:8px;font-size:.85rem;margin-top:6px}.pv-row span{color:#bbb;flex:1}.pv-row b{font-variant-numeric:tabular-nums}.pv-row em{font-style:normal;color:#8a8a8a;font-size:.75rem;min-width:38px;text-align:left}
.pv-bar{height:7px;border-radius:9px;background:#1d1d1d;overflow:hidden;margin:5px 0 4px}.pv-bar i{display:block;height:100%;border-radius:9px}
.pv-ks{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin-top:10px}
.pv-k{background:#141414;border:1px solid #232323;border-radius:12px;padding:8px 10px}.pv-k span{display:block;color:#8a8a8a;font-size:.68rem;font-weight:700}.pv-k b{font-size:.92rem}.pv-k small{display:block;color:#777;font-size:.65rem}
.pv-note{margin-top:10px;color:#d6d6d6;font-size:.8rem;font-weight:600;line-height:1.8;background:#141414;border-radius:10px;padding:8px 10px}`;
    function css() { if (document.getElementById('pvCss')) return; const s = document.createElement('style'); s.id = 'pvCss'; s.textContent = CSS; document.head.appendChild(s); }
    g.PerfView = { person, css, esc };
})(window);
