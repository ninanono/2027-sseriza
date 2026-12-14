-- ============================================================================
--  모임회비 장부 · v3 마이그레이션 (카카오뱅크 문자 자동 입력)
--  ---------------------------------------------------------------------------
--  이미 supabase-setup.sql (과 v2) 을 실행해 장부를 쓰고 있는 사람이 한 번만 하면 됩니다.
--   1) Supabase 대시보드 → 왼쪽 SQL Editor → New query
--   2) 이 파일 내용을 통째로 붙여넣고 Run
--   3) "Success" 가 뜨고 맨 아래에 webhook_token 이 보이면 끝
--   4) 앱 → 관리자 로그인 → 카뱅 내역 불러오기 → 📱 아이폰 문자 자동 입력 설정
--      에서 Endpoint · apikey · token 세 가지를 복사해 아이폰 단축어에 넣습니다.
--
--  하는 일
--   · 표 하나 추가 : moim_sms_config (문자 자동 입력용 토큰 · 계좌/카드 뒷자리)
--   · 함수 세 개   : get_sms_webhook_info / update_sms_config / ingest_kakao_sms
--   · 보안         : 토큰 표는 아무도 직접 읽을 수 없다(정책 없음 + 권한 회수).
--                    토큰은 관리자 로그인(get_sms_webhook_info)에서만 보인다.
--                    문자를 받는 ingest_kakao_sms 만 비로그인(anon)도 부를 수 있고,
--                    토큰이 맞지 않으면 아무것도 하지 않는다.
--
--  ※ supabase-migrate-v2.sql (개인별 입출금 원장) 이 먼저 실행되어 있어야 합니다.
--  ※ 여러 번 실행해도 안전합니다 (if not exists · on conflict do nothing · create or replace).
--  ※ 이 파일을 실행하지 않아도 앱은 지금처럼 동작합니다.
--     (관리자에게만 "문자 자동 입력은 아직 준비되지 않았어요" 안내가 보입니다)
-- ============================================================================


-- ============================================================================
--  1. 표 — 문자 자동 입력 설정 (한 줄만 존재)
-- ============================================================================

create table if not exists public.moim_sms_config (
  id            int primary key default 1,
  webhook_token text not null,                       -- 단축어가 함께 보내는 비밀 토큰
  account_tail  text not null default '0273',        -- 입출금 계좌 뒷자리
  card_tail     text not null default '2687',        -- 체크카드 뒷자리
  updated_at    timestamptz not null default now(),
  check (id = 1)
);

-- 토큰은 32바이트 난수(hex 64자). pgcrypto 확장 없이 만들 수 있는 방식만 쓴다.
insert into public.moim_sms_config (id, webhook_token, account_tail, card_tail)
values (
  1,
  replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  '0273',
  '2687'
)
on conflict (id) do nothing;


-- ============================================================================
--  2. 보안 — 토큰 표는 직접 읽지 못하게 막는다
--     * RLS 만 켜고 정책을 하나도 만들지 않는다 → anon·authenticated 는 0행.
--     * 표 권한도 회수한다(혹시 모를 기본 권한까지).
--     * 앱은 아래 SECURITY DEFINER 함수를 통해서만 토큰을 본다.
-- ============================================================================

alter table public.moim_sms_config enable row level security;
revoke all on public.moim_sms_config from anon, authenticated;

drop policy if exists moim_sms_config_read   on public.moim_sms_config;
drop policy if exists moim_sms_config_insert on public.moim_sms_config;
drop policy if exists moim_sms_config_update on public.moim_sms_config;
drop policy if exists moim_sms_config_delete on public.moim_sms_config;

-- 실시간(realtime) 발행에는 넣지 않는다 (토큰이 접속자 화면으로 흘러가지 않도록).


-- ============================================================================
--  3. 함수 — 관리자만 토큰·뒷자리 보기/바꾸기
-- ============================================================================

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

  -- 숫자만 남긴다. 빈 값이면 바꾸지 않는다.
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


-- ============================================================================
--  4. 함수 — 문자 한 통 받아 장부에 넣기 (비로그인 호출 가능 · 토큰 필요)
--
--     들어오는 모양 예)
--       [Web발신][카카오뱅크]김*제(0273)09/28 11:13입금 20,000원 홍길동 잔액 100,000원
--       [Web발신][카카오뱅크]홍*동(2687)12/14 12:30 승인 15,000원 스타벅스 잔액 500,000원
--
--     하는 일
--       토큰 확인 → 뒷자리(0273·2687) 확인 → 잔액 제거 → 금액·날짜·종류·적요 뽑기
--       → 같은 문자를 이미 넣었으면 duplicate → 입금이면 회원 이름 매칭 후
--         moim_transactions + moim_payments(합계·입금일) 갱신, 출금이면 지출에도 추가
-- ============================================================================

create or replace function public.ingest_kakao_sms(
  p_token   text,
  p_message text,
  p_sender  text default null       -- 보낸 사람(지금은 쓰지 않고 기록만 남길 자리)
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
  -- 4-1. 설정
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

  -- 4-2. 우리 계좌(0273) 또는 우리 카드(2687) 문자가 맞나
  if position(v_cfg.account_tail in v_msg) = 0
     and position(v_cfg.card_tail in v_msg) = 0 then
    return jsonb_build_object('ok', true, 'status', 'ignored', 'reason', 'tail_mismatch');
  end if;
  v_is_card := position(v_cfg.card_tail in v_msg) > 0;

  -- 4-3. '잔액 …원' 은 거래 금액이 아니다 → 먼저 지운다
  v_body := regexp_replace(v_msg, '잔액[[:space:]]*[0-9,]+[[:space:]]*원', ' ', 'g');

  -- 4-4. 금액 (첫 번째 '숫자 원')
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

  -- 4-5. 날짜 (YYYY/MM/DD · YYYY-MM-DD · YYYY.MM.DD · MM/DD · MM.DD)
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
      -- 연도가 없는 문자는 올해로 본다 (12월에 온 01/02 는 내년, 1월에 온 12/31 은 작년)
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

  -- 4-6. 종류
  if v_msg like '%입금취소%' then
    v_kind := 'out';            -- 들어왔던 돈이 다시 빠져나간 것
    v_category := '기타';
  elsif v_msg like '%취소%' then
    v_kind := 'in';             -- 카드 승인취소 등 → 돈이 돌아옴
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

  -- 4-7. 적요 — 계좌주 이름·태그·날짜·시각·잔액·금액·거래 낱말을 빼고 남는 이름/가맹점
  v_desc := v_msg;
  v_desc := regexp_replace(v_desc, '[^[:space:]()]*\([0-9]{3,8}\)', ' ', 'g');  -- '김*제(0273)' 통째로
  v_desc := regexp_replace(v_desc, '\[[^]]*\]', ' ', 'g');                  -- [Web발신] [카카오뱅크]
  v_desc := regexp_replace(v_desc, '\([0-9]{3,8}\)', ' ', 'g');             -- 남은 (0273)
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

  -- 4-8. 회원 이름 매칭 (공백 무시 · 부분 포함 · 긴 이름 우선)
  v_member := null;
  if v_kind = 'in' and v_category = '회비' then
    select m.idx into v_member
      from public.moim_members m
     where btrim(m.name) <> ''
       and position(lower(replace(m.name, ' ', '')) in lower(replace(v_msg, ' ', ''))) > 0
     order by char_length(replace(m.name, ' ', '')) desc
     limit 1;
  end if;

  -- 4-9. 같은 문자를 두 번 넣지 않는다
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

  -- 4-10. 원장에 넣기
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

  -- 4-11. 입금이면 그 달 회비 표도 맞춘다 (입금 합계 · 마지막 입금일)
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

  -- 4-12. 출금이면 지출 내역에도 넣는다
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
--  5. 실시간 — 바뀐 원장·납부·지출이 접속한 모든 화면에 바로 반영
--     (v2 에서 이미 등록했으면 그대로 둡니다)
-- ============================================================================

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  begin execute 'alter publication supabase_realtime add table public.moim_transactions'; exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table public.moim_payments';     exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table public.moim_expenses';     exception when duplicate_object then null; end;
end $$;


-- ============================================================================
--  6. 확인 — 실행 직후 아래 값이 보이면 정상입니다
--     · webhook_token : 아이폰 단축어에 넣을 비밀 토큰 (이 화면 밖으로 공유하지 마세요)
--     · account_tail / card_tail : 문자 필터에 쓰는 뒷자리
-- ============================================================================

select
  c.webhook_token,
  c.account_tail,
  c.card_tail,
  c.updated_at,
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('get_sms_webhook_info', 'update_sms_config', 'ingest_kakao_sms')
  ) as sms_functions,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'moim_sms_config') as sms_policies
from public.moim_sms_config c
where c.id = 1;
