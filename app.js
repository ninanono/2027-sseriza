/* ============================================================
   모임회비 장부 — 화면
   계산 core.js · 저장 store.js · 누구나 보기 / 관리자만 수정
   ============================================================ */
(function () {
  'use strict';

  var C = window.MoimCore;
  var YEAR_DEFAULT = 2026;
  var START_DEFAULT = 12;
  var MIN_MEMBERS = 1;
  var MAX_MEMBERS = 60;
  var TITLE_DEFAULT = '쎄리자 회비 장부';

  var S = {
    year: YEAR_DEFAULT,
    viewYear: 0,             /* 화면에서 보고 있는 연도 (0 = 아직 정해지지 않음) */
    extraYears: [],          /* 사용자가 직접 추가한 연도 (기록이 없어도 칩에 남는다) */
    startMonth: START_DEFAULT,
    carry: 0,
    fee: 20000,
    unit: 10000,
    title: '',               /* 모임 이름 (비우면 TITLE_DEFAULT) */
    dueDay: 5,
    graceDay: 5,
    tiers: [],               /* [{fromDay, units}] */
    refDate: '',             /* '' 이면 오늘 날짜를 기준일로 쓴다 */
    refAuto: true,
    members: [],
    memberFees: [],          /* 인원별 월 회비 (null = 공통 회비) */
    exemptOk: true,          /* moim_payments.exempt (v7) */
    feeOk: true,             /* moim_members.custom_fee (v7) */
    payments: {},
    expenses: [],
    txns: [],
    notices: [],             /* 공지 (최신 먼저) */
    contacts: {},            /* { 회원번호: 전화번호 } — 관리자만 */
    noticesOk: false,        /* moim_notices · v5 설정이 있는가 */
    contactsOk: false,       /* moim_member_contacts (RPC) 가 있는가 */
    cols: { title: false, rule: false },   /* moim_settings 에 v5 칸이 있는가 */
    noticeSel: null,         /* null = 전체, 배열 = 고른 회원 번호 */
    noticeDel: null,
    noticeBusy: false,
    smsKind: 'unpaid',       /* unpaid | notice | all */
    smsSel: null,            /* null = 기본(모드별), 배열 = 직접 고른 회원 */
    smsText: '',
    smsEdited: false,
    smsNoticeId: '',
    txnsOk: true,             /* moim_transactions 표를 쓸 수 있는가 */
    tab: 'summary',
    month: START_DEFAULT,
    openIdx: null,
    expEdit: null,
    expFilter: 0,
    delId: null,
    delTxnId: null,
    memIdx: 0,
    memMonth: 0,             /* 0 = 전체 월 */
    memKind: 'all',          /* all | in | due | out */
    txnEdit: null,           /* 수정 중인 원장 id */
    txnOpen: false,
    memDelId: null,
    memDelTxn: null,
    wipe: false,
    pending: null,
    kakao: null,             /* {parsed, items, skipped} 카뱅 내역 미리보기 */
    kakaoFrom: 'monthly',    /* 어느 탭에서 열었는지 */
    ocrBusy: false,
    ocrUrls: [],
    ocrLib: null,
    loaded: false,
    unlocked: false,        /* 입장 비밀번호(또는 관리자 로그인)를 통과했는가 */
    booting: true,          /* 첫 데이터를 받는 중인가 — 그동안 본문은 숨긴다 */
    gateBusy: false,
    gateMsg: '',
    reconnectAt: 0,         /* 마지막 재연결 시각 (visibilitychange 폭주 방지) */
    admin: false,
    email: '',
    nameDel: null,           /* 삭제 확인 중인 회원 idx */
    nameBusy: false
  };

  var DB = null;
  var V = null;
  var toastTimer = null;
  var quietUntil = 0;        /* 내가 막 저장한 직후엔 '다른 사람이 수정' 안내를 잠깐 미룬다 */

  /* ---------------- 도구 ---------------- */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function money(n) { return C.fmt(n); }

  function signed(n) {
    var v = Math.round(n);
    if (v > 0) return '+' + C.fmt(v);
    if (v < 0) return '−' + C.fmt(-v);
    return '0';
  }

  function isAdmin() { return !!(DB && DB.mode === 'remote' && S.admin); }

  /* ---------- 모임 이름 · 벌금 규칙 ---------- */

  function titleNow() {
    var t = String(S.title || '').replace(/\s+/g, ' ').trim();
    return t || TITLE_DEFAULT;
  }

  function ruleNow() {
    return C.normRule({ dueDay: S.dueDay, graceDay: S.graceDay, tiers: S.tiers });
  }

  /* 헤더 · 탭 이름 · 홈화면 이름을 모임 이름으로 */
  function applyTitleDom() {
    var t = titleNow();
    document.title = t;
    var h1 = document.querySelector('.hd h1');
    if (h1) h1.textContent = t;
    var meta = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    if (meta) meta.setAttribute('content', t);
  }

  function newUuid() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    } catch (e) { /* 아래로 */ }
    function h() { return Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1); }
    return h() + h() + '-4' + h().slice(1) + '-a' + h().slice(1) + '-' + h() + h() + h();
  }

  function toast(msg) {
    var t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('on'); }, 2600);
  }

  function copyText(text) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { ta.setSelectionRange(0, text.length); } catch (e) {}
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      toast(ok ? '공지 문구를 복사했어요' : '아래 미리보기를 길게 눌러 복사해 주세요');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('공지 문구를 복사했어요 — 단톡방에 붙여넣기');
      }, fallback);
    } else {
      fallback();
    }
  }

  function download(name, mime, text) {
    var blob = new Blob([text], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 5000);
    toast(name + ' 내려받는 중');
  }

  /* ---------------- 상태 → 계산 ---------------- */

  function refIso() { return S.refDate || C.todayISO(); }

  /* 인원은 8명 고정이 아니라 명단 길이를 그대로 쓴다 (최소 1명) */
  function memCount() {
    var n = (S.members && S.members.length) ? S.members.length : 0;
    return n < MIN_MEMBERS ? MIN_MEMBERS : n;
  }

  function viewYearNow() {
    var y = parseInt(S.viewYear, 10);
    if (isFinite(y) && y >= 1900) return y;
    return S.year;
  }

  /* 지출·입출금 폼의 기본 날짜: 보는 해가 올해와 다르면 그 해-월-1일 */
  function defaultDateIso() {
    var today = C.todayISO();
    var vy = viewYearNow();
    if (String(today).slice(0, 4) === String(vy)) return today;
    var m = (S.month >= 1 && S.month <= 12) ? S.month : 1;
    return vy + '-' + C.pad2(m) + '-01';
  }

  function view() {
    if (!V) {
      V = C.buildYearForView({
        year: S.year, startMonth: S.startMonth, baseCarry: S.carry,
        extraYears: S.extraYears,
        fee: S.fee, unit: S.unit, refDate: refIso(), rule: ruleNow(), title: titleNow(),
        members: S.members.length ? S.members : C.defaultMembers(),
        memberFees: S.memberFees,
        payments: S.payments, expenses: S.expenses, txns: S.txns
      }, viewYearNow());
    }
    return V;
  }

  function memberBook(v) {
    return C.memberLedger(v, { txns: S.txns, expenses: S.expenses });
  }

  function applyData(d) {
    S.year = d.settings.year;
    S.startMonth = d.settings.startMonth;
    S.carry = d.settings.baseCarry;
    S.fee = d.settings.fee;
    S.unit = d.settings.unit;
    S.title = String(d.settings.title || '');
    var nr = C.normRule(d.settings.rule);
    S.dueDay = nr.dueDay;
    S.graceDay = nr.graceDay;
    S.tiers = nr.tiers;
    S.refAuto =!d.settings.refDate;
    S.refDate = d.settings.refDate || '';
    S.members = (d.members || []).slice();
    S.memberFees = (d.memberFees || []).slice();
    while (S.members.length < MIN_MEMBERS) S.members.push('회원 ' + (S.members.length + 1));
    while (S.memberFees.length < S.members.length) S.memberFees.push(null);
    if (DB && DB.exemptSupported) S.exemptOk = !!DB.exemptSupported();
    if (DB && DB.feeSupported) S.feeOk = !!DB.feeSupported();
    S.payments = d.payments || {};
    S.expenses = (d.expenses || []).slice();
    S.txns = (d.txns || []).slice();
    S.notices = (d.notices || []).slice();
    S.contacts = d.contacts || {};
    /* 남겨 둠 연도(v6 extra_years) — 기록이 없어도 연도 탭에 남는다 (예: 2026) */
    var ey = d.settings.extraYears;
    if (typeof ey === 'string') { try { ey = JSON.parse(ey); } catch (e) { ey = null; } }
    if (Array.isArray(ey)) {
      ey.forEach(function (v) {
        var y = Math.round(C.num(v, 0));
        if (y >= 1900 && y <= 2200 && S.extraYears.indexOf(y) < 0) S.extraYears.push(y);
      });
      S.extraYears.sort(function (a, b) { return a - b; });
    }
    if (DB) {
      if (DB.txnsSupported) S.txnsOk = !!DB.txnsSupported();
      S.noticesOk = !!(DB.noticesSupported && DB.noticesSupported());
      S.contactsOk = !!(DB.contactsSupported && DB.contactsSupported());
      S.cols = {
        title: !!(DB.titleSupported && DB.titleSupported()),
        rule: !!(DB.ruleSupported && DB.ruleSupported())
      };
    }
    S.loaded = true;
    /* 보고 있던 연도는 실시간 동기화·새로고침으로 데이터가 다시 와도 그대로 둔다 */
    if (!S.viewYear) S.viewYear = S.year;
    V = null;
    if (!(S.month >= 1 && S.month <= 12)) S.month = view().focusMonth;
  }

  function emptyState() {
    return {
      settings: {
        year: YEAR_DEFAULT, startMonth: START_DEFAULT, baseCarry: 0, fee: 20000, unit: 10000,
        refDate: '', title: '', rule: null
      },
      members: C.defaultMembers(),
      payments: {},
      expenses: [],
      txns: [],
      notices: [],
      contacts: {}
    };
  }

  /* ---------------- 연결 상태 ---------------- */

  function setStatus(kind, text) {
    var dot = $('liveDot');
    if (dot) dot.className = 'dot' + (kind === 'live' ? ' live' : kind === 'ok' ? ' ok' : kind === 'err' ? ' err' : '');
    if ($('statusText')) $('statusText').textContent = text;
  }

  function showErr(msg) {
    var b = $('errBanner');
    if (!b) return;
    if (!msg) { b.hidden = true; b.textContent = ''; return; }
    b.textContent = '⚠ ' + msg;
    b.hidden = false;
  }

  /* ---------------- 화면 상태 (로딩 · 입장 비밀번호) ----------------
     · 데이터를 다 받기 전(S.booting)에는 본문(.app)을 통째로 숨기고 로딩 화면만 보여 준다
       → 2026년·미납 0원 같은 틀린 기본값이 잠깐 보이지 않는다
     · 입장 비밀번호를 통과하지 못하면(S.unlocked=false) 본문 대신 입장 화면만 보여 준다 */

  function applyScreen() {
    var boot = $('bootScreen');
    var gate = $('gateScreen');
    var body = document.body;
    body.classList.toggle('booting', !!S.booting);
    body.classList.toggle('locked', !S.unlocked);
    if (boot) boot.hidden = !S.booting;
    if (gate) gate.hidden = !(!S.booting && !S.unlocked);
  }

  /* 데이터 준비(로딩 완료 + 입장 비밀번호 통과) 전에는 내려받기·표를 쓰지 못한다 */
  function dataReady() { return !!(S.loaded && S.unlocked && DB); }

  function setExportEnabled() {
    var ready = dataReady();
    ['xlsx', 'json', 'csv1', 'csv2', 'csv3'].forEach(function (act) {
      var el = document.querySelector('[data-act="' + act + '"]');
      if (el) el.disabled = !ready;
    });
  }

  function exportBlocked() {
    if (dataReady()) return false;
    toast('장부를 다 불러온 뒤에 내려받을 수 있어요');
    return true;
  }

  function gateError(msg) {
    S.gateMsg = msg || '';
    var e = $('gateErr');
    if (!e) return;
    e.textContent = msg || '';
    e.hidden = !msg;
  }

  function setGateBusy(busy) {
    S.gateBusy = !!busy;
    var b = $('gateSubmit');
    if (b) { b.disabled = !!busy; b.textContent = busy ? '확인하는 중…' : '입장'; }
    var i = $('gatePass');
    if (i) i.disabled = !!busy;
  }

  function openGate(msg) {
    S.booting = false;
    S.unlocked = false;
    S.loaded = false;
    S.gateMsg = msg || '';
    applyScreen();
    gateError(msg);
    setGateBusy(false);
    var i = $('gatePass');
    if (i) { i.value = ''; setTimeout(function () { try { i.focus(); } catch (e) {} }, 60); }
  }

  function closeGate() {
    S.unlocked = true;
    var g = $('gateScreen');
    if (g) g.hidden = true;
    document.body.classList.remove('locked');
    gateError('');
  }

  function submitGate(e) {
    if (e) e.preventDefault();
    if (S.gateBusy) return;
    if (!DB || DB.mode !== 'remote') return;
    var p = $('gatePass') ? String($('gatePass').value || '') : '';
    if (!p.trim()) { gateError('입장 비밀번호를 넣어 주세요'); return; }
    setGateBusy(true);
    gateError('');
    DB.unlock(p).then(function (res) {
      if (!res || !res.ok) {
        var code = res && res.error;
        gateError(code === 'gate_missing' || code === 'not_configured'
          ? '서버에 입장 비밀번호 설정이 아직 없어요. Supabase SQL Editor에서 supabase-migrate-v8-passcode.sql 을 실행해 주세요.'
          : '입장 비밀번호가 맞지 않아요');
        setGateBusy(false);
        return null;
      }
      return refreshAll(true).then(function () {
        setGateBusy(false);
        toast('장부를 열었어요');
      });
    }).catch(function (err) {
      setGateBusy(false);
      gateError(window.MoimBackend.errText(err));
    });
  }

  /* ---------------- 그리기 ---------------- */

  function render(opts) {
    opts = opts || {};
    V = null;
    var v = view();
    applyTitleDom();
    fillMemberSelects();
    $('hdSub').textContent = v.year + '년 · ' + v.startMonth + '월부터 · ' + memCount() + '명 · 기준 ' + refLabel(v);
    renderYearbar(v);
    renderNames(!!opts.names);
    if (opts.settings) renderSettings(v);
    renderNotice(v);
    renderSummary(v);
    renderMonthly(v);
    renderExpenses(v);
    renderMember(v);
    applyLock();
    setExportEnabled();
    applyScreen();
  }

  /* ---------------- 연도 선택 바 ---------------- */

  function yearList(v) {
    var years = C.collectYears({
      year: S.year, viewYear: v.year, extraYears: S.extraYears,
      payments: S.payments, expenses: S.expenses, txns: S.txns, today: C.todayISO()
    });
    if (years.indexOf(v.year) < 0) {
      years.push(v.year);
      years.sort(function (a, b) { return a - b; });
    }
    return years;
  }

  function renderYearbar(v) {
    var box = $('yearChips');
    if (!box) return;
    var years = yearList(v);
    box.innerHTML = years.map(function (y) {
      var on = y === v.year;
      return '<button type="button" class="ychip' + (on ? ' on' : '') + (y === S.year ? ' base' : '') + '"' +
        ' data-act="year" data-y="' + y + '"' + (on ? ' aria-current="true"' : '') + '>' +
        y + '년' + (y === S.year ? '<span class="mk">기준</span>' : '') + '</button>';
    }).join('');
    if ($('yearPrev')) $('yearPrev').disabled = v.year <= 1900;
    if ($('yearNext')) $('yearNext').disabled = v.year >= 2200;
    if ($('yearAdd')) $('yearAdd').disabled = v.year >= 2200;
    var pane = $('pane-' + S.tab);
    if (pane && !pane.hidden) scrollChipTo('yearChips');
  }

  function setViewYear(y) {
    y = parseInt(y, 10);
    if (!isFinite(y) || y < 1900 || y > 2200) return;
    S.viewYear = y;
    S.openIdx = null;
    S.nameDel = null;
    V = null;
    /* 그 해에서 지금 보던 달이 집계 제외면 그 해의 기준 달로 옮긴다
       (예: 2027년 1월 시작 장부에서 2026년 탭 → 12월) */
    var nv = view();
    var cur = nv.months[S.month - 1];
    if (cur && cur.state === 'excluded') S.month = nv.focusMonth;
    syncFormDates();
    render();
  }

  /* 지출·입출금 폼의 기본 날짜를 보는 연도에 맞춘다 (수정 중인 폼은 그대로) */
  function syncFormDates() {
    if (!S.expEdit && $('expDate')) $('expDate').value = defaultDateIso();
    if (!S.txnEdit && !S.txnOpen && $('txnDate')) $('txnDate').value = defaultDateIso();
  }

  function addViewYear() {
    var years = yearList(view());
    var next = Math.max(years[years.length - 1], viewYearNow()) + 1;
    if (next > 2200) { toast('연도는 2200년까지만 쓸 수 있어요'); return; }
    if (S.extraYears.indexOf(next) < 0) S.extraYears.push(next);
    setViewYear(next);
    toast(next + '년을 추가했어요 — 1~12월을 바로 기록할 수 있어요');
  }

  function refLabel(v) {
    var p = C.parseISO(v.refDate);
    return p ? p.m + '/' + p.d : v.refDate;
  }

  function shortDate(iso) {
    var p = C.parseISO(iso);
    return p ? p.m + '/' + p.d : iso;
  }

  function renderSummary(v) {
    var mon = v.months[v.focusMonth - 1];

    var nothing = Object.keys(S.payments).length === 0 && S.expenses.length === 0;
    $('balanceNum').textContent = money(v.currentBalance);
    var flow = '이월 ' + money(mon.carryIn) + ' + 수입 ' + money(mon.feeIn + mon.penIn) + ' − 지출 ' + money(mon.exp);
    $('balanceSub').textContent = v.focusMonth + '월 말 기준 · ' + (nothing ? '아직 기록이 없어요' : flow);

    var total = mon.rows.length;
    var paidRate = total ? Math.round((mon.paidCount / total) * 100) : 0;

    var lateCount = mon.rows.filter(function (r) { return r.status === 'late'; }).length;
    var partialCount = mon.rows.filter(function (r) { return r.status === 'partial'; }).length;
    var soonCount = mon.rows.filter(function (r) { return r.status === 'unpaid_soon'; }).length;

    var stats = [];
    var planned = mon.state === 'planned';
    if (planned) {
      /* 아직 시작하지 않은 달: 납부·미납을 0으로 세지 않고 예정으로 보여 준다 */
      stats.push(cardStat(v.focusMonth + '월 납부', '—', '', '아직 시작하지 않은 달'));
      stats.push(cardStat(v.focusMonth + '월 미납', '—', '', '시작되면 자동 계산'));
    } else if (v.preStart) {
      /* 시작 전 해(기록용): 회비를 청구하지 않는다 — 입금이 기록된 사람만 센다 */
      stats.push(cardStat(v.focusMonth + '월 입금 기록', mon.paidCount + '<span class="u">/' + total + '명</span>',
        '', '<div class="bar"><i style="width:' + paidRate + '%"></i></div>'));
      stats.push(cardStat(v.focusMonth + '월 미납', '—', '', '청구하지 않아요'));
    } else {
      stats.push(cardStat(v.focusMonth + '월 납부', mon.paidCount + '<span class="u">/' + total + '명</span>',
        '', '<div class="bar"><i style="width:' + paidRate + '%"></i></div>'));
      stats.push(cardStat(v.focusMonth + '월 미납', mon.unpaidCount + (mon.unpaidCount ? '명' : ''),
        mon.unpaidCount ? money(mon.unpaidSum) + '원'
          : (mon.exemptCount ? '면제 ' + mon.exemptCount + '명 · 나머지 완납' : '전원 완납')));
    }
    stats.push(cardStat(v.focusMonth + '월 벌금', money(mon.penAccrued),
      '원', [lateCount ? '지연 ' + lateCount : '',
        partialCount ? '일부 ' + partialCount : '',
        (mon.unpaidCount - soonCount) > 0 ? '미납 ' + (mon.unpaidCount - soonCount) : '',
        soonCount ? '미납중 ' + soonCount : ''].filter(Boolean).join(' · ') || '벌금 없음'));
    stats.push(cardStat(v.year + '년 지출', money(v.totals.exp), '원',
      '벌금 수입 ' + money(v.totals.penIn) + '원'));
    $('stats').innerHTML = stats.join('');

    /* 미납자 */
    var un = mon.rows.filter(function (r) { return r.unpaid > 0; });
    if (nothing && un.length) {
      $('unpaidBox').innerHTML = '<div class="none">아직 입금 기록이 없어요 · ' + un.length + '명 ' + money(mon.unpaidSum) + '원</div>';
    } else if (!un.length) {
      $('unpaidBox').innerHTML = '<div class="none">' + v.focusMonth + '월은 미납자가 없어요' +
        (mon.state === 'planned' ? ' (아직 시작하지 않은 달)' : '') + '</div>';
    } else {
      $('unpaidBox').innerHTML = un.map(function (r) {
        var cls = r.status === 'unpaid_soon' ? 'nchip grace' : 'nchip';
        return '<span class="' + cls + '">' + esc(r.name) + ' <b>' + money(r.unpaid) + '원</b></span>';
      }).join('');
    }
    $('firstHint').hidden = !nothing;
    $('unpaidTitle').textContent = v.focusMonth + '월 미납';
    $('unpaidRight').textContent = un.length ? un.length + '명 · ' + money(mon.unpaidSum) + '원' : '';

    renderLedger(v);
  }

  function cardStat(k, val, unit, sub) {
    return '<div class="stat"><div class="k">' + esc(k) + '</div>' +
      '<div class="v">' + val + (unit ? '<span class="u">' + unit + '</span>' : '') + '</div>' +
      (sub ? (sub.charAt(0) === '<' ? sub : '<div class="s">' + esc(sub) + '</div>') : '') + '</div>';
  }

  function ledgerGroups(v) {
    var groups = [], buf = null;
    v.months.forEach(function (mon) {
      if (mon.state === 'excluded') {
        if (buf) { buf.to = mon.month; buf.last = mon; }
        else { buf = { from: mon.month, to: mon.month, last: mon }; }
        return;
      }
      if (buf) { groups.push(buf); buf = null; }
      groups.push({ single: mon });
    });
    if (buf) groups.push(buf);
    return groups;
  }

  function renderLedger(v) {
    var mHtml = ledgerGroups(v).map(function (g) {
      if (!g.single) {
        var label = g.from === g.to ? g.from + '월' : g.from + '~' + g.to + '월';
        return '<div class="lrow dim"><div class="m">' + label + ' <span class="mini">집계 제외</span></div>' +
          '<div class="end">' + money(g.last.carryOut) + '</div>' +
          '<div class="flow"><span>집계 시작 ' + v.startMonth + '월 이전</span></div></div>';
      }
      var mon = g.single;
      var cls = 'lrow' + (mon.month === v.focusMonth ? ' now' : '');
      var tag = mon.state === 'planned' ? '<span class="mini">예정</span>' : '';
      var un = mon.unpaidCount
        ? '<div class="un">미납 ' + mon.unpaidCount + '명 · ' + money(mon.unpaidSum) + '원</div>' : '';
      return '<div class="' + cls + '">' +
        '<div class="m">' + mon.month + '월 ' + tag + '</div>' +
        '<div class="end">' + money(mon.carryOut) + '</div>' +
        '<div class="flow"><span>이월 <b>' + money(mon.carryIn) + '</b></span>' +
        '<span>회비 <b>' + signed(mon.feeIn) + '</b></span>' +
        '<span>벌금 <b>' + signed(mon.penIn) + '</b></span>' +
        '<span>지출 <b>' + (mon.exp ? '−' + money(mon.exp) : '0') + '</b></span></div>' +
        un + '</div>';
    }).join('');
    $('ledgerMobile').innerHTML = mHtml;

    var rows = ledgerGroups(v).map(function (g) {
      if (!g.single) {
        var label = g.from === g.to ? g.from + '월' : g.from + '~' + g.to + '월';
        return '<tr class="dim"><td class="m">' + label + '</td><td>—</td><td>—</td><td>—</td><td>—</td>' +
          '<td class="end">' + money(g.last.carryOut) + '</td><td>—</td><td>—</td></tr>';
      }
      var mon = g.single;
      var cls = mon.month === v.focusMonth ? ' class="now"' : '';
      return '<tr' + cls + '><td class="m">' + mon.month + '월</td>' +
        '<td>' + money(mon.carryIn) + '</td>' +
        '<td>' + money(mon.feeIn) + '</td>' +
        '<td>' + money(mon.penIn) + '</td>' +
        '<td>' + money(mon.exp) + '</td>' +
        '<td class="end">' + money(mon.carryOut) + '</td>' +
        '<td>' + (mon.unpaidCount || '') + '</td>' +
        '<td>' + (mon.unpaidSum ? money(mon.unpaidSum) : '') + '</td></tr>';
    }).join('');
    $('ledgerWide').innerHTML = rows;
    $('ledgerFoot').innerHTML = '<tr><td class="m">연간</td><td>' + money(v.baseCarry) + '</td>' +
      '<td>' + money(v.totals.feeIn) + '</td><td>' + money(v.totals.penIn) + '</td>' +
      '<td>' + money(v.totals.exp) + '</td><td class="end">' + money(v.yearEnd) + '</td>' +
      '<td></td><td></td></tr>';
  }

  function scrollChipTo(id) {
    var box = $(id);
    if (!box || !box.offsetParent) return;
    var on = box.querySelector('.on');
    if (!on) return;
    box.scrollLeft = Math.max(0, on.offsetLeft - 24);
  }

  function renderMonthly(v) {
    var mon = v.months[S.month - 1];
    var admin = isAdmin();

    /* 월 칩 */
    $('monthChips').innerHTML = v.months.map(function (m) {
      var on = m.month === S.month ? ' class="on"' : '';
      var dot = (m.unpaidCount && m.state === 'active') ? '<span class="dot"></span>' : '';
      return '<button type="button"' + on + ' data-act="month" data-m="' + m.month + '">' + m.month + '월' + dot + '</button>';
    }).join('');

    /* 요약 줄 */
    var strip = [];
    strip.push(cardStat('회비 수입', money(mon.feeIn), '원', ''));
    strip.push(cardStat('벌금 수입', money(mon.penIn), '원', ''));
    strip.push(cardStat('지출', money(mon.exp), '원', mon.expCount ? mon.expCount + '건' : ''));
    strip.push(cardStat('월말 잔액', money(mon.carryOut), '원', '이월 ' + money(mon.carryIn)));
    $('monthStrip').innerHTML = strip.join('');

    /* 명단 */
    if (mon.state === 'excluded') {
      $('memberList').innerHTML = '';
      $('monthNote').hidden = false;
      $('monthNote').className = 'note';
      $('monthNote').textContent = '집계 시작 월(' + v.startMonth + '월)보다 앞선 달이라 집계에서 빠집니다. 설정에서 시작 월을 바꾸면 다시 계산됩니다.';
      $('monthCard').hidden = true;
    } else {
      $('monthNote').hidden = mon.state !== 'planned' && !v.preStart;
      if (mon.state === 'planned') {
        $('monthNote').className = 'note';
        $('monthNote').textContent = '아직 시작하지 않은 달이에요. 미리 입금일을 적어 둘 수 있고, 그 달이 되면 자동으로 계산됩니다.';
      } else if (v.preStart) {
        $('monthNote').className = 'note';
        $('monthNote').textContent = '시작 전 해(' + v.year + '년)예요 — 여기서 기록한 입금·지출이 ' +
          S.year + '년 기초 이월로 이어집니다. (회비 청구·벌금 없이 기록만 해요)';
      }
      $('monthCard').hidden = false;
      $('memberList').innerHTML = mon.rows.map(function (r) {
        var open = admin && S.openIdx === r.index;
        var sub;
        if (v.preStart) sub = r.day === null ? '청구 없음 · 기록용' : '입금 ' + money(r.actual) + '원';
        else if (r.status === 'excluded') sub = '집계 제외';
        else if (r.status === 'planned') sub = '예정';
        else if (r.day === null) sub = (r.penalty ? '미납 · 벌금 ' + money(r.penalty) + '원' : '미납');
        else if (r.derived && r.txnCount > 1) sub = r.txnDays.join('·') + '일 입금 ' + r.txnCount + '건 · 합계 ' + money(r.txnSum) + '원';
        else sub = r.day + '일 입금' + (r.penalty ? ' · 벌금 ' + money(r.penalty) + '원' : ' · 벌금 없음');
        if (r.status === 'exempt' && r.day === null) sub = '면제 · 청구 없음';
        else if (r.status === 'exempt') sub = r.day + '일 입금 · 면제';
        var dayTxt;
        if (v.preStart) dayTxt = r.day === null ? '—' : r.day + '일';
        else if (r.status === 'exempt') dayTxt = r.day === null ? '면제' : r.day + '일';
        /* 아직 시작 전인 달은 '미납'이 아니라 '예정' — 미납으로 세지 않는다 */
        else if (r.status === 'planned') dayTxt = r.day === null ? '—' : r.day + '일';
        else dayTxt = r.day === null ? '미납' : r.day + '일';
        var stLabel = v.preStart ? (r.day === null ? '기록' : '입금') : r.statusLabel;
        return '<div class="mrow' + (open ? ' open' : '') + (admin ? '' : ' ro') + '" data-row="' + r.index + '">' +
          '<button type="button" class="mbtn" data-act="toggle" data-i="' + r.index + '">' +
          '<span class="c-nm"><span class="nm">' + esc(r.name) + '</span><span class="sub">' + esc(sub) + '</span></span>' +
          '<span class="c-day">' + dayTxt + '</span>' +
          '<span class="c-fee">' + money(r.fee) + '</span>' +
          '<span class="c-pen">' + (r.penalty ? money(r.penalty) : '—') + '</span>' +
          '<span class="c-tot">' + money(r.total) + '</span>' +
          '<span class="c-st"><span class="chip s-' + r.status + '">' + stLabel + '</span></span></button>' +
          (open ? editHtml(r) : '') +
          '</div>';
      }).join('');
    }

    $('roHintMonthly').hidden = admin || !S.loaded;

    if (!$('pane-monthly').hidden) scrollChipTo('monthChips');

    /* 공지 */
    $('noticeText').textContent = C.buildNotice(v, S.month);
  }

  function editHtml(r) {
    var auto = r.preStart ? r.stdFee : r.total;
    var multi = r.derived && r.txnCount > 1;
    return '<div class="medit">' +
      '<div class="grid">' +
      '<label class="f"><span>입금일 (1~31)</span>' +
      '<input type="number" class="dayIn" data-i="' + r.index + '" min="1" max="31" inputmode="numeric" ' +
      'placeholder="미납" value="' + (r.day === null ? '' : r.day) + '"></label>' +
      '<label class="f"><span>실제 입금액</span>' +
      '<input type="number" class="amtIn" data-i="' + r.index + '" min="0" step="1000" inputmode="numeric" ' +
      'placeholder="자동 ' + money(auto) + '" value="' + (r.manualAmount && !multi ? r.actual : '') + '"></label>' +
      '</div>' +
      '<p class="hint">' + (multi
        ? '개인별 내역의 입금 ' + r.txnCount + '건(' + money(r.txnSum) + '원)으로 계산되고 있어요. 여기서 고치면 그 입금 건들도 함꺼 바뀝니다.'
        : (r.preStart
          ? '시작 전 해 기록용이에요 — 입금일만 적으면 회비 ' + money(r.stdFee) + '원 입금으로 기록되고, 청구·벌금은 매기지 않습니다.'
          : (r.status === 'exempt'
            ? '면제한 달이라 회비·벌금을 청구하지 않습니다. 입금이 있으면 적어 두면 잔액에 들어갑니다.'
            : '이 회원 회비 ' + money(r.fee) + '원 · 1~5일 입금 0원 · 6일부터 1만원씩 늘어 최대 4만원.<br>미납이면 비워 두세요. 날짜가 지날수록 벌금이 자동으로 쌓입니다.'))) + '</p>' +
      '<div class="acts">' +
      '<button type="button" class="btn sm" data-act="markunpaid" data-i="' + r.index + '">미납으로</button>' +
      (r.preStart ? '' :
        '<button type="button" class="btn sm' + (r.status === 'exempt' ? ' on' : ' ghost') + '" data-act="exempt" data-i="' + r.index + '"' +
        ' title="이 회원·이 달은 회비를 받지 않습니다">' +
        (r.status === 'exempt' ? '면제 해제' : '면제 (미납 아님)') + '</button>') +
      '<button type="button" class="btn sm ghost" data-act="reset" data-i="' + r.index + '">입력 지우기</button>' +
      '<button type="button" class="btn sm ghost" data-act="memview" data-i="' + r.index + '">개인별 내역</button>' +
      '</div></div>';
  }

  function memberName(idx) {
    var i = (idx === null || idx === undefined) ? -1 : Math.round(C.num(idx, -1));
    if (i < 0 || i >= memCount()) return '';
    return S.members[i] || ('회원 ' + (i + 1));
  }

  /* 지출 탭에 보이는 모든 출금: 모임 지출(moim_expenses) + 원장의 개인 출금(out) */
  function expRows(v) {
    var rows = [];
    C.sortExpenses(S.expenses).forEach(function (x) {
      var p = C.parseISO(x.date);
      if (!p || p.y !== v.year) return;
      if (S.expFilter && p.m !== S.expFilter) return;
      rows.push({
        kind: 'exp', id: x.id, date: x.date, desc: x.desc, amount: x.amount,
        method: x.method, memo: x.memo, memberIdx: x.memberIdx
      });
    });
    (S.txns || []).forEach(function (t) {
      if (t.kind !== 'out') return;
      var p = C.parseISO(t.date);
      if (!p || p.y !== v.year) return;
      if (S.expFilter && p.m !== S.expFilter) return;
      rows.push({
        kind: 'txn', id: t.id, date: t.date, desc: t.description || t.category || '개인 출금',
        amount: t.amount, method: '개인 출금', memo: t.memo, memberIdx: t.memberIdx,
        category: t.category, txn: t
      });
    });
    rows.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return String(b.id).localeCompare(String(a.id));
    });
    return rows;
  }

  function renderExpenses(v) {
    var admin = isAdmin();
    var list = expRows(v);

    var sum = list.reduce(function (a, x) { return a + x.amount; }, 0);
    $('expSum').textContent = list.length ? list.length + '건 · ' + money(sum) + '원' : '';

    var chips = ['<button type="button"' + (S.expFilter === 0 ? ' class="on"' : '') + ' data-act="filter" data-m="0">전체</button>'];
    for (var m = 1; m <= 12; m++) {
      chips.push('<button type="button"' + (S.expFilter === m ? ' class="on"' : '') + ' data-act="filter" data-m="' + m + '">' + m + '월</button>');
    }
    $('expFilter').innerHTML = chips.join('');
    if (!$('pane-expenses').hidden) scrollChipTo('expFilter');

    if (!list.length) {
      $('expList').innerHTML = '<div class="empty">' + (S.expFilter ? S.expFilter + '월' : '올해') + ' 지출 내역이 없어요.' +
        (admin ? '<br>위에서 사용 내역을 추가해 보세요.' : '') + '</div>';
    } else {
      $('expList').innerHTML = list.map(function (x) {
        if (x.kind === 'txn') {
          if (admin && S.delTxnId === x.id) {
            return '<div class="confirm">' + esc(x.desc) + ' ' + money(x.amount) + '원을 지울까요? ' +
              '<button type="button" class="ibtn danger" data-act="txndelok" data-id="' + esc(x.id) + '">삭제</button>' +
              '<button type="button" class="ibtn" data-act="txndelcancel">취소</button></div>';
          }
          var tp = C.parseISO(x.date);
          var tmeta = (tp ? tp.m + '/' + tp.d : x.date) + ' · 개인 출금' +
            (x.memberIdx !== null && x.memberIdx !== undefined ? ' · ' + memberName(x.memberIdx) : '') +
            (x.category ? ' · ' + x.category : '') + (x.memo ? ' · ' + x.memo : '');
          return '<div class="exrow"><div class="l" style="min-width:0">' +
            '<div class="d">' + esc(x.desc) + ' <span class="chip s-partial">개인 출금</span></div>' +
            '<div class="meta">' + esc(tmeta) + '</div></div>' +
            '<div class="r"><span class="amt">−' + money(x.amount) + '</span>' +
            (admin ? '<span class="acts"><button type="button" class="ibtn" data-act="exptxnedit" data-id="' + esc(x.id) + '">수정</button>' +
              '<button type="button" class="ibtn" data-act="txndel" data-id="' + esc(x.id) + '">삭제</button></span>' : '') +
            '</div></div>';
        }
        if (admin && S.delId === x.id) {
          return '<div class="confirm">' + esc(x.desc) + ' ' + money(x.amount) + '원을 지울까요? ' +
            '<button type="button" class="ibtn danger" data-act="expdelok" data-id="' + esc(x.id) + '">삭제</button>' +
            '<button type="button" class="ibtn" data-act="expdelcancel">취소</button></div>';
        }
        var p = C.parseISO(x.date);
        var meta = (p ? p.m + '/' + p.d : x.date) + ' · ' + (x.method || '기타') + (x.memo ? ' · ' + x.memo : '');
        var who = (x.memberIdx !== null && x.memberIdx !== undefined) ? memberName(x.memberIdx) : '';
        return '<div class="exrow"><div class="l"' + (admin ? ' data-act="expedit" data-id="' + esc(x.id) + '" style="min-width:0;cursor:pointer"' : ' style="min-width:0"') + '>' +
          '<div class="d">' + esc(x.desc) + (who ? ' <span class="chip s-grace">' + esc(who) + '</span>' : '') + '</div><div class="meta">' + esc(meta) + '</div></div>' +
          '<div class="r"><span class="amt">−' + money(x.amount) + '</span>' +
          (admin ? '<span class="acts"><button type="button" class="ibtn" data-act="expedit" data-id="' + esc(x.id) + '">수정</button>' +
            '<button type="button" class="ibtn" data-act="expdel" data-id="' + esc(x.id) + '">삭제</button></span>' : '') +
          '</div></div>';
      }).join('');
    }

    var pre = v.preStartExp;
    $('expNote').hidden = !(pre && pre.count);
    if (pre && pre.count) {
      $('expNote').textContent = v.startMonth + '월 이전 지출 ' + pre.count + '건(' + money(pre.sum) +
        '원)은 집계에서 빠집니다. 집계 시작 월이 ' + v.startMonth + '월이라 잔액에 들어가지 않아요.';
    }
  }

  function renderSettings(v) {
    /* 기본 설정 · 명단은 보는 연도와 상관없이 장부 전체 시작 기준(S.year)을 보여 준다 */
    $('inTitle').value = S.title || '';
    $('inTitle').placeholder = TITLE_DEFAULT;
    $('inYear').value = S.year;
    $('inStart').value = S.startMonth;
    $('inCarry').value = C.fmt(S.carry);
    $('inFee').value = C.fmt(S.fee);
    $('inUnit').value = C.fmt(S.unit);
    $('inRef').value = S.refAuto ? '' : refIso();
    $('inDue').value = S.dueDay;
    $('inGrace').value = S.graceDay;
    renderTiers();
  }

  /* ---------- 벌금 규칙 (기한 · 유예 · 구간) ---------- */

  function renderTiers() {
    var box = $('tierRows');
    if (!box) return;
    var admin = isAdmin();
    if (!S.tiers.length) {
      box.innerHTML = '<div class="tnone">연체 구간이 없어요 — 기한이 지나도 벌금이 붙지 않습니다.</div>';
    } else {
      box.innerHTML = S.tiers.map(function (t, i) {
        return '<div class="tier-row">' +
          '<span class="tier-k">' + (i + 1) + '</span>' +
          '<input type="number" min="1" max="31" inputmode="numeric" id="tierFrom' + i + '" data-tier-from="' + i + '"' +
          ' value="' + t.fromDay + '" aria-label="연체 구간 ' + (i + 1) + ' 시작일"' + (admin ? '' : ' disabled') + '>' +
          '<span class="tier-u">일부터</span>' +
          '<input type="number" min="0" max="99" inputmode="numeric" id="tierUnits' + i + '" data-tier-units="' + i + '"' +
          ' value="' + t.units + '" aria-label="연체 구간 ' + (i + 1) + ' 벌금 단위"' + (admin ? '' : ' disabled') + '>' +
          '<span class="tier-u">단위</span>' +
          '<button type="button" class="ibtn tier-del" data-act="tierdel" data-i="' + i + '" aria-label="연체 구간 ' + (i + 1) + ' 삭제"' +
          (admin ? '' : ' disabled') + '>×</button>' +
          '</div>';
      }).join('');
    }

    var r = ruleNow();
    var rt = C.ruleText(r);
    if ($('ruleHint')) {
      var bits = ['기한 ' + r.dueDay + '일까지'];
      if (r.graceDay > r.dueDay) bits.push('유예 ' + (r.dueDay + 1) + '~' + r.graceDay + '일');
      else bits.push('유예 없음 (' + (r.dueDay + 1) + '일부터 연체)');
      if (r.tiers.length) bits.push('연체 ' + rt.tierDays + '부터 ' + C.fmt(S.unit) + '원 단위로');
      else bits.push('연체 벌금 없음');
      $('ruleHint').textContent = bits.join(' · ');
    }
    var early = 0;
    r.tiers.forEach(function (t) { if (t.fromDay <= r.graceDay) early++; });
    if ($('tierNote')) {
      $('tierNote').textContent = early
        ? '⚠ 유예 마감(' + r.graceDay + '일)보다 앞에서 시작하는 구간 ' + early + '개는 적용되지 않아요'
        : (r.tiers.length ? r.tiers.length + '개 구간 · 1단위 = ' + C.fmt(S.unit) + '원' : '');
    }
    if ($('btnTierAdd')) $('btnTierAdd').disabled = !admin || S.tiers.length >= 12;
  }

  function saveRule(msg) {
    clearTimeout(tierTimer);
    tierTimer = null;
    if (!S.cols.rule) {
      toast('벌금 규칙 저장은 v5 설정 후에 쓸 수 있어요');
      render({ settings: true });
      return;
    }
    S.tiers = ruleNow().tiers;
    V = null;
    render({ settings: true });
    persist(DB.saveSettings({ dueDay: S.dueDay, graceDay: S.graceDay, tiers: S.tiers }), msg);
  }

  function tierAdd() {
    if (!isAdmin()) { toast('관리자만 벌금 규칙을 바꿀 수 있어요'); return; }
    if (!S.cols.rule) { toast('벌금 규칙 저장은 v5 설정 후에 쓸 수 있어요'); return; }
    if (S.tiers.length >= 12) { toast('구간은 12개까지예요'); return; }
    var last = S.tiers.length ? S.tiers[S.tiers.length - 1] : null;
    var from = last ? Math.min(31, last.fromDay + 7) : Math.min(31, Math.max(S.graceDay + 1, 6));
    var units = last ? Math.min(99, last.units + 1) : 1;
    S.tiers = C.normRule({ dueDay: S.dueDay, graceDay: S.graceDay, tiers: S.tiers.concat([{ fromDay: from, units: units }]) }).tiers;
    saveRule('구간을 추가했어요');
  }

  function tierDel(i) {
    if (!isAdmin()) { toast('관리자만 벌금 규칙을 바꿀 수 있어요'); return; }
    if (!S.cols.rule) { toast('벌금 규칙 저장은 v5 설정 후에 쓸 수 있어요'); return; }
    if (!(i >= 0 && i < S.tiers.length)) return;
    S.tiers = C.normRule({ dueDay: S.dueDay, graceDay: S.graceDay, tiers: S.tiers.filter(function (t, n) { return n !== i; }) }).tiers;
    saveRule('구간을 지웠어요');
  }

  /* 구간 값은 입력하는 동안(input) 바꾼다 — 포커스가 빠지는 순간 목록이 재정렬되면
     그 아래 버튼(×)이 다른 구간을 지울 수 있어서, 입력 중에는 순서를 건드리지 않고
     잠시 뒤(0.6초) 한 번만 정리해 저장한다. */
  var tierTimer = null;

  function tierInput(i, field, el) {
    if (!isAdmin() || !S.cols.rule) return;
    var t = S.tiers[i];
    if (!t) return;
    var n = parseInt(el.value, 10);
    if (!isFinite(n)) return;                       /* 지우는 중 */
    if (field === 'from') {
      if (n < 1 || n > 31) return;
      t.fromDay = n;
    } else {
      if (n < 0 || n > 99) return;
      t.units = n;
    }
    clearTimeout(tierTimer);
    tierTimer = setTimeout(commitRule, 600);
  }

  function commitRule() {
    clearTimeout(tierTimer);
    tierTimer = null;
    if (!isAdmin() || !S.cols.rule) return;
    S.tiers = ruleNow().tiers;
    V = null;
    render({ settings: true });
    persist(DB.saveSettings({ dueDay: S.dueDay, graceDay: S.graceDay, tiers: S.tiers }), '벌금 규칙을 고쳤어요');
  }

  /* ---------------- 명단 (추가 · 삭제) ---------------- */

  /* 그 회원에게 남아 있는 기록 수 (납부 · 입출금 · 지출) */
  function memberRecords(idx) {
    var pay = 0, txn = 0, exp = 0;
    Object.keys(S.payments || {}).forEach(function (k) {
      var parts = String(k).split('_');
      if (parts.length === 3 && Math.round(C.num(parts[2], -1)) === idx) pay++;
    });
    (S.txns || []).forEach(function (t) {
      if (t && Math.round(C.num(t.memberIdx, -1)) === idx) txn++;
    });
    (S.expenses || []).forEach(function (x) {
      if (x && Math.round(C.num(x.memberIdx, -1)) === idx) exp++;
    });
    return { pay: pay, txn: txn, exp: exp, total: pay + txn + exp,
      label: [pay ? '납부 ' + pay + '건' : '', txn ? '입출금 ' + txn + '건' : '',
        exp ? '지출 ' + exp + '건' : ''].filter(Boolean).join(' · ') };
  }

  function renderNames(force) {
    var box = $('memberNames');
    if (!box) return;
    var n = memCount();
    var admin = isAdmin();
    var showPhone = admin && S.contactsOk;
    var showFee = admin && S.feeOk;
    var sig = n + '|' + (admin ? 'a' : 'r') + '|' + (showPhone ? 'p' : '') + '|' +
      (showFee ? 'f' + (S.memberFees || []).join(',') : '') + '|' +
      (S.nameDel === null ? '' : S.nameDel) + '|' +
      (showPhone ? Object.keys(S.contacts).sort().map(function (k) { return k + ':' + S.contacts[k]; }).join(',') : '');
    if (!force && box.getAttribute('data-sig') === sig) {
      /* 입력 중인 칸은 건드리지 않고 나머지 이름·번호만 최신으로 */
      for (var u = 0; u < n; u++) {
        var el0 = $('mName' + u);
        if (el0 && el0 !== document.activeElement) el0.value = S.members[u] || '';
        var el1 = $('mPhone' + u);
        if (el1 && el1 !== document.activeElement) el1.value = S.contacts[u] || '';
        var el2 = $('mFee' + u);
        if (el2 && el2 !== document.activeElement) {
          var fv = (S.memberFees || [])[u];
          el2.value = (fv === null || fv === undefined) ? '' : C.fmt(fv);
        }
      }
      renderPhoneNote();
      return;
    }
    box.setAttribute('data-sig', sig);

    var html = '';
    for (var i = 0; i < n; i++) {
      var nm = S.members[i] || ('회원 ' + (i + 1));
      html += '<div class="f nrow">' +
        '<span>' + (i + 1) + '번</span>' +
        '<div class="dwrap">' +
        '<input type="text" id="mName' + i + '" data-idx="' + i + '" maxlength="12" autocomplete="off" value="' + esc(nm) + '"' +
        (admin ? '' : ' disabled') + '>' +
        '<button type="button" class="ibtn ndel" data-act="memdel" data-i="' + i + '"' +
        ((!admin || n <= MIN_MEMBERS) ? ' disabled' : '') +
        ' title="' + esc(nm) + ' 삭제" aria-label="' + esc(nm) + ' 삭제">×</button>' +
        '</div>' +
        (showPhone
          ? '<input type="tel" class="mphone" id="mPhone' + i + '" data-phone="' + i + '" inputmode="tel"' +
            ' maxlength="18" autocomplete="off" placeholder="010-0000-0000"' +
            ' aria-label="' + esc(nm) + ' 문자 받을 번호" value="' + esc(S.contacts[i] || '') + '">'
          : '') +
        (showFee
          ? '<input type="text" class="mfee" id="mFee' + i + '" data-fee="' + i + '" inputmode="numeric"' +
            ' autocomplete="off" placeholder="기본 ' + money(S.fee) + '"' +
            ' aria-label="' + esc(nm) + ' 개별 회비 (비우면 공통 회비)" value="' +
            (((S.memberFees || [])[i] === null || (S.memberFees || [])[i] === undefined) ? '' : C.fmt(S.memberFees[i])) + '">'
          : '') +
        '</div>';
    }
    box.innerHTML = html;
    renderPhoneNote();

    /* 개별 회비 안내문은 실제 칸(admin && feeOk)이 보일 때만 */
    if ($('feeNote')) $('feeNote').hidden = !(admin && S.feeOk);

    var add = $('memAddRow');
    if (add) {
      add.hidden = !admin;
      var btn = $('btnMemAdd');
      if (btn) btn.disabled = n >= MAX_MEMBERS;
    }

    var cf = $('memDelConfirm');
    if (cf) {
      if (S.nameDel === null || !(S.nameDel >= 0 && S.nameDel < n)) {
        cf.hidden = true;
        cf.innerHTML = '';
      } else {
        var who = S.members[S.nameDel] || ('회원 ' + (S.nameDel + 1));
        var rec = memberRecords(S.nameDel);
        cf.hidden = false;
        cf.innerHTML = '<p style="margin:0 0 8px"><b>' + esc(who) + '</b> 님을 명단에서 지울까요?' +
          (rec.total ? '<br>이 회원의 기록(' + esc(rec.label) + ')도 함께 지워지고, 뒤 번호 회원이 한 칸씩 앞으로 당겨집니다.'
            : ' 남은 기록은 없어요. 뒤 번호 회원이 한 칸씩 앞으로 당겨집니다.') + '</p>' +
          '<div class="row">' +
          '<button type="button" class="btn sm danger" data-act="memdelok" data-i="' + S.nameDel + '">삭제</button>' +
          '<button type="button" class="btn sm" data-act="memdelcancel">취소</button></div>';
      }
    }
  }

  /* ---------- 전화번호 (관리자만 · 공개 화면에는 없음) ---------- */

  function renderPhoneNote() {
    var el = $('phoneNote');
    if (!el) return;
    if (!isAdmin()) { el.hidden = true; return; }
    el.hidden = false;
    if (!S.contactsOk) {
      el.textContent = '📱 전화번호 저장은 Supabase에 v5 설정(supabase-migrate-v5-settings-sms.sql)을 한 번 실행하면 켜져요.';
      return;
    }
    var withPhone = 0;
    for (var i = 0; i < memCount(); i++) if (S.contacts[i]) withPhone++;
    el.textContent = '📱 문자를 받을 번호를 적어 두면 [📱 문자 발송]에서 미납자에게 바로 보낼 수 있어요. ' +
      '번호는 관리자에게만 보이고 공개 화면·엑셀에는 나오지 않아요. (' + withPhone + '/' + memCount() + '명 입력됨)';
  }

  function savePhone(i, raw) {
    if (!isAdmin()) { toast('관리자만 전화번호를 바꿀 수 있어요'); renderNames(true); return; }
    if (!S.contactsOk) { toast('전화번호 저장은 v5 설정 후에 쓸 수 있어요'); renderNames(true); return; }
    var digits = String(raw === null || raw === undefined ? '' : raw).replace(/[^0-9]/g, '');
    if (digits && (digits.length < 9 || digits.length > 15)) {
      toast('전화번호를 확인해 주세요 (숫자 9~15자리)');
      renderNames(true);
      return;
    }
    if (digits) S.contacts[i] = digits; else delete S.contacts[i];
    quietUntil = Date.now() + 1500;
    render();
    persist(DB.setMemberPhone(i, digits).then(function (r) {
      if (r && r.phone) S.contacts[i] = r.phone; else delete S.contacts[i];
      S.contactsOk = true;
      render();
    }), digits ? '전화번호를 저장했어요' : '전화번호를 지웠어요');
  }

  function askRemoveMember(idx) {
    if (!isAdmin()) { toast('관리자만 인원을 바꿀 수 있어요'); return; }
    if (memCount() <= MIN_MEMBERS) { toast('인원은 최소 1명은 남겨야 해요'); return; }
    if (!(idx >= 0 && idx < memCount())) return;
    var rec = memberRecords(idx);
    if (!rec.total) { removeMember(idx); return; }
    S.nameDel = idx;
    renderNames(true);
    if ($('memDelConfirm')) $('memDelConfirm').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function removeMember(idx) {
    if (!isAdmin()) return;
    if (memCount() <= MIN_MEMBERS) { toast('인원은 최소 1명은 남겨야 해요'); return; }
    var who = S.members[idx] || ('회원 ' + (idx + 1));
    S.nameDel = null;
    S.openIdx = null;
    quietUntil = Date.now() + 2500;   /* 내가 바꾼 것이 '다른 사람 수정' 알림으로 뜨지 않게 */

    /* 화면 먼저 (그다음 서버) */
    S.members.splice(idx, 1);
    if (S.memberFees.length > idx) S.memberFees.splice(idx, 1);
    var nextPay = {};
    Object.keys(S.payments || {}).forEach(function (k) {
      var p = String(k).split('_');
      if (p.length !== 3) return;
      var mi = Math.round(C.num(p[2], -1));
      if (mi === idx) return;
      nextPay[p[0] + '_' + p[1] + '_' + (mi > idx ? mi - 1 : mi)] = S.payments[k];
    });
    S.payments = nextPay;
    S.txns = (S.txns || []).filter(function (t) {
      return Math.round(C.num(t.memberIdx, -1)) !== idx;
    }).map(function (t) {
      var mi = Math.round(C.num(t.memberIdx, -1));
      if (mi > idx) t.memberIdx = mi - 1;
      return t;
    });
    S.expenses = (S.expenses || []).filter(function (x) {
      return Math.round(C.num(x.memberIdx, -1)) !== idx;
    }).map(function (x) {
      var mi = Math.round(C.num(x.memberIdx, -1));
      if (mi > idx) x.memberIdx = mi - 1;
      return x;
    });
    if (S.memIdx >= S.members.length) S.memIdx = S.members.length - 1;
    if (S.memIdx < 0) S.memIdx = 0;

    if (!DB || !DB.removeMember) { render({ names: true }); return; }
    S.nameBusy = true;
    DB.removeMember(idx).then(function () {
      S.nameBusy = false;
      return refreshAll(true);
    }).then(function () {
      toast(who + ' 님을 명단에서 지웠어요');
    }).catch(function (err) {
      S.nameBusy = false;
      toast('지우지 못했어요 — ' + window.MoimBackend.errText(err));
      refreshAll(true).catch(function () {});
    });
  }

  function addMember() {
    if (!isAdmin()) { toast('관리자만 인원을 바꿀 수 있어요'); return; }
    if (memCount() >= MAX_MEMBERS) { toast('인원은 ' + MAX_MEMBERS + '명까지예요'); return; }
    var idx = S.members.length;
    var nm = '회원 ' + (idx + 1);
    quietUntil = Date.now() + 2500;
    S.members.push(nm);
    S.memberFees.push(null);
    render({ names: true });
    if (!DB || !DB.addMember) return;
    S.nameBusy = true;
    DB.addMember(nm, idx).then(function () {
      S.nameBusy = false;
      return refreshAll(true);
    }).then(function () {
      if ($('mName' + idx)) $('mName' + idx).focus();
      toast('인원을 추가했어요 — 이름을 바꾸고 회비를 기록하세요');
    }).catch(function (err) {
      S.nameBusy = false;
      S.members.splice(idx, 1);
      if (S.memberFees.length > idx) S.memberFees.splice(idx, 1);
      render({ names: true });
      toast('추가하지 못했어요 — ' + window.MoimBackend.errText(err));
    });
  }

  /* ---------------- 개인별 내역 ---------------- */

  function fillMemberSelects() {
    var opts = '';
    for (var i = 0; i < memCount(); i++) opts += '<option value="' + i + '">' + esc(S.members[i] || ('회원 ' + (i + 1))) + '</option>';
    var tEl = $('txnMember');
    if (tEl) {
      var tv = tEl.value;
      tEl.innerHTML = opts;
      if (tv !== '') tEl.value = tv;
    }
    var eEl = $('expMember');
    if (eEl) {
      var ev = eEl.value;
      eEl.innerHTML = '<option value="">모임 공통</option>' + opts;
      eEl.value = ev || '';
    }
  }

  function txnRowHtml(x, admin) {
    var p = C.parseISO(x.date) || { m: 0, d: 0 };
    var out = x.kind === 'out';
    if (admin && S.memDelTxn && S.memDelTxn === x.id && !x.synthetic) {
      return '<div class="trow confirm">' + esc(x.description || x.category) + ' ' + money(x.amount) + '원을 지울까요? ' +
        '<button type="button" class="ibtn danger" data-act="memtxndelok" data-id="' + esc(x.id) + '">삭제</button>' +
        '<button type="button" class="ibtn" data-act="memtxndelcancel">취소</button></div>';
    }
    if (admin && S.memDelId && S.memDelId === x.id && x.source === 'expense') {
      return '<div class="trow confirm">' + esc(x.description || x.category) + ' ' + money(x.amount) + '원을 지출에서 지울까요? ' +
        '<button type="button" class="ibtn danger" data-act="memexpdelok" data-id="' + esc(x.id) + '">삭제</button>' +
        '<button type="button" class="ibtn" data-act="memexpdelcancel">취소</button></div>';
    }
    var acts = '';
    if (admin) {
      if (x.synthetic) {
        acts = '<button type="button" class="ibtn" data-act="memmonthpick" data-m="' + x.month + '" data-i="' + (x.memberIdx == null ? 0 : x.memberIdx) + '">월별 회비</button>';
      } else if (x.source === 'expense') {
        acts = '<button type="button" class="ibtn" data-act="memexpedit" data-id="' + esc(x.id) + '">수정</button>' +
          '<button type="button" class="ibtn" data-act="memexpdel" data-id="' + esc(x.id) + '">삭제</button>';
      } else {
        acts = '<button type="button" class="ibtn" data-act="memtxnedit" data-id="' + esc(x.id) + '">수정</button>' +
          '<button type="button" class="ibtn" data-act="memtxndel" data-id="' + esc(x.id) + '">삭제</button>';
      }
    }
    var note = x.memo ? ' · ' + esc(x.memo) : '';
    var cat = x.category || (out ? '출금' : '회비');
    return '<div class="trow ' + (out ? 'out' : 'in') + '">' +
      '<span class="td">' + (p.m ? p.m + '/' + p.d : '—') + '</span>' +
      '<span class="tk">' + esc(cat) + '</span>' +
      '<span class="tn">' + esc(x.description || (out ? '출금' : '입금')) + note + '</span>' +
      '<span class="amt ' + (out ? 'out' : 'in') + '">' + (out ? '−' : '+') + money(x.amount) + '</span>' +
      (acts ? '<span class="tacts">' + acts + '</span>' : '') + '</div>';
  }

  function renderMember(v) {
    var admin = isAdmin();
    var book = memberBook(v);
    if (!(S.memIdx >= 0 && S.memIdx < memCount())) S.memIdx = 0;
    var mem = book.members[S.memIdx];
    var t = mem.totals;

    $('memChips').innerHTML = S.members.map(function (nm, i) {
      return '<button type="button"' + (i === S.memIdx ? ' class="on"' : '') + ' data-act="mem" data-i="' + i + '">' +
        esc(nm) + '</button>';
    }).join('');

    var mchips = ['<button type="button"' + (S.memMonth === 0 ? ' class="on"' : '') + ' data-act="memmonth" data-m="0">전체 월</button>'];
    for (var m = 1; m <= 12; m++) {
      var dim = m < v.startMonth ? ' dim' : '';
      mchips.push('<button type="button" class="' + (S.memMonth === m ? 'on' : '') + dim + '" data-act="memmonth" data-m="' + m + '">' + m + '월</button>');
    }
    $('memMonthChips').innerHTML = mchips.join('');

    var kinds = [['all', '전체'], ['in', '입금'], ['due', '미납·부족'], ['out', '지출·출금']];
    $('memKindChips').innerHTML = kinds.map(function (k) {
      return '<button type="button"' + (S.memKind === k[0] ? ' class="on"' : '') + ' data-act="memkind" data-k="' + k[0] + '">' + k[1] + '</button>';
    }).join('');

    var sp = [];
    sp.push(cardStat('총 입금액', money(t.inSum), '원', t.inCount + '건 · 기준 ' + money(t.billed) + '원'));
    sp.push(cardStat('미납', String(t.unpaidCount) + (t.unpaidCount ? '회차' : ''), t.unpaidCount ? money(t.unpaidSum) + '원' : '', t.unpaidCount ? '' : '미납 없음'));
    sp.push(cardStat('관련 출금·지출', money(t.outSum + t.expSum), '원', (t.outCount + t.expCount) + '건'));
    sp.push(cardStat('완납/지연/미납', t.paidMonths + '/' + t.lateMonths + '/' + t.unpaidMonths, '회',
      '일부 ' + t.partialMonths + ' · 벌금 ' + money(t.penalty) + '원' +
      (t.expSum + t.outSum ? ' · 출금 ' + money(t.expSum + t.outSum) + '원' : '')));
    $('memStats').innerHTML = sp.join('');

    var box = [], shownIn = 0, shownOut = 0;
    mem.months.forEach(function (mo) {
      if (mo.excluded) return;
      if (S.memMonth && mo.month !== S.memMonth) return;

      var inRows = mo.inList;
      var outRows = mo.outList.concat(mo.expList.map(function (x) {
        return {
          id: x.id, date: x.date, kind: 'out', category: '지출', description: x.description,
          amount: x.amount, memberIdx: x.memberIdx, source: 'expense', memo: x.memo
        };
      }));
      if (S.memKind === 'in' && !inRows.length) return;
      if (S.memKind === 'out' && !outRows.length) return;
      if (S.memKind === 'due' && !(mo.unpaid > 0)) return;

      shownIn += inRows.length;
      shownOut += outRows.length;

      var badge = '<span class="chip s-' + mo.status + '">' + esc(mo.statusLabel) + '</span>';
      var spend = mo.outSum + mo.expSum;
      var line = '회비 ' + money(mo.fee) + '원 · 벌금 ' + money(mo.penalty) + '원 · 입금 ' + money(mo.inSum) + '원 · 지출 ' + money(spend) + '원' +
        (mo.unpaid > 0 ? ' · <b class="short">부족 ' + money(mo.unpaid) + '원</b>' : '');

      var rows = [];
      if (S.memKind !== 'out') {
        inRows.forEach(function (x) { rows.push(txnRowHtml(x, admin)); });
      }
      if (S.memKind !== 'in') {
        outRows.forEach(function (x) { rows.push(txnRowHtml(x, admin)); });
      }
      if (!rows.length) rows.push('<div class="tnone">이 달은 기록이 없어요</div>');

      var com = '';
      if (S.memKind !== 'in' && mo.commonExpenses.length) {
        com = '<div class="msec-sub">모임 공통 지출 ' + mo.commonExpenses.length + '건</div>' +
          mo.commonExpenses.map(function (x) {
            var p2 = C.parseISO(x.date);
            return '<div class="trow out"><span class="td">' + (p2 ? p2.m + '/' + p2.d : '') + '</span>' +
              '<span class="tk">공통</span><span class="tn">' + esc(x.description) + '</span>' +
              '<span class="amt out">−' + money(x.amount) + '</span></div>';
          }).join('');
      }

      box.push('<div class="card msec">' +
        '<div class="msec-h"><span class="mm">' + mo.month + '월</span>' + badge +
        (mo.planned && mo.status !== 'planned' ? '<span class="mini">예정</span>' : '') + '</div>' +
        '<div class="msec-line">' + line + '</div>' +
        rows.join('') + com + '</div>');
    });

    $('memMonthsBox').innerHTML = box.join('');
    $('memMonthsTitle').textContent = (S.memMonth ? S.memMonth + '월 ' : '') + mem.name + ' 내역';
    $('memMonthsRight').textContent = box.length ? '입금 ' + shownIn + '건 · 출금 ' + shownOut + '건' : '';

    var emptyMsg = '';
    if (!box.length) {
      if (S.memKind === 'due') emptyMsg = mem.name + ' 님은 ' + (S.memMonth ? S.memMonth + '월에 ' : '') + '미납이 없어요.';
      else if (S.memKind === 'out') emptyMsg = mem.name + ' 님에게 붙은 지출·출금이 없어요.';
      else if (S.memKind === 'in') emptyMsg = mem.name + ' 님의 입금 기록이 없어요.' + (admin ? ' 위에서 직접 추가하거나 카뱅 내역을 불러와 보세요.' : '');
      else emptyMsg = '이 기간에는 기록이 없어요. 집계 시작 월(' + v.startMonth + '월)부터 보여 드려요.';
    }
    $('memEmpty').hidden = !!box.length;
    $('memEmpty').textContent = emptyMsg;

    if (!$('pane-member').hidden) {
      scrollChipTo('memChips');
      scrollChipTo('memMonthChips');
      scrollChipTo('memKindChips');
    }
  }

  function resetTxnForm(keepOpen) {
    S.txnEdit = null;
    $('txnFormTitle').textContent = '입출금 직접 추가';
    $('btnTxnSave').textContent = '저장';
    $('txnDate').value = defaultDateIso();
    $('txnKind').value = 'in';
    $('txnCat').value = '회비';
    $('txnDesc').value = '';
    $('txnAmount').value = '';
    $('txnMemo').value = '';
    $('txnHint').textContent = '입금은 그 달 회비 정산에 바로 반영되고, 출금은 지출로 기록돼요.';
    if (!keepOpen) { $('txnFormCard').hidden = true; S.txnOpen = false; }
  }

  function openTxnForm(t) {
    if (!isAdmin()) { toast('관리자만 입출금을 기록할 수 있어요'); return; }
    fillMemberSelects();
    S.txnEdit = (t && t.id) ? t.id : null;
    $('txnFormTitle').textContent = S.txnEdit ? '입출금 수정' : '입출금 직접 추가';
    $('btnTxnSave').textContent = S.txnEdit ? '수정 저장' : '저장';
    var idx = (t && t.memberIdx !== null && t.memberIdx !== undefined) ? t.memberIdx : S.memIdx;
    $('txnMember').value = String(idx == null ? 0 : idx);
    $('txnDate').value = (t && t.date) ? String(t.date).slice(0, 10) : defaultDateIso();
    $('txnKind').value = (t && t.kind === 'out') ? 'out' : 'in';
    $('txnCat').value = (t && t.category) ? String(t.category) : '회비';
    if (!$('txnCat').value) $('txnCat').value = '회비';
    $('txnDesc').value = t ? String(t.description || '') : '';
    $('txnAmount').value = t ? t.amount : '';
    $('txnMemo').value = t ? String(t.memo || '') : '';
    if (t) $('txnHint').textContent = '이 건만 고칩니다. 저장하면 요약·월별 회비·지출·개인별 내역이 함께 바뀝니다.';
    $('txnFormCard').hidden = false;
    S.txnOpen = true;
    $('txnFormCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function submitTxn(e) {
    if (e) e.preventDefault();
    if (!isAdmin()) { toast('관리자만 입출금을 기록할 수 있어요'); return; }
    var raw = $('txnMember').value;
    var idx = raw === '' ? null : parseInt(raw, 10);
    var date = $('txnDate').value;
    var kind = $('txnKind').value === 'out' ? 'out' : 'in';
    var cat = $('txnCat').value || (kind === 'out' ? '지출' : '회비');
    var desc = $('txnDesc').value.trim();
    var amount = Math.max(0, C.num($('txnAmount').value, 0));
    var memo = $('txnMemo').value.trim();
    var p = C.parseISO(date);

    if (!p) { toast('날짜를 넣어 주세요'); return; }
    if (!(amount > 0)) { toast('금액을 넣어 주세요'); $('txnAmount').focus(); return; }
    if (kind === 'in' && idx === null) { toast('입금은 회원을 골라 주세요'); $('txnMember').focus(); return; }

    /* 수정 */
    if (S.txnEdit) {
      var cur = null;
      S.txns.forEach(function (x) { if (x.id === S.txnEdit) cur = x; });
      if (!cur) { resetTxnForm(); render(); return; }
      var oldY = cur.year, oldM = cur.month, oldI = cur.memberIdx;
      cur.date = date; cur.year = p.y; cur.month = p.m;
      cur.kind = kind; cur.category = cat; cur.description = desc; cur.amount = amount; cur.memo = memo;
      if (idx !== null) cur.memberIdx = idx;
      var newI = cur.memberIdx;
      resetTxnForm();
      render();
      persist(DB.saveTxnPatch({ id: cur.id, date: date, amount: amount, category: cat, description: desc, memo: memo, kind: kind })
        .then(function () { return DB.syncPayment(oldY, oldM, oldI); })
        .then(function () { return DB.syncPayment(p.y, p.m, newI); }), '입출금을 고쳤어요');
      return;
    }

    /* 출금은 지출로 기록한다 (지출 탭·잔액·개인별 내역이 한 기록으로 움직인다) */
    if (kind === 'out') {
      var exp = {
        id: 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        date: date,
        desc: (desc || (cat + ' 출금')).slice(0, 40),
        amount: amount,
        method: '계좌이체',
        memo: (memo || (idx === null ? '모임 공통' : memberName(idx) + ' 관련')).slice(0, 40),
        memberIdx: idx
      };
      S.expenses.push(exp);
      resetTxnForm();
      render();
      persist(DB.saveExpense(exp), money(amount) + '원 출금을 지출에 기록했어요');
      return;
    }

    /* 새 입금 */
    if (!S.txnsOk) {
      resetTxnForm();
      render();
      quietUntil = Date.now() + 1500;
      persist(DB.savePayment(p.y, p.m, idx, { d: p.d, a: amount }),
        '아직 원장 표가 없어 월별 회비에 한 건으로 저장했어요');
      return;
    }
    var txn = {
      id: C.newTxnId(), date: date, kind: 'in', category: cat,
      description: desc || '회비', amount: amount, memo: memo, memberIdx: idx, source: 'manual'
    };
    resetTxnForm();
    var btn = $('btnTxnSave');
    btn.disabled = true;
    migrateLegacyPaid(p.y, p.m, idx).then(function () {
      return DB.saveTxn(txn);
    }).then(function () {
      btn.disabled = false;
      quietUntil = Date.now() + 1200;
      return refreshAll(true);
    }).then(function () {
      toast(money(amount) + '원 입금을 기록했어요');
    }).catch(function (err) {
      btn.disabled = false;
      toast('저장하지 못했어요 — ' + window.MoimBackend.errText(err));
      refreshAll(true).catch(function () {});
    });
  }

  /* 옛 방식(월별 회비 표)에만 있던 입금을 처음 원장으로 옮긴다 */
  function migrateLegacyPaid(y, mo, idx) {
    if (!S.txnsOk || idx === null || idx === undefined) return Promise.resolve(null);
    var has = S.txns.some(function (t) {
      if (t.kind === 'out') return false;
      if (Math.round(C.num(t.memberIdx, -1)) !== idx) return false;
      var q = C.parseISO(t.date);
      return q && q.y === y && q.m === mo;
    });
    if (has) return Promise.resolve(null);
    var pay = S.payments[C.payKey(y, mo, idx)];
    if (!pay) return Promise.resolve(null);
    var day = (pay.d === null || pay.d === undefined) ? null : Math.round(C.num(pay.d, 0));
    if (day === null || !(day >= 1 && day <= 31)) return Promise.resolve(null);
    var amount = (pay.a === null || pay.a === undefined || pay.a === '')
      ? null : Math.max(0, C.num(pay.a, 0));
    if (amount === null) {
      var v = view();
      var row = v.months[mo - 1] && v.months[mo - 1].rows[idx];
      amount = row ? row.total : S.fee;
    }
    var t = {
      id: C.newTxnId(),
      date: y + '-' + C.pad2(mo) + '-' + C.pad2(day),
      kind: 'in', category: '회비', description: '월별 회비에서 옮긴 입금',
      amount: amount, source: 'legacy', memberIdx: idx, memo: ''
    };
    return DB.saveTxn(t).then(function () { S.txns.push(t); });
  }

  function groupDeposits(y, mo, i) {
    return S.txns.filter(function (t) {
      if (t.kind === 'out') return false;
      if (Math.round(C.num(t.memberIdx, -1)) !== i) return false;
      var q = C.parseISO(t.date);
      return q && q.y === y && q.m === mo;
    });
  }

  function findTxn(id) {
    var hit = null;
    (S.txns || []).forEach(function (t) { if (t.id === id) hit = t; });
    return hit;
  }

  function deleteTxnById(id) {
    var t = findTxn(id);
    if (!t) return;
    S.txns = S.txns.filter(function (x) { return x.id !== id; });
    S.memDelTxn = null;
    S.delTxnId = null;
    render();
    persist(DB.deleteTxn(t), '입출금 한 건을 지웠어요');
  }

  function deleteMemberExpense(id) {
    var x = null;
    S.expenses.forEach(function (v) { if (v.id === id) x = v; });
    if (!x) return;
    S.expenses = S.expenses.filter(function (v) { return v.id !== id; });
    S.memDelId = null;
    render();
    persist(DB.deleteExpense(id), '지출을 지웠어요');
  }

  /* ---------- 잠금(읽기 전용) ---------- */

  function applyLock() {
    var admin = isAdmin();
    var demo = !DB || DB.mode !== 'remote';

    document.body.classList.toggle('ro', !admin);

    var cfg = $('cfgBanner');
    if (cfg) {
      cfg.hidden = !demo;
      var body = $('cfgBody');
      if (body && demo) {
        var why = DB && DB.reason;
        body.innerHTML = why === 'vendor'
          ? 'Supabase 라이브러리를 불러오지 못해 샘플 데이터를 보여 주고 있어요. 인터넷에 연결한 뒤 새로고침해 주세요.'
          : why === 'url'
            ? '<code>config.js</code>의 <code>supabaseUrl</code>이 올바른 주소(https://…)가 아니에요. Supabase 프로젝트 URL을 넣어 주세요.'
            : 'Supabase 연결 정보가 아직 없어요. <code>config.js</code>에 <code>supabaseUrl</code>·<code>supabaseAnonKey</code>를 넣으면 여럿이 실시간으로 함께 보는 장부가 됩니다. 지금은 <b>샘플 데이터</b>로 보기만 됩니다.';
      }
    }

    var ro = $('roBanner');
    if (ro) ro.hidden = admin || demo || !S.loaded;

    var btn = $('btnAdmin');
    if (btn) {
      btn.textContent = admin ? '로그아웃' : '관리자 로그인';
      btn.classList.toggle('on', admin);
      btn.title = admin ? (S.email || '관리자') : '관리자만 수정할 수 있어요';
      btn.dataset.act = admin ? 'logout' : 'login';
    }

    $('expFormCard').hidden = !admin;
    $('expLockNote').hidden = admin;

    ['inYear', 'inStart', 'inCarry', 'inFee', 'inUnit', 'inRef', 'inTitle', 'inDue', 'inGrace'].forEach(function (id) {
      var el = $(id);
      if (el) el.disabled = !admin;
    });
    var names = document.querySelectorAll('#memberNames input');
    for (var i = 0; i < names.length; i++) names[i].disabled = !admin;
    var nameBtns = document.querySelectorAll('#memberNames button');
    for (var b2 = 0; b2 < nameBtns.length; b2++) {
      if (!admin) nameBtns[b2].disabled = true;
    }
    if (!admin) renderNames(true);
    else {
      var delBtns = document.querySelectorAll('#memberNames .ndel');
      for (var b3 = 0; b3 < delBtns.length; b3++) delBtns[b3].disabled = memCount() <= MIN_MEMBERS;
    }

    /* 카뱅 내역 불러오기 — 관리자에게만 보이고, 로그아웃하면 닫힌다 */
    if ($('kakaoBar')) $('kakaoBar').hidden = !admin;
    var kpanel = $('kakaoPanel');
    if (kpanel) {
      if (!admin) {
        kpanel.hidden = true;
        if (S.kakao) clearKakao();
      }
      var kin = kpanel.querySelectorAll('input, select, textarea, button');
      for (var q = 0; q < kin.length; q++) kin[q].disabled = !admin;
    }
    if ($('kakaoBarExp')) $('kakaoBarExp').hidden = !admin;
    if ($('memBar')) $('memBar').hidden = !admin;
    if ($('memLockNote')) $('memLockNote').hidden = admin || !S.loaded;
    if (!admin && S.txnOpen) resetTxnForm();
    var tf = $('txnFormCard');
    if (tf) {
      if (!admin) tf.hidden = true;
      var tin = tf.querySelectorAll('input, select, button');
      for (var w = 0; w < tin.length; w++) tin[w].disabled = !admin;
    }

    /* 개인별 입출금 표를 아직 안 만들었을 때는 관리자에게만 안내 */
    var mig = $('migBanner');
    if (mig) mig.hidden = !(admin && DB && DB.mode === 'remote' && !S.txnsOk);

    $('setLockNote').hidden = admin;
    if ($('viewerPassBox')) $('viewerPassBox').hidden = !admin;
    $('refToday').hidden = !admin;
    $('fileImp').disabled = !admin;
    if ($('fileImpLabel')) $('fileImpLabel').hidden = !admin;
    var wipeBtn = document.querySelector('[data-act="wipe"]');
    if (wipeBtn) wipeBtn.hidden = !admin;

    /* 공지·문자 발송은 관리자만 */
    if ($('noticeComposer')) $('noticeComposer').hidden = !(admin && S.noticesOk);
    if ($('smsSendBox')) $('smsSendBox').hidden = !admin;
    renderPhoneNote();
  }

  /* 관리자: 입장 비밀번호 바꾸기 (v8 · 서버 RPC) */
  function saveViewerPass() {
    if (!isAdmin()) { toast('관리자만 입장 비밀번호를 바꿀 수 있어요'); return; }
    if (!DB || !DB.setViewerPasscode) return;
    var inp = $('inViewerPass');
    var p = String(inp ? inp.value : '').trim();
    if (p.length < 6) { toast('입장 비밀번호는 6자 이상으로 정해 주세요'); return; }
    var btn = $('btnPassSave');
    if (btn) { btn.disabled = true; btn.textContent = '바꾸는 중…'; }
    DB.setViewerPasscode(p).then(function (res) {
      if (inp) inp.value = '';
      var on = !(res && res.enabled === false);
      toast(on ? '입장 비밀번호를 바꿨어요 — 예전 비밀번호를 저장한 기기는 다시 묻습니다'
               : '입장 비밀번호를 껐습니다 — 이제 누구나 열람할 수 있어요');
      if ($('viewerPassNote')) {
        $('viewerPassNote').textContent = on
          ? '바뀌었어요. 예전 비밀번호를 저장한 기기는 자동으로 잠기고 새 비밀번호를 묻습니다.'
          : '지금은 입장 비밀번호가 꺼져 있어요. 다시 정하면 그때부터 잠깁니다.';
      }
      if ($('passOffBox')) $('passOffBox').hidden = true;
    }).catch(function (err) {
      toast('바꾸지 못했어요 — ' + window.MoimBackend.errText(err));
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = '입장 비밀번호 바꾸기'; }
    });
  }

  /* 관리자: 입장 비밀번호 없애기 — 한 번 더 묻고 꿴다 */
  function askClearViewerPass() {
    if (!isAdmin()) { toast('관리자만 입장 비밀번호를 바꿀 수 있어요'); return; }
    if ($('passOffBox')) $('passOffBox').hidden = false;
  }

  function clearViewerPass() {
    if (!isAdmin()) return;
    if (!DB || !DB.setViewerPasscode) return;
    var btn = $('btnPassOffOk');
    if (btn) { btn.disabled = true; btn.textContent = '끄는 중…'; }
    DB.setViewerPasscode('').then(function () {
      if ($('inViewerPass')) $('inViewerPass').value = '';
      toast('입장 비밀번호를 껐습니다 — 이제 누구나 열람할 수 있어요');
      if ($('viewerPassNote')) {
        $('viewerPassNote').textContent = '지금은 입장 비밀번호가 꺼져 있어요. 다시 정하면 그때부터 잠깁니다.';
      }
      if ($('passOffBox')) $('passOffBox').hidden = true;
    }).catch(function (err) {
      toast('끄지 못했어요 — ' + window.MoimBackend.errText(err));
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = '비밀번호 없애기'; }
    });
  }

  /* ---------------- 관리자 로그인 ---------------- */

  function openLogin() {
    var demo = !DB || DB.mode !== 'remote';
    $('loginModal').hidden = false;
    document.body.classList.add('modal-open');

    var formReady = !demo;
    $('loginEmail').disabled = !formReady;
    $('loginPass').disabled = !formReady;
    $('loginSubmit').disabled = !formReady;
    $('loginSubmit').textContent = formReady ? '로그인' : '연결 후 사용';
    $('loginErr').hidden = true;

    $('loginNote').textContent = demo
      ? '지금은 Supabase 미연결 미리보기 모드예요. config.js에 Supabase URL과 anon key를 넣으면 이 창에서 관리자로 로그인할 수 있습니다.'
      : '회원가입은 없어요. 계정은 Supabase 대시보드 → Authentication → Users → Add user 에서 만듭니다.';
    if (demo) {
      $('loginEmail').value = '';
      $('loginPass').value = '';
    }
    if (formReady) setTimeout(function () { $('loginEmail').focus(); }, 40);
  }

  function closeLogin() {
    $('loginModal').hidden = true;
    document.body.classList.remove('modal-open');
    $('loginErr').hidden = true;
  }

  function setLoginBusy(busy) {
    $('loginSubmit').disabled = busy;
    $('loginSubmit').textContent = busy ? '로그인하는 중…' : '로그인';
  }

  function doLogin(e) {
    if (e) e.preventDefault();
    if (!DB || DB.mode !== 'remote') { toast('Supabase를 연결하면 관리자 로그인이 켜져요'); return; }
    var email = $('loginEmail').value.trim();
    var pass = $('loginPass').value;
    if (!email || !pass) {
      $('loginErr').textContent = '이메일과 비밀번호를 넣어 주세요';
      $('loginErr').hidden = false;
      return;
    }
    setLoginBusy(true);
    $('loginErr').hidden = true;

    DB.signIn(email, pass).then(function () {
      $('loginPass').value = '';
      closeLogin();
      return refreshAll(true);
    }).then(function () {
      toast('관리자로 로그인했어요 — 이제 수정할 수 있어요');
    }).catch(function (err) {
      $('loginErr').textContent = window.MoimBackend.errText(err);
      $('loginErr').hidden = false;
    }).then(function () {
      setLoginBusy(false);
    });
  }

  function doLogout() {
    if (!DB) return;
    DB.signOut().then(function () {
      S.openIdx = null;
      S.expEdit = null;
      S.delId = null;
      resetExpForm();
      clearPhonesAndSms();   /* 번호·문자 내용을 메모리와 화면에서 바로 비운다 */
      render({ settings: true, names: true });
      toast('로그아웃했어요 — 다시 보기 전용으로 돌아갑니다');
    }).catch(function (err) {
      toast('로그아웃하지 못했어요 — ' + window.MoimBackend.errText(err));
    });
  }

  /* 로그아웃: 전화번호·문자 미리보기를 메모리와 화면에서 함께 지운다.
     (전화번호는 관리자에게만 보여야 하므로 화면에 잠시도 남기지 않는다) */
  function clearPhonesAndSms() {
    S.contacts = {};
    S.smsSel = null;
    S.smsText = '';
    S.smsEdited = false;
    S.smsNoticeId = '';
    var ta = $('smsPreview');
    if (ta) ta.value = '';
    var who = $('smsWhoBox');
    if (who) who.innerHTML = '';
    if ($('smsWhoNote')) $('smsWhoNote').textContent = '';
    if ($('smsOpenNote')) $('smsOpenNote').textContent = '';
    if ($('smsScheduleNote')) $('smsScheduleNote').textContent = '';
  }

  function handleAuth(admin, email) {
    var changed = (S.admin !== admin);
    S.admin = admin;
    S.email = email || '';
    if (changed) {
      if (!admin) {
        S.openIdx = null; S.expEdit = null; S.delId = null;
        clearPhonesAndSms();  /* 전화번호·문자 미리보기를 즉시 지운다 */
        resetSms();           /* 로그아웃하면 토큰을 화면에서 지운다 */
      }
      render({ settings: true, names: true });
      /* 로그아웃했는데 이 기기에 입장 비밀번호가 없으면 다시 잠근다 */
      if (!admin && DB && DB.mode === 'remote' && !(DB.hasPasscode && DB.hasPasscode())) {
        openGate('');
      }
    } else {
      applyLock();
    }
  }

  /* ---------------- 서버 읽기 ---------------- */

  function settingsFocused() {
    var box = $('setBox');
    var a = document.activeElement;
    return !!(box && a && box.contains(a));
  }

  function refreshAll(quiet) {
    if (!DB) return Promise.resolve();
    return DB.load().then(function (data) {
      var keep = settingsFocused();
      S.unlocked = true;
      S.booting = false;
      closeGate();
      applyData(data);
      showBootDone();
      render({ settings: !keep });
      showErr('');
      setStatus('ok', '최신 상태 · ' + clock());
      return true;
    }).catch(function (err) {
      if (isLockError(err)) { lockByPasscode(err); throw err; }
      var msg = window.MoimBackend.errText(err);
      S.booting = false;
      applyScreen();
      setStatus('err', '불러오지 못했어요');
      showErr(msg);
      if (!quiet) toast('불러오지 못했어요 — ' + msg);
      throw err;
    });
  }

  /* 입장 비밀번호가 필요한/바뀜 상태 */
  function isLockError(err) {
    var code = err && err.code;
    return code === 'passcode_required' || code === 'locked';
  }

  function lockByPasscode(err) {
    var changed = !!(err && err.code === 'locked');
    S.openIdx = null;
    S.expEdit = null;
    S.delId = null;
    clearPhonesAndSms();
    openGate(changed ? '입장 비밀번호가 바뀌었어요. 새 비밀번호를 넣어 주세요.' : '');
    setStatus('ok', changed ? '입장 비밀번호가 바뀌었어요' : '입장 비밀번호가 필요해요');
    showErr('');
  }

  function showBootDone() {
    S.booting = false;
    var b = $('bootScreen');
    if (b) b.hidden = true;
    document.body.classList.remove('booting');
  }

  function clock() {
    var d = new Date();
    return C.pad2(d.getHours()) + ':' + C.pad2(d.getMinutes());
  }

  function handleRemoteData() {
    if (!DB || DB.mode !== 'remote') return;
    if (!S.unlocked) return;
    DB.load().then(function (data) {
      var keep = settingsFocused();
      applyData(data);
      render({ settings: !keep });
      showErr('');
      setStatus('live', '실시간 연결됨 · ' + clock());
      if (Date.now() >= quietUntil) toast('다른 사람이 수정했어요 — 최신 상태로 맞췄어요');
    }).catch(function (err) {
      if (isLockError(err)) { lockByPasscode(err); return; }
      setStatus('err', '새로 고치지 못했어요');
      showErr(window.MoimBackend.errText(err));
    });
  }

  function handleStatus(status) {
    if (status === 'SUBSCRIBED') setStatus('live', '실시간 연결됨 · ' + clock());
    else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setStatus('err', '실시간 연결을 다시 붙이는 중…');
    else if (status === 'CLOSED') setStatus('ok', '실시간 연결을 다시 붙이는 중…');
  }

  /* ---------- 뒤로가기(bfcache) · 앱 전환 복귀 · 네트워크 복구 ----------
     실시간 연결이 끊긴 채 남지 않게 채널을 다시 붙이고 최신 장부를 다시 받는다. */
  var reconnectTimer = null;

  function reconnectNow(why) {
    if (!DB || DB.mode !== 'remote') return;
    if (!S.unlocked) return;
    if (reconnectTimer) return;
    S.reconnectAt = Date.now();
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      if (DB.resubscribe) DB.resubscribe();
      setStatus('live', '다시 연결하는 중…');
      refreshAll(true).then(function () {
        setStatus('live', '실시간 연결됨 · ' + clock());
        if (why === 'back') toast('최신 상태로 맞췄어요');
      }).catch(function () {});
    }, 120);
  }

  function bindReconnect() {
    /* 모바일 사파리 뒤로가기 — 페이지가 캐시(bfcache)에서 되살아난 때 */
    window.addEventListener('pageshow', function (e) {
      if (!e || !e.persisted) return;
      if (S.unlocked) reconnectNow('back');
      else if (DB && DB.mode === 'remote' && DB.hasPasscode && !DB.hasPasscode()) openGate('');
    });

    /* 다른 앱/탭을 다녀와 다시 보일 때 */
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      if (!S.unlocked) return;
      if (Date.now() - (S.reconnectAt || 0) < 3000) return;
      reconnectNow('visible');
    });

    /* 인터넷이 끊겼다 돌아왔을 때 */
    window.addEventListener('online', function () {
      reconnectNow('online');
    });

    /* 화면이 다시 보일 때는 visibilitychange 가 이미 처리한다 */
  }

  function persist(promise, okMsg) {
    if (!DB) return;
    promise.then(function () {
      if (okMsg) toast(okMsg);
      setStatus('live', '저장됨 · ' + clock());
    }).catch(function (err) {
      toast('저장하지 못했어요 — ' + window.MoimBackend.errText(err));
      refreshAll(true).catch(function () {});
    });
  }

  /* ---------------- 수정 동작 (관리자만) ---------------- */

  function setTab(tab) {
    S.tab = tab;
    ['summary', 'monthly', 'expenses', 'member'].forEach(function (t) {
      var on = t === tab;
      var b = document.querySelector('[data-tab="' + t + '"]');
      if (b) b.classList.toggle('on', on);
      var p = $('pane-' + t);
      if (p) p.hidden = !on;
    });
    if (tab === 'monthly') scrollChipTo('monthChips');
    if (tab === 'expenses') scrollChipTo('expFilter');
    if (tab === 'member') { scrollChipTo('memChips'); scrollChipTo('memMonthChips'); }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  /* 그 회원·그 달을 '면제(미납 아님)'로 표시하거나 해제한다 */
  function setExempt(i, on) {
    if (!isAdmin()) { toast('관리자만 면제로 바꿀 수 있어요'); return; }
    if (!S.exemptOk) {
      toast('면제는 Supabase에 v7 설정이 필요해요 — supabase-migrate-v7-exempt.sql 을 실행해 주세요');
      return;
    }
    var y = viewYearNow(), mo = S.month, k = C.payKey(y, mo, i);
    var cur = S.payments[k] || { d: null, a: null };
    var next = { d: cur.d === undefined ? null : cur.d, a: cur.a === undefined ? null : cur.a, e: !!on };
    if (!next.e && next.d === null && next.a === null) delete S.payments[k]; else S.payments[k] = next;
    V = null;
    render();
    persist(DB.savePayment(y, mo, i, next), on ? '면제로 표시했어요 (미납 아님)' : '면제를 풀었어요');
  }

  /* 인원별 월 회비 — 비우면 공통 회비를 따른다 */
  function saveFee(i, raw) {
    if (!isAdmin()) { toast('관리자만 개별 회비를 바꿀 수 있어요'); return; }
    if (!S.feeOk) {
      toast('개별 회비는 Supabase에 v7 설정이 필요해요 — supabase-migrate-v7-exempt.sql 을 실행해 주세요');
      return;
    }
    var val = String(raw == null ? '' : raw).trim();
    var v = null;
    if (val !== '') {
      var n = Math.round(C.num(val.replace(/[^0-9]/g, ''), -1));
      if (!(n >= 0)) { toast('회비는 0원 이상 숫자로 넣어 주세요'); render({ names: true }); return; }
      v = n;
    }
    S.memberFees[i] = v;
    V = null;
    render({ names: true });
    persist(DB.saveMemberFee(i, S.members[i], v), v === null ? '공통 회비를 따르게 했어요' : '개별 회비를 저장했어요');
  }

  function setDay(i, raw) {
    if (!isAdmin()) { toast('관리자만 입금일을 바꿀 수 있어요'); return; }
    var y = viewYearNow(), mo = S.month;
    var val = String(raw == null ? '' : raw).trim();
    var d = null;
    if (val !== '') {
      var n = parseInt(val, 10);
      if (!isFinite(n) || n < 1 || n > 31) {
        toast('입금일은 1~31 사이로 넣어 주세요');
        render();
        return;
      }
      d = n;
    }

    /* 원장에 입금 건이 있으면 그 건들의 날짜를 함께 위즌다 */
    var list = groupDeposits(y, mo, i);
    if (list.length && S.txnsOk) {
      if (d === null) { clearPay(i); return; }
      var patches = C.shiftDeposits(list, d, y, mo);
      if (!patches.length) { render(); return; }
      patches.forEach(function (pt) {
        list.forEach(function (t) {
          if (t.id === pt.id) { t.date = pt.date; t.year = y; t.month = mo; }
        });
      });
      render();
      persist(patches.reduce(function (p, pt) {
        return p.then(function () { return DB.saveTxnPatch({ id: pt.id, date: pt.date }); });
      }, Promise.resolve(null)).then(function () { return DB.syncPayment(y, mo, i); }), '입금일을 고쳤어요');
      return;
    }

    var k = C.payKey(y, mo, i);
    var cur = S.payments[k] || { d: null, a: null };
    var next = { d: d, a: cur.a === undefined ? null : cur.a, e: !!cur.e };
    if (!next.e && next.d === null && next.a === null) delete S.payments[k]; else S.payments[k] = next;
    render();
    persist(DB.savePayment(y, mo, i, (next.d === null && next.a === null && !next.e) ? null : next), '저장했어요');
  }

  function setAmt(i, raw) {
    if (!isAdmin()) { toast('관리자만 금액을 바꿀 수 있어요'); return; }
    var y = viewYearNow(), mo = S.month;
    var val = String(raw == null ? '' : raw).trim();

    /* 원장에 입금 건이 있으면 합계를 맞춰 준다 (비우면 기준 금액으로) */
    var list = groupDeposits(y, mo, i);
    if (list.length && S.txnsOk) {
      var row = view().months[mo - 1].rows[i];
      var target = val === '' ? (row ? row.total : 0) : Math.max(0, C.num(val, 0));
      var plan = C.setDepositTotal(list, target);
      if (!plan.updates.length && !plan.deletes.length) { render(); return; }
      var tmap = {};
      list.forEach(function (t) { tmap[t.id] = t; });
      plan.updates.forEach(function (u) { if (tmap[u.id]) tmap[u.id].amount = u.amount; });
      plan.deletes.forEach(function (id) {
        S.txns = S.txns.filter(function (t) { return t.id !== id; });
      });
      render();
      var chain = Promise.resolve(null);
      plan.updates.forEach(function (u) {
        chain = chain.then(function () { return DB.saveTxnPatch({ id: u.id, amount: u.amount }); });
      });
      plan.deletes.forEach(function (id) {
        var t = tmap[id];
        chain = chain.then(function () { return t ? DB.deleteTxn(t) : null; });
      });
      persist(chain.then(function () { return DB.syncPayment(y, mo, i); }), '입금액을 고쳤어요');
      return;
    }

    var k = C.payKey(y, mo, i);
    var cur = S.payments[k] || { d: null, a: null };
    if (val !== '' && cur.d === null) {
      toast('입금일을 먼저 넣어 주세요');
      render();
      return;
    }
    var a = null;
    if (val !== '') a = Math.max(0, C.num(val, 0));
    var next = { d: cur.d, a: a, e: !!cur.e };
    if (!next.e && next.d === null && next.a === null) delete S.payments[k]; else S.payments[k] = next;
    render();
    persist(DB.savePayment(y, mo, i, (next.d === null && next.a === null && !next.e) ? null : next), '저장했어요');
  }

  function clearPay(i) {
    if (!isAdmin()) { toast('관리자만 입력을 지울 수 있어요'); return; }
    var y = viewYearNow(), mo = S.month;
    var list = groupDeposits(y, mo, i);
    if (list.length && S.txnsOk) {
      S.txns = S.txns.filter(function (t) {
        return !list.some(function (x) { return x.id === t.id; });
      });
      delete S.payments[C.payKey(y, mo, i)];
      render();
      persist(list.reduce(function (p, t) {
        return p.then(function () { return DB.deleteTxn(t); });
      }, Promise.resolve(null)).then(function () { return DB.syncPayment(y, mo, i); }),
        '입금 ' + list.length + '건을 지웠어요');
      return;
    }
    delete S.payments[C.payKey(y, mo, i)];
    render();
    persist(DB.savePayment(y, mo, i, null), '입력을 지웠어요');
  }

  function applySetting(field, el) {
    if (!isAdmin()) { toast('관리자만 설정을 바꿀 수 있어요'); render({ settings: true }); return; }
    var val = el.value;
    var patch = {};
    if (field === 'year') {
      var y = parseInt(val, 10);
      if (!isFinite(y) || y < 1900 || y > 2100) { toast('연도를 확인해 주세요'); el.value = S.year; return; }
      S.year = y; patch.year = y;
      S.viewYear = y;          /* 기준 연도를 바꾸면 보는 연도도 그 해로 */
      V = null;
    } else if (field === 'start') {
      var m = parseInt(val, 10);
      if (!isFinite(m) || m < 1 || m > 12) { toast('시작 월은 1~12'); el.value = S.startMonth; return; }
      S.startMonth = m; patch.startMonth = m;
    } else if (field === 'carry') {
      S.carry = C.num(val, 0); patch.baseCarry = S.carry;
    } else if (field === 'fee') {
      S.fee = Math.max(0, C.num(val, 20000)); patch.fee = S.fee;
    } else if (field === 'unit') {
      S.unit = Math.max(0, C.num(val, 10000)); patch.unit = S.unit;
    } else if (field === 'title') {
      if (!S.cols.title) { toast('모임 이름 저장은 v5 설정 후에 쓸 수 있어요'); render({ settings: true }); return; }
      var tt = String(val || '').replace(/\s+/g, ' ').trim().slice(0, 30);
      S.title = tt;
      patch.title = tt || TITLE_DEFAULT;
      applyTitleDom();
      $('inTitle').value = S.title;
      $('inTitle').placeholder = TITLE_DEFAULT;
    } else if (field === 'due') {
      if (!S.cols.rule) { toast('납부 기한 저장은 v5 설정 후에 쓸 수 있어요'); render({ settings: true }); return; }
      var dd = parseInt(val, 10);
      if (!isFinite(dd) || dd < 1 || dd > 31) { toast('납부 기한은 1~31일로 넣어 주세요'); el.value = S.dueDay; return; }
      S.dueDay = dd; patch.dueDay = dd;
      /* 기한만 바꿔도 유예·구간은 지금 값을 그대로 함께 저장한다
         (안 보내면 서버가 기본값으로 되돌린다) */
      patch.graceDay = S.graceDay;
      patch.tiers = S.tiers;
      V = null;
    } else if (field === 'grace') {
      if (!S.cols.rule) { toast('유예 마감 저장은 v5 설정 후에 쓸 수 있어요'); render({ settings: true }); return; }
      var gg = parseInt(val, 10);
      if (!isFinite(gg) || gg < 0 || gg > 31) { toast('유예 마감은 0~31일로 넣어 주세요'); el.value = S.graceDay; return; }
      S.graceDay = gg; patch.graceDay = gg;
      patch.dueDay = S.dueDay;
      patch.tiers = S.tiers;
      V = null;
    } else if (field === 'ref') {
      if (val && !C.parseISO(val)) { toast('날짜를 확인해 주세요'); el.value = S.refDate; return; }
      S.refDate = val || '';
      S.refAuto = !val;
      patch.refDate = S.refDate;
    }
    if (field === 'carry') el.value = C.fmt(S.carry);
    if (field === 'fee') el.value = C.fmt(S.fee);
    if (field === 'unit') el.value = C.fmt(S.unit);
    render({ settings: true });
    persist(DB.saveSettings(patch), field === 'title' ? '모임 이름을 저장했어요' : '설정을 저장했어요');
  }

  /* 문자 대상 체크박스 (문자 발송 패널) */
  function smsToggleTarget(i) {
    if (!isAdmin()) return;
    var st = smsState(view());
    var cur = st.list.map(function (x) { return x.index; });
    var at = cur.indexOf(i);
    if (at >= 0) cur.splice(at, 1); else cur.push(i);
    cur.sort(function (a, b) { return a - b; });
    S.smsSel = cur;
    S.smsEdited = false;
    renderSmsSend(view());
  }

  function refToToday() {
    if (!isAdmin()) return;
    S.refDate = '';
    S.refAuto = true;
    render({ settings: true });
    persist(DB.saveSettings({ refDate: '' }), '기준일을 오늘로 되돌렸어요');
  }

  function resetExpForm() {
    S.expEdit = null;
    $('expFormTitle').textContent = '지출 추가';
    $('btnExpSave').textContent = '추가하기';
    $('btnExpCancel').hidden = true;
    $('expDesc').value = '';
    $('expAmount').value = '';
    $('expMemo').value = '';
    $('expDate').value = defaultDateIso();
    if ($('expMember')) $('expMember').value = '';
  }

  function submitExpense(e) {
    e.preventDefault();
    if (!isAdmin()) { toast('관리자만 지출을 기록할 수 있어요'); return; }
    var date = $('expDate').value;
    var desc = $('expDesc').value.trim();
    var amount = C.num($('expAmount').value, 0);
    var method = $('expMethod').value;
    var memo = $('expMemo').value.trim();
    var mraw = $('expMember') ? $('expMember').value : '';
    var memberIdx = mraw === '' ? null : parseInt(mraw, 10);
    if (memberIdx !== null && !(memberIdx >= 0 && memberIdx < memCount())) memberIdx = null;

    if (!C.parseISO(date)) { toast('날짜를 넣어 주세요'); return; }
    if (!desc) { toast('사용 내용을 넣어 주세요'); $('expDesc').focus(); return; }
    if (!(amount > 0)) { toast('금액을 넣어 주세요'); $('expAmount').focus(); return; }

    var editing = !!S.expEdit;
    var item = {
      id: S.expEdit || (String(Date.now()) + Math.random().toString(36).slice(2, 6)),
      date: date, desc: desc, amount: amount, method: method, memo: memo, memberIdx: memberIdx
    };

    var found = false;
    for (var i = 0; i < S.expenses.length; i++) {
      if (S.expenses[i].id === item.id) { S.expenses[i] = item; found = true; }
    }
    if (!found) S.expenses.push(item);

    resetExpForm();
    render();
    persist(DB.saveExpense(item), editing ? '지출을 고쳤어요' : money(amount) + '원 지출을 추가했어요');
  }

  function startEditExp(id) {
    if (!isAdmin()) { toast('관리자만 지출을 고칠 수 있어요'); return; }
    var x = null;
    for (var i = 0; i < S.expenses.length; i++) if (S.expenses[i].id === id) x = S.expenses[i];
    if (!x) return;
    S.expEdit = id;
    $('expDate').value = x.date;
    $('expDesc').value = x.desc;
    $('expAmount').value = x.amount;
    $('expMethod').value = x.method;
    $('expMemo').value = x.memo;
    if ($('expMember')) $('expMember').value = (x.memberIdx === null || x.memberIdx === undefined) ? '' : String(x.memberIdx);
    $('expFormTitle').textContent = '지출 수정';
    $('btnExpSave').textContent = '수정 저장';
    $('btnExpCancel').hidden = false;
    $('expFormCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function cancelEditExp() { resetExpForm(); }

  /* ---------------- 백업 · 복원 ---------------- */

  function backupJson() {
    var obj = C.backupObject(
      { year: S.year, startMonth: S.startMonth, baseCarry: S.carry, fee: S.fee, unit: S.unit, refDate: S.refDate || C.todayISO() },
      S.members, S.payments, S.expenses, undefined, S.txns
    );
    var d = C.parseISO(S.refDate) ? S.refDate : C.todayISO();
    download('모임회비_백업_' + d + '.json', 'application/json', JSON.stringify(obj, null, 2));
  }

  function csvSummary() {
    var v = view();
    download('모임회비_정산_' + v.year + '년.csv', 'text/csv;charset=utf-8', '\ufeff' + C.summaryCsv(v));
  }
  function csvPayments() {
    var v = view();
    download('모임회비_납부_' + v.year + '년.csv', 'text/csv;charset=utf-8', '\ufeff' + C.paymentCsv(v));
  }
  function csvExpenses() {
    var v = view();
    download('모임회비_지출_' + v.year + '년.csv', 'text/csv;charset=utf-8', '\ufeff' + C.expenseCsv(v, S.expenses));
  }

  function saveBlob(name, blob) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 5000);
  }

  /* ---------------- 엑셀(.xlsx) 내보내기 — 누구나 ---------------- */

  function exportXlsx() {
    if (!window.ExcelJS || !window.MoimExcel) {
      toast('엑셀 도구를 불러오지 못했어요 — 새로고침한 뒤 다시 눌러 주세요');
      return;
    }
    var v = view();
    var book = memberBook(v);
    var name = window.MoimExcel.filename(v.year, new Date(), titleNow());
    var btn = document.querySelector('[data-act="xlsx"]');
    function done() {
      if (!btn) return;
      btn.disabled = false;
      btn.textContent = '📊 엑셀(.xlsx)로 내려받기';
    }
    if (btn) { btn.disabled = true; btn.textContent = '엑셀 만드는 중…'; }
    try {
      var wb = window.MoimExcel.build({
        settings: {
          year: v.year, startMonth: v.startMonth, baseCarry: v.baseCarry,
          fee: S.fee, unit: S.unit, refDate: refIso(),
          title: titleNow(), rule: ruleNow()
        },
        members: S.members, expenses: S.expenses, txns: S.txns, view: v, book: book
      });
      wb.xlsx.writeBuffer().then(function (buf) {
        saveBlob(name, new Blob([buf], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        }));
        done();
        toast('엑셀 파일을 내려받았어요 — ' + name);
      }).catch(function () {
        done();
        toast('엑셀을 만들지 못했어요');
      });
    } catch (e) {
      done();
      toast('엑셀을 만들지 못했어요');
    }
  }

  function handleFile(file) {
    if (!file) return;
    if (!isAdmin()) { toast('백업 복원은 관리자만 할 수 있어요'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var obj = JSON.parse(String(reader.result));
        S.pending = C.readBackup(obj);
        var p = S.pending;
        $('impMsg').textContent = '백업 파일을 찾았어요 · ' + p.settings.year + '년 ' + p.members.length + '명 · 납부 ' +
          Object.keys(p.payments).length + '건 · 지출 ' + p.expenses.length + '건. 지금 기록을 모두 바꿀까요?';
        $('impBox').hidden = false;
      } catch (err) {
        $('impBox').hidden = true;
        toast('불러올 수 없는 파일이에요');
      }
    };
    reader.onerror = function () { toast('파일을 읽지 못했어요'); };
    reader.readAsText(file);
  }

  function applyImport() {
    if (!isAdmin() || !S.pending) return;
    var p = S.pending;
    var btn = $('impBox').querySelector('button');
    if (btn) { btn.disabled = true; btn.textContent = '불러오는 중…'; }
    DB.replaceAll(p).then(function () {
      S.pending = null;
      $('impBox').hidden = true;
      $('fileImp').value = '';
      if (btn) { btn.disabled = false; btn.textContent = '불러오기'; }
      return refreshAll(true);
    }).then(function () {
      toast('백업을 불러왔어요');
    }).catch(function (err) {
      if (btn) { btn.disabled = false; btn.textContent = '불러오기'; }
      toast('복원하지 못했어요 — ' + window.MoimBackend.errText(err));
    });
  }

  /* ---------------- 카뱅 내역 불러오기 (관리자만) ---------------- */

  function kakaoOpts() {
    var v = view();
    return {
      year: v.year, fee: S.fee, unit: S.unit, startMonth: v.startMonth,
      members: S.members, payments: S.payments, expenses: S.expenses, today: refIso(),
      txns: S.txns, txnMode: !!S.txnsOk, txnIndex: C.txnIndex(S.txns)
    };
  }

  function openKakao(from) {
    if (!isAdmin()) { toast('카뱅 내역 불러오기는 관리자만 할 수 있어요'); return; }
    S.kakaoFrom = (from === 'expenses' || from === 'member') ? from : 'monthly';
    $('kakaoPanel').hidden = false;
    $('kakaoPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (S.kakao) renderKakao();
    if (!S.kakao && !S.ocrBusy) setTimeout(function () { $('kakaoText').focus(); }, 120);
    loadSmsInfo(false);
  }

  function closeKakao() {
    $('kakaoPanel').hidden = true;
  }

  /* ---------------- 📱 아이폰 문자 자동 입력 설정 (카뱅 SMS) ----------------
     관리자만 토큰을 본다(get_sms_webhook_info). 토큰은 이 화면 밖으로 나가지 않는다. */

  var SMS = { info: null, err: '', busy: false, rotateArmed: false };

  function smsEndpoint() {
    var url = String((window.MOIM_CONFIG || {}).supabaseUrl || '').replace(/\/+$/, '');
    return url ? url + '/rest/v1/rpc/ingest_kakao_sms' : '';
  }

  function smsKey() { return String((window.MOIM_CONFIG || {}).supabaseAnonKey || ''); }

  function smsBodyText(info) {
    return '{"p_token":"' + (info ? info.token : '') + '","p_message":"<문자 내용>"}';
  }

  function resetSms() {
    SMS.info = null;
    SMS.err = '';
    SMS.busy = false;
    SMS.rotateArmed = false;
    renderSms();
  }

  function loadSmsInfo(force) {
    if (!isAdmin() || !DB || DB.mode !== 'remote') { renderSms(); return Promise.resolve(null); }
    if (SMS.busy) return Promise.resolve(SMS.info);
    if (SMS.info && !force) { renderSms(); return Promise.resolve(SMS.info); }
    SMS.busy = true;
    SMS.err = '';
    renderSms();
    return DB.getSmsWebhookInfo().then(function (info) {
      SMS.info = info;
      SMS.err = '';
      return info;
    }).catch(function (err) {
      SMS.info = null;
      SMS.err = (err && err.code === 'sms_missing')
        ? '문자 자동 입력은 아직 준비되지 않았어요. Supabase → SQL Editor 에서 supabase-migrate-v3-sms.sql 을 한 번 실행하고 새로고침해 주세요.'
        : ('설정을 불러오지 못했어요 — ' + window.MoimBackend.errText(err));
      return null;
    }).then(function (info) {
      SMS.busy = false;
      renderSms();
      renderSmsAuto();
      return info;
    });
  }

  function renderSms() {
    if (!$('smsBox')) return;
    var info = SMS.info;
    if ($('smsRows')) $('smsRows').hidden = !info;
    if ($('smsState')) {
      $('smsState').textContent = SMS.busy ? '설정을 불러오는 중…'
        : SMS.err ? SMS.err
        : info ? '준비됐어요 — 아래 값을 아이폰 단축어에 넣어 주세요.'
        : (isAdmin() ? '설정을 불러오는 중…' : '관리자 로그인 후 볼 수 있어요.');
      $('smsState').classList.toggle('err', !!SMS.err);
    }
    if ($('smsEndpoint')) $('smsEndpoint').textContent = smsEndpoint() || '—';
    if ($('smsKey')) $('smsKey').textContent = smsKey() || '—';
    if ($('smsToken')) $('smsToken').textContent = info ? info.token : '—';
    if ($('smsBody')) $('smsBody').textContent = info ? smsBodyText(info) : '—';
    if ($('smsTails')) {
      $('smsTails').textContent = info ? (info.accountTail + ' · ' + info.cardTail) : '—';
    }
    if ($('smsAcctTail')) {
      $('smsAcctTail').value = info ? info.accountTail : '';
      $('smsAcctTail').disabled = !info || !isAdmin();
    }
    if ($('smsCardTail')) {
      $('smsCardTail').value = info ? info.cardTail : '';
      $('smsCardTail').disabled = !info || !isAdmin();
    }
    if ($('smsRotate')) {
      $('smsRotate').disabled = !info || !isAdmin();
      $('smsRotate').textContent = SMS.rotateArmed ? '정말 새로 발급 (한 번 더)' : '토큰 새로 발급';
    }
    renderSmsAuto();
  }

  function copyValue(text, msg) {
    function done(ok) { toast(ok ? msg : '복사하지 못했어요 — 길게 눌러 직접 복사해 주세요'); }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      done(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, fallback);
    } else fallback();
  }

  function smsCopy(which) {
    var info = SMS.info;
    var text = '', msg = '복사했어요';
    if (which === 'endpoint') { text = smsEndpoint(); msg = 'Endpoint URL을 복사했어요'; }
    else if (which === 'key') { text = smsKey(); msg = 'apikey를 복사했어요'; }
    else if (which === 'token') { text = info ? info.token : ''; msg = 'token을 복사했어요'; }
    else if (which === 'body') { text = info ? smsBodyText(info) : ''; msg = '본문(JSON)을 복사했어요'; }
    else if (which === 'tails') { text = info ? (info.accountTail + ' ' + info.cardTail) : ''; msg = '문자 필터를 복사했어요'; }
    if (!text) { toast('먼저 설정을 불러와 주세요'); return; }
    copyValue(text, msg);
  }

  function smsSaveTails() {
    if (!isAdmin()) { toast('관리자만 바꿀 수 있어요'); return; }
    var a = String($('smsAcctTail').value || '').replace(/[^0-9]/g, '');
    var c = String($('smsCardTail').value || '').replace(/[^0-9]/g, '');
    if (!a || !c) { toast('계좌·카드 뒷자리를 숫자로 넣어 주세요'); return; }
    $('smsAcctTail').value = a;
    $('smsCardTail').value = c;
    DB.updateSmsConfig({ accountTail: a, cardTail: c }).then(function (info) {
      SMS.info = info;
      SMS.err = '';
      renderSms();
      toast('뒷자리를 저장했어요');
    }).catch(function (err) {
      toast(window.MoimBackend.errText(err));
    });
  }

  function smsRotate() {
    if (!isAdmin()) { toast('관리자만 할 수 있어요'); return; }
    if (!SMS.rotateArmed) {
      SMS.rotateArmed = true;
      renderSms();
      toast('한 번 더 누르면 토큰이 바뀝니다 — 단축어의 p_token 도 새 값으로 바꿔야 해요');
      return;
    }
    SMS.rotateArmed = false;
    DB.updateSmsConfig({ rotateToken: true }).then(function (info) {
      SMS.info = info;
      SMS.err = '';
      renderSms();
      toast('새 토큰을 발급했어요 — 단축어에 새 값으로 바꿔 주세요');
    }).catch(function (err) {
      SMS.rotateArmed = false;
      renderSms();
      toast(window.MoimBackend.errText(err));
    });
  }

  function clearKakao() {
    S.kakao = null;
    $('kakaoText').value = '';
    $('kakaoFile').value = '';
    $('kakaoImg').value = '';
    $('kakaoPreview').hidden = true;
    $('kakaoList').innerHTML = '';
    $('kakaoSum').textContent = '';
    $('kakaoHint').textContent = '카카오뱅크 앱 거래내역 화면을 캡처해 사진으로 올리거나, 내역을 복사해 붙여넣거나, 내려받은 CSV·TSV 파일을 열어 주세요. 입금은 회원 회비로, 출금은 지출로 잡아 드려요.';
    $('kakaoState').textContent = '사진 · 붙여넣기 · 파일';
    clearOcrUI();
  }

  /* ---------------- 카뱅 캡처 사진 읽기 (OCR) ---------------- */

  var OCR_LIBS = [
    'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
    'https://unpkg.com/tesseract.js@5.1.1/dist/tesseract.min.js'
  ];
  var OCR_STATUS_KO = {
    'loading tesseract core': '인식 도구 준비 중',
    'initializing tesseract': '인식 도구 준비 중',
    'loading language traineddata': '한국어 글자 읽기 준비 중',
    'initializing api': '인식 준비 중',
    'recognizing text': '글자 읽는 중'
  };

  function ocrLib() {
    if (window.MoimOcr && window.MoimOcr.createWorker) return Promise.resolve(window.MoimOcr);
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (S.ocrLib) return S.ocrLib;
    S.ocrLib = new Promise(function (resolve, reject) {
      var i = 0;
      function next() {
        if (i >= OCR_LIBS.length) { S.ocrLib = null; reject(new Error('ocr-lib')); return; }
        var s = document.createElement('script');
        s.src = OCR_LIBS[i++];
        s.async = true;
        s.onload = function () { if (window.Tesseract) resolve(window.Tesseract); else next(); };
        s.onerror = function () { if (s.parentNode) s.parentNode.removeChild(s); next(); };
        document.head.appendChild(s);
      }
      next();
    });
    return S.ocrLib;
  }

  function setOcrProgress(pct, text) {
    var box = $('ocrProg');
    if (!box) return;
    box.hidden = !(pct > 0 || text);
    if ($('ocrBar')) $('ocrBar').style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
    if ($('ocrProgText')) $('ocrProgText').textContent = text || '';
  }

  function clearOcrUI() {
    (S.ocrUrls || []).forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
    S.ocrUrls = [];
    if ($('ocrThumbs')) { $('ocrThumbs').innerHTML = ''; $('ocrThumbs').hidden = true; }
    setOcrProgress(0, '');
    $('ocrProg').hidden = true;
    if ($('ocrState')) $('ocrState').textContent = '입금·지출 화면을 사진으로 찍어 올리면 글자를 읽어요 (여러 장 가능)';
  }

  function showThumbs(files) {
    clearOcrUI();
    var box = $('ocrThumbs');
    if (!box) return;
    for (var i = 0; i < files.length && i < 8; i++) {
      var url = URL.createObjectURL(files[i]);
      S.ocrUrls.push(url);
      var im = document.createElement('img');
      im.src = url;
      im.alt = '올린 사진 ' + (i + 1);
      box.appendChild(im);
    }
    box.hidden = !files.length;
  }

  /* 폰 사진은 커서, 너무 큰 그림은 긴 변 2000px 로 줄여 읽는다 */
  function shrinkImage(src) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onerror = function () { resolve(src); };
      img.onload = function () {
        var max = 2000;
        var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        if (!w || !h || (w <= max && h <= max)) { resolve(src); return; }
        var k = Math.min(max / w, max / h);
        var cv = document.createElement('canvas');
        cv.width = Math.round(w * k);
        cv.height = Math.round(h * k);
        var g = cv.getContext('2d');
        if (g) {
          g.imageSmoothingEnabled = true;
          if ('imageSmoothingQuality' in g) g.imageSmoothingQuality = 'high';
          g.drawImage(img, 0, 0, cv.width, cv.height);
        }
        try { resolve(cv.toDataURL('image/png')); } catch (e) { resolve(src); }
      };
      img.src = src;
    });
  }

  function readImage(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onerror = function () { reject(new Error('file')); };
      fr.onload = function () { shrinkImage(String(fr.result || '')).then(resolve); };
      fr.readAsDataURL(file);
    });
  }

  function ocrImages(fileList) {
    if (!isAdmin()) { toast('카뱅 내역 불러오기는 관리자만 할 수 있어요'); return; }
    if (S.ocrBusy) { toast('지금 사진을 읽는 중이에요 — 잠시만 기다려 주세요'); return; }
    var files = [];
    for (var i = 0; i < (fileList || []).length; i++) {
      var f = fileList[i];
      if (!f) continue;
      if (f.type && f.type.indexOf('image/') !== 0) continue;
      files.push(f);
    }
    if (!files.length) { toast('캡처 사진(이미지) 파일을 골라 주세요'); return; }

    S.ocrBusy = true;
    var total = files.length, done = 0, pieces = [];
    var worker = null;
    var t0 = Date.now();
    showThumbs(files);
    $('kakaoPanel').hidden = false;
    $('ocrState').textContent = '사진 ' + total + '장을 읽을 준비 중…';
    setOcrProgress(2, '0/' + total + '장');

    ocrLib().then(function (T) {
      return T.createWorker('kor+eng', 1, {
        logger: function (m) {
          if (!m || !m.status) return;
          if (m.status === 'recognizing text') {
            var pct = Math.round(((done + (m.progress || 0)) / total) * 100);
            setOcrProgress(pct, (done + 1) + '/' + total + '장 읽는 중 · ' + pct + '%');
          } else {
            $('ocrState').textContent = (OCR_STATUS_KO[m.status] || m.status) +
              ' (' + Math.min(done + 1, total) + '/' + total + '장)';
          }
        }
      });
    }).then(function (w) {
      worker = w;
      var chain = Promise.resolve();
      files.forEach(function (file) {
        chain = chain.then(function () {
          return readImage(file).then(function (src) {
            return worker.recognize(src).then(function (r) {
              var text = (r && r.data && r.data.text) || '';
              if (text && text.trim()) pieces.push(text.trim());
              done++;
              var pct = Math.round((done / total) * 100);
              setOcrProgress(pct, done + '/' + total + '장 읽음 · ' + pct + '%');
            });
          });
        });
      });
      return chain;
    }).then(function () {
      if (worker && worker.terminate) worker.terminate();
      var ocrText = pieces.join('\n');
      var prev = $('kakaoText').value.trim();
      var merged = prev ? (prev + '\n' + ocrText) : ocrText;
      $('kakaoText').value = merged;
      var secs = Math.round((Date.now() - t0) / 1000);
      setOcrProgress(100, '완료 · ' + (secs >= 1 ? secs + '초' : ''));
      if (ocrText) {
        $('ocrState').textContent = total + '장 읽었어요 · 틀린 글자는 아래에서 고쳐 다시 분석할 수 있어요';
        kakaoAnalyze(merged, 'utf-8');
        toast(total + '장 사진에서 글자를 읽었어요');
      } else {
        $('ocrState').textContent = '사진에서 글자를 찾지 못했어요 — 화면이 잘 보이는 사진으로 다시 올려 주세요';
        toast('사진에서 글자를 찾지 못했어요');
      }
    }).catch(function (err) {
      if (worker && worker.terminate) worker.terminate();
      setOcrProgress(0, '');
      $('ocrProg').hidden = true;
      $('ocrState').textContent = '사진을 읽지 못했어요 — 인터넷을 확인하거나 아래에 내역을 붙여넣어 주세요';
      $('kakaoHint').textContent = (err && err.message === 'ocr-lib')
        ? '사진 인식 도구(OCR)를 불러오지 못했어요. 인터넷에 연결되어 있는지 확인하고 다시 시도하거나, 카뱅 앱에서 내역을 복사해 붙여넣어 주세요. 사진 없이도 붙여넣기·CSV 는 그대로 됩니다.'
        : '사진을 읽는 중 문제가 생겼어요. 다시 시도하거나 내역을 붙여넣어 주세요.';
      toast(err && err.message === 'ocr-lib' ? '사진 인식 도구를 불러오지 못했어요 (인터넷 확인)' : '사진을 읽지 못했어요');
    }).then(function () {
      S.ocrBusy = false;
      $('kakaoImg').value = '';
    });
  }

  function kakaoAnalyze(text, encoding) {
    if (!isAdmin()) { toast('카뱅 내역 불러오기는 관리자만 할 수 있어요'); return; }
    var raw = (text === undefined || text === null) ? $('kakaoText').value : String(text);
    if (!raw.trim()) { toast('거래내역을 붙여넣거나 사진을 올려 주세요'); return; }
    var parsed = C.parseKakaoAuto(raw, { year: viewYearNow(), encoding: encoding || 'utf-8' });
    var plan = C.kakaoPlan(parsed, kakaoOpts());
    S.kakao = { parsed: parsed, items: plan.items, skipped: plan.skipped };
    var sum = C.kakaoSummary(plan.items);
    $('kakaoHint').textContent = C.kakaoRawMessage(parsed, plan) +
      (sum.payCount || sum.expCount ? '' : ' 날짜와 금액이 함께 있는 줄을 붙여넣거나, 거래내역 화면을 캡처해 올려 주세요.');
    $('kakaoState').textContent = (parsed.format === 'line' ? '붙여넣은 글'
      : parsed.format === 'ocr' ? '사진에서 읽은 글'
      : parsed.format.toUpperCase()) +
      ' · ' + (parsed.encoding === 'euc-kr' ? 'EUC-KR' : 'UTF-8');
    $('kakaoPreview').hidden = !(plan.items.length);
    renderKakao();

    /* 지출 탭에서 열었으면 출금 목록으로 안내한다 */
    if (S.kakaoFrom === 'expenses') {
      var target = $('kakaoExpGroup') || $('kakaoPreview');
      if (target && !target.hidden) {
        setTimeout(function () { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
      }
      if (sum.expCount) toast('출금 ' + sum.expCount + '건을 지출로 잡아 뒀어요 — 확인하고 반영해 주세요');
    }
  }

  function kakaoFile(file) {
    if (!file) return;
    if (!isAdmin()) { toast('카뱅 내역 불러오기는 관리자만 할 수 있어요'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var dec = C.decodeKakaoBytes(new Uint8Array(reader.result));
      var text = dec.text.slice(0, 200000);
      $('kakaoText').value = text;
      kakaoAnalyze(text, dec.encoding);
      toast(dec.encoding === 'euc-kr' ? 'EUC-KR 파일을 읽었어요' : '파일을 읽었어요');
    };
    reader.onerror = function () { toast('파일을 읽지 못했어요'); };
    reader.readAsArrayBuffer(file);
  }

  function kakaoMemberOptions(idx) {
    var none = (idx === null || idx === undefined || idx < 0);
    var h = '<option value=""' + (none ? ' selected' : '') + '>회원 선택</option>';
    for (var i = 0; i < memCount(); i++) {
      h += '<option value="' + i + '"' + (i === idx ? ' selected' : '') + '>' + esc(S.members[i] || ('회원 ' + (i + 1))) + '</option>';
    }
    return h;
  }

  function kakaoMonthOptions(it) {
    var h = '';
    for (var m = 1; m <= 12; m++) {
      h += '<option value="' + m + '"' + (m === it.month ? ' selected' : '') + '>' + it.year + '년 ' + m + '월</option>';
    }
    return h;
  }

  function kakaoPayRow(it) {
    var flags = [];
    if (it.memberIdx === null || it.memberIdx === undefined) flags.push('<span class="chip s-unpaid">이름 매칭 안 됨</span>');
    if (it.duplicate) flags.push('<span class="chip s-late">이미 기록 있음</span>');
    if (it.sameMonth) flags.push('<span class="chip s-late">같은 달 중복</span>');
    if (it.beforeStart) flags.push('<span class="chip s-excluded">집계 시작 월 이전</span>');
    if (it.noDate) flags.push('<span class="chip s-unpaidSoon">날짜 없음</span>');
    else if (it.guessed) flags.push('<span class="chip s-unpaidSoon">입금 표시 없음</span>');
    var tag = (it.memberIdx === null || it.memberIdx === undefined)
      ? ''
      : (it.mode === 'exact'
        ? '<span class="chip s-ontime">회비와 일치</span>'
        : '<span class="chip s-partial">차액 ' + signed(it.diff) + '원</span>');
    return '<div class="krow' + (it.checked ? '' : ' off') + '" data-k="' + it.k + '">' +
      '<label class="kc"><input type="checkbox" data-kakao="check" data-k="' + it.k + '" aria-label="반영 선택"' + (it.checked ? ' checked' : '') + '></label>' +
      '<div class="km">' +
        '<div class="k1"><span class="kname">' + esc(it.desc || '내용 없음') + '</span>' +
        '<span class="kamt">+' + money(it.amount) + '</span></div>' +
        '<div class="k2">' + (it.date ? shortDate(it.date) : '날짜 없음') + (it.time ? ' ' + esc(it.time) : '') +
        ' · 회비+벌금 ' + money(it.expected) + '원 ' + tag + '</div>' +
        '<div class="kf">' +
          '<select data-kakao="member" data-k="' + it.k + '" aria-label="회원">' + kakaoMemberOptions(it.memberIdx) + '</select>' +
          '<select data-kakao="month" data-k="' + it.k + '" aria-label="적용 월">' + kakaoMonthOptions(it) + '</select>' +
          '<input type="number" min="1" max="31" inputmode="numeric" data-kakao="day" data-k="' + it.k + '" value="' + it.day + '" aria-label="입금일">' +
        '</div>' +
        (flags.length ? '<div class="kf2">' + flags.join(' ') + '</div>' : '') +
      '</div></div>';
  }

  function kakaoExpRow(it) {
    var flags = [];
    if (it.duplicate) flags.push('<span class="chip s-late">이미 기록 있음</span>');
    else if (it.sameBatch) flags.push('<span class="chip s-late">같은 내역 두 번</span>');
    var who = (it.memberIdx === null || it.memberIdx === undefined) ? '' :
      '<span class="chip s-grace">' + esc(S.members[it.memberIdx] || ('회원 ' + (it.memberIdx + 1))) + '</span>';
    return '<div class="krow' + (it.checked ? '' : ' off') + '" data-k="' + it.k + '">' +
      '<label class="kc"><input type="checkbox" data-kakao="check" data-k="' + it.k + '" aria-label="반영 선택"' + (it.checked ? ' checked' : '') + '></label>' +
      '<div class="km">' +
        '<div class="k1"><span class="kname">' + esc(it.desc || '카뱅 출금') + '</span>' +
        '<span class="kamt out">−' + money(it.amount) + '</span></div>' +
        '<div class="k2">' + shortDate(it.date) + ' · 지출로 등록 · ' + esc(it.method || '계좌이체') + ' ' + who + '</div>' +
        '<div class="kf kf2col">' +
          '<select data-kakao="emember" data-k="' + it.k + '" aria-label="관련 회원">' + kakaoExpMemberOptions(it.memberIdx) + '</select>' +
        '</div>' +
        (flags.length ? '<div class="kf2">' + flags.join(' ') + '</div>' : '') +
      '</div></div>';
  }

  function kakaoExpMemberOptions(idx) {
    var none = (idx === null || idx === undefined || idx < 0);
    var h = '<option value=""' + (none ? ' selected' : '') + '>모임 공통</option>';
    for (var i = 0; i < memCount(); i++) {
      h += '<option value="' + i + '"' + (i === idx ? ' selected' : '') + '>' + esc(S.members[i] || ('회원 ' + (i + 1))) + '</option>';
    }
    return h;
  }

  function renderKakaoSum() {
    if (!S.kakao) return;
    var sum = C.kakaoSummary(S.kakao.items);
    var parts = ['<b>' + sum.selected + '</b>건 선택'];
    if (sum.payCount) parts.push('입금 ' + sum.payCount + '건 ' + money(sum.paySum) + '원');
    if (sum.expCount) parts.push('출금 ' + sum.expCount + '건 ' + money(sum.expSum) + '원');
    if (sum.duplicates) parts.push('이미 기록 있음 ' + sum.duplicates + '건');
    if (sum.expDuplicates) parts.push('지출 중복 ' + sum.expDuplicates + '건');
    if (sum.unmatched) parts.push('이름 미매칭 ' + sum.unmatched + '건');
    $('kakaoSum').innerHTML = parts.join(' · ');
  }

  function renderKakao() {
    if (!S.kakao) {
      $('kakaoPreview').hidden = true;
      $('kakaoSum').textContent = '';
      $('kakaoList').innerHTML = '';
      return;
    }
    var pay = [], exp = [];
    S.kakao.items.forEach(function (it) {
      if (it.kind === 'payment') pay.push(kakaoPayRow(it)); else exp.push(kakaoExpRow(it));
    });
    var payHtml = pay.length ? '<div class="kakao-sh">입금 → 회비 납부</div>' + pay.join('') : '';
    var expHtml = exp.length
      ? '<div class="kakao-sh' + (S.kakaoFrom === 'expenses' && pay.length ? ' kakao-sh-exp' : '') + '"' +
        (S.kakaoFrom === 'expenses' ? ' id="kakaoExpGroup"' : '') + '>출금 → 지출' +
        (S.kakaoFrom === 'expenses' ? ' · 지출 탭에서 열어 출금을 먼저 보여 드려요' : '') + '</div>' + exp.join('')
      : '';
    var html = (S.kakaoFrom === 'expenses' && expHtml) ? (expHtml + payHtml) : (payHtml + expHtml);
    if (!html) html = '<div class="empty">반영할 거래가 없어요.</div>';
    $('kakaoList').innerHTML = html;
    $('kakaoPreview').hidden = false;
    renderKakaoSum();
  }

  function kakaoChange(el) {
    if (!S.kakao || !el || !el.dataset) return;
    var kind = el.dataset.kakao || '';
    if (!kind) return;
    var k = parseInt(el.dataset.k, 10);
    var it = null;
    S.kakao.items.forEach(function (x) { if (x.k === k) it = x; });
    if (!it) return;

    if (kind === 'check') {
      it.checked = !!el.checked;
      var row = el.closest ? el.closest('.krow') : null;
      if (row) row.classList.toggle('off', !it.checked);
      renderKakaoSum();
      return;
    }
    if (kind === 'emember') {
      it.memberIdx = el.value === '' ? null : parseInt(el.value, 10);
      it.midx = it.memberIdx;
      renderKakao();
      return;
    }
    if (it.kind !== 'payment') return;

    if (kind === 'member') {
      it.memberIdx = el.value === '' ? null : parseInt(el.value, 10);
      C.kakaoRecalc(it, kakaoOpts());
      it.checked = it.memberIdx !== null && !it.duplicate && !it.beforeStart && !it.noDate;
      renderKakao();
      return;
    } else if (kind === 'month') {
      it.month = parseInt(el.value, 10);
    } else if (kind === 'day') {
      var d = parseInt(el.value, 10);
      if (!isFinite(d) || d < 1 || d > 31) {
        toast('입금일은 1~31 사이로 넣어 주세요');
        renderKakao();
        return;
      }
      it.day = d;
    }
    C.kakaoRecalc(it, kakaoOpts());
    renderKakao();
  }

  function kakaoApply() {
    if (!isAdmin()) { toast('카뱅 내역 반영은 관리자만 할 수 있어요'); return; }
    if (!S.kakao) return;
    var pays = [], txns = [], exps = [], bad = 0, stamp = Date.now().toString(36);
    S.kakao.items.forEach(function (it, n) {
      if (!it.checked) return;
      if (it.kind === 'payment') {
        if (S.txnsOk) {
          var tp = C.kakaoTxnPatch(it, 'kb' + stamp + n);
          if (!tp) { bad++; return; }
          txns.push(tp);
        } else {
          var p = C.kakaoItemPatch(it);
          if (!p) { bad++; return; }
          pays.push(p);
        }
      } else {
        exps.push({
          id: 'kb' + stamp + n,
          date: it.date,
          desc: String(it.desc || '카뱅 출금').slice(0, 40),
          amount: it.amount,
          method: it.method || '계좌이체',
          memo: String(it.memo || '').slice(0, 40),
          memberIdx: (it.memberIdx === null || it.memberIdx === undefined) ? null : it.memberIdx
        });
      }
    });
    if (!pays.length && !txns.length && !exps.length) {
      toast(bad ? '회원과 입금일을 확인해 주세요' : '반영할 항목을 체크해 주세요');
      return;
    }
    var btn = $('kakaoApply');
    btn.disabled = true;
    btn.textContent = '반영하는 중…';
    var payCount = txns.length + pays.length;
    var done = '입금 ' + payCount + '건' + (exps.length ? ' · 지출 ' + exps.length + '건' : '') + '을 반영했어요';

    /* 같은 달·회원에 옛 표 기록이 있으면 먼저 원장으로 옮겨 두고 새 건을 더한다 */
    var keys = [], seen = {};
    txns.forEach(function (t) {
      var k = t.year + '_' + t.month + '_' + t.memberIdx;
      if (seen[k]) return;
      seen[k] = true;
      keys.push({ y: t.year, m: t.month, i: t.memberIdx });
    });
    var chain = keys.reduce(function (p, k) {
      return p.then(function () { return migrateLegacyPaid(k.y, k.m, k.i); });
    }, Promise.resolve(null));

    chain.then(function () {
      if (txns.length) return DB.saveTxns(txns);
      if (pays.length) return DB.savePayments(pays);
      return null;
    }).then(function () {
      return exps.length ? DB.addExpenses(exps) : null;
    }).then(function () {
      quietUntil = Date.now() + 1500;
      clearKakao();
      $('kakaoPanel').hidden = true;
      return refreshAll(true);
    }).then(function () {
      toast(done);
    }).catch(function (err) {
      toast('반영하지 못했어요 — ' + window.MoimBackend.errText(err));
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '선택 항목 반영';
    });
  }

  function wipeAll() {
    if (!isAdmin()) return;
    var empty = {
      settings: {
        year: YEAR_DEFAULT, startMonth: START_DEFAULT, baseCarry: 0, fee: 20000, unit: 10000,
        refDate: '', title: '', rule: null
      },
      members: C.defaultMembers(),
      payments: {},
      expenses: [],
      txns: [],
      clearExtras: true          /* 공지 · 전화번호까지 비운다 */
    };
    $('wipeBox').hidden = true;
    S.notices = [];
    S.contacts = {};
    S.noticeSel = null;
    S.noticeDel = null;
    DB.replaceAll(empty).then(function () {
      return refreshAll(true);
    }).then(function () {
      toast('모든 기록을 지웠어요');
    }).catch(function (err) {
      toast('지우지 못했어요 — ' + window.MoimBackend.errText(err));
    });
  }

  /* ============================================================
     공지 (누구나 읽기 · 관리자만 쓰기/삭제 · 문자 발송 대상 고르기)
     ============================================================ */

  function allIdx() {
    var a = [];
    for (var i = 0; i < memCount(); i++) a.push(i);
    return a;
  }

  /* null = 전체, 배열 = 고른 회원 번호 (장부 인원 안의 값만) */
  function selAll(sel) {
    if (sel === null || sel === undefined) return allIdx();
    var out = [];
    for (var i = 0; i < sel.length; i++) {
      var v = Math.round(C.num(sel[i], -1));
      if (v >= 0 && v < memCount() && out.indexOf(v) < 0) out.push(v);
    }
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  function noticeWhen(iso) {
    var s = String(iso || '');
    if (!s) return '';
    var d = new Date(s);
    if (isNaN(d.getTime())) return s.slice(0, 10);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + C.pad2(d.getHours()) + ':' + C.pad2(d.getMinutes());
  }

  function noticeTargetLabel(n) {
    if (!n || !n.targets || !n.targets.length) return '전체';
    var names = n.targets.map(function (i) { return memberName(i) || ('회원 ' + (i + 1)); });
    if (names.length <= 3) return names.join('·');
    return names.length + '명';
  }

  function renderNotice(v) {
    var admin = isAdmin();
    var list = S.notices || [];

    /* 상단 배너 — 최신 공지 한 줄 (누구나) */
    var banner = $('noticeBanner');
    if (banner) {
      if (list.length) {
        var top = list[0];
        if ($('noticeBannerTitle')) $('noticeBannerTitle').textContent = (top.title || '공지') + ' ';
        if ($('noticeBannerText')) $('noticeBannerText').textContent = String(top.body || '').replace(/\s+/g, ' ').slice(0, 70);
        banner.hidden = false;
      } else {
        banner.hidden = true;
      }
    }
    if ($('noticeRight')) $('noticeRight').textContent = list.length ? list.length + '건' : '';

    var box = $('noticeBox');
    if (box) {
      if (!S.noticesOk) {
        box.innerHTML = admin
          ? '<div class="none">공지는 Supabase에 v5 설정(<code>supabase-migrate-v5-settings-sms.sql</code>)을 한 번 실행하면 쓸 수 있어요. 그전에도 장부는 지금처럼 동작합니다.</div>'
          : '<div class="none">아직 공지가 없어요.</div>';
      } else if (!list.length) {
        box.innerHTML = '<div class="none">아직 공지가 없어요.' +
          (admin ? ' 아래 <b>공지 쓰기</b>에서 첫 공지를 남겨 보세요.' : '') + '</div>';
      } else {
        box.innerHTML = list.map(function (n) {
          var acts = '';
          if (admin) {
            acts = (S.noticeDel === n.id)
              ? '<span class="n-acts"><button type="button" class="ibtn danger" data-act="noticedelok" data-id="' + esc(n.id) + '">삭제</button>' +
                '<button type="button" class="ibtn" data-act="noticedelcancel">취소</button></span>'
              : '<span class="n-acts"><button type="button" class="ibtn" data-act="noticesms" data-id="' + esc(n.id) + '">문자</button>' +
                '<button type="button" class="ibtn" data-act="noticedel" data-id="' + esc(n.id) + '">삭제</button></span>';
          }
          return '<div class="nitem">' +
            '<div class="n-top"><b class="n-title">' + esc(n.title || '공지') + '</b>' +
            '<span class="n-meta">' + esc(noticeWhen(n.createdAt)) + ' · ' + esc(noticeTargetLabel(n)) +
            (n.smsSentAt ? ' · 문자 보냄' : '') + '</span>' + acts + '</div>' +
            '<div class="n-body">' + esc(n.body).replace(/\r?\n/g, '<br>') + '</div></div>';
        }).join('');
      }
    }

    if ($('noticeComposer')) $('noticeComposer').hidden = !(admin && S.noticesOk);
    renderNoticeTargets();
    renderSmsSend(v);
  }

  function renderNoticeTargets() {
    var box = $('noticeTargets');
    if (!box) return;
    if (!isAdmin() || !S.noticesOk) { box.innerHTML = ''; return; }
    var sel = selAll(S.noticeSel);
    var withPhone = 0;
    var html = '';
    for (var i = 0; i < memCount(); i++) {
      var on = sel.indexOf(i) >= 0;
      if (S.contacts[i]) withPhone++;
      html += '<label class="tgt' + (on ? ' on' : '') + (S.contacts[i] ? '' : ' nophone') + '">' +
        '<input type="checkbox" data-target="' + i + '"' + (on ? ' checked' : '') + '>' +
        '<span>' + esc(memberName(i)) + (S.contacts[i] ? '' : ' <em class="tgt-warn">번호 없음</em>') + '</span></label>';
    }
    box.innerHTML = html;
    if ($('noticeTargetNote')) {
      var parts = [sel.length + '/' + memCount() + '명'];
      parts.push(sel.length === memCount() ? '전체에게' : (sel.length ? '고른 인원에게만' : '아무도 없음'));
      parts.push('전화번호 있는 사람 ' + withPhone + '명');
      $('noticeTargetNote').textContent = parts.join(' · ');
    }
  }

  function noticeToggleTarget(i) {
    if (!isAdmin()) return;
    var cur = selAll(S.noticeSel);
    var at = cur.indexOf(i);
    if (at >= 0) cur.splice(at, 1); else cur.push(i);
    cur.sort(function (a, b) { return a - b; });
    S.noticeSel = cur;
    renderNoticeTargets();
  }

  function noticeToggleAll() {
    if (!isAdmin()) return;
    S.noticeSel = (selAll(S.noticeSel).length === memCount()) ? [] : null;
    renderNoticeTargets();
  }

  function saveNotice() {
    if (!isAdmin()) { toast('관리자만 공지를 쓸 수 있어요'); return; }
    if (!S.noticesOk) { toast('공지 기능은 v5 설정 후에 쓸 수 있어요'); return; }
    var txt = $('inNoticeTitle').value.trim();
    var body = $('inNoticeBody').value.trim();
    if (!body) { toast('공지 내용을 넣어 주세요'); $('inNoticeBody').focus(); return; }
    var sel = selAll(S.noticeSel);
    if (!sel.length) { toast('문자 발송 대상을 한 명 이상 골라 주세요'); return; }
    var n = {
      id: newUuid(),
      title: txt.slice(0, 40),
      body: body.slice(0, 1000),
      createdAt: new Date().toISOString(),
      smsSentAt: '',
      targets: (sel.length === memCount()) ? null : sel
    };
    S.notices.unshift(n);
    S.noticeSel = null;
    S.noticeDel = null;
    $('inNoticeTitle').value = '';
    $('inNoticeBody').value = '';
    quietUntil = Date.now() + 1500;
    render();
    persist(DB.saveNotice(n), '공지를 올렸어요 — 문자로도 보낼 수 있어요');
  }

  function deleteNotice(id) {
    if (!isAdmin()) return;
    S.notices = (S.notices || []).filter(function (n) { return n.id !== id; });
    S.noticeDel = null;
    render();
    persist(DB.deleteNotice(id), '공지를 지웠어요');
  }

  /* ============================================================
     📱 문자 발송 — 지금 문자앱으로 보내기 + 아이폰 단축어 자동화 안내
     ============================================================ */

  function smsRpcUrl(name) {
    var base = String((window.MOIM_CONFIG || {}).supabaseUrl || '').replace(/\/+$/, '');
    return base ? base + '/rest/v1/rpc/' + name : '';
  }

  function smsNotice() {
    var list = S.notices || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === S.smsNoticeId) return list[i];
    }
    return list.length ? list[0] : null;
  }

  /* 모드별 대상 목록 · 문구 */
  function smsState(v) {
    v = v || view();
    var kind = S.smsKind || 'unpaid';
    var universe = [];
    var i;
    if (kind === 'unpaid') {
      universe = C.smsTargets(v, S.month, S.contacts);
    } else {
      for (i = 0; i < memCount(); i++) {
        if (S.contacts[i]) universe.push({ index: i, name: memberName(i), phone: S.contacts[i], shortage: 0 });
      }
    }
    var def = null;
    var notice = null;
    if (kind === 'notice') {
      notice = smsNotice();
      if (notice && notice.targets && notice.targets.length) def = notice.targets;
    }
    var sel = S.smsSel;
    var list = [];
    for (i = 0; i < universe.length; i++) {
      var u = universe[i];
      var on = (sel === null || sel === undefined)
        ? (def === null || def.indexOf(u.index) >= 0)
        : (sel.indexOf(u.index) >= 0);
      if (on) list.push(u);
    }
    var text;
    if (kind === 'notice') {
      text = notice ? C.smsText({ kind: 'notice', noticeTitle: notice.title, noticeBody: notice.body })
        : '아직 보낼 공지가 없어요. 먼저 공지를 써 주세요.';
    } else if (kind === 'all') {
      text = C.smsText({ kind: 'digest', title: titleNow(), view: v, month: S.month });
    } else {
      text = C.smsText({ kind: 'unpaid', title: titleNow(), view: v, month: S.month });
    }
    return { kind: kind, universe: universe, list: list, text: text, notice: notice };
  }

  function smsUrlOf(phones, text) {
    var nums = (phones || []).filter(function (p) { return !!p; });
    if (!nums.length) return '';
    return 'sms:' + nums.join(',') + '&body=' + encodeURIComponent(String(text || ''));
  }

  function smsTextCurrent() {
    var ta = $('smsPreview');
    return String((ta && ta.value !== undefined ? ta.value : S.smsText) || '');
  }

  function openSms(phones, text) {
    var url = smsUrlOf(phones, text);
    if (!url) { toast('전화번호를 먼저 저장해 주세요'); return; }
    var a = document.createElement('a');
    a.href = url;
    a.rel = 'noopener';
    a.style.position = 'fixed';
    a.style.opacity = '0';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 1200);
    toast('문자앱을 열었어요 — 보내기만 누르면 돼요');
  }

  function renderSmsSend(v) {
    var box = $('smsSendBox');
    if (!box) return;
    if (!isAdmin()) { box.hidden = true; return; }
    box.hidden = false;

    var st = smsState(v);
    var chips = document.querySelectorAll('#smsKindChips button');
    for (var c = 0; c < chips.length; c++) {
      chips[c].classList.toggle('on', chips[c].getAttribute('data-k') === st.kind);
    }

    var who = $('smsWhoBox');
    if (who) {
      if (!S.contactsOk) {
        who.innerHTML = '<div class="tnone">전화번호 저장(v5 설정) 후에 문자를 보낼 수 있어요.</div>';
      } else if (!st.universe.length) {
        who.innerHTML = '<div class="tnone">' +
          (st.kind === 'unpaid' ? '이 달은 보낼 미납자가 없거나 전화번호가 비어 있어요.' : '전화번호가 등록된 회원이 없어요.') +
          '</div>';
      } else {
        who.innerHTML = st.universe.map(function (u) {
          var on = st.list.some(function (x) { return x.index === u.index; });
          return '<div class="tgt-row' + (on ? ' on' : '') + '">' +
            '<label class="tgt"><input type="checkbox" data-target="' + u.index + '"' + (on ? ' checked' : '') + '>' +
            '<span>' + esc(u.name) + (u.shortage ? ' <em class="tgt-amt">' + money(u.shortage) + '원</em>' : '') + '</span></label>' +
            '<button type="button" class="ibtn" data-act="smsperson" data-i="' + u.index + '">문자</button>' +
            '</div>';
        }).join('');
      }
    }

    var ta = $('smsPreview');
    if (ta) {
      if (!S.smsEdited) S.smsText = st.text;
      if (ta !== document.activeElement && ta.value !== S.smsText) ta.value = S.smsText;
    }

    var withPhone = 0;
    for (var i = 0; i < memCount(); i++) if (S.contacts[i]) withPhone++;
    if ($('smsWhoNote')) {
      $('smsWhoNote').textContent = !S.contactsOk
        ? 'v5 설정 후 전화번호를 저장하면 여기서 바로 보낼 수 있어요.'
        : !st.list.length
          ? '보낼 사람을 한 명 이상 골라 주세요 · 전화번호 등록 ' + withPhone + '명'
          : st.list.length + '명에게 보냅니다 · 전화번호 등록 ' + withPhone + '명';
    }
    if ($('smsOpenNote')) $('smsOpenNote').textContent = st.list.length ? st.list.length + '명 · ' + smsPlus(st.list) : '';
    renderSmsAuto();
  }

  /* '010…, 010… 외 3명' 같은 짧은 표시 */
  function smsPlus(list) {
    if (!list.length) return '';
    if (list.length <= 2) return list.map(function (x) { return x.phone; }).join(', ');
    return list[0].phone + ' 외 ' + (list.length - 1) + '명';
  }

  function renderSmsAuto() {
    var info = SMS.info;
    var token = info ? info.token : '';
    if ($('smsAutoRows')) $('smsAutoRows').hidden = !info;
    if ($('autoUnpaidUrl')) $('autoUnpaidUrl').textContent = smsRpcUrl('get_unpaid_sms_targets') || '—';
    if ($('autoNoticeUrl')) $('autoNoticeUrl').textContent = smsRpcUrl('get_pending_notice_sms') || '—';
    if ($('autoMarkUrl')) $('autoMarkUrl').textContent = smsRpcUrl('mark_notice_sms_sent') || '—';
    if ($('autoKey')) $('autoKey').textContent = smsKey() || '—';
    if ($('autoToken')) $('autoToken').textContent = token || '—';
    if ($('autoUnpaidBody')) $('autoUnpaidBody').textContent = token ? unpaidBodyText(token) : '—';
    if ($('autoNoticeBody')) $('autoNoticeBody').textContent = token ? noticeBodyText(token) : '—';
    if ($('smsScheduleNote')) {
      $('smsScheduleNote').textContent = C.smsScheduleText(ruleNow(), S.unit) +
        ' — 그날에 맞는 문구가 자동으로 만들어지고, 지난달까지 미납이 있으면 회비·벌금을 합산해 안내해요.';
    }
    if ($('autoState')) {
      $('autoState').textContent = SMS.busy ? '설정을 불러오는 중…'
        : SMS.err ? SMS.err
        : info ? '준비됐어요 — 아래 값을 아이폰 단축어에 넣어 주세요.'
        : (isAdmin() ? '설정을 불러오는 중…' : '관리자 로그인 후 볼 수 있어요.');
      $('autoState').classList.toggle('err', !!SMS.err);
    }
  }

  /* 단축어 본문 — 연·월을 넣지 않으면 부를 때(그날)의 연·월이 자동으로 들어간다.
     매월 자동화는 이 본문 하나로 1월·2월… 이 알아서 바뀐다. */
  function unpaidBodyText(token) {
    return '{"p_token":"' + token + '"}';
  }

  function noticeBodyText(token) {
    return '{"p_token":"' + token + '"}';
  }

  function smsAutoCopy(which) {
    var info = SMS.info;
    var token = info ? info.token : '';
    var text = '';
    var msg = '복사했어요';
    if (which === 'unpaid') { text = smsRpcUrl('get_unpaid_sms_targets'); msg = '미납자 Endpoint를 복사했어요'; }
    else if (which === 'notice') { text = smsRpcUrl('get_pending_notice_sms'); msg = '공지 Endpoint를 복사했어요'; }
    else if (which === 'mark') { text = smsRpcUrl('mark_notice_sms_sent'); msg = '발송표시 Endpoint를 복사했어요'; }
    else if (which === 'key') { text = smsKey(); msg = 'apikey를 복사했어요'; }
    else if (which === 'token') { text = token; msg = 'token을 복사했어요'; }
    else if (which === 'unpaidbody') { text = token ? unpaidBodyText(token) : ''; msg = '미납자 본문(JSON)을 복사했어요'; }
    else if (which === 'noticebody') { text = token ? noticeBodyText(token) : ''; msg = '공지 본문(JSON)을 복사했어요'; }
    if (!text) { toast('먼저 설정을 불러와 주세요'); return; }
    copyValue(text, msg);
  }

  /* ---------------- 이벤트 ---------------- */

  function fillSelects() {
    var html = '';
    for (var m = 1; m <= 12; m++) html += '<option value="' + m + '">' + m + '월</option>';
    var el = $('inStart');
    if (el) el.innerHTML = html;
  }

  function buildNameInputs() {
    renderNames(true);
  }

  function onAction(act, el) {
    var i = el.dataset.i !== undefined ? parseInt(el.dataset.i, 10) : null;
    /* 내려받기는 장부를 다 받고 입장 비밀번호를 통과한 뒤에만 */
    if (act === 'json' || act === 'csv1' || act === 'csv2' || act === 'csv3' || act === 'xlsx') {
      if (exportBlocked()) return;
    }
    switch (act) {
      case 'tab': setTab(el.dataset.tab); break;
      case 'gear':
        setTab('summary');
        $('setBox').open = true;
        $('setBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      case 'month':
        S.month = parseInt(el.dataset.m, 10);
        S.openIdx = null;
        render();
        break;
      /* ---------- 연도 ---------- */
      case 'year':
        setViewYear(el.dataset.y);
        break;
      case 'yearprev':
        setViewYear(viewYearNow() - 1);
        break;
      case 'yearnext':
        setViewYear(viewYearNow() + 1);
        break;
      case 'yearadd':
        addViewYear();
        break;
      /* ---------- 명단 ---------- */
      case 'memadd':
        addMember();
        break;
      case 'memdel':
        askRemoveMember(i);
        break;
      case 'memdelok':
        removeMember(i);
        break;
      case 'memdelcancel':
        S.nameDel = null;
        renderNames(true);
        break;
      case 'toggle':
        if (!isAdmin()) { toast('관리자만 입금일을 바꿀 수 있어요'); return; }
        S.openIdx = (S.openIdx === i) ? null : i;
        render();
        break;
      case 'markunpaid': setDay(i, ''); break;
      case 'exempt':
        var exRow = view().months[S.month - 1].rows[i];
        setExempt(i, !(exRow && exRow.status === 'exempt'));
        break;
      case 'reset': clearPay(i); break;
      case 'copy': copyText($('noticeText').textContent); break;
      /* ---------- 공지 ---------- */
      case 'noticeOpen':
        setTab('summary');
        if ($('noticeSec')) $('noticeSec').scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      case 'noticesave': saveNotice(); break;
      case 'noticeclear':
        $('inNoticeTitle').value = '';
        $('inNoticeBody').value = '';
        S.noticeSel = null;
        renderNoticeTargets();
        break;
      case 'noticetargetall': noticeToggleAll(); break;
      case 'noticedel':
        if (!isAdmin()) return;
        S.noticeDel = el.dataset.id;
        renderNotice(view());
        break;
      case 'noticedelcancel':
        S.noticeDel = null;
        renderNotice(view());
        break;
      case 'noticedelok': deleteNotice(el.dataset.id); break;
      case 'noticesms':
        if (!isAdmin()) return;
        S.smsNoticeId = el.dataset.id;
        S.smsKind = 'notice';
        S.smsSel = null;
        S.smsEdited = false;
        if ($('smsSendBox')) {
          $('smsSendBox').open = true;
          loadSmsInfo(false);
          $('smsSendBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        renderSmsSend(view());
        break;
      /* ---------- 문자 발송 ---------- */
      case 'smskind':
        S.smsKind = el.dataset.k || 'unpaid';
        S.smsSel = null;
        S.smsEdited = false;
        renderSmsSend(view());
        break;
      case 'smsrefresh':
        S.smsSel = null;
        S.smsEdited = false;
        renderSmsSend(view());
        break;
      case 'smsopen': {
        var stSms = smsState(view());
        openSms(stSms.list.map(function (x) { return x.phone; }), smsTextCurrent());
        break;
      }
      case 'smsperson': {
        var pIdx = parseInt(el.dataset.i, 10);
        var pPhone = S.contacts[pIdx];
        if (!pPhone) { toast('전화번호를 먼저 저장해 주세요'); return; }
        var pMon = view().months[(S.month >= 1 && S.month <= 12 ? S.month : 1) - 1];
        var pRow = pMon ? pMon.rows[pIdx] : null;
        var pText = (S.smsKind === 'unpaid')
          ? C.smsText({
            kind: 'person', title: titleNow(), view: view(), month: S.month,
            name: memberName(pIdx), shortage: pRow ? pRow.unpaid : 0
          })
          : smsTextCurrent();
        openSms([pPhone], pText);
        break;
      }
      case 'autocopy': smsAutoCopy(el.dataset.copy); break;
      /* ---------- 벌금 규칙 ---------- */
      case 'tieradd': tierAdd(); break;
      case 'tierdel': tierDel(parseInt(el.dataset.i, 10)); break;
      case 'filter':
        S.expFilter = parseInt(el.dataset.m, 10);
        render();
        break;
      case 'expedit': startEditExp(el.dataset.id); break;
      case 'expdel':
        if (!isAdmin()) { toast('관리자만 지출을 지울 수 있어요'); return; }
        S.delId = el.dataset.id;
        render();
        break;
      case 'expdelcancel':
        S.delId = null;
        render();
        break;
      case 'expdelok': {
        if (!isAdmin()) return;
        var id = S.delId;
        S.expenses = S.expenses.filter(function (x) { return x.id !== id; });
        S.delId = null;
        render();
        persist(DB.deleteExpense(id), '지출을 지웠어요');
        break;
      }
      case 'json': backupJson(); break;
      case 'csv1': csvSummary(); break;
      case 'csv2': csvPayments(); break;
      case 'csv3': csvExpenses(); break;
      case 'xlsx': exportXlsx(); break;
      case 'passsave': saveViewerPass(); break;
      case 'passclear': askClearViewerPass(); break;
      case 'passclearok': clearViewerPass(); break;
      case 'passclearcancel':
        if ($('passOffBox')) $('passOffBox').hidden = true;
        break;

      /* ---------- 개인별 내역 ---------- */
      case 'mem':
        S.memIdx = parseInt(el.dataset.i, 10) || 0;
        S.memDelId = null;
        S.memDelTxn = null;
        render();
        break;
      case 'memmonth':
        S.memMonth = parseInt(el.dataset.m, 10) || 0;
        render();
        break;
      case 'memkind':
        S.memKind = el.dataset.k || 'all';
        render();
        break;
      case 'memview':
        setTab('member');
        S.memIdx = i || 0;
        S.memMonth = S.month;
        render();
        break;
      case 'memmonthpick':
        setTab('monthly');
        S.month = parseInt(el.dataset.m, 10) || 1;
        S.openIdx = i;
        render();
        break;
      case 'txnAdd': openTxnForm(null); break;
      case 'memtxnedit': {
        var tx = findTxn(el.dataset.id);
        if (tx) openTxnForm(tx);
        break;
      }
      case 'memtxndel':
        if (!isAdmin()) return;
        S.memDelTxn = el.dataset.id;
        render();
        break;
      case 'memtxndelcancel':
        S.memDelTxn = null;
        render();
        break;
      case 'memtxndelok': deleteTxnById(el.dataset.id); break;
      case 'memexpedit':
        setTab('expenses');
        startEditExp(el.dataset.id);
        break;
      case 'memexpdel':
        if (!isAdmin()) return;
        S.memDelId = el.dataset.id;
        render();
        break;
      case 'memexpdelcancel':
        S.memDelId = null;
        render();
        break;
      case 'memexpdelok': deleteMemberExpense(el.dataset.id); break;
      case 'txndel':
        if (!isAdmin()) return;
        S.delTxnId = el.dataset.id;
        render();
        break;
      case 'txndelcancel':
        S.delTxnId = null;
        render();
        break;
      case 'txndelok': deleteTxnById(el.dataset.id); break;
      case 'exptxnedit': {
        var te = findTxn(el.dataset.id);
        if (!te) return;
        setTab('member');
        if (te.memberIdx !== null && te.memberIdx !== undefined) S.memIdx = te.memberIdx;
        render();
        openTxnForm(te);
        break;
      }
      case 'impok': applyImport(); break;
      case 'impcancel':
        S.pending = null;
        $('impBox').hidden = true;
        $('fileImp').value = '';
        break;
      case 'wipe':
        if (!isAdmin()) return;
        S.wipe = true;
        $('wipeBox').hidden = false;
        break;
      case 'wipeok': wipeAll(); break;
      case 'wipecancel':
        S.wipe = false;
        $('wipeBox').hidden = true;
        break;
      case 'refresh':
        setStatus('connecting', '새로 고치는 중…');
        refreshAll(false).then(function () { toast('새로 고쳤어요'); }).catch(function () {});
        break;
      case 'refToday': refToToday(); break;
      case 'kakaoOpen': openKakao(el.dataset.from); break;
      case 'kakaoClose': closeKakao(); break;
      case 'kakaoParse': kakaoAnalyze(); break;
      case 'kakaoClear': clearKakao(); break;
      case 'kakaoApply': kakaoApply(); break;
      case 'smscopy': smsCopy(el.dataset.copy); break;
      case 'smssave': smsSaveTails(); break;
      case 'smsrotate': smsRotate(); break;
      case 'login': openLogin(); break;
      case 'logout': doLogout(); break;
      case 'loginclose': closeLogin(); break;
    }
  }

  function bindEvents() {
    document.addEventListener('click', function (e) {
      var el = e.target.closest ? e.target.closest('[data-act],[data-tab]') : null;
      if (!el) return;
      if (el.dataset.tab) { setTab(el.dataset.tab); return; }
      var act = el.dataset.act;
      if (!act) return;
      if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') e.preventDefault();
      onAction(act, el);
    });

    $('memberList').addEventListener('change', function (e) {
      var el = e.target;
      if (!el || !el.dataset) return;
      if (el.classList.contains('dayIn')) setDay(parseInt(el.dataset.i, 10), el.value);
      else if (el.classList.contains('amtIn')) setAmt(parseInt(el.dataset.i, 10), el.value);
    });

    $('memberNames').addEventListener('change', function (e) {
      var el = e.target;
      if (!el || !el.dataset) return;
      if (el.dataset.phone !== undefined) {
        savePhone(parseInt(el.dataset.phone, 10), el.value);
        return;
      }
      if (el.dataset.fee !== undefined) {
        saveFee(parseInt(el.dataset.fee, 10), el.value);
        return;
      }
      if (el.dataset.idx === undefined) return;
      if (!isAdmin()) { toast('관리자만 이름을 바꿀 수 있어요'); render({ settings: true }); return; }
      var idx = parseInt(el.dataset.idx, 10);
      var nm = String(el.value || '').trim();
      S.members[idx] = nm || ('회원 ' + (idx + 1));
      el.value = S.members[idx];
      render();
      persist(DB.saveMember(idx, S.members[idx]), '이름을 저장했어요');
    });

    $('setBox').addEventListener('change', function (e) {
      var el = e.target;
      if (!el || !el.dataset) return;
      if (el.dataset.set) applySetting(el.dataset.set, el);
    });

    $('setBox').addEventListener('input', function (e) {
      var el = e.target;
      if (!el || !el.dataset) return;
      if (el.dataset.tierFrom !== undefined) { tierInput(parseInt(el.dataset.tierFrom, 10), 'from', el); return; }
      if (el.dataset.tierUnits !== undefined) { tierInput(parseInt(el.dataset.tierUnits, 10), 'units', el); return; }
    });

    if ($('noticeTargets')) {
      $('noticeTargets').addEventListener('change', function (e) {
        var el = e.target;
        if (!el || !el.dataset || el.dataset.target === undefined) return;
        noticeToggleTarget(parseInt(el.dataset.target, 10));
      });
    }
    if ($('smsWhoBox')) {
      $('smsWhoBox').addEventListener('change', function (e) {
        var el = e.target;
        if (!el || !el.dataset || el.dataset.target === undefined) return;
        smsToggleTarget(parseInt(el.dataset.target, 10));
      });
    }
    if ($('smsPreview')) {
      $('smsPreview').addEventListener('input', function () {
        S.smsEdited = true;
        S.smsText = String($('smsPreview').value || '');
      });
    }
    if ($('smsSendBox')) {
      $('smsSendBox').addEventListener('toggle', function () {
        if ($('smsSendBox').open) {
          loadSmsInfo(false);
          renderSmsSend(view());
        }
      });
    }

    $('expForm').addEventListener('submit', submitExpense);
    $('txnForm').addEventListener('submit', submitTxn);
    $('btnTxnCancel').addEventListener('click', function (e) { e.preventDefault(); resetTxnForm(); });
    $('btnExpCancel').addEventListener('click', function (e) { e.preventDefault(); cancelEditExp(); });
    $('fileImp').addEventListener('change', function (e) { handleFile(e.target.files && e.target.files[0]); });
    $('kakaoFile').addEventListener('change', function (e) { kakaoFile(e.target.files && e.target.files[0]); });
    $('kakaoImg').addEventListener('change', function (e) {
      var files = e.target.files;
      if (files && files.length) ocrImages(files);
    });
    $('kakaoList').addEventListener('change', function (e) { kakaoChange(e.target); });
    if ($('smsBox')) {
      $('smsBox').addEventListener('toggle', function () {
        if ($('smsBox').open) loadSmsInfo(false);
      });
    }

    $('loginForm').addEventListener('submit', doLogin);
    if ($('gateForm')) $('gateForm').addEventListener('submit', submitGate);
    $('loginModal').addEventListener('click', function (e) {
      if (e.target === $('loginModal')) closeLogin();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('loginModal').hidden) closeLogin();
    });
  }

  /* ---------------- 시작 ---------------- */

  function init() {
    fillSelects();
    buildNameInputs();
    $('expDate').value = defaultDateIso();
    $('btnExpCancel').hidden = true;
    resetTxnForm();
    S.refDate = '';
    S.refAuto = true;
    applyData(emptyState());
    S.loaded = false;
    S.unlocked = false;
    S.booting = true;
    /* 빈 상태(2026년 12월)가 보는 연도를 잡아 두지 않게 비운다.
       실제 장부(서버)를 받으면 그 해(예: 2027)를 기준으로 시작한다. */
    S.viewYear = 0;
    bindEvents();
    bindReconnect();
    applyScreen();

    DB = window.MoimBackend.create({
      onAuth: handleAuth,
      onData: handleRemoteData,
      onStatus: handleStatus
    });

    /* 데이터를 받기 전에는 아무것도 그리지 않는다 — 틀린 기본값(2026년·미납 0원)이
       잠깐 보이지 않게 로딩 화면만 보여 준다. */
    setStatus('connecting', DB.mode === 'demo' ? '미리보기 모드' : '불러오는 중…');

    var start = DB.startAuth ? DB.startAuth() : Promise.resolve(null);
    start.then(function () {
      return DB.load();
    }).then(function (data) {
      openAfterLoad(data);
    }).catch(function (err) {
      handleLoadError(err);
    });

    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').catch(function () {});
      });
    }

    /* 시험·진단용 읽기 창구 (화면에는 영향 없음) */
    window.__moim = {
      state: function () { return S; },
      view: function () { return view(); },
      book: function () { return memberBook(view()); },
      exportXlsx: exportXlsx,
      filename: function () {
        return window.MoimExcel ? window.MoimExcel.filename(view().year, new Date(), titleNow()) : '';
      },
      title: function () { return titleNow(); },
      rule: function () { return ruleNow(); },
      notices: function () { return (S.notices || []).slice(); },
      contacts: function () { return S.contacts; },
      noticeTargets: function () { return selAll(S.noticeSel); },
      gate: function () {
        return {
          unlocked: !!S.unlocked, loaded: !!S.loaded, booting: !!S.booting,
          hasPasscode: !!(DB && DB.hasPasscode && DB.hasPasscode()),
          gateMode: !!(DB && DB.gateMode && DB.gateMode())
        };
      },
      unlock: function (p) { return DB && DB.unlock ? DB.unlock(p) : Promise.resolve({ ok: false }); },
      reconnect: function (why) { reconnectNow(why || 'test'); },
      sms: function () {
        var st = smsState(view());
        var phones = st.list.map(function (x) { return x.phone; });
        var text = smsTextCurrent();
        return {
          kind: st.kind, phones: phones, names: st.list.map(function (x) { return x.name; }),
          text: text, url: smsUrlOf(phones, text)
        };
      }
    };
  }

  /* 첫 데이터를 받은 뒤 */
  function openAfterLoad(data) {
    S.unlocked = true;
    S.booting = false;
    closeGate();
    applyData(data);
    S.month = view().focusMonth;
    syncFormDates();          /* 지출·입출금 기본 날짜를 보고 있는 연도에 맞춘다 */
    render({ settings: true });
    showBootDone();
    showErr('');
    if (DB.mode === 'remote') {
      DB.subscribe();
      setStatus('live', '실시간 연결됨 · ' + clock());
      if (DB.initError) showErr(DB.initError);
    } else {
      setStatus('', '미리보기 · 샘플 데이터');
    }
  }

  /* 첫 데이터를 못 받았을 때 (잠김 · 오류) */
  function handleLoadError(err) {
    if (isLockError(err)) { lockByPasscode(err); return; }
    var msg = window.MoimBackend.errText(err);
    var missing = msg.indexOf('표가 아직 없어요') >= 0;
    S.unlocked = true;      /* 오류·샘플 안내는 보여 준다 (장부 데이터는 없음) */
    S.booting = false;
    applyData(missing ? window.MoimBackend.demoState() : emptyState());
    render({ settings: true });
    showBootDone();
    setStatus('err', missing ? 'Supabase 설정이 필요해요' : '불러오지 못했어요');
    showErr(missing ? msg + ' 지금 보이는 숫자는 샘플이에요.' : msg);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
