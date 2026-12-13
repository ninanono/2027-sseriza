/* ============================================================
   모임회비 장부 · 저장소
   - Supabase(공용 DB) 모드와 미리보기(샘플) 모드 두 가지.
   - 계산은 core.js, 화면은 app.js. 이 파일은 데이터만 다룬다.
   ============================================================ */
(function (root) {
  'use strict';

  var C = root.MoimCore;
  var N = 8;

  var T = {
    settings: 'moim_settings',
    members: 'moim_members',
    payments: 'moim_payments',
    expenses: 'moim_expenses'
  };

  function cfg() {
    var c = root.MOIM_CONFIG || {};
    return {
      url: String(c.supabaseUrl == null ? '' : c.supabaseUrl).trim(),
      key: String(c.supabaseAnonKey == null ? '' : c.supabaseAnonKey).trim()
    };
  }

  function looksUrl(u) { return /^https?:\/\/[^\s]+$/i.test(u); }

  /* ---------- 오류 문구 (사용자가 읽을 수 있게) ---------- */
  function errText(e) {
    if (!e) return '알 수 없는 오류가 났어요';
    var m = String(e.message || e.error_description || e.error || e || '');
    var code = String(e.code || e.status || '');
    if (code === '42P01' || /does not exist|Could not find the table|schema cache/i.test(m)) {
      return 'Supabase에 표가 아직 없어요. supabase-setup.sql을 SQL Editor에서 실행해 주세요.';
    }
    if (code === '42501' || /row-level security|permission denied|violates row-level security/i.test(m)) {
      return '쓸 권한이 없어요. 관리자로 로그인했는지 확인해 주세요.';
    }
    if (/Invalid login credentials/i.test(m)) return '이메일 또는 비밀번호가 맞지 않아요';
    if (/Email not confirmed/i.test(m)) return '이메일 인증이 안 된 계정이에요. Auto Confirm으로 만들어 주세요.';
    if (/Invalid API key|No API key found|apikey/i.test(m)) return 'Supabase 키가 맞지 않아요. config.js의 anon key를 확인해 주세요.';
    if (/JWT expired/i.test(m)) return '로그인이 만료됐어요. 다시 로그인해 주세요.';
    if (/Failed to fetch|NetworkError|Load failed|network error/i.test(m)) return '인터넷 연결이나 Supabase 주소를 확인해 주세요.';
    return m || '알 수 없는 오류가 났어요';
  }

  /* ---------- DB 행 → 장부 상태 ---------- */
  function toState(rows) {
    var st = (rows.settings && rows.settings[0]) || null;
    var settings = {
      year: st ? Math.round(C.num(st.year, 2026)) : 2026,
      startMonth: st ? Math.min(12, Math.max(1, Math.round(C.num(st.start_month, 12)))) : 12,
      baseCarry: st ? C.num(st.base_carry, 0) : 0,
      fee: st ? C.num(st.fee, 20000) : 20000,
      unit: st ? C.num(st.unit, 10000) : 10000,
      refDate: (st && st.ref_date) ? String(st.ref_date).slice(0, 10) : ''
    };

    var members = [];
    for (var i = 0; i < N; i++) members.push('회원 ' + (i + 1));
    (rows.members || []).forEach(function (m) {
      var idx = Math.round(C.num(m.idx, -1));
      if (idx < 0 || idx >= N) return;
      var nm = String(m.name == null ? '' : m.name).trim();
      if (nm) members[idx] = nm;
    });

    var payments = {};
    (rows.payments || []).forEach(function (p) {
      var y = Math.round(C.num(p.year, 0));
      var mo = Math.round(C.num(p.month, 0));
      var idx = Math.round(C.num(p.member_idx, -1));
      if (y < 1900 || mo < 1 || mo > 12 || idx < 0 || idx >= N) return;
      var d = (p.pay_day === null || p.pay_day === undefined) ? null : Math.round(C.num(p.pay_day, 0));
      if (d !== null && (d < 1 || d > 31)) d = null;
      var a = (p.actual_amount === null || p.actual_amount === undefined) ? null : Math.max(0, C.num(p.actual_amount, 0));
      if (d === null && a === null) return;
      payments[C.payKey(y, mo, idx)] = { d: d, a: a };
    });

    var expenses = (rows.expenses || []).map(function (x) {
      return {
        id: String(x.id == null ? '' : x.id),
        date: String(x.spent_on || '').slice(0, 10),
        desc: String(x.description || ''),
        amount: Math.max(0, C.num(x.amount, 0)),
        method: String(x.method || '기타'),
        memo: String(x.memo || '')
      };
    }).filter(function (x) { return !!C.parseISO(x.date); });

    return { settings: settings, members: members, payments: payments, expenses: expenses };
  }

  /* ---------- Supabase 모드 ---------- */
  function createRemote(url, key, hooks) {
    var client = root.supabase.createClient(url, key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 5 } }
    });

    var session = null;
    var channel = null;
    var reloadTimer = null;

    function emitAuth() {
      if (hooks.onAuth) hooks.onAuth(!!session, (session && session.user && session.user.email) || '');
    }

    function check(r) {
      if (r && r.error) throw r.error;
      return r ? r.data : null;
    }

    function needAdmin() {
      if (!session) return Promise.reject(new Error('관리자 로그인이 필요해요'));
      return null;
    }

    function load() {
      return Promise.all([
        client.from(T.settings).select('*').limit(1),
        client.from(T.members).select('*').order('idx', { ascending: true }),
        client.from(T.payments).select('*'),
        client.from(T.expenses).select('*').order('spent_on', { ascending: false })
      ]).then(function (res) {
        var out = res.map(check);
        return toState({
          settings: out[0], members: out[1], payments: out[2], expenses: out[3]
        });
      });
    }

    function saveSettings(patch) {
      var no = needAdmin(); if (no) return no;
      var row = { updated_at: new Date().toISOString() };
      if ('year' in patch) row.year = Math.round(C.num(patch.year, 2026));
      if ('startMonth' in patch) row.start_month = Math.min(12, Math.max(1, Math.round(C.num(patch.startMonth, 12))));
      if ('baseCarry' in patch) row.base_carry = Math.round(C.num(patch.baseCarry, 0));
      if ('fee' in patch) row.fee = Math.max(0, Math.round(C.num(patch.fee, 20000)));
      if ('unit' in patch) row.unit = Math.max(0, Math.round(C.num(patch.unit, 10000)));
      if ('refDate' in patch) row.ref_date = patch.refDate ? String(patch.refDate).slice(0, 10) : null;

      return client.from(T.settings).update(row).eq('id', 1).select('id').then(function (r) {
        check(r);
        if (r.data && r.data.length) return null;
        return client.from(T.settings).insert(Object.assign({ id: 1 }, row)).then(check);
      });
    }

    function saveMember(idx, name) {
      var no = needAdmin(); if (no) return no;
      var nm = String(name == null ? '' : name).trim();
      return client.from(T.members).upsert({
        idx: idx,
        name: nm || ('회원 ' + (idx + 1)),
        updated_at: new Date().toISOString()
      }, { onConflict: 'idx' }).then(check);
    }

    function savePayment(year, month, idx, pay) {
      var no = needAdmin(); if (no) return no;
      var d = (pay && pay.d !== null && pay.d !== undefined && pay.d !== '') ? Math.round(C.num(pay.d, 0)) : null;
      if (d !== null && (d < 1 || d > 31)) d = null;
      var a = (pay && pay.a !== null && pay.a !== undefined && pay.a !== '') ? Math.max(0, C.num(pay.a, 0)) : null;

      if (d === null && a === null) {
        return client.from(T.payments).delete()
          .match({ year: year, month: month, member_idx: idx }).then(check);
      }
      return client.from(T.payments).upsert({
        year: year,
        month: month,
        member_idx: idx,
        pay_day: d,
        actual_amount: a,
        updated_at: new Date().toISOString()
      }, { onConflict: 'year,month,member_idx' }).then(check);
    }

    function saveExpense(x) {
      var no = needAdmin(); if (no) return no;
      return client.from(T.expenses).upsert({
        id: String(x.id),
        spent_on: String(x.date).slice(0, 10),
        description: String(x.desc || '').slice(0, 80),
        amount: Math.max(0, Math.round(C.num(x.amount, 0))),
        method: String(x.method || '기타'),
        memo: String(x.memo || '')
      }, { onConflict: 'id' }).then(check);
    }

    function deleteExpense(id) {
      var no = needAdmin(); if (no) return no;
      return client.from(T.expenses).delete().eq('id', String(id)).then(check);
    }

    /* 카뱅 내역에서 고른 여러 건을 차례로 저장 (한 건이라도 실패하면 거기서 멈춘다) */
    function savePayments(list) {
      var no = needAdmin(); if (no) return no;
      var rows = list || [];
      if (!rows.length) return Promise.resolve(null);
      return rows.reduce(function (p, x) {
        return p.then(function () {
          return savePayment(x.year, x.month, x.memberIdx, x.pay);
        });
      }, Promise.resolve(null));
    }

    function addExpenses(list) {
      var no = needAdmin(); if (no) return no;
      var rows = list || [];
      if (!rows.length) return Promise.resolve(null);
      return rows.reduce(function (p, x) {
        return p.then(function () { return saveExpense(x); });
      }, Promise.resolve(null));
    }

    /* 백업 복원 · 전체 지우기: 서버 기록을 통째로 바꾼다 */
    function replaceAll(state) {
      var no = needAdmin(); if (no) return no;
      var s = state.settings;
      return saveSettings({
        year: s.year, startMonth: s.startMonth, baseCarry: s.baseCarry,
        fee: s.fee, unit: s.unit, refDate: s.refDate || ''
      }).then(function () {
        return Promise.all(state.members.map(function (nm, i) { return saveMember(i, nm); }));
      }).then(function () {
        return client.from(T.payments).delete().gte('year', 1900).then(check);
      }).then(function () {
        var rows = [];
        Object.keys(state.payments || {}).forEach(function (k) {
          var m = /^(\d{4})_(\d{1,2})_(\d{1,2})$/.exec(k);
          if (!m) return;
          var v = state.payments[k] || {};
          var d = (v.d === null || v.d === undefined) ? null : Math.round(C.num(v.d, 0));
          var a = (v.a === null || v.a === undefined) ? null : Math.max(0, C.num(v.a, 0));
          if (d === null && a === null) return;
          rows.push({ year: +m[1], month: +m[2], member_idx: +m[3], pay_day: d, actual_amount: a });
        });
        if (!rows.length) return null;
        return client.from(T.payments).insert(rows).then(check);
      }).then(function () {
        return client.from(T.expenses).delete().neq('id', '').then(check);
      }).then(function () {
        var list = state.expenses || [];
        if (!list.length) return null;
        return client.from(T.expenses).insert(list.map(function (x) {
          return {
            id: String(x.id), spent_on: x.date, description: x.desc,
            amount: x.amount, method: x.method, memo: x.memo
          };
        })).then(check);
      });
    }

    function startAuth() {
      return client.auth.getSession().then(function (r) {
        session = (r && r.data && r.data.session) || null;
        emitAuth();
        try {
          client.auth.onAuthStateChange(function (evt, s) {
            session = s || null;
            emitAuth();
          });
        } catch (e) { /* 구버전 호환 */ }
        return session;
      }).catch(function () {
        session = null;
        emitAuth();
        return null;
      });
    }

    function signIn(email, password) {
      return client.auth.signInWithPassword({ email: email, password: password }).then(function (r) {
        if (r && r.error) throw r.error;
        session = (r && r.data && r.data.session) || null;
        emitAuth();
        return session;
      });
    }

    function signOut() {
      return client.auth.signOut().then(function () {
        session = null;
        emitAuth();
        return null;
      });
    }

    function scheduleReload() {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(function () {
        if (hooks.onData) hooks.onData();
      }, 220);
    }

    function subscribe() {
      if (channel || !client.channel) return;
      channel = client.channel('moim-dues-live');
      [T.settings, T.members, T.payments, T.expenses].forEach(function (t) {
        channel = channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, scheduleReload);
      });
      channel.subscribe(function (status) {
        if (hooks.onStatus) hooks.onStatus(status);
      });
    }

    function unsubscribe() {
      try { if (channel) client.removeChannel(channel); } catch (e) {}
      channel = null;
    }

    return {
      mode: 'remote',
      reason: '',
      load: load,
      startAuth: startAuth,
      signIn: signIn,
      signOut: signOut,
      saveSettings: saveSettings,
      saveMember: saveMember,
      savePayment: savePayment,
      saveExpense: saveExpense,
      deleteExpense: deleteExpense,
      savePayments: savePayments,
      addExpenses: addExpenses,
      replaceAll: replaceAll,
      subscribe: subscribe,
      unsubscribe: unsubscribe,
      isAdmin: function () { return !!session; }
    };
  }

  /* ---------- 미리보기(샘플) 모드 ---------- */
  function demoState() {
    var rows = {
      settings: [{ id: 1, year: 2026, start_month: 12, base_carry: 120000, fee: 20000, unit: 10000, ref_date: null }],
      members: [],
      payments: [
        { year: 2026, month: 12, member_idx: 0, pay_day: 3, actual_amount: null },
        { year: 2026, month: 12, member_idx: 1, pay_day: 5, actual_amount: null },
        { year: 2026, month: 12, member_idx: 2, pay_day: 7, actual_amount: null },
        { year: 2026, month: 12, member_idx: 3, pay_day: 8, actual_amount: null },
        { year: 2026, month: 12, member_idx: 4, pay_day: 4, actual_amount: 20000 },
        { year: 2026, month: 12, member_idx: 5, pay_day: 11, actual_amount: null }
      ],
      expenses: [
        { id: 'demo1', spent_on: '2026-12-06', description: '송년회 고기·숯', amount: 46000, method: '계좌이체', memo: '영수증 있음' },
        { id: 'demo2', spent_on: '2026-12-12', description: '케이크', amount: 18000, method: '카드', memo: '' }
      ]
    };
    for (var i = 0; i < N; i++) rows.members.push({ idx: i, name: '회원 ' + (i + 1) });
    return toState(rows);
  }

  function createDemo(reason, hooks) {
    var state = demoState();
    function readOnly() {
      return Promise.reject(new Error('미리보기 모드에서는 저장할 수 없어요'));
    }
    if (hooks && hooks.onStatus) hooks.onStatus('DEMO');
    return {
      mode: 'demo',
      reason: reason || 'config',
      load: function () { return Promise.resolve(JSON.parse(JSON.stringify(state))); },
      startAuth: function () { return Promise.resolve(null); },
      signIn: readOnly,
      signOut: function () { return Promise.resolve(null); },
      saveSettings: readOnly,
      saveMember: readOnly,
      savePayment: readOnly,
      saveExpense: readOnly,
      deleteExpense: readOnly,
      savePayments: readOnly,
      addExpenses: readOnly,
      replaceAll: readOnly,
      subscribe: function () {},
      unsubscribe: function () {},
      isAdmin: function () { return false; }
    };
  }

  function create(hooks) {
    hooks = hooks || {};
    var c = cfg();
    if (!root.supabase || typeof root.supabase.createClient !== 'function') return createDemo('vendor', hooks);
    if (!c.url || !c.key) return createDemo('config', hooks);
    if (!looksUrl(c.url)) return createDemo('url', hooks);
    try {
      return createRemote(c.url, c.key, hooks);
    } catch (e) {
      var d = createDemo('init', hooks);
      d.initError = errText(e);
      return d;
    }
  }

  root.MoimBackend = {
    create: create,
    errText: errText,
    toState: toState,
    demoState: demoState
  };
}(typeof globalThis !== 'undefined' ? globalThis : this));
