/* v45 — الحسابات المحفوظة على الجهاز + الدخول بالبصمة / الوش / قفل الموبايل (Passkey)
   - مفيش أي باسورد بيتحفظ على الجهاز: بنحفظ اسم المستخدم والاسم بس
   - البصمة: الجهاز بيعمل مفتاح سري مابيخرجش منه أبداً، والسيرفر بيتأكد بالمفتاح العام */
(function () {
  if (window.ApachePK) return;
  const API = window.APACHE_API_URL || 'https://vapzbbivmambpfqbeavg.supabase.co/functions/v1/api';
  const KEY = 'apache_saved_v45';
  const tok = () => { try { return sessionStorage.getItem('apache_hr_token') || ''; } catch (e) { return ''; } };
  async function call(path, data) {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ method: 'POST', path, data: data || {}, token: tok() }) });
    const j = await r.json().catch(() => ({ error: 'السيرفر مردّش' }));
    if (!j.ok) throw new Error(j.error || 'حصلت مشكلة');
    return j.result;
  }
  const enc = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const dec = s => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };

  /* ---------- الحسابات المحفوظة ---------- */
  const list = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } };
  const put = l => { try { localStorage.setItem(KEY, JSON.stringify(l.slice(0, 8))); } catch (e) {} };
  const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  function save(u) {   // u: { u: username, n: name, r: role label }
    if (!u || !u.u) return;
    const l = list(), old = l.find(x => same(x.u, u.u));
    put([Object.assign({}, old || {}, u, { at: Date.now() })].concat(l.filter(x => !same(x.u, u.u))));
  }
  function forget(username) { put(list().filter(x => !same(x.u, username))); }
  function setCred(username, cred) { const l = list(); l.forEach(x => { if (same(x.u, username)) x.cred = cred || ''; }); put(l); }
  const credOf = username => (list().find(x => same(x.u, username)) || {}).cred || '';

  /* ---------- البصمة ---------- */
  async function supported() {
    try { return !!(window.PublicKeyCredential && PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); }
    catch (e) { return false; }
  }
  const devName = () => { const ua = navigator.userAgent; return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'جهاز'; };
  const why = e => e && e.name === 'SecurityError' ? 'الموقع ده مش بيدعم البصمة' : e && e.name === 'NotAllowedError' ? 'اتلغت أو خلص الوقت' : e && e.name === 'InvalidStateError' ? 'البصمة متفعلة على الجهاز ده بالفعل' : (e && e.message) || 'حصلت مشكلة';
  // الآيفون بيطلب إن البصمة تبدأ على طول من الدوسة — فبنجيب التحدّي من السيرفر قبلها
  const PRE = {};
  async function prep(kind) {
    const p = PRE[kind];
    if (p && Date.now() - p.t < 150000) return p.v;
    const v = call(kind === 'reg' ? '/api/passkey/reg-start' : '/api/passkey/start');
    PRE[kind] = { t: Date.now(), v }; v.catch(() => { delete PRE[kind]; });
    return v;
  }
  const take = async kind => { const v = await prep(kind); delete PRE[kind]; return v; };
  // تفعيل البصمة للحساب اللي داخل دلوقتي على الجهاز ده
  async function register(username) {
    if (!await supported()) throw new Error('الجهاز ده مش بيدعم الدخول بالبصمة أو الوش');
    const st = await take('reg');
    let c;
    try {
      c = await navigator.credentials.create({ publicKey: {
        challenge: dec(st.challenge), rp: { name: 'Apache', id: location.hostname },
        user: { id: dec(st.user.id), name: st.user.name, displayName: st.user.displayName },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        excludeCredentials: (st.exclude || []).map(id => ({ type: 'public-key', id: dec(id) })), timeout: 60000, attestation: 'none' } });
    } catch (e) { throw new Error(why(e)); }
    const r = c.response;
    if (!r.getPublicKey || !r.getPublicKeyAlgorithm) throw new Error('المتصفح ده قديم — حدّثه وجرّب تاني');
    const out = await call('/api/passkey/reg-finish', { id: st.id, credId: c.id, clientDataJSON: enc(r.clientDataJSON), publicKey: enc(r.getPublicKey()), alg: r.getPublicKeyAlgorithm(), device: devName() });
    if (username) { if (!list().some(x => same(x.u, username))) save({ u: username, n: st.user.displayName || username }); setCred(username, out.credId); }
    return out.credId;
  }
  // الدخول بالبصمة (من صفحة الدخول) — بيرجع { success, user }
  async function login(username) {
    const cred = credOf(username);
    if (!cred) throw new Error('البصمة مش متفعلة للحساب ده على الجهاز ده');
    const st = await take('login');
    let a;
    try {
      a = await navigator.credentials.get({ publicKey: { challenge: dec(st.challenge), rpId: location.hostname, allowCredentials: [{ type: 'public-key', id: dec(cred) }], userVerification: 'required', timeout: 60000 } });
    } catch (e) { throw new Error(why(e)); }
    const r = a.response, body = { id: st.id, credId: a.id, clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.authenticatorData), signature: enc(r.signature) };
    try { return await Store.request('POST', '/api/passkey/login', body); }
    catch (e) { if (/مش متسجلة/.test(e.message)) setCred(username, ''); throw e; }
  }
  async function remove(username) {
    const cred = credOf(username);
    if (cred) try { await call('/api/passkey/remove', { credId: cred }); } catch (e) {}
    setCred(username, '');
  }
  window.ApachePK = { list, save, forget, setCred, credOf, supported, register, login, remove, prep };
})();
