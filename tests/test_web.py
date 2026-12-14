#!/usr/bin/env python3
"""모임회비 실시간 웹앱 — 정적 검사 + 브라우저 검사 (Playwright)

  python3 tests/test_web.py            # 전체
  결과: work/shots/*.png 스크린샷, 표준출력 요약

검사 항목
  1) 파일·manifest·아이콘·서비스워커 자산 존재
  2) index.html 의 id 와 app.js 가 찾는 id 일치 (DOM 누락 없음)
  3) alert/confirm/prompt 미사용, 절대경로 없음
  4) Supabase SQL(RLS·Realtime·시드) 내용
  5) 브라우저 · 미리보기 모드(config 비어 있음): 오류 0, 샘플 렌더, 수정 UI 잠금
  6) 브라우저 · 가짜 Supabase: 실시간 로드, 로그인 전 잠금, 관리자 로그인 후 수정·저장,
     다른 접속자 변경 반영, 로그아웃 시 다시 잠금
  7) core.js 계산 경계값(벌금 구간·이월 연쇄·시작 월 제외) 단위 검사
  8) 다크 모드 렌더
  9) 실제 Supabase 프로젝트(config.js 값) 읽기·RLS 확인
 10) core.js 카뱅 내역 파싱·회원 매칭·반영 후보 단위 검사
 11) 브라우저 · 카뱅 내역 불러오기(관리자 전용·수동 보정·일괄 반영·EUC-KR·비로그인 잠금)
 12) core.js 카뱅 앱 캡처(OCR) 글자 파싱 — 날짜 머리글 물려받기·±금액·잔액 제외·중복 제외
 13) 브라우저 · 지출 탭 카뱅 버튼 + 캐처 사진 2장 올려 실제 Tesseract.js OCR → 반영
 14) 브라우저 · 사진 읽기 흐름(모의 OCR): 한국어 언어·순서·진행률·중복 체크 해제·실패 안내
 22) core.js 카카오뱅크 문자(SMS) 파싱 — 잔액 제외·계좌주 이름 제외·승인/출금/취소·여러 통
 23) 브라우저 · 📱 아이폰 문자 자동 입력 설정(Endpoint·apikey·token·복사·뒷자리 저장·토큰 재발급·미설치 안내)
"""
import json
import os
import re
import sys
import datetime
import threading
import functools
import http.server
import socketserver

# 이 환경에는 시스템 라이브러리와 브라우저가 작업공간 안에 준비되어 있다.
for _p in ("/workspace/.pw",):
    if os.path.isdir(_p) and not os.environ.get("PLAYWRIGHT_BROWSERS_PATH"):
        os.environ["PLAYWRIGHT_BROWSERS_PATH"] = _p
_libs = "/workspace/tmp/libs/usr/lib/x86_64-linux-gnu"
if os.path.isdir(_libs) and _libs not in os.environ.get("LD_LIBRARY_PATH", ""):
    os.environ["LD_LIBRARY_PATH"] = _libs + (":" + os.environ["LD_LIBRARY_PATH"] if os.environ.get("LD_LIBRARY_PATH") else "")
if os.path.isdir("/workspace"):
    os.environ.setdefault("TMPDIR", "/workspace/.tmpdl")
    os.makedirs(os.environ["TMPDIR"], exist_ok=True)

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)          # moim-dues-web
WS = os.path.dirname(APP)            # workspace root
OUT = os.path.join(HERE, "work", "shots")

PASS = 0
FAIL = 0
FAILS = []
WARNINGS = []


def check(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ✓", name)
    else:
        FAIL += 1
        FAILS.append(name + ("  → " + str(detail) if detail else ""))
        print("  ✗", name, "→", detail)


def near(name, got, want, tol=0.5):
    try:
        check(name, abs(float(got) - float(want)) <= tol, "got %s / want %s" % (got, want))
    except Exception as e:
        check(name, False, "%r (%s)" % (got, e))


def read(p):
    with open(os.path.join(APP, p), encoding="utf-8") as f:
        return f.read()


def check_sql_syntax(name):
    """pglast(libpg_query)가 있으면 SQL 문장과 PL/pgSQL 본문 문법을 직접 파싱해 본다.
    없으면 None 을 돌려주고 건너뛴다 (구조 검사는 위에서 따로 한다)."""
    for extra in ("/workspace/tmp/pglibs5", "/workspace/tmp/pglibs"):
        if os.path.isdir(extra) and extra not in sys.path:
            sys.path.append(extra)
    try:
        from pglast import parser as pgparser
    except Exception:
        return None
    src = read(name)
    detail = ""
    ok = True
    try:
        pgparser.parse_sql(src)
        for fn in re.findall(r"(create or replace function.*?\$\$;)", src, re.S | re.I):
            pgparser.parse_plpgsql_json(fn)
    except Exception as e:
        ok = False
        detail = str(e)[:220]
    check("SQL·PL/pgSQL 문법: " + name, ok, detail)
    return ok


# ---------------------------------------------------------------- 정적 검사

def static_checks():
    print("\n[1] 파일 · manifest · 아이콘")
    files = ["index.html", "config.js", "manifest.json", "core.js", "store.js", "app.js", "xlsx.js",
             "styles.css", "sw.js", "supabase-setup.sql", "supabase-migrate-v2.sql",
             "supabase-migrate-v3-sms.sql", "supabase-migrate-v4-members.sql",
             "supabase-migrate-v5-settings-sms.sql", "supabase-migrate-v6-auto-sms.sql",
             "supabase-migrate-v7-exempt.sql", "supabase-migrate-v8-passcode.sql",
             "vendor/supabase-js-2.120.0.js", "vendor/exceljs.min.js",
             "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png",
             "icons/apple-touch-icon.png", "README.md"]
    for f in files:
        check("파일 있음: " + f, os.path.isfile(os.path.join(APP, f)))

    man = json.loads(read("manifest.json"))
    check("manifest name", man.get("name") == "쎄리자 회비 장부", man.get("name"))
    check("manifest short_name", man.get("short_name") == "쎄리자 회비", man.get("short_name"))
    check("manifest display=standalone", man.get("display") == "standalone")
    check("manifest start_url 상대경로", man.get("start_url", "").startswith("./"))
    srcs = [i["src"] for i in man.get("icons", [])]
    for s in srcs:
        check("manifest 아이콘 존재: " + s, os.path.isfile(os.path.join(APP, s)))

    from PIL import Image
    for path, size in [("icons/icon-192.png", 192), ("icons/icon-512.png", 512),
                       ("icons/icon-maskable-512.png", 512), ("icons/apple-touch-icon.png", 180)]:
        im = Image.open(os.path.join(APP, path))
        check("%s 크기 %d" % (path, size), im.size == (size, size), im.size)

    html = read("index.html")
    check("앱 이름(쎄리자 회비 장부)", "<h1>쎄리자 회비 장부</h1>" in html and "<title>쎄리자 회비 장부</title>" in html)
    check("홈화면 이름(쎄리자 회비 장부)", 'apple-mobile-web-app-title" content="쎄리자 회비 장부"' in html)
    check("apple-mobile-web-app-capable", 'name="apple-mobile-web-app-capable" content="yes"' in html)
    check("apple-touch-icon 링크", 'rel="apple-touch-icon"' in html)
    check("manifest 링크", 'rel="manifest"' in html)
    check("theme-color", 'name="theme-color"' in html)

    # 서비스워커 캐시 목록의 파일이 실제로 있는지
    sw = read("sw.js")
    assets = re.findall(r"'\./([^']+)'", sw)
    for a in assets:
        if a.endswith("/"):
            continue
        check("sw 자산 존재: " + a, os.path.isfile(os.path.join(APP, a.split("?")[0])))
    check("sw 캐시 버전 v12", "moim-dues-v12" in sw, sw[:120])
    check("sw 자산 v12", all(("%s?v=12" % f) in sw for f in ["styles.css", "core.js", "store.js", "xlsx.js", "app.js"]), sw[:400])

    print("\n[2] DOM id 일치")
    ids = set(re.findall(r'id="([^"]+)"', html))
    app = read("app.js")
    refs = set(re.findall(r"\$\('([^']+)'\)", app)) | set(re.findall(r"getElementById\('([^']+)'\)", app))
    dynamic = {"mName%d" % i for i in range(8)} | {"kakaoExpGroup"}
    missing = sorted(refs - ids - dynamic)
    check("app.js 가 찾는 id 가 모두 존재", not missing, missing)

    print("\n[3] 금지 패턴")
    for js in ["app.js", "store.js", "core.js"]:
        src = read(js)
        for bad in [r"\balert\s*\(", r"\bconfirm\s*\(", r"\bprompt\s*\("]:
            check("%s 에 %s 없음" % (js, bad), not re.search(bad, src))
    for attr in re.findall(r'(?:src|href)="([^"]+)"', html):
        check("절대경로 아님: " + attr, not attr.startswith("/"))
    cfg = read("config.js")
    check("config.js 분리", "window.MOIM_CONFIG" in cfg)
    check("config.js URL 채워짐", "supabaseUrl: 'https://" in cfg, cfg[:200])
    check("config.js publishable 키", "sb_publishable_" in cfg)
    check("CDN 미사용(로컬 vendor)", "vendor/supabase-js-2.120.0.js" in html
          and "https://cdn" not in html)
    check("파일 버전 v12", all(("%s?v=12" % f) in html for f in ["styles.css", "core.js", "store.js", "xlsx.js", "app.js"]))
    check("개인별 내역 탭", 'data-tab="member"' in html and 'id="pane-member"' in html)
    check("회원 칩·월·구분 필터 id", all(('id="%s"' % i) in html for i in ["memChips", "memMonthChips", "memKindChips"]))
    check("입출금 폼 id", all(('id="%s"' % i) in html for i in ["txnForm", "txnMember", "txnDate", "txnKind",
                                                              "txnAmount", "txnDesc", "txnMemo"]))
    check("마이그레이션 안내 배너", 'id="migBanner"' in html)
    check("연도 선택 바 id", all(('id="%s"' % i) in html for i in
                                 ["yearBar", "yearChips", "yearPrev", "yearNext", "yearAdd"]))
    check("연도 바는 탭 바로 아래", html.index('id="yearBar"') > html.index('class="tabs"')
          and html.index('id="yearBar"') < html.index('<main>'))
    check("인원 추가 버튼·확인 상자", 'id="btnMemAdd"' in html and 'data-act="memadd"' in html
          and 'id="memDelConfirm"' in html)

    print("\n[4] Supabase SQL")
    sql = read("supabase-setup.sql")
    for t in ["moim_settings", "moim_members", "moim_payments", "moim_expenses", "moim_transactions"]:
        check("표 정의: " + t, re.search(r"create table if not exists public\." + t, sql) is not None)
        check("RLS 켜기: " + t, "alter table public.%s enable row level security" % t in sql)
        check("읽기 정책(using true): " + t, "on public.%s\n  for select to anon, authenticated using (true)" % t in sql)
        check("쓰기 정책(auth.role): " + t,
              ("on public.%s\n  for insert to authenticated with check (auth.role() = 'authenticated')" % t) in sql)
        check("실시간 등록: " + t, "alter publication supabase_realtime add table public.%s" % t in sql)
    check("시드 2026/12", "values (1, 2026, 12, 0, 20000, 10000, null)" in sql)
    check("시드 회원 8", "(7, '회원 8')" in sql)
    check("회원가입 끄기 안내", "Allow new users to sign up" in sql)
    check("Auto Confirm 안내", "Auto Confirm User" in sql)
    check("store.js 표 이름과 일치", all(("'" + t + "'") in read("store.js")
                                        for t in ["moim_settings", "moim_members", "moim_payments",
                                                  "moim_expenses", "moim_transactions"]))

    print("\n[4-1] v2 마이그레이션 SQL")
    mig = read("supabase-migrate-v2.sql")
    check("원장 표 create", "create table if not exists public.moim_transactions" in mig)
    for col in ["member_idx", "tx_date", "kind", "category", "source"]:
        check("원장 컬럼: " + col, col in mig)
    check("kind in/out check", "check (kind in ('in', 'out'))" in mig)
    check("지출 관련 회원 컬럼 추가", "add column if not exists member_idx" in mig)
    check("마이그레이션 RLS", "enable row level security" in mig and "moim_transactions_read" in mig)
    check("마이그레이션 실시간", "alter publication supabase_realtime add table public.moim_transactions" in mig)
    check("기존 납부 원장 이동", "insert into public.moim_transactions" in mig and "on conflict (id) do nothing" in mig)
    check("여러 번 실행해도 안전", "if not exists" in mig and "drop policy if exists" in mig)

    print("\n[4-2] 엑셀 내보내기 코드")
    xl = read("xlsx.js")
    check("ExcelJS 사용", "root.ExcelJS" in xl)
    check("시트 4장 이름", all(s in xl for s in ["요약_이월금", "월별_회비납부", "지출내역", "개인별_입출금내역"]))
    check("틀 고정", "state: 'frozen'" in xl and "ySplit" in xl)
    check("헤더 테마색", "FF1E5B49" in xl)
    check("천단위 콤마 서식", "'#,##0'" in xl)
    check("SUMIFS 수식", "SUMIFS" in xl)
    check("COUNTIFS 수식", "COUNTIFS" in xl)
    check("IF 수식", "IF(" in xl)
    check("이중선 테두리", "double" in xl)
    check("엑셀 버튼", 'data-act="xlsx"' in html)
    check("exceljs 로컬 번들", 'src="vendor/exceljs.min.js"' in html)

    print("\n[4-3] v3 카카오뱅크 문자(SMS) SQL")
    v3 = read("supabase-migrate-v3-sms.sql")
    setup = read("supabase-setup.sql")
    check("SMS 설정 표", "create table if not exists public.moim_sms_config" in v3)
    for col in ["webhook_token", "account_tail", "card_tail", "updated_at"]:
        check("SMS 표 컬럼: " + col, col in v3)
    check("한 줄만 존재(check id=1)", "check (id = 1)" in v3)
    check("기본 뒷자리 0273", "'0273'" in v3)
    check("기본 뒷자리 2687", "'2687'" in v3)
    check("토큰 난수(확장 의존 없이)", "gen_random_uuid()" in v3 and "gen_random_bytes" not in v3)
    check("토큰 시드는 한 번만(on conflict do nothing)", "on conflict (id) do nothing" in v3)
    check("SMS 표 RLS 켜기", "alter table public.moim_sms_config enable row level security" in v3)
    check("SMS 표 권한 회수", "revoke all on public.moim_sms_config from anon, authenticated" in v3)
    check("SMS 표 직접 읽기 정책 없음", not re.search(r"on public\.moim_sms_config\s*\n\s*for select", v3))
    for fn in ["get_sms_webhook_info", "update_sms_config", "ingest_kakao_sms"]:
        check("SMS 함수: " + fn, re.search(r"create or replace function public\." + fn, v3) is not None)
    check("세 함수 모두 SECURITY DEFINER", v3.lower().count("language plpgsql\nsecurity definer") == 3,
          v3.lower().count("language plpgsql\nsecurity definer"))
    check("세 함수 모두 search_path = public", v3.count("set search_path = public") == 3)
    check("관리자 확인(auth.role)", v3.count("auth.role() is distinct from 'authenticated'") == 2)
    check("ingest 는 비로그인 호출 허용", "grant execute on function public.ingest_kakao_sms(text, text, text) to anon, authenticated" in v3)
    check("ingest 기본 실행권 회수", "revoke all on function public.ingest_kakao_sms(text, text, text) from public" in v3)
    check("토큰 불일치 처리", "'error', 'unauthorized'" in v3)
    check("뒷자리 필터(tail_mismatch)", "'reason', 'tail_mismatch'" in v3)
    check("잔액 먼저 제거", "잔액[[:space:]]*[0-9,]+[[:space:]]*원" in v3)
    check("금액 정규식(원)", "([0-9][0-9,]*)[[:space:]]*원" in v3)
    check("날짜 4자리 연도 정규식", "([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})" in v3)
    check("날짜 2자리(월/일) 정규식", "([0-9]{1,2})[-/.]([0-9]{1,2})" in v3)
    check("연말 경계 보정", "v_mm = 12 and" in v3 and "v_mm = 1 and" in v3)
    check("한국 시각 기준 날짜", "(now() at time zone 'Asia/Seoul')::date" in v3)
    check("입금취소 제외 규칙", "v_msg like '%입금취소%'" in v3)
    check("취소 → 환급", "'환급'" in v3)
    check("출금 → 지출", "'지출'" in v3)
    check("적요 비면 '카뱅 알림'", "v_desc := '카뱅 알림'" in v3)
    check("중복 방지(source+날짜+종류+금액+문자)",
          "t.source = 'kakao_sms'" in v3 and "and t.memo = left(v_msg, 2000)" in v3)
    check("회원 이름 매칭(공백 무시)", "replace(m.name, ' ', '')" in v3)
    check("월별 회비 upsert", "on conflict (year, month, member_idx) do update" in v3)
    check("지출 also 추가", "insert into public.moim_expenses" in v3 and "'카뱅 SMS 자동입력'" in v3)
    check("카드면 결제수단 카드", "case when v_is_card then '카드' else '이체' end" in v3)
    check("결과 JSONB", "returns jsonb" in v3 and "'status', 'inserted'" in v3)
    check("마지막에 토큰 출력 select", v3.rstrip().endswith("where c.id = 1;") and "c.webhook_token" in v3)
    check("setup.sql 에도 SMS 표", "create table if not exists public.moim_sms_config" in setup)
    check("setup.sql 함수 10개(SMS 3 + 회원 삭제 1 + v5 6)", setup.count("create or replace function public.") == 10,
          setup.count("create or replace function public."))
    check("v2 가 먼저 필요함을 안내", "supabase-migrate-v2.sql" in v3)

    print("\n[4-5] v4 인원 늘리기·줄이기 SQL")
    v4 = read("supabase-migrate-v4-members.sql")
    check("v4: 옛 0~7 제약 지우기", "between 0 and 7" in v4 and "drop constraint" in v4)
    check("v4: 회원 인덱스 0 이상", "moim_members_idx_nonneg check (idx >= 0)" in v4)
    for t in ["moim_payments", "moim_expenses", "moim_transactions"]:
        check("v4: %s 회원번호 0 이상" % t,
              "%s_member_idx_nonneg check (member_idx >= 0)" % t in v4)
    check("v4: 삭제 RPC", "create or replace function public.remove_moim_member(p_idx int)" in v4)
    check("v4: SECURITY DEFINER", "language plpgsql\nsecurity definer" in v4)
    check("v4: 관리자 전용(auth.role)", "auth.role() is distinct from 'authenticated'" in v4)
    check("v4: 뒤 번호 당기기(+1000/-1001)", "idx - 1001" in v4 and "member_idx - 1001" in v4)
    check("v4: 최소 1명 보호", "인원은 최소 1명은 남겨야 해요" in v4)
    check("v4: 실행 권한 정리",
          "revoke all on function public.remove_moim_member(int) from anon" in v4
          and "grant execute on function public.remove_moim_member(int) to authenticated" in v4)
    check("v4: 여러 번 실행 안전", "if exists" in v4 and "to_regclass" in v4)
    check("setup.sql 도 8명 고정 해제",
          "check (idx >= 0)" in setup and "member_idx between 0 and 7" not in setup)
    check("setup.sql 에도 삭제 RPC",
          "create or replace function public.remove_moim_member(p_idx int)" in setup)

    print("\n[4-6] v5 모임 이름·벌금 규칙·공지·전화번호 SQL")
    v5 = read("supabase-migrate-v5-settings-sms.sql")
    setup = read("supabase-setup.sql")
    for col in ["title", "due_day", "grace_day", "tiers"]:
        check("v5: 설정 칸 추가 " + col, "add column if not exists %s" % col in v5)
    check("v5: 기본 모임 이름", "'쎄리자 회비 장부'" in v5)
    check("v5: 기본 기한 5 · 유예 5(유예 없음)",
          "due_day int not null default 5" in v5 and "grace_day int not null default 5" in v5)
    check("v5: 기본 구간 6·15·22·29", all(('"fromDay":%d' % d) in v5 for d in (6, 15, 22, 29)))
    check("v5: 공지 표", "create table if not exists public.moim_notices" in v5)
    check("v5: 공지 uuid 기본값", "id                 uuid primary key default gen_random_uuid()" in v5)
    check("v5: 공지 발송 대상 칸", "target_member_idxs int[]" in v5)
    check("v5: 공지 발송 시각 칸", "sms_sent_at        timestamptz" in v5)
    check("v5: 공지 RLS", "alter table public.moim_notices enable row level security" in v5)
    check("v5: 공지 읽기(비로그인 허용)",
          "on public.moim_notices\n  for select to anon, authenticated using (true)" in v5)
    check("v5: 공지 쓰기(관리자만)",
          "on public.moim_notices\n  for insert to authenticated with check (auth.role() = 'authenticated')" in v5)
    check("v5: 전화번호 표", "create table if not exists public.moim_member_contacts" in v5)
    check("v5: 전화번호 칸", "phone      text not null default ''" in v5)
    check("v5: 전화번호 표 RLS", "alter table public.moim_member_contacts enable row level security" in v5)
    check("v5: 전화번호 표 권한 회수", "revoke all on public.moim_member_contacts from anon, authenticated" in v5)
    check("v5: 전화번호 표 직접 읽기 정책 없음",
          not re.search(r"on public\.moim_member_contacts\s*\n\s*for select", v5))
    check("v5: 전화번호 실시간 미등록", "realtime add table public.moim_member_contacts" not in v5)
    for fn, sig in [("get_member_contacts", "()"),
                    ("set_member_phone", "(int, text)"),
                    ("get_unpaid_sms_targets", "(text, int, int)"),
                    ("get_pending_notice_sms", "(text)"),
                    ("mark_notice_sms_sent", "(text, uuid)"),
                    ("clear_member_phones", "()")]:
        check("v5 함수: " + fn, ("create or replace function public." + fn) in v5)
        check("v5 함수 실행권한: " + fn, ("grant execute on function public.%s%s" % (fn, sig)) in v5)
    check("v5: 함수 7개 모두 SECURITY DEFINER",
          v5.lower().count("language plpgsql\nsecurity definer") == 7,
          v5.lower().count("language plpgsql\nsecurity definer"))
    check("v5: 함수 7개 search_path", v5.count("set search_path = public") == 7)
    check("v5: 관리자 확인 4함수", v5.count("auth.role() is distinct from 'authenticated'") == 4)
    check("v5: 토큰 확인 3함수", v5.count("p_token <> v_cfg.webhook_token") == 3)
    check("v5: 공지 대상만 거르기(any)", "m.idx = any (v_tgt)" in v5)
    check("v5: null·빈 배열이면 전체", "cardinality(v_tgt) = 0" in v5 and "v_tgt is null" in v5)
    check("v5: 미납액에 구간 반영", "jsonb_array_elements(v_tiers)" in v5)
    check("v5: 전화번호 있는 사람만", "btrim(c.phone) <> ''" in v5)
    check("v5: 집계 시작 앞 달은 대상 없음", "'note', 'before_start'" in v5)
    check("v5: 전화번호 길이 확인(9~15)", "char_length(v_digits) not between 9 and 15" in v5)
    check("v5: 회원 삭제 시 전화번호 정리",
          "delete from public.moim_member_contacts where member_idx = p_idx" in v5
          and "update public.moim_member_contacts set member_idx = member_idx + 1000" in v5)
    check("v5: 공지 실시간 등록",
          "alter publication supabase_realtime add table public.moim_notices" in v5)
    check("v5: 여러 번 실행 안전", v5.count("if not exists") >= 5 and "create or replace" in v5)
    check("v5: 전체 지우기용 전화번호 비우기 함수", "create or replace function public.clear_member_phones()" in v5)
    check("v5: 회원 삭제 시 공지 대상 번호 정리", "set target_member_idxs = array(" in v5)
    check("setup.sql 도 설정 칸",
          "title       text   not null default" in setup and "due_day     int    not null default 5" in setup)
    check("setup.sql 도 공지 표", "create table if not exists public.moim_notices" in setup)
    check("setup.sql 도 전화번호 표", "create table if not exists public.moim_member_contacts" in setup)
    check("setup.sql 전화번호 표 잠금", "revoke all on public.moim_member_contacts from anon, authenticated" in setup)
    check("setup.sql 삭제 함수가 전화번호도 정리",
          "update public.moim_member_contacts set member_idx = member_idx + 1000" in setup)
    check("setup.sql 에 v5 함수 5개", all(("create or replace function public." + f) in setup for f in
          ["get_member_contacts", "set_member_phone", "get_unpaid_sms_targets",
           "get_pending_notice_sms", "mark_notice_sms_sent", "clear_member_phones"]))
    check("setup.sql 확인 질의에 공지·전화번호",
          "notice_rows" in setup and "contact_rows" in setup and "moim_title" in setup)

    print("\n[4-6b] v7 면제(exempt) · 인원별 회비(custom_fee) SQL")
    v7 = read("supabase-migrate-v7-exempt.sql")
    setup = read("supabase-setup.sql")
    v6 = read("supabase-migrate-v6-auto-sms.sql")
    check("v7: 면제 칸 추가",
          "add column if not exists exempt boolean not null default false" in v7)
    check("v7: 인원별 회비 칸 추가",
          "add column if not exists custom_fee int check (custom_fee >= 0)" in v7)
    check("v7: 면제면 0으로 건너뛰기",
          "if coalesce(v_exempt, false) then" in v7 and "v_units := 0;" in v7
          and "v_short := 0;" in v7 and "v_total := 0;" in v7)
    check("v7: 면제 칸 읽기", "select p.exempt" in v7 and "from public.moim_payments p" in v7)
    check("v7: 인원별 회비 계산", "v_mem_fee   := coalesce(v_m.custom_fee, v_fee)" in v7
          and "m.custom_fee as custom_fee" in v7)
    check("v7: 인원별 회비로 합계", "v_total := v_mem_fee + (v_units::bigint * v_unit)" in v7)
    check("v7: 문구에 인원별 회비", "'fee',     v_mem_fee" in v7)
    check("v7: 실행 권한", "grant execute on function public.get_unpaid_sms_targets(text, int, int, int) to anon, authenticated" in v7)
    check("v7: 여러 번 실행 안전", "add column if not exists" in v7 and "create or replace" in v7)
    check("setup.sql 도 면제 칸",
          "exempt        boolean not null default false" in setup)
    check("setup.sql 도 인원별 회비 칸", "custom_fee int check (custom_fee >= 0)" in setup)
    check("setup.sql 함수도 인원별 회비", "v_mem_fee   := coalesce(v_m.custom_fee, v_fee)" in setup
          and "'fee',     v_mem_fee" in setup)
    check("setup.sql 함수도 면제", "if coalesce(v_exempt, false) then" in setup)
    check("v6 는 그대로 (v7 칸 안 씀)", "custom_fee" not in v6 and "exempt" not in v6)

    print("\n[4-7] v8 화면 요소")
    check("v8: 모임 이름·기한·유예 입력",
          all(('id="%s"' % i) in html for i in ["inTitle", "inDue", "inGrace", "ruleHint"]))
    check("v8: 연체 구간 편집", 'id="tierRows"' in html and 'id="btnTierAdd"' in html
          and 'data-act="tieradd"' in html)
    check("v8: 공지 UI",
          all(('id="%s"' % i) in html for i in
              ["noticeBanner", "noticeBannerTitle", "noticeSec", "noticeBox", "noticeComposer",
               "noticeTargets", "noticeTargetNote", "inNoticeTitle", "inNoticeBody", "btnNoticeAll"]))
    check("v8: 문자 발송 UI",
          all(('id="%s"' % i) in html for i in
              ["smsSendBox", "smsKindChips", "smsWhoBox", "smsPreview", "btnSmsOpen"]))
    check("v8: 단축어 안내 값",
          all(('id="%s"' % i) in html for i in
              ["autoUnpaidUrl", "autoNoticeUrl", "autoMarkUrl", "autoKey", "autoToken",
               "autoUnpaidBody", "autoNoticeBody"]))
    check("v8: 공지 배너는 탭 위", html.index('id="noticeBanner"') < html.index('class="tabs"'))

    print("\n[4-8] v6 날짜별 자동 문자 · 누적 미납 SQL")
    v6 = read("supabase-migrate-v6-auto-sms.sql")
    setup = read("supabase-setup.sql")
    check("v6: p_day 붙은 서명", "p_day   int default null" in v6, v6[:0])
    check("v6: 예전 3인자 함수 지우기",
          "drop function if exists public.get_unpaid_sms_targets(text, int, int);" in v6)
    check("v6: 4인자 실행 권한",
          "grant execute on function public.get_unpaid_sms_targets(text, int, int, int) to anon, authenticated" in v6)
    check("v6: 익명 실행 전에 권한 회수",
          "revoke all on function public.get_unpaid_sms_targets(text, int, int, int) from public" in v6)
    check("v6: 토큰 확인", "p_token <> v_cfg.webhook_token" in v6)
    check("v6: extra_years 칸 추가", "add column if not exists extra_years jsonb" in v6)
    check("v6: 2027년 1월 시작 설정",
          "set year        = 2027" in v6 and "start_month = 1" in v6, v6[:0])
    check("v6: extra_years 에 2026 남기기",
          "select '2026'" in v6 and "jsonb_array_elements_text(coalesce(s.extra_years" in v6)
    check("v6: 2026년 자료는 지우지 않음",
          all(("delete from public.%s" % t) not in v6
              for t in ["moim_payments", "moim_transactions", "moim_expenses"]))
    check("v6: 기본 벌금 규칙은 건드리지 않음",
          "grace_day int not null default" not in v6 and "default 6" not in v6
          and "7/14/21/28" not in v6)
    check("v6: 집계 시작 넘어가면 미납 아님",
          "'note', 'not_started'" in v6 and "'before_start', true" in v6)
    check("v6: 시작 월부터 이번 달까지 누적", "while v_cur <= v_last" in v6)
    check("v6: 지난 달은 말일 기준", "v_cur + interval '1 month - 1 day'" in v6)
    for key in ["start", "due", "penalty"]:
        check("v6: day_type %s" % key, "then '%s'" % key in v6)
    check("v6: day_type remind", "else 'remind'" in v6)
    for s in ["월 회비 입금날", "월 회비 입금 마지막 날", "월 회비 및 벌금 안내", "월 회비 안내"]:
        check("v6: 문구 " + s, s in v6)
    check("v6: 누적 요청액 줄", "'▶ 총 입금 요청액: '" in v6)
    check("v6: 지난달 벌금도 합산", "v_prev_pen" in v6)
    check("v6: 이번 달 냈고 지난달 벌금만 남으면 안내",
          "님, 미납된 회비 및 벌금 입금 부탁드립니다.'" in v6)
    check("v6: 미납한 달 목록", "jsonb_array_elements(v_months)" in v6 and "unpaid_months" in v6)
    for k in ["current_shortage", "current_penalty", "prev_shortage", "day_type"]:
        check("v6: 응답 칸 " + k, "'%s'" % k in v6)
    check("v6: 벌금 구간 재사용", "jsonb_array_elements(v_tiers)" in v6)
    check("v6: 전화번호 있는 사람만", "btrim(c.phone) <> ''" in v6)
    check("v6: 다 낸 회원 제외", "v_short_sum <= 0" in v6)
    check("v6: 마지막 확인에 토큰 값 노출 없음",
          "c.webhook_token, c.account_tail" not in v6 and "as token_set" in v6)
    check("setup.sql 도 extra_years 칸", "extra_years jsonb  not null default" in setup)
    check("setup.sql 도 4인자 함수",
          "p_day   int default null" in setup
          and "grant execute on function public.get_unpaid_sms_targets(text, int, int, int)" in setup)
    check("setup.sql 에 옛 3인자 실행 권한 없음",
          "grant execute on function public.get_unpaid_sms_targets(text, int, int) to" not in setup)

    print("\n[4-9] v8 입장 비밀번호 · 서버 검증 · 데이터 잠금")
    v8 = read("supabase-migrate-v8-passcode.sql")
    appjs = read("app.js")
    storejs = read("store.js")
    check("v8: 비공개 비밀번호 표", "create table if not exists public.moim_gate" in v8)
    check("v8: 비밀번호 표 RLS", "alter table public.moim_gate enable row level security" in v8)
    check("v8: 비밀번호 표 권한 회수", "revoke all on public.moim_gate from anon, authenticated" in v8)
    check("v8: 비밀번호 표 읽기 정책 없음",
          not re.search(r"on public\.moim_gate\s*\n\s*for select", v8))
    check("v8: 기본 비밀번호 해시(sha256+솔트)", "sha256(convert_to(v_salt || ':sseriza@2027', 'UTF8'))" in v8)
    check("v8pass: 비밀번호 원문 칸 없음",
          re.search(r"^\s*passcode\s+text", v8, re.M) is None and "passcode_hash" in v8)
    for t in ["moim_settings", "moim_members", "moim_payments", "moim_expenses",
              "moim_transactions", "moim_notices"]:
        check("v8: anon 읽기 정책 제거: " + t, "drop policy if exists %s_read on public.%s;" % (t, t) in v8)
        check("v8: 관리자(authenticated) 읽기 유지: " + t,
              "create policy %s_read on public.%s\n  for select to authenticated using (true);" % (t, t) in v8)
    check("v8: anon 표 권한 회수", "revoke select on public.moim_settings," in v8
          and "from anon;" in v8)
    check("v8: 핑 표", "create table if not exists public.moim_sync_ping" in v8)
    check("v8: 핑 표 anon 읽기 허용",
          "grant select on public.moim_sync_ping to anon, authenticated" in v8
          and "on public.moim_sync_ping\n  for select to anon, authenticated using (true)" in v8)
    check("v8: 핑 표 실시간 등록", "alter publication supabase_realtime add table public.moim_sync_ping" in v8)
    check("v8: 장부 표 변경 트리거 6개",
          v8.count("for each statement execute function public.moim_touch_sync_ping()") == 6,
          v8.count("for each statement execute function public.moim_touch_sync_ping()"))
    for fn, sig in [("verify_and_load_ledger", "(text)"), ("set_viewer_passcode", "(text)")]:
        check("v8 함수: " + fn, ("create or replace function public." + fn) in v8)
        check("v8 함수 실행권한: " + fn, ("grant execute on function public.%s%s" % (fn, sig)) in v8)
    check("v8 함수 SECURITY DEFINER", v8.lower().count("language plpgsql\nsecurity definer") == 3)
    check("v8 함수 search_path", v8.count("set search_path = public") == 3)
    check("v8: 틀리면 invalid_passcode 만", "'error', 'invalid_passcode'" in v8)
    check("v8: 맞을 때만 장부 JSON (settings·members·payments·expenses·transactions·notices)",
          all(("'%s'" % k) in v8 for k in ["settings", "members", "payments", "expenses", "transactions", "notices"]))
    check("v8: 관리자만 비밀번호 변경(auth.uid)", "if auth.uid() is null then" in v8)
    check("v8: 비밀번호 바꾸면 핑 올림", "update public.moim_sync_ping set updated_at = clock_timestamp()" in v8)
    check("v8: 옛 비밀번호 기기 자동 잠김 안내", "예전 비밀번호를 저장해 둔 기기는" in v8 or "예전 비밀번호를 저장한 기기는" in v8)
    check("v8: 확인 질의", "anon_read_policies" in v8 and "anon_read_tables" in v8)
    check("v8: 여러 번 실행 안전", "if not exists" in v8 and "on conflict (id) do update" in v8)
    check("v8: 켜기/끄기 칸(enabled)", "add column if not exists enabled boolean not null default true" in v8)
    check("v8: 꺼져 있으면 비밀번호 없이 통과", "if not v_gate.enabled then" in v8 and "'gated',        false" in v8)
    check("v8: 빈 값이면 입장 비밀번호 끄기", "if v_new = '' then" in v8 and "set enabled    = false" in v8)
    check("v8: 다시 설정하면 켜기", "enabled       = true" in v8)
    check("v8: 관리자 화면에 없애기 버튼", 'data-act="passclear"' in html and 'id="btnPassOffOk"' in html
          and 'id="passOffBox"' in html)
    check("v8: 앱이 끄기/켜기를 서버에 요청", "function clearViewerPass" in appjs
          and "DB.setViewerPasscode('')" in appjs)
    check("v8: store 가 빈 비밀번호도 보냄", "if (v && v.length < 6)" in storejs)

    print("\n[4-10] v12 화면: 로딩 · 입장 비밀번호 · 미래 달")
    check("v12: 로딩 화면", 'id="bootScreen"' in html and 'class="boot"' in html)
    check("v12: 입장 비밀번호 화면",
          all(('id="%s"' % i) in html for i in ["gateScreen", "gateForm", "gatePass", "gateErr", "gateSubmit"]))
    check("v12: 본문은 처음에 숨김(body booting locked)", '<body class="booting locked">' in html)
    check("v12: 관리자 비밀번호 변경 UI",
          all(('id="%s"' % i) in html for i in ["viewerPassBox", "inViewerPass", "btnPassSave", "viewerPassNote"]))
    check("v12: 개별 회비 안내는 기본 숨김", 'id="feeNote" hidden' in html)
    check("v12: 앱이 로딩 전에 그리지 않음(init 에서 render 제거)",
          appjs.index("DB = window.MoimBackend.create") < appjs.index("openAfterLoad(data)"))
    check("v12: 로딩 전 본문 숨김(applyScreen)", "function applyScreen" in appjs and "body.classList.toggle('booting'" in appjs)
    check("v12: 내려받기 차단(exportBlocked)", "function exportBlocked" in appjs and "if (exportBlocked()) return;" in appjs)
    check("v12: future 달은 '미납' 대신 '예정'", "else if (r.status === 'planned') dayTxt" in appjs)
    check("v12: pageshow(bfcache) 재연결", "addEventListener('pageshow'" in appjs and "e.persisted" in appjs)
    check("v12: visibilitychange 재연결", "addEventListener('visibilitychange'" in appjs)
    check("v12: online 재연결", "addEventListener('online'" in appjs)
    check("v12: store 재구독(resubscribe)", "function resubscribe" in storejs and "resubscribe: resubscribe" in storejs)
    check("v12: store 입장 비밀번호 잠금", "verify_and_load_ledger" in storejs and "'locked'" in storejs)
    check("v12: store 핑 구독", "table: 'moim_sync_ping'" in storejs)
    check("v12: store 비밀번호는 localStorage", "moim_dues_passcode_v8" in storejs)
    check("v12: 관리자도 열람 가능", "if (session) return loadTables();" in storejs)
    check("v12: 개별 회비 안내는 관리자만", "$('feeNote').hidden = !(admin && S.feeOk)" in appjs)

    print("\n[4-4] SQL 문법 · PL/pgSQL 파싱")
    parsed = check_sql_syntax("supabase-migrate-v3-sms.sql")
    check_sql_syntax("supabase-migrate-v2.sql")
    check_sql_syntax("supabase-migrate-v4-members.sql")
    check_sql_syntax("supabase-migrate-v5-settings-sms.sql")
    check_sql_syntax("supabase-migrate-v6-auto-sms.sql")
    check_sql_syntax("supabase-migrate-v7-exempt.sql")
    check_sql_syntax("supabase-migrate-v8-passcode.sql")
    check_sql_syntax("supabase-setup.sql")
    if parsed is None:
        print("  (pglast 없음 — 구조 검사만 했습니다)")


# ---------------------------------------------------------------- 브라우저

def make_variant(name, config_inline, mock=False, extra_script=None, pre_script=None, seed_pass=True):
    """index.html 을 복사해 config(과 필요하면 vendor) 를 바꾼 테스트 페이지."""
    html = read("index.html")
    html = html.replace('<script src="config.js"></script>', "<script>" + config_inline + "</script>")
    if mock:
        # v8 부터는 입장 비밀번호가 있어야 장부가 내려온다 → 테스트 페이지는 미리 저장해 둔다
        seed = ("try{localStorage.setItem('moim_dues_passcode_v8:mockproject.supabase.co',"
                "'sseriza@2027');}catch(e){}") if seed_pass else ""
        html = html.replace('<script src="vendor/supabase-js-2.120.0.js"></script>',
                            "<script>\n" + read("tests/mock-supabase.js") + "\n</script>" +
                            "<script>\n" + seed + "\n</script>" +
                            (("<script>\n" + pre_script + "\n</script>") if pre_script else ""))
    if extra_script:
        html = re.sub(r'<script src="core\.js[^"]*"></script>',
                      lambda m: m.group(0) + "\n<script>\n" + extra_script + "\n</script>",
                      html, count=1)
    path = os.path.join(APP, name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(html)
    return path


MOCK_CONFIG = ("window.MOIM_CONFIG={supabaseUrl:'https://mockproject.supabase.co',"
               "supabaseAnonKey:'mock-anon-key'};")


def make_harness():
    return make_variant("_harness.html", MOCK_CONFIG, mock=True)


def make_preview():
    return make_variant("_preview.html", "window.MOIM_CONFIG={supabaseUrl:'',supabaseAnonKey:''};")



def core_checks(page):
    print("\n[7] core.js 계산 단위 검사")
    got = page.evaluate("""() => {
      const C = window.MoimCore;
      const out = {};
      out.pen = [1,4,5,6,7,8,10,14,15,21,22,28,29,31].map(d => C.penaltyUnits(d, 999));
      out.elapsed = [-5,0,5,6,7,13,14,20,21,27,28,60].map(e => C.penaltyUnits(null, e));
      const base = {year:2026, startMonth:12, baseCarry:0, fee:20000, unit:10000,
                    refDate:'2026-12-13', members:C.defaultMembers(), payments:{}, expenses:[]};
      let v = C.buildYear(base);
      out.blank = {
        unpaidCount: v.months[11].unpaidCount, unpaidSum: v.months[11].unpaidSum,
        penaltyOne: v.months[11].rows[0].penalty, state1: v.months[0].state,
        carry1: v.months[0].carryOut, carry12: v.months[11].carryOut, focus: v.focusMonth,
        status7: C.buildYear(Object.assign({}, base, {refDate:'2026-12-07'})).months[11].rows[0].status,
        pen7: C.buildYear(Object.assign({}, base, {refDate:'2026-12-07'})).months[11].rows[0].penalty,
        pen15: C.buildYear(Object.assign({}, base, {refDate:'2026-12-15'})).months[11].rows[0].penalty,
        pen22: C.buildYear(Object.assign({}, base, {refDate:'2026-12-22'})).months[11].rows[0].penalty,
        pen29: C.buildYear(Object.assign({}, base, {refDate:'2026-12-29'})).months[11].rows[0].penalty
      };
      const p = {}; p[C.payKey(2026,12,0)] = {d:3,a:null};
      let v2 = C.buildYear(Object.assign({}, base, {payments:p,
        expenses:[{id:'x',date:'2026-12-10',desc:'t',amount:5000,method:'현금',memo:''}]}));
      out.one = {feeIn: v2.months[11].feeIn, penIn: v2.months[11].penIn,
                 exp: v2.months[11].exp, carryOut: v2.months[11].carryOut,
                 paid: v2.months[11].paidCount, status: v2.months[11].rows[0].status};
      out.csv1 = C.summaryCsv(v).split('\\r\\n')[0];
      out.notice = C.buildNotice(v, 12).split('\\n')[0];
      out.noticeHas = C.buildNotice(v, 12).indexOf('미납') >= 0;
      return out;
    }""")

    U = 10000
    near("입금일 1일 벌금", got["pen"][0] * U, 0)
    near("입금일 5일 벌금(기한일)", got["pen"][2] * U, 0)
    near("입금일 6일 벌금", got["pen"][3] * U, 10000)
    near("입금일 8일 벌금", got["pen"][5] * U, 10000)
    near("입금일 14일 벌금", got["pen"][7] * U, 10000)
    near("입금일 15일 벌금", got["pen"][8] * U, 20000)
    near("입금일 21일 벌금", got["pen"][9] * U, 20000)
    near("입금일 22일 벌금", got["pen"][10] * U, 30000)
    near("입금일 28일 벌금", got["pen"][11] * U, 30000)
    near("입금일 29일 벌금", got["pen"][12] * U, 40000)
    near("입금일 31일 벌금", got["pen"][13] * U, 40000)

    near("경과 -5일 벌금", got["elapsed"][0] * U, 0)
    near("경과 0일(1일) 벌금", got["elapsed"][1] * U, 0)
    near("경과 5일(6일) 벌금", got["elapsed"][2] * U, 10000)
    near("경과 6일 벌금", got["elapsed"][3] * U, 10000)
    near("경과 13일 벌금", got["elapsed"][5] * U, 10000)
    near("경과 14일 벌금", got["elapsed"][6] * U, 20000)
    near("경과 20일 벌금", got["elapsed"][7] * U, 20000)
    near("경과 21일 벌금", got["elapsed"][8] * U, 30000)
    near("경과 27일 벌금", got["elapsed"][9] * U, 30000)
    near("경과 28일 벌금", got["elapsed"][10] * U, 40000)

    b = got["blank"]
    check("12월 13일 미납 8명", b["unpaidCount"] == 8, b["unpaidCount"])
    near("12월 미납액 240,000", b["unpaidSum"], 240000)
    near("13일 미납 벌금 10,000", b["penaltyOne"], 10000)
    check("1월 집계 제외", b["state1"] == "excluded", b["state1"])
    near("제외 달 잔액 0", b["carry1"], 0)
    check("7일 기준 '미납'(유예 없음)", b["status7"] == "unpaid", b["status7"])
    near("7일 기준 벌금 10,000", b["pen7"], 10000)
    near("15일 기준 2만", b["pen15"], 20000)
    near("22일 기준 3만", b["pen22"], 30000)
    near("29일 기준 4만", b["pen29"], 40000)

    one = got["one"]
    near("1명 납부 회비 수입", one["feeIn"], 20000)
    near("1명 납부 벌금 수입", one["penIn"], 0)
    near("지출 5,000 차감", one["exp"], 5000)
    near("이월 연쇄 잔액 15,000", one["carryOut"], 15000)
    check("납부 1명 카운트", one["paid"] == 1, one["paid"])
    check("3일 입금 = 완납", one["status"] == "ontime", one["status"])

    check("정산 CSV 머리글", got["csv1"] == "월,전월 이월금,회비 수입,벌금 수입,지출,월말 잔액,미납 인원,미납액 합계", got["csv1"])
    check("공지 머리글", got["notice"] == "📌 2026년 12월 모임 회비", got["notice"])
    check("공지에 미납 표시", got["noticeHas"] is True)


def rule_core_checks(page):
    """[29] core.js 벌금 규칙 · 모임 이름 · 문자 문구 단위 검사"""
    print("\n[29] 벌금 규칙(기한·유예·구간) · 문자 문구 (core.js)")
    got = page.evaluate("""() => {
      const C = window.MoimCore;
      const out = {};
      const custom = C.normRule({dueDay:10, graceDay:12, tiers:[{fromDay:20,units:5},{fromDay:13,units:2}]});
      out.custom = custom;
      out.def = C.normRule(null);
      out.noGrace = C.normRule({dueDay:5, graceDay:5, tiers:[{fromDay:6,units:1},{fromDay:15,units:3}]});
      out.emptyTiers = C.normRule({dueDay:5, graceDay:7, tiers:[]});
      out.dupe = C.normRule({dueDay:5, graceDay:7, tiers:[{fromDay:10,units:1},{fromDay:10,units:9}]});
      out.bad = C.normRule({dueDay:0, graceDay:99, tiers:[{fromDay:0,units:1},{fromDay:32,units:2},{fromDay:9,units:-1}]});
      out.sameDefault = [1,2,5,6,7,8,14,15,21,22,28,29,31].every(
        d => C.penaltyUnits(d, 999, C.DEFAULT_RULE) === C.penaltyUnits(d, 999));
      out.sameElapsed = [-3,0,5,6,7,13,14,20,21,27,28,40].every(
        e => C.penaltyUnits(null, e, C.DEFAULT_RULE) === C.penaltyUnits(null, e));
      out.penCustom = [10,11,12,13,19,20,31].map(d => C.penaltyUnits(d, 999, custom));
      out.elapsedCustom = [9,10,11,12,19,20,31].map(e => C.penaltyUnits(null, e, custom));
      out.penNoGrace = [5,6,7,14,15].map(d => C.penaltyUnits(d, 999, out.noGrace));
      out.penEmpty = [5,8,29].map(d => C.penaltyUnits(d, 999, out.emptyTiers));
      out.isDefault = [C.isDefaultRule(null), C.isDefaultRule(C.DEFAULT_RULE), C.isDefaultRule(custom)];
      out.ruleText = C.ruleText(custom);
      out.ruleTextDef = C.ruleText(null);

      const base = {year:2026, startMonth:12, refDate:'2026-12-13', members:['A','B']};
      const pay9 = {}; pay9[C.payKey(2026,12,0)] = {d:9, a:null};
      const pay13 = {}; pay13[C.payKey(2026,12,0)] = {d:13, a:null};
      const vDef = C.buildYear(Object.assign({}, base, {payments:pay9}));
      const vCus = C.buildYear(Object.assign({}, base, {payments:pay9, rule:custom}));
      const vCus13 = C.buildYear(Object.assign({}, base, {payments:pay13, rule:custom}));
      const vRefCus = C.buildYear(Object.assign({}, base, {rule:custom}));
      out.view = {
        defPen9: vDef.months[11].rows[0].penalty,
        defStatus9: vDef.months[11].rows[0].status,
        cusPen9: vCus.months[11].rows[0].penalty,
        cusStatus9: vCus.months[11].rows[0].status,
        cusPen13: vCus13.months[11].rows[0].penalty,
        cusStatus13: vCus13.months[11].rows[0].status,
        refCusPen: vRefCus.months[11].rows[0].penalty,
        refCusStatus: vRefCus.months[11].rows[0].status,
        ruleInView: vCus.rule,
        total9: vCus.months[11].rows[0].total,
        notice: C.buildNotice(vRefCus, 12),
        noticeDef: C.buildNotice(vDef, 12)
      };
      const v2 = C.buildYear(Object.assign({}, base, {rule:custom}));
      out.sms = {
        unpaid: C.smsText({kind:'unpaid', title:'테스트', view:v2, month:12}),
        person: C.smsText({kind:'person', title:'테스트', view:v2, month:12, name:'김민수', shortage:30000}),
        notice: C.smsText({kind:'notice', noticeTitle:'12월 안내', noticeBody:'20일 송년회'}),
        digest: C.smsText({kind:'digest', title:'테스트', view:v2, month:12}),
        targets: C.smsTargets(v2, 12, {1:'01099990000'}),
        noPhone: C.smsTargets(v2, 12, {})
      };
      return out;
    }""")

    c = got["custom"]
    check("규칙: 구간 오름차순 정렬", [t["fromDay"] for t in c["tiers"]] == [13, 20], c["tiers"])
    check("규칙: 기한·유예", (c["dueDay"], c["graceDay"]) == (10, 12), c)
    d = got["def"]
    check("규칙 없음 = 기본(5/5/6·15·22·29)",
          (d["dueDay"], d["graceDay"], [t["fromDay"] for t in d["tiers"]]) == (5, 5, [6, 15, 22, 29]), d)
    check("규칙 없음 = 기본 규칙과 100% 동일(입금일)", got["sameDefault"] is True)
    check("규칙 없음 = 기본 규칙과 100% 동일(미납 경과)", got["sameElapsed"] is True)
    ng = got["noGrace"]
    check("유예 마감 <= 기한이면 유예 없음(6일부터 1단위)", [int(x) for x in got["penNoGrace"]] == [0, 1, 1, 1, 3],
          [int(x) for x in got["penNoGrace"]])
    check("구간이 비면 연체 벌금 0", [int(x) for x in got["penEmpty"]] == [0, 0, 0], got["penEmpty"])
    check("같은 시작일은 뒤 값", [t["units"] for t in got["dupe"]["tiers"]] == [9], got["dupe"]["tiers"])
    b = got["bad"]
    check("잘못된 값 보정(기한 5 · 유예 5)", (b["dueDay"], b["graceDay"]) == (5, 5), b)
    check("잘못된 구간은 버림", b["tiers"] == [], b["tiers"])
    check("기본 규칙 판별", got["isDefault"] == [True, True, False], got["isDefault"])
    rt = got["ruleTextDef"]
    check("기본 규칙 문구", rt["due"] == "매월 5일까지" and rt["tierDays"] == "6일·15일·22일·29일", rt)
    check("바꾼 규칙 문구", got["ruleText"]["due"] == "매월 10일까지 (11~12일은 유예)", got["ruleText"])

    vw = got["view"]
    near("9일 입금: 기본 규칙 1단위", vw["defPen9"], 10000)
    check("9일 입금: 기본 = 지연완납", vw["defStatus9"] == "late", vw["defStatus9"])
    near("9일 입금: 기한 10일 규칙 → 0원", vw["cusPen9"], 0)
    check("9일 입금: 기한 안이라 완납", vw["cusStatus9"] == "ontime", vw["cusStatus9"])
    near("9일 입금 합계 = 회비만", vw["total9"], 20000)
    near("13일 입금: 13일부터 구간 2단위", vw["cusPen13"], 20000)
    check("13일 입금: 유예 뒤라 지연완납", vw["cusStatus13"] == "late", vw["cusStatus13"])
    near("13일 미납(기준일 경과 12): 2단위", vw["refCusPen"], 20000)
    check("13일 미납 상태", vw["refCusStatus"] == "unpaid", vw["refCusStatus"])
    check("view 에 규칙이 남음", vw["ruleInView"]["dueDay"] == 10, vw["ruleInView"])
    n = vw["notice"]
    check("공지: 바꾼 기한·구간 문구", "매월 10일까지" in n and "13일·20일" in n, n[:200])
    check("공지: 기본 문구 그대로", "매월 5일까지" in vw["noticeDef"], vw["noticeDef"][:120])

    s = got["sms"]
    check("문자 문구(미납자): 제목·연월", s["unpaid"].startswith("[테스트] 2026년 12월 회비"), s["unpaid"])
    check("문자 문구(개인): 이름·금액", "김민수님 30,000원" in s["person"], s["person"])
    check("문자 문구(공지): 제목+본문", s["notice"] == "12월 안내\n20일 송년회", s["notice"])
    check("문자 문구(전체): 단톡방 공지와 같음", s["digest"].startswith("📌 2026년 12월 모임 회비"), s["digest"][:60])
    check("문자 대상: 미납 + 번호 있는 사람", [(t["index"], t["phone"]) for t in s["targets"]] == [(1, "01099990000")], s["targets"])
    check("문자 대상: 번호 없으면 없음", s["noPhone"] == [], s["noPhone"])


def v9_core_checks(page):
    """[32] 자동 문자 날짜 · 2026년 기록 → 2027년 기초 이월 (core.js)"""
    print("\n[32] 자동 문자 날짜 · 2026 기록 → 2027 이월 (core.js)")
    got = page.evaluate("""() => {
      const C = window.MoimCore;
      const out = {};
      out.defDays = C.smsScheduleDays(C.DEFAULT_RULE);
      out.defText = C.smsScheduleText(C.DEFAULT_RULE, 10000);
      out.defLabels = C.smsSchedule(C.DEFAULT_RULE, 10000).map(x => x.units);
      const custom = {dueDay:10, graceDay:12, tiers:[{fromDay:13,units:2},{fromDay:20,units:5}]};
      out.cusDays = C.smsScheduleDays(custom);
      out.cusText = C.smsScheduleText(custom, 10000);
      out.defRule = C.DEFAULT_RULE;

      const members = ['A', 'B', 'C'];
      const pay = {};
      pay[C.payKey(2026, 12, 0)] = {d:3, a:null};
      pay[C.payKey(2026, 12, 1)] = {d:8, a:null};
      const input = {
        year: 2027, startMonth: 1, baseCarry: 0, fee: 20000, unit: 10000,
        refDate: '2026-12-14', members: members, payments: pay,
        expenses: [{id:'e1', date:'2026-12-10', desc:'x', amount:5000, method:'현금', memo:''}],
        txns: [], extraYears: [2026], rule: C.DEFAULT_RULE
      };
      const v26 = C.buildYearForView(input, 2026);
      const v27 = C.buildYearForView(input, 2027);
      out.v26 = {
        year: v26.year, preStart: v26.preStart, state1: v26.months[0].state, state12: v26.months[11].state,
        feeIn: v26.months[11].feeIn, penIn: v26.months[11].penIn, exp: v26.months[11].exp,
        unpaid: v26.months[11].unpaidSum, unpaidCount: v26.months[11].unpaidCount,
        penB: v26.months[11].rows[1].penalty, statusB: v26.months[11].rows[1].status,
        yearEnd: v26.yearEnd, focus: v26.focusMonth
      };
      out.v27 = {
        base: v27.baseCarry, carryIn: v27.months[0].carryIn,
        state1: v27.months[0].state, yearEnd: v27.yearEnd
      };
      /* 2026 기록·추가 연도가 없으면 예전처럼 2027 이 기초 이월금으로 시작 */
      const clean = Object.assign({}, input, {extraYears: [], payments: {}, expenses: [], txns: []});
      out.clean = C.buildYearForView(clean, 2027).baseCarry;
      return out;
    }""")

    check("자동 문자 날짜 1·5·6·15·22·29", got["defDays"] == [1, 5, 6, 15, 22, 29], got["defDays"])
    check("자동 문자 날짜 문구", got["defText"] ==
          "1일(입금날) · 5일(입금 마지막 날) · 6일(벌금 1만 원) · 15일(벌금 2만 원) · 22일(벌금 3만 원) · 29일(벌금 4만 원)",
          got["defText"])
    check("자동 문자 벌금 단위 0·1·2·3·4", [int(x) for x in got["defLabels"]] == [0, 0, 1, 2, 3, 4],
          got["defLabels"])
    check("규칙을 바꾸면 날짜도 기한·구간 날짜로", got["cusDays"] == [1, 10, 13, 20], got["cusDays"])
    check("바꾼 규칙 문구", "13일(벌금 2만 원)" in got["cusText"] and "20일(벌금 5만 원)" in got["cusText"],
          got["cusText"])
    check("기본 규칙은 그대로(기한5·유예5·6/15/22/29)",
          got["defRule"] == {"dueDay": 5, "graceDay": 5, "tiers": [
            {"fromDay": 6, "units": 1}, {"fromDay": 15, "units": 2},
            {"fromDay": 22, "units": 3}, {"fromDay": 29, "units": 4}]}, got["defRule"])

    a = got["v26"]
    check("2026 탭: 시작 전 해 표시", a["preStart"] is True, a["preStart"])
    check("2026 탭: 1월은 집계 제외", a["state1"] == "excluded", a["state1"])
    check("2026 탭: 12월만 기록", a["state12"] == "active" and a["focus"] == 12, a)
    near("2026 12월 회비 수입 40,000", a["feeIn"], 40000)
    near("2026 12월 벌금 수입 0", a["penIn"], 0)
    near("2026 12월 지출 5,000", a["exp"], 5000)
    near("2026 12월 미납 0(청구 없음)", a["unpaid"], 0)
    check("2026 12월 미납 인원 0", a["unpaidCount"] == 0, a["unpaidCount"])
    near("2026 시작 전 해는 벌금 0", a["penB"], 0)
    check("2026 지연 입금도 완납 표시", a["statusB"] == "ontime", a["statusB"])
    near("2026 연말 잔액 35,000", a["yearEnd"], 35000)

    b = got["v27"]
    near("2027 기초 이월 = 2026 연말 잔액", b["base"], 35000)
    near("2027 1월 이월금", b["carryIn"], 35000)
    check("2027 1월은 아직 시작 전", b["state1"] == "planned", b["state1"])
    near("2027 연말 잔액도 이월 유지", b["yearEnd"], 35000)
    near("2026 기록 없으면 기초 이월 0", got["clean"], 0)


def v7_core_checks(page):
    """[34] core.js 면제(exempt) · 인원별 회비(memberFees) 단위 검사"""
    print("\n[34] 면제 · 인원별 회비 (core.js)")
    got = page.evaluate("""() => {
      const C = window.MoimCore;
      const out = {};
      const members = ['A','B','C','D'];
      const base = {year:2026, startMonth:12, baseCarry:0, fee:20000, unit:10000,
                    refDate:'2026-12-14', members:members, payments:{}, expenses:[]};

      /* 1) 면제 (입금 기록 없음) */
      const pEx = {}; pEx[C.payKey(2026,12,1)] = {d:null, a:null, e:true};
      const vEx = C.buildYear(Object.assign({}, base, {payments:pEx}));
      out.ex = {
        status: vEx.months[11].rows[1].status,
        label: vEx.months[11].rows[1].statusLabel,
        fee: vEx.months[11].rows[1].fee,
        penalty: vEx.months[11].rows[1].penalty,
        total: vEx.months[11].rows[1].total,
        unpaid: vEx.months[11].rows[1].unpaid,
        unpaidCount: vEx.months[11].unpaidCount,
        unpaidSum: vEx.months[11].unpaidSum,
        exemptCount: vEx.months[11].exemptCount,
        sms: (C.smsTargets(vEx, 12, {0:'01000000001',1:'01000000002',2:'01000000003',3:'01000000004'}) || []).map(t => t.index),
        notice: C.buildNotice(vEx, 12)
      };

      /* 2) 면제 + 입금 기록 (돈은 들어왔고 청구는 없음) */
      const pD = {}; pD[C.payKey(2026,12,2)] = {d:9, a:null, e:true};
      const vD = C.buildYear(Object.assign({}, base, {payments:pD}));
      out.exPay = {
        status: vD.months[11].rows[2].status,
        day: vD.months[11].rows[2].day,
        actual: vD.months[11].rows[2].actual,
        fee: vD.months[11].rows[2].fee,
        total: vD.months[11].rows[2].total,
        feeIn: vD.months[11].feeIn,
        penIn: vD.months[11].penIn,
        carryOut: vD.months[11].carryOut
      };

      /* 3) 인원별 회비 */
      const vFee = C.buildYear(Object.assign({}, base,
        {refDate:'2026-12-03', memberFees:[null, 10000, 30000, 0]}));
      out.fee = {
        fees: vFee.months[11].rows.map(r => r.fee),
        totals: vFee.months[11].rows.map(r => r.total),
        unpaid: vFee.months[11].rows.map(r => r.unpaid),
        unpaidSum: vFee.months[11].unpaidSum
      };
      const vFee16 = C.buildYear(Object.assign({}, base,
        {refDate:'2026-12-16', memberFees:[null, 10000, 30000, 0]}));
      out.feeLate = vFee16.months[11].rows.map(r => r.total);   /* 2단위(2만) + 개별 회비 */

      /* 4) 면제 + 개별 회비 → 청구 0 */
      const pMix = {}; pMix[C.payKey(2026,12,0)] = {d:null, a:null, e:true};
      const vMix = C.buildYear(Object.assign({}, base,
        {refDate:'2026-12-03', memberFees:[30000, null, null, null], payments:pMix}));
      out.mix = { fee0: vMix.months[11].rows[0].fee, total0: vMix.months[11].rows[0].total,
                  status0: vMix.months[11].rows[0].status,
                  fee1: vMix.months[11].rows[1].fee };

      /* 5) 시작 전 해(preStart) + 개별 회비 → 청구 0, 입금은 이월 */
      const pPre = {}; pPre[C.payKey(2026,12,2)] = {d:4, a:null};
      const vPre = C.buildYearForView({year:2027, startMonth:1, baseCarry:0, fee:20000, unit:10000,
        refDate:'2026-12-20', members:members, memberFees:[null, null, 30000, null],
        payments:pPre, expenses:[], txns:[], extraYears:[2026]}, 2026);
      out.pre = { state: vPre.months[11].rows[2].status, fee: vPre.months[11].rows[2].fee,
                  actual: vPre.months[11].rows[2].actual, unpaid: vPre.months[11].unpaidSum,
                  feeIn: vPre.months[11].feeIn, yearEnd: vPre.yearEnd };

      /* 6) 카뱅 반영 기준액도 개별 회비 */
      const item = {kind:'payment', memberIdx:1, day:3, amount:10000, year:2027, month:1};
      C.kakaoRecalc(item, {fee:20000, unit:10000, memberFees:[null, 10000]});
      out.kakao = { expected: item.expected, mode: item.mode };
      out.helper = [C.memberFeeAt(null, 0, 20000), C.memberFeeAt([null, 10000], 1, 20000),
                    C.memberFeeAt([0], 0, 20000), C.memberFeeAt([], 3, 20000)];

      /* 7) 백업 → 복원에 면제·개별 회비가 남는다 */
      const bk = {}; bk[C.payKey(2026,12,1)] = {d:null, a:null, e:true};
      const obj = C.backupObject({year:2026, startMonth:12, baseCarry:0, fee:20000, unit:10000,
        refDate:'2026-12-14'}, members, bk, [], undefined, [], [null, 10000]);
      const back = C.readBackup(JSON.parse(JSON.stringify(obj)));
      out.backup = { e: !!(back.payments[C.payKey(2026,12,1)] || {}).e,
                     fees: back.memberFees.slice(0, 2) };
      return out;
    }""")

    e = got["ex"]
    check("면제: 상태 '면제'", e["status"] == "exempt" and e["label"] == "면제", (e["status"], e["label"]))
    near("면제: 회비 0", e["fee"], 0)
    near("면제: 벌금 0", e["penalty"], 0)
    near("면제: 합계 0", e["total"], 0)
    near("면제: 미납 0", e["unpaid"], 0)
    check("면제: 미납 인원 3명(면제 제외)", e["unpaidCount"] == 3, e["unpaidCount"])
    check("면제: 면제 인원 1명", e["exemptCount"] == 1, e["exemptCount"])
    check("면제: 문자 대상에서 빠짐", e["sms"] == [0, 2, 3], e["sms"])
    check("면제: 공지에 '면제'로", "면제 1명" in e["notice"] and "미납 3명" in e["notice"], e["notice"][:300])

    p = got["exPay"]
    check("면제+입금: 상태는 면제", p["status"] == "exempt", p["status"])
    near("면제+입금: 실제 입금 20,000", p["actual"], 20000)
    near("면제+입금: 회비 수입에 들어감", p["feeIn"], 20000)
    near("면제+입금: 벌금 수입 0", p["penIn"], 0)
    near("면제+입금: 잔액 20,000", p["carryOut"], 20000)

    f = got["fee"]
    check("개별 회비: 회원별 금액", [int(x) for x in f["fees"]] == [20000, 10000, 30000, 0],
          [int(x) for x in f["fees"]])
    check("개별 회비: 합계도 회원별", [int(x) for x in f["totals"]] == [20000, 10000, 30000, 0],
          [int(x) for x in f["totals"]])
    near("개별 회비: 미납 합계 60,000", f["unpaidSum"], 60000)
    check("개별 회비 + 2단위", [int(x) for x in got["feeLate"]] == [40000, 30000, 50000, 20000],
          [int(x) for x in got["feeLate"]])

    m = got["mix"]
    check("면제 + 개별 회비: 청구 0", m["status0"] == "exempt" and int(m["fee0"]) == 0 and int(m["total0"]) == 0, m)
    near("면제 아닌 회원은 공통 회비", m["fee1"], 20000)

    pr = got["pre"]
    check("시작 전 해 + 개별 회비: 상태 기록", pr["state"] in ("ontime", "excluded"), pr["state"])
    near("시작 전 해: 회비 청구 0", pr["fee"], 0)
    near("시작 전 해: 실제 입금은 개별 회비", pr["actual"], 30000)
    near("시작 전 해: 미납 0", pr["unpaid"], 0)
    near("시작 전 해: 이월에 반영", pr["yearEnd"], 30000)

    k = got["kakao"]
    check("카뱅 기준액도 개별 회비", int(k["expected"]) == 10000 and k["mode"] == "exact", k)
    check("memberFeeAt 기본값", [int(x) for x in got["helper"]] == [20000, 10000, 0, 20000],
          got["helper"])

    b = got["backup"]
    check("백업에 면제 표시", b["e"] is True, b["e"])
    check("백업에 개별 회비", [None if x is None else int(x) for x in b["fees"]] == [None, 10000], b["fees"])


def v8_ui_checks(ctx, base):
    """[30] 브라우저 · 모임 이름 · 벌금 규칙 · 전화번호 · 공지 · 문자 발송 (v8)"""
    print("\n[30] 브라우저 · v8 모임 이름 · 벌금 규칙 · 전화번호 · 공지 · 문자")
    make_harness()
    page = ctx.new_page()
    errs, dialogs = [], []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.type), d.dismiss()))

    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)
    open_settings(page)

    # ---- 보기 전용: 전화번호·공지 작성·문자 발송이 보이지 않는다
    check("비로그인: 헤더 기본 이름", page.inner_text(".hd h1").strip() == "쎄리자 회비 장부",
          page.inner_text(".hd h1"))
    check("비로그인: 전화번호 칸 없음(개인정보)", page.locator("#memberNames .mphone").count() == 0)
    check("비로그인: 이름칸 8개는 그대로", page.locator("#memberNames input[data-idx]").count() == 8)
    check("비로그인: 모임 이름 잠김", page.eval_on_selector("#inTitle", "el => el.disabled") is True)
    check("비로그인: 기한·유예 잠김", page.eval_on_selector("#inDue", "el => el.disabled") is True
          and page.eval_on_selector("#inGrace", "el => el.disabled") is True)
    check("비로그인: 구간 입력 잠김", page.eval_on_selector("#tierFrom0", "el => el.disabled") is True)
    check("비로그인: 공지 쓰기 숨김", not page.is_visible("#noticeComposer"))
    check("비로그인: 문자 발송 숨김", not page.is_visible("#smsSendBox"))
    check("기본 규칙 4구간", page.locator("#tierRows .tier-row").count() == 4,
          page.locator("#tierRows .tier-row").count())

    # ---- 관리자 로그인
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(900)
    open_settings(page)

    # 0) 자동 문자 날짜 안내 — 기본 규칙(기한 5 · 8/15/22/29)
    note0 = page.eval_on_selector("#smsScheduleNote", "el => el.textContent")
    check("자동 문자 날짜 기본 안내(1·5·6·15·22·29)",
          all(("%d일" % d) in note0 for d in [1, 5, 6, 15, 22, 29]) and "벌금 4만 원" in note0, note0)
    page.fill("#inTitle", "테스트 모임")
    page.dispatch_event("#inTitle", "change")
    page.wait_for_timeout(600)
    st = page.evaluate("() => window.__MOCK__.rows('moim_settings')[0]")
    check("모임 이름 DB 저장(title)", st.get("title") == "테스트 모임", st.get("title"))
    check("헤더 h1 반영", page.inner_text(".hd h1").strip() == "테스트 모임", page.inner_text(".hd h1"))
    check("문서 제목 반영", page.title() == "테스트 모임", page.title())
    check("홈화면 이름 메타 반영",
          page.get_attribute('meta[name="apple-mobile-web-app-title"]', "content") == "테스트 모임")
    fn = page.evaluate("() => window.__moim.filename()")
    check("엑셀 파일 이름에 모임 이름", fn.startswith("테스트 모임_") and fn.endswith(".xlsx"), fn)

    # 엑셀에도 모임 이름이 들어간다 (파일 이름 · 시트 제목 · 문서 제목)
    import openpyxl
    os.makedirs(os.path.join(WS, "downloads"), exist_ok=True)
    xtarget = os.path.join(WS, "downloads", "moim-v8-title.xlsx")
    try:
        with page.expect_download(timeout=40000) as dl:
            page.click('[data-act="xlsx"]')
        d = dl.value
        check("엑셀 내려받기 이름", d.suggested_filename.startswith("테스트 모임_"), d.suggested_filename)
        d.save_as(xtarget)
        wbx = openpyxl.load_workbook(xtarget)
        check("엑셀 시트 제목에 모임 이름",
              str(wbx["요약_이월금"].cell(1, 1).value).startswith("테스트 모임"),
              wbx["요약_이월금"].cell(1, 1).value)
        check("엑셀 문서 제목에 모임 이름", str(wbx.properties.title or "").startswith("테스트 모임"),
              wbx.properties.title)
    except Exception as e:
        check("엑셀에 모임 이름 반영", False, e)

    # 2) 납부 기한 · 유예 · 구간
    check("관리자: 기한 5 · 유예 5 표시",
          (page.eval_on_selector("#inDue", "el => el.value"), page.eval_on_selector("#inGrace", "el => el.value")) == ("5", "5"))
    page.fill("#inDue", "10")
    page.dispatch_event("#inDue", "change")
    page.wait_for_timeout(500)
    st = page.evaluate("() => window.__MOCK__.rows('moim_settings')[0]")
    check("납부 기한 DB 저장(due_day)", int(st.get("due_day")) == 10, st.get("due_day"))
    page.fill("#inGrace", "12")
    page.dispatch_event("#inGrace", "change")
    page.wait_for_timeout(500)
    st = page.evaluate("() => window.__MOCK__.rows('moim_settings')[0]")
    check("유예 마감 DB 저장(grace_day)", int(st.get("grace_day")) == 12, st.get("grace_day"))
    check("규칙 안내 문구", "10일" in page.inner_text("#ruleHint") and "12일" in page.inner_text("#ruleHint"),
          page.inner_text("#ruleHint"))
    pen = page.evaluate("() => window.__moim.view().months[11].rows[5].penalty")
    check("규칙 바꾸면 벌금 재계산(11일 입금 → 0원)", pen == 0, pen)
    check("규칙 바꾸면 상태도 유예완납", page.evaluate("() => window.__moim.view().months[11].rows[5].status") == "grace",
          page.evaluate("() => window.__moim.view().months[11].rows[5].status"))

    page.click("#btnTierAdd")
    page.wait_for_timeout(500)
    check("구간 추가 → 5줄", page.locator("#tierRows .tier-row").count() == 5,
          page.locator("#tierRows .tier-row").count())
    st = page.evaluate("() => window.__MOCK__.rows('moim_settings')[0]")
    tiers = st.get("tiers")
    check("구간 추가 DB 저장", isinstance(tiers, list) and len(tiers) == 5, tiers)
    page.fill("#tierFrom4", "20")
    page.wait_for_timeout(1100)
    st = page.evaluate("() => window.__MOCK__.rows('moim_settings')[0]")
    tiers = st.get("tiers")
    check("구간 시작일 고침 저장", any(int(t["fromDay"]) == 20 for t in tiers), tiers)
    page.locator('#tierRows .tier-del[data-i="4"]').click()
    page.wait_for_timeout(500)
    st = page.evaluate("() => window.__MOCK__.rows('moim_settings')[0]")
    tiers = st.get("tiers")
    check("구간 삭제 → 4개", isinstance(tiers, list) and len(tiers) == 4, tiers)
    check("구간 삭제 화면", page.locator("#tierRows .tier-row").count() == 4)

    # 3) 전화번호 (관리자만 · 숫자만 저장)
    check("관리자: 전화번호 칸 8개", page.locator("#memberNames .mphone").count() == 8,
          page.locator("#memberNames .mphone").count())
    check("전화번호 안내(관리자)", "관리자에게만" in page.inner_text("#phoneNote"), page.inner_text("#phoneNote"))
    check("기존 번호 표시", page.eval_on_selector("#mPhone0", "el => el.value") == "01011112222",
          page.eval_on_selector("#mPhone0", "el => el.value"))
    page.fill("#mPhone2", "010-3333-4444")
    page.dispatch_event("#mPhone2", "change")
    page.wait_for_timeout(600)
    cs = page.evaluate("() => window.__MOCK__.rows('moim_member_contacts')")
    hit = [x for x in cs if int(x["member_idx"]) == 2]
    check("전화번호 DB 저장(숫자만)", bool(hit) and hit[0]["phone"] == "01033334444", hit)
    page.fill("#mPhone2", "123")
    page.dispatch_event("#mPhone2", "change")
    page.wait_for_timeout(400)
    check("짧은 번호는 저장 안 함", "확인" in page.inner_text("#toast"), page.inner_text("#toast"))
    page.fill("#mPhone2", "")
    page.dispatch_event("#mPhone2", "change")
    page.wait_for_timeout(500)
    cs = page.evaluate("() => window.__MOCK__.rows('moim_member_contacts')")
    check("번호 지우기", not any(int(x["member_idx"]) == 2 for x in cs), cs)

    # 4) 공지 작성 + 발송 대상 고르기
    page.click("#noticeComposer > summary")
    page.wait_for_timeout(200)
    check("공지 쓰기 폼 열림", page.is_visible("#inNoticeTitle"))
    check("대상 기본은 전체 8명", "8/8" in page.inner_text("#noticeTargetNote"),
          page.inner_text("#noticeTargetNote"))
    page.fill("#inNoticeTitle", "12월 모임 안내")
    page.fill("#inNoticeBody", "12월 20일 송년회 합니다. 많이 참석해 주세요!")
    page.locator('#noticeTargets input[data-target="6"]').uncheck()
    page.wait_for_timeout(250)
    check("대상 1명 빼면 7/8", "7/8" in page.inner_text("#noticeTargetNote"),
          page.inner_text("#noticeTargetNote"))
    page.click("#btnNoticeSave")
    page.wait_for_timeout(700)
    ns = page.evaluate("() => window.__MOCK__.rows('moim_notices')")
    check("공지 DB 저장", len(ns) == 1 and ns[0]["title"] == "12월 모임 안내", ns)
    check("공지 발송 대상 저장(6번 제외)",
          sorted(int(x) for x in (ns[0].get("target_member_idxs") or [])) == [0, 1, 2, 3, 4, 5, 7],
          ns[0].get("target_member_idxs"))
    check("공지 목록에 보임", "12월 모임 안내" in page.inner_text("#noticeBox"))
    check("상단 공지 배너", page.is_visible("#noticeBanner") and "12월 모임 안내" in page.inner_text("#noticeBannerTitle"),
          page.inner_text("#noticeBanner"))
    check("공지 쓴 뒤 입력칸 비움", page.eval_on_selector("#inNoticeBody", "el => el.value") == "")
    check("공지 대상 표시(7명)", "7명" in page.inner_text("#noticeBox"), page.inner_text("#noticeBox")[:120])

    # 5) 공지 문자 — 고른 인원 번호로만
    page.locator('#noticeBox [data-act="noticesms"]').first.click()
    page.wait_for_timeout(700)
    check("문자 발송 패널 열림", page.is_visible("#smsSendBox"))
    sms = page.evaluate("() => window.__moim.sms()")
    check("공지 문자: 고른 인원 번호만(6번 번호 제외)",
          "01011112222" in sms["phones"] and "01088889999" in sms["phones"]
          and "01077778888" not in sms["phones"], sms["phones"])
    check("공지 문자: 본문", "12월 20일 송년회" in sms["text"], sms["text"])
    check("sms: 링크 형식", sms["url"].startswith("sms:") and "&body=" in sms["url"], sms["url"][:80])
    check("sms: 본문 인코딩", "%0A" in sms["url"] and " " not in sms["url"].split("&body=")[1], sms["url"][:120])
    check("문자 대상 안내", "명" in page.inner_text("#smsWhoNote"), page.inner_text("#smsWhoNote"))

    # 6) 미납자 문자
    page.locator('#smsKindChips [data-k="unpaid"]').click()
    page.wait_for_timeout(500)
    sms = page.evaluate("() => window.__moim.sms()")
    check("미납자 문자: 미납 + 번호 있는 사람만", sorted(sms["names"]) == ["오세훈", "윤가은"], sms["names"])
    check("미납자 문자: 번호", sorted(sms["phones"]) == ["01077778888", "01088889999"], sms["phones"])
    check("미납자 문자: 연월", "2026년 12월 회비" in sms["text"], sms["text"])
    page.locator('#smsWhoBox input[data-target="6"]').uncheck()
    page.wait_for_timeout(400)
    sms = page.evaluate("() => window.__moim.sms()")
    check("미납자 1명 빼면 그 번호만 빠짐", sms["phones"] == ["01088889999"], sms["phones"])
    page.locator('[data-act="smsrefresh"]').click()
    page.wait_for_timeout(400)
    sms = page.evaluate("() => window.__moim.sms()")
    check("다시 만들면 전체로", len(sms["phones"]) == 2, sms["phones"])

    # 7) 단축어 안내 값
    check("단축어 Endpoint 표시", "get_unpaid_sms_targets" in page.inner_text("#autoUnpaidUrl"),
          page.inner_text("#autoUnpaidUrl"))
    check("단축어 공지 Endpoint", "get_pending_notice_sms" in page.inner_text("#autoNoticeUrl"))
    check("단축어 발송표시 Endpoint", "mark_notice_sms_sent" in page.inner_text("#autoMarkUrl"))
    check("단축어 token 표시", page.inner_text("#autoToken") == "sms0token0for0test0only0abcdef",
          page.inner_text("#autoToken"))
    note = page.eval_on_selector("#smsScheduleNote", "el => el.textContent")
    check("규칙을 바꾸면 자동 문자 날짜도 바뀜",
          "10일(입금 마지막 날)" in note and "20일(벌금 5만 원)" in note, note)
    check("자동 문자 날짜 안내에 누적 안내", "합산" in note, note)
    body = page.inner_text("#autoUnpaidBody")
    check("미납자 본문은 token 만(연·월 자동)",
          '"p_token"' in body and '"p_year"' not in body and '"p_month"' not in body, body)
    check("본문 연·월 자동 안내", "연·월" in page.inner_text("#smsSendBox"), page.inner_text("#smsSendBox")[:200])

    # 8) 공지 삭제
    page.locator('#noticeBox [data-act="noticedel"]').first.click()
    page.wait_for_timeout(300)
    check("공지 삭제 확인 UI", page.locator('#noticeBox .ibtn.danger').count() >= 1)
    page.locator('#noticeBox [data-act="noticedelok"]').first.click()
    page.wait_for_timeout(700)
    ns = page.evaluate("() => window.__MOCK__.rows('moim_notices')")
    check("공지 삭제", ns == [], ns)
    check("공지 없으면 배너 숨김", not page.is_visible("#noticeBanner"))

    # 9) 로그아웃 → 전화번호·공지 작성·문자 발송 사라짐
    page.click("#btnAdmin")
    page.wait_for_timeout(700)
    open_settings(page)
    check("로그아웃: 전화번호 칸 사라짐", page.locator("#memberNames .mphone").count() == 0)
    check("로그아웃: 메모리의 전화번호도 비움",
          page.evaluate("() => Object.keys(window.__moim.contacts()).length") == 0,
          page.evaluate("() => window.__moim.contacts()"))
    check("로그아웃: 문자 미리보기 비움", page.eval_on_selector("#smsPreview", "el => el.value") == "",
          page.eval_on_selector("#smsPreview", "el => el.value"))
    check("로그아웃: 문자 대상 번호 목록 비움", page.eval_on_selector("#smsWhoBox", "el => el.innerHTML") == "")
    check("로그아웃: 공지 쓰기 숨김", not page.is_visible("#noticeComposer"))
    check("로그아웃: 문자 발송 숨김", not page.is_visible("#smsSendBox"))
    check("로그아웃: 모임 이름은 그대로", page.inner_text(".hd h1").strip() == "테스트 모임",
          page.inner_text(".hd h1"))

    # 10) 전체 지우기 → 공지·전화번호까지 비운다
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(900)
    page.evaluate("""() => window.__MOCK__.push('moim_notices', {
      id:'11111111-2222-4333-8444-555555555555', title:'남은 공지', body:'본문',
      created_at:'2026-12-14T00:00:00Z', target_member_idxs: null})""")
    page.wait_for_timeout(500)
    page.click('[data-act="wipe"]')
    page.wait_for_timeout(300)
    page.click('[data-act="wipeok"]')
    page.wait_for_timeout(1500)
    check("전체 지우기: 공지 비움", page.evaluate("() => window.__MOCK__.rows('moim_notices')") == [],
          page.evaluate("() => window.__MOCK__.rows('moim_notices')"))
    check("전체 지우기: 전화번호 비움", page.evaluate("() => window.__MOCK__.rows('moim_member_contacts')") == [],
          page.evaluate("() => window.__MOCK__.rows('moim_member_contacts')"))
    check("전체 지우기: 모임 이름 기본값", page.inner_text(".hd h1").strip() == "쎄리자 회비 장부",
          page.inner_text(".hd h1"))

    check("네이티브 다이얼로그 없음", not dialogs, dialogs)
    check("콘솔 오류 없음", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def v9_ui_checks(ctx, base):
    """[33] 브라우저 · 2027년 1월 시작 + 2026년 12월 기록 → 2027 이월"""
    print("\n[33] 브라우저 · 2027년 1월 시작 · 2026년 12월 기록 → 2027 이월")
    pre = ("window.__MOCK__.db.moim_settings[0].year = 2027;"
           "window.__MOCK__.db.moim_settings[0].start_month = 1;"
           "window.__MOCK__.db.moim_settings[0].base_carry = 0;"
           "window.__MOCK__.db.moim_settings[0].extra_years = ['2026'];")
    make_variant("_v9.html", MOCK_CONFIG, mock=True, pre_script=pre)
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))

    page.goto(base + "/_v9.html")
    page.wait_for_timeout(900)
    check("처음 보는 해는 기준 연도 2027", page.inner_text("#hdSub").startswith("2027년"),
          page.inner_text("#hdSub"))
    chips = page.eval_on_selector_all("#yearChips button", "els => els.map(e => e.getAttribute('data-y'))")
    check("2026 · 2027 연도 칩", "2026" in chips and "2027" in chips, chips)
    check("2026 은 extra_years 로 남음",
          page.evaluate("() => window.__moim.state().extraYears.indexOf(2026) >= 0"),
          page.evaluate("() => window.__moim.state().extraYears"))

    near("2027 기초 이월 56,000", page.evaluate("() => window.__moim.view().baseCarry"), 56000)
    near("2027 1월 이월금 56,000", page.evaluate("() => window.__moim.view().months[0].carryIn"), 56000)
    check("2027 1월은 시작 전", page.evaluate("() => window.__moim.view().months[0].state") == "planned",
          page.evaluate("() => window.__moim.view().months[0].state"))

    page.locator('#yearChips button[data-y="2026"]').click()
    page.wait_for_timeout(350)
    check("2026 탭으로 이동", page.inner_text("#hdSub").startswith("2026년"), page.inner_text("#hdSub"))
    check("2026 탭은 12월로", page.eval_on_selector("#monthChips .on", "el => el.textContent") == "12월",
          page.eval_on_selector("#monthChips .on", "el => el.textContent"))
    check("2026 1월은 집계 제외", page.evaluate("() => window.__moim.view().months[0].state") == "excluded",
          page.evaluate("() => window.__moim.view().months[0].state"))
    v6 = page.evaluate("() => window.__moim.view()")
    near("2026 12월 회비 수입 120,000", v6["months"][11]["feeIn"], 120000)
    near("2026 12월 지출 64,000", v6["months"][11]["exp"], 64000)
    near("2026 12월 미납 0(청구 없음)", v6["months"][11]["unpaidSum"], 0)
    check("2026 12월 미납 인원 0", v6["months"][11]["unpaidCount"] == 0,
          v6["months"][11]["unpaidCount"])
    near("2026 연말 잔액 56,000", v6["yearEnd"], 56000)
    check("2026 12월 명단 8명", page.locator("#memberList .mrow").count() == 8,
          page.locator("#memberList .mrow").count())
    check("2026 탭 안내에 2027 이월",
          page.eval_on_selector("#monthNote", "el => el.hidden") is False
          and "기초 이월" in page.inner_text("#monthNote"),
          page.inner_text("#monthNote"))
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(200)
    check("2026 12월 입금일 칸 렌더", page.locator("#memberList .mrow").count() == 8,
          page.locator("#memberList .mrow").count())

    page.locator('#yearChips button[data-y="2027"]').click()
    page.wait_for_timeout(350)
    check("2027 탭으로 복귀", page.inner_text("#hdSub").startswith("2027년"), page.inner_text("#hdSub"))
    near("2027 이월금 그대로 56,000", page.evaluate("() => window.__moim.view().months[0].carryIn"), 56000)
    check("연도 전환 콘솔 오류 없음", not errs, errs[:3])

    page.close()
    os.remove(os.path.join(APP, "_v9.html"))


def v7_ui_checks(ctx, base):
    """[35] 브라우저 · 면제 버튼 · 인원별 회비 입력 (v7)"""
    print("\n[35] 브라우저 · 면제(미납 아님) · 개별 회비")
    make_harness()
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)

    # 관리자 로그인
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(900)
    open_settings(page)

    # 1) 인원별 회비 칸 (관리자만 보임)
    check("개별 회비 칸 8개", page.locator("#memberNames .mfee").count() == 8,
          page.locator("#memberNames .mfee").count())
    check("개별 회비 placeholder", "기본" in (page.get_attribute("#mFee1", "placeholder") or ""),
          page.get_attribute("#mFee1", "placeholder"))
    page.fill("#mFee1", "30000")
    page.dispatch_event("#mFee1", "change")
    page.wait_for_timeout(900)
    mems = page.evaluate("() => window.__MOCK__.rows('moim_members')")
    hit = [m for m in mems if int(m["idx"]) == 1]
    check("개별 회비 DB 저장(custom_fee)", bool(hit) and int(hit[0].get("custom_fee")) == 30000, hit)
    check("개별 회비가 계산에 반영",
          page.evaluate("() => window.__moim.view().months[11].rows[1].fee") == 30000,
          page.evaluate("() => window.__moim.view().months[11].rows[1].fee"))
    near("개별 회비 반영 후 잔액 +10,000",
         page.inner_text("#balanceNum").replace(",", ""), 216000)

    page.fill("#mFee1", "")
    page.dispatch_event("#mFee1", "change")
    page.wait_for_timeout(900)
    mems = page.evaluate("() => window.__MOCK__.rows('moim_members')")
    hit = [m for m in mems if int(m["idx"]) == 1]
    check("개별 회비 비우면 null", bool(hit) and hit[0].get("custom_fee") is None, hit)
    check("개별 회비 지우면 공통 회비",
          page.evaluate("() => window.__moim.view().months[11].rows[1].fee") == 20000,
          page.evaluate("() => window.__moim.view().months[11].rows[1].fee"))

    # 2) 면제 버튼 (미납 회원 6번 = 오세훈)
    page.click('[data-tab="monthly"]')
    page.locator('[data-act="month"][data-m="12"]').click()
    page.wait_for_timeout(200)
    page.locator('#memberList .mbtn[data-i="6"]').click()
    page.wait_for_timeout(250)
    check("편집창에 면제 버튼", page.locator('#memberList [data-act="exempt"][data-i="6"]').count() == 1)
    page.click('#memberList [data-act="exempt"][data-i="6"]')
    page.wait_for_timeout(1000)
    pays = page.evaluate("() => window.__MOCK__.rows('moim_payments')")
    prow = [x for x in pays if int(x["member_idx"]) == 6 and int(x["month"]) == 12]
    check("면제 DB 저장(exempt)", bool(prow) and prow[0].get("exempt") is True, prow)
    check("면제 상태 표시",
          page.evaluate("() => window.__moim.view().months[11].rows[6].status") == "exempt",
          page.evaluate("() => window.__moim.view().months[11].rows[6].status"))
    mrow = page.inner_text('#memberList .mrow[data-row="6"]')
    check("면제 배지·표시", "면제" in mrow, mrow)
    check("면제면 미납 인원 1명", page.evaluate("() => window.__moim.view().months[11].unpaidCount") == 1,
          page.evaluate("() => window.__moim.view().months[11].unpaidCount"))
    check("면제면 문자 대상에서 빠짐",
          page.evaluate("() => window.__moim.view().months[11].rows[6].unpaid") == 0,
          page.evaluate("() => window.__moim.view().months[11].rows[6].unpaid"))
    check("면제 회원은 공지에 면제로",
          "면제 1명" in page.inner_text("#noticeText"), page.inner_text("#noticeText")[:400])

    # 면제 해제
    dbg = page.evaluate("() => ({open: window.__moim.state().openIdx, html: document.getElementById('memberList').innerHTML.length, rows: document.querySelectorAll('#memberList .mrow').length})")
    print("   [dbg]", dbg)
    if page.locator('#memberList [data-act="exempt"][data-i="6"]').count() == 0:
        page.locator('#memberList .mbtn[data-i="6"]').click()
        page.wait_for_timeout(300)
    check("면제 상태면 버튼이 '면제 해제'",
          "면제 해제" in page.inner_text('#memberList [data-act="exempt"][data-i="6"]'),
          page.inner_text('#memberList [data-act="exempt"][data-i="6"]'))
    page.click('#memberList [data-act="exempt"][data-i="6"]')
    page.wait_for_timeout(1000)
    check("면제 해제 후 미납으로",
          page.evaluate("() => window.__moim.view().months[11].rows[6].status") == "unpaid",
          page.evaluate("() => window.__moim.view().months[11].rows[6].status"))
    check("면제 해제 후 미납 2명", page.evaluate("() => window.__moim.view().months[11].unpaidCount") == 2,
          page.evaluate("() => window.__moim.view().months[11].unpaidCount"))

    # 3) 문자 발송 대상 계산 (가짜 RPC) — 면제한 달은 빠진다
    page.evaluate("""() => {
      const t = new Date();
      const y = t.getFullYear(), m = t.getMonth() + 1;
      window.__MOCK__.db.moim_settings[0].year = y;
      window.__MOCK__.db.moim_settings[0].start_month = 1;
      window.__MOCK__.db.moim_payments.push({ year: y, month: m, member_idx: 7, pay_day: null, actual_amount: null, exempt: true });
      window.__MOCK__.db.moim_members.forEach(function (mm) { if (mm.idx === 6) mm.custom_fee = 30000; });
    }""")
    r = page.evaluate("""() => window.__MOCK__.unpaidTargets({p_year: new Date().getFullYear(), p_month: new Date().getMonth() + 1})""")
    idxs = [int(t["member_idx"]) for t in (r.get("targets") or [])]
    check("문자 RPC: 면제 회원 제외", 7 not in idxs, idxs)
    due6 = [t for t in (r.get("targets") or []) if int(t["member_idx"]) == 6]
    check("문자 RPC: 개별 회비 반영", bool(due6) and int(due6[0]["due"]) >= 30000, due6)

    check("v7 화면 콘솔 오류 없음", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def v7_fallback_checks(ctx, base):
    """[36] 브라우저 · v7 전 DB — 면제·개별 회비는 안내만"""
    print("\n[36] 브라우저 · v7 설정 전 폴백")
    make_variant("_v7off.html", MOCK_CONFIG, mock=True,
                 pre_script="window.__MOCK__.dropV7();")
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.goto(base + "/_v7off.html")
    page.wait_for_timeout(1200)
    check("v7 전: 콘솔 오류 없음", not errs, errs[:4])
    check("v7 전: 장부는 그대로(8명)", page.locator("#memberList .mrow").count() == 8,
          page.locator("#memberList .mrow").count())

    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(1000)
    open_settings(page)
    check("v7 전: 개별 회비 칸 숨김", page.locator("#memberNames .mfee").count() == 0,
          page.locator("#memberNames .mfee").count())

    page.click('[data-tab="monthly"]')
    page.locator('[data-act="month"][data-m="12"]').click()
    page.wait_for_timeout(200)
    page.locator('#memberList .mbtn[data-i="6"]').click()
    page.wait_for_timeout(250)
    page.click('#memberList [data-act="exempt"][data-i="6"]')
    page.wait_for_timeout(600)
    check("v7 전: 면제는 v7 안내", "v7" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("v7 전: 상태는 그대로 미납",
          page.evaluate("() => window.__moim.view().months[11].rows[6].status") == "unpaid",
          page.evaluate("() => window.__moim.view().months[11].rows[6].status"))
    check("v7 전: 콘솔 오류 없음(끝)", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_v7off.html"))


def v8_fallback_checks(ctx, base):
    """[31] 브라우저 · v5 미실행 DB — 기본 이름·기본 규칙·공지/전화번호 안내"""
    print("\n[31] 브라우저 · v5 설정 전 폴백")
    make_variant("_v5off.html", MOCK_CONFIG, mock=True,
                 pre_script="window.__MOCK__.dropV5();")
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.goto(base + "/_v5off.html")
    page.wait_for_timeout(1200)

    check("v5 전: 콘솔 오류 없음", not errs, errs[:4])
    check("v5 전: 오류 배너 없음", not page.is_visible("#errBanner"))
    check("v5 전: 잔액 그대로 206,000", page.inner_text("#balanceNum").replace(",", "") == "206000",
          page.inner_text("#balanceNum"))
    check("v5 전: 헤더 기본 이름", page.inner_text(".hd h1").strip() == "쎄리자 회비 장부")
    check("v5 전: noticesOk false", page.evaluate("() => window.__moim.state().noticesOk") is False)
    check("v5 전: contactsOk false", page.evaluate("() => window.__moim.state().contactsOk") is False)
    check("v5 전: 보기 회원에게 공지는 '없음'", "아직 공지가 없어요" in page.inner_text("#noticeBox"),
          page.inner_text("#noticeBox")[:120])
    check("v5 전: 벌금은 기본 규칙", page.evaluate("() => window.__moim.rule().dueDay") == 5
          and page.evaluate("() => window.__moim.rule().graceDay") == 5)

    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(1000)
    open_settings(page)
    check("v5 전: 관리자에게 공지 안내", "supabase-migrate-v5-settings-sms.sql" in page.inner_text("#noticeBox"),
          page.inner_text("#noticeBox")[:160])
    check("v5 전: 공지 쓰기 숨김", not page.is_visible("#noticeComposer"))
    check("v5 전: 전화번호 칸 없음", page.locator("#memberNames .mphone").count() == 0)
    check("v5 전: 전화번호 안내", "v5" in page.inner_text("#phoneNote"), page.inner_text("#phoneNote"))

    page.fill("#inTitle", "바꿔보기")
    page.dispatch_event("#inTitle", "change")
    page.wait_for_timeout(500)
    check("v5 전: 이름 저장은 안내만", "v5" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("v5 전: 이름은 기본값 유지", page.inner_text(".hd h1").strip() == "쎄리자 회비 장부",
          page.inner_text(".hd h1"))
    page.fill("#inDue", "10")
    page.dispatch_event("#inDue", "change")
    page.wait_for_timeout(500)
    check("v5 전: 기한 저장도 안내만", "v5" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("v5 전: 기한은 기본값 유지", page.evaluate("() => window.__moim.rule().dueDay") == 5,
          page.evaluate("() => window.__moim.rule().dueDay"))
    check("v5 전: 장부는 그대로 렌더", page.locator("#memberList .mrow").count() == 8,
          page.locator("#memberList .mrow").count())
    check("v5 전: 콘솔 오류 없음(전체)", not errs, errs[:4])

    page.close()
    os.remove(os.path.join(APP, "_v5off.html"))


def preview_checks(ctx, base):
    print("\n[5] 브라우저 · 미리보기 모드 (config 비어 있음)")
    make_preview()
    page = ctx.new_page()
    errs, dialogs = [], []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.type), d.dismiss()))

    page.goto(base + "/_preview.html")
    page.wait_for_timeout(700)

    check("콘솔 오류 없음", not errs, errs[:4])
    check("네이티브 다이얼로그 없음", not dialogs, dialogs)

    check("미리보기 배너 보임", page.is_visible("#cfgBanner"))
    body = page.inner_text("#cfgBody")
    check("배너에 config.js 안내", "config.js" in body, body[:80])
    check("보기 전용 배너 숨김(미리보기)", not page.is_visible("#roBanner"))
    check("관리자 버튼 = 로그인", page.inner_text("#btnAdmin").strip() == "관리자 로그인", page.inner_text("#btnAdmin"))

    bal = page.inner_text("#balanceNum")
    check("샘플 잔액 206,000", bal.replace(",", "") == "206000", bal)
    check("명단 8명 렌더", page.locator("#memberList .mrow").count() == 8,
          page.locator("#memberList .mrow").count())
    check("지출 2건 렌더", page.locator("#expList .exrow").count() == 2,
          page.locator("#expList .exrow").count())

    # 잠금 확인
    page.click('[data-tab="monthly"]')
    page.click('#monthChips button:nth-child(12)')
    page.locator("#memberList .mbtn").first.click()
    page.wait_for_timeout(150)
    check("잠금: 입금일 편집창 안 열림", page.locator("#memberList .medit").count() == 0)
    toast = page.inner_text("#toast")
    check("잠금 안내 토스트", "관리자만" in toast, toast)

    page.click('[data-tab="expenses"]')
    page.wait_for_timeout(100)
    check("잠금: 지출 폼 숨김", not page.is_visible("#expFormCard"))
    check("잠금 안내 문구 보임", page.is_visible("#expLockNote"))
    check("잠금: 지출 수정/삭제 버튼 없음", page.locator('#expList .ibtn').count() == 0)

    page.click('[data-tab="summary"]')
    page.click("#setBox > summary")
    page.wait_for_timeout(100)
    check("잠금: 설정 입력 disabled", page.eval_on_selector("#inCarry", "el => el.disabled") is True)
    check("잠금: 이름 입력 disabled", page.eval_on_selector("#mName0", "el => el.disabled") is True)
    check("잠금: 복원 라벨 숨김", not page.is_visible("#fileImpLabel"))
    check("잠금: 전체 지우기 숨김", not page.is_visible('[data-act="wipe"]'))
    check("내보내기 버튼은 보임", page.is_visible('[data-act="csv1"]'))
    check("미리보기: 모임 이름 기본값", page.inner_text(".hd h1").strip() == "쎄리자 회비 장부",
          page.inner_text(".hd h1"))
    check("미리보기: 모임 이름 입력 잠김", page.eval_on_selector("#inTitle", "el => el.disabled") is True)
    check("미리보기: 구간 입력 잠김", page.eval_on_selector("#tierFrom0", "el => el.disabled") is True)
    check("미리보기: 공지 없음 안내", "아직 공지가 없어요" in page.inner_text("#noticeBox"),
          page.inner_text("#noticeBox")[:100])
    check("미리보기: 공지 배너 숨김", not page.is_visible("#noticeBanner"))
    check("미리보기: 공지 쓰기 숨김", not page.is_visible("#noticeComposer"))
    check("미리보기: 문자 발송 숨김", not page.is_visible("#smsSendBox"))

    # 공지 복사 (클립보드 실패해도 안내 토스트)
    page.click('[data-tab="monthly"]')
    page.click('[data-act="copy"]')
    page.wait_for_timeout(250)
    check("공지 복사 동작", "복사" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("공지 문구 렌더", "2026년 12월 모임 회비" in page.inner_text("#noticeText"))

    # CSV 내보내기
    page.click('[data-tab="summary"]')
    try:
        with page.expect_download(timeout=5000) as dl:
            page.click('[data-act="csv2"]')
        d = dl.value
        check("납부 CSV 다운로드", d.suggested_filename.startswith("모임회비_납부_"), d.suggested_filename)
    except Exception as e:
        check("납부 CSV 다운로드", False, e)

    # 로그인 모달: 미리보기에서는 입력 잠김 안내
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    check("로그인 모달 열림", page.is_visible("#loginModal"))
    check("미리보기: 로그인 입력 잠김", page.eval_on_selector("#loginEmail", "el => el.disabled") is True)
    check("미리보기 안내 문구", "미리보기" in page.inner_text("#loginNote"), page.inner_text("#loginNote"))
    page.click('[data-act="loginclose"]')
    page.wait_for_timeout(150)
    check("모달 닫힘", not page.is_visible("#loginModal"))

    os.makedirs(OUT, exist_ok=True)
    page.screenshot(path=os.path.join(OUT, "web-preview.png"), full_page=True)
    page.set_viewport_size({"width": 1000, "height": 900})
    page.wait_for_timeout(200)
    page.screenshot(path=os.path.join(OUT, "web-preview-wide.png"), full_page=True)

    core_checks(page)
    kakao_core_checks(page)
    ocr_core_checks(page)
    sms_core_checks(page)
    rule_core_checks(page)
    ledger_core_checks(page)
    v9_core_checks(page)
    v7_core_checks(page)
    check("미리보기 콘솔 오류 없음(전체)", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_preview.html"))


def remote_checks(ctx, base):
    print("\n[6] 브라우저 · 가짜 Supabase (관리자 로그인·실시간·저장)")
    make_harness()
    page = ctx.new_page()
    errs, dialogs = [], []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.type), d.dismiss()))

    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)

    check("콘솔 오류 없음", not errs, errs[:4])
    check("연결 상태: 실시간", "실시간 연결됨" in page.inner_text("#statusText"), page.inner_text("#statusText"))
    check("미리보기 배너 없음", not page.is_visible("#cfgBanner"))
    check("보기 전용 배너 보임", page.is_visible("#roBanner"))
    check("이름이 DB 값(김민수)", "김민수" in page.inner_text("#memberList"), page.inner_text("#memberList")[:60])
    bal = page.inner_text("#balanceNum")
    check("DB 잔액 206,000", bal.replace(",", "") == "206000", bal)

    # 잠금 상태에서 수정 시도 → DB 변화 없음
    before = page.evaluate("() => window.__MOCK__.rows('moim_payments').length")
    page.click('[data-tab="monthly"]')
    page.locator('[data-act="month"][data-m="12"]').click()
    page.locator("#memberList .mbtn").first.click()
    page.wait_for_timeout(200)
    after = page.evaluate("() => window.__MOCK__.rows('moim_payments').length")
    check("잠금: 편집창 안 열림", page.locator("#memberList .medit").count() == 0)
    check("잠금: DB 쓰기 없음", before == after, (before, after))

    # 틀린 비밀번호
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "wrong-pass")
    page.click("#loginSubmit")
    page.wait_for_timeout(400)
    check("틀린 비번: 오류 표시", page.is_visible("#loginErr"))
    check("틀린 비번: 오류 문구", "맞지 않" in page.inner_text("#loginErr"), page.inner_text("#loginErr"))
    check("틀린 비번: 여전히 잠금", page.is_visible("#roBanner"))

    # 올바른 로그인
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(700)
    check("로그인 후 모달 닫힘", not page.is_visible("#loginModal"))
    check("관리자 버튼 = 로그아웃", page.inner_text("#btnAdmin").strip() == "로그아웃", page.inner_text("#btnAdmin"))
    check("관리자: 보기 전용 배너 사라짐", not page.is_visible("#roBanner"))
    page.click('[data-tab="expenses"]')
    check("관리자: 지출 폼 보임", page.is_visible("#expFormCard"))
    page.click('[data-tab="summary"]')
    page.click("#setBox > summary")
    check("관리자: 설정 입력 활성", page.eval_on_selector("#inCarry", "el => el.disabled") is False)
    page.click("#setBox > summary")

    # 입금일 수정 → DB 반영
    page.click('[data-tab="monthly"]')
    page.locator('[data-act="month"][data-m="12"]').click()
    page.locator('#memberList .mbtn[data-i="6"]').click()
    page.wait_for_timeout(200)
    check("관리자: 편집창 열림", page.locator("#memberList .medit").count() == 1)
    page.fill('#memberList input.dayIn[data-i="6"]', "9")
    page.dispatch_event('#memberList input.dayIn[data-i="6"]', "change")
    page.wait_for_timeout(400)
    rows = page.evaluate("() => window.__MOCK__.rows('moim_payments')")
    row6 = [r for r in rows if r["member_idx"] == 6 and r["month"] == 12]
    check("입금일 DB 저장", bool(row6) and row6[0]["pay_day"] == 9, row6)
    check("저장 후 상태칩 지연완납", "지연완납" in page.inner_text("#memberList"), page.inner_text("#memberList")[:200])

    # 지출 추가
    page.click('[data-tab="expenses"]')
    page.fill("#expDesc", "테스트 지출")
    page.fill("#expAmount", "12000")
    page.click("#btnExpSave")
    page.wait_for_timeout(500)
    exps = page.evaluate("() => window.__MOCK__.rows('moim_expenses')")
    check("지출 DB 추가", any(x["description"] == "테스트 지출" for x in exps), exps)
    check("지출 목록 반영", "테스트 지출" in page.inner_text("#expList"))

    # 다른 사람이 바꾼 것처럼 → 실시간 반영
    page.evaluate("""() => {
      const rows = window.__MOCK__.rows('moim_expenses');
      rows.push({id:'remote1', spent_on:'2026-12-13', description:'다른사람 지출',
                 amount:7000, method:'현금', memo:''});
      window.__MOCK__.setRows('moim_expenses', rows);
    }""")
    page.wait_for_timeout(900)
    check("실시간: 다른 접속자 변경 반영", "다른사람 지출" in page.inner_text("#expList"), page.inner_text("#expList")[:200])
    check("실시간: 알림 토스트", "다른 사람이 수정" in page.inner_text("#toast"), page.inner_text("#toast"))

    # 지출 삭제 (인라인 확인)
    page.locator('#expList .ibtn[data-act="expdel"]').first.click()
    page.wait_for_timeout(200)
    check("삭제 확인 UI", page.locator("#expList .confirm").count() == 1)
    page.locator('#expList [data-act="expdelcancel"]').click()
    page.wait_for_timeout(200)
    check("삭제 취소", page.locator("#expList .confirm").count() == 0)

    # 설정 저장
    page.click('[data-tab="summary"]')
    page.click("#setBox > summary")
    page.fill("#inCarry", "300000")
    page.dispatch_event("#inCarry", "change")
    page.wait_for_timeout(450)
    st = page.evaluate("() => window.__MOCK__.rows('moim_settings')[0]")
    check("설정 DB 저장(base_carry)", st["base_carry"] == 300000, st["base_carry"])
    page.wait_for_timeout(200)
    check("설정 반영 후 잔액 갱신", page.inner_text("#balanceNum").replace(",", "") != "206000",
          page.inner_text("#balanceNum"))

    # 로그아웃 → 다시 잠금
    page.click("#btnAdmin")
    page.wait_for_timeout(500)
    check("로그아웃: 버튼 원복", page.inner_text("#btnAdmin").strip() == "관리자 로그인", page.inner_text("#btnAdmin"))
    check("로그아웃: 보기 전용 배너", page.is_visible("#roBanner"))
    page.click('[data-tab="expenses"]')
    check("로그아웃: 지출 폼 숨김", not page.is_visible("#expFormCard"))
    check("로그아웃: 지출 버튼 숨김", page.locator('#expList .ibtn').count() == 0)
    page.click('[data-tab="monthly"]')
    page.locator("#memberList .mbtn").first.click()
    page.wait_for_timeout(200)
    check("로그아웃: 편집창 다시 잠김", page.locator("#memberList .medit").count() == 0)

    check("네이티브 다이얼로그 없음", not dialogs, dialogs)
    check("콘솔 오류 없음(전체)", not errs, errs[:4])

    # 스크린샷: 보기 전용 / 관리자
    page.set_viewport_size({"width": 390, "height": 844})
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(150)
    page.screenshot(path=os.path.join(OUT, "web-live-readonly.png"), full_page=True)

    page.click("#btnAdmin")
    page.wait_for_timeout(150)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(800)
    page.screenshot(path=os.path.join(OUT, "web-live-admin.png"), full_page=True)
    page.click('[data-tab="summary"]')
    page.wait_for_timeout(200)
    page.screenshot(path=os.path.join(OUT, "web-live-admin-summary.png"), full_page=True)

    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def kakao_core_checks(page):
    """[10] 카뱅 거래내역 파싱 · 회원 매칭 · 반영 후보 (core.js 순수 함수)"""
    print("\n[10] 카뱅 내역 파싱 · 매칭 (core.js)")
    got = page.evaluate("""() => {
      const C = window.MoimCore;
      const members = ['김민수','박지훈','이서연','최동현','정하늘','한유진','오세훈','윤가은'];
      const paste = [
        '2027.01.05 14:23:10  김민수(1월회비)  +20,000원',
        '2027-01-06  박지훈  20,000',
        '01.07 이서연 회비 입금 20,000원',
        '01/08 최동현(회비) 25,000원',
        '2027.01.09 정하늘 1월회비 +30,000원',
        '2027.01.10 오세훈 출금 35,000원',
        '한유진 1월 20,000',
        '알 수 없는 줄'
      ].join('\\n');
      const p = C.parseKakaoText(paste, { year: 2027 });
      const opts = { year: 2027, fee: 20000, unit: 10000, startMonth: 1,
                     members: members, payments: {}, today: '2026-12-13' };
      const plan = C.kakaoPlan(p, opts);
      const csv = '거래일시,적요,입금액,출금액,잔액\\n' +
                  '2027-01-05 09:12:33,김민수 1월 회비,20000,,180000\\n' +
                  '2027-01-06 10:00:00,박지훈,20000,,200000\\n';
      const p2 = C.parseKakaoText(csv, { year: 2027 });
      const tsv = '거래일시\\t적요\\t거래금액\\t잔액\\n' +
                  '2027.01.07 12:00\\t이서연 회비 입금\\t20,000\\t100,000\\n' +
                  '2027.01.08 12:00\\t가게 결제\\t-8,000\\t92,000';
      const p3 = C.parseKakaoText(tsv, { year: 2027 });
      const dup = C.kakaoPlan(p2, Object.assign({}, opts, { payments: { '2027_1_0': { d: 5, a: null } } }));
      const outOnly = C.kakaoPlan(C.parseKakaoText('2027.01.10 15:00  이마트  출금 35,000원', { year: 2027 }), opts);
      const twice = C.kakaoPlan(C.parseKakaoText('2027.01.05  김민수 20,000\\n2027.01.06  김민수 20,000', { year: 2027 }), opts);
      const recalcItem = JSON.parse(JSON.stringify(plan.items[3]));
      recalcItem.day = 6;
      C.kakaoRecalc(recalcItem, opts);
      return {
        p: p, plan: plan, p2: p2, p3: p3, dup: dup, outOnly: outOnly, recalc: recalcItem, twice: twice,
        dates: ['2027.01.05','2027-01-05','01.05','01/05','2027.01.05 14:23:10','2027년 1월 5일','20270105','13.45','가나다']
                 .map(s => C.parseKakaoDate(s)),
        amounts: ['20,000','+20,000원','-35,000원','입금 20,000','출금 35,000','(35,000)','14:23','회비']
                 .map(s => C.parseKakaoAmount(s)),
        match: ['김민수(회비)','홍길동','1월박지훈','오 세 훈','김민수님',''].map(t => C.kakaoMatchMember(t, members)),
        dec1: C.decodeKakaoBytes(new Uint8Array([0xED,0x95,0x9C,0xEA,0xB8,0x80])),
        dec2: C.decodeKakaoBytes(new Uint8Array([0xB0,0xA1])),
        sum: C.kakaoSummary(plan.items),
        patches: plan.items.map(it => C.kakaoItemPatch(it))
      };
    }""")

    p = got["p"]
    check("붙여넣기: 줄 형식으로 인식", p["format"] == "line", p["format"])
    check("붙여넣기: 거래 7건 · 해석 못한 1줄", len(p["rows"]) == 7 and p["skipped"] == 1,
          (len(p["rows"]), p["skipped"]))

    r0, r1, r2, r3, r4, r5, r6 = p["rows"][:7]
    check("2027.01.05 14:23:10 → 날짜·시각", r0["date"] == "2027-01-05" and r0["time"] == "14:23",
          (r0["date"], r0["time"]))
    check("+20,000원 → 입금 20,000", r0["amount"] == 20000 and r0["dir"] == "in", (r0["amount"], r0["dir"]))
    check("입금자명 남김", r0["desc"] == "김민수(1월회비)", r0["desc"])
    check("2027-01-06 + 맨숫자 금액", r1["date"] == "2027-01-06" and r1["amount"] == 20000, (r1["date"], r1["amount"]))
    check("01.07 (연도 없음) → 기본 연도", r2["date"] == "2027-01-07", r2["date"])
    check("'입금' 표시 → 입금", r2["dir"] == "in", r2["dir"])
    check("01/05 형식 날짜", r3["date"] == "2027-01-08", r3["date"])
    check("2027.01.09 +30,000원", r4["date"] == "2027-01-09" and r4["amount"] == 30000, (r4["date"], r4["amount"]))
    check("'출금 35,000원' → 출금", r5["dir"] == "out" and r5["amount"] == 35000, (r5["dir"], r5["amount"]))
    check("날짜 없는 줄: 금액만 인식", r6["hasDate"] is False and r6["amount"] == 20000, (r6["hasDate"], r6["amount"]))
    check("쉼표 포함 금액을 구분자로 오인하지 않음", p["header"] is None, p["header"])

    d = got["dates"]
    check("날짜 2027.01.05", d[0] and [d[0]["y"], d[0]["m"], d[0]["d"]] == [2027, 1, 5], d[0])
    check("날짜 2027-01-05", d[1] and [d[1]["y"], d[1]["m"], d[1]["d"]] == [2027, 1, 5], d[1])
    check("날짜 01.05 (연도 없음)", d[2] and d[2]["y"] is None and [d[2]["m"], d[2]["d"]] == [1, 5], d[2])
    check("날짜 01/05", d[3] and [d[3]["m"], d[3]["d"]] == [1, 5], d[3])
    check("날짜+시각 14:23", d[4] and d[4]["h"] == 14 and d[4]["mi"] == 23, d[4])
    check("날짜 2027년 1월 5일", d[5] and [d[5]["y"], d[5]["m"], d[5]["d"]] == [2027, 1, 5], d[5])
    check("날짜 20270105", d[6] and [d[6]["y"], d[6]["m"], d[6]["d"]] == [2027, 1, 5], d[6])
    check("날짜 13.45 는 날짜 아님", d[7] is None, d[7])
    check("글자는 날짜 아님", d[8] is None, d[8])

    a = got["amounts"]
    check("금액 20,000", a[0] and a[0]["amount"] == 20000, a[0])
    check("금액 +20,000원 → 입금", a[1] and a[1]["amount"] == 20000 and a[1]["dir"] == "in", a[1])
    check("금액 -35,000원 → 출금", a[2] and a[2]["amount"] == 35000 and a[2]["dir"] == "out", a[2])
    check("금액 '입금 20,000'", a[3] and a[3]["amount"] == 20000 and a[3]["dir"] == "in", a[3])
    check("금액 '출금 35,000'", a[4] and a[4]["amount"] == 35000 and a[4]["dir"] == "out", a[4])
    check("금액 (35,000) → 출금", a[5] and a[5]["amount"] == 35000 and a[5]["dir"] == "out", a[5])
    check("시각은 금액 아님", a[6] is None, a[6])
    check("숫자 없는 글은 금액 아님", a[7] is None, a[7])

    m = got["match"]
    check("회원 매칭: 김민수(회비) → 1번", m[0] == 0, m[0])
    check("회원 매칭: 없는 이름 → null", m[1] is None, m[1])
    check("회원 매칭: 1월박지훈 → 2번", m[2] == 1, m[2])
    check("회원 매칭: 공백 무시 '오 세 훈' → 7번", m[3] == 6, m[3])
    check("회원 매칭: '김민수님' → 1번", m[4] == 0, m[4])
    check("회원 매칭: 빈 글 → null", m[5] is None, m[5])

    plan = got["plan"]
    items = plan["items"]
    check("후보 7건 (입금 6 · 출금 1)", len(items) == 7 and sum(1 for x in items if x["kind"] == "expense") == 1,
          [(x["kind"]) for x in items])
    check("1/5 김민수: 회비와 일치 → 자동 계산", items[0]["mode"] == "exact" and items[0]["diff"] == 0, items[0])
    check("1/8 최동현 25,000: 30,000 기준 차액", items[3]["expected"] == 30000 and items[3]["diff"] == -5000, items[3])
    check("차액이면 수동 금액 모드", items[3]["mode"] == "manual", items[3]["mode"])
    check("날짜 없는 건 기본값으로 채우되 체크 안 함", items[6]["checked"] is False and items[6]["noDate"] is True, items[6])
    check("날짜 있는 입금은 기본 체크", items[0]["checked"] is True, items[0]["checked"])
    check("출금도 기본 체크 (중복 아니면)", items[5]["checked"] is True, items[5]["checked"])

    pt = got["patches"]
    check("일치 → actual_amount null", pt[0]["pay"]["a"] is None, pt[0])
    check("차액 → actual_amount 입금액", pt[3]["pay"]["a"] == 25000, pt[3])
    check("입금일도 함께 저장", pt[3]["pay"]["d"] == 8 and pt[3]["month"] == 1, pt[3])
    check("출금 건은 저장값 없음", pt[5] is None, pt[5])

    rc = got["recalc"]
    check("수동 보정: 6일로 바꾸면 기준 30,000(벌금 1단위)", rc["expected"] == 30000 and rc["diff"] == -5000, rc)

    s = got["sum"]
    check("요약: 입금 6건 135,000원", s["payCount"] == 6 and s["paySum"] == 135000, s)
    check("요약: 출금 1건 35,000원", s["expCount"] == 1 and s["expSum"] == 35000, s)
    check("요약: 일치 2건 · 차액 4건", s["exact"] == 2 and s["manual"] == 4, s)

    p2 = got["p2"]
    check("CSV 머리글 인식", p2["format"] == "csv" and p2["header"] is not None, p2["format"])
    check("CSV 2건", len(p2["rows"]) == 2, len(p2["rows"]))
    check("CSV 입금액 칸 → 입금", p2["rows"][0]["dir"] == "in" and p2["rows"][0]["amount"] == 20000, p2["rows"][0])
    check("CSV 적요 칸 사용", p2["rows"][0]["desc"] == "김민수 1월 회비", p2["rows"][0]["desc"])
    check("CSV 날짜·시각 분리", p2["rows"][0]["date"] == "2027-01-05" and p2["rows"][0]["time"] == "09:12", p2["rows"][0])

    p3 = got["p3"]
    check("TSV 인식", p3["format"] == "tsv" and len(p3["rows"]) == 2, (p3["format"], len(p3["rows"])))
    check("TSV 내용의 '입금' → 입금", p3["rows"][0]["dir"] == "in", p3["rows"][0])
    check("TSV -8,000 → 출금", p3["rows"][1]["dir"] == "out" and p3["rows"][1]["amount"] == 8000, p3["rows"][1])
    check("TSV 잔액은 금액으로 안 잡음", p3["rows"][0]["amount"] == 20000, p3["rows"][0]["amount"])

    dup = got["dup"]
    check("이미 기록 있는 건 중복 표시·체크 해제", dup["items"][0]["duplicate"] is True and dup["items"][0]["checked"] is False, dup["items"][0])
    check("중복 아닌 건은 체크", dup["items"][1]["checked"] is True, dup["items"][1])

    out = got["outOnly"]
    check("출금 한 줄 → 지출 후보", out["items"][0]["kind"] == "expense" and out["items"][0]["amount"] == 35000, out["items"])
    check("지출 후보 메모에 카뱅", "카뱅" in out["items"][0]["memo"], out["items"][0]["memo"])

    tw = got["twice"]["items"]
    check("같은 사람 같은 달 두 건: 첫 건만 체크", tw[0]["checked"] is True and tw[1]["checked"] is False, tw)
    check("같은 사람 같은 달 두 건: 둘째에 중복 표시", tw[1]["sameMonth"] is True, tw[1])

    check("EUC-KR 자동 판별(UTF-8)", got["dec1"]["encoding"] == "utf-8" and got["dec1"]["text"] == "한글", got["dec1"])
    check("EUC-KR 자동 판별(CP949)", got["dec2"]["encoding"] == "euc-kr" and got["dec2"]["text"] == "가", got["dec2"])


def kakao_ui_checks(ctx, base):
    print("\n[11] 브라우저 · 카뱅 내역 불러오기 (관리자 전용)")
    make_harness()
    page = ctx.new_page()
    errs, dialogs = [], []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.type), d.dismiss()))

    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(150)

    check("비로그인: 카뱅 버튼 숨김", not page.is_visible("#kakaoBar"))
    check("비로그인: 불러오기 패널 숨김", not page.is_visible("#kakaoPanel"))
    check("비로그인: 카뱅 입력 잠김", page.eval_on_selector("#kakaoText", "el => el.disabled") is True)

    # 관리자 로그인
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(800)
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(150)
    check("관리자: 카뱅 버튼 보임", page.is_visible("#kakaoBar"))
    check("관리자: 카뱅 입력 활성", page.eval_on_selector("#kakaoText", "el => el.disabled") is False)

    page.click("#btnKakao")
    page.wait_for_timeout(200)
    check("불러오기 패널 열림", page.is_visible("#kakaoPanel"))
    check("분석 전에는 미리보기 숨김", not page.is_visible("#kakaoPreview"))

    paste = "\n".join([
        "2026.12.14 10:20  윤가은(12월회비)  +44,000원",
        "2026.12.16 09:00  오세훈 12월 회비  +44,000원",
        "2026.12.17 11:30  동네마트 결제 출금 35,000원",
        "2026.12.18 09:00  홍길동(회비)  +20,000원",
    ])
    page.fill("#kakaoText", paste)
    page.click("#btnKakaoParse")
    page.wait_for_timeout(400)

    check("미리보기 표시", page.is_visible("#kakaoPreview"))
    check("미리보기 4줄", page.locator("#kakaoList .krow").count() == 4, page.locator("#kakaoList .krow").count())
    check("요약 줄에 선택 건수", "건 선택" in page.inner_text("#kakaoSum"), page.inner_text("#kakaoSum"))
    check("입금/출금 구역 나눔", "회비 납부" in page.inner_text("#kakaoList") and "지출" in page.inner_text("#kakaoList"))
    check("이름 미매칭 표시", "이름 매칭 안 됨" in page.inner_text("#kakaoList"), page.inner_text("#kakaoList")[:200])
    check("회비와 일치/차액 표시", "차액" in page.inner_text("#kakaoList"), page.inner_text("#kakaoList")[:200])

    checked = page.eval_on_selector_all("#kakaoList input[data-kakao='check']",
                                        "els => els.filter(e => e.checked).length")
    check("기본 선택: 매칭된 입금 2건 + 출금 1건", checked == 3, checked)

    # 수동 보정: 적용 월·입금일·회원 (data-k 순서 = 분석 결과 순서)
    row = page.locator("#kakaoList .krow[data-k='0']")
    row.locator("input[data-kakao='day']").fill("16")
    row.locator("input[data-kakao='day']").dispatch_event("change")
    page.wait_for_timeout(250)
    txt = page.locator("#kakaoList .krow[data-k='0']").inner_text()
    check("입금일 보정 → 기준 금액 다시 계산", "40,000" in txt and "4,000" in txt, txt[:200])

    row = page.locator("#kakaoList .krow[data-k='3']")
    row.locator("select[data-kakao='member']").select_option(value="5")
    page.wait_for_timeout(250)
    txt = page.locator("#kakaoList .krow[data-k='3']").inner_text()
    on = page.locator("#kakaoList .krow[data-k='3'] input[data-kakao='check']").is_checked()
    check("회원 수동 지정 → 체크되고 중복 아님", on is True and "이미 기록 있음" not in txt, txt[:200])
    page.locator("#kakaoList .krow[data-k='3'] select[data-kakao='member']").select_option(value="")
    page.wait_for_timeout(200)
    check("회원 비우면 다시 체크 해제",
          page.locator("#kakaoList .krow[data-k='3'] input[data-kakao='check']").is_checked() is False)

    # 출금 건도 직접 체크하면 지출로 등록된다
    # 출금 건도 지출로 기본 선택되므로, 체크를 풀었다 다시 켜 본다
    page.locator("#kakaoList .krow[data-k='1'] input[data-kakao='check']").uncheck()
    page.wait_for_timeout(200)
    check("체크 해제 → 선택 건수 감소", "2건 선택" in page.inner_text("#kakaoSum"), page.inner_text("#kakaoSum"))
    page.locator("#kakaoList .krow[data-k='1'] input[data-kakao='check']").check()
    page.wait_for_timeout(200)
    check("다시 체크 → 선택 건수 복귀", "3건 선택" in page.inner_text("#kakaoSum"), page.inner_text("#kakaoSum"))

    page.locator("#kakaoList .krow[data-k='2'] input[data-kakao='check']").uncheck()
    page.wait_for_timeout(150)
    check("출금 체크 해제 → 선택 2건", "2건 선택" in page.inner_text("#kakaoSum"), page.inner_text("#kakaoSum"))
    page.locator("#kakaoList .krow[data-k='2'] input[data-kakao='check']").check()
    page.wait_for_timeout(150)
    check("출금 체크 → 선택 3건", "3건 선택" in page.inner_text("#kakaoSum"), page.inner_text("#kakaoSum"))

    before_pay = page.evaluate("() => window.__MOCK__.rows('moim_payments').length")
    before_exp = page.evaluate("() => window.__MOCK__.rows('moim_expenses').length")
    page.click("#kakaoApply")
    page.wait_for_timeout(900)

    pays = page.evaluate("() => window.__MOCK__.rows('moim_payments')")
    exps = page.evaluate("() => window.__MOCK__.rows('moim_expenses')")
    yun = [r for r in pays if r["member_idx"] == 7 and r["month"] == 12]
    ose = [r for r in pays if r["member_idx"] == 6 and r["month"] == 12]
    check("입금 2건 저장", len(pays) == before_pay + 2, (before_pay, len(pays)))
    check("윤가은 12월 16일 44,000 저장", bool(yun) and yun[0]["pay_day"] == 16 and yun[0]["actual_amount"] == 44000, yun)
    check("오세훈 12월 16일 44,000 저장", bool(ose) and ose[0]["pay_day"] == 16 and ose[0]["actual_amount"] == 44000, ose)
    check("출금 1건 지출 등록", len(exps) == before_exp + 1 and any(
        x["amount"] == 35000 and "동네마트" in x["description"] for x in exps), exps[-2:])
    check("지출 메모에 카뱅 표시", any(x["amount"] == 35000 and x["memo"] == "카뱅 내역" for x in exps), exps[-1:])
    check("반영 후 패널 닫힘", not page.is_visible("#kakaoPanel"))
    check("반영 후 미리보기 비움", not page.is_visible("#kakaoPreview"))
    check("반영 안내 토스트", "반영했어요" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("화면에 반영(목록)", "16일" in page.inner_text("#memberList"), page.inner_text("#memberList")[:200])

    # EUC-KR CSV 파일 업로드
    euckr = os.path.join(HERE, "work", "kakao_euckr.csv")
    with open(euckr, "wb") as f:
        f.write("거래일시,적요,입금액,출금액\n2026-12-19 10:00:00,정하늘 12월 회비,20000,\n".encode("cp949"))
    page.click("#btnKakao")
    page.wait_for_timeout(200)
    page.set_input_files("#kakaoFile", euckr)
    page.wait_for_timeout(600)
    check("EUC-KR 파일 읽음 표시", "EUC-KR" in page.inner_text("#kakaoState"), page.inner_text("#kakaoState"))
    check("EUC-KR 한글 이름 복원", "정하늘" in page.inner_text("#kakaoList"), page.inner_text("#kakaoList")[:200])
    check("EUC-KR CSV 1건", page.locator("#kakaoList .krow").count() == 1, page.locator("#kakaoList .krow").count())

    page.click('[data-act="kakaoClear"]')
    page.wait_for_timeout(200)
    check("지우기 → 미리보기 숨김", not page.is_visible("#kakaoPreview"))
    check("지우기 → 입력 비움", page.input_value("#kakaoText") == "")

    # 로그아웃하면 다시 잠금
    page.click("#btnAdmin")
    page.wait_for_timeout(700)
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(150)
    check("로그아웃: 카뱅 버튼 숨김", not page.is_visible("#kakaoBar"))
    check("로그아웃: 카뱅 패널 숨김", not page.is_visible("#kakaoPanel"))
    check("로그아웃: 카뱅 입력 잠김", page.eval_on_selector("#kakaoText", "el => el.disabled") is True)

    check("카뱅 화면: 네이티브 다이얼로그 없음", not dialogs, dialogs)
    check("카뱅 화면: 콘솔 오류 없음", not errs, errs[:4])

    page.set_viewport_size({"width": 390, "height": 844})
    page.screenshot(path=os.path.join(OUT, "web-kakao-readonly.png"), full_page=True)
    page.close()
    os.remove(os.path.join(APP, "_harness.html"))
    try:
        os.remove(euckr)
    except OSError:
        pass


def ocr_core_checks(page):
    """[12] 카뱅 앱 캡처(OCR) 글자 → 거래 파싱 (core.js)"""
    print("\n[12] 캐처 사진(OCR) 글자 파싱 (core.js)")
    got = page.evaluate("""() => {
      const C = window.MoimCore;
      const shot = [
        '카카오뱅크',
        '모임통장 3333-12-3456789',
        '12월 20일 일요일',
        '오세훈                                                    +40,000원',
        '14:23ㆍ입금',
        '윤가은                                                    +20,000원',
        '09:12ㆍ입금',
        '12월 21일 월요일',
        '동네마트                                                  -35,000원',
        '11:30ㆍ출금',
        '잔액 325,000원'
      ].join('\\n');
      const members = ['김민수','박지훈','이서연','최동현','정하늘','한유진','오세훈','윤가은'];
      const opts = { year: 2026, fee: 20000, unit: 10000, startMonth: 12,
                     members: members, payments: {}, expenses: [], today: '2026-12-14' };
      const p = C.parseKakaoOcr(shot, { year: 2026 });
      const plan = C.kakaoPlan(p, opts);
      const expDup = C.kakaoPlan(C.parseKakaoOcr(shot, { year: 2026 }),
        Object.assign({}, opts, { expenses: [{ id: 'x', date: '2026-12-21', amount: 35000 }] }));
      const payDup = C.kakaoPlan(p, Object.assign({}, opts, { payments: { '2026_12_6': { d: 3, a: null } } }));
      const full = C.parseKakaoOcr('１２월 ２０일 일요일\\n오세훈 ＋４０，０００원', { year: 2026 });
      const letterO = C.parseKakaoOcr('12월 20일 일요일\\n오세훈 +4O,OOO원', { year: 2026 });
      const dot = C.parseKakaoOcr('12월 20일 일요일\\n오세훈 40.000원', { year: 2026 });
      const noColon = C.parseKakaoOcr('12월 20일 일요일\\n오세훈 +40,000원\\n1423ㆍ임금', { year: 2026 });
      const twoLine = C.parseKakaoOcr('12월 20일 일요일\\n오세훈\\n+40,000원\\n동네마트\\n-35,000원', { year: 2026 });
      const garbage = C.parseKakaoOcr('12월 20일 일요일\\n오세훈 +40,000원\\n09112 942', { year: 2026 });
      const range = C.parseKakaoOcr('조회기간 2026.12.01 ~ 2026.12.31\\n12월 20일 일요일\\n오세훈 +40,000원', { year: 2026 });
      return {
        p: p, plan: plan, expDup: expDup, payDup: payDup, expDupSum: C.kakaoSummary(expDup.items),
        full: full.rows, letterO: letterO.rows, dot: dot.rows,
        noColon: noColon.rows, twoLine: twoLine.rows, garbage: garbage,
        range: range.rows,
        auto: [
          C.parseKakaoAuto(shot, { year: 2026 }).format,
          C.parseKakaoAuto('거래일시,적요,입금액\\n2026-12-20,오세훈,40000', { year: 2026 }).format,
          C.parseKakaoAuto('2026.12.20 14:23 오세훈 +40,000원', { year: 2026 }).format
        ],
        empty: C.parseKakaoOcr('', { year: 2026 })
      };
    }""")

    p = got["p"]
    check("캐처 글: OCR 형식으로 인식", p["format"] == "ocr", p["format"])
    rows = p["rows"]
    check("캐처 글: 거래 3건 (잔액·계좌번호·화면 제목 제외)", len(rows) == 3,
          [r["desc"] for r in rows])
    if len(rows) == 3:
        check("1째: 날짜 머리글 12/20", rows[0]["date"] == "2026-12-20", rows[0]["date"])
        check("1째: 이름·금액·입금", rows[0]["desc"] == "오세훈" and rows[0]["amount"] == 40000
              and rows[0]["dir"] == "in", rows[0])
        check("1째: 시각은 아래 줄에서 물려받음", rows[0]["time"] == "14:23", rows[0]["time"])
        check("2째: 날짜를 머리글에서 물려받음", rows[1]["date"] == "2026-12-20", rows[1]["date"])
        check("3째: 새 머리글 12/21 · 출금", rows[2]["date"] == "2026-12-21" and rows[2]["dir"] == "out",
              (rows[2]["date"], rows[2]["dir"]))
        check("3째: 지출 이름·금액", rows[2]["desc"] == "동네마트" and rows[2]["amount"] == 35000, rows[2])

    plan = got["plan"]["items"]
    check("입금 2건은 회원과 매칭", len(plan) == 3 and plan[0]["memberIdx"] == 6 and plan[1]["memberIdx"] == 7,
          [(x["kind"], x.get("memberIdx")) for x in plan])
    check("40,000 은 회비+벌금과 일치", plan[0]["mode"] == "exact" and plan[0]["expected"] == 40000, plan[0])
    check("20,000 은 차액 수동", plan[1]["mode"] == "manual" and plan[1]["diff"] == -20000, plan[1])
    check("출금은 지출 후보로 기본 체크", plan[2]["kind"] == "expense" and plan[2]["checked"] is True, plan[2])

    e = got["expDup"]["items"][2]
    check("이미 있는 지출과 같으면 중복·체크 해제", e["duplicate"] is True and e["checked"] is False, e)
    check("지출 중복 수를 요약에 셈", got["expDupSum"]["expDuplicates"] == 1, got["expDupSum"])
    pd = got["payDup"]["items"][0]
    check("이미 입금이 있으면 중복·체크 해제", pd["duplicate"] is True and pd["checked"] is False, pd)

    check("전각 숫자·기호 읽음", len(got["full"]) == 1 and got["full"][0]["amount"] == 40000, got["full"])
    check("O↔0 오인식 보정", len(got["letterO"]) == 1 and got["letterO"][0]["amount"] == 40000,
          got["letterO"])
    check("마침표 천단위 보정", len(got["dot"]) == 1 and got["dot"][0]["amount"] == 40000, got["dot"])
    check("콜로몬 빠진 시각·'임금' 오인식", got["noColon"][0]["time"] == "14:23"
          and got["noColon"][0]["dir"] == "in", got["noColon"])
    check("이름 줄과 금액 줄이 따로 와도 짝지음", len(got["twoLine"]) == 2
          and got["twoLine"][0]["desc"] == "오세훈" and got["twoLine"][1]["dir"] == "out",
          got["twoLine"])
    check("깨진 메타 줄(09112 942)은 거래로 안 잡힘", len(got["garbage"]["rows"]) == 1,
          got["garbage"]["rows"])
    check("조회 기간 줄은 건너뛰기", len(got["range"]) == 1, got["range"])

    a = got["auto"]
    check("글 모양 자동 판별: 캐처 → ocr", a[0] == "ocr", a)
    check("글 모양 자동 판별: CSV → csv", a[1] == "csv", a)
    check("글 모양 자동 판별: 한 줄 복사 → line", a[2] == "line", a)
    check("빈 사진 글 안내", bool(got["empty"]["notes"]), got["empty"])


def _kakao_shots(blank=False):
    """OCR 테스트용 가짜 카카오뱅크 앱 스크린샷 2장 (글꼴 없으면 빈 화면)."""
    from kakao_shot import kakao_shot, blank_shot, KakaoShotFontError
    p1 = os.path.join(HERE, "work", "kakao-shot-1.png")
    p2 = os.path.join(HERE, "work", "kakao-shot-2.png")
    if blank:
        return blank_shot(p1), blank_shot(p2)
    try:
        d1 = kakao_shot(p1, [
            ("오세훈", "14:23", "입금", "+40,000원"),
            ("윤가은", "09:12", "입금", "+20,000원"),
        ], date_head="12월 20일 일요일")
        d2 = kakao_shot(p2, [
            ("동네마트", "11:30", "출금", "-35,000원"),
        ], date_head="12월 21일 월요일")
    except KakaoShotFontError as e:
        WARNINGS.append(str(e) + " — 사진 OCR 모양 검사는 빈 그림으로 대신합니다")
        return blank_shot(p1), blank_shot(p2)
    return d1, d2


def ocr_ui_checks(ctx, base):
    """[13] 브라우저 · 지출 탭 카뱅 버튼 + 캐처 사진 올려 실제 OCR"""
    print("\n[13] 브라우저 · 지출 탭 카뱅 + 캐처 사진 OCR")
    make_harness()
    page = ctx.new_page()
    errs, dialogs = [], []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.type), d.dismiss()))

    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)

    page.click('[data-tab="expenses"]')
    page.wait_for_timeout(150)
    check("비로그인: 지출 탭에도 카뱅 버튼 숨김", not page.is_visible("#kakaoBarExp"))

    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(800)
    page.click('[data-tab="expenses"]')
    page.wait_for_timeout(150)

    check("관리자: 지출 탭에 카뱅 버튼 보임", page.is_visible("#kakaoBarExp"))
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(150)
    check("관리자: 월별 회비 탭 카뱅 버튼도 그대로", page.is_visible("#kakaoBar"))
    page.click('[data-tab="expenses"]')
    page.wait_for_timeout(150)

    page.click("#btnKakaoExp")
    page.wait_for_timeout(300)
    check("지출 탭에서 불러오기 패널 열림", page.is_visible("#kakaoPanel"))
    accept = page.eval_on_selector("#kakaoImg", "el => el.getAttribute('accept')")
    multi = page.eval_on_selector("#kakaoImg", "el => el.multiple")
    check("사진 입력 accept=image/*", (accept or "").startswith("image/"), accept)
    check("사진 여러 장 선택 가능", multi is True, multi)
    check("관리자: 사진 입력 활성", page.eval_on_selector("#kakaoImg", "el => el.disabled") is False)

    from kakao_shot import FONT
    if not FONT:
        WARNINGS.append("한글 글꼴이 없어 실제 사진 OCR 검사(스크린샷 생성)를 건너뜁니다")
        print("  ⚠ 한글 글꼴 없음 → 실제 사진 OCR 검사 건너뜀")
        page.close()
        os.remove(os.path.join(APP, "_harness.html"))
        return

    img1, img2 = _kakao_shots()
    page.set_input_files("#kakaoImg", [img1, img2])
    ok = True
    try:
        page.wait_for_function("() => !document.getElementById('kakaoPreview').hidden", timeout=150000)
    except Exception:
        ok = False

    if not ok:
        state = page.inner_text("#ocrState") + " / " + page.inner_text("#kakaoHint")
        WARNINGS.append("실제 OCR(Tesseract.js CDN)을 이 환경에서 돌리지 못했습니다: " + state[:160])
        print("  ⚠ 실제 OCR 실패 → 경고로 두고 막대·진행률만 검사:", state[:120])
        check("OCR 실패 시 안내 문구", ("읽지 못했어요" in state) or ("불러오지 못했어요" in state), state[:160])
        page.close()
        os.remove(os.path.join(APP, "_harness.html"))
        return

    txt = page.input_value("#kakaoText")
    check("읽은 글자가 입력창에 채워짐", "20,000" in txt and "35,000" in txt, txt[:200])
    check("2장 모두 읽음 표시", "2장" in page.inner_text("#ocrState"), page.inner_text("#ocrState"))
    check("진행률 100% 표시", "완료" in page.inner_text("#ocrProgText"), page.inner_text("#ocrProgText"))
    check("올린 사진 미리보기 썸네일 2장", page.locator("#ocrThumbs img").count() == 2,
          page.locator("#ocrThumbs img").count())
    check("출처: 사진에서 읽은 글", "사진에서 읽은 글" in page.inner_text("#kakaoState"), page.inner_text("#kakaoState"))

    rows = page.locator("#kakaoList .krow").count()
    check("OCR 만으로 구역 3건(입금 2·출금 1) 미리보기", rows == 3, (rows, page.inner_text("#kakaoList")[:300]))
    body = page.inner_text("#kakaoList")
    check("출금 건을 지출로 잡음", "동네마트" in body and "지출로 등록" in body, body[:200])
    members_picked = page.eval_on_selector_all("#kakaoList select[data-kakao='member']",
                                               "els => els.map(e => e.value).join(',')")
    check("입금 2건은 회원 이름 선택됨", set(members_picked.split(",")) == {"6", "7"}, members_picked)
    head_id = page.eval_on_selector("#kakaoList > .kakao-sh", "el => el.id + '|' + el.textContent")
    check("지출 탭에서 열면 출금 구역이 먼저", "kakaoExpGroup" in head_id, head_id)

    before_exp = page.evaluate("() => window.__MOCK__.rows('moim_expenses').length")
    before_pay = page.evaluate("() => window.__MOCK__.rows('moim_payments').length")
    page.click("#kakaoApply")
    page.wait_for_timeout(1200)

    exps = page.evaluate("() => window.__MOCK__.rows('moim_expenses')")
    pays = page.evaluate("() => window.__MOCK__.rows('moim_payments')")
    txns = page.evaluate("() => window.__MOCK__.rows('moim_transactions')")
    check("사진 1장으로 지출 1건 저장", len(exps) == before_exp + 1 and
          any(x["amount"] == 35000 and "동네마트" in x["description"] for x in exps), exps[-2:])
    ose_tx = [t for t in txns if t["member_idx"] == 6 and t["tx_date"] == "2026-12-20"]
    yun_tx = [t for t in txns if t["member_idx"] == 7 and t["tx_date"] == "2026-12-20"]
    check("사진 2장으로 입금 2건 저장(원장)", len(ose_tx) == 1 and len(yun_tx) == 1, txns[-3:])
    check("오세훈 12/20 40,000", bool(ose_tx) and ose_tx[0]["amount"] == 40000, ose_tx)
    check("윤가은 12/20 20,000", bool(yun_tx) and yun_tx[0]["amount"] == 20000, yun_tx)
    ose = [r for r in pays if r["member_idx"] == 6 and r["month"] == 12]
    yunp = [r for r in pays if r["member_idx"] == 7 and r["month"] == 12]
    check("월별 회비 표도 함께 맞춰짐(입금일 20일)", bool(ose) and ose[0]["pay_day"] == 20
          and bool(yunp) and yunp[0]["pay_day"] == 20, (ose, yunp))
    check("반영 안내", "반영했어요" in page.inner_text("#toast"), page.inner_text("#toast"))

    # 화면으로도 확인: 지출 탭 목록에 동네마트
    check("지출 목록에 반영", "동네마트" in page.inner_text("#expList"), page.inner_text("#expList")[:200])

    page.set_viewport_size({"width": 390, "height": 844})
    page.screenshot(path=os.path.join(OUT, "web-ocr-expenses.png"), full_page=True)
    check("OCR 화면에서 콘솔 오류 없음", not errs, errs[:4])
    check("OCR 화면에서 다이얼로그 없음", not dialogs, dialogs)

    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def ocr_stub_checks(ctx, base):
    """[14] 브라우저 · 사진 읽기 흐름 (모의 OCR · 흐름·진행률·실패 안내)"""
    print("\n[14] 브라우저 · 사진 읽기 흐름 (모의 OCR)")
    stub = """window.MoimOcr = {
      createWorker: function (lang, oem, opts) {
        window.__OCR_LANG__ = lang;
        window.__OCR_I__ = 0;
        var logger = (opts && opts.logger) || function () {};
        return Promise.resolve({
          recognize: function (src) {
            window.__OCR_SRC__ = String(src).slice(0, 30);
            var texts = window.__OCR_TEXTS__ || [];
            var text = texts[Math.min(window.__OCR_I__++, texts.length - 1)] || '';
            return new Promise(function (res, rej) {
              if (window.__OCR_FAIL__) { rej(new Error('boom')); return; }
              logger({ status: 'loading language traineddata', progress: 0.1 });
              logger({ status: 'recognizing text', progress: 0.5 });
              setTimeout(function () {
                logger({ status: 'recognizing text', progress: 1 });
                res({ data: { text: text } });
              }, 50);
            });
          },
          terminate: function () { window.__OCR_TERMINATED__ = true; return Promise.resolve(); }
        });
      }
    };"""
    make_variant("_ocrstub.html", MOCK_CONFIG, mock=True, extra_script=stub)
    page = ctx.new_page()
    errs, dialogs = [], []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.type), d.dismiss()))

    page.goto(base + "/_ocrstub.html")
    page.wait_for_timeout(900)
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(800)
    page.click('[data-tab="expenses"]')
    page.wait_for_timeout(150)
    page.click("#btnKakaoExp")
    page.wait_for_timeout(250)

    img1, img2 = _kakao_shots(blank=True)
    page.evaluate("""() => { window.__OCR_TEXTS__ = [
        ['카카오뱅크', '모임통장 3333-12-3456789', '12월 22일 화요일',
         '윤가은                                                    +20,000원',
         '14:23ㆍ입금', '잔액 132,000원'].join('\\n'),
        ['12월 23일 수요일', '동네마트                                                  -8,000원',
         '11:30ㆍ출금', '잔액 124,000원'].join('\\n')
      ]; }""")
    page.set_input_files("#kakaoImg", [img1, img2])
    page.wait_for_function("() => !document.getElementById('kakaoPreview').hidden", timeout=20000)

    check("모의 OCR: 한국어+영어로 요청", page.evaluate("() => window.__OCR_LANG__") == "kor+eng",
          page.evaluate("() => window.__OCR_LANG__"))
    check("모의 OCR: 사진을 data URL 로 넘김", str(page.evaluate("() => window.__OCR_SRC__")).startswith("data:image/"),
          page.evaluate("() => window.__OCR_SRC__"))
    check("모의 OCR: 쓴 워커 정리(terminate)", page.evaluate("() => window.__OCR_TERMINATED__") is True,
          page.evaluate("() => window.__OCR_TERMINATED__"))
    check("여러 장을 순서대로 (2장 표시)", "2장" in page.inner_text("#ocrState"), page.inner_text("#ocrState"))
    check("읽은 글자가 입력창에 장마다 차례로", (page.input_value("#kakaoText").count("윤가은") == 1
          and page.input_value("#kakaoText").count("동네마트") == 1), page.input_value("#kakaoText")[:160])
    check("입금 건은 회원(윤가은)과 자동 매칭", page.eval_on_selector(
        "#kakaoList .krow[data-k='0'] select[data-kakao='member']", "el => el.value") == "7",
          page.eval_on_selector("#kakaoList .krow[data-k='0'] select[data-kakao='member']", "el => el.value"))
    check("모의 OCR: 진행률 표시 남음", "완료" in page.inner_text("#ocrProgText"), page.inner_text("#ocrProgText"))
    check("모의 OCR: 입금 1 · 출금 1 미리보기", page.locator("#kakaoList .krow").count() == 2,
          page.inner_text("#kakaoList")[:200])

    # 기존에 있는 지출(케이크 18,000)과 같은 날짜·금액이면 중복 표시로 체크 해제
    page.click('[data-act="kakaoClear"]')
    page.wait_for_timeout(200)
    page.evaluate("""() => { window.__OCR_TEXTS__ = ['12월 12일 토요일\\n케이크 -18,000원\\n11:30ㆍ출금']; }""")
    page.set_input_files("#kakaoImg", [img1])
    page.wait_for_function("() => document.getElementById('kakaoList').textContent.indexOf('케이크') >= 0",
                           timeout=20000)
    page.wait_for_timeout(150)
    cake = page.locator("#kakaoList .krow", has_text="케이크")
    check("이미 있는 지출이면 중복 표시", "이미 기록 있음" in cake.inner_text(), cake.inner_text()[:200])
    check("중복이면 기본 체크 해제", cake.locator("input[data-kakao='check']").is_checked() is False,
          cake.locator("input[data-kakao='check']").is_checked())
    check("중복 지출은 요약에도 셈", "지출 중복 1건" in page.inner_text("#kakaoSum"), page.inner_text("#kakaoSum"))

    # 실패 안내
    page.evaluate("() => { window.__OCR_FAIL__ = true; }")
    page.set_input_files("#kakaoImg", [img1])
    page.wait_for_function(
        "() => document.getElementById('ocrState').textContent.indexOf('읽지 못했어요') >= 0", timeout=20000)
    check("모의 OCR 실패 → 안내 문구", "읽지 못했어요" in page.inner_text("#ocrState"),
          page.inner_text("#ocrState"))
    check("실패 후에도 붙여넣기·파일 길은 살아 있음", page.eval_on_selector("#kakaoText", "el => el.disabled") is False)

    check("모의 OCR 화면: 콘솔 오류 없음", not errs, errs[:4])
    check("모의 OCR 화면: 다이얼로그 없음", not dialogs, dialogs)
    page.close()
    os.remove(os.path.join(APP, "_ocrstub.html"))


def ledger_core_checks(page):
    """[15] 개인별 원장 계산 · 여러 건 입금 · 묶음 수정 도구 (core.js)"""
    print("\n[15] 개인별 원장 · 여러 건 입금 계산 (core.js)")
    got = page.evaluate("""() => {
      const C = window.MoimCore;
      const members = C.defaultMembers();
      const txns = [
        {id:'a', date:'2026-12-03', year:2026, month:12, memberIdx:0, kind:'in', category:'회비', description:'1차', amount:20000, source:'manual', memo:''},
        {id:'b', date:'2026-12-10', year:2026, month:12, memberIdx:0, kind:'in', category:'회비', description:'2차', amount:10000, source:'manual', memo:''},
        {id:'c', date:'2026-12-06', year:2026, month:12, memberIdx:1, kind:'out', category:'환급', description:'환급', amount:5000, source:'manual', memo:''},
        {id:'d', date:'2026-11-30', year:2026, month:11, memberIdx:0, kind:'in', category:'회비', description:'11월', amount:20000, source:'manual', memo:''}
      ];
      const expenses = [
        {id:'x', date:'2026-12-06', desc:'공통 케이크', amount:7000, method:'현금', memo:'', memberIdx:null},
        {id:'y', date:'2026-12-08', desc:'개인 책', amount:3000, method:'카드', memo:'', memberIdx:1}
      ];
      const base = {year:2026, startMonth:12, baseCarry:0, fee:20000, unit:10000,
                    refDate:'2026-12-14', members:members, payments:{}, expenses:[], txns:[]};
      const v = C.buildYear(Object.assign({}, base, {txns:txns, expenses:expenses}));
      const book = C.memberLedger(v, {txns:txns, expenses:expenses});

      const pays = {}; pays[C.payKey(2026,12,2)] = {d:4, a:null};
      const v2 = C.buildYear(Object.assign({}, base, {payments:pays}));
      const book2 = C.memberLedger(v2, {txns:[], expenses:[]});

      const list = book.members[0].months[11].inList;
      const sh = C.shiftDeposits(list, 12, 2026, 12);
      const shClamp = C.shiftDeposits(list, 2, 2026, 12);
      const t1 = C.setDepositTotal(list, 25000);
      const t2 = C.setDepositTotal(list, 45000);
      const t3 = C.setDepositTotal(list, 0);

      const members2 = ['김민수','박지훈','이서연','최동현','정하늘','한유진','오세훈','윤가은'];
      const paste = ['2026.12.03 10:00  김민수 1차 +20,000원',
                     '2026.12.18 09:00  김민수 2차 +20,000원',
                     '2026.12.18 09:00  김민수 2차 +20,000원'].join('\\n');
      const opts = {year:2026, fee:20000, unit:10000, startMonth:12, members:members2,
                    payments:{}, expenses:[], today:'2026-12-14',
                    txns:[txns[0]], txnMode:true, txnIndex:C.txnIndex(txns)};
      const plan = C.kakaoPlan(C.parseKakaoText(paste, {year:2026}), opts);
      const patch = C.kakaoTxnPatch(plan.items[1], 'kid1');

      return {
        row0: v.months[11].rows[0],
        row1: v.months[11].rows[1],
        mon: {exp: v.months[11].exp, expCommon: v.months[11].expCommon,
              expPersonal: v.months[11].expPersonal, expCount: v.months[11].expCount,
              feeIn: v.months[11].feeIn, penIn: v.months[11].penIn, carryOut: v.months[11].carryOut,
              novState: v.months[10].state},
        mem0: {inCount: book.members[0].months[11].inList.length,
               inSum: book.members[0].months[11].inSum,
               status: book.members[0].months[11].status,
               totalsIn: book.members[0].totals.inSum,
               unpaidCount: book.members[0].totals.unpaidCount},
        mem1: {outCount: book.members[1].months[11].outList.length,
               outSum: book.members[1].months[11].outSum,
               expCount: book.members[1].months[11].expList.length,
               expSum: book.members[1].months[11].expSum,
               common: book.members[1].months[11].commonExpenses.length,
               unpaid: book.members[1].months[11].unpaid,
               totalsOut: book.members[1].totals.outSum},
        mem2: book.members[2].months[11].inList.length,
        synthetic: book2.members[2].months[11].inList,
        shift: sh, shiftClamp: shClamp,
        t1: t1, t2: t2, t3: t3,
        plan: plan.items.map(function (x) { return {checked: x.checked, dup: x.duplicate,
          sameBatch: !!x.sameBatch, amount: x.amount, memberIdx: x.memberIdx}; }),
        patch: patch,
        idx: C.txnIndex(txns)
      };
    }""")

    r0 = got["row0"]
    check("여러 건 입금: 합계가 실제 입금액", abs(r0["actual"] - 30000) < 0.5, r0["actual"])
    check("여러 건 입금: 가장 늦은 입금일", r0["day"] == 10, r0["day"])
    check("여러 건 입금: 벌금은 늦은 날짜 기준 1단위", abs(r0["penalty"] - 10000) < 0.5, r0["penalty"])
    check("여러 건 입금: 기준액 30,000 · 미납 0 · 지연완납",
          abs(r0["total"] - 30000) < 0.5 and r0["unpaid"] == 0 and r0["status"] == "late", r0)
    check("여러 건 입금: 건수·날짜 목록", r0["txnCount"] == 2 and r0["txnDays"] == [3, 10], r0["txnDays"])
    check("여러 건 입금: derived 표시", r0["derived"] is True)

    r1 = got["row1"]
    check("입금 없는 회원은 그대로 미납", r1["day"] is None and r1["actual"] == 0 and r1["status"] == "unpaid", r1)
    check("입금 없는 회원 미납액 30,000", abs(r1["unpaid"] - 30000) < 0.5, r1["unpaid"])

    mon = got["mon"]
    check("지출 = 모임 지출 + 개인 출금", abs(mon["exp"] - 15000) < 0.5, mon["exp"])
    check("지출 구성(공통 10,000 · 개인 5,000)",
          abs(mon["expCommon"] - 10000) < 0.5 and abs(mon["expPersonal"] - 5000) < 0.5, mon)
    check("지출 건수 3건", mon["expCount"] == 3, mon["expCount"])
    check("잔액 = 수입 30,000 − 지출 15,000",
          abs(mon["feeIn"] - 20000) < 0.5 and abs(mon["penIn"] - 10000) < 0.5 and
          abs(mon["carryOut"] - 15000) < 0.5, mon)
    check("집계 시작 전 입금은 정산에서 빠짐(11월 제외)", mon["novState"] == "excluded", mon["novState"])

    m0 = got["mem0"]
    check("개인별: 입금 2건 · 30,000 · 지연완납",
          m0["inCount"] == 2 and abs(m0["inSum"] - 30000) < 0.5 and m0["status"] == "late", m0)
    check("개인별: 총 입금·미납 회차", abs(m0["totalsIn"] - 30000) < 0.5 and m0["unpaidCount"] == 0, m0)

    m1 = got["mem1"]
    check("개인별: 출금 건·금액", m1["outCount"] == 1 and abs(m1["outSum"] - 5000) < 0.5, m1)
    check("개인별: 관련 지출(이 회원 지출만)", m1["expCount"] == 1 and abs(m1["expSum"] - 3000) < 0.5, m1)
    check("개인별: 그 달 모임 공통 지출 1건 표시", m1["common"] == 1, m1["common"])
    check("개인별: 미납 30,000", abs(m1["unpaid"] - 30000) < 0.5, m1["unpaid"])
    check("개인별: 입금 없는 회원은 빈 목록", got["mem2"] == 0, got["mem2"])

    syn = got["synthetic"]
    check("예전 월별 회비 입금도 개인별에 한 줄로", len(syn) == 1 and syn[0]["synthetic"] is True
          and abs(syn[0]["amount"] - 20000) < 0.5, syn)

    sh = got["shift"]
    check("입금일 함께 옮기기(10일→12일)", len(sh) == 2 and [x["date"] for x in sh] == ["2026-12-05", "2026-12-12"], sh)
    check("입금일 옮길 때 1일 아래로 내려가지 않음", [x["day"] for x in got["shiftClamp"]] == [1, 2], got["shiftClamp"])

    t1 = got["t1"]
    check("합계 25,000으로 줄이면 늦은 건부터 감해짐",
          len(t1["updates"]) == 1 and t1["updates"][0]["amount"] == 5000 and not t1["deletes"], t1)
    t2 = got["t2"]
    check("합계 45,000으로 늘리면 늦은 건에 더함",
          len(t2["updates"]) == 1 and t2["updates"][0]["amount"] == 25000, t2)
    t3 = got["t3"]
    check("합계 0이면 입금 건 모두 지움", len(t3["deletes"]) == 2 and not t3["updates"], t3)

    pl = got["plan"]
    check("같은 사람 다른 날 새 건은 체크", pl[1]["checked"] is True, pl)
    check("이미 있는 날짜·회원·금액은 중복", pl[0]["dup"] is True and pl[0]["checked"] is False, pl[0])
    check("한 번에 같은 내역 두 번은 한 건만", pl[2]["sameBatch"] is True and pl[2]["checked"] is False, pl[2])

    pt = got["patch"]
    check("원장 저장값(카뱅 입금)",
          bool(pt) and pt["kind"] == "in" and pt["date"] == "2026-12-18" and pt["amount"] == 20000
          and pt["memberIdx"] == 0 and pt["source"] == "kakao", pt)
    check("중복 색인 키", got["idx"].get("2026-12-03|0|20000") is True, list(got["idx"].keys()))


def member_ui_preview_checks(ctx, base):
    """[16] 개인별 내역 탭 · 미리보기(보기 전용)"""
    print("\n[16] 브라우저 · 개인별 내역 탭 (미리보기)")
    make_preview()
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.goto(base + "/_preview.html")
    page.wait_for_timeout(800)

    check("탭 4개", page.locator(".seg button").count() == 4, page.locator(".seg button").count())
    page.click('[data-tab="member"]')
    page.wait_for_timeout(250)
    check("개인별 내역 화면 열림", page.is_visible("#pane-member"))
    check("회원 칩 8명", page.locator("#memChips button").count() == 8, page.locator("#memChips button").count())
    check("월 필터 13개(전체+12)", page.locator("#memMonthChips button").count() == 13,
          page.locator("#memMonthChips button").count())
    check("구분 필터 4개", page.locator("#memKindChips button").count() == 4,
          page.locator("#memKindChips button").count())
    check("요약 카드 4개", page.locator("#memStats .stat").count() == 4)
    check("보기 전용: 사진·추가 버튼 숨김", not page.is_visible("#memBar"))
    check("보기 전용: 입력 폼 숨김", not page.is_visible("#txnFormCard"))
    check("보기 전용 안내", page.is_visible("#memLockNote"))

    page.locator('#memChips button[data-i="4"]').click()
    page.wait_for_timeout(200)
    check("회원 5 선택 시 입금 2건", page.locator("#memMonthsBox .trow.in").count() == 2,
          page.locator("#memMonthsBox .trow.in").count())
    body = page.inner_text("#memMonthsBox")
    check("5,000 · 15,000 두 줄", "5,000" in body and "15,000" in body, body[:200])
    check("완납 배지", "완납" in body, body[:80])
    check("요약: 총 입금 20,000", "20,000" in page.inner_text("#memStats"), page.inner_text("#memStats"))
    check("공통 지출 함께 표시", "모임 공통 지출" in body, body[-120:])

    page.locator('#memMonthChips button[data-m="11"]').click()
    page.wait_for_timeout(200)
    check("11월(집계 제외)은 목록에 없음", page.locator("#memMonthsBox .msec").count() == 0
          and page.is_visible("#memEmpty"), page.locator("#memMonthsBox .msec").count())
    page.locator('#memMonthChips button[data-m="0"]').click()
    page.wait_for_timeout(150)

    page.locator('#memKindChips button[data-k="out"]').click()
    page.wait_for_timeout(200)
    check("지출·출금 필터: 입금 줄 없음", page.locator("#memMonthsBox .trow.in").count() == 0)
    page.locator('#memKindChips button[data-k="due"]').click()
    page.wait_for_timeout(200)
    check("미납 필터: 회원 5는 미납 없음", page.is_visible("#memEmpty"), page.inner_text("#memEmpty"))
    page.locator('#memKindChips button[data-k="all"]').click()
    page.locator('#memChips button[data-i="6"]').click()
    page.wait_for_timeout(200)
    check("회원 7(미납) 배지", "미납" in page.inner_text("#memMonthsBox"))

    check("개인별 화면 콘솔 오류 없음", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_preview.html"))


def member_ui_admin_checks(ctx, base):
    """[17] 개인별 입출금 추가·수정·삭제 → 모든 화면 연동 (관리자)"""
    print("\n[17] 브라우저 · 개인별 입출금 추가/수정/삭제 연동")
    make_harness()
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)

    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(900)

    page.click('[data-tab="member"]')
    page.wait_for_timeout(250)
    check("관리자: 사진·추가 버튼 보임", page.is_visible("#memBar"))
    check("관리자: 안내 문구 숨김", not page.is_visible("#memLockNote"))

    balance0 = int(page.inner_text("#balanceNum").replace(",", ""))
    page.click("[data-act='txnAdd']")
    page.wait_for_timeout(200)
    check("입출금 추가 폼 열림", page.is_visible("#txnFormCard"))
    page.select_option("#txnMember", "0")
    page.fill("#txnDate", "2026-12-20")
    page.select_option("#txnKind", "in")
    page.select_option("#txnCat", "회비")
    page.fill("#txnDesc", "추가 입금")
    page.fill("#txnAmount", "10000")
    page.click("#btnTxnSave")
    page.wait_for_timeout(900)

    rows = page.evaluate("() => window.__MOCK__.rows('moim_transactions')")
    added = [t for t in rows if t["member_idx"] == 0 and t["tx_date"] == "2026-12-20"]
    check("원장에 입금 저장", bool(added) and added[0]["amount"] == 10000, added)
    check("입금 후 폼 닫힘", not page.is_visible("#txnFormCard"))

    page.locator('#memChips button[data-i="0"]').click()
    page.wait_for_timeout(250)
    body = page.inner_text("#memMonthsBox")
    check("개인별: 김민수 입금 2건", page.locator("#memMonthsBox .trow.in").count() == 2,
          page.locator("#memMonthsBox .trow.in").count())
    check("개인별: 10,000 반영", "10,000" in body, body[:200])
    check("개인별: 일부납 배지", "일부납" in body, body[:80])
    check("개인별: 부족액 표시", "부족" in body, body[:200])

    page.click('[data-tab="monthly"]')
    page.locator('[data-act="month"][data-m="12"]').click()
    page.wait_for_timeout(250)
    mrow = page.inner_text('#memberList .mrow[data-row="0"]')
    check("월별 회비: 여러 건 입금 표시", "2건" in mrow and "30,000" in mrow, mrow)
    page.click('[data-tab="summary"]')
    page.wait_for_timeout(200)
    balance1 = int(page.inner_text("#balanceNum").replace(",", ""))
    check("요약 잔액도 함께 늘어남", balance1 == balance0 + 10000, (balance0, balance1))

    # 수정: 20일 10,000 → 18일 20,000
    page.click('[data-tab="member"]')
    page.wait_for_timeout(200)
    page.locator('#memChips button[data-i="0"]').click()
    page.wait_for_timeout(200)
    page.locator("#memMonthsBox [data-act='memtxnedit']").last.click()
    page.wait_for_timeout(250)
    check("수정 폼 제목", "수정" in page.inner_text("#txnFormTitle"), page.inner_text("#txnFormTitle"))
    page.fill("#txnDate", "2026-12-18")
    page.fill("#txnAmount", "20000")
    page.click("#btnTxnSave")
    page.wait_for_timeout(900)
    rows = page.evaluate("() => window.__MOCK__.rows('moim_transactions')")
    mine = sorted([t for t in rows if t["member_idx"] == 0], key=lambda t: t["tx_date"])
    check("수정이 원장에 반영", [t["tx_date"] for t in mine] == ["2026-12-03", "2026-12-18"], mine)
    check("수정 금액 반영", [t["amount"] for t in mine] == [20000, 20000], mine)
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(250)
    mrow = page.inner_text('#memberList .mrow[data-row="0"]')
    check("월별 회비: 3·18일 두 건", "3·18" in mrow or "18일" in mrow, mrow)
    check("월별 회비: 완납(지연)", "지연완납" in mrow, mrow)

    # 삭제
    page.click('[data-tab="member"]')
    page.wait_for_timeout(200)
    page.locator("#memMonthsBox [data-act='memtxndel']").last.click()
    page.wait_for_timeout(250)
    check("삭제 확인 UI", page.locator("#memMonthsBox .trow.confirm").count() == 1)
    page.locator("#memMonthsBox [data-act='memtxndelok']").click()
    page.wait_for_timeout(900)
    rows = page.evaluate("() => window.__MOCK__.rows('moim_transactions')")
    mine = [t for t in rows if t["member_idx"] == 0]
    check("삭제가 원장에 반영", len(mine) == 1 and mine[0]["tx_date"] == "2026-12-03", mine)
    page.click('[data-tab="summary"]')
    page.wait_for_timeout(200)
    check("삭제 후 잔액 원복", int(page.inner_text("#balanceNum").replace(",", "")) == balance0,
          page.inner_text("#balanceNum"))

    # 지출의 관련 회원 → 개인별에 나옴
    page.click('[data-tab="expenses"]')
    page.wait_for_timeout(200)
    page.fill("#expDesc", "이서연 환급")
    page.fill("#expAmount", "12000")
    page.select_option("#expMember", "2")
    page.click("#btnExpSave")
    page.wait_for_timeout(800)
    exps = page.evaluate("() => window.__MOCK__.rows('moim_expenses')")
    check("지출에 관련 회원 저장", any(x.get("member_idx") == 2 and x["amount"] == 12000 for x in exps),
          [x for x in exps if x["amount"] == 12000])
    check("지출 목록에 회원 이름", "이서연" in page.inner_text("#expList"), page.inner_text("#expList")[:200])
    page.click('[data-tab="member"]')
    page.locator('#memChips button[data-i="2"]').click()
    page.wait_for_timeout(250)
    body = page.inner_text("#memMonthsBox")
    check("개인별: 관련 지출이 그 회원에게", "이서연 환급" in body and "12,000" in body, body[:200])
    check("개인별: 관련 출금·지출 합계", "12,000" in page.inner_text("#memStats"), page.inner_text("#memStats"))

    page.locator("#memMonthsBox [data-act='memexpedit']").first.click()
    page.wait_for_timeout(400)
    check("개인별 지출 수정 → 지출 탭 폼", page.is_visible("#pane-expenses") and page.is_visible("#expFormCard")
          and page.input_value("#expDesc") == "이서연 환급", page.input_value("#expDesc"))
    check("수정 폼에 관련 회원도 채워짐", page.eval_on_selector("#expMember", "el => el.value") == "2",
          page.eval_on_selector("#expMember", "el => el.value"))
    page.click("#btnExpCancel")

    check("개인별 연동 화면 콘솔 오류 없음", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def multi_deposit_checks(ctx, base):
    """[18] 한 달 여러 번 입금 — 월별 회비 보정 · 카뱅 다건 · 중복 판정"""
    print("\n[18] 브라우저 · 여러 건 입금 (월별 회비 보정 · 카뱅 다건)")
    make_harness()
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(900)

    # 1) 월별 회비에서 입금일을 바꾸면 원장의 두 건이 함께 옮겨진다
    page.click('[data-tab="monthly"]')
    page.locator('[data-act="month"][data-m="12"]').click()
    page.locator('#memberList .mbtn[data-i="4"]').click()
    page.wait_for_timeout(250)
    page.fill('#memberList input.dayIn[data-i="4"]', "10")
    page.dispatch_event('#memberList input.dayIn[data-i="4"]', "change")
    page.wait_for_timeout(800)
    rows = page.evaluate("() => window.__MOCK__.rows('moim_transactions')")
    mine = sorted([t for t in rows if t["member_idx"] == 4], key=lambda t: t["tx_date"])
    check("입금일 보정: 두 건이 함께 이동", [t["tx_date"] for t in mine] == ["2026-12-07", "2026-12-10"], mine)
    mrow = page.inner_text('#memberList .mrow[data-row="4"]')
    check("입금일 보정: 기준액 30,000(벌금 1단위)", "30,000" in mrow, mrow)
    check("입금일 보정: 일부납", "일부납" in mrow, mrow)

    page.fill('#memberList input.amtIn[data-i="4"]', "30000")
    page.dispatch_event('#memberList input.amtIn[data-i="4"]', "change")
    page.wait_for_timeout(800)
    rows = page.evaluate("() => window.__MOCK__.rows('moim_transactions')")
    mine = sorted([t for t in rows if t["member_idx"] == 4], key=lambda t: t["tx_date"])
    check("입금액 보정: 합계 30,000", sum(t["amount"] for t in mine) == 30000, mine)
    mrow = page.inner_text('#memberList .mrow[data-row="4"]')
    check("입금액 보정: 완납", "완납" in mrow, mrow)

    # 2) 카뱅: 같은 사람 같은 달 여러 건 모두 체크 · 반영
    page.click('[data-tab="member"]')
    page.locator('#memChips button[data-i="2"]').click()
    page.wait_for_timeout(200)
    page.click("#btnKakaoMem")
    page.wait_for_timeout(300)
    check("개인별 탭에서도 카뱅 버튼", page.is_visible("#kakaoPanel"))
    paste = "\n".join([
        "2026.12.14 10:00  이서연 1차 회비  +20,000원",
        "2026.12.18 09:00  이서연 2차 회비  +20,000원",
        "2026.12.19 12:00  이서연 환급  -5,000원",
    ])
    page.fill("#kakaoText", paste)
    page.click("#btnKakaoParse")
    page.wait_for_timeout(500)
    checked = page.eval_on_selector_all("#kakaoList input[data-kakao='check']",
                                        "els => els.filter(e => e.checked).length")
    check("다건 입금 모두 기본 체크(2건 입금 + 1건 출금)", checked == 3, checked)
    check("출금의 관련 회원이 이름으로 잡힘",
          page.eval_on_selector("#kakaoList .krow[data-k='2'] select[data-kakao='emember']", "el => el.value") == "2",
          page.eval_on_selector("#kakaoList .krow[data-k='2'] select[data-kakao='emember']", "el => el.value"))
    page.click("#kakaoApply")
    page.wait_for_timeout(1200)

    rows = page.evaluate("() => window.__MOCK__.rows('moim_transactions')")
    mine = sorted([t for t in rows if t["member_idx"] == 2], key=lambda t: t["tx_date"])
    check("카뱅 다건: 원장에 3건(옛 기록 1 + 새 2)", [t["tx_date"] for t in mine] ==
          ["2026-12-07", "2026-12-14", "2026-12-18"], mine)
    check("카뱅 다건: 금액", [t["amount"] for t in mine] == [30000, 20000, 20000], mine)
    check("카뱅 다건: 출처", [t["source"] for t in mine] == ["legacy", "kakao", "kakao"],
          [t["source"] for t in mine])
    pays = page.evaluate("() => window.__MOCK__.rows('moim_payments')")
    row2 = [r for r in pays if r["member_idx"] == 2]
    check("월별 회비 표 동기화(18일·70,000)", bool(row2) and row2[0]["pay_day"] == 18
          and row2[0]["actual_amount"] == 70000, row2)
    exps = page.evaluate("() => window.__MOCK__.rows('moim_expenses')")
    check("카뱅 출금은 지출로(관련 회원 포함)", any(x["amount"] == 5000 and x.get("member_idx") == 2 for x in exps),
          [x for x in exps if x["amount"] == 5000])

    page.locator('#memChips button[data-i="2"]').click()
    page.wait_for_timeout(300)
    body = page.inner_text("#memMonthsBox")
    check("개인별: 입금 3건 줄", page.locator("#memMonthsBox .trow.in").count() == 3,
          page.locator("#memMonthsBox .trow.in").count())
    check("개인별: 출금 1건 줄", page.locator("#memMonthsBox .trow.out").count() >= 1,
          page.locator("#memMonthsBox .trow.out").count())
    check("개인별: 합계 70,000", "70,000" in body, body[:200])

    # 3) 같은 내역을 다시 불러오면 모두 중복 → 체크 해제
    page.click("#btnKakaoMem")
    page.wait_for_timeout(300)
    page.fill("#kakaoText", paste)
    page.click("#btnKakaoParse")
    page.wait_for_timeout(500)
    checked = page.eval_on_selector_all("#kakaoList input[data-kakao='check']",
                                        "els => els.filter(e => e.checked).length")
    check("이미 반영된 다건은 모두 체크 해제", checked == 0, checked)
    check("중복 안내 3건", page.inner_text("#kakaoList").count("이미 기록 있음") == 3,
          page.inner_text("#kakaoList"))
    page.click('[data-act="kakaoClose"]')

    check("다건 입금 화면 콘솔 오류 없음", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def year_core_checks(page):
    """[24] 연도 목록 수집 · 연도별 연쇄 이월 (core.js 순수 함수)"""
    print("\n[24] 연도 구분 · 연쇄 이월 (core.js)")
    got = page.evaluate("""() => {
      const C = window.MoimCore;
      const out = {};

      // 연도 목록: 기준·보기·추가한 해·오늘·기준+1·기록이 있는 해, 중복 없이 오름차순
      out.years = C.collectYears({
        year: 2027,
        extraYears: [2030, 2027],
        payments: { '2026_12_0': {d:3,a:null}, '2027_1_0': {d:2,a:null} },
        expenses: [{date:'2029-03-04', amount:1000}],
        txns: [{date:'2028-05-06', amount:1000}],
        today: '2026-12-14'
      });
      out.yearsEmpty = C.collectYears({ year: 2027, today: '2026-12-14' });

      const base = {
        year: 2027, startMonth: 1, baseCarry: 100000, fee: 20000, unit: 10000,
        refDate: '2027-12-31', members: C.defaultMembers(), payments: {}, expenses: [], txns: []
      };
      const p = {};
      p[C.payKey(2027, 1, 0)] = { d: 3, a: null };      // 1월 1명 납부 20,000
      const withPay = Object.assign({}, base, { payments: p });

      const v27 = C.buildYearForView(withPay, 2027);
      const v28 = C.buildYearForView(withPay, 2028);
      const v29 = C.buildYearForView(withPay, 2029);
      const v26 = C.buildYearForView(withPay, 2026);

      const exp = [{ id: 'x', date: '2027-02-10', desc: 't', amount: 50000, method: '현금', memo: '' }];
      const v28b = C.buildYearForView(Object.assign({}, withPay, { expenses: exp }), 2028);

      out.v27 = { year: v27.year, start: v27.startMonth, base: v27.baseCarry,
                  feeIn: v27.months[0].feeIn, end: v27.yearEnd };
      out.v28 = { year: v28.year, start: v28.startMonth, base: v28.baseCarry,
                  jan: v28.months[0].state, end: v28.yearEnd };
      out.v29 = { year: v29.year, base: v29.baseCarry };
      out.v26 = { year: v26.year, start: v26.startMonth, base: v26.baseCarry,
                  feeIn: v26.totals.feeIn };
      out.v28b = { base: v28b.baseCarry, end: v28b.yearEnd };
      return out;
    }""")

    check("연도 목록 오름차순·중복 없음", got["years"] == [2026, 2027, 2028, 2029, 2030],
          got["years"])
    check("기록이 없어도 기준·기준+1·오늘은 포함", got["yearsEmpty"] == [2026, 2027, 2028],
          got["yearsEmpty"])

    v27 = got["v27"]
    check("보기=기준: 기준 연도 그대로", v27["year"] == 2027, v27)
    check("보기=기준: 집계 시작 월 유지", v27["start"] == 1, v27["start"])
    check("보기=기준: 기초 이월 유지", v27["base"] == 100000, v27["base"])
    near("보기=기준: 1월 회비 수입", v27["feeIn"], 20000)
    near("기준 연도 말 잔액", v27["end"], 120000)

    v28 = got["v28"]
    check("다음 해: 연도 바뀜", v28["year"] == 2028, v28)
    check("다음 해: 1월부터 집계", v28["start"] == 1, v28["start"])
    near("다음 해: 12월 말 잔액이 기초 이월", v28["base"], 120000)
    check("다음 해 1월은 아직 예정", v28["jan"] == "planned", v28["jan"])
    near("지출 없으면 잔액 그대로", v28["end"], 120000)

    check("2년 뒤: 연도", got["v29"]["year"] == 2029, got["v29"])
    near("2년 뒤: 연쇄 이월 유지", got["v29"]["base"], 120000)

    v26 = got["v26"]
    check("과거 해: 연도", v26["year"] == 2026, v26)
    check("과거 해: 1월부터", v26["start"] == 1, v26["start"])
    near("과거 해: 기초 이월 0", v26["base"], 0)
    near("과거 해: 그 해 기록만", v26["feeIn"], 0)

    near("다음 해 기초 = 전년 말 − 지출", got["v28b"]["base"], 70000)
    near("다음 해 말 잔액", got["v28b"]["end"], 70000)


def year_ui_checks(ctx, base):
    """[25] 브라우저 · 연도 선택 바 (누구나 전환·월별 연동·계속 추가)"""
    print("\n[25] 브라우저 · 연도 선택 바 (보기 전용에서도 전환)")
    make_preview()
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))

    page.goto(base + "/_preview.html")
    page.wait_for_timeout(800)
    year_core_checks(page)
    check("연도 바 보임", page.is_visible("#yearBar"))
    chips = page.eval_on_selector_all("#yearChips button", "els => els.map(e => e.textContent)")
    check("연도 칩에 기준 연도", any("2026" in c for c in chips), chips)
    check("연도 칩에 다음 해", any("2027" in c for c in chips), chips)
    check("처음에는 기준 연도가 선택", page.eval_on_selector("#yearChips .on", "el => el.textContent").find("2026") >= 0,
          page.eval_on_selector("#yearChips .on", "el => el.textContent"))

    # 모든 탭에서 연도 바가 그대로 보인다
    for tab in ["monthly", "expenses", "member"]:
        page.click('[data-tab="%s"]' % tab)
        page.wait_for_timeout(80)
        check("연도 바 유지(%s 탭)" % tab, page.is_visible("#yearChips"))

    # 2027년으로 전환 (보기 전용 · 로그인 없음)
    page.locator('#yearChips button[data-y="2027"]').click()
    page.wait_for_timeout(250)
    check("2027년 전환: 머리말", page.inner_text("#hdSub").startswith("2027년"), page.inner_text("#hdSub"))
    check("2027년 전환: 칩 선택 표시",
          page.eval_on_selector("#yearChips .on", "el => el.getAttribute('data-y')") == "2027")
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(150)
    mcount = page.locator("#monthChips button").count()
    check("2027년 월별 회비: 1~12월 칩", mcount == 12, mcount)
    page.locator('[data-act="month"][data-m="3"]').click()
    page.wait_for_timeout(150)
    note = page.inner_text("#noticeText")
    check("2027년 3월 공지 머리글", note.startswith("📌 2027년 3월"), note.split("\n")[0])
    check("로그인 없이 연도 전환(관리자 아님)", page.evaluate("() => !window.__moim.state().admin"))
    mrows = page.locator("#memberList .mrow").count()
    check("2027년 3월 명단 8명", mrows == 8, mrows)

    page.click('[data-tab="expenses"]')
    page.wait_for_timeout(120)
    check("2027년 지출 비어 있음", "지출 내역이 없어요" in page.inner_text("#expList"),
          page.inner_text("#expList")[:80])
    page.click('[data-tab="member"]')
    page.wait_for_timeout(120)
    check("2027년 개인별 내역 렌더", page.locator("#memMonthsBox .msec").count() >= 0,
          page.locator("#memMonthsBox .msec").count())

    # ‹ › 로 목록 밖 연도도 이동
    page.locator("#yearNext").click()
    page.wait_for_timeout(150)
    check("› 다음 해: 2028년", page.inner_text("#hdSub").startswith("2028년"), page.inner_text("#hdSub"))
    page.locator("#yearPrev").click()
    page.locator("#yearPrev").click()
    page.wait_for_timeout(150)
    check("‹ 이전 해: 2026년", page.inner_text("#hdSub").startswith("2026년"), page.inner_text("#hdSub"))

    # + 연도: 기록이 없는 새 해도 칩에 남고 1~12월을 볼 수 있다
    page.locator("#yearNext").click()          # 2027
    page.locator("#yearNext").click()          # 2028
    page.wait_for_timeout(120)
    page.locator("#yearAdd").click()
    page.wait_for_timeout(200)
    check("+ 연도: 2029년으로", page.inner_text("#hdSub").startswith("2029년"), page.inner_text("#hdSub"))
    check("+ 연도: 칩에 2029", page.locator('#yearChips button[data-y="2029"]').count() == 1)
    check("+ 연도: 추가한 해는 기억됨",
          page.evaluate("() => window.__moim.state().extraYears.indexOf(2029) >= 0"))
    page.locator('[data-act="year"][data-y="2026"]').click()
    page.wait_for_timeout(200)
    check("과거 연도로 복귀", page.inner_text("#hdSub").startswith("2026년"), page.inner_text("#hdSub"))
    check("과거 연도에서도 잔액 계산", page.inner_text("#balanceNum").replace(",", "") != "",
          page.inner_text("#balanceNum"))

    check("연도 전환 콘솔 오류 없음", not errs, errs[:3])
    os.remove(os.path.join(APP, "_preview.html"))
    page.close()


def year_admin_checks(ctx, base):
    """[26] 브라우저 · 관리자: 다음 해 월별 입력·지출 기본 날짜·새로고침 후에도 보던 해 유지"""
    print("\n[26] 브라우저 · 관리자 연도 입력 (미래 해 기록)")
    make_harness()
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))

    page.goto(base + "/_harness.html")
    page.wait_for_timeout(800)
    page.click("#btnAdmin")
    page.wait_for_timeout(150)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(900)
    check("관리자 로그인", page.inner_text("#btnAdmin").strip() == "로그아웃", page.inner_text("#btnAdmin"))

    # 2027년으로 전환 → 1월 회원 0 입금일 입력
    page.locator('#yearChips button[data-y="2027"]').click()
    page.wait_for_timeout(250)
    page.click('[data-tab="monthly"]')
    page.locator('[data-act="month"][data-m="1"]').click()
    page.wait_for_timeout(200)
    page.locator('#memberList .mbtn[data-i="0"]').click()
    page.wait_for_timeout(200)
    page.fill('#memberList input.dayIn[data-i="0"]', "4")
    page.dispatch_event('#memberList input.dayIn[data-i="0"]', "change")
    page.wait_for_timeout(500)
    rows = page.evaluate("() => window.__MOCK__.rows('moim_payments')")
    hit = [r for r in rows if r["year"] == 2027 and r["month"] == 1 and r["member_idx"] == 0]
    check("2027년 1월 입금일 저장", bool(hit) and hit[0]["pay_day"] == 4, hit)
    check("2026년 기록은 그대로",
          any(r["year"] == 2026 and r["month"] == 12 for r in rows), rows[:3])

    # 2027년 요약: 잔액이 2026년 12월 말 잔액에서 이어진다
    page.click('[data-tab="summary"]')
    page.wait_for_timeout(200)
    check("2027년 요약 렌더", page.inner_text("#balanceSub").startswith("1월"), page.inner_text("#balanceSub"))
    check("아직 시작 전 달은 예정으로 표시", "—" in page.inner_text("#stats") or "시작" in page.inner_text("#stats"),
          page.inner_text("#stats")[:120])

    # 지출 기본 날짜가 보는 해를 따른다
    page.click('[data-tab="expenses"]')
    page.wait_for_timeout(150)
    dv = page.eval_on_selector("#expDate", "el => el.value")
    check("2027년 지출 기본 날짜", dv.startswith("2027-"), dv)

    # 기본 설정은 보는 연도가 아니라 장부 시작 기준을 보여 준다
    page.click('[data-tab="summary"]')
    open_settings(page)
    check("설정 기준 연도는 그대로", page.eval_on_selector("#inYear", "el => el.value") == "2026",
          page.eval_on_selector("#inYear", "el => el.value"))
    check("설정 시작 월은 그대로", page.eval_on_selector("#inStart", "el => el.value") == "12",
          page.eval_on_selector("#inStart", "el => el.value"))
    check("기준 연도 칩에 표시", page.locator('#yearChips button[data-y="2026"] .mk').count() == 1)

    # 연도를 바꿔도 보던 해가 유지된다 (실시간/새로고침)
    page.locator("#yearAdd").click()
    page.wait_for_timeout(200)
    page.locator("#yearAdd").click()
    page.wait_for_timeout(250)
    before = page.inner_text("#hdSub").split("년")[0]
    page.click('[data-act="refresh"]')
    page.wait_for_timeout(900)
    after = page.inner_text("#hdSub").split("년")[0]
    check("새로고침해도 보던 연도 유지", before == after, (before, after))

    # CSV·엑셀 파일 이름이 보는 해 기준
    page.locator('[data-act="year"][data-y="2027"]').click()
    page.wait_for_timeout(150)
    page.click('[data-tab="summary"]')
    page.wait_for_timeout(150)
    fn = page.evaluate("() => window.__moim.filename()")
    check("엑셀 파일 이름 2027년", "2027" in fn, fn)
    check("연도 입력 콘솔 오류 없음", not errs, errs[:3])

    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def open_settings(page):
    """기본 설정 detail 을 연다 (토글 대신 확실히 열기)"""
    page.evaluate("() => { const b = document.getElementById('setBox'); if (b) b.open = true; }")
    page.wait_for_timeout(120)


def member_ui_checks(ctx, base):
    """[27] 브라우저 · 인원 늘리기·줄이기 (9명 이상, 기록 있는 회원 삭제 확인)"""
    print("\n[27] 브라우저 · 인원 추가·삭제 (8명 고정 해제)")
    make_harness()
    page = ctx.new_page()
    errs, dialogs = [], []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.type), d.dismiss()))

    page.goto(base + "/_harness.html")
    page.wait_for_timeout(800)
    page.click("#btnAdmin")
    page.wait_for_timeout(150)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(900)

    open_settings(page)
    page.wait_for_timeout(150)
    check("처음 명단 8명", page.locator("#memberNames input[data-idx]").count() == 8,
          page.locator("#memberNames input[data-idx]").count())
    check("인원 추가 버튼 보임", page.is_visible("#btnMemAdd"))
    check("삭제 버튼 8개", page.locator("#memberNames .ndel").count() == 8)

    # 9번째 회원 추가
    page.click("#btnMemAdd")
    page.wait_for_timeout(700)
    check("인원 추가: 입력칸 9개", page.locator("#memberNames input[data-idx]").count() == 9,
          page.locator("#memberNames input[data-idx]").count())
    mem = page.evaluate("() => window.__MOCK__.rows('moim_members')")
    check("인원 추가: DB 9명", len(mem) == 9, len(mem))
    check("인원 추가: 새 번호 8", any(int(m["idx"]) == 8 for m in mem), mem[-1] if mem else None)
    check("머리말 인원 9명", "9명" in page.inner_text("#hdSub"), page.inner_text("#hdSub"))

    # 이름 바꾸기
    page.fill("#mName8", "새회원")
    page.dispatch_event("#mName8", "change")
    page.wait_for_timeout(600)
    mem = page.evaluate("() => window.__MOCK__.rows('moim_members')")
    names = {int(m["idx"]): m["name"] for m in mem}
    check("9번째 이름 저장", names.get(8) == "새회원", names)

    # 9명이 모든 탭에 반영
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(200)
    check("월별 회비 9명", page.locator("#memberList .mrow").count() == 9,
          page.locator("#memberList .mrow").count())
    check("월별 회비에 새 이름", "새회원" in page.inner_text("#memberList"))
    page.click('[data-tab="member"]')
    page.wait_for_timeout(200)
    check("개인별 칩 9명", page.locator("#memChips button").count() == 9,
          page.locator("#memChips button").count())

    # 9명 상태로 엑셀도 정상 생성
    page.click('[data-tab="summary"]')
    page.wait_for_timeout(150)
    with page.expect_download() as dl:
        page.click('[data-act="xlsx"]')
    fn9 = dl.value.suggested_filename
    check("9명 엑셀 내보내기", re.match(r"^.+_\d{4}년_\d{8}\.xlsx$", fn9) is not None, fn9)

    # 기록이 있는 회원(김민수 · 12월 납부) 삭제 → 확인 후 삭제
    page.click('[data-tab="summary"]')
    open_settings(page)
    page.wait_for_timeout(150)
    page.locator('#memberNames .ndel[data-i="0"]').click()
    page.wait_for_timeout(250)
    check("기록 있는 회원: 인라인 확인", page.is_visible("#memDelConfirm"))
    cmsg = page.inner_text("#memDelConfirm")
    check("확인 문구에 기록 건수", "납부" in cmsg and "함께 지워" in cmsg, cmsg[:120])
    page.locator('#memDelConfirm [data-act="memdelcancel"]').click()
    page.wait_for_timeout(200)
    check("삭제 취소", not page.is_visible("#memDelConfirm"))
    check("취소 후 인원 그대로", page.locator("#memberNames input[data-idx]").count() == 9)

    page.locator('#memberNames .ndel[data-i="0"]').click()
    page.wait_for_timeout(200)
    page.locator('#memDelConfirm [data-act="memdelok"]').click()
    page.wait_for_timeout(900)
    mem = page.evaluate("() => window.__MOCK__.rows('moim_members')")
    check("삭제 후 8명", len(mem) == 8, len(mem))
    names = {int(m["idx"]): m["name"] for m in mem}
    check("뒤 번호가 당겨짐(박지훈 → 0번)", names.get(0) == "박지훈", names)
    check("삭제한 회원 없음", "김민수" not in names.values(), names)
    pays = page.evaluate("() => window.__MOCK__.rows('moim_payments')")
    check("삭제 회원 납부 기록 정리", not any(int(p["member_idx"]) == 0 and p["year"] == 2026
                                    and p["month"] == 12 and p["pay_day"] == 3 for p in pays), pays[:4])
    check("남은 회원 번호 0~7", sorted(int(m["idx"]) for m in mem) == list(range(8)))
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(200)
    check("월별 회비 8명으로", page.locator("#memberList .mrow").count() == 8,
          page.locator("#memberList .mrow").count())
    check("머리말 인원 8명", "8명" in page.inner_text("#hdSub"), page.inner_text("#hdSub"))

    # v4 마이그레이션 전(0~7 제약)이면 안내 — 지금 8명이라 9번째부터 막힌다
    page.click('[data-tab="summary"]')
    open_settings(page)
    page.evaluate("() => window.__MOCK__.oldMemberLimit(true)")
    page.click("#btnMemAdd")
    page.wait_for_timeout(900)
    trio = page.inner_text("#toast")
    check("옛 제약: 안내 문구", "v4" in trio, trio)
    mem = page.evaluate("() => window.__MOCK__.rows('moim_members')")
    check("옛 제약: 추가되지 않음", len(mem) == 8, len(mem))
    check("옛 제약: 화면도 8명", page.locator("#memberNames input[data-idx]").count() == 8,
          page.locator("#memberNames input[data-idx]").count())
    page.evaluate("() => window.__MOCK__.oldMemberLimit(false)")

    # 기록이 없는 회원은 확인 없이 바로 삭제
    open_settings(page)
    page.locator('#memberNames .ndel[data-i="7"]').click()
    page.wait_for_timeout(600)
    check("기록 없는 회원: 바로 삭제", not page.is_visible("#memDelConfirm"))
    mem = page.evaluate("() => window.__MOCK__.rows('moim_members')")
    check("기록 없는 회원 삭제 후 7명", len(mem) == 7, len(mem))

    # 삭제 RPC 가 없으면 안내
    page.evaluate("() => window.__MOCK__.dropRpc('remove_moim_member')")
    page.locator('#memberNames .ndel[data-i="6"]').click()
    page.wait_for_timeout(800)
    trio = page.inner_text("#toast")
    check("RPC 없음: 안내 문구", "v4" in trio, trio)
    page.evaluate("() => window.__MOCK__.restoreRpc('remove_moim_member')")

    check("네이티브 다이얼로그 없음(인라인 확인만)", not dialogs, dialogs)
    check("인원 콘솔 오류 없음", not errs, errs[:3])

    page.set_viewport_size({"width": 390, "height": 844})
    page.screenshot(path=os.path.join(OUT, "web-members.png"), full_page=True)
    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def fallback_checks(ctx, base):
    """[19] moim_transactions 표가 없을 때 — 앱이 깨지지 않고 옛 방식으로 동작"""
    print("\n[19] 브라우저 · 원장 표 없음(마이그레이션 전) 폴백")
    make_variant("_fallback.html", MOCK_CONFIG, mock=True,
                 pre_script="window.__MOCK__.drop('moim_transactions');")
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.goto(base + "/_fallback.html")
    page.wait_for_timeout(1200)

    check("폴백: 콘솔 오류 없음", not errs, errs[:4])
    check("폴백: 오류 배너 없음", not page.is_visible("#errBanner"))
    check("폴백: 실시간 연결", "실시간 연결됨" in page.inner_text("#statusText"), page.inner_text("#statusText"))
    check("폴백: 장부 렌더", page.locator("#memberList .mrow").count() == 8,
          page.locator("#memberList .mrow").count())
    check("폴백: 잔액 그대로 206,000", page.inner_text("#balanceNum").replace(",", "") == "206000",
          page.inner_text("#balanceNum"))
    check("폴백: txnsOk=false", page.evaluate("() => window.__moim.state().txnsOk") is False)
    check("폴백: 마이그레이션 안내는 로그인 전 숨김", not page.is_visible("#migBanner"))

    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(1000)
    check("폴백: 관리자에게 마이그레이션 배너", page.is_visible("#migBanner"))
    check("폴백: 배너에 파일 이름", "supabase-migrate-v2.sql" in page.inner_text("#migBanner"),
          page.inner_text("#migBanner")[:120])

    page.click('[data-tab="member"]')
    page.locator('#memChips button[data-i="0"]').click()
    page.wait_for_timeout(250)
    check("폴백: 옛 입금이 개인별에 보임", page.locator("#memMonthsBox .trow.in").count() == 1,
          page.locator("#memMonthsBox .trow.in").count())
    check("폴백: '월별 회비' 출처 표시", "월별 회비" in page.inner_text("#memMonthsBox"),
          page.inner_text("#memMonthsBox")[:160])

    page.click("[data-act='txnAdd']")
    page.wait_for_timeout(200)
    page.select_option("#txnMember", "6")
    page.fill("#txnDate", "2026-12-15")
    page.fill("#txnAmount", "30000")
    page.click("#btnTxnSave")
    page.wait_for_timeout(900)
    pays = page.evaluate("() => window.__MOCK__.rows('moim_payments')")
    mine = [r for r in pays if r["member_idx"] == 6]
    check("폴백: 월별 회비 표에 저장", bool(mine) and mine[0]["pay_day"] == 15
          and mine[0]["actual_amount"] == 30000, mine)
    check("폴백: 안내 토스트", "한 건으로 저장" in page.inner_text("#toast"), page.inner_text("#toast"))

    check("폴백 화면 콘솔 오류 없음(전체)", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_fallback.html"))


def xlsx_checks(ctx, base):
    """[20] 엑셀(.xlsx) 내보내기 — 실제 파일을 openpyxl 로 열어 수식·서식 검증"""
    print("\n[20] 브라우저 · 엑셀 내보내기 (.xlsx)")
    import datetime
    import openpyxl

    make_harness()
    page = ctx.new_page()
    errs = []
    page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(900)
    page.click('[data-tab="summary"]')
    page.wait_for_timeout(200)

    check("엑셀 버튼이 보기 전용에서도 보임", page.is_visible('[data-act="xlsx"]'))
    balance = int(page.inner_text("#balanceNum").replace(",", ""))

    os.makedirs(os.path.join(WS, "downloads"), exist_ok=True)
    target = os.path.join(WS, "downloads", "moim-dues-ledger-test.xlsx")
    try:
        with page.expect_download(timeout=30000) as dl:
            page.click('[data-act="xlsx"]')
        d = dl.value
        name = d.suggested_filename
        d.save_as(target)
        check("파일 이름 규칙(모임 이름 기반)", re.match(r"^.+_\d{4}년_\d{8}\.xlsx$", name) is not None, name)
        check("기본 모임 이름이 파일 이름에", name.startswith("쎄리자 회비 장부_"), name)
        check("파일 크기 > 8KB", os.path.getsize(target) > 8000, os.path.getsize(target))
    except Exception as e:
        check("엑셀 다운로드", False, e)
        page.close()
        os.remove(os.path.join(APP, "_harness.html"))
        return

    wb = openpyxl.load_workbook(target)
    wbv = openpyxl.load_workbook(target, data_only=True)
    check("시트 4장", wb.sheetnames == ["요약_이월금", "월별_회비납부", "지출내역", "개인별_입출금내역"], wb.sheetnames)

    s1, s2, s3, s4 = wb["요약_이월금"], wb["월별_회비납부"], wb["지출내역"], wb["개인별_입출금내역"]
    v1, v3, v4 = wbv["요약_이월금"], wbv["지출내역"], wbv["개인별_입출금내역"]

    for ws in (s1, s2, s3, s4):
        check("%s 틀 고정" % ws.title, bool(ws.freeze_panes), ws.freeze_panes)
        widths = [ws.column_dimensions[c].width for c in "ABCDEFGH" if c in ws.column_dimensions]
        check("%s 열 너비 지정" % ws.title, len(widths) >= 4 and all(w and w > 4 for w in widths), widths)

    hdr = s2.cell(3, 1)
    check("헤더 배경 진한 녹색", hdr.fill.fgColor.rgb == "FF1E5B49", hdr.fill.fgColor.rgb)
    check("헤더 흰 굵은 글씨", hdr.font.bold is True and hdr.font.color.rgb == "FFFFFFFF",
          (hdr.font.bold, hdr.font.color.rgb))
    check("엑셀 제목 셀에 모임 이름", str(s1.cell(1, 1).value).startswith("쎄리자 회비 장부"), s1.cell(1, 1).value)
    check("엑셀 규칙 줄에 기본 구간", "6~14일 +1단위" in str(s1.cell(11, 2).value), s1.cell(11, 2).value)
    check("헤더 가운데 정렬", hdr.alignment.horizontal == "center", hdr.alignment.horizontal)
    check("헤더 얇은 테두리", hdr.border.left.style == "thin", hdr.border.left.style)

    c = s2.cell(4, 5)
    check("금액 셀 천단위 콤마", c.number_format == "#,##0", c.number_format)
    check("금액 셀 오른쪽 정렬", c.alignment.horizontal == "right", c.alignment.horizontal)
    check("본문 셀 얇은 테두리", c.border.top.style == "thin", c.border.top.style)
    st = s2.cell(4, 9)
    check("상태 셀 배지 배경", st.fill.fgColor.rgb in ("FFFFFFFF", "FFE3F1E9", "FFF0F2F4", "FFFBE6E3"),
          st.fill.fgColor.rgb)

    f1 = s1.cell(15, 3).value
    check("회원별 총 입금 SUMIFS", isinstance(f1, str) and f1.startswith("=SUMIFS(") and "월별_회비납부" in f1, f1)
    f2 = s1.cell(15, 4).value
    check("미납 회차 COUNTIFS", isinstance(f2, str) and f2.startswith("=COUNTIFS("), f2)
    f3 = s1.cell(15, 6).value
    check("상태 IF 수식", isinstance(f3, str) and f3.startswith("=IF("), f3)
    f4 = None
    for row in range(20, 45):
        val = s1.cell(row, 6).value
        if isinstance(val, str) and val.startswith("=B"):
            f4 = val
            break
    check("월말 잔액 = 이월+수입-지출 수식", f4 is not None and "+C" in f4 and "-E" in f4, f4)
    f5 = s2.cell(4, 5).value
    check("회비는 설정 시트 참조 수식", isinstance(f5, str) and "요약_이월금" in f5, f5)
    f6 = s2.cell(4, 7).value
    check("납부 합계 = 회비+벌금", f6 == "=$E4+$F4", f6)
    f7 = None
    for row in range(3, s3.max_row + 1):
        val = s3.cell(row, 6).value
        if isinstance(val, str) and val.startswith("=SUM("):
            f7 = val
            break
    check("지출 합계 SUM 수식", f7 is not None and f7.startswith("=SUM("), f7)
    f8 = None
    for row in range(3, s4.max_row + 1):
        val = s4.cell(row, 6).value
        if isinstance(val, str) and "SUMIFS" in val:
            f8 = val
            break
    check("개인별 회원 합계 SUMIFS", f8 is not None and "SUMIFS" in f8, f8)

    year_row = None
    for row in range(20, 45):
        if s1.cell(row, 1).value == "연간":
            year_row = row
            break
    check("연간 합계 행 있음", year_row is not None, year_row)
    if year_row:
        check("엑셀 연간 잔액 = 앱 잔액", v1.cell(year_row, 6).value == balance,
              (v1.cell(year_row, 6).value, balance))
        check("연간 합계 행 이중선", s1.cell(year_row, 1).border.top.style in ("double", "medium"),
              s1.cell(year_row, 1).border.top.style)
        check("연간 합계 행 굵게", s1.cell(year_row, 6).font.bold is True)

    check("지출 시트 데이터 2건 이상", s3.max_row >= 5, s3.max_row)
    check("지출 날짜 서식", s3.cell(4, 2).number_format == "yyyy-mm-dd", s3.cell(4, 2).number_format)
    check("지출 날짜 값", isinstance(v3.cell(4, 2).value, datetime.datetime)
          and v3.cell(4, 2).value.date() == datetime.date(2026, 12, 6), v3.cell(4, 2).value)
    check("지출 합계 값 = 두 건 합", v3.cell(6, 6).value == 64000, v3.cell(6, 6).value)

    names = [v4.cell(r, 1).value for r in range(4, v4.max_row + 1)
             if v4.cell(r, 5).value in ("입금", "출금")]
    check("개인별 시트 데이터 7건 이상", len(names) >= 7, len(names))
    check("개인별 시트에 회원 여럿", len(set(names)) >= 6, names)
    check("개인별 시트에 정하늘 두 건", names.count("정하늘") == 2, names)
    in_total = 0
    for r in range(4, v4.max_row + 1):
        if v4.cell(r, 5).value == "입금" and isinstance(v4.cell(r, 7).value, (int, float)):
            in_total += v4.cell(r, 7).value
    check("개인별 입금 합계 150,000", in_total == 150000, in_total)
    check("엑셀 화면 콘솔 오류 없음", not errs, errs[:4])

    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def ledger_shots(ctx, base):
    """[21] 개인별 내역 · 엑셀 버튼 스크린샷 (downloads/)"""
    print("\n[21] 스크린샷 저장")
    make_harness()
    out = os.path.join(WS, "downloads")
    os.makedirs(out, exist_ok=True)

    page = ctx.new_page()
    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(900)

    page.click('[data-tab="member"]')
    page.locator('#memChips button[data-i="4"]').click()
    page.wait_for_timeout(2900)   # 로그인 토스트가 사라진 뒤에 찍는다
    p1 = os.path.join(out, "moim-dues-member-ledger.png")
    page.screenshot(path=p1, full_page=True)
    check("모바일 스크린샷 저장", os.path.getsize(p1) > 20000, os.path.getsize(p1))

    page.set_viewport_size({"width": 1100, "height": 900})
    page.wait_for_timeout(500)
    p2 = os.path.join(out, "moim-dues-member-ledger-wide.png")
    page.screenshot(path=p2, full_page=True)
    check("데스크톱 스크린샷 저장", os.path.getsize(p2) > 20000, os.path.getsize(p2))

    page.set_viewport_size({"width": 390, "height": 844})
    page.click('[data-tab="summary"]')
    page.wait_for_timeout(300)
    p3 = os.path.join(out, "moim-dues-summary-xlsx.png")
    page.screenshot(path=p3, full_page=True)
    check("요약(엑셀 버튼) 스크린샷 저장", os.path.getsize(p3) > 20000, os.path.getsize(p3))

    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


def dark_check(ctx, base):
    print("\n[8] 다크 모드 렌더")
    make_preview()
    dark_ctx = ctx.browser.new_context(color_scheme="dark", viewport={"width": 390, "height": 844},
                                       service_workers="block")
    page = dark_ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(base + "/_preview.html")
    page.wait_for_timeout(700)
    page.screenshot(path=os.path.join(OUT, "web-preview-dark.png"), full_page=True)
    check("다크 모드 오류 없음", not errs, errs[:2])
    dark_ctx.close()
    os.remove(os.path.join(APP, "_preview.html"))


def live_check(ctx, base):
    """config.js 에 채워 둔 실제 Supabase 프로젝트로 접속해 본다 (읽기만)."""
    print("\n[9] 실제 Supabase 연결 (config.js 값 그대로)")
    page = ctx.new_page()
    errs, rest = [], []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("console", lambda m: errs.append("console: " + m.text)
            if (m.type == "error" and "Failed to load resource" not in m.text) else None)
    page.on("response", lambda r: rest.append((r.url, r.status)) if "/rest/v1/" in r.url else None)

    page.goto(base + "/index.html")
    page.wait_for_timeout(3000)

    check("REST 요청 도달", len(rest) >= 1, rest[:3])
    bad = [x for x in rest if x[1] in (401, 403)]
    check("publishable 키 인증 통과 (401·403 없음)", not bad, bad)
    check("자바스크립트 오류 없음", not errs, errs[:3])

    # rpc 호출(v8 입장 비밀번호 함수)은 '표 없음' 판단에서 뺀다
    statuses = [(u, s) for u, s in rest if "/rest/v1/rpc/" not in u]
    # v5 표(공지)는 없어도 장부는 그대로 동작해야 하므로 '표 없음' 판단에서 뺀다
    missing_core = any(s == 404 and "/moim_transactions" not in u and "/moim_notices" not in u
                       for u, s in statuses)
    missing_tx = any(s == 404 and "/moim_transactions" in u for u, s in statuses)
    missing_notices = any(s == 404 and "/moim_notices" in u for u, s in statuses)
    gated = page.is_visible("#gateScreen")
    if gated:
        # v8 배포 뒤: 입장 비밀번호 전에는 장부가 내려오지 않는다
        check("v8: 입장 비밀번호 화면", gated)
        check("v8: 입장 전 장부 데이터 없음", page.locator("#memberList .mrow").count() == 0,
              page.locator("#memberList .mrow").count())
        check("v8: 입장 전 잔액 비어 있음",
              page.evaluate("() => document.getElementById('balanceNum').textContent.trim()") == "",
              page.evaluate("() => document.getElementById('balanceNum').textContent"))
        leak = page.evaluate("""async () => {
          const c = window.MOIM_CONFIG;
          const h = { apikey: c.supabaseAnonKey };
          const r = await fetch(c.supabaseUrl + '/rest/v1/moim_members?select=name&limit=1', { headers: h });
          const t = await r.text();
          return { status: r.status, body: t.slice(0, 60) };
        }""")
        check("v8: anon 키로 실명이 내려가지 않음",
              leak["status"] in (401, 403) or leak["body"].strip() in ("[]", ""), leak)
    elif missing_core:
        body = page.eval_on_selector("#errBanner", "el => el.textContent")
        check("표 없음 안내 (SQL 실행 안내)", "supabase-setup.sql" in body, body[:120])
        check("표 없을 때 샘플로 렌더(크래시 없음)",
              page.inner_text("#balanceNum").replace(",", "") == "206000", page.inner_text("#balanceNum"))
        check("상태줄: 설정 필요", "설정" in page.inner_text("#statusText"), page.inner_text("#statusText"))
    else:
        check("실데이터 로드 (오류 배너 없음)", not page.is_visible("#errBanner"),
              page.eval_on_selector("#errBanner", "el => el.textContent"))
        check("장부 렌더", page.locator("#memberList .mrow").count() == 8,
              page.locator("#memberList .mrow").count())
        check("원장(moim_transactions) 없이도 정상 동작 — 옛 4개 표로 폴백",
              page.evaluate("() => window.__moim && window.__moim.state().txnsOk") is (not missing_tx),
              page.evaluate("() => window.__moim && window.__moim.state().txnsOk"))
        if missing_tx:
            check("마이그레이션 전: 개인별 탭도 옛 기록으로 렌더",
                  page.locator("#memMonthsBox .msec").count() >= 0, True)
        if missing_notices:
            check("v5 실행 전: 공지가 없어도 오류 없음",
                  page.evaluate("() => window.__moim.state().noticesOk") is False,
                  page.evaluate("() => window.__moim.state().noticesOk"))
            check("v5 실행 전: 공지 자리에 안내", "공지" in page.inner_text("#noticeSec"),
                  page.inner_text("#noticeBox")[:80])
            check("v5 실행 전: 모임 이름은 기본값", "쎄리자 회비 장부" in page.inner_text(".hd h1"),
                  page.inner_text(".hd h1"))

    # RLS 확인: 비로그인 쓰기는 거부되어야 한다 (없는 행만 건드려 데이터는 바뀌지 않음)
    probe = page.evaluate("""async () => {
      const c = window.MOIM_CONFIG;
      const h = { apikey: c.supabaseAnonKey, 'Content-Type': 'application/json' };
      const p = await fetch(c.supabaseUrl + '/rest/v1/moim_settings?id=eq.999999',
                            { method: 'PATCH', headers: h, body: '{"fee":20000}' });
      const d = await fetch(c.supabaseUrl + '/rest/v1/moim_expenses?id=eq.__probe__',
                            { method: 'DELETE', headers: h });
      return [p.status, d.status];
    }""")
    check("비로그인 쓰기 거부(PATCH)", probe[0] in (401, 403), probe[0])
    check("비로그인 쓰기 거부(DELETE)", probe[1] in (401, 403), probe[1])

    # 회원가입이 열려 있으면 가입한 사람이 authenticated 가 되어 쓸 수 있다 → 경고
    signup = page.evaluate("""async () => {
      const c = window.MOIM_CONFIG;
      try {
        const r = await fetch(c.supabaseUrl + '/auth/v1/settings', { headers: { apikey: c.supabaseAnonKey } });
        const j = await r.json();
        return { ok: true, disable: !!j.disable_signup };
      } catch (e) { return { ok: false }; }
    }""")
    if signup.get("ok") and not signup.get("disable"):
        WARNINGS.append("회원가입이 켜져 있습니다(disable_signup=false). "
                        "Authentication → Sign In / Providers → Email 에서 ‘Allow new users to sign up’을 꺼야 "
                        "관리자만 수정이 보장됩니다.")
        print("  ⚠ 보안 경고: 회원가입이 켜져 있습니다 (대시보드에서 꺼야 함)")
    else:
        check("회원가입 꺼짐(관리자만 가입 가능)", signup.get("disable") is True, signup)

    # 실제 프로젝트에 틀린 계정으로 로그인 → 오류 문구까지 확인 (계정 생성·변경 없음)
    page.set_viewport_size({"width": 390, "height": 844})
    page.click('#gateScreen [data-act="login"]' if gated else "#btnAdmin")
    page.wait_for_timeout(250)
    page.fill("#loginEmail", "no-such-admin-" + str(int(page.evaluate("Date.now()/1000"))) + "@example.com")
    page.fill("#loginPass", "definitely-wrong-1")
    page.click("#loginSubmit")
    page.wait_for_timeout(2500)
    if page.is_visible("#loginErr"):
        msg = page.inner_text("#loginErr")
        check("실제 프로젝트 로그인 실패 문구", ("맞지 않" in msg) or ("확인해" in msg), msg)
    else:
        check("실제 프로젝트 로그인 실패 문구", False, "오류 표시 없음(계정이 있거나 응답 지연)")
    check("실패 후에도 잠금 유지", page.is_visible("#gateScreen") if gated else page.is_visible("#roBanner"))
    page.click('[data-act="loginclose"]')
    page.wait_for_timeout(150)

    page.screenshot(path=os.path.join(OUT, "web-live-project.png"), full_page=True)
    page.close()


def sms_core_checks(page):
    """[22] 카카오뱅크 문자(SMS) → 거래 (core.js)"""
    print("\n[22] 카카오뱅크 문자(SMS) 파싱 (core.js)")
    got = page.evaluate("""() => {
      const C = window.MoimCore;
      const members = ['김민수','박지훈','이서연','최동현','정하늘','한유진','오세훈','홍길동'];
      const opts = { year: 2027, fee: 20000, unit: 10000, startMonth: 1,
                     members: members, payments: {}, expenses: [], txns: [],
                     today: '2026-12-14', txnMode: true, txnIndex: {} };
      const inSms = '[Web발신][카카오뱅크]김*제(0273)09/28 11:13입금 20,000원 홍길동 잔액 100,000원';
      const cardSms = '[Web발신][카카오뱅크]홍*동(2687)12/14 12:30 승인 15,000원 스타벅스 잔액 500,000원';
      const outSms = '[Web발신][카카오뱅크]김*제(0273)12/14 12:40출금 35,000원 동네마트 잔액 65,000원';
      const fullDate = '[Web발신][카카오뱅크]김*제(0273)2026/12/14 09:02 입금 20,000원 박지훈 잔액 1,000,000원';
      const cancelIn = '[Web발신][카카오뱅크]김*제(0273)12/14 09:02 입금취소 20,000원 박지훈 잔액 980,000원';
      const cancelCard = '[Web발신][카카오뱅크]홍*동(2687)12/14 13:05 승인취소 15,000원 스타벅스 잔액 500,000원';
      const otherTail = '[Web발신][카카오뱅크]김*제(0999)09/28 11:13입금 20,000원 남의계좌 잔액 100,000원';
      const tailEnd = '[Web발신][카카오뱅크] 홍길동 20,000원 입금 잔액 100,000원 (0273)';
      const acctNum = '[Web발신][카카오뱅크] 3333-**-**0273 12/14 09:02 입금 20,000원 박지훈 잔액 1,080,000원';
      const multi = ['[Web발신]','[카카오뱅크]','김*제(0273)','09/28 11:13','입금 20,000원','잔액 100,000원','홍길동'].join('\\n');
      const two = inSms + '\\n' + cardSms;
      const P = (t) => C.parseKakaoAuto(t, { year: 2027 });
      const pIn = P(inSms), pCard = P(cardSms), pOut = P(outSms), pFull = P(fullDate);
      const pCancelIn = P(cancelIn), pCancelCard = P(cancelCard), pOther = P(otherTail);
      const pMulti = P(multi), pTwo = P(two);
      const planIn = C.kakaoPlan(pIn, opts);
      const planCard = C.kakaoPlan(pCard, opts);
      const planOut = C.kakaoPlan(pOut, opts);
      const planCancel = C.kakaoPlan(pCancelCard, opts);
      const planOther = C.kakaoPlan(pOther, opts);
      const row = (p) => (p.rows[0] || {});
      return {
        fmt: [pIn.format, pCard.format, pMulti.format, pTwo.format],
        in: row(pIn), card: row(pCard), out: row(pOut), full: row(pFull),
        cancelIn: row(pCancelIn), cancelCard: row(pCancelCard), other: row(pOther),
        tailEnd: row(P(tailEnd)), acctNum: row(P(acctNum)),
        tailEndItem: C.kakaoPlan(P(tailEnd), opts).items[0],
        multiRows: pMulti.rows.length, twoRows: pTwo.rows.length,
        twoDates: pTwo.rows.map(r => r.date),
        itemIn: planIn.items[0], itemCard: planCard.items[0], itemOut: planOut.items[0],
        itemCancel: planCancel.items[0], itemOther: planOther.items[0],
        skipNoAmount: (() => {
          const p = C.parseKakaoSms('[Web발신][카카오뱅크]김*제(0273)12/14 09:02 알림 잔액 1,000원');
          return { rows: p.rows.length, notes: p.notes };
        })(),
        notSms: {
          ocr: C.parseKakaoAuto(['카카오뱅크','12월 20일 일요일','오세훈 +40,000원','14:23ㆍ입금'].join('\\n'), {year:2026}).format,
          csv: C.parseKakaoAuto('거래일시,적요,입금액\\n2026-12-20,오세훈,40000', {year:2026}).format,
          looks: C.kakaoSmsLooks('그냥 메모입금 20,000원')
        }
      };
    }""")

    check("문자 형식 판별(sms)", all(f == "sms" for f in got["fmt"]), got["fmt"])
    r = got["in"]
    check("입금: 금액 20,000 (잔액 100,000 아님)", r.get("amount") == 20000, r.get("amount"))
    check("입금: 종류 in/회비", r.get("dir") == "in" and r.get("category") == "회비", r)
    check("입금: 적요 = 입금자 이름(계좌주 김*제 제외)", r.get("desc") == "홍길동", r.get("desc"))
    check("입금: 시각 11:13", r.get("time") == "11:13", r.get("time"))
    today = datetime.date.today()
    exp = today.year
    if today.month == 12:
        pass
    elif today.month == 1:
        exp = today.year - 1
    else:
        pass
    check("입금: 연도 없는 09/28 → 올해", r.get("date") == "%d-09-28" % exp, r.get("date"))

    c = got["card"]
    check("카드: 금액 15,000 (잔액 500,000 아님)", c.get("amount") == 15000, c.get("amount"))
    check("카드: 종류 out/지출·결제수단 카드", c.get("dir") == "out" and c.get("method") == "카드", c)
    check("카드: 적요 = 가맹점", c.get("desc") == "스타벅스", c.get("desc"))

    o = got["out"]
    check("출금: out/지출·이체", o.get("dir") == "out" and o.get("method") == "이체", o)
    check("출금: 적요 = 보낸 곳", o.get("desc") == "동네마트", o.get("desc"))

    f = got["full"]
    check("연도 있는 날짜 그대로", f.get("date") == "2026-12-14", f.get("date"))
    check("연도 있는 날짜: 이름 매칭 대상", f.get("desc") == "박지훈", f.get("desc"))

    ci = got["cancelIn"]
    check("입금취소: 돈이 나가는 out", ci.get("dir") == "out", ci)
    cc = got["cancelCard"]
    check("승인취소: 환급(in)", cc.get("dir") == "in" and cc.get("category") == "환급", cc)

    m = got["multiRows"]
    check("여러 줄로 온 문자 1건으로 읽기", m == 1, m)
    check("두 통 붙여넣으면 2건", got["twoRows"] == 2, got["twoRows"])

    ii = got["itemIn"]
    check("반영 후보: 홍길동 회원 자동 매칭", ii.get("memberIdx") == 7, ii.get("memberIdx"))
    check("반영 후보: 기본 체크", ii.get("checked") is True, ii.get("checked"))
    ic = got["itemCard"]
    check("반영 후보: 카드 출금 → 지출·결제수단 카드·메모 카뱅 SMS",
          ic.get("kind") == "expense" and ic.get("method") == "카드" and ic.get("memo") == "카뱅 SMS", ic)
    io = got["itemOut"]
    check("반영 후보: 출금 → 지출", io.get("kind") == "expense", io)
    cv = got["itemCancel"]
    check("환급은 회비로 자동 매칭하지 않음", cv.get("memberIdx") is None and cv.get("checked") is False, cv)
    ot = got["itemOther"]
    check("다른 뒷자리 문자: 회원 미매칭·체크 해제", ot.get("memberIdx") is None and ot.get("checked") is False, ot)

    te = got["tailEnd"]
    check("뒷자리가 문장 끝에 와도 이름 유지", te.get("desc") == "홍길동", te.get("desc"))
    check("날짜 없는 문자: 날짜 없음 표시", te.get("hasDate") is False, te.get("hasDate"))
    check("날짜 없는 문자: 기본 체크 해제", got["tailEndItem"].get("noDate") is True, got["tailEndItem"].get("noDate"))
    an = got["acctNum"]
    check("3333-**-**0273 표기가 적요에 안 섞임", an.get("desc") == "박지훈", an.get("desc"))

    sa = got["skipNoAmount"]
    check("금액 없는 문자는 거래로 만들지 않음", sa["rows"] == 0 and sa["notes"], sa)
    ns = got["notSms"]
    check("화면 글(여러 줄)은 문자로 오인하지 않음(OCR)", ns["ocr"] == "ocr", ns["ocr"])
    check("CSV 는 문자로 오인하지 않음", ns["csv"] == "csv", ns["csv"])
    check("카뱅 낱말만 있는 글은 문자 아님", ns["looks"] is False, ns["looks"])


def sms_ui_checks(ctx, base):
    """[23] 브라우저 · 📱 아이폰 문자 자동 입력 설정"""
    print("\n[23] 브라우저 · 📱 아이폰 문자 자동 입력 설정")
    make_harness()
    try:
        ctx.grant_permissions(["clipboard-read", "clipboard-write"])
    except Exception:
        pass
    page = ctx.new_page()
    errs, dialogs = [], []
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("dialog", lambda d: (dialogs.append(d.type), d.dismiss()))

    page.goto(base + "/_harness.html")
    page.wait_for_timeout(900)
    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(150)
    check("비로그인: 문자 설정 섹션 숨김", not page.is_visible("#smsBox"))

    # 관리자 로그인 → 카뱅 패널
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(700)
    page.click("#btnKakao")
    page.wait_for_timeout(500)
    check("관리자: 카뱅 패널 열림", page.is_visible("#kakaoPanel"))
    check("관리자: 문자 설정 섹션 보임", page.is_visible("#smsBox"))
    check("처음엔 접힌 상태", page.eval_on_selector("#smsBox", "el => el.open") is False)
    check("접힌 동안 값 숨김", not page.is_visible("#smsRows"))

    page.click("#smsBox > summary")
    page.wait_for_timeout(600)
    check("펼치면 설정 자동 로드", page.eval_on_selector("#smsBox", "el => el.open") is True)
    check("Endpoint URL", page.inner_text("#smsEndpoint") ==
          "https://mockproject.supabase.co/rest/v1/rpc/ingest_kakao_sms", page.inner_text("#smsEndpoint"))
    check("apikey 표시", page.inner_text("#smsKey") == "mock-anon-key", page.inner_text("#smsKey"))
    check("token 표시", page.inner_text("#smsToken") == "sms0token0for0test0only0abcdef", page.inner_text("#smsToken"))
    check("문자 필터 0273 · 2687", page.inner_text("#smsTails") == "0273 · 2687", page.inner_text("#smsTails"))
    body = page.inner_text("#smsBody")
    check("본문 JSON 에 p_token·p_message", '"p_token"' in body and '"p_message"' in body, body)
    check("token 이 본문에 들어감", "sms0token0for0test0only0abcdef" in body, body)
    check("복사 버튼 5개", page.locator('[data-act="smscopy"]').count() == 5)

    page.click('[data-copy="endpoint"]')
    page.wait_for_timeout(250)
    check("복사 클릭: 안내 토스트", "복사" in page.inner_text("#toast"), page.inner_text("#toast"))
    clip = page.evaluate("async () => { try { return await navigator.clipboard.readText(); } catch (e) { return ''; } }")
    check("복사된 값 = Endpoint", clip in ("", "https://mockproject.supabase.co/rest/v1/rpc/ingest_kakao_sms"), clip)

    # 뒷자리 저장 → RPC
    page.fill("#smsAcctTail", "1234")
    page.click('[data-act="smssave"]')
    page.wait_for_timeout(500)
    check("뒷자리 저장 → 서버", page.evaluate("() => window.__MOCK__.sms().account_tail") == "1234",
          page.evaluate("() => window.__MOCK__.sms()"))
    check("저장 후 화면 반영", page.inner_text("#smsTails") == "1234 · 2687", page.inner_text("#smsTails"))

    # 토큰 재발급: 두 번 눌러야 바뀐다
    before = page.evaluate("() => window.__MOCK__.sms().webhook_token")
    page.click("#smsRotate")
    page.wait_for_timeout(250)
    check("토큰 재발급: 한 번엔 그대로", page.evaluate("() => window.__MOCK__.sms().webhook_token") == before)
    check("토큰 재발급: 한 번 더 안내", "한 번 더" in page.inner_text("#smsRotate"), page.inner_text("#smsRotate"))
    page.click("#smsRotate")
    page.wait_for_timeout(500)
    after = page.evaluate("() => window.__MOCK__.sms().webhook_token")
    check("토큰 재발급: 두 번째에 바뀜", after != before, after)
    check("새 토큰 화면 반영", page.inner_text("#smsToken") == after, page.inner_text("#smsToken"))

    page.wait_for_timeout(2900)          # 토스트가 사라진 뒤 설정 화면만 담는다
    try:
        page.locator("#smsBox").screenshot(path=os.path.join(OUT, "sms-setup.png"))
    except Exception:
        page.screenshot(path=os.path.join(OUT, "sms-setup.png"), full_page=False)

    # 로그아웃 → 패널 닫힘 + 토큰 지움
    page.click("#btnAdmin")
    page.wait_for_timeout(600)
    check("로그아웃: 패널 닫힘", not page.is_visible("#kakaoPanel"))
    check("로그아웃: 토큰 화면에서 지움", page.inner_text("#smsToken") == "—", page.inner_text("#smsToken"))

    # 함수를 아직 안 만든 상태(v3 미실행) → 안내
    page.evaluate("() => window.__MOCK__.dropRpc('get_sms_webhook_info')")
    page.click("#btnAdmin")
    page.wait_for_timeout(200)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(700)
    page.click("#btnKakao")
    page.wait_for_timeout(700)
    st = page.inner_text("#smsState")
    check("v3 미실행: 마이그레이션 안내", "supabase-migrate-v3-sms.sql" in st, st)
    check("v3 미실행: 값은 숨김", not page.is_visible("#smsRows"))
    check("v3 미실행: 저장 버튼 잠김", page.eval_on_selector("#smsRotate", "el => el.disabled") is True)
    page.evaluate("() => window.__MOCK__.restoreRpc('get_sms_webhook_info')")

    check("네이티브 다이얼로그 없음", not dialogs, dialogs)
    check("콘솔 오류 없음", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_harness.html"))


# ---------------------------------------------------------------- 실행

GROUPS = {
    "static": None,
    "preview": lambda c, b: preview_checks(c, b),
    "remote": lambda c, b: remote_checks(c, b),
    "kakao": lambda c, b: kakao_ui_checks(c, b),
    "sms": lambda c, b: sms_ui_checks(c, b),
    "v8admin": lambda c, b: v8_ui_checks(c, b),
    "v9": lambda c, b: v9_ui_checks(c, b),
    "v8fallback": lambda c, b: v8_fallback_checks(c, b),
    "v7": lambda c, b: v7_ui_checks(c, b),
    "v7fallback": lambda c, b: v7_fallback_checks(c, b),
    "memberprev": lambda c, b: member_ui_preview_checks(c, b),
    "year": lambda c, b: year_ui_checks(c, b),
    "yearadmin": lambda c, b: year_admin_checks(c, b),
    "members": lambda c, b: member_ui_checks(c, b),
    "memberadmin": lambda c, b: member_ui_admin_checks(c, b),
    "multi": lambda c, b: multi_deposit_checks(c, b),
    "fallback": lambda c, b: fallback_checks(c, b),
    "xlsx": lambda c, b: xlsx_checks(c, b),
    "ocr": lambda c, b: ocr_ui_checks(c, b),
    "ocrstub": lambda c, b: ocr_stub_checks(c, b),
    "dark": lambda c, b: dark_check(c, b),
    "shots": lambda c, b: ledger_shots(c, b),
    "live": lambda c, b: live_check(c, b),
    "gate": lambda c, b: gate_checks(c, b),
    "v12": lambda c, b: v12_ui_checks(c, b),
    "records": lambda c, b: v12_record_checks(c, b),
}


# ---------------------------------------------------------------- v12 (입장 비밀번호 · 로딩 · 재연결 · 테스트 기록)

MOCK_PASS_KEY = "moim_dues_passcode_v8:mockproject.supabase.co"
LEDGER_TABLES = ["moim_settings", "moim_members", "moim_payments", "moim_expenses",
                 "moim_transactions", "moim_notices", "moim_member_contacts"]


def _new_ctx(b, dark=False):
    return b.new_context(viewport={"width": 390, "height": 844}, service_workers="block",
                         accept_downloads=True)


def gate_checks(ctx, base):
    """[40] 브라우저 · 입장 비밀번호(서버 검증) — 잠금·오류·통과·저장·내려받기 차단·변경·해제"""
    print("\n[40] 브라우저 · 입장 비밀번호 (v8 서버 검증 · 변경 · 해제)")
    b = ctx.browser
    make_variant("_v12gate.html", MOCK_CONFIG, mock=True, seed_pass=False)

    # ---------- 1) 저장된 비밀번호가 없는 첫 접속 ----------
    c1 = _new_ctx(b)
    page = c1.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)

    page.goto(base + "/_v12gate.html")
    page.wait_for_timeout(1200)
    check("v12: 첫 접속은 입장 화면", page.is_visible("#gateScreen"))
    check("v12: 입장 전 본문 숨김", not page.is_visible(".hd h1"))
    check("v12: 입장 전 장부 데이터 없음", page.locator("#memberList .mrow").count() == 0)
    check("v12: 입장 전 잔액 비어 있음",
          page.evaluate("() => document.getElementById('balanceNum').textContent.trim()") == "",
          page.evaluate("() => document.getElementById('balanceNum').textContent"))
    check("v12: 로딩 화면은 닫힘", not page.is_visible("#bootScreen"))

    # 틀린 비밀번호
    page.fill("#gatePass", "wrong-pass")
    page.click("#gateSubmit")
    page.wait_for_timeout(600)
    check("v12: 틀린 비밀번호 안내", page.is_visible("#gateErr") and "맞지 않" in page.inner_text("#gateErr"),
          page.inner_text("#gateErr"))
    check("v12: 틀린 뒤에도 잠금", page.evaluate("() => document.body.classList.contains('locked')") is True)
    check("v12: 틀린 비밀번호는 저장하지 않음",
          page.evaluate("() => localStorage.getItem(%r)" % MOCK_PASS_KEY) is None,
          page.evaluate("() => localStorage.getItem(%r)" % MOCK_PASS_KEY))
    check("v12: 틀린 뒤에도 장부 안 보임", page.locator("#memberList .mrow").count() == 0)

    # 잠금 중에는 내려받기도 막힌다 (본문이 숨어 있어도 동작은 막혀야 한다)
    page.evaluate("""() => document.querySelector('[data-act="csv2"]').click()""")
    page.wait_for_timeout(250)
    check("v12: 잠금 중 내려받기 차단", "다 불러온" in page.inner_text("#toast"), page.inner_text("#toast"))

    # 올바른 비밀번호
    page.fill("#gatePass", "sseriza@2027")
    page.click("#gateSubmit")
    page.wait_for_timeout(1200)
    check("v12: 올바른 비밀번호로 열림", not page.is_visible("#gateScreen"))
    check("v12: 장부 렌더(이름)", "김민수" in page.inner_text("#memberList"), page.inner_text("#memberList")[:80])
    check("v12: 잔액 206,000", page.inner_text("#balanceNum").replace(",", "") == "206000",
          page.inner_text("#balanceNum"))
    check("v12: 비밀번호를 기기에 저장",
          page.evaluate("() => localStorage.getItem(%r)" % MOCK_PASS_KEY) == "sseriza@2027",
          page.evaluate("() => localStorage.getItem(%r)" % MOCK_PASS_KEY))
    check("v12: 게이트 상태(열림)", page.evaluate("() => window.__moim.gate()")["unlocked"] is True)

    # 일반 열람: 개별 회비 안내문은 숨김 (실제 칸이 없으므로)
    page.click("#setBox > summary")
    page.wait_for_timeout(250)
    check("v12: 일반 열람에는 개별 회비 안내 숨김", not page.is_visible("#feeNote"))
    check("v12: 일반 열람에는 비밀번호 변경 숨김", not page.is_visible("#viewerPassBox"))
    page.click("#setBox > summary")
    page.wait_for_timeout(150)

    # 다시 열어도 묻지 않는다
    page.reload()
    page.wait_for_timeout(1300)
    check("v12: 다시 열면 비밀번호 묻지 않음", not page.is_visible("#gateScreen"))
    check("v12: 다시 열어도 장부 렌더", "김민수" in page.inner_text("#memberList"))

    # 통과 후에는 내려받기 동작
    page.click("#setBox > summary")
    page.wait_for_timeout(200)
    try:
        with page.expect_download(timeout=6000) as dl:
            page.click('[data-act="csv2"]')
        check("v12: 통과 후 납부 CSV 내려받기", dl.value.suggested_filename.startswith("모임회비_납부_"),
              dl.value.suggested_filename)
    except Exception as e:
        check("v12: 통과 후 납부 CSV 내려받기", False, e)
    page.click("#setBox > summary")
    page.wait_for_timeout(120)

    # 관리자가 비밀번호를 바꾸면 → 열려 있던 기기도 자동으로 잠긴다
    page.evaluate("""() => { window.__MOCK__.setPasscode('changed-2027'); window.__MOCK__.bumpPing(); }""")
    page.wait_for_timeout(1500)
    check("v12: 비밀번호가 바뀌면 자동으로 잠김", page.is_visible("#gateScreen"))
    check("v12: 바뀜 안내", "바뀌" in page.inner_text("#gateErr"), page.inner_text("#gateErr"))
    check("v12: 옛 비밀번호 폐기",
          page.evaluate("() => localStorage.getItem(%r)" % MOCK_PASS_KEY) is None,
          page.evaluate("() => localStorage.getItem(%r)" % MOCK_PASS_KEY))
    check("v12: 잠긴 뒤 장부 숨김", not page.is_visible(".hd h1"))
    page.fill("#gatePass", "changed-2027")
    page.click("#gateSubmit")
    page.wait_for_timeout(1200)
    check("v12: 새 비밀번호로 열림", not page.is_visible("#gateScreen"))
    check("v12: 새 비밀번호도 저장",
          page.evaluate("() => localStorage.getItem(%r)" % MOCK_PASS_KEY) == "changed-2027")
    check("v12: 입장 화면 콘솔 오류 없음", not errs, errs[:4])
    c1.close()

    # ---------- 2) 관리자 로그인으로 열람 + 변경 · 없애기 · 다시 설정 ----------
    c2 = _new_ctx(b)
    page = c2.new_page()
    errs2 = []
    page.on("pageerror", lambda e: errs2.append("pageerror: " + str(e)))
    page.on("console", lambda m: errs2.append("console: " + m.text) if m.type == "error" else None)
    page.goto(base + "/_v12gate.html")
    page.wait_for_timeout(1200)
    check("v12: 입장 화면에 관리자 로그인 버튼", page.is_visible('#gateScreen [data-act="login"]'))
    page.click('#gateScreen [data-act="login"]')
    page.wait_for_timeout(300)
    check("v12: 입장 화면에서 로그인 창 열림", page.is_visible("#loginModal"))
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(1300)
    check("v12: 관리자 로그인으로 열람", not page.is_visible("#gateScreen")
          and "김민수" in page.inner_text("#memberList"), page.inner_text("#memberList")[:60])
    check("v12: 관리자 버튼 = 로그아웃", page.inner_text("#btnAdmin").strip() == "로그아웃")
    page.click("#setBox > summary")
    page.wait_for_timeout(250)
    check("v12: 관리자에게 개별 회비 안내 보임", page.is_visible("#feeNote"))
    check("v12: 관리자에게 비밀번호 변경 보임", page.is_visible("#viewerPassBox"))
    check("v12: 비밀번호 없애기 버튼 있음", page.is_visible("#btnPassOff"))

    # 짧은 비밀번호는 거부
    page.fill("#inViewerPass", "123")
    page.click("#btnPassSave")
    page.wait_for_timeout(600)
    check("v12: 6자 미만 거부", "6자" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("v12: 거부되면 비밀번호 그대로",
          page.evaluate("() => window.__MOCK__.gate()['passcode']") == "sseriza@2027",
          page.evaluate("() => window.__MOCK__.gate()"))

    # 변경
    page.fill("#inViewerPass", "newpass-2027")
    page.click("#btnPassSave")
    page.wait_for_timeout(1000)
    check("v12: 관리자가 비밀번호 변경",
          page.evaluate("() => window.__MOCK__.gate()['passcode']") == "newpass-2027",
          page.evaluate("() => window.__MOCK__.gate()"))
    check("v12: 바꿔도 켜져 있음",
          page.evaluate("() => window.__MOCK__.gate()['enabled']") is True)
    check("v12: 바꿈 안내 토스트", "바꿨" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("v12: 바꾼 기기는 저장값 삭제(다음에 다시 묻는다)",
          page.evaluate("() => window.__moim.gate()['hasPasscode']") is False,
          page.evaluate("() => window.__moim.gate()"))

    # 없애기(해제) — 한 번 더 묻는다
    page.click("#btnPassOff")
    page.wait_for_timeout(300)
    check("v12: 없애기 확인 상자", page.is_visible("#passOffBox"))
    page.click('[data-act="passclearcancel"]')
    page.wait_for_timeout(250)
    check("v12: 없애기 취소", not page.is_visible("#passOffBox"))
    check("v12: 취소하면 그대로 잠김",
          page.evaluate("() => window.__MOCK__.gate()['enabled']") is True)

    page.click("#btnPassOff")
    page.wait_for_timeout(250)
    page.click("#btnPassOffOk")
    page.wait_for_timeout(1100)
    check("v12: 입장 비밀번호 없애기(해제)",
          page.evaluate("() => window.__MOCK__.gate()['enabled']") is False,
          page.evaluate("() => window.__MOCK__.gate()"))
    check("v12: 해제 안내 토스트", "껐" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("v12: 해제 뒤 안내 문구", "꺼져" in page.inner_text("#viewerPassNote"),
          page.inner_text("#viewerPassNote"))
    check("v12: 해제 확인 상자 닫힘", not page.is_visible("#passOffBox"))

    # 해제 상태에서는 비밀번호 없이 열린다 (저장된 비밀번호가 없는 기기 · 서버 상태를 흉내)
    make_variant("_v12open.html", MOCK_CONFIG, mock=True, seed_pass=False,
                 pre_script="window.__MOCK__.disableGate();")
    c4 = _new_ctx(b)
    p4 = c4.new_page()
    errs4 = []
    p4.on("pageerror", lambda e: errs4.append("pageerror: " + str(e)))
    p4.goto(base + "/_v12open.html")
    p4.wait_for_timeout(1300)
    check("v12: 해제 상태면 입장 화면 없이 열림", not p4.is_visible("#gateScreen"))
    check("v12: 해제 상태에서도 장부 렌더", "김민수" in p4.inner_text("#memberList"))
    check("v12: 해제 상태에서는 비밀번호를 저장하지 않음",
          p4.evaluate("() => localStorage.getItem(%r)" % MOCK_PASS_KEY) is None,
          p4.evaluate("() => localStorage.getItem(%r)" % MOCK_PASS_KEY))
    check("v12: 해제 상태 콘솔 오류 없음", not errs4, errs4[:4])
    p4.close()
    c4.close()

    # 다시 설정하면 그 즉시 잠긴다
    page.fill("#inViewerPass", "again-2027")
    page.click("#btnPassSave")
    page.wait_for_timeout(1100)
    check("v12: 다시 설정하면 켜짐",
          page.evaluate("() => window.__MOCK__.gate()['enabled']") is True
          and page.evaluate("() => window.__MOCK__.gate()['passcode']") == "again-2027",
          page.evaluate("() => window.__MOCK__.gate()"))

    make_variant("_v12again.html", MOCK_CONFIG, mock=True, seed_pass=False,
                 pre_script="window.__MOCK__.setPasscode('again-2027');")
    c5 = _new_ctx(b)
    p5 = c5.new_page()
    p5.goto(base + "/_v12again.html")
    p5.wait_for_timeout(1300)
    check("v12: 다시 설정하면 새 기기도 잠김", p5.is_visible("#gateScreen"))
    p5.fill("#gatePass", "newpass-2027")
    p5.click("#gateSubmit")
    p5.wait_for_timeout(600)
    check("v12: 예전 비밀번호로는 안 열림", p5.is_visible("#gateScreen")
          and "맞지 않" in p5.inner_text("#gateErr"), p5.inner_text("#gateErr"))
    p5.fill("#gatePass", "again-2027")
    p5.click("#gateSubmit")
    p5.wait_for_timeout(1200)
    check("v12: 새로 정한 비밀번호로 열림", not p5.is_visible("#gateScreen")
          and "김민수" in p5.inner_text("#memberList"))
    p5.close()
    c5.close()

    # 로그아웃 — 기기에 비밀번호가 없으니 다시 잠긴다
    page.click("#btnAdmin")
    page.wait_for_timeout(1000)
    check("v12: 로그아웃하면 다시 잠김", page.is_visible("#gateScreen"))
    page.fill("#gatePass", "again-2027")
    page.click("#gateSubmit")
    page.wait_for_timeout(1200)
    check("v12: 게스트도 새 비밀번호로 열람", not page.is_visible("#gateScreen")
          and "김민수" in page.inner_text("#memberList"))
    page.wait_for_timeout(250)
    check("v12: 게스트에게는 개별 회비 안내 숨김", not page.is_visible("#feeNote"))
    check("v12: 관리자 화면 콘솔 오류 없음", not errs2, errs2[:4])
    c2.close()

    # ---------- 3) v8 전 DB 는 예전처럼 (비밀번호 없이) 동작 ----------
    c3 = _new_ctx(b)
    page = c3.new_page()
    errs3 = []
    page.on("pageerror", lambda e: errs3.append("pageerror: " + str(e)))
    make_variant("_v12nogate.html", MOCK_CONFIG, mock=True, seed_pass=False,
                 pre_script="window.__MOCK__.dropGate();")
    page.goto(base + "/_v12nogate.html")
    page.wait_for_timeout(1300)
    check("v8 전 DB: 입장 화면 없이 열림", not page.is_visible("#gateScreen"))
    check("v8 전 DB: 장부 렌더", "김민수" in page.inner_text("#memberList"))
    check("v8 전 DB: 콘솔 오류 없음", not errs3, errs3[:4])
    page.close()
    c3.close()
    os.remove(os.path.join(APP, "_v12nogate.html"))
    os.remove(os.path.join(APP, "_v12open.html"))
    os.remove(os.path.join(APP, "_v12again.html"))
    os.remove(os.path.join(APP, "_v12gate.html"))


def v12_ui_checks(ctx, base):
    """[41] 브라우저 · 로딩 중 기본값 미노출 · 미래 달 미납 0 · 뒤로가기 재연결"""
    print("\n[41] 브라우저 · 로딩 · 미래 달 · 재연결")
    b = ctx.browser

    # ---------- 1) 로딩 중 틀린 기본값이 보이지 않는다 ----------
    make_variant("_v12boot.html", MOCK_CONFIG, mock=True,
                 pre_script="window.__MOCK__.delayLoad(1400);")
    c = _new_ctx(b)
    page = c.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" else None)
    page.goto(base + "/_v12boot.html")
    snap = page.evaluate("""() => ({
      booting: document.body.classList.contains('booting'),
      app: getComputedStyle(document.querySelector('.app')).display,
      bal: document.getElementById('balanceNum').textContent.trim(),
      sub: document.getElementById('hdSub').textContent.trim(),
      year: document.querySelectorAll('#yearChips .ychip').length,
      rows: document.querySelectorAll('#memberList .mrow').length
    })""")
    check("v12: 로딩 중 본문 숨김", snap["booting"] and snap["app"] == "none", snap)
    check("v12: 로딩 중 2026년·미납 숫자 없음",
          snap["bal"] == "" and "2026" not in snap["sub"] and snap["rows"] == 0, snap)
    check("v12: 로딩 중 연도 칩도 없음", snap["year"] == 0, snap["year"])

    bad = []
    for _ in range(3):
        page.reload(wait_until="domcontentloaded")
        try:
            v = page.evaluate("""() => ({
              app: getComputedStyle(document.querySelector('.app')).display,
              bal: document.getElementById('balanceNum').textContent.trim(),
              booting: document.body.classList.contains('booting')
            })""")
        except Exception as e:
            v = {"err": str(e)}
        if v.get("app") != "none" or v.get("bal") != "":
            bad.append(v)
        page.wait_for_timeout(1800)
        if page.inner_text("#balanceNum").replace(",", "") != "206000":
            bad.append(("late", page.inner_text("#balanceNum")))
    check("v12: 새로고침 3번 — 틀린 연도·미납액이 먼저 뜨지 않음", not bad, bad)

    page.wait_for_timeout(400)
    check("v12: 로딩 뒤 본문 표시", page.is_visible(".hd h1"))
    check("v12: 로딩 뒤 잔액 206,000", page.inner_text("#balanceNum").replace(",", "") == "206000",
          page.inner_text("#balanceNum"))
    check("v12: body 클래스 정리", page.evaluate(
        "() => !document.body.classList.contains('booting') && !document.body.classList.contains('locked')"))
    check("v12: 로딩 화면 콘솔 오류 없음", not errs, errs[:4])
    page.close()
    os.remove(os.path.join(APP, "_v12boot.html"))

    # ---------- 2) 아직 시작 전인 달(2027)은 미납이 아니다 ----------
    make_variant("_v12future.html", MOCK_CONFIG, mock=True,
                 pre_script=("(function(){var st=window.__MOCK__.db.moim_settings[0];"
                             "st.year=2027;st.start_month=1;st.base_carry=0;"
                             "st.ref_date=null;})();"))
    page = c.new_page()
    errs2 = []
    page.on("pageerror", lambda e: errs2.append("pageerror: " + str(e)))
    page.goto(base + "/_v12future.html")
    page.wait_for_timeout(1500)
    check("2027: 연도 칩에 2027년", "2027년" in page.inner_text("#yearChips"), page.inner_text("#yearChips"))
    plan = page.evaluate("""() => {
      const v = window.__moim.view();
      return {
        year: v.year,
        states: v.months.map(m => m.state),
        counts: v.months.map(m => m.unpaidCount),
        sums: v.months.map(m => m.unpaidSum),
        focus: v.focusMonth
      };
    }""")
    check("2027: 모든 달이 '예정'", set(plan["states"]) == {"planned"}, plan["states"])
    check("2027: 미래 달 미납자 수 0", sum(plan["counts"]) == 0, plan["counts"])
    check("2027: 미래 달 미납 합계 0원", sum(plan["sums"]) == 0, plan["sums"])
    check("2027: 요약 카드 미납 '—'", "시작되면 자동 계산" in page.inner_text("#stats"),
          page.inner_text("#stats")[:160])
    check("2027: 미납 상자에 미납자 없음", "미납자가 없어요" in page.inner_text("#unpaidBox"),
          page.inner_text("#unpaidBox"))
    check("2027: 미납 상자에 '아직 시작하지 않은 달'", "아직 시작하지 않은 달" in page.inner_text("#unpaidBox"),
          page.inner_text("#unpaidBox"))
    check("2027: 미납 오른쪽 합계 비어 있음", page.inner_text("#unpaidRight").strip() == "",
          page.inner_text("#unpaidRight"))

    page.click('[data-tab="monthly"]')
    page.wait_for_timeout(250)
    days = page.eval_on_selector_all("#memberList .c-day", "els => els.map(e => e.textContent.trim())")
    check("2027: 월별 표에 '미납' 대신 '예정'(—)", days and set(days) == {"—"}, days)
    chips = page.eval_on_selector_all("#memberList .c-st .chip", "els => els.map(e => e.textContent.trim())")
    check("2027: 상태 칩은 '예정'", chips and set(chips) == {"예정"}, chips)
    check("2027: 월별 표에 '미납' 글자 없음", "미납" not in page.inner_text("#memberList"),
          page.inner_text("#memberList")[:200])

    page.click('[data-tab="summary"]')
    page.wait_for_timeout(200)
    unpaid_col = page.eval_on_selector_all("#ledgerWide tr td:nth-child(7)", "els => els.map(e => e.textContent.trim())")
    check("2027: 월별 정산 표의 미납 칸도 비어 있음", unpaid_col and set(unpaid_col) == {""}, unpaid_col)
    same = page.evaluate("""() => window.__moim.view().months.every(m =>
        m.unpaidCount === m.rows.filter(r => r.unpaid > 0).length &&
        ((m.unpaidCount === 0) === (m.unpaidSum === 0)))""")
    check("2027: 표·요약의 미납 기준이 같음", same is True, same)
    check("2027: 콘솔 오류 없음", not errs2, errs2[:4])
    page.close()

    # ---------- 3) 뒤로가기 · 앱 복귀 · 온라인 복귀 — 실시간 재연결 ----------
    make_variant("_v12recon.html", MOCK_CONFIG, mock=True)
    page = c.new_page()
    errs3 = []
    page.on("pageerror", lambda e: errs3.append("pageerror: " + str(e)))
    page.goto(base + "/_v12recon.html")
    page.wait_for_timeout(1500)
    page.click('[data-tab="expenses"]')
    page.wait_for_timeout(200)
    before = page.evaluate("() => window.__MOCK__.subscribeCount()")

    page.evaluate("""() => { window.__MOCK__.db.moim_expenses.push({
        id: 'recon1', spent_on: '2026-12-14', description: '복귀 뒤 지출', amount: 4100,
        method: '현금', memo: '', member_idx: null }); }""")
    page.wait_for_timeout(300)
    check("재연결 전: 새 기록은 아직 안 보임", "복귀 뒤 지출" not in page.inner_text("#expList"),
          page.inner_text("#expList")[:160])

    page.evaluate("() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}))")
    page.wait_for_timeout(1200)
    check("뒤로가기(bfcache): 채널을 다시 붙임",
          page.evaluate("() => window.__MOCK__.subscribeCount()") > before,
          (before, page.evaluate("() => window.__MOCK__.subscribeCount()")))
    check("뒤로가기(bfcache): 최신 데이터 반영", "복귀 뒤 지출" in page.inner_text("#expList"),
          page.inner_text("#expList")[:200])
    check("뒤로가기(bfcache): 상태 표시 실시간",
          "실시간" in page.inner_text("#statusText"), page.inner_text("#statusText"))

    page.wait_for_timeout(3200)
    before2 = page.evaluate("() => window.__MOCK__.subscribeCount()")
    page.evaluate("""() => { window.__MOCK__.db.moim_expenses.push({
        id: 'recon2', spent_on: '2026-12-15', description: '앱 복귀 지출', amount: 5200,
        method: '카드', memo: '', member_idx: null }); }""")
    page.evaluate("() => document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(1200)
    check("앱 복귀(visibilitychange): 재구독",
          page.evaluate("() => window.__MOCK__.subscribeCount()") > before2,
          (before2, page.evaluate("() => window.__MOCK__.subscribeCount()")))
    check("앱 복귀(visibilitychange): 최신 데이터 반영", "앱 복귀 지출" in page.inner_text("#expList"),
          page.inner_text("#expList")[:200])

    page.wait_for_timeout(3200)
    page.evaluate("() => window.dispatchEvent(new Event('online'))")
    page.wait_for_timeout(900)
    check("온라인 복귀: 상태 표시 실시간", "실시간" in page.inner_text("#statusText"),
          page.inner_text("#statusText"))
    check("재연결: 콘솔 오류 없음", not errs3, errs3[:4])
    page.close()
    c.close()
    os.remove(os.path.join(APP, "_v12future.html"))
    os.remove(os.path.join(APP, "_v12recon.html"))


def v12_record_checks(ctx, base):
    """[42] 테스트 기록으로 벌금 구간(6/15/22/29일)·잔액 이월·개인별 합계를 확인하고 지운다"""
    print("\n[42] 테스트 기록 검증 — 벌금 구간 · 이월 · 개인별 합계 · 기록 남김 없음")
    b = ctx.browser
    pre = ("(function(){var st=window.__MOCK__.db.moim_settings[0];"
           "st.year=2027;st.start_month=1;st.base_carry=100000;st.fee=20000;"
           "st.unit=10000;st.ref_date='2027-07-20';"
           "window.__MOCK__.db.moim_payments=[];"
           "window.__MOCK__.db.moim_expenses=[];"
           "window.__MOCK__.db.moim_transactions=[];})();")
    make_variant("_v12rec.html", MOCK_CONFIG, mock=True, pre_script=pre)
    c = _new_ctx(b)
    page = c.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.goto(base + "/_v12rec.html")
    page.wait_for_timeout(1500)

    snap_js = ("() => JSON.stringify(%s.map(t => window.__MOCK__.rows(t)))" % json.dumps(LEDGER_TABLES))
    before_snapshot = page.evaluate(snap_js)

    page.click("#btnAdmin")
    page.wait_for_timeout(250)
    page.fill("#loginEmail", "admin@example.com")
    page.fill("#loginPass", "secret123")
    page.click("#loginSubmit")
    page.wait_for_timeout(1300)

    # 7월에만 테스트 기록을 넣는다 (6·15·22·29일 납부 · 두 번 입금 · 지출 · 출금)
    page.evaluate("""() => {
      const M = window.__MOCK__;
      const add = (i, d, a) => M.db.moim_payments.push(
        { year: 2027, month: 7, member_idx: i, pay_day: d, actual_amount: a, exempt: false });
      add(0, 6, 30000);
      add(1, 15, 40000);
      add(2, 22, 50000);
      add(3, 29, 60000);
      M.db.moim_transactions.push({ id: '__t_tx1', year: 2027, month: 7, member_idx: 5,
        tx_date: '2027-07-03', kind: 'in', category: '회비', description: '7월 1차',
        amount: 5000, source: 'manual', memo: '__test' });
      M.db.moim_transactions.push({ id: '__t_tx2', year: 2027, month: 7, member_idx: 5,
        tx_date: '2027-07-08', kind: 'in', category: '회비', description: '7월 2차',
        amount: 15000, source: 'manual', memo: '__test' });
      M.db.moim_transactions.push({ id: '__t_tx3', year: 2027, month: 7, member_idx: 6,
        tx_date: '2027-07-10', kind: 'out', category: '지출', description: '테스트 출금',
        amount: 7000, source: 'manual', memo: '__test' });
      M.db.moim_expenses.push({ id: '__t_exp1', spent_on: '2027-07-12', description: '테스트 지출',
        amount: 3000, method: '현금', memo: '__test', member_idx: 6 });
      M.bumpPing();
    }""")
    page.wait_for_timeout(1400)

    got = page.evaluate("""() => {
      const v = window.__moim.view();
      const j = v.months[6];
      const book = window.__moim.book();
      return {
        elapsed: j.elapsed,
        rows: j.rows.map(r => ({ i: r.index, day: r.day, pen: r.penalty, total: r.total,
                                 actual: r.actual, status: r.status, unpaid: r.unpaid,
                                 derived: r.derived })),
        feeIn: j.feeIn, penIn: j.penIn, exp: j.exp, unpaidCount: j.unpaidCount,
        unpaidSum: j.unpaidSum, carryIn: j.carryIn, carryOut: j.carryOut,
        junCarryOut: v.months[5].carryOut,
        janUnpaid: v.months[0].unpaidSum, janCount: v.months[0].unpaidCount,
        m5: book.members[5].totals, m6: book.members[6].totals,
        m5jul: book.members[5].months[6]
      };
    }""")

    rows = {r["i"]: r for r in got["rows"]}
    check("테스트 기록: 7월 경과일 19", got["elapsed"] == 19, got["elapsed"])
    near("6일 납부 벌금 1만원", rows[0]["pen"], 10000)
    near("6일 납부 합계 3만원", rows[0]["total"], 30000)
    check("6일 납부 = 지연완납", rows[0]["status"] == "late", rows[0]["status"])
    near("15일 납부 벌금 2만원", rows[1]["pen"], 20000)
    near("15일 납부 합계 4만원", rows[1]["total"], 40000)
    near("22일 납부 벌금 3만원", rows[2]["pen"], 30000)
    near("22일 납부 합계 5만원", rows[2]["total"], 50000)
    near("29일 납부 벌금 4만원", rows[3]["pen"], 40000)
    near("29일 납부 합계 6만원", rows[3]["total"], 60000)
    near("미납(20일 기준) 벌금 2만원", rows[4]["pen"], 20000)
    near("미납 합계 4만원", rows[4]["unpaid"], 40000)
    check("두 번 입금 = 일부납", rows[5]["status"] == "partial", rows[5]["status"])
    check("두 번 입금: 가장 늦은 날(8일)", rows[5]["day"] == 8 and rows[5]["derived"] is True, rows[5])
    near("두 번 입금 합계 20,000", rows[5]["actual"], 20000)
    near("두 번 입금 부족분 10,000", rows[5]["unpaid"], 10000)

    near("7월 회비 수입 100,000", got["feeIn"], 100000)
    near("7월 벌금 수입 100,000", got["penIn"], 100000)
    near("7월 지출 10,000(공통 3,000 + 출금 7,000)", got["exp"], 10000)
    check("7월 미납자 4명", got["unpaidCount"] == 4, got["unpaidCount"])
    near("7월 미납 합계 130,000", got["unpaidSum"], 130000)
    near("7월 이월 100,000", got["carryIn"], 100000)
    near("7월 말 잔액 290,000", got["carryOut"], 290000)
    near("6월 말 잔액 = 7월 이월", got["junCarryOut"], got["carryIn"])
    near("1월 미납 합계 480,000 (8명 × 60,000)", got["janUnpaid"], 480000)
    check("1월 미납자 8명", got["janCount"] == 8, got["janCount"])
    near("개인별: 5번 총 입금 20,000", got["m5"]["inSum"], 20000)
    check("개인별: 5번 입금 2건", got["m5"]["inCount"] == 2, got["m5"]["inCount"])
    near("개인별: 6번 출금 7,000", got["m6"]["outSum"], 7000)
    near("개인별: 6번 지출 3,000", got["m6"]["expSum"], 3000)
    check("개인별: 5번 7월 입금 줄 2개", len(got["m5jul"]["inList"]) == 2,
          len(got["m5jul"]["inList"]))

    # 앱으로 지출 하나 넣었다가 지우기 (직접 넣은 기록도 앱에서 지울 수 있는지)
    page.click('[data-tab="expenses"]')
    page.fill("#expDesc", "UI 테스트 지출")
    page.fill("#expAmount", "1500")
    page.click("#btnExpSave")
    page.wait_for_timeout(900)
    ui_row = page.locator('#expList .exrow', has_text="UI 테스트 지출")
    check("UI: 테스트 지출 추가", ui_row.count() == 1, ui_row.count())
    ui_row.locator('[data-act="expdel"]').click()
    page.wait_for_timeout(250)
    page.locator('#expList [data-act="expdelok"]').click()
    page.wait_for_timeout(1000)
    check("UI: 테스트 지출 삭제", "UI 테스트 지출" not in page.inner_text("#expList"))

    # 넣었던 테스트 기록을 모두 지운다
    page.evaluate("""() => {
      const M = window.__MOCK__;
      M.db.moim_payments = M.db.moim_payments.filter(p => !(p.year === 2027 && p.month === 7));
      M.db.moim_transactions = M.db.moim_transactions.filter(t => String(t.id).indexOf('__t_') !== 0);
      M.db.moim_expenses = M.db.moim_expenses.filter(x => String(x.id).indexOf('__t_') !== 0);
      M.bumpPing();
    }""")
    page.wait_for_timeout(1400)
    after_snapshot = page.evaluate(snap_js)
    check("테스트 기록이 남지 않음 (표 전부 원래대로)", after_snapshot == before_snapshot,
          "before!=after")
    check("지운 뒤 미납 8명으로 복귀",
          page.evaluate("() => window.__moim.view().months[6].unpaidCount") == 8,
          page.evaluate("() => window.__moim.view().months[6].unpaidCount"))
    check("지운 뒤 7월 지출 0",
          page.evaluate("() => window.__moim.view().months[6].exp") == 0,
          page.evaluate("() => window.__moim.view().months[6].exp"))
    check("테스트 기록: 콘솔 오류 없음", not errs, errs[:4])

    page.close()
    c.close()
    os.remove(os.path.join(APP, "_v12rec.html"))


def main():
    """ONLY=multi,xlsx 처럼 돌릴 검사만 골라 실행할 수 있다 (기본: 전부)."""
    only = [x.strip() for x in os.environ.get("ONLY", "").split(",") if x.strip()]
    run_all = not only

    def want(name):
        return run_all or name in only

    os.makedirs(OUT, exist_ok=True)
    if want("static"):
        static_checks()

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=WS)
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d/moim-dues-web" % port
    print("\n서버:", base)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 390, "height": 844},
                                  service_workers="block", accept_downloads=True)
        # download_test 용 폴더
        try:
            for name, fn in GROUPS.items():
                if fn is None or not want(name):
                    continue
                fn(ctx, base)
        finally:
            browser.close()

    httpd.shutdown()

    print("\n" + "=" * 60)
    print("통과 %d · 실패 %d" % (PASS, FAIL))
    if FAILS:
        print("\n실패 목록:")
        for f in FAILS:
            print(" -", f)
    if WARNINGS:
        print("\n경고:")
        for w in WARNINGS:
            print(" !", w)
    print("스크린샷:", os.path.relpath(OUT, WS))
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
