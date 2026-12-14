/* ============================================================
   모임회비 장부 · 저장소
   - Supabase(공용 DB) 모드와 미리보기(샘플) 모드 두 가지.
   - 계산은 core.js, 화면은 app.js. 이 파일은 데이터만 다룬다.
   ============================================================ */
(function (root) {
  'use strict';

  var C = root.MoimCore;
  var MAX_MEMBERS = 60;

  /* 인원 제한(0~7)이나 v4 마이그레이션 미적용을 알아보기 쉬운 말로 */
  function memberLimitMessage(e) {
    var m = String((e && (e.message || e.error_description || e.error)) || e || '');
    var code = String((e && (e.code || e.status)) || '');
    if (/between 0 and 7|idx_check|member_idx_check/i.test(m) || code === '23514') {
      return '인원을 8명 넘게 늘리려면 Supabase에 v4 설정이 필요해요. SQL Editor에서 supabase-migrate-v4-members.sql 을 한 번 실행해 주세요.';
    }
    return null;
  }

  var T = {
    settings: 'moim_settings',
    members: 'moim_members',
    payments: 'moim_payments',
    expenses: 'moim_expenses',
    txns: 'moim_transactions',
    notices: 'moim_notices',
    contacts: 'moim_member_contacts'
  };

  var V5_FILE = 'supabase-migrate-v5-settings-sms.sql';

  /* v5(제목·벌금 규칙·공지·연락처)를 아직 안 만들었을 때 */
  function v5Missing(what) {
    var e = new Error((what || '이 기능') + ' 저장은 Supabase에 v5 설정이 필요해요. ' +
      'SQL Editor에서 ' + V5_FILE + ' 을 한 번 실행해 주세요.');
    e.code = 'v5_missing';
    return e;
  }

  function isV5Missing(e) {
    return !!(e && (e.code === 'v5_missing' || /v5_missing/.test(String(e.message || ''))));
  }

  /* PostgREST 가 int[] 를 '{1,2}' 문자열로 줄 때도 읽는다 */
  function pgIntArray(v) {
    if (v === null || v === undefined) return null;
    if (Array.isArray(v)) {
      return v.map(function (x) { return Math.round(C.num(x, -1)); })
        .filter(function (x) { return x >= 0; });
    }
    var s = String(v).trim();
    if (!s) return null;
    if (s.charAt(0) === '{') s = s.slice(1, -1);
    if (!s.trim()) return [];
    return s.split(',').map(function (x) { return Math.round(C.num(x, -1)); })
      .filter(function (x) { return x >= 0; });
  }

  /* moim_settings 한 줄 → 벌금 규칙 (칸이 아직 없으면 null = 기본 규칙) */
  function ruleFromRow(st) {
    if (!st) return null;
    var hasTiers = Object.prototype.hasOwnProperty.call(st, 'tiers');
    var due = st.due_day;
    var grace = st.grace_day;
    if (due === undefined) due = null;
    if (grace === undefined) grace = null;
    if (due === null && grace === null && (!hasTiers || st.tiers === null || st.tiers === undefined)) return null;
    var out = {};
    var tiers = null;
    if (hasTiers && st.tiers !== null && st.tiers !== undefined) {
      if (Array.isArray(st.tiers)) tiers = st.tiers;
      else if (typeof st.tiers === 'string') {
        try { tiers = JSON.parse(st.tiers); } catch (e) { tiers = null; }
      }
    }
    if (due !== null) out.dueDay = Math.round(C.num(due, C.DEFAULT_RULE.dueDay));
    if (grace !== null) out.graceDay = Math.round(C.num(grace, C.DEFAULT_RULE.graceDay));
    if (tiers) out.tiers = tiers;
    return out;
  }

  /* moim_transactions(개인별 입출금 원장) 표가 아직 없을 때(42P01 · schema cache ……)
     앱을 깨지 않고 옛 방식으로 돌리기 위한 판별 */
  function isMissingRelation(e) {
    if (!e) return false;
    var m = String(e.message || e.error_description || e.error || e);
    var code = String(e.code || e.status || '');
    if (code === '42P01' || code === 'PGRST205') return true;
    if (/does not exist/i.test(m)) return true;
    if (/Could not find the table|Could not find the '.*' column|schema cache/i.test(m)) return true;
    return false;
  }

  /* 문자 자동 입력 함수(v3)를 아직 안 만들었을 때 */
  function isMissingFunction(e) {
    if (!e) return false;
    var m = String(e.message || e.error_description || e.error || e);
    var code = String(e.code || e.status || '');
    if (code === 'PGRST202' || code === '42883') return true;
    if (/Could not find the function|function .* does not exist/i.test(m)) return true;
    return false;
  }

  function smsMissing() {
    var e = new Error('문자 자동 입력 설정이 아직 없어요. Supabase → SQL Editor 에서 supabase-migrate-v3-sms.sql 을 한 번 실행해 주세요.');
    e.code = 'sms_missing';
    return e;
  }

  function smsRow(row) {
    if (!row) return null;
    return {
      token: String(row.webhook_token == null ? '' : row.webhook_token),
      accountTail: String(row.account_tail == null ? '' : row.account_tail),
      cardTail: String(row.card_tail == null ? '' : row.card_tail)
    };
  }

  function cfg() {
    var c = root.MOIM_CONFIG || {};
    return {
      url: String(c.supabaseUrl == null ? '' : c.supabaseUrl).trim(),
      key: String(c.supabaseAnonKey == null ? '' : c.supabaseAnonKey).trim()
    };
  }

  function looksUrl(u) { return /^https?:\/\/[^\s]+$/i.test(u); }

  /* ---------- 입장 비밀번호 (v8) ----------
     비밀번호 확인은 언제나 서버(RPC verify_and_load_ledger)에서 한다.
     브라우저에는 '서버가 맞다고 한 비밀번호'만 남겨 두고, 관리자가 비밀번호를
     바꾸면 다음 확인에서 틀린 값이 되어 자동으로 지워진다(입장 화면으로 돌아간다). */
  var PASS_KEY = 'moim_dues_passcode_v8';

  function passStoreKey(url) {
    var m = /^https?:\/\/([^\/\s]+)/i.exec(String(url || ''));
    return PASS_KEY + (m ? ':' + m[1] : '');
  }

  function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }

  /* ---------- 오류 문구 (사용자가 읽을 수 있게) ---------- */
  function errText(e) {
    if (!e) return '알 수 없는 오류가 났어요';
    var m = String(e.message || e.error_description || e.error || e || '');
    var code = String(e.code || e.status || '');
    if (/member_idx/i.test(m) && /column|schema cache/i.test(m)) {
      return '지출의 관련 회원 칸이 아직 없어요. supabase-migrate-v2.sql을 SQL Editor에서 실행해 주세요.';
    }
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
      refDate: (st && st.ref_date) ? String(st.ref_date).slice(0, 10) : '',
      /* 모임 이름 (v5). 칸이 없으면 앱이 기본 이름을 쓴다. */
      title: (st && st.title !== null && st.title !== undefined) ? String(st.title) : '',
      /* 남겨 둘 연도 (v6 extra_years). 칸이 없으면 null */
      extraYears: (st && st.extra_years !== null && st.extra_years !== undefined) ? st.extra_years : null,
      rule: ruleFromRow(st)
    };

    var members = [];
    var memberFees = [];
    var memberRows = (rows.members || []);
    var maxIdx = -1;
    memberRows.forEach(function (m) {
      var idx = Math.round(C.num(m.idx, -1));
      if (idx > maxIdx) maxIdx = idx;
    });
    /* 명단 수는 DB에 있는 사람 수를 그대로 따른다 (비어 있으면 8명 샘플 명단) */
    var count = memberRows.length ? Math.max(1, maxIdx + 1) : 8;
    for (var i = 0; i < count; i++) members.push('회원 ' + (i + 1));
    for (var fi = 0; fi < count; fi++) memberFees.push(null);
    memberRows.forEach(function (m) {
      var idx = Math.round(C.num(m.idx, -1));
      if (idx < 0) return;
      var nm = String(m.name == null ? '' : m.name).trim();
      if (nm) members[idx] = nm;
      /* 인원별 회비 (v7 custom_fee) — 없거나 비면 null = 공통 회비 */
      var cf = m.custom_fee;
      memberFees[idx] = (cf === null || cf === undefined || cf === '') ? null : Math.max(0, Math.round(C.num(cf, 0)));
    });

    var payments = {};
    (rows.payments || []).forEach(function (p) {
      var y = Math.round(C.num(p.year, 0));
      var mo = Math.round(C.num(p.month, 0));
      var idx = Math.round(C.num(p.member_idx, -1));
      if (y < 1900 || mo < 1 || mo > 12 || idx < 0) return;
      var d = (p.pay_day === null || p.pay_day === undefined) ? null : Math.round(C.num(p.pay_day, 0));
      if (d !== null && (d < 1 || d > 31)) d = null;
      var a = (p.actual_amount === null || p.actual_amount === undefined) ? null : Math.max(0, C.num(p.actual_amount, 0));
      var e = !!p.exempt;                       /* 관리자가 '면제(미납 아님)'로 표시 */
      if (d === null && a === null && !e) return;
      payments[C.payKey(y, mo, idx)] = { d: d, a: a, e: e };
    });

    var expenses = (rows.expenses || []).map(function (x) {
      var mi = (x.member_idx === null || x.member_idx === undefined) ? null : Math.round(C.num(x.member_idx, -1));
      if (mi !== null && mi < 0) mi = null;
      return {
        id: String(x.id == null ? '' : x.id),
        date: String(x.spent_on || '').slice(0, 10),
        desc: String(x.description || ''),
        amount: Math.max(0, C.num(x.amount, 0)),
        method: String(x.method || '기타'),
        memo: String(x.memo || ''),
        memberIdx: mi
      };
    }).filter(function (x) { return !!C.parseISO(x.date); });

    var txns = (rows.txns || []).map(function (t) {
      var p = C.parseISO(String(t.tx_date || '').slice(0, 10));
      if (!p) return null;
      var idx = (t.member_idx === null || t.member_idx === undefined) ? null : Math.round(C.num(t.member_idx, -1));
      if (idx !== null && idx < 0) idx = null;
      return {
        id: String(t.id == null ? '' : t.id),
        date: String(t.tx_date).slice(0, 10),
        year: Math.round(C.num(t.year, p.y)),
        month: Math.round(C.num(t.month, p.m)),
        memberIdx: idx,
        kind: t.kind === 'out' ? 'out' : 'in',
        category: String(t.category || '회비'),
        description: String(t.description || ''),
        amount: Math.max(0, C.num(t.amount, 0)),
        source: String(t.source || 'manual'),
        memo: String(t.memo || '')
      };
    }).filter(Boolean).sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    });

    return {
      settings: settings,
      members: members,
      memberFees: memberFees,
      payments: payments,
      expenses: expenses,
      txns: txns,
      notices: noticesFrom(rows.notices),
      contacts: contactsFrom(rows.contacts)
    };
  }

  /* moim_notices 행 → 화면용 (공지 · 발송 대상) */
  function noticesFrom(rows) {
    return (rows || []).map(function (n) {
      return {
        id: String(n.id === null || n.id === undefined ? '' : n.id),
        title: String(n.title === null || n.title === undefined ? '' : n.title),
        body: String(n.body === null || n.body === undefined ? '' : n.body),
        createdAt: n.created_at ? String(n.created_at) : '',
        smsSentAt: n.sms_sent_at ? String(n.sms_sent_at) : '',
        /* null · 빈 배열 = 전체, 값이 있으면 그 회원에게만 */
        targets: pgIntArray(n.target_member_idxs)
      };
    }).filter(function (n) { return !!n.id; });
  }

  /* moim_member_contacts 행 → { 회원번호: 전화번호 } */
  function contactsFrom(rows) {
    var out = {};
    (rows || []).forEach(function (c) {
      var idx = Math.round(C.num(c.member_idx, -1));
      if (idx < 0) return;
      var ph = String(c.phone === null || c.phone === undefined ? '' : c.phone).trim();
      if (ph) out[idx] = ph;
    });
    return out;
  }

  /* ---------- Supabase 모드 ---------- */
  function createRemote(url, key, hooks) {
    var client = root.supabase.createClient(url, key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 5 } }
    });

    var session = null;
    var channel = null;
    var channelKind = '';        /* 'ping'(v8) | 'tables'(v8 전) */
    var resubTimer = null;
    var reloadTimer = null;
    var passStore = passStoreKey(url);
    var passcode = readPass();
    var gateMode = false;        /* 서버 입장 비밀번호(RPC)를 쓰는 DB 인가 */
    var txnsSupported = false;
    var txnsKnown = false;
    var noticesSupported = false;
    var contactsSupported = false;
    var titleSupported = false;
    var ruleSupported = false;
    var exemptSupported = true;    /* moim_payments.exempt (v7) */
    var feeSupported = true;       /* moim_members.custom_fee (v7) */

    function emitAuth() {
      if (hooks.onAuth) hooks.onAuth(!!session, (session && session.user && session.user.email) || '');
    }

    /* ---------- 입장 비밀번호 (v8) ---------- */

    function readPass() {
      try { return String(root.localStorage.getItem(passStore) || ''); } catch (e) { return ''; }
    }

    function writePass(p) {
      passcode = String(p == null ? '' : p);
      try {
        if (passcode) root.localStorage.setItem(passStore, passcode);
        else root.localStorage.removeItem(passStore);
      } catch (e) { /* 저장 못 하는 브라우저 — 이번 화면에서만 기억한다 */ }
    }

    function jsonRow(d) {
      if (Array.isArray(d)) return d[0] || null;
      return d || null;
    }

    /* 서버에 비밀번호를 물어본다.
       { gate:false }            → v8 SQL 을 아직 안 만든 DB (예전처럼 표를 읽는다)
       { gate:true, ok:true }    → 장부 JSON
       { gate:true, ok:false }   → 비밀번호가 틀리거나 아직 설정 전 */
    function verify(p) {
      if (typeof client.rpc !== 'function') return Promise.resolve({ gate: false });
      var req;
      try {
        req = client.rpc('verify_and_load_ledger', { p_passcode: String(p == null ? '' : p) });
      } catch (e) {
        return Promise.resolve({ gate: false });
      }
      return Promise.resolve(req).then(function (r) {
        if (r && r.error) {
          if (isMissingFunction(r.error)) return { gate: false };
          throw r.error;
        }
        var d = jsonRow(r && r.data);
        if (!d || typeof d !== 'object') return { gate: true, ok: false, error: 'invalid_passcode' };
        if (d.ok === true) return { gate: true, ok: true, data: d };
        return { gate: true, ok: false, error: String(d.error || 'invalid_passcode') };
      });
    }

    /* verify_and_load_ledger 가 돌려준 JSON → 장부 상태 */
    function stateFromLedger(d) {
      var rows = {
        settings: Array.isArray(d.settings) ? d.settings : [],
        members: Array.isArray(d.members) ? d.members : [],
        payments: Array.isArray(d.payments) ? d.payments : [],
        expenses: Array.isArray(d.expenses) ? d.expenses : [],
        txns: Array.isArray(d.transactions) ? d.transactions : [],
        notices: Array.isArray(d.notices) ? d.notices : [],
        contacts: []                     /* 전화번호는 관리자만 (RPC get_member_contacts) */
      };
      /* v8 은 v7 뒤에 실행되므로 면제·개별 회비·원장·공지는 모두 있다 */
      exemptSupported = true;
      feeSupported = true;
      txnsSupported = true;
      txnsKnown = true;
      noticesSupported = true;
      contactsSupported = false;
      var stRow = rows.settings[0] || null;
      titleSupported = hasOwn(stRow, 'title');
      ruleSupported = hasOwn(stRow, 'due_day') || hasOwn(stRow, 'grace_day') || hasOwn(stRow, 'tiers');
      if (hooks.onCapability) hooks.onCapability(txnsSupported, txnsKnown);
      return toState(rows);
    }

    function check(r) {
      if (r && r.error) throw r.error;
      return r ? r.data : null;
    }

    function needAdmin() {
      if (!session) return Promise.reject(new Error('관리자 로그인이 필요해요'));
      return null;
    }

    /* v7 칸(exempt · custom_fee)이 있는지 한 번만 확인한다.
       없으면 그 칸은 보내지 않고, 화면에는 v7 안내를 띄운다. */
    function probeV7() {
      function has(req) {
        try {
          return Promise.resolve(req).then(function (r) {
            if (r && r.error) return false;
            return true;
          }, function () { return false; });
        } catch (e) { return Promise.resolve(false); }
      }
      return Promise.all([
        has(client.from(T.payments).select('exempt').limit(1)),
        has(client.from(T.members).select('custom_fee').limit(1))
      ]).then(function (ok) {
        exemptSupported = !!ok[0];
        feeSupported = !!ok[1];
        return { exempt: exemptSupported, customFee: feeSupported };
      }, function () { return { exempt: false, customFee: false }; });
    }

    function loadTables() {
      var txReq;
      try {
        txReq = client.from(T.txns).select('*').order('tx_date', { ascending: true });
      } catch (e) {
        txReq = Promise.resolve({ data: [], error: { code: '42P01', message: 'moim_transactions does not exist' } });
      }
      /* 공지(v5) — 표가 없으면 없는 대로 (앱은 안내만) */
      var noticeReq;
      try {
        noticeReq = client.from(T.notices).select('*').order('created_at', { ascending: false });
      } catch (e) {
        noticeReq = Promise.resolve({ data: [], error: { code: '42P01', message: 'moim_notices does not exist' } });
      }
      return Promise.all([
        client.from(T.settings).select('*').limit(1),
        client.from(T.members).select('*').order('idx', { ascending: true }),
        client.from(T.payments).select('*'),
        client.from(T.expenses).select('*').order('spent_on', { ascending: false }),
        txReq,
        noticeReq,
        loadContacts(),
        probeV7()
      ]).then(function (res) {
        var out = res.slice(0, 4).map(check);
        var tr = res[4] || {};
        var txRows = [];
        if (tr.error) {
          if (isMissingRelation(tr.error)) { txnsSupported = false; txnsKnown = true; }
          else throw tr.error;
        } else {
          txnsSupported = true;
          txnsKnown = true;
          txRows = tr.data || [];
        }
        /* 공지 */
        var nr = res[5] || {};
        var noticeRows = [];
        if (nr.error) {
          if (isMissingRelation(nr.error)) noticesSupported = false;
          else throw nr.error;
        } else {
          noticesSupported = true;
          noticeRows = nr.data || [];
        }
        /* 전화번호 (관리자만 · RPC 가 없으면 빈 값) */
        var cr = res[6] || { rows: [], ok: false };
        contactsSupported = !!cr.ok;
        /* 설정 칸(제목 · 벌금 규칙)이 있는지 */
        var stRow = (out[0] && out[0][0]) || null;
        titleSupported = !!(stRow && Object.prototype.hasOwnProperty.call(stRow, 'title'));
        ruleSupported = !!(stRow && (Object.prototype.hasOwnProperty.call(stRow, 'due_day') ||
          Object.prototype.hasOwnProperty.call(stRow, 'grace_day') ||
          Object.prototype.hasOwnProperty.call(stRow, 'tiers')));
        if (hooks.onCapability) hooks.onCapability(txnsSupported, txnsKnown);
        return toState({
          settings: out[0], members: out[1], payments: out[2], expenses: out[3], txns: txRows,
          notices: noticeRows, contacts: cr.rows
        });
      });
    }

    /* 관리자 전화번호 — 표는 RLS 로 잠겨 있어 함수로만 읽는다 */
    function loadContacts() {
      if (!session || typeof client.rpc !== 'function') return Promise.resolve({ rows: [], ok: false });
      var req;
      try {
        req = client.rpc('get_member_contacts');
      } catch (e) {
        return Promise.resolve({ rows: [], ok: false });
      }
      return req.then(function (r) {
        if (r && r.error) return { rows: [], ok: false };
        return { rows: Array.isArray(r && r.data) ? r.data : [], ok: true };
      }).catch(function () {
        return { rows: [], ok: false };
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

      /* 모임 이름 (v5) */
      if ('title' in patch) {
        if (!titleSupported) return Promise.reject(v5Missing('모임 이름'));
        var t = String(patch.title === null || patch.title === undefined ? '' : patch.title)
          .replace(/\s+/g, ' ').trim().slice(0, 30);
        row.title = t || '쎄리자 회비 장부';
      }
      /* 납부 기한 · 유예 · 구간별 벌금 (v5) */
      if ('dueDay' in patch || 'graceDay' in patch || 'tiers' in patch) {
        if (!ruleSupported) return Promise.reject(v5Missing('납부 기한·벌금 규칙'));
        var nr = C.normRule({
          dueDay: ('dueDay' in patch) ? patch.dueDay : (patch.rule ? patch.rule.dueDay : C.DEFAULT_RULE.dueDay),
          graceDay: ('graceDay' in patch) ? patch.graceDay : (patch.rule ? patch.rule.graceDay : C.DEFAULT_RULE.graceDay),
          tiers: ('tiers' in patch) ? patch.tiers : (patch.rule ? patch.rule.tiers : null)
        });
        row.due_day = nr.dueDay;
        row.grace_day = nr.graceDay;
        row.tiers = nr.tiers;
      }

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
      }, { onConflict: 'idx' }).then(function (r) {
        if (r && r.error) {
          var msg = memberLimitMessage(r.error);
          throw new Error(msg || errText(r.error));
        }
        return r ? r.data : null;
      });
    }

    /* ---------- 인원 추가 · 삭제 (v4: 8명 고정 해제) ---------- */
    function addMember(name, idx) {
      var no = needAdmin(); if (no) return no;

      function memberRow(i, nm) {
        return {
          idx: i,
          name: String(nm == null ? '' : nm).trim().slice(0, 24) || ('회원 ' + (i + 1)),
          updated_at: new Date().toISOString()
        };
      }

      function insertAt(i) {
        if (i < 0 || i >= MAX_MEMBERS) {
          return Promise.reject(new Error('인원은 ' + MAX_MEMBERS + '명까지 늘릴 수 있어요'));
        }
        return client.from(T.members).upsert(memberRow(i, name), { onConflict: 'idx' })
          .then(function (r) {
            if (r && r.error) {
              var msg = memberLimitMessage(r.error);
              throw new Error(msg || errText(r.error));
            }
            return i;
          });
      }

      if (idx !== undefined && idx !== null && idx >= 0) return insertAt(Math.round(C.num(idx, -1)));
      return client.from(T.members).select('idx').order('idx', { ascending: false }).limit(1)
        .then(function (r) {
          check(r);
          var rows = (r && r.data) || [];
          var next = rows.length ? Math.round(C.num(rows[0].idx, -1)) + 1 : 0;
          return insertAt(next);
        });
    }

    /* 회원을 지우고 뒤 번호를 한 칸씩 당긴다 (DB 안에서 한 번에) */
    function removeMember(idx) {
      var no = needAdmin(); if (no) return no;
      var i = Math.round(C.num(idx, -1));
      if (i < 0) return Promise.reject(new Error('없는 회원 번호예요'));
      if (typeof client.rpc !== 'function') {
        return Promise.reject(new Error('인원 삭제는 Supabase에 v4 설정이 필요해요. SQL Editor에서 supabase-migrate-v4-members.sql 을 한 번 실행해 주세요.'));
      }
      return client.rpc('remove_moim_member', { p_idx: i }).then(function (r) {
        if (r && r.error) {
          if (isMissingFunction(r.error)) {
            throw new Error('인원 삭제는 Supabase에 v4 설정이 필요해요. SQL Editor에서 supabase-migrate-v4-members.sql 을 한 번 실행해 주세요.');
          }
          var msg = memberLimitMessage(r.error);
          throw new Error(msg || errText(r.error));
        }
        return (r && r.data) || null;
      });
    }

    function savePayment(year, month, idx, pay) {
      var no = needAdmin(); if (no) return no;
      var d = (pay && pay.d !== null && pay.d !== undefined && pay.d !== '') ? Math.round(C.num(pay.d, 0)) : null;
      if (d !== null && (d < 1 || d > 31)) d = null;
      var a = (pay && pay.a !== null && pay.a !== undefined && pay.a !== '') ? Math.max(0, C.num(pay.a, 0)) : null;
      var e = !!(pay && pay.e);                    /* 면제 (v7) */

      if (e && !exemptSupported) {
        return Promise.reject(new Error('면제는 Supabase에 v7 설정이 필요해요. SQL Editor에서 supabase-migrate-v7-exempt.sql 을 한 번 실행해 주세요.'));
      }
      if (d === null && a === null && !e) {
        return client.from(T.payments).delete()
          .match({ year: year, month: month, member_idx: idx }).then(check);
      }
      var row = {
        year: year,
        month: month,
        member_idx: idx,
        pay_day: d,
        actual_amount: a,
        updated_at: new Date().toISOString()
      };
      if (exemptSupported) row.exempt = e;
      return client.from(T.payments).upsert(row, { onConflict: 'year,month,member_idx' }).then(check);
    }

    /* 인원별 월 회비 (v7 custom_fee) — 비우면 null 로 저장해 공통 회비를 따른다 */
    function saveMemberFee(idx, name, fee) {
      var no = needAdmin(); if (no) return no;
      if (!feeSupported) {
        return Promise.reject(new Error('개별 회비는 Supabase에 v7 설정이 필요해요. SQL Editor에서 supabase-migrate-v7-exempt.sql 을 한 번 실행해 주세요.'));
      }
      var i = Math.round(C.num(idx, -1));
      if (i < 0) return Promise.reject(new Error('없는 회원 번호예요'));
      var v = (fee === null || fee === undefined || String(fee).trim() === '') ? null : Math.max(0, Math.round(C.num(fee, 0)));
      return client.from(T.members).upsert({
        idx: i,
        name: String(name == null ? '' : name).trim() || ('회원 ' + (i + 1)),
        custom_fee: v,
        updated_at: new Date().toISOString()
      }, { onConflict: 'idx' }).then(function (r) {
        if (r && r.error) {
          var msg = memberLimitMessage(r.error);
          throw new Error(msg || errText(r.error));
        }
        return r ? r.data : null;
      });
    }

    function saveExpense(x) {
      var no = needAdmin(); if (no) return no;
      var row = {
        id: String(x.id),
        spent_on: String(x.date).slice(0, 10),
        description: String(x.desc || '').slice(0, 80),
        amount: Math.max(0, Math.round(C.num(x.amount, 0))),
        method: String(x.method || '기타'),
        memo: String(x.memo || '')
      };
      /* 관련 회원은 migrate-v2 로 moim_expenses.member_idx 칸이 생긴 뒤에만 보낸다 */
      var mi = (x.memberIdx === null || x.memberIdx === undefined) ? null : Math.round(C.num(x.memberIdx, -1));
      if (mi !== null && mi < 0) mi = null;
      if (txnsSupported) row.member_idx = mi;
      return client.from(T.expenses).upsert(row, { onConflict: 'id' }).then(check);
    }

    function deleteExpense(id) {
      var no = needAdmin(); if (no) return no;
      return client.from(T.expenses).delete().eq('id', String(id)).then(check);
    }

    /* ---------- 개인별 입출금 원장 (moim_transactions) ---------- */
    function txnRow(t) {
      var p = C.parseISO(String(t.date || '').slice(0, 10)) || C.parseISO(C.todayISO());
      var idx = (t.memberIdx === null || t.memberIdx === undefined) ? null : Math.round(C.num(t.memberIdx, -1));
      if (idx !== null && idx < 0) idx = null;
      var kind = t.kind === 'out' ? 'out' : 'in';
      return {
        id: String(t.id || C.newTxnId()),
        year: p.y,
        month: p.m,
        member_idx: idx,
        tx_date: p.y + '-' + C.pad2(p.m) + '-' + C.pad2(p.d),
        kind: kind,
        category: String(t.category || (kind === 'out' ? '지출' : '회비')).slice(0, 20),
        description: String(t.description || '').slice(0, 60),
        amount: Math.max(0, Math.round(C.num(t.amount, 0))),
        source: String(t.source || 'manual').slice(0, 20),
        memo: String(t.memo || '').slice(0, 80)
      };
    }

    /* 그 달 그 회원의 입금 합계·가장 늦은 입금일을 moim_payments 에도 맞춰 둔다 */
    function syncPayment(year, month, idx) {
      if (!txnsSupported || idx === null || idx === undefined) return Promise.resolve(null);
      return client.from(T.txns).select('*')
        .match({ year: year, month: month, member_idx: idx, kind: 'in' })
        .then(function (r) {
          var rows = check(r) || [];
          var sum = 0, maxDay = 0;
          rows.forEach(function (x) {
            sum += Math.max(0, Math.round(C.num(x.amount, 0)));
            var p = C.parseISO(String(x.tx_date || '').slice(0, 10));
            if (p && p.d > maxDay) maxDay = p.d;
          });
          if (!rows.length) {
            /* 면제 표시는 지우지 않는다 (입금이 없어도 '면제' 는 남긴다) */
            return client.from(T.payments).select('*')
              .match({ year: year, month: month, member_idx: idx }).then(function (pr) {
                var cur = (check(pr) || [])[0] || null;
                if (cur && cur.exempt) {
                  var keep = { year: year, month: month, member_idx: idx, pay_day: null, actual_amount: null,
                    updated_at: new Date().toISOString() };
                  if (exemptSupported) keep.exempt = true;
                  return client.from(T.payments).upsert(keep, { onConflict: 'year,month,member_idx' }).then(check);
                }
                return client.from(T.payments).delete()
                  .match({ year: year, month: month, member_idx: idx }).then(check);
              });
          }
          return client.from(T.payments).upsert({
            year: year,
            month: month,
            member_idx: idx,
            pay_day: maxDay || null,
            actual_amount: sum,
            updated_at: new Date().toISOString()
          }, { onConflict: 'year,month,member_idx' }).then(check);
        });
    }

    function syncPayments(rows) {
      var keys = {}, list = [];
      (rows || []).forEach(function (r) {
        if (r.member_idx === null || r.member_idx === undefined) return;
        var k = r.year + '_' + r.month + '_' + r.member_idx;
        if (keys[k]) return;
        keys[k] = true;
        list.push({ year: r.year, month: r.month, idx: r.member_idx });
      });
      return list.reduce(function (p, x) {
        return p.then(function () { return syncPayment(x.year, x.month, x.idx); });
      }, Promise.resolve(null));
    }

    function saveTxn(t) {
      var no = needAdmin(); if (no) return no;
      if (!txnsSupported) return Promise.reject(new Error('moim_transactions does not exist (supabase-migrate-v2.sql)'));
      var row = txnRow(t);
      return client.from(T.txns).upsert(row, { onConflict: 'id' }).then(function (r) {
        check(r);
        return syncPayment(row.year, row.month, row.member_idx);
      });
    }

    function saveTxns(list) {
      var no = needAdmin(); if (no) return no;
      if (!txnsSupported) return Promise.reject(new Error('moim_transactions does not exist (supabase-migrate-v2.sql)'));
      var rows = (list || []).map(txnRow);
      if (!rows.length) return Promise.resolve(null);
      return rows.reduce(function (p, row) {
        return p.then(function () {
          return client.from(T.txns).upsert(row, { onConflict: 'id' }).then(check);
        });
      }, Promise.resolve(null)).then(function () { return syncPayments(rows); });
    }

    function deleteTxn(t) {
      var no = needAdmin(); if (no) return no;
      if (!txnsSupported) return Promise.reject(new Error('moim_transactions does not exist (supabase-migrate-v2.sql)'));
      var id = String(typeof t === 'object' && t ? t.id : t);
      var meta = (typeof t === 'object' && t) ? t : null;
      return client.from(T.txns).delete().eq('id', id).then(function (r) {
        check(r);
        if (meta && meta.memberIdx !== null && meta.memberIdx !== undefined) {
          var p = C.parseISO(String(meta.date || '').slice(0, 10));
          if (p) return syncPayment(p.y, p.m, Math.round(C.num(meta.memberIdx, -1)));
        }
        return null;
      });
    }

    function saveTxnPatch(patch) {
      var no = needAdmin(); if (no) return no;
      if (!txnsSupported) return Promise.reject(new Error('moim_transactions does not exist (supabase-migrate-v2.sql)'));
      var row = {};
      if (patch.amount !== undefined) row.amount = Math.max(0, Math.round(C.num(patch.amount, 0)));
      if (patch.date) {
        var p = C.parseISO(String(patch.date).slice(0, 10));
        if (p) { row.tx_date = patch.date; row.year = p.y; row.month = p.m; }
      }
      if (patch.category !== undefined) row.category = String(patch.category || '회비').slice(0, 20);
      if (patch.description !== undefined) row.description = String(patch.description || '').slice(0, 60);
      if (patch.memo !== undefined) row.memo = String(patch.memo || '').slice(0, 80);
      if (patch.kind !== undefined) row.kind = patch.kind === 'out' ? 'out' : 'in';
      if (!Object.keys(row).length) return Promise.resolve(null);
      return client.from(T.txns).update(row).eq('id', String(patch.id)).then(check);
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

    /* ---------- 공지 (moim_notices) — 누구나 읽고 관리자만 쓴다 ---------- */
    function saveNotice(n) {
      var no = needAdmin(); if (no) return no;
      if (!noticesSupported) return Promise.reject(v5Missing('공지'));
      var row = {
        id: String(n.id),
        title: String(n.title === null || n.title === undefined ? '' : n.title).slice(0, 60),
        body: String(n.body === null || n.body === undefined ? '' : n.body).slice(0, 2000),
        created_at: n.createdAt || new Date().toISOString(),
        /* null = 전체, 배열 = 고른 회원에게만 */
        target_member_idxs: (n.targets === null || n.targets === undefined) ? null : n.targets
      };
      return client.from(T.notices).upsert(row, { onConflict: 'id' }).then(check);
    }

    function deleteNotice(id) {
      var no = needAdmin(); if (no) return no;
      if (!noticesSupported) return Promise.reject(v5Missing('공지'));
      return client.from(T.notices).delete().eq('id', String(id)).then(check);
    }

    function markNoticeSent(id) {
      var no = needAdmin(); if (no) return no;
      if (!noticesSupported) return Promise.reject(v5Missing('공지'));
      return client.from(T.notices).update({ sms_sent_at: new Date().toISOString() })
        .eq('id', String(id)).then(check);
    }

    /* ---------- 전화번호 (moim_member_contacts) — 관리자만, 함수로만 ---------- */
    function getMemberContacts() {
      var no = needAdmin(); if (no) return no;
      if (typeof client.rpc !== 'function') return Promise.reject(v5Missing('전화번호'));
      return client.rpc('get_member_contacts').then(function (r) {
        if (r && r.error) {
          if (isMissingFunction(r.error) || isMissingRelation(r.error)) throw v5Missing('전화번호');
          throw new Error(errText(r.error));
        }
        contactsSupported = true;
        return contactsFrom(Array.isArray(r && r.data) ? r.data : []);
      });
    }

    function setMemberPhone(idx, phone) {
      var no = needAdmin(); if (no) return no;
      if (typeof client.rpc !== 'function') return Promise.reject(v5Missing('전화번호'));
      var i = Math.round(C.num(idx, -1));
      if (i < 0) return Promise.reject(new Error('없는 회원 번호예요'));
      return client.rpc('set_member_phone', {
        p_idx: i,
        p_phone: String(phone === null || phone === undefined ? '' : phone)
      }).then(function (r) {
        if (r && r.error) {
          if (isMissingFunction(r.error) || isMissingRelation(r.error)) throw v5Missing('전화번호');
          throw new Error(errText(r.error));
        }
        var d = (r && r.data);
        if (Array.isArray(d)) d = d[0];
        contactsSupported = true;
        return { index: i, phone: String((d && d.phone) || '') };
      });
    }

    /* 백업 복원 · 전체 지우기: 서버 기록을 통째로 바꾼다 */
    function replaceAll(state) {
      var no = needAdmin(); if (no) return no;
      var s = state.settings;
      var patch = {
        year: s.year, startMonth: s.startMonth, baseCarry: s.baseCarry,
        fee: s.fee, unit: s.unit, refDate: s.refDate || ''
      };
      /* 전체 지우기는 모임 이름·벌금 규칙도 기본값으로 되돌린다 */
      if (state.clearExtras) {
        if (titleSupported) patch.title = '';
        if (ruleSupported) {
          patch.dueDay = C.DEFAULT_RULE.dueDay;
          patch.graceDay = C.DEFAULT_RULE.graceDay;
          patch.tiers = C.DEFAULT_RULE.tiers;
        }
      }
      return saveSettings(patch).then(function () {
        return Promise.all(state.members.map(function (nm, i) {
          return Promise.resolve(saveMember(i, nm)).then(function () {
            if (!feeSupported) return null;
            var mf = (state.memberFees && state.memberFees[i] !== undefined) ? state.memberFees[i] : null;
            return saveMemberFee(i, nm, mf);
          });
        }));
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
          var e = !!v.e;
          if (d === null && a === null && !e) return;
          var row = { year: +m[1], month: +m[2], member_idx: +m[3], pay_day: d, actual_amount: a };
          if (exemptSupported) row.exempt = e;
          rows.push(row);
        });
        if (!rows.length) return null;
        return client.from(T.payments).insert(rows).then(check);
      }).then(function () {
        return client.from(T.expenses).delete().neq('id', '').then(check);
      }).then(function () {
        var list = state.expenses || [];
        if (!list.length) return null;
        return client.from(T.expenses).insert(list.map(function (x) {
          var row = {
            id: String(x.id), spent_on: x.date, description: x.desc,
            amount: x.amount, method: x.method, memo: x.memo
          };
          if (txnsSupported) {
            var mi = (x.memberIdx === null || x.memberIdx === undefined) ? null : Math.round(C.num(x.memberIdx, -1));
            row.member_idx = (mi !== null && mi >= 0) ? mi : null;
          }
          return row;
        })).then(check);
      }).then(function () {
        if (!txnsSupported) return null;
        return client.from(T.txns).delete().gte('year', 1900).then(check);
      }).then(function () {
        if (!txnsSupported) return null;
        var list = state.txns || [];
        if (!list.length) return null;
        return client.from(T.txns).insert(list.map(txnRow)).then(check);
      }).then(function () {
        /* 전체 지우기는 공지·전화번호까지 비운다 (백업 복원은 건드리지 않는다) */
        if (!state.clearExtras) return null;
        var chain = Promise.resolve(null);
        if (noticesSupported) chain = chain.then(function () { return client.from(T.notices).delete().neq('id', '').then(check); });
        if (contactsSupported) {
          /* 전화번호 표는 RLS 로 잠겨 있어 직접 지우지 못한다 → 함수로 비운다 */
          chain = chain.then(function () {
            if (typeof client.rpc !== 'function') return null;
            return client.rpc('clear_member_phones').then(function (r) {
              if (r && r.error && !isMissingFunction(r.error) && !isMissingRelation(r.error)) throw r.error;
              return null;
            });
          });
        }
        return chain;
      });
    }

    /* ---------- 카뱅 문자 자동 입력 설정 (v3) ---------- */
    function smsFail(e) {
      if (isMissingFunction(e)) return smsMissing();
      var out = new Error(errText(e));
      out.code = e && (e.code || e.status || '');
      return out;
    }

    function smsRpc(name, args) {
      if (!session) return Promise.reject(new Error('관리자 로그인이 필요해요'));
      if (typeof client.rpc !== 'function') return Promise.reject(smsMissing());
      var req;
      try {
        req = args === undefined ? client.rpc(name) : client.rpc(name, args);
      } catch (e) {
        return Promise.reject(smsMissing());
      }
      return req.then(function (r) {
        if (r && r.error) throw smsFail(r.error);
        var row = Array.isArray(r && r.data) ? r.data[0] : (r && r.data);
        if (!row) throw smsMissing();
        return smsRow(row);
      });
    }

    function getSmsWebhookInfo() {
      return smsRpc('get_sms_webhook_info');
    }

    function updateSmsConfig(patch) {
      patch = patch || {};
      return smsRpc('update_sms_config', {
        p_account_tail: (patch.accountTail === undefined || patch.accountTail === null) ? null : String(patch.accountTail),
        p_card_tail: (patch.cardTail === undefined || patch.cardTail === null) ? null : String(patch.cardTail),
        p_rotate_token: !!patch.rotateToken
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

    /* ---------- 읽기 ----------
       · 관리자 로그인 상태 → 표를 직접 (authenticated 권한)
       · 아니면 → 서버 입장 비밀번호 확인(RPC)으로만 장부를 받는다
       · v8 SQL 을 아직 안 만든 DB → 예전처럼 표를 직접 읽는다 */
    function passRequired(msg) {
      var e = new Error(msg || '입장 비밀번호가 필요해요');
      e.code = 'passcode_required';
      return e;
    }

    function load() {
      if (session) return loadTables();

      if (passcode) {
        return verify(passcode).then(function (res) {
          if (!res.gate) { gateMode = false; return loadTables(); }
          gateMode = true;
          if (res.ok) return stateFromLedger(res.data);
          /* 관리자가 비밀번호를 바꿨다 → 이 기기의 옛 비밀번호는 버린다 */
          writePass('');
          var e = new Error('입장 비밀번호가 바뀌었어요');
          e.code = 'locked';
          throw e;
        });
      }

      /* 저장된 비밀번호가 없다 — v8 DB 인지 먼저 확인한다 */
      return verify('').then(function (res) {
        if (!res.gate) { gateMode = false; return loadTables(); }
        gateMode = true;
        /* 관리자가 입장 비밀번호를 껐다 → 비밀번호 없이 바로 연다 */
        if (res.ok) { writePass(''); return stateFromLedger(res.data); }
        throw passRequired();
      });
    }

    /* 입장 화면에서 부른다. 성공하면 그 비밀번호를 이 기기에 저장한다. */
    function unlock(p) {
      var v = String(p == null ? '' : p);
      if (!v) return Promise.resolve({ ok: false, error: 'invalid_passcode' });
      return verify(v).then(function (res) {
        if (!res.gate) return { ok: false, error: 'gate_missing' };
        if (!res.ok) {
          /* 틀린 비밀번호는 저장하지 않는다 */
          return { ok: false, error: res.error || 'invalid_passcode' };
        }
        gateMode = true;
        /* 비밀번호를 껐으면 저장할 것이 없다 */
        writePass(res.data && res.data.gated === false ? '' : v);
        return { ok: true, data: stateFromLedger(res.data) };
      });
    }

    /* 관리자: 입장 비밀번호 바꾸기 / 없애기 (서버 RPC)
       · 6자 이상 문자열 → 그것으로 잠금
       · 빈 값('')        → 입장 비밀번호 없애기 (누구나 열람) */
    function setViewerPasscode(p) {
      var no = needAdmin(); if (no) return no;
      if (typeof client.rpc !== 'function') {
        return Promise.reject(new Error('입장 비밀번호 변경은 Supabase에 v8 설정이 필요해요. SQL Editor에서 supabase-migrate-v8-passcode.sql 을 한 번 실행해 주세요.'));
      }
      var v = String(p == null ? '' : p).trim();
      if (v && v.length < 6) return Promise.reject(new Error('입장 비밀번호는 6자 이상으로 정해 주세요'));
      return client.rpc('set_viewer_passcode', { p_passcode: v }).then(function (r) {
        if (r && r.error) {
          if (isMissingFunction(r.error)) {
            throw new Error('입장 비밀번호 변경은 Supabase에 v8 설정이 필요해요. SQL Editor에서 supabase-migrate-v8-passcode.sql 을 한 번 실행해 주세요.');
          }
          throw new Error(errText(r.error));
        }
        var d = jsonRow(r && r.data);
        if (!d || d.ok !== true) {
          var code = String((d && d.error) || '');
          if (code === 'too_short') throw new Error('입장 비밀번호는 6자 이상으로 정해 주세요');
          if (code === 'too_long') throw new Error('입장 비밀번호는 64자까지 쓸 수 있어요');
          if (code === 'admin_only') throw new Error('관리자만 입장 비밀번호를 바꿀 수 있어요');
          throw new Error('입장 비밀번호를 바꾸지 못했어요');
        }
        /* 이 기기에 저장된 옛 비밀번호는 버린다 (다음 열람 때 새로 묻는다) */
        writePass('');
        return { ok: true, enabled: d.enabled !== false };
      });
    }

    function scheduleReload() {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(function () {
        if (hooks.onData) hooks.onData();
      }, 220);
    }

    /* 실시간 연결 — v8 이면 민감정보가 없는 핑 표만 본다 */
    function subscribe() {
      if (!client.channel) return;
      var kind = gateMode ? 'ping' : 'tables';
      if (channel && channelKind === kind) return;
      if (channel) unsubscribe();

      channelKind = kind;
      channel = client.channel('moim-dues-live-' + kind);

      if (kind === 'ping') {
        channel = channel.on('postgres_changes', { event: '*', schema: 'public', table: 'moim_sync_ping' }, scheduleReload);
      } else {
        var tables = [T.settings, T.members, T.payments, T.expenses];
        if (txnsSupported) tables = tables.concat([T.txns]);
        if (noticesSupported) tables = tables.concat([T.notices]);
        tables.forEach(function (t) {
          channel = channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, scheduleReload);
        });
      }

      channel.subscribe(function (status) {
        if (hooks.onStatus) hooks.onStatus(status);
        /* 끊기면 조용히 다시 붙는다 (화면에는 '다시 연결하는 중' 만) */
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') scheduleResubscribe();
      });
    }

    /* 끊긴 채로 남지 않게 채널을 새로 만든다 */
    function resubscribe() {
      clearTimeout(resubTimer);
      resubTimer = null;
      if (channel) unsubscribe();
      subscribe();
    }

    function scheduleResubscribe() {
      if (resubTimer) return;
      resubTimer = setTimeout(function () {
        resubTimer = null;
        resubscribe();
      }, 1500);
    }

    function unsubscribe() {
      try { if (channel) client.removeChannel(channel); } catch (e) {}
      channel = null;
      channelKind = '';
    }

    return {
      mode: 'remote',
      reason: '',
      load: load,
      unlock: unlock,
      hasPasscode: function () { return !!passcode; },
      forgetPasscode: function () { writePass(''); },
      gateMode: function () { return gateMode; },
      setViewerPasscode: setViewerPasscode,
      resubscribe: resubscribe,
      startAuth: startAuth,
      signIn: signIn,
      signOut: signOut,
      saveSettings: saveSettings,
      saveMember: saveMember,
      addMember: addMember,
      removeMember: removeMember,
      savePayment: savePayment,
      saveMemberFee: saveMemberFee,
      saveExpense: saveExpense,
      deleteExpense: deleteExpense,
      savePayments: savePayments,
      addExpenses: addExpenses,
      saveTxn: saveTxn,
      saveTxns: saveTxns,
      saveTxnPatch: saveTxnPatch,
      deleteTxn: deleteTxn,
      syncPayment: syncPayment,
      saveNotice: saveNotice,
      deleteNotice: deleteNotice,
      markNoticeSent: markNoticeSent,
      getMemberContacts: getMemberContacts,
      setMemberPhone: setMemberPhone,
      getSmsWebhookInfo: getSmsWebhookInfo,
      updateSmsConfig: updateSmsConfig,
      txnsSupported: function () { return txnsSupported; },
      txnsKnown: function () { return txnsKnown; },
      noticesSupported: function () { return noticesSupported; },
      contactsSupported: function () { return contactsSupported; },
      titleSupported: function () { return titleSupported; },
      ruleSupported: function () { return ruleSupported; },
      exemptSupported: function () { return exemptSupported; },
      feeSupported: function () { return feeSupported; },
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
        { id: 'demo1', spent_on: '2026-12-06', description: '송년회 고기·숯', amount: 46000, method: '계좌이체', memo: '영수증 있음', member_idx: 1 },
        { id: 'demo2', spent_on: '2026-12-12', description: '케이크', amount: 18000, method: '카드', memo: '', member_idx: null }
      ],
      txns: [
        /* 합계가 기존 납부와 같게 맞춰 둔 여러 건 입금 예시 (잔액은 그대로) */
        { id: 'dt1', year: 2026, month: 12, member_idx: 0, tx_date: '2026-12-03', kind: 'in', category: '회비', description: '12월 회비', amount: 20000, source: 'manual', memo: '' },
        { id: 'dt2', year: 2026, month: 12, member_idx: 4, tx_date: '2026-12-01', kind: 'in', category: '회비', description: '12월 회비 1차', amount: 5000, source: 'manual', memo: '' },
        { id: 'dt3', year: 2026, month: 12, member_idx: 4, tx_date: '2026-12-04', kind: 'in', category: '회비', description: '12월 회비 2차', amount: 15000, source: 'manual', memo: '' }
      ]
    };
    for (var i = 0; i < 8; i++) rows.members.push({ idx: i, name: '회원 ' + (i + 1) });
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
      unlock: function () { return Promise.resolve({ ok: false, error: 'demo' }); },
      hasPasscode: function () { return false; },
      forgetPasscode: function () {},
      gateMode: function () { return false; },
      setViewerPasscode: readOnly,
      resubscribe: function () {},
      startAuth: function () { return Promise.resolve(null); },
      signIn: readOnly,
      signOut: function () { return Promise.resolve(null); },
      saveSettings: readOnly,
      saveMember: readOnly,
      saveMemberFee: readOnly,
      addMember: readOnly,
      removeMember: readOnly,
      savePayment: readOnly,
      saveExpense: readOnly,
      deleteExpense: readOnly,
      savePayments: readOnly,
      addExpenses: readOnly,
      saveTxn: readOnly,
      saveTxns: readOnly,
      saveTxnPatch: readOnly,
      deleteTxn: readOnly,
      syncPayment: readOnly,
      saveNotice: readOnly,
      deleteNotice: readOnly,
      markNoticeSent: readOnly,
      getMemberContacts: function () { return Promise.resolve({}); },
      setMemberPhone: readOnly,
      getSmsWebhookInfo: function () { return Promise.reject(smsMissing()); },
      updateSmsConfig: readOnly,
      txnsSupported: function () { return true; },
      txnsKnown: function () { return true; },
      noticesSupported: function () { return false; },
      contactsSupported: function () { return false; },
      titleSupported: function () { return false; },
      ruleSupported: function () { return false; },
      replaceAll: readOnly,
      subscribe: function () {},
      unsubscribe: function () {},
      exemptSupported: function () { return true; },
      feeSupported: function () { return true; },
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
    noticesFrom: noticesFrom,
    contactsFrom: contactsFrom,
    pgIntArray: pgIntArray,
    ruleFromRow: ruleFromRow,
    isV5Missing: isV5Missing,
    demoState: demoState,
    isMissingFunction: isMissingFunction
  };
}(typeof globalThis !== 'undefined' ? globalThis : this));
