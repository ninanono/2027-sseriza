-- ============================================================================
--  모임회비 장부 · v7 — 회원별 '면제(미납 아님)' · 인원별 월 회비
--
--  하는 일
--   1) moim_payments.exempt  (boolean, 기본 false)
--        · true 로 두면 그 회원·그 달은 회비도 벌금도 청구하지 않는다
--          (이미 낸 돈이 있으면 입금 기록은 그대로 남는다)
--   2) moim_members.custom_fee (int, 기본 null)
--        · null 이면 moim_settings.fee(공통 회비 20,000원)를 쓴다
--        · 값이 있으면 그 회원의 월 회비로 쓴다 (0원도 가능 · check >= 0)
--   3) get_unpaid_sms_targets 갱신
--        · 면제한 달은 v_total := 0, v_units := 0, v_short := 0 으로 건너뛰어
--          미납 계산과 문자 발송 대상에서 빠진다
--        · 회원마다 v_mem_fee := coalesce(m.custom_fee, fee) 로 회비를 계산해
--          미납액·문구에 그 금액을 쓴다
--
--  실행 방법
--   Supabase 대시보드 → SQL Editor → 새 쿼리 → 이 파일 전체 붙여넣기 → Run
--   여러 번 실행해도 안전합니다 (add column if not exists · create or replace).
--
--  ※ supabase-migrate-v6-auto-sms.sql 까지 실행되어 있어야 합니다.
--  ※ 이 파일을 실행하지 않아도 장부는 동작하며, '면제'·'개별 회비' 칸만 안내 문구를 보입니다.
-- ============================================================================


-- ============================================================================
--  1. 칸 추가 — 면제(exempt) · 인원별 회비(custom_fee)
-- ============================================================================

alter table public.moim_payments
  add column if not exists exempt boolean not null default false;

alter table public.moim_members
  add column if not exists custom_fee int check (custom_fee >= 0);


-- ============================================================================
--  2. 함수 갱신 — get_unpaid_sms_targets (면제한 달·인원별 회비 반영)
-- ============================================================================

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
