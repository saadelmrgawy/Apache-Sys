// @ts-nocheck
/**
 * إدارة شركة طلبات - شركة أباتشي — سيرفر Supabase (Edge Function اسمها api)
 * ------------------------------------------------------------------------
 * v22: البيانات بقت في قاعدة بيانات Supabase (Postgres) بدل جوجل شيت — أسرع بكتير في الحفظ والمسح والتحميل.
 * نفس مسارات Code.gs القديمة بالظبط (الصفحات بتكلّم /functions/v1/api بنفس الطريقة)، ونفس قواعد الصلاحيات:
 *   - مفيش أي جدول مفتوح للمتصفح: الجداول في schema اسمها apache، والسيرفر ده بس اللي بيقرا ويكتب فيها.
 *   - admin (مدير النظام) | user (محرر) | viewer (مشاهد مربوط بجهة) — والسيرفر هو اللي بيتأكد من كل طلب.
 *
 * الجداول (بتتعمل لوحدها أول مرة، أو من ملف supabase.sql):
 *   apache.kv        كل مجموعة بيانات (couriers / orgUnits / monthlyTargets / dailyHours ...) = صف فيه JSON
 *   apache.report    السحبة: صف لكل مندوب في كل يوم (التاريخ + الإيدي + الأرقام)
 *   apache.users     الحسابات (الهاش بس، مفيش باسوردات)
 *   apache.audit     سجل الحسابات
 *   apache.meta      أرقام النسخ والإعدادات الداخلية
 *   apache.sessions / apache.fails   الجلسات وحماية التخمين
 *
 * النشر: Supabase > Edge Functions > Deploy a new function > Via Editor > الاسم api > الصق الملف ده كله > Deploy
 *        وبعدين من تفاصيل الفنكشن: اقفل «Enforce JWT verification» (الحماية بتتم هنا جوه الكود بالتوكن).
 */
import postgres from 'npm:postgres@3.4.5';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

const DB_URL = Deno.env.get('SUPABASE_DB_URL') || Deno.env.get('DATABASE_URL') || '';
const sql = postgres(DB_URL, { prepare: false, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(DB_URL) ? false : 'prefer', max: 4, idle_timeout: 30, connect_timeout: 15, onnotice: () => {} });

var NOT_LOGGED = 'غير مسجل الدخول';
var SESSION_SEC = 24 * 3600;
var FAIL_MAX = 5, LOCK_SEC = 30;
var ROLES = ['admin', 'user', 'viewer', 'custom', 'recruit', 'emp', 'kiosk'];   // v47.2: kiosk = حساب شاشة الفرع (بيعرض كود الحضور بس)
  // v40: emp = موظف في الموارد البشرية (مشاهد لنفسه بس: حضوره وانصرافه وأداؤه)
  // v38: recruit = حساب نظام الاستقطاب بس (مسوّق / تحضير / تواصل / مسؤول تسويق)  // user = محرر ، viewer = مشاهد لجهة واحدة ، custom = صلاحيات مخصصة لكل قسم (v37)
var SCOPE_TYPES = ['supervisor', 'office', 'followup', 'zone', 'hub', 'areaManager', 'governorate', 'ops', 'perf'];
var ALL_SCOPE = '*';                                  // مشاهد «كل الفريق» (مثلاً فريق المتابعة كله)
var STR_FIELDS = { id: 1, emp: 1, empId: 1, nationalId: 1, phone: 1 };   // دايماً نص حتى لو اتكتب رقم
var NAME_RE = /^[\w.-]{1,64}$/;
var HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{64}$/;
var TZ = 'Africa/Cairo';
var LAZY = { dailyHours: 1, walletSnap: 1 };                         // مجموعات كبيرة: بتتقري من القاعدة وقت الطلب بس

/* ================= الجداول ================= */
var SCHEMA_SQL = `
create schema if not exists apache;
create table if not exists apache.meta (key text primary key, value text not null);
create table if not exists apache.users (
  id integer primary key, username text not null, full_name text not null default '', role text not null,
  national_id text not null default '', pass_hash text not null, created_at text not null default '',
  scope_type text not null default '', scope_name text not null default '');
alter table apache.users add column if not exists phone text not null default '';
alter table apache.users add column if not exists pass_enc text not null default '';
alter table apache.users add column if not exists position text not null default '';
alter table apache.users add column if not exists hr_link text not null default '';
alter table apache.users add column if not exists sys text not null default '';
alter table apache.users add column if not exists must_change text not null default '';
alter table apache.audit add column if not exists sys text not null default '';
create table if not exists apache.user_photo (user_id integer primary key, thumb text not null, img text not null, ver text not null, updated_at timestamptz not null default now());
alter table apache.user_photo enable row level security;
create table if not exists apache.kv (
  name text primary key, value json not null, ver text not null, size integer not null default 0,
  updated_at timestamptz not null default now());
create table if not exists apache.report (
  date date not null, id text not null,
  planned double precision, worked double precision, shifts double precision, break_h double precision,
  late double precision, early_out double precision, no_show double precision, excused double precision,
  orders double precision, orders_done double precision, deliv double precision, deliv_done double precision,
  lost_h double precision, lost_earn double precision, notif double precision, accepted double precision,
  cancelled double precision, gps_pick double precision, gps_drop double precision);
create index if not exists report_date_idx on apache.report (date);
create index if not exists report_id_date_idx on apache.report (id, date);
create table if not exists apache.audit (
  n bigserial primary key, at text not null default '', by text not null default '', action text not null default '',
  user_id text not null default '', username text not null default '', details text not null default '');
create table if not exists apache.sessions (token_hash text primary key, user_id integer not null, expires_at timestamptz not null);
create table if not exists apache.fails (k text primary key, n integer not null default 0, locked_until timestamptz, expires_at timestamptz not null);
alter table apache.meta enable row level security;
alter table apache.users enable row level security;
alter table apache.kv enable row level security;
alter table apache.report enable row level security;
alter table apache.audit enable row level security;
alter table apache.sessions enable row level security;
alter table apache.fails enable row level security;
create table if not exists apache.user_alias (uname text primary key, user_id integer not null, pass_hash text not null, pass_enc text not null default '',
  from_id integer not null default 0, from_role text not null default '', created_at timestamptz not null default now());
create index if not exists user_alias_uid_idx on apache.user_alias (user_id);
alter table apache.user_alias enable row level security;
create table if not exists apache.wallet_day (date date primary key, at timestamptz not null default now(), by text not null default '', file text not null default '', rows jsonb not null default '[]'::jsonb);
alter table apache.wallet_day enable row level security;
create table if not exists apache.passkey (cred_id text primary key, user_id integer not null, pubkey text not null, alg integer not null, rp_id text not null,
  sign_count bigint not null default 0, device text not null default '', created_at timestamptz not null default now(), last_used timestamptz);
create index if not exists passkey_uid_idx on apache.passkey (user_id);
alter table apache.passkey enable row level security;
create table if not exists apache.passkey_chal (id text primary key, chal text not null, user_id integer not null default 0, exp timestamptz not null);
alter table apache.passkey_chal enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema apache from anon, authenticated';
    execute 'revoke all on schema apache from anon, authenticated';
  end if;
end $$;
`;
var schemaReady = null;
function ensureSchema() {
  if (!schemaReady) schemaReady = sql.unsafe(SCHEMA_SQL + CHAT_SQL + RC_SQL + HR_SQL).then(function () { return true; }, function (e) { schemaReady = null; throw e; });
  return schemaReady;
}

/* ================= أدوات ================= */
function fail(m) { throw new Error(m); }
function sha(s) { return createHash('sha256').update(String(s)).digest('hex'); }
function safeEq(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function same(a, b) { return String(a).trim().toLowerCase() === String(b).trim().toLowerCase(); }
function newVer() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
function isPlain(o) { return o !== null && typeof o === 'object' && !Array.isArray(o); }
function clone(v) { return v == null ? v : structuredClone(v); }
function cairoDate(d, withDay) {
  var p = {}; new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d || new Date()).forEach(function (x) { p[x.type] = x.value; });
  return p.year + '-' + p.month + (withDay ? '-' + p.day : '');
}
// JSON جاهز من القاعدة (بيتجمّع في Postgres نفسه)
function raw(text) { return JSON.parse(text); }

/* ================= حالة الطلب الحالي =================
   كل طلب بيتنفذ لوحده (واحد ورا التاني جوه السيرفر)، وكل الكتابة بتتعمل في transaction واحدة في الآخر.
   S = لقطة من القاعدة للطلب ده: meta + users + المجموعات (من الذاكرة لو متغيرتش). */
var S = null;
var MEM = { kv: new Map(), calc: new Map(), ridx: null };
var AUDIT_BY = '', AUDIT_HOW = '';

async function loadSnap(db) {
  var meta = {}, users, kvs;
  (await db`select key, value from apache.meta`).forEach(function (r) { meta[r.key] = r.value; });
  users = (await db`select id, username, full_name, role, national_id, pass_hash, created_at, scope_type, scope_name, phone, pass_enc, position, hr_link, sys, must_change from apache.users order by id`).map(function (r) {
    return { id: Number(r.id), username: r.username, fullName: r.full_name || '', role: ROLES.indexOf(r.role) >= 0 ? r.role : 'viewer',
      nationalId: r.national_id || '', passHash: r.pass_hash, createdAt: r.created_at || '', scopeType: r.scope_type || '', scopeName: r.scope_name || '', phone: r.phone || '', passEnc: r.pass_enc || '', position: r.position || '', hrLink: r.hr_link || '', sys: r.sys || '', mustChange: r.must_change || '' };
  });
  kvs = await db`select name, ver, size from apache.kv`;
  var names = {}, need = [];
  kvs.forEach(function (r) {
    names[r.name] = r.ver;
    var m = MEM.kv.get(r.name);
    if (!LAZY[r.name] && (!m || m.ver !== r.ver)) need.push(r.name);
  });
  if (need.length) {
    (await db`select name, ver, value::text as v from apache.kv where name = any(${need})`).forEach(function (r) {
      MEM.kv.set(r.name, { ver: r.ver, value: JSON.parse(r.v) });
    });
  }
  Array.from(MEM.kv.keys()).forEach(function (n) { if (!(n in names)) MEM.kv.delete(n); });
  S = { db: db, meta: meta, metaDirty: {}, users: users, usersDirty: false, names: names, kvDirty: new Map(), audit: [], memAfter: [], monthRaw: {} };
  await loadReportIndex(db);
}

async function flush(db) {
  var k;
  for (k in S.metaDirty) {
    var v = S.meta[k];
    if (v == null) await db`delete from apache.meta where key = ${k}`;
    else await db`insert into apache.meta (key, value) values (${k}, ${String(v)}) on conflict (key) do update set value = excluded.value`;
  }
  for (var e of S.kvDirty) {
    var name = e[0], val = e[1];
    if (val === null) { await db`delete from apache.kv where name = ${name}`; S.memAfter.push([name, null]); continue; }
    var txt = JSON.stringify(val), ver = newVer();
    await db`insert into apache.kv (name, value, ver, size, updated_at) values (${name}, ${txt}::text::json, ${ver}, ${txt.length}, now())
             on conflict (name) do update set value = excluded.value, ver = excluded.ver, size = excluded.size, updated_at = now()`;
    S.memAfter.push([name, LAZY[name] ? null : { ver: ver, value: val }]);
  }
  if (S.usersDirty) {
    var ids = S.users.map(function (u) { return Number(u.id); });
    await db`delete from apache.users where not (id = any(${ids}::int[]))`;
    if (S.users.length) {
      var rows = S.users.map(function (u) {
        return { id: Number(u.id), username: String(u.username), full_name: String(u.fullName || ''), role: String(u.role), national_id: String(u.nationalId || ''),
          pass_hash: String(u.passHash), created_at: String(u.createdAt || ''), scope_type: String(u.scopeType || ''), scope_name: String(u.scopeName || ''), phone: String(u.phone || ''), pass_enc: String(u.passEnc || ''), position: String(u.position || ''), hr_link: String(u.hrLink || ''), sys: String(u.sys || ''), must_change: String(u.mustChange || '') };
      });
      await db`insert into apache.users ${db(rows)} on conflict (id) do update set username = excluded.username, full_name = excluded.full_name,
               role = excluded.role, national_id = excluded.national_id, pass_hash = excluded.pass_hash, created_at = excluded.created_at,
               scope_type = excluded.scope_type, scope_name = excluded.scope_name, phone = excluded.phone, pass_enc = excluded.pass_enc, position = excluded.position, hr_link = excluded.hr_link, sys = excluded.sys, must_change = excluded.must_change`;
    }
  }
  if (S.audit.length) {
    var ar = S.audit.map(function (r) { return { at: String(r[0] || ''), by: String(r[1] || ''), action: String(r[2] || ''), user_id: String(r[3] == null ? '' : r[3]), username: String(r[4] || ''), details: String(r[5] || '').slice(0, 6000), sys: String(r[6] || 'acc') }; });
    await db`insert into apache.audit ${db(ar)}`;
  }
}
function afterCommit() {
  S.memAfter.forEach(function (x) { if (x[1]) MEM.kv.set(x[0], x[1]); else MEM.kv.delete(x[0]); });
}

/* ---------- الخصائص (بدل PropertiesService) ---------- */
function props() {
  return {
    getProperty: function (k) { return S.meta[k] == null ? null : S.meta[k]; },
    setProperty: function (k, v) { S.meta[k] = String(v); S.metaDirty[k] = 1; },
    deleteProperty: function (k) { delete S.meta[k]; S.meta[k] = null; S.metaDirty[k] = 1; },
    getProperties: function () { var o = {}; Object.keys(S.meta).forEach(function (k) { if (S.meta[k] != null) o[k] = S.meta[k]; }); return o; }
  };
}
/* v26: كلمة المرور المقروءة للمدير — AES-256-GCM. المفتاح في السيرفر بس (APACHE_PASS_KEY أو مفتاح عشوائي في apache.meta)
   والدخول نفسه لسه بالهاش (PBKDF2). محدش يقدر يفك التشفير غير السيرفر، ومش بيرجّعها غير لمدير النظام. */
function passKey(create) {
  var env = (typeof Deno !== 'undefined' && Deno.env.get('APACHE_PASS_KEY')) || '';
  if (env) return createHash('sha256').update(env).digest();
  var p = props(), k = p.getProperty('PASS_KEY');
  if (!k) { if (!create) return null; k = randomBytes(32).toString('base64'); p.setProperty('PASS_KEY', k); }
  return Buffer.from(k, 'base64');
}
function encPw(plain) {
  plain = String(plain == null ? '' : plain).slice(0, 200);
  if (!plain) return '';
  var iv = randomBytes(12), c = createCipheriv('aes-256-gcm', passKey(true), iv);
  var ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return 'v1:' + iv.toString('base64') + ':' + c.getAuthTag().toString('base64') + ':' + ct.toString('base64');
}
function decPw(enc) {
  try {
    var p = String(enc || '').split(':'); if (p.length !== 4 || p[0] !== 'v1') return '';
    var key = passKey(false); if (!key) return '';
    var dc = createDecipheriv('aes-256-gcm', key, Buffer.from(p[1], 'base64'));
    dc.setAuthTag(Buffer.from(p[2], 'base64'));
    return Buffer.concat([dc.update(Buffer.from(p[3], 'base64')), dc.final()]).toString('utf8');
  } catch (e) { return ''; }
}
// الهاش + النسخة المشفّرة مع بعض. لو الصفحة مبعتتش الباسورد نفسه (نسخة قديمة) النسخة المشفّرة بتتمسح عشان متبقاش غلط
function setPw(u, d) {
  u.passHash = String(d.passHash);
  u.passEnc = d.passPlain ? encPw(d.passPlain) : '';
}
// تليفون مصري: 01xxxxxxxxx → 201xxxxxxxxx (صيغة واتساب)
function cleanPhone(s) {
  var t = String(s == null ? '' : s).replace(/[٠-٩]/g, function (c) { return c.charCodeAt(0) - 0x0660; }).replace(/[^\d]/g, '');
  if (t.indexOf('00') === 0) t = t.slice(2);
  if (/^1\d{9}$/.test(t)) t = '20' + t;
  if (/^01\d{9}$/.test(t)) t = '2' + t;
  return t.slice(0, 15);
}
function bump(name) { var v = newVer(); props().setProperty('v:' + name, v); return v; }

/* ---------- كاش الحسابات التقيلة (في ذاكرة السيرفر، بالنسخة) ---------- */
function bigGet(key) { var h = MEM.calc.get(key); return h == null ? null : h; }
function bigPut(key, str) {
  if (MEM.calc.size > 40) MEM.calc.delete(MEM.calc.keys().next().value);
  MEM.calc.set(key, str);
}

/* ---------- المجموعات ---------- */
// نفس شكل البيانات اللي كان بيرجع من الشيت: الحقول الفاضية بتتشال، والإيدي/التليفون/الرقم القومي نص دايماً
function normalize(value) {
  if (Array.isArray(value) && value.length && value.every(isPlain)) {
    return value.map(function (o) {
      var r = {};
      Object.keys(o).forEach(function (k) {
        var v = o[k];
        if (v === undefined || v === null || v === '') return;
        if (typeof v === 'number') { if (!isFinite(v)) return; if (STR_FIELDS[k]) v = String(v); }
        r[k] = v;
      });
      return r;
    }).filter(function (o) { return Object.keys(o).length; });
  }
  return value;
}
function hasCollection(name) { return S.kvDirty.has(name) ? S.kvDirty.get(name) !== null : (name in S.names); }
function readCollection(name) {
  if (S.kvDirty.has(name)) { var d = S.kvDirty.get(name); return d === null ? undefined : clone(d); }
  if (!(name in S.names)) return undefined;
  var m = MEM.kv.get(name);
  if (!m || m.ver !== S.names[name]) fail('خطأ داخلي: المجموعة ' + name + ' متحمّلتش');
  return clone(m.value);
}
async function readCollectionAsync(name) {
  if (S.kvDirty.has(name) || !LAZY[name]) return readCollection(name);
  if (!(name in S.names)) return undefined;
  var r = await S.db`select value::text as v from apache.kv where name = ${name}`;
  return r.length ? JSON.parse(r[0].v) : undefined;
}
async function readCollectionText(name) {      // للمجموعات الكبيرة: JSON جاهز من غير فك
  if (S.kvDirty.has(name) || !LAZY[name]) { var v = readCollection(name); return v === undefined ? undefined : JSON.stringify(v); }
  if (!(name in S.names)) return undefined;
  var r = await S.db`select value::text as v from apache.kv where name = ${name}`;
  return r.length ? r[0].v : undefined;
}
var colRead = readCollection;
function writeCollection(name, value) {
  if (value === null || value === undefined) { S.kvDirty.set(name, null); return; }
  S.kvDirty.set(name, normalize(clone(value)));
}
function deleteCollection(name) { S.kvDirty.set(name, null); }
function listCollections() {
  var out = {};
  Object.keys(S.names).forEach(function (n) { out[n] = 1; });
  S.kvDirty.forEach(function (v, n) { if (v === null) delete out[n]; else out[n] = 1; });
  return Object.keys(out).filter(function (n) { return NAME_RE.test(n) && n.charAt(0) !== '_'; }).sort();
}

/* ---------- المستخدمين ---------- */
function readUsers() { return S.users.map(function (u) { return Object.assign({}, u); }); }
function writeUsers(list) {
  try { auditUsers(readUsers(), list); } catch (e) {}
  S.users = list.map(function (u) { return Object.assign({}, u); });
  S.usersDirty = true;
}

/* ================= الجلسات وحماية التخمين (جداول، عشان تفضل بين الطلبات) ================= */
async function newSession(uid) {
  var t = (randomUUID() + randomUUID()).replace(/-/g, '');
  await S.db`insert into apache.sessions (token_hash, user_id, expires_at) values (${sha(t)}, ${uid}, now() + make_interval(secs => ${SESSION_SEC}))`;
  return t;
}
async function authUser(token) {
  if (!token) fail(NOT_LOGGED);
  var r = await S.db`select user_id from apache.sessions where token_hash = ${sha(token)} and expires_at > now()`;
  if (!r.length) fail(NOT_LOGGED);
  var uid = Number(r[0].user_id);
  var u = S.users.filter(function (x) { return x.id === uid; })[0];
  if (!u) fail(NOT_LOGGED);
  return Object.assign({}, u);
}
async function checkLock(k) {
  var r = await sql`select 1 from apache.fails where k = ${sha(k)} and locked_until > now()`;
  if (r.length) fail('مقفل مؤقتاً. انتظر ' + LOCK_SEC + ' ثانية');
}
// بيتكتب برّه الـ transaction عشان العدّاد يفضل محفوظ حتى لو الطلب فشل
async function regFail(k) {
  var h = sha(k);
  var r = await sql`insert into apache.fails (k, n, expires_at) values (${h}, 1, now() + interval '10 minutes')
    on conflict (k) do update set n = case when apache.fails.expires_at < now() then 1 else apache.fails.n + 1 end, expires_at = now() + interval '10 minutes'
    returning n`;
  var n = Number(r[0].n);
  if (n >= FAIL_MAX) { await sql`update apache.fails set n = 0, locked_until = now() + make_interval(secs => ${LOCK_SEC}) where k = ${h}`; return 0; }
  return FAIL_MAX - n;
}
async function clearFail(k) { await sql`delete from apache.fails where k = ${sha(k)}`; }

/* ================= السحبة: الأعمدة ================= */
var REPORT_COLS = ['date', 'id', 'planned', 'worked', 'shifts', 'breakH', 'late', 'earlyOut', 'noShow', 'excused',
  'orders', 'ordersDone', 'deliv', 'delivDone', 'lostH', 'lostEarn', 'notif', 'accepted', 'cancelled', 'gpsPick', 'gpsDrop'];
var REPORT_DB = ['date', 'id', 'planned', 'worked', 'shifts', 'break_h', 'late', 'early_out', 'no_show', 'excused',
  'orders', 'orders_done', 'deliv', 'deliv_done', 'lost_h', 'lost_earn', 'notif', 'accepted', 'cancelled', 'gps_pick', 'gps_drop'];
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function loadReportIndex(db) {
  var ver = props().getProperty('v:report') || '0';
  if (MEM.ridx && MEM.ridx.ver === ver) return;
  var rows = await db`select date::text as d, count(*)::int as n from apache.report group by date order by date`;
  MEM.ridx = { ver: ver, val: { ver: ver, cols: REPORT_COLS, dates: rows.map(function (r) { return { date: r.d, n: Number(r.n) }; }) } };
}
function reportIndex() { return JSON.parse(JSON.stringify(MEM.ridx.val)); }
var AUDIT_LBL = { username: 'اسم المستخدم', fullName: 'الاسم', role: 'الصلاحية', nationalId: 'الرقم القومي', phone: 'التليفون', scopeType: 'نوع الجهة', scopeName: 'الجهة', position: 'المسمى الوظيفي', hrLink: 'مربوط بموظف', sys: 'الأنظمة' };
var ENC_TAG = '#enc:';
function snapUser(u) { var o = {}; Object.keys(AUDIT_LBL).forEach(function (k) { o[AUDIT_LBL[k]] = u[k] == null ? '' : String(u[k]); }); if (u.passEnc) o['كلمة المرور'] = ENC_TAG + u.passEnc; o['اتعمل'] = u.createdAt || ''; return o; }
function auditAdd(rows) { if (rows.length) S.audit = S.audit.concat(rows); }

function auditUsers(before, after) {
  var at = new Date().toISOString(), by = AUDIT_BY || '—', rows = [], bi = {}, ai = {};
  before.forEach(function (u) { bi[u.id] = u; }); after.forEach(function (u) { ai[u.id] = u; });
  after.forEach(function (u) {
    var o = bi[u.id];
    if (!o) { rows.push([at, by, 'إضافة حساب' + (AUDIT_HOW ? ' (' + AUDIT_HOW + ')' : ''), u.id, u.username, JSON.stringify(snapUser(u))]); return; }
    var ch = [];
    Object.keys(AUDIT_LBL).forEach(function (k) { if (String(o[k] == null ? '' : o[k]) !== String(u[k] == null ? '' : u[k])) ch.push({ f: AUDIT_LBL[k], from: String(o[k] == null ? '' : o[k]), to: String(u[k] == null ? '' : u[k]) }); });
    if (o.passHash !== u.passHash) ch.push({ f: 'كلمة المرور', from: o.passEnc ? ENC_TAG + o.passEnc : '••••', to: u.passEnc ? ENC_TAG + u.passEnc : 'اتغيّرت' });
    if (ch.length) rows.push([at, by, (AUDIT_HOW || 'تعديل حساب'), u.id, u.username, JSON.stringify({ changes: ch, now: snapUser(u) })]);
  });
  before.forEach(function (o) { if (!ai[o.id]) rows.push([at, by, 'حذف حساب', o.id, o.username, JSON.stringify(snapUser(o))]); });
  auditAdd(rows);
}
async function auditRead(d) {
  var n = Math.max(50, Math.min(5000, Number(d.limit) || 1000)), sy = String(d.sys || '');
  var r = sy ? await S.db`select at, by, action, user_id, username, details, sys from apache.audit where sys = ${sy} order by n desc limit ${n}`
    : await S.db`select at, by, action, user_id, username, details, sys from apache.audit order by n desc limit ${n}`;
  // الباسوردات في السجل متخزنة متشفّرة، وبتتفك هنا بس (السجل للمدير بس)
  var unEnc = function (s) { return String(s || '').indexOf(ENC_TAG) < 0 ? s : String(s).replace(/#enc:(v1:[A-Za-z0-9+\/=]+:[A-Za-z0-9+\/=]+:[A-Za-z0-9+\/=]+)/g, function (_, e) { var p = decPw(e); return p ? JSON.stringify(p).slice(1, -1) : '(مش متاحة)'; }); };
  return { rows: r.map(function (x) { return { at: x.at, by: x.by, action: x.action, userId: x.user_id === '' ? '' : (isFinite(+x.user_id) ? +x.user_id : x.user_id), username: x.username, details: unEnc(x.details), sys: x.sys || 'acc' }; }) };
}

/* ================= v41: سجل العمليات (كل تعديل مهم في الأنظمة الأربعة — للمدير بس) ================= */
var COL_LBL = { couriers: 'المناديب', orgUnits: 'الهيكلة والجهات (مقرات/زونات/مشرفين/مكاتب/متابعة)', monthlyTargets: 'التارجت الشهري', hubTargets: 'تارجت المقرات',
  fleetSettings: 'إعدادات الأسطول', supervisorFleet: 'أسطول المشرفين', hubTracking: 'متابعة المقرات', reportCouriers: 'مناديب السحبة', dailyHours: 'ساعات السحبة اليومية',
  autoReactivated: 'اللي اترجعوا شغال تلقائي', bookings: 'الحجوزات', rcStaff: 'سجلات الاستقطاب',
  employees: 'الموظفين', payrollCfg: 'إعدادات المرتبات والورديات', payMonths: 'شهور المرتبات', reportRecipients: 'مستلمين التقارير', empLists: 'قوائم الموظفين',
  penCfg: 'لائحة الجزاءات', rewCfg: 'لائحة المكافآت', companyInfo: 'بيانات الشركة', contracts: 'العقود', extContracts: 'العقود الخارجية', contractsTexts: 'نصوص العقود', hrxTpl: 'قوالب الإكسل',
  expenses: 'المصروفات', expTemplates: 'بنود المصروفات الثابتة', expOverrides: 'تعديلات مبالغ البنود', expCfg: 'إعدادات المصروفات', finMoves: 'الإيرادات والعمولات والخسائر', finCfg: 'بنود الحسابات' };
function colLbl(n) { n = String(n || ''); if (/^pay_\d{4}-\d{2}$/.test(n)) return 'المرتبات والحضور — شهر ' + n.slice(4); if (/^tpl\./.test(n)) return 'قالب: ' + n.slice(4); return COL_LBL[n] || n; }
function recNm(o) {
  if (!isPlain(o)) return String(o).slice(0, 60);
  var n = o.nameAr || o.name || o.fullName || o.title || o.riderName || o.desc || o.note || o.cat || (o.amount != null ? o.amount + ' ج' : '') || '';
  return (String(n).slice(0, 50) + (o.id != null ? ' #' + String(o.id).slice(0, 20) : '')).trim();
}
// الفرق بين نسختين من مجموعة: اتضاف / اتعدّل / اتمسح (بالأسماء)
function colDiff(a, b) {
  var out = {};
  if (Array.isArray(a) || Array.isArray(b)) {
    a = Array.isArray(a) ? a : []; b = Array.isArray(b) ? b : [];
    var key = function (o, i) { return isPlain(o) && o.id != null ? 'i' + String(o.id) : 'x' + i; }, A = {}, B = {};
    a.forEach(function (o, i) { A[key(o, i)] = o; }); b.forEach(function (o, i) { B[key(o, i)] = o; });
    var add = [], ch = [], rm = [];
    Object.keys(B).forEach(function (k) { if (!(k in A)) add.push(recNm(B[k])); else if (JSON.stringify(A[k]) !== JSON.stringify(B[k])) ch.push(recNm(B[k]) + chFields(A[k], B[k])); });
    Object.keys(A).forEach(function (k) { if (!(k in B)) rm.push(recNm(A[k])); });
    var cut = function (l) { return l.length > 25 ? l.slice(0, 25).join(' ، ') + ' … و' + (l.length - 25) + ' كمان' : l.join(' ، '); };
    if (add.length) out['اتضاف (' + add.length + ')'] = cut(add);
    if (ch.length) out['اتعدّل (' + ch.length + ')'] = cut(ch);
    if (rm.length) out['اتمسح (' + rm.length + ')'] = cut(rm);
    out['العدد'] = a.length + ' ← ' + b.length;
    return out;
  }
  if (isPlain(a) || isPlain(b)) {
    a = isPlain(a) ? a : {}; b = isPlain(b) ? b : {};
    var ks = Object.keys(a).concat(Object.keys(b)).filter(function (k, i, x) { return x.indexOf(k) === i && JSON.stringify(a[k]) !== JSON.stringify(b[k]); });
    if (ks.length) out['اتغيّر'] = ks.slice(0, 30).join(' ، ') + (ks.length > 30 ? ' …' : '');
    return out;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out['اتغيّر'] = String(a == null ? '—' : a).slice(0, 80) + ' ← ' + String(b == null ? '—' : b).slice(0, 80);
  return out;
}
function chFields(x, y) {
  if (!isPlain(x) || !isPlain(y)) return '';
  var ks = Object.keys(x).concat(Object.keys(y)).filter(function (k, i, l) { return l.indexOf(k) === i && k !== 'updatedAt' && k !== 'ver' && JSON.stringify(x[k]) !== JSON.stringify(y[k]); });
  if (!ks.length) return '';
  return ' [' + ks.slice(0, 4).map(function (k) { var f = x[k], t = y[k], sm = function (v) { return v == null || v === '' ? '—' : typeof v === 'object' ? '…' : String(v).slice(0, 30); }; return k + ': ' + sm(f) + ' ← ' + sm(t); }).join('، ') + (ks.length > 4 ? '، …' : '') + ']';
}
var OP_LBL = { 'POST /api/report/finish': 'رفع سحبة', 'POST /api/report/rebuild': 'إعادة حساب السحبة', 'POST /api/report/delete': 'مسح أيام من السحبة', 'POST /api/mt/fix': 'تصحيح التارجت',
  'POST /api/ops/moves': 'العهدة: حركة تسليم/استلام', 'POST /api/ops/items': 'المخزن: تعديل الأصناف', 'POST /api/ops/wallet': 'المحافظ الإلكترونية', 'POST /api/ops/wallet-del': 'المحافظ الإلكترونية: مسح سحبة يوم', 'POST /api/org/rename': 'تغيير اسم جهة',
  'POST /api/rc/add': 'الاستقطاب: إضافة مرشح', 'POST /api/rc/edit': 'الاستقطاب: تعديل مرشح', 'POST /api/rc/act': 'الاستقطاب: تحريك مرشح', 'POST /api/rc/staff': 'الاستقطاب: السجلات',
  'POST /api/rc/settings': 'الاستقطاب: الإعدادات', 'POST /api/rc/targets': 'الاستقطاب: التارجت', 'POST /api/rc/link': 'ربط مستجد بإيدي طلبات', 'POST /api/rc/link2': 'الاستقطاب: ربط المتعيّن بإيدي طلبات', 'POST /api/restore': 'استعادة نسخة احتياطية',
  'GET /api/backup': 'تنزيل نسخة احتياطية', 'POST /api/team/photo': 'فريق العمل: الصورة الشخصية', 'POST /api/team/info': 'فريق العمل: البروفايل' };
var OP_SKIP = { 'POST /api/batch': 1, 'POST /api/login-salt': 1, 'POST /api/login': 1, 'POST /api/logout': 1, 'POST /api/init': 1, 'POST /api/migrate': 1, 'POST /api/account': 1, 'POST /api/admin/reset': 1,
  'POST /api/report/put': 1, 'POST /api/rc/del': 1, 'POST /api/chat/sysreport': 1, 'POST /api/reset-password': 1, 'POST /api/users': 1, 'POST /api/users/bulk': 1 };
var OP_KEEP = ['act', 'id', 'name', 'nameAr', 'date', 'month', 'type', 'from', 'to', 'kind', 'zone', 'hub', 'riderId', 'item', 'qty', 'stage'];
function opSum(d) {
  var o = {}; if (!isPlain(d)) return o;
  OP_KEEP.forEach(function (k) { var v = d[k]; if (v != null && v !== '' && typeof v !== 'object') o[k] = String(v).slice(0, 80); });
  if (Array.isArray(d.dates)) o['الأيام'] = d.dates.slice(0, 20).join('، ');
  if (Array.isArray(d.list)) o['عدد'] = d.list.length;
  if (Array.isArray(d.rows)) o['صفوف'] = d.rows.length;
  if (Array.isArray(d.moves)) o['حركات'] = d.moves.length;
  return o;
}
function opLog(sys, action, det) { try { auditAdd([[new Date().toISOString(), AUDIT_BY || '—', action, '', '', JSON.stringify(det || {}).slice(0, 6000), sys]]); } catch (e) {} }
// بعد كل طلب كتابة ناجح (في الطلبات اللي معندهاش تسجيل خاص)
function opAfter(key, path, data) {
  if (!S || S.opDone || OP_SKIP[key] || /^\/api\/(users|chat|acc)\//.test(path) || /^GET /.test(key) && key !== 'GET /api/backup') return;
  if (!AUDIT_BY) return;
  var det = Object.assign(opSum(data), S.opNote || {});
  opLog(sysOfKey(key, path) || 'sys', OP_LBL[key] || key.replace(/^POST |^PUT |^DELETE /, ''), det);
}
async function hrOpLog(tx, ws, action, det, by) {
  try { await tx`insert into apache.audit (at, by, action, user_id, username, details, sys) values (${new Date().toISOString()}, ${by || '—'}, ${action}, '', '', ${JSON.stringify(det || {}).slice(0, 6000)}, ${ws === 'f' ? 'fin' : 'hr'})`; } catch (e) { console.error('audit', e); }
}

/* ================= v41: فريق العمل (كل الحسابات بتشوف بعض: الاسم والمسمى والصورة) ================= */
var IMG_RE = /^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+\/=]+$/;
function roleTxt(u) {
  if (u.role === 'admin') return 'مدير النظام';
  if (u.role === 'user') return 'محرر النظام';
  if (u.role === 'recruit') return RC_SUB_LBL[u.scopeType] || 'الاستقطاب';
  if (u.role === 'viewer') return (SCOPE_LBL_AR[u.scopeType] || 'جهة') + (u.scopeName && u.scopeName !== ALL_SCOPE ? ' — ' + splitScope(u.scopeName).join('، ') : '');
  if (u.role === 'kiosk') return 'شاشة بصمة الفرع';
  if (u.role === 'emp') return 'موظف';
  return 'صلاحيات مخصصة';
}
var SCOPE_LBL_AR = { supervisor: 'مشرف', office: 'مكتب', followup: 'متابعة', hub: 'مقر', zone: 'زون', areaManager: 'مدير مقر', governorate: 'محافظة', ops: 'مسؤول تشغيل', perf: 'مسؤول أداء' };
async function teamRoute(me, key, d) {
  if (key === 'GET /api/team') {
    var ph = {}; (await S.db`select user_id, thumb, ver from apache.user_photo`).forEach(function (r) { ph[Number(r.user_id)] = r; });
    var people = {}; try { (await hrPeople(sql, true)).forEach(function (p) { people[p.hid] = p; }); } catch (e) {}
    var units = orgUnits(), staff = rcStaffList();
    return { me: me.id, admin: me.role === 'admin', list: readUsers().filter(function (u) { return u.role !== 'kiosk'; }).map(function (u) {
      var lk = hrLinkFrom(u, units, staff), p = lk && people[lk];
      return { id: u.id, name: u.fullName || u.username, position: u.position || (p && p.title) || roleTxt(u), role: roleTxt(u), dept: (p && p.department) || '',
        systems: userSystems(u, lk), thumb: ph[u.id] ? ph[u.id].thumb : '', pv: ph[u.id] ? ph[u.id].ver : '', since: String(u.createdAt || '').slice(0, 10) };
    }) };
  }
  if (key === 'GET /api/team/photo') {
    var r = await S.db`select img, ver from apache.user_photo where user_id = ${Number(d.id) || 0}`;
    return { img: r.length ? r[0].img : '', ver: r.length ? r[0].ver : '' };
  }
  if (key === 'POST /api/team/photo') {
    var id = Number(d.id) || me.id;
    if (id !== me.id && me.role !== 'admin') fail('تقدر تغيّر صورتك انت بس');
    var tu = readUsers().find(function (x) { return x.id === id; }); if (!tu) fail('المستخدم مش موجود');
    S.opNote = { 'الحساب': (tu.fullName || tu.username) };
    if (!d.img) { await S.db`delete from apache.user_photo where user_id = ${id}`; S.opNote['العملية'] = 'مسح الصورة'; return { success: true }; }
    var img = String(d.img), th = String(d.thumb || '');
    if (!IMG_RE.test(img) || img.length > 400000 || !IMG_RE.test(th) || th.length > 60000) fail('الصورة مش مناسبة — اختار صورة JPG أو PNG');
    var ver = newVer();
    await S.db`insert into apache.user_photo (user_id, thumb, img, ver, updated_at) values (${id}, ${th}, ${img}, ${ver}, now()) on conflict (user_id) do update set thumb = excluded.thumb, img = excluded.img, ver = excluded.ver, updated_at = now()`;
    S.opNote['العملية'] = 'صورة جديدة';
    return { success: true, ver: ver };
  }
  fail('غير موجود');
}

var RESET_WORD = 'امسح كل حاجة';
var SERVER_VER = 48;   // v48: دورة الترشيح (سبب الغياب + استلام المشرف + ربط الإيدي من الترشيح) + أوردرات التعيينات   // v47.1 (بصمة الموبايل بتتسجل في الحضور لوحدها)   // v45.2   // الصفحات بتتأكد إن السيرفر متحدّث قبل العمليات المهمة
async function systemReset(me, d) {
  var nw = function (s) { return String(s || '').replace(/[ةه]/g, 'ه').replace(/[أإآ]/g, 'ا').replace(/\s+/g, ' ').trim(); };   // «حاجه» = «حاجة»
  if (nw(d.confirm) !== nw(RESET_WORD)) fail('اكتب «' + RESET_WORD + '» عشان تأكد');
  var names = listCollections();
  names.forEach(function (n) { deleteCollection(n); });
  await S.db`delete from apache.report`;
  await S.db`delete from apache.rc_cand`;   // v38: مرشحين الاستقطاب
  await S.db`delete from apache.wallet_day`;   // v44: سحبات المحافظ بالأيام
  names.concat(['report', 'couriers', 'reportCouriers', 'dailyHours', 'orgUnits', MT_NAME, 'fleetSettings', 'supervisorFleet', 'hubTargets']).forEach(bump);
  var nu = 0;
  if (d.users) {
    AUDIT_HOW = 'حذف مع إعادة الضبط';
    var keep = readUsers().filter(function (u) { return u.id === me.id; });
    nu = readUsers().length - keep.length;
    writeUsers(keep);
  }
  auditAdd([[new Date().toISOString(), AUDIT_BY || me.username, 'إعادة ضبط السيستم', me.id, me.username, JSON.stringify({ 'اتمسح': names.length + ' مجموعة بيانات + السحبة', 'حسابات اتمسحت': nu })]]);
  return { success: true, collections: names.length, users: nu };
}

function publicUser(u) {
  var o = { id: u.id, username: u.username, name: u.fullName || u.username, role: u.role, position: u.position || '' };
  if (u.role === 'viewer') { o.scopeType = u.scopeType; o.scopeName = u.scopeName; }
  if (u.role === 'custom') o.perms = permsOf(u);
  if (u.role === 'recruit') { o.scopeType = u.scopeType; o.scopeName = u.scopeName; o.sub = RC_SUB[u.scopeType] || ''; }
  if (u.role === 'emp') { o.scopeType = u.scopeType; o.scopeName = u.scopeName; }
  var link = S ? hrLinkSnap(u) : '';
  o.systems = userSystems(u, link);
  if (u.mustChange) o.mustChange = true;   // v43: لازم يغيّر الباسورد أول ما يدخل
  o.hrSelf = o.systems.indexOf('hr') >= 0 && !hrHas(hrPermsOf(u));   // v41: بيشوف صفحته هو بس في الموارد البشرية (حضوره وأداءه)
  return o;
}
/* ================= v41: هيكلة الصلاحيات =================
   الأنظمة: ops = إدارة تشغيل طلبات ، rc = إدارة مرشحين طلبات (الاستقطاب) ، hr = الموارد البشرية ، fin = الحسابات
   - مدير النظام (admin): كل الأنظمة + الحسابات والصلاحيات والسجل والنسخ الاحتياطي وإعادة الضبط. محدش غيره يقدر يلمس الحاجات دي.
   - محرر النظام (user): كل الأنظمة الأربعة عرض وتعديل — من غير المستخدمين والصلاحيات وقاعدة البيانات.
   - مخصص (custom): المدير بيختار لكل قسم في كل نظام: مش مسموح / عرض / تعديل + مسمى وظيفي.
   - حساب جهة (viewer): المشرف/المكتب/مدير المقر => تشغيل + ترشيح (جهته بس). المتابعة/التشغيل/الأداء => تشغيل + صفحته في الموارد البشرية.
   - الاستقطاب (recruit): مسؤول التسويق والمسوّق => ترشيح + صفحته في الموارد البشرية ، التحضير والتواصل => ترشيح بس.
   - موظف (emp): صفحته في الموارد البشرية بس.
   والمدير يقدر يقفل أي نظام من دول لأي حساب (sys). كل ده متأمّن من السيرفر. */
var SYS_ALL = ['ops', 'rc', 'hr', 'wh', 'fin'];   // v41.1: «إدارة المخازن» (wh) بقت نظام خامس مستقل
var SYS_LBL = { ops: 'إدارة تشغيل طلبات', rc: 'إدارة مرشحين طلبات', hr: 'إدارة الموارد البشرية', wh: 'إدارة المخازن', fin: 'إدارة الحسابات' };
var HR_LINK_RE = /^[ab]:[\w.-]{1,60}$/;
function hrLinkFrom(u, units, staff) {
  if (!u) return '';
  if (u.role === 'emp') return (u.scopeType === 'b' ? 'b' : 'a') + ':' + String(u.scopeName || '');
  if (HR_LINK_RE.test(String(u.hrLink || ''))) return String(u.hrLink);
  if (u.role === 'viewer' && ['followup', 'ops', 'perf'].indexOf(u.scopeType) >= 0 && u.scopeName && u.scopeName !== ALL_SCOPE) {
    var f = MT_TYPE_FIELD[u.scopeType], ns = splitScope(u.scopeName);
    var x = (units || []).find(function (o) { return isPlain(o) && o.type === u.scopeType && o.hrId && ns.some(function (n) { return nkey(n, f) === nkey(o.name, f); }); });
    if (x) return String(x.hrId);
  }
  if (u.role === 'recruit' && RC_SUB[u.scopeType]) {
    var s = (staff || []).find(function (o) { return isPlain(o) && o.type === RC_SUB[u.scopeType] && o.hrId && nkey(o.name) === nkey(u.scopeName); });
    if (s) return String(s.hrId);
  }
  return '';
}
function hrLinkSnap(u) { return hrLinkFrom(u, orgUnits(), rcStaffList()); }
async function hrLinkDb(u) {
  if (u.role === 'emp' || HR_LINK_RE.test(String(u.hrLink || ''))) return hrLinkFrom(u);
  if (u.role !== 'viewer' && u.role !== 'recruit') return '';
  var units = [], staff = [];
  (await sql`select name, value::text as v from apache.kv where name in ('orgUnits', 'rcStaff')`).forEach(function (r) { var v = null; try { v = JSON.parse(r.v); } catch (e) {} if (r.name === 'orgUnits') units = Array.isArray(v) ? v : []; else staff = Array.isArray(v) ? v : []; });
  return hrLinkFrom(u, units, staff);
}
// الأنظمة اللي ممكن تتفتح للحساب ده حسب نوعه
function sysPossible(u, link) {
  if (u.role === 'admin' || u.role === 'user') return SYS_ALL.slice();
  if (u.role === 'emp') return ['hr'];
  var s = [];
  if (u.role === 'custom') {
    var p = permsOf(u);
    if (OPS_SECTIONS.some(function (k) { return k !== 'custody' && p[k]; })) s.push('ops');
    if (RC_SECS.some(function (k) { return p[k]; })) s.push('rc');
    if (link) s.push('hr');   // v41.1: صفحته بس
    if (p.custody) s.push('wh');
    if (p.fin) s.push('fin');
    return s;
  }
  if (u.role === 'viewer') { s.push('ops'); if (RC_ENT[u.scopeType] && u.scopeName && u.scopeName !== ALL_SCOPE) s.push('rc'); if (link) s.push('hr'); s.push('wh'); return s; }
  if (u.role === 'recruit') { s.push('rc'); if (link) s.push('hr'); return s; }
  return s;
}
// الافتراضي حسب الوظيفة (لو المدير ماختارش بنفسه)
function sysDefault(u, link) {
  var s = sysPossible(u, link);
  var noHr = (u.role === 'recruit' && (u.scopeType === 'rcPrep' || u.scopeType === 'rcComm')) || (u.role === 'viewer' && RC_ENT[u.scopeType]) || (u.role === 'viewer' && ['hub', 'zone', 'governorate'].indexOf(u.scopeType) >= 0);
  return s.filter(function (k) { return !(noHr && k === 'hr') && !(u.role === 'viewer' && k === 'wh' && u.scopeType !== 'supervisor'); });   // v43: المشرف بيشوف حركات المخزن اللي تخصه تلقائي (مشاهدة)   // v41.1: المخازن لحسابات الجهات بتتفتح يدوي بس
}
function userSystems(u, link) {
  if (u.role === 'admin') return SYS_ALL.slice();
  if (link === undefined) link = S ? hrLinkSnap(u) : (u.role === 'emp' ? hrLinkFrom(u) : '');
  var pos = sysPossible(u, link), raw = String(u.sys || '');
  if (!raw) return sysDefault(u, link);
  var pick = raw === '-' ? [] : raw.split(',');
  // v41: المخزن بقى نظام لوحده — القوائم القديمة (من غير ~5) اللي فيها تشغيل كانت شاملة العهدة
  if (raw !== '-' && pick.indexOf('~5') < 0 && pick.indexOf('ops') >= 0 && pick.indexOf('wh') < 0) pick.push('wh');
  return pos.filter(function (k) { return pick.indexOf(k) >= 0; });
}
// كل طلب تبع أنهي نظام (عشان لو المدير قفل النظام ده للحساب، السيرفر يرفض)
function sysOfKey(key, path) {
  if (SYS_FREE[key] || /^\/api\/(users|team)(\/|$)/.test(path)) return '';
  if (key === 'GET /api/rc/newcomers' || key === 'POST /api/rc/link' || key === 'POST /api/chat/sysreport') return 'ops';
  if (/^\/api\/rc\//.test(path)) return 'rc';
  if (key === 'GET /api/hrperf') return 'hr';
  if (key === 'POST /api/ops/moves' || key === 'POST /api/ops/items') return 'wh';
  if (key === 'GET /api/ops/data') return '';   // بيتحدد جوه opsData حسب الجزء المطلوب
  return 'ops';
}
var SYS_FREE = { 'POST /api/batch': 1, 'GET /api/me': 1, 'GET /api/account': 1, 'POST /api/account': 1, 'GET /api/version': 1, 'GET /api/audit': 1, 'POST /api/admin/reset': 1, 'GET /api/backup': 1, 'POST /api/restore': 1 };
function nextUserId(users) {
  var p = props(), n = Number(p.getProperty('nextId')) || 0;
  var m = users.reduce(function (a, u) { return Math.max(a, u.id); }, 0) + 1;
  if (n < m) n = m;
  p.setProperty('nextId', String(n + 1));
  return n;
}

/* ================= الجلسات وحماية التخمين ================= */
function requireAdmin(me) { if (me.role !== 'admin') fail('صلاحية المدير فقط'); }
function requireEditor(me) {
  if (me.role === 'admin' || me.role === 'user') return;
  if (me.role === 'custom' && customAllow(me, CUR_KEY, CUR_PATH)) return;
  fail(me.role === 'custom' ? 'صلاحيتك في القسم ده للعرض بس (أو مش مسموحلك بيه)' : 'الحساب ده للمشاهدة فقط');
}
/* ---------- v37: الصلاحيات المخصصة (custom) ----------
   المدير بيختار لكل قسم: مش مسموح / عرض / تعديل. بتتخزن في scope_name زي «custody:e,wallets:e,bookings:v».
   السيرفر هو اللي بيحكم: أي طلب كتابة لازم القسم بتاعه يبقى «تعديل»، والقراية لازم القسم «عرض» على الأقل. */
var PERM_SECTIONS = ['dashboard', 'couriers', 'shifts', 'performance', 'targets', 'bookings', 'custody', 'wallets', 'rcCand', 'rcPerf', 'rcCfg', 'hrEmp', 'hrPay', 'hrDoc', 'hrPol', 'hrB', 'fin', 'whEd', 'finEd'];   // v43: whEd/finEd = محرر بس (من غير صلاحيات المدير)   // v41: rc* = أقسام إدارة مرشحين طلبات
var RC_SECS = ['rcCand', 'rcPerf', 'rcCfg'];   // v40: المصروفات خرجت من الموارد البشرية لنظام الحسابات (fin)   // v39: hr* = أقسام نظام الموارد البشرية (hrB = النظام الثاني)
var OPS_SECTIONS = ['dashboard', 'couriers', 'shifts', 'performance', 'targets', 'bookings', 'custody', 'wallets'];
var LEGACY_SECTIONS = ['dashboard', 'couriers', 'shifts', 'performance', 'targets'];
var CUR_KEY = '', CUR_PATH = '';
function permsOf(u) {
  var o = {}; if (!u || u.role !== 'custom') return o;
  String(u.scopeName || '').split(',').forEach(function (x) { var p = x.split(':'); if (p[0] === 'hrExp') p[0] = 'fin'; if (PERM_SECTIONS.indexOf(p[0]) >= 0 && (p[1] === 'v' || p[1] === 'e') && !(o[p[0]] === 'e')) o[p[0]] = p[1]; });   // hrExp القديمة = fin
  return o;
}
function permCan(me, sec, lvl) { if (me.role === 'admin' || me.role === 'user') return true; var p = permsOf(me)[sec]; return lvl === 'e' ? p === 'e' : p === 'v' || p === 'e'; }
// كل مجموعة بيانات بتتكتب من أنهي قسم (رفع السحبة بيحدّث المناديب كمان، فمسموح لقسم السحبة)
var PERM_COL = { couriers: ['couriers', 'shifts'], orgUnits: ['couriers'], fleetSettings: ['couriers'], supervisorFleet: ['couriers'], hubTracking: ['couriers'], bulkSeen: ['couriers'],
  autoReactivated: ['shifts', 'couriers'], reportCouriers: ['shifts'], dailyHours: ['shifts'], monthlyTargets: ['targets'], hubTargets: ['targets'] };
function customAllow(me, key, path) {
  var P = permsOf(me), anyLegacy = LEGACY_SECTIONS.some(function (k) { return P[k]; });
  var method = key.split(' ')[0];
  if (key === 'POST /api/ops/items') return P.custody === 'e' && !P.whEd;   // v43: الأصناف والأسعار لمدير المخزون بس
  if (key === 'POST /api/ops/moves') return P.custody === 'e';
  if (key === 'POST /api/ops/wallet' || key === 'POST /api/ops/wallet-del') return P.wallets === 'e';
  if (key === 'GET /api/hrperf') return true;   // v41: بيتحدد جوه (صلاحية موارد بشرية أو صفحته هو)
  if (key === 'GET /api/rc/newcomers') return !!P.couriers;      // v38: المستجدين من الاستقطاب
  if (key === 'POST /api/rc/link') return P.couriers === 'e';
  if (/^\/api\/rc\//.test(path)) return RC_SECS.some(function (k) { return P[k]; });   // v41: التفاصيل جوه rcRoute
  if (method === 'GET') return anyLegacy;
  var dm = /^\/api\/(data|patch)\/([^/]+)$/.exec(path);
  if (dm) { var secs = PERM_COL[decodeURIComponent(dm[2])] || LEGACY_SECTIONS; return secs.some(function (k) { return P[k] === 'e'; }); }
  if (/^\/api\/report\//.test(path) || key === 'POST /api/chat/sysreport') return P.shifts === 'e';
  if (/^\/api\/mt\//.test(path)) return P.targets === 'e';
  if (key === 'POST /api/org/rename') return P.couriers === 'e';
  return false;
}
var CUSTOM_BASIC = { 'POST /api/batch': 1, 'GET /api/me': 1, 'GET /api/account': 1, 'POST /api/account': 1, 'GET /api/ops/data': 1, 'GET /api/version': 1, 'GET /api/vers': 1 };
// المشاهد: مسموح له بمسارات محددة بس (أي حاجة تانية مرفوضة من السيرفر حتى لو حد عدّل الصفحة)
var VIEWER_ROUTES = { 'POST /api/batch': 1, 'GET /api/me': 1, 'GET /api/account': 1, 'POST /api/account': 1, 'GET /api/mt/view': 1, 'GET /api/mt/riders': 1, 'GET /api/ops/data': 1,
  'GET /api/rc/boot': 1, 'GET /api/rc/perf': 1, 'GET /api/rc/list': 1, 'GET /api/hrperf': 1, 'GET /api/ops/follow': 1, 'POST /api/rc/act': 1 };   // v48: المشرف/المكتب الماسك الزون بيأكد استلام المرشح   // v48: قوائم المتابعة لمسؤولة الأداء   // v41: المتابعة بتشوف أداءها في صفحتها   // v38: المشرف والمكتب ومدير المقر بيشوفوا تعييناتهم في الاستقطاب
var EMP_ROUTES = { 'POST /api/batch': 1, 'GET /api/me': 1, 'GET /api/version': 1, 'GET /api/hrperf': 1 };   // v40: حساب الموظف
var RC_BASIC = { 'POST /api/batch': 1, 'GET /api/me': 1, 'GET /api/account': 1, 'POST /api/account': 1, 'GET /api/version': 1, 'GET /api/hrperf': 1 };

/* ================= البيانات: قراءة/كتابة مجموعة ================= */
// كل الكتابة بقت في transaction واحدة مقفولة (pg_advisory_xact_lock) — فالـ withLock بقت مجرد تنفيذ
function withLock(fn) { return fn(); }
var READ_KEYS = { 'POST /api/batch': 1, 'POST /api/login-salt': 1 };

async function route(req, meIn) {
  var method = String(req.method || '').toUpperCase();
  var path = String(req.path || '').split('?')[0];
  var data = req.data || {};
  var key = method + ' ' + path;

  // ---- مسارات عامة ----
  if (key === 'GET /api/status') return { initialized: readUsers().length > 0, ver: SERVER_VER, backend: 'supabase' };
  if (key === 'POST /api/init') return withLock(function () { return initAdmin(data); });
  if (key === 'POST /api/login-salt') return loginSalt(data);
  if (key === 'POST /api/login') return login(data);
  if (key === 'POST /api/reset-password') { AUDIT_BY = String(data.username || '') + ' (نسي الباسورد — بالرقم القومي)'; AUDIT_HOW = 'استرجاع كلمة المرور'; return resetPassword(data); }
  if (key === 'POST /api/passkey/start') return pkStart(0);
  if (key === 'POST /api/passkey/login') return pkLogin(data);
  if (key === 'POST /api/logout') {
    if (req.token) await S.db`delete from apache.sessions where token_hash = ${sha(req.token)} or expires_at < now()`;
    return { success: true };
  }
  // v22: نقل البيانات من جوجل شيت — مسموح لو القاعدة لسه فاضية (أول تشغيل) أو للمدير
  if (key === 'POST /api/migrate') {
    var mm = null;
    if (readUsers().length) { mm = await authUser(req.token); requireAdmin(mm); AUDIT_BY = (mm.fullName ? mm.fullName + ' — ' : '') + mm.username; }
    else AUDIT_BY = 'نقل من جوجل شيت';
    return migrateStart(data);
  }

  // ---- لازم تسجيل دخول ----
  var me = meIn || await authUser(req.token);
  AUDIT_BY = (me.fullName ? me.fullName + ' — ' : '') + me.username; AUDIT_HOW = '';
  if (me.role === 'kiosk' && key !== 'GET /api/me') fail('حساب شاشة الفرع بيعرض كود الحضور بس');   // v47.2
  // v45: الدخول بالبصمة / الوش / قفل الموبايل (Passkey) — تسجيله على الجهاز من حسابك
  if (key === 'POST /api/passkey/reg-start') return pkStart(me.id);
  if (key === 'POST /api/passkey/reg-finish') { AUDIT_HOW = 'تفعيل الدخول بالبصمة'; return pkRegFinish(me, data); }
  if (key === 'POST /api/passkey/remove') { AUDIT_HOW = 'إلغاء الدخول بالبصمة'; return pkRemove(me, data); }
  // v43: أي حساب يقدر يغيّر اسم المستخدم والباسورد بتوعه (وبيتسجل في سجل العمليات)
  if (key === 'GET /api/mystate') return myState(me);
  if (key === 'POST /api/mycred') { AUDIT_HOW = 'غيّر اسم المستخدم/الباسورد بنفسه'; return withLock(function () { return myCred(me, data); }); }
  if (me.role === 'viewer' && !VIEWER_ROUTES[key] && !/^\/api\/team(\/|$)/.test(path)) fail('الحساب ده للمشاهدة فقط: مسموح له يشوف التارجت والمحقق بتاعه بس');
  if (me.role === 'recruit' && !RC_BASIC[key] && !/^\/api\/(rc|team)\//.test(path) && path !== '/api/team') fail('الحساب ده لنظام الاستقطاب بس');
  if (me.role === 'emp' && !EMP_ROUTES[key] && !/^\/api\/team(\/|$)/.test(path)) fail('حساب الموظف للمشاهدة بس: حضورك وانصرافك وأداءك');
  CUR_KEY = key; CUR_PATH = path; CUR_TOKEN = String(req.token || '');
  if (/^\/api\/team(\/|$)/.test(path)) return teamRoute(me, key, data);   // v41: فريق العمل (لكل الحسابات)
  if (me.role === 'custom' && !CUSTOM_BASIC[key] && !customAllow(me, key, path)) fail('مش مسموحلك بالقسم ده — اطلب من المدير يزوّد صلاحيتك');
  if (me.role !== 'admin') {   // v41: المدير قافل النظام ده للحساب
    var sk = sysOfKey(key, path);
    if (sk && userSystems(me).indexOf(sk) < 0) fail('حسابك مش مفتوحله نظام «' + SYS_LBL[sk] + '» — اطلب من مدير النظام');
  }

  // ---- كذا قراءة في طلب واحد (كل طلب جوّه بيتأكد من صلاحياته لوحده) ----
  if (key === 'POST /api/batch') {
    var reqs = Array.isArray(data.reqs) ? data.reqs.slice(0, 60) : [], res = [];
    for (var qi = 0; qi < reqs.length; qi++) {
      var q = reqs[qi];
      try {
        if (!q || String(q.method || 'GET').toUpperCase() !== 'GET') fail('الطلبات المجمّعة للقراءة بس');
        res.push({ ok: true, result: await route({ method: 'GET', path: String(q.path || ''), data: q.data || {}, token: req.token }, me) });
      } catch (e) { res.push({ ok: false, error: String((e && e.message) || e) }); }
    }
    return { res: res };
  }
  if (key === 'GET /api/me') return { user: publicUser(me) };
  if (key === 'GET /api/account') return { username: me.username, fullName: me.fullName || '', nationalId: me.nationalId, phone: me.phone || '' };
  if (key === 'POST /api/account') { AUDIT_HOW = 'عدّل حسابه بنفسه'; return withLock(function () { return updateAccount(me, data); }); }

  if (key === 'GET /api/users/renew-plan') { requireAdmin(me); return renewPlan(me, data); }
  if (key === 'POST /api/users/renew') { requireAdmin(me); AUDIT_HOW = 'يوزر وباسورد جديد تلقائي (الاسم@apache.com + رقم الموبايل)'; return withLock(function () { return renewUsers(me, data); }); }
  if (key === 'POST /api/users/suggest') { requireAdmin(me); return { username: await suggestUser(data) }; }
  if (/^\/api\/acc\//.test(path)) return accRoute(me, key, data);   // v44: إدارة الحسابات والصلاحيات (المدير بس)
  if (path === '/api/users' || path === '/api/users/bulk' || /^\/api\/users\/\d+$/.test(path)) {
    requireAdmin(me);
    if (key === 'GET /api/users') {
      return { users: readUsers().map(function (u) {
        return { id: u.id, username: u.username, fullName: u.fullName || '', role: u.role, createdAt: u.createdAt,
          scopeType: u.role === 'viewer' || u.role === 'custom' || u.role === 'recruit' || u.role === 'emp' ? u.scopeType : '', scopeName: u.role === 'viewer' || u.role === 'custom' || u.role === 'recruit' || u.role === 'emp' ? u.scopeName : '',
          perms: u.role === 'custom' ? permsOf(u) : undefined, position: u.position || '', hrLink: u.hrLink || '', sys: u.sys || '',
          link: hrLinkSnap(u), systems: userSystems(u), sysPossible: sysPossible(u, hrLinkSnap(u)), sysDefault: sysDefault(u, hrLinkSnap(u)),
          phone: u.phone || '', hasNid: !!u.nationalId, pw: u.passEnc ? decPw(u.passEnc) : '' }; }) };
    }
    if (key === 'POST /api/users') return withLock(function () { return addUser(data); });
    if (key === 'POST /api/users/bulk') { AUDIT_HOW = 'حساب لكل جهة'; return withLock(function () { return addUsersBulk(data); }); }
    var m = /^\/api\/users\/(\d+)$/.exec(path);
    if (m && method === 'DELETE') return withLock(function () { return delUser(me, Number(m[1])); });
    if (m && method === 'PUT') return withLock(function () { return editUser(me, Number(m[1]), data); });
  }

  // ---- v34: الحجوزات والعهدة والمخزن والمحافظ (المشاهد بيشوف مناديب جهته بس) ----
  if (key === 'GET /api/ops/data') return opsData(me, data);
  if (key === 'GET /api/ops/follow') return opsFollow(me, data);   // v48
  if (key === 'POST /api/ops/moves') { requireEditor(me); return opsMoves(me, data); }
  if (key === 'POST /api/ops/items') { requireEditor(me); return opsItems(data); }
  if (key === 'POST /api/ops/wallet') { requireEditor(me); return opsWallet(me, data); }
  if (key === 'POST /api/ops/wallet-del') { requireEditor(me); return opsWalletDel(me, data); }

  // ---- التارجت الشهري ----
  if (key === 'GET /api/hrperf') return hrPerfRoute(me, data);
  if (key === 'GET /api/mt/view') return mtView(me, data);
  if (key === 'GET /api/mt/riders') return mtRiders(me, data);
  if (key === 'GET /api/mt/entities') { requireEditor(me); return mtEntities(); }
  if (key === 'GET /api/version') return { ver: SERVER_VER, backend: 'supabase' };
  if (key === 'GET /api/audit') { requireAdmin(me); return auditRead(data); }
  if (key === 'POST /api/admin/reset') { requireAdmin(me); return systemReset(me, data); }
  if (key === 'POST /api/org/rename') { requireEditor(me); var orr = orgRename(data); orr.recruit = await rcOrgRename(data); return orr; }
  // ---- v38: نظام الاستقطاب ----
  if (/^\/api\/rc\//.test(path)) return rcRoute(me, key, data);
  if (key === 'POST /api/mt/fix') { requireEditor(me); return withLock(function () { return mtFix(me, data); }); }

  // ---- أرقام النسخ بس (للفحص الدوري بدل ما نقرا البيانات كلها) ----
  if (key === 'GET /api/vers') {
    var all = props().getProperties(), vers = {};
    (Array.isArray(data.names) ? data.names.slice(0, 60) : []).forEach(function (n) { n = String(n); vers[n] = all['v:' + n] || '0'; });
    return { vers: vers };
  }
  // ---- حفظ التعديلات بس (السجلات اللي اتغيرت) بدل ما نكتب المجموعة كلها ----
  var pm = /^\/api\/patch\/([^/]+)$/.exec(path);
  if (pm && method === 'POST') {
    var pn = decodeURIComponent(pm[1]);
    if (!NAME_RE.test(pn) || pn.charAt(0) === '_') fail('اسم مجموعة بيانات غير صالح');
    requireEditor(me);
    if (LAZY[pn]) return { stale: true };
    return patchCollection(pn, data);
  }

  var dm = /^\/api\/data\/([^/]+)$/.exec(path);
  if (dm) {
    var name = decodeURIComponent(dm[1]);
    if (!NAME_RE.test(name) || name.charAt(0) === '_') fail('اسم مجموعة بيانات غير صالح');
    if (method === 'GET') return getData(name, data.ver);
    if (method === 'PUT') {
      requireEditor(me);
      var before = LAZY[name] ? undefined : colRead(name);
      writeCollection(name, data.value === undefined ? null : data.value);
      opLog(sysOfKey(key, path) || 'ops', 'تعديل: ' + colLbl(name), LAZY[name] ? { 'المجموعة': name } : colDiff(before, data.value)); S.opDone = true;
      return { success: true, ver: bump(name) };
    }
  }

  // ---- السحبة (تقرير الأداء اليومي) ----
  if (key === 'GET /api/report/index') return reportIndex();
  if (key === 'GET /api/report/rows') return reportRows(data);
  if (key === 'POST /api/report/put') { requireEditor(me); return reportPut(data); }
  if (key === 'POST /api/report/finish') { requireEditor(me); return reportFinish(data); }
  if (key === 'POST /api/report/rebuild') { requireEditor(me); return { success: true, info: await rebuildDaily(data.basis) }; }
  if (key === 'POST /api/report/delete') { requireAdmin(me); return reportDelete(data); }

  if (key === 'GET /api/backup') {
    requireAdmin(me);
    var kv = {}, names = listCollections();
    for (var bi = 0; bi < names.length; bi++) { var bt = await readCollectionText(names[bi]); if (bt !== undefined && bt !== 'null') kv[names[bi]] = raw(bt); }
    return { users: readUsers(), kv: kv, nextId: Number(props().getProperty('nextId')) || 0, by: me.fullName || me.username };
  }
  if (key === 'POST /api/restore') { requireAdmin(me); return restore(data); }
  // v22: كل السحبة (للتصدير لإكسل/شيت) — للمدير والمحرر
  if (key === 'GET /api/report/all') { requireEditor(me); return reportAll(data); }
  // v29: تنبيه الشات بعد رفع السحبة
  if (key === 'POST /api/chat/sysreport') { requireEditor(me); return chatReportAlert(me, data); }

  fail('غير موجود');
}

async function getData(name, since) {
  var ver = props().getProperty('v:' + name) || '0';
  if (since && since === ver) return { notModified: true, ver: ver };
  if (LAZY[name]) { var t = await readCollectionText(name); return { value: t === undefined ? null : raw(t), ver: ver }; }
  var v = colRead(name);
  return { value: v === undefined ? null : v, ver: ver };
}

// بيطبّق التعديلات على المجموعة (بالـ id). لو حد تاني عدّل قبلك (النسخة اتغيرت) بيرجّع stale والمتصفح بيجيب آخر نسخة.
function patchCollection(name, d) {
  var cur = props().getProperty('v:' + name) || '0';
  if (String(d.base || '') !== cur) return { stale: true };
  var up = (Array.isArray(d.upsert) ? d.upsert : []).filter(isPlain);
  var rm = (Array.isArray(d.remove) ? d.remove : []).map(String);
  if (!up.every(function (o) { return o.id != null && String(o.id) !== ''; })) return { stale: true };
  var old = colRead(name);
  if (!Array.isArray(old)) return { stale: true };
  var pos = {}, okIds = old.every(function (o, i) {
    if (!isPlain(o) || o.id == null || String(o.id) === '' || pos.hasOwnProperty(String(o.id))) return false;
    pos[String(o.id)] = i; return true;
  });
  if (!okIds) return { stale: true };
  var rmSet = {}; rm.forEach(function (k) { rmSet[k] = 1; });
  var next = old.slice(), add = [];
  up.forEach(function (o) { var k = String(o.id); if (pos.hasOwnProperty(k)) next[pos[k]] = o; else add.push(o); });
  next = next.filter(function (o) { return !rmSet[String(o.id)]; }).concat(add);
  writeCollection(name, next);
  opLog('ops', 'تعديل: ' + colLbl(name), colDiff(old, next)); S.opDone = true;   // v41: سجل العمليات
  return { success: true, ver: bump(name), rows: up.length + rm.length, fast: true };
}

/* ---------- الحسابات ---------- */
function initAdmin(d) {
  if (readUsers().length) fail('النظام مُعدّ بالفعل');
  var username = String(d.username || '').trim();
  if (!username) fail('اسم المستخدم مطلوب');
  if (!/^\d{14}$/.test(String(d.nationalId))) fail('الرقم القومي يجب أن يكون 14 رقماً');
  if (!HASH_RE.test(String(d.passHash))) fail('كلمة مرور غير صالحة');
  writeUsers([{ id: 1, username: username, fullName: String(d.fullName || '').trim(), role: 'admin',
    nationalId: String(d.nationalId), passHash: String(d.passHash), passEnc: encPw(d.passPlain), phone: cleanPhone(d.phone), createdAt: new Date().toISOString() }]);
  props().setProperty('nextId', '2');
  return { success: true };
}

// الهاش بيتحسب في المتصفح (PBKDF2) بنفس السولت المخزّن — السيرفر بيقارن بس
async function loginSalt(d) {
  var username = String(d.username || '').trim();
  var u = readUsers().filter(function (x) { return same(x.username, username); })[0];
  if (u) return { salt: u.passHash.split(':')[0] };
  var al = await aliasFind(S.db, username);   // v44: اسم دخول قديم من حساب اتدمج
  if (al && readUsers().some(function (x) { return x.id === al.userId; })) return { salt: al.passHash.split(':')[0] };
  var p = props(), secret = p.getProperty('SECRET');
  if (!secret) { secret = randomUUID(); p.setProperty('SECRET', secret); }
  return { salt: sha(username.toLowerCase() + secret).slice(0, 32) };   // سولت وهمي ثابت (عشان مانفضحش وجود المستخدم)
}

async function login(d) {
  var username = String(d.username || '').trim(), k = 'login|' + username.toLowerCase();
  await checkLock(k);
  var u = readUsers().filter(function (x) { return same(x.username, username); })[0];
  var stored = u ? u.passHash.split(':')[1] : '';
  if (!u) {   // v44: اسم الدخول ده كان لحساب اتدمج في حساب تاني — بيدخل على الحساب الموحّد بنفس الباسورد القديم
    var al = await aliasFind(S.db, username), au = al && readUsers().find(function (x) { return x.id === al.userId; });
    if (au) { u = au; stored = al.passHash.split(':')[1] || ''; }
  }
  if (u && stored && d.proof && safeEq(d.proof, stored)) {
    await clearFail(k);
    AUDIT_BY = (u.fullName ? u.fullName + ' — ' : '') + u.username; opLog('login', 'تسجيل دخول', {});   // v41
    return { success: true, user: publicUser(u), token: await newSession(u.id) };
  }
  var left = await regFail(k);
  fail(left <= 0 ? 'تجاوزت الحد المسموح. الحساب مقفل لمدة ' + LOCK_SEC + ' ثانية' : 'بيانات خاطئة. متبقي ' + left + ' محاولات');
}

async function resetPassword(d) {
  var username = String(d.username || '').trim(), k = 'reset|' + username.toLowerCase();
  await checkLock(k);
  if (!HASH_RE.test(String(d.passHash))) fail('كلمة مرور غير صالحة');
  var users = readUsers();
  var u = users.filter(function (x) { return same(x.username, username); })[0];
  if (!u) { var al = await aliasFind(S.db, username); if (al) u = users.filter(function (x) { return x.id === al.userId; })[0]; }   // v45: اليوزر القديم بعد الدمج
  var realNid = u ? await hrNidOf(u) : '';   // v45: أو الرقم القومي من ملفه في الموارد البشرية
  if (!u || !realNid || realNid !== String(d.nationalId || '').trim()) {   // حساب جهة من غير رقم قومي: الباسورد يتغير من المدير بس
    await regFail(k);
    fail('اسم المستخدم أو الرقم القومي غير صحيح');
  }
  setPw(u, d);
  writeUsers(users);
  await clearFail(k);
  return { success: true, user: publicUser(u), token: await newSession(u.id) };
}

/* ---------- v45: Passkeys (WebAuthn) — بصمة الصباع / الوش / قفل الموبايل ----------
   - مفيش باسورد بيتخزن على الجهاز: الجهاز بيمضي على تحدّي عشوائي بمفتاح سري مابيخرجش منه، والسيرفر بيتأكد بالمفتاح العام */
var pkB64 = {
  enc: function (buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec: function (s) { s = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return new Uint8Array(Buffer.from(s, 'base64')); }
};
async function pkStart(uid) {
  var id = pkB64.enc(crypto.getRandomValues(new Uint8Array(12))), chal = pkB64.enc(crypto.getRandomValues(new Uint8Array(32)));
  await S.db`delete from apache.passkey_chal where exp < now()`;
  await S.db`insert into apache.passkey_chal (id, chal, user_id, exp) values (${id}, ${chal}, ${uid || 0}, now() + interval '3 minutes')`;
  var out = { id: id, challenge: chal };
  if (uid) {
    var u = readUsers().find(function (x) { return x.id === uid; });
    out.user = { id: pkB64.enc(new TextEncoder().encode('apache-' + uid)), name: u ? u.username : String(uid), displayName: u ? (u.fullName || u.username) : String(uid) };
    out.exclude = (await S.db`select cred_id from apache.passkey where user_id = ${uid}`).map(function (r) { return r.cred_id; });
  }
  return out;
}
async function pkTakeChal(id, uid) {
  var r = await S.db`delete from apache.passkey_chal where id = ${String(id || '')} returning chal, user_id, exp > now() as ok`;
  if (!r.length || !r[0].ok || (uid && Number(r[0].user_id) !== uid)) fail('انتهت مهلة البصمة — جرّب تاني');
  return r[0].chal;
}
function pkClient(d, type, chal) {
  var cj; try { cj = JSON.parse(new TextDecoder().decode(pkB64.dec(d.clientDataJSON))); } catch (e) { fail('بيانات البصمة غلط'); }
  if (cj.type !== type || cj.challenge !== chal) fail('بيانات البصمة غلط');
  var host = ''; try { host = new URL(cj.origin).hostname; } catch (e) {}
  if (!host || !/^https:\/\//.test(cj.origin) && host !== 'localhost') fail('الموقع ده مش مسموح له بالبصمة');
  return host;
}
async function pkRegFinish(me, d) {
  var chal = await pkTakeChal(d.id, me.id);
  var host = pkClient(d, 'webauthn.create', chal);
  var alg = Number(d.alg), credId = String(d.credId || '');
  if (alg !== -7 && alg !== -257) fail('الجهاز ده مش بيدعم البصمة المطلوبة');
  if (!/^[A-Za-z0-9_-]{16,700}$/.test(credId)) fail('بيانات البصمة غلط');
  var spki = pkB64.dec(d.publicKey); if (spki.length < 60 || spki.length > 1200) fail('بيانات البصمة غلط');
  await pkKey(pkB64.enc(spki), alg);   // نتأكد إن المفتاح سليم
  var n = await S.db`select count(*)::int as n from apache.passkey where user_id = ${me.id}`;
  if (n[0].n >= 10) fail('الحساب ده عليه 10 أجهزة بالبصمة — شيل جهاز قديم الأول');
  await S.db`insert into apache.passkey (cred_id, user_id, pubkey, alg, rp_id, device) values (${credId}, ${me.id}, ${pkB64.enc(spki)}, ${alg}, ${host}, ${String(d.device || '').slice(0, 80)})
    on conflict (cred_id) do update set user_id = excluded.user_id, pubkey = excluded.pubkey, alg = excluded.alg, rp_id = excluded.rp_id, device = excluded.device, sign_count = 0`;
  S.opNote = Object.assign(S.opNote || {}, { 'الجهاز': String(d.device || '').slice(0, 80) || '—' });
  return { success: true, credId: credId };
}
async function pkKey(spkiB64, alg) {
  try {
    return await crypto.subtle.importKey('spki', pkB64.dec(spkiB64), alg === -7 ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  } catch (e) { fail('مفتاح البصمة مش سليم'); }
}
function derToRaw(der) {   // توقيع ECDSA من الجهاز (DER) ← r||s اللي WebCrypto بيفهمه
  if (der[0] !== 0x30) return der;
  var i = 2; if (der[1] & 0x80) i = 2 + (der[1] & 0x7f);
  var part = function () { if (der[i] !== 0x02) throw new Error('sig'); var l = der[i + 1], v = der.slice(i + 2, i + 2 + l); i += 2 + l; while (v.length > 32 && v[0] === 0) v = v.slice(1); var o = new Uint8Array(32); o.set(v, 32 - v.length); return o; };
  var r = part(), s2 = part(), out = new Uint8Array(64); out.set(r, 0); out.set(s2, 32); return out;
}
async function pkLogin(d) {
  var credId = String(d.credId || ''), k = 'pk|' + credId.slice(0, 40);
  await checkLock(k);
  var chal = await pkTakeChal(d.id, 0);
  var rows = await S.db`select user_id, pubkey, alg, rp_id, sign_count from apache.passkey where cred_id = ${credId}`;
  var bad = async function (m) { await regFail(k); fail(m || 'البصمة دي مش متسجلة — ادخل بالباسورد وفعّلها تاني'); };
  if (!rows.length) await bad();
  var c = rows[0], u = readUsers().find(function (x) { return x.id === Number(c.user_id); });
  if (!u) await bad();
  var host = pkClient(d, 'webauthn.get', chal);
  if (host !== c.rp_id) await bad('البصمة دي متسجلة على موقع تاني');
  var ad = pkB64.dec(d.authenticatorData);
  if (ad.length < 37) await bad('بيانات البصمة غلط');
  var rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(c.rp_id)));
  for (var i = 0; i < 32; i++) if (ad[i] !== rpHash[i]) await bad('بيانات البصمة غلط');
  if (!(ad[32] & 0x01) || !(ad[32] & 0x04)) await bad('لازم تأكيد بالبصمة أو قفل الموبايل');
  var cnt = ((ad[33] << 24) >>> 0) + (ad[34] << 16) + (ad[35] << 8) + ad[36];
  var cdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', pkB64.dec(d.clientDataJSON)));
  var msg = new Uint8Array(ad.length + 32); msg.set(ad, 0); msg.set(cdHash, ad.length);
  var key = await pkKey(c.pubkey, Number(c.alg)), sig = pkB64.dec(d.signature), ok = false;
  try { ok = Number(c.alg) === -7 ? await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(sig), msg) : await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, sig, msg); } catch (e) { ok = false; }
  if (!ok) await bad('البصمة مش مطابقة');
  if (cnt && Number(c.sign_count) && cnt <= Number(c.sign_count)) await bad('البصمة دي اتنسخت — ادخل بالباسورد');
  await S.db`update apache.passkey set sign_count = ${cnt}, last_used = now() where cred_id = ${credId}`;
  await clearFail(k);
  AUDIT_BY = (u.fullName ? u.fullName + ' — ' : '') + u.username; opLog('login', 'تسجيل دخول بالبصمة', {});
  return { success: true, user: publicUser(u), token: await newSession(u.id) };
}
async function pkRemove(me, d) {
  var credId = String(d.credId || '');
  if (credId) await S.db`delete from apache.passkey where cred_id = ${credId} and user_id = ${me.id}`;
  else await S.db`delete from apache.passkey where user_id = ${me.id}`;
  return { success: true };
}

function updateAccount(me, d) {
  if (d.nationalId && !/^\d{14}$/.test(String(d.nationalId))) fail('الرقم القومي يجب أن يكون 14 رقماً');
  var username = String(d.username || '').trim();
  if (!username) fail('اسم المستخدم مطلوب');
  var users = readUsers();
  if (users.some(function (u) { return u.id !== me.id && same(u.username, username); })) fail('اسم المستخدم مستخدم بالفعل');
  var u = users.filter(function (x) { return x.id === me.id; })[0];
  u.username = username;
  u.fullName = String(d.fullName || '').trim();
  if (d.nationalId) u.nationalId = String(d.nationalId);
  if (d.phone !== undefined) u.phone = cleanPhone(d.phone);
  if (d.passHash) { if (!HASH_RE.test(String(d.passHash))) fail('كلمة مرور غير صالحة'); setPw(u, d); u.mustChange = ''; }
  writeUsers(users);
  return { success: true, user: publicUser(u) };
}

// الصلاحية: admin / user (محرر) / viewer (مشاهد لجهة واحدة)
function cleanScope(role, d) {
  if (role === 'custom') {   // v37: الصلاحيات المخصصة
    var src = d.perms && typeof d.perms === 'object' ? d.perms : permsOf({ role: 'custom', scopeName: d.scopeName }), parts = [];
    PERM_SECTIONS.forEach(function (k) { var v = src[k]; if (v === 'v' || v === 'e') parts.push(k + ':' + v); });
    if (!parts.length && !HR_LINK_RE.test(String(d.hrLink || ''))) fail('اختار قسم واحد على الأقل يقدر يشوفه أو يعدّل فيه (أو اربطه بموظف عشان يشوف صفحته)');
    return { scopeType: 'perms', scopeName: parts.join(',') };
  }
  if (role === 'recruit') {   // v38: حساب الاستقطاب مربوط بنوعه واسمه في سجلات الاستقطاب
    var rt = String(d.scopeType || ''), rn = String(d.scopeName || '').trim().replace(/\s+/g, ' ');
    if (!RC_SUB[rt]) fail('اختار نوع حساب الاستقطاب (مسوّق / تحضير / تواصل / مسؤول تسويق)');
    if (!rn) fail('اختار الاسم من سجلات الاستقطاب');
    if (RC_SUB[rt] !== 'mgr' && !rcStaffList().some(function (x) { return x.type === RC_SUB[rt] && nkey(x.name) === nkey(rn); })) fail('الاسم «' + rn + '» مش متسجل في سجلات الاستقطاب');
    return { scopeType: rt, scopeName: rn.slice(0, 200) };
  }
  if (role === 'emp') {   // v40: حساب موظف = النظام (a/b) + كود الموظف
    var et = String(d.scopeType || ''), en = String(d.scopeName || '').trim();
    if (!/^[ab]$/.test(et) || !/^[\w.-]{1,60}$/.test(en)) fail('حسابات الموظفين بتتعمل من إعدادات الموارد البشرية');
    return { scopeType: et, scopeName: en };
  }
  if (role !== 'viewer') return { scopeType: '', scopeName: '' };
  var t = String(d.scopeType || ''), n = String(d.scopeName || '').trim();
  if (SCOPE_TYPES.indexOf(t) < 0) fail('اختار نوع الجهة اللي المشاهد مربوط بيها');
  if (!n) fail('اختار اسم الجهة اللي المشاهد هيشوف تارجتها');
  n = n === ALL_SCOPE ? n : splitScope(n).join(' | ');      // ممكن أكتر من اسم (مثلاً مكتب ليه كذا فرع) مفصولين بـ |
  if (!n || n.length > 2000) fail('أسماء الجهة طويلة جداً');
  return { scopeType: t, scopeName: n };
}
function splitScope(n) { return String(n || '').split('|').map(function (x) { return x.trim(); }).filter(Boolean); }

/* ================= v43: اليوزر التلقائي (الاسم الأول والتاني@apache.com) والباسورد = رقم الموبايل ================= */
var UN_DOMAIN = '@apache.com';
var TR_NAMES = { 'محمد': 'mohamed', 'احمد': 'ahmed', 'محمود': 'mahmoud', 'مصطفي': 'mostafa', 'مصطفى': 'mostafa', 'علي': 'ali', 'على': 'ali', 'حسن': 'hassan', 'حسين': 'hussein', 'ابراهيم': 'ibrahim',
  'خالد': 'khaled', 'عمر': 'omar', 'يوسف': 'youssef', 'سعد': 'saad', 'كمال': 'kamal', 'نصار': 'nassar', 'خليفه': 'khalifa', 'خليفة': 'khalifa', 'ساره': 'sara', 'سارة': 'sara', 'مريم': 'mariam',
  'فاطمه': 'fatma', 'فاطمة': 'fatma', 'اسماء': 'asmaa', 'اسلام': 'eslam', 'عماد': 'emad', 'سليم': 'selim', 'امبابي': 'embaby', 'كريم': 'karim', 'طارق': 'tarek', 'هاني': 'hany', 'وليد': 'walid', 'شريف': 'sherif',
  'ياسر': 'yasser', 'ايمن': 'ayman', 'اشرف': 'ashraf', 'عادل': 'adel', 'سامح': 'sameh', 'رامي': 'ramy', 'هشام': 'hesham', 'جمال': 'gamal', 'السيد': 'elsayed', 'سيد': 'sayed', 'عصام': 'essam', 'حازم': 'hazem',
  'مرجاوي': 'elmrjawi', 'المرجاوي': 'elmrjawi', 'حافظ': 'hafez', 'منى': 'mona', 'نور': 'nour', 'ندى': 'nada', 'هبه': 'heba', 'هبة': 'heba', 'دينا': 'dina', 'رانيا': 'rania', 'امير': 'amir', 'عمرو': 'amr', 'زياد': 'ziad',
  'عبدالله': 'abdallah', 'عبدالرحمن': 'abdelrahman', 'عبدالعزيز': 'abdelaziz', 'عبدالحميد': 'abdelhamid', 'عبدالفتاح': 'abdelfattah', 'عبدالحافظ': 'abdelhafez', 'انس': 'anas', 'معاذ': 'moaz', 'بلال': 'belal', 'حمدي': 'hamdy', 'فتحي': 'fathy', 'صلاح': 'salah', 'رضا': 'reda', 'مجدي': 'magdy', 'شادي': 'shady', 'نادر': 'nader' };
var TR_CH = { 'ا': 'a', 'أ': 'a', 'إ': 'e', 'آ': 'a', 'ء': '', 'ؤ': 'o', 'ئ': 'e', 'ب': 'b', 'ت': 't', 'ث': 's', 'ج': 'g', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'd',
  'ط': 't', 'ظ': 'z', 'ع': 'a', 'غ': 'gh', 'ف': 'f', 'ق': 'k', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'ة': 'a', 'و': 'o', 'ي': 'y', 'ى': 'a' };
function trWord(w) {
  w = String(w || '').replace(/[ًٌٍَُِّْـ]/g, '');
  if (/^[a-z0-9]+$/i.test(w)) return w.toLowerCase();
  var k = w.replace(/[أإآ]/g, 'ا');
  if (TR_NAMES[w]) return TR_NAMES[w]; if (TR_NAMES[k]) return TR_NAMES[k];
  if (/^عبد/.test(k) && k.length > 3) { var rest = k.slice(3).replace(/^ال/, ''); return 'abdel' + (TR_NAMES[rest] || trWord(rest)); }
  if (/^ال/.test(k) && k.length > 3) { var r2 = k.slice(2); return 'el' + (TR_NAMES[r2] || trWord(r2)); }
  var out = ''; for (var i = 0; i < k.length; i++) { var c = k[i]; out += TR_CH[c] != null ? TR_CH[c] : (/[a-z0-9]/i.test(c) ? c.toLowerCase() : ''); }
  return out.replace(/(.)\1{2,}/g, '$1$1');
}
function unBase(name) {
  var parts = String(name || '').split(' — ')[0].replace(/[^؀-ۿa-zA-Z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
  var w = [];   // «عبد الله» و «أبو بكر» اسم واحد
  for (var i = 0; i < parts.length; i++) { if ((parts[i] === 'عبد' || parts[i] === 'ابو' || parts[i] === 'أبو' || parts[i] === 'abd' || parts[i] === 'abdel') && parts[i + 1]) { w.push(parts[i] + parts[i + 1]); i++; } else w.push(parts[i]); }
  var a = trWord(w[0] || ''), b = trWord(w[1] || '');
  return (a && b ? a + '.' + b : a || b || 'user').replace(/[^a-z0-9.]/g, '').slice(0, 40) || 'user';
}
function unPick(base, taken) {
  var n = base + UN_DOMAIN, i = 2;
  while (taken[n.toLowerCase()]) { n = base + i + UN_DOMAIN; i++; }
  taken[n.toLowerCase()] = 1; return n;
}
function localPhone(p) { var d = String(p || '').replace(/\D/g, ''); if (/^201[0125]\d{8}$/.test(d)) d = d.slice(1); if (/^1[0125]\d{8}$/.test(d)) d = '0' + d; return /^01[0125]\d{8}$/.test(d) ? d : ''; }
async function hrNamesMap() {   // كود الموظف ← اسمه بالإنجليزي وتليفونه (من الموارد البشرية)
  var m = {};
  for (var w = 0; w < 2; w++) { var ws = ['a', 'b'][w], l = await hrRead(sql, ws, 'employees'); (Array.isArray(l) ? l : []).forEach(function (e) { if (isPlain(e) && e.id != null) m[ws + ':' + e.id] = { en: String(e.nameEn || '').trim(), ar: String(e.nameAr || e.name || '').trim(), phone: String(e.phone || '') }; }); }
  return m;
}
function unSource(u, H) {
  var link = hrLinkSnap(u), h = link && H[link];
  return { name: (h && (h.en || h.ar)) || u.fullName || u.username, phone: localPhone(u.phone) || (h ? localPhone(h.phone) : '') };
}
async function suggestUser(d) {
  var H = await hrNamesMap(), taken = {}, ex = Number(d.exceptId) || 0;
  readUsers().forEach(function (u) { if (u.id !== ex) taken[String(u.username).toLowerCase()] = 1; });
  if (Array.isArray(d.links)) return d.links.slice(0, 500).map(function (l) { var h = H[String(l)] || {}; return unPick(unBase(h.en || h.ar || ''), taken); });   // v43: حسابات الموظفين
  if (Array.isArray(d.names)) return d.names.slice(0, 500).map(function (n) { return unPick(unBase(String(n || '')), taken); });   // v43: «حساب لكل جهة»
  var nm = String(d.name || ''), l = String(d.hrLink || '');
  if (HR_LINK_RE.test(l) && H[l] && H[l].en) nm = H[l].en;
  return unPick(unBase(nm), taken);
}
async function renewPlan(me, d) {
  var H = await hrNamesMap(), users = readUsers(), taken = {}, out = [];
  users.forEach(function (u) { if (u.role === 'admin') taken[String(u.username).toLowerCase()] = 1; });
  users.forEach(function (u) {
    if (u.role === 'admin') return;
    var src = unSource(u, H), un = unPick(unBase(src.name), taken);
    out.push({ id: u.id, name: u.fullName || u.username, role: roleTxt(u), old: u.username, username: un, phone: src.phone, ok: !!src.phone, why: src.phone ? '' : 'مفيش رقم موبايل متسجل' });
  });
  return { list: out };
}
function renewUsers(me, d) {
  var list = Array.isArray(d.list) ? d.list.slice(0, 1000) : [], users = readUsers(), byId = {}, n = 0, skipped = [];
  users.forEach(function (u) { byId[u.id] = u; });
  var ren = {}; list.forEach(function (x) { ren[Number(x.id)] = 1; });
  list.forEach(function (x) {
    var u = byId[Number(x.id)], un = String(x.username || '').trim();
    try {
      if (!u || u.role === 'admin') fail('الحساب مش موجود');
      if (!/^[a-z0-9.]{1,60}@apache\.com$/i.test(un)) fail('اسم المستخدم مش صحيح');
      if (!HASH_RE.test(String(x.passHash))) fail('الباسورد ناقص');
      if (users.some(function (q) { return q.id !== u.id && !ren[q.id] && same(q.username, un); })) fail('اسم المستخدم مستخدم');
      u.username = un; setPw(u, x); u.mustChange = '1'; n++;
    } catch (e) { skipped.push({ id: x.id, why: String(e.message || e) }); }
  });
  var seen = {}; users.forEach(function (q) { var k = String(q.username).toLowerCase(); if (seen[k]) fail('فيه اسم مستخدم متكرر (' + q.username + ') — اعمل «جهّز القائمة» تاني وجرّب'); seen[k] = 1; });
  if (n) writeUsers(users);
  return { success: true, done: n, skipped: skipped };
}
// v45: الرقم القومي بتاع الحساب — من الحساب نفسه، أو من ملفه في الموارد البشرية لو مربوط
async function hrNidOf(u) {
  if (/^\d{14}$/.test(String(u.nationalId || ''))) return String(u.nationalId);
  var l = hrLinkSnap(u); if (!l) return '';
  try { var E = await accEmps(); return (E[l] && E[l].nid) || ''; } catch (e) { return ''; }
}
async function myState(me) {
  var nid = await hrNidOf(me);
  return { user: publicUser(me), username: me.username, role: me.role, mustChange: !!me.mustChange, phone: me.phone || '', needNid: !nid, hasNid: !!nid, hrLinked: !!hrLinkSnap(me) };
}
function myCred(me, d) {
  var users = readUsers(), u = users.filter(function (x) { return x.id === me.id; })[0];
  if (!u) fail('الحساب مش موجود');
  if (d.nationalId !== undefined && String(d.nationalId).trim()) {   // v45: تسجيل الرقم القومي (عشان استرجاع الباسورد)
    var nid = String(d.nationalId).replace(/[٠-٩]/g, function (c) { return String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)); }).replace(/\D/g, '');
    if (!/^\d{14}$/.test(nid) || !/^[23]/.test(nid)) fail('الرقم القومي لازم يكون 14 رقم ويبدأ بـ 2 أو 3');
    if (users.some(function (x) { return x.id !== u.id && x.nationalId === nid; })) fail('الرقم القومي ده متسجل على حساب تاني — كلّم مدير النظام');
    u.nationalId = nid;
  }
  if (d.username !== undefined && String(d.username).trim() !== u.username) {
    var un = String(d.username).trim();
    if (un.length < 3 || un.length > 60 || /\s/.test(un)) fail('اسم المستخدم لازم يكون من 3 لـ 60 حرف ومن غير مسافات');
    if (users.some(function (x) { return x.id !== u.id && same(x.username, un); })) fail('اسم المستخدم ده مستخدم — اختار غيره');
    u.username = un;
  }
  if (d.passHash) { if (!HASH_RE.test(String(d.passHash))) fail('كلمة مرور غير صالحة'); setPw(u, d); u.mustChange = ''; }
  else if (u.mustChange) fail('لازم تختار كلمة مرور جديدة');
  writeUsers(users);
  return { success: true, user: publicUser(u), username: u.username };
}
function addUser(d) {
  var username = String(d.username || '').trim(), role = d.role || 'user';
  if (!username || !HASH_RE.test(String(d.passHash))) fail('اسم المستخدم وكلمة مرور (6+ أحرف) مطلوبان');
  if (d.nationalId && !/^\d{14}$/.test(String(d.nationalId))) fail('الرقم القومي يجب أن يكون 14 رقماً');
  if (ROLES.indexOf(role) < 0) fail('دور غير صالح');
  var sc = cleanScope(role, d);
  var users = readUsers();
  if (users.some(function (u) { return same(u.username, username); })) fail('اسم المستخدم مستخدم بالفعل');
  users.push({ id: nextUserId(users), username: username, fullName: String(d.fullName || '').trim(), role: role,
    nationalId: String(d.nationalId || ''), passHash: String(d.passHash), passEnc: encPw(d.passPlain), phone: cleanPhone(d.phone),
    createdAt: new Date().toISOString(), scopeType: sc.scopeType, scopeName: sc.scopeName, mustChange: '1' });
  userExtra(users[users.length - 1], d);
  writeUsers(users);
  var nu = users[users.length - 1]; CH_WELCOME.push({ id: nu.id, name: nu.fullName || nu.username, position: nu.position || '' });
  return { success: true };
}
// v41: المسمى الوظيفي + الربط بموظف في الموارد البشرية + الأنظمة اللي المدير فاتحها
function userExtra(u, d) {
  if (d.position !== undefined) u.position = String(d.position || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (d.hrLink !== undefined) { var l = String(d.hrLink || '').trim(); if (l && !HR_LINK_RE.test(l)) fail('الموظف المربوط مش صحيح'); u.hrLink = u.role === 'emp' ? '' : l; }
  if (d.sys !== undefined) {
    if (d.sys === null || d.sys === '' || u.role === 'admin') u.sys = '';
    else { var a = (Array.isArray(d.sys) ? d.sys : String(d.sys).split(',')).map(String).filter(function (k, i, x) { return SYS_ALL.indexOf(k) >= 0 && x.indexOf(k) === i; }); u.sys = a.length ? SYS_ALL.filter(function (k) { return a.indexOf(k) >= 0; }).join(',') + ',~5' : '-'; }
  }
  if (u.role === 'admin') u.sys = '';
}
// v10: حسابات الجهات مرة واحدة (مشاهد لكل مشرف / متابعة / مكتب / مقر ...). الباسوردات بتتعمل وتتشفّر في متصفح المدير،
// والسيرفر بيستلم الهاش بس. اللي اسم المستخدم بتاعه موجود أو جهته ليها حساب بيتساب زي ما هو.
function addUsersBulk(d) {
  var list = Array.isArray(d.users) ? d.users.slice(0, 400) : [];
  if (!list.length) fail('مفيش حسابات');
  var users = readUsers(), made = [], skipped = [];
  list.forEach(function (x) {
    var username = String(x && x.username || '').trim();
    try {
      if (!username || !HASH_RE.test(String(x.passHash))) fail('بيانات ناقصة');
      if (users.some(function (u) { return same(u.username, username); })) fail('اسم المستخدم موجود');
      var sc = cleanScope('viewer', x);
      if (users.some(function (u) { return u.role === 'viewer' && u.scopeType === sc.scopeType && nkey(u.scopeName) === nkey(sc.scopeName); })) fail('الجهة دي ليها حساب');
      users.push({ id: nextUserId(users), username: username, fullName: String(x.fullName || '').trim().slice(0, 120), role: 'viewer',
        nationalId: '', passHash: String(x.passHash), passEnc: encPw(x.passPlain), phone: cleanPhone(x.phone),
        createdAt: new Date().toISOString(), scopeType: sc.scopeType, scopeName: sc.scopeName, mustChange: '1' });
      made.push(username); CH_WELCOME.push({ id: users[users.length - 1].id, name: users[users.length - 1].fullName || username, position: '' });
    } catch (e) { skipped.push({ username: username, why: String(e.message || e) }); }
  });
  if (made.length) writeUsers(users);
  return { success: true, made: made, skipped: skipped };
}

// تعديل مستخدم (المدير بس): الاسم / الصلاحية / الجهة / كلمة مرور جديدة اختياري — بيسري فوراً على الجلسات المفتوحة
function editUser(me, id, d) {
  var users = readUsers(), u = users.filter(function (x) { return x.id === id; })[0];
  if (!u) fail('المستخدم مش موجود');
  var role = d.role || u.role;
  if (ROLES.indexOf(role) < 0) fail('دور غير صالح');
  if (id === me.id && role !== 'admin') fail('مينفعش تشيل صلاحية المدير من حسابك');
  if (u.role === 'admin' && role !== 'admin' && users.filter(function (x) { return x.role === 'admin'; }).length < 2) fail('لازم يفضل مدير نظام واحد على الأقل');
  var sc = role === 'emp' && u.role === 'emp' && !d.scopeType ? { scopeType: u.scopeType, scopeName: u.scopeName } : cleanScope(role, d);
  if (d.username !== undefined) {
    var un = String(d.username).trim();
    if (!un) fail('اسم المستخدم مطلوب');
    if (users.some(function (x) { return x.id !== id && same(x.username, un); })) fail('اسم المستخدم مستخدم بالفعل');
    u.username = un;
  }
  if (d.fullName !== undefined) u.fullName = String(d.fullName).trim();
  if (d.nationalId) { if (!/^\d{14}$/.test(String(d.nationalId))) fail('الرقم القومي يجب أن يكون 14 رقماً'); u.nationalId = String(d.nationalId); }
  if (d.phone !== undefined) u.phone = cleanPhone(d.phone);
  if (d.passHash) { if (!HASH_RE.test(String(d.passHash))) fail('كلمة مرور غير صالحة'); setPw(u, d); if (id !== me.id) u.mustChange = '1'; }
  u.role = role; u.scopeType = sc.scopeType; u.scopeName = sc.scopeName;
  userExtra(u, d);
  writeUsers(users);
  return { success: true };
}

async function delUser(me, id) {
  if (id === me.id) fail('لا يمكنك حذف حسابك الحالي');
  var us = readUsers(), x = us.find(function (u) { return u.id === id; });
  if (!x) fail('المستخدم مش موجود');
  if (x.role === 'admin' && us.filter(function (u) { return u.role === 'admin'; }).length < 2) fail('لازم يفضل مدير نظام واحد على الأقل');
  writeUsers(us.filter(function (u) { return u.id !== id; }));
  // v44: الحذف بيقفل كل الأجهزة المفتوحة بالحساب ده، وأسماء الدخول القديمة بتاعته، وإشعاراته
  await S.db`delete from apache.sessions where user_id = ${id}`;
  await S.db`delete from apache.user_alias where user_id = ${id}`;
  await S.db`delete from apache.passkey where user_id = ${id}`;   // v45
  await S.db`delete from chat.push where user_id = ${id}`;
  return { success: true };
}

/* ================= v44: دمج الحسابات المكررة + نظام «إدارة الحسابات والصلاحيات» (المدير بس) =================
   الفكرة: كل شخص ليه حساب واحد بس. لو حد ليه حساب «موظف» (الموارد البشرية) وحساب تاني (متابعة / مسوّق / مخصص ...)،
   حساب الموظف بيتدمج في الحساب التاني: الحساب التاني بيتربط بالموظف (فبيشوف صفحته في الموارد البشرية من نفس الحساب)،
   والأجهزة اللي فاتحة بالحساب القديم بتفضل فاتحة، والشات والصورة بيتنقلوا، و«اسم الدخول والباسورد القديمين» بيفضلوا شغالين
   كاسم دخول إضافي لنفس الحساب (مفيش أي باسورد بيتغير). */
var ROLE_RANK = { admin: 6, user: 5, custom: 4, viewer: 3, recruit: 2, emp: 1 };
function pkey(s) { return String(s == null ? '' : s).toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ً-ْـ]/g, '').replace(/[^؀-ۿa-z0-9]+/g, ''); }
var ACC_EMPS = { ver: '', val: null };
async function accEmps() {   // كل موظفين الموارد البشرية (النظامين): الاسم والتليفون والرقم القومي — بيتخزن لحد ما الموظفين يتغيروا
  var vr = (await sql`select ws, ver from apache.hr_kv where name = 'employees' order by ws`).map(function (r) { return r.ws + r.ver; }).join('|');
  if (ACC_EMPS.val && ACC_EMPS.ver === vr) return ACC_EMPS.val;
  var out = {};
  for (var w = 0; w < 2; w++) {
    var ws = ['a', 'b'][w], l = await hrRead(sql, ws, 'employees');
    (Array.isArray(l) ? l : []).forEach(function (e) {
      if (!isPlain(e) || e.id == null) return;
      var nm = String(e.nameAr || e.name || '').trim(); if (!nm) return;
      out[ws + ':' + e.id] = { hid: ws + ':' + e.id, name: nm, phone: cleanPhone(e.phone), nid: /^\d{14}$/.test(String(e.nationalId || '')) ? String(e.nationalId) : '', left: hrLeft(e) };
    });
  }
  ACC_EMPS = { ver: vr, val: out };
  return out;
}
// الحساب ده تبع أنهي موظف؟ (strong = أكيد: ربط / رقم قومي / موبايل + نفس الاسم ، weak = نفس الاسم بس)
function accPerson(u, E, idx) {
  var l = hrLinkSnap(u);
  if (l) return { hid: l, by: 'link', strong: true };
  if (u.role === 'admin' && !u.nationalId && !u.phone) return null;
  var nid = /^\d{14}$/.test(String(u.nationalId || '')) ? String(u.nationalId) : '';
  if (nid && idx.nid[nid] && idx.nid[nid].length === 1) return { hid: idx.nid[nid][0], by: 'nid', strong: true };
  var nk = pkey(u.fullName), ph = cleanPhone(u.phone), ut = ntoks(u.fullName);
  if (ph.length >= 12 && idx.ph[ph] && idx.ph[ph].length === 1 && nk) {   // نفس الموبايل + نفس الاسم (أو اسم ثلاثي جزء من الرباعي)
    var pe = E[idx.ph[ph][0]], et = ntoks(pe.name);
    if (pkey(pe.name) === nk || tokPrefix(ut, et) || (ut.length >= 2 && et.length >= 2 && ut[0] === et[0] && ut[1] === et[1])) return { hid: idx.ph[ph][0], by: 'phone', strong: true };
  }
  if (nk && nk.length >= 6 && idx.nm[nk] && idx.nm[nk].length === 1) return { hid: idx.nm[nk][0], by: 'name', strong: false };
  // v45.2: الاسم الثلاثي في التشغيل = أول 3 أسامي من الرباعي/الخماسي في الموارد البشرية (لازم يطابق موظف واحد بس)
  if (ut.length >= 3) {
    var hits = Object.keys(E).filter(function (h) { return tokPrefix(ut, ntoks(E[h].name)); });
    if (hits.length === 1) {
      var he = E[hits[0]];
      if (nid && he.nid && he.nid !== nid) return null;               // رقم قومي مختلف = شخص تاني
      if (ph.length >= 12 && he.phone.length >= 12 && he.phone !== ph) return null;   // موبايل مختلف = غالباً شخص تاني
      return { hid: hits[0], by: 'prefix', strong: false };
    }
  }
  return null;
}
var ACC_BY_LBL = { link: 'مربوط بنفس الموظف', nid: 'نفس الرقم القومي', phone: 'نفس الموبايل والاسم', name: 'نفس الاسم بس (اتأكد بنفسك)', prefix: 'الاسم الثلاثي جزء من اسمه الكامل (اتأكد بنفسك)' };
// أسامي متقسمة كلمات (عبد الله = عبدالله، أبو بكر = ابوبكر)
function ntoks(s) { return String(s == null ? '' : s).replace(/(^|\s)(عبد|أبو|ابو|ابو|أبي|ابي)\s+(?=\S)/g, '$1$2').split(/\s+/).map(pkey).filter(Boolean); }
function tokPrefix(a, b) {   // الأقصر (3 أسامي على الأقل) = أول الأطول
  if (!a.length || !b.length) return false;
  var x = a.length <= b.length ? a : b, y = a.length <= b.length ? b : a;
  if (x.length < 3) return false;
  for (var i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
function accIndex(E) {
  var idx = { nid: {}, ph: {}, nm: {} }, add = function (m, k, v) { if (!k) return; (m[k] = m[k] || []).push(v); };
  Object.keys(E).forEach(function (h) { var e = E[h]; add(idx.nid, e.nid, h); if (e.phone.length >= 12) add(idx.ph, e.phone, h); add(idx.nm, pkey(e.name), h); });
  return idx;
}
function accLite(u) { return { id: u.id, username: u.username, name: u.fullName || u.username, role: u.role, roleTxt: roleTxt(u), position: u.position || '', createdAt: u.createdAt || '' }; }
// المجموعات المكررة: كل موظف عنده أكتر من حساب
function accDupes(E) {
  var idx = accIndex(E), by = {}, users = readUsers();
  users.forEach(function (u) {
    var p = accPerson(u, E, idx); if (!p) return;
    (by[p.hid] = by[p.hid] || []).push({ u: u, by: p.by, strong: p.strong });
  });
  var groups = [];
  Object.keys(by).forEach(function (hid) {
    var l = by[hid]; if (l.length < 2) return;
    l.sort(function (a, b) { return (ROLE_RANK[b.u.role] || 0) - (ROLE_RANK[a.u.role] || 0) || (a.u.role === 'emp' ? 1 : 0) - (b.u.role === 'emp' ? 1 : 0) || a.u.id - b.u.id; });
    var keep = l[0], emps = l.slice(1).filter(function (x) { return x.u.role === 'emp'; }), others = l.slice(1).filter(function (x) { return x.u.role !== 'emp'; });
    var strong = l.every(function (x) { return x.strong; });
    groups.push({ hid: hid, emp: E[hid] ? { name: E[hid].name, left: E[hid].left } : { name: '', left: false }, strong: strong,
      auto: strong && keep.u.role !== 'emp' && emps.length > 0,   // الدمج التلقائي: حسابات «موظف» في الحساب الأساسي بس
      keep: Object.assign(accLite(keep.u), { by: ACC_BY_LBL[keep.by] }),
      drop: emps.map(function (x) { return Object.assign(accLite(x.u), { by: ACC_BY_LBL[x.by] }); }),
      others: others.map(function (x) { return Object.assign(accLite(x.u), { by: ACC_BY_LBL[x.by] }); }) });
  });
  return groups;
}
// نقل كل حاجة تخص الحساب d للحساب k في قاعدة البيانات (الأجهزة المفتوحة + الشات + الصورة)
async function accMoveData(db, d, k) {
  await db`update apache.sessions set user_id = ${k} where user_id = ${d}`;
  await db`update apache.user_alias set user_id = ${k} where user_id = ${d}`;
  var ph = await db`select 1 from apache.user_photo where user_id = ${k}`;
  if (ph.length) await db`delete from apache.user_photo where user_id = ${d}`; else await db`update apache.user_photo set user_id = ${k} where user_id = ${d}`;
  // المحادثات الخاصة (dm:أ:ب) والإعلام التشغيلي (sys:رقم)
  var convs = await db`select id, dm_key from chat.conv where dm_key like ${'dm:%'} and (dm_key like ${'dm:' + d + ':%'} or dm_key like ${'dm:%:' + d}) or dm_key = ${'sys:' + d}`;
  for (var i = 0; i < convs.length; i++) {
    var c = convs[i], nk = '';
    if (/^sys:/.test(c.dm_key)) nk = 'sys:' + k;
    else {
      var pr = c.dm_key.split(':').slice(1).map(Number), peer = pr[0] === d ? pr[1] : pr[0];
      if (peer === k) { await db`delete from chat.conv where id = ${c.id}`; continue; }   // محادثة بين الحسابين نفسهم
      nk = 'dm:' + Math.min(k, peer) + ':' + Math.max(k, peer);
    }
    var ex = await db`select id from chat.conv where dm_key = ${nk}`;
    if (ex.length) {
      await db`update chat.msg set conv_id = ${ex[0].id} where conv_id = ${c.id}`;
      await db`update chat.conv set last_at = greatest(last_at, (select last_at from chat.conv where id = ${c.id})) where id = ${ex[0].id}`;
      await db`delete from chat.conv where id = ${c.id}`;
    } else await db`update chat.conv set dm_key = ${nk} where id = ${c.id}`;
  }
  await db`update chat.member m set user_id = ${k} where m.user_id = ${d} and not exists (select 1 from chat.member x where x.conv_id = m.conv_id and x.user_id = ${k})`;
  await db`delete from chat.member where user_id = ${d}`;
  await db`update chat.msg set sender = ${k} where sender = ${d}`;
  await db`update chat.react r set user_id = ${k} where r.user_id = ${d} and not exists (select 1 from chat.react x where x.msg_id = r.msg_id and x.user_id = ${k})`;
  await db`delete from chat.react where user_id = ${d}`;
  await db`update chat.conv set owner = ${k} where owner = ${d}`;
  await db`update chat.push set user_id = ${k} where user_id = ${d}`;
  var sn = await db`select 1 from chat.seen where user_id = ${k}`;
  if (sn.length) await db`delete from chat.seen where user_id = ${d}`; else await db`update chat.seen set user_id = ${k} where user_id = ${d}`;
  var pm = await db`select 1 from chat.perm where user_id = ${k}`;
  if (pm.length) await db`delete from chat.perm where user_id = ${d}`; else await db`update chat.perm set user_id = ${k} where user_id = ${d}`;
}
// الدمج نفسه (جوه الطلب الحالي) — keepId بياخد كل اللي في dropIds
async function accMerge(keepId, dropIds, hid, why) {
  var users = readUsers(), k = users.find(function (x) { return x.id === keepId; });
  if (!k) fail('الحساب الأساسي مش موجود');
  dropIds = dropIds.map(Number).filter(function (id, i, a) { return id !== keepId && a.indexOf(id) === i; });
  var drops = users.filter(function (x) { return dropIds.indexOf(x.id) >= 0; });
  if (!drops.length) fail('مفيش حسابات تتدمج');
  if (drops.some(function (x) { return x.role === 'admin'; }) && k.role !== 'admin') fail('مينفعش تدمج حساب مدير نظام في حساب أقل منه');
  var sysBefore = userSystems(k), extra = [];
  drops.forEach(function (x) { userSystems(x).forEach(function (s) { if (extra.indexOf(s) < 0) extra.push(s); }); });
  drops.forEach(function (x) {
    if (!k.phone && x.phone) k.phone = x.phone;
    if (!k.nationalId && x.nationalId) k.nationalId = x.nationalId;
    if (!k.fullName && x.fullName) k.fullName = x.fullName;
    if (!k.position && x.position) k.position = x.position;
  });
  if (!hid) { var dl = drops.map(function (x) { return hrLinkSnap(x); }).filter(Boolean); hid = dl[0] || ''; }
  if (k.role !== 'emp' && HR_LINK_RE.test(String(hid || '')) && hrLinkSnap(k) !== hid) k.hrLink = hid;
  // الأنظمة: الحساب بيفضل شايف كل اللي كان شايفه + اللي كانت الحسابات المدموجة شايفاه (لو نوعه يسمح)
  if (k.role !== 'admin' && k.role !== 'emp') {
    var pos = sysPossible(k, hrLinkSnap(k)), want = sysBefore.concat(extra).filter(function (s, i, a) { return a.indexOf(s) === i && pos.indexOf(s) >= 0; });
    var now = userSystems(k);
    if (want.some(function (s) { return now.indexOf(s) < 0; })) k.sys = SYS_ALL.filter(function (s) { return want.indexOf(s) >= 0; }).join(',') + ',~5';
  }
  var at = new Date().toISOString();
  for (var i = 0; i < drops.length; i++) {
    var x = drops[i];
    // اسم الدخول والباسورد القدام بيفضلوا شغالين للحساب الأساسي (من غير ما يتغير أي باسورد)
    if (!same(x.username, k.username) && HASH_RE.test(String(x.passHash || ''))) {
      await S.db`insert into apache.user_alias (uname, user_id, pass_hash, pass_enc, from_id, from_role, created_at)
        values (${String(x.username).trim().toLowerCase()}, ${k.id}, ${x.passHash}, ${x.passEnc || ''}, ${x.id}, ${x.role}, now())
        on conflict (uname) do update set user_id = excluded.user_id, pass_hash = excluded.pass_hash, pass_enc = excluded.pass_enc, from_id = excluded.from_id, from_role = excluded.from_role`;
    }
    await accMoveData(S.db, x.id, k.id);
  }
  AUDIT_HOW = 'دمج حسابات مكررة';
  writeUsers(users.filter(function (x) { return dropIds.indexOf(x.id) < 0; }));
  auditAdd([[at, AUDIT_BY || '—', 'دمج حسابات', k.id, k.username, JSON.stringify({ 'الحساب الأساسي': (k.fullName || k.username) + ' (' + k.username + ')',
    'اتدمج فيه': drops.map(function (x) { return (x.fullName || x.username) + ' (' + x.username + ' — ' + roleTxt(x) + ')'; }).join('، '),
    'السبب': why || '', 'ملحوظة': 'اسم الدخول والباسورد القدام لسه شغالين لنفس الحساب، والأجهزة المفتوحة فضلت مفتوحة', 'الأنظمة': userSystems(k).map(function (s) { return SYS_LBL[s]; }).join('، ') }), 'acc']]);
  return { keep: k.id, dropped: drops.length };
}
// بيتنادى بعد أي تعديل في الحسابات أو الموارد البشرية: بيدمج المكرر الأكيد لوحده
async function accAutoMerge(E) {
  try {
    if (props().getProperty('acc:auto') !== '1') return 0;   // بيشتغل لوحده بعد أول «دمج الكل» من إدارة الحسابات
    E = E || await accEmps();
    var g = accDupes(E).filter(function (x) { return x.auto; }), n = 0;
    for (var i = 0; i < g.length; i++) {
      var r = await accMerge(g[i].keep.id, g[i].drop.map(function (x) { return x.id; }), g[i].hid, 'تلقائي: ' + (g[i].drop[0] ? g[i].drop[0].by : '') );
      n += r.dropped;
    }
    return n;
  } catch (e) { console.error('accAutoMerge', e); return 0; }
}
function accNeedsCheck() {
  if (!S) return false;
  return S.usersDirty || S.kvDirty.has(ORG_NAME) || S.kvDirty.has('rcStaff');
}
// اسم دخول إضافي (من حساب اتدمج)
async function aliasFind(db, username) {
  var r = await db`select uname, user_id, pass_hash from apache.user_alias where uname = ${String(username || '').trim().toLowerCase()}`;
  return r.length ? { uname: r[0].uname, userId: Number(r[0].user_id), passHash: r[0].pass_hash } : null;
}

async function accRoute(me, key, d) {
  requireAdmin(me);
  if (key === 'GET /api/acc/dupes') {
    var E = await accEmps();
    return { groups: accDupes(E), emps: Object.keys(E).length, auto: props().getProperty('acc:auto') === '1' };
  }
  if (key === 'POST /api/acc/merge') {
    if (d.all) {
      var E2 = await accEmps(), g = accDupes(E2).filter(function (x) { return x.strong && x.keep.role !== 'emp' && x.drop.length; }), n = 0;
      for (var i = 0; i < g.length; i++) n += (await accMerge(g[i].keep.id, g[i].drop.map(function (x) { return x.id; }), g[i].hid, 'دمج الكل من إدارة الحسابات')).dropped;
      props().setProperty('acc:auto', '1');   // من هنا ورايح أي تكرار جديد بيتصلّح لوحده
      return { success: true, merged: n, groups: g.length };
    }
    var keep = Number(d.keep), drop = (Array.isArray(d.drop) ? d.drop : []).map(Number);
    if (!keep || !drop.length) fail('اختار الحساب الأساسي والحسابات اللي هتتدمج فيه');
    if (drop.indexOf(me.id) >= 0) fail('مينفعش تدمج حسابك انت في حساب تاني');
    var r = await accMerge(keep, drop, String(d.hid || ''), 'دمج يدوي من إدارة الحسابات');
    return { success: true, merged: r.dropped };
  }
  if (key === 'GET /api/acc/sessions') {
    var rows = await S.db`select user_id, count(*)::int as n, max(expires_at) as last from apache.sessions where expires_at > now() group by user_id`;
    var seen = await S.db`select user_id, at, dev from chat.seen`;
    var al = await S.db`select uname, user_id, from_role, pass_enc, created_at from apache.user_alias order by created_at`;
    var out = {};
    readUsers().forEach(function (u) { out[u.id] = { id: u.id, n: 0, last: '', seen: '', dev: '', aliases: [] }; });
    rows.forEach(function (r) { var o = out[Number(r.user_id)]; if (o) { o.n = Number(r.n); o.last = new Date(new Date(r.last).getTime() - SESSION_SEC * 1000).toISOString(); } });
    seen.forEach(function (r) { var o = out[Number(r.user_id)]; if (o) { o.seen = new Date(r.at).toISOString(); o.dev = r.dev || ''; } });
    al.forEach(function (r) { var o = out[Number(r.user_id)]; if (o) o.aliases.push({ username: r.uname, role: r.from_role || '', pw: r.pass_enc ? decPw(r.pass_enc) : '', at: r.created_at }); });
    return { list: Object.keys(out).map(function (k) { return out[k]; }) };
  }
  if (key === 'POST /api/acc/kick') {   // خروج من كل الأجهزة
    var id = Number(d.id), u = readUsers().find(function (x) { return x.id === id; });
    if (!u) fail('الحساب مش موجود');
    var del = id === me.id && d.token !== false ? await S.db`delete from apache.sessions where user_id = ${id} and token_hash <> ${sha(CUR_TOKEN)} returning 1` : await S.db`delete from apache.sessions where user_id = ${id} returning 1`;
    await S.db`delete from chat.push where user_id = ${id}`;
    auditAdd([[new Date().toISOString(), AUDIT_BY || '—', 'خروج من كل الأجهزة', u.id, u.username, JSON.stringify({ 'الحساب': u.fullName || u.username, 'عدد الأجهزة': del.length }), 'acc']]);
    return { success: true, n: del.length };
  }
  if (key === 'POST /api/acc/alias-del') {
    var un = String(d.username || '').trim().toLowerCase();
    var ar = await S.db`delete from apache.user_alias where uname = ${un} returning user_id`;
    if (ar.length) { var ou = readUsers().find(function (x) { return x.id === Number(ar[0].user_id); }); auditAdd([[new Date().toISOString(), AUDIT_BY || '—', 'إلغاء اسم دخول قديم', ou ? ou.id : '', un, JSON.stringify({ 'الحساب': ou ? (ou.fullName || ou.username) : '—', 'اسم الدخول اللي اتلغى': un }), 'acc']]); }
    return { success: true };
  }
  fail('غير موجود');
}

/* ---------- الاستعادة من نسخة احتياطية (نفس صيغة نسخ النظام القديم) ---------- */
async function restore(d) {
  var users = d.users, kv = d.kv;
  if (!Array.isArray(users) || !users.length || !kv || typeof kv !== 'object' || Array.isArray(kv)) fail('بنية النسخة غير صالحة');
  var okUser = function (u) {
    return u && isFinite(u.id) && String(u.username || '').trim() && ROLES.indexOf(u.role) >= 0 && HASH_RE.test(String(u.passHash));
  };
  if (!users.every(okUser)) fail('بيانات المستخدمين في النسخة غير صالحة');
  if (!users.some(function (u) { return u.role === 'admin'; })) fail('النسخة مفيهاش حساب مدير');
  var names = Object.keys(kv);
  if (!names.every(function (n) { return NAME_RE.test(n) && n.charAt(0) !== '_'; })) fail('أسماء المجموعات في النسخة غير صالحة');

  names.forEach(function (n) { writeCollection(n, kv[n]); bump(n); });
  listCollections().forEach(function (n) { if (names.indexOf(n) < 0) { deleteCollection(n); bump(n); } });
  writeUsers(users.map(function (u) {
    return { id: Number(u.id), username: String(u.username), fullName: String(u.fullName || ''), role: u.role,
      nationalId: String(u.nationalId || ''), passHash: String(u.passHash), createdAt: String(u.createdAt || ''),
      phone: cleanPhone(u.phone), passEnc: /^v1:/.test(String(u.passEnc || '')) ? String(u.passEnc) : '',
      scopeType: u.role === 'viewer' ? String(u.scopeType || '') : '', scopeName: u.role === 'viewer' ? String(u.scopeName || '') : '' };
  }));
  var maxId = users.reduce(function (a, u) { return Math.max(a, Number(u.id)); }, 0);
  props().setProperty('nextId', String(Math.max(Number(d.nextId) || 0, maxId + 1)));
  return { success: true };
}
/* ================= السحبة (تقرير الأداء اليومي) =================
   تاب _report : أعمدة ثابتة (REPORT_COLS). التاريخ والإيدي نص، والباقي أرقام.
   - put     : بيضيف صفوف (ولو أول دفعة فيها replace بيمسح الأيام دي الأول عشان مفيش تكرار)
   - finish  : بيحدّث بيانات المناديب اللي ظهروا في السحبة (reportCouriers) ويعيد بناء الساعات اليومية (dailyHours)
   - rows    : بيرجّع صفوف فترة (from..to) واختياري مندوب واحد (id)
   - index   : الأيام الموجودة وعدد الصفوف في كل يوم */
/* ================= السحبة (تقرير الأداء اليومي) =================
   جدول apache.report : صف لكل مندوب في كل يوم. التاريخ والإيدي نص، والباقي أرقام.
   - put     : بيضيف صفوف (ولو فيها replace بيمسح الأيام دي الأول عشان مفيش تكرار)
   - finish  : بيحدّث بيانات المناديب اللي ظهروا في السحبة (reportCouriers) ويعيد بناء الساعات اليومية (dailyHours)
   - rows    : بيرجّع صفوف فترة (from..to) واختياري مندوب واحد (id)
   - index   : الأيام الموجودة وعدد الصفوف في كل يوم */
function realDate(s) {
  s = String(s || '');
  if (!DATE_RE.test(s)) return false;
  var y = +s.slice(0, 4), m = +s.slice(5, 7), d = +s.slice(8, 10);
  return m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}
// 2026-02-31 ← آخر يوم في الشهر (الصفحات ساعات بتبعت -31 لأي شهر)
function clampDate(s) {
  s = String(s || '');
  if (!DATE_RE.test(s) || realDate(s)) return s;
  var y = +s.slice(0, 4), m = Math.min(12, Math.max(1, +s.slice(5, 7)));
  var last = new Date(Date.UTC(y, m, 0)).getUTCDate(), d = Math.min(Math.max(1, +s.slice(8, 10)), last);
  return y + '-' + ('0' + m).slice(-2) + '-' + ('0' + d).slice(-2);
}

async function reportRows(d) {
  var from = clampDate(d.from), to = clampDate(d.to), id = d.id ? String(d.id).trim() : '';
  if (!realDate(from) || !realDate(to)) fail('فترة غير صالحة');
  var cols = REPORT_DB.slice(2).map(function (c) { return 'r.' + c; }).join(', ');
  var q = 'select coalesce(json_agg(json_build_array(r.date::text, r.id, ' + cols + ') order by r.date, r.id), \'[]\')::text as j ' +
    'from apache.report r where r.date >= $1::date and r.date <= $2::date' + (id ? ' and r.id = $3' : '');
  var res = await S.db.unsafe(q, id ? [from, to, id] : [from, to]);
  return { ver: props().getProperty('v:report') || '0', cols: REPORT_COLS, rows: raw(res[0].j) };
}
// v22: كل السحبة مرة واحدة (للتصدير) — بالشهر عشان الرد ميبقاش ضخم
async function reportAll(d) {
  var month = String(d.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) fail('اختار شهر');
  return reportRows({ from: month + '-01', to: month + '-31' });
}

async function reportPut(d) {
  var rows = d.rows, n = REPORT_COLS.length, removed = 0;
  if (!Array.isArray(rows)) fail('بيانات السحبة غير صالحة');
  if (Array.isArray(d.replace) && d.replace.length) {
    var ds = d.replace.map(String).filter(realDate);
    if (ds.length) removed = (await S.db`delete from apache.report where date = any(${ds}::date[])`).count;
  }
  var vals = [];
  rows.forEach(function (r) {
    if (!Array.isArray(r) || r.length !== n) fail('صف في السحبة عدد أعمدته غلط');
    var dt = String(r[0]), id = String(r[1]).trim();
    if (!realDate(dt) || !/^[\w.-]{1,40}$/.test(id)) return;
    var row = [dt, id];
    for (var j = 2; j < n; j++) { var v = r[j]; row.push(v === null || v === '' || v === undefined || !isFinite(+v) ? null : +v); }
    vals.push(row);
  });
  for (var i = 0; i < vals.length; i += 5000) {
    var part = JSON.stringify(vals.slice(i, i + 5000));
    var sel = REPORT_DB.map(function (c, k) { return k === 0 ? '(e->>0)::date' : k === 1 ? '(e->>1)' : '(e->>' + k + ')::float8'; }).join(', ');
    await S.db.unsafe('insert into apache.report (' + REPORT_DB.join(', ') + ') select ' + sel + ' from json_array_elements($1::text::json) e', [part]);
  }
  return { success: true, added: vals.length, removed: removed, ver: bump('report') };
}

function vehNorm(v) { var t = String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  if (/^(bike|motor ?bike|motorcycle|scooter|مكن|مكنه|مكنة|موتوسيكل|موتور)$/i.test(t)) return 'Bike';
  if (/^(bicycle|bicycles|cycle|walker|walkers|walk|عجل|عجله|عجلة|مشي|ووكر)$/i.test(t)) return 'Bicycle';
  return t; }
// people = [{ id, name, zone, vehicle, phone, governorate, supervisor, hub, status, contractEnd, weeks, date }]
async function reportFinish(d) {
  var people = Array.isArray(d.people) ? d.people : [];
  var list = readCollection('reportCouriers') || [];
  if (!Array.isArray(list)) list = [];
  var map = {};
  list.forEach(function (x) { if (x && x.id != null) map[String(x.id)] = x; });
  var F = ['name', 'zone', 'vehicle', 'phone', 'governorate', 'supervisor', 'hub', 'status', 'contractEnd', 'weeks'];
  people.forEach(function (p) {
    if (!p || !p.id) return;
    var id = String(p.id).trim(), dt = String(p.date || ''), e = map[id];
    if (!/^[\w.-]{1,40}$/.test(id)) return;
    if (!e) e = map[id] = { id: id, firstDate: dt, lastDate: dt };
    if (dt && (!e.firstDate || dt < e.firstDate)) e.firstDate = dt;
    var newer = !e.lastDate || dt >= e.lastDate;
    if (dt && newer) e.lastDate = dt;
    F.forEach(function (k) {
      var v = p[k]; if (v === undefined || v === null || v === '') return;
      if (k === 'vehicle') v = vehNorm(v);
      if (newer || e[k] === undefined || e[k] === '') e[k] = typeof v === 'number' ? v : String(v).slice(0, 200);
    });
  });
  var out = Object.keys(map).map(function (k) { return map[k]; });
  if (out.length) { writeCollection('reportCouriers', out); bump('reportCouriers'); }
  return { success: true, couriers: out.length, info: await rebuildDaily(d.basis) };
}

// الساعات اليومية لكل مندوب من السحبة: booked = الساعات المخططة | actual = ساعات العمل الفعلية
// الساعات اليومية لكل مندوب من السحبة = ساعات العمل الفعلية (بتتجمع في القاعدة نفسها)
async function rebuildDaily(basis) {
  basis = 'actual';   // v10: الساعات المحققة = ساعات العمل الفعلية دايماً (اتشال اختيار «المخططة»)
  var rows = await S.db`select id, json_object_agg(d, h order by d)::text as hours, min(d) as f, max(d) as l from (
      select id, date::text as d, round(sum(worked)::numeric, 2)::float8 as h from apache.report where worked > 0 group by id, date) s group by id`;
  var dd = await S.db`select count(distinct date)::int as n, min(date)::text as f, max(date)::text as l from apache.report where worked > 0`;
  var cs = readCollection('couriers') || [], rc = readCollection('reportCouriers') || [], cm = {}, rm = {};
  if (Array.isArray(cs)) cs.forEach(function (c) { if (c && c.id != null) cm[String(c.id)] = c; });
  if (Array.isArray(rc)) rc.forEach(function (c) { if (c && c.id != null) rm[String(c.id)] = c; });
  var out = rows.map(function (x) {
    var id = String(x.id).trim(), c = cm[id] || {}, r = rm[id] || {};
    return { empId: id, name: String(c.name || r.name || ''), supervisor: String(c.supervisor || ''), hub: String(c.hub || ''),
      status: String(c.status || 'شغال'), registered: !!cm[id], hours: JSON.parse(x.hours) };
  });
  writeCollection('dailyHours', out.length ? out : null);
  bump('dailyHours');
  var di = dd[0] || {};
  return { basis: basis, employees: out.length, days: Number(di.n) || 0, from: di.f || '', to: di.l || '' };
}

async function reportDelete(d) {
  var ds = (Array.isArray(d.dates) ? d.dates : []).map(String).filter(realDate);
  if (!ds.length) fail('اختار أيام للمسح');
  var removed = (await S.db`delete from apache.report where date = any(${ds}::date[])`).count;
  bump('report');
  // المناديب اللي مبقوش في أي يوم في السحبة بيتشالوا من «مناديب السحبة» (فمش هيفضلوا ظاهرين في التنبيهات)
  var left = {};
  (await S.db`select distinct id from apache.report`).forEach(function (r) { left[String(r.id).trim()] = 1; });
  var rc = readCollection('reportCouriers');
  if (Array.isArray(rc)) {
    var keep = rc.filter(function (c) { return c && left[String(c.id).trim()]; });
    if (keep.length !== rc.length) { writeCollection('reportCouriers', keep.length ? keep : null); bump('reportCouriers'); }
  }
  return { success: true, removed: removed, info: await rebuildDaily() };
}

/* ================= v22: نقل البيانات من جوجل شيت (النظام القديم) =================
   المتصفح بيسحب نسخة كاملة من Code.gs القديم (الحسابات + كل المجموعات + سجل الحسابات) ويبعتها هنا مرة واحدة،
   وبعدين بيبعت السحبة شهر بشهر على /api/report/put، وفي الآخر /api/report/rebuild. */
async function migrateStart(d) {
  var users = d.users, kv = d.kv;
  if (!Array.isArray(users) || !users.length || !kv || typeof kv !== 'object' || Array.isArray(kv)) fail('بيانات النقل غير صالحة');
  await restore({ users: users, kv: kv, nextId: d.nextId });
  await S.db`delete from apache.report`;
  bump('report');
  if (Array.isArray(d.audit) && d.audit.length) {
    await S.db`delete from apache.audit`;
    S.audit = [];
    var rows = d.audit.slice(0, 5000).reverse().filter(isPlain).map(function (r) {
      return [String(r.at || ''), String(r.by || ''), String(r.action || ''), r.userId == null ? '' : String(r.userId), String(r.username || ''), typeof r.details === 'string' ? r.details : JSON.stringify(r.details || '')];
    });
    S.audit = rows;
  }
  auditAdd([[new Date().toISOString(), AUDIT_BY || 'نقل', 'نقل البيانات من جوجل شيت إلى Supabase', '', '', JSON.stringify({ 'حسابات': users.length, 'مجموعات بيانات': Object.keys(kv).length })]]);
  // جلسة دخول لحساب المدير اللي عمل النقل (عشان يكمّل رفع السحبة)
  var all = readUsers(), who = String(d.asUser || '').trim();
  var u = all.filter(function (x) { return x.role === 'admin' && who && same(x.username, who); })[0] || all.filter(function (x) { return x.role === 'admin'; })[0];
  return { success: true, users: all.length, collections: Object.keys(kv).length, token: await newSession(u.id), user: publicUser(u) };
}

var MT_NAME = 'monthlyTargets', ORG_NAME = 'orgUnits';
var MT_TYPES = ['followup', 'zone', 'supervisor', 'office', 'hub', 'areaManager', 'governorate', 'ops', 'perf'];
// v17: ops = مسؤول تشغيل (تارجته على إجمالي ساعات الشركة كلها) | perf = مسؤول أداء (بيتحاسب على متوسط UTR للشركة كلها)
var MT_ALL_TYPES = { ops: 1, perf: 1 };
var MT_LINK_DEFAULT = { zone: 'zone', supervisor: 'supervisor', office: 'office', followup: 'zone', hub: 'hub', areaManager: 'areaManager', governorate: 'governorate' };
var MT_LINK_FIELDS = ['supervisor', 'hub', 'followUp', 'zone', 'areaManager', 'governorate', 'office'];
// الحقل اللي في سجل المناديب لكل نوع جهة (المكتب = عمود «المكتب»، أو مجموعة مشرفين لو اتحددوا)
var MT_TYPE_FIELD = { zone: 'zone', supervisor: 'supervisor', hub: 'hub', followup: 'followUp', areaManager: 'areaManager', governorate: 'governorate', office: 'office' };
var MT_NAME_FIELD = function (ty) { return MT_TYPE_FIELD[ty] || 'person'; };

// مفتاح مطابقة الأسماء: يتجاهل المسافات والنقطتين والهمزات والتاء المربوطة و"ال" في الأول (للمقرات والزونات والمحافظات)
function nkey(s, field) {
  var t = String(s == null ? '' : s).toLowerCase()
    .replace(/[٠-٩]/g, function (d) { return d.charCodeAt(0) - 0x0660; })
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ً-ْـ]/g, '')
    .replace(/مهندسيين/g, 'مهندسين').replace(/[\s:：_\-.,،()]+/g, '');
  if (field === 'hub' || field === 'zone' || field === 'governorate') {
    t = t.replace(/^مقر/, '').replace(/^محافظه/, '').replace(/^ال/, '');
    if (PLACE_ALIAS[t]) t = PLACE_ALIAS[t];
  }
  return t;
}
// أسماء أماكن بالإنجليزي في الشيت (زي Alexandria في عمود الزون) = نفس المكان بالعربي
var PLACE_ALIAS = { alexandria: 'اسكندريه', alex: 'اسكندريه', cairo: 'قاهره', giza: 'جيزه', maadi: 'معادي', nasrcity: 'مدينهنصر',
  heliopolis: 'مصرالجديده', october: 'اكتوبر', '6thofoctober': 'اكتوبر', sheikhzayed: 'شيخزايد', zayed: 'شيخزايد', shubra: 'شبرا',
  helwan: 'حلوان', mohandessin: 'مهندسين', mohandeseen: 'مهندسين', haram: 'هرم', tahrir: 'تحرير', palmhills: 'بالمهيلز', ainshams: 'عينشمس', obour: 'عبور', mokattam: 'مقطم' };
// «هيكل» الاسم: بيتجاهل «ال» وكلمة مكتب/مقر وحروف المد (ا و ي) — عشان «سامح الشبل : مهندسين» = «سامح شبل : المهندسيين» و«بافلي» = «بافيلي»
function skel(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[٠-٩]/g, function (d) { return d.charCodeAt(0) - 0x0660; })
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ً-ْـ]/g, '')
    .replace(/[:：_\-.,،()|\/]+/g, ' ').split(/\s+/).filter(Boolean)
    .map(function (w) { return w.length > 3 ? w.replace(/^ال/, '') : w; })
    .filter(function (w) { return w !== 'مكتب' && w !== 'مقر' && w !== 'و'; })
    .join('').replace(/[اوي]/g, '');
}
function personPart(s) { var t = String(s == null ? '' : s), i = t.search(/[:：]/); return i > 0 ? t.slice(0, i) : t; }
// قاموس أسماء السجل لحقل معيّن: مطابقة بالاسم بالظبط، وبعدين بالهيكل، وبعدين بالشخص (لو التارجت مكتوب فيه اسم الشخص من غير المنطقة)
function nameIndex(values, field) {
  var ex = {}, sk = {}, pe = {};
  var add = function (m, k, v) { if (k) (m[k] || (m[k] = {}))[v] = 1; };
  Object.keys(values).forEach(function (k) {
    var v = values[k];
    ex[k] = k; add(sk, skel(v), k); add(pe, skel(personPart(v)), k);
  });
  return function (name) {
    var k = nkey(name, field);
    if (!k) return [];
    if (ex[k]) return [k];
    var s1 = skel(name);
    if (s1 && sk[s1]) return Object.keys(sk[s1]);
    if (field === 'hub' || field === 'zone' || field === 'governorate') return [];
    if (s1 && !/[:：]/.test(String(name)) && pe[s1]) return Object.keys(pe[s1]);
    return [];
  };
}
// v11: مطابقة «قريبة» للأسماء اللي مكتوبة بشكل مختلف (حرف زيادة/ناقص، كلمة زيادة زي «شبرا» و«شبرا الخيمة»)
function lev(a, b) {
  if (a === b) return 0;
  var m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  var prev = [], cur = [], i, j;
  for (j = 0; j <= n; j++) prev[j] = j;
  for (i = 1; i <= m; i++) {
    cur = [i];
    for (j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function lratio(a, b) { return a && b ? 1 - lev(a, b) / Math.max(a.length, b.length) : 0; }
function placeTxt(v) { var k = nkey(v, 'zone'); return PLACE_ALIAS[k] ? PLACE_ALIAS[k] : (/^[a-z0-9 ]+$/i.test(String(v)) ? k : String(v)); }
function toks(s) { return String(s == null ? '' : s).split(/[\s:：_\-.,،()|\/]+/).map(skel).filter(Boolean); }
// درجة التشابه من 0 لـ 1
function nameSim(a, b, place) {
  if (place) { a = placeTxt(a); b = placeTxt(b); }
  var sa = skel(a), sb = skel(b);
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  var s = lratio(sa, sb), ta = toks(a), tb = toks(b);
  if (ta.length && tb.length) {
    var sh = ta.length <= tb.length ? ta : tb, lo = sh === ta ? tb : ta, hit = 0;
    sh.forEach(function (w) { if (lo.some(function (x) { return x === w || (Math.min(w.length, x.length) >= 3 && lratio(w, x) >= 0.75); })) hit++; });
    var cover = hit / sh.length, all = hit / lo.length;
    s = Math.max(s, sh.length >= 2 && cover === 1 ? Math.max(0.85, all) : (cover + all) / 2 * 0.9);
  }
  return Math.round(s * 100) / 100;
}
var PLACE_F = { hub: 1, zone: 1, governorate: 1 };
function splitList(v) {
  var arr = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[|،,\n]/);
  return arr.map(function (x) { return String(x).trim(); }).filter(Boolean);
}
function mtLinks(t) {
  var by = MT_LINK_FIELDS.indexOf(t.linkBy) >= 0 ? t.linkBy : (MT_LINK_DEFAULT[t.type] || 'supervisor');
  var arr = splitList(t.links);
  if (!arr.length) {   // من غير ربط: المتابعة بالزون بتاعها (ولو مفيش زون باسم الموظف)، والباقي بالاسم
    if (by === 'zone' && String(t.zone || '').trim()) arr = [String(t.zone).trim()];
    else if (by === 'zone' && t.type === 'followup') { by = 'followUp'; arr = [String(t.name)]; }
    else if (t.name) arr = [String(t.name)];
  }
  return { by: by, keys: arr.map(function (x) { return nkey(x, by); }) };
}
function mtAllTargets() {
  var v = colRead(MT_NAME);
  return Array.isArray(v) ? v.filter(function (t) { return t && t.month && t.type && t.name; }) : [];
}
function orgUnits() {
  var v = colRead(ORG_NAME);
  return Array.isArray(v) ? v.filter(function (u) { return u && u.type && String(u.name || '').trim(); }) : [];
}
function mtVer() {
  var p = props();
  return [MT_NAME, ORG_NAME, 'report', 'couriers', 'reportCouriers', 'fleetSettings'].map(function (n) { return p.getProperty('v:' + n) || '0'; }).join('.');
}
// الحساب يشوف صفوف نوعه بس اللي اسمها من ضمن أسماء جهته (ممكن أكتر من اسم مفصولين بـ |)
function sameScope(me, t) {
  if (t.type !== me.scopeType) return false;
  if (me.scopeName === ALL_SCOPE) return true;
  var tf = MT_TYPE_FIELD[t.type], tk = nkey(t.name, tf), ts = skel(t.name);
  return splitScope(me.scopeName).some(function (n) { return nkey(n, tf) === tk || (ts && skel(n) === ts); });
}
function curMonth() { return cairoDate(new Date(), false); }

// شهور فيها سحبة أو تارجت
function mtMonths(targets) {
  var months = {};
  targets.forEach(function (t) { months[String(t.month)] = 1; });
  reportIndex().dates.forEach(function (x) { months[x.date.slice(0, 7)] = 1; });
  return Object.keys(months).sort();
}

async function mtView(me, d) {
  var month = String(d.month || '');
  var all = mtAllTargets();
  var mine = me.role === 'viewer' ? all.filter(function (t) { return sameScope(me, t); }) : all;
  var ml = mtMonths(mine);
  if (!/^\d{4}-\d{2}$/.test(month)) {   // الافتراضي: الشهر الحالي لو فيه سحبة أو تارجت، وإلا آخر شهر قبله
    var cur = curMonth();
    var past = ml.filter(function (x) { return x <= cur; });
    month = past.length ? past[past.length - 1] : (ml.length ? ml[ml.length - 1] : cur);
  }
  await preMonth(month);
  var res = mtCompute(month);
  var out = { month: month, months: ml, basis: res.basis, dates: res.dates, daysInMonth: res.daysInMonth, rows: stripIds(res.rows), total: res.total, typeTot: res.typeTot };
  if (me.role !== 'viewer') {   // v20: عشان الصفحة تقول بوضوح لو الشيت فاضي (مفيش سحبة / مفيش جهات)
    var ri = reportIndex(), cs = colRead('couriers');
    out.stats = { ver: SERVER_VER, reportDays: ri.dates.length, firstDay: ri.dates.length ? ri.dates[0].date : '', lastDay: ri.dates.length ? ri.dates[ri.dates.length - 1].date : '',
      orgUnits: orgUnits().length, couriers: Array.isArray(cs) ? cs.length : 0, targets: all.length };
  }
  if (me.role === 'viewer') {
    out.rows = stripIds(res.rows.filter(function (t) { return sameScope(me, t); })).map(function (r) {   // الاقتراحات فيها أسماء جهات تانية
      if (r.match) { r.match = JSON.parse(JSON.stringify(r.match)); delete r.match.sug; } return r; });
    out.scope = { type: me.scopeType, name: me.scopeName };
    out.under = underRows(me, res.rows, month);
    delete out.total; delete out.typeTot;
  } else out.unmatched = res.unmatched;
  return out;
}

// v14: الهيكلة (محافظة ← مقر بمديره ← زون؛ والمتابعة بزوناتها) — المقر والمحافظة ومدير المقر والمتابعة بتوع أي مندوب بتتحسب من الزون
function buildStruct() {
  var S = { hubs: {}, zones: {}, zoneFu: {}, fuList: {}, fuShift: {}, has: false };
  var units = orgUnits();
  units.forEach(function (u) { if (u.type === 'hub') S.hubs[nkey(u.name, 'hub')] = u; });
  units.forEach(function (u) { if (u.type === 'zone') { S.zones[nkey(u.name, 'zone')] = u; S.has = true; } });
  // v17: الزون ممكن يبقى ليه موظف متابعة نهاري وموظف ليلي — المندوب بيتنسب للنهاري (عشان ما يتحسبش مرتين)، والليلي بيشوف نفس الزونات
  units.forEach(function (u) { if (u.type !== 'followup') return; var nm = String(u.name).trim(), sh = String(u.shift || '').trim() === 'ليلي' ? 'ليلي' : 'نهاري';
    S.fuShift[nkey(nm, 'followUp')] = sh;
    splitList(u.zones).forEach(function (z) { var k = nkey(z, 'zone'), l = S.fuList[k] || (S.fuList[k] = []); if (!l.some(function (x) { return x.shift === sh; })) l.push({ name: nm, shift: sh }); }); });
  Object.keys(S.fuList).forEach(function (k) { var l = S.fuList[k].sort(function (a, b) { return (a.shift === 'ليلي') - (b.shift === 'ليلي'); }); S.zoneFu[k] = l[0].name; });
  return S;
}
function zoneDerive(S, zone) {
  var z = S.zones[nkey(zone, 'zone')]; if (!z) return null;
  var h = S.hubs[nkey(z.hub, 'hub')] || {};
  return { zone: String(z.name).trim(), hub: String(h.name || z.hub || '').trim(), governorate: String(h.governorate || '').trim(),
    areaManager: String(h.manager || '').trim(), followUp: S.zoneFu[nkey(z.name, 'zone')] || '' };
}
function deriveRec(S, c) {
  if (!S.has || !c) return c;
  var zi = zoneDerive(S, c.zone); if (!zi) return c;
  var o = {}; Object.keys(c).forEach(function (k) { o[k] = c[k]; });
  Object.keys(zi).forEach(function (k) { o[k] = zi[k]; });
  return o;
}
// بيانات المناديب (السجل أولاً، وبعدين آخر سحبة) + ساعات ومؤشرات الشهر من السحبة
function mtMonthData(month) {
  var ck = 'mtd3:' + month + ':' + mtVer(), hit = bigGet(ck);
  if (hit) return JSON.parse(hit);
  var res = mtMonthDataRaw(month);
  try { bigPut(ck, JSON.stringify(res), 21600); } catch (e) {}
  return res;
}
var MT_MK = { planned: 2, worked: 3, shifts: 4, breakH: 5, late: 6, noShow: 8, excused: 9, orders: 10, ordersDone: 11, deliv: 12, delivDone: 13, lostH: 14, notif: 16, accepted: 17, cancelled: 18 };
// v22: أرقام الشهر بتتجمع في القاعدة نفسها (مندوب × يوم) قبل الحساب
async function preMonth(month) {
  if (S.monthRaw[month] || bigGet('mtd3:' + month + ':' + mtVer())) return;
  var cols = Object.keys(MT_MK).map(function (k) { var c = REPORT_DB[MT_MK[k]]; return 'sum(' + c + ') filter (where ' + c + ' > 0) as ' + c; }).join(', ');
  S.monthRaw[month] = await S.db.unsafe('select id, date::text as d, ' + cols + ' from apache.report where date >= $1::date and date <= $2::date group by id, date',
    [month + '-01', clampDate(month + '-31')]);
}
function mtMonthDataRaw(month) {
  var basis = 'actual';   // v10: المحقق دايماً من ساعات العمل الفعلية
  var y = Number(month.slice(0, 4)), mo = Number(month.slice(5, 7));
  var dim = new Date(y, mo, 0).getDate();
  var info = {};
  var rc = colRead('reportCouriers') || [], cs = colRead('couriers') || [];
  if (Array.isArray(rc)) rc.forEach(function (c) { if (c && c.id != null) info[String(c.id).trim()] = { supervisor: c.supervisor, hub: c.hub, zone: c.zone, governorate: c.governorate, name: c.name, reg: false }; });
  if (Array.isArray(cs)) cs.forEach(function (c) {
    if (!c || c.id == null) return;
    var id = String(c.id).trim(), o = info[id] || (info[id] = {});
    o.reg = true;
    ['supervisor', 'hub', 'followUp', 'zone', 'areaManager', 'governorate', 'office', 'name', 'vehicle', 'status'].forEach(function (k) { if (c[k] != null && String(c[k]).trim() !== '' && String(c[k]).trim() !== '#N/A') o[k] = c[k]; });
  });
  var ST = buildStruct();
  if (ST.has) Object.keys(info).forEach(function (id) { var zi = zoneDerive(ST, info[id].zone); if (zi) Object.keys(zi).forEach(function (k) { info[id][k] = zi[k]; }); });
  var hrs = {}, dset = {}, met = {};
  // مؤشرات الأداء من السحبة (بنفس معادلات تقرير طلبات): بتتجمع لكل مندوب على الشهر
  var MK = { planned: 2, worked: 3, shifts: 4, breakH: 5, late: 6, noShow: 8, excused: 9, orders: 10, ordersDone: 11, deliv: 12, delivDone: 13, lostH: 14, notif: 16, accepted: 17, cancelled: 18 };
  var RR = S.monthRaw[month];
  if (!RR) fail('خطأ داخلي: بيانات الشهر متحمّلتش');
  RR.forEach(function (r) {
    var dt = r.d, id = String(r.id).trim(); if (!id) return;
    dset[dt] = 1;
    var m = met[id] || (met[id] = {});
    Object.keys(MK).forEach(function (k) { var v = Number(r[REPORT_DB[MK[k]]]); if (v > 0) m[k] = (m[k] || 0) + v; });
    var h = Number(r.worked);
    if (!(h > 0)) return;
    var e = hrs[id] || (hrs[id] = {});
    e[dt] = (e[dt] || 0) + h;
  });
  Object.keys(met).forEach(function (id) { if (!hrs[id]) hrs[id] = {}; });
  return { basis: basis, dim: dim, info: info, hrs: hrs, met: met, dates: Object.keys(dset).sort() };
}

// كل جهات «إدارة طلبات» (المحفوظة + الأسماء اللي في سجل المناديب) كصفوف من غير تارجت
function mtEntityRows(month, targets) {
  var have = {}, out = [], hasOrg = {};
  targets.forEach(function (t) { have[t.type + '|' + nkey(t.name, MT_TYPE_FIELD[t.type])] = 1; });
  orgUnits().forEach(function (u) { hasOrg[u.type] = 1; if (u.type === 'hub' && String(u.manager || '').trim()) hasOrg.areaManager = 1; });
  var push = function (u, derived) {
    var ty = String(u.type), f = MT_TYPE_FIELD[ty], k = ty + '|' + nkey(u.name, f);
    if (MT_TYPES.indexOf(ty) < 0 || have[k]) return;
    if (derived && hasOrg[ty]) return;   // v19: النوع ده متسجّل في إدارة طلبات = الصفوف من إدارة طلبات بس
    have[k] = 1;
    var r = { id: 'e:' + k, month: month, type: ty, name: String(u.name).trim(), hub: u.hub || '', zone: '', noTarget: true, derived: !!derived };
    if (MT_ALL_TYPES[ty]) { r.linkBy = 'all'; r.links = []; }
    else if (ty === 'office' && splitList(u.supervisors).length) { r.linkBy = 'supervisor'; r.links = splitList(u.supervisors); }
    else if (ty === 'followup' && splitList(u.zones).length) { r.linkBy = 'zone'; r.links = splitList(u.zones); r.shift = String(u.shift || '').trim() === 'ليلي' ? 'ليلي' : 'نهاري'; }
    else { r.linkBy = f; r.links = [r.name]; }
    out.push(r);
  };
  orgUnits().forEach(function (u) { push(u, false); if (u.type === 'hub' && String(u.manager || '').trim()) push({ type: 'areaManager', name: u.manager }, false); });
  var ST = buildStruct();
  [colRead('couriers') || []].forEach(function (list) {
    if (Array.isArray(list)) list.forEach(function (c) {
      if (!c || /اقال|إقال/.test(String(c.status || ''))) return;
      c = deriveRec(ST, c);
      Object.keys(MT_TYPE_FIELD).forEach(function (ty) {
        var v = String(c[MT_TYPE_FIELD[ty]] == null ? '' : c[MT_TYPE_FIELD[ty]]).trim();
        if (v && v !== '#N/A') push({ type: ty, name: v, hub: ty === 'supervisor' ? c.hub : '' }, true);
      });
    });
  });
  return out;
}

// لكل نوع جهة: الحقول اللي اسمها ممكن يتطابق عليها في سجل المناديب بالترتيب
// المكتب: الأول فرع المكتب في عمود المشرف (زي «مكتب خالد هلال : عين شمس»)، ولو مش موجود يبقى صاحب المكتب في عمود «المكتب»
var MT_TRY = { zone: ['zone'], supervisor: ['supervisor'], office: ['supervisor', 'office'], hub: ['hub'], areaManager: ['areaManager'], governorate: ['governorate'], followup: ['followUp'] };

function mtCompute(month) {
  var ck = 'mt8:' + month + ':' + mtVer(), hit = bigGet(ck);
  if (hit) return JSON.parse(hit);

  var targets = mtAllTargets().filter(function (t) { return String(t.month) === month; });
  var list = targets.concat(mtEntityRows(month, targets));
  var D = mtMonthData(month), info = D.info, hrs = D.hrs, met = D.met, dl = D.dates;

  // أسماء السجل لكل حقل (للمطابقة الذكية)
  var vals = {}, resolvers = {};
  MT_LINK_FIELDS.forEach(function (f) { vals[f] = {}; });
  Object.keys(info).forEach(function (id) { var c = info[id]; MT_LINK_FIELDS.forEach(function (f) { var v = String(c[f] == null ? '' : c[f]).trim(); if (v && v !== '#N/A') { var k = nkey(v, f); if (k && !vals[f][k]) vals[f][k] = v; } }); });
  var resolve = function (f, name) { if (!resolvers[f]) resolvers[f] = nameIndex(vals[f], f); return resolvers[f](name); };

  // ساعات ومناديب كل اسم في السجل (عشان الاقتراحات)
  var vstat = {};
  Object.keys(hrs).forEach(function (id) {
    var c = info[id] || {}, e = hrs[id], th = 0;
    Object.keys(e).forEach(function (dt) { th += e[dt]; });
    if (!(th > 0)) return;
    MT_LINK_FIELDS.forEach(function (f) { var k = nkey(c[f], f); if (!k || !vals[f][k]) return; var s0 = vstat[f + '|' + k] || (vstat[f + '|' + k] = { h: 0, r: 0, ids: [] }); s0.h += th; s0.r++; s0.ids.push(id); });
  });

  var FU_Z = {}, FU_SH = {};
  orgUnits().forEach(function (u) { if (u.type === 'followup') { var k = nkey(u.name, 'followUp'); FU_Z[k] = splitList(u.zones); FU_SH[k] = String(u.shift || '').trim() === 'ليلي' ? 'ليلي' : 'نهاري'; } });
  // ربط كل تارجت بأسماء السجل: الربط المكتوب بإيد المدير أولاً، وإلا الاسم/الزون بالمطابقة الذكية
  var link = list.map(function (t, i) {
    var explicit = splitList(t.links).length > 0, by, keys = [], miss = [], fields;
    var addTo = function (f, ks) { ks.forEach(function (k) { if (keys.indexOf(f + '|' + k) < 0) keys.push(f + '|' + k); }); };
    if (MT_ALL_TYPES[t.type]) return { by: 'all', all: true, keys: [], miss: [], fields: [], auto: [], sug: [] };
    if (!explicit && t.type === 'followup' && !String(t.zone || '').trim() && FU_Z[nkey(t.name, 'followUp')]) {   // v17: موظف متابعة متسجّل في إدارة طلبات = بزوناته
      by = 'zone'; fields = ['zone'];
      FU_Z[nkey(t.name, 'followUp')].forEach(function (z) { var r = resolve('zone', z); if (r.length) addTo('zone', r); else miss.push(z); });
    } else if (explicit) {
      by = MT_LINK_FIELDS.indexOf(t.linkBy) >= 0 ? t.linkBy : (MT_LINK_DEFAULT[t.type] || 'supervisor'); fields = [by];
      splitList(t.links).forEach(function (v) { var r = resolve(by, v); if (r.length) addTo(by, r); else miss.push(v); });
    } else if (t.type === 'followup' && String(t.zone || '').trim()) {
      by = 'zone'; fields = ['zone'];
      var rz = resolve('zone', t.zone); if (rz.length) addTo('zone', rz); else miss.push(String(t.zone).trim());
    } else {
      var tries = MT_TRY[t.type] || [MT_LINK_DEFAULT[t.type] || 'supervisor']; fields = tries;
      for (var q = 0; q < tries.length && !keys.length; q++) { by = tries[q]; addTo(by, resolve(by, t.name)); }
      if (!keys.length) { by = tries[0]; miss.push(String(t.name)); }
    }
    return { by: by, keys: keys, miss: miss, fields: fields, auto: [], sug: [] };
  });
  // v11: اللي ملقيناهوش بالظبط: لو فيه اسم واحد بس قريب منه ومحدش واخده = يتربط لوحده (ويظهر في «مراجعة الأسماء» للتأكيد)
  var claimed = {}, covered = {}, famK = function (ty) { return ty === 'office' ? 'supervisor' : ty; };
  list.forEach(function (t, i) { if (!t.noTarget) link[i].keys.forEach(function (fk) {
    claimed[famK(t.type) + '#' + fk] = 1; var cv = covered[famK(t.type)] || (covered[famK(t.type)] = {});
    ((vstat[fk] || {}).ids || []).forEach(function (id) { cv[id] = 1; }); }); });
  // الاسم «مأخوذ» لو تارجت تاني واخده، أو أغلب مناديبه محسوبين على تارجت تاني من نفس العيلة (زي صاحب مكتب فروعه ليها تارجت)
  var isTaken = function (fk, ty) { if (claimed[famK(ty) + '#' + fk]) return true; var ids = (vstat[fk] || {}).ids || [], cv = covered[famK(ty)] || {};
    return ids.length > 0 && ids.filter(function (id) { return cv[id]; }).length / ids.length >= 0.5; };
  var PERSON_F = { supervisor: 1, office: 1, followUp: 1, areaManager: 1 };
  // في أسماء الأشخاص لازم اسم الشخص نفسه يبقى قريب (مش بس المنطقة)
  var personOk = function (a, b) {   // كل كلمات الاسم الأقصر موجودة في التاني (بحرف زيادة/ناقص)، أو الاسمين شبه بعض جداً
    var ta = toks(a), tb = toks(b); if (!ta.length || !tb.length) return false;
    var sh = ta.length <= tb.length ? ta : tb, lo = sh === ta ? tb : ta;
    if (sh.every(function (w) { return lo.some(function (x) { return x === w || (Math.min(w.length, x.length) >= 3 && lratio(w, x) >= 0.75); }); })) return true;
    return lratio(skel(a), skel(b)) >= 0.8;
  };
  var simOf = function (a, b, f) { if (PERSON_F[f] && !personOk(personPart(a), personPart(b))) return 0; return nameSim(a, b, PLACE_F[f]); };
  list.forEach(function (t, i) {
    var L = link[i]; if (t.noTarget || !L.miss.length) return;
    L.miss = L.miss.filter(function (v) {
      var cands = [];
      L.fields.forEach(function (f) { Object.keys(vals[f]).forEach(function (k) {
        var sc = simOf(v, vals[f][k], f); if (sc >= 0.45 && vstat[f + '|' + k]) cands.push({ f: f, k: k, s: sc }); }); });
      cands.sort(function (a, b) { return b.s - a.s || (vstat[b.f + '|' + b.k] || { h: 0 }).h - (vstat[a.f + '|' + a.k] || { h: 0 }).h; });
      var b0 = cands[0], b1 = cands[1];
      if (b0 && b0.s >= 0.8 && (!b1 || b1.s < b0.s - 0.1) && !isTaken(b0.f + '|' + b0.k, t.type)) {
        if (!L.keys.length) L.by = b0.f;
        if (b0.f === L.by) {
          L.keys.push(b0.f + '|' + b0.k); claimed[famK(t.type) + '#' + b0.f + '|' + b0.k] = 1;
          L.auto.push({ from: v, to: vals[b0.f][b0.k], by: b0.f, score: b0.s });
          return false;
        }
      }
      cands.slice(0, 4).forEach(function (c) { var st = vstat[c.f + '|' + c.k] || { h: 0, r: 0 };
        L.sug.push({ miss: v, name: vals[c.f][c.k], by: c.f, score: c.s, hours: Math.round(st.h), riders: st.r, taken: isTaken(c.f + '|' + c.k, t.type) }); });
      return true;
    });
  });
  var idx = {}, allT = [];
  link.forEach(function (L, i) { if (L.all) allT.push(i); });
  link.forEach(function (L, i) { L.keys.forEach(function (fk) { var m = idx[fk] || (idx[fk] = []); if (m.indexOf(i) < 0) m.push(i); }); });

  var acc = list.map(function () { return { hours: 0, daily: {}, riders: {}, ridersDaily: {}, m: {} }; });
  var un = { supervisor: {}, hub: {}, followUp: {}, zone: {} };
  // v11: المندوب يبقى «مش داخل في تارجت» بس لو مفيش ولا تارجت من نفس العيلة بيحسبه (مش لكل عمود لوحده)
  var FAM = [{ k: 'supervisor', t: { supervisor: 1, office: 1 }, f: ['supervisor', 'office'] }, { k: 'followup', t: { followup: 1, zone: 1 }, f: ['zone', 'followUp'] }, { k: 'hub', t: { hub: 1 }, f: ['hub'] }];
  FAM.forEach(function (F) { F.has = targets.some(function (t) { return F.t[t.type]; }); });
  var tot = { hours: 0, riders: 0, unreg: 0, m: {} };
  Object.keys(hrs).forEach(function (id) {
    var c = info[id] || {}, e = hrs[id], th = 0, hitT = {}, mm = met[id] || {};
    Object.keys(e).forEach(function (dt) { th += e[dt]; });
    tot.hours += th; if (th > 0) tot.riders++; if (!c.reg) tot.unreg++;
    Object.keys(mm).forEach(function (k) { tot.m[k] = (tot.m[k] || 0) + mm[k]; });
    MT_LINK_FIELDS.forEach(function (f) {
      var k = nkey(c[f], f), l2 = k && idx[f + '|' + k];
      if (l2) l2.forEach(function (ti) { hitT[ti] = 1; });
    });
    allT.forEach(function (ti) { hitT[ti] = 1; });
    if (th > 0) FAM.forEach(function (F) {
      if (!F.has || Object.keys(hitT).some(function (ti) { return !list[ti].noTarget && F.t[list[ti].type]; })) return;
      for (var z = 0; z < F.f.length; z++) {
        var f = F.f[z], v = String(c[f] == null ? '' : c[f]).trim();
        if (!v || v === '#N/A') continue;
        var uf = un[f] ? f : 'supervisor', k = nkey(v, f), u = un[uf][k] || (un[uf][k] = { name: v, by: f, hours: 0, riders: 0 });
        u.hours += th; u.riders++; return;
      }
    });
    Object.keys(hitT).forEach(function (ti) {
      var a = acc[ti];
      Object.keys(mm).forEach(function (k) { a.m[k] = (a.m[k] || 0) + mm[k]; });
      if (!Object.keys(e).length) return;
      a.riders[id] = 1;
      Object.keys(e).forEach(function (dt) {
        a.hours += e[dt];
        a.daily[dt] = (a.daily[dt] || 0) + e[dt];
        a.ridersDaily[dt] = (a.ridersDaily[dt] || 0) + 1;
      });
    });
  });

  // v13: عدد المناديب لكل جهة = المسجلين في إدارة طلبات (مش مقالين) المربوطين بيها — نفس رقم «المناديب (شغال)»
  var LEFT_RE = /اقال|إقال|مفصول|terminat|fired|left/i, regCnt = list.map(function () { return 0; }), regIds = list.map(function () { return []; });
  Object.keys(info).forEach(function (id) {
    var c = info[id]; if (!c.reg || LEFT_RE.test(String(c.status || ''))) return;
    var hit = {};
    MT_LINK_FIELDS.forEach(function (f) { var k = nkey(c[f], f), l = k && idx[f + '|' + k]; if (l) l.forEach(function (ti) { hit[ti] = 1; }); });
    allT.forEach(function (ti) { hit[ti] = 1; });
    Object.keys(hit).forEach(function (ti) { regCnt[ti]++; regIds[ti].push(id); });
  });

  // جهة من غير تارجت مناديبها أغلبهم داخلين في تارجت من نفس النوع (زي صاحب مكتب فروعه ليها تارجت) = مش بنكررها
  // المشرف والمكتب أخوات: فروع المكاتب مكتوبة في عمود المشرف، ومشرفين الشركة مكتوبين في عمود المكتب
  var withT = {}, anyOff = {}, SIB = { supervisor: ['supervisor', 'office'], office: ['office', 'supervisor'] };
  list.forEach(function (t, i) {
    var ids0 = Object.keys(acc[i].riders);
    if (!t.noTarget) (SIB[t.type] || [t.type]).forEach(function (ty) { var s2 = withT[ty] || (withT[ty] = {}); ids0.forEach(function (id) { s2[id] = 1; }); });
    if (t.type === 'office') ids0.forEach(function (id) { anyOff[id] = 1; });
  });
  // تارجتين بيتحسبوا على نفس الناس (اسم متكرر بكتابة مختلفة) = تحذير
  var owner = {};
  list.forEach(function (t, i) { if (t.noTarget) return; var sh0 = t.type === 'followup' ? (t.shift || FU_SH[nkey(t.name, 'followUp')] || 'نهاري') : '';   // v17: نهاري وليلي على نفس الزون = عادي
    link[i].keys.forEach(function (fk) { var o = t.type + sh0 + '#' + fk; if (owner[o] === undefined) owner[o] = i; else if (owner[o] !== i) link[i].dup = list[owner[o]].name; }); });

  var r2 = function (x) { return Math.round(x * 100) / 100; };
  var rmap = function (o) { var o2 = {}; Object.keys(o).forEach(function (k) { o2[k] = r2(o[k]); }); return o2; };
  var rows = [];
  list.forEach(function (t, i) {
    var a = acc[i], o = {}, L = link[i], ids = Object.keys(a.riders);
    if (t.noTarget && t.derived) {   // v19: جهات إدارة طلبات المسجّلة بتظهر دايماً (حتى لو لسه مالهاش ساعات)
      if (t.derived && !(a.hours > 0)) return;
      if (!(a.hours > 0) && !regCnt[i]) return;   // v13: جهة محفوظة مالهاش ولا مندوب ولا ساعات (زي اسم قديم اتغيّر) = مش بتظهر
      var s3 = withT[t.type] || {}, inT = ids.filter(function (id) { return s3[id]; }).length;
      if (ids.length && inT / ids.length >= 0.5) return;
      if (t.type === 'supervisor' && /مكتب/.test(t.name) && ids.length && ids.filter(function (id) { return anyOff[id]; }).length / ids.length >= 0.5) return;   // فرع مكتب = بيظهر في المكاتب
    }
    Object.keys(t).forEach(function (k) { o[k] = t[k]; });
    var days = dl.length, rsum = 0;
    Object.keys(a.ridersDaily).forEach(function (dt) { rsum += a.ridersDaily[dt]; });
    o.ach = { hours: r2(a.hours), days: days, riders: ids.length,
      avgRiders: days ? r2(rsum / days) : 0, avgDaily: days ? r2(a.hours / days) : 0,
      daily: rmap(a.daily), ridersDaily: a.ridersDaily, m: rmap(a.m) };
    o.couriers = regCnt[i]; o.couriersNet = '';
    if (t.type === 'followup') o.shift = t.shift || FU_SH[nkey(t.name, 'followUp')] || 'نهاري';
    if (L.all) o.match = { by: 'all', names: ['كل الشركة'], miss: [] }; else
    o.match = { by: L.by, names: L.keys.map(function (fk) { var p = fk.indexOf('|'); return vals[fk.slice(0, p)][fk.slice(p + 1)] || fk.slice(p + 1); }), miss: L.miss };
    if (L.auto.length) o.match.auto = L.auto;
    if (L.sug.length) o.match.sug = L.sug;
    if (L.dup) o.match.dup = L.dup;
    o._ids = ids; o._reg = regIds[i];
    rows.push(o);
  });
  // اقتراح أقرب تارجت لكل اسم مالوش تارجت
  var famOf = { supervisor: FAM[0], office: FAM[0], zone: FAM[1], followUp: FAM[1], hub: FAM[2] };
  var near = function (name, f) {
    var F = famOf[f], out = [];
    targets.forEach(function (t) {
      if (!F.t[t.type] || t.id == null) return;
      var lbl = f === 'zone' && t.type !== 'zone' ? (t.zone || '') : t.name, sc = lbl ? simOf(name, lbl, f) : 0;
      splitList(t.links).forEach(function (x) { sc = Math.max(sc, simOf(name, x, f)); });
      if (sc >= 0.5) out.push({ id: t.id, name: t.name, score: sc });
    });
    return out.sort(function (a, b) { return b.score - a.score; }).slice(0, 2);
  };
  var unmatched = { none: FAM.filter(function (F) { return !F.has && F.k !== 'hub'; }).map(function (F) { return F.k; }) };
  Object.keys(un).forEach(function (f) {
    unmatched[f] = Object.keys(un[f]).map(function (k) { var u = un[f][k]; return { name: u.name, by: u.by, hours: r2(u.hours), riders: u.riders }; })
      .sort(function (a, b) { return b.hours - a.hours; }).slice(0, 60);
    unmatched[f].forEach(function (u) { var nr = near(u.name, u.by); if (nr.length) u.near = nr; });
  });
  // v17: إجمالي كل نوع من غير تكرار (موظف متابعة نهاري وليلي على نفس الزون = المندوب بيتحسب مرة واحدة)
  var typeTot = {};
  rows.forEach(function (o) { var T = typeTot[o.type] || (typeTot[o.type] = { ids: {}, reg: {} });
    o._ids.forEach(function (id) { T.ids[id] = 1; }); (o._reg || []).forEach(function (id) { T.reg[id] = 1; }); });
  Object.keys(typeTot).forEach(function (ty) { var T = typeTot[ty], h = 0, ids = Object.keys(T.ids);
    ids.forEach(function (id) { var e = hrs[id] || {}; Object.keys(e).forEach(function (dt) { h += e[dt]; }); });
    typeTot[ty] = { hours: r2(h), riders: ids.length, couriers: Object.keys(T.reg).length }; });
  deriveFromZones(rows, D.dim);   // v33: المتابعة والمقرات ومديرين المقرات والمحافظات والتشغيل = مجموع تارجت الزونات
  var res = { basis: D.basis, dates: dl, daysInMonth: D.dim, rows: rows, unmatched: unmatched, typeTot: typeTot,
    total: { hours: r2(tot.hours), riders: tot.riders, unreg: tot.unreg, m: rmap(tot.m) } };
  try { bigPut(ck, JSON.stringify(res), 21600); } catch (e) {}
  return res;
}
// v33 (قرار الإدارة 2/12): التارجت بيتكتب بإيد للزونات والمشرفين والمكاتب بس (ساعات + أوردرات + بونص).
// المتابعة = مجموع زوناتها | المقر = مجموع زوناته | مدير المقر = مجموع زونات مقراته | المحافظة = مجموع زونات مقراتها | التشغيل = كل الزونات
// البونص بس هو اللي بيتكتب بإيد للجهات دي. مسؤول الأداء (UTR) بيفضل يدوي.
var TGT_F = ['t1Daily', 't1Monthly', 't2Daily', 't2Monthly', 'o1Daily', 'o1Monthly', 'o2Daily', 'o2Monthly'];
var ZONE_SUM_TYPES = { followup: 1, hub: 1, areaManager: 1, governorate: 1, ops: 1 };
function deriveFromZones(rows, dim) {
  var num = function (v) { var x = Number(v); return isFinite(x) && x > 0 ? x : 0; };
  var zt = {};
  rows.forEach(function (r) {
    if (r.type !== 'zone' || r.noTarget) return;
    var o = {};
    ['t1', 't2', 'o1', 'o2'].forEach(function (p) { var d = num(r[p + 'Daily']), m = num(r[p + 'Monthly']); o[p + 'Daily'] = d || (m ? m / dim : 0); o[p + 'Monthly'] = m || d * dim; });
    zt[nkey(r.name, 'zone')] = { name: String(r.name).trim(), t: o };
  });
  var units = orgUnits(), hubs = units.filter(function (u) { return u.type === 'hub'; }), zones = units.filter(function (u) { return u.type === 'zone'; });
  var zonesOfHubs = function (hs) { var hk = {}; hs.forEach(function (h) { hk[nkey(h.name, 'hub')] = 1; });
    return zones.filter(function (z) { return hk[nkey(z.hub, 'hub')]; }).map(function (z) { return z.name; }); };
  var fuZ = {}; units.forEach(function (u) { if (u.type === 'followup') fuZ[nkey(u.name, 'followUp')] = splitList(u.zones); });
  rows.forEach(function (r) {
    if (!ZONE_SUM_TYPES[r.type]) return;
    var zl;
    if (r.type === 'followup') zl = fuZ[nkey(r.name, 'followUp')] || (String(r.zone || '').trim() ? [r.zone] : []);
    else if (r.type === 'hub') zl = zonesOfHubs(hubs.filter(function (h) { return nkey(h.name, 'hub') === nkey(r.name, 'hub'); }));
    else if (r.type === 'areaManager') zl = zonesOfHubs(hubs.filter(function (h) { return nkey(h.manager, 'areaManager') === nkey(r.name, 'areaManager'); }));
    else if (r.type === 'governorate') zl = zonesOfHubs(hubs.filter(function (h) { return nkey(h.governorate, 'governorate') === nkey(r.name, 'governorate'); }));
    else zl = zones.map(function (z) { return z.name; });
    var sum = {}, used = [], seen = {}, miss = [];
    TGT_F.forEach(function (f) { sum[f] = 0; });
    zl.forEach(function (z) { var k = nkey(z, 'zone'); if (seen[k]) return; seen[k] = 1; var e = zt[k]; if (!e) { miss.push(String(z).trim()); return; } used.push(e.name); TGT_F.forEach(function (f) { sum[f] += e.t[f]; }); });
    TGT_F.forEach(function (f) { r[f] = sum[f] > 0 ? Math.round(sum[f] * 10) / 10 : ''; });
    r.auto = true; r.autoZones = used; r.autoZonesAll = zl.length; r.autoMissing = miss;
    r.noTarget = !(sum.t1Monthly > 0);
  });
}
// v11: «مراجعة الأسماء»: تأكيد ربط / تعديل اسم التارجت (ولو اسم الجهة اتغيّر، حسابات الجهة دي بتتعدّل معاه)
function mtFix(me, d) {
  var items = (Array.isArray(d.items) ? d.items : []).filter(isPlain).slice(0, 300);
  if (!items.length) fail('مفيش تعديلات');
  var list = colRead(MT_NAME);
  if (!Array.isArray(list)) fail('مفيش تارجت محفوظ');
  var pos = {}, up = {}, ren = [];
  list.forEach(function (t, i) { if (isPlain(t) && t.id != null) pos[String(t.id)] = i; });
  items.forEach(function (it) {
    var id = String(it.id), i = pos[id];
    if (i === undefined) fail('التارجت ده مش موجود — حدّث الصفحة');
    var t = up[id] || (up[id] = JSON.parse(JSON.stringify(list[i])));
    if (it.action === 'link') {
      var by = String(it.by || '');
      if (MT_LINK_FIELDS.indexOf(by) < 0) fail('نوع ربط غير صالح');
      var vs = splitList(it.values).slice(0, 100).map(function (x) { return x.slice(0, 200); });
      if (!vs.length) fail('مفيش أسماء للربط');
      t.linkBy = by; t.links = vs;
    } else if (it.action === 'rename') {
      var v = String(it.value == null ? '' : it.value).trim().slice(0, 200), f = it.field === 'zone' ? 'zone' : 'name';
      if (!v) fail('الاسم الجديد فاضي');
      var old = String(t[f] || ''), ls = splitList(t.links);
      if (ls.length === 1 && (nkey(ls[0]) === nkey(old) || skel(ls[0]) === skel(old))) t.links = [];
      if (f === 'name' && nkey(v) !== nkey(old)) ren.push({ type: t.type, from: old, to: v });
      t[f] = v;
    } else fail('إجراء غير معروف');
  });
  var r = patchCollection(MT_NAME, { base: props().getProperty('v:' + MT_NAME) || '0', upsert: Object.keys(up).map(function (k) { return up[k]; }) });
  if (r.stale) fail('حصل تعارض في الحفظ — حدّث الصفحة وجرب تاني');
  var nu = 0;
  if (ren.length) {
    var users = readUsers();
    users.forEach(function (u) {
      if (u.role !== 'viewer' || !u.scopeName || u.scopeName === ALL_SCOPE) return;
      var ch = false, names = splitScope(u.scopeName).map(function (n) {
        for (var j = 0; j < ren.length; j++) if (ren[j].type === u.scopeType && (nkey(n) === nkey(ren[j].from) || skel(n) === skel(ren[j].from))) { ch = true; return ren[j].to; }
        return n;
      });
      if (ch) { u.scopeName = names.join(' | '); nu++; }
    });
    if (nu) writeUsers(users);
  }
  return { success: true, saved: Object.keys(up).length, users: nu, ver: r.ver };
}
// v13: تغيير اسم جهة = بيتغيّر في كل حتة مرة واحدة (المناديب، جهات إدارة طلبات، التارجت، الربط، حسابات الدخول) ومفيش اسم قديم بيفضل
var ORG_FIELD = { supervisor: 'supervisor', office: 'office', followup: 'followUp', hub: 'hub', areaManager: 'areaManager', governorate: 'governorate', zone: 'zone' };
function orgRename(d) {
  var ty = String(d.type || ''), f = ORG_FIELD[ty];
  if (!f) fail('نوع جهة غير صالح');
  var from = String(d.from == null ? '' : d.from).trim(), to = String(d.to == null ? '' : d.to).trim().slice(0, 200);
  if (!from || !to) fail('الاسم مطلوب');
  var fk = nkey(from, f), same = function (v) { return v != null && String(v).trim() !== '' && nkey(v, f) === fk; };
  if (!fk || fk === nkey(to, f) && String(from) === String(to)) return { success: true, couriers: 0, units: 0, targets: 0, users: 0 };
  var out = { success: true, couriers: 0, units: 0, targets: 0, users: 0 };
  var patch = function (name, fn) {
    var list = colRead(name); if (!Array.isArray(list)) return 0;
    var up = [], rm = [];
    list.forEach(function (o) { if (!isPlain(o) || o.id == null) return; var r = fn(JSON.parse(JSON.stringify(o))); if (r === 'rm') rm.push(String(o.id)); else if (r) up.push(r); });
    if (!up.length && !rm.length) return 0;
    var r2 = patchCollection(name, { base: props().getProperty('v:' + name) || '0', upsert: up, remove: rm });
    if (r2.stale) fail('حصل تعارض في الحفظ — حدّث الصفحة وجرب تاني');
    return up.length + rm.length;
  };
  // المناديب (والسحبة) اللي مكتوب عندهم الاسم القديم
  out.couriers = patch('couriers', function (c) { if (same(c[f])) { c[f] = to; return c; } return null; });
  if (f === 'supervisor' || f === 'hub' || f === 'zone' || f === 'governorate') patch('reportCouriers', function (c) { if (same(c[f])) { c[f] = to; return c; } return null; });
  // جهات إدارة طلبات: السجل اللي بيتعدّل بياخد الاسم الجديد، وأي سجل تاني بالاسم القديم بيتشال (بعد ما بياخد منه البيانات الناقصة)
  var keep = String(d.id || ''), units = colRead(ORG_NAME), olds = Array.isArray(units) ? units.filter(function (u) { return isPlain(u) && u.type === ty && same(u.name) && String(u.id) !== keep; }) : [];
  out.units = patch(ORG_NAME, function (u) {
    var ch = false;
    if (u.type === ty && same(u.name)) { if (keep && String(u.id) !== keep) return 'rm'; u.name = to; ch = true; }
    if (keep && String(u.id) === keep) { olds.forEach(function (o) { Object.keys(o).forEach(function (k) { if (k !== 'id' && k !== 'name' && (u[k] == null || u[k] === '' || (Array.isArray(u[k]) && !u[k].length))) { u[k] = o[k]; ch = true; } }); }); if (u.name !== to && same(u.name)) { u.name = to; ch = true; } }
    if (f === 'supervisor' && Array.isArray(u.supervisors) && u.supervisors.some(same)) { u.supervisors = u.supervisors.map(function (x) { return same(x) ? to : x; }); ch = true; }
    if (f === 'zone' && u.zones && splitList(u.zones).some(same)) { u.zones = splitList(u.zones).map(function (x) { return same(x) ? to : x; }); ch = true; }
    if (f === 'hub' && u.type === 'zone' && same(u.hub)) { u.hub = to; ch = true; }                       // v14: الزونات اللي تحت المقر
    if (f === 'governorate' && u.type === 'hub' && same(u.governorate)) { u.governorate = to; ch = true; }  // v14: المقرات اللي في المحافظة
    return ch ? u : null;
  });
  // التارجت الشهري: اسم الجهة نفسها + أي ربط مكتوب فيه الاسم القديم
  out.targets = patch(MT_NAME, function (t) {
    var ch = false;
    if (t.type === ty && same(t.name)) { t.name = to; ch = true; }
    if (f === 'zone' && t.type === 'followup' && same(t.zone)) { t.zone = to; ch = true; }
    var by = MT_LINK_FIELDS.indexOf(t.linkBy) >= 0 ? t.linkBy : MT_LINK_DEFAULT[t.type];
    if (by === f && splitList(t.links).some(same)) { t.links = splitList(t.links).map(function (x) { return same(x) ? to : x; }); ch = true; }
    return ch ? t : null;
  });
  // حسابات الدخول المربوطة بالجهة دي
  var users = readUsers(), nu = 0;
  users.forEach(function (u) {
    if (u.role !== 'viewer' || u.scopeType !== ty || !u.scopeName || u.scopeName === ALL_SCOPE) return;
    var ch = false, names = splitScope(u.scopeName).map(function (n) { if (same(n)) { ch = true; return to; } return n; });
    if (ch) { u.scopeName = names.join(' | '); nu++; }
  });
  if (nu) writeUsers(users);
  out.users = nu;
  return out;
}
// v14: اللي «تحت» الحساب: المتابعة تشوف زوناتها ومشرفينها ومكاتبها، المقر يشوف زوناته ومشرفينه ومكاتبه، وهكذا
var UNDER = { governorate: ['hub', 'areaManager', 'zone', 'office', 'supervisor'], hub: ['zone', 'office', 'supervisor'], areaManager: ['zone', 'office', 'supervisor'],
  followup: ['zone', 'office', 'supervisor'], zone: ['office', 'supervisor'], ops: ['hub'], perf: ['hub'] };
function scopeAllow(me, rows) {
  var allow = {};
  rows.filter(function (t) { return sameScope(me, t); }).forEach(function (t) { (t._ids || []).concat(t._reg || []).forEach(function (id) { allow[id] = 1; }); });
  return allow;
}
function underRows(me, rows, month) {
  var types = UNDER[me.scopeType]; if (!types) return [];
  var allow = scopeAllow(me, rows), D = null, out = [];
  var r2 = function (x) { return Math.round(x * 100) / 100; };
  rows.forEach(function (t) {
    if (types.indexOf(t.type) < 0) return;
    var ids = t._ids || [], reg = t._reg || [];
    var inI = ids.filter(function (id) { return allow[id]; }), inR = reg.filter(function (id) { return allow[id]; });
    if (!inI.length && !inR.length) return;
    var o = {}; Object.keys(t).forEach(function (k) { if (k !== '_ids' && k !== '_reg' && k !== 'match') o[k] = t[k]; });
    if (inI.length < ids.length || inR.length < reg.length) {   // الجهة ماسكة زونات تانية برّه الحساب: بنحسب الجزء اللي تحته بس
      D = D || mtMonthData(month);
      var a = { hours: 0, daily: {}, ridersDaily: {}, m: {} }, rc = 0, days = (t.ach && t.ach.days) || D.dates.length, rsum = 0;
      inI.forEach(function (id) {
        var e = D.hrs[id] || {}, mm = D.met[id] || {};
        Object.keys(mm).forEach(function (k) { a.m[k] = (a.m[k] || 0) + mm[k]; });
        if (!Object.keys(e).length) return; rc++;
        Object.keys(e).forEach(function (dt) { a.hours += e[dt]; a.daily[dt] = (a.daily[dt] || 0) + e[dt]; a.ridersDaily[dt] = (a.ridersDaily[dt] || 0) + 1; });
      });
      Object.keys(a.ridersDaily).forEach(function (dt) { rsum += a.ridersDaily[dt]; });
      var rm = function (x) { var y = {}; Object.keys(x).forEach(function (k) { y[k] = r2(x[k]); }); return y; };
      o.ach = { hours: r2(a.hours), days: days, riders: rc, avgRiders: days ? r2(rsum / days) : 0, avgDaily: days ? r2(a.hours / days) : 0, daily: rm(a.daily), ridersDaily: a.ridersDaily, m: rm(a.m) };
      o.couriers = inR.length; o.partial = true;
    }
    out.push(o);
  });
  return out;
}
function stripIds(rows) { return rows.map(function (r) { var o = {}; Object.keys(r).forEach(function (k) { if (k !== '_ids' && k !== '_reg') o[k] = r[k]; }); return o; }); }

// أداء كل مندوب في الشهر (الحساب المربوط بجهة بيشوف مناديب جهته بس — نفس المناديب اللي اتحسبوا في المحقق بتاعه بالظبط)
async function mtRiders(me, d) {
  var month = String(d.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) month = curMonth();
  await preMonth(month);
  var D = mtMonthData(month), allow = null;
  if (me.role === 'viewer') {
    allow = scopeAllow(me, mtCompute(month).rows);
  }
  var r2 = function (x) { return Math.round(x * 100) / 100; };
  var F = ['planned', 'worked', 'shifts', 'late', 'noShow', 'excused', 'ordersDone', 'deliv', 'delivDone', 'notif', 'accepted', 'cancelled', 'lostH'];
  var out = [];
  Object.keys(D.hrs).forEach(function (id) {
    if (allow && !allow[id]) return;
    var c = D.info[id] || {}, e = D.hrs[id], m = D.met[id] || {};
    var h = 0; Object.keys(e).forEach(function (dt) { h += e[dt]; });
    out.push([id, String(c.name || ''), c.reg ? 1 : 0, String(c.supervisor || ''), String(c.hub || ''), String(c.followUp || ''), String(c.zone || ''),
      String(c.areaManager || ''), String(c.governorate || ''), Object.keys(e).length, r2(h)].concat(F.map(function (k) { return r2(m[k] || 0); })));
  });
  return { month: month, basis: D.basis, dates: D.dates, cols: ['id', 'name', 'reg', 'supervisor', 'hub', 'followUp', 'zone', 'areaManager', 'governorate', 'days', 'hours'].concat(F), rows: out };
}

// الأسماء الموجودة في «إدارة طلبات» وسجل المناديب (عشان المدير يختار منها وهو بيربط التارجت أو المستخدم)
function mtEntities() {
  var sets = {};
  MT_LINK_FIELDS.forEach(function (f) { sets[f] = {}; });
  var add = function (f, v) { v = String(v == null ? '' : v).trim(); if (v && v !== '#N/A') { var k = nkey(v, f); if (k && !sets[f][k]) sets[f][k] = v; } };
  [colRead('couriers') || [], colRead('reportCouriers') || []].forEach(function (list) {
    if (Array.isArray(list)) list.forEach(function (c) { if (c) MT_LINK_FIELDS.forEach(function (f) { add(f, c[f]); }); });
  });
  var tn = {}, addT = function (ty, nm) { nm = String(nm || '').trim(); if (!nm) return; var s = tn[ty] || (tn[ty] = {}); var k = nkey(nm, MT_TYPE_FIELD[ty]); if (!s[k]) s[k] = nm; };
  orgUnits().forEach(function (u) { addT(u.type, u.name); var f = MT_TYPE_FIELD[u.type]; if (f) add(f, u.name); });
  mtAllTargets().forEach(function (t) { addT(t.type, t.name); });
  Object.keys(MT_TYPE_FIELD).forEach(function (ty) { var f = MT_TYPE_FIELD[ty]; Object.keys(sets[f]).forEach(function (k) { addT(ty, sets[f][k]); }); });
  var out = {};
  Object.keys(sets).forEach(function (f) { out[f] = Object.keys(sets[f]).map(function (k) { return sets[f][k]; }).sort(); });
  out.targets = {};
  MT_TYPES.forEach(function (ty) { out.targets[ty] = Object.keys(tn[ty] || {}).map(function (k) { return tn[ty][k]; }).sort(); });
  out.offices = orgUnits().filter(function (u) { return u.type === 'office'; }).map(function (u) { return { name: u.name, hub: u.hub || '', supervisors: splitList(u.supervisors) }; });
  // v19: أسماء إدارة طلبات المسجّلة لكل نوع — التارجت بيتضاف ليهم بس
  out.org = {};
  orgUnits().forEach(function (u) { var l = out.org[u.type] || (out.org[u.type] = []); l.push(String(u.name).trim());
    if (u.type === 'hub' && String(u.manager || '').trim()) (out.org.areaManager || (out.org.areaManager = [])).push(String(u.manager).trim()); });
  out.followups = orgUnits().filter(function (u) { return u.type === 'followup'; }).map(function (u) { return { name: u.name, zones: splitList(u.zones) }; });
  return out;
}


/* =====================================================================================
   v34: الحجوزات + العهدة والمخزن + المحافظ الإلكترونية
   - المجموعات: stockItems (الأصناف) · stockMoves (حركات المخزن والعهدة والمدفوعات) · walletSnap (آخر ملف محافظ) · walletHist (إجماليات كل ملف)
   - المحرر والمدير بيشوفوا كل حاجة ويكتبوا؛ المشاهد (مشرف/مكتب/مقر/...) بيشوف مناديب جهته بس (قراية بس)
   ===================================================================================== */
// v37: الحقول اللي الصفحات محتاجاها بس، وبتتبعت جدول (أعمدة + صفوف) مش كائنات — الرد بقى أصغر بكتير وأسرع على الموبايل
var OPS_C_FIELDS = ['id', 'name', 'supervisor', 'office', 'hub', 'zone', 'areaManager', 'status', 'vehicle', 'lastWorkDate', 'contractDate'];
function opsScopeFn(me) {
  if (me.role !== 'viewer' || MT_ALL_TYPES[me.scopeType]) return null;
  var f = MT_TYPE_FIELD[me.scopeType];
  if (!f) return function () { return false; };
  if (me.scopeName === ALL_SCOPE) return function (c) { return String(c[f] || '').trim() !== ''; };
  var names = splitScope(me.scopeName), keys = {}, sks = {};
  names.forEach(function (n) { keys[nkey(n, f)] = 1; var k = skel(n); if (k) sks[k] = 1; });
  return function (c) { var v = String(c[f] || '').trim(); if (!v) return false; if (keys[nkey(v, f)]) return true; var k = skel(v); return !!(k && sks[k]); };
}
// مفتاح الوحدة (مشرف أو مكتب) زي ما بيتخزن في الحركات: «s:اسم» أو «o:اسم»
function opsUnitKey(t, n) { return (t === 'office' ? 'o:' : 's:') + nkey(n, t === 'office' ? 'office' : 'supervisor'); }
function opsCourierUnit(c) { return String(c.supervisor || '').trim() ? opsUnitKey('supervisor', c.supervisor) : String(c.office || '').trim() ? opsUnitKey('office', c.office) : ''; }
// رصيد المخزن لكل صنف من كل الحركات (المشاهد بيشوف إجماليات المخزن من غير تفاصيل الجهات التانية)
// v36: المخزن بيتحسب بالحالة (جديد / مستعمل / تالف) — المفتاح «صنف|مقاس» للجديد و«صنف|مقاس|u» للمستعمل و«|d» للتالف
var OPS_COND = { u: 1, d: 1 };
function opsWK(m) { return m.item + (OPS_COND[m.cond] ? '|' + m.cond : ''); }
function opsWarehouse(moves) {
  var w = {};
  var g = function (k) { return w[k] || (w[k] = { in: 0, out: 0, back: 0, co: 0, sup: 0, cour: 0 }); };
  moves.forEach(function (m) {
    if (!m || !m.item) return;
    // حركة المخزن (وارد/صرف/مرتجع) بالحالة، واللي مع المشرفين والمناديب بالصنف بس (القطعة اللي معاهم مالهاش حالة لحد ما ترجع)
    var q = Number(m.qty) || 0, x = g(opsWK(m)), y = g(m.item);
    if (m.type === 'in') x.in += q;
    else if (m.type === 'issueSup') { x.out += q; y.sup += q; }
    else if (m.type === 'issueCourier') { if (m.src === 'wh') x.out += q; else y.sup -= q; y.cour += q; }
    else if (m.type === 'retStore') { x.back += q; if (m.from === 'sup') y.sup -= q; else y.cour -= q; }
    else if (m.type === 'retSup') { y.cour -= q; y.sup += q; }
    else if (m.type === 'retCompany') x.co += q;
  });
  return w;
}
async function opsData(me, d) {
  var parts = {}; (Array.isArray(d.parts) ? d.parts : String(d.parts || '').split(',')).forEach(function (p) { parts[String(p).trim()] = 1; });
  var fn = opsScopeFn(me), all = colRead('couriers') || [];
  if (!Array.isArray(all)) all = [];
  var mine = fn ? all.filter(function (c) { return c && fn(c); }) : all.filter(function (c) { return c && c.id != null; });
  var ids = {}, units = {};
  mine.forEach(function (c) { ids[String(c.id).trim()] = 1; var u = opsCourierUnit(c); if (u) units[u] = 1; });
  if (fn && (me.scopeType === 'supervisor' || me.scopeType === 'office') && me.scopeName !== ALL_SCOPE) splitScope(me.scopeName).forEach(function (n) { units[opsUnitKey(me.scopeType, n)] = 1; });
  var sec = String(d.sec || '');
  if (me.role !== 'admin') {   // v41.1: العهدة والمخزن = نظام المخازن، وباقي الأجزاء = التشغيل
    var mySys = userSystems(me);
    if (parts.custody && mySys.indexOf('wh') < 0) fail('حسابك مش مفتوحله نظام «إدارة المخازن» — اطلب من مدير النظام');
    if (!parts.custody && mySys.indexOf('ops') < 0) fail('حسابك مش مفتوحله نظام «إدارة تشغيل طلبات» — اطلب من مدير النظام');
  }
  var out = { viewer: !!fn, editor: me.role === 'custom' ? permCan(me, sec, 'e') : me.role !== 'viewer', scope: fn ? { type: me.scopeType, name: me.scopeName } : null, ver: SERVER_VER };
  if (me.role === 'custom') {   // v37: كل جزء بيتبعت بس لو القسم بتاعه مسموح
    if (parts.custody && !permCan(me, 'custody', 'v')) fail('مش مسموحلك بالعهدة والمخزن');
    if (parts.wallets && !permCan(me, 'wallets', 'v')) fail('مش مسموحلك بالمحافظ');
    if (parts.rows && !permCan(me, 'bookings', 'v')) fail('مش مسموحلك بالحجوزات');
    out.perms = permsOf(me);
  }

  var org = orgUnits();
  out.hubs = org.filter(function (u) { return u.type === 'hub'; }).map(function (u) { return { name: u.name, manager: u.manager || '', governorate: u.governorate || '' }; });
  out.units = org.filter(function (u) { return (u.type === 'supervisor' || u.type === 'office') && (!fn || units[opsUnitKey(u.type, u.name)]); })
    .map(function (u) { return { type: u.type, name: u.name, hub: u.hub || '', manager: u.manager || '', zones: splitList(u.zones) }; });
  out.dates = ((MEM.ridx && MEM.ridx.val.dates) || []).map(function (x) { return x.date; });
  if (parts.last) {   // آخر يوم شغل لكل مندوب من السحبة (ساعات فعلية أو أوردرات)
    var lr = await S.db`select id, max(date)::text as d from apache.report where worked > 0 or orders_done > 0 group by id`;
    out.last = {}; lr.forEach(function (r) { if (!fn || ids[String(r.id)]) out.last[String(r.id)] = r.d; });
  }
  if (parts.custody) {
    var moves = colRead('stockMoves'); if (!Array.isArray(moves)) moves = [];
    out.items = colRead('stockItems') || null;
    out.wh = fn ? {} : opsWarehouse(moves);   // v43: المشرف بيشوف حركاته هو بس (من غير رصيد المخزن كله)
    out.moves = fn ? moves.filter(function (m) { return m && ((m.cid && ids[String(m.cid)]) || (m.unit && units[m.unit])); }) : moves;
  }
  if (parts.wallets) {
    // v44: كل سحبة محافظ محفوظة بيومها — wday بيختار يوم معيّن (من غير wday = آخر سحبة)
    var snap = await readCollectionAsync('walletSnap');
    var wd = String(d.wday || ''), cur = snap;
    if (realDate(wd) && !(snap && snap.date === wd)) {
      var wr = await S.db`select date::text as date, at, by, file, (case when jsonb_typeof(rows) = 'string' then rows #>> '{}' else rows::text end) as rows from apache.wallet_day where date = ${wd}`;
      snap = wr.length ? { date: wr[0].date, at: wr[0].at, by: wr[0].by, file: wr[0].file, cols: ['id', 'bal', 'cod', 'pap', 'act'], rows: JSON.parse(wr[0].rows) } : null;
    }
    out.walletDays = (await S.db`select date::text as date, by, at, (case jsonb_typeof(rows) when 'array' then jsonb_array_length(rows) when 'string' then jsonb_array_length((rows #>> '{}')::jsonb) else 0 end) as n from apache.wallet_day order by date desc limit 400`)
      .map(function (r) { return { date: r.date, by: r.by, at: r.at, n: Number(r.n) || 0 }; });
    // آخر ملف قديم (قبل v44) لسه متسجلش بيومه
    if (cur && cur.date && !out.walletDays.some(function (x) { return x.date === cur.date; }))
      out.walletDays = out.walletDays.concat([{ date: cur.date, by: cur.by || '', at: cur.at || '', n: (cur.rows || []).length }]).sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    if (snap && Array.isArray(snap.rows) && fn) snap.rows = snap.rows.filter(function (r) { return ids[String(r[0])]; });
    out.wallet = snap || null;
    var hist = colRead('walletHist'); if (!Array.isArray(hist)) hist = [];
    out.walletHist = fn ? [] : hist;
  }
  if (parts.rows) {
    var rr = await reportRows({ from: d.from, to: d.to || d.from });
    if (fn) rr.rows = rr.rows.filter(function (r) { return ids[String(r[1])]; });
    out.rows = rr.rows; out.cols = rr.cols;
  }
  // v37: المناديب المقالين (أغلب السجل) بيتبعتوا بس لو ليهم عهدة / محفظة / صفوف في الفترة — الرد أصغر 4 مرات تقريباً
  var need = {};
  (out.moves || []).forEach(function (m) { if (m && m.cid) need[String(m.cid)] = 1; });
  ((out.wallet && out.wallet.rows) || []).forEach(function (r) { need[String(r[0])] = 1; });
  (out.rows || []).forEach(function (r) { need[String(r[1])] = 1; });
  var gone = /اقال|إقال|مفصول|terminat|fired|left/i, dict = [], di = {};
  var D = function (v) { v = v == null ? '' : String(v); if (v === '') return ''; if (!(v in di)) { di[v] = dict.length; dict.push(v); } return di[v]; };
  var DICT_F = { supervisor: 1, office: 1, hub: 1, zone: 1, areaManager: 1, status: 1, vehicle: 1 };
  out.ccols = OPS_C_FIELDS; out.cdict = dict;
  out.crows = mine.filter(function (c) { return !gone.test(String(c.status || '')) || need[String(c.id).trim()]; })
    .map(function (c) { return OPS_C_FIELDS.map(function (k) { return k === 'id' ? String(c.id).trim() : DICT_F[k] ? D(c[k]) : (c[k] == null ? '' : String(c[k])); }); });
  out.cdictF = Object.keys(DICT_F);
  return out;
}

/* ---------- v48: «محتاجين متابعة» من السحبة — لمسؤولة الأداء (وكل اللي بيشوف السحبة) ----------
   نفس قوايم صفحة السحبة: أول أسبوع شغل / أقل من 10 أوردر في اليوم / أقل من 6 ساعات في اليوم
   مسؤول الأداء والتشغيل = الشركة كلها ، تيم المتابعة = مناديب زوناته بس */
var FOLLOW_ORD = 10, FOLLOW_HRS = 6;
function followAllowed(me) {
  if (me.role === 'admin' || me.role === 'user') return true;
  if (me.role === 'custom') return permCan(me, 'shifts', 'v') || permCan(me, 'performance', 'v');
  if (me.role === 'viewer') return ['perf', 'ops', 'followup'].indexOf(me.scopeType) >= 0;
  return false;
}
async function opsFollow(me, d) {
  if (!followAllowed(me)) fail('القوائم دي لمسؤولة الأداء والإدارة بس');
  if (me.role !== 'admin' && userSystems(me).indexOf('ops') < 0) fail('حسابك مش مفتوحله نظام «إدارة تشغيل طلبات» — اطلب من مدير النظام');
  var dates = ((MEM.ridx && MEM.ridx.val.dates) || []).map(function (x) { return x.date; }).sort();
  var out = { dates: dates, ordMin: FOLLOW_ORD, hrsMin: FOLLOW_HRS, nw: [], ord: [], hrs: [] };
  if (!dates.length) return out;
  var first = dates[0], last = dates[dates.length - 1];
  var to = realDate(String(d.to || '')) ? String(d.to) : last, from = realDate(String(d.from || '')) ? String(d.from) : to;
  if (from > to) { var t0 = from; from = to; to = t0; }
  out.from = from; out.to = to;
  var fn = opsScopeFn(me);
  var all = colRead('couriers') || []; if (!Array.isArray(all)) all = [];
  var CS = {}; all.forEach(function (c) { if (c && c.id != null) CS[String(c.id).trim()] = c; });
  var rcl = colRead('reportCouriers') || []; if (!Array.isArray(rcl)) rcl = [];
  var RC = {}; rcl.forEach(function (c) { if (c && c.id != null) RC[String(c.id).trim()] = c; });
  var agg = await S.db`select id, sum(greatest(coalesce(worked, 0), 0))::float8 as w, sum(greatest(coalesce(orders_done, 0), 0))::float8 as o,
    count(distinct date) filter (where worked > 0)::int as d from apache.report where date >= ${from}::date and date <= ${to}::date group by id`;
  var dAdd = function (s, n) { var x = new Date(s + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  var dBetween = function (a, b) { return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 86400000); };
  var startOf = function (id) {
    var r = RC[id] || {}, c = CS[id] || {}, w = parseFloat(r.weeks);
    if (isFinite(w) && w >= 0 && realDate(String(r.lastDate || ''))) return dAdd(r.lastDate, -Math.round(w * 7));
    var cd = String(c.contractDate || '').slice(0, 10); if (realDate(cd)) return cd;
    if (r.firstDate && r.firstDate > first) return String(r.firstDate);
    return '';
  };
  var r1 = function (v) { return Math.round(v * 10) / 10; };
  agg.forEach(function (a) {
    var id = String(a.id).trim(), w = Number(a.w) || 0, o = Number(a.o) || 0, n = Number(a.d) || 0;
    if (!(w > 0 && n > 0)) return;
    var c = CS[id], r = RC[id] || {};
    if (fn && !(c && fn(c))) return;
    var st = startOf(id), age = st ? dBetween(st, to) : -1;
    var x = { id: id, name: String((c && c.name) || r.name || ''), phone: String((c && c.phone) || r.phone || ''), hub: String((c && c.hub) || r.hub || ''),
      sup: String((c && (c.supervisor || c.office)) || r.supervisor || ''), zone: String((c && c.zone) || r.zone || ''), reg: !!c,
      start: st, days: n, worked: r1(w), orders: Math.round(o), hpd: r1(w / n), opd: r1(o / n) };
    if (st && age >= 0 && age < 7) out.nw.push(Object.assign({ age: age }, x));
    if (o / n < FOLLOW_ORD) out.ord.push(x);
    if (w / n < FOLLOW_HRS) out.hrs.push(x);
  });
  out.nw.sort(function (a, b) { return a.age - b.age; });
  out.ord.sort(function (a, b) { return a.opd - b.opd; });
  out.hrs.sort(function (a, b) { return a.hpd - b.hpd; });
  return out;
}

/* ---------- v35: تسجيل حركات العهدة على السيرفر (ذرّي) ----------
   كل الكتابة بتتعمل جوه transaction مقفولة، فلو اتنين سجّلوا في نفس اللحظة محدش بيمسح حركة التاني.
   والسيرفر نفسه بيتأكد إن مفيش مكان (المخزن / مشرف / مندوب) رصيده يبقى بالسالب بسبب الحركة. */
var OPS_TYPES = { in: 1, issueSup: 1, issueCourier: 1, retStore: 1, retSup: 1, retCompany: 1, pay: 1, refund: 1, openRecv: 1, openRet: 1 };
var OPS_ITEM_RE = /^[A-Za-z0-9_-]{1,40}\|[A-Za-z0-9_-]{0,10}$/;
function opsR2(v) { return Math.round(Number(v) * 100) / 100; }
function opsTodayCairo() { return new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 10); }
// أرصدة القطع في كل مكان: w|صنف (المخزن) · s|وحدة|صنف (مشرف) · c|مندوب|صنف (مندوب)
function opsBalances(moves) {
  var b = {}; var a = function (k, q) { b[k] = (b[k] || 0) + q; };
  moves.forEach(function (m) {
    if (!m || !m.item) return;
    var q = Number(m.qty) || 0, it = m.item, wk = 'w|' + opsWK(m);
    if (m.type === 'in') a(wk, q);
    else if (m.type === 'issueSup') { a(wk, -q); a('s|' + m.unit + '|' + it, q); }
    else if (m.type === 'issueCourier') { if (m.src === 'wh') a(wk, -q); else if (m.unit) a('s|' + m.unit + '|' + it, -q); a('c|' + m.cid + '|' + it, q); }
    else if (m.type === 'retStore') { a(wk, q); if (m.from === 'sup') a('s|' + m.unit + '|' + it, -q); else a('c|' + m.cid + '|' + it, -q); }
    else if (m.type === 'retSup') { a('c|' + m.cid + '|' + it, -q); if (m.unit) a('s|' + m.unit + '|' + it, q); }
    else if (m.type === 'retCompany') a(wk, -q);
  });
  return b;
}
// v37: أسعار طلبات الثابتة (على المندوب) — بتتعدل من «الأصناف والأسعار»، ولو الصنف ملوش سعر بيتاخد ده
var OPS_DEF_PRICE = { bagBike: 700, bagBicycle: 600, tshirt: 100, jacket: 590, helmet: 2500 };
function opsPriceMap() {
  var out = {}; Object.keys(OPS_DEF_PRICE).forEach(function (k) { out[k] = OPS_DEF_PRICE[k]; });
  var its = colRead('stockItems'); (Array.isArray(its) ? its : []).forEach(function (i) { if (i && i.id && Number(i.price) > 0) out[i.id] = opsR2(i.price); });
  return out;
}
function opsCleanMove(m, cmap, me, at, prices) {
  if (!m || typeof m !== 'object' || !OPS_TYPES[m.type]) fail('نوع حركة غير معروف');
  var o = { id: String(m.id || '').slice(0, 40), type: m.type, d: String(m.d || ''), at: at, by: me.fullName || me.username, g: String(m.g || '').slice(0, 40) };
  if (!realDate(o.d)) fail('تاريخ الحركة غلط');
  if (o.d > opsTodayCairo()) fail('مينفعش تسجل حركة بتاريخ لسه مجاش (' + o.d + ')');
  if (m.note) o.note = String(m.note).slice(0, 300);
  if (m.op) o.op = 1;
  var money = m.type === 'pay' || m.type === 'refund' || m.type === 'openRecv' || m.type === 'openRet';
  if (money) {
    var a = opsR2(m.amount);
    if (!isFinite(a) || a <= 0 || a > 10000000) fail('المبلغ لازم يبقى رقم أكبر من صفر');
    o.amount = a;
  } else {
    var item = String(m.item || '');
    if (!OPS_ITEM_RE.test(item)) fail('الصنف غلط');
    var q = Number(m.qty);
    if (!isFinite(q) || q < 1 || q > 100000 || Math.floor(q) !== q) fail('الكمية لازم تبقى رقم صحيح أكبر من صفر');
    o.item = item; o.qty = q;
    if (OPS_COND[m.cond]) o.cond = m.cond;   // من غير حالة = جديد
    if (m.price != null && m.price !== '') { var p = opsR2(m.price); if (!isFinite(p) || p < 0 || p > 1000000) fail('السعر غلط'); o.price = p; }
  }
  var needC = m.type === 'issueCourier' || m.type === 'retSup' || m.type === 'pay' || m.type === 'refund' || m.type === 'openRecv' || m.type === 'openRet' || (m.type === 'retStore' && m.from !== 'sup');
  if (needC) {
    var cid = String(m.cid == null ? '' : m.cid).trim();
    if (!/^[\w.-]{1,40}$/.test(cid)) fail('كود المندوب غلط');
    if (!m.op && !cmap[cid]) fail('المندوب ' + cid + ' مش متسجل في إدارة طلبات');
    o.cid = cid;
  }
  if (m.type === 'issueCourier') {   // السعر تلقائي من قايمة الأسعار يوم الحركة
    o.src = m.src === 'wh' ? 'wh' : 'sup';
    if (!(o.price > 0)) o.price = (prices && prices[o.item.split('|')[0]]) || 0;
    if (!(o.price > 0)) fail('الصنف ده ملوش سعر — حط سعره مرة واحدة في «الأصناف والأسعار»');
  }
  if (m.type === 'retStore') o.from = m.from === 'sup' ? 'sup' : 'c';
  if (m.co) o.co = String(m.co).slice(0, 80);
  // الوحدة (المشرف/المكتب): للمندوب بتتحسب من إدارة طلبات على السيرفر، مش من الصفحة
  if (o.cid && cmap[o.cid]) { o.unit = opsCourierUnit(cmap[o.cid]); var c = cmap[o.cid]; o.unitName = String(c.supervisor || '').trim() ? String(c.supervisor).trim() : String(c.office || '').trim() ? 'مكتب : ' + String(c.office).trim() : ''; }
  else if (m.unit) { o.unit = String(m.unit).slice(0, 120); o.unitName = String(m.unitName || '').slice(0, 120); }
  if ((m.type === 'issueSup' || (m.type === 'retStore' && o.from === 'sup')) && !/^[so]:./.test(o.unit || '')) fail('اختار المشرف أو المكتب');
  if (o.type === 'issueCourier' && o.src === 'sup' && !o.unit) fail('المندوب ده مش تحت مشرف أو مكتب — سلّمه من المخزن مباشرة');
  if (o.type === 'retSup' && !o.unit) fail('المندوب ده مش تحت مشرف');
  if (!o.unit) delete o.unit; if (!o.unitName) delete o.unitName; if (!o.g) delete o.g;
  return o;
}
async function opsMoves(me, d) {
  if (me.role === 'custom' && permsOf(me).whEd && ((Array.isArray(d.del) && d.del.length) || d.replaceOp)) fail('محرر المخزون يضيف حركات بس — المسح والتعديل لمدير المخزون');
  var cur = colRead('stockMoves'); if (!Array.isArray(cur)) cur = [];
  var all = colRead('couriers') || [], cmap = {};
  (Array.isArray(all) ? all : []).forEach(function (c) { if (c && c.id != null) cmap[String(c.id).trim()] = c; });
  var at = new Date().toISOString(), ids = {};
  cur.forEach(function (m) { if (m && m.id) ids[m.id] = 1; });
  var del = {}; (Array.isArray(d.del) ? d.del : []).forEach(function (x) { del[String(x)] = 1; });
  var add = (Array.isArray(d.add) ? d.add : []);
  if (add.length > 5000) fail('حركات كتير قوي في مرة واحدة');
  var prices = opsPriceMap();
  var clean = add.map(function (m) {
    var o = opsCleanMove(m, cmap, me, at, prices);
    if (!o.id || ids[o.id]) o.id = 'm' + randomUUID().replace(/-/g, '').slice(0, 14);
    ids[o.id] = 1; return o;
  });
  var keep = cur.filter(function (m) { return m && !del[m.id] && !(d.replaceOp && m.op); });
  if (Object.keys(del).length && keep.length + Object.keys(del).length !== cur.length && !d.replaceOp) fail('الحركة اللي عايز تمسحها مش موجودة (يمكن حد مسحها) — اعمل تحديث');
  var next = keep.concat(clean);
  // مفيش مكان رصيده ينزل تحت الصفر بسبب التعديل ده
  var b0 = opsBalances(cur), b1 = opsBalances(next), bad = [];
  Object.keys(b1).forEach(function (k) { if (b1[k] < -1e-9 && b1[k] < (b0[k] || 0) - 1e-9) bad.push(k); });
  if (bad.length) {
    var its = colRead('stockItems'), nm = { bagBicycle: 'بوتش عجل', bagBike: 'بوتش مكن', tshirt: 'تيشيرت', jacket: 'جاكيت', helmet: 'خوذة' }, un = {};
    (Array.isArray(its) ? its : []).forEach(function (i) { if (i && i.id) nm[i.id] = i.name; });
    cur.concat(clean).forEach(function (m) { if (m && m.unit && m.unitName) un[m.unit] = m.unitName; });
    var il = function (c, z) { return (nm[c] || c) + (z ? ' ' + z : ''); };
    var cl = { u: ' (مستعمل)', d: ' (تالف)' };
    var lbl = function (k) { var p = k.split('|'); return p[0] === 'w' ? 'المخزن: ' + il(p[1], p[2]) + (cl[p[3]] || '') : p[0] === 's' ? 'مع ' + (un[p[1]] || p[1].slice(2)) + ': ' + il(p[2], p[3]) : 'مع المندوب ' + p[1] + ': ' + il(p[2], p[3]); };
    fail('مينفعش: الرصيد هيبقى بالسالب — ' + bad.slice(0, 5).map(function (k) { return lbl(k) + ' (المتاح ' + (b0[k] || 0) + ')'; }).join('، '));
  }
  writeCollection('stockMoves', next.length ? next : null);
  return { success: true, added: clean.length, removed: cur.length - keep.length, ver: bump('stockMoves') };
}
function opsItems(d) {
  var list = Array.isArray(d.items) ? d.items : null; if (!list || !list.length) fail('مفيش أصناف');
  var seen = {}, out = list.map(function (it) {
    var id = String(it.id || ''); if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || seen[id]) fail('كود صنف غلط أو مكرر'); seen[id] = 1;
    var name = String(it.name || '').trim().slice(0, 60); if (!name) fail('في صنف من غير اسم');
    var sizes = (Array.isArray(it.sizes) ? it.sizes : []).map(function (s) { return String(s).trim().toUpperCase(); }).filter(Boolean);
    sizes.forEach(function (s) { if (!/^[A-Za-z0-9_-]{1,10}$/.test(s)) fail('المقاس «' + s + '» غلط — استخدم حروف إنجليزي وأرقام بس (زي XL أو 2XL)'); });
    if (sizes.length !== Object.keys(sizes.reduce(function (a, s) { a[s] = 1; return a; }, {})).length) fail('مقاس مكرر في «' + name + '»');
    var price = opsR2(it.price || 0); if (!isFinite(price) || price < 0) fail('سعر «' + name + '» غلط');
    return { id: id, name: name, sizes: sizes, price: price };
  });
  var moves = colRead('stockMoves'); if (!Array.isArray(moves)) moves = [];
  var used = {}; moves.forEach(function (m) { if (m && m.item) used[String(m.item).split('|')[0]] = 1; });
  var gone = Object.keys(used).filter(function (k) { return !seen[k]; });
  if (gone.length) fail('مينفعش تمسح صنف ليه حركات (' + gone.join('، ') + ')');
  writeCollection('stockItems', out);
  return { success: true, ver: bump('stockItems') };
}
// ملف المحافظ: آخر ملف + إجماليات كل ملف — في خطوة واحدة
async function opsWallet(me, d) {
  var date = String(d.date || ''), rows = d.rows;
  if (!realDate(date)) fail('تاريخ ملف المحافظ غلط');
  if (date > opsTodayCairo()) fail('تاريخ ملف المحافظ لسه مجاش (' + date + ')');
  if (!Array.isArray(rows) || !rows.length || rows.length > 20000) fail('صفوف الملف غلط');
  var seen = {}, clean = [];
  rows.forEach(function (r) {
    if (!Array.isArray(r)) fail('صف غلط في الملف');
    var id = String(r[0] == null ? '' : r[0]).trim(); if (!/^\d{1,20}$/.test(id)) fail('كود غلط في الملف: ' + id);
    if (seen[id]) fail('المندوب ' + id + ' مكرر في الملف'); seen[id] = 1;
    var v = [1, 2, 3, 4].map(function (i) { var x = opsR2(r[i] || 0); if (!isFinite(x) || Math.abs(x) > 10000000) fail('رقم غلط في صف ' + id); return x; });
    clean.push([id].concat(v));
  });
  var snap = await readCollectionAsync('walletSnap');
  var owe = 0, cred = 0; clean.forEach(function (r) { if (r[1] > 0) owe += r[1]; else cred += r[1]; });
  var hist = colRead('walletHist'); if (!Array.isArray(hist)) hist = [];
  hist = hist.filter(function (h) { return h && h.date !== date; }).concat([{ id: date, date: date, n: clean.length, owe: opsR2(owe), cred: opsR2(cred) }])
    .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); }).slice(-90);
  writeCollection('walletHist', hist); bump('walletHist');
  // الملف الأقدم من الموجود بيتسجل في المقارنة بس، ومش بيحل مكان الأحدث
  await S.db`update apache.wallet_day set rows = (rows #>> '{}')::jsonb where jsonb_typeof(rows) = 'string'`;   // v44.1: إصلاح أيام اتحفظت غلط
  await walletSeed(snap);
  var file = String(d.file || '').slice(0, 120), who = me.fullName || me.username;
  await S.db`insert into apache.wallet_day (date, at, by, file, rows) values (${date}, now(), ${who}, ${file}, ${JSON.stringify(clean)}::text::jsonb)
    on conflict (date) do update set at = now(), by = excluded.by, file = excluded.file, rows = excluded.rows`;
  var older = snap && snap.date && date < snap.date && !d.force;
  if (!older) { writeCollection('walletSnap', { date: date, at: new Date().toISOString(), by: me.fullName || me.username, file: String(d.file || '').slice(0, 120), cols: ['id', 'bal', 'cod', 'pap', 'act'], rows: clean }); bump('walletSnap'); }
  return { success: true, n: clean.length, owe: opsR2(owe), cred: opsR2(cred), older: !!older };
}
// v44: أول مرة — آخر ملف محافظ قديم يتسجل كسحبة بيومه عشان يظهر في قائمة الأيام
async function walletSeed(snap) {
  if (!snap || !realDate(String(snap.date || '')) || !Array.isArray(snap.rows)) return;
  var r = await S.db`select 1 from apache.wallet_day where date = ${snap.date}`;
  if (r.length) return;
  await S.db`insert into apache.wallet_day (date, at, by, file, rows) values (${snap.date}, ${snap.at || new Date().toISOString()}, ${String(snap.by || '')}, ${String(snap.file || '')}, ${JSON.stringify(snap.rows)}::text::jsonb) on conflict (date) do nothing`;
}
// v44: مسح سحبة محافظ بيوم معيّن — لو كانت هي الأحدث، اللي قبلها بتبقى هي الحالية
async function opsWalletDel(me, d) {
  var date = String(d.date || '');
  if (!realDate(date)) fail('اختار يوم السحبة');
  var r = await S.db`delete from apache.wallet_day where date = ${date} returning date`;
  var hist = colRead('walletHist'); if (!Array.isArray(hist)) hist = [];
  var inHist = hist.some(function (h) { return h && h.date === date; });
  var snap = await readCollectionAsync('walletSnap');
  var isCur = snap && snap.date === date;
  if (!r.length && !inHist && !isCur) fail('مفيش سحبة محافظ بتاريخ ' + date);
  if (inHist) { writeCollection('walletHist', hist.filter(function (h) { return h && h.date !== date; })); bump('walletHist'); }
  if (isCur) {
    var nx = await S.db`select date::text as date, at, by, file, (case when jsonb_typeof(rows) = 'string' then rows #>> '{}' else rows::text end) as rows from apache.wallet_day order by date desc limit 1`;
    if (nx.length) writeCollection('walletSnap', { date: nx[0].date, at: nx[0].at, by: nx[0].by, file: nx[0].file, cols: ['id', 'bal', 'cod', 'pap', 'act'], rows: JSON.parse(nx[0].rows) });
    else deleteCollection('walletSnap');
    bump('walletSnap');
  }
  S.opNote = Object.assign(S.opNote || {}, { 'اليوم': date });
  return { success: true, date: date, cur: isCur };
}

/* =====================================================================================
   v29: الشات الداخلي — موديول مشترك لكل أنظمة الشركة (الأرضية دلوقتي، وبعدين التسويق والموارد البشرية والمخازن والمصروفات)
   - جداوله في schema لوحدها اسمها chat (مش مربوطة بجداول الأرضية) — والحسابات نفسها هي apache.users (دخول واحد لكل الأنظمة)
   - الرسائل متخزنة متشفّرة (AES-256-GCM) — محدش بيقرا المحتوى غير من جوه حساب صاحبه
   - الرسايل والصور والصوت بتتمسح لوحدها بعد 30 يوم
   - التوصيل اللحظي: Supabase Realtime (قناة سرية لكل حساب) — الإشعارات والتطبيق مقفول: Web Push (الموقع/الكمبيوتر) + خدمة الأندرويد
   - أي نظام جديد يقدر يبعت تنبيه لأي حساب بـ chatNotify(ids, text, opts)
   ===================================================================================== */
var CHAT_SQL = `
create schema if not exists chat;
create table if not exists chat.conv (id bigserial primary key, kind text not null, title text not null default '', owner integer not null default 0,
  dm_key text unique, pins text not null default '[]', created_at timestamptz not null default now(), last_at timestamptz not null default now());
create table if not exists chat.member (conv_id bigint not null references chat.conv(id) on delete cascade, user_id integer not null,
  last_read bigint not null default 0, muted boolean not null default false, joined_at timestamptz not null default now(), primary key (conv_id, user_id));
create index if not exists member_user_idx on chat.member (user_id);
create table if not exists chat.msg (id bigserial primary key, conv_id bigint not null references chat.conv(id) on delete cascade, sender integer not null,
  kind text not null default 't', body text not null default '', file text not null default '', reply bigint not null default 0, created_at timestamptz not null default now());
create index if not exists msg_conv_idx on chat.msg (conv_id, id);
create index if not exists msg_at_idx on chat.msg (created_at);
create table if not exists chat.push (endpoint text primary key, user_id integer not null, p256dh text not null, auth text not null, ua text not null default '', created_at timestamptz not null default now());
create index if not exists push_user_idx on chat.push (user_id);
create table if not exists chat.seen (user_id integer primary key, at timestamptz not null default now(), dev text not null default '');
create table if not exists chat.perm (user_id integer primary key, flags text not null default '{}');
alter table chat.conv add column if not exists locked boolean not null default false;
alter table chat.member add column if not exists speak boolean not null default false;
create table if not exists chat.react (msg_id bigint not null references chat.msg(id) on delete cascade, user_id integer not null, e text not null, at timestamptz not null default now(), primary key (msg_id, user_id));
alter table chat.react enable row level security;
create table if not exists chat.log (n bigserial primary key, at timestamptz not null default now(), by_id integer not null default 0, action text not null default '', conv_id bigint not null default 0, details text not null default '');
alter table chat.conv enable row level security;
alter table chat.member enable row level security;
alter table chat.msg enable row level security;
alter table chat.push enable row level security;
alter table chat.seen enable row level security;
alter table chat.perm enable row level security;
alter table chat.log enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema chat from anon, authenticated';
    execute 'revoke all on schema chat from anon, authenticated';
  end if;
end $$;
`;
var CHAT_DAYS = 30, CHAT_MAX_TXT = 4000, CHAT_MAX_FILE = 15 * 1024 * 1024, CHAT_BUCKET = 'apache-chat';
var CH = { key: null, vapid: null, jwt: {}, dir: null, dirSig: '', org: { ver: '#', units: [] }, cleanAt: 0, seen: {}, bucket: false };
var TE = function (s) { return new TextEncoder().encode(s); };
function b64u(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function unb64u(s) { s = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return new Uint8Array(Buffer.from(s, 'base64')); }
function cat() { var n = 0, i, a = Array.prototype.map.call(arguments, function (x) { return x instanceof Uint8Array ? x : new Uint8Array(x); }); for (i = 0; i < a.length; i++) n += a[i].length; var o = new Uint8Array(n), p = 0; for (i = 0; i < a.length; i++) { o.set(a[i], p); p += a[i].length; } return o; }
function env(n) { try { return (typeof Deno !== 'undefined' && Deno.env.get(n)) || ''; } catch (e) { return ''; } }
function firstKey(n) {
  var v = env(n); if (!v) return '';
  try { var o = JSON.parse(v); if (typeof o === 'string') return o; if (Array.isArray(o)) return o[0] || ''; return o['default'] || Object.keys(o).map(function (k) { return o[k]; })[0] || ''; } catch (e) { return v; }
}
function chKeys() {
  var url = (env('SUPABASE_URL') || '').replace(/\/+$/, '');
  return { url: url, anon: env('APACHE_ANON_KEY') || env('SUPABASE_ANON_KEY') || firstKey('SUPABASE_PUBLISHABLE_KEYS'),
    svc: env('APACHE_SERVICE_KEY') || env('SUPABASE_SERVICE_ROLE_KEY') || firstKey('SUPABASE_SECRET_KEYS') };
}
function svcHeaders(k, json) {
  var h = { apikey: k.svc };
  if (/^eyJ/.test(k.svc)) h.Authorization = 'Bearer ' + k.svc;
  if (json) h['Content-Type'] = 'application/json';
  return h;
}
// شغل في الخلفية بعد ما الرد يرجع (أسرع للمستخدم)
function later(p) {
  p = Promise.resolve(p).catch(function (e) { console.error('chat bg', e); });
  try { if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) { EdgeRuntime.waitUntil(p); return Promise.resolve(); } } catch (e) {}
  return p;
}
async function metaOnce(k, make) {
  var r = await sql`select value from apache.meta where key = ${k}`;
  if (r.length) return r[0].value;
  var v = await make();
  await sql`insert into apache.meta (key, value) values (${k}, ${v}) on conflict (key) do nothing`;
  r = await sql`select value from apache.meta where key = ${k}`;
  return r[0].value;
}
/* ---------- التشفير ---------- */
async function chKey() {
  if (CH.key) return CH.key;
  var e = env('APACHE_CHAT_KEY');
  if (e) CH.key = createHash('sha256').update(e).digest();
  else CH.key = Buffer.from(await metaOnce('CHAT_KEY', function () { return randomBytes(32).toString('base64'); }), 'base64');
  return CH.key;
}
function chEnc(plain) {
  plain = String(plain == null ? '' : plain);
  if (!plain) return '';
  var iv = randomBytes(12), c = createCipheriv('aes-256-gcm', CH.key, iv);
  var ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return 'c1:' + iv.toString('base64') + ':' + c.getAuthTag().toString('base64') + ':' + ct.toString('base64');
}
function chDec(s) {
  s = String(s || ''); if (!s) return '';
  var p = s.split(':'); if (p[0] !== 'c1' || p.length !== 4) return '';
  try { var d = createDecipheriv('aes-256-gcm', CH.key, Buffer.from(p[1], 'base64')); d.setAuthTag(Buffer.from(p[2], 'base64'));
    return Buffer.concat([d.update(Buffer.from(p[3], 'base64')), d.final()]).toString('utf8'); } catch (e) { return ''; }
}
function chTopic(u) { return 'ap' + createHash('sha256').update(Buffer.concat([CH.key, Buffer.from('|rt|' + u.id + '|' + (u.ph || ''))])).digest('hex').slice(0, 40); }
function chPresTopic() { return 'pr' + createHash('sha256').update(Buffer.concat([CH.key, Buffer.from('|presence')])).digest('hex').slice(0, 32); }

/* ---------- الحسابات والهيكلة: مين تحت مين ---------- */
var CH_RANK = { governorate: 1, ops: 1, perf: 1, hub: 2, areaManager: 2, followup: 3, zone: 4, office: 5, supervisor: 5 };
var CH_UNDER = { governorate: ['hub', 'areaManager', 'zone', 'office', 'supervisor'], hub: ['zone', 'office', 'supervisor'], areaManager: ['zone', 'office', 'supervisor'],
  followup: ['zone', 'office', 'supervisor'], zone: ['office', 'supervisor'], ops: ['hub', 'areaManager'], perf: ['hub', 'areaManager'] };
var CH_LBL = { governorate: 'محافظة', hub: 'مقر', areaManager: 'مدير مقر', followup: 'متابعة', zone: 'زون', office: 'مكتب', supervisor: 'مشرف', ops: 'مسؤول تشغيل', perf: 'مسؤول أداء' };
var CH_FLAGS = ['on', 'grp', 'ann', 'media', 'all'];
async function chUsers() {
  var rows = await sql`select u.id, u.username, u.full_name, u.role, u.scope_type, u.scope_name, u.pass_hash, u.position, coalesce(p.flags, '{}') as flags, coalesce(ph.thumb, '') as thumb
    from apache.users u left join chat.perm p on p.user_id = u.id left join apache.user_photo ph on ph.user_id = u.id where u.role <> 'kiosk' order by u.id`;   // v41: الكل في الشات (حتى حسابات الموظفين) + المسمى والصورة
  return rows.map(function (r) {
    var role = ROLES.indexOf(r.role) >= 0 ? r.role : 'viewer', f = {};
    try { f = JSON.parse(r.flags) || {}; } catch (e) {}
    var sc = role === 'viewer' || role === 'recruit';
    return { id: Number(r.id), username: r.username, name: r.full_name || r.username, role: role, st: sc ? (r.scope_type || '') : '',
      sn: sc ? (r.scope_name || '') : '', ph: r.pass_hash, flags: f, pos: r.position || '', th: r.thumb || '' };
  });
}
// الصلاحيات: الافتراضي حسب الدور، والمدير يقدر يغيّرها لكل حساب من لوحة الشات
function chPerm(u) {
  var adm = u.role === 'admin', ed = u.role === 'user', f = u.flags || {};
  var d = { on: true, grp: true, ann: true, media: true, all: adm || ed };
  if (adm) return { on: true, grp: true, ann: true, media: true, all: true };
  CH_FLAGS.forEach(function (k) { if (typeof f[k] === 'boolean') d[k] = f[k]; });
  return d;
}
async function chOrg() {
  var r = await sql`select ver, case when ver = ${CH.org.ver} then null else value::text end as v from apache.kv where name = ${ORG_NAME}`;
  if (!r.length) { CH.org = { ver: '', units: [] }; return CH.org; }
  if (r[0].v != null) {
    var u = []; try { u = JSON.parse(r[0].v); } catch (e) {}
    CH.org = { ver: r[0].ver, units: Array.isArray(u) ? u.filter(function (x) { return x && x.type && String(x.name || '').trim(); }) : [] };
  }
  return CH.org;
}
function chNm(a, b, f) { if (!String(a || '').trim() || !String(b || '').trim()) return false; var sa = skel(a); return nkey(a, f) === nkey(b, f) || (sa && sa === skel(b)); }
function chFoot(u, units) {
  if (u.role !== 'viewer') return { all: true, z: {} };
  var t = u.st, all = u.sn === ALL_SCOPE, names = all ? [] : splitScope(u.sn), z = {};
  if (t === 'ops' || t === 'perf') return { all: true, z: z };
  var hit = function (n, f) { return all ? !!String(n || '').trim() : names.some(function (x) { return chNm(x, n, f); }); };
  var zones = units.filter(function (x) { return x.type === 'zone'; }), hubs = units.filter(function (x) { return x.type === 'hub'; });
  var addHub = function (h) { var hk = nkey(h.name, 'hub'); zones.forEach(function (zz) { if (nkey(zz.hub, 'hub') === hk) z[nkey(zz.name, 'zone')] = 1; }); };
  if (t === 'zone') zones.forEach(function (zz) { if (hit(zz.name, 'zone')) z[nkey(zz.name, 'zone')] = 1; });
  else if (t === 'hub') hubs.forEach(function (h) { if (hit(h.name, 'hub')) addHub(h); });
  else if (t === 'areaManager') hubs.forEach(function (h) { if (hit(h.manager, 'areaManager')) addHub(h); });
  else if (t === 'governorate') hubs.forEach(function (h) { if (hit(h.governorate, 'governorate')) addHub(h); });
  else if (t === 'followup' || t === 'office' || t === 'supervisor') units.forEach(function (x) {
    if (x.type === t && hit(x.name, MT_TYPE_FIELD[t] || t)) splitList(x.zones).forEach(function (zn) { z[nkey(zn, 'zone')] = 1; });
  });
  return { all: false, z: z };
}
function chMeets(a, b) {
  if (a.all) return b.all || Object.keys(b.z).length > 0;
  if (b.all) return Object.keys(a.z).length > 0;
  for (var k in a.z) if (b.z[k]) return true;
  return false;
}
function chMod(u) { return !!u && (u.role === 'admin' || u.role === 'user'); }   // v41: مدير النظام ومحرر النظام = مشرفين إجباري في كل جروب
function chSub(u) {
  if (u.pos) return u.pos;
  if (u.role === 'kiosk') return 'شاشة بصمة الفرع';
  if (u.role === 'emp') return 'موظف';
  if (u.role === 'admin') return 'مدير النظام';
  if (u.role === 'user') return 'محرر النظام';
  if (u.role === 'custom') return 'الإدارة — صلاحيات مخصصة';
  if (u.role === 'recruit') return 'الاستقطاب — ' + (RC_SUB_LBL[u.st] || '') + (u.sn ? ' — ' + u.sn : '');
  var n = u.sn === ALL_SCOPE ? 'الكل' : splitScope(u.sn).join('، ');
  return (CH_LBL[u.st] || 'حساب') + (n ? ' — ' + n : '');
}
// دليل الحسابات: لكل حساب = اللي تحته + المسؤولين المباشرين عنه + الإدارة (بيتحسب مرة ويتخزن لحد ما الحسابات أو الهيكلة تتغير)
function chDir(users, org) {
  var sig = org.ver + '|' + users.map(function (u) { return [u.id, u.role, u.st, u.sn, u.name, u.pos, u.th.length, JSON.stringify(u.flags)].join('~'); }).join('#');
  if (CH.dir && CH.dirSig === sig) return CH.dir;
  var by = {}, F = {}, under = {}, above = {};
  users.forEach(function (u) { by[u.id] = u; F[u.id] = chFoot(u, org.units); under[u.id] = []; above[u.id] = []; });
  users.forEach(function (a) {
    if (a.role !== 'viewer' || !CH_UNDER[a.st]) return;
    users.forEach(function (b) {
      if (b.id === a.id || b.role !== 'viewer' || CH_UNDER[a.st].indexOf(b.st) < 0) return;
      if (chMeets(F[a.id], F[b.id])) { under[a.id].push(b.id); above[b.id].push(a.id); }
    });
  });
  var contacts = {}, sup = {};
  users.forEach(function (u) {
    var s = {};
    // v41: أي حد يقدر يكلّم أي حد (طلب الإدارة) — «المسؤول عنك» و«تحتك» لسه بتتحسب للترتيب والإعلانات
    users.forEach(function (x) { if (x.id !== u.id) s[x.id] = 1; });
    if (u.role === 'viewer') {
      var ab = above[u.id], best = 0;
      ab.forEach(function (id) { best = Math.max(best, CH_RANK[by[id].st] || 0); });
      sup[u.id] = ab.filter(function (id) { return (CH_RANK[by[id].st] || 0) === best; });
    }
    contacts[u.id] = s;
  });
  CH.dir = { by: by, under: under, sup: sup, contacts: contacts };
  CH.dirSig = sig;
  return CH.dir;
}
function chCan(D, a, b) { return !!((D.contacts[a] && D.contacts[a][b]) || (D.contacts[b] && D.contacts[b][a])); }
function chUnderAll(D, me) {   // جمهور الإعلانات: كل اللي تحت الحساب (المدير والإدارة = الكل)
  var u = D.by[me.id];
  if (!u) return [];
  // v41: الإعلانات لمدير النظام ومحرر النظام بس، وبتوصل لكل اللي في الشركة
  return chMod(u) ? Object.keys(D.by).map(Number).filter(function (id) { return id !== u.id; }) : [];
  if (u.role === 'recruit') return u.st === 'rcMgr' ? Object.keys(D.by).map(Number).filter(function (id) { return id !== u.id && D.by[id].role === 'recruit'; }) : [];   // v38: مسؤول التسويق بيعلن لفريقه
  if (u.role !== 'viewer') return Object.keys(D.by).map(Number).filter(function (id) { return id !== u.id; });
  return D.under[u.id].slice();
}
/* ---------- الدخول ---------- */
async function chAuth(token) {
  if (!token) fail(NOT_LOGGED);
  var r = await sql`select u.id, u.username, u.full_name, u.role, u.pass_hash from apache.sessions s join apache.users u on u.id = s.user_id
    where s.token_hash = ${sha(token)} and s.expires_at > now()`;
  if (!r.length) fail(NOT_LOGGED);
  return { id: Number(r[0].id), username: r[0].username, name: r[0].full_name || r[0].username, role: r[0].role, ph: r[0].pass_hash };
}
function chSeen(id, dev) {
  var now = Date.now();
  if (CH.seen[id] && now - CH.seen[id] < 45000) return;
  CH.seen[id] = now;
  later(sql`insert into chat.seen (user_id, at, dev) values (${id}, now(), ${String(dev || '').slice(0, 20)}) on conflict (user_id) do update set at = now(), dev = case when excluded.dev = '' then chat.seen.dev else excluded.dev end`);
}
/* ---------- المسح بعد 30 يوم ---------- */
async function chClean(force) {
  if (!force && Date.now() - CH.cleanAt < 3600 * 1000) return;
  CH.cleanAt = Date.now();
  var old = await sql`delete from chat.msg where created_at < now() - make_interval(days => ${CHAT_DAYS}) returning file`;
  var files = old.map(function (r) { return r.file; }).filter(Boolean).map(function (f) { try { return JSON.parse(f).p; } catch (e) { return ''; } }).filter(Boolean);
  if (files.length) await chStorage('DELETE', '/object/' + CHAT_BUCKET, { prefixes: files }).catch(function () {});
  await sql`delete from chat.conv c where c.kind = 'group' and not exists (select 1 from chat.member m where m.conv_id = c.id)`;
  await sql`delete from chat.log where at < now() - interval '180 days'`;
  await sql`delete from chat.push where user_id not in (select id from apache.users)`;
  return { msgs: old.length, files: files.length };
}
/* ---------- التخزين (صور وصوت وملفات) — باكت خاص، بروابط مؤقتة بس ---------- */
async function chStorage(method, path, body) {
  var k = chKeys();
  if (!k.url || !k.svc) fail('الملفات محتاجة مفتاح السيرفر (SUPABASE_SERVICE_ROLE_KEY)');
  var r = await fetch(k.url + '/storage/v1' + path, { method: method, headers: svcHeaders(k, true), body: body ? JSON.stringify(body) : undefined });
  var t = await r.text(), j = null;
  try { j = JSON.parse(t); } catch (e) {}
  if (!r.ok) { var e2 = new Error('storage ' + r.status + ': ' + t.slice(0, 200)); e2.status = r.status; e2.body = j; throw e2; }
  return j;
}
async function chBucket() {
  if (CH.bucket) return;
  try { await chStorage('POST', '/bucket', { id: CHAT_BUCKET, name: CHAT_BUCKET, public: false, file_size_limit: CHAT_MAX_FILE }); }
  catch (e) { if (!(e.status === 400 || e.status === 409) || !/exist|Duplicate/i.test(String(e.message))) throw e; }
  CH.bucket = true;
}
async function chSignGet(paths) {
  if (!paths.length) return {};
  var k = chKeys(), out = {};
  var r = await chStorage('POST', '/object/sign/' + CHAT_BUCKET, { expiresIn: 6 * 3600, paths: paths });
  (Array.isArray(r) ? r : []).forEach(function (x) { if (x && x.signedURL && x.path) out[x.path] = k.url + '/storage/v1' + (x.signedURL.charAt(0) === '/' ? '' : '/') + x.signedURL; });
  return out;
}
/* ---------- الإرسال اللحظي (Realtime broadcast) ---------- */
async function chBroadcast(list) {
  var k = chKeys();
  if (!k.url || !k.svc || !list.length) return;
  for (var i = 0; i < list.length; i += 100) {
    await fetch(k.url + '/realtime/v1/api/broadcast', { method: 'POST', headers: svcHeaders(k, true),
      body: JSON.stringify({ messages: list.slice(i, i + 100).map(function (x) { return { topic: x.topic, event: x.event, payload: x.payload, private: false }; }) }) })
      .then(function (r) { if (!r.ok) return r.text().then(function (t) { console.error('broadcast', r.status, t.slice(0, 200)); }); })
      .catch(function (e) { console.error('broadcast', e); });
  }
}
/* ---------- Web Push (RFC 8291 + VAPID) — بالـ WebCrypto من غير أي مكتبة ---------- */
async function chVapid() {
  if (CH.vapid) return CH.vapid;
  var v = JSON.parse(await metaOnce('VAPID', async function () {
    var kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    return JSON.stringify({ pub: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))), jwk: await crypto.subtle.exportKey('jwk', kp.privateKey) });
  }));
  v.key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  CH.vapid = v;
  return v;
}
async function vapidAuth(endpoint) {
  var v = await chVapid(), aud = new URL(endpoint).origin, c = CH.jwt[aud], now = Math.floor(Date.now() / 1000);
  if (c && c.exp - now > 3600) return c.h;
  var enc = function (o) { return b64u(TE(JSON.stringify(o))); };
  var exp = now + 12 * 3600, uns = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: aud, exp: exp, sub: 'https://apache-system.vercel.app' });
  var sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, TE(uns)));
  var h = 'vapid t=' + uns + '.' + b64u(sig) + ', k=' + v.pub;
  CH.jwt[aud] = { h: h, exp: exp };
  return h;
}
async function hmac256(key, data) {
  var k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
async function wpEncrypt(p256dh, auth, payload) {
  var ua = unb64u(p256dh), au = unb64u(auth);
  if (ua.length !== 65 || au.length < 16) fail('اشتراك إشعارات غير صالح');
  var as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  var asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  var uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  var secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  var ikm = await hmac256(await hmac256(au, secret), cat(TE('WebPush: info'), [0], ua, asPub, [1]));
  var salt = crypto.getRandomValues(new Uint8Array(16)), prk = await hmac256(salt, ikm);
  var cek = (await hmac256(prk, cat(TE('Content-Encoding: aes128gcm'), [0, 1]))).slice(0, 16);
  var nonce = (await hmac256(prk, cat(TE('Content-Encoding: nonce'), [0, 1]))).slice(0, 12);
  var k = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  var ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, cat(payload, [2])));
  var hdr = new Uint8Array(86); hdr.set(salt, 0); new DataView(hdr.buffer).setUint32(16, 4096); hdr[20] = 65; hdr.set(asPub, 21);
  return cat(hdr, ct);
}
var PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w-]+\.push\.services\.mozilla\.com|[\w.-]+\.notify\.windows\.com|web\.push\.apple\.com|[\w.-]+\.push\.apple\.com)$/;
async function chPush(userIds, data) {
  if (!userIds.length) return;
  var rows = await sql`select endpoint, p256dh, auth from chat.push where user_id = any(${userIds}::int[])`;
  if (!rows.length) return;
  var d = Object.assign({}, data); if (d.b && d.b.length > 300) d.b = d.b.slice(0, 300) + '…';
  var body = TE(JSON.stringify(d));
  await Promise.all(rows.map(async function (r) {
    try {
      var res = await fetch(r.endpoint, { method: 'POST', body: await wpEncrypt(r.p256dh, r.auth, body),
        headers: { TTL: '172800', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: await vapidAuth(r.endpoint) } });
      if (res.status === 404 || res.status === 410 || res.status === 403) await sql`delete from chat.push where endpoint = ${r.endpoint}`;
    } catch (e) { console.error('push', e); }
  }));
}
/* ---------- أدوات المحادثات ---------- */
function chPreview(kind, text, file) {
  if (kind === 'x') return 'اتمسحت';
  if (kind === 'i') return '📷 صورة' + (text ? ': ' + text : '');
  if (kind === 'v') return '🎤 رسالة صوتية';
  if (kind === 'f') { var n = ''; try { n = JSON.parse(file).n; } catch (e) {} return '📎 ' + (n || 'ملف'); }
  return String(text || '').replace(/⟦[^⟧]*⟧/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);   // v38: أزرار الاستقطاب متظهرش في الإشعار
}
function chMsgOut(r) {
  var f = null;
  if (r.file) { try { f = JSON.parse(r.file); } catch (e) {} }
  return { id: Number(r.id), s: Number(r.sender), k: r.kind, x: r.kind === 'x' ? '' : chDec(r.body), at: new Date(r.created_at).getTime(), r: Number(r.reply) || 0,
    f: f && r.kind !== 'x' ? { n: f.n || '', m: f.m || '', z: f.z || 0, d: f.d || 0, w: f.w || 0, h: f.h || 0, p: f.p } : null };
}
async function chMember(conv, uid) {
  var r = await sql`select c.id, c.kind, c.title, c.owner, c.dm_key, c.pins, c.locked, m.last_read, m.muted, m.speak from chat.conv c join chat.member m on m.conv_id = c.id and m.user_id = ${uid} where c.id = ${conv}`;
  if (!r.length) fail('المحادثة دي مش متاحة لحسابك');
  return r[0];
}
async function chLog(by, action, conv, details) {
  await sql`insert into chat.log (by_id, action, conv_id, details) values (${by}, ${action}, ${conv || 0}, ${JSON.stringify(details || {})})`;
}
function chTitle(D, c, meId, peer) {
  if (c.kind === 'dm') return peer && D.by[peer] ? D.by[peer].name : 'حساب محذوف';
  if (c.kind === 'sys') return 'الإعلام التشغيلي';
  if (c.kind === 'ann') return Number(c.owner) === 0 ? 'الإعلام العام — شركة أباتشي' : Number(c.owner) === meId ? 'إعلاناتي' : 'إعلانات ' + (D.by[c.owner] ? D.by[c.owner].name : '');
  return c.title || 'جروب';
}
// إرسال رسالة (للكل: عادي/صورة/صوت/ملف/تنبيه) + توصيل لحظي + إشعارات
async function chPost(D, conv, sender, kind, text, file, reply, senderName) {
  var row = (await sql`insert into chat.msg (conv_id, sender, kind, body, file, reply) values (${conv.id}, ${sender}, ${kind}, ${chEnc(text)}, ${file ? JSON.stringify(file) : ''}, ${reply || 0})
    returning id, created_at`)[0];
  await sql`update chat.conv set last_at = ${row.created_at} where id = ${conv.id}`;
  if (sender) await sql`update chat.member set last_read = ${row.id} where conv_id = ${conv.id} and user_id = ${sender}`;
  var mem = await sql`select user_id, muted from chat.member where conv_id = ${conv.id}`;
  var msg = { id: Number(row.id), s: sender, k: kind, x: text, at: new Date(row.created_at).getTime(), r: reply || 0, f: file ? { n: file.n || '', m: file.m || '', z: file.z || 0, d: file.d || 0, w: file.w || 0, h: file.h || 0, p: file.p } : null };
  if (msg.f) { try { msg.f.u = (await chSignGet([msg.f.p]))[msg.f.p] || ''; } catch (e) { msg.f.u = ''; } delete msg.f.p; }   // رابط مؤقت بدل مسار الملف
  var sn = sender ? (senderName || (D.by[sender] ? D.by[sender].name : '')) : 'السيستم';
  var bc = [], pushTo = [];
  mem.forEach(function (m) {
    var u = D.by[m.user_id]; if (!u) return;
    var peer = conv.kind === 'dm' ? (Number(m.user_id) === sender ? null : sender) : null;
    var title = conv.kind === 'dm' ? sn : chTitle(D, conv, u.id, peer);
    bc.push({ topic: chTopic(u), event: 'm', payload: { c: Number(conv.id), ck: conv.kind, ct: title, sn: sn, mu: !!m.muted, m: msg } });
    if (Number(m.user_id) !== sender && !m.muted) pushTo.push(u.id);
  });
  var prev = chPreview(kind, text, file ? JSON.stringify(file) : '');
  await later(Promise.all([chBroadcast(bc), chPush(pushTo, { t: conv.kind === 'dm' || conv.kind === 'sys' ? (conv.kind === 'sys' ? 'الإعلام التشغيلي' : sn) : chTitle(D, conv, -1, null),
    b: (conv.kind === 'group' || conv.kind === 'ann') && sender ? sn + ': ' + prev : prev, c: Number(conv.id), tag: 'c' + conv.id })]));
  return msg;
}
async function chEvent(D, ids, event, payload) {
  var bc = [];
  ids.forEach(function (id) { var u = D.by[id]; if (u) bc.push({ topic: chTopic(u), event: event, payload: payload }); });
  await later(chBroadcast(bc));
}
async function chMembersOf(conv) { return (await sql`select user_id from chat.member where conv_id = ${conv}`).map(function (r) { return Number(r.user_id); }); }
// جمهور الإعلانات بيتحدّث مع كل رسالة (اللي اتضاف تحت المسؤول بيوصله، واللي اتشال مبيوصلوش)
async function chAnnSync(D, conv, owner) {
  var want = Number(conv.owner) === 0 ? Object.keys(D.by).map(Number) : chUnderAll(D, { id: owner }).concat([owner]), have = await chMembersOf(conv.id);   // v41: الإعلام العام = كل الشركة
  var add = want.filter(function (id) { return have.indexOf(id) < 0; }), rm = have.filter(function (id) { return want.indexOf(id) < 0; });
  if (add.length) await sql`insert into chat.member ${sql(add.map(function (id) { return { conv_id: conv.id, user_id: id }; }))} on conflict do nothing`;
  if (rm.length) await sql`delete from chat.member where conv_id = ${conv.id} and user_id = any(${rm}::int[])`;
}
async function chSysConvs(ids) {
  if (!ids.length) return {};
  await sql`insert into chat.conv ${sql(ids.map(function (id) { return { kind: 'sys', title: '', owner: 0, dm_key: 'sys:' + id }; }))} on conflict (dm_key) do nothing`;
  var rows = await sql`select id, kind, title, owner, dm_key from chat.conv where dm_key = any(${ids.map(function (id) { return 'sys:' + id; })})`;
  await sql`insert into chat.member ${sql(rows.map(function (r) { return { conv_id: r.id, user_id: Number(r.dm_key.slice(4)) }; }))} on conflict do nothing`;
  var out = {}; rows.forEach(function (r) { out[Number(r.dm_key.slice(4))] = r; });
  return out;
}
// تنبيه من السيستم لحساب أو أكتر — أي نظام (الأرضية، الموارد البشرية، المخازن...) يقدر يستخدمه
async function chatNotify(texts) {   // texts = { userId: 'النص' }
  await chKey();
  var D = chDir(await chUsers(), await chOrg());
  var ids = Object.keys(texts).map(Number).filter(function (id) { return D.by[id] && String(texts[id] || '').trim(); });
  var convs = await chSysConvs(ids), n = 0;
  for (var i = 0; i < ids.length; i++) { await chPost(D, convs[ids[i]], 0, 'n', String(texts[ids[i]]).slice(0, CHAT_MAX_TXT), null, 0); n++; }
  return n;
}

/* ---------- المسارات ---------- */
var CHAT_ROUTES = {};
CHAT_ROUTES['GET /api/chat/boot'] = async function (me, d, D) {
  var k = chKeys(), P = chPerm(D.by[me.id] || me);
  try { await chSysConvs([me.id]); } catch (e) {}   // v41: الإعلام التشغيلي (تنبيهات الأوتوميشن) لكل حساب
  var un = await sql`select count(*)::int as n from chat.msg x join chat.member m on m.conv_id = x.conv_id and m.user_id = ${me.id}
    where x.id > m.last_read and x.sender <> ${me.id} and not m.muted`;
  var v = null; try { v = (await chVapid()).pub; } catch (e) {}
  return { me: { id: me.id, name: me.name, role: me.role }, perm: P, unread: un[0].n, vapid: v, days: CHAT_DAYS,
    rt: k.url && k.anon ? { url: k.url.replace(/^http/, 'ws') + '/realtime/v1/websocket', key: k.anon, topic: chTopic(me), pres: chPresTopic() } : null };
};
CHAT_ROUTES['GET /api/chat/list'] = async function (me, d, D) {
  var rows = await sql`select c.id, c.kind, c.title, c.owner, c.last_at, c.created_at, c.pins, m.last_read, m.muted,
      (select count(*)::int from chat.msg x where x.conv_id = c.id and x.id > m.last_read and x.sender <> ${me.id}) as unread,
      (select count(*)::int from chat.member o where o.conv_id = c.id) as n,
      (select o.user_id from chat.member o where o.conv_id = c.id and o.user_id <> ${me.id} limit 1) as peer,
      (select o.last_read from chat.member o where o.conv_id = c.id and o.user_id <> ${me.id} limit 1) as peer_read,
      lm.id as lm_id, lm.sender as lm_s, lm.kind as lm_k, lm.body as lm_b, lm.file as lm_f, lm.created_at as lm_at
    from chat.member m join chat.conv c on c.id = m.conv_id
    left join lateral (select id, sender, kind, body, file, created_at from chat.msg x where x.conv_id = c.id order by id desc limit 1) lm on true
    where m.user_id = ${me.id} order by coalesce(lm.created_at, c.created_at) desc limit 400`;
  var out = [];
  rows.forEach(function (r) {
    if (r.kind === 'dm' && !r.lm_id) return;   // محادثة فاضية
    if (r.kind === 'ann' && !r.lm_id && Number(r.owner) !== me.id && Number(r.owner) !== 0) return;
    var peer = r.kind === 'dm' ? Number(r.peer) : 0;
    out.push({ id: Number(r.id), k: r.kind, t: chTitle(D, r, me.id, peer), o: Number(r.owner), p: peer || 0, n: Number(r.n), u: Number(r.unread), mu: !!r.muted,
      pr: r.kind === 'dm' ? Number(r.peer_read) || 0 : 0,
      l: r.lm_id ? { id: Number(r.lm_id), s: Number(r.lm_s), sn: r.lm_s ? (D.by[r.lm_s] ? D.by[r.lm_s].name : '') : '', x: chPreview(r.lm_k, r.lm_k === 'x' ? '' : chDec(r.lm_b), r.lm_f), at: new Date(r.lm_at).getTime() } : null,
      at: new Date(r.lm_at || r.created_at).getTime() });
  });
  return { convs: out };
};
CHAT_ROUTES['GET /api/chat/contacts'] = async function (me, d, D) {
  var u = D.by[me.id], P = chPerm(u), c = D.contacts[me.id] || {}, sup = D.sup[me.id] || [], under = D.under[me.id] || [];
  var seen = {}; (await sql`select user_id, at from chat.seen`).forEach(function (r) { seen[r.user_id] = new Date(r.at).getTime(); });
  var card = function (id) { var x = D.by[id]; return { id: x.id, n: x.name, s: chSub(x), r: x.role, t: x.st, ls: seen[id] || 0, on: chPerm(x).on, th: x.th || '' }; };
  var groups = [], used = {};
  var put = function (label, ids) { ids = ids.filter(function (id) { return c[id] && !used[id] && D.by[id]; }); if (!ids.length) return; ids.forEach(function (id) { used[id] = 1; });
    groups.push({ l: label, u: ids.map(card).sort(function (a, b) { return a.n.localeCompare(b.n, 'ar'); }) }); };
  var ids = Object.keys(c).map(Number);
  put('مدير النظام', ids.filter(function (id) { return D.by[id] && D.by[id].role === 'admin'; }));
  put('محرر النظام', ids.filter(function (id) { return D.by[id] && D.by[id].role === 'user'; }));
  put('الإدارة', ids.filter(function (id) { return D.by[id] && D.by[id].role === 'custom'; }));
  put('المسؤول عنك', sup);
  put('فريق الاستقطاب', ids.filter(function (id) { return D.by[id] && D.by[id].role === 'recruit'; }));
  ['governorate', 'ops', 'perf', 'hub', 'areaManager', 'followup', 'zone', 'office', 'supervisor'].forEach(function (t) {
    put((under.length && u.role === 'viewer' ? 'تحتك — ' : '') + ({ governorate: 'المحافظات', ops: 'مسؤولين التشغيل', perf: 'مسؤولين الأداء', hub: 'المقرات', areaManager: 'مديرين المقرات',
      followup: 'المتابعة', zone: 'الزونات', office: 'المكاتب', supervisor: 'المشرفين' })[t], ids.filter(function (id) { return D.by[id] && D.by[id].st === t; }));
  });
  put('الموظفين', ids.filter(function (id) { return D.by[id] && D.by[id].role === 'emp'; }));
  put('حسابات تانية', ids);
  return { groups: groups, perm: P, annN: chUnderAll(D, me).length };
};
CHAT_ROUTES['POST /api/chat/open'] = async function (me, d, D) {
  var other = Number(d.user);
  if (!D.by[other] || other === me.id) fail('الحساب ده مش موجود');
  if (!chCan(D, me.id, other)) fail('مش مسموح تكلّم الحساب ده (مش تحتك ولا مسؤول عنك)');
  if (!chPerm(D.by[other]).on) fail('الشات مقفول للحساب ده من الإدارة');
  var key = 'dm:' + Math.min(me.id, other) + ':' + Math.max(me.id, other);
  await sql`insert into chat.conv (kind, owner, dm_key) values ('dm', ${me.id}, ${key}) on conflict (dm_key) do nothing`;
  var c = (await sql`select id from chat.conv where dm_key = ${key}`)[0];
  await sql`insert into chat.member ${sql([{ conv_id: c.id, user_id: me.id }, { conv_id: c.id, user_id: other }])} on conflict do nothing`;
  return { id: Number(c.id) };
};
CHAT_ROUTES['POST /api/chat/ann/open'] = async function (me, d, D) {
  if (!chPerm(D.by[me.id]).ann) fail('الإعلانات مقفولة لحسابك من الإدارة');
  if (!chMod(D.by[me.id])) fail('الإعلانات لمدير النظام ومحرر النظام بس');
  var c = await chPub(D);   // v41: جروب واحد عام لكل الشركة — المدير والمحرر بس اللي بيكتبوا فيه
  return { id: Number(c.id) };
};
async function chPub(D) {
  var ins = await sql`insert into chat.conv (kind, owner, dm_key, title) values ('ann', 0, 'ann:all', 'الإعلام العام') on conflict (dm_key) do nothing returning id`;
  var c = (await sql`select id, kind, owner from chat.conv where dm_key = 'ann:all'`)[0];
  await chAnnSync(D, c, 0);
  if (ins.length) await chLog(0, 'إنشاء الإعلام العام', c.id, { members: (await chMembersOf(c.id)).length });
  return c;
};
function chCleanMembers(D, me, list) {
  var c = D.contacts[me.id] || {};
  return (Array.isArray(list) ? list : []).map(Number).filter(function (id, i, a) { return id !== me.id && D.by[id] && c[id] && a.indexOf(id) === i; }).slice(0, 300);
}
CHAT_ROUTES['POST /api/chat/group'] = async function (me, d, D) {
  if (!chPerm(D.by[me.id]).grp) fail('إنشاء الجروبات مقفول لحسابك من الإدارة');
  var title = String(d.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!title) fail('اكتب اسم الجروب');
  var mem = chCleanMembers(D, me, d.members);
  if (!mem.length) fail('اختار عضو واحد على الأقل');
  var c = (await sql`insert into chat.conv (kind, title, owner) values ('group', ${title}, ${me.id}) returning id, kind, title, owner`)[0];
  var mods = chMods(D);   // v41: المدير والمحرر أعضاء إجباري
  await sql`insert into chat.member ${sql([me.id].concat(mem, mods).filter(function (id, i, a) { return a.indexOf(id) === i; }).map(function (id) { return { conv_id: c.id, user_id: id }; }))} on conflict do nothing`;
  if (!chMod(D.by[me.id])) await sql`update chat.member set speak = true where conv_id = ${c.id} and user_id = ${me.id}`;   // اللي عمل الجروب يقدر يكتب (والمشرفين يقدروا يمنعوه)
  await chLog(me.id, 'إنشاء جروب', c.id, { title: title, members: mem });
  await chPost(D, c, 0, 's', me.name + ' عمل الجروب «' + title + '»', null, 0);
  return { id: Number(c.id) };
};
CHAT_ROUTES['POST /api/chat/group/edit'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id);
  if (c.kind !== 'group') fail('ده مش جروب');
  if (Number(c.owner) !== me.id && !chMod(D.by[me.id])) fail('صاحب الجروب والمشرفين بس اللي يعدّلوه');
  var notes = [], have = await chMembersOf(c.id);
  var title = String(d.title || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (title && title !== c.title) { await sql`update chat.conv set title = ${title} where id = ${c.id}`; notes.push('غيّر اسم الجروب لـ «' + title + '»'); c.title = title; }
  var add = chCleanMembers(D, me, d.add).filter(function (id) { return have.indexOf(id) < 0; });
  var rm = (Array.isArray(d.remove) ? d.remove : []).map(Number).filter(function (id) { return have.indexOf(id) >= 0 && id !== Number(c.owner) && !chMod(D.by[id]); });
  if (add.length) { await sql`insert into chat.member ${sql(add.map(function (id) { return { conv_id: c.id, user_id: id }; }))} on conflict do nothing`; notes.push('ضاف ' + add.map(function (id) { return D.by[id].name; }).join('، ')); }
  if (rm.length) { await sql`delete from chat.member where conv_id = ${c.id} and user_id = any(${rm}::int[])`; notes.push('شال ' + rm.map(function (id) { return D.by[id] ? D.by[id].name : '#' + id; }).join('، ')); }
  if (notes.length) {
    await chLog(me.id, 'تعديل جروب', c.id, { title: c.title, add: add, remove: rm });
    await chPost(D, c, 0, 's', me.name + ' ' + notes.join(' و'), null, 0);
    await chEvent(D, rm, 'c', { c: Number(c.id), gone: 1 });
  }
  return { success: true };
};
// v41: المشرفين (المدير والمحرر): قفل الجروب (هما بس اللي يكتبوا) أو مسحه
CHAT_ROUTES['POST /api/chat/group/lock'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id);
  if (c.kind !== 'group') fail('ده مش جروب');
  if (!chMod(D.by[me.id])) fail('قفل الجروب لمدير النظام والمحرر بس');
  var on = !!d.on;
  await sql`update chat.conv set locked = ${on} where id = ${c.id}`;
  await chLog(me.id, on ? 'قفل جروب' : 'فتح جروب', c.id, { title: c.title });
  await chPost(D, c, 0, 's', me.name + (on ? ' قفل الجروب — المشرفين بس اللي يقدروا يكتبوا' : ' فتح الجروب — الكل يقدر يكتب'), null, 0);
  await chEvent(D, await chMembersOf(c.id), 'c', { c: Number(c.id), lk: on ? 1 : 0 });
  return { locked: on };
};
CHAT_ROUTES['POST /api/chat/group/drop'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id);
  if (c.kind !== 'group') fail('ده مش جروب');
  if (!chMod(D.by[me.id])) fail('مسح الجروب لمدير النظام والمحرر بس');
  var mem = await chMembersOf(c.id);
  await chLog(me.id, 'مسح جروب', c.id, { title: c.title, members: mem.length });
  await chDropConv(c.id);
  await chEvent(D, mem, 'c', { c: Number(c.id), gone: 1 });
  return { deleted: true };
};
// v41: مين يكتب في الجروب: المشرفين دايماً + اللي المشرفين سامحين له (ولو الجروب مقفول: المشرفين بس)
function chSpeak(D, c, uid) { if (chMod(D.by[uid])) return true; if (c.locked) return false; return !!c.speak; }
CHAT_ROUTES['POST /api/chat/group/speak'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id);
  if (c.kind !== 'group') fail('ده مش جروب');
  if (!chMod(D.by[me.id])) fail('تحديد مين يتكلم لمدير النظام والمحرر بس');
  var ids = (Array.isArray(d.users) ? d.users : [d.user]).map(Number).filter(function (id) { return D.by[id] && !chMod(D.by[id]); }), on = !!d.on;
  if (!ids.length) fail('اختار عضو');
  await sql`update chat.member set speak = ${on} where conv_id = ${c.id} and user_id = any(${ids}::int[])`;
  await chLog(me.id, on ? 'سمح بالكلام في جروب' : 'منع الكلام في جروب', c.id, { title: c.title, add: on ? ids : [], remove: on ? [] : ids });
  await chPost(D, c, 0, 's', me.name + (on ? ' سمح لـ ' : ' منع ') + ids.map(function (id) { return D.by[id].name; }).join('، ') + (on ? ' يكتبوا في الجروب' : ' من الكتابة في الجروب'), null, 0);
  await chEvent(D, ids, 'c', { c: Number(c.id), sp: on ? 1 : 0 });
  return { success: true };
};
function chMods(D) { return Object.keys(D.by).map(Number).filter(function (id) { return chMod(D.by[id]); }); }
CHAT_ROUTES['POST /api/chat/leave'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id);
  if (c.kind !== 'group') fail('ده مش جروب');
  if (chMod(D.by[me.id])) fail('مدير النظام والمحرر أعضاء إجباري في كل الجروبات — تقدر تقفل الجروب أو تمسحه من الإعدادات بتاعته');
  if (Number(c.owner) === me.id && false) {   // v41: صاحب الجروب بيخرج عادي (الجروب بيفضل للمشرفين)
    var mem = await chMembersOf(c.id);
    await chLog(me.id, 'مسح جروب', c.id, { title: c.title, members: mem.length });
    await chDropConv(c.id);
    await chEvent(D, mem, 'c', { c: Number(c.id), gone: 1 });
    return { deleted: true };
  }
  await sql`delete from chat.member where conv_id = ${c.id} and user_id = ${me.id}`;
  await chLog(me.id, 'خروج من جروب', c.id, { title: c.title });
  await chPost(D, c, 0, 's', me.name + ' خرج من الجروب', null, 0);
  return { left: true };
};
async function chDropConv(id) {
  var files = (await sql`select file from chat.msg where conv_id = ${id} and file <> ''`).map(function (r) { try { return JSON.parse(r.file).p; } catch (e) { return ''; } }).filter(Boolean);
  await sql`delete from chat.conv where id = ${id}`;
  if (files.length) await later(chStorage('DELETE', '/object/' + CHAT_BUCKET, { prefixes: files }));
}
CHAT_ROUTES['GET /api/chat/msgs'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id), before = Number(d.before) || 0, after = Number(d.after) || 0, lim = 60;
  var rows = after ? await sql`select id, sender, kind, body, file, reply, created_at from chat.msg where conv_id = ${c.id} and id > ${after} order by id asc limit 300`
    : before ? await sql`select id, sender, kind, body, file, reply, created_at from chat.msg where conv_id = ${c.id} and id < ${before} order by id desc limit ${lim}`
    : await sql`select id, sender, kind, body, file, reply, created_at from chat.msg where conv_id = ${c.id} order by id desc limit ${lim}`;
  if (!after) rows = rows.reverse();
  var msgs = rows.map(chMsgOut);
  // الرسايل اللي بيترد عليها أو المثبّتة ومش في الصفحة دي
  var pins = []; try { pins = JSON.parse(c.pins || '[]'); } catch (e) {}
  var have = {}; msgs.forEach(function (m) { have[m.id] = 1; });
  var need = pins.concat(msgs.map(function (m) { return m.r; })).filter(function (id, i, a) { return id && !have[id] && a.indexOf(id) === i; });
  var extra = need.length ? (await sql`select id, sender, kind, body, file, reply, created_at from chat.msg where conv_id = ${c.id} and id = any(${need}::bigint[])`).map(chMsgOut) : [];
  var paths = msgs.concat(extra).filter(function (m) { return m.f && m.f.p; }).map(function (m) { return m.f.p; });
  var urls = {}; try { urls = await chSignGet(paths); } catch (e) { console.error('sign', e); }
  // v41: التفاعلات بالإيموجي
  var mids = msgs.concat(extra).map(function (m) { return m.id; });
  if (mids.length) {
    var rx = await sql`select msg_id, user_id, e from chat.react where msg_id = any(${mids}::bigint[])`, byM = {};
    rx.forEach(function (r) { var o = byM[r.msg_id] || (byM[r.msg_id] = { c: {}, me: '', who: {} }); o.c[r.e] = (o.c[r.e] || 0) + 1; (o.who[r.e] = o.who[r.e] || []).push(D.by[r.user_id] ? D.by[r.user_id].name : '—'); if (Number(r.user_id) === me.id) o.me = r.e; });
    msgs.concat(extra).forEach(function (m) { if (byM[m.id]) m.rx = byM[m.id]; });
  }
  msgs.concat(extra).forEach(function (m) { if (m.f) { m.f.u = urls[m.f.p] || ''; delete m.f.p; } });
  var mem = await sql`select m.user_id, m.last_read, m.speak from chat.member m where m.conv_id = ${c.id}`;
  var members = mem.map(function (r) { var x = D.by[r.user_id]; return { id: Number(r.user_id), n: x ? x.name : 'حساب محذوف', s: x ? chSub(x) : '', rd: Number(r.last_read), m: chMod(x), sp: !!r.speak, th: x ? x.th || '' : '' }; });
  var peer = c.kind === 'dm' ? members.filter(function (m) { return m.id !== me.id; })[0] : null;
  var out = { conv: { id: Number(c.id), k: c.kind, t: chTitle(D, c, me.id, peer ? peer.id : 0), o: Number(c.owner), mu: !!c.muted, pins: pins, p: peer ? peer.id : 0,
      ps: peer && D.by[peer.id] ? chSub(D.by[peer.id]) : '', pth: peer && D.by[peer.id] ? D.by[peer.id].th || '' : '', lk: !!c.locked, mod: chMod(D.by[me.id]),
      can: c.kind === 'sys' ? false : c.kind === 'ann' ? (Number(c.owner) === me.id || Number(c.owner) === 0) && chMod(D.by[me.id]) : c.kind === 'group' ? chSpeak(D, c, me.id) : true },
    msgs: msgs, extra: extra, more: !after && rows.length >= lim, members: c.kind === 'ann' && !chMod(D.by[me.id]) ? [] : members };
  if (peer) { var ls = await sql`select at from chat.seen where user_id = ${peer.id}`; out.conv.ls = ls.length ? new Date(ls[0].at).getTime() : 0; }
  return out;
};
CHAT_ROUTES['POST /api/chat/send'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id), P = chPerm(D.by[me.id]);
  if (!P.on) fail('الشات مقفول لحسابك من الإدارة');
  if (c.kind === 'sys') fail('ده تنبيهات السيستم — مينفعش ترد هنا');
  if (c.kind === 'ann' && ((Number(c.owner) !== me.id && Number(c.owner) !== 0) || !chMod(D.by[me.id]))) fail('الإعلانات للقراية بس — المدير والمحرر بس اللي بيكتبوا فيها');
  if (c.kind === 'group' && !chSpeak(D, c, me.id)) fail(c.locked ? 'الجروب مقفول — المشرفين بس اللي بيكتبوا فيه' : 'في الجروبات المشرفين (المدير والمحرر) بس اللي بيكتبوا، أو اللي هما سامحين له');
  if (c.kind === 'dm') { var oth = (await chMembersOf(c.id)).filter(function (id) { return id !== me.id; })[0]; if (oth && D.by[oth] && !chPerm(D.by[oth]).on) fail('الشات مقفول للحساب ده من الإدارة'); }
  var kind = String(d.kind || 't'), text = String(d.text == null ? '' : d.text).slice(0, CHAT_MAX_TXT), file = null;
  if (['t', 'i', 'v', 'f'].indexOf(kind) < 0) fail('نوع رسالة غير صالح');
  if (kind === 't' && !text.trim()) fail('الرسالة فاضية');
  if (kind !== 't') {
    if (!P.media) fail('إرسال الصور والصوت والملفات مقفول لحسابك من الإدارة');
    var f = d.file || {}, p = String(f.p || '');
    if (!new RegExp('^c' + c.id + '/' + me.id + '/[\\w.-]{8,80}$').test(p)) fail('الملف مش مرفوع صح');
    file = { p: p, n: String(f.n || '').slice(0, 120), m: String(f.m || '').slice(0, 80), z: Math.max(0, Math.min(CHAT_MAX_FILE, Number(f.z) || 0)), d: Math.max(0, Math.min(3600, Number(f.d) || 0)),
      w: Math.max(0, Math.min(10000, Number(f.w) || 0)), h: Math.max(0, Math.min(10000, Number(f.h) || 0)) };
  }
  var reply = Number(d.reply) || 0;
  if (reply && !(await sql`select 1 from chat.msg where id = ${reply} and conv_id = ${c.id}`).length) reply = 0;
  if (c.kind === 'ann') await chAnnSync(D, c, Number(c.owner) === 0 ? 0 : me.id);
  var m = await chPost(D, c, me.id, kind, text, file, reply, me.name);
  return { msg: m, cid: d.cid || '' };
};
CHAT_ROUTES['POST /api/chat/upload'] = async function (me, d, D) {   // رابط رفع مباشر لـ Supabase Storage (الملف مبيعديش على السيرفر)
  var c = await chMember(Number(d.conv), me.id);
  if (!chPerm(D.by[me.id]).media) fail('إرسال الصور والصوت والملفات مقفول لحسابك من الإدارة');
  if (c.kind === 'sys' || (c.kind === 'ann' && !(chMod(D.by[me.id]) && (Number(c.owner) === me.id || Number(c.owner) === 0))) || (c.kind === 'group' && !chSpeak(D, c, me.id))) fail('مينفعش تبعت هنا');
  var z = Number(d.size) || 0;
  if (z <= 0 || z > CHAT_MAX_FILE) fail('أقصى حجم للملف 15 ميجا');
  var ext = (String(d.name || '').match(/\.([a-z0-9]{1,6})$/i) || [, 'bin'])[1].toLowerCase();
  var path = 'c' + c.id + '/' + me.id + '/' + Date.now().toString(36) + randomBytes(6).toString('hex') + '.' + ext;
  await chBucket();
  var r = await chStorage('POST', '/object/upload/sign/' + CHAT_BUCKET + '/' + path, {});
  var k = chKeys(), u = String((r && (r.url || r.signedURL)) || '');
  if (!u) fail('مقدرناش نجهز رفع الملف');
  return { path: path, url: k.url + '/storage/v1' + (u.charAt(0) === '/' ? '' : '/') + u };
};
CHAT_ROUTES['POST /api/chat/read'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id), id = Number(d.id) || 0;
  var mx = (await sql`select coalesce(max(id), 0) as m from chat.msg where conv_id = ${c.id}`)[0].m;
  id = Math.min(id, Number(mx));
  if (id > Number(c.last_read)) {
    await sql`update chat.member set last_read = ${id} where conv_id = ${c.id} and user_id = ${me.id}`;
    if (c.kind === 'dm') await chEvent(D, (await chMembersOf(c.id)).filter(function (x) { return x !== me.id; }), 'r', { c: Number(c.id), u: me.id, r: id });
    else if (c.kind === 'group' || c.kind === 'ann') await chEvent(D, [Number(c.owner)].filter(function (x) { return x && x !== me.id; }), 'r', { c: Number(c.id), u: me.id, r: id });
  }
  await chEvent(D, [me.id], 'u', { c: Number(c.id), r: id });   // الأجهزة التانية لنفس الحساب تشيل علامة غير مقروء
  return { success: true };
};
CHAT_ROUTES['POST /api/chat/del'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id), id = Number(d.id);
  var r = await sql`select sender, file from chat.msg where id = ${id} and conv_id = ${c.id}`;
  if (!r.length) fail('الرسالة مش موجودة');
  if (Number(r[0].sender) !== me.id && !(c.kind === 'group' && (Number(c.owner) === me.id || chMod(D.by[me.id])))) fail('تقدر تمسح رسايلك بس');
  await sql`update chat.msg set kind = 'x', body = '', file = '' where id = ${id}`;
  if (r[0].file) { try { var p = JSON.parse(r[0].file).p; if (p) await later(chStorage('DELETE', '/object/' + CHAT_BUCKET, { prefixes: [p] })); } catch (e) {} }
  await chEvent(D, await chMembersOf(c.id), 'd', { c: Number(c.id), id: id });
  return { success: true };
};
CHAT_ROUTES['POST /api/chat/pin'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id), id = Number(d.id), on = !!d.on;
  if (c.kind === 'sys') fail('مينفعش');
  if ((c.kind === 'group' || c.kind === 'ann') && Number(c.owner) !== me.id && !chMod(D.by[me.id])) fail('صاحب الجروب والمشرفين بس اللي يثبّتوا');
  if (!(await sql`select 1 from chat.msg where id = ${id} and conv_id = ${c.id} and kind <> 'x'`).length) fail('الرسالة مش موجودة');
  var pins = []; try { pins = JSON.parse(c.pins || '[]'); } catch (e) {}
  pins = pins.filter(function (x) { return x !== id; });
  if (on) { pins.unshift(id); pins = pins.slice(0, 3); }
  await sql`update chat.conv set pins = ${JSON.stringify(pins)} where id = ${c.id}`;
  await chEvent(D, await chMembersOf(c.id), 'p', { c: Number(c.id), pins: pins });
  return { pins: pins };
};
// v41: تفاعل بالإيموجي (واحد لكل حساب على كل رسالة — نفس الإيموجي تاني = شيله)
var CH_EMO_RE = /^[\p{Extended_Pictographic}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}\u2600-\u27bf]{1,16}$/u;
CHAT_ROUTES['POST /api/chat/react'] = async function (me, d, D) {
  var c = await chMember(Number(d.conv), me.id), id = Number(d.id), e = String(d.e || '');
  if (c.kind === 'sys') fail('مينفعش');
  if (!(await sql`select 1 from chat.msg where id = ${id} and conv_id = ${c.id} and kind <> 'x'`).length) fail('الرسالة مش موجودة');
  if (e && !CH_EMO_RE.test(e)) fail('إيموجي غير صالح');
  var old = await sql`select e from chat.react where msg_id = ${id} and user_id = ${me.id}`;
  if (!e || (old.length && old[0].e === e)) await sql`delete from chat.react where msg_id = ${id} and user_id = ${me.id}`;
  else await sql`insert into chat.react (msg_id, user_id, e) values (${id}, ${me.id}, ${e}) on conflict (msg_id, user_id) do update set e = excluded.e, at = now()`;
  var rx = await sql`select user_id, e from chat.react where msg_id = ${id}`, o = { c: {}, who: {} };
  rx.forEach(function (r) { o.c[r.e] = (o.c[r.e] || 0) + 1; (o.who[r.e] = o.who[r.e] || []).push(D.by[r.user_id] ? D.by[r.user_id].name : '—'); });
  var mine = (rx.find(function (r) { return Number(r.user_id) === me.id; }) || {}).e || '';
  await chEvent(D, (await chMembersOf(c.id)).filter(function (x) { return x !== me.id; }), 'x', { c: Number(c.id), id: id, rx: { c: o.c, who: o.who } });
  return { rx: { c: o.c, who: o.who, me: mine } };
};
// v41: رسالة ترحيب تلقائية لأي حساب جديد: في الإعلام العام (للكل) + في الإعلام التشغيلي بتاعه
var CH_WELCOME = [];
async function chatWelcome(list) {
  if (!list || !list.length) return;
  await chKey();
  var D = chDir(await chUsers(), await chOrg()), c = await chPub(D);
  var nm = function (x) { return x.name + (x.position ? ' (' + x.position + ')' : ''); };
  var pubTxt = list.length === 1 ? '🎉 أهلاً بـ ' + nm(list[0]) + ' في فريق أباتشي! نورتنا 👋'
    : '🎉 أهلاً بـ ' + list.length + ' زملاء جداد في فريق أباتشي: ' + list.slice(0, 40).map(nm).join('، ') + (list.length > 40 ? ' …' : '') + ' — نورتونا 👋';
  await chPost(D, c, 0, 'n', pubTxt, null, 0);
  var t = {};
  list.forEach(function (x) { t[x.id] = 'أهلاً بيك يا ' + String(x.name || '').split(' ')[0] + ' 👋\nحسابك على أبلكيشن أباتشي جاهز.\n• هنا في «الإعلام التشغيلي» هيوصلك أي تنبيه تلقائي يخصك.\n• «الإعلام العام» فيه إعلانات الإدارة لكل الشركة.\n• تقدر تكلّم أي زميل من الشات، وترفع صورتك من «فريق العمل».\nبالتوفيق 🌟'; });
  await chatNotify(t);
}
CHAT_ROUTES['POST /api/chat/mute'] = async function (me, d) {
  var c = await chMember(Number(d.conv), me.id);
  await sql`update chat.member set muted = ${!!d.on} where conv_id = ${c.id} and user_id = ${me.id}`;
  return { muted: !!d.on };
};
CHAT_ROUTES['POST /api/chat/push/sub'] = async function (me, d) {
  var ep = String(d.endpoint || ''), host = '';
  try { var u = new URL(ep); if (u.protocol !== 'https:') fail('x'); host = u.hostname; } catch (e) { fail('رابط إشعارات غير صالح'); }
  if (!PUSH_HOSTS.test(host)) fail('خدمة الإشعارات دي مش مدعومة');
  if (unb64u(d.p256dh).length !== 65 || unb64u(d.auth).length < 16) fail('اشتراك إشعارات غير صالح');
  await sql`insert into chat.push (endpoint, user_id, p256dh, auth, ua) values (${ep}, ${me.id}, ${String(d.p256dh)}, ${String(d.auth)}, ${String(d.ua || '').slice(0, 60)})
    on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, ua = excluded.ua`;
  // مفيش أكتر من 6 أجهزة للحساب
  await sql`delete from chat.push where user_id = ${me.id} and endpoint not in (select endpoint from chat.push where user_id = ${me.id} order by created_at desc limit 6)`;
  return { success: true };
};
CHAT_ROUTES['POST /api/chat/push/unsub'] = async function (me, d) {
  await sql`delete from chat.push where endpoint = ${String(d.endpoint || '')} and user_id = ${me.id}`;
  return { success: true };
};
CHAT_ROUTES['GET /api/chat/poll'] = async function (me) {
  var r = await sql`select coalesce(max(x.id), 0) as last, count(*) filter (where x.id > m.last_read and x.sender <> ${me.id} and not m.muted)::int as unread
    from chat.member m join chat.msg x on x.conv_id = m.conv_id where m.user_id = ${me.id}`;
  return { last: Number(r[0].last), unread: Number(r[0].unread) };
};
CHAT_ROUTES['POST /api/chat/seen'] = async function () { return { success: true }; };

/* ---------- لوحة الشات للمدير: الصلاحيات + سجل الجروبات + مين بيكلّم مين + آخر ظهور — من غير أي محتوى ---------- */
CHAT_ROUTES['GET /api/chat/admin'] = async function (me, d, D) {
  if (me.role !== 'admin') fail('صلاحية المدير فقط');
  var seen = {}; (await sql`select user_id, at, dev from chat.seen`).forEach(function (r) { seen[r.user_id] = { at: new Date(r.at).getTime(), dev: r.dev }; });
  var pushN = {}; (await sql`select user_id, count(*)::int as n from chat.push group by user_id`).forEach(function (r) { pushN[r.user_id] = r.n; });
  var sent = {}; (await sql`select sender, count(*)::int as n from chat.msg where sender > 0 and created_at > now() - interval '24 hours' group by sender`).forEach(function (r) { sent[r.sender] = r.n; });
  var users = Object.keys(D.by).map(function (id) { var u = D.by[id]; return { id: u.id, n: u.name, un: u.username, s: chSub(u), r: u.role, perm: chPerm(u), flags: u.flags || {},
    ls: seen[id] ? seen[id].at : 0, dev: seen[id] ? seen[id].dev : '', push: pushN[id] || 0, sent24: sent[id] || 0, contacts: Object.keys(D.contacts[id] || {}).length, under: (D.under[id] || []).length }; });
  var groups = (await sql`select c.id, c.kind, c.title, c.owner, c.created_at, c.last_at, (select count(*)::int from chat.member m where m.conv_id = c.id) as n,
      (select count(*)::int from chat.msg x where x.conv_id = c.id) as msgs, (select array_agg(m.user_id) from chat.member m where m.conv_id = c.id) as mem
    from chat.conv c where c.kind in ('group', 'ann') order by c.created_at desc limit 500`).map(function (r) {
    return { id: Number(r.id), k: r.kind, t: r.kind === 'ann' ? 'إعلانات ' + (D.by[r.owner] ? D.by[r.owner].name : '') : r.title, o: Number(r.owner), on: D.by[r.owner] ? D.by[r.owner].name : '—',
      at: new Date(r.created_at).getTime(), last: new Date(r.last_at).getTime(), n: Number(r.n), msgs: Number(r.msgs),
      mem: (r.mem || []).map(Number).map(function (id) { return D.by[id] ? D.by[id].name : '#' + id; }) };
  });
  // مين بيكلّم مين (آخر 24 ساعة): الأطراف وعدد الرسايل ووقت آخر رسالة بس
  var talks = (await sql`select c.id, c.kind, c.title, c.owner, count(x.id)::int as n, max(x.created_at) as last, array_agg(distinct x.sender) as senders,
      (select array_agg(m.user_id) from chat.member m where m.conv_id = c.id) as mem
    from chat.msg x join chat.conv c on c.id = x.conv_id where x.created_at > now() - interval '24 hours' and x.sender > 0 group by c.id order by max(x.created_at) desc limit 300`).map(function (r) {
    var nm = function (id) { return D.by[id] ? D.by[id].name : '#' + id; };
    return { id: Number(r.id), k: r.kind, t: r.kind === 'dm' ? (r.mem || []).map(Number).map(nm).join(' ⇄ ') : (r.kind === 'ann' ? 'إعلانات ' + nm(r.owner) : r.title),
      n: Number(r.n), last: new Date(r.last).getTime(), who: (r.senders || []).map(Number).map(nm), mn: (r.mem || []).length };
  });
  var log = (await sql`select at, by_id, action, conv_id, details from chat.log order by n desc limit 300`).map(function (r) {
    var det = {}; try { det = JSON.parse(r.details); } catch (e) {}
    var nm = function (id) { return D.by[id] ? D.by[id].name : '#' + id; };
    var txt = det.title ? '«' + det.title + '»' : '';
    if (Array.isArray(det.members)) txt += ' — ' + det.members.length + ' عضو';
    else if (typeof det.members === 'number') txt += ' — ' + det.members + ' عضو';
    if (det.add && det.add.length) txt += ' — ضاف: ' + det.add.map(nm).join('، ');
    if (det.remove && det.remove.length) txt += ' — شال: ' + det.remove.map(nm).join('، ');
    if (det.user) txt += ' — ' + nm(det.user);
    return { at: new Date(r.at).getTime(), by: nm(r.by_id), a: r.action, c: Number(r.conv_id), d: txt.trim() };
  });
  var st = (await sql`select (select count(*)::int from chat.msg) as msgs, (select count(*)::int from chat.msg where file <> '') as files,
      (select count(*)::int from chat.conv where kind = 'group') as groups, (select count(*)::int from chat.push) as push,
      (select coalesce(pg_total_relation_size('chat.msg'), 0))::bigint as bytes`)[0];
  var k = chKeys();
  return { users: users, groups: groups, talks: talks, log: log, flags: CH_FLAGS, days: CHAT_DAYS,
    stats: { msgs: st.msgs, files: st.files, groups: st.groups, push: st.push, bytes: Number(st.bytes) },
    health: { realtime: !!(k.url && k.anon && k.svc), storage: !!(k.url && k.svc) } };
};
CHAT_ROUTES['POST /api/chat/admin/perm'] = async function (me, d, D) {
  if (me.role !== 'admin') fail('صلاحية المدير فقط');
  var ids = (Array.isArray(d.users) ? d.users : [d.user]).map(Number).filter(function (id) { return D.by[id] && D.by[id].role !== 'admin'; });
  if (!ids.length) fail('اختار حساب');
  var set = {}; CH_FLAGS.forEach(function (k) { if (d.flags && typeof d.flags[k] === 'boolean') set[k] = d.flags[k]; });
  for (var i = 0; i < ids.length; i++) {
    var f = Object.assign({}, D.by[ids[i]].flags || {}, set);
    if (d.reset) f = {};
    await sql`insert into chat.perm (user_id, flags) values (${ids[i]}, ${JSON.stringify(f)}) on conflict (user_id) do update set flags = excluded.flags`;
  }
  await chLog(me.id, d.reset ? 'رجّع صلاحيات الشات للافتراضي' : 'تعديل صلاحيات الشات', 0, { title: ids.length === 1 ? D.by[ids[0]].name : ids.length + ' حساب', flags: set });
  CH.dir = null;
  return { success: true, n: ids.length };
};
CHAT_ROUTES['POST /api/chat/admin/drop'] = async function (me, d, D) {
  if (me.role !== 'admin') fail('صلاحية المدير فقط');
  var r = await sql`select id, kind, title from chat.conv where id = ${Number(d.conv)} and kind in ('group', 'ann')`;
  if (!r.length) fail('الجروب مش موجود');
  var mem = await chMembersOf(r[0].id);
  await chLog(me.id, 'المدير مسح جروب', r[0].id, { title: r[0].title || 'إعلانات', members: mem.length });
  await chDropConv(r[0].id);
  await chEvent(D, mem, 'c', { c: Number(r[0].id), gone: 1 });
  return { success: true };
};
CHAT_ROUTES['POST /api/chat/admin/clean'] = async function (me) {
  if (me.role !== 'admin') fail('صلاحية المدير فقط');
  return await chClean(true);
};

async function chatHandle(req) {
  await ensureSchema();
  var method = String(req.method || '').toUpperCase(), path = String(req.path || '').split('?')[0], key = method + ' ' + path;
  var fn = CHAT_ROUTES[key];
  if (!fn) fail('غير موجود');
  var me = await chAuth(req.token);
  if (me && me.role === 'kiosk') fail('حساب شاشة الفرع بيعرض كود الحضور بس');   // v47.2
  rcTickMaybe();
  await chKey();
  var sig0 = CH.dirSig, D = chDir(await chUsers(), await chOrg());
  if (CH.dirSig !== sig0 || !CH.modSync) {   // v41: أي مدير/محرر جديد بيدخل كل الجروبات لوحده
    var mods = chMods(D);
    if (mods.length) await sql`insert into chat.member (conv_id, user_id) select c.id, x from chat.conv c cross join unnest(${mods}::int[]) as x where c.kind = 'group' on conflict do nothing`;
    try { await chPub(D); } catch (e) { console.error('pub', e); }   // الإعلام العام: أي حساب جديد بيدخله لوحده
    CH.modSync = 1;
  }
  if (!D.by[me.id]) fail(NOT_LOGGED);
  var P = chPerm(D.by[me.id]);
  if (!P.on && !/^(GET \/api\/chat\/(boot|admin|poll))$/.test(key) && !/^POST \/api\/chat\/(push|admin)/.test(key)) fail('الشات مقفول لحسابك من الإدارة');
  chSeen(me.id, req.data && req.data.dev);
  if (Date.now() - CH.cleanAt > 3600 * 1000) later(chClean(false));
  return fn(me, req.data || {}, D);
}

/* ---------- تنبيه السحبة: أول ما سحبة جديدة تترفع، كل مسؤول يوصله أداء ناسه + المناديب اللي مش متسجلين ---------- */
async function chatReportAlert(me, d) {
  var dates = (Array.isArray(d.dates) ? d.dates : []).map(String).filter(function (x) { return DATE_RE.test(x); }).sort();
  if (!dates.length) return { sent: 0 };
  var date = dates[dates.length - 1], month = date.slice(0, 7), p = props();
  if (p.getProperty('chat:rep:' + date) && !d.force) return { sent: 0, dup: true };
  await preMonth(month);
  var D0 = mtMonthData(month), C = mtCompute(month);
  var r1 = function (x) { return Math.round(x * 10) / 10; }, fmt = function (x) { return r1(x).toLocaleString('en-US'); };
  var dayH = function (id) { return (D0.hrs[id] || {})[date] || 0; };
  var worked = Object.keys(D0.hrs).filter(function (id) { return dayH(id) > 0; });
  var LEFT = /left|resign|ترك|مستقيل|موقوف|استقال|منتهي/i;
  var users = readUsers(), texts = {};
  var line = function (ids) { return ids.map(function (id) { return (String((D0.info[id] || {}).name || id).split(/\s+/).slice(0, 2).join(' ')) + ' (' + fmt(dayH(id)) + ')'; }).join('، '); };
  var block = function (ids, regIds) {
    var w = ids.filter(function (id) { return dayH(id) > 0; }).sort(function (a, b) { return dayH(b) - dayH(a); });
    if (!w.length && !regIds.length) return '';
    var h = w.reduce(function (s, id) { return s + dayH(id); }, 0), mh = 0;
    ids.forEach(function (id) { var e = D0.hrs[id] || {}; Object.keys(e).forEach(function (dt) { mh += e[dt]; }); });
    var idle = regIds.filter(function (id) { var inf = D0.info[id] || {}; return !(dayH(id) > 0) && !LEFT.test(String(inf.status || '')); });
    var t = '👥 اشتغل ' + w.length + ' مندوب — ' + fmt(h) + ' ساعة' + (w.length ? ' (متوسط ' + fmt(h / w.length) + ')' : '');
    var k = Math.min(3, Math.floor(w.length / 2));   // الأعلى والأقل من غير تكرار
    if (w.length >= 2) t += '\n⬆️ الأعلى: ' + line(w.slice(0, k)) + '\n⬇️ الأقل: ' + line(w.slice(-k).reverse());
    if (idle.length) t += '\n⏸️ مسجّلين عندك ومشتغلوش: ' + idle.length;
    t += '\n📅 إجمالي الشهر لحد دلوقتي: ' + fmt(mh) + ' ساعة';
    return t;
  };
  var head = '📊 سحبة يوم ' + date + '\n';
  var unreg = worked.filter(function (id) { return !(D0.info[id] || {}).reg; });
  var unregTxt = unreg.length ? '\n⚠️ في السحبة ومش متسجلين في إدارة طلبات: ' + unreg.length + ' مندوب\n' + unreg.slice(0, 25).join('، ') + (unreg.length > 25 ? ' …' : '') : '\n✅ كل مناديب السحبة متسجلين';
  if (!worked.length) return { sent: 0, empty: true };
  p.setProperty('chat:rep:' + date, new Date().toISOString());
  var all = Object.keys(D0.hrs), allReg = Object.keys(D0.info).filter(function (id) { return D0.info[id].reg; });
  users.forEach(function (u) {
    if (u.role !== 'viewer' || u.scopeType === 'ops' || u.scopeType === 'perf') { texts[u.id] = head + block(all, allReg) + unregTxt; return; }
    var allow = scopeAllow(u, C.rows), ids = Object.keys(allow);
    if (!ids.length) return;
    var regs = ids.filter(function (id) { return (D0.info[id] || {}).reg; });
    var b = block(ids, regs);
    if (b) texts[u.id] = head + b;
  });
  var n = await chatNotify(texts);
  return { sent: n, date: date };
}

/* =====================================================================================
 * v38: نظام الاستقطاب (التسويق) — نظام منفصل بواجهته (/recruit)، بس نفس قاعدة البيانات ونفس الحسابات ونفس الشات
 *  - المرشحين في جدول لوحده apache.rc_cand (صف لكل مرشح) عشان يكبر سنين من غير ما يتقل
 *  - السجلات (المسوقين / التحضير / التواصل / مسؤول التسويق) في kv: rcStaff — والبونص لكل زون في rcSettings — والتارجت في rcTargets
 *  - المراحل: att (الحضور) ← ps1 (بري سكريننج حضور) ← ho (التسليمات) ← ps2 (بري سكريننج استلام) ← done (اتعيّن ومستني ID) ← linked (اتربط بإيدي طلبات)
 *              4 أيام غياب = frz (الفريز)
 *  - الرسايل التلقائية بتروح «تنبيهات السيستم» في الشات (chatNotify) وفيها أزرار حضر / محضرش / استلم
 * ===================================================================================== */
var RC_SQL = `
create table if not exists apache.rc_cand (id bigserial primary key, stage text not null, nid text not null default '', phone text not null default '',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), done_on date, data jsonb not null);
create index if not exists rc_cand_stage_idx on apache.rc_cand (stage);
create index if not exists rc_cand_nid_idx on apache.rc_cand (nid);
create index if not exists rc_cand_done_idx on apache.rc_cand (done_on);
alter table apache.rc_cand enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on apache.rc_cand from anon, authenticated'; end if;
end $$;
`;
var RC_SUB = { rcMgr: 'mgr', rcMk: 'mk', rcPrep: 'prep', rcComm: 'comm' };
var RC_SUB_OF = { mgr: 'rcMgr', mk: 'rcMk', prep: 'rcPrep', comm: 'rcComm' };
var RC_SUB_LBL = { rcMgr: 'مسؤول التسويق', rcMk: 'مسوّق', rcPrep: 'مسؤول التحضير', rcComm: 'مسؤول التواصل' };
var RC_STAFF_T = { mk: 'مسوّق', prep: 'مسؤول تحضير', comm: 'مسؤول تواصل', mgr: 'مسؤول تسويق' };
var RC_REF_LBL = { mk: 'المسوّق', supervisor: 'مشرف', office: 'مكتب 4PL', areaManager: 'مدير مقر' };
var RC_STAGE_LBL = { att: 'مرحلة الحضور', ps1: 'مكالمة تأكيد 1', ho: 'الاستلام (عند المشرف)', ps2: 'مكالمة تأكيد 2', done: 'مرحلة التعيين — مستني ربط ID', linked: 'اتعيّن واتربط بإيدي', frz: 'الفريز' };
var RC_STAGES = Object.keys(RC_STAGE_LBL);
var RC_ITEMS = ['البوتش', 'التيشيرت', 'الجاكيت', 'الخوذة'];
var RC_MAX_MISS = 4;
var RC_ENT = { supervisor: 1, office: 1, areaManager: 1 };
var RC_TGT_T = { mk: 1, supervisor: 1, office: 1, areaManager: 1 };
var RC_OUT = [];          // رسايل الطلب الحالي (بتتبعت بعد الحفظ)
var RC_TICK = 0, RC_CRON = 0;
var RC_LINK_BASE = 'https://apache-system.vercel.app/recruit/';

/* ---------- أدوات ---------- */
function rcT(v, max) { return String(v == null ? '' : v).replace(/[٠-٩]/g, function (d) { return d.charCodeAt(0) - 0x0660; }).replace(/[۰-۹]/g, function (d) { return d.charCodeAt(0) - 0x06F0; }).replace(/\s+/g, ' ').trim().slice(0, max || 300); }
function rcToday() { return cairoDate(new Date(), true); }
function rcAddDays(d, n) { var t = Date.parse(d + 'T12:00:00Z'); return new Date(t + n * 86400000).toISOString().slice(0, 10); }
function rcDays(a, b) { return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000); }
function rcIsDate(d) { if (!DATE_RE.test(String(d))) return false; var t = new Date(d + 'T12:00:00Z'); return isFinite(t) && t.toISOString().slice(0, 10) === d; }
function rcNowTxt() { return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()); }
function rcHour() { return Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(new Date())) % 24; }
function rcStaffList() { var l = colRead('rcStaff'); return Array.isArray(l) ? l.filter(isPlain) : []; }
function rcSettings() { var s = colRead('rcSettings'); return isPlain(s) ? s : {}; }
function rcTargetsAll() { var l = colRead('rcTargets'); return Array.isArray(l) ? l.filter(isPlain) : []; }
function rcPhone(v) {
  var d = rcT(v).replace(/\D/g, '');
  if (!d) return '';
  if (d.indexOf('0020') === 0) d = d.slice(4); else if (d.indexOf('20') === 0 && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.charAt(0) === '1') d = '0' + d;
  return d;
}
var RC_GOV = { '01': 1, '02': 1, '03': 1, '04': 1, '11': 1, '12': 1, '13': 1, '14': 1, '15': 1, '16': 1, '17': 1, '18': 1, '19': 1, '21': 1, '22': 1, '23': 1, '24': 1, '25': 1, '26': 1, '27': 1, '28': 1, '29': 1, '31': 1, '32': 1, '33': 1, '34': 1, '35': 1, '88': 1 };
// الرقم القومي المصري: [2/3] سنة شهر يوم (6) + كود المحافظة (2) + 4 + رقم تحقق — بيرجّع تاريخ الميلاد أو رسالة الغلط
function rcNid(v) {
  var d = rcT(v).replace(/\D/g, '');
  if (!/^[23]\d{13}$/.test(d)) return { err: 'الرقم القومي لازم يبقى 14 رقم ويبدأ بـ 2 أو 3' };
  var y = (d.charAt(0) === '2' ? 1900 : 2000) + Number(d.slice(1, 3)), bd = y + '-' + d.slice(3, 5) + '-' + d.slice(5, 7);
  if (!rcIsDate(bd)) return { err: 'تاريخ الميلاد اللي في الرقم القومي مش صحيح (اتأكد من الأرقام)' };
  if (!RC_GOV[d.slice(7, 9)]) return { err: 'كود المحافظة في الرقم القومي مش صحيح (الرقمين 8 و9)' };
  var age = rcDays(bd, rcToday()) / 365.25;
  if (age < 18) return { err: 'السن أقل من 18 سنة (حسب الرقم القومي)' };
  if (age > 65) return { err: 'السن أكبر من 65 سنة (حسب الرقم القومي) — اتأكد من الرقم' };
  return { v: d, birth: bd, age: Math.floor(age), male: Number(d.charAt(12)) % 2 === 1 };
}
function rcOrg() {
  var units = orgUnits(), out = { zones: [], hubs: [], sups: [], offices: [], ams: [] }, seenAm = {};
  units.forEach(function (u) {
    var nm = String(u.name || '').trim(); if (!nm) return;
    if (u.type === 'hub') { out.hubs.push({ name: nm, manager: String(u.manager || '').trim(), gov: String(u.governorate || '').trim() });
      var m = String(u.manager || '').trim(); if (m && !seenAm[nkey(m, 'areaManager')]) { seenAm[nkey(m, 'areaManager')] = 1; out.ams.push(m); } }
    else if (u.type === 'zone') out.zones.push({ name: nm, hub: String(u.hub || '').trim() });
    else if (u.type === 'supervisor') out.sups.push({ name: nm, zones: splitList(u.zones) });
    else if (u.type === 'office') out.offices.push({ name: nm, zones: splitList(u.zones), manager: String(u.manager || '').trim() });
  });
  var hk = {}; out.hubs.forEach(function (h) { hk[nkey(h.name, 'hub')] = h; });
  out.zones.forEach(function (z) { var h = hk[nkey(z.hub, 'hub')]; z.hubMgr = h ? h.manager : ''; z.gov = h ? h.gov : ''; if (h) z.hub = h.name; });
  return out;
}
function rcFindName(list, name, field) { var k = nkey(name, field); return list.filter(function (x) { return nkey(typeof x === 'string' ? x : x.name, field) === k; })[0]; }

/* ---------- مين الحساب ده في الاستقطاب ---------- */
function rcWho(me) {
  if (me.role === 'admin') return { r: 'admin', name: me.fullName || me.username };
  if (me.role === 'recruit') {
    var r = RC_SUB[me.scopeType]; if (!r) return { r: null };
    var st = rcStaffList().filter(function (x) { return x.type === r && nkey(x.name) === nkey(me.scopeName); })[0] || null;
    if (r !== 'mgr' && !st) return { r: null, why: 'حسابك مش مربوط باسم في سجلات الاستقطاب (ممكن الاسم اتمسح) — كلّم المدير' };
    return { r: r, staff: st, name: st ? st.name : me.scopeName };
  }
  if (me.role === 'viewer' && RC_ENT[me.scopeType] && me.scopeName && me.scopeName !== ALL_SCOPE) {
    var en = splitScope(me.scopeName), ez = [];
    if (me.scopeType === 'supervisor' || me.scopeType === 'office') orgUnits().forEach(function (u) { if (u.type === me.scopeType && en.some(function (n) { return nkey(n, me.scopeType) === nkey(u.name, me.scopeType); })) splitList(u.zones).forEach(function (z) { ez.push(nkey(z, 'zone')); }); });
    return { r: 'ent', type: me.scopeType, names: en, name: me.scopeName, zones: ez };   // v48: zones = الزونات اللي ماسكها (عشان يأكد الاستلام)
  }
  // v41: محرر النظام = زي مسؤول التسويق في كل حاجة (من غير حسابات الاستقطاب، دي للمدير)
  if (me.role === 'user') return { r: 'mgr', ed: 1, name: me.fullName || me.username, lbl: 'محرر النظام' };
  // v41: مخصص: المرشحين (rcCand) / الأداء والتارجت (rcPerf) / السجلات والإعدادات (rcCfg)
  if (me.role === 'custom') {
    var cp = permsOf(me); if (!RC_SECS.some(function (k) { return cp[k]; })) return { r: null };
    return { r: cp.rcCand === 'e' ? 'mgr' : 'cv', cust: cp, name: me.fullName || me.username, lbl: me.position || 'صلاحيات مخصصة' };
  }
  return { r: null };
}
var rcBoss = function (W) { return W.r === 'admin' || W.r === 'mgr'; };
function rcCfgOk(W) { return W.r === 'admin' || (W.r === 'mgr' && !W.cust) || !!(W.cust && W.cust.rcCfg === 'e'); }
function rcTgtOk(W, write) { return W.r === 'admin' || (W.r === 'mgr' && !W.cust) || !!(W.cust && (write ? W.cust.rcPerf === 'e' : W.cust.rcPerf)); }
function rcPagesOf(W) {   // v41: الصفحات اللي تظهر للحساب المخصص
  if (!W.cust) return null;
  var p = W.cust, o = [];
  if (p.rcCand) o.push('home.html', 'cands.html');
  if (p.rcCand || p.rcPerf) o.push('perf.html');
  if (p.rcPerf) o.push('targets.html');
  if (p.rcCfg) o.push('staff.html');
  return o;
}

/* ---------- المستلمين للرسايل ---------- */
// ctx = { users, staff } (بيتبعت من الطلب أو من المراجعة اليومية)
function rcUsersOf(ctx, sub, names) {
  var keys = names ? names.map(function (n) { return nkey(n); }) : null;
  return ctx.users.filter(function (u) { return u.role === 'recruit' && RC_SUB[u.scopeType] === sub && (!keys || keys.indexOf(nkey(u.scopeName)) >= 0); }).map(function (u) { return Number(u.id); });
}
function rcPrepFor(ctx, hub) {
  var hk = nkey(hub, 'hub');
  var names = ctx.staff.filter(function (x) { return x.type === 'prep' && splitList(x.hubs).some(function (h) { return nkey(h, 'hub') === hk; }); }).map(function (x) { return x.name; });
  return names.length ? rcUsersOf(ctx, 'prep', names) : [];
}
// v48: المشرف (أو المكتب) الماسك زون المرشح — هو اللي بيأكد الاستلام
function rcZoneUnits(units, zone) {
  var zk = nkey(zone, 'zone');
  return (units || []).filter(function (u) { return isPlain(u) && (u.type === 'supervisor' || u.type === 'office') && splitList(u.zones).some(function (z) { return nkey(z, 'zone') === zk; }); })
    .map(function (u) { return { type: u.type, name: String(u.name || '').trim() }; });
}
function rcHoUsers(ctx, c) {
  var us = rcZoneUnits(ctx.units, c.zone); if (!us.length) return [];
  return ctx.users.filter(function (u) { return u.role === 'viewer' && (u.scopeType === 'supervisor' || u.scopeType === 'office') && splitScope(u.scopeName).some(function (n) { return us.some(function (x) { return x.type === u.scopeType && nkey(x.name, x.type) === nkey(n, x.type); }); }); })
    .map(function (u) { return Number(u.id); });
}
function rcHoTo(ctx, c) { var s = rcHoUsers(ctx, c); if (s.length) return s; var p = rcPrepFor(ctx, c.hub); return p.length ? p : rcMgrs(ctx); }
function rcHoNames(ctx, c) { return rcZoneUnits(ctx.units, c.zone).map(function (x) { return (x.type === 'office' ? 'مكتب ' : '') + x.name; }).join('، '); }
function rcZoneOf(W, c) { return W.r === 'ent' && Array.isArray(W.zones) && W.zones.indexOf(nkey(c.zone, 'zone')) >= 0; }
function rcMgrs(ctx) {
  var m = rcUsersOf(ctx, 'mgr');
  return m.length ? m : ctx.users.filter(function (u) { return u.role === 'admin'; }).map(function (u) { return Number(u.id); });
}
function rcMkUser(ctx, c) {
  var st = ctx.staff.filter(function (x) { return x.type === 'mk' && String(x.id) === String(c.mkId); })[0];
  return st ? rcUsersOf(ctx, 'mk', [st.name]) : [];
}
function rcPush(out, ids, text) { ids = (ids || []).filter(function (id, i, a) { return id && a.indexOf(id) === i; }); if (ids.length && text) out.push({ ids: ids, text: text }); }
async function rcSend(list) {
  for (var i = 0; i < list.length; i++) {
    var t = {}; list[i].ids.forEach(function (id) { t[id] = list[i].text; });
    try { await chatNotify(t); } catch (e) { console.error('rc notify', e); }
  }
}

/* ---------- نص الرسالة ---------- */
function rcRefTxt(c) { return (RC_REF_LBL[c.refType] || '') + (c.refType === 'mk' ? ' — ' + (c.mkName || '') : c.refName ? ' — ' + c.refName : ''); }
function rcCard(c) {
  var L = [];
  L.push('👤 ' + c.nameAr + (c.nameEn ? ' (' + c.nameEn + ')' : ''));
  L.push('🪪 الرقم القومي: ' + c.nid);
  L.push('📞 ' + c.phone + (c.phone2 ? ' — بديل: ' + c.phone2 : ''));
  L.push('🏠 السكن: ' + c.addr);
  L.push('📄 عنوان البطاقة: ' + c.nidAddr);
  L.push('📍 الزون: ' + c.zone + ' — المقر: ' + (c.hub || '—') + (c.hubMgr ? ' — مدير المقر: ' + c.hubMgr : ''));
  L.push('🤝 الترشيح: ' + rcRefTxt(c));
  L.push('🎁 بونص المندوب: ' + (c.bonus ? 'نعم — ' + c.bonusAmt + ' ج' : 'لا'));
  L.push('⏱️ الساعات اليومية المتفق عليها: ' + c.hours);
  if (c.mkName && c.refType !== 'mk') L.push('🧑‍💼 المسوّق: ' + c.mkName + (c.shift ? ' (' + c.shift + ')' : ''));
  if (c.notes) L.push('📝 ملاحظات: ' + c.notes);
  return L.join('\n');
}
function rcShort(c) { return c.nameAr + ' — ' + c.phone + ' — ' + c.zone; }
function rcLog(c, by, t) { c.log = Array.isArray(c.log) ? c.log : []; c.log.push({ at: new Date().toISOString(), by: by, t: t }); if (c.log.length > 60) c.log = c.log.slice(-60); }

/* ---------- الجدول ---------- */
function rcRow(r) { var c = JSON.parse(r.d); c.id = Number(r.id); c.stage = r.stage; return c; }
async function rcGet(id, lock) {
  id = Number(id); if (!(id > 0)) fail('مرشح غير معروف');
  var r = lock ? await S.db`select id, stage, data::text as d from apache.rc_cand where id = ${id} for update` : await S.db`select id, stage, data::text as d from apache.rc_cand where id = ${id}`;
  if (!r.length) fail('المرشح ده مش موجود (ممكن يكون اتمسح) — حدّث الصفحة');
  return rcRow(r[0]);
}
async function rcPut(c) {
  var o = {}; Object.keys(c).forEach(function (k) { if (k !== 'id') o[k] = c[k]; });
  var txt = JSON.stringify(o);
  await S.db`update apache.rc_cand set stage = ${c.stage}, nid = ${c.nid || ''}, phone = ${c.phone || ''}, done_on = ${c.doneOn || null}, updated_at = now(), data = ${txt}::text::jsonb where id = ${c.id}`;
}
function rcCanSee(W, c) {
  if (W.r === 'admin' || W.r === 'mgr' || W.r === 'comm' || W.r === 'cv') return true;
  if (W.r === 'mk') return String(c.mkId) === String(W.staff.id);
  if (W.r === 'prep') { var hk = nkey(c.hub, 'hub'); return splitList(W.staff.hubs).some(function (h) { return nkey(h, 'hub') === hk; }); }
  if (W.r === 'ent') return (c.refType === W.type && W.names.some(function (n) { return nkey(n, W.type) === nkey(c.refName, W.type); })) || (c.stage === 'ho' && rcZoneOf(W, c));
  return false;
}
function rcPublic(W, c) {
  if (W.r !== 'ent') return c;
  if (c.stage === 'ho' && rcZoneOf(W, c)) return { id: c.id, stage: c.stage, nameAr: c.nameAr, nameEn: c.nameEn, phone: c.phone, zone: c.zone, hub: c.hub, refType: c.refType, refName: c.refName, lec: c.lec, createdOn: c.createdOn, hoAt: c.hoAt, items: c.items, hoMiss: c.hoMiss, myHo: 1 };
  return { id: c.id, stage: c.stage, nameAr: c.nameAr, nameEn: c.nameEn, zone: c.zone, hub: c.hub, refType: c.refType, refName: c.refName, lec: c.lec, createdOn: c.createdOn, doneOn: c.doneOn, linkedId: c.linkedId, miss: c.miss };
}

/* ---------- تنظيف بيانات المرشح والتأكد منها ---------- */
var RC_AR_RE = /^[ء-ي٠-٩ ]+$/, RC_EN_RE = /^[A-Za-z][A-Za-z .'-]*$/;
function rcClean(W, x, old) {
  x = isPlain(x) ? x : {};
  var today = rcToday(), c = old ? JSON.parse(JSON.stringify(old)) : {};
  var lec = rcT(x.lec, 10);
  if (!rcIsDate(lec)) fail('اختار تاريخ المحاضرة');
  if (!old || lec !== old.lec) {
    if (rcDays(today, lec) > 60) fail('تاريخ المحاضرة بعيد أوي (أكتر من شهرين)');
    if (rcDays(lec, today) > 7) fail('تاريخ المحاضرة فات عليه أكتر من أسبوع — اختار تاريخ المحاضرة الجاية');
  }
  var nameAr = rcT(x.nameAr, 120).replace(/[ـ]/g, '');
  if (!nameAr) fail('اكتب اسم المندوب بالعربي');
  if (!RC_AR_RE.test(nameAr)) fail('اسم المندوب بالعربي لازم يبقى حروف عربي بس');
  if (nameAr.split(' ').length < 3) fail('اكتب اسم المندوب ثلاثي على الأقل (زي البطاقة)');
  var nameEn = rcT(x.nameEn, 120).replace(/\b([a-z])/g, function (m) { return m.toUpperCase(); });
  if (!nameEn) fail('الاسم بالإنجليزي فاضي');
  if (!RC_EN_RE.test(nameEn)) fail('الاسم بالإنجليزي لازم يبقى حروف إنجليزي بس');
  if (nameEn.split(' ').length < 3) fail('الاسم بالإنجليزي لازم يبقى ثلاثي على الأقل');
  var n = rcNid(x.nid); if (n.err) fail(n.err);
  var phone = rcPhone(x.phone), phone2 = rcPhone(x.phone2);
  if (!/^01[0125]\d{8}$/.test(phone)) fail('رقم التليفون لازم يبقى 11 رقم ويبدأ بـ 010 أو 011 أو 012 أو 015');
  if (phone2 && !/^01[0125]\d{8}$/.test(phone2)) fail('الرقم البديل لازم يبقى 11 رقم ويبدأ بـ 010 أو 011 أو 012 أو 015 (أو سيبه فاضي)');
  if (phone2 && phone2 === phone) fail('الرقم البديل نفس رقم التليفون — اكتب رقم تاني أو سيبه فاضي');
  var addr = rcT(x.addr, 250), nidAddr = rcT(x.nidAddr, 250);
  if (addr.length < 5) fail('اكتب عنوان محل الإقامة بالتفصيل');
  if (nidAddr.length < 5) fail('اكتب العنوان المسجل في البطاقة');
  var org = rcOrg(), z = rcFindName(org.zones, x.zone, 'zone');
  if (!z) fail('اختار الزون من القايمة');
  if (!z.hub) fail('الزون «' + z.name + '» مش مربوط بمقر في إدارة طلبات — اربطه الأول');
  var refType = String(x.refType || ''), refName = '', mkId = '', mkName = '', shift = '';
  var mks = rcStaffList().filter(function (s) { return s.type === 'mk'; });
  if (W.r === 'mk') { mkId = String(W.staff.id); mkName = W.staff.name; shift = W.staff.shift || ''; }
  else if (x.mkId) { var m = mks.filter(function (s) { return String(s.id) === String(x.mkId); })[0]; if (!m) fail('المسوّق اللي اخترته مش موجود'); mkId = String(m.id); mkName = m.name; shift = m.shift || ''; }
  else if (old && old.mkId && !('mkId' in x)) { mkId = old.mkId; mkName = old.mkName; shift = old.shift; }
  if (!RC_REF_LBL[refType]) fail('اختار مين اللي رشّح المندوب');
  if (refType === 'mk') { if (!mkId) fail('اختار المسوّق اللي جاب المندوب'); refName = mkName; }
  else {
    var lst = refType === 'supervisor' ? org.sups : refType === 'office' ? org.offices : org.ams, hit = rcFindName(lst, x.refName, refType);
    if (!hit) fail('اختار اسم ال' + RC_REF_LBL[refType] + ' من القايمة');
    refName = typeof hit === 'string' ? hit : hit.name;
  }
  var bonus = refType === 'mk' && (x.bonus === true || x.bonus === 'yes' || x.bonus === 'نعم'), bonusAmt = 0;
  if (bonus) { bonusAmt = Number(rcT(x.bonusAmt)); if (!(bonusAmt > 0) || bonusAmt > 100000) fail('اكتب قيمة البونص (رقم أكبر من صفر)'); bonusAmt = Math.round(bonusAmt); }
  var hours = Number(rcT(x.hours));
  if (!(hours >= 1 && hours <= 16)) fail('عدد الساعات اليومية المتفق عليها لازم يبقى من 1 لـ 16');
  Object.assign(c, { lec: lec, nameAr: nameAr, nameEn: nameEn, nid: n.v, birth: n.birth, phone: phone, phone2: phone2, addr: addr, nidAddr: nidAddr,
    zone: z.name, hub: z.hub, hubMgr: z.hubMgr || '', gov: z.gov || '', refType: refType, refName: refName, mkId: mkId, mkName: mkName, shift: shift,
    bonus: bonus, bonusAmt: bonusAmt, hours: Math.round(hours * 2) / 2, notes: rcT(x.notes, 500) });
  return c;
}
// الرقم القومي/التليفون متكرر؟ (في المرشحين أو في إدارة طلبات)
async function rcDupCheck(c, selfId) {
  var LEFT = /اقال|إقال|مفصول|terminat|fired|left/i;
  var cs = colRead('couriers'), hit = Array.isArray(cs) ? cs.filter(function (k) { return isPlain(k) && String(k.nationalId || '') === c.nid; })[0] : null;
  if (hit && !LEFT.test(String(hit.status || ''))) fail('الرقم القومي ده لمندوب شغال فعلاً في إدارة طلبات (إيدي ' + hit.id + ' — ' + (hit.name || '') + ')');
  var r = await S.db`select id, stage, data->>'nameAr' as n, data->>'mkName' as m from apache.rc_cand where (nid = ${c.nid} or phone = ${c.phone}) and id <> ${selfId || 0} and stage <> 'linked' limit 1`;
  if (r.length) {
    var x = r[0];
    fail('المندوب ده متسجل قبل كده كمرشح: ' + x.n + ' — ' + (RC_STAGE_LBL[x.stage] || x.stage) + (x.m ? ' — المسوّق: ' + x.m : '') + (x.stage === 'frz' ? ' (رجّعه من قايمة الفريز بدل ما تضيفه تاني)' : ''));
  }
  return hit ? 'ملحوظة: الرقم القومي ده كان لمندوب قديم متسجل إقالة (إيدي ' + hit.id + ')' : '';
}

/* ---------- الرسايل حسب المرحلة ---------- */
function rcCtx() { return { users: readUsers(), staff: rcStaffList(), units: orgUnits() }; }
function rcAskAtt(c, late) {
  return '📋 تأكيد حضور المحاضرة' + (late ? ' (متأخر في التأكيد)' : '') + '\n' + rcShort(c) + '\n📅 يوم المحاضرة: ' + c.attDate + (c.miss ? '\n⚠️ غاب قبل كده ' + c.miss + ' ' + (c.miss === 1 ? 'يوم' : 'أيام') + ' — فاضل ' + (RC_MAX_MISS - c.miss) + ' وبعدها يتحول للفريز' : '') + '\nالمندوب حضر المحاضرة؟\n⟦rc:' + c.id + ':att⟧';
}
function rcAskHo(c) { return '📦 استلام مندوب جديد في زونك النهارده\n' + rcShort(c) + '\n🕒 الميعاد: ' + rcHoTxt(c.hoAt) + '\n🧰 ' + (c.items || RC_ITEMS).join(' — ') + (c.hoMiss ? '\n⚠️ مستلمش قبل كده ' + c.hoMiss + ' مرة' : '') + '\nالمندوب استلم؟ دوس «استلم» أو «مستلمش» واكتب السبب\n⟦rc:' + c.id + ':ho⟧'; }
function rcHoTxt(v) { var m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(String(v || '')); if (!m) return String(v || '—'); var h = +m[2], ap = h < 12 ? 'ص' : 'م'; h = h % 12 || 12; return m[1] + ' الساعة ' + h + ':' + m[3] + ' ' + ap; }

/* ---------- v38: الأوتوميشن المجدول (عام لكل الأنظمة) ----------
   Supabase Cron بيكلّم /api/cron كل 15 دقيقة (حتى لو محدش فاتح السيستم). كل نظام بيضيف شغلانته هنا:
   { name, fn } — الشغلانة نفسها مسؤولة تعرف ميعادها جه ولا لأ، وتبعت رسايلها بـ chatNotify (تنبيهات السيستم في الشات).
   نظام HR (أو أي نظام جاي) يضيف سطر في CRON_JOBS بس. */
var CRON_JOBS = [
  { name: 'recruit', label: 'الاستقطاب: تأكيد الحضور والتسليمات + ملخص الصبح', fn: function () { return rcTick(); } },
  // v41: سجل العمليات: الدخول بيتمسح بعد 90 يوم والتعديلات بعد سنتين (تغييرات الحسابات والصلاحيات بتفضل على طول)
  { name: 'audit', label: 'تنظيف سجل العمليات القديم', fn: async function () { await sql`delete from apache.audit where (sys = 'login' and at < ${new Date(Date.now() - 90 * 864e5).toISOString()}) or (sys in ('ops', 'rc', 'hr', 'fin', 'sys') and at < ${new Date(Date.now() - 730 * 864e5).toISOString()})`; } }
];
async function cronRun() {
  var out = [];
  for (var i = 0; i < CRON_JOBS.length; i++) {
    var j = CRON_JOBS[i];
    try { await j.fn(); out.push(j.name); } catch (e) { console.error('cron ' + j.name, e); out.push(j.name + ': ' + String((e && e.message) || e)); }
  }
  try { await sql`insert into apache.meta (key, value) values ('cron:last', ${new Date().toISOString()}) on conflict (key) do update set value = excluded.value`; } catch (e) {}
  return out;
}
/* ---------- المراجعة اليومية (رسايل التأكيد كل يوم) — بتشتغل لوحدها مع أي طلب، مرة كل 10 دقايق بالكتير ---------- */
function rcTickMaybe() { if (Date.now() - RC_TICK < 10 * 60 * 1000) return; RC_TICK = Date.now(); later(cronRun()); }   // احتياطي: لو الـ Cron مش متظبط، أي استخدام للسيستم بيشغّل الأوتوميشن
async function rcTick() {
  var hr = rcHour(); if (hr < 8 || hr >= 23) return;    // من 8 الصبح لـ 11 بالليل بس
  var today = rcToday(), out = [];
  await sql.begin(async function (tx) {
    await tx`select pg_advisory_xact_lock(84211022)`;
    var rows = await tx`select id, stage, data::text as d from apache.rc_cand where stage in ('att', 'ho')`;
    if (!rows.length) return;
    var users = (await tx`select id, role, scope_type, scope_name from apache.users`).map(function (u) { return { id: Number(u.id), role: u.role, scopeType: u.scope_type || '', scopeName: u.scope_name || '' }; });
    var sv = await tx`select value::text as v from apache.kv where name = 'rcStaff'`, staff = [];
    try { staff = sv.length ? (JSON.parse(sv[0].v) || []).filter(isPlain) : []; } catch (e) {}
    var ov = await tx`select value::text as v from apache.kv where name = ${ORG_NAME}`, units = [];
    try { units = ov.length ? (JSON.parse(ov[0].v) || []).filter(isPlain) : []; } catch (e) {}
    var ctx = { users: users, staff: staff, units: units };
    for (var i = 0; i < rows.length; i++) {
      var c = rcRow(rows[i]), ch = false;
      if (c.stage === 'att' && c.attDate && c.attDate <= today && c.lastAsk !== today) {
        var to = rcPrepFor(ctx, c.hub); if (!to.length) to = rcMgrs(ctx);
        rcPush(out, to, rcAskAtt(c, c.attDate < today)); c.lastAsk = today; ch = true;
      }
      if (c.stage === 'ho' && c.hoAt && String(c.hoAt).slice(0, 10) <= today && c.lastHoAsk !== today) {
        rcPush(out, rcHoTo(ctx, c), rcAskHo(c)); c.lastHoAsk = today; ch = true;
      }
      if (ch) { var o = {}; Object.keys(c).forEach(function (k) { if (k !== 'id') o[k] = c[k]; }); await tx`update apache.rc_cand set data = ${JSON.stringify(o)}::text::jsonb where id = ${c.id}`; }
    }
    // ملخص الصبح لمسؤول التسويق (مرة واحدة في اليوم بعد 9): المتأخرين والفريز والتسليمات
    if (hr >= 9) {
      var mk = await tx`select value from apache.meta where key = 'rc:sum'`;
      if (!mk.length || mk[0].value !== today) {
        await tx`insert into apache.meta (key, value) values ('rc:sum', ${today}) on conflict (key) do update set value = excluded.value`;
        var all = rows.map(rcRow), cnt = function (f) { return all.filter(f).length; };
        var fz = await tx`select count(*)::int as n from apache.rc_cand where stage = 'frz' and data->>'frzOn' = ${rcAddDays(today, -1)}`;
        var ps = await tx`select stage, count(*)::int as n from apache.rc_cand where stage in ('ps1','ps2','done') group by stage`, psn = {}; ps.forEach(function (r) { psn[r.stage] = r.n; });
        var lines = ['☀️ ملخص الاستقطاب — ' + today,
          '📋 مرحلة الحضور: ' + cnt(function (c) { return c.stage === 'att'; }) + ' (محاضرة النهارده: ' + cnt(function (c) { return c.stage === 'att' && c.attDate === today; }) + ')',
          '⏰ متأخرين يوم: ' + cnt(function (c) { return c.stage === 'att' && c.miss === 1; }) + ' — يومين: ' + cnt(function (c) { return c.stage === 'att' && c.miss === 2; }) + ' — 3 أيام: ' + cnt(function (c) { return c.stage === 'att' && c.miss === 3; }),
          '❓ مستنيين تأكيد حضور من أيام فاتت: ' + cnt(function (c) { return c.stage === 'att' && c.attDate < today; }),
          '🧊 اتحولوا للفريز امبارح: ' + (fz[0] ? fz[0].n : 0),
          '📞 بري سكريننج: ' + ((psn.ps1 || 0) + (psn.ps2 || 0)) + ' — 📦 تسليمات النهارده: ' + cnt(function (c) { return c.stage === 'ho' && String(c.hoAt || '').slice(0, 10) === today; }) + ' — ✅ مستنيين إيدي: ' + (psn.done || 0),
          '🔗 ' + RC_LINK_BASE + 'home.html'];
        rcPush(out, rcMgrs(ctx), lines.join('\n'));
      }
    }
  });
  if (out.length) await rcSend(out);
}

/* ---------- المسارات ---------- */
async function rcRoute(me, key, d) {
  // إدارة طلبات (المتابعة): المستجدين اللي خلصوا تسليم ومستنيين إيدي طلبات
  if (key === 'GET /api/rc/newcomers') {
    if (me.role === 'viewer' || me.role === 'recruit') fail('مش مسموح');
    var nr = await S.db`select id, stage, data::text as d from apache.rc_cand where stage = 'done' order by done_on, id`;
    return { list: nr.map(rcRow), today: rcToday() };
  }
  if (key === 'POST /api/rc/link') { if (me.role === 'viewer' || me.role === 'recruit') fail('مش مسموح'); requireEditor(me); return rcLink(me, d); }

  var W = rcWho(me);
  if (!W.r) fail(W.why || 'حسابك مش ليه صلاحية على نظام الاستقطاب');
  var who = (W.name || me.username) + (W.r === 'admin' ? ' (المدير)' : '');
  var ctx = rcCtx();

  if (key === 'GET /api/rc/boot') {
    var org = rcOrg(), st = rcStaffList();
    return { me: { r: W.r, lbl: W.lbl || '', pages: rcPagesOf(W), name: W.name || '', staffId: W.staff ? W.staff.id : '', shift: W.staff ? W.staff.shift || '' : '', hubs: W.staff ? splitList(W.staff.hubs) : [], type: W.type || '', names: W.names || [] },
      staff: W.r === 'ent' ? [] : st, org: W.r === 'ent' ? { zones: [], hubs: [], sups: [], offices: [], ams: [] } : org,
      settings: rcSettings(), items: RC_ITEMS, maxMiss: RC_MAX_MISS, today: rcToday(), stages: RC_STAGE_LBL, ver: SERVER_VER, cronLast: props().getProperty('cron:last') || '' };
  }
  if (W.cust && !W.cust.rcCand && (key === 'GET /api/rc/list' || key === 'GET /api/rc/perf' && !W.cust.rcPerf)) fail('مش مسموحلك بالمرشحين — اطلب من مدير النظام');
  if (key === 'GET /api/rc/list') {
    var rows = d.all && rcBoss(W) ? await S.db`select id, stage, data::text as d from apache.rc_cand order by id desc`
      : await S.db`select id, stage, data::text as d from apache.rc_cand where stage <> 'linked' or updated_at > now() - interval '62 days' order by id desc`;
    return { list: rows.map(rcRow).filter(function (c) { return rcCanSee(W, c); }).map(function (c) { return rcPublic(W, c); }), today: rcToday() };
  }
  if (key === 'GET /api/rc/perf') return rcPerf(W, d);
  if (W.r === 'ent' && key === 'POST /api/rc/act' && (d.act === 'ho1' || d.act === 'ho0')) return rcAct(me, W, who, ctx, d);   // v48: المشرف الماسك الزون
  if (key === 'GET /api/rc/unreg') { rcLinkOk(me, W); return rcUnreg(d); }
  if (key === 'POST /api/rc/link2') { rcLinkOk(me, W); return rcLink(me, d); }
  if (W.r === 'ent') fail('حسابك للعرض بس');
  if (W.r === 'cv' && ['POST /api/rc/staff', 'POST /api/rc/settings', 'POST /api/rc/targets', 'GET /api/rc/targets'].indexOf(key) < 0) fail('صلاحيتك في المرشحين للعرض بس');

  if (key === 'POST /api/rc/add') {
    if (!(rcBoss(W) || W.r === 'mk')) fail('إضافة المرشحين للمسوقين ومسؤول التسويق بس');
    var c = rcClean(W, d.c, null);
    var note = await rcDupCheck(c, 0);
    var today = rcToday();
    Object.assign(c, { stage: 'att', miss: 0, warn: 0, attDate: c.lec, lastAsk: '', createdOn: today, createdBy: who, createdById: me.id, items: RC_ITEMS.slice(), log: [] });
    rcLog(c, who, 'سجّل المرشح — محاضرة يوم ' + c.lec);
    var ins = await S.db`insert into apache.rc_cand (stage, nid, phone, data) values ('att', ${c.nid}, ${c.phone}, ${JSON.stringify(c)}::text::jsonb) returning id`;
    c.id = Number(ins[0].id);
    var prep = rcPrepFor(ctx, c.hub), warnTxt = '';
    if (!prep.length) { warnTxt = 'مفيش مسؤول تحضير بحساب ماسك مقر «' + c.hub + '» — الرسالة راحت لمسؤول التسويق. سجّله من «السجلات».'; prep = rcMgrs(ctx); }
    rcPush(RC_OUT, prep, '🆕 مرشح جديد — محاضرة يوم ' + c.lec + '\n' + rcCard(c) + '\n\nهيوصلك تأكيد الحضور يوم المحاضرة.');
    if (c.attDate <= today) { c.lastAsk = today; rcPush(RC_OUT, prep, rcAskAtt(c, false)); await rcPut(c); }
    return { success: true, id: c.id, note: note, warn: warnTxt };
  }
  if (key === 'POST /api/rc/edit') {
    var e = await rcGet(d.id, true);
    if (!rcCanSee(W, e)) fail('مش مسموحلك بالمرشح ده');
    if (!(rcBoss(W) || (W.r === 'mk' && (e.stage === 'att' || e.stage === 'frz')))) fail('التعديل لمسؤول التسويق (والمسوّق قبل ما المندوب يحضر)');
    if (e.stage === 'linked') fail('المندوب ده اتربط بإيدي في إدارة طلبات — عدّل بياناته من هناك');
    var oldHub = e.hub, n2 = rcClean(W, d.c, e);
    await rcDupCheck(n2, e.id);
    if (n2.stage === 'att' && n2.lec !== e.lec) { n2.attDate = n2.lec; n2.lastAsk = ''; }
    rcLog(n2, who, 'عدّل البيانات');
    await rcPut(n2);
    if (nkey(oldHub, 'hub') !== nkey(n2.hub, 'hub') && (n2.stage === 'att' || n2.stage === 'ho')) rcPush(RC_OUT, rcPrepFor(ctx, n2.hub), '🔁 مرشح اتنقل لمقرك\n' + rcCard(n2) + '\n📅 المحاضرة: ' + n2.attDate);
    return { success: true };
  }
  if (key === 'POST /api/rc/del') {
    if (!rcBoss(W)) fail('المسح لمسؤول التسويق بس');
    var dl = await rcGet(d.id, true);
    if (dl.stage === 'linked') fail('المندوب ده اتعيّن واتربط بإيدي — مينفعش يتمسح من هنا');
    await S.db`delete from apache.rc_cand where id = ${dl.id}`;
    auditAdd([[new Date().toISOString(), AUDIT_BY, 'الاستقطاب: مسح مرشح', '', '', JSON.stringify({ 'الاسم': dl.nameAr, 'الرقم القومي': dl.nid, 'المرحلة': RC_STAGE_LBL[dl.stage] })]]);
    return { success: true };
  }
  if (key === 'POST /api/rc/act') return rcAct(me, W, who, ctx, d);
  if (key === 'POST /api/rc/staff') { if (!rcCfgOk(W)) fail('السجلات لمسؤول التسويق والمدير بس'); return rcStaffSave(d); }
  if (key === 'POST /api/rc/settings') { if (!rcCfgOk(W)) fail('الإعدادات لمسؤول التسويق والمدير بس'); return rcSettingsSave(d); }
  if (key === 'POST /api/rc/targets') { if (!rcTgtOk(W, true)) fail('التارجت لمسؤول التسويق والمدير بس'); return rcTargetsSave(d); }
  if (key === 'GET /api/rc/targets') { if (!rcTgtOk(W)) fail('التارجت لمسؤول التسويق والمدير بس'); var tm = rcT(d.month, 7); return { month: tm, rows: rcTargetsAll().filter(function (t) { return t.month === tm; }), months: rcTargetsAll().map(function (t) { return t.month; }).filter(function (m, i, x) { return x.indexOf(m) === i; }).sort() }; }
  fail('غير موجود');
}

/* ---------- الأزرار (حضر / محضرش / استلم ...) ---------- */
async function rcAct(me, W, who, ctx, d) {
  var act = String(d.act || ''), c = await rcGet(d.id, true), today = rcToday();
  S.opNote = { 'المرشح': c.nameAr, 'من مرحلة': RC_STAGE_LBL[c.stage] || c.stage };
  if (!rcCanSee(W, c)) fail('المرشح ده مش تبعك');
  var boss = rcBoss(W), prepOk = boss || W.r === 'prep', commOk = boss || W.r === 'comm';
  var done = function (msg) { return { success: true, stage: c.stage, msg: msg }; };
  var already = function () { fail('المرشح ده مبقاش في المرحلة دي (حالته دلوقتي: ' + (RC_STAGE_LBL[c.stage] || c.stage) + ') — حدّث الصفحة'); };
  var prep = function () { var p = rcPrepFor(ctx, c.hub); return p.length ? p : rcMgrs(ctx); };
  var comm = function () { var p = rcUsersOf(ctx, 'comm'); return p.length ? p : rcMgrs(ctx); };

  if (act === 'att1' || act === 'att0') {   // مسؤول التحضير: حضر / محضرش المحاضرة
    if (!prepOk) fail('تأكيد الحضور لمسؤول التحضير');
    if (c.stage !== 'att') already();
    if (c.attDate > today) fail('لسه يوم المحاضرة مجاش (' + c.attDate + ')');
    if (act === 'att1') {
      c.stage = 'ps1'; c.attOn = today; rcLog(c, who, 'حضر المحاضرة يوم ' + c.attDate);
      await rcPut(c);
      rcPush(RC_OUT, comm(), '📞 مكالمة تأكيد 1 — مرشح حضر المحاضرة (حسب مسؤول التحضير)\n' + rcShort(c) + '\nكلّمه واتأكد إنه حضر فعلاً، وسجّل بيانات وميعاد استلامه.\n⟦rc:' + c.id + '⟧');
      return done('اتسجل إنه حضر ✅ — اتحول لمكالمة تأكيد 1');
    }
    var why = rcT(d.reason, 200); if (!why) fail('اكتب سبب إنه محضرش (مثلاً: مردش — تعبان — ظرف — مش مهتم)');
    c.miss = (Number(c.miss) || 0) + 1; c.missWhy = why;
    c.misses = (Array.isArray(c.misses) ? c.misses : []).concat([{ d: c.attDate, r: why }]).slice(-10);
    rcLog(c, who, 'محضرش محاضرة يوم ' + c.attDate + ' (غياب رقم ' + c.miss + ') — السبب: ' + why);
    if (c.miss >= RC_MAX_MISS) {
      c.stage = 'frz'; c.frzOn = today; rcLog(c, 'السيستم', 'اتحول للفريز بعد ' + RC_MAX_MISS + ' أيام غياب');
      await rcPut(c);
      rcPush(RC_OUT, rcMgrs(ctx).concat(rcMkUser(ctx, c)), '🧊 مرشح اتحول للفريز (غاب ' + RC_MAX_MISS + ' أيام)\n' + rcShort(c) + '\nالمسوّق: ' + (c.mkName || '—') + '\nأسباب الغياب: ' + c.misses.map(function (x) { return x.r; }).join(' / '));
      return done('غاب ' + RC_MAX_MISS + ' أيام — اتحول للفريز 🧊');
    }
    c.attDate = rcAddDays(c.attDate < today ? today : c.attDate, 1); c.lastAsk = '';
    await rcPut(c);
    rcPush(RC_OUT, rcMkUser(ctx, c), '⚠️ المرشح ' + rcShort(c) + ' محضرش المحاضرة (غياب ' + c.miss + ' من ' + RC_MAX_MISS + ').\n📝 السبب: ' + why + '\nكلّمه يحضر يوم ' + c.attDate + '.');
    return done('اتسجل غياب (' + c.miss + ' من ' + RC_MAX_MISS + ') — هيوصلك تأكيد تاني يوم ' + c.attDate);
  }
  if (act === 'ps1ok') {   // مسؤول التواصل: اتأكد إنه حضر + ميعاد الاستلام
    if (!commOk) fail('مكالمات التأكيد لمسؤول التواصل');
    if (c.stage !== 'ps1') already();
    var at = rcT(d.hoAt, 16);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at) || !rcIsDate(at.slice(0, 10))) fail('اختار تاريخ ووقت التسليم اللي اتفقت عليه مع المندوب');
    if (at.slice(0, 10) < today) fail('ميعاد التسليم لازم يبقى النهارده أو بعد كده');
    if (rcDays(today, at.slice(0, 10)) > 30) fail('ميعاد التسليم بعيد أوي');
    var items = Array.isArray(d.items) ? d.items.filter(function (x) { return RC_ITEMS.indexOf(x) >= 0; }) : RC_ITEMS.slice();
    if (!items.length) fail('اختار مرفقات العمل اللي هيستلمها');
    c.stage = 'ho'; c.hoAt = at; c.items = items; c.ps1On = today; c.lastHoAsk = ''; c.ps1Note = rcT(d.note, 300);
    rcLog(c, who, 'أكد الحضور بالتليفون — ميعاد التسليم ' + rcHoTxt(at));
    var ask = at.slice(0, 10) <= today; if (ask) c.lastHoAsk = today;
    await rcPut(c);
    var hoTo = rcHoTo(ctx, c), hoNm = rcHoNames(ctx, c);
    rcPush(RC_OUT, hoTo, '📦 مندوب جديد هيستلم في زونك — مسؤول التواصل أكد الحضور\n' + rcCard(c) + '\n\n🕒 ميعاد الاستلام: ' + rcHoTxt(at) + '\n🧰 مرفقات العمل: ' + items.join(' — ') + (c.ps1Note ? '\n📝 ' + c.ps1Note : '') + (ask ? '\nالمندوب استلم؟ دوس «استلم» أو «مستلمش»\n⟦rc:' + c.id + ':ho⟧' : '\nهيوصلك تذكير يوم الاستلام.'));
    if (!rcHoUsers(ctx, c).length) rcPush(RC_OUT, rcMgrs(ctx), '⚠️ مفيش حساب مشرف ماسك زون «' + c.zone + '»' + (hoNm ? ' (' + hoNm + ')' : '') + ' — رسالة الاستلام راحت لمسؤول التحضير. اعمل حساب للمشرف عشان الرسايل توصله.');
    return done('اتحول لمرحلة الاستلام 📦 واتبعت للمشرف' + (hoNm ? ' (' + hoNm + ')' : ''));
  }
  if (act === 'ps1no') {   // مسؤول التواصل: طلع محضرش
    if (!commOk) fail('مكالمات التأكيد لمسؤول التواصل');
    if (c.stage !== 'ps1') already();
    c.warn = (Number(c.warn) || 0) + 1; c.miss = (Number(c.miss) || 0) + 1;
    var pw = rcT(d.reason, 200); if (pw) { c.missWhy = pw; c.misses = (Array.isArray(c.misses) ? c.misses : []).concat([{ d: c.attDate, r: pw }]).slice(-10); }
    rcLog(c, who, 'كلّمه في مكالمة تأكيد 1 وطلع محضرش المحاضرة' + (pw ? ' — السبب: ' + pw : '') + ' — تحذير لمسؤول التحضير');
    var wtxt = '⚠️ تحذير: انت أكدت إن المرشح حضر المحاضرة، ومسؤول التواصل كلّمه وطلع محضرش.\n' + rcShort(c) + '\nمن فضلك اتأكد بنفسك قبل ما تدوس «حضر».';
    if (c.miss >= RC_MAX_MISS) { c.stage = 'frz'; c.frzOn = today; rcLog(c, 'السيستم', 'اتحول للفريز بعد ' + RC_MAX_MISS + ' أيام غياب'); }
    else { c.stage = 'att'; c.attDate = rcAddDays(today, 1); c.lastAsk = ''; }
    await rcPut(c);
    rcPush(RC_OUT, prep(), wtxt);
    rcPush(RC_OUT, rcMgrs(ctx), '⚠️ تحذير اتبعت لمسؤول التحضير (مقر ' + c.hub + '): أكد حضور ' + c.nameAr + ' وطلع محضرش.');
    return done(c.stage === 'frz' ? 'اتحول للفريز 🧊 واتبعت تحذير لمسؤول التحضير' : 'رجع لمرحلة الحضور (محاضرة يوم ' + c.attDate + ') واتبعت تحذير لمسؤول التحضير');
  }
  if (act === 'hoat') {    // تغيير ميعاد التسليم
    if (!commOk) fail('ميعاد التسليم لمسؤول التواصل');
    if (c.stage !== 'ho') already();
    var at2 = rcT(d.hoAt, 16);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at2) || !rcIsDate(at2.slice(0, 10)) || at2.slice(0, 10) < today) fail('اختار ميعاد تسليم صحيح (النهارده أو بعد كده)');
    c.hoAt = at2; c.lastHoAsk = ''; rcLog(c, who, 'غيّر ميعاد التسليم لـ ' + rcHoTxt(at2));
    await rcPut(c);
    rcPush(RC_OUT, rcHoTo(ctx, c), '🔁 ميعاد الاستلام اتغيّر\n' + rcShort(c) + '\n🕒 الميعاد الجديد: ' + rcHoTxt(at2));
    return done('الميعاد اتغيّر واتبعت للمشرف');
  }
  var hoOk = prepOk || rcZoneOf(W, c);
  if (act === 'ho1') {     // v48: المشرف الماسك الزون (أو مسؤول التحضير): المندوب استلم
    if (!hoOk) fail('تأكيد الاستلام للمشرف الماسك الزون');
    if (c.stage !== 'ho') already();
    c.stage = 'ps2'; c.hoOn = today; c.hoBy = W.name || who; rcLog(c, who, 'أكد إن المندوب استلم');
    await rcPut(c);
    rcPush(RC_OUT, comm(), '📞 مكالمة تأكيد 2 — ' + (W.r === 'ent' ? 'المشرف ' + (W.name || '') : who) + ' بيقول المندوب استلم\n' + rcShort(c) + '\n🧰 ' + (c.items || []).join(' — ') + '\nكلّمه واسأله استلم ولا لأ.\n⟦rc:' + c.id + '⟧');
    return done('اتسجل إنه استلم ✅ — اتحول لمكالمة تأكيد 2');
  }
  if (act === 'ho0') {     // v48: المشرف: مستلمش (بالسبب) — بيفضل في الاستلام ويتسأل تاني بكرة
    if (!hoOk) fail('تأكيد الاستلام للمشرف الماسك الزون');
    if (c.stage !== 'ho') already();
    var hw = rcT(d.reason, 200); if (!hw) fail('اكتب سبب إنه مستلمش (مثلاً: مجاش — مفيش مقاس — اتأخر)');
    c.hoMiss = (Number(c.hoMiss) || 0) + 1; c.hoWhy = hw;
    var nd = rcAddDays(String(c.hoAt || today).slice(0, 10) < today ? today : String(c.hoAt).slice(0, 10), 1);
    c.hoAt = nd + 'T' + (String(c.hoAt || '').slice(11, 16) || '12:00'); c.lastHoAsk = '';
    rcLog(c, who, 'مستلمش (مرة ' + c.hoMiss + ') — السبب: ' + hw + ' — اتأجل لـ ' + rcHoTxt(c.hoAt));
    await rcPut(c);
    rcPush(RC_OUT, comm(), '⚠️ المندوب مستلمش — ' + rcShort(c) + '\n📝 السبب: ' + hw + '\nالميعاد اتأجل لـ ' + rcHoTxt(c.hoAt) + ' — كلّمه واتفق معاه (وغيّر الميعاد لو لزم).\n⟦rc:' + c.id + '⟧');
    rcPush(RC_OUT, rcMkUser(ctx, c), '⚠️ المرشح ' + rcShort(c) + ' مستلمش مرفقات العمل.\n📝 السبب: ' + hw);
    return done('اتسجل إنه مستلمش — هيتسأل تاني يوم ' + nd);
  }
  if (act === 'ps2ok') {   // مسؤول التواصل: اتأكد إنه استلم ← اتعيّن ويروح لإدارة طلبات
    if (!commOk) fail('مكالمات التأكيد لمسؤول التواصل');
    if (c.stage !== 'ps2') already();
    c.stage = 'done'; c.doneOn = today; rcLog(c, who, 'أكد الاستلام في مكالمة تأكيد 2 — اتحول لمرحلة التعيين ✅ (مستني ربط الإيدي)');
    await rcPut(c);
    rcPush(RC_OUT, rcMgrs(ctx).concat(rcMkUser(ctx, c), prep()), '✅ تعيين جديد: ' + rcShort(c) + '\n🤝 ' + rcRefTxt(c) + '\nفي مرحلة التعيين — أول ما يظهر في السحبة اربطه بالإيدي من «المرشحين ← التعيين ← ربط».');
    var ops = ctx.users.filter(function (u) { return u.role === 'admin' || u.role === 'user' || (u.role === 'custom' && permCan(u, 'couriers', 'e')); }).map(function (u) { return Number(u.id); });
    rcPush(RC_OUT, ops, '🆕 مستجد من الاستقطاب: ' + c.nameEn + ' (' + c.nameAr + ')\n📍 ' + c.zone + ' — ' + c.hub + '\nأول ما يظهر في السحبة اربطه بالإيدي من «الاستقطاب ← المرشحين ← التعيين» أو من «إدارة طلبات ← تنبيهات المناديب ← المستجدين».');
    return done('اتحول لمرحلة التعيين ✅ — اربطه بالإيدي أول ما يظهر في السحبة');
  }
  if (act === 'ps2no') {   // مسؤول التواصل: مستلمش
    if (!commOk) fail('مكالمات التأكيد لمسؤول التواصل');
    if (c.stage !== 'ps2') already();
    c.stage = 'ho'; c.warn = (Number(c.warn) || 0) + 1; c.lastHoAsk = ''; c.hoAt = today + 'T' + (String(c.hoAt || '').slice(11, 16) || '12:00');
    rcLog(c, who, 'كلّمه وطلع مستلمش — رجع للتسليمات وتحذير لمسؤول التحضير');
    await rcPut(c);
    rcPush(RC_OUT, rcHoTo(ctx, c), '⚠️ تحذير: اتأكد إن المندوب استلم، ومسؤول التواصل كلّمه وطلع مستلمش.\n' + rcShort(c) + '\nرجع لمرحلة الاستلام — سلّمه واتأكد قبل ما تدوس «استلم».\n⟦rc:' + c.id + ':ho⟧');
    rcPush(RC_OUT, rcMgrs(ctx), '⚠️ تحذير اتبعت ل' + (c.hoBy ? '«' + c.hoBy + '»' : 'المشرف') + ' (زون ' + c.zone + '): أكد استلام ' + c.nameAr + ' وطلع مستلمش.');
    return done('رجع لمرحلة الاستلام واتبعت تحذير للمشرف');
  }
  if (act === 'unfrz') {   // رجوع من الفريز بمحاضرة جديدة
    if (!(boss || (W.r === 'mk' && String(c.mkId) === String(W.staff.id)))) fail('الرجوع من الفريز لمسؤول التسويق أو المسوّق بتاعه');
    if (c.stage !== 'frz') already();
    var lec = rcT(d.lec, 10);
    if (!rcIsDate(lec) || lec < today || rcDays(today, lec) > 60) fail('اختار تاريخ محاضرة جديد (النهارده أو بعد كده)');
    c.stage = 'att'; c.lec = lec; c.attDate = lec; c.miss = 0; c.lastAsk = ''; delete c.frzOn;
    rcLog(c, who, 'رجّعه من الفريز — محاضرة جديدة يوم ' + lec);
    if (lec <= today) c.lastAsk = today;
    await rcPut(c);
    rcPush(RC_OUT, prep(), '🔁 مرشح راجع من الفريز — محاضرة يوم ' + lec + '\n' + rcCard(c) + (lec <= today ? '\n\n' + rcAskAtt(c, false) : ''));
    return done('رجع لمرحلة الحضور — محاضرة يوم ' + lec);
  }
  if (act === 'note') {
    var nt = rcT(d.note, 300); if (!nt) fail('اكتب الملاحظة');
    rcLog(c, who, '📝 ' + nt); await rcPut(c);
    return done('الملاحظة اتسجلت');
  }
  fail('أمر غير معروف');
}

/* ---------- v48: الربط من نظام الاستقطاب نفسه (مرحلة التعيين) ---------- */
function rcLinkOk(me, W) {
  if (me.role === 'admin' || me.role === 'user') return;
  if (me.role === 'recruit' && W.r === 'mgr') return;                                         // مسؤول التسويق
  if (me.role === 'custom' && W.cust && W.cust.rcCand === 'e' && permCan(me, 'couriers', 'e')) return;
  fail('ربط الإيدي للمدير ومسؤول التسويق (أو حد معاه تعديل المرشحين والمناديب)');
}
// الإيديهات اللي ظهرت في السحبة ومالهاش بيانات في إدارة طلبات (ومش مربوطة بمرشح)
async function rcUnreg(d) {
  var cs = colRead('couriers'), rc = colRead('reportCouriers'), reg = {}, out = [];
  (Array.isArray(cs) ? cs : []).forEach(function (k) { if (isPlain(k) && k.id != null) reg[String(k.id).trim()] = 1; });
  var used = {}; (await S.db`select data->>'linkedId' as l from apache.rc_cand where stage = 'linked'`).forEach(function (r) { if (r.l) used[String(r.l)] = 1; });
  (Array.isArray(rc) ? rc : []).forEach(function (x) {
    if (!isPlain(x) || x.id == null) return; var id = String(x.id).trim();
    if (!id || reg[id] || used[id]) return;
    out.push({ id: id, name: String(x.name || ''), zone: String(x.zone || ''), vehicle: String(x.vehicle || ''), supervisor: String(x.supervisor || ''), firstDate: String(x.firstDate || ''), lastDate: String(x.lastDate || '') });
  });
  if (out.length) {
    var ids = out.map(function (x) { return x.id; }), om = {};
    (await S.db`select id, coalesce(sum(orders_done), 0)::float8 as o, count(distinct date) filter (where worked > 0 or orders_done > 0)::int as dd from apache.report where id = any(${ids}::text[]) group by id`).forEach(function (r) { om[String(r.id)] = r; });
    out.forEach(function (x) { var r = om[x.id]; x.orders = r ? Math.round(r.o) : 0; x.days = r ? r.dd : 0; });
  }
  // اقتراح: نفس الاسم بالإنجليزي تقريباً + ظهر بعد ما المرشح خلص مكالمة التأكيد
  var c = d.id ? await rcGet(d.id) : null;
  if (c) {
    var tk = function (v) { return String(v || '').toLowerCase().replace(/[^a-z\u0600-\u06ff ]/g, ' ').split(/\s+/).filter(function (w) { return w.length > 1; }); };
    var en = tk(c.nameEn), ar = tk(c.nameAr), zk = nkey(c.zone, 'zone');
    out.forEach(function (x) {
      var w = tk(x.name), hit = w.filter(function (t) { return en.indexOf(t) >= 0 || ar.indexOf(t) >= 0; }).length;
      x.score = hit * 3 + (x.zone && nkey(x.zone, 'zone') === zk ? 2 : 0) + (c.doneOn && x.firstDate >= rcAddDays(c.doneOn, -3) ? 2 : 0);
    });
    out.sort(function (a, b) { return b.score - a.score || String(b.firstDate).localeCompare(String(a.firstDate)); });
  } else out.sort(function (a, b) { return String(b.firstDate).localeCompare(String(a.firstDate)); });
  return { list: out.slice(0, 400), total: out.length };
}

/* ---------- الربط بإيدي طلبات (من إدارة طلبات) ---------- */
async function rcLink(me, d) {
  var c = await rcGet(d.id, true), id = rcT(d.courierId, 20).replace(/\s+/g, '');
  if (c.stage !== 'done') fail(c.stage === 'linked' ? 'المندوب ده اتربط قبل كده بالإيدي ' + c.linkedId : 'المندوب ده لسه مخلصش التسليم');
  if (!/^\d{3,12}$/.test(id)) fail('اكتب إيدي طلبات صحيح (أرقام بس)');
  var unitType = d.unitType === 'office' ? 'office' : 'supervisor', unitName = rcT(d.unitName, 200);
  var veh = d.vehicle === 'Bicycle' ? 'Bicycle' : d.vehicle === 'Bike' ? 'Bike' : '';
  if (!veh) fail('اختار المركبة (موتوسيكل Bike أو عجلة Bicycle)');
  var org = rcOrg(), lst = unitType === 'office' ? org.offices : org.sups, u = rcFindName(lst, unitName, unitType);
  if (!u) fail('اختار ال' + (unitType === 'office' ? 'مكتب' : 'مشرف') + ' من القايمة');
  if (!u.zones.some(function (z) { return nkey(z, 'zone') === nkey(c.zone, 'zone'); })) fail('«' + u.name + '» مش ماسك زون «' + c.zone + '» — اختار حد ماسك الزون أو غيّر زون المندوب في الاستقطاب');
  var cs = colRead('couriers'); if (!Array.isArray(cs)) cs = [];
  var nidHit = cs.filter(function (k) { return isPlain(k) && String(k.nationalId || '') === c.nid && String(k.id) !== id; })[0];
  if (nidHit && !/اقال|إقال|مفصول|terminat|fired|left/i.test(String(nidHit.status || ''))) fail('الرقم القومي ده متسجل لمندوب شغال تاني (إيدي ' + nidHit.id + ')');
  var S2 = buildStruct(), zi = zoneDerive(S2, c.zone) || { zone: c.zone, hub: c.hub, governorate: c.gov || '', areaManager: c.hubMgr || '', followUp: '' };
  var ex = cs.filter(function (k) { return isPlain(k) && String(k.id) === id; })[0];
  var rec = { id: id, name: c.nameEn, nameAr: c.nameAr, vehicle: veh, zone: zi.zone, hub: zi.hub, governorate: zi.governorate, areaManager: zi.areaManager, followUp: zi.followUp,
    supervisor: unitType === 'supervisor' ? u.name : '', office: unitType === 'office' ? u.name : '', phone: '20' + c.phone.slice(1), nationalId: c.nid, status: 'شغال',
    contractDate: c.doneOn || rcToday(), lastWorkDate: '', contractEnd: '', address: c.addr, nidAddress: c.nidAddr, phone2: c.phone2 ? '20' + c.phone2.slice(1) : '', recruitId: c.id };
  var merged = false;
  if (ex) {   // الإيدي موجود (اتضاف من التنبيهات مثلاً): بنكمّل الناقص بس ونسيب الموجود
    merged = true; var o = JSON.parse(JSON.stringify(ex));
    Object.keys(rec).forEach(function (k) { if (o[k] == null || String(o[k]).trim() === '') o[k] = rec[k]; });
    o.recruitId = c.id; if (!/اقال|إقال/.test(String(o.status || ''))) o.status = 'شغال';
    rec = o;
  }
  var r = patchCollection('couriers', { base: props().getProperty('v:couriers') || '0', upsert: [rec], remove: [] });
  if (r.stale) fail('حصل تعارض في الحفظ — حدّث الصفحة وجرب تاني');
  c.stage = 'linked'; c.linkedId = id; c.linkedOn = rcToday();
  rcLog(c, (me.fullName || me.username) + ' (إدارة طلبات)', 'اتربط بإيدي طلبات ' + id + (merged ? ' (كان متسجل — اتكمّلت بياناته)' : ''));
  await rcPut(c);
  var ctx = rcCtx();
  rcPush(RC_OUT, rcMgrs(ctx).concat(rcMkUser(ctx, c)), '🎉 ' + c.nameAr + ' نزل الشغل واتربط بإيدي طلبات ' + id + ' (' + (unitType === 'office' ? 'مكتب ' : 'المشرف ') + u.name + ').');
  return { success: true, merged: merged, id: id, msg: c.nameAr + (merged ? ' — اتكمّلت بيانات الإيدي ' : ' — اتسجل في المناديب بالإيدي ') + id };
}

/* ---------- السجلات (المسوقين / التحضير / التواصل / مسؤول التسويق) ---------- */
async function rcStaffSave(d) {
  var list = Array.isArray(d.list) ? d.list.slice(0, 500) : null;
  if (!list) fail('مفيش بيانات');
  var old = rcStaffList(), oldBy = {}, org = rcOrg(), used = {}, out = [];
  old.forEach(function (x) { oldBy[String(x.id)] = x; });
  list.forEach(function (x, i) {
    if (!isPlain(x)) return;
    var t = String(x.type || ''); if (!RC_STAFF_T[t]) fail('نوع غير معروف في السطر ' + (i + 1));
    var nm = rcT(x.name, 120); if (!nm) fail('الاسم فاضي (' + RC_STAFF_T[t] + ')');
    var k = t + '|' + nkey(nm); if (used[k]) fail('الاسم «' + nm + '» متكرر في ' + RC_STAFF_T[t]); used[k] = 1;
    var o = { id: String(x.id || '') || ('s' + Date.now().toString(36) + i + Math.random().toString(36).slice(2, 5)), type: t, name: nm, phone: rcPhone(x.phone) };
    if (x.hrId && /^[ab]:[\w.-]{1,60}$/.test(String(x.hrId))) o.hrId = String(x.hrId);   // v39: مربوط بموظف في الموارد البشرية
    if (o.phone && !/^01[0125]\d{8}$/.test(o.phone)) fail('رقم تليفون «' + nm + '» مش صحيح');
    if (t === 'mk') o.shift = rcT(x.shift) === 'ليلي' ? 'ليلي' : 'نهاري';
    if (t === 'prep') {
      var hs = splitList(x.hubs).map(function (h) { var hh = rcFindName(org.hubs, h, 'hub'); if (!hh) fail('المقر «' + h + '» مش متسجل في إدارة طلبات'); return hh.name; });
      if (!hs.length) fail('اختار مقر واحد على الأقل لمسؤول التحضير «' + nm + '»');
      o.hubs = hs.filter(function (h, j, a) { return a.indexOf(h) === j; });
    }
    if (oldBy[o.id] && oldBy[o.id].type !== t) o.id = 's' + Date.now().toString(36) + i;
    out.push(o);
  });
  // الحسابات المربوطة باسم اتمسح = مينفعش
  var users = readUsers(), byId = {}; out.forEach(function (o) { byId[o.id] = o; });
  var gone = old.filter(function (x) { return !byId[String(x.id)]; });
  gone.forEach(function (g) { if (g.type !== 'mgr' && users.some(function (u) { return u.role === 'recruit' && RC_SUB[u.scopeType] === g.type && nkey(u.scopeName) === nkey(g.name); })) fail('«' + g.name + '» ليه حساب دخول — امسح الحساب الأول أو غيّر اسمه بدل ما تمسحه'); });
  // تغيير الاسم بيسري في كل حتة: الحسابات + المرشحين + التارجت
  var ren = [];
  out.forEach(function (o) { var p = oldBy[o.id]; if (p && p.type === o.type && p.name !== o.name) ren.push({ t: o.type, id: o.id, from: p.name, to: o.name }); });
  if (ren.length) {
    var ch = false;
    users.forEach(function (u) { ren.forEach(function (r) { if (u.role === 'recruit' && RC_SUB[u.scopeType] === r.t && nkey(u.scopeName) === nkey(r.from)) { u.scopeName = r.to; ch = true; } }); });
    if (ch) writeUsers(users);
    var tg = rcTargetsAll(), tch = false;
    tg.forEach(function (x) { ren.forEach(function (r) { if (r.t === 'mk' && x.type === 'mk' && nkey(x.name) === nkey(r.from)) { x.name = r.to; tch = true; } }); });
    if (tch) { writeCollection('rcTargets', tg); bump('rcTargets'); }
    for (var i = 0; i < ren.length; i++) if (ren[i].t === 'mk') {
      await S.db`update apache.rc_cand set data = jsonb_set(jsonb_set(data, '{mkName}', to_jsonb(${ren[i].to}::text)), '{refName}', case when data->>'refType' = 'mk' then to_jsonb(${ren[i].to}::text) else data->'refName' end) where data->>'mkId' = ${ren[i].id}`;
    }
  }
  writeCollection('rcStaff', out); bump('rcStaff');
  return { success: true, list: out, renamed: ren.length };
}
function rcSettingsSave(d) {
  var zb = isPlain(d.zoneBonus) ? d.zoneBonus : {}, org = rcOrg(), out = {};
  Object.keys(zb).forEach(function (z) {
    var v = Number(rcT(zb[z])); if (!v) return;
    var zz = rcFindName(org.zones, z, 'zone'); if (!zz) fail('الزون «' + z + '» مش متسجل');
    if (!(v > 0 && v <= 100000)) fail('بونص زون «' + z + '» لازم يبقى رقم موجب');
    out[zz.name] = Math.round(v);
  });
  var s = rcSettings(); s.zoneBonus = out;
  writeCollection('rcSettings', s); bump('rcSettings');
  return { success: true, settings: s };
}
function rcTargetsSave(d) {
  var month = rcT(d.month, 7); if (!/^\d{4}-\d{2}$/.test(month)) fail('اختار الشهر');
  var rows = Array.isArray(d.rows) ? d.rows.slice(0, 1000) : [], org = rcOrg(), st = rcStaffList(), seen = {}, out = [];
  rows.forEach(function (x) {
    if (!isPlain(x)) return;
    var t = String(x.type || ''); if (!RC_TGT_T[t]) fail('نوع غير معروف');
    var hs = rcT(x.hires), os = rcT(x.orders); if (hs === '' && os === '') return;
    var hires = Number(hs || 0), ords = Number(os || 0);
    if (!(hires >= 0 && hires <= 10000) || Math.round(hires) !== hires) fail('التارجت لازم يبقى رقم صحيح (عدد تعيينات)');
    if (!(ords >= 0 && ords <= 100000) || Math.round(ords) !== ords) fail('الأوردرات المطلوبة من كل تعيين لازم تبقى رقم صحيح');
    var lst = t === 'mk' ? st.filter(function (s) { return s.type === 'mk'; }) : t === 'supervisor' ? org.sups : t === 'office' ? org.offices : org.ams;
    var hit = rcFindName(lst, x.name, t); if (!hit) fail('«' + rcT(x.name) + '» مش متسجل (' + (t === 'mk' ? 'مسوّق' : RC_REF_LBL[t]) + ')');
    var nm = typeof hit === 'string' ? hit : hit.name, k = t + '|' + nkey(nm);
    if (seen[k]) return; seen[k] = 1;
    if (hires > 0 || ords > 0) out.push({ month: month, type: t, name: nm, hires: hires, orders: ords });   // v48: orders = الأوردرات المطلوبة من كل تعيين
  });
  var all = rcTargetsAll().filter(function (x) { return x.month !== month; }).concat(out);
  writeCollection('rcTargets', all); bump('rcTargets');
  return { success: true, n: out.length };
}

/* ---------- الأداء الشهري ---------- */
async function rcPerf(W, d) {
  var month = rcT(d.month, 7); if (!/^\d{4}-\d{2}$/.test(month)) month = rcToday().slice(0, 7);
  var a = month + '-01', b = rcAddDays(rcAddDays(a, 32).slice(0, 7) + '-01', 0);
  var rows = (await S.db`select id, stage, data::text as d from apache.rc_cand where (done_on >= ${a} and done_on < ${b}) or (data->>'createdOn' >= ${a} and data->>'createdOn' < ${b})`).map(rcRow);
  var zb = rcSettings().zoneBonus || {}, zbk = {}; Object.keys(zb).forEach(function (z) { zbk[nkey(z, 'zone')] = Number(zb[z]) || 0; });
  var staff = rcStaffList(), mkBy = {}; staff.forEach(function (s) { if (s.type === 'mk') mkBy[String(s.id)] = s; });
  var E = {}, ent = function (t, nm) { var k = t + '|' + nkey(nm, t); return E[k] || (E[k] = { type: t, name: nm, target: 0, ordTarget: 0, hires: 0, linked: 0, orders: 0, okHires: 0, bonus: 0, added: 0, att: 0, frz: 0, active: 0, zones: {}, people: [] }); };
  // v48: أوردرات كل متعيّن من يوم تعيينه لحد النهارده (من السحبة)
  var hiredRows = rows.filter(function (c) { return c.doneOn && c.doneOn >= a && c.doneOn < b && c.linkedId; }), OM = {};
  if (hiredRows.length) {
    var hIds = hiredRows.map(function (c) { return String(c.linkedId); }), hDs = hiredRows.map(function (c) { return c.doneOn; });
    (await S.db`select r.id, coalesce(sum(r.orders_done), 0)::float8 as o, count(distinct r.date) filter (where r.worked > 0 or r.orders_done > 0)::int as dd, max(r.date)::text as l
      from apache.report r join unnest(${hIds}::text[], ${hDs}::date[]) as h(id, d) on r.id = h.id and r.date >= h.d group by r.id`).forEach(function (r) { OM[String(r.id)] = r; });
  }
  var past = { att: 0, ps1: 1, ho: 2, ps2: 3, done: 4, linked: 4, frz: -1 };
  staff.forEach(function (s) { if (s.type === 'mk') ent('mk', s.name).shift = s.shift || ''; });
  rcTargetsAll().forEach(function (t) { if (t.month === month) { var te = ent(t.type, t.name); te.target = Number(t.hires) || 0; te.ordTarget = Number(t.orders) || 0; } });
  var F = { added: 0, att: 0, ho: 0, hired: 0, frz: 0, active: 0 }, zones = {};
  rows.forEach(function (c) {
    var mk = c.mkId && mkBy[String(c.mkId)] ? mkBy[String(c.mkId)].name : c.mkName;
    var hired = c.doneOn && c.doneOn >= a && c.doneOn < b, created = c.createdOn >= a && c.createdOn < b;
    var refE = c.refType === 'mk' ? (mk ? ent('mk', mk) : null) : c.refName ? ent(c.refType, c.refName) : null;
    if (hired) {
      F.hired++;
      var bz = zbk[nkey(c.zone, 'zone')] || 0;
      var om = c.linkedId ? OM[String(c.linkedId)] : null, oo = om ? Math.round(om.o) : 0;
      if (refE) { refE.hires++; refE.bonus += bz; refE.zones[c.zone] = (refE.zones[c.zone] || 0) + 1;
        if (c.linkedId) refE.linked++; refE.orders += oo;
        refE.people.push({ id: c.id, nameAr: c.nameAr, nameEn: c.nameEn, zone: c.zone, hub: c.hub, doneOn: c.doneOn, stage: c.stage, linkedId: c.linkedId || '', orders: oo, days: om ? om.dd : 0, lastDay: om ? om.l : '', mkName: c.mkName || '' }); }
      var zk = c.zone; zones[zk] = zones[zk] || { zone: c.zone, hub: c.hub, hires: 0, bonus: 0 }; zones[zk].hires++; zones[zk].bonus += bz;
    }
    if (created) {
      F.added++;
      if ((past[c.stage] || 0) >= 1) F.att++;
      if ((past[c.stage] || 0) >= 2) F.ho++;
      if (c.stage === 'frz') F.frz++;
      if (c.stage === 'att' || c.stage === 'ps1' || c.stage === 'ho' || c.stage === 'ps2') F.active++;
      var me2 = mk ? ent('mk', mk) : null;
      if (me2) { me2.added++; if ((past[c.stage] || 0) >= 1) me2.att++; if (c.stage === 'frz') me2.frz++; if (past[c.stage] >= 0 && past[c.stage] < 4) me2.active++; }
    }
  });
  var list = Object.keys(E).map(function (k) { var e = E[k]; e.pct = e.target ? e.hires / e.target : null;
    e.people.forEach(function (x) { x.ok = e.ordTarget ? x.orders >= e.ordTarget : null; if (x.ok) e.okHires++; });
    e.ordReq = e.ordTarget * (e.target || e.hires); e.ordPct = e.ordReq ? e.orders / e.ordReq : null; e.zones = Object.keys(e.zones).map(function (z) { return z + ' (' + e.zones[z] + ')'; }).join('، '); return e; });
  // مين يشوف إيه
  if (W.r === 'ent') list = list.filter(function (e) { return e.type === W.type && W.names.some(function (n) { return nkey(n, W.type) === nkey(e.name, W.type); }); });
  else if (W.r === 'mk') list = list.filter(function (e) { return e.type === 'mk' && nkey(e.name) === nkey(W.staff.name); });
  var targetsSet = rcTargetsAll().some(function (t) { return t.month === month; });
  return { month: month, rows: list, funnel: W.r === 'ent' || W.r === 'mk' ? null : F, zones: W.r === 'ent' || W.r === 'mk' ? [] : Object.keys(zones).map(function (k) { return zones[k]; }),
    zoneBonus: zb, targetsSet: targetsSet, today: rcToday() };
}

/* ---------- تغيير اسم جهة في إدارة طلبات بيسري على الاستقطاب كمان ---------- */
async function rcOrgRename(d) {
  var ty = String(d.type || ''), from = String(d.from == null ? '' : d.from).trim(), to = String(d.to == null ? '' : d.to).trim().slice(0, 200), f = ORG_FIELD[ty];
  if (!f || !from || !to) return 0;
  var fk = nkey(from, f), same = function (v) { return v != null && String(v).trim() !== '' && nkey(v, f) === fk; }, n = 0;
  var rows = (await S.db`select id, stage, data::text as d from apache.rc_cand where stage <> 'linked'`).map(rcRow);
  for (var i = 0; i < rows.length; i++) {
    var c = rows[i], ch = false;
    if (ty === 'zone' && same(c.zone)) { c.zone = to; ch = true; }
    if (ty === 'hub' && same(c.hub)) { c.hub = to; ch = true; }
    if (ty === 'areaManager' && same(c.hubMgr)) { c.hubMgr = to; ch = true; }
    if (c.refType === ty && same(c.refName)) { c.refName = to; ch = true; }
    if (ch) { await rcPut(c); n++; }
  }
  var st = rcStaffList(), sch = false;
  if (ty === 'hub') st.forEach(function (s) { if (s.type === 'prep' && splitList(s.hubs).some(same)) { s.hubs = splitList(s.hubs).map(function (h) { return same(h) ? to : h; }); sch = true; } });
  if (sch) { writeCollection('rcStaff', st); bump('rcStaff'); }
  var tg = rcTargetsAll(), tch = false;
  tg.forEach(function (t) { if (t.type === ty && same(t.name)) { t.name = to; tch = true; } });
  if (tch) { writeCollection('rcTargets', tg); bump('rcTargets'); }
  if (ty === 'zone') { var s2 = rcSettings(), zb = s2.zoneBonus || {}, zch = false; Object.keys(zb).forEach(function (z) { if (same(z)) { zb[to] = zb[z]; delete zb[z]; zch = true; } }); if (zch) { writeCollection('rcSettings', s2); bump('rcSettings'); } }
  return n;
}


/* ================= v39: نظام الموارد البشرية (HR) =================
   نفس صفحات الموارد البشرية القديمة بالظبط، بس التخزين بقى هنا في Supabase بدل ملف data/apache-data.json على الجهاز.
   - نظامين منفصلين: a = الرسمي (المؤمَّن عليهم) ، b = النظام الثاني (غير المؤمَّن عليهم). كل واحد ليه بياناته لوحده.
   - مين يدخل: المدير (كله) + حساب «مخصص» اختارله المدير أقسام الموارد البشرية (والنظام الثاني لو مسموحله).
   - الصور (الصورة الشخصية والبطاقة) في Supabase Storage باكت خاص apache-hr، والمتصفح بياخد روابط مؤقتة بس.
   - كل حفظ بيحتفظ بآخر 15 نسخة قديمة (apache.hr_hist) للأمان.
   - الموظف المؤمَّن عليه مكانه النظام الرسمي، وغير المؤمَّن عليه مكانه النظام الثاني (بيتنقل لوحده زي الأول).
   - موظفين الموارد البشرية هم المصدر لفريق المتابعة وفريق التسويق: الاسم والتليفون بيتحدّثوا لوحدهم في إدارة طلبات ونظام الاستقطاب. */
var HR_SQL = `
create table if not exists apache.hr_kv (ws text not null, name text not null, value text not null, ver text not null, size integer not null default 0,
  updated_at timestamptz not null default now(), updated_by text not null default '', primary key (ws, name));
create table if not exists apache.hr_hist (n bigserial primary key, ws text not null, name text not null, value text not null,
  at timestamptz not null default now(), by text not null default '');
create index if not exists hr_hist_idx on apache.hr_hist (ws, name, n);
alter table apache.hr_kv enable row level security;
alter table apache.hr_hist enable row level security;
create table if not exists apache.att_punch (n bigserial primary key, at timestamptz not null default now(), user_id integer not null, ws text not null, emp_id text not null,
  name text not null default '', kind text not null default '', lat double precision, lng double precision, acc double precision, dist double precision,
  kiosk text not null default '', qr_age integer not null default 0, cred_id text not null default '', dev text not null default '', device text not null default '',
  flags text not null default '', selfie text not null default '');
create index if not exists att_punch_at_idx on apache.att_punch (ws, at);
create index if not exists att_punch_uid_idx on apache.att_punch (user_id, n);
create table if not exists apache.att_kiosk (id text primary key, name text not null, tok_hash text not null, off boolean not null default false,
  created_at timestamptz not null default now(), last_seen timestamptz);
create table if not exists apache.att_bind (user_id integer primary key, cred_id text not null, dev_id text not null default '', device text not null default '', at timestamptz not null default now());
create index if not exists att_bind_dev_idx on apache.att_bind (dev_id);
create table if not exists apache.att_chal (id text primary key, chal text not null, user_id integer not null, kiosk text not null default '', qr_age integer not null default 0, exp timestamptz not null);
alter table apache.att_punch enable row level security;
alter table apache.att_kiosk enable row level security;
alter table apache.att_bind enable row level security;
alter table apache.att_chal enable row level security;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on apache.hr_kv, apache.hr_hist, apache.att_punch, apache.att_kiosk, apache.att_bind, apache.att_chal from anon, authenticated';
  end if;
end $$;
`;
var HR_SECS = ['hrEmp', 'hrPay', 'hrDoc', 'hrPol'];   // v40: hrExp اتنقل لنظام الحسابات (fin)
var HR_BUCKET = 'apache-hr', HR_MAX_FILE = 10 * 1024 * 1024, HR_KEEP = 15, HR_LOCK = 84211039;
var HR_NAME_RE = /^[\w.-]{1,80}$/;
var HR_FILE_RE = /^[\w.-]{1,150}$/;
var HR_IMG_RE = /\.(jpe?g|png|webp|gif)$/i;
// كل مجموعة بيانات بتتكتب من أنهي قسم
var HR_COL = { employees: ['hrEmp', 'hrPay', 'hrDoc'], payrollCfg: ['hrPay', 'hrEmp'], reportRecipients: ['hrEmp'], empLists: ['hrEmp'],
  payMonths: ['hrPay'], hrxTpl: ['hrPay'], penCfg: ['hrPol'], rewCfg: ['hrPol'], companyInfo: ['hrPol', 'hrDoc'],
  contracts: ['hrDoc'], extContracts: ['hrDoc'], contractsTexts: ['hrDoc'] };
function hrSecsOf(name, ws) {
  if (ws === 'f') return ['fin'];
  if (HR_COL[name]) return HR_COL[name];
  if (/^pay_\d{4}-\d{2}$/.test(name)) return ['hrPay'];
  if (/^tpl\./.test(name)) return ['hrDoc'];
  return HR_SECS;
}
function hrPermsOf(u) {
  var o = {};
  if (!u) return o;
  if (u.role === 'admin') { HR_SECS.forEach(function (k) { o[k] = 'e'; }); o.hrB = 'e'; o.fin = 'e'; o.admin = true; return o; }
  if (u.role === 'user') { HR_SECS.forEach(function (k) { o[k] = 'e'; }); o.hrB = 'e'; o.fin = 'e'; return o; }   // v41: محرر النظام = كل حاجة من غير إعدادات المدير
  if (u.role !== 'custom') return o;
  var p = permsOf(u);
  if (p.fin) o.fin = p.fin; if (p.finEd) o.finEd = true;   // v43: محرر حسابات = يسجّل بس (من غير الأرباح والخسائر والإعدادات)   // v41.1: نظام الموارد البشرية للمدير ومحرري النظام بس — المخصص ممكن ياخد «الحسابات» بس
  return o;
}
function hrHas(P) { return HR_SECS.some(function (k) { return !!P[k]; }); }
function hrLvl(P, ws, sec) {
  if (ws === 'f') return P.fin || '';   // v40: النظام f = بيانات نظام الحسابات
  var p = P[sec] || '';
  if (ws === 'b') { if (!P.hrB) return ''; if (P.hrB === 'v' && p === 'e') p = 'v'; }
  return p;
}
function hrCanRead(P, ws) { if (ws === 'f') return !!P.fin; return HR_SECS.some(function (k) { return !!hrLvl(P, ws, k); }); }
function hrCanWrite(P, ws, name) { if (ws === 'f' && P.finEd && /^fin(Cfg|Settings)$/.test(name)) return false; return hrSecsOf(name, ws).some(function (k) { return hrLvl(P, ws, k) === 'e'; }); }
function hrAnyWrite(P, ws) { if (ws === 'f') return P.fin === 'e'; return HR_SECS.some(function (k) { return hrLvl(P, ws, k) === 'e'; }); }

async function hrAuth(token) {
  if (!token) fail(NOT_LOGGED);
  var r = await sql`select u.id, u.username, u.full_name, u.role, u.scope_type, u.scope_name, u.national_id, u.hr_link, u.sys, u.position from apache.sessions s join apache.users u on u.id = s.user_id
    where s.token_hash = ${sha(token)} and s.expires_at > now()`;
  if (!r.length) fail(NOT_LOGGED);
  var x = r[0];
  return { id: Number(x.id), username: x.username, fullName: x.full_name || '', role: x.role, scopeType: x.scope_type || '', scopeName: x.scope_name || '', nationalId: x.national_id || '', hrLink: x.hr_link || '', sys: x.sys || '', position: x.position || '' };
}
async function hrVers(db, ws) {
  var o = {};
  (await db`select name, ver from apache.hr_kv where ws = ${ws}`).forEach(function (r) { o[r.name] = r.ver; });
  return o;
}
async function hrRead(db, ws, name) {
  var r = await db`select value from apache.hr_kv where ws = ${ws} and name = ${name}`;
  return r.length ? JSON.parse(r[0].value) : undefined;
}
// بيكتب مجموعة (ويحتفظ بالنسخة القديمة في السجل)
async function hrWrite(db, ws, name, value, by) {
  var old = await db`select value from apache.hr_kv where ws = ${ws} and name = ${name}`;
  if (value === null || value === undefined) {
    if (old.length) { await db`insert into apache.hr_hist (ws, name, value, by) values (${ws}, ${name}, ${old[0].value}, ${by})`; await db`delete from apache.hr_kv where ws = ${ws} and name = ${name}`; }
    return '';
  }
  var txt = JSON.stringify(value), ver = newVer();
  if (txt.length > 20 * 1024 * 1024) fail('البيانات كبيرة جداً (' + name + ')');
  if (old.length && old[0].value === txt) { var v0 = await db`select ver from apache.hr_kv where ws = ${ws} and name = ${name}`; return v0[0].ver; }
  if (old.length) {
    await db`insert into apache.hr_hist (ws, name, value, by) values (${ws}, ${name}, ${old[0].value}, ${by})`;
    await db`delete from apache.hr_hist where ws = ${ws} and name = ${name} and n < (select n from apache.hr_hist where ws = ${ws} and name = ${name} order by n desc offset ${HR_KEEP - 1} limit 1)`;
  }
  await db`insert into apache.hr_kv (ws, name, value, ver, size, updated_at, updated_by) values (${ws}, ${name}, ${txt}, ${ver}, ${txt.length}, now(), ${by})
    on conflict (ws, name) do update set value = excluded.value, ver = excluded.ver, size = excluded.size, updated_at = now(), updated_by = excluded.updated_by`;
  return ver;
}

/* ---------- فصل الموظفين بين النظامين (نفس منطق storage.js القديم بالظبط) ---------- */
function hrNoIns(e) { return !!e && (e.insured === false || e.insured === 'غير مؤمن عليه'); }
function hrHomeOf(e) { return hrNoIns(e) ? 'b' : 'a'; }
function hrEmpsOf(db) { db.kv = db.kv || {}; if (!Array.isArray(db.kv.employees)) db.kv.employees = []; return db.kv.employees; }
function hrFreeId(list, id) {
  var m = /^(.*?)(\d+)$/.exec(String(id));
  var p = m ? m[1] : String(id) + '-', w = m ? m[2].length : 4;
  var n = list.reduce(function (mx, x) { var s = String(x.id); return s.indexOf(p) === 0 ? Math.max(mx, parseInt(s.slice(p.length), 10) || 0) : mx; }, 0) + 1;
  return p + String(n).padStart(w, '0');
}
function hrMovePay(src, dst, oldId, newId, emp) {
  var sc = src.kv.payrollCfg;
  var prof = sc && sc.prof && sc.prof[oldId];
  if (prof || (sc && Array.isArray(sc.shifts))) {
    var dc = (dst.kv.payrollCfg = dst.kv.payrollCfg || {});
    dc.prof = dc.prof || {};
    var np = Object.assign({}, prof || {});
    var sh = sc && Array.isArray(sc.shifts) && sc.shifts.find(function (x) { return x.n === emp.schedule; });
    var known = (dc.shifts || [{ id: 's1' }, { id: 's2' }, { id: 's3' }, { id: 's4' }, { id: 's5' }, { id: 's6' }]).some(function (x) { return sh && x.id === sh.id; });
    if (sh && known) np.shift = sh.id;
    if (Object.keys(np).length) dc.prof[newId] = np;
    if (prof) delete sc.prof[oldId];
  }
  Object.keys(src.kv).forEach(function (k) {
    if (!/^pay_\d{4}-\d{2}$/.test(k)) return;
    var M = src.kv[k];
    if (!M || M.closed) return;
    var att = M.att && M.att[oldId];
    var mine = (M.tx || []).filter(function (t) { return String(t.emp) === oldId; });
    if (!att && !mine.length) return;
    var D = (dst.kv[k] = dst.kv[k] || { att: {}, tx: [], closed: null });
    D.att = D.att || {}; D.tx = D.tx || [];
    if (att) { D.att[newId] = att; delete M.att[oldId]; }
    M.tx = (M.tx || []).filter(function (t) { return String(t.emp) !== oldId; });
    mine.forEach(function (t) { t.emp = newId; D.tx.push(t); });
    var ix = (dst.kv.payMonths = Array.isArray(dst.kv.payMonths) ? dst.kv.payMonths : []);
    var mo = k.slice(4);
    if (ix.indexOf(mo) < 0) { ix.push(mo); ix.sort(); }
  });
}
function hrMoveMisplaced(src, dst, srcWs, moves) {
  var sl = hrEmpsOf(src), dl = hrEmpsOf(dst);
  var go = sl.filter(function (e) { return e && hrHomeOf(e) !== srcWs; });
  if (!go.length) return 0;
  go.forEach(function (e) {
    var oldId = String(e.id);
    var twin = e.nationalId && dl.find(function (x) { return x && x.nationalId === e.nationalId; });
    if (twin) { e.id = twin.id; dl[dl.indexOf(twin)] = e; }
    else {
      if (dl.some(function (x) { return x && String(x.id) === oldId; })) e.id = hrFreeId(dl, oldId);
      dl.push(e);
    }
    hrMovePay(src, dst, oldId, String(e.id), e);
    if (moves) moves.push({ from: srcWs + ':' + oldId, to: (srcWs === 'a' ? 'b' : 'a') + ':' + String(e.id) });
  });
  src.kv.employees = sl.filter(function (e) { return !(e && hrHomeOf(e) !== srcWs); });
  return go.length;
}
function hrDedupe(a, b) {
  var A = hrEmpsOf(a), B = hrEmpsOf(b), byN = new Map(), n = 0;
  B.forEach(function (e) { if (e && e.nationalId) byN.set(e.nationalId, e); });
  A.slice().forEach(function (x) {
    var y = x && x.nationalId && byN.get(x.nationalId);
    if (!y) return;
    if (String(x.updatedAt || '') >= String(y.updatedAt || '')) b.kv.employees = hrEmpsOf(b).filter(function (e) { return e !== y; });
    else a.kv.employees = hrEmpsOf(a).filter(function (e) { return e !== x; });
    n++;
  });
  return n;
}
async function hrLoadPaySet(db, ws) {
  var kv = {};
  (await db`select name, value from apache.hr_kv where ws = ${ws} and (name in ('employees', 'payrollCfg', 'payMonths') or starts_with(name, 'pay_'))`).forEach(function (r) {
    if (r.name === 'employees' || r.name === 'payrollCfg' || r.name === 'payMonths' || /^pay_\d{4}-\d{2}$/.test(r.name)) kv[r.name] = JSON.parse(r.value);
  });
  return { kv: kv };
}
// بيظبط النظامين مع بعض ويكتب اللي اتغير بس. بيرجع عدد الموظفين اللي اتنقلوا/اتشالوا
async function hrReconcile(db, by, moves) {
  var A = await hrLoadPaySet(db, 'a'), B = await hrLoadPaySet(db, 'b');
  var before = { a: {}, b: {} };
  Object.keys(A.kv).forEach(function (k) { before.a[k] = JSON.stringify(A.kv[k]); });
  Object.keys(B.kv).forEach(function (k) { before.b[k] = JSON.stringify(B.kv[k]); });
  var n = hrDedupe(A, B) + hrMoveMisplaced(A, B, 'a', moves) + hrMoveMisplaced(B, A, 'b', moves);
  if (!n) return 0;
  var sets = [['a', A], ['b', B]];
  for (var i = 0; i < sets.length; i++) {
    var w = sets[i][0], X = sets[i][1];
    var keys = Object.keys(X.kv);
    for (var j = 0; j < keys.length; j++) if (JSON.stringify(X.kv[keys[j]]) !== before[w][keys[j]]) await hrWrite(db, w, keys[j], X.kv[keys[j]], by + ' (نقل تلقائي حسب التأمين)');
  }
  return n;
}

/* ---------- الصور (Supabase Storage) ---------- */
async function hrBucket() {
  if (CH.hrBucket) return;
  try { await chStorage('POST', '/bucket', { id: HR_BUCKET, name: HR_BUCKET, public: false, file_size_limit: HR_MAX_FILE }); }
  catch (e) { if (!(e.status === 400 || e.status === 409) || !/exist|Duplicate/i.test(String(e.message))) throw e; }
  CH.hrBucket = true;
}
function hrOkFile(n) { n = String(n || ''); return HR_FILE_RE.test(n) && n.indexOf('..') < 0 && HR_IMG_RE.test(n); }
async function hrSign(ws, names) {
  names = (Array.isArray(names) ? names : []).map(String).filter(hrOkFile).slice(0, 500);
  if (!names.length) return {};
  var k = chKeys(), out = {}, paths = names.map(function (n) { return ws + '/' + n; });
  for (var i = 0; i < paths.length; i += 100) {
    var r = await chStorage('POST', '/object/sign/' + HR_BUCKET, { expiresIn: 24 * 3600, paths: paths.slice(i, i + 100) });
    (Array.isArray(r) ? r : []).forEach(function (x) {
      if (x && x.signedURL && x.path && !x.error) out[String(x.path).slice(2)] = k.url + '/storage/v1' + (x.signedURL.charAt(0) === '/' ? '' : '/') + x.signedURL;
    });
  }
  return out;
}

/* ---------- موظفين الموارد البشرية = المصدر لفريق المتابعة وفريق التسويق ---------- */
function hrLeft(e) { return !!(e && (e.endDate || /استقال|منته|resign|ترك|فصل/i.test(String(e.status || '')))); }
function hrKind(e) {
  var t = String((e && e.title) || '') + ' ' + String((e && e.department) || '');
  if (/follow|فلو|متابع/i.test(t)) return 'fu';
  if (/recruit|تسويق|استقطاب|مسوق|مسوّق|تحضير|تواصل/i.test(t)) return 'mk';
  return '';
}
function hrPerson(ws, e) {
  return { hid: ws + ':' + String(e.id), name: String(e.nameAr || e.name || '').trim(), phone: String(e.phone || '').trim(), title: String(e.title || ''),
    department: String(e.department || ''), company: String(e.company || ''), kind: hrKind(e), left: hrLeft(e) };
}
async function hrPeople(db, withB) {
  var out = [], wss = withB ? ['a', 'b'] : ['a'];
  for (var i = 0; i < wss.length; i++) {
    var l = await hrRead(db, wss[i], 'employees');
    (Array.isArray(l) ? l : []).forEach(function (e) { if (isPlain(e) && e.id != null && String(e.nameAr || e.name || '').trim()) out.push(hrPerson(wss[i], e)); });
  }
  return out;
}
// v40: تنفيذ حاجة على بيانات البرنامج الرئيسية (الحسابات/الجهات) من جوه الموارد البشرية — بنفس القفل والطابور
function hrMainTx(fn, by, how) {
  return serial(async function () {
    try {
      var res = await sql.begin(async function (tx) {
        await tx`select pg_advisory_xact_lock(84211022)`;
        await loadSnap(tx);
        AUDIT_BY = by || 'الموارد البشرية (تحديث تلقائي)'; AUDIT_HOW = how || '';
        var r = await fn(tx);
        if (accNeedsCheck()) await accAutoMerge();   // v44: أي حساب مكرر (موظف + حساب تاني لنفس الشخص) بيتدمج لوحده
        await flush(tx);
        return r;
      });
      afterCommit();
      if (CH_WELCOME.length) { var wl = CH_WELCOME; CH_WELCOME = []; later(chatWelcome(wl)); }
      return res;
    } finally { S = null; CH_WELCOME = []; }
  });
}
// بعد أي حفظ للموظفين: الاسم/التليفون الجديد بيتطبّق على طول على جهات إدارة طلبات وسجلات الاستقطاب المربوطة بيهم
// v40: ولو موظف اتنقل بين النظامين (كوده ممكن يتغير) الربط وحساب الموظف بيتنقلوا معاه

/* ---------- v43: الإضافة التلقائية من الموارد البشرية لباقي الأنظمة ---------- */
function hrAutoRole(p) {
  var t = String(p.title || '').trim();
  if (/مسؤول\s*(ال)?[أا]داء|performance/i.test(t)) return { u: 'perf' };
  if (/مسؤول\s*(ال)?تواصل/.test(t)) return { r: 'comm' };
  if (/مسؤول\s*(ال)?تسويق|مسؤول متابعة تيم الاستقطاب/.test(t)) return { r: 'mgr' };
  if (/مسؤول\s*(ال)?تشغيل/.test(t)) return { u: 'ops' };
  if (/recruiter|ريكروتر|مسو[ّ]?ق/i.test(t)) return { r: 'mk' };
  if (/follow|فلو/i.test(t) && !/مسؤول/.test(t)) return { u: 'followup' };
  return null;
}
async function hrAutoAdd(people, mv, del) {
  var units = colRead(ORG_NAME); units = Array.isArray(units) ? units : [];
  var staff = rcStaffList(), n = 0, uch = false, add = [], sch = false;
  var linkedU = {}, linkedS = {};
  units.forEach(function (u) { if (isPlain(u) && u.hrId) linkedU[u.hrId] = 1; });
  staff.forEach(function (x) { if (x.hrId) linkedS[x.hrId] = 1; });
  people.forEach(function (p) {
    if (p.left || !p.name || (del && del[p.hid])) return;
    var role = hrAutoRole(p); if (!role) return;
    if (role.u) {
      if (linkedU[p.hid]) return;
      var same = units.filter(function (u) { return isPlain(u) && u.type === role.u && nkey(u.name) === nkey(p.name); })[0];
      if (same) { if (!same.hrId) { same.hrId = p.hid; uch = true; } return; }   // موجود بنفس الاسم: بنربطه بس
      var o = { id: 'o' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), type: role.u, name: p.name, hrId: p.hid };
      var ph = rcPhone(p.phone); if (/^01[0125]\d{8}$/.test(ph)) o.phone = ph;
      if (role.u === 'followup') { o.zones = []; o.shift = 'نهاري'; }
      units.push(o); linkedU[p.hid] = 1; uch = true; add.push(p.name + ' ← ' + (role.u === 'followup' ? 'تيم المتابعة' : role.u === 'perf' ? 'مسؤولين الأداء' : 'مسؤولين التشغيل'));
    } else {
      if (linkedS[p.hid]) return;
      var s0 = staff.filter(function (x) { return x.type === role.r && nkey(x.name) === nkey(p.name); })[0];
      if (s0) { if (!s0.hrId) { s0.hrId = p.hid; sch = true; } return; }
      var ph2 = rcPhone(p.phone), x = { type: role.r, name: p.name, phone: /^01[0125]\d{8}$/.test(ph2) ? ph2 : '', hrId: p.hid };
      if (role.r === 'mk') x.shift = 'نهاري';
      staff.push(x); linkedS[p.hid] = 1; sch = true; add.push(p.name + ' ← ' + RC_STAFF_T[role.r]);
    }
  });
  if (uch) { writeCollection(ORG_NAME, units); bump(ORG_NAME); n++; }
  if (sch) { await rcStaffSave({ list: staff }); n++; }
  if (add.length) opLog('hr', 'إضافة تلقائية من الموارد البشرية لباقي الأنظمة', { 'اتضافوا': add.join('، ').slice(0, 1500) });
  return n;
}
async function hrSyncLinks(moves, gone, who) {
  var people = await hrPeople(sql, true), by = {}, mv = {}, ids = {};
  people.forEach(function (p) { by[p.hid] = p; ids[p.hid.slice(2)] = 1; });
  (moves || []).forEach(function (m) { if (m && m.from && m.to && m.from !== m.to) mv[m.from] = m.to; });
  // v42: اللي اتمسح من الموارد البشرية (ومش موجود في النظام التاني ولا اتنقل) بيتشال من كل الأنظمة
  var del = {};
  (gone || []).forEach(function (k) { if (!mv[k] && !ids[k.slice(2)] && /^[ab]:/.test(k)) del[k] = 1; });
  return hrMainTx(async function () {
    AUDIT_HOW = 'تعديل بيانات موظف في الموارد البشرية';
    var n = 0, units = colRead(ORG_NAME);
    if (Object.keys(del).length) {
      AUDIT_HOW = 'حذف موظف من الموارد البشرية (اتشال من كل الأنظمة)';
      var lu = colRead(ORG_NAME), du = (Array.isArray(lu) ? lu : []).filter(function (u) { return isPlain(u) && u.hrId && del[u.hrId]; });
      var st0 = rcStaffList(), ds = st0.filter(function (x) { return x.hrId && del[x.hrId]; });
      var us0 = readUsers(), uch = false, dropIds = {};
      us0.forEach(function (u) {
        if (u.role === 'admin') return;
        if (u.role === 'emp' && del[u.scopeType + ':' + u.scopeName]) dropIds[u.id] = 1;
        if (u.role === 'viewer' && du.length) {
          var mine = du.filter(function (x) { return x.type === u.scopeType; }).map(function (x) { return nkey(x.name); });
          if (mine.length && u.scopeName && u.scopeName !== ALL_SCOPE) {
            var nm = splitScope(u.scopeName), left = nm.filter(function (x) { return mine.indexOf(nkey(x)) < 0; });
            if (left.length !== nm.length) { if (left.length) { u.scopeName = left.join(' | '); uch = true; } else dropIds[u.id] = 1; }
          }
        }
        if (u.role === 'recruit' && ds.some(function (g) { return RC_SUB[u.scopeType] === g.type && nkey(u.scopeName) === nkey(g.name); })) dropIds[u.id] = 1;
        if (u.hrLink && del[u.hrLink]) { u.hrLink = ''; uch = true; }
      });
      if (uch || Object.keys(dropIds).length) { writeUsers(us0.filter(function (u) { return !dropIds[u.id]; })); n++; }
      if (du.length) { writeCollection(ORG_NAME, lu.filter(function (u) { return !(isPlain(u) && u.hrId && del[u.hrId]); })); bump(ORG_NAME); n++; }
      if (ds.length) { await rcStaffSave({ list: st0.filter(function (x) { return !(x.hrId && del[x.hrId]); }) }); n++; }
      units = colRead(ORG_NAME);
      AUDIT_HOW = 'تعديل بيانات موظف في الموارد البشرية';
    }
    // v43: اللي يتضاف في الموارد البشرية (متابعة، مسوّق، مسؤول تسويق/أداء/تواصل/تشغيل) بيتضاف لوحده في باقي الأنظمة
    try { n += await hrAutoAdd(people, mv, del); } catch (e) { console.error('hrAutoAdd', e); }
    units = colRead(ORG_NAME);
    if (Object.keys(mv).length) {
      var l1 = colRead(ORG_NAME), c1 = false;
      (Array.isArray(l1) ? l1 : []).forEach(function (u) { if (isPlain(u) && u.hrId && mv[u.hrId]) { u.hrId = mv[u.hrId]; c1 = true; } });
      if (c1) { writeCollection(ORG_NAME, l1); bump(ORG_NAME); n++; }
      var s1 = rcStaffList(), c2 = false;
      s1.forEach(function (x) { if (x.hrId && mv[x.hrId]) { x.hrId = mv[x.hrId]; c2 = true; } });
      if (c2) { await rcStaffSave({ list: s1 }); n++; }
      var us = readUsers(), c3 = false;
      us.forEach(function (u) { var k = u.role === 'emp' ? u.scopeType + ':' + u.scopeName : ''; if (k && mv[k]) { var p = mv[k].split(':'); u.scopeType = p[0]; u.scopeName = p.slice(1).join(':'); c3 = true; } if (u.hrLink && mv[u.hrLink]) { u.hrLink = mv[u.hrLink]; c3 = true; } });
      if (c3) { writeUsers(us); n++; }
      units = colRead(ORG_NAME);
    }
    (Array.isArray(units) ? units : []).slice().forEach(function (u) {
      if (!isPlain(u) || !u.hrId || !by[u.hrId]) return;
      var p = by[u.hrId];
      if (p.name && p.name !== u.name) {
        if (ORG_FIELD[u.type]) orgRename({ type: u.type, from: u.name, to: p.name, id: u.id });
        else { var l0 = colRead(ORG_NAME); l0.forEach(function (x) { if (String(x.id) === String(u.id)) x.name = p.name; }); writeCollection(ORG_NAME, l0); bump(ORG_NAME); }
        n++;
      }
    });
    var l2 = colRead(ORG_NAME), ch2 = false;
    (Array.isArray(l2) ? l2 : []).forEach(function (u) { if (isPlain(u) && u.hrId && by[u.hrId] && by[u.hrId].phone && by[u.hrId].phone !== u.phone) { u.phone = by[u.hrId].phone; ch2 = true; n++; } });
    if (ch2) { writeCollection(ORG_NAME, l2); bump(ORG_NAME); }
    var st = rcStaffList(), sch = false;
    st.forEach(function (s) {
      var p = s.hrId && by[s.hrId]; if (!p) return;
      if (p.name && p.name !== s.name) { s.name = p.name; sch = true; }
      var ph = rcPhone(p.phone); if (ph && /^01[0125]\d{8}$/.test(ph) && ph !== s.phone) { s.phone = ph; sch = true; }
    });
    if (sch) { await rcStaffSave({ list: st }); n++; }
    // اسم حساب الموظف بيتحدّث مع اسمه في الموارد البشرية
    var us2 = readUsers(), c4 = false;
    us2.forEach(function (u) { var p = u.role === 'emp' && by[u.scopeType + ':' + u.scopeName]; if (p && p.name && p.name !== u.fullName) { u.fullName = p.name; c4 = true; } });
    if (c4) { writeUsers(us2); n++; }
    return n;
  }, who ? who + ' (من الموارد البشرية)' : undefined);
}

/* ---------- v40: حساب الموظف (مشاهد لنفسه بس) ---------- */
// بيلاقي الموظف بتاع الحساب: بالكود في نظامه، ولو اتنقل/اتغير كوده بالرقم القومي
async function hrEmpOf(u, hid) {
  hid = String(hid || hrLinkFrom(u) || ''); if (!HR_LINK_RE.test(hid)) fail('حسابك مش مربوط بموظف في الموارد البشرية — كلّم مدير النظام');
  var ws = hid.charAt(0) === 'b' ? 'b' : 'a', id = hid.slice(2), nid = String(u.nationalId || '');
  var l = await hrRead(sql, ws, 'employees'), e = (Array.isArray(l) ? l : []).find(function (x) { return isPlain(x) && String(x.id) === id; });
  if (e && (!nid || !e.nationalId || String(e.nationalId) === nid)) return { ws: ws, e: e };
  if (/^\d{14}$/.test(nid)) {
    var wss = ['a', 'b'];
    for (var i = 0; i < 2; i++) {
      var l2 = await hrRead(sql, wss[i], 'employees'), e2 = (Array.isArray(l2) ? l2 : []).find(function (x) { return isPlain(x) && String(x.nationalId || '') === nid; });
      if (e2) return { ws: wss[i], e: e2 };
    }
  }
  if (e) return { ws: ws, e: e };
  fail('بياناتك مش موجودة في الموارد البشرية — كلّم الإدارة');
}
var EMP_HR = {};
var HR_DOCS = ['أصل شهادة الميلاد (كمبيوتر)', 'أصل شهادة التجنيد (للذكور)', 'إفادة قيد للطلاب الجامعيين', 'أصل شهادة المؤهل أو إفادة تخرج', 'كعب عمل', 'فيش جنائي حديث باسم الشركة', 'نموذج 111 كشف طبي (التأمين الطبي)', 'صورة بطاقة الرقم القومي (سارية)', 'بيان الحالة التأمينية', 'إخلاء طرف لآخر عمل', 'صورة شهادة الخبرة (لبعض الوظائف)', 'إيصال كهرباء/غاز أو عقد إيجار حديث', 'شهادة صحية معتمدة (عمال البوفيه فقط)'];   // نفس ترتيب صفحة الموظفين
EMP_HR['GET /api/hr/me'] = async function (u, d, link) {
  var R = await hrEmpOf(u, link), e = R.e, ws = R.ws;
  var months = (await sql`select name from apache.hr_kv where ws = ${ws} and starts_with(name, 'pay_')`).map(function (r) { return r.name.slice(4); }).filter(function (m) { return /^\d{4}-\d{2}$/.test(m); }).sort();
  var month = /^\d{4}-\d{2}$/.test(String(d.month || '')) ? String(d.month) : curMonth().slice(0, 7);
  var pm = await hrRead(sql, ws, 'pay_' + month), cfg = await hrRead(sql, ws, 'payrollCfg') || {};
  var att = isPlain(pm) && isPlain(pm.att) ? (pm.att[String(e.id)] || {}) : {};
  var prof = isPlain(cfg.prof) ? (cfg.prof[String(e.id)] || {}) : {};
  var shifts = (Array.isArray(cfg.shifts) ? cfg.shifts : []).filter(isPlain).map(function (x) { return { id: x.id, n: x.n || x.name || '', start: x.start || '', end: x.end || '', flex: !!x.flex }; });
  var photo = '';
  var pr = /^uploads\/([\w.-]{1,150})$/.exec(String(e.photo || ''));
  if (pr) { try { photo = (await hrSign(ws, [pr[1]]))[pr[1]] || ''; } catch (x) {} }
  var pick = ['nameAr', 'name', 'title', 'department', 'company', 'hireDate', 'phone', 'status', 'schedule', 'workHours',
    'nameEn', 'nationalId', 'birthDate', 'gender', 'nationality', 'marital', 'children', 'phone2', 'email', 'address', 'emName', 'emRel', 'emPhone', 'manager', 'location', 'empType',
    'probationEnd', 'contractStart', 'contractEnd', 'salary', 'insured', 'payType', 'payMethod', 'bank', 'account', 'insStatus', 'insNo', 'insDate', 'contractNo', 'education', 'university', 'gradYear', 'endDate'], emp = { id: e.id };
  pick.forEach(function (k) { if (e[k] != null && e[k] !== '' && typeof e[k] !== 'object') emp[k] = e[k]; });
  emp.open = !!(e.openHours || e.open || prof.open);
  var dd = isPlain(e.docs) ? e.docs : {}; emp.docs = { ok: 0, miss: [], n: 0 };   // v41.1: المصوغات (من غير الصور)
  HR_DOCS.forEach(function (nm, i) { var v = dd[i]; if (v === 'n') return; emp.docs.n++; if (v === '1') emp.docs.ok++; else emp.docs.miss.push(nm); });
  // v41.1: مرتباته (الشهور المقفولة بس — نسخة ثابتة) + حركاته المالية في الشهر المختار (خصومات، سلف، إضافي، مكافآت)
  var pays = [], last = months.slice(-24);
  for (var i = 0; i < last.length; i++) {
    var mm = last[i] === month ? pm : await hrRead(sql, ws, 'pay_' + last[i]);
    var rr = isPlain(mm) && isPlain(mm.closed) && isPlain(mm.closed.rows) ? mm.closed.rows[String(e.id)] : null;
    if (isPlain(rr)) pays.push({ mo: last[i], r: rr });
  }
  var tx = (isPlain(pm) && Array.isArray(pm.tx) ? pm.tx : []).filter(function (t) { return isPlain(t) && String(t.emp) === String(e.id); })
    .map(function (t) { return { date: t.date || '', type: t.type || '', amt: Number(t.amt) || 0, hours: Number(t.hours) || 0, reason: String(t.reason || '').slice(0, 300) }; });
  return { emp: emp, photo: photo, ws: ws, hid: ws + ':' + String(e.id), month: month, months: months, att: att, shifts: shifts,
    myShift: prof.shift || (shifts[0] && shifts[0].id) || '', cfg: { lateT1: cfg.lateT1 == null ? 15 : cfg.lateT1, graceOut: Number(cfg.graceOut) || 0 },
    closed: !!(isPlain(pm) && pm.closed), pays: pays.reverse(), tx: tx };
};
EMP_HR['POST /api/hr/mypass'] = async function (u, d) {
  if (!HASH_RE.test(String(d.passHash || '')) || String(d.passPlain || '').length < 6) fail('كلمة المرور لازم تكون 6 حروف أو أرقام على الأقل');
  return hrMainTx(function () {
    var us = readUsers(), me = us.find(function (x) { return x.id === u.id; });
    if (!me) fail(NOT_LOGGED);
    setPw(me, d); me.mustChange = ''; writeUsers(us);
    return { success: true };
  }, (u.fullName || u.username) + ' (موظف)', 'غيّر كلمة المرور بنفسه');
};

/* ---------- v40: إدارة حسابات الموظفين (المدير) ---------- */
function hrAccounts() {   // جوه hrMainTx (فك تشفير الباسوردات محتاج إعدادات البرنامج)
  return hrMainTx(function () {
    var all = readUsers();
    var out = all.filter(function (u) { return u.role === 'emp'; }).map(function (u) { return { id: Number(u.id), username: u.username, name: u.fullName || '', hid: (u.scopeType || 'a') + ':' + (u.scopeName || ''), phone: u.phone || '', pw: u.passEnc ? decPw(u.passEnc) : '', createdAt: u.createdAt || '' }; });
    // v44: الموظف اللي ليه حساب تاني مربوط بيه (متابعة / مسوّق / مخصص ...) = عنده حساب خلاص (مش محتاج حساب موظف)
    var linked = all.filter(function (u) { return u.role !== 'emp'; }).map(function (u) { var l = hrLinkSnap(u); return l ? { id: Number(u.id), username: u.username, name: u.fullName || u.username, hid: l, role: roleTxt(u), main: true } : null; }).filter(Boolean);
    return out.concat(linked);
  });
}
async function hrAccountsSave(u, d) {
  var people = await hrPeople(sql, true), by = {}, nids = {};
  people.forEach(function (p) { by[p.hid] = p; });
  for (var w = 0; w < 2; w++) { var l = await hrRead(sql, ['a', 'b'][w], 'employees'); (Array.isArray(l) ? l : []).forEach(function (e) { if (isPlain(e)) nids[['a', 'b'][w] + ':' + e.id] = String(e.nationalId || ''); }); }
  var make = Array.isArray(d.make) ? d.make.slice(0, 500) : [], reset = Array.isArray(d.reset) ? d.reset.slice(0, 500) : [], del = Array.isArray(d.del) ? d.del.slice(0, 500).map(Number) : [];
  return hrMainTx(async function () {
    var users = readUsers(), made = [], skipped = [], nr = 0, nd = 0, linkedNow = [];
    make.forEach(function (x) {
      var username = String(x && x.username || '').trim(), hid = String(x && x.hid || '');
      try {
        var p = by[hid]; if (!p) fail('الموظف مش موجود');
        if (!username || username.length > 60 || !HASH_RE.test(String(x.passHash))) fail('بيانات ناقصة');
        if (users.some(function (q) { return same(q.username, username); })) fail('اسم المستخدم موجود');
        if (users.some(function (q) { return q.role === 'emp' && q.scopeType + ':' + q.scopeName === hid; })) fail('الموظف ده ليه حساب بالفعل');
        // v44: ليه حساب تاني (متابعة / مسوّق / مخصص ...) => منعملهوش حساب تاني، بنربط حسابه الموجود بيه بس
        var main = users.find(function (q) { return q.role !== 'emp' && hrLinkSnap(q) === hid; })
          || (/^\d{14}$/.test(nids[hid] || '') ? users.find(function (q) { return q.role !== 'emp' && q.role !== 'admin' && String(q.nationalId || '') === nids[hid]; }) : null);
        if (main) { if (hrLinkSnap(main) !== hid) main.hrLink = hid; linkedNow.push({ hid: hid, username: main.username }); return; }
        var nid = nids[hid] || '', pp = hid.split(':');
        users.push({ id: nextUserId(users), username: username, fullName: p.name.slice(0, 120), role: 'emp', nationalId: /^\d{14}$/.test(nid) ? nid : '',
          passHash: String(x.passHash), passEnc: encPw(x.passPlain), phone: cleanPhone(p.phone), createdAt: new Date().toISOString(), scopeType: pp[0], scopeName: pp.slice(1).join(':'), mustChange: '1' });
        made.push({ hid: hid, username: username }); CH_WELCOME.push({ id: users[users.length - 1].id, name: p.name, position: p.title || '' });
      } catch (e) { skipped.push({ hid: hid, username: username, why: String(e.message || e) }); }
    });
    reset.forEach(function (x) {
      var q = users.find(function (y) { return y.id === Number(x && x.id) && y.role === 'emp'; });
      if (!q || !HASH_RE.test(String(x.passHash))) return;
      setPw(q, x); q.mustChange = '1'; nr++;
    });
    if (del.length) { var b4 = users.length; users = users.filter(function (q) { return !(q.role === 'emp' && del.indexOf(q.id) >= 0); }); nd = b4 - users.length; }
    if (made.length || nr || nd || linkedNow.length) writeUsers(users);
    if (nd) await S.db`delete from apache.sessions where user_id = any(${del})`;
    linkedNow.forEach(function (x) { skipped.push({ hid: x.hid, username: x.username, why: 'ليه حساب بالفعل (' + x.username + ') — اتربط بيه وصفحته هتظهرله من نفس الحساب' }); });
    return { success: true, made: made, skipped: skipped, reset: nr, deleted: nd, linked: linkedNow.length };
  }, (u.fullName ? u.fullName + ' — ' : '') + u.username, 'حسابات الموظفين (الموارد البشرية)');
}

/* ---------- v40: الأداء (المتابعة من إدارة تشغيل طلبات، والتسويق من الاستقطاب) لموظفين الموارد البشرية ---------- */
var HRP_LBL = { followup: 'متابعة', ops: 'مسؤول تشغيل', perf: 'مسؤول أداء', mk: 'مسوّق', prep: 'تحضير', comm: 'تواصل' };
async function hrPerfRoute(me, d) {
  var P = hrPermsOf(me), onlyHid = '';
  if (!hrHas(P)) {   // v41: أي حساب مربوط بموظف بيشوف أداءه هو بس
    var lk = hrLinkSnap(me); if (!lk) fail('مش مسموحلك بصفحة الأداء');
    var R = await hrEmpOf(me, lk); onlyHid = R.ws + ':' + String(R.e.id);
  }
  var month = /^\d{4}-\d{2}$/.test(String(d.month || '')) ? String(d.month) : curMonth().slice(0, 7);
  var people = await hrPeople(sql, !!onlyHid || !!P.hrB);
  if (onlyHid) people = people.filter(function (p) { return p.hid === onlyHid; });
  else if (d.hid) people = people.filter(function (p) { return p.hid === String(d.hid); });
  var want = {}; people.forEach(function (p) { want[p.hid] = 1; });
  var units = orgUnits().filter(function (u) { return u.hrId && want[u.hrId]; });
  var staff = rcStaffList().filter(function (s) { return s.hrId && want[s.hrId]; });
  var out = {}, C = null, RC = null;
  people.forEach(function (p) { out[p.hid] = { hid: p.hid, name: p.name, title: p.title, department: p.department, kind: p.kind, left: p.left, ops: [], rc: [] }; });
  if (units.length) {
    await preMonth(month); C = mtCompute(month);
    units.forEach(function (u) {
      var f = MT_TYPE_FIELD[u.type], row = C.rows.find(function (r) { return r.type === u.type && nkey(r.name, f) === nkey(u.name, f); });
      out[u.hrId].ops.push({ type: u.type, label: HRP_LBL[u.type] || u.type, name: u.name, shift: u.shift || '', row: row ? stripIds([row])[0] : null });
    });
  }
  if (staff.length) {
    RC = await rcPerf({ r: 'adm' }, { month: month });
    staff.forEach(function (s) {
      var row = s.type === 'mk' ? RC.rows.find(function (e) { return e.type === 'mk' && nkey(e.name) === nkey(s.name); }) : null;
      out[s.hrId].rc.push({ type: s.type, label: HRP_LBL[s.type] || s.type, name: s.name, shift: s.shift || '', row: row || (s.type === 'mk' ? { hires: 0, target: 0, bonus: 0, added: 0, att: 0, frz: 0, active: 0, pct: null } : null) });
    });
  }
  return { month: month, dates: C ? C.dates : [], daysInMonth: C ? C.daysInMonth : new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate(),
    people: Object.keys(out).map(function (k) { return out[k]; }), self: !!onlyHid };
}

/* ---------- v40: مرتبات الشهور المقفولة (إجمالي بس، من غير أسماء) لنظام الحسابات ---------- */
async function hrFinSal() {
  var out = {};
  for (var w = 0; w < 2; w++) {
    var ws = ['a', 'b'][w];
    var rows = await sql`select name, value from apache.hr_kv where ws = ${ws} and starts_with(name, 'pay_')`;
    rows.forEach(function (r) {
      var mo = r.name.slice(4); if (!/^\d{4}-\d{2}$/.test(mo)) return;
      var m = null; try { m = JSON.parse(r.value); } catch (e) {}
      if (!m || !m.closed || !isPlain(m.closed.rows)) return;
      var o = out[mo] || (out[mo] = { net: 0, ins: 0, cost: 0, n: 0 });
      Object.keys(m.closed.rows).forEach(function (k) { var x = m.closed.rows[k] || {}; o.net += Number(x.net) || 0; o.ins += (Number(x.insCo) || 0) + (Number(x.insEmp) || 0); o.cost += Number(x.cost) || 0; o.n++; });
    });
  }
  Object.keys(out).forEach(function (k) { ['net', 'ins', 'cost'].forEach(function (f) { out[k][f] = Math.round(out[k][f] * 100) / 100; }); });
  return out;
}
// أول مرة نظام الحسابات يفتح: المصروفات القديمة (اللي كانت في الموارد البشرية) بتتنقل له لوحدها
var FIN_OLD = ['expenses', 'expTemplates', 'expOverrides', 'expCfg'];
async function finAdopt(by) {
  var have = await sql`select name from apache.hr_kv where ws = 'f' and name = any(${FIN_OLD})`;
  if (have.length) return 0;
  var A = {}, B = {};
  for (var i = 0; i < FIN_OLD.length; i++) { A[FIN_OLD[i]] = await hrRead(sql, 'a', FIN_OLD[i]); B[FIN_OLD[i]] = await hrRead(sql, 'b', FIN_OLD[i]); }
  if (!FIN_OLD.some(function (n) { return A[n] != null || B[n] != null; })) return 0;
  var byId = function (x, y) { var o = [], seen = {}; [x, y].forEach(function (l) { (Array.isArray(l) ? l : []).forEach(function (r) { var k = isPlain(r) && r.id != null ? String(r.id) : JSON.stringify(r); if (!seen[k]) { seen[k] = 1; o.push(r); } }); }); return o; };
  var M = { expenses: byId(A.expenses, B.expenses), expTemplates: byId(A.expTemplates, B.expTemplates) };
  var ov = {}; [B.expOverrides, A.expOverrides].forEach(function (x) { if (isPlain(x)) Object.keys(x).forEach(function (mo) { ov[mo] = Object.assign({}, ov[mo] || {}, x[mo]); }); });
  M.expOverrides = ov;
  var cf = isPlain(A.expCfg) ? JSON.parse(JSON.stringify(A.expCfg)) : isPlain(B.expCfg) ? JSON.parse(JSON.stringify(B.expCfg)) : null;
  if (cf && isPlain(B.expCfg)) ['cats', 'locs'].forEach(function (k) { if (Array.isArray(B.expCfg[k])) cf[k] = (cf[k] || []).concat(B.expCfg[k].filter(function (v) { return (cf[k] || []).indexOf(v) < 0; })); });
  M.expCfg = cf;
  return sql.begin(async function (tx) {
    await tx`select pg_advisory_xact_lock(${HR_LOCK})`;
    var h2 = await tx`select name from apache.hr_kv where ws = 'f' and name = any(${FIN_OLD})`;
    if (h2.length) return 0;
    var n = 0;
    for (var j = 0; j < FIN_OLD.length; j++) if (M[FIN_OLD[j]] != null) { await hrWrite(tx, 'f', FIN_OLD[j], M[FIN_OLD[j]], by + ' (نقل المصروفات من الموارد البشرية)'); n++; }
    return n;
  });
}

var HR_ROUTES = {};
HR_ROUTES['GET /api/hr/boot'] = async function (u, P, ws, d) {
  if (ws === 'f') { try { await finAdopt((u.fullName || u.username)); } catch (e) {} }
  return { user: { id: u.id, username: u.username, name: u.fullName || u.username, role: P.admin ? 'admin' : 'user' },
    perms: P, ws: ws, canB: !!P.hrB, vers: await hrVers(sql, ws), ver: SERVER_VER };
};
HR_ROUTES['GET /api/hr/vers'] = async function (u, P, ws) { return { vers: await hrVers(sql, ws) }; };
HR_ROUTES['POST /api/hr/get'] = async function (u, P, ws, d) {
  var names = (Array.isArray(d.names) ? d.names : []).map(String).filter(function (n) { return HR_NAME_RE.test(n); }).slice(0, 300);
  var have = isPlain(d.have) ? d.have : {}, items = {};
  var rows = d.prefix && /^[\w.-]{1,20}$/.test(String(d.prefix))
    ? await sql`select name, ver, value from apache.hr_kv where ws = ${ws} and (name = any(${names}) or starts_with(name, ${String(d.prefix)}))`
    : await sql`select name, ver, value from apache.hr_kv where ws = ${ws} and name = any(${names})`;
  rows.forEach(function (r) { items[r.name] = have[r.name] === r.ver ? { ver: r.ver, same: true } : { ver: r.ver, value: JSON.parse(r.value) }; });
  names.forEach(function (n) { if (!items[n]) items[n] = { ver: '0', value: null }; });
  return { items: items };
};
HR_ROUTES['POST /api/hr/put'] = async function (u, P, ws, d) {
  var name = String(d.name || '');
  if (!HR_NAME_RE.test(name)) fail('اسم مجموعة بيانات غير صالح');
  if (!hrCanWrite(P, ws, name)) fail('صلاحيتك في القسم ده عرض بس — اطلب من المدير يزوّد صلاحيتك');
  var by = (u.fullName ? u.fullName + ' — ' : '') + u.username, moved = 0, moves = [], gone = [];
  var out = await sql.begin(async function (tx) {
    await tx`select pg_advisory_xact_lock(${HR_LOCK})`;
    var o0 = await tx`select value from apache.hr_kv where ws = ${ws} and name = ${name}`, before = o0.length ? JSON.parse(o0[0].value) : undefined;
    var ver = await hrWrite(tx, ws, name, d.value === undefined ? null : d.value, by);
    if (JSON.stringify(before) !== JSON.stringify(d.value === undefined ? null : d.value)) await hrOpLog(tx, ws, 'تعديل: ' + colLbl(name) + (ws === 'b' ? ' (النظام الثاني)' : ''), colDiff(before, d.value), by);
    if (name === 'employees' && ws !== 'f') {   // v42: الموظفين اللي اتمسحوا من القايمة (بنتأكد بعدين إنهم مش موجودين في أي نظام)
      var nv = Array.isArray(d.value) ? d.value : [], keep = {};
      nv.forEach(function (e) { if (isPlain(e) && e.id != null) keep[String(e.id)] = 1; });
      (Array.isArray(before) ? before : []).forEach(function (e) { if (isPlain(e) && e.id != null && !keep[String(e.id)]) gone.push(ws + ':' + String(e.id)); });
    }
    if (name === 'employees' && ws !== 'f' && !d.noReconcile) moved = await hrReconcile(tx, by, moves);
    return { success: true, ver: moved ? (await hrVers(tx, ws))[name] || ver : ver, moved: moved };
  });
  if (name === 'employees' && ws !== 'f') later(hrSyncLinks(moves, gone, by));
  return out;
};
HR_ROUTES['POST /api/hr/upload'] = async function (u, P, ws, d) {
  if (!hrAnyWrite(P, ws)) fail('صلاحيتك عرض بس');
  var name = String(d.name || ''), z = Number(d.size) || 0;
  if (!hrOkFile(name)) fail('اسم ملف غير صالح');
  if (z <= 0 || z > HR_MAX_FILE) fail('أقصى حجم للصورة 10 ميجا');
  await hrBucket();
  var k = chKeys(), path = ws + '/' + name;
  var r = await fetch(k.url + '/storage/v1/object/upload/sign/' + HR_BUCKET + '/' + path, { method: 'POST', headers: Object.assign(svcHeaders(k, true), { 'x-upsert': 'true' }), body: '{}' });
  var t = await r.text(), j = null; try { j = JSON.parse(t); } catch (e) {}
  if (!r.ok) fail('مقدرناش نجهز رفع الصورة: ' + t.slice(0, 150));
  var url = String((j && (j.url || j.signedURL)) || '');
  if (!url) fail('مقدرناش نجهز رفع الصورة');
  return { url: k.url + '/storage/v1' + (url.charAt(0) === '/' ? '' : '/') + url };
};
HR_ROUTES['POST /api/hr/sign'] = async function (u, P, ws, d) { return { urls: await hrSign(ws, d.names) }; };
HR_ROUTES['POST /api/hr/delfile'] = async function (u, P, ws, d) {
  if (!hrAnyWrite(P, ws)) fail('صلاحيتك عرض بس');
  if (!hrOkFile(d.name)) return { success: true };
  await chStorage('DELETE', '/object/' + HR_BUCKET, { prefixes: [ws + '/' + String(d.name)] }).catch(function () {});
  return { success: true };
};
// للمدير: كل البيانات (للنسخة الاحتياطية)
HR_ROUTES['GET /api/hr/all'] = async function (u, P, ws) {
  if (!P.admin) fail('صلاحية المدير فقط');
  var kv = {};
  (await sql`select name, value from apache.hr_kv where ws = ${ws}`).forEach(function (r) { kv[r.name] = JSON.parse(r.value); });
  return { kv: kv, by: u.fullName || u.username };
};
// للمدير: نقل البيانات القديمة / الاستعادة — أجزاء صغيرة ورا بعض
HR_ROUTES['POST /api/hr/import'] = async function (u, P, ws, d) {
  if (!P.admin) fail('صلاحية المدير فقط');
  var items = isPlain(d.items) ? d.items : {}, names = Object.keys(items);
  if (!names.every(function (n) { return HR_NAME_RE.test(n); })) fail('أسماء المجموعات غير صالحة');
  var by = (u.fullName || u.username) + ' (نقل البيانات)';
  return sql.begin(async function (tx) {
    await tx`select pg_advisory_xact_lock(${HR_LOCK})`;
    if (d.wipe) {
      var all = await tx`select name, value from apache.hr_kv where ws = ${ws}`;
      for (var i = 0; i < all.length; i++) await tx`insert into apache.hr_hist (ws, name, value, by) values (${ws}, ${all[i].name}, ${all[i].value}, ${by + ' — قبل الاستبدال'})`;
      await tx`delete from apache.hr_kv where ws = ${ws}`;
    }
    for (var j = 0; j < names.length; j++) await hrWrite(tx, ws, names[j], items[names[j]], by);
    await hrOpLog(tx, ws, d.wipe ? 'استيراد/استعادة بيانات (استبدال كامل)' : 'استيراد بيانات', { 'المجموعات': names.map(colLbl).join('، ').slice(0, 1500) }, by);
    return { success: true, n: names.length };
  });
};
HR_ROUTES['POST /api/hr/reconcile'] = async function (u, P, ws) {
  if (!P.admin) fail('صلاحية المدير فقط');
  var moves = [];
  var n = await sql.begin(async function (tx) { await tx`select pg_advisory_xact_lock(${HR_LOCK})`; return hrReconcile(tx, u.fullName || u.username, moves); });
  later(hrSyncLinks(moves));
  return { moved: n };
};
HR_ROUTES['GET /api/hr/stats'] = async function (u, P, ws) {
  var r = await sql`select count(*)::int as n, coalesce(sum(size), 0)::bigint as z from apache.hr_kv where ws = ${ws}`;
  var e = await hrRead(sql, ws, 'employees');
  return { collections: r[0].n, size: Number(r[0].z), employees: Array.isArray(e) ? e.length : 0 };
};

// v40: حسابات الموظفين (المدير بس)
HR_ROUTES['GET /api/hr/accounts'] = async function (u, P) { if (!P.admin) fail('صلاحية المدير فقط'); return { accounts: await hrAccounts(), people: await hrPeople(sql, true) }; };
HR_ROUTES['POST /api/hr/accounts'] = async function (u, P, ws, d) { if (!P.admin) fail('صلاحية المدير فقط'); return hrAccountsSave(u, d); };
// v40: نظام الحسابات بيقرا إجمالي المرتبات المقفولة
HR_ROUTES['GET /api/hr/finsal'] = async function (u, P, ws) { if (ws !== 'f' || P.finEd) fail('مش مسموح'); return { sal: await hrFinSal() }; };

/* ================= v47: تسجيل الحضور والانصراف من موبايل الموظف (مضمون ضد التلاعب) =================
   كل بصمة لازم تعدّي على كل الأقفال اللي المدير مفعّلها:
   1) البصمة/الوش (Passkey) من نفس الموبايل المربوط بالموظف — محدش يقدر يبصم لزميله
   2) QR بيتغير كل 15 ثانية على شاشة الفرع — لازم يكون واقف قدامها (صورة الكود بتبوظ بعد ثواني)
   3) الموقع (GPS) جوه دايرة الفرع
   4) سيلفي وقت البصمة بيتحفظ للمراجعة
   5) الوقت من السيرفر نفسه (تغيير ساعة الموبايل مالوش أي تأثير)
   البصمات بتتسحب في صفحة المرتبات من «استيراد ← بصمات الأبلكيشن» زي ملف جهاز البصمة بالظبط. */
var ATT_STEP = 15;            // QR بيتغير كل كام ثانية
var ATT_KEEP_PHOTO = 120;     // السيلفي بيتمسح بعد كام يوم (البصمة نفسها بتفضل)
var ATT_DEF = { on: false, qr: true, gps: true, selfie: true, lat: null, lng: null, radius: 150, maxAcc: 150, gap: 3, branch: '' };
async function attMeta(k) { var r = await sql`select value from apache.meta where key = ${k}`; return r.length ? r[0].value : null; }
async function attCfg() {
  var v = await attMeta('attCfg'), c = {}; try { c = v ? JSON.parse(v) : {}; } catch (e) { c = {}; }
  return Object.assign({}, ATT_DEF, isPlain(c) ? c : {});
}
async function attSecret() {
  var s = await attMeta('attSecret');
  if (s) return s;
  s = randomBytes(32).toString('hex');
  await sql`insert into apache.meta (key, value) values ('attSecret', ${s}) on conflict (key) do nothing`;
  return await attMeta('attSecret');
}
function attHmac(sec, msg) { return createHash('sha256').update(sec + '|' + msg).digest('hex').slice(0, 20); }
function attWin() { return Math.floor(Date.now() / 1000 / ATT_STEP); }
function attDist(a1, o1, a2, o2) {   // بالمتر
  var R = 6371000, r = Math.PI / 180, dA = (a2 - a1) * r, dO = (o2 - o1) * r;
  var x = Math.sin(dA / 2) * Math.sin(dA / 2) + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin(dO / 2) * Math.sin(dO / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}
function attTok() { return randomBytes(24).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
// شاشة الفرع: من غير تسجيل دخول — بالتوكن بتاع الشاشة بس
async function attKioskOf(tok) {
  tok = String(tok || ''); if (tok.length < 20 || tok.length > 80) fail('الشاشة دي مش متسجلة — افتح الرابط من صفحة إدارة البصمة');
  var r = await sql`select id, name, off from apache.att_kiosk where tok_hash = ${sha(tok)}`;
  if (!r.length || r[0].off) fail('الشاشة دي اتلغت أو مش متسجلة — افتح الرابط الجديد من صفحة إدارة البصمة');
  return r[0];
}
async function attQr(d) {
  var k = await attKioskOf(d.kiosk), sec = await attSecret(), w = attWin();
  await sql`update apache.att_kiosk set last_seen = now() where id = ${k.id}`;
  var recent = await sql`select name, kind, to_char(at at time zone ${TZ}, 'HH24:MI') as t from apache.att_punch where kiosk = ${k.id} and at > now() - interval '90 seconds' order by n desc limit 6`;
  var cfg = await attCfg();
  return { code: k.id + '.' + w + '.' + attHmac(sec, k.id + '.' + w), ttl: ATT_STEP - (Math.floor(Date.now() / 1000) % ATT_STEP), step: ATT_STEP,
    name: k.name, branch: cfg.branch || '', now: Date.now(), on: !!cfg.on, recent: recent.map(function (x) { return { name: x.name, kind: x.kind, t: x.t }; }) };
}
// QR صالح = الكود الحالي أو اللي قبله (يعني عمره أقل من 30 ثانية)
async function attQrCheck(code) {
  var m = /^([\w-]{6,40})\.(\d{6,14})\.([0-9a-f]{20})$/.exec(String(code || '').trim());
  if (!m) fail('ده مش كود الحضور بتاع الفرع — صوّر الكود اللي على شاشة الفرع');
  var w = Number(m[2]), now = attWin(), sec = await attSecret();
  if (!safeEq(attHmac(sec, m[1] + '.' + w), m[3])) fail('كود الفرع مش سليم — صوّر الكود اللي على الشاشة');
  if (w > now + 1 || now - w > 1) fail('الكود ده قديم (بيتغير كل ' + ATT_STEP + ' ثانية) — صوّر الكود اللي على الشاشة دلوقتي');
  var k = await sql`select id, name, off from apache.att_kiosk where id = ${m[1]}`;
  if (!k.length || k[0].off) fail('شاشة الفرع دي اتلغت');
  return { id: k[0].id, name: k[0].name, age: Math.max(0, Math.round(Date.now() / 1000 - w * ATT_STEP)) };
}
async function attBindOf(uid) { var r = await sql`select cred_id, dev_id, device, at from apache.att_bind where user_id = ${uid}`; return r.length ? r[0] : null; }
async function attCredsOf(uid, bind) {
  if (bind) return [bind.cred_id];
  return (await sql`select cred_id from apache.passkey where user_id = ${uid} order by coalesce(last_used, created_at) desc limit 10`).map(function (r) { return r.cred_id; });
}
// التأكد من البصمة (Passkey) — نفس فحص الدخول بالبصمة
async function attPkVerify(u, d, chal) {
  var credId = String(d.credId || '');
  var rows = await sql`select user_id, pubkey, alg, rp_id, sign_count from apache.passkey where cred_id = ${credId}`;
  if (!rows.length) fail('البصمة دي مش متسجلة — فعّل البصمة على الموبايل ده من نفس الصفحة');
  var c = rows[0];
  if (Number(c.user_id) !== u.id) fail('البصمة دي مش بتاعة حسابك');
  var host = pkClient(d, 'webauthn.get', chal);
  if (host !== c.rp_id) fail('البصمة دي متسجلة على موقع تاني');
  var ad = pkB64.dec(d.authenticatorData);
  if (ad.length < 37) fail('بيانات البصمة غلط');
  var rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(c.rp_id)));
  for (var i = 0; i < 32; i++) if (ad[i] !== rpHash[i]) fail('بيانات البصمة غلط');
  if (!(ad[32] & 0x01) || !(ad[32] & 0x04)) fail('لازم تأكيد بالبصمة أو الوش أو قفل الموبايل');
  var cnt = ((ad[33] << 24) >>> 0) + (ad[34] << 16) + (ad[35] << 8) + ad[36];
  var cdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', pkB64.dec(d.clientDataJSON)));
  var msg = new Uint8Array(ad.length + 32); msg.set(ad, 0); msg.set(cdHash, ad.length);
  var key = await pkKey(c.pubkey, Number(c.alg)), sig = pkB64.dec(d.signature), ok = false;
  try { ok = Number(c.alg) === -7 ? await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(sig), msg) : await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, sig, msg); } catch (e) { ok = false; }
  if (!ok) fail('البصمة مش مطابقة');
  if (cnt && Number(c.sign_count) && cnt <= Number(c.sign_count)) fail('البصمة دي اتنسخت — كلّم الإدارة');
  await sql`update apache.passkey set sign_count = ${cnt}, last_used = now() where cred_id = ${credId}`;
  return credId;
}
function attPub(cfg) { return { on: !!cfg.on, qr: !!cfg.qr, gps: !!cfg.gps, selfie: !!cfg.selfie, radius: Number(cfg.radius) || 150, branch: cfg.branch || '', placeSet: cfg.lat != null && cfg.lng != null }; }

EMP_HR['GET /api/hr/att/mine'] = async function (u, d, link) {
  var R = await hrEmpOf(u, link), cfg = await attCfg(), bind = await attBindOf(u.id);
  var today = await sql`select n, kind, to_char(at at time zone ${TZ}, 'HH24:MI') as t, to_char(at at time zone ${TZ}, 'YYYY-MM-DD') as ds from apache.att_punch
    where user_id = ${u.id} and at > now() - interval '36 hours' order by n desc limit 12`;
  return { cfg: attPub(cfg), name: R.e.nameAr || R.e.name || u.fullName || u.username, username: u.username,
    bound: bind ? { device: bind.device, at: bind.at, cred: bind.cred_id } : null, creds: await attCredsOf(u.id, bind),
    today: cairoDate(new Date(), true), recent: today.map(function (x) { return { kind: x.kind, t: x.t, ds: x.ds }; }), now: Date.now() };
};
EMP_HR['POST /api/hr/att/start'] = async function (u, d, link) {
  var cfg = await attCfg();
  if (!cfg.on) fail('تسجيل الحضور من الموبايل مقفول — كلّم الإدارة');
  await hrEmpOf(u, link);
  var kiosk = '', age = 0;
  if (cfg.qr) { var q = await attQrCheck(d.qr); kiosk = q.id; age = q.age; }
  var id = pkB64.enc(crypto.getRandomValues(new Uint8Array(12))), chal = pkB64.enc(crypto.getRandomValues(new Uint8Array(32)));
  await sql`delete from apache.att_chal where exp < now()`;
  await sql`insert into apache.att_chal (id, chal, user_id, kiosk, qr_age, exp) values (${id}, ${chal}, ${u.id}, ${kiosk}, ${age}, now() + interval '150 seconds')`;
  var bind = await attBindOf(u.id);
  return { id: id, challenge: chal, creds: await attCredsOf(u.id, bind) };
};
EMP_HR['POST /api/hr/att/punch'] = async function (u, d, link) {
  var cfg = await attCfg();
  if (!cfg.on) fail('تسجيل الحضور من الموبايل مقفول — كلّم الإدارة');
  var kind = d.kind === 'out' ? 'out' : 'in';
  var ch = await sql`delete from apache.att_chal where id = ${String(d.id || '')} returning chal, user_id, kiosk, qr_age, exp > now() as ok`;
  if (!ch.length || !ch[0].ok || Number(ch[0].user_id) !== u.id) fail('خلص الوقت — صوّر كود الفرع تاني');
  if (cfg.qr && !ch[0].kiosk) fail('لازم تصوّر كود الفرع الأول');
  var R = await hrEmpOf(u, link), flags = [];
  // 1) البصمة من الموبايل المربوط
  var credId = await attPkVerify(u, d, ch[0].chal), dev = String(d.dev || '').replace(/[^\w-]/g, '').slice(0, 40), device = String(d.device || '').slice(0, 80);
  var bind = await attBindOf(u.id);
  if (bind && bind.cred_id !== credId) fail('الموبايل ده مش المربوط بحضورك (المربوط: ' + (bind.device || 'موبايل تاني') + ') — لو غيّرت موبايلك كلّم الإدارة تفك الربط');
  if (dev) {
    var other = await sql`select b.user_id, u.full_name from apache.att_bind b left join apache.users u on u.id = b.user_id where b.dev_id = ${dev} and b.user_id <> ${u.id} limit 1`;
    if (other.length) fail('الموبايل ده متسجل عليه حضور موظف تاني (' + (other[0].full_name || '—') + ') — كل موظف يبصم من موبايله هو');
  }
  // 2) الموقع
  var lat = Number(d.lat), lng = Number(d.lng), acc = Number(d.acc), dist = null;
  var hasLoc = isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  if (cfg.gps) {
    if (cfg.lat == null || cfg.lng == null) fail('مكان الفرع لسه متحددش — كلّم الإدارة');
    if (!hasLoc) fail('لازم تفتح الموقع (GPS) وتسمح للأبلكيشن بيه');
    dist = attDist(lat, lng, Number(cfg.lat), Number(cfg.lng));
    var slack = Math.min(isFinite(acc) ? acc : 0, 50);
    if (isFinite(acc) && acc > (Number(cfg.maxAcc) || 150)) fail(acc > 1000 ? 'الموبايل بيدّي موقع تقريبي بس (' + Math.round(acc) + ' متر) — فعّل «الموقع الدقيق» للمتصفح: آيفون: الإعدادات ← الخصوصية ← خدمات الموقع ← Safari ← الموقع الدقيق. أندرويد: اسمح بـ «الموقع الدقيق» لما يسألك' : 'الموقع مش دقيق (' + Math.round(acc) + ' متر) — شغّل الـ GPS واطلع قريب من شباك وجرّب تاني');
    if (dist - slack > (Number(cfg.radius) || 150)) fail('إنت بعيد عن الفرع ' + Math.round(dist) + ' متر — لازم تكون جوه الفرع');
  } else if (hasLoc && cfg.lat != null) dist = attDist(lat, lng, Number(cfg.lat), Number(cfg.lng));
  // 3) السيلفي
  var selfie = String(d.selfie || '');
  if (selfie && (!/^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/.test(selfie) || selfie.length > 400000)) selfie = '';
  if (cfg.selfie && !selfie) fail('لازم صورة سيلفي مع البصمة');
  // 4) مايتكررش في نفس الدقايق
  var gap = Math.max(1, Number(cfg.gap) || 3);
  var last = await sql`select kind, extract(epoch from now() - at)::int as s from apache.att_punch where user_id = ${u.id} order by n desc limit 1`;
  if (last.length && last[0].s < gap * 60) fail('اتسجلت بصمة ليك من ' + Math.max(1, Math.round(last[0].s / 60)) + ' دقيقة — مش محتاج تبصم تاني');
  if (last.length && last[0].kind === kind && last[0].s < 10 * 3600) flags.push(kind === 'in' ? 'حضور مرتين ورا بعض' : 'انصراف مرتين ورا بعض');
  if (!bind) { flags.push('أول بصمة — الموبايل اتربط'); await sql`insert into apache.att_bind (user_id, cred_id, dev_id, device) values (${u.id}, ${credId}, ${dev}, ${device}) on conflict (user_id) do nothing`; }
  else if (dev && !bind.dev_id) await sql`update apache.att_bind set dev_id = ${dev} where user_id = ${u.id}`;
  var name = String(R.e.nameAr || R.e.name || u.fullName || u.username).slice(0, 120);
  var dayNote = '';   // v47.1: البصمة بتتسجل لوحدها في يومه في الحضور
  try { dayNote = await attToDay(R.ws, String(R.e.id), Date.now(), kind); } catch (e) { dayNote = 'مااتسجلتش في الحضور: ' + String((e && e.message) || e).slice(0, 120); }
  if (dayNote) flags.push(dayNote);
  var ins = await sql`insert into apache.att_punch (user_id, ws, emp_id, name, kind, lat, lng, acc, dist, kiosk, qr_age, cred_id, dev, device, flags, selfie)
    values (${u.id}, ${R.ws}, ${String(R.e.id)}, ${name}, ${kind}, ${hasLoc ? lat : null}, ${hasLoc ? lng : null}, ${isFinite(acc) ? acc : null}, ${dist}, ${ch[0].kiosk || ''}, ${Number(ch[0].qr_age) || 0},
      ${credId}, ${dev}, ${device}, ${flags.join('، ')}, ${selfie})
    returning n, to_char(at at time zone ${TZ}, 'HH24:MI') as t, to_char(at at time zone ${TZ}, 'YYYY-MM-DD') as ds`;
  if (Math.random() < 0.05) later(sql`update apache.att_punch set selfie = '' where selfie <> '' and at < now() - make_interval(days => ${ATT_KEEP_PHOTO})`);
  return { success: true, kind: kind, t: ins[0].t, ds: ins[0].ds, name: name, dist: dist == null ? null : Math.round(dist), flags: flags };
};

/* v47.1: كل بصمة بتتسجل لوحدها في يوم الموظف في الحضور (pay_YYYY-MM) — حسب شيفته:
   الحضور = أول بصمة حضور في اليوم، والانصراف = آخر بصمة انصراف. الشيفت الليلي: انصراف 2 بالليل بيتحسب لليوم اللي قبله. */
function attParts(ms) {
  var p = {}; new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = x.value; });
  return { ds: p.year + '-' + p.month + '-' + p.day, t: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
function attDsAdd(ds, n) { var d = new Date(ds + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function attTm(s) { var m = /^(\d{1,2}):(\d{2})/.exec(String(s || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }
function attHm(t) { return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); }
var ST_LBL = { ad: 'غياب بخصم', ac: 'غياب بخصم مبلغ', ae: 'غياب بعذر', wo: 'إجازة أسبوعية', vn: 'إجازة اعتيادية', vc: 'إجازة عارضة', vs: 'إجازة مرضية', vo: 'إجازة بأجر' };
// C = { cfg, months: { 'YYYY-MM': pm }, dirty: {} } — بيحط بصمة واحدة في يومها. بيرجع ملاحظة لو مااتحطتش
async function attPlace(db, ws, C, empId, ms, kind) {
  if (!C.cfg) C.cfg = (await hrRead(db, ws, 'payrollCfg')) || {};
  var cfg = C.cfg, shifts = (Array.isArray(cfg.shifts) ? cfg.shifts : []).filter(isPlain);
  var prof = isPlain(cfg.prof) ? (cfg.prof[empId] || {}) : {};
  var sh = shifts.find(function (s) { return s.id === prof.shift; }) || shifts[0];
  var P = attParts(ms), ds = P.ds, t = P.t;
  var getM = async function (mo) {
    if (!C.months[mo]) { var v = await hrRead(db, ws, 'pay_' + mo); C.months[mo] = isPlain(v) ? v : { att: {}, tx: [], closed: null }; C.months[mo].att = isPlain(C.months[mo].att) ? C.months[mo].att : {}; }
    return C.months[mo];
  };
  var rec = async function (d) { var m = await getM(d.slice(0, 7)); return isPlain(m.att[empId]) ? m.att[empId][d] : undefined; };
  var st = sh && !sh.flex && !prof.open ? attTm(sh.start) : null, en = sh && !sh.flex && !prof.open ? attTm(sh.end) : null;
  if (st != null && en != null) {
    var len = (((en - st) % 1440) + 1440) % 1440 || 1440, ref = kind === 'in' ? st : st + len, prev = attDsAdd(ds, -1);
    if (Math.abs(t + 1440 - ref) < Math.abs(t - ref)) ds = prev;
  } else if (kind === 'out' && t < 12 * 60) {   // شيفت مرن: انصراف بعد نص الليل ومفيش حضور النهارده = انصراف امبارح
    var td = await rec(ds), y = await rec(attDsAdd(ds, -1));
    if (!(td && td.in) && y && y.in && !y.out) ds = attDsAdd(ds, -1);
  }
  var mo = ds.slice(0, 7), M = await getM(mo);
  if (M.closed) return 'شهر ' + mo + ' مقفول — البصمة مااتحطتش في الحضور';
  var A = M.att[empId] = isPlain(M.att[empId]) ? M.att[empId] : {};
  var r = isPlain(A[ds]) ? A[ds] : null;
  if (r && r.st && r.st !== 'p') return 'يوم ' + ds.slice(8) + '/' + ds.slice(5, 7) + ' متسجل «' + (ST_LBL[r.st] || r.st) + '» — البصمة مااتحطتش عليه';
  r = r || {}; r.st = 'p';
  var hm = attHm(t);
  if (kind === 'in') { if (!r.in) r.in = hm; }
  else r.out = hm;
  A[ds] = r; C.dirty[mo] = 1;
  return '';
}
async function attSave(db, ws, C) {
  var ms = Object.keys(C.dirty);
  for (var i = 0; i < ms.length; i++) {   // كتابة مباشرة من غير نسخة في السجل (البصمات نفسها هي السجل)
    var txt = JSON.stringify(C.months[ms[i]]);
    await db`insert into apache.hr_kv (ws, name, value, ver, size, updated_at, updated_by) values (${ws}, ${'pay_' + ms[i]}, ${txt}, ${newVer()}, ${txt.length}, now(), ${'بصمة الأبلكيشن'})
      on conflict (ws, name) do update set value = excluded.value, ver = excluded.ver, size = excluded.size, updated_at = now(), updated_by = excluded.updated_by`;
  }
  if (ms.length) {
    var ix = await hrRead(db, ws, 'payMonths'); ix = Array.isArray(ix) ? ix.slice() : [];
    var add = ms.filter(function (m) { return ix.indexOf(m) < 0; });
    if (add.length) { ix = ix.concat(add).sort(); var t2 = JSON.stringify(ix); await db`insert into apache.hr_kv (ws, name, value, ver, size, updated_at, updated_by) values (${ws}, 'payMonths', ${t2}, ${newVer()}, ${t2.length}, now(), ${'بصمة الأبلكيشن'})
      on conflict (ws, name) do update set value = excluded.value, ver = excluded.ver, size = excluded.size, updated_at = now(), updated_by = excluded.updated_by`; }
  }
}
async function attToDay(ws, empId, ms, kind) {
  return sql.begin(async function (tx) {
    await tx`select pg_advisory_xact_lock(${HR_LOCK})`;
    var C = { months: {}, dirty: {} }, note = await attPlace(tx, ws, C, String(empId), ms, kind);
    await attSave(tx, ws, C);
    return note;
  });
}
// إعادة تسجيل بصمات شهر كامل في الحضور (لو حد مسح يوم بالغلط أو الصفحة كانت مفتوحة بنسخة قديمة)
HR_ROUTES['POST /api/hr/att/sync'] = async function (u, P, ws, d) {
  if (hrLvl(P, ws, 'hrPay') !== 'e' && !P.admin) fail('صلاحيتك عرض بس');
  var mo = /^\d{4}-\d{2}$/.test(String(d.month || '')) ? String(d.month) : cairoDate(new Date());
  var from = attDsAdd(mo + '-01', -1), to = attDsAdd(attDsAdd(mo + '-28', 6).slice(0, 7) + '-01', 1);
  var rows = await sql`select emp_id, kind, (extract(epoch from at) * 1000)::bigint as ms from apache.att_punch
    where ws = ${ws} and at >= (${from}::date)::timestamp at time zone ${TZ} and at < (${to}::date)::timestamp at time zone ${TZ} order by at`;
  var notes = [];
  await sql.begin(async function (tx) {
    await tx`select pg_advisory_xact_lock(${HR_LOCK})`;
    var C = { months: {}, dirty: {} };
    for (var i = 0; i < rows.length; i++) {
      var ms = Number(rows[i].ms);
      if (attParts(ms).ds.slice(0, 7) !== mo && attParts(ms + 86400000).ds.slice(0, 7) !== mo && attParts(ms - 86400000).ds.slice(0, 7) !== mo) continue;
      var n = await attPlace(tx, ws, C, String(rows[i].emp_id), ms, rows[i].kind);
      if (n) notes.push(n);
    }
    Object.keys(C.dirty).forEach(function (m) { if (m !== mo) delete C.dirty[m]; });   // الشهر المطلوب بس
    await attSave(tx, ws, C);
  });
  await hrOpLog(sql, ws, 'إعادة تسجيل بصمات الأبلكيشن في الحضور', { 'الشهر': mo, 'البصمات': String(rows.length) }, (u.fullName || u.username));
  return { success: true, n: rows.length, notes: notes.slice(0, 50) };
};


/* v47.2: حساب «شاشة الفرع» — التابلت بيدخل بيه من صفحة الدخول العادية فيفتح الكود بس.
   أول ما يدخل بياخد مفتاح جديد للشاشة (والمفتاح القديم بيبطل) — يعني آخر جهاز دخل بالحساب هو بس اللي الكود بيشتغل عليه */
EMP_HR['POST /api/hr/att/kioskme'] = async function (u) {
  if (u.role !== 'kiosk') fail('الصفحة دي لحساب شاشة الفرع بس');
  var t = attTok(), r = await sql`update apache.att_kiosk set tok_hash = ${sha(t)}, off = false where id = ${String(u.scopeName || '')} returning id, name`;
  if (!r.length) fail('الشاشة المربوطة بالحساب ده اتمسحت — كلّم مدير النظام');
  return { token: t, name: r[0].name };
};
HR_ROUTES['POST /api/hr/att/kacc'] = async function (u, P, ws, d) {
  if (!P.admin) fail('صلاحية المدير فقط');
  var kid = String(d.kiosk || ''), k = await sql`select id, name from apache.att_kiosk where id = ${kid}`;
  if (!k.length) fail('الشاشة مش موجودة');
  var username = String(d.username || '').trim();
  return hrMainTx(async function () {
    var users = readUsers(), cur = users.find(function (x) { return x.role === 'kiosk' && x.scopeName === kid; });
    if (d.del) { if (cur) { writeUsers(users.filter(function (x) { return x !== cur; })); await S.db`delete from apache.sessions where user_id = ${cur.id}`; } return { success: true }; }
    if (!HASH_RE.test(String(d.passHash || '')) || String(d.passPlain || '').length < 6) fail('كلمة المرور لازم 6 حروف أو أرقام على الأقل');
    if (!NAME_RE.test(username)) fail('اسم المستخدم: حروف إنجليزي وأرقام بس (من غير مسافات)');
    if (users.some(function (x) { return x !== cur && same(x.username, username); })) fail('اسم المستخدم ده موجود — اختار اسم تاني');
    if (cur) { cur.username = username; setPw(cur, d); }
    else users.push({ id: nextUserId(users), username: username, fullName: 'شاشة الفرع — ' + k[0].name, role: 'kiosk', nationalId: '', passHash: String(d.passHash), passEnc: encPw(d.passPlain),
      phone: '', createdAt: new Date().toISOString(), scopeType: 'kiosk', scopeName: kid, sys: '-' });
    writeUsers(users);
    if (cur) await S.db`delete from apache.sessions where user_id = ${cur.id}`;
    return { success: true, username: username };
  }, (u.fullName ? u.fullName + ' — ' : '') + u.username, 'حساب شاشة بصمة الفرع');
};

// ---- الإدارة ----
function attRead(P, ws) { if (!hrLvl(P, ws, 'hrPay') && !P.admin) fail('مش مسموحلك ببصمات الموظفين'); }
HR_ROUTES['GET /api/hr/att/admin'] = async function (u, P, ws) {
  attRead(P, ws);
  var cfg = await attCfg();
  var kiosks = await sql`select id, name, off, created_at, last_seen from apache.att_kiosk order by created_at`;
  var kacc = {}; (await sql`select username, scope_name from apache.users where role = 'kiosk'`).forEach(function (r) { kacc[r.scope_name] = r.username; });
  var binds = await sql`select b.user_id, b.device, b.at, u.full_name, u.username from apache.att_bind b left join apache.users u on u.id = b.user_id order by u.full_name`;
  return { cfg: cfg, admin: !!P.admin, step: ATT_STEP,
    kiosks: kiosks.map(function (k) { return { id: k.id, name: k.name, off: k.off, created: k.created_at, seen: k.last_seen, acc: kacc[k.id] || '' }; }),
    binds: binds.map(function (b) { return { uid: Number(b.user_id), name: b.full_name || b.username || '—', device: b.device, at: b.at }; }) };
};
HR_ROUTES['POST /api/hr/att/cfg'] = async function (u, P, ws, d) {
  if (!P.admin) fail('صلاحية المدير فقط');
  var c = await attCfg(), n = function (v, lo, hi, def) { v = Number(v); return isFinite(v) && v >= lo && v <= hi ? v : def; };
  ['on', 'qr', 'gps', 'selfie'].forEach(function (k) { if (d[k] !== undefined) c[k] = !!d[k]; });
  if (d.lat !== undefined) c.lat = d.lat === null || d.lat === '' ? null : n(d.lat, -90, 90, c.lat);
  if (d.lng !== undefined) c.lng = d.lng === null || d.lng === '' ? null : n(d.lng, -180, 180, c.lng);
  if (d.radius !== undefined) c.radius = Math.round(n(d.radius, 20, 2000, c.radius));
  if (d.maxAcc !== undefined) c.maxAcc = Math.round(n(d.maxAcc, 20, 1000, c.maxAcc));
  if (d.gap !== undefined) c.gap = Math.round(n(d.gap, 1, 120, c.gap));
  if (d.branch !== undefined) c.branch = String(d.branch || '').slice(0, 80);
  if (c.on && c.gps && (c.lat == null || c.lng == null)) fail('حدد مكان الفرع الأول (أو اقفل شرط الموقع)');
  if (c.on && !c.qr && !c.gps) fail('لازم يبقى فيه شرط واحد على الأقل يثبت إن الموظف في الفرع: كود الفرع أو الموقع');
  await sql`insert into apache.meta (key, value) values ('attCfg', ${JSON.stringify(c)}) on conflict (key) do update set value = excluded.value`;
  await hrOpLog(sql, 'a', 'إعدادات بصمة الأبلكيشن', { 'مفعّل': c.on ? 'آه' : 'لأ', 'كود الفرع': c.qr ? 'آه' : 'لأ', 'الموقع': c.gps ? 'آه (' + c.radius + ' متر)' : 'لأ', 'سيلفي': c.selfie ? 'آه' : 'لأ' }, (u.fullName || u.username));
  return { success: true, cfg: c };
};
HR_ROUTES['POST /api/hr/att/kiosk'] = async function (u, P, ws, d) {
  if (!P.admin) fail('صلاحية المدير فقط');
  if (d.del) {
    await sql`delete from apache.att_kiosk where id = ${String(d.del)}`;
    var kd = String(d.del);
    await hrMainTx(async function () { var us = readUsers(), gone = us.filter(function (x) { return x.role === 'kiosk' && x.scopeName === kd; }); if (gone.length) { writeUsers(us.filter(function (x) { return gone.indexOf(x) < 0; })); await S.db`delete from apache.sessions where user_id = any(${gone.map(function (x) { return x.id; })})`; } return true; }, (u.fullName || u.username), 'مسح شاشة بصمة الفرع');
    return { success: true };
  }
  if (d.renew) {
    var t2 = attTok(), r2 = await sql`update apache.att_kiosk set tok_hash = ${sha(t2)}, off = false where id = ${String(d.renew)} returning id`;
    if (!r2.length) fail('الشاشة مش موجودة');
    return { success: true, id: r2[0].id, token: t2 };
  }
  var name = String(d.name || '').trim().slice(0, 60) || 'شاشة الفرع';
  var n0 = await sql`select count(*)::int as n from apache.att_kiosk`; if (n0[0].n >= 20) fail('أقصى عدد 20 شاشة');
  var id = 'k' + randomBytes(5).toString('hex'), tok = attTok();
  await sql`insert into apache.att_kiosk (id, name, tok_hash) values (${id}, ${name}, ${sha(tok)})`;
  await hrOpLog(sql, 'a', 'شاشة بصمة جديدة', { 'الاسم': name }, (u.fullName || u.username));
  return { success: true, id: id, token: tok };
};
HR_ROUTES['POST /api/hr/att/unbind'] = async function (u, P, ws, d) {
  if (!P.admin) fail('صلاحية المدير فقط');
  var r = await sql`delete from apache.att_bind where user_id = ${Number(d.uid) || 0} returning user_id`;
  if (r.length) await hrOpLog(sql, 'a', 'فك ربط موبايل بصمة', { 'الحساب': String(d.name || d.uid) }, (u.fullName || u.username));
  return { success: true, n: r.length };
};
HR_ROUTES['GET /api/hr/att/list'] = async function (u, P, ws, d) {
  attRead(P, ws);
  var from, to;
  if (/^\d{4}-\d{2}$/.test(String(d.month || ''))) {   // الشهر + يوم قبله ويوم بعده (الشيفت الليلي)
    from = String(d.month) + '-01';
    var y = Number(from.slice(0, 4)), mo = Number(from.slice(5, 7));
    to = (mo === 12 ? (y + 1) + '-01' : y + '-' + String(mo + 1).padStart(2, '0')) + '-01';
    from = (await sql`select to_char(${from}::date - 1, 'YYYY-MM-DD') as d`)[0].d;
    to = (await sql`select to_char(${to}::date + 1, 'YYYY-MM-DD') as d`)[0].d;
  } else {
    from = /^\d{4}-\d{2}-\d{2}$/.test(String(d.from || '')) ? String(d.from) : cairoDate(new Date(), true);
    to = /^\d{4}-\d{2}-\d{2}$/.test(String(d.to || '')) ? String(d.to) : from;
    to = (await sql`select to_char(${to}::date + 1, 'YYYY-MM-DD') as d`)[0].d;
  }
  var rows = await sql`select p.n, p.emp_id, p.name, p.kind, p.dist, p.acc, p.kiosk, p.qr_age, p.device, p.flags, (p.selfie <> '') as ph,
      to_char(p.at at time zone ${TZ}, 'YYYY-MM-DD HH24:MI') as at, k.name as kname
    from apache.att_punch p left join apache.att_kiosk k on k.id = p.kiosk
    where p.ws = ${ws} and p.at >= (${from}::date)::timestamp at time zone ${TZ} and p.at < (${to}::date)::timestamp at time zone ${TZ}
    order by p.at limit 30000`;
  return { from: from, to: to, punches: rows.map(function (r) { return { n: Number(r.n), emp: r.emp_id, name: r.name, kind: r.kind, at: r.at, dist: r.dist == null ? null : Math.round(r.dist),
    acc: r.acc == null ? null : Math.round(r.acc), kiosk: r.kname || '', qrAge: r.qr_age, device: r.device, flags: r.flags, ph: !!r.ph }; }) };
};
HR_ROUTES['POST /api/hr/att/photo'] = async function (u, P, ws, d) {
  attRead(P, ws);
  var r = await sql`select selfie from apache.att_punch where n = ${Number(d.n) || 0} and ws = ${ws}`;
  return { img: r.length ? r[0].selfie : '' };
};

// موظفين الموارد البشرية للاختيار منهم في «فريق المتابعة» و«سجلات الاستقطاب» (اسم وتليفون ووظيفة بس — من غير مرتبات)
async function hrPeopleRoute(req) {
  var u = await hrAuth(req.token);
  var ok = u.role === 'admin' || u.role === 'user' || (u.role === 'custom' && /couriers:e|rcCfg:e/.test(u.scopeName)) || (u.role === 'recruit' && u.scopeType === 'rcMgr');
  if (!ok) fail('مش مسموحلك');
  var P = hrPermsOf(u);
  return { people: await hrPeople(sql, u.role === 'admin' || u.role === 'user' || u.role === 'recruit' || !!P.hrB) };
}

async function hrHandle(req) {
  await ensureSchema();
  var method = String(req.method || '').toUpperCase(), path = String(req.path || '').split('?')[0], key = method + ' ' + path, d = req.data || {};
  if (key === 'GET /api/hr/people' || key === 'POST /api/hr/people') return hrPeopleRoute(req);
  if (key === 'POST /api/hr/att/qr') return attQr(d);   // v47: شاشة الفرع (من غير تسجيل دخول — بتوكن الشاشة)
  var fn = HR_ROUTES[key];
  if (!fn && !EMP_HR[key]) fail('غير موجود');
  var u = await hrAuth(req.token);
  var link = await hrLinkDb(u), SY = userSystems(u, link), P = hrPermsOf(u);
  if (EMP_HR[key]) {   // v40/v41: صفحة الموظف (حضوره وانصرافه) — لأي حساب مربوط بموظف
    if (key === 'GET /api/hr/me' && !link) fail('حسابك مش مربوط بموظف في الموارد البشرية — كلّم مدير النظام');
    if (key === 'GET /api/hr/me' && SY.indexOf('hr') < 0) fail('حسابك مش مفتوحله نظام الموارد البشرية — اطلب من مدير النظام');
    return EMP_HR[key](u, d, link);
  }
  if (!fn) fail('غير موجود');
  var ws = d.ws === 'b' ? 'b' : d.ws === 'f' ? 'f' : 'a';
  if (ws === 'f') { if (!P.fin || SY.indexOf('fin') < 0) fail('حسابك مش ليه صلاحية على نظام الحسابات — اطلب من المدير'); }
  else if (SY.indexOf('hr') < 0) fail('حسابك مش مفتوحله نظام الموارد البشرية — اطلب من مدير النظام');
  else if (!hrHas(P)) fail(link ? 'حساب موظف: مسموحلك تشوف صفحتك بس' : 'حسابك مش ليه صلاحية على نظام الموارد البشرية — اطلب من المدير');
  if (ws === 'b' && !P.hrB) { if (key === 'GET /api/hr/boot') ws = 'a'; else fail('مش مسموحلك بالنظام ده'); }
  if (!hrCanRead(P, ws)) fail('مش مسموحلك بالنظام ده');
  rcTickMaybe();
  return fn(u, P, ws, d);
}

/* ================= نقطة الدخول ================= */
var CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS' };
var QUEUE = Promise.resolve();
var ACC_NO_AUTO = { 'POST /api/restore': 1, 'POST /api/admin/reset': 1, 'POST /api/migrate': 1, 'POST /api/init': 1, 'POST /api/login': 1, 'POST /api/logout': 1 };
var CUR_TOKEN = '';
// الطلبات جوه نفس السيرفر بتتنفذ واحد ورا التاني (كل طلب بياخد مللي ثواني)
function serial(fn) { var p = QUEUE.then(fn, fn); QUEUE = p.catch(function () {}); return p; }

async function handle(req) {
  await ensureSchema();
  var method = String(req.method || '').toUpperCase(), path = String(req.path || '').split('?')[0];
  var key = method + ' ' + path, write = method !== 'GET' && !READ_KEYS[key];
  return serial(async function () {
    try {
      var out = await sql.begin(async function (tx) {
        if (write) await tx`select pg_advisory_xact_lock(84211022)`;
        await loadSnap(tx);
        AUDIT_BY = ''; AUDIT_HOW = ''; RC_OUT = [];
        var r = await route(req);
        if (write && accNeedsCheck() && !ACC_NO_AUTO[key] && !/^\/api\/acc\//.test(path)) await accAutoMerge();   // v44: أي تكرار جديد بيتدمج لوحده
        if (write || key === 'GET /api/backup') opAfter(key, path, req.data || {});   // v41: سجل العمليات
        await flush(tx);
        return r;
      });
      afterCommit();
      if (RC_OUT.length) { var ro = RC_OUT; RC_OUT = []; later(rcSend(ro)); }   // v38: رسايل الاستقطاب بعد الحفظ بس
      if (CH_WELCOME.length) { var wl = CH_WELCOME; CH_WELCOME = []; later(chatWelcome(wl)); }   // v41: الترحيب بعد الحفظ بس
      rcTickMaybe();
      return out;
    } finally { S = null; RC_OUT = []; CH_WELCOME = []; }
  });
}
function errText(e) {
  var m = String((e && e.message) || e);
  if (e && e.code && /^[0-9A-Z]{5}$/.test(String(e.code))) return 'خطأ في قاعدة البيانات: ' + m;
  if (/ECONNREFUSED|connect|ENOTFOUND|timeout/i.test(m) && !/[؀-ۿ]/.test(m)) return 'تعذر الاتصال بقاعدة البيانات: ' + m;
  return m;
}
Deno.serve(async function (request) {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (request.method !== 'POST') return new Response('Apache API is running (Supabase)', { headers: Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, CORS) });
  var out;
  try {
    var body = JSON.parse(await request.text());
    var bp = String((body && body.path) || '').split('?')[0];
    // v29: الشات بيشتغل لوحده (مش ورا طابور باقي السيستم) عشان يبقى لحظي
    // v38: المراجعة اليومية للاستقطاب من Supabase Cron (كل 15 دقيقة) — من غير تسجيل دخول، وبتبعت بس الرسايل اللي ميعادها جه
    if (bp === '/api/cron' || bp === '/api/rc/cron') { var ran = []; if (Date.now() - RC_CRON > 60000) { RC_CRON = Date.now(); await ensureSchema(); ran = await cronRun(); } return new Response(JSON.stringify({ ok: true, result: { ran: ran } }), { headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, CORS) }); }
    out = { ok: true, result: /^\/api\/hr\//.test(bp) ? await hrHandle(body) : /^\/api\/chat\//.test(bp) && bp !== '/api/chat/sysreport' ? await chatHandle(body) : await handle(body) };
  } catch (err) {
    out = { ok: false, error: errText(err) };
  }
  return new Response(JSON.stringify(out), { headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, CORS) });
});
