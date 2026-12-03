'use strict';
/* ============================================================
 * 추천 성능 평가 도구
 *   실제 학생들이 짠 시간표(eval/students.csv, eval/student_courses.csv)를 읽고,
 *   같은 조건을 app.js의 추천 엔진에 넣어 "시스템이 얼마나 비슷하게 추천하는지"를 잰다.
 *   그리고 점수 가중치를 바꿔 가며 어떤 값이 학생들의 선택을 가장 잘 설명하는지 찾는다.
 * 이 파일은 app.js 다음에 불러온다(evaluate.html). 모든 계산은 브라우저 안에서만 한다.
 * ============================================================ */

const FEATS = ['core', 'grade', 'grad', 'link', 'cart'];
const FEAT_NAME = { core: '이수구분 중요도', grade: '권장 학년', grad: '졸업요건 기여', link: '후속 과목 연결', cart: '장바구니(관심)' };
const MODELED = ['전공필수', '졸업요건', '학년적합', '후속과목', '관심'];       // 점수 기준에 대응하는 이유
const E = (id) => document.getElementById(id);
const DAYSET = ['월', '화', '수', '목', '금'];
const round3 = (v) => Math.round(v * 1000) / 1000;
const pct = (v) => (Number.isFinite(v) ? (v * 100).toFixed(1) + '%' : '-');
const f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '-');
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);

let STUDENTS = [];     // 읽어 들인 학생들
let PREP = [];         // 학생별 후보와 점수 특징값
let LOG = [];          // 읽기 중 알림

/* ------------------------------ 입력 읽기 ------------------------------ */
async function fetchText(url) {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    return res.ok ? await res.text() : null;
  } catch { return null; }
}

function parseBlocked(text, log, sid) {
  const set = new Set();
  for (const part of (text || '').split(';').map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(월|화|수|목|금)\s*(\d{1,2})\s*-\s*(\d{1,2})$/);
    if (!m || +m[2] >= +m[3]) { log.push(`${sid}: 제외시간 "${part}"은 '월 9-10' 형식이 아니라서 무시했습니다.`); continue; }
    const k0 = (+m[2] * 60 - GRID.start) / GRID.slot, k1 = (+m[3] * 60 - GRID.start) / GRID.slot;
    for (let k = k0; k < k1; k++) set.add(slotKey(m[1], k));
  }
  return set;
}

function buildStudents(stuRows, courseRows) {
  const log = [], out = [];
  const byId = new Map();
  for (const r of courseRows) {
    const sid = (r['학생ID'] || '').trim(); if (!sid) continue;
    if (!byId.has(sid)) byId.set(sid, []);
    byId.get(sid).push({
      code: (r['과목코드'] || '').trim(), section: (r['분반'] || '').trim(),
      term: (r['학기'] || '').trim(),
      reasons: (r['선택이유'] || '').split(';').map((x) => x.trim()).filter(Boolean),
      memo: (r['이유메모'] || '').trim(),
    });
  }
  for (const r of stuRows) {
    const id = (r['학생ID'] || '').trim(); if (!id) continue;
    if ((r['동의여부'] || '').trim() !== '예' && (r['동의여부'] || '').trim() !== '예시') { log.push(`${id}: 동의여부가 '예'가 아니라서 분석에서 뺐습니다.`); continue; }
    const s = {
      id, program: (r['전공코드'] || '').trim(), admYear: Number(r['입학연도']), grade: Number(r['현재학년']),
      term: (r['수강학기'] || '').trim() || '2026-2', target: Number(r['목표학점']) || 15,
      completed: (r['이수과목'] || '').split(';').map((x) => x.trim()).filter(Boolean),
      blocked: parseBlocked(r['제외시간'], log, id), note: (r['비고'] || '').trim(),
      courses: byId.get(id) || [],
    };
    if (!DB.programs.some((p) => p.program_code === s.program)) { log.push(`${id}: 전공코드 ${s.program}가 전공구분 표에 없어서 뺐습니다.`); continue; }
    if (!Number.isFinite(s.admYear) || !Number.isFinite(s.grade)) { log.push(`${id}: 입학연도나 현재학년이 숫자가 아니라서 뺐습니다.`); continue; }
    if (!s.courses.length) { log.push(`${id}: 선택 과목이 없어서 뺐습니다.`); continue; }
    s.courses.forEach((c) => {
      if (c.term && c.term !== s.term) log.push(`${id}: ${c.code}의 학기(${c.term})가 수강학기(${s.term})와 다릅니다.`);
      if (!coursesByCode[c.code]) log.push(`${id}: 과목코드 ${c.code}가 전공과목 표에 없습니다(추천 대상 밖).`);
      c.reasons.forEach((x) => { if (!REASON_LIST.includes(x)) log.push(`${id}: ${c.code}의 이유 "${x}"는 이유 목록에 없습니다.`); });
    });
    out.push(s);
  }
  for (const sid of byId.keys()) if (!stuRows.some((r) => (r['학생ID'] || '').trim() === sid)) log.push(`${sid}: 선택 과목 표에만 있고 학생 표에는 없습니다.`);
  return { students: out, log };
}

let REASON_LIST = [...MODELED, '시간대', '교수', '친구', '난이도', '기타'];

/* ------------------------------ 후보와 특징값 ------------------------------ */
function prepare(s, useInterestAsCart) {
  const inp = { program: s.program, admYear: s.admYear, grade: s.grade, term: s.term, completed: s.completed, cart: new Set() };
  const chosen = new Map(s.courses.map((c) => [c.code, c]));
  if (useInterestAsCart) s.courses.forEach((c) => { if (c.reasons.includes('관심')) inp.cart.add(c.code); });
  const r = evaluate(inp);
  const done = new Set(s.completed);
  const pool = poolFor(s.program, s.admYear);
  const grad = gradProgress(inp, done, pool);
  const unlocks = {};
  DB.prereqs.forEach((p) => (unlocks[p.prereq_code] ||= []).push(p));
  const x = { inp, done, grad, unlocks, pool: new Set(pool.map((c) => c.course_code)) };
  const cands = [];
  for (const e of r.eligible) {
    if (!e.sections.length) continue;
    if (e.sections.every((sec) => hitsBlocked(sec, s.blocked))) continue;
    const f = {};
    FEATS.forEach((k) => { f[k] = SCORERS[k](e.course, x).v; });
    cands.push({ code: e.course.course_code, name: e.course.course_name, course: e.course, f, chosen: chosen.has(e.course.course_code) });
  }
  const candCodes = new Set(cands.map((c) => c.code));
  const eligibleCodes = new Set(r.eligible.map((e) => e.course.course_code));
  const status = {};
  for (const c of s.courses) {
    if (candCodes.has(c.code)) status[c.code] = '후보';
    else if (eligibleCodes.has(c.code)) status[c.code] = '시간 없음 또는 제외 시간과 겹침';
    else {
      const ex = r.excluded.find((q) => q.c.course_code === c.code);
      status[c.code] = ex ? `시스템이 제외: ${ex.reason}` : '추천 대상 밖(전공과목 표에 없거나 이 학번에 적용 안 됨)';
    }
  }
  return { s, cands, chosen, status };
}

/* ------------------------------ 순위와 지표 ------------------------------ */
function scoreOf(c, w) {
  let t = 0;
  for (const k of FEATS) if (w[k]) t += w[k] * c.f[k];
  return round3(t);
}
function rankOrder(cands, w) {
  return cands.map((c) => ({ c, sc: scoreOf(c, w) })).sort((a, b) => b.sc - a.sc || a.c.code.localeCompare(b.c.code));
}
function metrics(p, w) {
  const order = rankOrder(p.cands, w);
  const R = p.s.courses.length, n = order.length;
  const rankOf = new Map(order.map((o, i) => [o.c.code, i + 1]));
  const topCodes = (k) => new Set(order.slice(0, k).map((o) => o.c.code));
  const hit = (k) => { const t = topCodes(k); return p.s.courses.filter((c) => t.has(c.code)).length / R; };
  const ranks = p.s.courses.map((c) => rankOf.get(c.code)).filter(Boolean);
  const percentiles = ranks.map((r) => (n > 1 ? 1 - (r - 1) / (n - 1) : 1));
  return { R, n, inCand: ranks.length, hitR: hit(R), hit10: hit(10), hit20: hit(20), pctile: percentiles.length ? mean(percentiles) : 0, order, rankOf };
}
function avgMetrics(preps, w) {
  const ms = preps.map((p) => metrics(p, w));
  return { hitR: mean(ms.map((m) => m.hitR)), hit10: mean(ms.map((m) => m.hit10)), hit20: mean(ms.map((m) => m.hit20)), pctile: mean(ms.map((m) => m.pctile)), per: ms };
}
const objective = (a) => a.hitR + 0.01 * a.pctile;      // 적중률이 같을 때만 평균 백분위로 가른다

/* ------------------------------ 시간표 수준 비교 ------------------------------ */
function timetableCompare(s, w) {
  CONFIG.weights = { ...w };
  const inp = { program: s.program, admYear: s.admYear, grade: s.grade, term: s.term, completed: s.completed, cart: new Set() };
  const r = evaluate(inp);
  let gen;
  try {
    gen = buildTimetables(r.eligible, { target: s.target, grade: s.grade, blocked: s.blocked, pinned: new Map(), banned: new Set(), cart: new Set() });
  } catch (err) { return { error: String(err) }; }
  const actual = new Set(s.courses.map((c) => c.code));
  const plans = gen.solutions.map((t) => {
    const codes = t.picks.map((p) => p.e.course.course_code);
    const inter = codes.filter((c) => actual.has(c)).length;
    const uni = new Set([...codes, ...actual]).size;
    return { codes, overlap: inter, jaccard: uni ? inter / uni : 0, credits: t.credits };
  });
  return { plans, best: plans.length ? Math.max(...plans.map((p) => p.jaccard)) : 0, first: plans[0]?.jaccard ?? 0 };
}

/* ------------------------------ 사유 비교 ------------------------------ */
function systemFlags(c) {
  return {
    전공필수: c.course.category === '전공필수',
    졸업요건: c.f.grad > 0,
    학년적합: c.f.grade >= 0.8,
    후속과목: c.f.link > 0,
  };
}
function reasonAgreement(preps) {
  const rows = MODELED.slice(0, 4).map((k) => ({ k, stated: 0, statedYes: 0, notStated: 0, notStatedYes: 0 }));
  let onlyUnmodeled = 0, total = 0;
  for (const p of preps) {
    const byCode = new Map(p.cands.map((c) => [c.code, c]));
    for (const c of p.s.courses) {
      total++;
      if (!c.reasons.some((r) => MODELED.includes(r))) onlyUnmodeled++;
      const cand = byCode.get(c.code); if (!cand) continue;
      const fl = systemFlags(cand);
      for (const row of rows) {
        if (c.reasons.includes(row.k)) { row.stated++; if (fl[row.k]) row.statedYes++; }
        else { row.notStated++; if (fl[row.k]) row.notStatedYes++; }
      }
    }
  }
  return { rows, onlyUnmodeled, total, interest: preps.reduce((s, p) => s + p.s.courses.filter((c) => c.reasons.includes('관심')).length, 0) };
}
function reasonCounts(preps) {
  const cnt = {};
  preps.forEach((p) => p.s.courses.forEach((c) => c.reasons.forEach((r) => { cnt[r] = (cnt[r] || 0) + 1; })));
  return cnt;
}

/* ------------------------------ 가중치 찾기 ------------------------------ */
function compositions(total, parts) {
  const out = [];
  const rec = (left, i, cur) => {
    if (i === parts - 1) { out.push([...cur, left]); return; }
    for (let v = 0; v <= left; v++) rec(left - v, i + 1, [...cur, v]);
  };
  rec(total, 0, []);
  return out;
}
function gridSearch(preps, active, fixed, step) {
  const fixedSum = FEATS.filter((k) => !active.includes(k)).reduce((s, k) => s + (fixed[k] || 0), 0);
  const total = Math.round((1 - fixedSum) / step);
  const combos = compositions(total, active.length);
  const res = combos.map((c) => {
    const w = { ...fixed };
    active.forEach((k, i) => { w[k] = Math.round(c[i] * step * 1000) / 1000; });
    FEATS.forEach((k) => { if (w[k] === undefined) w[k] = 0; });
    const a = avgMetrics(preps, w);
    return { w, a, obj: objective(a) };
  });
  res.sort((x, y) => y.obj - x.obj);
  return res;
}
function bestSet(res) {
  const top = res[0].obj;
  const tied = res.filter((r) => r.obj >= top - 1e-9);
  const avgW = {}, minW = {}, maxW = {};
  FEATS.forEach((k) => {
    const vals = tied.map((r) => r.w[k]);
    avgW[k] = mean(vals); minW[k] = Math.min(...vals); maxW[k] = Math.max(...vals);
  });
  return { tiedCount: tied.length, avgW, minW, maxW, top: res[0] };
}
function logistic(preps, active) {
  const X = [], y = [];
  preps.forEach((p) => p.cands.forEach((c) => { X.push(active.map((k) => c.f[k])); y.push(c.chosen ? 1 : 0); }));
  if (!X.length || y.every((v) => v === 0) || y.every((v) => v === 1)) return null;
  const d = active.length; let w = Array(d).fill(0), b = Math.log((y.reduce((s, v) => s + v, 0) + 1) / (y.length - y.reduce((s, v) => s + v, 0) + 1));
  const lam = 0.01, lr = 0.8, n = X.length;
  for (let it = 0; it < 3000; it++) {
    const gw = Array(d).fill(0); let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b; for (let j = 0; j < d; j++) z += w[j] * X[i][j];
      const e = 1 / (1 + Math.exp(-z)) - y[i];
      for (let j = 0; j < d; j++) gw[j] += e * X[i][j];
      gb += e;
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / n + lam * w[j]);
    b -= lr * gb / n;
  }
  return Object.fromEntries(active.map((k, j) => [k, w[j]]));
}
function normalizePositive(coefs, active, fixed) {
  const fixedSum = FEATS.filter((k) => !active.includes(k)).reduce((s, k) => s + (fixed[k] || 0), 0);
  const pos = active.map((k) => Math.max(0, coefs[k]));
  const sum = pos.reduce((s, v) => s + v, 0);
  const w = { ...fixed };
  active.forEach((k, i) => { w[k] = sum > 0 ? (1 - fixedSum) * pos[i] / sum : (1 - fixedSum) / active.length; });
  FEATS.forEach((k) => { if (w[k] === undefined) w[k] = 0; });
  return w;
}
function perturb(w, k, delta) {
  const nw = { ...w };
  nw[k] = Math.max(0, Math.min(1, w[k] + delta));
  const rest = FEATS.filter((x) => x !== k), rs = rest.reduce((s, x) => s + w[x], 0), want = 1 - nw[k];
  rest.forEach((x) => { nw[x] = rs > 0 ? w[x] * want / rs : want / rest.length; });
  return nw;
}
function looCv(preps, active, fixed, step, current) {
  if (preps.length < 3) return null;
  const heldHit = [], curHit = [];
  preps.forEach((p, i) => {
    const train = preps.filter((_, j) => j !== i);
    const bs = bestSet(gridSearch(train, active, fixed, step));
    heldHit.push(metrics(p, bs.avgW).hitR);
    curHit.push(metrics(p, current).hitR);
  });
  return { tuned: mean(heldHit), current: mean(curHit) };
}

/* ------------------------------ 화면 ------------------------------ */
const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const esc2 = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wRow = (w) => FEATS.map((k) => f2(w[k]));
let LAST = null;

function readWeightInputs() {
  const w = {};
  FEATS.forEach((k) => { w[k] = Number(E('w_' + k).value) || 0; });
  return w;
}

async function loadData() {
  const mode = document.querySelector('input[name=src]:checked').value;
  let stuText, courseText;
  if (mode === 'example') {
    stuText = await fetchText('eval/students_example.csv'); courseText = await fetchText('eval/student_courses_example.csv');
  } else if (mode === 'real') {
    stuText = await fetchText('eval/students.csv'); courseText = await fetchText('eval/student_courses.csv');
    if (!stuText || !courseText) return { error: 'eval/students.csv 와 eval/student_courses.csv 를 찾지 못했습니다. 템플릿을 복사해서 채워 넣거나, "파일 선택"으로 직접 고르세요.' };
  } else if (mode === 'synthetic') {
    stuText = await fetchText('eval/synthetic/students_synthetic.csv'); courseText = await fetchText('eval/synthetic/student_courses_synthetic.csv');
    if (!stuText || !courseText) return { error: 'eval/synthetic 폴더의 합성 파일을 찾지 못했습니다. make_synthetic.py를 실행하세요.' };
  } else {
    const a = E('file_students').files[0], b = E('file_courses').files[0];
    if (!a || !b) return { error: '학생 파일과 선택 과목 파일을 모두 고르세요.' };
    stuText = await a.text(); courseText = await b.text();
  }
  if (!stuText || !courseText) return { error: '파일을 읽지 못했습니다.' };
  return { stuRows: parseCSV(stuText), courseRows: parseCSV(courseText) };
}

async function run() {
  const out = E('result'); out.innerHTML = '';
  const loaded = await loadData();
  if (loaded.error) { out.innerHTML = `<div class="note warn">${esc2(loaded.error)}</div>`; return; }
  const useCart = E('useCart').checked;
  const w = readWeightInputs();
  const wsum = FEATS.reduce((s, k) => s + w[k], 0);
  const built = buildStudents(loaded.stuRows, loaded.courseRows);
  STUDENTS = built.students; LOG = built.log;
  if (!STUDENTS.length) { out.innerHTML = `<div class="note warn">분석할 학생이 없습니다.</div>` + logHtml(); return; }
  const terms = new Set(STUDENTS.map((s) => s.term));
  PREP = STUDENTS.map((s) => prepare(s, useCart));
  const noSec = PREP.filter((p) => p.cands.length === 0).map((p) => p.s.id);
  if (noSec.length) LOG.push(`${noSec.join(', ')}: 이 학기(${[...terms].join(', ')})의 개설 강좌가 없어 후보가 비었습니다.`);
  const preps = PREP.filter((p) => p.cands.length);
  const cur = { ...CONFIG.weights };
  CONFIG.weights = { ...w };
  const am = avgMetrics(preps, w);
  const tt = preps.map((p) => timetableCompare(p.s, w));
  CONFIG.weights = cur;

  let html = '';
  if (Math.abs(wsum - 1) > 0.001) html += `<div class="note warn">입력한 가중치의 합이 ${wsum.toFixed(2)}입니다. 합이 1이 되도록 맞춰 주세요(점수 비교에는 영향이 없지만 보고서에는 합 1이 보기 좋습니다).</div>`;
  html += `<h2>1. 요약 <small>학생 ${preps.length}명, 가중치 ${wRow(w).join(' / ')}</small></h2>`;
  html += `<div class="cards">
    <div class="card2"><b>${pct(am.hitR)}</b><span>과목 적중률(학생이 고른 개수 R개 안에 드는 비율)</span></div>
    <div class="card2"><b>${pct(am.hit10)}</b><span>상위 10위 안에 든 비율</span></div>
    <div class="card2"><b>${pct(am.hit20)}</b><span>상위 20위 안에 든 비율</span></div>
    <div class="card2"><b>${pct(am.pctile)}</b><span>평균 순위 백분위(100%가 맨 위)</span></div>
    <div class="card2"><b>${pct(mean(tt.filter((t) => !t.error).map((t) => t.best)))}</b><span>시간표 겹침(Jaccard), 3안 중 가장 비슷한 안</span></div>
    <div class="card2"><b>${pct(mean(tt.filter((t) => !t.error).map((t) => t.first)))}</b><span>시간표 겹침, 1안(추천 점수형)</span></div>
  </div>
  <p class="hint">후보 = 이 학기에 개설되어 있고 규칙을 통과했으며 제외 시간에 걸리지 않는 과목입니다. 무작위로 고르면 적중률은 대략 (고른 과목 수 ÷ 후보 수)입니다. 학생 수가 적으면 우연히 좋거나 나쁠 수 있으니 숫자보다 "경향"으로 읽으세요.</p>`;

  html += `<h2>2. 학생별 결과</h2>` + table(
    ['학생', '전공/학번/학년', '고른 과목', '후보 수', '후보에 있음', '적중률(R)', '상위10', '평균 백분위', '시간표 겹침(최고/1안)'],
    preps.map((p, i) => {
      const m = am.per[i], t = tt[i];
      return [esc2(p.s.id), `${p.s.program} / ${p.s.admYear} / ${p.s.grade}학년`, m.R, m.n, `${m.inCand}/${m.R}`, pct(m.hitR), pct(m.hit10), pct(m.pctile),
        t.error ? '오류' : `${pct(t.best)} / ${pct(t.first)}`];
    }));

  html += `<h2>3. 과목별 결과 <small>시스템이 놓친 과목과 이유를 봅니다</small></h2>`;
  const courseRows = [];
  preps.forEach((p, i) => {
    const m = am.per[i];
    p.s.courses.forEach((c) => {
      const cand = p.cands.find((x) => x.code === c.code);
      const rk = m.rankOf.get(c.code);
      const fl = cand ? systemFlags(cand) : null;
      courseRows.push({ sid: p.s.id, code: c.code, name: (coursesByCode[c.code]?.[0]?.course_name) || '', rank: rk, n: m.n,
        score: cand ? scoreOf(cand, w) : null, status: p.status[c.code], reasons: c.reasons.join(';'), memo: c.memo,
        flags: fl ? Object.entries(fl).filter(([, v]) => v).map(([k]) => k).join(';') : '' });
    });
  });
  html += table(['학생', '과목', '순위/후보', '점수', '상태', '학생이 말한 이유', '시스템이 인식한 이유'],
    courseRows.map((r) => [esc2(r.sid), `${esc2(r.name)} <small>${esc2(r.code)}</small>`, r.rank ? `${r.rank}/${r.n}` : '-', r.score === null ? '-' : f2(r.score),
      r.status === '후보' ? '후보' : `<span class="bad">${esc2(r.status)}</span>`, esc2(r.reasons) || '-', esc2(r.flags) || '-']));

  const ra = reasonAgreement(preps), cnt = reasonCounts(preps);
  html += `<h2>4. 사유 비교 <small>학생이 말한 이유를 시스템이 알아보는가</small></h2>` + table(
    ['이유', '학생이 말한 횟수', '그중 시스템도 인식', '일치율(재현율)', '말하지 않았는데 시스템이 인식'],
    ra.rows.map((r) => [r.k, r.stated, r.statedYes, r.stated ? pct(r.statedYes / r.stated) : '-', r.notStatedYes]));
  html += `<p class="hint">"관심"은 시스템이 장바구니 입력으로만 알 수 있어 비교에서 뺐습니다(학생이 말한 횟수 ${ra.interest}회). 고른 ${ra.total}과목 중 <b>모델에 없는 이유만</b>(시간대, 교수, 친구, 난이도, 기타) 말한 과목은 ${ra.onlyUnmodeled}개(${pct(ra.onlyUnmodeled / ra.total)})입니다. 이 비율이 크면 현재 점수 기준만으로는 설명이 안 된다는 뜻입니다.</p>`;
  html += `<p class="hint">이유별 전체 횟수: ${Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc2(k)} ${v}`).join(', ') || '-'}</p>`;

  html += `<div class="note">가중치 찾기와 민감도 분석은 아래 버튼을 눌러 실행하세요.</div>`;
  LAST = { preps, w, courseRows, am };
  out.innerHTML = html + logHtml();
  E('actions').hidden = false;
}
function logHtml() {
  return LOG.length ? `<details open class="note"><summary>읽는 중 알림 ${LOG.length}건</summary><ul>${LOG.map((l) => `<li>${esc2(l)}</li>`).join('')}</ul></details>` : '';
}

function activeFeats() {
  return FEATS.filter((k) => E('a_' + k).checked);
}
function runSearch() {
  if (!LAST) return;
  const { preps, w } = LAST;
  const active = activeFeats();
  if (active.length < 2) { E('searchOut').innerHTML = '<div class="note warn">탐색할 기준을 2개 이상 고르세요.</div>'; return; }
  const step = Number(E('step').value);
  const fixed = {}; FEATS.filter((k) => !active.includes(k)).forEach((k) => { fixed[k] = w[k]; });
  const res = gridSearch(preps, active, fixed, step);
  const bs = bestSet(res);
  const curA = avgMetrics(preps, w);
  const lr = logistic(preps, active);
  const lw = lr ? normalizePositive(lr, active, fixed) : null;
  const lrA = lw ? avgMetrics(preps, lw) : null;
  const cv = looCv(preps, active, fixed, step, w);
  let h = `<h2>5. 가중치 찾기</h2>`;
  h += table(['기준', '현재(입력값)', '격자 탐색 평균', '격자 탐색 범위(최고 점수 조합 안에서)', '로지스틱 회귀(정규화)'],
    FEATS.map((k) => [FEAT_NAME[k] + (active.includes(k) ? '' : ' <small>(고정)</small>'), f2(w[k]), f2(bs.avgW[k]), `${f2(bs.minW[k])} ~ ${f2(bs.maxW[k])}`, lw ? f2(lw[k]) : '-']));
  h += table(['가중치', '적중률(R)', '상위10', '평균 백분위'], [
    ['현재(입력값)', pct(curA.hitR), pct(curA.hit10), pct(curA.pctile)],
    ['격자 탐색 평균', pct(avgMetrics(preps, bs.avgW).hitR), pct(avgMetrics(preps, bs.avgW).hit10), pct(avgMetrics(preps, bs.avgW).pctile)],
    ['격자 탐색 1위 조합 ' + wRow(bs.top.w).join('/'), pct(bs.top.a.hitR), pct(bs.top.a.hit10), pct(bs.top.a.pctile)],
    ['로지스틱 회귀', lrA ? pct(lrA.hitR) : '-', lrA ? pct(lrA.hit10) : '-', lrA ? pct(lrA.pctile) : '-'],
  ]);
  h += `<p class="hint">격자 탐색은 가중치를 ${step} 단위로 모두 바꿔 보며 적중률이 가장 높은 조합을 찾은 것입니다(조합 ${res.length}개 시험). 최고 점수를 낸 조합이 <b>${bs.tiedCount}개</b>라서 한 값으로 못 박기보다 "범위"를 함께 보는 것이 안전합니다.`;
  if (cv) h += ` 한 명씩 빼고 찾은 가중치로 그 학생을 맞혀 본 결과(교차검증)는 <b>${pct(cv.tuned)}</b>이고, 현재 가중치는 <b>${pct(cv.current)}</b>입니다. 교차검증 점수가 현재보다 높아야 "새 가중치가 정말 더 낫다"고 말할 수 있습니다.`;
  else h += ' 학생이 3명 미만이라 교차검증은 생략했습니다.';
  h += `</p>`;
  const base = bs.avgW;
  const sens = [];
  FEATS.forEach((k) => [-0.05, 0.05].forEach((d) => {
    const nw = perturb(base, k, d), a = avgMetrics(preps, nw), b0 = avgMetrics(preps, base);
    sens.push([FEAT_NAME[k], (d > 0 ? '+' : '') + d.toFixed(2), wRow(nw).join(' / '), pct(a.hitR), (a.hitR - b0.hitR >= 0 ? '+' : '') + ((a.hitR - b0.hitR) * 100).toFixed(1) + '%p', pct(a.pctile)]);
  }));
  h += `<h2>6. 민감도 분석 <small>격자 탐색 평균 가중치 기준</small></h2>` + table(['흔든 기준', '변화', '가중치(5개)', '적중률', '변화', '평균 백분위'], sens);
  h += `<p class="hint">가중치를 0.05씩 바꿨을 때 적중률이 많이 변하는 기준이 <b>결과에 크게 영향을 주는(중요한)</b> 기준입니다. 거의 변하지 않으면 지금 데이터로는 그 기준의 값을 정하기 어렵다는 뜻입니다.</p>`;
  E('searchOut').innerHTML = h;
  LAST.search = { bs, lw, w, active };
}

function download(name, text) {
  const blob = new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
}
const csvCell = (v) => { v = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
function downloadCourses() {
  if (!LAST) return;
  const head = ['학생ID', '과목코드', '과목명', '후보순위', '후보수', '점수', '상태', '학생이 말한 이유', '이유메모', '시스템이 인식한 이유'];
  const lines = [head.join(',')].concat(LAST.courseRows.map((r) => [r.sid, r.code, r.name, r.rank ?? '', r.n, r.score ?? '', r.status, r.reasons, r.memo, r.flags].map(csvCell).join(',')));
  download('평가결과_과목별.csv', lines.join('\r\n') + '\r\n');
}
function downloadWeights() {
  if (!LAST || !LAST.search) { alert('먼저 "가중치 찾기"를 실행하세요.'); return; }
  const { bs, lw, w } = LAST.search;
  const head = ['기준', '현재(입력값)', '격자 탐색 평균', '격자 최소', '격자 최대', '로지스틱 회귀'];
  const lines = [head.join(',')].concat(FEATS.map((k) => [FEAT_NAME[k], w[k], round3(bs.avgW[k]), bs.minW[k], bs.maxW[k], lw ? round3(lw[k]) : ''].map(csvCell).join(',')));
  download('평가결과_가중치.csv', lines.join('\r\n') + '\r\n');
}

let INIT_DONE = false;
function init2() {
  if (INIT_DONE) return;
  INIT_DONE = true;
  const cw = CONFIG.weights;
  FEATS.forEach((k) => { E('w_' + k).value = cw[k]; });
  E('run').addEventListener('click', run);
  E('search').addEventListener('click', runSearch);
  E('dlCourses').addEventListener('click', downloadCourses);
  E('dlWeights').addEventListener('click', downloadWeights);
  if (new URLSearchParams(location.search).get('auto') === '1') run();
}
window.initUI = init2;     // app.js 가 데이터를 다 읽은 뒤 부른다
if (window.__dataReady) init2();
