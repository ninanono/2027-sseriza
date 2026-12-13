# 모임회비 장부 (웹앱)

8명이 **실시간으로 함께 보고**, **관리자만 수정**하는 모임 회비 장부입니다.
GitHub Pages(정적 호스팅) + Supabase(공용 DB·로그인·실시간)로 동작하고, 휴대폰 **홈 화면에 추가**하면 앱처럼 열립니다.

- 회비 20,000원 / 매월 5일까지 (6~7일 유예) / 8~14일 +10,000 / 15~21일 +20,000 / 22~28일 +30,000 / 29일 이후 +40,000
- 8명 고정, 지출내역 연동, 월별 이월금 자동 계산, 단톡방 공지 자동 작성, CSV·JSON 내보내기
- 관리자 전용 **카뱅 내역 불러오기**: **월별 회비**·**지출** 두 탭 어디서든 열 수 있고,
  카카오뱅크 앱 **화면 캡처 사진(여러 장)** / 붙여넣은 글 / CSV·TSV 파일(UTF-8/EUC-KR)로
  입금은 회원 회비로, 출금은 지출로 잡아 미리보기에서 고쳐 한 번에 반영
- 사진은 브라우저 안에서만 읽습니다(Tesseract.js `kor+eng`) — **사진이 서버로 올라가지 않습니다**
- 계산 규칙은 `core.js` 하나에 모여 있고, 화면(`app.js`)·저장(`store.js`)과 분리되어 있습니다.

## 폴더 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 뼈대 (PWA 메타 포함) |
| `config.js` | **Supabase URL · anon key** (여기만 채우면 연결됨) |
| `store.js` | Supabase 읽기/쓰기 · 실시간 구독 · 미리보기 모드 |
| `app.js` | 화면 그리기 · 관리자 잠금 · 입력 처리 |
| `core.js` | 회비·벌금·이월금·지출 계산 (엑셀 수식과 동일) |
| `styles.css` | 디자인 (라이트/다크) |
| `manifest.json`, `sw.js`, `icons/` | 홈 화면 앱(PWA) |
| `supabase-setup.sql` | Supabase에 한 번 붙여넣는 표·보안·시드 SQL |
| `vendor/supabase-js-2.120.0.js` | Supabase JS v2 (CDN 대신 로컬 보관) |
| `tests/` | 검사 스크립트 (`python3 tests/test_web.py`) |
| `tools/make_icons.py` | 아이콘 PNG 다시 만들기 |

> **지금 상태 (2026-12-13 기준)**: Supabase 표 4개 · 시드 · RLS · Realtime 은 이미 적용되어 있고
> 회원가입도 꺼져 있습니다. 남은 일은 **관리자 계정 1개 만들기(아래 1-3)** 와 **GitHub Pages 배포**입니다.

## 준비 (한 번만)

### 1. Supabase

1. <https://supabase.com> → **Continue with GitHub** 로 로그인 → **New Project**
   (Region: `Northeast Asia (Seoul)` 권장)
2. 왼쪽 **SQL Editor** → New query → `supabase-setup.sql` 내용을 통째로 붙여넣고 **Run**
3. **Authentication → Users → Add user** 에서 관리자 계정 만들기
   - Email / Password 입력, **Auto Confirm User 체크**
4. **Authentication → Sign In / Providers → Email** 에서 **Allow new users to sign up 끄기**
5. **Project Settings → API** 에서 **Project URL** 과 **anon public key** 복사

### 2. config.js

이미 사용자의 프로젝트 값이 들어 있습니다. (다른 프로젝트로 옮길 때만 바꾸세요)

```js
window.MOIM_CONFIG = {
  supabaseUrl: 'https://lumcjfmliovwhnfcsvpl.supabase.co',
  supabaseAnonKey: 'sb_publishable_…'
};
```

비워 두면 샘플 데이터로 보기만 되는 **미리보기 모드**로 열립니다(오류 없이 렌더).

> `sb_publishable_…` 는 Supabase의 새 Publishable key 입니다. supabase-js v2 **2.120.0** 부터
> 이 형식을 정식으로 인식해 `Authorization` 헤더에 그대로 싣지 않습니다(README 아래 참고).
> 표를 만들기 전에 앱을 열면 “Supabase에 표가 아직 없어요” 안내와 함께 샘플이 보입니다.

### 3. GitHub Pages

```bash
git init
git add .
git commit -m "모임회비 장부"
git branch -M main
git remote add origin https://github.com/<사용자>/<저장소>.git
git push -u origin main
```

저장소 → **Settings → Pages → Build and deployment → Source: Deploy from a branch → main / (root)** → Save.
1~2분 뒤 `https://<사용자>.github.io/<저장소>/` 로 열립니다.

> 폴더를 그대로 올리면 되도록 모든 경로가 **상대 경로**입니다. (하위 경로 배포 OK)

### 4. 홈 화면에 추가

- **iPhone(사파리)**: 페이지 열기 → 공유 → **홈 화면에 추가**
- **Android(크롬)**: ⋮ → **앱 설치 / 홈 화면에 추가**

## 보안 구조

| 하는 일 | 누구나(비로그인 포함) | 관리자(로그인) |
| --- | --- | --- |
| 장부 보기 · 월별 조회 · 단톡방 공지 복사 · CSV/JSON 내보내기 | ✅ | ✅ |
| 입금일·입금액 수정, 지출 추가/수정/삭제, 설정·명단 수정, 백업 복원, 전체 지우기 | ❌ (화면 잠금 + DB 거부) | ✅ |

- 화면 잠금은 편의를 위한 것이고, 실제 차단은 **Supabase RLS** 가 합니다.
  `SELECT` 는 `anon`·`authenticated` 모두, `INSERT/UPDATE/DELETE` 는 `authenticated` 만.
- 회원가입 기능이 없어야 안전합니다. **Authentication → Sign In / Providers → Email →
  “Allow new users to sign up” 을 반드시 끄세요.** (프로젝트 기본값은 켜짐)
  켜져 있으면 누구나 가입해 `authenticated` 가 될 수 있습니다.
- 더 단단하게 하려면 `supabase-setup.sql` 5번의 **UID 화이트리스트** 주석을 풀어
  관리자 계정 하나만 쓰기를 허용할 수 있습니다.
- `publishable(anon) key` 는 공개되어도 되는 키입니다(권한은 RLS가 결정).

## 실시간

`moim_settings`·`moim_members`·`moim_payments`·`moim_expenses` 네 표를 Realtime 구독합니다.
관리자가 저장하면 접속한 모든 화면이 1초 안에 갱신되고, "다른 사람이 수정했어요" 안내가 뜹니다.
연결이 끊기면 우측 위 **↻ 새로고침** 버튼으로 최신 상태를 받아옵니다.

## 카뱅 내역 불러오기 (관리자)

**월별 회비** 탭과 **지출** 탭 맨 위의 **카뱅 내역 불러오기** 버튼은 관리자로 로그인했을 때만 보입니다.
어느 탭에서 열어도 같은 패널이 열리고, **지출** 탭에서 열면 `출금 → 지출` 구역을 먼저 보여 줍니다.
비로그인·미리보기 모드에서는 버튼이 숨겨지고 입력도 잠기며, 저장은 Supabase RLS가 한 번 더 막습니다.

### 1) 캡처 사진으로 (OCR)

1. 카카오뱅크 앱에서 거래내역 화면을 캡처합니다(입금 화면·출금 화면 따로 찍어도 됩니다).
2. **📷 캡처 사진 올리기** 로 사진을 고릅니다. **여러 장을 한 번에** 고르면 고른 순서대로 차례로 읽습니다.
   - 진행률 막대에 `2/3장 읽는 중 · 45%` 처럼 나오고, 끝나면 `완료 · 4초` 로 바뀝니다.
   - 올린 사진은 작은 썸네일로 보여 줍니다.
3. 읽은 글자가 아래 입력창에 그대로 들어갑니다. **틀린 글자는 직접 고친 뒤 다시 [내역 분석]을 누르면 됩니다.**
   (처음부터 다시 하려면 [지우기])
4. 글자를 읽는 도구(Tesseract.js `kor+eng`)는 처음 한 번만 CDN에서 받아 오고, 그 뒤에는 브라우저가 기억합니다.
   인터넷이 없거나 CDN이 막히면 “사진 인식 도구를 불러오지 못했어요” 안내가 뜨고,
   **붙여넣기·CSV 길은 그대로** 쓸 수 있습니다.

읽는 모양(`core.js` · `parseKakaoOcr`):

- 날짜 머리글(`12월 14일 월요일`, `2026.12.14`, `12.14`, `2027.01.05 (화)`) 아래 거래에 **날짜를 물려줍니다**.
- 거래 줄: `이름 … +20,000원` / `- 35,000` / `20,000원` / `＋２０，０００원` / `2O,OOO원`(O↔0) / `40.000원`(마침표)
- 시각(`14:23`), 시각이 뭉개진 `1423`, `ㆍ입금`·`ㆍ출금` 은 바로 위 거래의 시각·입출금으로 붙습니다.
  `입금`을 `임금`으로 잘못 읽은 경우도 입금으로 봅니다.
- `잔액 340,000원`, `모임통장 3333-12-3456789`, `거래내역`, `조회기간 … ~ …` 같은 줄은 거래가 아니므로 버립니다.

### 2) 붙여넣기 · 파일로

1. 카카오뱅크 앱·웹의 모임통장 거래내역을 복사해 붙여넣거나, 내려받은 CSV·TSV·TXT 파일을 엽니다(UTF-8·EUC-KR 자동 판별).
2. **내역 분석** → 날짜·금액·입금자·입출금을 읽어 미리보기를 만듭니다.
   - 날짜: `2027.01.05` `2027-01-05` `01.05` `01/05` `2027.01.05 14:23:10` `2027년 1월 5일` `20270105`
   - 금액: `20,000` `+20,000원` `-35,000원` `입금 20,000` `출금 35,000` `(35,000)`
   - 입금자명에서 회원 이름을 찾을 때는 공백을 무시하고 부분 포함도 봅니다(`홍길동(회비)`, `1월홍길동`).
3. 미리보기에서 **체크**로 고르고, 줄마다 **회원 / 적용 월 / 입금일**을 고칩니다(바꾸면 회비+벌금 기준이 다시 계산됩니다).
   - 회비+벌금과 입금액이 같으면 `actual_amount`는 비워 자동 계산, 다르면 입금액을 그대로 저장합니다(일부납·과납).
   - **출금**은 `출금 → 지출` 구역에 따로 모이고, 체크한 건만 `moim_expenses`(결제수단 계좌이체, 메모 `카뱅 내역`)로 등록됩니다.
     중복이 아니면 출금도 **기본 체크**되어 있습니다.
   - 이미 기록이 있는 건, 같은 사람 같은 달 중복 건, **이미 등록된 지출과 같은 날짜·금액인 건**,
     집계 시작 월 이전 건, 이름이 안 맞는 건은 체크가 풀린 채 표시됩니다.
4. **선택 항목 반영** → `store.js`의 쓰기 경로(`savePayments`·`addExpenses`)로 저장하고 화면·실시간 구독에 바로 반영합니다.

파싱·매칭은 모두 `core.js`의 순수 함수(`parseKakaoAuto`·`parseKakaoOcr`·`parseKakaoText`·`kakaoMatchMember`·`kakaoPlan`·`kakaoItemPatch`)이고,
`tests/test_web.py`의 [10]~[14] 검사가 붙여넣기·CSV·TSV·EUC-KR·사진 OCR·수동 보정·중복·일괄 반영·비로그인 잠금을 확인합니다.

## 로컬에서 보기

```bash
cd moim-dues-web
python3 -m http.server 8080
# http://localhost:8080
```

(`file://` 로 열면 Supabase 로그인 저장이 막힐 수 있어 로컬 서버 사용을 권장합니다.)

## 검사

```bash
cd moim-dues-web
python3 tests/test_web.py
```

- 정적: 파일·아이콘·manifest·DOM id·금지 패턴(alert/confirm/prompt)·SQL 정책
- 브라우저(Playwright): 미리보기 모드 무오류 렌더, 읽기 전용 잠금, 로그인 후 저장, 실시간 반영, 로그아웃 잠금
- 계산: 벌금 경계값(5/7/14/21/28/29일), 미납 경과일, 시작 월 제외, 이월 연쇄
- 카뱅 내역: 날짜·금액 형식 파싱, 회원 이름 매칭, 회비 일치/차액 판정, 중복 표시,
  EUC-KR 파일 판별, 미리보기 수동 보정, 일괄 반영(입금→`moim_payments`·출금→`moim_expenses`), 비로그인 잠금
- 카뱅 캡처 사진: 날짜 머리글 물려받기·±금액·잔액/계좌번호 줄 제외·전각/O↔0/마침표 보정·깨진 줄 걸러내기,
  지출 중복 제외, 실제 Tesseract.js 로 만든 스크린샷 2장을 올려 파싱→저장까지, 모의 OCR 로 진행률·순서·실패 안내
