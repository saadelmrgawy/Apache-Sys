/**
 * photo.js (v41.1) — صور فريق العمل: عرض محمي + رفع وتصغير
 *  - الصورة بتترسم على canvas (مفيش رابط صورة يتحفظ أو يتسحب) وعليها علامة مائية باسم اللي بيتفرج وتاريخ اليوم
 *  - الضغط يمين / السحب / الضغط المطوّل مقفولين
 *  - أول ما الصفحة تفقد التركيز (برنامج تصوير شاشة، تبديل تطبيق، زرار Print Screen) الصور بتتغطّى
 *  ملحوظة: المتصفح مبيسمحش بمنع تصوير الشاشة 100% — ده أقصى منع ممكن من الويب.
 *  - في أبلكيشن الأندرويد (v41+): أي صورة كبيرة على الشاشة (أو صفحة فريق العمل كلها) = منع تصوير الشاشة والتسجيل تمامًا (FLAG_SECURE)
 */
(function (g) {
    const css = `.pg-wrap{position:relative;overflow:hidden;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;background:#151515}
.pg-wrap canvas{display:block;width:100%;height:100%;pointer-events:none}
.pg-wrap::after{content:'';position:absolute;inset:0}
html.pg-hide .pg-wrap canvas{filter:blur(22px) brightness(.35)}
html.pg-hide .pg-wrap::before{content:'\\f070';font-family:'Font Awesome 6 Free';font-weight:900;position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#888;z-index:2;font-size:1.2rem}`;
    function addCss() { if (document.getElementById('pgCss')) return; const s = document.createElement('style'); s.id = 'pgCss'; s.textContent = css; document.head.appendChild(s); }
    let who = '';
    function viewer() {
        if (who) return who;
        try { const u = (JSON.parse(sessionStorage.getItem('apache_hr_session')) || {}).user || {}; who = (u.name || u.username || '') + ' · ' + new Date().toLocaleDateString('en-GB'); } catch (e) { who = new Date().toLocaleDateString('en-GB'); }
        return who;
    }
    // يرسم الصورة في العنصر (div) كـ canvas عليه علامة مائية
    function render(box, src, opt) {
        addCss(); guard();
        opt = opt || {};
        box.classList.add('pg-wrap');
        box.innerHTML = '';
        if (!src) return;
        const c = document.createElement('canvas'), im = new Image();
        im.onload = () => {
            const W = opt.size || Math.min(im.naturalWidth, 640), H = Math.round(W * (im.naturalHeight / im.naturalWidth)) || W;
            const sq = opt.square !== false, cw = W, ch = sq ? W : H;
            c.width = cw; c.height = ch; if (cw >= 120) c.classList.add('pg-big'); secSync();
            const x = c.getContext('2d');
            if (sq) { const s = Math.min(im.naturalWidth, im.naturalHeight); x.drawImage(im, (im.naturalWidth - s) / 2, (im.naturalHeight - s) / 2, s, s, 0, 0, cw, ch); }
            else x.drawImage(im, 0, 0, cw, ch);
            if (opt.mark !== false && cw >= 120) {
                x.save(); x.globalAlpha = 0.22; x.fillStyle = '#fff'; x.font = `bold ${Math.max(11, Math.round(cw / 22))}px Cairo, sans-serif`; x.translate(cw / 2, ch / 2); x.rotate(-Math.PI / 6);
                const t = viewer(), step = Math.max(40, Math.round(cw / 6));
                for (let y = -ch; y < ch; y += step) x.fillText(t, -cw + ((y / step) % 2 ? 40 : 0), y);
                x.restore();
            }
        };
        im.src = src;
        box.appendChild(c);
    }
    // v41: منع تصوير الشاشة الكامل جوه أبلكيشن الأندرويد
    let secOn = null;
    const appSec = () => { try { return g.ApacheApp && typeof g.ApacheApp.secure === 'function'; } catch (e) { return false; } };
    function secSync() {
        if (!appSec()) return;
        const on = /team\.html$/.test(location.pathname) || !!document.querySelector('.pg-wrap canvas.pg-big');
        if (on !== secOn) { secOn = on; try { g.ApacheApp.secure(on); } catch (e) { } }
    }
    let on = false;
    function hide(v) { document.documentElement.classList.toggle('pg-hide', !!v); }
    function guard() {
        if (on) return; on = true;
        if (appSec()) { secSync(); setInterval(secSync, 400); }
        document.addEventListener('contextmenu', e => { if (e.target.closest && e.target.closest('.pg-wrap')) e.preventDefault(); });
        document.addEventListener('dragstart', e => { if (e.target.closest && e.target.closest('.pg-wrap')) e.preventDefault(); });
        document.addEventListener('visibilitychange', () => hide(document.hidden));
        window.addEventListener('blur', () => hide(true));
        window.addEventListener('focus', () => setTimeout(() => hide(false), 300));
        document.addEventListener('keyup', e => {
            if (e.key === 'PrintScreen' || e.keyCode === 44) { hide(true); try { navigator.clipboard.writeText(''); } catch (x) {} setTimeout(() => hide(false), 2500); }
        });
        document.addEventListener('keydown', e => {   // اختصارات تصوير الشاشة في ويندوز/ماك
            if ((e.metaKey && e.shiftKey) || (e.key === 's' && e.shiftKey && (e.metaKey || e.getModifierState && e.getModifierState('OS')))) { hide(true); setTimeout(() => hide(false), 3000); }
        });
    }
    // بيصغّر الصورة المختارة: صورة 480 بكسل + صورة صغيرة 72 بكسل (مربعة)
    function shrink(file) {
        return new Promise((res, rej) => {
            if (!file || !/^image\//.test(file.type)) return rej(new Error('اختار صورة (JPG أو PNG)'));
            const r = new FileReader();
            r.onerror = () => rej(new Error('مقدرناش نقرا الصورة'));
            r.onload = () => {
                const im = new Image();
                im.onerror = () => rej(new Error('الصورة دي مش مدعومة'));
                im.onload = () => {
                    const sq = (n, q) => { const c = document.createElement('canvas'), s = Math.min(im.naturalWidth, im.naturalHeight); c.width = c.height = n; const x = c.getContext('2d'); x.fillStyle = '#111'; x.fillRect(0, 0, n, n); x.drawImage(im, (im.naturalWidth - s) / 2, (im.naturalHeight - s) / 2, s, s, 0, 0, n, n); return c.toDataURL('image/jpeg', q); };
                    res({ img: sq(480, 0.82), thumb: sq(72, 0.7) });
                };
                im.src = r.result;
            };
            r.readAsDataURL(file);
        });
    }
    // صورة صغيرة (أفاتار) — برضه canvas
    function avatarHTML(th, cls) { return th ? `<span class="pg-av ${cls || ''}" data-th="1"></span>` : ''; }
    function fillAvatars(root, map) {
        (root || document).querySelectorAll('[data-pgid]').forEach(el => { const th = map[el.dataset.pgid]; if (th && !el.dataset.done) { el.dataset.done = '1'; render(el, th, { size: 72, mark: false }); } });
    }
    g.PhotoGuard = { render, shrink, guard, avatarHTML, fillAvatars, hide };
})(window);
