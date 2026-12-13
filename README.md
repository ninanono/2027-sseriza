# 모임회비 장부 (웹앱)

8명이 **실시간으로 함께 보고**, **관리자만 수정**하는 모임 회비 장부입니다.
GitHub Pages(정적 호스팅) + Supabase(공용 DB·로그인·실시간)로 동작하고, 휴대폰 **홈 화면에 추가**하면 앱처럼 열립니다.

- 회비 20,000원 / 매월 5일까지 (6~7일 유예) / 8~14일 +10,000 / 15~21일 +20,000 / 22~28일 +30,000 / 29일 이후 +40,000
- 8명 고정, 지출내역 연동, 월별 이월금 자동 계산, 단톡방 공지 자동 작성, CSV·JSON 내보내기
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
