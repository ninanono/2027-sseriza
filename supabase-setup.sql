-- ============================================================================
--  모임회비 장부 · Supabase 초기 설정
--  ---------------------------------------------------------------------------
--  사용법 (한 번만 하면 됩니다)
--   1) Supabase 대시보드 → 왼쪽 SQL Editor → New query
--   2) 이 파일 내용을 통째로 붙여넣고 Run (또는 Ctrl/Cmd + Enter)
--   3) 화면 아래에 "Success" 가 뜨면 끝. 앱(config.js)에 URL·anon key 만 넣으면 동작합니다.
--
--  하는 일
--   · 표 6개 만들기 : 설정 / 명단(인원 자유) / 월별 납부 / 지출 / 개인별 입출금 원장 / 문자 자동 입력 설정
--   · 보안(RLS)    : 읽기는 누구나(비로그인 포함), 쓰기는 로그인한 관리자만
--   · 실시간       : 바뀐 내용이 접속한 모든 사람 화면에 바로 반영
--   · 초기값       : 2026년 · 12월 시작 · 회비 20,000원 · 벌금 10,000원 · 회원 1~8
--   · 문자 자동입력 : 카뱅 문자(SMS)를 받아 장부에 넣는 함수 3개 (계좌 0273 · 카드 2687)
--
--  ※ 이미 이 파일을 실행한 적이 있으면 관리자가 supabase-migrate-v2.sql · supabase-migrate-v3-sms.sql · supabase-migrate-v4-members.sql 만 따로 실행하면 됩니다.
--  ※ 이 파일은 처음부터 인원 제한 없이(0 이상) 만들고, 회원 삭제 함수(remove_moim_member)까지 넣습니다.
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
  updated_at  timestamptz not null default now(),
  constraint moim_settings_single_row check (id = 1)
);

-- 1-2. 명단 (인원은 앱에서 자유롭게 늘리고 줄인다 · idx 0 이상)
create table if not exists public.moim_members (
  idx        int primary key check (idx >= 0),
  name       text not null check (char_length(name) between 1 and 24),
  updated_at timestamptz not null default now()
);

-- 1-3. 월별 납부 (사람 · 연 · 월 마다 한 줄)
create table if not exists public.moim_payments (
  year          int    not null check (year between 1900 and 2200),
  month         int    not null check (month between 1 and 12),
  member_idx    int    not null check (member_idx >= 0),
  pay_day       int    check (pay_day between 1 and 31),   -- null = 미납
  actual_amount bigint check (actual_amount >= 0),          -- null = 자동 계산액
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

-- 표 접근 권한 (RLS 와 별개로 필요한 기본 권한)
grant usage on schema public to anon, authenticated;
grant select on public.moim_settings, public.moim_members, public.moim_payments, public.moim_expenses,
  public.moim_transactions to anon, authenticated;
grant insert, update, delete
  on public.moim_settings, public.moim_members, public.moim_payments, public.moim_expenses,
     public.moim_transactions
  to authenticated;


-- ============================================================================
--  3. 실시간(Realtime) — 접속한 모든 화면에 즉시 반영
-- ============================================================================
alter table public.moim_settings replica identity full;
alter table public.moim_members  replica identity full;
alter table public.moim_payments replica identity full;
alter table public.moim_expenses replica identity full;
alter table public.moim_transactions replica identity full;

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

  return jsonb_build_object(
    'ok', true,
    'removed', p_idx,
    'name', v_name,
    'payments', v_pay,
    'expenses', v_exp,
    'transactions', v_tx,
    'members', v_count - 1
  );
end;
$$;

revoke all on function public.remove_moim_member(int) from public;
revoke all on function public.remove_moim_member(int) from anon;
grant execute on function public.remove_moim_member(int) to authenticated;


-- ============================================================================
--  7. 확인 — 실행 후 아래 결과가 나오면 정상입니다
-- ============================================================================
select
  (select count(*) from public.moim_settings) as settings_rows,
  (select count(*) from public.moim_members)  as members_rows,
  (select count(*) from public.moim_payments) as payment_rows,
  (select count(*) from public.moim_expenses) as expense_rows,
  (select count(*) from public.moim_transactions) as transaction_rows,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename like 'moim\_%') as policy_count,
  (select count(*) from public.moim_sms_config) as sms_config_rows;

-- 문자 자동 입력 토큰 (아이폰 단축어에 넣는 값 — 다른 사람과 공유하지 마세요)
select c.webhook_token, c.account_tail, c.card_tail
  from public.moim_sms_config c
 where c.id = 1;
