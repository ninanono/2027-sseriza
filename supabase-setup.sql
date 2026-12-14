-- ============================================================================
--  모임회비 장부 · Supabase 초기 설정
--  ---------------------------------------------------------------------------
--  사용법 (한 번만 하면 됩니다)
--   1) Supabase 대시보드 → 왼쪽 SQL Editor → New query
--   2) 이 파일 내용을 통째로 붙여넣고 Run (또는 Ctrl/Cmd + Enter)
--   3) 화면 아래에 "Success" 가 뜨면 끝. 앱(config.js)에 URL·anon key 만 넣으면 동작합니다.
--
--  하는 일
--   · 표 8개 만들기 : 설정 / 명단(인원 자유) / 월별 납부 / 지출 / 개인별 입출금 원장 / 문자 자동 입력 설정
--                    / 공지 / 회원 전화번호(비공개)
--   · 보안(RLS)    : 읽기는 누구나(비로그인 포함), 쓰기는 로그인한 관리자만
--                    전화번호 표는 아무도 직접 읽지 못하고 관리자 로그인 함수로만
--   · 실시간       : 바뀐 내용이 접속한 모든 사람 화면에 바로 반영
--   · 초기값       : 2026년 · 12월 시작 · 회비 20,000원 · 벌금 10,000원 · 회원 1~8
--                    · 납부 기한 5일 · 유예 없음(6일부터 연체) · 연체 6/15/22/29일 1~4단위 · 이름 '쎄리자 회비 장부'
--   · 문자 자동입력 : 카뱅 문자(SMS)를 받아 장부에 넣는 함수 3개 (계좌 0273 · 카드 2687)
--   · v5 기능      : 모임 이름 · 납부 기한/벌금 규칙 · 공지(발송 대상 고르기) ·
--                    전화번호(비공개) · 미납자/공지 문자 자동화 함수 5개
--
--  ※ 이미 이 파일을 실행한 적이 있으면 관리자가 supabase-migrate-v2.sql · supabase-migrate-v3-sms.sql ·
--    supabase-migrate-v4-members.sql · supabase-migrate-v5-settings-sms.sql 만 따로 실행하면 됩니다.
--  ※ 이 파일은 처음부터 인원 제한 없이(0 이상) 만들고, 회원 삭제 함수(remove_moim_member)까지 넣습니다.
--  ※ 입장 비밀번호(v8)까지 쓰려면 이 파일 다음에 supabase-migrate-v8-passcode.sql 을 한 번 더 실행하세요.
--    (그 전에는 이 파일대로 anon 공개 읽기가 열려 있습니다 — 읽기는 누구나) 
--
--  관리자 계정은 SQL 이 아니라 대시보드에서 만듭니다. (파일 맨 아래 안내 참고)
-- ============================================================================


-- ============================================================================
--  1. 표 만들기
-- ============================================================================

-- 1-1. 설정 (한 줄만 존재)
create table if not exists public.moim_settings (
  id          int primary key default 1,
  year        int    not null default 2026,
  start_month int    not null default 12 check (start_month between 1 and 12),
  base_carry  bigint not null default 0,          -- 기초 이월 금액
  fee         bigint not null default 20000,      -- 월 회비
  unit        bigint not null default 10000,      -- 벌금 1단위
  ref_date    date,                               -- 기준일 (비어 있으면 앱이 오늘 날짜 사용)
  title       text   not null default '쎄리자 회비 장부',   -- 모임 이름 (앱에서 수정)
  due_day     int    not null default 5 check (due_day between 1 and 31),       -- 납부 기한 일
  grace_day   int    not null default 5 check (grace_day between 0 and 31),     -- 유예 마감 일 (기한일과 같으면 유예 없음)
  tiers       jsonb  not null default                                          -- 연체 구간
    '[{"fromDay":6,"units":1},{"fromDay":15,"units":2},{"fromDay":22,"units":3},{"fromDay":29,"units":4}]'::jsonb,
  extra_years jsonb  not null default '[]'::jsonb,                           -- 기록이 없어도 연도 탭에 남길 해
  updated_at  timestamptz not null default now(),
  constraint moim_settings_single_row check (id = 1)
);

-- 1-2. 명단 (인원은 앱에서 자유롭게 늘리고 줄인다 · idx 0 이상)
create table if not exists public.moim_members (
  idx        int primary key check (idx >= 0),
  name       text not null check (char_length(name) between 1 and 24),
  custom_fee int check (custom_fee >= 0),            -- 인원별 월 회비 (null = 공통 회비)
  updated_at timestamptz not null default now()
);

-- 1-3. 월별 납부 (사람 · 연 · 월 마다 한 줄)
create table if not exists public.moim_payments (
  year          int    not null check (year between 1900 and 2200),
  month         int    not null check (month between 1 and 12),
  member_idx    int    not null check (member_idx >= 0),
  pay_day       int    check (pay_day between 1 and 31),   -- null = 미납
  actual_amount bigint check (actual_amount >= 0),          -- null = 자동 계산액
  exempt        boolean not null default false,             -- 관리자가 '면제'(미납 아님)로 표시한 달
  updated_at    timestamptz not null default now(),
  primary key (year, month, member_idx)
);

-- 1-4. 지출 내역
create table if not exists public.moim_expenses (
  id          text primary key,                             -- 앱이 만든 고유 id
  spent_on    date   not null,
  description text   not null check (char_length(description) between 1 and 80),
  amount      bigint not null check (amount >= 0),
  method      text   not null default '기타',
  memo        text   default '',
  member_idx  int    check (member_idx >= 0),                 -- 관련 회원 (null = 모임 공통)
  created_at  timestamptz not null default now()
);

-- 1-5. 개인별 입출금 원장 (한 사람이 한 달에 여러 번 입금·출금할 수 있다)
create table if not exists public.moim_transactions (
  id          text primary key,
  year        int    not null check (year between 1900 and 2200),
  month       int    not null check (month between 1 and 12),
  member_idx  int    check (member_idx >= 0),                -- null = 모임 공통
  tx_date     date   not null,
  kind        text   not null check (kind in ('in', 'out')), -- in 입금 / out 출금
  category    text   not null default '회비',               -- 회비 · 벌금 · 환급 · 지출 · 기타
  description text   not null default '',
  amount      bigint not null check (amount >= 0),
  source      text   not null default 'manual',             -- manual · kakao · legacy
  memo        text   default '',
  created_at  timestamptz not null default now()
);

-- 목록 조회를 빠르게
create index if not exists moim_expenses_spent_on_idx on public.moim_expenses (spent_on desc);
create index if not exists moim_payments_year_idx     on public.moim_payments (year, month);
create index if not exists moim_transactions_key_idx  on public.moim_transactions (year, month, member_idx);
create index if not exists moim_transactions_date_idx on public.moim_transactions (tx_date);

-- 1-6. 공지 (누구나 읽고 관리자만 쓴다 · 문자 발송 대상 고르기)
create table if not exists public.moim_notices (
  id                 uuid primary key default gen_random_uuid(),
  title              text not null default '',
  body               text not null check (char_length(body) between 1 and 2000),
  target_member_idxs int[],                       -- null · 빈 배열 = 전체
  created_at         timestamptz not null default now(),
  sms_sent_at        timestamptz
);

-- 1-7. 회원 전화번호 (비공개 — 관리자 로그인 후 함수로만)
create table if not exists public.moim_member_contacts (
  member_idx int primary key check (member_idx >= 0),
  phone      text not null default '',
  updated_at timestamptz not null default now()
);

create index if not exists moim_notices_created_idx on public.moim_notices (created_at desc);


-- ============================================================================
--  2. 보안 (RLS) — 읽기는 모두, 쓰기는 로그인한 관리자만
--     * 앱은 anon key 로 접속합니다. anon key 는 공개되어도 되는 키이고,
--       아래 정책이 실제 권한을 정합니다.
-- ============================================================================

alter table public.moim_settings enable row level security;
alter table public.moim_members enable row level security;
alter table public.moim_payments enable row level security;
alter table public.moim_expenses enable row level security;
alter table public.moim_transactions enable row level security;
alter table public.moim_notices enable row level security;
alter table public.moim_member_contacts enable row level security;

-- ---- moim_settings ----
drop policy if exists moim_settings_read   on public.moim_settings;
drop policy if exists moim_settings_insert on public.moim_settings;
drop policy if exists moim_settings_update on public.moim_settings;
drop policy if exists moim_settings_delete on public.moim_settings;

create policy moim_settings_read on public.moim_settings
  for select to anon, authenticated using (true);

create policy moim_settings_insert on public.moim_settings
  for insert to authenticated with check (auth.role() = 'authenticated');

create policy moim_settings_update on public.moim_settings
  for update to authenticated using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

create policy moim_settings_delete on public.moim_settings
  for delete to authenticated using (auth.role() = 'authenticated');

-- ---- moim_members ----
drop policy if exists moim_members_read   on public.moim_members;
drop policy if exists moim_members_insert on public.moim_members;
drop policy if exists moim_members_update on public.moim_members;
drop policy if exists moim_members_delete on public.moim_members;

create policy moim_members_read on public.moim_members
  for select to anon, authenticated using (true);

create policy moim_members_insert on public.moim_members
  for insert to authenticated with check (auth.role() = 'authenticated');

create policy moim_members_update on public.moim_members
  for update to authenticated using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

create policy moim_members_delete on public.moim_members
  for delete to authenticated using (auth.role() = 'authenticated');

-- ---- moim_payments ----
drop policy if exists moim_payments_read   on public.moim_payments;
drop policy if exists moim_payments_insert on public.moim_payments;
drop policy if exists moim_payments_update on public.moim_payments;
drop policy if exists moim_payments_delete on public.moim_payments;

create policy moim_payments_read on public.moim_payments
  for select to anon, authenticated using (true);

create policy moim_payments_insert on public.moim_payments
  for insert to authenticated with check (auth.role() = 'authenticated');

create policy moim_payments_update on public.moim_payments
  for update to authenticated using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

create policy moim_payments_delete on public.moim_payments
  for delete to authenticated using (auth.role() = 'authenticated');

-- ---- moim_expenses ----
drop policy if exists moim_expenses_read   on public.moim_expenses;
drop policy if exists moim_expenses_insert on public.moim_expenses;
drop policy if exists moim_expenses_update on public.moim_expenses;
drop policy if exists moim_expenses_delete on public.moim_expenses;

create policy moim_expenses_read on public.moim_expenses
  for select to anon, authenticated using (true);

create policy moim_expenses_insert on public.moim_expenses
  for insert to authenticated with check (auth.role() = 'authenticated');

create policy moim_expenses_update on public.moim_expenses
  for update to authenticated using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

create policy moim_expenses_delete on public.moim_expenses
  for delete to authenticated using (auth.role() = 'authenticated');

-- ---- moim_transactions ----
drop policy if exists moim_transactions_read   on public.moim_transactions;
drop policy if exists moim_transactions_insert on public.moim_transactions;
drop policy if exists moim_transactions_update on public.moim_transactions;
drop policy if exists moim_transactions_delete on public.moim_transactions;

create policy moim_transactions_read on public.moim_transactions
  for select to anon, authenticated using (true);

create policy moim_transactions_insert on public.moim_transactions
  for insert to authenticated with check (auth.role() = 'authenticated');

create policy moim_transactions_update on public.moim_transactions
  for update to authenticated using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

create policy moim_transactions_delete on public.moim_transactions
  for delete to authenticated using (auth.role() = 'authenticated');

-- ---- moim_notices ----
drop policy if exists moim_notices_read   on public.moim_notices;
drop policy if exists moim_notices_insert on public.moim_notices;
drop policy if exists moim_notices_update on public.moim_notices;
drop policy if exists moim_notices_delete on public.moim_notices;

create policy moim_notices_read on public.moim_notices
  for select to anon, authenticated using (true);

create policy moim_notices_insert on public.moim_notices
  for insert to authenticated with check (auth.role() = 'authenticated');

create policy moim_notices_update on public.moim_notices
  for update to authenticated using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

create policy moim_notices_delete on public.moim_notices
  for delete to authenticated using (auth.role() = 'authenticated');

-- ---- moim_member_contacts (전화번호는 아무도 직접 읽지 못한다) ----
-- RLS 를 켜고 정책을 만들지 않는다 → anon·authenticated 모두 0행.
-- 표 권한도 회수하고, 관리자 로그인 함수(get_member_contacts · set_member_phone)로만 접근한다.
revoke all on public.moim_member_contacts from anon, authenticated;

drop policy if exists moim_member_contacts_read   on public.moim_member_contacts;
drop policy if exists moim_member_contacts_insert on public.moim_member_contacts;
drop policy if exists moim_member_contacts_update on public.moim_member_contacts;
drop policy if exists moim_member_contacts_delete on public.moim_member_contacts;

-- 표 접근 권한 (RLS 와 별개로 필요한 기본 권한)
grant usage on schema public to anon, authenticated;
grant select on public.moim_settings, public.moim_members, public.moim_payments, public.moim_expenses,
  public.moim_transactions, public.moim_notices to anon, authenticated;
grant insert, update, delete
  on public.moim_settings, public.moim_members, public.moim_payments, public.moim_expenses,
     public.moim_transactions, public.moim_notices
  to authenticated;


-- ============================================================================
--  3. 실시간(Realtime) — 접속한 모든 화면에 즉시 반영
-- ============================================================================
alter table public.moim_settings replica identity full;
alter table public.moim_members  replica identity full;
alter table public.moim_payments replica identity full;
alter table public.moim_expenses replica identity full;
alter table public.moim_transactions replica identity full;
alter table public.moim_notices  replica identity full;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  begin execute 'alter publication supabase_realtime add table public.moim_settings'; exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table public.moim_members';  exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table public.moim_payments'; exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table public.moim_expenses'; exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table public.moim_transactions'; exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table public.moim_notices'; exception when duplicate_object then null; end;
end $$;


-- ============================================================================
--  4. 초기값 (이미 값이 있으면 건드리지 않습니다)
-- ============================================================================
insert into public.moim_settings (id, year, start_month, base_carry, fee, unit, ref_date)
values (1, 2026, 12, 0, 20000, 10000, null)
on conflict (id) do nothing;

insert into public.moim_members (idx, name) values
  (0, '회원 1'),
  (1, '회원 2'),
  (2, '회원 3'),
  (3, '회원 4'),
  (4, '회원 5'),
  (5, '회원 6'),
  (6, '회원 7'),
  (7, '회원 8')
on conflict (idx) do nothing;


-- ============================================================================
--  5. 카카오뱅크 문자(SMS) 자동 입력 — supabase-migrate-v3-sms.sql 과 같은 내용
--     * 아이폰 단축어가 카뱅 문자를 이 함수로 보내면 장부에 자동으로 들어갑니다.
--     * 토큰 표는 아무도 직접 읽을 수 없고, 관리자 로그인에서만 토큰을 봅니다.
-- ============================================================================

create table if not exists public.moim_sms_config (
  id            int primary key default 1,
  webhook_token text not null,                       -- 단축어가 함께 보내는 비밀 토큰
  account_tail  text not null default '0273',        -- 입출금 계좌 뒷자리
  card_tail     text not null default '2687',        -- 체크카드 뒷자리
  updated_at    timestamptz not null default now(),
  check (id = 1)
);

insert into public.moim_sms_config (id, webhook_token, account_tail, card_tail)
values (
  1,
  replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  '0273',
  '2687'
)
on conflict (id) do nothing;

alter table public.moim_sms_config enable row level security;
revoke all on public.moim_sms_config from anon, authenticated;

drop policy if exists moim_sms_config_read   on public.moim_sms_config;
drop policy if exists moim_sms_config_insert on public.moim_sms_config;
drop policy if exists moim_sms_config_update on public.moim_sms_config;
drop policy if exists moim_sms_config_delete on public.moim_sms_config;

create or replace function public.get_sms_webhook_info()
returns table (webhook_token text, account_tail text, card_tail text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() is distinct from 'authenticated' then
    raise exception '관리자 로그인이 필요합니다' using errcode = '42501';
  end if;

  return query
    select c.webhook_token, c.account_tail, c.card_tail
      from public.moim_sms_config c
     where c.id = 1;
end;
$$;

revoke all on function public.get_sms_webhook_info() from public;
grant execute on function public.get_sms_webhook_info() to authenticated;

create or replace function public.update_sms_config(
  p_account_tail text    default null,
  p_card_tail    text    default null,
  p_rotate_token boolean default false
)
returns table (webhook_token text, account_tail text, card_tail text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_acct text;
  v_card text;
begin
  if auth.role() is distinct from 'authenticated' then
    raise exception '관리자 로그인이 필요합니다' using errcode = '42501';
  end if;

  v_acct := nullif(regexp_replace(coalesce(p_account_tail, ''), '[^0-9]', '', 'g'), '');
  v_card := nullif(regexp_replace(coalesce(p_card_tail, ''), '[^0-9]', '', 'g'), '');

  if v_acct is not null and char_length(v_acct) not between 2 and 8 then
    raise exception '계좌 뒷자리는 숫자 2~8자리로 넣어 주세요';
  end if;
  if v_card is not null and char_length(v_card) not between 2 and 8 then
    raise exception '카드 뒷자리는 숫자 2~8자리로 넣어 주세요';
  end if;

  update public.moim_sms_config c
     set account_tail  = coalesce(v_acct, c.account_tail),
         card_tail     = coalesce(v_card, c.card_tail),
         webhook_token = case
                           when coalesce(p_rotate_token, false)
                             then replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
                           else c.webhook_token
                         end,
         updated_at    = now()
   where c.id = 1;

  return query
    select c.webhook_token, c.account_tail, c.card_tail
      from public.moim_sms_config c
     where c.id = 1;
end;
$$;

revoke all on function public.update_sms_config(text, text, boolean) from public;
grant execute on function public.update_sms_config(text, text, boolean) to authenticated;

create or replace function public.ingest_kakao_sms(
  p_token   text,
  p_message text,
  p_sender  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg      public.moim_sms_config%rowtype;
  v_msg      text;
  v_body     text;
  v_amt1     text;
  v_amount   bigint;
  v_kind     text;
  v_category text;
  v_method   text;
  v_desc     text;
  v_date     date;
  v_today    date;
  v_yy       int;
  v_mm       int;
  v_dd       int;
  v_m        text[];
  v_member   int;
  v_dup      int;
  v_sum      bigint;
  v_max_day  int;
  v_tx_id    text;
  v_exp_id   text;
  v_is_card  boolean;
begin
  select * into v_cfg from public.moim_sms_config c where c.id = 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_configured');
  end if;

  if p_token is null or p_token <> v_cfg.webhook_token then
    return jsonb_build_object('ok', false, 'error', 'unauthorized');
  end if;

  v_msg := btrim(coalesce(p_message, ''));
  if v_msg = '' then
    return jsonb_build_object('ok', true, 'status', 'ignored', 'reason', 'empty');
  end if;

  if position(v_cfg.account_tail in v_msg) = 0
     and position(v_cfg.card_tail in v_msg) = 0 then
    return jsonb_build_object('ok', true, 'status', 'ignored', 'reason', 'tail_mismatch');
  end if;
  v_is_card := position(v_cfg.card_tail in v_msg) > 0;

  v_body := regexp_replace(v_msg, '잔액[[:space:]]*[0-9,]+[[:space:]]*원', ' ', 'g');

  v_m := regexp_match(v_body, '([0-9][0-9,]*)[[:space:]]*원');
  v_amt1 := case when v_m is null then null else v_m[1] end;
  if v_amt1 is null then
    return jsonb_build_object('ok', true, 'status', 'ignored', 'reason', 'no_amount');
  end if;
  v_amt1 := replace(v_amt1, ',', '');
  if v_amt1 !~ '^[0-9]+$' then
    return jsonb_build_object('ok', true, 'status', 'ignored', 'reason', 'no_amount');
  end if;
  v_amount := v_amt1::bigint;
  if v_amount is null or v_amount <= 0 then
    return jsonb_build_object('ok', true, 'status', 'ignored', 'reason', 'no_amount');
  end if;

  v_today := (now() at time zone 'Asia/Seoul')::date;
  v_yy := null;
  v_mm := null;
  v_dd := null;

  v_m := regexp_match(v_body, '([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})');
  if v_m is not null then
    v_yy := v_m[1]::int;
    v_mm := v_m[2]::int;
    v_dd := v_m[3]::int;
  else
    v_m := regexp_match(v_body, '([0-9]{1,2})[-/.]([0-9]{1,2})');
    if v_m is not null then
      v_mm := v_m[1]::int;
      v_dd := v_m[2]::int;
      v_yy := extract(year from v_today)::int;
      if v_mm = 12 and extract(month from v_today)::int = 1 then
        v_yy := v_yy - 1;
      elsif v_mm = 1 and extract(month from v_today)::int = 12 then
        v_yy := v_yy + 1;
      end if;
    end if;
  end if;

  v_date := null;
  -- 엉뚱한 연도(예: 9999)가 잡히면 올해로 되돌린다 (표의 year 범위 1900~2200)
  if v_mm is not null and (v_yy is null or v_yy < 1900 or v_yy > 2200) then
    v_yy := extract(year from v_today)::int;
  end if;
  if v_mm is not null and v_mm between 1 and 12 and v_dd between 1 and 31 then
    begin
      v_date := make_date(v_yy, v_mm, v_dd);
    exception when others then
      v_date := null;
    end;
  end if;
  if v_date is null then
    v_date := v_today;
  end if;

  if v_msg like '%입금취소%' then
    v_kind := 'out';
    v_category := '기타';
  elsif v_msg like '%취소%' then
    v_kind := 'in';
    v_category := '환급';
  elsif v_msg like '%입금%' then
    v_kind := 'in';
    v_category := '회비';
  elsif v_msg like '%출금%' or v_msg like '%이체%' or v_msg like '%지급%' then
    v_kind := 'out';
    v_category := '지출';
  elsif v_msg like '%승인%' or v_msg like '%결제%' or v_msg like '%일시불%' or v_msg like '%체크카드%' then
    v_kind := 'out';
    v_category := '지출';
  else
    return jsonb_build_object('ok', true, 'status', 'ignored', 'reason', 'unknown_kind');
  end if;

  v_method := case when v_is_card then '카드' else '이체' end;

  v_desc := v_msg;
  v_desc := regexp_replace(v_desc, '[^[:space:]()]*\([0-9]{3,8}\)', ' ', 'g');
  v_desc := regexp_replace(v_desc, '\[[^]]*\]', ' ', 'g');
  v_desc := regexp_replace(v_desc, '\([0-9]{3,8}\)', ' ', 'g');
  v_desc := regexp_replace(v_desc, '[0-9]{4}[-/.][0-9]{1,2}[-/.][0-9]{1,2}', ' ', 'g');
  v_desc := regexp_replace(v_desc, '[0-9]{1,2}[-/.][0-9]{1,2}', ' ', 'g');
  v_desc := regexp_replace(v_desc, '[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?', ' ', 'g');
  v_desc := regexp_replace(v_desc, '잔액[[:space:]]*[0-9,]+[[:space:]]*원', ' ', 'g');
  v_desc := regexp_replace(v_desc, '[0-9][0-9,]*[[:space:]]*원', ' ', 'g');
  v_desc := regexp_replace(v_desc,
    '입금취소|승인취소|결제취소|입금|출금|승인|결제|일시불|체크카드|입출금통장|이체|지급|취소', ' ', 'g');
  v_desc := regexp_replace(v_desc, '[*#:;,.!?~"''·ㆍ|/\\_+=<>()\[\]{}-]', ' ', 'g');
  v_desc := regexp_replace(v_desc, '[^[:space:]]*[0-9][^[:space:]]*', ' ', 'g');  -- 3333-**-**0273 조각
  v_desc := btrim(regexp_replace(v_desc, '[[:space:]]+', ' ', 'g'));
  if v_desc = '' then
    v_desc := '카뱅 알림';
  end if;

  v_member := null;
  if v_kind = 'in' and v_category = '회비' then
    select m.idx into v_member
      from public.moim_members m
     where btrim(m.name) <> ''
       and position(lower(replace(m.name, ' ', '')) in lower(replace(v_msg, ' ', ''))) > 0
     order by char_length(replace(m.name, ' ', '')) desc
     limit 1;
  end if;

  select count(*) into v_dup
    from public.moim_transactions t
   where t.source = 'kakao_sms'
     and t.tx_date = v_date
     and t.kind = v_kind
     and t.amount = v_amount
     and t.memo = left(v_msg, 2000);
  if v_dup > 0 then
    return jsonb_build_object(
      'ok', true, 'status', 'duplicate', 'kind', v_kind,
      'amount', v_amount, 'tx_date', v_date, 'description', v_desc
    );
  end if;

  v_tx_id := 'sms-' || replace(gen_random_uuid()::text, '-', '');
  insert into public.moim_transactions
    (id, year, month, member_idx, tx_date, kind, category, description, amount, source, memo)
  values (
    v_tx_id,
    extract(year from v_date)::int,
    extract(month from v_date)::int,
    v_member,
    v_date,
    v_kind,
    v_category,
    left(v_desc, 60),
    v_amount,
    'kakao_sms',
    left(v_msg, 2000)
  );

  if v_kind = 'in' and v_member is not null then
    select coalesce(sum(t.amount), 0), max(extract(day from t.tx_date)::int)
      into v_sum, v_max_day
      from public.moim_transactions t
     where t.year = extract(year from v_date)::int
       and t.month = extract(month from v_date)::int
       and t.member_idx = v_member
       and t.kind = 'in';

    insert into public.moim_payments (year, month, member_idx, pay_day, actual_amount, updated_at)
    values (
      extract(year from v_date)::int,
      extract(month from v_date)::int,
      v_member,
      v_max_day,
      v_sum,
      now()
    )
    on conflict (year, month, member_idx) do update
      set pay_day       = excluded.pay_day,
          actual_amount = excluded.actual_amount,
          updated_at    = now();
  end if;

  if v_kind = 'out' then
    v_exp_id := 'exp-sms-' || replace(gen_random_uuid()::text, '-', '');
    insert into public.moim_expenses (id, spent_on, description, amount, method, memo, member_idx)
    values (
      v_exp_id,
      v_date,
      left(v_desc, 80),
      v_amount,
      v_method,
      '카뱅 SMS 자동입력',
      v_member
    )
    on conflict (id) do nothing;
  else
    v_exp_id := null;
  end if;

  return jsonb_build_object(
    'ok', true,
    'status', 'inserted',
    'kind', v_kind,
    'category', v_category,
    'amount', v_amount,
    'tx_date', v_date,
    'description', v_desc,
    'member_idx', v_member,
    'method', v_method,
    'transaction_id', v_tx_id,
    'expense_id', v_exp_id
  );
end;
$$;

revoke all on function public.ingest_kakao_sms(text, text, text) from public;
grant execute on function public.ingest_kakao_sms(text, text, text) to anon, authenticated;


-- ============================================================================
--  6. 관리자 계정 만들기 · 회원가입 막기  (SQL 아님 — 대시보드에서)
--  ---------------------------------------------------------------------------
--  [관리자 계정 만들기]
--   Authentication → Users → Add user → Create new user
--     · Email            : 관리자가 쓸 이메일 (예: admin@example.com)
--     · Password         : 관리자 비밀번호
--     · Auto Confirm User ✔  ← 꼭 체크 (메일 인증 없이 바로 로그인되게)
--   → 만든 이메일·비밀번호를 앱 우측 위 "관리자 로그인" 창에 넣으면 됩니다.
--
--  [회원가입 막기]  ★ 꼭 하세요 — 이 장부는 가입 기능이 없어야 안전합니다
--   Authentication → Sign In / Providers → Email
--     · "Allow new users to sign up"  → 끄기(off)   ← 기본값이 켜짐(on)입니다
--     · "Confirm email"               → 켜기(on) 권장
--   이 설정을 끄기 전에는 누구나 가입할 수 있고, 가입한 계정도 아래 정책상
--   'authenticated' 라서 장부를 고칠 수 있습니다. 반드시 꺼 주세요.
--
--  [원한다면 특정 계정만 수정 가능하게]  (선택 · 더 단단한 보안)
--   위에서 만든 관리자 계정의 UID 를 Authentication → Users 에서 복사해
--   아래 주석을 풀고 그 값을 넣으면, 그 계정 하나만 장부를 고칠 수 있습니다.
--   (가입 설정이 켜져 있어도 다른 계정은 읽기만 가능해집니다)
--
--   -- moim_settings
--   drop policy if exists moim_settings_insert on public.moim_settings;
--   drop policy if exists moim_settings_update on public.moim_settings;
--   drop policy if exists moim_settings_delete on public.moim_settings;
--   create policy moim_admin_write on public.moim_settings for all to authenticated
--     using (auth.uid() = '여기에-관리자-UID') with check (auth.uid() = '여기에-관리자-UID');
--   -- 같은 방식으로 moim_members / moim_payments / moim_expenses 의
--   -- insert·update·delete 정책도 지우고 moim_admin_write 하나로 바꿉니다.
-- ============================================================================


-- ============================================================================
--  6-1. 인원 늘리기·줄이기 (supabase-migrate-v4-members.sql 과 같은 내용)
--     * 표는 위에서 이미 "0 이상"으로 만들었으므로, 여기서는 삭제 함수만 만든다.
--     * 회원 한 명을 지우면 그 회원의 납부·지출·입출금 기록도 함께 지우고,
--       뒤 번호를 한 칸씩 당겨 번호가 비지 않게 정리한다 (관리자 로그인 전용).
-- ============================================================================

create or replace function public.remove_moim_member(p_idx int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name    text;
  v_count   int;
  v_pay     int := 0;
  v_exp     int := 0;
  v_tx      int := 0;
  v_ct      int := 0;
begin
  if auth.role() is distinct from 'authenticated' then
    raise exception '관리자 로그인이 필요해요' using errcode = '42501';
  end if;

  if p_idx is null or p_idx < 0 then
    raise exception '없는 회원 번호예요' using errcode = '22023';
  end if;

  select count(*) into v_count from public.moim_members;
  if v_count <= 1 then
    raise exception '인원은 최소 1명은 남겨야 해요' using errcode = '22023';
  end if;

  select m.name into v_name from public.moim_members m where m.idx = p_idx;
  if v_name is null then
    raise exception '없는 회원 번호예요' using errcode = '22023';
  end if;

  delete from public.moim_payments where member_idx = p_idx;
  get diagnostics v_pay = row_count;

  if to_regclass('public.moim_expenses') is not null then
    delete from public.moim_expenses where member_idx = p_idx;
    get diagnostics v_exp = row_count;
  end if;

  if to_regclass('public.moim_transactions') is not null then
    delete from public.moim_transactions where member_idx = p_idx;
    get diagnostics v_tx = row_count;
  end if;

  if to_regclass('public.moim_member_contacts') is not null then
    delete from public.moim_member_contacts where member_idx = p_idx;
    get diagnostics v_ct = row_count;
  end if;

  delete from public.moim_members where idx = p_idx;

  -- 뒤 번호를 한 칸씩 당긴다 (잠깐 +1000 으로 비켜 두었다가 내린다)
  update public.moim_members set idx = idx + 1000 where idx > p_idx;
  update public.moim_members set idx = idx - 1001 where idx > p_idx + 1000;

  update public.moim_payments set member_idx = member_idx + 1000 where member_idx > p_idx;
  update public.moim_payments set member_idx = member_idx - 1001 where member_idx > p_idx + 1000;

  if to_regclass('public.moim_expenses') is not null then
    update public.moim_expenses set member_idx = member_idx + 1000 where member_idx > p_idx;
    update public.moim_expenses set member_idx = member_idx - 1001 where member_idx > p_idx + 1000;
  end if;

  if to_regclass('public.moim_transactions') is not null then
    update public.moim_transactions set member_idx = member_idx + 1000 where member_idx > p_idx;
    update public.moim_transactions set member_idx = member_idx - 1001 where member_idx > p_idx + 1000;
  end if;

  if to_regclass('public.moim_member_contacts') is not null then
    update public.moim_member_contacts set member_idx = member_idx + 1000 where member_idx > p_idx;
    update public.moim_member_contacts set member_idx = member_idx - 1001 where member_idx > p_idx + 1000;
  end if;

  -- 공지의 문자 발송 대상 번호도 함께 당긴다 (지운 회원은 빼고, 뒤 번호는 -1)
  if to_regclass('public.moim_notices') is not null then
    update public.moim_notices n
       set target_member_idxs = array(
             select case when x > p_idx then x - 1 else x end
               from unnest(n.target_member_idxs) as x
              where x <> p_idx
              order by 1
           )
     where n.target_member_idxs is not null
       and coalesce(array_length(n.target_member_idxs, 1), 0) > 0;
  end if;

  return jsonb_build_object(
    'ok', true,
    'removed', p_idx,
    'name', v_name,
    'payments', v_pay,
    'expenses', v_exp,
    'transactions', v_tx,
    'contacts', v_ct,
    'members', v_count - 1
  );
end;
$$;

revoke all on function public.remove_moim_member(int) from public;
revoke all on function public.remove_moim_member(int) from anon;
grant execute on function public.remove_moim_member(int) to authenticated;

-- ============================================================================
-- ============================================================================
--  6-2. v5 — 모임 이름 · 벌금 규칙 · 공지 · 전화번호 (supabase-migrate-v5-settings-sms.sql 과 같은 내용)
--     * 전화번호는 아무도 직접 읽지 못하고, 관리자 로그인 후 아래 함수로만 읽고 쓴다.
--     * 미납자 · 공지 문자는 아이폰 단축어가 토큰과 함께 이 함수들을 부른다.
-- ============================================================================

create or replace function public.clear_member_phones()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int := 0;
begin
  if auth.role() is distinct from 'authenticated' then
    raise exception '관리자 로그인이 필요해요' using errcode = '42501';
  end if;

  delete from public.moim_member_contacts;
  get diagnostics v_n = row_count;

  return jsonb_build_object('ok', true, 'deleted', v_n);
end;
$$;

revoke all on function public.clear_member_phones() from public;
grant execute on function public.clear_member_phones() to authenticated;


create or replace function public.get_member_contacts()
returns table (member_idx int, phone text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() is distinct from 'authenticated' then
    raise exception '관리자 로그인이 필요해요' using errcode = '42501';
  end if;

  return query
    select c.member_idx, c.phone
      from public.moim_member_contacts c
     order by c.member_idx;
end;
$$;

revoke all on function public.get_member_contacts() from public;
grant execute on function public.get_member_contacts() to authenticated;


create or replace function public.set_member_phone(p_idx int, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_digits text;
begin
  if auth.role() is distinct from 'authenticated' then
    raise exception '관리자 로그인이 필요해요' using errcode = '42501';
  end if;

  if p_idx is null or not exists (select 1 from public.moim_members m where m.idx = p_idx) then
    raise exception '없는 회원 번호예요' using errcode = '22023';
  end if;

  -- 숫자만 남긴다. 빈 값이면 번호를 지운다.
  v_digits := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');

  if v_digits = '' then
    delete from public.moim_member_contacts where member_idx = p_idx;
    return jsonb_build_object('ok', true, 'member_idx', p_idx, 'phone', '');
  end if;

  if char_length(v_digits) not between 9 and 15 then
    raise exception '전화번호를 확인해 주세요 (숫자 9~15자리)' using errcode = '22023';
  end if;

  insert into public.moim_member_contacts (member_idx, phone, updated_at)
  values (p_idx, v_digits, now())
  on conflict (member_idx) do update
    set phone = excluded.phone,
        updated_at = now();

  return jsonb_build_object('ok', true, 'member_idx', p_idx, 'phone', v_digits);
end;
$$;

revoke all on function public.set_member_phone(int, text) from public;
grant execute on function public.set_member_phone(int, text) to authenticated;

-- p_day 가 붙은 새 함수로 바꾼다. 예전 3인자 함수가 남아 있으면
-- 3개로 부를 때 어느 함수인지 몰라 오류가 나므로 먼저 지운다.
drop function if exists public.get_unpaid_sms_targets(text, int, int);

create or replace function public.get_unpaid_sms_targets(
  p_token text,
  p_year  int default null,
  p_month int default null,
  p_day   int default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg       public.moim_sms_config%rowtype;
  v_title     text;
  v_syear     int;
  v_start     int;
  v_fee       bigint;
  v_unit      bigint;
  v_due       int;
  v_grace     int;
  v_tiers     jsonb;
  v_today     date;
  v_year      int;
  v_month     int;
  v_day       int;
  v_dim       int;
  v_cur       date;
  v_last      date;
  v_yr        int;
  v_mo        int;
  v_ref_day   int;
  v_pay       int;
  v_exempt    boolean;
  v_mem_fee   bigint;
  v_units     int;
  v_total     bigint;
  v_paid      bigint;
  v_cnt       int;
  v_short     bigint;
  v_phone     text;
  v_msg       text;
  v_day_type  text;
  v_out       jsonb := '[]'::jsonb;
  v_m         record;
  v_elem      jsonb;
  v_sum_due   bigint;
  v_sum_paid  bigint;
  v_short_sum bigint;
  v_cur_short bigint;
  v_cur_pen   bigint;
  v_prev      bigint;
  v_prev_pen  bigint;
  v_months    jsonb;
  v_lines     text;
  v_lbl       text;
begin
  select * into v_cfg from public.moim_sms_config s where s.id = 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_configured');
  end if;

  if p_token is null or p_token <> v_cfg.webhook_token then
    return jsonb_build_object('ok', false, 'error', 'unauthorized');
  end if;

  v_today := (now() at time zone 'Asia/Seoul')::date;
  v_year  := coalesce(p_year, extract(year from v_today)::int);
  v_month := coalesce(p_month, extract(month from v_today)::int);
  if v_month < 1 or v_month > 12 then
    return jsonb_build_object('ok', false, 'error', 'bad_month');
  end if;
  if v_year < 1900 or v_year > 2200 then
    return jsonb_build_object('ok', false, 'error', 'bad_year');
  end if;

  v_dim := extract(day from (make_date(v_year, v_month, 1) + interval '1 month - 1 day'))::int;
  v_day := coalesce(p_day, extract(day from v_today)::int);
  if v_day < 1 or v_day > 31 then
    return jsonb_build_object('ok', false, 'error', 'bad_day');
  end if;
  if v_day > v_dim then
    v_day := v_dim;               -- 2월 31일처럼 없는 날은 그 달 말일로
  end if;

  select s.title, s.year, s.start_month, s.fee, s.unit, s.due_day, s.grace_day, s.tiers
    into v_title, v_syear, v_start, v_fee, v_unit, v_due, v_grace, v_tiers
    from public.moim_settings s
   where s.id = 1;

  v_title := coalesce(nullif(btrim(coalesce(v_title, '')), ''), '모임 회비');
  v_syear := coalesce(v_syear, extract(year from v_today)::int);
  v_start := coalesce(v_start, 1);
  v_fee   := coalesce(v_fee, 20000);
  v_unit  := coalesce(v_unit, 10000);
  v_due   := coalesce(v_due, 5);
  v_grace := coalesce(v_grace, 5);
  v_tiers := coalesce(v_tiers, '[]'::jsonb);

  -- 집계 시작(2027년 1월)보다 앞선 연·월은 미납이 아니다 (2026년은 탭에만 남는다)
  if v_year < v_syear or (v_year = v_syear and v_month < v_start) then
    return jsonb_build_object(
      'ok', true, 'year', v_year, 'month', v_month, 'day', v_day,
      'start_year', v_syear, 'start_month', v_start,
      'count', 0, 'targets', '[]'::jsonb,
      'note', 'not_started', 'before_start', true
    );
  end if;

  for v_m in
    select m.idx as idx, m.name as name, m.custom_fee as custom_fee
      from public.moim_members m
     order by m.idx
  loop
    -- 이 회원의 월 회비 (인원별 회비가 있으면 그 금액)
    v_mem_fee   := coalesce(v_m.custom_fee, v_fee);
    v_sum_due   := 0;
    v_sum_paid  := 0;
    v_short_sum := 0;
    v_cur_short := 0;
    v_cur_pen   := 0;
    v_prev      := 0;
    v_prev_pen  := 0;
    v_months    := '[]'::jsonb;
    v_lines     := '';

    v_cur  := make_date(v_syear, v_start, 1);
    v_last := make_date(v_year, v_month, 1);

    -- 집계 시작 월부터 이번 달까지 한 달씩 (지난 달 미납도 함께 합산)
    while v_cur <= v_last loop
      v_yr := extract(year from v_cur)::int;
      v_mo := extract(month from v_cur)::int;

      -- 지난 달은 그 달 말일, 이번 달은 오늘(또는 p_day) 기준
      if v_cur < v_last then
        v_ref_day := extract(day from (v_cur + interval '1 month - 1 day'))::int;
      else
        v_ref_day := v_day;
      end if;

      -- 그 달 입금일 (원장 입금이 있으면 가장 늦은 날 → 없으면 월별 회비의 입금일)
      v_pay := null;
      select max(extract(day from t.tx_date)::int)
        into v_pay
        from public.moim_transactions t
       where t.year = v_yr
         and t.month = v_mo
         and t.member_idx = v_m.idx
         and t.kind = 'in';

      if v_pay is null then
        select p.pay_day
          into v_pay
          from public.moim_payments p
         where p.year = v_yr
           and p.month = v_mo
           and p.member_idx = v_m.idx;
      end if;

      -- 면제한 달 (관리자가 '면제 · 미납 아님'으로 표시) → 청구·미납·문자 대상에서 뺀다
      v_exempt := false;
      select p.exempt
        into v_exempt
        from public.moim_payments p
       where p.year = v_yr
         and p.month = v_mo
         and p.member_idx = v_m.idx;
      if coalesce(v_exempt, false) then
        v_units := 0;
        v_total := 0;
        v_short := 0;
        v_cur := (v_cur + interval '1 month')::date;
        continue;
      end if;

      -- 벌금 단위 (기한·유예 안이면 0, 지났으면 그 날에 맞는 구간의 단위)
      v_units := 0;
      if v_pay is null then
        if v_ref_day > v_grace then
          select (e.value->>'units')::int
            into v_units
            from jsonb_array_elements(v_tiers) as e(value)
           where (e.value->>'fromDay')::int <= v_ref_day
           order by (e.value->>'fromDay')::int desc
           limit 1;
        end if;
      elsif v_pay > v_grace then
        select (e.value->>'units')::int
          into v_units
          from jsonb_array_elements(v_tiers) as e(value)
         where (e.value->>'fromDay')::int <= v_pay
         order by (e.value->>'fromDay')::int desc
         limit 1;
      end if;
      v_units := coalesce(v_units, 0);

      v_total := v_mem_fee + (v_units::bigint * v_unit);

      -- 낸 돈 (원장 입금 합계 → 없으면 월별 회비의 실제 입금액 → 입금일만 있으면 자동 계산액)
      v_cnt  := 0;
      v_paid := 0;
      select count(*), coalesce(sum(t.amount), 0)
        into v_cnt, v_paid
        from public.moim_transactions t
       where t.year = v_yr
         and t.month = v_mo
         and t.member_idx = v_m.idx
         and t.kind = 'in';

      if v_cnt = 0 then
        v_paid := null;
        select p.actual_amount
          into v_paid
          from public.moim_payments p
         where p.year = v_yr
           and p.month = v_mo
           and p.member_idx = v_m.idx;
        if v_paid is null and v_pay is not null then
          v_paid := v_total;
        end if;
        v_paid := coalesce(v_paid, 0);
      end if;

      v_short := v_total - v_paid;

      v_sum_due  := v_sum_due + v_total;
      v_sum_paid := v_sum_paid + v_paid;

      if v_short > 0 then
        v_short_sum := v_short_sum + v_short;
        v_months := v_months || jsonb_build_array(jsonb_build_object(
          'year',    v_yr,
          'month',   v_mo,
          'fee',     v_mem_fee,
          'units',   v_units,
          'penalty', v_units::bigint * v_unit,
          'due',     v_total,
          'paid',    v_paid,
          'shortage', v_short
        ));
        if v_cur = v_last then
          v_cur_short := v_short;        -- 이번 달에 아직 낼 돈
          v_cur_pen   := v_units::bigint * v_unit;
        else
          v_prev     := v_prev + v_short;    -- 지난달까지 미납
          v_prev_pen := v_prev_pen + (v_units::bigint * v_unit);
        end if;
      end if;

      v_cur := (v_cur + interval '1 month')::date;
    end loop;

    -- 누적으로 다 낸 회원은 보내지 않는다
    if v_short_sum <= 0 then
      continue;
    end if;

    -- 전화번호가 있는 사람만
    v_phone := null;
    select c.phone
      into v_phone
      from public.moim_member_contacts c
     where c.member_idx = v_m.idx
       and btrim(c.phone) <> '';

    if v_phone is null then
      continue;
    end if;

    -- 그날에 맞는 머리글 · 첫 줄
    v_day_type := case
                    when v_day = 1     then 'start'
                    when v_day = v_due then 'due'
                    when v_day > v_due and (v_cur_pen > 0 or v_prev_pen > 0) then 'penalty'
                    else 'remind'
                  end;

    if v_day_type = 'start' then
      v_msg := '[' || v_title || '] ' || v_year || '년 ' || v_month || '월 회비 입금날'
        || chr(10) || v_m.name || '님, 오늘은 ' || v_month || '월 회비('
        || to_char(v_fee, 'FM999,999,999') || '원) 입금날입니다. ('
        || v_due || '일까지 입금 부탁드려요)';
    elsif v_day_type = 'due' then
      v_msg := '[' || v_title || '] ' || v_year || '년 ' || v_month || '월 회비 입금 마지막 날'
        || chr(10) || v_m.name || '님, 오늘은 ' || v_month || '월 회비 입금 마지막 날입니다.';
    elsif v_day_type = 'penalty' and v_cur_short > 0 then
      v_msg := '[' || v_title || '] ' || v_year || '년 ' || v_month || '월 회비 및 벌금 안내'
        || chr(10) || v_m.name || '님, ' || v_month || '월 회비('
        || to_char(v_fee, 'FM999,999,999') || '원)와 벌금('
        || to_char(v_cur_pen, 'FM999,999,999') || '원) 입금 부탁드립니다.';
    elsif v_day_type = 'penalty' then
      v_msg := '[' || v_title || '] ' || v_year || '년 ' || v_month || '월 회비 및 벌금 안내'
        || chr(10) || v_m.name || '님, 미납된 회비 및 벌금 입금 부탁드립니다.';
    else
      v_msg := '[' || v_title || '] ' || v_year || '년 ' || v_month || '월 회비 안내'
        || chr(10) || v_m.name || '님, 미납된 회비 입금 부탁드립니다.';
    end if;

    -- 미납이 있는 달을 모두 나열 (연도가 다르면 연도도 표시)
    for v_elem in select jsonb_array_elements(v_months) loop
      v_lbl := case
                 when (v_elem->>'year')::int <> v_year
                   then (v_elem->>'year') || '년 ' || (v_elem->>'month') || '월'
                 else (v_elem->>'month') || '월'
               end;

      if (v_day_type in ('start', 'due'))
         and (v_elem->>'year')::int = v_year
         and (v_elem->>'month')::int = v_month then
        -- 이번 달: 회비만 (아직 벌금 없음)
        v_lines := v_lines || chr(10) || '• ' || v_lbl || ' 회비: '
          || to_char((v_elem->>'shortage')::bigint, 'FM999,999,999') || '원';
      else
        v_lines := v_lines || chr(10) || '• ' || v_lbl || ' 미납: '
          || to_char((v_elem->>'shortage')::bigint, 'FM999,999,999') || '원 (회비 '
          || to_char((v_elem->>'fee')::bigint, 'FM999,999,999') || '원';
        if (v_elem->>'penalty')::bigint > 0 then
          v_lines := v_lines || ' + 벌금 '
            || to_char((v_elem->>'penalty')::bigint, 'FM999,999,999') || '원';
        end if;
        if (v_elem->>'paid')::bigint > 0 then
          v_lines := v_lines || ', 기입금 '
            || to_char((v_elem->>'paid')::bigint, 'FM999,999,999') || '원';
        end if;
        v_lines := v_lines || ')';
      end if;
    end loop;

    v_msg := v_msg || v_lines
      || chr(10) || '▶ 총 입금 요청액: ' || to_char(v_short_sum, 'FM999,999,999') || '원';

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'member_idx',       v_m.idx,
      'name',             v_m.name,
      'phone',            v_phone,
      'due',              v_sum_due,
      'paid',             v_sum_paid,
      'shortage',         v_short_sum,
      'message',          v_msg,
      'day_type',         v_day_type,
      'current_shortage', v_cur_short,
      'current_penalty',  v_cur_pen,
      'prev_shortage',    v_prev,
      'unpaid_months',    v_months
    ));
  end loop;

  return jsonb_build_object(
    'ok',         true,
    'year',       v_year,
    'month',      v_month,
    'day',        v_day,
    'start_year', v_syear,
    'start_month', v_start,
    'due_day',    v_due,
    'grace_day',  v_grace,
    'count',      jsonb_array_length(v_out),
    'targets',    v_out
  );
end;
$$;

revoke all on function public.get_unpaid_sms_targets(text, int, int, int) from public;
grant execute on function public.get_unpaid_sms_targets(text, int, int, int) to anon, authenticated;


-- ============================================================================
--  7. 함수 — 아이폰 단축어: 아직 안 보낸 공지 + 받는 사람 (대상 인원만)
--
--     요청  {"p_token":"<token>"}
--     응답  {"ok":true,
--            "notice":{"id":"…","title":"12월 모임","body":"…","created_at":"…",
--                      "target_member_idxs":[0,2]},
--            "count":2,
--            "recipients":[{"member_idx":0,"name":"김민수","phone":"010…"}, …]}
--     · 공지를 쓸 때 고른 인원(target_member_idxs)에게만 나간다.
--     · target_member_idxs 가 null 이거나 빈 배열이면 전화번호가 있는 전원.
--     · 공지가 없으면 notice = null, count = 0.
-- ============================================================================

create or replace function public.get_pending_notice_sms(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg    public.moim_sms_config%rowtype;
  v_id     uuid;
  v_title  text;
  v_body   text;
  v_at     timestamptz;
  v_tgt    int[];
  v_rec    jsonb;
begin
  select * into v_cfg from public.moim_sms_config s where s.id = 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_configured');
  end if;

  if p_token is null or p_token <> v_cfg.webhook_token then
    return jsonb_build_object('ok', false, 'error', 'unauthorized');
  end if;

  select n.id, n.title, n.body, n.created_at, n.target_member_idxs
    into v_id, v_title, v_body, v_at, v_tgt
    from public.moim_notices n
   where n.sms_sent_at is null
   order by n.created_at desc
   limit 1;

  if v_id is null then
    return jsonb_build_object('ok', true, 'notice', null,
      'recipients', '[]'::jsonb, 'count', 0);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'member_idx', m.idx,
           'name',       m.name,
           'phone',      c.phone
         ) order by m.idx), '[]'::jsonb)
    into v_rec
    from public.moim_members m
    join public.moim_member_contacts c on c.member_idx = m.idx
   where btrim(c.phone) <> ''
     and (v_tgt is null or cardinality(v_tgt) = 0 or m.idx = any (v_tgt));

  return jsonb_build_object(
    'ok', true,
    'notice', jsonb_build_object(
      'id', v_id,
      'title', v_title,
      'body', v_body,
      'created_at', v_at,
      'target_member_idxs', coalesce(to_jsonb(v_tgt), 'null'::jsonb)
    ),
    'count', coalesce(jsonb_array_length(v_rec), 0),
    'recipients', v_rec
  );
end;
$$;

revoke all on function public.get_pending_notice_sms(text) from public;
grant execute on function public.get_pending_notice_sms(text) to anon, authenticated;


-- ============================================================================
--  8. 함수 — 아이폰 단축어: 공지 발송 완료 표시 (같은 공지를 두 번 보내지 않게)
--
--     요청  {"p_token":"<token>","p_notice_id":"<공지 id>"}
--     응답  {"ok":true,"updated":1}
-- ============================================================================

create or replace function public.mark_notice_sms_sent(p_token text, p_notice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg public.moim_sms_config%rowtype;
  v_n   int := 0;
begin
  select * into v_cfg from public.moim_sms_config s where s.id = 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_configured');
  end if;

  if p_token is null or p_token <> v_cfg.webhook_token then
    return jsonb_build_object('ok', false, 'error', 'unauthorized');
  end if;

  if p_notice_id is null then
    return jsonb_build_object('ok', false, 'error', 'no_notice');
  end if;

  update public.moim_notices n
     set sms_sent_at = now()
   where n.id = p_notice_id
     and n.sms_sent_at is null;
  get diagnostics v_n = row_count;

  return jsonb_build_object('ok', true, 'updated', v_n);
end;
$$;

revoke all on function public.mark_notice_sms_sent(text, uuid) from public;
grant execute on function public.mark_notice_sms_sent(text, uuid) to anon, authenticated;


-- ============================================================================
--  7. 확인 — 실행 후 아래 결과가 나오면 정상입니다
-- ============================================================================
select
  (select count(*) from public.moim_settings) as settings_rows,
  (select count(*) from public.moim_members)  as members_rows,
  (select count(*) from public.moim_payments) as payment_rows,
  (select count(*) from public.moim_expenses) as expense_rows,
  (select count(*) from public.moim_transactions) as transaction_rows,
  (select count(*) from public.moim_notices)  as notice_rows,
  (select count(*) from public.moim_member_contacts) as contact_rows,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename like 'moim\_%') as policy_count,
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in
        ('get_sms_webhook_info', 'update_sms_config', 'ingest_kakao_sms', 'remove_moim_member',
         'get_member_contacts', 'set_member_phone', 'get_unpaid_sms_targets',
         'get_pending_notice_sms', 'mark_notice_sms_sent')
  ) as function_count,
  (select count(*) from public.moim_sms_config) as sms_config_rows,
  (select s.title from public.moim_settings s where s.id = 1) as moim_title,
  (select s.due_day from public.moim_settings s where s.id = 1) as due_day,
  (select s.grace_day from public.moim_settings s where s.id = 1) as grace_day;

-- 문자 자동 입력 토큰 (아이폰 단축어에 넣는 값 — 다른 사람과 공유하지 마세요)
select c.webhook_token, c.account_tail, c.card_tail
  from public.moim_sms_config c
 where c.id = 1;
