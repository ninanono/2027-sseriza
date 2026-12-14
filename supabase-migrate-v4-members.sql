-- ============================================================================
--  모임회비 장부 · v4 마이그레이션 — 인원 늘리기 / 줄이기 (8명 고정 해제)
--  ---------------------------------------------------------------------------
--  사용법
--   1) Supabase 대시보드 → SQL Editor → New query
--   2) 이 파일 내용을 통째로 붙여넣고 Run
--   3) "Success" 가 뜨면 앱에서 [기본 설정 · 명단] → [+ 인원 추가] / [×] 를 쓸 수 있습니다.
--
--  하는 일
--   · moim_members.idx, moim_payments.member_idx, moim_expenses.member_idx,
--     moim_transactions.member_idx 의 "0 ~ 7" 제한을 "0 이상"으로 푼다.
--   · remove_moim_member(p_idx) 함수를 만든다 — 회원 한 명과 그 회원의 기록을 지우고
--     뒤 번호를 한 칸씩 당겨 번호가 비지 않게 정리한다 (관리자 로그인 전용).
--
--  ※ 여러 번 실행해도 안전합니다. (v2 · v3 를 먼저 실행한 상태를 전제로 합니다)
--  ※ 이 파일 하나만 실행하면 인원 제한과 삭제 함수가 함께 바뀝니다.
-- ============================================================================


-- ============================================================================
--  1. "0 ~ 7" 체크 제약 풀기
--     (제약 이름은 만든 방식에 따라 다를 수 있어, 실제 정의를 보고 지운다)
-- ============================================================================

do $$
declare
  r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname in ('moim_members', 'moim_payments', 'moim_expenses', 'moim_transactions')
       and c.contype = 'c'
       and pg_get_constraintdef(c.oid) ilike '%between 0 and 7%'
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;

-- 지우고 남은 자리에 "0 이상" 제약을 다시 건다 (없으면 건너뛴다)
do $$
begin
  if to_regclass('public.moim_members') is not null then
    alter table public.moim_members drop constraint if exists moim_members_idx_nonneg;
    alter table public.moim_members add constraint moim_members_idx_nonneg check (idx >= 0);
  end if;

  if to_regclass('public.moim_payments') is not null then
    alter table public.moim_payments drop constraint if exists moim_payments_member_idx_nonneg;
    alter table public.moim_payments add constraint moim_payments_member_idx_nonneg check (member_idx >= 0);
  end if;

  if to_regclass('public.moim_expenses') is not null then
    alter table public.moim_expenses drop constraint if exists moim_expenses_member_idx_nonneg;
    alter table public.moim_expenses add constraint moim_expenses_member_idx_nonneg check (member_idx >= 0);
  end if;

  if to_regclass('public.moim_transactions') is not null then
    alter table public.moim_transactions drop constraint if exists moim_transactions_member_idx_nonneg;
    alter table public.moim_transactions add constraint moim_transactions_member_idx_nonneg check (member_idx >= 0);
  end if;
end $$;


-- ============================================================================
--  2. 회원 삭제 함수 — 기록 지우기 + 뒤 번호 당기기 (한 트랜잭션)
--     * 번호를 당길 때 잠깐 겹치지 않도록 +1000 했다가 -1001 로 내린다.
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
--  3. 확인 — 인원 제한이 풀렸는지, 함수가 생겼는지
-- ============================================================================

select
  (select count(*) from public.moim_members) as members,
  (select count(*) from pg_constraint c
     join pg_class t on t.oid = c.conrelid
     join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname in ('moim_members', 'moim_payments', 'moim_expenses', 'moim_transactions')
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%between 0 and 7%') as old_limits,
  (select count(*) from pg_proc p
     join pg_namespace n2 on n2.oid = p.pronamespace
    where n2.nspname = 'public' and p.proname = 'remove_moim_member') as remove_fn;
