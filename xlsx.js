/* ============================================================
   모임회비 장부 → 엑셀(.xlsx) 내보내기
   ExcelJS(vendor/exceljs.min.js)로 시트 4장을 만들고,
   숫자는 실제 셀 수식(SUM · SUMIFS · COUNTIFS · IF)으로 연결한다.
     · 요약_이월금       규칙 · 회원별 요약 · 월별 정산(수식)
     · 월별_회비납부     12개월 × 인원 (수식 + 서식)
     · 지출내역          지출 전부 + 합계 · 회원별 합계
     · 개인별_입출금내역  회원별 입출금 + 회원별 합계
   화면(app.js)과 무관하게 window.MoimExcel.build(opts) 하나로 쓴다.
   ============================================================ */
(function (root) {
  'use strict';

  var S1 = '요약_이월금';
  var S2 = '월별_회비납부';
  var S3 = '지출내역';
  var S4 = '개인별_입출금내역';

  var HEAD = 'FF1E5B49';      /* 웹앱 진한 녹색 */
  var HEAD2 = 'FF2B5C86';
  var TOTAL_BG = 'FFEDF4EF';
  var SOFT_BG = 'FFF7FAF8';
  var LINE = 'FFBFCFC6';
  var THIN = { style: 'thin', color: { argb: LINE } };
  var MED = { style: 'medium', color: { argb: HEAD } };
  var DBL = { style: 'double', color: { argb: HEAD } };

  var MONEY = '#,##0';
  var MONEY_W = '#,##0"원"';
  var DATE = 'yyyy-mm-dd';

  var STATUS_STYLE = {
    '완납':     { bg: 'FFE3F1E9', fg: 'FF2C6A4F' },
    '유예완납': { bg: 'FFE6EEF7', fg: 'FF2B5C86' },
    '지연완납': { bg: 'FFFBF0DA', fg: 'FF8D6512' },
    '일부납':   { bg: 'FFEFE7F6', fg: 'FF6D4A8C' },
    '미납':     { bg: 'FFFBE6E3', fg: 'FFA9382C' },
    '미납중':   { bg: 'FFECEEF1', fg: 'FF5F6874' },
    '예정':     { bg: 'FFF0F2F4', fg: 'FF8D959F' },
    '면제':     { bg: 'FFEDF4F1', fg: 'FF4F7A72' },
    '제외':     { bg: 'FFFFFFFF', fg: 'FF8D959F' }
  };

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function parseISO(s) {
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(s || ''));
    if (!m) return null;
    return { y: +m[1], m: +m[2], d: +m[3] };
  }

  /* 시간대와 무관하게 같은 날짜가 되도록 UTC 정오로 만든다 */
  function xlDate(iso) {
    var p = parseISO(iso);
    if (!p) return null;
    return new Date(Date.UTC(p.y, p.m - 1, p.d, 12, 0, 0));
  }

  function fill(argb) {
    return { type: 'pattern', pattern: 'solid', fgColor: { argb: argb } };
  }

  function fontOf(o) {
    var f = { name: '맑은 고딕', size: o.size || 10.5, bold: !!o.bold, italic: !!o.italic };
    if (o.color) f.color = { argb: o.color };
    return f;
  }

  function borderOf(o) {
    o = o || {};
    return {
      top: o.top || THIN,
      left: o.left || THIN,
      bottom: o.bottom || THIN,
      right: o.right || THIN
    };
  }

  function put(ws, r, c, v, o) {
    o = o || {};
    var x = ws.getCell(r, c);
    if (v !== undefined && v !== null) x.value = v;
    x.font = fontOf(o);
    if (o.fill) x.fill = fill(o.fill);
    if (o.numFmt) x.numFmt = o.numFmt;
    x.alignment = {
      vertical: 'middle',
      horizontal: o.align || 'left',
      wrapText: !!o.wrap,
      indent: o.indent || 0
    };
    if (o.border === false) x.border = {};
    else x.border = borderOf(o.border);
    return x;
  }

  function styleRange(ws, r1, c1, r2, c2, o) {
    for (var r = r1; r <= r2; r++) {
      for (var c = c1; c <= c2; c++) put(ws, r, c, undefined, o);
    }
  }

  function title(ws, span, text, sub) {
    ws.mergeCells(1, 1, 1, span);
    styleRange(ws, 1, 1, 1, span, { fill: HEAD, border: {} });
    put(ws, 1, 1, text, { bold: true, size: 15, color: 'FFFFFFFF', fill: HEAD, border: {}, indent: 1 });
    ws.getRow(1).height = 34;
    if (sub) {
      ws.mergeCells(2, 1, 2, span);
      styleRange(ws, 2, 1, 2, span, { fill: SOFT_BG, border: { bottom: MED } });
      put(ws, 2, 1, sub, { size: 9.5, color: 'FF5F6874', fill: SOFT_BG, border: { bottom: MED }, indent: 1 });
      ws.getRow(2).height = 20;
      return 3;
    }
    return 2;
  }

  function header(ws, r, labels) {
    labels.forEach(function (t, i) {
      put(ws, r, i + 1, t, {
        bold: true, color: 'FFFFFFFF', fill: HEAD, align: 'center', border: {}, wrap: true
      });
    });
    ws.getRow(r).height = 28;
  }

  function sectionBar(ws, r, span, text) {
    ws.mergeCells(r, 1, r, span);
    styleRange(ws, r, 1, r, span, { fill: 'FFE7F0EA', border: {} });
    put(ws, r, 1, text, { bold: true, size: 11, color: 'FF1E5B49', fill: 'FFE7F0EA', border: {}, indent: 1 });
    ws.getRow(r).height = 22;
  }

  function yes(v) { return v === undefined || v === null ? '' : v; }

  var TITLE_DEFAULT = '쎄리자 회비 장부';

  function titleOf(s) {
    var t = String((s && s.title) || '').replace(/\s+/g, ' ').trim();
    return t || TITLE_DEFAULT;
  }

  /* 벌금 규칙을 엑셀 안내 줄로 (기본값이면 예전과 같은 문장) */
  function ruleSummary(rule) {
    var C = root.MoimCore;
    if (!C || !C.normRule) return '';
    var r = C.normRule(rule);
    var head = '매월 ' + r.dueDay + '일까지 입금';
    head += (r.graceDay > r.dueDay)
      ? '(' + (r.dueDay + 1) + '~' + r.graceDay + '일 유예)'
      : '(유예 없음) ' + (r.dueDay + 1) + '일부터 연체';
    if (!r.tiers.length) return head + ' · 연체 벌금 없음';
    var segs = [];
    for (var i = 0; i < r.tiers.length; i++) {
      var t = r.tiers[i];
      var nxt = r.tiers[i + 1];
      var to = nxt ? (nxt.fromDay - 1) : 31;
      segs.push(t.fromDay + (to > t.fromDay ? '~' + to : '') + '일 ' + (t.units ? '+' + t.units + '단위' : '0원'));
    }
    return head + ' · ' + segs.join(' · ');
  }

  /* ============================================================
     1) 요약_이월금
     ============================================================ */

  function buildSummarySheet(wb, d) {
    var ws = wb.addWorksheet(S1, {
      views: [{ state: 'frozen', ySplit: 2 }],
      properties: { defaultRowHeight: 19, tabColor: { argb: HEAD } }
    });
    ws.columns = [
      { width: 12 }, { width: 22 }, { width: 15 }, { width: 12 },
      { width: 15 }, { width: 15 }, { width: 12 }, { width: 14 }
    ];

    var v = d.view;
    var book = d.book;
    var s = d.settings;
    var members = d.members;

    var sub = v.year + '년 · ' + v.startMonth + '월부터 집계 · ' + members.length + '명 · 회비 ' +
      fmt(s.fee) + '원 / 벌금 ' + fmt(s.unit) + '원 · ' + v.refDate + ' 기준';
    title(ws, 8, titleOf(s) + ' ' + v.year + '년', sub);

    /* ---- 모임 규칙 ---- */
    var r = 4;
    sectionBar(ws, r, 8, '모임 규칙');
    var ruleRows = [
      ['기준 연도', v.year, null],
      ['집계 시작 월', v.startMonth, '0"월"'],
      ['기초 이월금', Math.round(v.baseCarry), MONEY_W],
      ['월 회비', Math.round(s.fee), MONEY_W],
      ['벌금 1단위', Math.round(s.unit), MONEY_W],
      ['기준일', xlDate(v.refDate), DATE]
    ];
    ruleRows.forEach(function (row, i) {
      var rr = 5 + i;
      put(ws, rr, 1, row[0], { bold: true, fill: SOFT_BG });
      put(ws, rr, 2, row[1], { align: 'left', numFmt: row[2] || undefined, fill: SOFT_BG });
      put(ws, rr, 3, '', { fill: SOFT_BG });
      ws.mergeCells(rr, 3, rr, 8);
      styleRange(ws, rr, 3, rr, 8, { fill: SOFT_BG });
    });
    put(ws, 11, 1, '규칙', { bold: true, fill: SOFT_BG });
    put(ws, 11, 2, ruleSummary(s.rule),
      { size: 9.5, fill: SOFT_BG, wrap: true });
    ws.mergeCells(11, 2, 11, 8);
    styleRange(ws, 11, 2, 11, 8, { size: 9.5, fill: SOFT_BG, wrap: true });
    ws.getRow(11).height = 30;

    /* ---- 회원별 요약 ---- */
    r = 13;
    sectionBar(ws, r, 6, '회원별 요약 (아래 표와 수식으로 연결)');
    header(ws, r + 1, ['번호', '이름', '총 입금', '미납 회차', '미납액', '상태']);
    var m0 = r + 2;
    var totIn = 0, totUnpaid = 0, totCount = 0;
    members.forEach(function (nm, i) {
      var rr = m0 + i;
      var t = book.members[i] ? book.members[i].totals : { inSum: 0, unpaidCount: 0, unpaidSum: 0 };
      put(ws, rr, 1, i + 1, { align: 'center', fill: i % 2 ? SOFT_BG : undefined });
      put(ws, rr, 2, nm, { bold: true, fill: i % 2 ? SOFT_BG : undefined });
      put(ws, rr, 3, {
        formula: "SUMIFS('" + S2 + "'!$J:$J,'" + S2 + "'!$C:$C,$B" + rr + ')',
        result: Math.round(t.inSum)
      }, { align: 'right', numFmt: MONEY, fill: i % 2 ? SOFT_BG : undefined });
      put(ws, rr, 4, {
        formula: "COUNTIFS('" + S2 + "'!$C:$C,$B" + rr + ",'" + S2 + "'!$H:$H,\">0\")",
        result: t.unpaidCount
      }, { align: 'center', fill: i % 2 ? SOFT_BG : undefined });
      put(ws, rr, 5, {
        formula: "SUMIFS('" + S2 + "'!$H:$H,'" + S2 + "'!$C:$C,$B" + rr + ')',
        result: Math.round(t.unpaidSum)
      }, { align: 'right', numFmt: MONEY, fill: i % 2 ? SOFT_BG : undefined });
      put(ws, rr, 6, {
        formula: 'IF($E' + rr + '>0,"미납 있음",IF($C' + rr + '>0,"완납","기록 없음"))',
        result: t.unpaidSum > 0 ? '미납 있음' : (t.inSum > 0 ? '완납' : '기록 없음')
      }, { align: 'center', fill: t.unpaidSum > 0 ? 'FFFBE6E3' : (i % 2 ? SOFT_BG : undefined) });
      totIn += Math.round(t.inSum);
      totUnpaid += Math.round(t.unpaidSum);
      totCount += t.unpaidCount;
    });
    var mEnd = m0 + members.length - 1;
    var tRow = mEnd + 1;
    ws.mergeCells(tRow, 1, tRow, 2);
    put(ws, tRow, 1, '합계', { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    styleRange(ws, tRow, 1, tRow, 2, { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 3, { formula: 'SUM(C' + m0 + ':C' + mEnd + ')', result: totIn },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 4, { formula: 'SUM(D' + m0 + ':D' + mEnd + ')', result: totCount },
      { bold: true, align: 'center', fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 5, { formula: 'SUM(E' + m0 + ':E' + mEnd + ')', result: totUnpaid },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 6, '', { fill: TOTAL_BG, border: { top: DBL } });

    /* ---- 월별 정산 ---- */
    r = tRow + 2;
    sectionBar(ws, r, 8, '월별 정산 (전월 이월 + 수입 − 지출 = 월말 잔액 · 모두 셀 수식)');
    header(ws, r + 1, ['월', '전월 이월', '회비 수입', '벌금 수입', '지출', '월말 잔액', '미납 인원', '미납액']);
    var h0 = r + 2;
    var startCell = "'" + S1 + "'!$B$6";

    v.months.forEach(function (mon, i) {
      var rr = h0 + i;
      var band = i % 2 ? SOFT_BG : undefined;
      var isEx = mon.state === 'excluded';
      put(ws, rr, 1, mon.month, { align: 'center', bold: true, numFmt: '0"월"', fill: band });
      var carr = i === 0
        ? { formula: '$B$7', result: Math.round(mon.carryIn) }
        : { formula: 'F' + (rr - 1), result: Math.round(mon.carryIn) };
      put(ws, rr, 2, carr, { align: 'right', numFmt: MONEY, fill: band });
      put(ws, rr, 3, {
        formula: 'IF($A' + rr + '<' + startCell + ',0,SUMIFS(\'' + S2 + '\'!$E:$E,\'' + S2 + '\'!$B:$B,$A' + rr + '))',
        result: Math.round(mon.feeIn)
      }, { align: 'right', numFmt: MONEY, fill: band });
      put(ws, rr, 4, {
        formula: 'IF($A' + rr + '<' + startCell + ',0,SUMIFS(\'' + S2 + '\'!$F:$F,\'' + S2 + '\'!$B:$B,$A' + rr + '))',
        result: Math.round(mon.penIn)
      }, { align: 'right', numFmt: MONEY, fill: band });
      put(ws, rr, 5, {
        formula: 'IF($A' + rr + '<' + startCell + ',0,SUMIFS(\'' + S3 + '\'!$F:$F,\'' + S3 + '\'!$A:$A,$A' + rr + '))',
        result: Math.round(mon.exp)
      }, { align: 'right', numFmt: MONEY, fill: band });
      put(ws, rr, 6, { formula: 'B' + rr + '+C' + rr + '+D' + rr + '-E' + rr, result: Math.round(mon.carryOut) },
        { align: 'right', numFmt: MONEY, bold: true, fill: band });
      put(ws, rr, 7, {
        formula: 'IF($A' + rr + '<' + startCell + ',0,COUNTIFS(\'' + S2 + '\'!$B:$B,$A' + rr + ',\'' + S2 + '\'!$H:$H,">0"))',
        result: mon.unpaidCount
      }, { align: 'center', fill: band });
      put(ws, rr, 8, {
        formula: 'IF($A' + rr + '<' + startCell + ',0,SUMIFS(\'' + S2 + '\'!$H:$H,\'' + S2 + '\'!$B:$B,$A' + rr + '))',
        result: Math.round(mon.unpaidSum)
      }, { align: 'right', numFmt: MONEY, fill: band });
      if (isEx) {
        put(ws, rr, 1, mon.month + ' (제외)', { align: 'center', size: 9, color: 'FF8D959F' });
      }
    });
    var hEnd = h0 + 11;
    var yRow = hEnd + 1;
    ws.mergeCells(yRow, 1, yRow, 1);
    put(ws, yRow, 1, '연간', { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, yRow, 2, { formula: '$B$7', result: Math.round(v.baseCarry) },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, yRow, 3, { formula: 'SUM(C' + h0 + ':C' + hEnd + ')', result: Math.round(v.totals.feeIn) },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, yRow, 4, { formula: 'SUM(D' + h0 + ':D' + hEnd + ')', result: Math.round(v.totals.penIn) },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, yRow, 5, { formula: 'SUM(E' + h0 + ':E' + hEnd + ')', result: Math.round(v.totals.exp) },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, yRow, 6, { formula: 'F' + hEnd, result: Math.round(v.yearEnd) },
      { bold: true, align: 'right', numFmt: MONEY_W, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, yRow, 7, { formula: 'SUM(G' + h0 + ':G' + hEnd + ')', result: 0 },
      { bold: true, align: 'center', fill: TOTAL_BG, border: { top: DBL } });
    put(ws, yRow, 8, { formula: 'SUM(H' + h0 + ':H' + hEnd + ')', result: Math.round(v.months[v.months.length - 1].unpaidSum) },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });

    var noteRow = yRow + 2;
    ws.mergeCells(noteRow, 1, noteRow, 8);
    put(ws, noteRow, 1,
      '※ 이 시트의 회비·벌금·지출·잔액은 아래 시트(월별_회비납부 · 지출내역 · 개인별_입출금내역)를 SUMIFS 로 참조하는 수식입니다. ' +
      '값을 직접 고치지 말고 원본 시트를 고치면 자동으로 다시 계산됩니다. ' +
      '집계 시작 월(' + v.startMonth + '월)보다 앞선 달은 0으로 잡힙니다.',
      { size: 9, color: 'FF5F6874', wrap: true, border: false });
    ws.getRow(noteRow).height = 32;

    return ws;
  }

  /* ============================================================
     2) 월별_회비납부
     ============================================================ */

  function statusOf(row, v, m) {
    if (m < v.startMonth) return '제외';
    if (row.status === 'planned') return '예정';
    return row.statusLabel;
  }

  function buildMonthlySheet(wb, d) {
    var ws = wb.addWorksheet(S2, {
      views: [{ state: 'frozen', ySplit: 2 }],
      properties: { defaultRowHeight: 19, tabColor: { argb: 'FF2B5C86' } }
    });
    ws.columns = [
      { width: 7 },   /* A 연 */
      { width: 7 },   /* B 월 */
      { width: 13 },  /* C 회원 */
      { width: 9 },   /* D 입금일 */
      { width: 11 },  /* E 회비 */
      { width: 11 },  /* F 벌금 */
      { width: 12 },  /* G 납부 합계 */
      { width: 11 },  /* H 미납액 */
      { width: 11 },  /* I 상태 */
      { width: 12 },  /* J 실제 입금액 */
      { width: 9 },   /* K 입금 건수 */
      { width: 16 },  /* L 입금 내역 */
      { width: 9 }    /* M 벌금 단위 */
    ];

    var v = d.view;
    var members = d.members;
    title(ws, 13, v.year + '년 월별 회비 납부',
      '입금일을 고치면 회비·벌금·합계·미납액과 요약 시트가 함께 다시 계산됩니다 (회비 ' + fmt(d.settings.fee) + '원 · 벌금 1단위 ' + fmt(d.settings.unit) + '원)');
    header(ws, 3, ['연도', '월', '회원', '입금일', '회비', '벌금', '납부 합계', '미납액', '상태', '실제 입금액', '입금 건수', '입금 내역', '벌금 단위']);

    var r0 = 4;
    var row = r0;
    v.months.forEach(function (mon, mi) {
      mon.rows.forEach(function (w, ri) {
        var band = (ri % 2) ? SOFT_BG : undefined;
        var st = statusOf(w, v, mon.month);
        var stStyle = STATUS_STYLE[st] || STATUS_STYLE['제외'];
        put(ws, row, 1, v.year, { align: 'center', fill: band, numFmt: '0' });
        put(ws, row, 2, mon.month, { align: 'center', fill: band, numFmt: '0' });
        put(ws, row, 3, members[ri], { bold: true, fill: band });
        if (w.day === null || st === '제외' || st === '면제') put(ws, row, 4, '', { align: 'center', fill: band });
        else put(ws, row, 4, w.day, { align: 'center', fill: band, numFmt: '0"일"' });

        put(ws, row, 5, {
          formula: 'IF(OR($I' + row + '="제외",$I' + row + '="면제"),0,\'' + S1 + '\'!$B$8)',
          result: Math.round(w.fee)
        }, { align: 'right', numFmt: MONEY, fill: band });
        put(ws, row, 6, {
          formula: 'IF(OR($I' + row + '="제외",$I' + row + '="면제"),0,$M' + row + '*\'' + S1 + '\'!$B$9)',
          result: Math.round(w.penalty)
        }, { align: 'right', numFmt: MONEY, fill: band });
        put(ws, row, 7, { formula: '$E' + row + '+$F' + row, result: Math.round(w.total) },
          { align: 'right', numFmt: MONEY, bold: true, fill: band });
        put(ws, row, 8, {
          formula: 'IF(OR($I' + row + '="제외",$I' + row + '="면제"),0,IF($J' + row + '<$G' + row + ',$G' + row + '-$J' + row + ',0))',
          result: Math.round(w.unpaid)
        }, { align: 'right', numFmt: MONEY, fill: band });
        put(ws, row, 9, st, {
          align: 'center', bold: true, fill: stStyle.bg, color: stStyle.fg
        });
        put(ws, row, 10, Math.round(w.actual), { align: 'right', numFmt: MONEY, fill: band });
        put(ws, row, 11, w.txnCount || (w.day !== null ? 1 : 0), { align: 'center', fill: band });
        put(ws, row, 12, w.derived && w.txnDays.length ? w.txnDays.join('·') + '일' : (w.day !== null ? w.day + '일' : ''),
          { align: 'center', size: 9, fill: band });
        put(ws, row, 13, w.units, { align: 'center', size: 9, fill: band, color: 'FF8D959F' });
        row++;
      });
    });
    var last = row - 1;

    /* 합계 */
    row = last + 1;
    ws.mergeCells(row, 1, row, 4);
    put(ws, row, 1, '합계', { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    styleRange(ws, row, 1, row, 4, { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 5, { formula: 'SUM(E' + r0 + ':E' + last + ')', result: Math.round(v.totals.feeIn) },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 6, { formula: 'SUM(F' + r0 + ':F' + last + ')', result: Math.round(v.totals.penIn) },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 7, { formula: 'SUM(G' + r0 + ':G' + last + ')', result: Math.round(v.totals.feeIn + v.totals.penIn) },
      { bold: true, align: 'right', numFmt: MONEY_W, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 8, { formula: 'SUM(H' + r0 + ':H' + last + ')',
      result: Math.round(v.months.reduce(function (a, m) { return a + m.unpaidSum; }, 0)) },
      { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 9, '', { fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 10, { formula: 'SUM(J' + r0 + ':J' + last + ')',
      result: Math.round(v.months.reduce(function (a, m) {
        return a + m.rows.reduce(function (b, x) { return b + x.actual; }, 0);
      }, 0)) }, { bold: true, align: 'right', numFmt: MONEY, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 11, { formula: 'SUM(K' + r0 + ':K' + last + ')',
      result: v.months.reduce(function (a, m) {
        return a + m.rows.reduce(function (b, x) { return b + (x.txnCount || (x.day !== null ? 1 : 0)); }, 0);
      }, 0) }, { bold: true, align: 'center', fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 12, '', { fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 13, '', { fill: TOTAL_BG, border: { top: DBL } });

    var noteRow = row + 2;
    ws.mergeCells(noteRow, 1, noteRow, 13);
    put(ws, noteRow, 1,
      '※ 회비는 요약_이월금의 월 회비를, 벌금은 벌금 단위×단위 수( M열 )를 수식으로 불러옵니다. ' +
      '한 사람이 한 달에 여러 번 입금하면 실제 입금액은 합계, 입금일은 가장 늦은 날짜로 잡혀 상태·벌금이 정해집니다.',
      { size: 9, color: 'FF5F6874', wrap: true, border: false });
    ws.getRow(noteRow).height = 30;
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: last, column: 13 } };
    return ws;
  }

  /* ============================================================
     3) 지출내역
     ============================================================ */

  function expenseRows(d) {
    var v = d.view;
    var members = d.members;
    var out = [];
    (d.expenses || []).forEach(function (x) {
      var p = parseISO(x.date);
      if (!p || p.y !== v.year) return;
      out.push({
        month: p.m,
        date: x.date,
        desc: x.desc,
        method: x.method || '기타',
        who: (x.memberIdx === null || x.memberIdx === undefined) ? '모임 공통' : (members[x.memberIdx] || '회원 ' + (x.memberIdx + 1)),
        amount: x.amount,
        memo: x.memo || '',
        memberIdx: x.memberIdx
      });
    });
    (d.txns || []).forEach(function (t) {
      if (t.kind !== 'out') return;
      var p = parseISO(t.date);
      if (!p || p.y !== v.year) return;
      out.push({
        month: p.m,
        date: t.date,
        desc: t.description || t.category || '개인 출금',
        method: '계좌이체',
        who: (t.memberIdx === null || t.memberIdx === undefined) ? '모임 공통' : (members[t.memberIdx] || '회원 ' + (t.memberIdx + 1)),
        amount: t.amount,
        memo: t.memo || '',
        memberIdx: t.memberIdx
      });
    });
    out.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return String(a.desc).localeCompare(String(b.desc));
    });
    return out;
  }

  function buildExpenseSheet(wb, d) {
    var ws = wb.addWorksheet(S3, {
      views: [{ state: 'frozen', ySplit: 2 }],
      properties: { defaultRowHeight: 19, tabColor: { argb: 'FFA9382C' } }
    });
    ws.columns = [
      { width: 7 }, { width: 13 }, { width: 26 }, { width: 12 },
      { width: 14 }, { width: 14 }, { width: 26 }
    ];
    var v = d.view;
    var list = expenseRows(d);
    title(ws, 7, v.year + '년 지출 내역',
      '지출 ' + list.length + '건 · 합계 ' + fmt(list.reduce(function (a, x) { return a + x.amount; }, 0)) + '원' +
      ' · 관련 회원을 고르면 개인별 내역에도 함께 보입니다');
    header(ws, 3, ['월', '날짜', '사용 내용', '결제수단', '관련 회원', '금액', '메모']);

    var r0 = 4;
    list.forEach(function (x, i) {
      var rr = r0 + i;
      var band = i % 2 ? SOFT_BG : undefined;
      put(ws, rr, 1, x.month, { align: 'center', numFmt: '0"월"', fill: band });
      put(ws, rr, 2, xlDate(x.date), { align: 'center', numFmt: DATE, fill: band });
      put(ws, rr, 3, x.desc, { fill: band });
      put(ws, rr, 4, x.method, { align: 'center', fill: band });
      put(ws, rr, 5, x.who, { align: 'center', fill: band, color: x.memberIdx === null || x.memberIdx === undefined ? 'FF8D959F' : 'FF2B5C86' });
      put(ws, rr, 6, Math.round(x.amount), { align: 'right', numFmt: MONEY, color: 'FFA9382C', fill: band });
      put(ws, rr, 7, x.memo, { size: 9.5, fill: band });
    });
    var last = r0 + Math.max(0, list.length - 1);
    var tRow = Math.max(last + 1, r0);
    ws.mergeCells(tRow, 1, tRow, 5);
    put(ws, tRow, 1, '지출 합계', { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    styleRange(ws, tRow, 1, tRow, 5, { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 6, { formula: 'SUM(F' + r0 + ':F' + last + ')', result: Math.round(list.reduce(function (a, x) { return a + x.amount; }, 0)) },
      { bold: true, align: 'right', numFmt: MONEY_W, fill: TOTAL_BG, border: { top: DBL }, color: 'FFA9382C' });
    put(ws, tRow, 7, '', { fill: TOTAL_BG, border: { top: DBL } });

    /* 회원별 지출 합계 */
    var s0 = tRow + 2;
    sectionBar(ws, s0, 7, '관련 회원별 지출 (SUMIFS)');
    header(ws, s0 + 1, ['', '관련 회원', '', '', '', '금액', '']);
    var names = ['모임 공통'].concat(d.members);
    names.forEach(function (nm, i) {
      var rr = s0 + 2 + i;
      put(ws, rr, 2, nm, { bold: nm === '모임 공통', fill: i % 2 ? SOFT_BG : undefined });
      put(ws, rr, 6, {
        formula: 'SUMIFS($F$' + r0 + ':$F$' + last + ',$E$' + r0 + ':$E$' + last + ',$B' + rr + ')',
        result: Math.round(list.filter(function (x) { return x.who === nm; }).reduce(function (a, x) { return a + x.amount; }, 0))
      }, { align: 'right', numFmt: MONEY, fill: i % 2 ? SOFT_BG : undefined });
    });
    var eRow = s0 + 2 + names.length;
    ws.mergeCells(eRow, 2, eRow, 5);
    put(ws, eRow, 2, '합계', { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    styleRange(ws, eRow, 2, eRow, 5, { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, eRow, 6, { formula: 'SUM(F' + (s0 + 2) + ':F' + (eRow - 1) + ')',
      result: Math.round(list.reduce(function (a, x) { return a + x.amount; }, 0)) },
      { bold: true, align: 'right', numFmt: MONEY_W, fill: TOTAL_BG, border: { top: DBL } });

    var noteRow = eRow + 2;
    ws.mergeCells(noteRow, 1, noteRow, 7);
    put(ws, noteRow, 1,
      '※ 1월~12월 지출을 모두 담았습니다. 집계 시작 월 이전 지출은 잔액 계산(요약_이월금)에서 빠집니다. ' +
      '금액은 F열 수식(SUM)으로 합계가 잡히고, 관련 회원별 금액은 SUMIFS 로 계산됩니다.',
      { size: 9, color: 'FF5F6874', wrap: true, border: false });
    ws.getRow(noteRow).height = 30;
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: last, column: 7 } };
    return ws;
  }

  /* ============================================================
     4) 개인별_입출금내역
     ============================================================ */

  function sourceLabel(src) {
    if (src === 'kakao') return '카뱅';
    if (src === 'legacy') return '월별 회비';
    if (src === 'payment') return '월별 회비';
    if (src === 'expense') return '지출';
    return '직접입력';
  }

  function ledgerRows(d) {
    var v = d.view;
    var book = d.book;
    var rows = [];
    book.members.forEach(function (mem) {
      var mi = mem.index;
      mem.months.forEach(function (mo) {
        if (mo.excluded) return;
        mo.inList.forEach(function (t) {
          rows.push({
            idx: mi, member: mem.name, year: v.year, month: mo.month, date: t.date,
            kind: '입금', item: (t.category ? t.category + ' ' : '') + (t.description || '입금'),
            amount: t.amount, source: sourceLabel(t.source), memo: t.memo || ''
          });
        });
        mo.outList.forEach(function (t) {
          rows.push({
            idx: mi, member: mem.name, year: v.year, month: mo.month, date: t.date,
            kind: '출금', item: (t.category ? t.category + ' ' : '') + (t.description || '출금'),
            amount: t.amount, source: sourceLabel(t.source), memo: t.memo || ''
          });
        });
        mo.expList.forEach(function (x) {
          rows.push({
            idx: mi, member: mem.name, year: v.year, month: mo.month, date: x.date,
            kind: '출금', item: x.description || '지출', amount: x.amount,
            source: '지출', memo: (x.method ? x.method : '') + (x.memo ? ' · ' + x.memo : '')
          });
        });
      });
    });
    rows.sort(function (a, b) {
      if (a.idx !== b.idx) return a.idx - b.idx;
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return a.kind < b.kind ? -1 : 1;
    });
    return rows;
  }

  function buildLedgerSheet(wb, d) {
    var ws = wb.addWorksheet(S4, {
      views: [{ state: 'frozen', ySplit: 2 }],
      properties: { defaultRowHeight: 19, tabColor: { argb: 'FF6D4A8C' } }
    });
    ws.columns = [
      { width: 13 }, { width: 7 }, { width: 7 }, { width: 13 },
      { width: 8 }, { width: 28 }, { width: 14 }, { width: 11 }, { width: 26 }
    ];
    var v = d.view;
    var list = ledgerRows(d);
    var inSum = list.filter(function (x) { return x.kind === '입금'; }).reduce(function (a, x) { return a + x.amount; }, 0);
    var outSum = list.filter(function (x) { return x.kind === '출금'; }).reduce(function (a, x) { return a + x.amount; }, 0);
    title(ws, 9, v.year + '년 개인별 입출금 내역',
      '입금 ' + fmt(inSum) + '원 · 출금 ' + fmt(outSum) + '원 · ' + list.length + '건 · ' + v.startMonth + '월부터');
    header(ws, 3, ['회원', '연', '월', '날짜', '구분', '항목', '금액', '출처', '메모']);

    var r0 = 4;
    list.forEach(function (x, i) {
      var rr = r0 + i;
      var band = i % 2 ? SOFT_BG : undefined;
      var isOut = x.kind === '출금';
      put(ws, rr, 1, x.member, { bold: true, fill: band });
      put(ws, rr, 2, x.year, { align: 'center', fill: band, numFmt: '0' });
      put(ws, rr, 3, x.month, { align: 'center', fill: band, numFmt: '0' });
      put(ws, rr, 4, xlDate(x.date), { align: 'center', numFmt: DATE, fill: band });
      put(ws, rr, 5, x.kind, {
        align: 'center', bold: true, fill: isOut ? 'FFFBE6E3' : 'FFE3F1E9',
        color: isOut ? 'FFA9382C' : 'FF2C6A4F'
      });
      put(ws, rr, 6, x.item, { fill: band });
      put(ws, rr, 7, (isOut ? -1 : 1) * Math.round(x.amount), {
        align: 'right', numFmt: MONEY, color: isOut ? 'FFA9382C' : 'FF2C6A4F', fill: band
      });
      put(ws, rr, 8, x.source, { align: 'center', size: 9, fill: band });
      put(ws, rr, 9, x.memo, { size: 9.5, fill: band });
    });
    var last = r0 + Math.max(0, list.length - 1);

    /* 합계 */
    var tRow = Math.max(last + 1, r0);
    ws.mergeCells(tRow, 1, tRow, 4);
    put(ws, tRow, 1, '합계', { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    styleRange(ws, tRow, 1, tRow, 4, { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 5, '', { fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 6, { formula: 'COUNTIF(E' + r0 + ':E' + last + ',"입금")&"건 입금 / "&COUNTIF(E' + r0 + ':E' + last + ',"출금")&"건 출금"',
      result: list.filter(function (x) { return x.kind === '입금'; }).length + '건 입금 / ' +
        list.filter(function (x) { return x.kind === '출금'; }).length + '건 출금' },
      { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 7, { formula: 'SUMIFS(G' + r0 + ':G' + last + ',E' + r0 + ':E' + last + ',"입금")' +
      '+SUMIFS(G' + r0 + ':G' + last + ',E' + r0 + ':E' + last + ',"출금")',
      result: Math.round(inSum - outSum) },
      { bold: true, align: 'right', numFmt: MONEY_W, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 8, '', { fill: TOTAL_BG, border: { top: DBL } });
    put(ws, tRow, 9, '입금 '+'', { fill: TOTAL_BG, border: { top: DBL } });

    /* 회원별 요약 */
    var s0 = tRow + 2;
    sectionBar(ws, s0, 9, '회원별 입출금 합계 (SUMIFS)');
    header(ws, s0 + 1, ['회원', '', '', '', '', '입금 합계', '출금 합계', '차액', '']);
    var row = s0 + 2;
    d.members.forEach(function (nm, i) {
      var ins = list.filter(function (x) { return x.member === nm && x.kind === '입금'; })
        .reduce(function (a, x) { return a + x.amount; }, 0);
      var outs = list.filter(function (x) { return x.member === nm && x.kind === '출금'; })
        .reduce(function (a, x) { return a + x.amount; }, 0);
      put(ws, row, 1, nm, { bold: true, fill: i % 2 ? SOFT_BG : undefined });
      put(ws, row, 6, {
        formula: 'SUMIFS($G$' + r0 + ':$G$' + last + ',$A$' + r0 + ':$A$' + last + ',$A' + row + ',$E$' + r0 + ':$E$' + last + ',"입금")',
        result: Math.round(ins)
      }, { align: 'right', numFmt: MONEY, color: 'FF2C6A4F', fill: i % 2 ? SOFT_BG : undefined });
      put(ws, row, 7, {
        formula: 'SUMIFS($G$' + r0 + ':$G$' + last + ',$A$' + r0 + ':$A$' + last + ',$A' + row + ',$E$' + r0 + ':$E$' + last + ',"출금")',
        result: Math.round(outs)
      }, { align: 'right', numFmt: MONEY, color: 'FFA9382C', fill: i % 2 ? SOFT_BG : undefined });
      put(ws, row, 8, { formula: 'F' + row + '+G' + row, result: Math.round(ins - outs) },
        { bold: true, align: 'right', numFmt: MONEY, fill: i % 2 ? SOFT_BG : undefined });
      row++;
    });
    var mEnd = row - 1;
    put(ws, row, 1, '합계', { bold: true, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 6, { formula: 'SUM(F' + (s0 + 2) + ':F' + mEnd + ')', result: Math.round(inSum) },
      { bold: true, align: 'right', numFmt: MONEY_W, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 7, { formula: 'SUM(G' + (s0 + 2) + ':G' + mEnd + ')', result: Math.round(outSum) },
      { bold: true, align: 'right', numFmt: MONEY_W, fill: TOTAL_BG, border: { top: DBL } });
    put(ws, row, 8, { formula: 'SUM(H' + (s0 + 2) + ':H' + mEnd + ')', result: Math.round(inSum - outSum) },
      { bold: true, align: 'right', numFmt: MONEY_W, fill: TOTAL_BG, border: { top: DBL } });

    var noteRow = row + 2;
    ws.mergeCells(noteRow, 1, noteRow, 9);
    put(ws, noteRow, 1,
      '※ 출처: 직접입력(개인별 내역에서 추가) · 카뱅(거래내역 불러오기) · 월별 회비(예전 표에서 옮긴 입금) · 지출(지출내역의 관련 회원 지출). ' +
      '집계 시작 월(' + v.startMonth + '월) 이전 기록은 이 표에서 빠집니다.',
      { size: 9, color: 'FF5F6874', wrap: true, border: false });
    ws.getRow(noteRow).height = 30;
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: last, column: 9 } };
    return ws;
  }

  function fmt(n) {
    var v = Math.round(Number(n) || 0);
    var s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (v < 0 ? '-' : '') + s;
  }

  /* ============================================================
     공개 API
     ============================================================ */

  function filename(year, now, title) {
    var d = now || new Date();
    var stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
    var name = String(title || '').replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name) name = TITLE_DEFAULT;
    return name + '_' + year + '년_' + stamp + '.xlsx';
  }

  function build(opts) {
    if (!root.ExcelJS) throw new Error('exceljs');
    opts = opts || {};
    var views = opts.views || {};
    var wb = new root.ExcelJS.Workbook();
    var name = titleOf(opts.settings || {});
    wb.creator = name;
    wb.lastModifiedBy = name;
    wb.created = opts.now || new Date();
    wb.modified = wb.created;
    wb.title = name + ' ' + (opts.view ? opts.view.year : '') + '년';

    /* 앱 화면에서 만든 계산 결과를 그대로 쓴다 */
    var d = {
      settings: opts.settings || {},
      members: opts.members || [],
      expenses: opts.expenses || [],
      txns: opts.txns || [],
      view: opts.view,
      book: opts.book
    };
    buildSummarySheet(wb, d);
    buildMonthlySheet(wb, d);
    buildExpenseSheet(wb, d);
    buildLedgerSheet(wb, d);
    return wb;
  }

  root.MoimExcel = {
    build: build,
    filename: filename,
    titleOf: titleOf,
    ruleSummary: ruleSummary,
    sheetNames: [S1, S2, S3, S4],
    statusStyle: STATUS_STYLE
  };
}(typeof globalThis !== 'undefined' ? globalThis : this));
