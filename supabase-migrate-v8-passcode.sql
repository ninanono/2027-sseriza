-- ============================================================================
--  모임회비 장부 · v8 — 입장 비밀번호(회원 공용) + 서버 검증 + 데이터 잠금
--
--  무엇이 바뀌나
--   1) 표에 바로 내려가던 실명·금액이 anon 키로는 더 이상 내려가지 않는다.
--        · moim_settings / moim_members / moim_payments / moim_expenses /
--          moim_transactions / moim_notices 의 'anon 공개 SELECT 정책'을 없앤다
--        · 관리자(authenticated · 로그인 계정)는 지금처럼 표를 직접 읽고 쓴다
--   2) 입장 비밀번호를 서버에서만 확인한다.
--        · 비공개 표 public.moim_gate (RLS 켜짐 · 정책 0개 · anon 권한 회수)에
--          비밀번호 해시(sha256 + 솔트)만 둔다 — 비밀번호 원문은 저장하지 않는다
--        · verify_and_load_ledger(p_passcode) : 비밀번호가 맞을 때만 장부 전체를
--          JSON 하나로 돌려주고, 틀리면 { ok:false, error:'invalid_passcode' } 만 준다
--   3) 실시간 연결은 민감정보가 없는 핑 표로 유지한다.
--        · public.moim_sync_ping(id=1, updated_at) — anon 도 SELECT 만 허용
--        · 장부 표 6개에 AFTER INSERT/UPDATE/DELETE 트리거를 달아 핑을 올린다
--        · 브라우저는 핑이 바뀌면 verify_and_load_ledger 로 최신 장부를 다시 받는다
--          (카뱅 문자 웹훅 ingest_kakao_sms 이 넣은 기록도 열람자 화면에 바로 반영)
--   4) 관리자가 입장 비밀번호를 바꾸거나 없앨 수 있다.
--        · set_viewer_passcode(p_passcode) — 로그인한 관리자(auth.uid())만
--        · 새 값(6자 이상) → 그 즉시 그것으로 잠김 (enabled = true)
--        · 빈 값('')      → 입장 비밀번호 없애기 (enabled = false · 누구나 열람)
--        · 바꾸거나 끄면 핑이 올라가, 예전 비밀번호를 저장해 둔 기기는 자동으로 잠기고
--          새 비밀번호를 다시 묻는다 (앱이 저장값을 지우고 입장 화면을 띄운다)
--
--  실행 방법
--   Supabase 대시보드 → SQL Editor → 새 쿼리 → 이 파일 전체 붙여넣기 → Run
--   여러 번 실행해도 안전합니다 (if not exists · create or replace · on conflict).
--
--  ※ supabase-migrate-v7-exempt.sql 까지 실행되어 있어야 합니다.
--  ※ 기본 입장 비밀번호는 'sseriza@2027' 입니다. 실행 뒤 앱의 [설정 → 입장 비밀번호]에서
--     바꾸거나 없애거나 다시 걸 수 있고, 아래 8번 주석의 SQL 로도 바꿀 수 있습니다.
--  ※ 이 파일을 실행하기 전에는 앱이 예전처럼 표를 직접 읽습니다(잠금 없음).
--     실행한 뒤부터는 입장 비밀번호를 통과해야만 장부가 브라우저로 내려갑니다.
-- ============================================================================


-- ============================================================================
--  1. 비공개 표 — 입장 비밀번호 해시 (RLS 켜고 정책은 만들지 않는다)
-- ============================================================================

create table if not exists public.moim_gate (
  id            int primary key default 1 check (id = 1),
  passcode_hash text        not null,
  salt          text        not null,
  enabled       boolean     not null default true,
  updated_at    timestamptz not null default now()
);

-- 이미 v8 을 한 번 실행한 DB 에도 켜기/끄기 칸을 더한다
alter table public.moim_gate
  add column if not exists enabled boolean not null default true;

alter table public.moim_gate enable row level security;

-- 표 권한도 회수한다 → SECURITY DEFINER 함수(verify_and_load_ledger)로만 접근
revoke all on public.moim_gate from anon, authenticated;

drop policy if exists moim_gate_read   on public.moim_gate;
drop policy if exists moim_gate_insert on public.moim_gate;
drop policy if exists moim_gate_update on public.moim_gate;
drop policy if exists moim_gate_delete on public.moim_gate;


-- 기본 비밀번호 'sseriza@2027' — 표가 비어 있을 때만 넣는다.
-- (이미 값을 넣었거나 바꿨으면 다시 실행해도 덮어쓰지 않는다)
do $$
declare
  v_salt text;
begin
  if not exists (select 1 from public.moim_gate where id = 1) then
    v_salt := md5(random()::text || clock_timestamp()::text || txid_current()::text);
    insert into public.moim_gate (id, passcode_hash, salt, updated_at)
    values (1,
            encode(sha256(convert_to(v_salt || ':sseriza@2027', 'UTF8')), 'hex'),
            v_salt,
            now());
  end if;
end $$;


-- ============================================================================
--  2. 핑 표 — 실시간 연결용 (민감정보 없음 · anon 은 읽기만)
-- ============================================================================

create table if not exists public.moim_sync_ping (
  id         int primary key,
  updated_at timestamptz not null default now()
);

insert into public.moim_sync_ping (id, updated_at)
values (1, now())
on conflict (id) do nothing;

alter table public.moim_sync_ping enable row level security;

grant select on public.moim_sync_ping to anon, authenticated;

drop policy if exists moim_sync_ping_read on public.moim_sync_ping;
create policy moim_sync_ping_read on public.moim_sync_ping
  for select to anon, authenticated using (true);

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  begin
    execute 'alter publication supabase_realtime add table public.moim_sync_ping';
  exception when duplicate_object then null;
  end;
end $$;


-- ============================================================================
--  3. 장부 표가 바뀌면 핑을 올린다 (문장 단위 트리거 · 한 번에 하나만)
-- ============================================================================

create or replace function public.moim_touch_sync_ping()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.moim_sync_ping
     set updated_at = clock_timestamp()
   where id = 1;
  return null;
end;
$$;

/* 트리거로만 쓰는 함수 — 직접 실행 권한은 회수 */
revoke all on function public.moim_touch_sync_ping() from public;

drop trigger if exists moim_settings_sync     on public.moim_settings;
drop trigger if exists moim_members_sync      on public.moim_members;
drop trigger if exists moim_payments_sync     on public.moim_payments;
drop trigger if exists moim_expenses_sync     on public.moim_expenses;
drop trigger if exists moim_transactions_sync on public.moim_transactions;
drop trigger if exists moim_notices_sync      on public.moim_notices;

create trigger moim_settings_sync
  after insert or update or delete on public.moim_settings
  for each statement execute function public.moim_touch_sync_ping();

create trigger moim_members_sync
  after insert or update or delete on public.moim_members
  for each statement execute function public.moim_touch_sync_ping();

create trigger moim_payments_sync
  after insert or update or delete on public.moim_payments
  for each statement execute function public.moim_touch_sync_ping();

create trigger moim_expenses_sync
  after insert or update or delete on public.moim_expenses
  for each statement execute function public.moim_touch_sync_ping();

create trigger moim_transactions_sync
  after insert or update or delete on public.moim_transactions
  for each statement execute function public.moim_touch_sync_ping();

create trigger moim_notices_sync
  after insert or update or delete on public.moim_notices
  for each statement execute function public.moim_touch_sync_ping();


-- ============================================================================
--  4. anon 공개 읽기 정책 제거 — 비밀번호 전에는 표에서 아무것도 못 읽는다
--     (authenticated = 관리자 로그인 계정은 지금처럼 읽는다)
-- ============================================================================

drop policy if exists moim_settings_read on public.moim_settings;
create policy moim_settings_read on public.moim_settings
  for select to authenticated using (true);

drop policy if exists moim_members_read on public.moim_members;
create policy moim_members_read on public.moim_members
  for select to authenticated using (true);

drop policy if exists moim_payments_read on public.moim_payments;
create policy moim_payments_read on public.moim_payments
  for select to authenticated using (true);

drop policy if exists moim_expenses_read on public.moim_expenses;
create policy moim_expenses_read on public.moim_expenses
  for select to authenticated using (true);

drop policy if exists moim_transactions_read on public.moim_transactions;
create policy moim_transactions_read on public.moim_transactions
  for select to authenticated using (true);

drop policy if exists moim_notices_read on public.moim_notices;
create policy moim_notices_read on public.moim_notices
  for select to authenticated using (true);

-- 정책과 별개로 표 권한도 anon 에서 회수한다 (이중 잠금)
revoke select on public.moim_settings,
                public.moim_members,
                public.moim_payments,
                public.moim_expenses,
                public.moim_transactions,
                public.moim_notices
  from anon;

grant select on public.moim_settings,
                public.moim_members,
                public.moim_payments,
                public.moim_expenses,
                public.moim_transactions,
                public.moim_notices
  to authenticated;


-- ============================================================================
--  5. verify_and_load_ledger — 비밀번호가 맞을 때만 장부 전체를 JSON 으로
--     · 비밀번호를 껐으면(disabled) 비밀번호 없이(빈 값) 그것도 연다
--     · 틀리면 { ok:false, error:'invalid_passcode' } 만 돌려준다
-- ============================================================================

create or replace function public.verify_and_load_ledger(p_passcode text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_gate public.moim_gate%rowtype;
  v_hash text;
  v_out  jsonb;
begin
  select * into v_gate from public.moim_gate where id = 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_configured');
  end if;

  /* 관리자가 입장 비밀번호를 껐다 → 비밀번호 없이 연다 */
  if not v_gate.enabled then
    select jsonb_build_object(
      'ok',           true,
      'gated',        false,
      'sync_at',      now(),
      'settings',     coalesce((select jsonb_agg(to_jsonb(s) order by s.id)        from public.moim_settings     s), '[]'::jsonb),
      'members',      coalesce((select jsonb_agg(to_jsonb(m) order by m.idx)       from public.moim_members      m), '[]'::jsonb),
      'payments',     coalesce((select jsonb_agg(to_jsonb(p))                      from public.moim_payments     p), '[]'::jsonb),
      'expenses',     coalesce((select jsonb_agg(to_jsonb(e) order by e.spent_on desc, e.id) from public.moim_expenses e), '[]'::jsonb),
      'transactions', coalesce((select jsonb_agg(to_jsonb(t) order by t.tx_date, t.id)       from public.moim_transactions t), '[]'::jsonb),
      'notices',      coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at desc)     from public.moim_notices     n), '[]'::jsonb)
    ) into v_out;
    return v_out;
  end if;

  v_hash := encode(sha256(convert_to(v_gate.salt || ':' || coalesce(p_passcode, ''), 'UTF8')), 'hex');

  if v_hash is distinct from v_gate.passcode_hash then
    -- 무차별 대입을 조금 늦춘다 (맞는 비밀번호에는 지연 없음)
    perform pg_sleep(0.25);
    return jsonb_build_object('ok', false, 'error', 'invalid_passcode');
  end if;

  select jsonb_build_object(
    'ok',           true,
    'gated',        true,
    'sync_at',      now(),
    'settings',     coalesce((select jsonb_agg(to_jsonb(s) order by s.id)        from public.moim_settings     s), '[]'::jsonb),
    'members',      coalesce((select jsonb_agg(to_jsonb(m) order by m.idx)       from public.moim_members      m), '[]'::jsonb),
    'payments',     coalesce((select jsonb_agg(to_jsonb(p))                      from public.moim_payments     p), '[]'::jsonb),
    'expenses',     coalesce((select jsonb_agg(to_jsonb(e) order by e.spent_on desc, e.id) from public.moim_expenses e), '[]'::jsonb),
    'transactions', coalesce((select jsonb_agg(to_jsonb(t) order by t.tx_date, t.id)       from public.moim_transactions t), '[]'::jsonb),
    'notices',      coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at desc)     from public.moim_notices     n), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;

revoke all on function public.verify_and_load_ledger(text) from public;
grant execute on function public.verify_and_load_ledger(text) to anon, authenticated;


-- ============================================================================
--  6. set_viewer_passcode — 관리자만 입장 비밀번호를 바꾸거나 없다
--     · 새 비밀번호를 넣으면 → 그 즉시 그것으로 잠깁니다
--     · 빈 값('' 또는 null)을 넣으면 → 입장 비밀번호를 꿴다(누구나 열람)
--     · 바꾸거나 끄면 핑이 올라가 예전 비밀번호를 저장한 기기는 자동으로 잠긴다
-- ============================================================================

create or replace function public.set_viewer_passcode(p_passcode text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new  text;
  v_salt text;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'admin_only');
  end if;

  v_new := btrim(coalesce(p_passcode, ''));

  /* 빈 값 = 입장 비밀번호 없애기 (비밀번호 없이 누구나 열람) */
  if v_new = '' then
    insert into public.moim_gate as g (id, passcode_hash, salt, enabled, updated_at)
    values (1,
            encode(sha256(convert_to('disabled', 'UTF8')), 'hex'),
            md5(random()::text || clock_timestamp()::text || txid_current()::text),
            false,
            now())
    on conflict (id) do update
       set enabled    = false,
           updated_at = now();

    update public.moim_sync_ping set updated_at = clock_timestamp() where id = 1;

    return jsonb_build_object('ok', true, 'enabled', false);
  end if;

  if char_length(v_new) < 6 then
    return jsonb_build_object('ok', false, 'error', 'too_short');
  end if;
  if char_length(v_new) > 64 then
    return jsonb_build_object('ok', false, 'error', 'too_long');
  end if;

  v_salt := md5(random()::text || clock_timestamp()::text || txid_current()::text);

  insert into public.moim_gate as g (id, passcode_hash, salt, enabled, updated_at)
  values (1, encode(sha256(convert_to(v_salt || ':' || v_new, 'UTF8')), 'hex'), v_salt, true, now())
  on conflict (id) do update
     set passcode_hash = excluded.passcode_hash,
         salt          = excluded.salt,
         enabled       = true,
         updated_at    = now();

  update public.moim_sync_ping set updated_at = clock_timestamp() where id = 1;

  return jsonb_build_object('ok', true, 'enabled', true);
end;
$$;

revoke all on function public.set_viewer_passcode(text) from public;
grant execute on function public.set_viewer_passcode(text) to authenticated;


-- ============================================================================
--  7. 확인 — 실행 직후 아래 값이 보이면 정상입니다
--     gate_rows 1 · ping_rows 1 · anon_read_policies 0 · anon_read_tables 0
-- ============================================================================

select
  (select count(*) from public.moim_gate)                                              as gate_rows,
  (select count(*) from public.moim_gate where enabled)                                 as gate_enabled,
  (select count(*) from public.moim_sync_ping)                                         as ping_rows,
  (select count(*) from pg_policies
    where schemaname = 'public'
      and tablename in ('moim_settings', 'moim_members', 'moim_payments',
                        'moim_expenses', 'moim_transactions', 'moim_notices')
      and cmd = 'SELECT'
      and 'anon' = any (roles))                                                        as anon_read_policies,
  (select count(*) from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name in ('moim_settings', 'moim_members', 'moim_payments',
                         'moim_expenses', 'moim_transactions', 'moim_notices')
      and grantee = 'anon'
      and privilege_type = 'SELECT')                                                   as anon_read_tables,
  (select count(*) from pg_trigger
    where not tgisinternal
      and tgname in ('moim_settings_sync', 'moim_members_sync', 'moim_payments_sync',
                     'moim_expenses_sync', 'moim_transactions_sync', 'moim_notices_sync')) as sync_triggers;


-- ============================================================================
--  8. (선택) SQL 로만 비밀번호를 바꾸고 싶을 때 — 아래 두 줄의 주석을 풀고 실행
--     앞의 select 는 지워도 됩니다. 앱의 [설정 → 입장 비밀번호]와 같은 일을 합니다.
-- ============================================================================

-- update public.moim_gate
--    set salt          = md5(random()::text || clock_timestamp()::text),
--        updated_at    = now()
--  where id = 1;
-- update public.moim_gate
--    set passcode_hash = encode(sha256(convert_to(salt || ':새비밀번호', 'UTF8')), 'hex')
--  where id = 1;
