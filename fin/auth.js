/**
 * fin/auth.js (v40) — نظام «الحسابات» (المصروفات + الإيرادات والعمولات + الخسائر + الأرباح والخسائر)
 * نفس دخول برنامج أباتشي. الصلاحية: المدير، أو حساب «مخصص» ليه قسم «الحسابات» (عرض / تعديل) — والسيرفر بيتأكد في كل طلب.
 * بيستخدم نفس محرك تخزين الموارد البشرية (../hr/storage.js) على بيانات منفصلة (f).
 */
const AuthModule = (() => {
    const call = (method, url, data) => Store.request(method, url, data);
    async function logout() { try { await call('POST', '/api/logout'); } catch (e) {} }
    let BOOTED = null;
    async function load() {
        if (BOOTED) return BOOTED;
        try { BOOTED = await Store.boot(); }
        catch (e) {
            if (e.message === Store.NOT_LOGGED) { location.replace('../index.html'); return null; }
            if (/صلاحية على نظام الحسابات|حساب موظف|مش مفتوحله نظام/.test(e.message)) { location.replace('../systems.html'); return null; }
            throw e;
        }
        return BOOTED;
    }
    const canEdit = () => !!(BOOTED && BOOTED.perms && BOOTED.perms.fin === 'e');
    // v43: محرر حسابات = يسجّل إيرادات ومصروفات بس (من غير لوحة الأرباح والخسائر)
    const finEd = () => !!(BOOTED && BOOTED.perms && BOOTED.perms.finEd);
    async function requireLogin() {
        let b;
        try { b = await load(); } catch (e) { alert(e.message); return null; }
        return b ? b.user : null;
    }
    function ui(b) {
        const sb = document.querySelector('aside.sidebar'); if (!sb || sb.dataset.fin) return;
        sb.dataset.fin = '1';
        if (finEd()) { sb.querySelectorAll('a[href*="dashboard.html"]').forEach(a => a.remove()); document.querySelectorAll('.app-nav a[href*="dashboard.html"]').forEach(a => a.remove()); }
        const ref = sb.querySelector('a.ni,a.nav-item'), cls = ref ? ref.className.replace(/\bactive\b/, '').trim() : 'ni';
        const out = [...sb.querySelectorAll('a[href]')].find(a => /index\.html$/.test(a.getAttribute('href')));
        const add = (href, ic, txt) => { const a = document.createElement('a'); a.href = href; a.className = cls; a.innerHTML = `<i class="fas ${ic}"></i><span>${txt}</span>`; if (out) out.parentNode.insertBefore(a, out); else sb.appendChild(a); };
        add('../chat.html', 'fa-comments', 'الشات');
        add('../team.html', 'fa-address-card', 'فريق العمل');   // v41
        let sys = []; try { sys = (JSON.parse(sessionStorage.getItem('apache_hr_session')) || {}).user.systems || []; } catch (e) {}
        if (sys.length !== 1) add('../systems.html?pick=1', 'fa-table-cells-large', 'تبديل النظام');
        if (!canEdit() && !document.getElementById('roBanner')) {
            const bn = document.createElement('div'); bn.id = 'roBanner';
            bn.style.cssText = 'margin:10px 16px 0;padding:8px 12px;border-radius:10px;background:rgba(96,165,250,.12);border:1px solid rgba(96,165,250,.35);color:#bfdbfe;font-size:.78rem;font-weight:700';
            bn.textContent = 'صلاحيتك في نظام الحسابات عرض بس — أي تعديل هيترفض.';
            const main = document.querySelector('.main'); if (main) main.insertBefore(bn, main.firstChild);
        }
        const ft = document.querySelector('footer.footer, .foot');
        // v43: حقوق المطوّر بتتحط مرة واحدة من compact.js
    }
    load().then(b => { if (!b) return; if (finEd() && /dashboard\.html$/.test(location.pathname)) { location.replace('./income.html'); return; } const go = () => ui(b); if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go(); }).catch(() => {});
    return { logout, requireLogin, call, canEdit };
})();
