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
    late:       { label: '지연완납', cls: 'late' }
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

  /* ---------- 벌금 규칙 (엑셀 수식과 동일) ----------
     입금일이 있으면 입금일 기준, 없으면(미납) 기준일 경과일 기준.
     1~7일 0원 / 8~14일 1단위 / 15~21일 2단위 / 22~28일 3단위 / 29일 이후·미납 4단위
     경과일 = 기준일 - 그 달 1일  → 8일이 되면 7, 15일이 되면 14 …
  ---------------------------------------------------- */
  function penaltyUnits(payDay, elapsed) {
    var d = (payDay === null || payDay === undefined || payDay === '') ? null : Number(payDay);
    if (d === null || !isFinite(d) || d <= 0) {
      if (elapsed < 7) return 0;
      if (elapsed < 14) return 1;
      if (elapsed < 21) return 2;
      if (elapsed < 28) return 3;
      return 4;
    }
    if (d <= 5) return 0;
    if (d <= 7) return 0;
    if (d <= 14) return 1;
    if (d <= 21) return 2;
    if (d <= 28) return 3;
    return 4;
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
    var payments = input.payments || {};
    var expenses = input.expenses || [];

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

    var months = [];
    var carry = baseCarry;

    for (var m = 1; m <= 12; m++) {
      var elapsed = refDayNum - dayNum(year, m, 1);
      var excluded = m < startMonth;
      var rows = [];
      var feeIn = 0, penIn = 0, unpaidCount = 0, unpaidSum = 0, penAccrued = 0, billed = 0;

      for (var i = 0; i < members.length; i++) {
        var pay = payments[payKey(year, m, i)] || null;
        var day = null;
        if (pay && pay.d !== null && pay.d !== undefined && pay.d !== '') {
          var dd = Number(pay.d);
          if (isFinite(dd) && dd >= 1 && dd <= 31) day = Math.round(dd);
        }
        var units = excluded ? 0 : penaltyUnits(day, elapsed);
        var penalty = units * unit;
        var total = excluded ? 0 : fee + penalty;
        var autoPaid = (day === null) ? 0 : total;
        var actual = (day === null) ? 0
          : ((pay && pay.a !== null && pay.a !== undefined && pay.a !== '')
            ? Math.max(0, num(pay.a, 0))
            : autoPaid);
        if (excluded) actual = 0;
        var unpaid = (excluded || elapsed < 0) ? 0 : Math.max(0, total - actual);
        var feeRecv = excluded ? 0 : Math.min(actual, fee);
        var penRecv = excluded ? 0 : Math.min(penalty, Math.max(0, actual - fee));

        var status;
        if (excluded) status = 'excluded';
        else if (elapsed < 0) status = 'planned';
        else if (day === null) status = (elapsed <= 6 ? 'unpaid_soon' : 'unpaid');
        else if (actual < total) status = 'partial';
        else if (day <= 5) status = 'ontime';
        else if (day <= 7) status = 'grace';
        else status = 'late';

        if (status === 'ontime' || status === 'grace' || status === 'late' || status === 'partial') {
          if (unpaid > 0) { unpaidCount++; unpaidSum += unpaid; }
        } else if (status === 'unpaid' || status === 'unpaid_soon') {
          unpaidCount++; unpaidSum += unpaid;
        }
        feeIn += feeRecv; penIn += penRecv;
        if (!excluded) { penAccrued += penalty; billed += total; }

        rows.push({
          index: i,
          name: members[i],
          month: m,
          day: day,
          units: units,
          penalty: penalty,
          fee: excluded ? 0 : fee,
          total: total,
          actual: actual,
          unpaid: unpaid,
          feeRecv: feeRecv,
          penRecv: penRecv,
          status: status,
          statusLabel: STATUS[status].label,
          elapsed: elapsed,
          manualAmount: !!(pay && pay.a !== null && pay.a !== undefined && pay.a !== '')
        });
      }

      var exp = expByMonth[m] || 0;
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
        expCount: expCount[m] || 0,
        carryIn: carryIn,
        carryOut: carryOut,
        unpaidCount: unpaidCount,
        unpaidSum: unpaidSum,
        penAccrued: penAccrued,
        billed: billed,
        paidCount: rows.length - unpaidCount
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
      baseCarry: baseCarry,
      refDate: ref.y + '-' + pad2(ref.m) + '-' + pad2(ref.d),
      ref: ref,
      refYear: ref.y,
      preStartExp: preStartExp,
      members: members,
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

    var paid = [], partial = [], unpaid = [];
    mon.rows.forEach(function (r) {
      if (r.status === 'ontime' || r.status === 'grace' || r.status === 'late') paid.push(r);
      else if (r.status === 'partial') partial.push(r);
      else unpaid.push(r);
    });

    out.push('· 회비 ' + fmt(view.fee) + '원 · 매월 5일까지 (6~7일은 유예)');
    out.push('· 대상 ' + mon.rows.length + '명 · 납부 ' + paid.length + '명 / 미납 ' + unpaid.length + '명' +
      (partial.length ? ' · 일부납 ' + partial.length + '명' : ''));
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
    if (unpaid.length) {
      out.push('⏳ 미납 ' + unpaid.length + '명 · ' + fmt(mon.unpaidSum) + '원');
      out.push(unpaid.map(function (r) {
        if (r.status === 'unpaid_soon') return r.name + ' (미납중)';
        return r.name + ' (벌금 ' + fmt(r.penalty) + '원)';
      }).join(' · '));
      out.push('');
    }

    out.push('※ ' + fmtDateKorean(view.refDate) + ' 기준');
    if (unpaid.length) out.push('미납 벌금은 8일·15일·22일·29일이 되면 1만원씩 늘어납니다.');
    if (unpaid.length) out.push('납부하시면 입금일을 알려 주세요!');
    return out.join('\n').replace(/\n+$/, '');
  }

  function fmtDateKorean(iso) {
    var p = parseISO(iso);
    if (!p) return iso || '';
    return p.m + '월 ' + p.d + '일';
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

  /* ---------- 백업 ---------- */

  function backupObject(settings, members, payments, expenses, savedAt) {
    return {
      app: 'moim-dues',
      version: 1,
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
      payments: payments,
      expenses: expenses.slice()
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
      payments: {},
      expenses: []
    };
    if (!isFinite(out.settings.year) || out.settings.year < 1900) out.settings.year = (new Date()).getFullYear();
    var ms = Array.isArray(obj.members) ? obj.members : [];
    for (var i = 0; i < 8; i++) out.members.push(ms[i] ? String(ms[i]) : '회원 ' + (i + 1));
    var ps = obj.payments || {};
    Object.keys(ps).forEach(function (k) {
      if (!/^\d{4}_\d{1,2}_\d{1,2}$/.test(k)) return;
      var v = ps[k] || {};
      var d = (v.d === null || v.d === undefined || v.d === '') ? null : Math.round(num(v.d, 0));
      if (d !== null && (d < 1 || d > 31)) d = null;
      var a = (v.a === null || v.a === undefined || v.a === '') ? null : Math.max(0, num(v.a, 0));
      if (d === null && a === null) return;
      out.payments[k] = { d: d, a: a };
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
        memo: String(x.memo || '')
      });
    });
    return out;
  }

  return {
    STATUS: STATUS,
    num: num,
    fmt: fmt,
    pad2: pad2,
    parseISO: parseISO,
    todayISO: todayISO,
    dayNum: dayNum,
    daysInMonth: daysInMonth,
    penaltyUnits: penaltyUnits,
    payKey: payKey,
    buildYear: buildYear,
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
