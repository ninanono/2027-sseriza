-- ============================================================================
--  모임회비 장부 · Supabase 초기 설정
--  ---------------------------------------------------------------------------
--  사용법 (한 번만 하면 됩니다)
--   1) Supabase 대시보드 → 왼쪽 SQL Editor → New query
--   2) 이 파일 내용을 통째로 붙여넣고 Run (또는 Ctrl/Cmd + Enter)
--   3) 화면 아래에 "Success" 가 뜨면 끝. 앱(config.js)에 URL·anon key 만 넣으면 동작합니다.
--
--  하는 일
--   · 표 5개 만들기 : 설정 / 명단 8명 / 월별 납부 / 지출 / 개인별 입출금 원장
--   · 보안(RLS)    : 읽기는 누구나(비로그인 포함), 쓰기는 로그인한 관리자만
--   · 실시간       : 바뀐 내용이 접속한 모든 사람 화면에 바로 반영
--   · 초기값       : 2026년 · 12월 시작 · 회비 20,000원 · 벌금 10,000원 · 회원 1~8
--
--  ※ 이미 이 파일을 실행한 적이 있으면 관리자가 supabase-migrate-v2.sql 만 따로 실행하면 됩니다.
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

-- 1-2. 명단 (8명 고정, idx 0~7)
create table if not exists public.moim_members (
  idx        int primary key check (idx between 0 and 7),
  name       text not null check (char_length(name) between 1 and 24),
  updated_at timestamptz not null default now()
);

-- 1-3. 월별 납부 (사람 · 연 · 월 마다 한 줄)
create table if not exists public.moim_payments (
  year          int    not null check (year between 1900 and 2200),
  month         int    not null check (month between 1 and 12),
  member_idx    int    not null check (member_idx between 0 and 7),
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
  member_idx  int    check (member_idx between 0 and 7),      -- 관련 회원 (null = 모임 공통)
  created_at  timestamptz not null default now()
);

-- 1-5. 개인별 입출금 원장 (한 사람이 한 달에 여러 번 입금·출금할 수 있다)
create table if not exists public.moim_transactions (
  id          text primary key,
  year        int    not null check (year between 1900 and 2200),
  month       int    not null check (month between 1 and 12),
  member_idx  int    check (member_idx between 0 and 7),     -- null = 모임 공통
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
--  5. 관리자 계정 만들기 · 회원가입 막기  (SQL 아님 — 대시보드에서)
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
--  6. 확인 — 실행 후 아래 결과가 나오면 정상입니다
-- ============================================================================
select
  (select count(*) from public.moim_settings) as settings_rows,
  (select count(*) from public.moim_members)  as members_rows,
  (select count(*) from public.moim_payments) as payment_rows,
  (select count(*) from public.moim_expenses) as expense_rows,
  (select count(*) from public.moim_transactions) as transaction_rows,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename like 'moim\_%') as policy_count;
