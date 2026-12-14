-- ============================================================================
--  모임회비 장부 · v5 마이그레이션 (모임 이름 · 납부 기한/벌금 규칙 · 공지 · 전화번호)
--  ---------------------------------------------------------------------------
--  이미 supabase-setup.sql (과 v2 · v3 · v4) 을 실행해 장부를 쓰고 있는 사람이
--  한 번만 하면 됩니다.
--   1) Supabase 대시보드 → 왼쪽 SQL Editor → New query
--   2) 이 파일 내용을 통째로 붙여넣고 Run
--   3) "Success" 가 뜨면 끝
--   4) 앱 새로고침 → 관리자 로그인 → [요약 → 기본 설정 · 명단] 에서
--      모임 이름 · 납부 기한 · 유예 · 구간별 벌금을 고치고,
--      각 회원의 전화번호를 넣고, [공지] 에 글을 남기고, [📱 문자 발송]을 씁니다.
--
--  하는 일
--   1) moim_settings 에 칸 추가
--        · title      모임 이름 (기본 '쎄리자 회비 장부')
--        · due_day    납부 기한 일 (기본 5)
--        · grace_day  유예 마감 일 (기본 5 = 기한일과 같음 → 유예 없음 · 기한일과 같거나 앞이면 유예 없음)
--        · tiers      연체 구간 [{fromDay, units}, ...] (기본 6/15/22/29일 1~4단위)
--   2) 표 두 개 추가
--        · moim_notices          공지 (누구나 읽기 · 관리자만 쓰기)
--        · moim_member_contacts  회원 전화번호 (아무도 직접 못 읽는다 · 관리자만 함수로)
--   3) 함수 추가
--        · get_member_contacts()          관리자: 전화번호 목록
--        · set_member_phone(idx, phone)   관리자: 전화번호 저장·삭제
--        · get_unpaid_sms_targets(token…)  단축어: 이 달 미납자 + 전화번호 + 문구
--        · get_pending_notice_sms(token)   단축어: 아직 안 보낸 최신 공지 + 받는 사람
--        · mark_notice_sms_sent(token,id)  단축어: 공지 발송 완료 표시
--        · remove_moim_member(idx)         (v4 함수 갱신 — 전화번호도 함께 정리)
--   4) 보안
--        · moim_notices       : 읽기 anon,authenticated / 쓰기 authenticated
--        · moim_member_contacts : RLS 켜고 정책 없음 + 표 권한 회수 →
--                                 관리자 로그인 후 SECURITY DEFINER 함수로만 접근
--        · 토큰 함수는 p_token 이 맞아야만 답한다 (익명 호출 가능 · 토큰 없으면 무응답)
--
--  ※ supabase-migrate-v2.sql (개인별 입출금 원장) 이 먼저 실행되어 있어야 합니다.
--  ※ 여러 번 실행해도 안전합니다 (if not exists · create or replace · on conflict).
--  ※ 이 파일을 실행하지 않아도 앱은 지금처럼 동작합니다.
--     (모임 이름은 기본값, 벌금은 기본 규칙, 공지·전화번호는 "v5 설정 후" 안내)
-- ============================================================================


-- ============================================================================
--  1. moim_settings 칸 추가 — 모임 이름 · 납부 기한 · 유예 · 구간별 벌금
-- ============================================================================

alter table public.moim_settings
  add column if not exists title text not null default '쎄리자 회비 장부';

alter table public.moim_settings
  add column if not exists due_day int not null default 5 check (due_day between 1 and 31);

alter table public.moim_settings
  add column if not exists grace_day int not null default 5 check (grace_day between 0 and 31);

alter table public.moim_settings
  add column if not exists tiers jsonb not null default
    '[{"fromDay":6,"units":1},{"fromDay":15,"units":2},{"fromDay":22,"units":3},{"fromDay":29,"units":4}]'::jsonb;


-- ============================================================================
--  2. 표 — 공지 (moim_notices)
--     * target_member_idxs : null 이거나 빈 배열이면 전체, 값이 있으면 그 회원에게만
-- ============================================================================

create table if not exists public.moim_notices (
  id                 uuid primary key default gen_random_uuid(),
  title              text not null default '',
  body               text not null check (char_length(body) between 1 and 2000),
  target_member_idxs int[],
  created_at         timestamptz not null default now(),
  sms_sent_at        timestamptz
);

create index if not exists moim_notices_created_idx on public.moim_notices (created_at desc);

alter table public.moim_notices enable row level security;
alter table public.moim_notices replica identity full;

drop policy if exists moim_notices_read   on public.moim_notices;
drop policy if exists moim_notices_insert on public.moim_notices;
drop policy if exists moim_notices_update on public.moim_notices;
drop policy if exists moim_notices_delete on public.moim_notices;

-- 공지는 보기 전용 회원도 읽는다
create policy moim_notices_read on public.moim_notices
  for select to anon, authenticated using (true);

create policy moim_notices_insert on public.moim_notices
  for insert to authenticated with check (auth.role() = 'authenticated');

create policy moim_notices_update on public.moim_notices
  for update to authenticated using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

create policy moim_notices_delete on public.moim_notices
  for delete to authenticated using (auth.role() = 'authenticated');

grant select on public.moim_notices to anon, authenticated;
grant insert, update, delete on public.moim_notices to authenticated;


-- ============================================================================
--  3. 표 — 회원 전화번호 (moim_member_contacts)
--     * 공개 URL 을 여는 누구에게도 번호가 보이면 안 된다.
--     * RLS 를 켜고 정책을 하나도 만들지 않는다 → anon·authenticated 는 0행.
--     * 표 권한도 회수한다. 관리자 로그인 후 아래 함수로만 읽고 쓴다.
--     * 실시간(realtime) 발행에도 넣지 않는다.
-- ============================================================================

create table if not exists public.moim_member_contacts (
  member_idx int primary key check (member_idx >= 0),
  phone      text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.moim_member_contacts enable row level security;
revoke all on public.moim_member_contacts from anon, authenticated;

drop policy if exists moim_member_contacts_read   on public.moim_member_contacts;
drop policy if exists moim_member_contacts_insert on public.moim_member_contacts;
drop policy if exists moim_member_contacts_update on public.moim_member_contacts;
drop policy if exists moim_member_contacts_delete on public.moim_member_contacts;


-- ============================================================================
--  4. 함수 — 관리자만 전화번호 보기 / 저장
-- ============================================================================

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


-- ============================================================================
--  5. 함수 — 회원 삭제 (v4 함수 갱신: 전화번호도 함께 지우고 번호를 당긴다)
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


-- ============================================================================
--  6. 함수 — 아이폰 단축어: 이 달 미납자 + 전화번호 + 문구
--
--     요청 (POST · apikey 헤더 · JSON 본문)
--       {"p_token":"<token>"}                       지금 달(한국시간)
--       {"p_token":"<token>","p_year":2026,"p_month":12}
--     응답
--       {"ok":true,"year":2026,"month":12,"count":3,
--        "targets":[{"member_idx":0,"name":"김민수","phone":"01012345678",
--                    "due":20000,"paid":0,"shortage":20000,
--                    "message":"[쎄리자 회비 장부] 2026년 12월 회비\n김민수님 20,000원이…"}]}
--     · 장부 화면과 같은 규칙(기한·유예·구간별 벌금)으로 미납액을 계산한다.
--     · 전화번호가 없거나, 이미 다 낸 회원은 목록에서 빠진다.
-- ============================================================================

create or replace function public.get_unpaid_sms_targets(
  p_token text,
  p_year  int default null,
  p_month int default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg     public.moim_sms_config%rowtype;
  v_title   text;
  v_start   int;
  v_fee     bigint;
  v_unit    bigint;
  v_due     int;
  v_grace   int;
  v_tiers   jsonb;
  v_today   date;
  v_year    int;
  v_month   int;
  v_elapsed int;
  v_m       record;
  v_day     int;
  v_units   int;
  v_total   bigint;
  v_paid    bigint;
  v_cnt     int;
  v_short   bigint;
  v_phone   text;
  v_msg     text;
  v_out     jsonb := '[]'::jsonb;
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

  select s.title, s.start_month, s.fee, s.unit, s.due_day, s.grace_day, s.tiers
    into v_title, v_start, v_fee, v_unit, v_due, v_grace, v_tiers
    from public.moim_settings s
   where s.id = 1;

  v_title := coalesce(nullif(btrim(coalesce(v_title, '')), ''), '모임 회비');
  v_start := coalesce(v_start, 1);
  v_fee   := coalesce(v_fee, 20000);
  v_unit  := coalesce(v_unit, 10000);
  v_due   := coalesce(v_due, 5);
  v_grace := coalesce(v_grace, 5);
  v_tiers := coalesce(v_tiers, '[]'::jsonb);

  -- 집계 시작 월보다 앞선 달은 미납이 아니다
  if v_month < v_start then
    return jsonb_build_object('ok', true, 'year', v_year, 'month', v_month,
      'count', 0, 'targets', '[]'::jsonb, 'note', 'before_start');
  end if;

  v_elapsed := v_today - make_date(v_year, v_month, 1);
  if v_elapsed < 0 then
    return jsonb_build_object('ok', true, 'year', v_year, 'month', v_month,
      'count', 0, 'targets', '[]'::jsonb, 'note', 'not_started');
  end if;

  for v_m in
    select m.idx as idx, m.name as name
      from public.moim_members m
     order by m.idx
  loop
    -- 6-1. 입금일 (원장에 입금이 있으면 가장 늦은 날, 없으면 월별 회비의 입금일)
    v_day := null;
    select max(extract(day from t.tx_date)::int)
      into v_day
      from public.moim_transactions t
     where t.year = v_year
       and t.month = v_month
       and t.member_idx = v_m.idx
       and t.kind = 'in';

    if v_day is null then
      select p.pay_day
        into v_day
        from public.moim_payments p
       where p.year = v_year
         and p.month = v_month
         and p.member_idx = v_m.idx;
    end if;

    -- 6-2. 벌금 단위 (기한·유예 안이면 0, 지났으면 그 날에 맞는 구간의 단위)
    v_units := 0;
    if v_day is null then
      if (v_elapsed + 1) > v_grace then
        select (e.value->>'units')::int
          into v_units
          from jsonb_array_elements(v_tiers) as e(value)
         where (e.value->>'fromDay')::int <= (v_elapsed + 1)
         order by (e.value->>'fromDay')::int desc
         limit 1;
      end if;
    elsif v_day > v_grace then
      select (e.value->>'units')::int
        into v_units
        from jsonb_array_elements(v_tiers) as e(value)
       where (e.value->>'fromDay')::int <= v_day
       order by (e.value->>'fromDay')::int desc
       limit 1;
    end if;
    v_units := coalesce(v_units, 0);

    v_total := v_fee + (v_units::bigint * v_unit);

    -- 6-3. 낸 돈 (원장 입금 합계 → 없으면 월별 회비의 실제 입금액 → 입금일만 있으면 자동 계산액)
    v_cnt  := 0;
    v_paid := 0;
    select count(*), coalesce(sum(t.amount), 0)
      into v_cnt, v_paid
      from public.moim_transactions t
     where t.year = v_year
       and t.month = v_month
       and t.member_idx = v_m.idx
       and t.kind = 'in';

    if v_cnt = 0 then
      v_paid := null;
      select p.actual_amount
        into v_paid
        from public.moim_payments p
       where p.year = v_year
         and p.month = v_month
         and p.member_idx = v_m.idx;
      if v_paid is null and v_day is not null then
        v_paid := v_total;
      end if;
      v_paid := coalesce(v_paid, 0);
    end if;

    v_short := v_total - v_paid;
    if v_short <= 0 then
      continue;
    end if;

    -- 6-4. 전화번호가 있는 사람만
    v_phone := null;
    select c.phone
      into v_phone
      from public.moim_member_contacts c
     where c.member_idx = v_m.idx
       and btrim(c.phone) <> '';

    if v_phone is null then
      continue;
    end if;

    v_msg := '[' || v_title || '] ' || v_year || '년 ' || v_month || '월 회비'
      || chr(10) || v_m.name || '님 ' || to_char(v_short, 'FM999,999,999') || '원이 아직 부족해요.'
      || chr(10) || '납부하시면 입금일을 알려 주세요. 감사합니다!';

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'member_idx', v_m.idx,
      'name',       v_m.name,
      'phone',      v_phone,
      'due',        v_total,
      'paid',       v_paid,
      'shortage',   v_short,
      'message',    v_msg
    ));
  end loop;

  return jsonb_build_object(
    'ok', true,
    'year', v_year,
    'month', v_month,
    'count', jsonb_array_length(v_out),
    'targets', v_out
  );
end;
$$;

revoke all on function public.get_unpaid_sms_targets(text, int, int) from public;
grant execute on function public.get_unpaid_sms_targets(text, int, int) to anon, authenticated;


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
--  9. 실시간 — 새 공지가 접속한 모든 화면에 바로 뜬다
--     (전화번호 표는 개인정보라 실시간에 넣지 않는다)
-- ============================================================================

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  begin execute 'alter publication supabase_realtime add table public.moim_notices'; exception when duplicate_object then null; end;
end $$;


-- ============================================================================
-- 10. 확인 — 실행 직후 아래 값이 보이면 정상입니다
-- ============================================================================

select
  (select count(*) from public.moim_notices) as notice_rows,
  (select count(*) from public.moim_member_contacts) as contact_rows,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'moim_notices') as notice_policies,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'moim_member_contacts') as contact_policies,
  (select count(*) from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('get_member_contacts', 'set_member_phone', 'get_unpaid_sms_targets',
                        'get_pending_notice_sms', 'mark_notice_sms_sent')
  ) as v5_functions,
  s.title, s.due_day, s.grace_day, s.tiers
from public.moim_settings s
where s.id = 1;

-- 문자 자동화 토큰 (아이폰 단축어에 넣는 값 — 다른 사람과 공유하지 마세요)
select c.webhook_token, c.account_tail, c.card_tail
  from public.moim_sms_config c
 where c.id = 1;
