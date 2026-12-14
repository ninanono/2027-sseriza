-- ============================================================================
--  모임회비 장부 · v6 마이그레이션 (날짜별 자동 문자 · 누적 미납·벌금 자동 계산)
--  ---------------------------------------------------------------------------
--  이미 supabase-setup.sql (과 v2 · v3 · v4 · v5) 을 실행해 장부를 쓰고 있는 사람이
--  한 번만 하면 됩니다.
--   1) Supabase 대시보드 → 왼쪽 SQL Editor → New query
--   2) 이 파일 내용을 통째로 붙여넣고 Run
--   3) "Success" 가 뜨면 끝
--   4) 앱 새로고침 → [요약 → 기본 설정 · 명단] 에서 2027년 · 1월부터 시작하는지 확인
--      → [📱 문자 발송] 의 단축어 안내대로 매월 1·5·8·15·22·29일 자동화를 걸면 끝
--
--  하는 일
--   1) moim_settings 에 extra_years 칸 추가 (기록이 없어도 연도 탭에 남길 해)
--        · 이 장부는 2027년 1월부터 집계합니다 (year = 2027, start_month = 1).
--        · 2026년 탭은 그대로 남겨 둡니다 — 12월에 들어오는 회비를 기록하고
--          2027년 기초 이월로 이어 가기 위해서입니다.
--        · 2026년 자료(납부·입출금·지출)는 지우지 않습니다.
--   2) 함수 갱신 — get_unpaid_sms_targets
--        · p_day 를 더해 (p_token, p_year, p_month, p_day) 로 부를 수 있습니다.
--          (p_day 는 default null → 예전처럼 3개만 보내도 됩니다)
--        · 집계 시작 연·월(moim_settings.year · start_month = 2027년 1월)부터
--          이번 달까지의 미납 회비와 벌금을 회원마다 합산합니다.
--        · 그날(1일·5일·8일·15일·22일·29일)에 맞는 문자 문구를 만들어 줍니다.
--            1일  : "{월}월 회비 입금날" + 지난달까지 누적 미납
--            5일  : "{월}월 회비 입금 마지막 날" + 누적 미납
--            8일  : 회비 + 벌금 1단위(기본 1만 원)
--            15일 : 회비 + 벌금 2단위(기본 2만 원)
--            22일 : 회비 + 벌금 3단위(기본 3만 원)
--            29일 : 회비 + 벌금 4단위(기본 4만 원)
--        · 이미 다 낸 회원, 전화번호가 없는 회원은 목록에서 빠집니다.
--        · 집계 시작(2027년 1월)보다 앞선 연·월은 절대 미납으로 잡지 않습니다.
--   3) 보안 — 전화번호는 여전히 관리자 로그인(또는 아래 토큰)으로만 나옵니다.
--        · p_token 이 맞아야만 답하고, 토큰은 moim_sms_config 에 잠겨 있습니다.
--        · moim_member_contacts 는 아무도 직접 읽지 못합니다 (v5 그대로).
--
--  ※ supabase-migrate-v5-settings-sms.sql 이 먼저 실행되어 있어야 합니다.
--  ※ 여러 번 실행해도 안전합니다 (if not exists · create or replace).
--     단, 아래 2027년 1월 시작 설정은 실행할 때마다 다시 맞춥니다.
-- ============================================================================


-- ============================================================================
--  1. moim_settings — 집계 시작(2027년 1월)과 남겨 둘 연도(2026)
--     * 2026년 납부·입출금·지출 기록은 지우지 않는다.
--     * extra_years : 기록이 없어도 연도 탭에 남길 해 (문자열 배열)
-- ============================================================================

alter table public.moim_settings
  add column if not exists extra_years jsonb not null default '[]'::jsonb;

-- 2027년 1월부터 집계하고, 2026년 탭은 남긴다 (12월 입금을 기록해 2027년으로 이월)
update public.moim_settings s
   set year        = 2027,
       start_month = 1,
       extra_years = (
         select coalesce(jsonb_agg(distinct v order by v), '[]'::jsonb)
           from (
             select jsonb_array_elements_text(coalesce(s.extra_years, '[]'::jsonb)) as v
             union all
             select '2026'
           ) q
       ),
       updated_at  = now()
 where s.id = 1;


-- ============================================================================
--  2. 함수 — 아이폰 단축어: 날짜별 미납 문자 (누적 미납 · 벌금 자동 계산)
--
--     요청 (POST · apikey 헤더 · JSON 본문)
--       {"p_token":"<token>"}                                  오늘(한국시간) 기준
--       {"p_token":"<token>","p_year":2027,"p_month":2,"p_day":8}  특정 날짜로 시험
--     응답
--       {"ok":true,"year":2027,"month":2,"day":8,"count":3,
--        "targets":[{"member_idx":0,"name":"김동환","phone":"01012345678",
--                    "due":90000,"paid":0,"shortage":90000,
--                    "day_type":"penalty",
--                    "current_shortage":40000,"current_penalty":20000,"prev_shortage":50000,
--                    "unpaid_months":[{"year":2027,"month":1,"fee":20000,"penalty":30000, ...
--                    "message":"[쎄리자 회비 장부] 2027년 2월 회비 및 벌금 안내\n김동환님, ..."}]}
--
--     · 집계 시작(설정의 year · start_month)보다 앞선 연·월은 미납이 아니다.
--       → 2026년 12월에 불러도 2027년 1월 전이면 {"note":"not_started","count":0}.
--     · 지난 달은 그 달 말일 기준, 이번 달은 p_day(없으면 오늘) 기준으로 벌금을 매긴다.
--     · 전화번호가 없거나, 누적으로 다 낸 회원은 목록에서 빠진다.
-- ============================================================================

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
  v_grace := coalesce(v_grace, 7);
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
    select m.idx as idx, m.name as name
      from public.moim_members m
     order by m.idx
  loop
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

      v_total := v_fee + (v_units::bigint * v_unit);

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
          'fee',     v_fee,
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
--  3. 확인 — 실행 직후 아래처럼 나오면 정상입니다
--     (webhook_token 값은 일부러 보여 주지 않습니다 · 토큰은 앱 [📱 문자 발송]에서)
-- ============================================================================

-- 새 함수·칸을 API(PostgREST)가 바로 알아보게 한다
notify pgrst, 'reload schema';

select
  s.year            as start_year,
  s.start_month     as start_month,
  s.due_day,
  s.grace_day,
  s.tiers,
  s.extra_years,
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'get_unpaid_sms_targets'
      and p.pronargs = 4) as v6_functions,
  (select c.webhook_token is not null and btrim(c.webhook_token) <> ''
     from public.moim_sms_config c
    where c.id = 1) as token_set,
  (select count(*) from public.moim_payments)      as payment_rows,
  (select count(*) from public.moim_transactions)  as transaction_rows,
  (select count(*) from public.moim_expenses)      as expense_rows
from public.moim_settings s
where s.id = 1;
