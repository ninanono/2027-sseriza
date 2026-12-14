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
    txns: 'moim_transactions'
  };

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
      refDate: (st && st.ref_date) ? String(st.ref_date).slice(0, 10) : ''
    };

    var members = [];
    var memberRows = (rows.members || []);
    var maxIdx = -1;
    memberRows.forEach(function (m) {
      var idx = Math.round(C.num(m.idx, -1));
      if (idx > maxIdx) maxIdx = idx;
    });
    /* 명단 수는 DB에 있는 사람 수를 그대로 따른다 (비어 있으면 8명 샘플 명단) */
    var count = memberRows.length ? Math.max(1, maxIdx + 1) : 8;
    for (var i = 0; i < count; i++) members.push('회원 ' + (i + 1));
    memberRows.forEach(function (m) {
      var idx = Math.round(C.num(m.idx, -1));
      if (idx < 0) return;
      var nm = String(m.name == null ? '' : m.name).trim();
      if (nm) members[idx] = nm;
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
      if (d === null && a === null) return;
      payments[C.payKey(y, mo, idx)] = { d: d, a: a };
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

    return { settings: settings, members: members, payments: payments, expenses: expenses, txns: txns };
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
    var txnsSupported = false;
    var txnsKnown = false;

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
      var txReq;
      try {
        txReq = client.from(T.txns).select('*').order('tx_date', { ascending: true });
      } catch (e) {
        txReq = Promise.resolve({ data: [], error: { code: '42P01', message: 'moim_transactions does not exist' } });
      }
      return Promise.all([
        client.from(T.settings).select('*').limit(1),
        client.from(T.members).select('*').order('idx', { ascending: true }),
        client.from(T.payments).select('*'),
        client.from(T.expenses).select('*').order('spent_on', { ascending: false }),
        txReq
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
        if (hooks.onCapability) hooks.onCapability(txnsSupported, txnsKnown);
        return toState({
          settings: out[0], members: out[1], payments: out[2], expenses: out[3], txns: txRows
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
            return client.from(T.payments).delete()
              .match({ year: year, month: month, member_idx: idx }).then(check);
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

    function scheduleReload() {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(function () {
        if (hooks.onData) hooks.onData();
      }, 220);
    }

    function subscribe() {
      if (channel || !client.channel) return;
      channel = client.channel('moim-dues-live');
      var tables = [T.settings, T.members, T.payments, T.expenses];
      if (txnsSupported) tables = tables.concat([T.txns]);
      tables.forEach(function (t) {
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
      addMember: addMember,
      removeMember: removeMember,
      savePayment: savePayment,
      saveExpense: saveExpense,
      deleteExpense: deleteExpense,
      savePayments: savePayments,
      addExpenses: addExpenses,
      saveTxn: saveTxn,
      saveTxns: saveTxns,
      saveTxnPatch: saveTxnPatch,
      deleteTxn: deleteTxn,
      syncPayment: syncPayment,
      getSmsWebhookInfo: getSmsWebhookInfo,
      updateSmsConfig: updateSmsConfig,
      txnsSupported: function () { return txnsSupported; },
      txnsKnown: function () { return txnsKnown; },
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
      startAuth: function () { return Promise.resolve(null); },
      signIn: readOnly,
      signOut: function () { return Promise.resolve(null); },
      saveSettings: readOnly,
      saveMember: readOnly,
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
      getSmsWebhookInfo: function () { return Promise.reject(smsMissing()); },
      updateSmsConfig: readOnly,
      txnsSupported: function () { return true; },
      txnsKnown: function () { return true; },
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
    demoState: demoState,
    isMissingFunction: isMissingFunction
  };
}(typeof globalThis !== 'undefined' ? globalThis : this));
