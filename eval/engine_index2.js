(function (root) {
  'use strict';

  const DAYS = ['월', '화', '수', '목', '금'];
  const PERIODS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];        // 1교시 09:00~09:50 … 11교시 19:00~19:50
  const CAT2REQ = { '전공필수': '전공필수학점', '전공선택': '전공선택학점', '학문의기초': '학문의기초학점' };

  // 우리가 정한 판단 기준 (Python의 WEIGHTS, PREF_WEIGHTS와 같아야 한다)
  const WEIGHTS = { core: 0.30, grade: 0.20, grad: 0.25, link: 0.15, basket: 0.10 };
  const PREF_WEIGHTS = {
    preferred: 1.00,            // 선호 과목
    prof_like: 0.30,            // 교수님 선택 '선호' 분반
    upper_year_for_1st: 0.2,    // 1학년에게 3·4학년 권장 과목 점수 배율
    block3: 0.20,               // 3시간 연속 수업 1과목당
    b2b: 0.30,                  // 과목 사이 연강 1회당 감점
    long_gap: 0.10,             // 3시간 이상 공강 1회당 감점
  };
  const TOPIC_KEYWORDS = {
    '데이터·AI': ['데이터', '인공지능', 'AI', '머신러닝', '딥러닝', '파이썬', 'Python', '알고리즘', '추천',
      '분석', 'BI', '빅데이터', '프로그래밍', '통계', '계량', '텍스트', '비전', '웹', '디지털플랫폼',
      'LLM', '에이전트', '업무자동화'],
    '마케팅': ['마케팅', '마케터', '브랜드', '광고', '소비자', '고객', '유통', 'CRM', 'SNS'],
    '창업·사회혁신': ['창업', '스타트업', '벤처', '사회적기업', '사회문제', '서비스러닝', '사회혁신'],
    '조직·리더십': ['조직', '리더십', 'HR', '인적자원'],
    '금융·투자': ['금융', '투자', '퀀트', '회계', '재무'],
    '디자인·서비스기획': ['디자인', 'UX', '서비스기획', '사용자중심'],
    '시뮬레이션·모델링': ['시뮬레이션', '모델링'],
  };
  const MAX_LEAVES = 3000000;    // 조합이 이보다 많으면 탐색을 멈추고 안내한다 (화면이 멈추지 않도록)

  // Python round(x, 4)와 같은 반올림 (짝수 쪽으로 반올림)
  function round4(x) {
    const m = x * 10000, f = Math.floor(m), d = m - f;
    let r;
    if (Math.abs(d - 0.5) < 1e-9) r = (f % 2 === 0) ? f : f + 1;
    else r = Math.round(m);
    return r / 10000;
  }
  function cmpTuple(a, b) {                         // 배열 사전식 비교
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i], y = b[i];
      if (x === y) continue;
      if (x === undefined) return -1;
      if (y === undefined) return 1;
      return x < y ? -1 : 1;
    }
    return 0;
  }

  /* ---------------- CSV ---------------- */
  function parseCSV(text) {
    text = (text || '').replace(/^﻿/, '');
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    const head = (rows.shift() || []).map((h) => h.trim());
    return rows.filter((r) => r.some((v) => v.trim() !== ''))
      .map((r) => Object.fromEntries(head.filter(Boolean).map((h, i) => [h, (r[i] || '').trim()])));
  }
  const toInt = (v, d) => { const n = parseInt(parseFloat(v), 10); return Number.isNaN(n) ? d : n; };
  const toMin = (t) => { const [h, m] = t.split(':'); return (+h) * 60 + (+m); };
  const inRange = (r, y) => r._from <= y && y <= r._to;

  /* ---------------- ① 지식 베이스 ---------------- */
  function KB(texts) {
    const kb = {};
    const r = (n) => parseCSV(texts[n] || '');
    kb.programs = r('programs'); kb.courses = r('courses'); kb.prereqs = r('prerequisites');
    kb.sectionsRaw = r('sections'); kb.graduation = r('graduation'); kb.recognitions = r('recognitions');
    kb.limits = r('limits'); kb.equivalents = r('equivalents');
    for (const rows of [kb.courses, kb.graduation, kb.recognitions, kb.limits]) {
      for (const x of rows) { x._from = toInt(x['적용시작입학연도'], 0); x._to = toInt(x['적용종료입학연도'], 9999); }
    }
    for (const c of kb.courses) { c['학점'] = toInt(c['학점'], 3); c['권장학년'] = toInt(c['권장학년'], 0); }
    kb.errors = [];
    kb.sections = new Map();                       // "학기|과목코드" → [분반]
    kb.sectionsRaw.forEach((s, i) => {
      if (s['확인상태'] === '예시') return;
      const slots = new Set(), texts2 = [], meets = []; let bad = null;
      for (const k of ['1', '2']) {
        const day = s['요일' + k] || '', st = s['시작시각' + k] || '', en = s['종료시각' + k] || '';
        if (!day && !st && !en) continue;
        if (!/^\d{1,2}:\d{2}$/.test(st) || !/^\d{1,2}:\d{2}$/.test(en)) { bad = `시각 형식 오류(${st}~${en})`; break; }
        const a = toMin(st), b = toMin(en);
        if (!DAYS.includes(day)) bad = `요일 오류(${day})`;
        else if (b <= a) bad = `종료시각(${en})이 시작시각(${st})보다 빠름`;
        else if (a % 60 !== 0 || b % 60 !== 50) bad = `50분 수업 단위가 아님(${st}~${en})`;
        if (bad) break;
        const ps = PERIODS.filter((p) => a <= (8 + p) * 60 && (8 + p) * 60 + 50 <= b);
        ps.forEach((p) => slots.add(day + '|' + p));
        meets.push([day, ps]);
        texts2.push(day + ps[0] + (ps.length > 1 ? '-' + ps[ps.length - 1] : ''));
      }
      if (bad || !slots.size) { kb.errors.push(`sections.csv ${i + 2}행 ${s['과목코드']} ${s['분반']}분반: ${bad || '수업 시간이 없음'}`); return; }
      const key = s['학기'] + '|' + s['과목코드'];
      if (!kb.sections.has(key)) kb.sections.set(key, []);
      kb.sections.get(key).push({
        code: s['과목코드'], sec: (s['분반'] || '').padStart(2, '0'), slots, meets,
        text: texts2.join(', ') + '교시', prof: (s['교수명'] || '').trim(),
        profs: (s['교수명'] || '').split(',').map((x) => x.trim()).filter(Boolean),
        tags: (s['해시태그'] || '').split(/\s+/).filter((x) => x.startsWith('#')),   // 화면 표시용 (점수에는 쓰지 않음)
      });
    });
    kb.equivGroup = {};
    for (const e of kb.equivalents) {
      const a = e['과목코드'], b = e['동일과목코드'];
      const g = kb.equivGroup[a] || kb.equivGroup[b] || (a < b ? a : b);
      kb.equivGroup[a] = kb.equivGroup[b] = g;
    }
    kb.prereqOf = {}; kb.unlocks = {};
    for (const p of kb.prereqs) {
      (kb.prereqOf[p['과목코드']] || (kb.prereqOf[p['과목코드']] = [])).push([p['선수과목코드'], p['구분']]);
      (kb.unlocks[p['선수과목코드']] || (kb.unlocks[p['선수과목코드']] = [])).push([p['과목코드'], p['구분']]);
    }
    kb.courseRow = (code, year) => kb.courses.find((c) => c['과목코드'] === code && inRange(c, year)) || null;
    kb.limitCap = (group, program, year) => {
      const l = kb.limits.find((x) => x['그룹코드'] === group && x['전공코드'] === program && inRange(x, year));
      return l ? toInt(l['최대인정학점'], null) : null;
    };
    return kb;
  }

  function poolFor(kb, program, year) {
    const pool = new Map();
    for (const c of kb.courses) {
      if ((c['전공코드'] === program || c['전공코드'] === 'COMMON') && inRange(c, year)) pool.set(c['과목코드'], { ...c, '인정': '' });
    }
    for (const r of kb.recognitions) {
      if (r['인정전공코드'] !== program || !inRange(r, year) || pool.has(r['과목코드'])) continue;
      const c = kb.courseRow(r['과목코드'], year);
      if (c) pool.set(c['과목코드'], { ...c, '교과구분': r['인정구분'] || '전공선택', '인정': c['전공코드'] });
    }
    return pool;
  }

  /* ---------------- ② 요구사항 ---------------- */
  function makeStudent(o) {
    const st = {
      label: '', program: 'DIGB', adm_year: 2023, grade: 1, term: '2026-2', completed: new Set(),
      max_credits: 18, min_credits: null, off_days: [], off_slots: [], fixed: [], preferred: [],
      like_profs: [], avoid_profs: [], basket: [], banned: [], assumed: [],
      prefs: { maximize_credits: false, min_counts: {}, interests: {}, prefer_block3: false, avoid_back_to_back: false },
      ...o,
    };
    st.completed = new Set(st.completed);
    st.prefs = { maximize_credits: false, min_counts: {}, interests: {}, prefer_block3: false, avoid_back_to_back: false, ...(o.prefs || {}) };
    if (st.min_credits === null || st.min_credits === undefined) st.min_credits = Math.max(0, st.max_credits - 3);
    st.blocked = new Set();
    for (const d of st.off_days) for (const p of PERIODS) st.blocked.add(d + '|' + p);
    for (const [d, p] of st.off_slots) st.blocked.add(d + '|' + p);
    return st;
  }

  function autoCompleted(kb, program, admYear, grade) {
    const out = new Set();
    for (const [code, r] of poolFor(kb, program, admYear)) {
      if ((r['교과구분'] === '전공필수' || r['교과구분'] === '학문의기초') && r['권장학년'] > 0 && r['권장학년'] < grade) out.add(code);
    }
    return out;
  }

  /* ---------------- ③ 매칭: 필터링 ---------------- */
  function gradProgress(kb, st, pool, extra) {
    const reqs = {};
    for (const g of kb.graduation) if (g['전공코드'] === st.program && inRange(g, st.adm_year)) reqs[g['요건구분']] = toInt(g['필요학점'], 0);
    const have = {}, groupUsed = {};
    for (const code of [...st.completed, ...(extra || [])]) {
      const c = pool.get(code);
      if (!c) continue;
      const cr = c['학점']; let counted = cr;
      if (c['인정그룹']) {
        const cap = kb.limitCap(c['인정그룹'], st.program, st.adm_year);
        if (cap !== null) counted = Math.max(0, Math.min(cr, cap - (groupUsed[c['인정그룹']] || 0)));
        groupUsed[c['인정그룹']] = (groupUsed[c['인정그룹']] || 0) + cr;
      }
      const req = CAT2REQ[c['교과구분']];
      if (req) have[req] = (have[req] || 0) + counted;
      have['총이수학점'] = (have['총이수학점'] || 0) + cr;
    }
    return { reqs, have, groupUsed };
  }

  function filterCourses(kb, st) {
    const pool = poolFor(kb, st.program, st.adm_year);
    const semester = st.term.split('-')[1] + '학기';
    const eligible = [], excluded = [], notices = [];
    const doneGroups = new Set([...st.completed].filter((c) => kb.equivGroup[c]).map((c) => kb.equivGroup[c]));
    const banned = new Set(st.banned || []);
    for (const [code, c] of pool) {
      const name = c['과목명']; const warn = [];
      if (st.completed.has(code)) continue;                                   // 규칙 1. 이미 이수
      if (banned.has(code)) { excluded.push([code, name, '이번 추천에서 직접 뺀 과목']); continue; }
      const g = kb.equivGroup[code];                                          // 규칙 2. 동일과목 이수
      if (g && doneGroups.has(g)) {
        const twin = [...st.completed].find((x) => kb.equivGroup[x] === g);
        excluded.push([code, name, '동일과목 이수함: ' + twin]); continue;
      }
      const pre = kb.prereqOf[code] || [];                                    // 규칙 3. 선수과목
      const missing = pre.filter(([p, k]) => k === '필수' && !st.completed.has(p)).map(([p]) => p);
      if (missing.length) { excluded.push([code, name, '필수 선수과목 미이수: ' + missing.join(', ')]); continue; }
      pre.filter(([p, k]) => k === '권장' && !st.completed.has(p)).forEach(([p]) => warn.push(`권장 선수과목 ${p} 미이수`));
      const sem = c['개설학기'] || '';                                         // 규칙 4. 이번 학기 개설 강좌
      let secs = kb.sections.get(st.term + '|' + code) || [];
      if (!secs.length) {
        excluded.push([code, name, (sem === '1학기' || sem === '2학기') && sem !== semester ? `이번 학기 미개설: ${sem} 개설` : '이번 학기 개설 강좌 없음']);
        continue;
      }
      const fixed = st.fixed.includes(code), pref = st.preferred.includes(code), strong = fixed || pref;
      if (st.avoid_profs.length) {                                            // 규칙 5. 교수님 선택에서 체크를 해제한 교수님 수업 제외
        const kept = secs.filter((x) => !x.profs.some((p) => st.avoid_profs.includes(p)));
        if (!kept.length && !strong) {
          excluded.push([code, name, '교수님 선택에서 제외한 교수님 수업: ' + [...new Set(secs.map((x) => x.prof))].sort().join(', ')]);
          continue;
        }
        if (!kept.length) warn.push('선호 과목이라 교수님 선택과 관계없이 넣음');
        else secs = kept;
      }
      let ok = secs.filter((s) => ![...s.slots].some((x) => st.blocked.has(x)));   // 규칙 6. 제외한 요일·시간
      if (!ok.length && strong) { ok = secs; warn.push((fixed ? '고정' : '선호') + ' 과목이라 제외 시간과 겹쳐도 넣음'); }
      if (!ok.length) {
        excluded.push([code, name, '제외한 요일·시간에만 개설']);
        if (c['교과구분'] === '전공필수' && c['권장학년'] > 0 && c['권장학년'] <= st.grade) {
          notices.push(`${name}(${c['권장학년']}학년 권장 전공필수)은 ${secs.map((s) => s.text).join(' / ')}에만 열려서, 선택한 공강 조건으로는 넣을 수 없습니다.`);
        }
        continue;
      }
      if (c['확인상태'] === '추정됨' || c['확인상태'] === '미확인') warn.push('과목 정보 ' + c['확인상태']);
      eligible.push({ code, course: c, sections: ok.map((s) => ({ ...s })), warn, fixed, preferred: pref, eq: g || code });
    }
    for (const [kind, lst] of [['고정', st.fixed], ['선호', st.preferred]]) {
      for (const f of lst) {
        if (eligible.some((e) => e.code === f)) continue;
        const ex = excluded.find((x) => x[0] === f);
        const why = ex ? ex[2] : '이미 이수했거나 이 학번에게 적용되는 과목이 아님';
        const nm = pool.has(f) ? pool.get(f)['과목명'] : f;
        notices.push(`${kind} 과목 ${nm}을(를) 넣을 수 없습니다: ${why}`);
      }
    }
    return { pool, eligible, excluded, notices };
  }

  /* ---------------- ③ 매칭: 점수화 ---------------- */
  function sCore(e) {
    const cat = e.course['교과구분'];
    const v = ({ '전공필수': 1.0, '학문의기초': 0.6, '전공선택': 0.3 })[cat] !== undefined ? ({ '전공필수': 1.0, '학문의기초': 0.6, '전공선택': 0.3 })[cat] : 0.1;
    return [v, cat + (e.course['인정'] ? `(${e.course['인정']} 개설, 타과 인정)` : '')];
  }
  function sGrade(e, x) {
    const g = x.st.grade, rec = e.course['권장학년'];
    if (!rec) return [0.5, null];
    if (rec <= g) return [1.0, rec === g ? `권장 학년(${rec}학년) 일치` : `${rec}학년 권장 과목(현재 학년 이하)`];   // 현재 학년 이하는 같은 우선도
    if (rec === g + 1) return [0.4, `다음 학년(${rec}학년) 권장`];
    return [0.1, `${rec}학년 권장`];
  }
  function sGrad(e, x) {
    const c = e.course, req = CAT2REQ[c['교과구분']];
    if (!req || !(req in x.reqs)) return [0.0, null];
    const grp = c['인정그룹'];
    if (grp) {
      const cap = x.kb.limitCap(grp, x.st.program, x.st.adm_year);
      if (cap !== null && (x.groupUsed[grp] || 0) >= cap) {
        e.warn.push(`인정 한도(${grp} ${cap}학점) 도달: 졸업요건에 반영 안 됨`);
        return [0.0, null];
      }
    }
    const left = x.reqs[req] - (x.have[req] || 0);
    if (left <= 0) return [0.0, null];
    return [1.0, `${req.replace('학점', '')} ${left}학점 남음`];
  }
  function sLink(e, x) {
    const nxt = (x.kb.unlocks[e.code] || []).filter(([n]) => x.pool.has(n) && !x.st.completed.has(n));
    if (!nxt.length) return [0.0, null];
    const v = nxt.reduce((s, [, k]) => s + (k === '필수' ? 1.0 : 0.5), 0);
    return [Math.min(1.0, v / 2), `후속 과목(${nxt.map(([n]) => x.pool.get(n)['과목명']).join(', ')})의 선수과목`];
  }
  function sBasket(e, x) { return x.st.basket.includes(e.code) ? [1.0, '장바구니'] : [0.0, null]; }
  const SCORERS = { core: sCore, grade: sGrade, grad: sGrad, link: sLink, basket: sBasket };

  function scoreCourse(e, x) {
    let total = 0; const reasons = [];
    for (const [key, fn] of Object.entries(SCORERS)) {
      const w = WEIGHTS[key] || 0;
      if (!w) continue;
      const [v, why] = fn(e, x);
      total += w * v;
      if (why) reasons.push(why);
    }
    const st = x.st, rec = e.course['권장학년'];
    if (st.grade === 1 && rec >= 3) {
      total *= PREF_WEIGHTS.upper_year_for_1st;
      reasons.push(`1학년에게 ${rec}학년 과목이라 점수 ×${PREF_WEIGHTS.upper_year_for_1st}`);
    }
    if (e.preferred) { total += PREF_WEIGHTS.preferred; reasons.unshift('선호 과목'); }
    for (const s of e.sections) s.bonus = s.profs.some((p) => st.like_profs.includes(p)) ? PREF_WEIGHTS.prof_like : 0.0;
    const liked = [...new Set(e.sections.flatMap((s) => s.profs.filter((p) => st.like_profs.includes(p))))].sort();
    if (liked.length) reasons.push('선호 교수님(' + liked.join(', ') + ')');
    e.score = round4(total);
    e.reasons = reasons;
    e.grad_hit = sGrad({ ...e, warn: [] }, x)[0] > 0;
    return e;
  }

  function topicsOf(name, tags) {
    const low = (name + ' ' + (tags || '')).toLowerCase();
    return Object.entries(TOPIC_KEYWORDS).filter(([, kws]) => kws.some((k) => low.includes(k.toLowerCase()))).map(([t]) => t);
  }

  /* ---------------- ③ 매칭: 시간표 조합 (백트래킹) ---------------- */
  function enumerateTimetables(cands0, st, minCredits) {
    const minCr = minCredits === undefined ? st.min_credits : minCredits;
    const cands = cands0.map((e, i) => [e, i])
      .sort((a, b) => ((a[0].fixed ? 0 : 1) - (b[0].fixed ? 0 : 1)) || (b[0].score - a[0].score) || (a[1] - b[1]))
      .map(([e]) => e);
    const n = cands.length, suffix = new Array(n + 1).fill(0);
    for (let i = n - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + cands[i].course['학점'];
    const plans = []; let best = 0, truncated = false;
    const used = new Set(), eqs = new Set(), chosen = [];
    (function dfs(i, cr) {
      if (truncated) return;
      if (cr + suffix[i] < minCr) return;
      if (i === n) {
        best = Math.max(best, cr);
        plans.push(chosen.slice());
        if (plans.length >= MAX_LEAVES) truncated = true;
        return;
      }
      const e = cands[i], c = e.course['학점'];
      if (cr + c <= st.max_credits && !eqs.has(e.eq)) {
        for (const s of e.sections) {
          let clash = false;
          for (const x of s.slots) if (used.has(x)) { clash = true; break; }
          if (clash) continue;
          chosen.push([e, s]); s.slots.forEach((x) => used.add(x)); eqs.add(e.eq);
          dfs(i + 1, cr + c);
          chosen.pop(); s.slots.forEach((x) => used.delete(x)); eqs.delete(e.eq);
        }
      }
      if (!e.fixed) dfs(i + 1, cr);
    })(0, 0);
    return { plans: plans.map((p) => summarize(p, st.basket)), best, truncated };
  }

  function summarize(plan, basket) {
    const days = new Set(); plan.forEach(([, s]) => s.slots.forEach((x) => days.add(x.split('|')[0])));
    return {
      items: plan,
      key: plan.map(([e]) => e.code).sort().join(','),
      credits: plan.reduce((t, [e]) => t + e.course['학점'], 0),
      score: round4(plan.reduce((t, [e, s]) => t + e.score + (s.bonus || 0), 0)),
      days: days.size,
      cart: plan.filter(([e]) => basket.includes(e.code)).length,
      grad: plan.reduce((t, [e]) => t + (e.grad_hit ? e.course['학점'] * (e.course['교과구분'] === '전공필수' ? 2 : 1) : 0), 0),
    };
  }

  /* ---------------- ③ 매칭: 개인 선호로 고르기 ---------------- */
  function planFeatures(plan) {
    const byDay = {}; let block3 = 0;
    for (const [e, s] of plan.items) {
      if (s.meets.some(([, ps]) => ps.length >= 3)) block3 += 1;
      for (const [d, ps] of s.meets) (byDay[d] || (byDay[d] = [])).push([ps[0], ps[ps.length - 1], e.code]);
    }
    let b2b = 0, longGap = 0;
    for (const d of Object.keys(byDay)) {
      const ms = byDay[d].sort(cmpTuple);
      for (let i = 0; i + 1 < ms.length; i++) {
        const [, a1, ca] = ms[i], [b0, , cb] = ms[i + 1], gap = b0 - a1 - 1;
        if (ca !== cb && gap === 0) b2b += 1;
        else if (gap >= 3) longGap += 1;
      }
    }
    return { days: Object.keys(byDay).length, b2b, long_gap: longGap, block3, day_list: DAYS.filter((d) => byDay[d]) };
  }

  function utility(plan, st) {
    const pf = st.prefs, f = planFeatures(plan);
    let u = plan.score; const why = [`과목 점수 합 ${plan.score.toFixed(2)}`];
    if (Object.keys(pf.interests).length) {
      let add = 0;
      for (const [e] of plan.items) for (const t of e.topics) add += pf.interests[t] || 0;
      u += add; why.push(`분야 선호 ${add >= 0 ? '+' : ''}${add.toFixed(2)}`);
    }
    if (pf.prefer_block3) {
      u += PREF_WEIGHTS.block3 * f.block3;
      why.push(`3시간 연속 수업 ${f.block3}개 +${(PREF_WEIGHTS.block3 * f.block3).toFixed(2)}`);
    }
    if (pf.avoid_back_to_back) {
      const pen = PREF_WEIGHTS.b2b * f.b2b + PREF_WEIGHTS.long_gap * f.long_gap;
      u -= pen; why.push(`연강 ${f.b2b}회·긴 공강 ${f.long_gap}회 -${pen.toFixed(2)}`);
    }
    const ur = round4(u);
    return { key: [pf.maximize_credits ? plan.credits : 0, ur, -f.days, -f.b2b], u: ur, f, why };
  }

  /* 분기 한정(branch and bound): 점수가 가장 높은 '과목 구성이 다른' 조합 k개만 남긴다.
   * 모든 조합을 만든 뒤 정렬해서 고르는 것과 결과가 같다 (Python search_top과 같은 순서·같은 규칙). */
  function searchTop(cands0, st, k) {
    const pf = st.prefs;
    const cands = cands0.map((e, i) => [e, i])
      .sort((a, b) => ((a[0].fixed ? 0 : 1) - (b[0].fixed ? 0 : 1)) || (b[0].score - a[0].score) || (a[1] - b[1]))
      .map(([e]) => e);
    const n = cands.length, b3 = pf.prefer_block3 ? PREF_WEIGHTS.block3 : 0;
    const extra = (e, s) => {
      const bonus = b3 && s.meets.some(([, ps]) => ps.length >= 3) ? b3 : 0;
      return e.score + (s.bonus || 0) + e.topics.reduce((t, x) => t + (pf.interests[x] || 0), 0) + bonus;
    };
    const suffix = new Array(n + 1).fill(0);
    for (let i = n - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + cands[i].course['학점'];
    const bestX = cands.map((e) => Math.max(0, e.sections.reduce((m, s) => Math.max(m, extra(e, s)), 0)));
    // 남은 과목 중 점수 상한이 큰 순서의 누적합, 남은 과목의 최소 학점: 남은 학점으로 넣을 수 있는 과목 수만큼만 더한다
    const prefix = [], minC = [];
    for (let i = 0; i <= n; i++) {
      const xs = bestX.slice(i).sort((a, b) => b - a), acc = [0];
      xs.forEach((v) => acc.push(acc[acc.length - 1] + v));
      prefix.push(acc);
      minC.push(Math.min(...cands.slice(i).map((e) => e.course['학점']), Infinity) || 1);
    }
    const upper = (i, cr) => prefix[i][Math.min(n - i, Math.max(0, Math.floor((st.max_credits - cr) / (isFinite(minC[i]) ? minC[i] : 1))))];
    const top = []; let seq = 0, nAll = 0, nOk = 0, truncated = false;
    const worst = () => {
      let w = 0;
      for (let j = 1; j < top.length; j++) {
        const c = cmpTuple(top[j].key, top[w].key);
        if (c < 0 || (c === 0 && top[j].seq > top[w].seq)) w = j;
      }
      return w;
    };
    const used = new Set(), eqs = new Set(), chosen = [];
    (function dfs(i, cr, add) {
      if (truncated) return;
      if (cr + suffix[i] < st.min_credits) return;
      if (top.length >= k) {
        const crb = pf.maximize_credits ? Math.min(st.max_credits, cr + suffix[i]) : 0;
        if (cmpTuple([crb, add + upper(i, cr) + 1e-4, Infinity, Infinity], top[worst()].key) < 0) return;
      }
      if (i === n) {
        nAll += 1;
        if (nAll >= MAX_LEAVES) truncated = true;
        const p = summarize(chosen.slice(), st.basket);
        if (!Object.entries(pf.min_counts).every(([cat, m]) => p.items.filter(([e]) => e.course['교과구분'] === cat).length >= m)) return;
        nOk += 1; seq += 1;
        const u = utility(p, st);
        const j = top.findIndex((t) => t.p.key === p.key);
        if (j >= 0) { if (cmpTuple(u.key, top[j].key) > 0) top[j] = { key: u.key, seq, u, p }; }
        else if (top.length < k) top.push({ key: u.key, seq, u, p });
        else { const w = worst(); if (cmpTuple(u.key, top[w].key) > 0) top[w] = { key: u.key, seq, u, p }; }
        return;
      }
      const e = cands[i], c = e.course['학점'];
      if (cr + c <= st.max_credits && !eqs.has(e.eq)) {
        for (const s of e.sections) {
          let clash = false;
          for (const x of s.slots) if (used.has(x)) { clash = true; break; }
          if (clash) continue;
          chosen.push([e, s]); s.slots.forEach((x) => used.add(x)); eqs.add(e.eq);
          dfs(i + 1, cr + c, add + extra(e, s));
          chosen.pop(); s.slots.forEach((x) => used.delete(x)); eqs.delete(e.eq);
        }
      }
      if (!e.fixed) dfs(i + 1, cr, add);
    })(0, 0, 0);
    top.sort((a, b) => cmpTuple(b.key, a.key) || (a.seq - b.seq));
    return { picked: top.map((t) => [t.u, t.p]), nAll, nOk, truncated };
  }

  /* 최소 학점 조건 없이 시간이 겹치지 않게 넣을 수 있는 최대 학점 (추천이 없을 때 안내용) */
  function maxCreditsPossible(cands0, st) {
    const cands = cands0.map((e, i) => [e, i])
      .sort((a, b) => ((a[0].fixed ? 0 : 1) - (b[0].fixed ? 0 : 1)) || (b[0].score - a[0].score) || (a[1] - b[1]))
      .map(([e]) => e);
    const n = cands.length, suffix = new Array(n + 1).fill(0);
    for (let i = n - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + cands[i].course['학점'];
    let best = 0; const used = new Set(), eqs = new Set();
    (function dfs(i, cr) {
      if (i < n && cr + suffix[i] <= best) return;
      if (i === n) { best = Math.max(best, cr); return; }
      const e = cands[i], c = e.course['학점'];
      if (cr + c <= st.max_credits && !eqs.has(e.eq)) {
        for (const s of e.sections) {
          let clash = false;
          for (const x of s.slots) if (used.has(x)) { clash = true; break; }
          if (clash) continue;
          s.slots.forEach((x) => used.add(x)); eqs.add(e.eq);
          dfs(i + 1, cr + c);
          s.slots.forEach((x) => used.delete(x)); eqs.delete(e.eq);
        }
      }
      if (!e.fixed) dfs(i + 1, cr);
    })(0, 0);
    return best;
  }

  function predict(kb, st, nAlt) {
    nAlt = nAlt === undefined ? 2 : nAlt;
    const { pool, eligible, excluded, notices } = filterCourses(kb, st);
    const gp = gradProgress(kb, st, pool);
    const x = { kb, st, pool, reqs: gp.reqs, have: gp.have, groupUsed: gp.groupUsed };
    const pf = st.prefs;
    for (const e of eligible) {
      scoreCourse(e, x);
      e.topics = topicsOf(e.course['과목명'], e.course['해시태그']);
      const pref = e.topics.reduce((t, k) => t + (pf.interests[k] || 0), 0);
      if (pref) e.reasons.push(`분야 선호(${e.topics.join('·')}) ${pref >= 0 ? '+' : ''}${pref.toFixed(1)}`);
    }
    let sr = searchTop(eligible, st, nAlt + 1);
    let maxCredits = sr.picked.length ? null : maxCreditsPossible(eligible, st);   // 실패 원인 안내용
    // 후보 과목이 모자라 최소 학점을 못 채우는 경우(예: 졸업 직전 4학년): 가능한 최대 학점으로 낮춰 다시 찾는다
    let relaxed = null;
    if (!sr.picked.length && maxCredits > 0 && maxCredits < st.min_credits) {
      const sr2 = searchTop(eligible, { ...st, min_credits: maxCredits }, nAlt + 1);
      if (sr2.picked.length) { sr = sr2; relaxed = maxCredits; maxCredits = null; }
    }
    return { eligible, excluded, notices, n_plans: sr.nAll, n_ok: sr.nOk, picked: sr.picked, reqs: gp.reqs,
      have: gp.have, pool, truncated: sr.truncated, maxCredits, relaxed };
  }


  const api = { DAYS, PERIODS, WEIGHTS, PREF_WEIGHTS, TOPIC_KEYWORDS, KB, poolFor, makeStudent, autoCompleted,
    filterCourses, gradProgress, predict, planFeatures, topicsOf, parseCSV };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CurtEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
