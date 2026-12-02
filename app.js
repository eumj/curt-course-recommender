'use strict';

/* ============================================================
 * 지식 기반(제약 기반) 추천 엔진
 *   ① 지식 베이스   CSV(과목·졸업요건·선수과목·타과인정·인정한도·동일과목) → DB
 *   ② 요구사항     학과·입학연도·학년·이수 과목·목표 학점·제외 시간·고정·장바구니 (ui.js 입력)
 *   ③ 매칭         evaluate()        필터링(반드시 지킬 규칙) + 점수화(우리가 정한 판단 기준)
 *                  buildTimetables() 조건을 지키는 조합을 모두 찾아 목표별 최적안 3개 선택
 *   ④ 설명         추천 이유·제외 이유·실패 원인 문구
 *
 * 설정 — 가중치는 임의 확정값이 아니라 "초기값"이다.
 * 지도교수 검토와 테스트 결과(AHP 설문, 민감도 분석 등)에 따라 이 표만 수정하면 된다.
 * ============================================================ */
const CONFIG = {
  // 각 점수 모듈은 0~1 점수를 내고, 최종 점수 = Σ 가중치 × 모듈 점수. 합이 1이 되게 둔다.
  // 새 추천 방식(콘텐츠 기반, 협업필터링 등)은 SCORERS에 함수 하나, 여기에 가중치 한 줄을 더하면 된다.
  weights: {
    core: 0.30,    // 이수구분 중요도 (전공필수 > 학문의기초 > 전공선택)
    grade: 0.20,   // 권장 학년 적합성
    grad: 0.25,    // 졸업요건 기여 (아직 학점이 남은 요건을 채우는가)
    link: 0.15,    // 후속 과목 연결성 (다른 과목의 선수과목인가)
    cart: 0.10,    // 장바구니 (학생이 관심 표시. 1안은 장바구니 과목을 먼저 넣는다)
  },
  // 졸업요건의 '요건구분' -> 어떤 이수구분의 학점으로 이수 학점을 계산하는지.
  // null 은 모든 이수구분 합계. 여기에 없는 요건구분은 필요 학점만 보여 주고 이수 학점은 계산하지 않는다.
  reqTypes: {
    '총이수학점': null,
    '전공필수학점': ['전공필수'],
    '전공선택학점': ['전공선택'],
    '전공학점': ['전공필수', '전공선택'],
    '학문의기초학점': ['학문의기초'],
    '교양학점': ['교양'],
  },
  creditSlack: 3,       // 목표 학점보다 이만큼 적은 안까지 허용 (목표 15 → 12~15학점)
  maxCandidates: 24,    // 시간표 조합에 쓰는 (고정 과목 외) 후보 과목 수. 점수 높은 순으로 자른다
  maxLeaves: 300000,    // 조합 탐색 상한 (넘으면 안내 문구를 띄우고 그때까지 찾은 조합 중에서 고른다)
};

// 목표별 시간표 안. key가 큰 조합이 그 안의 최적안이다 (배열은 앞 원소부터 비교).
const PROFILES = [
  { name: '추천 점수형', desc: '장바구니 과목을 먼저 넣고, 추천 점수 합이 가장 높은 조합',
    key: (t) => [t.cartCount, t.score, t.credits] },
  { name: '공강형', desc: '등교하는 요일 수가 가장 적은 조합',
    key: (t) => [-t.days, t.cartCount, t.score] },
  { name: '졸업 집중형', desc: '졸업요건(특히 전공필수)을 가장 많이 채우는 조합',
    key: (t) => [t.grad, t.cartCount, t.score] },
];

const DAYS = ['월', '화', '수', '목', '금'];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fmt = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

const DB = {
  programs: [], courses: [], prereqs: [], sections: [], sources: [],
  graduation: [], recognitions: [], limits: [],      // 졸업요건, 타과 인정, 인정 한도 (없어도 동작)
  equivalents: [],                                    // 동일과목 (없어도 동작)
};
let coursesByCode = {};          // 과목코드 -> [행...] (학번 범위별로 행이 여러 개일 수 있음)
let sectionsIndex = {};          // "학기|과목코드" -> [{id, meetings:[{day,s,e}]}]
let equivGroup = {};             // 과목코드 -> 동일과목 묶음 대표코드 (묶음 안에서는 하나만 인정)
const eqKey = (code) => equivGroup[code] || code;

// 데이터 폴더. 주소 끝에 ?data=sample 은 예전 예시 데이터(data_sample),
// ?data=kb 는 지식 기반 모델 시연용 가상 데이터(data_kb)로 실행한다.
const DATA_DIR = { sample: 'data_sample', kb: 'data_kb' }[new URLSearchParams(location.search).get('data')] || 'data';

/* ------------------------------ CSV ------------------------------ */
function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = ''; rows.push(row); row = [];
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  const clean = rows.filter((r) => r.some((x) => x.trim() !== ''));
  const [head, ...body] = clean;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

/* CSV의 한국어 열 이름 -> 코드 내부에서 쓰는 이름.
 * CSV 열 이름을 바꾸면 여기만 같이 고치면 된다. */
const HEADER_MAP = {
  '전공코드': 'program', '전공명': 'program_name', '소속': 'unit', '상태': 'status',
  '과목코드': 'course_code', '과목명': 'course_name', '학점': 'credits', '교과구분': 'category',
  '권장학년': 'recommended_year', '개설학기': 'offered_term',
  '적용시작입학연도': 'applies_from_year', '적용종료입학연도': 'applies_to_year',
  '출처번호': 'source_id', '확인상태': 'status', '비고': 'note',
  '선수과목코드': 'prereq_code', '구분': 'type',
  '학기': 'term', '분반': 'section',
  '요일1': 'day1', '시작시각1': 'start1', '종료시각1': 'end1',
  '요일2': 'day2', '시작시각2': 'start2', '종료시각2': 'end2',
  // 예전 양식(수업 시간마다 한 행)도 읽을 수 있게 남겨 둔다
  '요일': 'day1', '시작시각': 'start1', '종료시각': 'end1',
  '자료명': 'title', '자료유형': 'type', '위치': 'location', '기준일': 'base_date',
  '적용대상': 'applies_to', '검토자': 'checked_by',
  '요건구분': 'req_type', '필요학점': 'req_credits',                          // graduation.csv
  '인정전공코드': 'recog_program', '인정구분': 'recog_category',                // recognitions.csv
  '그룹코드': 'group_code', '그룹명': 'group_name', '최대인정학점': 'max_credits', // limits.csv
  '인정그룹': 'group_code',                                                    // courses.csv 의 선택 열
  '동일과목코드': 'equiv_code',                                                // equivalents.csv
};

// 이 파일들은 없어도(404) 빈 표로 취급한다. 예전 data 폴더도 그대로 동작하게 하기 위함.
const OPTIONAL_FILES = new Set(['graduation', 'recognitions', 'limits', 'equivalents']);

async function loadCSV(name) {
  // 시트에서 새로 내려받은 CSV가 바로 반영되도록 브라우저 캐시를 쓰지 않는다
  const res = await fetch(`${DATA_DIR}/${name}.csv`, { cache: 'no-store' });
  if (!res.ok) {
    if (OPTIONAL_FILES.has(name) && res.status === 404) return [];
    throw new Error(`${name}.csv 를 불러오지 못했습니다 (${res.status})`);
  }
  const rows = parseCSV(await res.text());
  const renamed = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [HEADER_MAP[k] ?? k, v])));

  // 필수 열이 빠졌으면 어느 파일의 어떤 열인지 알려 준다 (열 이름 오타·삭제 방지)
  if (renamed.length) {
    // 같은 내부 이름에 한글 이름이 둘인 경우(status, type)는 파일에 맞는 쪽을 보여 준다
    const prefer = { status: name === 'programs' ? '상태' : '확인상태', type: name === 'sources' ? '자료유형' : '구분' };
    const koName = (k) => prefer[k] ?? Object.keys(HEADER_MAP).find((h) => HEADER_MAP[h] === k) ?? k;
    const missing = (REQUIRED_COLUMNS[name] || []).filter((k) => !(k in renamed[0]));
    if (missing.length) throw new Error(`${name}.csv 에 열이 없습니다: ${missing.map(koName).join(', ')} (첫 줄 열 이름을 확인하세요)`);
  }

  // programs.csv 는 '전공코드'가 program_code 역할이라 별도 이름을 맞춰 준다
  if (name === 'programs') renamed.forEach((r) => { r.program_code = r.program; });

  // 구글 시트에서 내려받으면 서식이 바뀌는 경우가 있어 값을 보정한다
  if (name === 'sections') renamed.forEach((r) => {
    r.term = normTerm(r.term); r.section = normSection(r.section);
    for (const k of ['start1', 'end1', 'start2', 'end2']) if (k in r) r[k] = normTime(r[k]);
  });
  return renamed;
}

const REQUIRED_COLUMNS = {
  programs: ['program', 'program_name', 'status'],
  courses: ['course_code', 'course_name', 'credits', 'program', 'category', 'recommended_year',
    'offered_term', 'applies_from_year', 'applies_to_year', 'source_id', 'status'],
  prerequisites: ['course_code', 'prereq_code', 'type'],
  sections: ['term', 'course_code', 'section', 'day1', 'start1', 'end1'],   // 요일2·시각2는 주 2회 수업일 때만
  sources: ['source_id', 'base_date'],
  graduation: ['program', 'applies_from_year', 'applies_to_year', 'req_type', 'req_credits'],
  recognitions: ['course_code', 'recog_program', 'recog_category', 'applies_from_year', 'applies_to_year'],
  limits: ['group_code', 'program', 'applies_from_year', 'applies_to_year', 'max_credits'],
  equivalents: ['course_code', 'equiv_code'],
};

/* ---- 구글 시트/엑셀 서식 보정 ---- */
// "9:00", "9:00:00", "9:00 AM" -> "09:00"
function normTime(v) {
  const m = String(v).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if (!m) return v;
  let h = Number(m[1]);
  if (m[3]) h = (h % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0);
  return String(h).padStart(2, '0') + ':' + m[2];
}
// "2027-1" 이 날짜로 바뀐 "2027-01-01", "2027. 2. 1" 등 -> "2027-1", "2027-2"
function normTerm(v) {
  const s = String(v).trim();
  const m = s.match(/^(\d{4})[-./]\s*0?([12])[-./]\s*0?1\.?$/);
  return m ? `${m[1]}-${m[2]}` : s;
}
// "1" -> "01"
function normSection(v) {
  return /^\d$/.test(String(v).trim()) ? '0' + String(v).trim() : String(v).trim();
}

/* ------------------------------ 초기화 ------------------------------ */
async function init() {
  try {
    const [programs, courses, prereqs, sections, sources, graduation, recognitions, limits, equivalents] = await Promise.all(
      ['programs', 'courses', 'prerequisites', 'sections', 'sources', 'graduation', 'recognitions', 'limits', 'equivalents'].map(loadCSV));
    Object.assign(DB, { programs, courses, prereqs, sections, sources, graduation, recognitions, limits, equivalents });
  } catch (err) {
    const box = $('load-error');
    box.hidden = false;
    box.innerHTML = `데이터를 불러오지 못했습니다: ${esc(err.message)}<br>
      index.html 을 더블클릭해서 열지 말고, 이 폴더에서 <code>python -m http.server 8000</code> 실행 후
      <code>http://localhost:8000</code> 으로 접속하세요.`;
    return;
  }
  DB.courses.forEach((c) => {
    c.credits = Number(c.credits);
    c.recommended_year = Number(c.recommended_year);
    c.applies_from_year = Number(c.applies_from_year);
    c.applies_to_year = Number(c.applies_to_year);
  });
  for (const r of [...DB.graduation, ...DB.recognitions, ...DB.limits]) {
    r.applies_from_year = Number(r.applies_from_year);
    r.applies_to_year = Number(r.applies_to_year);
    if ('req_credits' in r) r.req_credits = Number(r.req_credits);
    if ('max_credits' in r) r.max_credits = Number(r.max_credits);
  }
  // 같은 과목코드가 입학연도 범위를 달리해 여러 행일 수 있다 (예: 학번에 따라 전공필수/전공선택이 다른 과목)
  coursesByCode = {};
  DB.courses.forEach((c) => (coursesByCode[c.course_code] ||= []).push(c));
  buildEquivGroups();
  renderDataWarnings([...validateCourses(), ...validateRules(), ...buildSectionsIndex()]);

  if (DB.courses.some((c) => c.status === '예시') || DB.sources.some((s) => s.status === '예시')) {
    $('banner-sample').hidden = false;
  }
  window.__dataReady = true;
  window.initUI?.();                    // 화면(ui.js)은 데이터가 준비된 뒤에 시작한다
}

// 한 행 = 한 분반. 요일1·시각1, (주 2회면) 요일2·시각2 가 그 분반의 수업 시간이 된다.
function buildSectionsIndex() {
  sectionsIndex = {};
  const warnings = [];
  DB.sections.forEach((r, i) => {
    const where = `sections.csv ${i + 2}행(${r.course_code} ${r.section}분반)`;
    if (!coursesByCode[r.course_code]) {
      warnings.push(`${where}: 전공과목(courses) 탭에 없는 과목코드라 추천에 쓰이지 않습니다.`);
    }
    const meetings = [];
    let bad = false;   // 한 칸이라도 이상하면 그 분반 행 전체를 뺀다 (일부 시간만 남으면 시간표가 틀려지므로)
    for (const n of ['1', '2']) {
      const day = r['day' + n] || '', start = r['start' + n] || '', end = r['end' + n] || '';
      if (!day && !start && !end) continue;                       // 비어 있음(주 1회 수업의 2번째 칸)
      if (!DAYS.includes(day) || !/^\d\d:\d\d$/.test(start) || !/^\d\d:\d\d$/.test(end)) {
        warnings.push(`${where}: 요일${n}·시작시각${n}·종료시각${n} 값을 확인하세요 (${day} ${start}~${end}).`); bad = true; continue;
      }
      if (toMin(start) >= toMin(end)) { warnings.push(`${where}: 시작시각${n}이 종료시각${n}보다 빠르지 않습니다.`); bad = true; continue; }
      meetings.push({ day, s: toMin(start), e: toMin(end) });
    }
    if (bad || !meetings.length) return;
    const list = (sectionsIndex[`${r.term}|${r.course_code}`] ||= []);
    let sec = list.find((s) => s.id === r.section);
    if (!sec) { sec = { id: r.section, meetings: [] }; list.push(sec); }
    sec.meetings.push(...meetings);
  });
  return warnings.map((w) => w + ' (이 행은 시간표에서 빠집니다)');
}

// 같은 과목코드의 행끼리 입학연도 범위가 겹치면 같은 학번에게 그 과목이 두 번 나온다.
// 범위가 서로 겹치지 않는 중복(학번별로 다른 규정)은 정상이다.
function validateCourses() {
  const warnings = [];
  for (const [code, rows] of Object.entries(coursesByCode)) {
    rows.forEach((c) => {
      if (c.applies_from_year > c.applies_to_year) {
        warnings.push(`courses.csv ${code}: 적용시작입학연도(${c.applies_from_year})가 적용종료입학연도(${c.applies_to_year})보다 큽니다.`);
      }
    });
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        const a = rows[i], b = rows[j];
        if (a.applies_from_year <= b.applies_to_year && b.applies_from_year <= a.applies_to_year) {
          warnings.push(`courses.csv ${code}: 입학연도 범위가 겹치는 행이 있습니다 (${a.applies_from_year}~${a.applies_to_year}, ${b.applies_from_year}~${b.applies_to_year}). 같은 학번에게 이 과목이 두 번 나옵니다.`);
        }
      }
    }
  }
  return warnings;
}

// 같은 키의 행끼리 입학연도 범위가 겹치는 쌍을 찾아 경고 문구로 돌려준다
function overlapWarnings(rows, keyOf, label, effect) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i];
    if (a.applies_from_year > a.applies_to_year) {
      out.push(`${label} ${keyOf(a)}: 적용시작입학연도(${a.applies_from_year})가 적용종료입학연도(${a.applies_to_year})보다 큽니다.`);
    }
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j];
      if (keyOf(a) === keyOf(b) && a.applies_from_year <= b.applies_to_year && b.applies_from_year <= a.applies_to_year) {
        out.push(`${label} ${keyOf(a)}: 입학연도 범위가 겹치는 행이 있습니다 (${a.applies_from_year}~${a.applies_to_year}, ${b.applies_from_year}~${b.applies_to_year}). ${effect}`);
      }
    }
  }
  return out;
}

// 졸업요건·타과 인정·인정 한도 데이터 점검
function validateRules() {
  const warnings = [];
  const programCodes = new Set(DB.programs.map((p) => p.program_code));
  const limitGroups = new Set(DB.limits.map((l) => l.group_code));

  warnings.push(...overlapWarnings(DB.graduation, (g) => `${g.program}/${g.req_type}`, 'graduation.csv',
    '같은 학번에 요건이 두 번 계산됩니다.'));
  DB.graduation.forEach((g) => {
    if (!(g.req_type in CONFIG.reqTypes)) {
      warnings.push(`graduation.csv ${g.program}/${g.req_type}: 이수 학점을 계산하지 않는 요건구분입니다. 필요 학점만 표시됩니다 (계산 대상: ${Object.keys(CONFIG.reqTypes).join(', ')}).`);
    }
    if (!Number.isFinite(g.req_credits)) warnings.push(`graduation.csv ${g.program}/${g.req_type}: 필요학점이 숫자가 아닙니다.`);
  });

  warnings.push(...overlapWarnings(DB.recognitions, (r) => `${r.course_code}→${r.recog_program}`, 'recognitions.csv',
    '같은 학번에게 같은 과목이 두 번 나올 수 있습니다.'));
  DB.recognitions.forEach((r) => {
    if (!coursesByCode[r.course_code]) warnings.push(`recognitions.csv ${r.course_code}: 전공과목(courses) 탭에 없는 과목코드입니다. 인정이 적용되지 않습니다.`);
    if (!programCodes.has(r.recog_program)) warnings.push(`recognitions.csv ${r.course_code}: 인정전공코드 ${r.recog_program}가 전공구분(programs) 탭에 없습니다.`);
  });

  warnings.push(...overlapWarnings(DB.limits, (l) => `${l.group_code}/${l.program}`, 'limits.csv',
    '같은 학번에 한도가 두 번 적용됩니다.'));
  DB.limits.forEach((l) => {
    if (!Number.isFinite(l.max_credits) || l.max_credits <= 0) warnings.push(`limits.csv ${l.group_code}: 최대인정학점이 0보다 큰 숫자가 아닙니다.`);
  });
  DB.courses.filter((c) => c.group_code && !limitGroups.has(c.group_code)).forEach((c) => {
    warnings.push(`courses.csv ${c.course_code}: 인정그룹 ${c.group_code}가 인정한도(limits) 탭에 없습니다. 한도가 적용되지 않습니다.`);
  });
  DB.prereqs.forEach((p) => {
    for (const code of [p.course_code, p.prereq_code]) {
      if (!coursesByCode[code]) warnings.push(`prerequisites.csv ${code}: 전공과목(courses) 탭에 없는 과목코드입니다.`);
    }
  });
  DB.equivalents.forEach((e) => {
    for (const code of [e.course_code, e.equiv_code]) {
      if (!coursesByCode[code]) warnings.push(`equivalents.csv ${code}: 전공과목(courses) 탭에 없는 과목코드입니다.`);
    }
  });
  return warnings;
}

// 동일과목(이름·내용이 같아 하나만 인정되는 과목) 묶음. A=B, B=C 이면 A·B·C가 한 묶음이다.
function buildEquivGroups() {
  const parent = {};
  const find = (x) => (parent[x] === undefined || parent[x] === x ? (parent[x] = x) : (parent[x] = find(parent[x])));
  DB.equivalents.forEach((e) => {
    if (!e.course_code || !e.equiv_code) return;
    const a = find(e.course_code), b = find(e.equiv_code);
    if (a !== b) parent[a < b ? b : a] = a < b ? a : b;
  });
  equivGroup = {};
  for (const code of Object.keys(parent)) equivGroup[code] = find(code);
}

function renderDataWarnings(warnings) {
  const box = $('data-warn');
  box.hidden = !warnings.length;
  box.innerHTML = warnings.length ? '<b>데이터에 확인이 필요한 행이 있습니다</b><br>' +
    warnings.slice(0, 8).map(esc).join('<br>') + (warnings.length > 8 ? `<br>… 외 ${warnings.length - 8}건` : '') : '';
}

// 선택한 전공·입학연도에 해당하는 과목 목록.
// 자기 전공과 공통(COMMON) 과목에 더해, 타과인정(recognitions) 표에 있는 타과 과목을
// "인정구분"으로 바꾼 복사본(recognized_from 표시)으로 포함한다.
function poolFor(program, admYear) {
  const inRange = (r) => r.applies_from_year <= admYear && admYear <= r.applies_to_year;
  const own = DB.courses.filter((c) => (c.program === program || c.program === 'COMMON') && inRange(c));
  const seen = new Set(own.map((c) => c.course_code));
  const recognized = [];
  for (const r of DB.recognitions) {
    if (r.recog_program !== program || !inRange(r) || seen.has(r.course_code)) continue;
    const c = (coursesByCode[r.course_code] || []).find(inRange);   // 이 학번에게 적용되는 원래 과목 행
    if (!c) continue;
    seen.add(r.course_code);
    recognized.push({ ...c, category: r.recog_category || '전공선택', recognized_from: c.program, recog_status: r.status });
  }
  return [...own, ...recognized];
}

/* ------------------------------ 점수 모듈 (우리가 정한 판단 기준) ------------------------------
 * 모든 모듈은 같은 모양: (과목, x) → { v: 0~1 점수, why: 추천 이유(선택), warn: 주의 문구(선택) }
 * x = { inp, done, pool, grad, unlocks } */
const SCORERS = {
  // 이수구분 중요도
  core(c) {
    const v = { '전공필수': 1, '학문의기초': 0.6, '전공선택': 0.3 }[c.category] ?? 0.1;
    return { v, why: c.category === '전공필수' ? '전공필수 과목' : c.category === '학문의기초' ? '학문의기초 과목' : null };
  },
  // 권장 학년 적합성: 같은 학년 > 지난 학년(밀린 과목) > 다음 학년 > 그 밖
  grade(c, x) {
    const g = x.inp.grade, y = c.recommended_year;
    if (!y) return { v: 0.5 };
    if (y === g) return { v: 1, why: `권장 학년(${y}학년)과 일치` };
    if (y < g) return { v: 0.8, why: `${y}학년 권장 과목 (아직 미이수)` };
    if (y === g + 1) return { v: 0.4, why: `권장 학년(${y}학년)보다 한 학년 먼저` };
    return { v: 0.1, warn: `권장 학년은 ${y}학년` };
  },
  // 졸업요건 기여: 아직 학점이 남은 요건을 채우는가 (인정 한도가 찼으면 0)
  grad(c, x) {
    const needed = x.grad.reqs.find((g) => g.left > 0 && g.cats && g.cats.includes(c.category));
    const lim = c.group_code && c.category === '전공선택' ? x.grad.limitByGroup[c.group_code] : null;
    const capLeft = lim ? lim.max_credits - (x.grad.groupUsed[c.group_code] || 0) : Infinity;
    const limName = lim ? (lim.group_name || lim.group_code) : '';
    if (lim && capLeft <= 0) {
      return { v: 0, warn: `인정 한도(${limName} 최대 ${lim.max_credits}학점)를 이미 채워 전공선택으로 인정되지 않을 수 있음` };
    }
    if (!needed) return { v: 0 };
    const warn = lim && capLeft < c.credits ? `인정 한도(${limName})가 ${capLeft}학점 남아 일부만 인정될 수 있음` : null;
    return { v: 1, why: `졸업요건: ${needed.req_type} ${needed.left}학점 남음`, warn };
  },
  // 후속 과목 연결성: 이 과목을 들으면 열리는 과목 (필수 1, 권장 0.5, 2 이상이면 만점)
  link(c, x) {
    const next = (x.unlocks[c.course_code] || []).filter((p) => x.pool.has(p.course_code) && !x.done.has(p.course_code));
    if (!next.length) return { v: 0 };
    const v = next.reduce((s, p) => s + (p.type === '필수' ? 1 : 0.5), 0);
    return { v: Math.min(1, v / 2), why: `후속 과목 ${next.length}개의 선수과목` };
  },
  // 장바구니
  cart(c, x) {
    return x.inp.cart && x.inp.cart.has(c.course_code) ? { v: 1, why: '장바구니에 담은 과목' } : { v: 0 };
  },
};

/* ------------------------------ 1단계: 필수 규칙 필터링 + 점수화 ------------------------------ */
function evaluate(inp) {
  const semester = inp.term.split('-')[1] + '학기';
  const done = new Set(inp.completed);
  const doneGroups = new Map([...done].filter((c) => equivGroup[c]).map((c) => [equivGroup[c], c]));
  const unlocks = {};
  DB.prereqs.forEach((p) => (unlocks[p.prereq_code] ||= []).push(p));

  const pool = poolFor(inp.program, inp.admYear);
  const grad = gradProgress(inp, done, pool);
  const progName = (code) => DB.programs.find((p) => p.program_code === code)?.program_name ?? code;
  const x = { inp, done, grad, unlocks, pool: new Set(pool.map((c) => c.course_code)) };

  const eligible = [], excluded = [];
  for (const c of pool) {
    // 규칙 1: 이미 이수한 과목은 제외
    if (done.has(c.course_code)) { excluded.push({ c, reason: '이미 이수함' }); continue; }

    // 규칙 2: 동일과목을 이미 이수했으면 제외 (둘 중 하나만 인정)
    const twin = doneGroups.get(equivGroup[c.course_code]);
    if (twin) { excluded.push({ c, reason: `동일과목(${nameOf(twin, inp.admYear)}, ${twin}) 이수함` }); continue; }

    // 규칙 3: 필수 선수과목 미충족 시 제외
    const pre = DB.prereqs.filter((p) => p.course_code === c.course_code);
    const missingReq = pre.filter((p) => p.type === '필수' && !done.has(p.prereq_code));
    if (missingReq.length) {
      excluded.push({ c, reason: '선수과목 미충족: ' + missingReq.map((p) => nameOf(p.prereq_code, inp.admYear)).join(', ') });
      continue;
    }

    // 규칙 4: 개설 학기가 "확인된" 경우에만 학기 불일치로 제외 (실제 개설 여부는 sections로 판단)
    const confirmedTerm = c.offered_term === '1학기' || c.offered_term === '2학기';
    if (confirmedTerm && c.offered_term !== semester) {
      excluded.push({ c, reason: `${c.offered_term}에만 개설되는 과목` }); continue;
    }
    // 규칙 5(제외 시간)는 학생이 시간표 화면에서 바꾸는 값이라 buildTimetables에서 적용한다.

    // 점수화: Σ 가중치 × 모듈 점수
    const reasons = [], warnings = [];
    let score = 0;
    for (const [key, fn] of Object.entries(SCORERS)) {
      const w = CONFIG.weights[key] || 0;
      if (!w) continue;
      const r = fn(c, x);
      score += w * r.v;
      if (r.why) (key === 'cart' ? reasons.unshift(r.why) : reasons.push(r.why));
      if (r.warn) warnings.push(r.warn);
    }
    const gradHit = SCORERS.grad(c, x).v > 0;

    // 타과 과목이 이 전공의 이수구분으로 인정되는 경우
    if (c.recognized_from) {
      reasons.push(`${progName(c.recognized_from)} 과목이 ${progName(inp.program)} ${c.category}으로 인정됨`);
      if (c.recog_status === '추정됨' || c.recog_status === '미확인') warnings.push('타과 인정 정보 추가 확인 필요');
    }
    if (equivGroup[c.course_code]) {
      const others = Object.keys(equivGroup).filter((k) => k !== c.course_code && equivGroup[k] === equivGroup[c.course_code]);
      warnings.push(`동일과목 ${others.join(', ')}와(과) 하나만 인정`);
    }

    const metReq = pre.filter((p) => p.type === '필수');
    if (metReq.length) reasons.push('선수과목 충족: ' + metReq.map((p) => nameOf(p.prereq_code, inp.admYear)).join(', '));
    pre.filter((p) => p.type === '권장' && !done.has(p.prereq_code))
      .forEach((p) => warnings.push(`권장 선수과목 미이수: ${nameOf(p.prereq_code, inp.admYear)}`));
    if (pre.some((p) => p.status === '미확인')) warnings.push('선수조건 정보 추가 확인 필요');

    if (c.offered_term === '미확인') warnings.push('개설 학기 추가 확인 필요');
    if (c.status === '추정됨' || c.status === '미확인') warnings.push('과목 정보 추가 확인 필요');

    const sections = sectionsIndex[`${inp.term}|${c.course_code}`] || [];
    if (!sections.length) warnings.push('이 학기 개설 강좌 정보 없음 (시간표 제외)');

    eligible.push({ course: c, score: Math.round(score * 1000) / 1000, reasons, warnings, sections, gradHit });
  }
  eligible.sort((a, b) => b.score - a.score || a.course.course_code.localeCompare(b.course.course_code));
  return { eligible, excluded, grad };
}

// 졸업요건 대비 이수 학점. 이수 학점은 체크한 과목 중 데이터에 있는 과목만 합산하며,
// 인정 한도가 있는 그룹의 전공선택 학점은 한도까지만 센다.
function gradProgress(inp, done, pool) {
  const inRange = (r) => r.applies_from_year <= inp.admYear && inp.admYear <= r.applies_to_year;
  const limitByGroup = Object.fromEntries(
    DB.limits.filter((l) => l.program === inp.program && inRange(l)).map((l) => [l.group_code, l]));
  const earned = {}, groupUsed = {};
  let total = 0;
  // 옛 학수번호로 이수한 과목도 같은 과목(동일과목)으로 이어서 센다
  const isDone = (code) => done.has(code) || (equivGroup[code] && [...done].some((d) => equivGroup[d] === equivGroup[code]));
  for (const c of pool) {
    if (!isDone(c.course_code)) continue;
    let credits = c.credits;
    const lim = c.group_code && c.category === '전공선택' ? limitByGroup[c.group_code] : null;
    if (lim) {
      const used = groupUsed[c.group_code] || 0;
      credits = Math.max(0, Math.min(credits, lim.max_credits - used));
      groupUsed[c.group_code] = used + credits;
    }
    earned[c.category] = (earned[c.category] || 0) + credits;
    total += credits;
  }
  const reqs = DB.graduation.filter((g) => g.program === inp.program && inRange(g)).map((g) => {
    const cats = CONFIG.reqTypes[g.req_type];            // undefined: 계산 대상 아님, null: 전체 합계
    const have = cats === undefined ? null : cats === null ? total : cats.reduce((s, k) => s + (earned[k] || 0), 0);
    return { ...g, cats, have, left: have === null ? null : Math.max(0, g.req_credits - have) };
  });
  return { reqs, limitByGroup, groupUsed };
}

// 입학연도가 속하는 행의 과목명을 우선 쓰고, 없으면 첫 행, 그것도 없으면 코드 그대로 보여 준다
const nameOf = (code, admYear) => {
  const rows = coursesByCode[code] || [];
  return (rows.find((c) => c.applies_from_year <= admYear && admYear <= c.applies_to_year) || rows[0])?.course_name ?? code;
};

/* ------------------------------ 2단계: 시간표 조합 (백트래킹) ------------------------------ */
// 시간표 화면의 기준 시각과 칸 크기. "제외 시간"은 (요일, 30분 칸 번호)로 저장한다.
// 칸 번호 0은 GRID.start(09:00)에서 시작하는 칸이며, 그 이전 시각은 음수 번호가 된다.
const GRID = { start: 9 * 60, end: 19 * 60, slot: 30 };
const slotKey = (day, k) => `${day}|${k}`;

// 분 단위 시각 범위 [s, e)가 걸치는 30분 칸 번호들
function slotsOf(s, e) {
  const out = [];
  for (let k = Math.floor((s - GRID.start) / GRID.slot); k < Math.ceil((e - GRID.start) / GRID.slot); k++) out.push(k);
  return out;
}

function overlap(a, b) {
  return a.meetings.some((x) => b.meetings.some((y) => x.day === y.day && x.s < y.e && y.s < x.e));
}

// 분반이 제외 시간과 한 칸이라도 겹치는가
function hitsBlocked(section, blocked) {
  return section.meetings.some((m) => slotsOf(m.s, m.e).some((k) => blocked.has(slotKey(m.day, k))));
}

/* 시간표 후보를 찾는다.
 *  ctx.target   목표 학점
 *  ctx.grade    현재 학년 (제외 시간 때문에 빠지는 전공필수 안내에 사용)
 *  ctx.blocked  제외 시간 Set (slotKey)
 *  ctx.pinned   고정 과목 Map: 과목코드 -> 분반 id | null(분반은 자유)
 *  ctx.banned   이번 시간표에서 뺀 과목코드 Set
 *  ctx.cart     장바구니 과목코드 Set (점수 가산은 evaluate가 하고, 여기서는 후보에 반드시 넣어 준다)
 *
 * 제약(반드시 지킴): 목표 학점 - creditSlack ~ 목표 학점, 시간 충돌 없음, 과목당 분반 1개,
 *                   동일과목은 하나만, 고정 과목 포함, 제외 시간 피하기
 * 이 제약을 지키는 조합을 깊이 우선 탐색(백트래킹)으로 모두 찾고, PROFILES의 목표마다 가장 좋은 안을 하나씩 고른다. */
function buildTimetables(eligible, ctx) {
  const { target, grade = 0, blocked = new Set(), pinned = new Map(), banned = new Set(), cart = new Set() } = ctx;
  const notes = [];
  const usable = eligible.filter((e) => e.sections.length && !banned.has(e.course.course_code));

  // 제외 시간 때문에 아예 넣을 수 없는 전공필수(이번 학년까지 권장) 안내
  usable.filter((e) => e.course.category === '전공필수' && e.course.recommended_year <= grade && !pinned.has(e.course.course_code)
    && e.sections.every((s) => hitsBlocked(s, blocked)))
    .forEach((e) => notes.push(`${e.course.course_name}(전공필수, ${e.course.recommended_year}학년 권장)은 제외한 시간에만 열려 이번 시간표에 넣을 수 없습니다: ` +
      e.sections.map((s) => s.meetings.map((m) => `${m.day} ${fmt(m.s)}–${fmt(m.e)}`).join(', ')).join(' / ')));

  const prep = (e) => {
    const code = e.course.course_code;
    const isPin = pinned.has(code);
    const fixedId = pinned.get(code);
    // 직접 고른 분반은 제외 시간과 겹쳐도 그대로 쓴다 (사용자가 명시한 선택이 우선)
    const ok = isPin && fixedId ? e.sections.filter((s) => s.id === fixedId)
      : e.sections.filter((s) => !hitsBlocked(s, blocked));
    return { ...e, pin: isPin, okSections: ok };
  };

  const mandatory = usable.filter((e) => pinned.has(e.course.course_code)).map(prep);
  const bad = mandatory.filter((c) => !c.okSections.length);
  if (bad.length) {
    notes.push(...bad.map((c) => `${c.course.course_name}: 제외 시간을 피할 수 있는 분반이 없어 고정할 수 없습니다.`));
    return { solutions: [], notes, cartMissing: {} };
  }

  // 고정 과목끼리 동일과목이면 함께 들을 수 없다
  const pinEq = new Map();
  for (const c of mandatory) {
    const k = eqKey(c.course.course_code);
    if (pinEq.has(k)) {
      notes.push(`고정한 ${pinEq.get(k)}와(과) ${c.course.course_name}은 동일과목이라 함께 넣을 수 없습니다. 하나를 풀어 보세요.`);
      return { solutions: [], notes, cartMissing: {} };
    }
    pinEq.set(k, c.course.course_name);
  }

  // 후보: 장바구니 과목 먼저, 그다음 점수 높은 순 (eligible은 이미 점수순)
  const rest = usable.filter((e) => !pinned.has(e.course.course_code));
  const ordered = [...rest.filter((e) => cart.has(e.course.course_code)), ...rest.filter((e) => !cart.has(e.course.course_code))]
    .map(prep).filter((c) => c.okSections.length);
  if (ordered.length > CONFIG.maxCandidates) {
    notes.push(`시간표에 넣을 수 있는 과목이 ${ordered.length}개라, 점수 상위 ${CONFIG.maxCandidates}개로 조합을 찾았습니다.`);
  }
  const cands = [...mandatory, ...ordered.slice(0, CONFIG.maxCandidates)];

  const pinCredits = mandatory.reduce((s, c) => s + c.course.credits, 0);
  let cap = target;
  if (pinCredits > target) {
    notes.push(`고정한 과목이 ${pinCredits}학점이라 목표 학점(${target}학점)을 넘습니다.`);
    cap = pinCredits;
  }

  let found = search(cands, cap, Math.max(1, cap - CONFIG.creditSlack), cart);
  let short = false;
  if (!found.tops.some((t) => t.length)) {
    // 목표 범위를 채우는 조합이 없으면 넣을 수 있는 만큼 넣은 안을 보여 주고, 그 이유를 안내한다
    const best = search(cands, cap, 1, cart);
    if (best.maxCredits > 0) {
      notes.push(`지금 조건(제외 시간·고정·시간 충돌)으로는 최대 ${best.maxCredits}학점까지만 넣을 수 있어, ` +
        `목표(${cap - CONFIG.creditSlack}~${cap}학점)에 못 미칩니다. 제외 시간을 줄이거나 목표 학점을 낮춰 보세요.`);
      found = best; short = true;
    } else if (mandatory.length) {
      notes.push(diagnosePins(mandatory) || '고정한 과목끼리 시간이 겹쳐 시간표를 만들 수 없습니다. 고정을 하나 풀어 보세요.');
    }
  }
  if (found.truncated) notes.push('가능한 조합이 너무 많아 일부만 살펴봤습니다. 고정하거나 제외 시간을 정하면 더 정확해집니다.');

  // 목표별로 가장 좋은 안을 하나씩, 서로 다른 과목 구성으로 고른다
  const chosen = [], seen = new Set();
  PROFILES.forEach((p, i) => {
    const t = found.tops[i].find((x) => !seen.has(x.setKey));
    if (!t) return;
    seen.add(t.setKey);
    chosen.push({ ...t, profile: p.name, desc: p.desc, short });
  });

  // 장바구니·고정 과목이 1안에 들어가지 못한 이유
  const cartMissing = {};
  const first = chosen[0];
  const inFirst = new Set(first ? first.picks.map((p) => p.e.course.course_code) : []);
  for (const code of new Set([...cart, ...pinned.keys()])) {
    if (inFirst.has(code)) continue;
    const e = eligible.find((x) => x.course.course_code === code);
    if (!e) continue;
    if (banned.has(code)) cartMissing[code] = '이번 시간표에서 뺐습니다';
    else if (!e.sections.length) cartMissing[code] = '이 학기 개설 강좌(시간) 정보가 없어 시간표에 넣을 수 없습니다';
    else if (e.sections.every((s) => hitsBlocked(s, blocked))) cartMissing[code] = '모든 분반이 제외 시간과 겹칩니다';
    else cartMissing[code] = '다른 과목과 시간이 겹치거나 목표 학점을 넘어 1안에는 빠졌습니다';
  }
  return { solutions: chosen, notes, cartMissing, leaves: found.leaves };
}

// 깊이 우선 탐색: 학점 [minCr, cap], 시간 충돌 없음, 과목당 분반 1개, 동일과목 하나만, 고정 과목 포함.
// 조합을 모두 저장하지 않고, PROFILES마다 상위 몇 개(과목 구성이 다른 것)만 남긴다.
function search(cands, cap, minCr, cart) {
  const KEEP = PROFILES.length;                         // 앞 안과 겹치지 않게 고르려면 이만큼이면 충분
  const tops = PROFILES.map(() => []);
  const suffix = new Array(cands.length + 1).fill(0);  // i번째 이후 과목을 다 넣었을 때의 학점 (가지치기용)
  for (let i = cands.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + cands[i].course.credits;
  const placed = [], usedEq = new Set();
  let leaves = 0, maxCredits = 0, truncated = false;

  const cmp = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
  const offer = (t) => PROFILES.forEach((p, i) => {
    const list = tops[i], k = p.key(t);
    const same = list.findIndex((x) => x.setKey === t.setKey);       // 같은 과목 구성(분반만 다름)은 더 좋은 쪽만
    if (same >= 0) { if (cmp(k, p.key(list[same])) <= 0) return; list.splice(same, 1); }
    if (list.length >= KEEP && cmp(k, p.key(list[list.length - 1])) <= 0) return;
    list.push(t); list.sort((a, b) => cmp(p.key(b), p.key(a))); if (list.length > KEEP) list.pop();
  });

  (function dfs(i, credits, score) {
    if (leaves >= CONFIG.maxLeaves) { truncated = true; return; }
    if (credits + suffix[i] < minCr) return;            // 남은 과목을 다 넣어도 최소 학점에 못 미침
    if (i === cands.length) {
      leaves++;
      if (!placed.length) return;
      maxCredits = Math.max(maxCredits, credits);
      const days = new Set(placed.flatMap((p) => p.section.meetings.map((m) => m.day))).size;
      offer({
        picks: placed.slice(), credits, score: Math.round(score * 1000) / 1000, days,
        cartCount: placed.filter((p) => cart.has(p.e.course.course_code)).length,
        grad: placed.reduce((s, p) => s + (p.e.gradHit ? p.e.course.credits * (p.e.course.category === '전공필수' ? 2 : 1) : 0), 0),
        setKey: placed.map((p) => p.e.course.course_code).sort().join(','),
      });
      return;
    }
    const c = cands[i], k = eqKey(c.course.course_code);
    if (credits + c.course.credits <= cap && !usedEq.has(k)) {
      for (const s of c.okSections) {
        if (placed.some((p) => overlap(p.section, s))) continue;
        placed.push({ e: c, section: s }); usedEq.add(k);
        dfs(i + 1, credits + c.course.credits, score + c.score);
        placed.pop(); usedEq.delete(k);
      }
    }
    if (!c.pin) dfs(i + 1, credits, score);      // 고정 과목은 건너뛸 수 없다
  })(0, 0, 0);
  return { tops, leaves, maxCredits, truncated };
}

// 고정 과목 때문에 시간표가 안 나올 때 원인 찾기
function diagnosePins(mandatory) {
  for (let i = 0; i < mandatory.length; i++) {
    for (let j = i + 1; j < mandatory.length; j++) {
      const a = mandatory[i], b = mandatory[j];
      if (a.okSections.every((sa) => b.okSections.every((sb) => overlap(sa, sb)))) {
        return `고정한 ${a.course.course_name}와(과) ${b.course.course_name}의 시간이 겹쳐 시간표를 만들 수 없습니다. 하나를 풀어 보세요.`;
      }
    }
  }
  return null;
}

init();
