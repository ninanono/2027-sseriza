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
  function kakaoDueTotal(opts, day) {
    opts = opts || {};
    var fee = num(opts.fee, 20000);
    var unit = num(opts.unit, 10000);
    return fee + penaltyUnits(day, 0) * unit;
  }

  /* 반영 후보 한 건의 기준값(회비+벌금, 차액, 중복 여부) 다시 계산 */
  function kakaoRecalc(item, opts) {
    if (!item || item.kind !== 'payment') return item;
    opts = opts || {};
    var day = Math.round(num(item.day, 0));
    var expected = kakaoDueTotal(opts, day);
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
      var cur = (opts.payments || {})[payKey(item.year, item.month, item.memberIdx)];
      dup = !!(cur && ((cur.d !== null && cur.d !== undefined && cur.d !== '') ||
                       (cur.a !== null && cur.a !== undefined && cur.a !== '')));
    }
    item.duplicate = dup;
    return item;
  }

  /* 파싱 결과 → 화면 미리보기 · 반영 후보 목록 */
  function kakaoPlan(parsed, opts) {
    opts = opts || {};
    var members = opts.members || [];
    var rows = (parsed && parsed.rows) || [];
    var today = parseISO(opts.today) || parseISO(todayISO());
    var todayIso = today.y + '-' + pad2(today.m) + '-' + pad2(today.d);
    var items = [], skipped = [];
    var seen = {};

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
        items.push({
          kind: 'expense', k: items.length, checked: false, date: dateIso,
          desc: r.desc || '카뱅 출금', amount: amount, method: '계좌이체',
          memo: '카뱅 내역', raw: r.raw
        });
        continue;
      }

      var idx = kakaoMatchMember(r.desc, members);
      var item = {
        kind: 'payment', k: items.length, checked: false, raw: r.raw,
        date: dateIso, time: r.time || '', desc: r.desc || '',
        year: y, month: mo, day: day, amount: amount, memberIdx: idx,
        expected: 0, diff: 0, mode: 'exact', duplicate: false, beforeStart: false,
        guessed: dir !== 'in', noDate: !r.hasDate
      };
      kakaoRecalc(item, opts);
      item.checked = idx !== null && !item.duplicate && !item.beforeStart && !item.noDate;
      if (idx !== null) {
        var key = payKey(y, mo, idx);
        if (seen[key]) { item.sameMonth = true; item.checked = false; }
        seen[key] = true;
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

  function kakaoSummary(items) {
    var out = {
      payCount: 0, paySum: 0, exact: 0, manual: 0,
      expCount: 0, expSum: 0, selected: 0, unmatched: 0, duplicates: 0, beforeStart: 0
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

  return {
    STATUS: STATUS,
    num: num,
    fmt: fmt,
    decodeKakaoBytes: decodeKakaoBytes,
    parseKakaoDate: parseKakaoDate,
    parseKakaoAmount: parseKakaoAmount,
    parseKakaoText: parseKakaoText,
    kakaoMatchMember: kakaoMatchMember,
    kakaoDueTotal: kakaoDueTotal,
    kakaoRecalc: kakaoRecalc,
    kakaoPlan: kakaoPlan,
    kakaoItemPatch: kakaoItemPatch,
    kakaoSummary: kakaoSummary,
    kakaoRawMessage: kakaoRawMessage,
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
