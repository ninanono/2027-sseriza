/* ============================================================
   모임회비 장부 · 계산 코어
   UI와 무관한 순수 계산 로직. 브라우저에서는 window.MoimCore,
   node 에서는 require() 로 쓴다.
   규칙은 downloads/모임회비_관리표.xlsx 의 수식과 동일하다.
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MoimCore = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STATUS = {
    excluded:   { label: '제외',     cls: 'excluded' },
    planned:    { label: '예정',     cls: 'planned' },
    'unpaid_soon': { label: '미납중',   cls: 'unpaidSoon' },
    unpaid:     { label: '미납',     cls: 'unpaid' },
    partial:    { label: '일부납',   cls: 'partial' },
    ontime:     { label: '완납',     cls: 'ontime' },
    grace:      { label: '유예완납', cls: 'grace' },
    late:       { label: '지연완납', cls: 'late' },
    exempt:     { label: '면제',     cls: 'exempt' }
  };

  /* ---------- 작은 도구들 ---------- */

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function num(v, d) {
    if (v === null || v === undefined || v === '') return d;
    var n = Number(String(v).replace(/[,\s원]/g, ''));
    return isFinite(n) ? n : d;
  }

  function fmt(n) {
    var v = Math.round(num(n, 0));
    var sign = v < 0 ? '-' : '';
    return sign + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function parseISO(s) {
    if (!s || typeof s !== 'string') return null;
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s.trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return { y: y, m: mo, d: d };
  }

  function todayISO(now) {
    now = now || new Date();
    return now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
  }

  /* 1970-01-01 부터의 일수 (시간대 영향 없음) */
  function dayNum(y, m, d) {
    return Math.round(Date.UTC(y, m - 1, d) / 86400000);
  }

  function daysInMonth(y, m) {
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  function clampMonth(v, d) {
    var n = parseInt(v, 10);
    if (!isFinite(n) || n < 1) return d || 1;
    if (n > 12) return 12;
    return n;
  }

  function payKey(year, m, i) { return year + '_' + m + '_' + i; }

  /* 회원별 월 회비 — memberFees[i] 가 null 이면 공통 회비(base)를 쓴다 */
  function memberFeeAt(list, i, base) {
    var b = num(base, 20000);
    var v = (list && i >= 0 && i < list.length) ? list[i] : null;
    if (v === null || v === undefined || v === '') return b;
    return Math.max(0, num(v, b));
  }

  /* ---------- 벌금 규칙 (기본값은 사용자가 정한 규칙) ----------
     입금일이 있으면 입금일 기준, 없으면(미납) 기준일 경과일 기준.
     1~5일 0원 / 6~14일 1단위 / 15~21일 2단위 / 22~28일 3단위 / 29일 이후·미납 4단위
     경과일 = 기준일 - 그 달 1일  → 6일이 되면 5, 15일이 되면 14 …

     이 기본값은 바꾸지 않는다(사용자가 정한 규칙: 5일까지는 벌금 없음,
     6일부터 1만 원). 자동 문자도 같은 날짜
     (1일 · 5일 · 6일 · 15일 · 22일 · 29일)에 나간다 — smsSchedule() 참고.

     관리자가 [기본 설정 · 명단]에서 규칙을 바꿀 수 있다.
       rule = { dueDay: 5, graceDay: 5, tiers: [{fromDay: 6, units: 1}, …] }
       · dueDay  : 납부 기한 일 (이날까지 내면 0원)
       · graceDay: 유예 마감 일 (dueDay < day <= graceDay 도 0원)
                   graceDay <= dueDay 이면 유예 없음 → dueDay 다음 날부터 연체
       · tiers   : fromDay 이상이면 units 단위의 벌금 (가장 큰 fromDay 가 이긴다)
     rule 을 주지 않으면 위 기본값과 100% 같게 계산된다.
  ---------------------------------------------------- */

  var DEFAULT_RULE = {
    dueDay: 5,
    graceDay: 5,
    tiers: [
      { fromDay: 6, units: 1 },
      { fromDay: 15, units: 2 },
      { fromDay: 22, units: 3 },
      { fromDay: 29, units: 4 }
    ]
  };

  function copyTiers(list) {
    return list.map(function (t) { return { fromDay: t.fromDay, units: t.units }; });
  }

  /* 규칙을 항상 쓸 수 있는 모양으로 다듬는다 (오름차순 정렬 · 같은 날짜는 뒤 값) */
  function normRule(rule) {
    var has = !!(rule && typeof rule === 'object');
    var src = has ? rule : DEFAULT_RULE;
    var due = Math.round(num(src.dueDay, DEFAULT_RULE.dueDay));
    var grace = Math.round(num(src.graceDay, DEFAULT_RULE.graceDay));
    if (!(due >= 1 && due <= 31)) due = DEFAULT_RULE.dueDay;
    if (!(grace >= 0 && grace <= 31)) grace = DEFAULT_RULE.graceDay;

    var list = Array.isArray(src.tiers) ? src.tiers : DEFAULT_RULE.tiers;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i] || {};
      var f = Math.round(num(t.fromDay, 0));
      var u = Math.round(num(t.units, 0));
      if (!(f >= 1 && f <= 31)) continue;
      if (!(u >= 0)) continue;
      if (u > 99) u = 99;
      out.push({ fromDay: f, units: u });
    }
    out.sort(function (a, b) { return a.fromDay - b.fromDay; });
    var rows = [];
    for (var j = 0; j < out.length; j++) {
      if (rows.length && rows[rows.length - 1].fromDay === out[j].fromDay) rows[rows.length - 1] = out[j];
      else rows.push(out[j]);
    }
    return { dueDay: due, graceDay: grace, tiers: rows };
  }

  /* 그 규칙이 기본값과 같은가 (화면에서 '기본 규칙' 안내에 쓴다) */
  function isDefaultRule(rule) {
    var r = normRule(rule);
    var d = normRule(null);
    if (r.dueDay !== d.dueDay || r.graceDay !== d.graceDay) return false;
    if (r.tiers.length !== d.tiers.length) return false;
    for (var i = 0; i < r.tiers.length; i++) {
      if (r.tiers[i].fromDay !== d.tiers[i].fromDay || r.tiers[i].units !== d.tiers[i].units) return false;
    }
    return true;
  }

  /* 규칙을 사람이 읽는 문장으로 (설정 화면 · 공지 · 엑셀) */
  function ruleText(rule) {
    var r = normRule(rule);
    var grace = r.graceDay > r.dueDay
      ? ' (' + (r.dueDay + 1) + '~' + r.graceDay + '일은 유예)' : '';
    var days = r.tiers.map(function (t) { return t.fromDay + '일'; }).join('·');
    return {
      due: '매월 ' + r.dueDay + '일까지' + grace,
      dueDay: r.dueDay,
      graceDay: r.graceDay,
      tierDays: days,
      tierLine: days ? (days + '부터 1단위씩 늘어남') : '연체 벌금 없음',
      summary: '매월 ' + r.dueDay + '일까지' + grace +
        (days ? ' · ' + days + '부터 구간마다 벌금' : ' · 연체 벌금 없음')
    };
  }

  function penaltyUnits(payDay, elapsed, rule) {
    var r = normRule(rule);
    var d = (payDay === null || payDay === undefined || payDay === '') ? null : Number(payDay);
    var e = Number(elapsed);
    if (!isFinite(e)) e = 0;
    /* 입금일이 없으면 오늘이 이 달 몇 일인지로 본다 (경과일 + 1) */
    var day = (d === null || !isFinite(d) || d <= 0) ? (Math.round(e) + 1) : Math.round(d);
    if (!(day > 0)) return 0;
    if (day <= r.dueDay) return 0;
    if (day <= r.graceDay) return 0;
    var units = 0;
    for (var i = 0; i < r.tiers.length; i++) {
      if (day >= r.tiers[i].fromDay) units = r.tiers[i].units;
    }
    return units;
  }

  /* 그 날이 무슨 상태인가 (ontime / grace / late) */
  function penaltyStage(payDay, elapsed, rule) {
    var r = normRule(rule);
    var d = (payDay === null || payDay === undefined || payDay === '') ? null : Number(payDay);
    var e = Number(elapsed);
    if (!isFinite(e)) e = 0;
    var day = (d === null || !isFinite(d) || d <= 0) ? (Math.round(e) + 1) : Math.round(d);
    if (day <= r.dueDay) return 'ontime';
    if (day <= r.graceDay) return 'grace';
    return 'late';
  }

  /* 이 달 아직 유예 기간 안인가 (미납중 / 미납 구분) */
  function inGraceWindow(elapsed, rule) {
    var r = normRule(rule);
    var e = Number(elapsed);
    if (!isFinite(e)) e = 0;
    return (Math.round(e) + 1) <= r.graceDay;
  }

  /* ---------- 한 달치 정산 ---------- */

  function buildYear(input) {
    input = input || {};
    var year = parseInt(input.year, 10);
    if (!isFinite(year) || year < 1900) year = (new Date()).getFullYear();
    var startMonth = clampMonth(input.startMonth, 1);
    var fee = num(input.fee, 20000);
    var unit = num(input.unit, 10000);
    var baseCarry = num(input.baseCarry, 0);
    var ref = parseISO(input.refDate) || parseISO(todayISO());
    var refDayNum = dayNum(ref.y, ref.m, ref.d);
    var members = (input.members && input.members.length) ? input.members : defaultMembers();
    var memberFees = Array.isArray(input.memberFees) ? input.memberFees : [];
    var payments = input.payments || {};
    var expenses = input.expenses || [];
    var txns = input.txns || [];
    var rule = normRule(input.rule);
    /* 시작 전 해(기준 연도보다 앞선 해) — 12월만 기록용으로 열고 벌금은 매기지 않는다.
       2026년 12월 입금을 기록해 2027년 기초 이월로 넘기기 위한 것이다. */
    var preStart = !!input.preStart;

    /* 지출을 월별로 모은다 (그 해 · 집계 시작 월 이후만) */
    var expByMonth = {};
    var expCount = {};
    var preStartExp = { count: 0, sum: 0 };
    for (var e = 0; e < expenses.length; e++) {
      var p = parseISO(expenses[e].date);
      if (!p || p.y !== year) continue;
      if (p.m < startMonth) {
        preStartExp.count++;
        preStartExp.sum += num(expenses[e].amount, 0);
        continue;
      }
      expByMonth[p.m] = (expByMonth[p.m] || 0) + num(expenses[e].amount, 0);
      expCount[p.m] = (expCount[p.m] || 0) + 1;
    }

    /* 개인별 입출금 원장(moim_transactions)을 (연·월·회원) 묶음으로 모은다.
       입금이 여러 건이면 합계와 가장 늦은 입금일이 그 달 회비 정산에 들어간다. */
    var txnIn = {};          /* 'y_m_idx' → { sum, maxDay, count, days } */
    var txnOutByMonth = {};  /* m → { sum, count } */
    var preStartOut = { count: 0, sum: 0 };
    for (var tx = 0; tx < txns.length; tx++) {
      var t = txns[tx];
      if (!t) continue;
      var tp = parseISO(t.date);
      if (!tp || tp.y !== year) continue;
      var tk = Math.max(0, Math.round(num(t.amount, 0)));
      if (t.kind === 'out') {
        if (tp.m < startMonth) { preStartOut.count++; preStartOut.sum += tk; preStartExp.count++; preStartExp.sum += tk; continue; }
        var ob0 = txnOutByMonth[tp.m] || (txnOutByMonth[tp.m] = { sum: 0, count: 0 });
        ob0.sum += tk;
        ob0.count++;
        continue;
      }
      if (tp.m < startMonth) continue;            /* 시작 전 입금은 정산에 들어가지 않는다 */
      var ti = (t.memberIdx === null || t.memberIdx === undefined) ? -1 : Math.round(num(t.memberIdx, -1));
      if (ti < 0 || ti >= members.length) continue; /* 모임 공통 입금은 회비 정산 대상이 아니다 */
      var gk = payKey(year, tp.m, ti);
      var g = txnIn[gk] || (txnIn[gk] = { sum: 0, maxDay: 0, count: 0, days: [] });
      g.sum += tk;
      g.count++;
      if (tp.d > g.maxDay) g.maxDay = tp.d;
      g.days.push(tp.d);
    }
    Object.keys(txnIn).forEach(function (k) { txnIn[k].days.sort(function (a, b) { return a - b; }); });

    var months = [];
    var carry = baseCarry;

    for (var m = 1; m <= 12; m++) {
      var elapsed = refDayNum - dayNum(year, m, 1);
      var excluded = m < startMonth;
      var rows = [];
      var feeIn = 0, penIn = 0, unpaidCount = 0, unpaidSum = 0, penAccrued = 0, billed = 0, exemptCount = 0;

      for (var i = 0; i < members.length; i++) {
        var pay = payments[payKey(year, m, i)] || null;
        /* 이 회원의 월 회비 (개별 회비가 있으면 그 금액) */
        var mFee = memberFeeAt(memberFees, i, fee);
        var payDay = null;
        if (pay && pay.d !== null && pay.d !== undefined && pay.d !== '') {
          var dd = Number(pay.d);
          if (isFinite(dd) && dd >= 1 && dd <= 31) payDay = Math.round(dd);
        }
        /* 원장에 입금 건이 있으면 합계·가장 늦은 입금일이 이긴다 */
        var grp = txnIn[payKey(year, m, i)] || null;
        var derived = !!(grp && grp.count);
        var day = derived ? grp.maxDay : payDay;
        /* 관리자가 그 달을 '면제(미납 아님)'로 표시했는가 — 회비·벌금을 청구하지 않는다 */
        var exempt = !!(pay && (pay.e || pay.exempt));
        var noCharge = excluded || preStart || exempt;
        var units = noCharge ? 0 : penaltyUnits(day, elapsed, rule);
        var penalty = units * unit;
        var total = noCharge ? 0 : mFee + penalty;
        /* 청구하지 않는 달(시작 전 해·면제)은 입금일만 적혔으면 회비만큼 들어온 것으로 본다 */
        var autoPaid = (day === null) ? 0 : ((preStart || exempt) ? mFee : total);
        var actual;
        if (excluded || day === null) actual = 0;
        else if (derived) actual = Math.max(0, grp.sum);
        else actual = (pay && pay.a !== null && pay.a !== undefined && pay.a !== '')
          ? Math.max(0, num(pay.a, 0))
          : autoPaid;
        var unpaid = (noCharge || elapsed < 0) ? 0 : Math.max(0, total - actual);
        var feeRecv = excluded ? 0 : ((preStart || exempt) ? actual : Math.min(actual, mFee));
        var penRecv = (excluded || preStart || exempt) ? 0 : Math.min(penalty, Math.max(0, actual - mFee));

        var status;
        if (excluded) status = 'excluded';
        else if (exempt) status = 'exempt';                          /* 관리자가 면제로 표시 */
        else if (elapsed < 0) status = 'planned';
        else if (preStart) status = (actual > 0) ? 'ontime' : 'excluded';   /* 시작 전 해: 청구 없음 · 입금만 기록 */
        else if (day === null) status = (inGraceWindow(elapsed, rule) ? 'unpaid_soon' : 'unpaid');
        else if (actual < total) status = 'partial';
        else status = penaltyStage(day, elapsed, rule);

        if (status === 'ontime' || status === 'grace' || status === 'late' || status === 'partial') {
          if (unpaid > 0) { unpaidCount++; unpaidSum += unpaid; }
        } else if (status === 'unpaid' || status === 'unpaid_soon') {
          unpaidCount++; unpaidSum += unpaid;
        }
        if (status === 'exempt') exemptCount++;
        feeIn += feeRecv; penIn += penRecv;
        if (!excluded) { penAccrued += penalty; billed += total; }

        rows.push({
          index: i,
          name: members[i],
          month: m,
          day: day,
          units: units,
          penalty: penalty,
          fee: noCharge ? 0 : mFee,
          baseFee: fee,
          total: total,
          actual: actual,
          unpaid: unpaid,
          feeRecv: feeRecv,
          penRecv: penRecv,
          status: status,
          statusLabel: STATUS[status].label,
          preStart: preStart,
          exempt: exempt,
          stdFee: fee,
          elapsed: elapsed,
          manualAmount: derived || !!(pay && pay.a !== null && pay.a !== undefined && pay.a !== ''),
          derived: derived,
          txnCount: derived ? grp.count : 0,
          txnSum: derived ? grp.sum : 0,
          txnDays: derived ? grp.days.slice() : [],
          payDay: payDay
        });
      }

      var expCommon = expByMonth[m] || 0;
      var outGrp = txnOutByMonth[m] || null;
      var expPersonal = outGrp ? outGrp.sum : 0;
      var exp = expCommon + expPersonal;
      var carryIn = carry;
      var carryOut = carryIn + feeIn + penIn - exp;
      var state = excluded ? 'excluded' : (elapsed < 0 ? 'planned' : 'active');

      months.push({
        month: m,
        state: state,
        elapsed: elapsed,
        rows: rows,
        feeIn: feeIn,
        penIn: penIn,
        exp: exp,
        expCount: (expCount[m] || 0) + (outGrp ? outGrp.count : 0),
        expCommon: expCommon,
        expCommonCount: expCount[m] || 0,
        expPersonal: expPersonal,
        expPersonalCount: outGrp ? outGrp.count : 0,
        carryIn: carryIn,
        carryOut: carryOut,
        unpaidCount: unpaidCount,
        unpaidSum: unpaidSum,
        exemptCount: exemptCount,
        penAccrued: penAccrued,
        billed: billed,
        /* 시작 전 해(기록용 달)·면제는 '납부 인원'을 실제 입금이 있는 사람으로 센다 */
        paidCount: (preStart || exemptCount > 0)
          ? rows.filter(function (row) { return row.actual > 0; }).length
          : rows.length - unpaidCount
      });
      carry = carryOut;
    }

    var focusMonth;
    if (year === ref.y) focusMonth = ref.m;
    else if (year < ref.y) focusMonth = 12;
    else focusMonth = startMonth;
    if (focusMonth < 1) focusMonth = 1;
    if (focusMonth > 12) focusMonth = 12;

    var totalFee = 0, totalPen = 0, totalExp = 0, totalAccrued = 0;
    for (var k = 0; k < months.length; k++) {
      if (months[k].state === 'excluded') continue;
      totalFee += months[k].feeIn;
      totalPen += months[k].penIn;
      totalExp += months[k].exp;
      totalAccrued += months[k].penAccrued;
    }

    return {
      year: year,
      startMonth: startMonth,
      fee: fee,
      unit: unit,
      rule: rule,
      title: String(input.title || ''),
      baseCarry: baseCarry,
      preStart: preStart,
      refDate: ref.y + '-' + pad2(ref.m) + '-' + pad2(ref.d),
      ref: ref,
      refYear: ref.y,
      preStartExp: preStartExp,
      preStartOut: preStartOut,
      members: members,
      memberFees: memberFees.slice(),
      focusMonth: focusMonth,
      months: months,
      yearEnd: months[11].carryOut,
      currentBalance: months[focusMonth - 1].carryOut,
      currentCarryIn: months[focusMonth - 1].carryIn,
      totals: { feeIn: totalFee, penIn: totalPen, exp: totalExp, penAccrued: totalAccrued }
    };
  }

  function defaultMembers() {
    var a = [];
    for (var i = 0; i < 8; i++) a.push('회원 ' + (i + 1));
    return a;
  }

  /* ============================================================
     연도 구분 · 연도별 보기

     장부는 기준 연도(input.year)부터 이어진다. 보기 연도(viewYear)가
     기준 연도보다 뒤면 해마다 12월 말 잔액을 다음 해 기초 이월로 넘겨
     연쇄로 계산하고, 앞이면 그 해 기록만 따로 본다.
     모두 저장소와 무관한 순수 함수다.
     ============================================================ */

  var YEAR_MIN = 1900;
  var YEAR_MAX = 2200;
  var YEAR_SPAN_MAX = 60;      /* 연쇄 계산 안전 한도 (이보다 멀면 그 해까지만) */

  function okYear(y) {
    y = parseInt(y, 10);
    return (isFinite(y) && y >= YEAR_MIN && y <= YEAR_MAX) ? y : null;
  }

  /* 화면에 칩으로 보여 줄 연도 목록 (중복 없이 오름차순)
     · 기준 연도 · 추가한 연도 · 보기 연도 · 오늘 연도 · 기준 연도 + 1
     · 납부/지출/입출금 원장에 실제로 기록이 있는 해 */
  function collectYears(input) {
    input = input || {};
    var seen = {};
    function add(y) { var v = okYear(y); if (v !== null) seen[v] = true; }

    add(input.year);
    add(input.viewYear);
    (input.extraYears || []).forEach(add);
    (input.years || []).forEach(add);
    var ty = parseInt(String(input.today || todayISO()).slice(0, 4), 10);
    add(ty);
    var base = okYear(input.year);
    add(base === null ? null : base + 1);

    Object.keys(input.payments || {}).forEach(function (k) {
      var m = /^(\d{4})_/.exec(String(k));
      if (m) add(+m[1]);
    });
    (input.expenses || []).forEach(function (x) {
      var p = parseISO(x && x.date);
      if (p) add(p.y);
    });
    (input.txns || []).forEach(function (t) {
      var p = parseISO(t && t.date);
      if (p) add(p.y);
    });

    return Object.keys(seen).map(Number).sort(function (a, b) { return a - b; });
  }

  /* 보기 연도의 장부를 만든다 (기준 연도 → 보기 연도 연쇄 이월)

     기준 연도(장부 시작)보다 앞선 해에 기록이 있거나 extraYears 에 들어 있으면
     그 해부터 이어서 계산한다. 예) 2027년 1월 시작 장부에서 2026년 12월에 들어온
     회비는 2026년 12월 탭에 기록되고, 2026년 말 잔액이 2027년 기초 이월이 된다.
     시작 전 해는 12월만 열어 두고(기록용) 벌금은 매기지 않는다(preStart). */
  function buildYearForView(input, viewYear) {
    input = input || {};
    var base = okYear(input.year);
    if (base === null) base = (new Date()).getFullYear();
    var target = okYear(viewYear);
    if (target === null) target = base;

    /* 기준 연도보다 앞선 해 찾기 (extraYears · 기록이 있는 해) */
    var first = base;
    function noteYear(y) {
      var v = okYear(y);
      if (v !== null && v < base && v < first) first = v;
    }
    (input.extraYears || []).forEach(noteYear);
    (input.years || []).forEach(noteYear);
    Object.keys(input.payments || {}).forEach(function (k) {
      var m = /^(\d{4})_/.exec(String(k));
      if (m) noteYear(+m[1]);
    });
    (input.expenses || []).forEach(function (x) { var p = parseISO(x && x.date); if (p) noteYear(p.y); });
    (input.txns || []).forEach(function (t) { var p = parseISO(t && t.date); if (p) noteYear(p.y); });

    if (target === base && first === base) return buildYear(input);

    /* 이어 계산할 수 있는 가장 이른 해보다 더 과거: 그 해 기록만 따로 본다 */
    if (target < first) {
      return buildYear(assign({}, input, { year: target, startMonth: 1, baseCarry: 0 }));
    }

    /* start(가장 이른 해) → target 으로 해마다 12월 말 잔액을 다음 해로 넘긴다 */
    var from = Math.min(first, target);
    var carry = num(input.baseCarry, 0);
    var view = null;
    var guard = 0;
    for (var y = from; y <= target && guard < YEAR_SPAN_MAX; y++) {
      view = buildYear(assign({}, input, {
        year: y,
        startMonth: y < base ? 12 : (y === base ? clampMonth(input.startMonth, 1) : 1),
        baseCarry: carry,
        preStart: y < base
      }));
      carry = view.yearEnd;
      guard++;
    }
    return view || buildYear(input);
  }

  /* 오래된 브라우저에서도 도는 작은 Object.assign */
  function assign(target) {
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) continue;
      for (var k in src) { if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k]; }
    }
    return target;
  }

  /* ---------- 단톡방 공지 문구 ---------- */

  function buildNotice(view, m) {
    var mon = view.months[m - 1];
    var out = [];
    var head = '📌 ' + view.year + '년 ' + m + '월 모임 회비';
    if (mon.state === 'excluded') head += ' (집계 제외)';
    if (mon.state === 'planned') head += ' (아직 시작 전)';
    out.push(head);
    out.push('');

    if (mon.state === 'excluded') {
      out.push('· 집계 시작 월(' + view.startMonth + '월)보다 앞선 달이라 집계에서 빠집니다.');
      return out.join('\n');
    }
    if (mon.state === 'planned') {
      out.push('· 아직 시작하지 않은 달이에요. (기준일 ' + view.refDate + ')');
      return out.join('\n');
    }

    var paid = [], partial = [], unpaid = [], exempt = [];
    mon.rows.forEach(function (r) {
      if (r.status === 'excluded') return;                       /* 집계 제외 · 시작 전 해 기록용 */
      if (r.status === 'ontime' || r.status === 'grace' || r.status === 'late') paid.push(r);
      else if (r.status === 'partial') partial.push(r);
      else if (r.status === 'exempt') exempt.push(r);            /* 면제 — 미납으로 세지 않는다 */
      else unpaid.push(r);
    });

    out.push('· 회비 ' + fmt(view.fee) + '원 · ' + ruleText(view.rule).due);
    out.push('· 대상 ' + (mon.rows.length - exempt.length) + '명 · 납부 ' + paid.length + '명 / 미납 ' + unpaid.length + '명' +
      (partial.length ? ' · 일부납 ' + partial.length + '명' : '') +
      (exempt.length ? ' · 면제 ' + exempt.length + '명' : ''));
    out.push('· 수입 ' + fmt(mon.feeIn + mon.penIn) + '원 (회비 ' + fmt(mon.feeIn) + ' + 벌금 ' + fmt(mon.penIn) + ')');
    out.push('· 지출 ' + fmt(mon.exp) + '원 → 잔액 ' + fmt(mon.carryOut) + '원');
    out.push('');

    if (paid.length) {
      out.push('✅ 납부 완료 ' + paid.length + '명');
      out.push(paid.map(function (r) {
        var mark = r.status === 'grace' ? '·유예' : '';
        return r.name + ' (' + r.day + '일' + mark + ')';
      }).join(' · '));
      out.push('');
    }
    if (partial.length) {
      out.push('🟠 일부 납부 ' + partial.length + '명');
      out.push(partial.map(function (r) {
        return r.name + ' (' + fmt(r.actual) + '/' + fmt(r.total) + '원)';
      }).join(' · '));
      out.push('');
    }
    if (exempt.length) {
      out.push('⚪ 면제 ' + exempt.length + '명 (미납 아님)');
      out.push(exempt.map(function (r) { return r.name; }).join(' · '));
      out.push('');
    }
    if (unpaid.length) {
      out.push('⏳ 미납 ' + unpaid.length + '명 · ' + fmt(mon.unpaidSum) + '원');
      out.push(unpaid.map(function (r) {
        if (r.status === 'unpaid_soon') return r.name + ' (미납중)';
        return r.name + ' (벌금 ' + fmt(r.penalty) + '원)';
      }).join(' · '));
      out.push('');
    }

    out.push('※ ' + fmtDateKorean(view.refDate) + ' 기준');
    var rt = ruleText(view.rule);
    if (unpaid.length && rt.tierDays) out.push('미납 벌금은 ' + rt.tierDays + '이 되면 ' + fmt(view.unit) + '원씩 늘어납니다.');
    if (unpaid.length) out.push('납부하시면 입금일을 알려 주세요!');
    return out.join('\n').replace(/\n+$/, '');
  }

  /* ============================================================
     문자(SMS) 문구 — 관리자가 [📱 문자 발송]에서 미리보기로 고친다.
       kind 'unpaid' : 미납자 전체에게 보내는 같은 문구
       kind 'person' : 한 사람에게 보내는 문구 (shortage 포함)
       kind 'notice' : 공지 (공지 제목·본문)
       kind 'digest' : 이 달 회비 안내 (단톡방 공지와 같은 글)
     ============================================================ */
  function smsText(opts) {
    opts = opts || {};
    var title = String(opts.title || '모임 회비');
    var v = opts.view || null;
    var month = Math.round(num(opts.month, v ? v.focusMonth : 0));
    var kind = opts.kind || 'unpaid';
    var head = '[' + title + ']' + (v && month >= 1 ? ' ' + v.year + '년 ' + month + '월 회비' : '');

    if (kind === 'notice') {
      var nt = String(opts.noticeTitle || '').trim();
      var nb = String(opts.noticeBody || '').trim();
      return (nt ? nt + '\n' : '') + nb;
    }
    if (kind === 'digest') return v ? buildNotice(v, month) : head;
    if (kind === 'person') {
      var who = String(opts.name || '').trim();
      return head + '\n' + (who ? who + '님 ' : '') + fmt(opts.shortage) + '원이 아직 부족해요.' +
        '\n납부하시면 입금일을 알려 주세요. 감사합니다!';
    }
    return head + '\n아직 회비가 들어오지 않았어요.' +
      '\n납부하시면 입금일을 알려 주세요. 감사합니다!';
  }

  /* 이 달 미납/일부납 회원 중 전화번호가 있는 사람 (문자 발송 대상) */
  function smsTargets(view, month, phones) {
    var mon = view && view.months ? view.months[Math.round(num(month, view.focusMonth)) - 1] : null;
    var out = [];
    if (!mon || mon.state !== 'active') return out;
    mon.rows.forEach(function (r) {
      if (!(r.unpaid > 0)) return;
      var ph = phones ? phones[r.index] : '';
      if (!ph) return;
      out.push({ index: r.index, name: r.name, phone: ph, shortage: r.unpaid });
    });
    return out;
  }

  function fmtDateKorean(iso) {
    var p = parseISO(iso);
    if (!p) return iso || '';
    return p.m + '월 ' + p.d + '일';
  }

  /* ---------- 자동 문자 날짜 ----------
     기본 규칙(기한 5일 · 유예 없음 · 연체 6/15/22/29일)이면
       1일(입금날) · 5일(입금 마지막 날) · 6일·15일·22일·29일(벌금 1~4단위)
     규칙을 바꾸면 그 기한·구간 날짜로 바뀐다. */

  var SMS_DAYS_DEFAULT = [1, 5, 6, 15, 22, 29];

  function wonShort(n) {
    var v = Math.round(num(n, 0));
    if (v >= 10000 && v % 10000 === 0) return (v / 10000) + '만 원';
    return fmt(v) + '원';
  }

  function smsSchedule(rule, unit) {
    var r = normRule(rule);
    var u = Math.max(0, num(unit, 10000));
    var days = [1, r.dueDay];
    r.tiers.forEach(function (t) { days.push(t.fromDay); });
    days.sort(function (a, b) { return a - b; });
    var out = [];
    for (var i = 0; i < days.length; i++) {
      var d = Math.round(days[i]);
      if (!(d >= 1 && d <= 31) || out.some(function (x) { return x.day === d; })) continue;
      var units = d > r.dueDay ? penaltyUnits(d, 999, r) : 0;
      var label;
      if (d === 1) label = '입금날';
      else if (d === r.dueDay) label = '입금 마지막 날';
      else if (units > 0) label = '벌금 ' + wonShort(units * u);
      else label = '회비 안내';
      out.push({ day: d, units: units, label: label });
    }
    return out;
  }

  function smsScheduleDays(rule) {
    return smsSchedule(rule, 10000).map(function (x) { return x.day; });
  }

  function smsScheduleText(rule, unit) {
    return smsSchedule(rule, unit).map(function (x) {
      return x.day + '일(' + x.label + ')';
    }).join(' · ');
  }

  /* ---------- CSV ---------- */

  function csvCell(v) {
    var s = (v === null || v === undefined) ? '' : String(v);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function summaryCsv(view) {
    var lines = [];
    lines.push(['월', '전월 이월금', '회비 수입', '벌금 수입', '지출', '월말 잔액', '미납 인원', '미납액 합계'].join(','));
    var tF = 0, tP = 0, tE = 0;
    view.months.forEach(function (mon) {
      lines.push([
        mon.month + '월',
        Math.round(mon.carryIn),
        Math.round(mon.feeIn),
        Math.round(mon.penIn),
        Math.round(mon.exp),
        Math.round(mon.carryOut),
        mon.unpaidCount,
        Math.round(mon.unpaidSum)
      ].map(csvCell).join(','));
      tF += mon.feeIn; tP += mon.penIn; tE += mon.exp;
    });
    lines.push(['연간 합계', Math.round(view.baseCarry), Math.round(tF), Math.round(tP), Math.round(tE), Math.round(view.yearEnd), '', ''].map(csvCell).join(','));
    return lines.join('\r\n');
  }

  function expenseCsv(view, expenses) {
    var lines = [['날짜', '월', '사용 내용', '금액', '결제수단', '비고'].join(',')];
    sortExpenses(expenses).filter(function (x) {
      var p = parseISO(x.date);
      return p && p.y === view.year;
    }).forEach(function (x) {
      var p = parseISO(x.date);
      lines.push([x.date, (p ? p.m : ''), x.desc || '', Math.round(num(x.amount, 0)), x.method || '', x.memo || ''].map(csvCell).join(','));
    });
    return lines.join('\r\n');
  }

  function paymentCsv(view) {
    var lines = [['월', '이름', '입금일', '회비', '벌금', '납부 합계', '실제 입금액', '미납액', '상태'].join(',')];
    view.months.forEach(function (mon) {
      mon.rows.forEach(function (r) {
        lines.push([mon.month + '월', r.name, r.day === null ? '' : r.day, r.fee, r.penalty, r.total, r.actual, r.unpaid, r.statusLabel].map(csvCell).join(','));
      });
    });
    return lines.join('\r\n');
  }

  function sortExpenses(list) {
    return (list || []).slice().sort(function (a, b) {
      var da = parseISO(a.date), db = parseISO(b.date);
      var va = da ? dayNum(da.y, da.m, da.d) : -999999;
      var vb = db ? dayNum(db.y, db.m, db.d) : -999999;
      if (va !== vb) return vb - va;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });
  }

  /* ============================================================
     개인별 입출금 원장 (월별)

     buildYear 의 회비 정산 위에 moim_transactions(입출금) · moim_expenses(지출)를
     회원·월 단위로 붙여, 화면이 그대로 그릴 수 있는 모양으로 만든다.
     · 입금 : 그 달 그 회원의 모든 입금 건 (여러 건이면 여러 줄)
     · 출금 : 원장에 따로 적힌 회원 출금(out) 건
     · 지출 : 그 회원에게 붙은 지출(moim_expenses.member_idx)
     · 모임 공통 지출도 그 달 확인용으로 함께 담는다(공통이라 개인 합계에는 안 들어간다)
     ============================================================ */

  function memberLedger(view, opts) {
    opts = opts || {};
    var txns = opts.txns || [];
    var expenses = opts.expenses || [];
    var year = view.year;
    var n = (view.members || []).length;
    var i;

    function padIso(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }

    var txnByKey = {};       /* '월_회원' → { in: [], out: [] } */
    function bucket(mo, idx, make) {
      var k = mo + '_' + idx;
      if (!txnByKey[k] && make) txnByKey[k] = { in: [], out: [] };
      return txnByKey[k] || null;
    }

    for (i = 0; i < txns.length; i++) {
      var t = txns[i];
      if (!t) continue;
      var tp = parseISO(t.date);
      if (!tp || tp.y !== year) continue;
      if (t.memberIdx === null || t.memberIdx === undefined) continue;
      var idx = Math.round(num(t.memberIdx, -1));
      if (idx < 0 || idx >= n) continue;
      var bk = bucket(tp.m, idx, true);
      var item = {
        id: String(t.id || ''),
        date: padIso(tp.y, tp.m, tp.d), year: tp.y, month: tp.m, day: tp.d,
        memberIdx: idx,
        kind: t.kind === 'out' ? 'out' : 'in',
        category: String(t.category || (t.kind === 'out' ? '지출' : '회비')),
        description: String(t.description || ''),
        amount: Math.max(0, Math.round(num(t.amount, 0))),
        source: String(t.source || 'manual'),
        memo: String(t.memo || ''),
        synthetic: false
      };
      if (item.kind === 'out') bk.out.push(item); else bk.in.push(item);
    }

    var expByKey = {};       /* '월_회원' → [지출] */
    var commonExp = {};      /* 월 → [모임 공통 지출] */
    for (i = 0; i < expenses.length; i++) {
      var x = expenses[i];
      if (!x) continue;
      var xp = parseISO(x.date);
      if (!xp || xp.y !== year) continue;
      var eidx = (x.memberIdx === null || x.memberIdx === undefined) ? null : Math.round(num(x.memberIdx, -1));
      var ex = {
        id: String(x.id || ''),
        date: padIso(xp.y, xp.m, xp.d), month: xp.m, day: xp.d,
        memberIdx: eidx,
        description: String(x.desc || ''),
        amount: Math.max(0, Math.round(num(x.amount, 0))),
        method: String(x.method || ''),
        memo: String(x.memo || '')
      };
      if (eidx !== null && eidx >= 0 && eidx < n) {
        var ek = xp.m + '_' + eidx;
        if (!expByKey[ek]) expByKey[ek] = [];
        expByKey[ek].push(ex);
      } else {
        ex.memberIdx = null;
        if (!commonExp[xp.m]) commonExp[xp.m] = [];
        commonExp[xp.m].push(ex);
      }
    }

    function byDate(a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    }

    var out = [];
    for (var mi = 0; mi < n; mi++) {
      var months = [];
      var tot = {
        inSum: 0, outSum: 0, expSum: 0, unpaidCount: 0, unpaidSum: 0,
        paidMonths: 0, lateMonths: 0, graceMonths: 0, partialMonths: 0,
        unpaidMonths: 0, soonMonths: 0, plannedMonths: 0, excludedMonths: 0, exemptMonths: 0,
        inCount: 0, outCount: 0, expCount: 0, billed: 0, penalty: 0, net: 0
      };
      for (var m = 1; m <= 12; m++) {
        var mon = view.months[m - 1];
        var row = mon.rows[mi];
        var b2 = bucket(m, mi, false) || { in: [], out: [] };
        var inList = b2.in.slice().sort(byDate);
        var outList = b2.out.slice().sort(byDate);
        var expList = (expByKey[m + '_' + mi] || []).slice().sort(byDate);
        var comList = (commonExp[m] || []).slice().sort(byDate);

        /* 옛 방식(월별 회비 표)으로만 적힌 입금도 한 줄로 보여 준다 */
        if (!inList.length && row && !row.derived && row.day !== null && row.actual > 0) {
          inList.push({
            id: '', date: padIso(year, m, row.day), year: year, month: m, day: row.day,
            memberIdx: mi, kind: 'in', category: '회비',
            description: '월별 회비에 기록된 입금', amount: row.actual,
            source: 'payment', memo: '', synthetic: true
          });
        }

        var inSum = 0, outSum = 0, expSum = 0;
        inList.forEach(function (t2) { inSum += t2.amount; });
        outList.forEach(function (t2) { outSum += t2.amount; });
        expList.forEach(function (x2) { expSum += x2.amount; });

        var entry = {
          month: m,
          state: mon.state,
          status: row ? row.status : (mon.state === 'excluded' ? 'excluded' : 'planned'),
          statusLabel: row ? row.statusLabel : (mon.state === 'excluded' ? '제외' : '예정'),
          excluded: mon.state === 'excluded',
          planned: mon.state === 'planned',
          exempt: !!(row && row.exempt),
          fee: row ? row.fee : 0,
          penalty: row ? row.penalty : 0,
          total: row ? row.total : 0,
          actual: row ? row.actual : 0,
          unpaid: row ? row.unpaid : 0,
          day: row ? row.day : null,
          derived: !!(row && row.derived),
          txnCount: row ? row.txnCount : 0,
          inSum: inSum,
          outSum: outSum,
          expSum: expSum,
          inList: inList,
          outList: outList,
          expList: expList,
          commonExpenses: comList,
          carryOut: mon.carryOut
        };
        months.push(entry);

        if (!entry.excluded) {
          tot.inSum += inSum;
          tot.outSum += outSum;
          tot.expSum += expSum;
          tot.inCount += inList.length;
          tot.outCount += outList.length;
          tot.expCount += expList.length;
          tot.billed += entry.total;
          tot.penalty += entry.penalty;
          if (entry.unpaid > 0) { tot.unpaidCount++; tot.unpaidSum += entry.unpaid; }
          if (entry.status === 'ontime') tot.paidMonths++;
          else if (entry.status === 'grace') { tot.paidMonths++; tot.graceMonths++; }
          else if (entry.status === 'late') { tot.paidMonths++; tot.lateMonths++; }
          else if (entry.status === 'partial') { tot.partialMonths++; tot.unpaidMonths++; }
          else if (entry.status === 'unpaid') tot.unpaidMonths++;
          else if (entry.status === 'unpaid_soon') { tot.unpaidMonths++; tot.soonMonths++; }
          else if (entry.status === 'planned') tot.plannedMonths++;
          else if (entry.status === 'exempt') tot.exemptMonths++;
        } else {
          tot.excludedMonths++;
        }
      }
      tot.net = tot.inSum - tot.outSum - tot.expSum;
      out.push({ index: mi, name: (view.members || [])[mi], months: months, totals: tot });
    }
    return { year: year, startMonth: view.startMonth, members: out };
  }

  /* ---------- 같은 달 여러 건 입금을 함께 고치는 도구 ----------
     월별 회비 탭에서 입금일·입금액을 바꾸면 원장의 입금 건도 함께 맞춘다. */

  function depositList(list) {
    return (list || []).filter(function (t) { return t && t.kind !== 'out' && !t.synthetic; });
  }

  /* 입금일을 옮긴다: 가장 늦은 건의 날짜를 target 으로, 나머지는 같은 간격만큼 함께 */
  function shiftDeposits(list, targetDay, year, month) {
    var items = depositList(list).slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    });
    var out = [];
    if (!items.length) return out;
    var dim = daysInMonth(year || 2000, month || 1);
    var curMax = 0;
    items.forEach(function (t) { var p = parseISO(t.date); if (p && p.d > curMax) curMax = p.d; });
    var target = Math.round(num(targetDay, 0));
    if (!(target >= 1)) return out;
    if (target > dim) target = dim;
    var delta = target - curMax;
    items.forEach(function (t) {
      var p = parseISO(t.date);
      if (!p) return;
      var nd = Math.min(dim, Math.max(1, p.d + delta));
      if (nd === p.d) return;
      out.push({ id: String(t.id || ''), date: year + '-' + pad2(month) + '-' + pad2(nd), day: nd });
    });
    return out;
  }

  /* 입금 합계를 target 에 맞춘다 (가장 늦은 건부터 늘리고, 줄일 때는 늦은 건부터 깎아 지운다) */
  function setDepositTotal(list, target) {
    var items = depositList(list).slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    });
    var out = { updates: [], deletes: [], total: 0, truncated: false };
    if (!items.length) return out;
    var want = Math.max(0, Math.round(num(target, 0)));
    var sum = 0;
    items.forEach(function (t) { sum += Math.max(0, Math.round(num(t.amount, 0))); });
    var diff = want - sum;
    var left = 0;
    if (diff > 0) {
      var last = items[items.length - 1];
      out.updates.push({ id: String(last.id || ''), amount: Math.round(num(last.amount, 0)) + diff });
    } else if (diff < 0) {
      var need = -diff;
      for (var i = items.length - 1; i >= 0 && need > 0; i--) {
        var cur = Math.max(0, Math.round(num(items[i].amount, 0)));
        var cut = Math.min(cur, need);
        need -= cut;
        var rest = cur - cut;
        if (rest <= 0) out.deletes.push(String(items[i].id || ''));
        else out.updates.push({ id: String(items[i].id || ''), amount: rest });
      }
      left = need;
    }
    out.truncated = left > 0;
    out.total = want - left;
    return out;
  }

  function newTxnId() {
    return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* ---------- 백업 ---------- */

  function backupObject(settings, members, payments, expenses, savedAt, txns, memberFees) {
    return {
      app: 'moim-dues',
      version: 2,
      savedAt: savedAt || new Date().toISOString(),
      settings: {
        year: settings.year,
        startMonth: settings.startMonth,
        baseCarry: settings.baseCarry,
        fee: settings.fee,
        unit: settings.unit,
        refDate: settings.refDate
      },
      members: members.slice(),
      memberFees: (memberFees || []).slice(),
      payments: (function () {
        var out = {};
        Object.keys(payments || {}).forEach(function (k) {
          var v = payments[k] || {};
          out[k] = { d: (v.d === undefined ? null : v.d), a: (v.a === undefined ? null : v.a), e: !!v.e };
        });
        return out;
      }()),
      expenses: expenses.slice(),
      transactions: (txns || []).map(function (t) {
        return {
          id: String(t.id || ''), date: String(t.date || ''), year: t.year, month: t.month,
          memberIdx: (t.memberIdx === null || t.memberIdx === undefined) ? null : t.memberIdx,
          kind: t.kind === 'out' ? 'out' : 'in', category: String(t.category || ''),
          description: String(t.description || ''), amount: t.amount,
          source: String(t.source || 'manual'), memo: String(t.memo || '')
        };
      })
    };
  }

  function readBackup(obj) {
    if (!obj || typeof obj !== 'object') throw new Error('JSON 형식이 아니에요');
    var hasAny = obj.settings || obj.members || obj.payments || obj.expenses;
    if (!hasAny) throw new Error('모임회비 백업 파일이 아니에요');
    var st = obj.settings || {};
    var out = {
      settings: {
        year: parseInt(st.year, 10),
        startMonth: clampMonth(st.startMonth, 12),
        baseCarry: num(st.baseCarry, 0),
        fee: num(st.fee, 20000),
        unit: num(st.unit, 10000),
        refDate: parseISO(st.refDate) ? st.refDate : todayISO()
      },
      members: [],
      memberFees: [],
      payments: {},
      expenses: [],
      txns: []
    };
    if (!isFinite(out.settings.year) || out.settings.year < 1900) out.settings.year = (new Date()).getFullYear();
    var ms = Array.isArray(obj.members) ? obj.members : [];
    var mfs = Array.isArray(obj.memberFees) ? obj.memberFees : [];
    for (var i = 0; i < 8; i++) {
      out.members.push(ms[i] ? String(ms[i]) : '회원 ' + (i + 1));
      var mf = mfs[i];
      out.memberFees.push((mf === null || mf === undefined || mf === '') ? null : Math.max(0, num(mf, 0)));
    }
    var ps = obj.payments || {};
    Object.keys(ps).forEach(function (k) {
      if (!/^\d{4}_\d{1,2}_\d{1,2}$/.test(k)) return;
      var v = ps[k] || {};
      var d = (v.d === null || v.d === undefined || v.d === '') ? null : Math.round(num(v.d, 0));
      if (d !== null && (d < 1 || d > 31)) d = null;
      var a = (v.a === null || v.a === undefined || v.a === '') ? null : Math.max(0, num(v.a, 0));
      var e = !!v.e;
      if (d === null && a === null && !e) return;
      out.payments[k] = { d: d, a: a, e: e };
    });
    var xs = Array.isArray(obj.expenses) ? obj.expenses : [];
    xs.forEach(function (x, n) {
      var p = parseISO(x.date);
      if (!p) return;
      out.expenses.push({
        id: String(x.id || ('imp' + n + Date.now())),
        date: x.date,
        desc: String(x.desc || ''),
        amount: Math.max(0, num(x.amount, 0)),
        method: String(x.method || '기타'),
        memo: String(x.memo || ''),
        memberIdx: (x.memberIdx === null || x.memberIdx === undefined) ? null : Math.round(num(x.memberIdx, -1))
      });
    });
    var ts = Array.isArray(obj.transactions) ? obj.transactions : [];
    ts.forEach(function (t, n2) {
      var p = parseISO(t.date);
      if (!p) return;
      var idx = (t.memberIdx === null || t.memberIdx === undefined) ? null : Math.round(num(t.memberIdx, -1));
      if (idx !== null && (idx < 0 || idx >= 8)) idx = null;
      out.txns.push({
        id: String(t.id || ('impt' + n2 + Date.now())),
        date: t.date, year: p.y, month: p.m, memberIdx: idx,
        kind: t.kind === 'out' ? 'out' : 'in',
        category: String(t.category || (t.kind === 'out' ? '지출' : '회비')),
        description: String(t.description || ''),
        amount: Math.max(0, num(t.amount, 0)),
        source: String(t.source || 'manual'),
        memo: String(t.memo || '')
      });
    });
    return out;
  }

  /* ============================================================
     카카오뱅크 거래내역 불러오기 계열 — 파싱 · 회원 매칭
     붙여넣은 글 / CSV · TSV 파일(EUC-KR 포함)에서 날짜 · 금액 ·
     입출금 · 거래 내용을 뽑아 회비 납부와 지출 반영 후보를 만든다.
     화면 · 저장과 무관한 순수 함수만 둔다.
     ============================================================ */

  var KAKAO_MAX = 600;

  /* 파일 바이트 → 글자 (UTF-8 우선, 안 되면 EUC-KR/CP949) */
  function decodeKakaoBytes(bytes) {
    var out = { text: '', encoding: 'utf-8' };
    if (!bytes || !bytes.length) return out;
    var buf = bytes;
    if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
      buf = buf.subarray ? buf.subarray(3) : buf.slice(3);
    }
    try {
      out.text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      out.encoding = 'utf-8';
      return out;
    } catch (e) { /* UTF-8 이 아니다 */ }
    try {
      out.text = new TextDecoder('euc-kr').decode(buf);
      out.encoding = 'euc-kr';
      return out;
    } catch (e2) { /* 엔진이 euc-kr 을 모르면 아래로 */ }
    out.text = new TextDecoder('utf-8').decode(buf);
    out.encoding = 'utf-8';
    return out;
  }

  /* 날짜 하나: 2027.01.05 / 2027-01-05 / 2027/01/05 / 2027.01.05 14:23:10
     27.01.05 / 01.05 / 01/05 / 01.05 14:23 / 2027년 1월 5일 / 20270105 */
  function parseKakaoDate(input) {
    if (input === null || input === undefined) return null;
    var t = String(input).replace(/\u00a0/g, ' ').trim();
    if (!t || !/\d/.test(t)) return null;

    var h = null, mi = null;
    var tm = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(t);
    if (tm) {
      h = +tm[1];
      mi = +tm[2];
      if (h > 23 || mi > 59) { h = null; mi = null; }
      t = t.replace(/\d{1,2}:\d{2}(?::\d{2})?/, ' ');
    }
    var body = t.replace(/\uB144|\uC6D4/g, '.').replace(/\uC77C/g, ' ')
      .replace(/[^0-9.\-\/]/g, '')
      .replace(/\s*([.\-\/])\s*/g, '$1');
    if (!body) return null;

    var y = null, m = null, d = null, mm;
    mm = /^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})$/.exec(body);
    if (mm) { y = +mm[1]; m = +mm[2]; d = +mm[3]; }
    if (!mm) {
      mm = /^(\d{2})[.\-\/](\d{1,2})[.\-\/](\d{1,2})$/.exec(body);
      if (mm) { y = (+mm[1]) < 70 ? 2000 + (+mm[1]) : 1900 + (+mm[1]); m = +mm[2]; d = +mm[3]; }
    }
    if (!mm) {
      mm = /^(\d{1,2})[.\-\/](\d{1,2})$/.exec(body);
      if (mm) { m = +mm[1]; d = +mm[2]; }
    }
    if (!mm) {
      mm = /^(\d{4})(\d{2})(\d{2})$/.exec(body);
      if (mm) { y = +mm[1]; m = +mm[2]; d = +mm[3]; }
    }
    if (!mm) return null;
    if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return null;
    if (y !== null && d > daysInMonth(y, m)) return null;
    return { y: y, m: m, d: d, h: h, mi: mi, hasYear: y !== null };
  }

  /* 금액 하나: 20,000 / +20,000원 / -35,000원 / 입금 20,000 / 출금 35,000 / (35,000) */
  function parseKakaoAmount(input) {
    if (input === null || input === undefined) return null;
    var t = String(input).replace(/\u00a0/g, ' ').trim();
    if (!t || !/\d/.test(t)) return null;
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) return null;          /* 시각 */
    if (/^\d{1,4}\s*[.\-\/]\s*\d{1,2}(\s*[.\-\/]\s*\d{1,2})?(\s+\d{1,2}:\d{2}(:\d{2})?)?$/.test(t)) return null;  /* 날짜 */
    var m = /(\d[\d,]*(?:\.\d+)?)(\s*\uC6D0)?/.exec(t);
    if (!m) return null;
    var raw = m[1];
    var amount = Math.round(Number(String(raw).replace(/,/g, '')));
    if (!isFinite(amount)) return null;

    var dir = null;
    if (/\uC785\uAE08|\uBC1B\uC74C|\uBC1B\uC740|\uB354\uD574|\uB4E4\uC5B4\uC628/.test(t)) dir = 'in';
    else if (/\uCD9C\uAE08|\uBCF4\uB0C4|\uBCF4\uB0B8|\uC9C0\uCD9C|\uACB0\uC81C|\uC778\uCD9C|\uB098\uAC04/.test(t)) dir = 'out';

    var at = t.indexOf(raw);
    var pre = at > 0 ? t.slice(0, at) : '';
    var post = t.slice(at + raw.length);
    var sign = null;
    if (/[-\u2212]\s*$/.test(pre)) sign = 'out';
    else if (/\+\s*$/.test(pre)) sign = 'in';
    else if (/\(\s*$/.test(pre) && /\)\s*$/.test(post)) sign = 'out';
    if (!dir && sign) dir = sign;

    return { amount: amount, dir: dir, sign: !!sign, hasWon: !!m[2] };
  }

  /* 금액 칸으로 볼 만한가 (설명 속 숫자·순번·시각을 걸러낸다) */
  function looksAmountCell(cell) {
    var t = String(cell === null || cell === undefined ? '' : cell).trim();
    if (!t || !/\d/.test(t)) return false;
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) return false;
    if (/^\d{1,4}\s*[.\-\/]\s*\d{1,2}(\s*[.\-\/]\s*\d{1,2})?$/.test(t)) return false;
    if (/\uC6D0/.test(t)) return true;
    if (/\uC785\uAE08|\uCD9C\uAE08|\uBC1B\uC74C|\uBCF4\uB0C4|\uC9C0\uCD9C/.test(t) && /\d/.test(t.replace(/[^\d]/g, ''))) return true;
    if (/^[+\-\u2212]?\s*\d{1,3}(,\d{3})+(\.\d+)?\s*\uC6D0?$/.test(t)) return true;
    if (/^\d{4,}$/.test(t)) return true;
    return false;
  }

  function splitDelimited(line, delim) {
    if (!delim) return line.split(/[\s]+/).filter(function (s) { return s !== ''; });
    var out = [], cur = '', q = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (q) {
        if (ch === '"') {
          if (line.charAt(i + 1) === '"') { cur += '"'; i++; } else q = false;
        } else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out.map(function (s) { return s.trim(); });
  }

  /* 숫자 사이 쉼표(20,000)는 구분자가 아니다 */
  function delimCount(line, d) {
    var s = line.replace(/(\d),(?=\d{3}(\D|$))/g, '$1');
    return s.split(d).length - 1;
  }

  function detectDelimiter(lines) {
    var cands = ['\t', ',', ';', '|'], best = '', bestCount = 0;
    var n = Math.min(lines.length, 20);
    for (var c = 0; c < cands.length; c++) {
      var d = cands[c], hits = 0, total = 0;
      for (var i = 0; i < n; i++) {
        var k = delimCount(lines[i], d);
        if (k > 0) hits++;
        total += k;
      }
      if (hits >= Math.ceil(n * 0.6) && total > bestCount) { best = d; bestCount = total; }
    }
    return best;
  }

  /* 머리글 줄에서 칸 역할 찾기 */
  function kakaoHeaderMap(cells) {
    var map = { date: -1, in: -1, out: -1, amount: -1, dir: -1, balance: -1, desc: [] };
    for (var i = 0; i < cells.length; i++) {
      var k = String(cells[i] || '').replace(/\s+/g, '');
      if (!k) continue;
      if (map.date < 0 && /\uAC70\uB798\uC77C\uC2DC|\uAC70\uB798\uC77C\uC790?|\uC77C\uC2DC|\uB0A0\uC9DC|\uC77C\uC790|\uAC70\uB798\uC2DC\uAC04/.test(k)) map.date = i;
      else if (map.in < 0 && /\uC785\uAE08\uC561/.test(k)) map.in = i;
      else if (map.out < 0 && /\uCD9C\uAE08\uC561/.test(k)) map.out = i;
      else if (map.amount < 0 && /\uAC70\uB798\uAE08\uC561|\uAC70\uB798\uC561|\uAE08\uC561|\uC2B9\uC778\uAE08\uC561/.test(k)) map.amount = i;
      else if (map.dir < 0 && /^(\uAD6C\uBD84|\uAC70\uB798\uAD6C\uBD84|\uC785\uCD9C\uAE08\uAD6C\uBD84|\uC720\uD615|\uC885\uB958)$/.test(k)) map.dir = i;
      else if (map.balance < 0 && /\uC794\uC561/.test(k)) map.balance = i;
      else map.desc.push(i);
    }
    return map;
  }

  function kakaoHasHeader(map) {
    return map.date >= 0 && (map.amount >= 0 || map.in >= 0 || map.out >= 0);
  }

  function isoOfDate(d, fallbackYear) {
    if (!d) return '';
    var y = d.y === null || d.y === undefined ? fallbackYear : d.y;
    var yy = parseInt(y, 10);
    if (!isFinite(yy) || yy < 1900) return '';
    return yy + '-' + pad2(d.m) + '-' + pad2(d.d);
  }

  /* 칸 묶음 하나 → 거래 한 건 */
  function kakaoRowFromCells(cells, year) {
    var out = {
      date: '', time: '', desc: '', amount: null, dir: '',
      hasDate: false, hasAmount: false, days: null, cells: cells
    };
    var dateIdx = -1, dateVal = null, timeIdx = -1;
    for (var i = 0; i < cells.length; i++) {
      var d = parseKakaoDate(cells[i]);
      if (d) { dateVal = d; dateIdx = i; break; }
    }
    if (dateVal) {
      out.days = dateVal;
      out.date = isoOfDate(dateVal, year);
      out.hasDate = !!out.date;
      if (dateVal.h !== null && dateVal.h !== undefined) {
        out.time = pad2(dateVal.h) + ':' + pad2(dateVal.mi || 0);
      }
    }
    for (var j = 0; j < cells.length; j++) {
      if (j === dateIdx) continue;
      if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(cells[j])) {
        if (timeIdx < 0) { timeIdx = j; if (!out.time) out.time = cells[j].slice(0, 5); }
      }
    }

    var cands = [];
    for (var k = 0; k < cells.length; k++) {
      if (k === dateIdx || k === timeIdx || !looksAmountCell(cells[k])) continue;
      var a = parseKakaoAmount(cells[k]);
      if (!a || !(a.amount > 0)) continue;
      var score = (a.dir ? 4 : 0) + (a.sign ? 3 : 0) + (a.hasWon ? 2 : 0);
      cands.push({ i: k, a: a, score: score });
    }
    cands.sort(function (x, y) { return (y.score - x.score) || (x.i - y.i); });
    var pick = cands.length ? cands[0] : null;
    var amtIdx = pick ? pick.i : -1;
    if (pick) {
      out.amount = pick.a.amount;
      out.dir = pick.a.dir || '';
      out.hasAmount = true;
    }

    var lineDir = '';
    for (var s = 0; s < cells.length; s++) {
      if (s === dateIdx || s === timeIdx) continue;
      var t = cells[s];
      if (!t) continue;
      if (/(\uC785\uAE08|\uBC1B\uC74C|\uBC1B\uC740)/.test(t) && !/\d/.test(t)) lineDir = lineDir || 'in';
      else if (/(\uCD9C\uAE08|\uBCF4\uB0C4|\uBCF4\uB0B8|\uC9C0\uCD9C)/.test(t) && !/\d/.test(t)) lineDir = lineDir || 'out';
    }
    if (!out.dir && lineDir) out.dir = lineDir;

    var parts = [];
    for (var p = 0; p < cells.length; p++) {
      if (p === dateIdx || p === amtIdx || p === timeIdx) continue;
      var c = String(cells[p] || '').trim();
      if (!c) continue;
      if (/^[+\-\u2212]?\d[\d,]*(?:\.\d+)?\s*\uC6D0?$/.test(c) && !/\uC6D0/.test(c)) continue;  /* 잔액 같은 숫자 칸 */
      if (/^(\uC785\uAE08|\uCD9C\uAE08|\uC785\uAE08\uC561|\uCD9C\uAE08\uC561|\uBC1B\uC74C|\uBCF4\uB0C4)$/.test(c)) continue;
      parts.push(c);
    }
    out.desc = parts.join(' ').replace(/\s+/g, ' ').trim();
    return out;
  }

  /* 붙여넣은 글 / 파일 내용 → 거래 목록 */
  function parseKakaoText(input, opts) {
    opts = opts || {};
    var text = input === null || input === undefined ? '' : String(input);
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    text = text.replace(/\r\n?/g, '\n');
    var res = { format: 'line', encoding: opts.encoding || 'utf-8', rows: [], notes: [], skipped: 0, header: null };

    /* 카뱅 문자 알림이면 문자 전용 파서로 (CSV·TSV 는 그대로 아래에서) */
    if (kakaoSmsLooks(text) && !detectDelimiter(text.split('\n'))) {
      var sms = parseKakaoSms(text, opts);
      if (sms.rows.length) return sms;
    }

    var raw = [], lines = text.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var L = lines[i].trim();
      if (!L) continue;
      raw.push(L);
      if (raw.length >= KAKAO_MAX) break;
    }
    if (!raw.length) { res.notes.push('\uB0B4\uC5ED\uC774 \uBE44\uC5B4 \uC788\uC5B4\uC694'); return res; }

    var year = parseInt(opts.year, 10);
    if (!isFinite(year) || year < 1900) year = (new Date()).getFullYear();

    var delim = detectDelimiter(raw);
    res.format = delim === '\t' ? 'tsv' : delim ? 'csv' : 'line';

    var map = null, start = 0;
    if (delim) {
      var head = splitDelimited(raw[0], delim);
      var hm = kakaoHeaderMap(head);
      if (kakaoHasHeader(hm)) { map = hm; start = 1; res.header = head; }
    }

    for (var r = start; r < raw.length; r++) {
      var cells = splitDelimited(raw[r], delim);
      var g = kakaoRowFromCells(cells, year);
      var row = {
        k: res.rows.length, raw: raw[r], date: g.date, time: g.time, desc: g.desc,
        amount: g.amount, dir: g.dir, hasDate: g.hasDate, dirGuessed: false
      };
      if (map) {
        if (map.date >= 0) {
          var dd = parseKakaoDate(cells[map.date]);
          if (dd) {
            var iso = isoOfDate(dd, year);
            if (iso) { row.date = iso; row.hasDate = true; }
            if (dd.h !== null && dd.h !== undefined) row.time = pad2(dd.h) + ':' + pad2(dd.mi || 0);
          }
        }
        var inCell = map.in >= 0 ? cells[map.in] : '';
        var outCell = map.out >= 0 ? cells[map.out] : '';
        var inA = inCell && /\d/.test(inCell) ? parseKakaoAmount(inCell) : null;
        var outA = outCell && /\d/.test(outCell) ? parseKakaoAmount(outCell) : null;
        if (inA && inA.amount > 0) { row.amount = inA.amount; row.dir = 'in'; }
        else if (outA && outA.amount > 0) { row.amount = outA.amount; row.dir = 'out'; }
        else if (map.amount >= 0 && /\d/.test(cells[map.amount] || '')) {
          var am = parseKakaoAmount(cells[map.amount]);
          if (am && am.amount > 0) row.amount = am.amount;
          if (am && am.dir) row.dir = am.dir;
        }
        if (map.dir >= 0) {
          var dv = String(cells[map.dir] || '');
          if (/\uC785\uAE08|\uBC1B\uC74C|\uBC1B\uC740/.test(dv)) row.dir = 'in';
          else if (/\uCD9C\uAE08|\uBCF4\uB0C4|\uBCF4\uB0B8|\uC9C0\uCD9C/.test(dv)) row.dir = 'out';
        }
        if (!row.dir) row.dir = g.dir;
        if (map.desc.length) {
          var dparts = [];
          for (var q = 0; q < map.desc.length; q++) {
            var cc = String(cells[map.desc[q]] || '').trim();
            if (cc) dparts.push(cc);
          }
          var dtext = dparts.join(' ').replace(/\s+/g, ' ').trim();
          if (dtext) row.desc = dtext;
        }
      }
      if (row.amount === null || row.amount === undefined || !(row.amount > 0)) {
        res.skipped++;
        continue;
      }
      res.rows.push(row);
    }

    if (!res.rows.length) res.notes.push('\uAC70\uB798 \uB0B4\uC5ED\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC5B4\uC694. \uB0A0\uC9DC\uC640 \uAE08\uC561\uC774 \uD568\uAED8 \uC788\uB294 \uAE00\uC744 \uBD99\uC5EC\uB123\uC73C\uC138\uC694.');
    else if (res.skipped) res.notes.push(res.skipped + '\uC904\uC740 \uB0A0\uC9DC \uB098 \uAE08\uC561\uC774 \uC5C6\uC5B4 \uAC74\uB108\uB6C0\uC2B5\uB2C8\uB2E4.');
    return res;
  }

  /* ============================================================
     카카오뱅크 문자(SMS) 알림 → 거래 한 건

       [Web발신][카카오뱅크]김*제(0273)09/28 11:13입금 20,000원 홍길동 잔액 100,000원
       [Web발신][카카오뱅크]홍*동(2687)12/14 12:30 승인 15,000원 스타벅스 잔액 500,000원

     한 줄로 오기도 하고 여러 줄로 나뉘어 오기도 한다. 두 모양을 모두 읽는다.
     (0273) 앞에 붙은 김*제 는 계좌주 이름이라 적요에서 뺀다.
     ============================================================ */

  var SMS_TAGS = /카카오뱅크|카뱅|Web발신|kbank/i;

  function kakaoSmsLooks(input) {
    var t = String(input === null || input === undefined ? '' : input).trim();
    if (!t) return false;
    if (!SMS_TAGS.test(t)) return false;
    if (!/원/.test(t)) return false;
    if (!/입금|출금|승인|결제|취소|이체|일시불|지급/.test(t)) return false;
    /* [Web발신] 표식이 있으면 문자다 */
    if (/Web발신/i.test(t)) return true;
    /* 사진에서 읽은 긴 화면 글은 문자로 보지 않는다 (문자는 짧다) */
    var lines = t.replace(/\r\n?/g, '\n').split('\n').filter(function (x) { return x.trim() !== ''; });
    if (lines.length > 8 || t.length > 600) return false;
    /* 은행 문자는 보통 (0273)·(2687) 같은 뒷자리나 '잔액' 을 함께 보낸다 */
    return /\(\s*[0-9]{3,8}\s*\)/.test(t) || /잔액/.test(t);
  }

  /* 문자 여러 통이 붙어 있으면 [Web발신] 마다 자른다 (한 통이 여러 줄이어도 붙여 읽는다) */
  function kakaoSmsChunks(input) {
    var lines = String(input === null || input === undefined ? '' : input)
      .replace(/\r\n?/g, '\n').split('\n');
    var chunks = [], cur = '';
    for (var i = 0; i < lines.length; i++) {
      var L = lines[i].trim();
      if (!L) continue;
      var starts = /^\[?\s*(Web발신|카카오뱅크|카뱅)/i.test(L) || /Web발신/i.test(L);
      if (cur && starts && /[0-9][0-9,]*\s*원/.test(cur)) { chunks.push(cur); cur = ''; }
      cur = cur ? (cur + ' ' + L) : L;
    }
    if (cur.trim()) chunks.push(cur);
    return chunks.filter(function (c) { return /[0-9][0-9,]*\s*원/.test(c); });
  }

  /* 문자 한 통 → 거래 한 건 (금액·종류를 못 읽으면 null) */
  function parseKakaoSmsLine(chunk) {
    var t = String(chunk === null || chunk === undefined ? '' : chunk)
      .replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return null;

    var tailM = /\(\s*([0-9]{3,8})\s*\)/.exec(t);
    var tail = tailM ? tailM[1] : '';

    var body = t.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();

    /* 날짜 — 2026/12/14 · 2026-12-14 · 2026.12.14 · 12/14 · 12.14 */
    var d = null, dm;
    dm = /([0-9]{4})\s*[-/.]\s*([0-9]{1,2})\s*[-/.]\s*([0-9]{1,2})/.exec(body);
    if (dm) {
      var y4 = +dm[1], m4 = +dm[2], d4 = +dm[3];
      if (m4 >= 1 && m4 <= 12 && d4 >= 1 && d4 <= daysInMonth(y4, m4)) {
        d = { y: y4, m: m4, d: d4 };
        body = body.replace(dm[0], ' ');
      }
    }
    if (!d) {
      dm = /([0-9]{1,2})\s*[-/.]\s*([0-9]{1,2})(?![0-9])/.exec(body);
      if (dm) {
        var m2 = +dm[1], d2 = +dm[2];
        if (m2 >= 1 && m2 <= 12 && d2 >= 1 && d2 <= 31) {
          d = { y: null, m: m2, d: d2 };
          body = body.replace(dm[0], ' ');
        }
      }
    }

    /* 시각 */
    var time = '';
    var tv = /([0-9]{1,2}):([0-9]{2})(?::[0-9]{2})?/.exec(body);
    if (tv) {
      var hh = +tv[1], mi = +tv[2];
      if (hh <= 23 && mi <= 59) { time = pad2(hh) + ':' + pad2(mi); body = body.replace(tv[0], ' '); }
    }

    /* 금액 — '잔액 …원' 은 거래 금액이 아니니 먼저 지운다 */
    var noBal = body.replace(/잔액\s*[0-9,]+\s*원/g, ' ');
    var am = /([0-9][0-9,]*)\s*원/.exec(noBal);
    var amount = am ? Math.round(Number(String(am[1]).replace(/,/g, ''))) : null;
    if (!(amount > 0)) return null;

    /* 종류 */
    var kind = '', category = '회비', method = '';
    if (/입금취소/.test(noBal)) { kind = 'out'; category = '기타'; }   /* 들어온 돈이 다시 나감 */
    else if (/취소/.test(noBal)) { kind = 'in'; category = '환급'; }  /* 승인취소·결제취소 → 돈이 돌아옴 */
    else if (/입금|받음/.test(noBal)) { kind = 'in'; category = '회비'; }
    else if (/출금|이체|지급/.test(noBal)) { kind = 'out'; category = '지출'; }
    else if (/승인|결제|일시불|체크카드/.test(noBal)) { kind = 'out'; category = '지출'; }
    else return null;
    if (kind === 'out' && /승인|결제|일시불|체크카드/.test(noBal)) method = '카드';
    else if (kind === 'out') method = '이체';

    /* 적요 — 남는 이름·가맹점 */
    var desc = noBal
      .replace(/[^\s()]*\(\s*[0-9]{3,8}\s*\)/g, ' ')   /* '김*제(0273)' 통째로 */
      .replace(/[0-9][0-9,]*\s*원/g, ' ')
      .replace(/[0-9]{1,2}\s*[-/.]\s*[0-9]{1,2}(?![0-9])/g, ' ')
      .replace(/[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?/g, ' ')
      .replace(/입금취소|승인취소|결제취소|입금|출금|승인|결제|일시불|체크카드|입출금통장|이체|지급|취소/g, ' ')
      .replace(/[*#:;,.!?~"'`·ㆍ|/\\_+=<>()[\]{}-]/g, ' ')
      .replace(/\S*[0-9]\S*/g, ' ')          /* 3333-**-**0273 조각 같은 숫자 토큰 */
      .replace(/\s+/g, ' ').trim();
    if (!desc) desc = '카뱅 알림';

    /* 연도 없는 날짜는 오늘 기준 (12월에 온 01/02 는 내년, 1월에 온 12/31 은 작년) */
    var year = null;
    if (d) {
      year = d.y;
      if (year === null || year === undefined) {
        var now = new Date();
        year = now.getFullYear();
        var nowM = now.getMonth() + 1;
        if (d.m === 12 && nowM === 1) year -= 1;
        else if (d.m === 1 && nowM === 12) year += 1;
      }
    }

    return {
      k: 0, raw: t, sms: true, tail: tail,
      date: d ? (year + '-' + pad2(d.m) + '-' + pad2(d.d)) : '',
      time: time, desc: desc, amount: amount, dir: kind,
      category: category, method: method, hasDate: !!d
    };
  }

  /* 문자 한 통 이상 → 거래 목록 */
  function parseKakaoSms(input, opts) {
    opts = opts || {};
    var res = { format: 'sms', encoding: opts.encoding || 'utf-8', rows: [], notes: [], skipped: 0, header: null };
    var chunks = kakaoSmsChunks(input);
    for (var i = 0; i < chunks.length && res.rows.length < KAKAO_MAX; i++) {
      var row = parseKakaoSmsLine(chunks[i]);
      if (!row) { res.skipped++; continue; }
      row.k = res.rows.length;
      res.rows.push(row);
    }
    if (!res.rows.length) {
      res.notes.push('카뱅 문자에서 거래를 찾지 못했어요. 입금·출금·승인 금액이 들어 있는 문자를 붙여넣어 주세요.');
    }
    return res;
  }

  /* 거래 내용에서 회원 찾기 (공백 무시 · 부분 포함: 홍길동(회비), 1월홍길동) */
  function kakaoMatchMember(text, members) {
    var hay = String(text === null || text === undefined ? '' : text).replace(/\s+/g, '').toLowerCase();
    if (!hay) return null;
    var best = null;
    for (var i = 0; i < (members || []).length; i++) {
      var nm = String(members[i] === null || members[i] === undefined ? '' : members[i]).replace(/\s+/g, '').toLowerCase();
      if (!nm) continue;
      var hit = nm.length <= 1 ? (hay === nm) : (hay.indexOf(nm) >= 0);
      if (hit && (!best || nm.length > best.len)) best = { index: i, len: nm.length };
    }
    return best ? best.index : null;
  }

  /* 그 달 그 사람이 내야 할 회비 + 벌금 */
  function kakaoDueTotal(opts, day, memberIdx) {
    opts = opts || {};
    var fee = memberFeeAt(opts.memberFees, memberIdx, num(opts.fee, 20000));
    var unit = num(opts.unit, 10000);
    return fee + penaltyUnits(day, 0, opts.rule) * unit;
  }

  /* 반영 후보 한 건의 기준값(회비+벌금, 차액, 중복 여부) 다시 계산 */
  function kakaoRecalc(item, opts) {
    if (!item || item.kind !== 'payment') return item;
    opts = opts || {};
    var day = Math.round(num(item.day, 0));
    var expected = kakaoDueTotal(opts, day, item.memberIdx);
    var amount = Math.round(num(item.amount, 0));
    item.expected = expected;
    item.diff = amount - expected;
    item.mode = item.diff === 0 ? 'exact' : 'manual';
    item.month = Math.round(num(item.month, 0));
    item.year = Math.round(num(item.year, 0));
    var startMonth = clampMonth(opts.startMonth, 1);
    item.beforeStart = item.month >= 1 && item.month < startMonth;
    var dup = false;
    if (item.memberIdx !== null && item.memberIdx !== undefined && item.memberIdx >= 0) {
      if (opts.txnMode) {
        /* 원장(moim_transactions) 방식: 같은 날짜·회원·금액 건이 이미 있을 때만 중복 */
        var tk = String(item.date || '') + '|' + Math.round(num(item.memberIdx, 0)) + '|' + amount;
        dup = !!(opts.txnIndex && opts.txnIndex[tk]);
        if (!dup) {
          var legacy = (opts.payments || {})[payKey(item.year, item.month, item.memberIdx)];
          if (legacy && legacy.d !== null && legacy.d !== undefined && legacy.d !== '') {
            var ld = Math.round(num(legacy.d, 0));
            var la = (legacy.a === null || legacy.a === undefined || legacy.a === '')
              ? kakaoDueTotal(opts, ld, item.memberIdx) : Math.round(num(legacy.a, 0));
            if (ld === day && la === amount) dup = true;
          }
        }
      } else {
        var cur = (opts.payments || {})[payKey(item.year, item.month, item.memberIdx)];
        dup = !!(cur && ((cur.d !== null && cur.d !== undefined && cur.d !== '') ||
                         (cur.a !== null && cur.a !== undefined && cur.a !== '')));
      }
    }
    item.duplicate = dup;
    return item;
  }

  /* 원장에 이미 있는 입금 건을 빠르게 찾기 위한 색인 (날짜|회원|금액) */
  function txnIndex(txns) {
    var out = {};
    (txns || []).forEach(function (t) {
      if (!t || t.kind === 'out') return;
      if (t.memberIdx === null || t.memberIdx === undefined) return;
      var p = parseISO(t.date);
      if (!p) return;
      var k = p.y + '-' + pad2(p.m) + '-' + pad2(p.d) + '|' + Math.round(num(t.memberIdx, -1)) +
        '|' + Math.max(0, Math.round(num(t.amount, 0)));
      out[k] = true;
    });
    return out;
  }

  /* 이미 장부에 있는 같은 날짜·같은 금액 지출인가 */
  function kakaoExpenseDupe(date, amount, list) {
    var amt = Math.round(num(amount, 0));
    for (var i = 0; i < (list || []).length; i++) {
      var x = list[i] || {};
      if (x.date === date && Math.round(num(x.amount, 0)) === amt) return true;
    }
    return false;
  }

  /* 원장에 이미 있는 같은 날짜·금액 출금인가 */
  function kakaoOutDupe(date, amount, txns) {
    var amt = Math.round(num(amount, 0));
    for (var i = 0; i < (txns || []).length; i++) {
      var t = txns[i] || {};
      if (t.kind !== 'out') continue;
      if (String(t.date || '').slice(0, 10) === date && Math.round(num(t.amount, 0)) === amt) return true;
    }
    return false;
  }

  /* 파싱 결과 → 화면 미리보기 · 반영 후보 목록 */
  function kakaoPlan(parsed, opts) {
    opts = opts || {};
    var members = opts.members || [];
    var rows = (parsed && parsed.rows) || [];
    var today = parseISO(opts.today) || parseISO(todayISO());
    var todayIso = today.y + '-' + pad2(today.m) + '-' + pad2(today.d);
    var items = [], skipped = [];
    var seen = {};                 /* 옛 방식: 같은 사람 같은 달 한 건만 */
    var seenKey = {};              /* 원장 방식: 같은 날짜·회원·금액 */
    var seenExp = {};
    var useTxn = !!opts.txnMode;

    for (var n = 0; n < rows.length; n++) {
      var r = rows[n];
      var amount = Math.round(num(r.amount, 0));
      if (!(amount > 0)) { skipped.push({ raw: r.raw, why: '\uAE08\uC561 \uC5C6\uC74C' }); continue; }
      var d = parseISO(r.date);
      var dateIso = d ? r.date : todayIso;
      var y = d ? d.y : today.y;
      var mo = d ? d.m : today.m;
      var day = d ? d.d : today.d;
      var dir = r.dir || '';

      if (dir === 'out') {
        var ekey = dateIso + '|' + amount;
        var eidx = kakaoMatchMember(r.desc, members);
        var edup = kakaoExpenseDupe(dateIso, amount, opts.expenses) ||
          (useTxn ? kakaoOutDupe(dateIso, amount, opts.txns) : false);
        var srcMemo = (parsed && parsed.format === 'ocr') ? '카뱅 캡처'
          : (parsed && parsed.format === 'sms') ? '카뱅 SMS' : '카뱅 내역';
        var eitem = {
          kind: 'expense', k: items.length, checked: !edup && !seenExp[ekey], date: dateIso,
          desc: r.desc || '카뱅 출금', amount: amount, method: r.method || '계좌이체',
          memo: srcMemo, raw: r.raw, duplicate: edup, sameBatch: !!seenExp[ekey],
          memberIdx: eidx, midx: eidx
        };
        seenExp[ekey] = true;
        items.push(eitem);
        continue;
      }

      /* 환급(카드 취소 등)은 회비로 세지 않는다 → 회원 자동 매칭을 하지 않는다 */
      var idx = (r.category === '환급') ? null : kakaoMatchMember(r.desc, members);
      var item = {
        kind: 'payment', k: items.length, checked: false, raw: r.raw,
        date: dateIso, time: r.time || '', desc: r.desc || '',
        year: y, month: mo, day: day, amount: amount, memberIdx: idx,
        category: r.category || '회비',
        expected: 0, diff: 0, mode: 'exact', duplicate: false, beforeStart: false,
        guessed: dir !== 'in', noDate: !r.hasDate
      };
      kakaoRecalc(item, opts);

      if (useTxn) {
        /* 원장 방식: 같은 달에 여러 번 입금해도 날짜·금액이 다르면 각각 반영 */
        var bkey = dateIso + '|' + (idx === null ? 'x' : idx) + '|' + amount;
        if (idx !== null && seenKey[bkey]) { item.sameBatch = true; item.checked = false; }
        else item.checked = idx !== null && !item.duplicate && !item.beforeStart && !item.noDate;
        seenKey[bkey] = true;
      } else {
        item.checked = idx !== null && !item.duplicate && !item.beforeStart && !item.noDate;
        if (idx !== null) {
          var key = payKey(y, mo, idx);
          if (seen[key]) { item.sameMonth = true; item.checked = false; }
          seen[key] = true;
        }
      }
      items.push(item);
    }
    return { items: items, skipped: skipped };
  }

  /* 후보 → 저장할 값 (정확히 일치하면 actual_amount 는 비운다) */
  function kakaoItemPatch(item) {
    if (!item || item.kind !== 'payment') return null;
    if (item.memberIdx === null || item.memberIdx === undefined || item.memberIdx < 0) return null;
    var month = Math.round(num(item.month, 0));
    var year = Math.round(num(item.year, 0));
    var day = Math.round(num(item.day, 0));
    if (!(month >= 1 && month <= 12) || !(year >= 1900) || !(day >= 1 && day <= 31)) return null;
    var amount = Math.round(num(item.amount, 0));
    var expected = Math.round(num(item.expected, 0));
    return {
      year: year, month: month, memberIdx: Math.round(num(item.memberIdx, 0)),
      pay: { d: day, a: amount === expected ? null : amount }
    };
  }

  /* 후보 → 원장(moim_transactions)에 넣을 입금 한 건 */
  function kakaoTxnPatch(item, id) {
    if (!item || item.kind !== 'payment') return null;
    if (item.memberIdx === null || item.memberIdx === undefined || item.memberIdx < 0) return null;
    var month = Math.round(num(item.month, 0));
    var year = Math.round(num(item.year, 0));
    var day = Math.round(num(item.day, 0));
    if (!(month >= 1 && month <= 12) || !(year >= 1900) || !(day >= 1 && day <= 31)) return null;
    var amount = Math.round(num(item.amount, 0));
    if (!(amount > 0)) return null;
    return {
      id: String(id || newTxnId()),
      year: year,
      month: month,
      memberIdx: Math.round(num(item.memberIdx, 0)),
      date: year + '-' + pad2(month) + '-' + pad2(day),
      kind: 'in',
      category: String(item.category || '회비'),
      description: String(item.desc || '카뱅 입금').slice(0, 60),
      amount: amount,
      source: 'kakao',
      memo: item.time ? String(item.time).slice(0, 10) : ''
    };
  }

  function kakaoSummary(items) {
    var out = {
      payCount: 0, paySum: 0, exact: 0, manual: 0,
      expCount: 0, expSum: 0, selected: 0, unmatched: 0, duplicates: 0, expDuplicates: 0, beforeStart: 0
    };
    (items || []).forEach(function (it) {
      if (it.kind === 'payment') {
        out.payCount++;
        out.paySum += Math.round(num(it.amount, 0));
        if (it.mode === 'exact') out.exact++; else out.manual++;
        if (it.memberIdx === null || it.memberIdx === undefined) out.unmatched++;
        if (it.duplicate) out.duplicates++;
        if (it.beforeStart) out.beforeStart++;
      } else {
        out.expCount++;
        out.expSum += Math.round(num(it.amount, 0));
        if (it.duplicate || it.sameBatch) out.expDuplicates = (out.expDuplicates || 0) + 1;
      }
      if (it.checked) out.selected++;
    });
    return out;
  }

  function kakaoRawMessage(parsed, plan) {
    var p = parsed || { rows: [], notes: [] };
    var it = (plan && plan.items) || [];
    var pay = 0, exp = 0;
    it.forEach(function (x) { if (x.kind === 'payment') pay++; else exp++; });
    var msg = '\uAC70\uB798 ' + p.rows.length + '\uAC74 \uBD84\uC11D \u00B7 \uC785\uAE08 ' + pay + '\uAC74 \u00B7 \uCD9C\uAE08 ' + exp + '\uAC74';
    var notes = (p.notes || []).slice();
    if (notes.length) msg += ' \u00B7 ' + notes.join(' ');
    return msg;
  }

  /* ============================================================
     카카오뱅크 앱 캡처 사진 OCR 글자 → 거래 목록

     앱 화면을 사진으로 찍어 Tesseract.js(kor+eng) 로 읽으면
     붙여넣은 글과 모양이 다르다.
       · 날짜 머리글이 따로 한 줄 (12월 14일 월요일 / 2026.12.14)
       · 거래 한 줄: 이름 … +20,000원, 그 아래 줄에 14:23 · 입금
       · 잔액, 계좌번호, 화면 제목 같은 거래가 아닌 줄이 섞인다
       · 쉼표·마침표, O↔0, l↔1, 전각 숫자 같은 오인식이 섞인다
     아래 함수가 그 모양을 읽어 날짜를 물려주고 입금·출금을 가른다.
     ============================================================ */

  /* 화면 제목·탭 이름처럼 거래가 아닌 줄 */
  var OCR_NOISE = /^(거래내역|입출금내역|입출금|전체|조회|카카오뱅크|잔액|홈|이체|송금|자산|통장|메뉴|더보기|알림|설정|검색|필터|정렬|내역|적요|거래일시|거래일자|입금액|출금액|받는사람|보낸사람|계좌번호|확인|취소|닫기|목록|상세|기간|결과|최신순|과거순|입금|출금|월|일)$/;

  /* OCR 글자 정리: 전각 숫자·기호, 보이지 않는 문자, 숫자 속 O/o·l/I 오인식 */
  function normalizeOcrText(input) {
    var t = String(input === null || input === undefined ? '' : input);
    t = t.replace(/\r\n?/g, '\n');
    t = t.replace(/[\uFF10-\uFF19]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[\uFF0B\u2795]/g, '+')
      .replace(/[\uFF0D\u2212\u2013\u2014\uFF3C]/g, '-')
      .replace(/[\uFF0C]/g, ',')
      .replace(/[\uFF0E]/g, '.')
      .replace(/[\u00A0\u2007\u2009\u202F\u3000]/g, ' ')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[\uFFE6\u20A9]/g, '\uC6D0');   /* ￦ · ₩ → 원 */
    /* 숫자로만 이루어진 토큰 안의 글자만 숫자로 되돌린다 (이름·낱말은 그대로)
       예: 2O,OOO원 → 20,000원 · 1O,OOO → 10,000 · 4S,000 은 건드리지 않는다 */
    t = t.split('\n').map(function (line) {
      return line.split(/(\s+)/).map(function (tok) {
        if (!/\d/.test(tok)) return tok;
        var bare = tok.replace(/[()\uC6D0\s]/g, '');
        if (!/^[+\-]?[0-9OoIlB.,]+$/.test(bare)) return tok;
        return tok.replace(/[Oo]/g, '0').replace(/[IlB]/g, '1');
      }).join('');
    }).join('\n');
    return t;
  }

  var OCR_IN_WORDS = /(입금|입급|임금|인금|업금|받음)/;
  var OCR_OUT_WORDS = /(출금|출급|춘금|출금됨|보냄|송금|결제|자동이체|이체출금)/;

  /* 한 줄에서 날짜 찾기: 2026.12.14 / 2026년 12월 14일 / 12월 14일 / 12.14 */
  function ocrFindDate(t) {
    var m = /(\d{4})\s*[.\-\/\uB144]\s*(\d{1,2})\s*[.\-\/\uC6D4]\s*(\d{1,2})\s*\uC77C?/.exec(t);
    if (m) {
      var y1 = +m[1], m1 = +m[2], d1 = +m[3];
      if (m1 >= 1 && m1 <= 12 && d1 >= 1 && d1 <= daysInMonth(y1, m1)) {
        return { y: y1, m: m1, d: d1, text: m[0] };
      }
    }
    m = /(\d{1,2})\s*\uC6D4\s*(\d{1,2})\s*\uC77C/.exec(t);
    if (m) {
      var m2 = +m[1], d2 = +m[2];
      if (m2 >= 1 && m2 <= 12 && d2 >= 1 && d2 <= 31) return { y: null, m: m2, d: d2, text: m[0] };
    }
    m = /(?:^|[^\d])(\d{1,2})\s*[.\-\/]\s*(\d{1,2})(?:[^\d:]|$)/.exec(t);
    if (m) {
      var m3 = +m[1], d3 = +m[2];
      if (m3 >= 1 && m3 <= 12 && d3 >= 1 && d3 <= 31) return { y: null, m: m3, d: d3, text: m[0] };
    }
    return null;
  }

  /* 한 줄에서 날짜·시각·금액·입출금·내용 뽑기 (거래 줄이면 amount 가 채워진다) */
  function ocrLineScan(raw) {
    var out = { date: null, time: '', amount: null, dir: '', desc: '', junk: false, hasBalance: false, raw: raw };
    var t = String(raw === null || raw === undefined ? '' : raw).trim();
    if (!t) { out.junk = true; return out; }

    /* 계좌번호(3333-12-3456789)와 조회 기간(2026.12.01 ~ 2026.12.31)은 거래가 아니다 */
    if (/\d{2,6}\s*-\s*\d{1,3}\s*-\s*\d{3,8}/.test(t)) { out.junk = true; return out; }
    if (/\d\s*[.\-\/]\s*\d{1,2}\s*[.\-\/]\s*\d{1,2}\s*[~\u2013\u2014-]\s*\d/.test(t)) { out.junk = true; return out; }

    /* '잔액 …' 뒤는 잔액 표시라 금액 후보에서 뺀다 (예: 20,000원 잔액 340,000원) */
    var bi = t.search(/\uC794\uC561/);
    if (bi >= 0) { out.hasBalance = true; t = t.slice(0, bi); }

    /* 요일 낱말은 날짜 판별을 방해하니 먼저 뺀다: 월요일 · (화) */
    var body = t.replace(/\(\s*[\uC6D4\uD654\uC218\uBAA9\uAE08\uD1A0\uC77C]\s*\)/g, ' ')
      .replace(/[\uC6D4\uD654\uC218\uBAA9\uAE08\uD1A0\uC77C]\s*\uC694\uC77C/g, ' ');

    var date = ocrFindDate(body);
    if (date) {
      out.date = { y: date.y, m: date.m, d: date.d };
      body = body.replace(date.text, ' ');
    }

    var rest = ' ' + body + ' ';

    /* 시각: 14:23 · 14:23:10 · 14.23 (분까지 있을 때만) */
    var tm = /(\d{1,2})\s*[:.]\s*(\d{2})(?!\d)/.exec(rest);
    if (tm) {
      var hh = +tm[1], mi = +tm[2];
      if (hh <= 23 && mi <= 59) {
        out.time = pad2(hh) + ':' + pad2(mi);
        rest = rest.replace(tm[0], ' ');
      }
    } else {
      /* 콜론을 놓친 시각: '1423 ·' 처럼 구분자와 붙어 있는 네 자리 */
      var t4 = /(?:^|\s)([0-2]\d)([0-5]\d)(?=\s*[\u318D\u00B7|.\]]|\s*$)/.exec(rest);
      if (t4) {
        out.time = t4[1] + ':' + t4[2];
        rest = rest.replace(t4[0], ' ');
      }
    }

    /* 금액 후보: +20,000원 / -35,000 / 20,000원 / 35000원 / (35,000) / - 8,000 원 */
    var re = /([+\-]?)\s*(\(?)(\d{1,3}(?:[.,]\d{3})+|\d{4,}|\d+(?=\s*\uC6D0))\s*(\uC6D0)?(\s*\))?/g;
    var best = null, m;
    while ((m = re.exec(rest)) !== null) {
      var rawNum = m[3];
      var val = Math.round(Number(rawNum.replace(/[.,]/g, '')));
      if (!isFinite(val) || val <= 0) continue;
      var hasWon = !!m[4];
      var closeParen = !!m[5];
      var grouped = /[.,]/.test(rawNum);
      var sign = m[1] || (m[2] && closeParen ? '-' : '');
      /* 원·부호·천 단위 쉼표가 없고 네 자리 미만이면 순번일 수 있으니 건너뛴다 */
      if (!hasWon && !sign && !grouped && rawNum.length < 4) continue;
      /* 연도(2026)처럼 보이는 네 자리 + 원 표시 없음 → 날짜가 남은 것으로 보고 건너뛴다 */
      if (!hasWon && !sign && /^(19|20)\d{2}$/.test(rawNum) && !date) continue;
      var cand = {
        amount: val, sign: sign, hasWon: hasWon, index: m.index, len: m[0].length,
        score: (hasWon ? 2 : 0) + (sign ? 3 : 0) + (grouped ? 1 : 0)
      };
      if (!best || cand.score > best.score) best = cand;
    }

    var desc = rest;
    if (best) {
      out.amount = best.amount;
      if (best.sign === '-' || best.sign === '+') out.dir = best.sign === '-' ? 'out' : 'in';
      desc = rest.slice(0, best.index) + ' ' + rest.slice(best.index + best.len);
    }

    if (!out.dir) {
      if (OCR_IN_WORDS.test(t)) out.dir = 'in';
      else if (OCR_OUT_WORDS.test(t)) out.dir = 'out';
    }

    desc = desc.replace(/[\u318D\u00B7|\uFF5C]/g, ' ')
      .replace(/[\(\)\[\]<>{}'"`^*_=+~-]/g, ' ')
      .replace(/\b(입금|입급|임금|인금|업금|받음|출금|출급|춘금|보냄|송금|결제|이체|자동이체|카카오뱅크|거래)\b/g, ' ')
      .replace(/\s+/g, ' ').trim();
    if (OCR_NOISE.test(desc.replace(/\s+/g, ''))) desc = '';
    out.desc = desc;
    return out;
  }

  /* OCR 글자(사진 한 장 이상) → 거래 목록 (날짜 머리글 아래 거래에 날짜를 물려준다) */
  function parseKakaoOcr(input, opts) {
    opts = opts || {};
    var text = normalizeOcrText(input);
    var res = { format: 'ocr', encoding: opts.encoding || 'utf-8', rows: [], notes: [], skipped: 0, header: null };
    if (!text.trim()) { res.notes.push('\uC0AC\uC9C4\uC5D0\uC11C \uAE00\uC790\uB97C \uCC3E\uC9C0 \uBABB\uD588\uC5B4\uC694'); return res; }

    var year = parseInt(opts.year, 10);
    if (!isFinite(year) || year < 1900) year = (new Date()).getFullYear();

    var lines = text.split('\n');
    var curDate = null, pending = '', lastRow = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (res.rows.length >= KAKAO_MAX) break;

      var s = ocrLineScan(line);
      if (s.junk) continue;

      if (s.amount !== null && s.amount !== undefined) {
        var d = s.date || curDate;
        var rowDesc = s.desc || pending;
        /* 부호·'원'도 없고 이름도 없이 숫자만 남은 줄은 시각·목록이 깨진 쓰레기 줄 */
        if (!s.dir && !s.hasWon && !/[\uAC00-\uD7A3a-zA-Z]/.test(rowDesc)) {
          res.skipped++;
          pending = '';
          continue;
        }
        var row = {
          k: res.rows.length, raw: line,
          date: d ? isoOfDate(d, year) : '', time: s.time, desc: rowDesc,
          amount: s.amount, dir: s.dir, hasDate: !!d, inheritedDate: !!(d && !s.date),
          hasBalance: s.hasBalance
        };
        res.rows.push(row);
        lastRow = row;
        pending = '';
        continue;
      }

      if (s.date) { curDate = s.date; pending = ''; lastRow = null; continue; }

      if (s.time) {
        if (lastRow) {
          if (!lastRow.time) lastRow.time = s.time;
          if (!lastRow.dir && s.dir) lastRow.dir = s.dir;
        }
        continue;
      }

      if (!s.desc) continue;
      /* 이름만 있는 줄: 바로 위에 금액만 있던 거래의 이름으로 붙는다 */
      if (lastRow && !lastRow.desc) { lastRow.desc = s.desc; lastRow = null; continue; }
      pending = s.desc;
    }

    if (!res.rows.length) {
      res.notes.push('\uAC70\uB798 \uB0B4\uC5ED\uC744 \uCC3E\uC9C0 \uBABB\uD588\uC5B4\uC694. \uAE08\uC561\uC774 \uC798 \uBCF4\uC774\uB294 \uC0AC\uC9C4\uC774\uAC70\uB098 \uAE00\uC790\uB97C \uC9C1\uC811 \uACE0\uCCD0 \uC8FC\uC138\uC694.');
    }
    return res;
  }

  /* 이 글이 사진에서 뽑은 글자인가 (날짜만 있는 머리글 줄이 있으면 그렇다) */
  function kakaoLooksOcr(input) {
    var text = normalizeOcrText(input);
    if (!text.trim()) return false;
    var lines = text.split('\n');
    for (var i = 0; i < lines.length && i < 120; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var s = ocrLineScan(line);
      if (s.junk) continue;
      if (s.date && (s.amount === null || s.amount === undefined)) return true;
      if (s.time && (s.amount === null || s.amount === undefined) && lastRowish(lines, i)) return true;
    }
    return false;
  }

  function lastRowish(lines, at) {
    for (var j = at - 1; j >= 0 && j > at - 4; j--) {
      var s = ocrLineScan(lines[j].trim());
      if (s.amount) return true;
    }
    return false;
  }

  /* 붙여넣은 글·CSV·사진 글자를 알아서 맞는 파서로 */
  function parseKakaoAuto(input, opts) {
    opts = opts || {};
    var text = input === null || input === undefined ? '' : String(input);
    var lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (detectDelimiter(lines)) return parseKakaoText(text, opts);
    if (kakaoSmsLooks(text)) {
      var sms = parseKakaoSms(text, opts);
      if (sms.rows.length) return sms;
    }
    if (kakaoLooksOcr(text)) return parseKakaoOcr(text, opts);
    return parseKakaoText(text, opts);
  }

  return {
    STATUS: STATUS,
    num: num,
    fmt: fmt,
    decodeKakaoBytes: decodeKakaoBytes,
    parseKakaoDate: parseKakaoDate,
    normalizeOcrText: normalizeOcrText,
    ocrLineScan: ocrLineScan,
    ocrFindDate: ocrFindDate,
    parseKakaoOcr: parseKakaoOcr,
    parseKakaoSms: parseKakaoSms,
    parseKakaoSmsLine: parseKakaoSmsLine,
    kakaoSmsLooks: kakaoSmsLooks,
    kakaoSmsChunks: kakaoSmsChunks,
    parseKakaoAuto: parseKakaoAuto,
    kakaoLooksOcr: kakaoLooksOcr,
    parseKakaoAmount: parseKakaoAmount,
    parseKakaoText: parseKakaoText,
    kakaoMatchMember: kakaoMatchMember,
    kakaoDueTotal: kakaoDueTotal,
    memberFeeAt: memberFeeAt,
    kakaoRecalc: kakaoRecalc,
    kakaoPlan: kakaoPlan,
    kakaoItemPatch: kakaoItemPatch,
    kakaoTxnPatch: kakaoTxnPatch,
    kakaoExpenseDupe: kakaoExpenseDupe,
    kakaoOutDupe: kakaoOutDupe,
    txnIndex: txnIndex,
    kakaoSummary: kakaoSummary,
    kakaoRawMessage: kakaoRawMessage,
    pad2: pad2,
    parseISO: parseISO,
    todayISO: todayISO,
    dayNum: dayNum,
    daysInMonth: daysInMonth,
    DEFAULT_RULE: DEFAULT_RULE,
    normRule: normRule,
    isDefaultRule: isDefaultRule,
    ruleText: ruleText,
    penaltyUnits: penaltyUnits,
    penaltyStage: penaltyStage,
    inGraceWindow: inGraceWindow,
    smsText: smsText,
    smsTargets: smsTargets,
    SMS_DAYS_DEFAULT: SMS_DAYS_DEFAULT,
    smsSchedule: smsSchedule,
    smsScheduleDays: smsScheduleDays,
    smsScheduleText: smsScheduleText,
    payKey: payKey,
    buildYear: buildYear,
    buildYearForView: buildYearForView,
    collectYears: collectYears,
    memberLedger: memberLedger,
    shiftDeposits: shiftDeposits,
    setDepositTotal: setDepositTotal,
    depositList: depositList,
    newTxnId: newTxnId,
    buildNotice: buildNotice,
    fmtDateKorean: fmtDateKorean,
    summaryCsv: summaryCsv,
    expenseCsv: expenseCsv,
    paymentCsv: paymentCsv,
    sortExpenses: sortExpenses,
    backupObject: backupObject,
    readBackup: readBackup,
    defaultMembers: defaultMembers
  };
}));
