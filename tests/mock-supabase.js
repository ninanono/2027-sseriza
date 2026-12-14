/* ============================================================
   테스트용 가짜 Supabase 클라이언트
   실제 supabase-js 와 같은 모양(체인 API)만 흉내 낸다.
   - 읽기: 누구나 / 쓰기: 로그인(session) 없으면 RLS 오류(42501)
   - 실시간: 채널 구독자에게 postgres_changes 이벤트를 흘려보낸다
   ============================================================ */
(function (root) {
  'use strict';

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  var DB = {
    moim_settings: [{
      id: 1, year: 2026, start_month: 12, base_carry: 120000, fee: 20000, unit: 10000, ref_date: null,
      title: '쎄리자 회비 장부', due_day: 5, grace_day: 5,
      tiers: [{ fromDay: 6, units: 1 }, { fromDay: 15, units: 2 }, { fromDay: 22, units: 3 }, { fromDay: 29, units: 4 }]
    }],
    moim_members: [
      { idx: 0, name: '김민수' }, { idx: 1, name: '박지훈' }, { idx: 2, name: '이서연' }, { idx: 3, name: '최동현' },
      { idx: 4, name: '정하늘' }, { idx: 5, name: '한유진' }, { idx: 6, name: '오세훈' }, { idx: 7, name: '윤가은' }
    ],
    moim_payments: [
      { year: 2026, month: 12, member_idx: 0, pay_day: 3, actual_amount: null },
      { year: 2026, month: 12, member_idx: 1, pay_day: 5, actual_amount: null },
      { year: 2026, month: 12, member_idx: 2, pay_day: 7, actual_amount: null },
      { year: 2026, month: 12, member_idx: 3, pay_day: 8, actual_amount: null },
      { year: 2026, month: 12, member_idx: 4, pay_day: 4, actual_amount: 20000 },
      { year: 2026, month: 12, member_idx: 5, pay_day: 11, actual_amount: null }
    ],
    moim_expenses: [
      { id: 'e1', spent_on: '2026-12-06', description: '송년회 고기·숯', amount: 46000, method: '계좌이체', memo: '영수증 있음', member_idx: null },
      { id: 'e2', spent_on: '2026-12-12', description: '케이크', amount: 18000, method: '카드', memo: '', member_idx: null }
    ],
    /* 개인별 입출금 원장 — 기존 납부와 같은 합계가 되도록 맞춰 둔 여러 건 */
    moim_transactions: [
      { id: 'tx-a', year: 2026, month: 12, member_idx: 0, tx_date: '2026-12-03', kind: 'in', category: '회비', description: '12월 회비', amount: 20000, source: 'manual', memo: '' },
      { id: 'tx-b', year: 2026, month: 12, member_idx: 4, tx_date: '2026-12-01', kind: 'in', category: '회비', description: '12월 회비 1차', amount: 5000, source: 'manual', memo: '' },
      { id: 'tx-c', year: 2026, month: 12, member_idx: 4, tx_date: '2026-12-04', kind: 'in', category: '회비', description: '12월 회비 2차', amount: 15000, source: 'manual', memo: '' }
    ],
    /* v5 — 공지 · 전화번호(비공개) */
    moim_notices: [],
    moim_member_contacts: [
      { member_idx: 0, phone: '01011112222' },
      { member_idx: 3, phone: '01044445555' },
      { member_idx: 6, phone: '01077778888' },
      { member_idx: 7, phone: '01088889999' }
    ]
  };

  /* v5 를 아직 안 만든 DB 흉내용 */
  var v5Off = false;
  /* v7(exempt · custom_fee)을 아직 안 만든 DB 흉내용 */
  var v7Off = false;

  var missing = {};            /* 표가 없는 상황을 흉내 낼 때 */

  function isMissing(t) { return !!missing[t] || (v5Off && (t === 'moim_notices' || t === 'moim_member_contacts')); }
  function missingError(t) {
    return { data: null, error: { code: '42P01', message: 'relation "public.' + t + '" does not exist' } };
  }

  var users = { 'admin@example.com': 'secret123' };
  var session = null;
  var authCbs = [];
  var subscriptions = [];      /* [{table, cb}] (채널별 배열 묶음) */
  var channels = [];

  /* 문자 자동 입력(v3) 흔내 — 실제 SQL 함수 대신 같은 모양으로 답한다 */
  var SMS = { webhook_token: 'sms0token0for0test0only0abcdef', account_tail: '0273', card_tail: '2687' };
  var rpcMissing = {};         /* 함수를 아직 안 만든 상황 */
  var oldLimit = {};           /* v4 전 "idx 0~7" 제약을 흉내 낼 때 */

  function notify(table, type) {
    channels.forEach(function (subs) {
      subs.forEach(function (s) {
        if (s.table !== table) return;
        setTimeout(function () { s.cb({ eventType: type, table: table, new: {}, old: {} }); }, 10);
      });
    });
  }

  /* ---------- v5 함수 흔내 (실제 SQL 대신 같은 모양으로 답한다) ---------- */

  function todayLocal() {
    var d = new Date();
    return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
  }

  function unpaidTargets(args) {
    var C = root.MoimCore;
    var st = DB.moim_settings[0] || {};
    var t = todayLocal();
    var y = args.p_year ? Math.round(Number(args.p_year)) : t.y;
    var m = args.p_month ? Math.round(Number(args.p_month)) : t.m;
    var rule = C ? C.normRule({ dueDay: st.due_day, graceDay: st.grace_day, tiers: st.tiers })
                 : { dueDay: 5, graceDay: 5, tiers: [] };
    var fee = Math.round(Number(st.fee || 20000));
    var unit = Math.round(Number(st.unit || 10000));
    var start = Math.round(Number(st.start_month || 1));
    var out = [];
    if (m < start) return { ok: true, year: y, month: m, count: 0, targets: [], note: 'before_start' };
    var elapsed = Math.round((Date.UTC(y, m - 1, t.d) - Date.UTC(y, m - 1, 1)) / 86400000);
    (DB.moim_members || []).forEach(function (mem) {
      var idx = Math.round(Number(mem.idx));
      var ins = (DB.moim_transactions || []).filter(function (x) {
        return x.kind === 'in' && Math.round(Number(x.member_idx)) === idx &&
          Math.round(Number(x.year)) === y && Math.round(Number(x.month)) === m;
      });
      var pay = (DB.moim_payments || []).filter(function (p) {
        return Math.round(Number(p.member_idx)) === idx &&
          Math.round(Number(p.year)) === y && Math.round(Number(p.month)) === m;
      })[0] || null;
      var day = null;
      if (ins.length) {
        ins.forEach(function (x) {
          var dd = Math.round(Number(String(x.tx_date).slice(8, 10)));
          if (day === null || dd > day) day = dd;
        });
      } else if (pay && pay.pay_day !== null && pay.pay_day !== undefined) {
        day = Math.round(Number(pay.pay_day));
      }
      var memFee = (mem.custom_fee === null || mem.custom_fee === undefined)
        ? fee : Math.max(0, Math.round(Number(mem.custom_fee)));
      if (pay && pay.exempt) return;             /* 면제한 달은 미납 아님 */
      var units = C ? C.penaltyUnits(day, elapsed, rule) : 0;
      var total = memFee + units * unit;
      var paid;
      if (ins.length) paid = ins.reduce(function (a, x) { return a + Math.round(Number(x.amount)); }, 0);
      else if (pay && pay.actual_amount !== null && pay.actual_amount !== undefined) paid = Math.round(Number(pay.actual_amount));
      else paid = day !== null ? total : 0;
      var short = total - paid;
      if (short <= 0) return;
      var ct = (DB.moim_member_contacts || []).filter(function (c) {
        return Math.round(Number(c.member_idx)) === idx && String(c.phone || '') !== '';
      })[0];
      if (!ct) return;
      out.push({
        member_idx: idx, name: mem.name, phone: ct.phone,
        due: total, paid: paid, shortage: short,
        message: '[' + (st.title || '모임 회비') + '] ' + y + '년 ' + m + '월 회비\n' + mem.name + '님 ' +
          short + '원이 아직 부족해요.\n납부하시면 입금일을 알려 주세요. 감사합니다!'
      });
    });
    return { ok: true, year: y, month: m, count: out.length, targets: out };
  }

  function pendingNotice() {
    var list = (DB.moim_notices || []).filter(function (n) { return !n.sms_sent_at; })
      .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
    var n = list[0];
    if (!n) return { ok: true, notice: null, recipients: [], count: 0 };
    var tg = Array.isArray(n.target_member_idxs) ? n.target_member_idxs.map(Number) : null;
    var rec = [];
    (DB.moim_members || []).forEach(function (mem) {
      var idx = Math.round(Number(mem.idx));
      if (tg && tg.length && tg.indexOf(idx) < 0) return;
      var ct = (DB.moim_member_contacts || []).filter(function (c) {
        return Math.round(Number(c.member_idx)) === idx && String(c.phone || '') !== '';
      })[0];
      if (!ct) return;
      rec.push({ member_idx: idx, name: mem.name, phone: ct.phone });
    });
    return {
      ok: true,
      notice: { id: n.id, title: n.title, body: n.body, created_at: n.created_at, target_member_idxs: tg },
      count: rec.length, recipients: rec
    };
  }

  function createQuery(table) {
    var q = { table: table, type: 'select', filters: [], order: null, limit: null,
              payload: null, conflict: null, single: false };

    function run() {
      if (isMissing(table)) return missingError(table);
      var rows = DB[table] || (DB[table] = []);

      /* v7 전 DB: exempt · custom_fee 칸이 없다 */
      if (q.type === 'select' && v7Off) {
        var cols = String(q.cols || '');
        if (table === 'moim_payments' && /\bexempt\b/.test(cols)) {
          return { data: null, error: { code: '42703', message: 'column moim_payments.exempt does not exist' } };
        }
        if (table === 'moim_members' && /\bcustom_fee\b/.test(cols)) {
          return { data: null, error: { code: '42703', message: 'column moim_members.custom_fee does not exist' } };
        }
      }

      if (q.type !== 'select' && !session) {
        return { data: null, error: { code: '42501', message: 'new row violates row-level security policy for table "' + table + '"' } };
      }

      if (q.type === 'select') {
        var out = rows.filter(function (r) {
          return q.filters.every(function (f) { return f(r); });
        });
        /* v5 를 안 만들었으면 moim_settings 에 v5 칸이 없다 */
        if (v5Off && table === 'moim_settings') {
          out = out.map(function (r) {
            var c2 = clone(r);
            delete c2.title; delete c2.due_day; delete c2.grace_day; delete c2.tiers;
            return c2;
          });
        }
        if (v7Off && table === 'moim_payments') {
          out = out.map(function (r) { var c2 = clone(r); delete c2.exempt; return c2; });
        }
        if (v7Off && table === 'moim_members') {
          out = out.map(function (r) { var c2 = clone(r); delete c2.custom_fee; return c2; });
        }
        if (q.order) {
          var c = q.order.c, asc = q.order.asc;
          out = out.slice().sort(function (a, b) {
            if (a[c] === b[c]) return 0;
            var v = a[c] > b[c] ? 1 : -1;
            return asc ? v : -v;
          });
        }
        if (q.limit) out = out.slice(0, q.limit);
        if (q.single) return { data: out[0] ? clone(out[0]) : null, error: null };
        return { data: clone(out), error: null };
      }

      if (q.type === 'insert') {
        var list = Array.isArray(q.payload) ? q.payload : [q.payload];
        list.forEach(function (r) { rows.push(r); });
        notify(table, 'INSERT');
        return { data: clone(list), error: null };
      }

      if (q.type === 'upsert') {
        var keys = String(q.conflict || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        var row = q.payload;
        /* v4 전 제약: 회원 번호는 0~7 까지만 */
        if (oldLimit[table] && row && row.idx !== undefined && (row.idx < 0 || row.idx > 7)) {
          return { data: null, error: { code: '23514', message: 'new row for relation "' + table + '" violates check constraint "' + table + '_idx_check"' } };
        }
        var at = -1;
        rows.forEach(function (r, i) {
          var same = keys.length
            ? keys.every(function (k) { return String(r[k]) === String(row[k]); })
            : (r.id !== undefined && row.id !== undefined && String(r.id) === String(row.id));
          if (same) at = i;
        });
        if (at >= 0) rows[at] = Object.assign({}, rows[at], row);
        else rows.push(row);
        notify(table, at >= 0 ? 'UPDATE' : 'INSERT');
        return { data: clone([row]), error: null };
      }

      if (q.type === 'update') {
        var hit = [];
        rows.forEach(function (r) {
          if (q.filters.every(function (f) { return f(r); })) { Object.assign(r, q.payload); hit.push(r); }
        });
        if (hit.length) notify(table, 'UPDATE');
        return { data: clone(hit), error: null };
      }

      if (q.type === 'delete') {
        var keep = [], gone = [];
        rows.forEach(function (r) {
          if (q.filters.every(function (f) { return f(r); })) gone.push(r); else keep.push(r);
        });
        DB[table] = keep;
        if (gone.length) notify(table, 'DELETE');
        return { data: clone(gone), error: null };
      }

      return { data: null, error: null };
    }

    var api = {
      select: function (cols) { q.cols = (cols === undefined || cols === null) ? '*' : cols; return api; },
      eq: function (c, v) { q.filters.push(function (r) { return String(r[c]) === String(v); }); return api; },
      neq: function (c, v) { q.filters.push(function (r) { return String(r[c]) !== String(v); }); return api; },
      gte: function (c, v) { q.filters.push(function (r) { return Number(r[c]) >= Number(v); }); return api; },
      lte: function (c, v) { q.filters.push(function (r) { return Number(r[c]) <= Number(v); }); return api; },
      match: function (o) { Object.keys(o).forEach(function (k) { api.eq(k, o[k]); }); return api; },
      order: function (c, o) { q.order = { c: c, asc: !(o && o.ascending === false) }; return api; },
      limit: function (n) { q.limit = n; return api; },
      maybeSingle: function () { q.single = true; return api; },
      single: function () { q.single = true; return api; },
      insert: function (rows) { q.type = 'insert'; q.payload = clone(rows); return api; },
      upsert: function (row, opts) { q.type = 'upsert'; q.payload = clone(row); q.conflict = (opts && opts.onConflict) || ''; return api; },
      update: function (patch) { q.type = 'update'; q.payload = clone(patch); return api; },
      delete: function () { q.type = 'delete'; return api; },
      then: function (ok, no) { return Promise.resolve().then(run).then(ok, no); }
    };
    return api;
  }

  function fireAuth() {
    authCbs.forEach(function (cb) {
      setTimeout(function () { cb(session ? 'SIGNED_IN' : 'SIGNED_OUT', session); }, 5);
    });
  }

  var client = {
    from: function (table) { return createQuery(table); },
    rpc: function (name, args) {
      if (rpcMissing[name]) {
        return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + name + ' in the schema cache' } });
      }
      if (v5Off && (name === 'get_member_contacts' || name === 'set_member_phone' ||
                    name === 'get_unpaid_sms_targets' || name === 'get_pending_notice_sms' ||
                    name === 'mark_notice_sms_sent' || name === 'clear_member_phones')) {
        return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + name + ' in the schema cache' } });
      }
      args = args || {};

      /* ---------- v5 : 전화번호 · 공지 · 문자 자동화 ---------- */
      if (name === 'get_member_contacts') {
        if (!session) return Promise.resolve({ data: null, error: { code: '42501', message: 'permission denied for function get_member_contacts' } });
        return Promise.resolve({
          data: clone((DB.moim_member_contacts || []).map(function (c) {
            return { member_idx: Math.round(Number(c.member_idx)), phone: String(c.phone || '') };
          })),
          error: null
        });
      }
      if (name === 'set_member_phone') {
        if (!session) return Promise.resolve({ data: null, error: { code: '42501', message: 'permission denied for function set_member_phone' } });
        var pi = Math.round(Number(args.p_idx));
        if (!(DB.moim_members || []).some(function (m) { return Math.round(Number(m.idx)) === pi; })) {
          return Promise.resolve({ data: null, error: { code: '22023', message: '없는 회원 번호예요' } });
        }
        var digits = String(args.p_phone === null || args.p_phone === undefined ? '' : args.p_phone).replace(/[^0-9]/g, '');
        if (digits && (digits.length < 9 || digits.length > 15)) {
          return Promise.resolve({ data: null, error: { code: '22023', message: '전화번호를 확인해 주세요 (숫자 9~15자리)' } });
        }
        DB.moim_member_contacts = (DB.moim_member_contacts || []).filter(function (c) {
          return Math.round(Number(c.member_idx)) !== pi;
        });
        if (digits) DB.moim_member_contacts.push({ member_idx: pi, phone: digits });
        return Promise.resolve({ data: { ok: true, member_idx: pi, phone: digits }, error: null });
      }
      if (name === 'clear_member_phones') {
        if (!session) return Promise.resolve({ data: null, error: { code: '42501', message: 'permission denied for function clear_member_phones' } });
        var nDel = (DB.moim_member_contacts || []).length;
        DB.moim_member_contacts = [];
        return Promise.resolve({ data: { ok: true, deleted: nDel }, error: null });
      }
      if (name === 'get_unpaid_sms_targets' || name === 'get_pending_notice_sms' || name === 'mark_notice_sms_sent') {
        if (!args || args.p_token !== SMS.webhook_token) {
          return Promise.resolve({ data: { ok: false, error: 'unauthorized' }, error: null });
        }
        if (name === 'get_unpaid_sms_targets') return Promise.resolve({ data: unpaidTargets(args), error: null });
        if (name === 'get_pending_notice_sms') return Promise.resolve({ data: pendingNotice(), error: null });
        var nid = String(args.p_notice_id || '');
        var nch = 0;
        (DB.moim_notices || []).forEach(function (n) {
          if (String(n.id) === nid && !n.sms_sent_at) { n.sms_sent_at = new Date().toISOString(); nch++; }
        });
        if (nch) notify('moim_notices', 'UPDATE');
        return Promise.resolve({ data: { ok: true, updated: nch }, error: null });
      }

      if (name === 'get_sms_webhook_info' || name === 'update_sms_config') {
        if (!session) {
          return Promise.resolve({ data: null, error: { code: '42501', message: 'permission denied for function ' + name } });
        }
        if (name === 'update_sms_config') {
          if (args.p_account_tail) SMS.account_tail = String(args.p_account_tail).replace(/[^0-9]/g, '');
          if (args.p_card_tail) SMS.card_tail = String(args.p_card_tail).replace(/[^0-9]/g, '');
          if (args.p_rotate_token) SMS.webhook_token = 'rotated' + Math.random().toString(16).slice(2, 10);
        }
        return Promise.resolve({ data: [Object.assign({}, SMS)], error: null });
      }
      if (name === 'remove_moim_member') {
        if (!session) {
          return Promise.resolve({ data: null, error: { code: '42501', message: 'permission denied for function remove_moim_member' } });
        }
        var ridx = Math.round(Number(args.p_idx));
        var list = DB.moim_members || [];
        if (list.length <= 1) {
          return Promise.resolve({ data: null, error: { code: '22023', message: '인원은 최소 1명은 남겨야 해요' } });
        }
        var hit = list.filter(function (m) { return Math.round(Number(m.idx)) === ridx; })[0];
        if (!hit) {
          return Promise.resolve({ data: null, error: { code: '22023', message: '없는 회원 번호예요' } });
        }
        var removedName = hit.name;
        function shift(table) {
          if (!DB[table]) return 0;
          var gone = 0;
          DB[table] = DB[table].filter(function (r) {
            if (r.member_idx === null || r.member_idx === undefined) return true;
            var n = Math.round(Number(r.member_idx));
            if (n === ridx) { gone++; return false; }
            if (n > ridx) r.member_idx = n - 1;
            return true;
          });
          return gone;
        }
        var payGone = shift('moim_payments');
        var expGone = shift('moim_expenses');
        var txGone = shift('moim_transactions');
        var ctGone = shift('moim_member_contacts');
        DB.moim_members = DB.moim_members.filter(function (m) { return Math.round(Number(m.idx)) !== ridx; });
        DB.moim_members.forEach(function (m) {
          if (Math.round(Number(m.idx)) > ridx) m.idx = Math.round(Number(m.idx)) - 1;
        });
        /* 공지의 문자 발송 대상 번호도 당긴다 */
        (DB.moim_notices || []).forEach(function (n) {
          if (!Array.isArray(n.target_member_idxs)) return;
          n.target_member_idxs = n.target_member_idxs
            .filter(function (x) { return Math.round(Number(x)) !== ridx; })
            .map(function (x) { return Math.round(Number(x)) > ridx ? Math.round(Number(x)) - 1 : Math.round(Number(x)); });
        });
        notify('moim_members', 'DELETE');
        return Promise.resolve({
          data: [{ ok: true, removed: ridx, name: removedName, payments: payGone, expenses: expGone, transactions: txGone, contacts: ctGone, members: DB.moim_members.length }],
          error: null
        });
      }
      return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + name + ' in the schema cache' } });
    },
    auth: {
      getSession: function () { return Promise.resolve({ data: { session: session }, error: null }); },
      onAuthStateChange: function (cb) {
        authCbs.push(cb);
        return { data: { subscription: { unsubscribe: function () {} } } };
      },
      signInWithPassword: function (o) {
        var email = String(o.email || '').trim().toLowerCase();
        if (users[email] && users[email] === o.password) {
          session = { access_token: 'mock-token', user: { id: 'u-admin', email: email } };
          fireAuth();
          return Promise.resolve({ data: { session: session, user: session.user }, error: null });
        }
        return Promise.resolve({
          data: { session: null, user: null },
          error: { code: 'invalid_credentials', message: 'Invalid login credentials' }
        });
      },
      signOut: function () {
        session = null;
        fireAuth();
        return Promise.resolve({ error: null });
      }
    },
    channel: function (name) {
      var subs = [];
      channels.push(subs);
      var ch = {
        on: function (type, filter, cb) {
          if (type === 'postgres_changes' && filter && filter.table) subs.push({ table: filter.table, cb: cb });
          return ch;
        },
        subscribe: function (cb) {
          if (cb) setTimeout(function () { cb('SUBSCRIBED'); }, 5);
          return ch;
        },
        unsubscribe: function () { return Promise.resolve('ok'); }
      };
      return ch;
    },
    removeChannel: function (ch) {
      channels = channels.filter(function (subs) {
        return subs.length !== 0 || subs === undefined;
      });
      try { if (ch && ch.unsubscribe) ch.unsubscribe(); } catch (e) {}
      return Promise.resolve('ok');
    }
  };

  root.supabase = { createClient: function () { return client; }, version: 'mock' };

  root.__MOCK__ = {
    db: DB,
    rows: function (t) { return clone(DB[t]); },
    setRows: function (t, rows) { DB[t] = rows; notify(t, 'UPDATE'); },
    push: function (t, row) { DB[t].push(row); notify(t, 'INSERT'); },
    drop: function (t) { missing[t] = true; },          /* 표가 없는 것처럼 (42P01) */
    restore: function (t) { delete missing[t]; },
    isMissing: function (t) { return !!missing[t]; },
    dropRpc: function (name) { rpcMissing[name] = true; },   /* 함수가 없는 것처럼 (PGRST202) */
    restoreRpc: function (name) { delete rpcMissing[name]; },
    /* v5(제목 · 벌금 규칙 · 공지 · 전화번호)를 아직 안 만든 DB */
    dropV5: function () { v5Off = true; notify('moim_settings', 'UPDATE'); },
    restoreV5: function () { v5Off = false; notify('moim_settings', 'UPDATE'); },
    /* v7(면제 · 인원별 회비)을 아직 안 만든 DB */
    dropV7: function () { v7Off = true; notify('moim_payments', 'UPDATE'); },
    restoreV7: function () { v7Off = false; notify('moim_payments', 'UPDATE'); },
    unpaidTargets: function (args) { return clone(unpaidTargets(args || {})); },
    pendingNotice: function () { return clone(pendingNotice()); },
    /* v4 전 "idx 0~7" 제약을 흉내 낸다 (인원 추가 실패 안내 확인용) */
    oldMemberLimit: function (on) { oldLimit.moim_members = !!on; },
    sms: function () { return clone(SMS); },
    session: function () { return session; },
    users: users
  };
}(window));
