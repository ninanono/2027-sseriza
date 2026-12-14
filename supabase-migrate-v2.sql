-- ============================================================================
--  모임회비 장부 · v2 마이그레이션 (개인별 입출금 원장)
--  ---------------------------------------------------------------------------
--  이미 supabase-setup.sql 을 실행해 장부를 쓰고 있는 사람이 한 번만 하면 됩니다.
--   1) Supabase 대시보드 → 왼쪽 SQL Editor → New query
--   2) 이 파일 내용을 통째로 붙여넣고 Run
--   3) "Success" 가 뜨면 끝. 앱을 새로고침하면 개인별 내역 탭이 켜집니다.
--
--  하는 일
--   · 표 하나 추가 : moim_transactions (회원·월별 입출금 원장, 한 달에 여러 건)
--   · 칸 하나 추가 : moim_expenses.member_idx (지출의 관련 회원 — 비어 있으면 모임 공통)
--   · 보안(RLS)    : 읽기는 모두, 쓰기는 로그인한 관리자만
--   · 실시간       : 바뀐 내용이 접속한 모든 화면에 바로 반영
--   · 기존 기록 옮기기 : 월별 회비 표(moim_payments)의 입금을 원장으로 복사(선택)
--
--  ※ 여러 번 실행해도 안전합니다 (if not exists · on conflict do nothing).
--  ※ 이 파일을 실행하지 않아도 앱은 지금처럼 동작합니다.
--     (관리자에게만 "개인별 입출금 표가 아직 없어요" 안내가 보입니다)
-- ============================================================================


-- ============================================================================
--  1. 표 · 칸 추가
-- ============================================================================

create table if not exists public.moim_transactions (
  id          text primary key,                       -- 앱이 만든 고유 id
  year        int    not null check (year between 1900 and 2200),
  month       int    not null check (month between 1 and 12),
  member_idx  int    check (member_idx between 0 and 7),   -- null = 모임 공통
  tx_date     date   not null,
  kind        text   not null check (kind in ('in', 'out')),  -- in 입금 / out 출금
  category    text   not null default '회비',         -- 회비 · 벌금 · 환급 · 지출 · 기타
  description text   not null default '',
  amount      bigint not null check (amount >= 0),
  source      text   not null default 'manual',       -- manual · kakao · legacy
  memo        text   default '',
  created_at  timestamptz not null default now()
);

create index if not exists moim_transactions_key_idx
  on public.moim_transactions (year, month, member_idx);
create index if not exists moim_transactions_date_idx
  on public.moim_transactions (tx_date);

-- 지출의 관련 회원 (null = 모임 공통)
alter table public.moim_expenses
  add column if not exists member_idx int check (member_idx between 0 and 7);


-- ============================================================================
--  2. 보안 (RLS) — 읽기는 모두, 쓰기는 로그인한 관리자만
-- ============================================================================

alter table public.moim_transactions enable row level security;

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

grant usage on schema public to anon, authenticated;
grant select on public.moim_transactions to anon, authenticated;
grant insert, update, delete on public.moim_transactions to authenticated;


-- ============================================================================
--  3. 실시간(Realtime)
-- ============================================================================

alter table public.moim_transactions replica identity full;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  begin execute 'alter publication supabase_realtime add table public.moim_transactions'; exception when duplicate_object then null; end;
end $$;


-- ============================================================================
--  4. 기존 월별 회비 기록을 원장으로 옮기기 (한 번만 복사 · 여러 번 실행해도 안전)
--     · 입금일이 있는 줄만 옮깁니다. (미납은 옮길 입금이 없습니다)
--     · 실제 입금액이 비어 있으면 그 입금일 기준 회비+벌금을 넣습니다.
--     · 옮긴 뒤에도 앱은 월별 회비 표와 같은 금액을 보여 줍니다.
--     · 원하지 않으면 이 블록만 지우고 실행하세요.
-- ============================================================================

insert into public.moim_transactions
  (id, year, month, member_idx, tx_date, kind, category, description, amount, source, memo)
select
  'legacy-' || p.year || '-' || p.month || '-' || p.member_idx,
  p.year,
  p.month,
  p.member_idx,
  make_date(
    p.year, p.month,
    least(p.pay_day,
      extract(day from (make_date(p.year, p.month, 1) + interval '1 month - 1 day'))::int)
  ),
  'in',
  '회비',
  '월별 회비에서 옮긴 입금',
  coalesce(
    p.actual_amount,
    s.fee + (case
      when p.pay_day <= 7  then 0
      when p.pay_day <= 14 then 1
      when p.pay_day <= 21 then 2
      when p.pay_day <= 28 then 3
      else 4 end) * s.unit
  ),
  'legacy',
  ''
from public.moim_payments p
cross join public.moim_settings s
where s.id = 1
  and p.pay_day is not null
on conflict (id) do nothing;


-- ============================================================================
--  5. 확인 — 실행 후 아래 결과가 나오면 정상입니다
-- ============================================================================

select
  (select count(*) from public.moim_transactions) as transaction_rows,
  (select count(*) from public.moim_transactions where source = 'legacy') as legacy_rows,
  (select count(*) from information_schema.columns
     where table_schema = 'public' and table_name = 'moim_expenses'
       and column_name = 'member_idx') as expense_member_column,
  (select count(*) from pg_policies
     where schemaname = 'public' and tablename = 'moim_transactions') as transaction_policies;
