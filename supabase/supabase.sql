-- إدارة شركة طلبات - شركة أباتشي — جداول Supabase (v22)
-- الصق الملف ده كله في Supabase > SQL Editor > New query ودوس Run.
-- (الفنكشن api بتعمل الجداول دي لوحدها لو مش موجودة، فالخطوة دي للأمان بس — تشغيلها أكتر من مرة مفيهوش مشكلة)
-- الجداول في schema اسمها apache مش public، يعني مش ظاهرة للـ Data API خالص، ومقفولة بالـ RLS كمان.

create schema if not exists apache;
create table if not exists apache.meta (key text primary key, value text not null);
create table if not exists apache.users (
  id integer primary key, username text not null, full_name text not null default '', role text not null,
  national_id text not null default '', pass_hash text not null, created_at text not null default '',
  scope_type text not null default '', scope_name text not null default '');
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
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema apache from anon, authenticated';
    execute 'revoke all on schema apache from anon, authenticated';
  end if;
end $$;
