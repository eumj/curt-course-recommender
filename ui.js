'use strict';

/* ============================================================
 * 시간표 화면 (고려대 색 시간표)
 * 규칙 필터링·점수화·시간표 탐색(백트래킹)은 app.js 의 함수를 그대로 쓰고,
 * 이 파일은 입력과 화면 그리기, 드래그로 제외 시간 칠하기, 고정·장바구니만 맡는다.
 * ============================================================ */

const PX = 22;      // 30분 한 칸의 높이(px). style.css 의 --px 와 같아야 한다.
const PALETTE = ['#8b0029', '#a8324e', '#6e1f33', '#b24a3e', '#7a2e40', '#9a3b4e', '#5e2a36', '#4f4f5c', '#7b4b3a', '#6a1b4d'];
const STORE_KEY = 'curt_timetable_v1';
const FILTERS = ['전체', '전공필수', '전공선택', '학문의기초', '타과인정', '시간표 있음'];

const S = {
  program: '', admYear: 2024, grade: 2, term: '', target: 15,
  completed: new Set(),            // 이미 들은 과목
  blocked: new Set(),              // 제외 시간 (slotKey)
  cart: new Set(),                 // 장바구니
  pinned: new Map(),               // 고정 과목: 과목코드 -> 분반 id | null(분반 자유)
  banned: new Set(),               // 이번 시간표에서 뺀 과목
  paintOn: true,
  result: null, timetables: [], notes: [], cartMissing: {}, sel: 0,
  preview: null, hover: null, filter: '전체', q: '', doneQ: '',
  view: { lo: GRID.start, hi: GRID.end },
};

const colorOf = (code) => {
  let h = 0;
  for (const ch of code) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
};

/* ------------------------------ 저장 (이 브라우저에만) ------------------------------ */
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      v: 1, program: S.program, admYear: S.admYear, grade: S.grade, term: S.term, target: S.target,
      completed: [...S.completed], blocked: [...S.blocked], cart: [...S.cart], pinned: [...S.pinned],
      banned: [...S.banned], paintOn: S.paintOn,
    }));
  } catch (e) { /* 저장할 수 없는 환경(시크릿 창 등)에서는 저장 없이 동작한다 */ }
}

function loadSaved() {
  try {
    const j = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!j || j.v !== 1) return;
    Object.assign(S, { program: j.program, admYear: j.admYear, grade: j.grade, term: j.term, target: j.target, paintOn: j.paintOn !== false });
    S.completed = new Set(j.completed || []); S.blocked = new Set(j.blocked || []);
    S.cart = new Set(j.cart || []); S.pinned = new Map(j.pinned || []); S.banned = new Set(j.banned || []);
  } catch (e) { /* 저장값이 깨졌으면 무시하고 처음 상태로 시작 */ }
}

/* ------------------------------ 입력 컨트롤 ------------------------------ */
function fillControls() {
  const progs = DB.programs.filter((p) => p.program_code !== 'COMMON');
  $('program').innerHTML = progs.map((p) =>
    `<option value="${esc(p.program_code)}" ${p.status === '미구축' ? 'disabled' : ''}>` +
    `${esc(p.program_name)}${p.status === '미구축' ? ' (준비 중)' : ''}</option>`).join('');
  const years = []; for (let y = 2026; y >= 2020; y--) years.push(y);
  $('admYear').innerHTML = years.map((y) => `<option value="${y}">${y}학번</option>`).join('');
  const terms = [...new Set(DB.sections.map((s) => s.term))].sort();
  if (!terms.length) terms.push('2026-2');
  $('term').innerHTML = terms.map((t) => `<option value="${esc(t)}">${t.split('-')[0]}학년도 ${t.split('-')[1]}학기</option>`).join('');

  const enabled = progs.filter((p) => p.status !== '미구축').map((p) => p.program_code);
  if (!enabled.includes(S.program)) S.program = enabled[0] || '';
  if (!years.includes(S.admYear)) S.admYear = 2024;
  if (![1, 2, 3, 4].includes(S.grade)) S.grade = 2;
  if (!terms.includes(S.term)) S.term = terms[terms.length - 1];
  S.target = Math.min(24, Math.max(1, Number(S.target) || 15));
  if (!window.matchMedia) S.paintOn = true;

  $('program').value = S.program; $('admYear').value = String(S.admYear);
  $('grade').value = String(S.grade); $('term').value = S.term; $('target').value = S.target;
}

function bindControls() {
  $('program').addEventListener('change', () => { S.program = $('program').value; S.preview = null; renderCompleted(); schedule(); });
  $('admYear').addEventListener('change', () => { S.admYear = Number($('admYear').value); renderCompleted(); schedule(); });
  $('grade').addEventListener('change', () => { S.grade = Number($('grade').value); schedule(); });
  $('term').addEventListener('change', () => { S.term = $('term').value; schedule(); });
  const setTarget = (v) => { S.target = Math.min(24, Math.max(1, Math.round(Number(v)) || S.target)); $('target').value = S.target; schedule(); };
  $('target').addEventListener('change', () => setTarget($('target').value));
  $('target-minus').addEventListener('click', () => setTarget(S.target - 1));
  $('target-plus').addEventListener('click', () => setTarget(S.target + 1));

  $('done-q').addEventListener('input', () => { S.doneQ = $('done-q').value; renderCompleted(); });
  $('completed').addEventListener('change', (ev) => {
    const el = ev.target.closest('input[data-code]'); if (!el) return;
    el.checked ? S.completed.add(el.dataset.code) : S.completed.delete(el.dataset.code);
    $('done-count').textContent = S.completed.size ? `${S.completed.size}과목` : '';
    schedule();
  });

  $('cand-q').addEventListener('input', () => { S.q = $('cand-q').value; renderCandidates(); });
  $('cand-filters').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-f]'); if (!b) return;
    S.filter = b.dataset.f; renderCandidates();
  });
  const list = $('cand-list');
  list.addEventListener('click', onCandClick);
  list.addEventListener('mouseover', (ev) => {
    const li = ev.target.closest('li.cand'); const code = li ? li.dataset.code : null;
    if (code !== S.hover) { S.hover = code; renderGhosts(); }
  });
  list.addEventListener('mouseleave', () => { if (S.hover) { S.hover = null; renderGhosts(); } });

  $('cart-list').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-del]'); if (!b) return;
    S.cart.delete(b.dataset.del); schedule();
  });
  $('tt-tabs').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-i]'); if (!b) return;
    S.sel = Number(b.dataset.i); renderTabs(); renderGrid(); renderMeter(); renderNotes(); renderGrad();
  });
  $('tt-notes').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-restore]'); if (!b) return;
    S.banned.delete(b.dataset.restore); schedule();
  });

  $('paint-toggle').addEventListener('click', () => {
    S.paintOn = !S.paintOn; syncPaintToggle(); $('tt-cols').classList.toggle('paint', S.paintOn); save();
  });
  $('clear-blocked').addEventListener('click', () => { S.blocked.clear(); schedule(); });
  $('clear-pins').addEventListener('click', () => { S.pinned.clear(); schedule(); });
  $('reset-all').addEventListener('click', () => {
    if (!confirm('저장된 이수 과목, 제외 시간, 장바구니, 고정 과목을 모두 지울까요?')) return;
    try { localStorage.removeItem(STORE_KEY); } catch (e) { /* 무시 */ }
    location.reload();
  });
  bindGrid();
}

function syncPaintToggle() {
  const b = $('paint-toggle');
  b.classList.toggle('on', S.paintOn);
  b.setAttribute('aria-pressed', String(S.paintOn));
  b.textContent = S.paintOn ? '제외 시간 칠하기 켜짐' : '제외 시간 칠하기 꺼짐';
}

/* ------------------------------ 다시 계산 ------------------------------ */
let timer = null;
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(regenerate, 50);
  save();
}

function regenerate() {
  if (!S.program) { renderAll(); return; }
  S.result = evaluate({ program: S.program, admYear: S.admYear, grade: S.grade, term: S.term,
    completed: [...S.completed], cart: S.cart });
  // 더 이상 후보가 아닌 과목은 장바구니·고정·제외에서 정리한다 (전공·학번·이수 과목을 바꾼 경우)
  const ok = new Set(S.result.eligible.map((e) => e.course.course_code));
  for (const set of [S.cart, S.banned]) for (const c of [...set]) if (!ok.has(c)) set.delete(c);
  for (const c of [...S.pinned.keys()]) if (!ok.has(c)) S.pinned.delete(c);

  const gen = buildTimetables(S.result.eligible, { target: S.target, grade: S.grade, blocked: S.blocked, pinned: S.pinned, banned: S.banned, cart: S.cart });
  S.timetables = gen.solutions; S.notes = gen.notes; S.cartMissing = gen.cartMissing;
  S.sel = Math.min(S.sel, Math.max(0, S.timetables.length - 1));
  renderAll();
}

// 시간표 제목: 어느 학기 개설 강좌인지, 그 자료의 기준일이 언제인지 보여 준다 (기준일은 출처대장의 기준일·적용대상)
function renderTitle() {
  const [y, s] = (S.term || '').split('-');
  const label = y ? `${y}학년도 ${s}학기` : '';
  $('tt-title').textContent = label ? `${label} 시간표` : '시간표';
  const dates = DB.sources.filter((r) => label && (r.applies_to || '').includes(label) && r.base_date)
    .map((r) => r.base_date).sort();
  $('tt-asof').textContent = label
    ? (dates.length ? `개설 강좌 기준일 ${dates[dates.length - 1]}` : '개설 강좌 기준일 미기재') : '';
}

function renderAll() {
  renderTitle(); renderTabs(); renderGrid(); renderMeter(); renderNotes(); renderCandidates(); renderCart(); renderGrad();
}

/* ------------------------------ 이수 과목 목록 ------------------------------ */
function renderCompleted() {
  const pool = poolFor(S.program, S.admYear);
  const valid = new Set(pool.map((c) => c.course_code));
  [...S.completed].forEach((c) => { if (!valid.has(c)) S.completed.delete(c); });
  const q = S.doneQ.trim().toLowerCase();
  const list = pool.filter((c) => !q || `${c.course_name} ${c.course_code}`.toLowerCase().includes(q));
  let html = '';
  for (const y of [1, 2, 3, 4]) {
    const rows = list.filter((c) => c.recommended_year === y);
    if (!rows.length) continue;
    html += `<div class="yr">${y}학년 권장</div>` + rows.map((c) =>
      `<label class="check"><input type="checkbox" data-code="${esc(c.course_code)}" ${S.completed.has(c.course_code) ? 'checked' : ''}>
        <span>${esc(c.course_name)} <span class="code">${esc(c.course_code)} · ${esc(c.category)}${c.recognized_from ? ' · 타과 인정' : ''}</span></span></label>`).join('');
  }
  $('completed').innerHTML = html || '<p class="hint">해당하는 과목이 없습니다.</p>';
  $('done-count').textContent = S.completed.size ? `${S.completed.size}과목` : '';
}

/* ------------------------------ 시간표 그리드 ------------------------------ */
function viewRange() {
  let lo = GRID.start, hi = GRID.end;
  if (S.result) {
    for (const e of S.result.eligible) for (const s of e.sections) for (const m of s.meetings) {
      lo = Math.min(lo, Math.floor(m.s / 60) * 60); hi = Math.max(hi, Math.ceil(m.e / 60) * 60);
    }
  }
  return { lo, hi };
}
const PER_HOUR = 60 / GRID.slot;   // 1시간 = 30분 칸 2개 (제외 시간은 1시간 단위로 칠한다)
const kRange = () => [(S.view.lo - GRID.start) / GRID.slot, (S.view.hi - GRID.start) / GRID.slot];
const topOf = (min) => ((min - S.view.lo) / GRID.slot) * PX;

function dayOff(d) {
  const [k0, k1] = kRange();
  for (let k = k0; k < k1; k++) if (!S.blocked.has(slotKey(d, k))) return false;
  return true;
}

function renderGrid() {
  S.view = viewRange();
  const { lo, hi } = S.view;
  const H = ((hi - lo) / GRID.slot) * PX;

  $('tt-days').innerHTML = DAYS.map((d) =>
    `<button type="button" class="dayhead${dayOff(d) ? ' off' : ''}" data-day="${d}" title="${d}요일 전체 제외/해제">${d}</button>`).join('');
  let times = '';
  for (let m = Math.ceil(lo / 60) * 60; m <= hi; m += 60) {
    times += `<span style="top:${topOf(m)}px${m === lo ? ';transform:none;margin-top:2px' : ''}">${m / 60}</span>`;
  }
  $('tt-times').style.height = H + 'px';
  $('tt-times').innerHTML = times;
  const cols = $('tt-cols');
  cols.style.height = H + 'px';
  cols.classList.toggle('paint', S.paintOn);
  cols.innerHTML = DAYS.map((d) =>
    `<div class="col" data-day="${d}"><div class="layer lb"></div><div class="layer lg"></div><div class="layer lc"></div></div>`).join('');
  renderBlocked(); renderClasses(); renderGhosts();
}

const layer = (dayIdx, cls) => $('tt-cols').children[dayIdx].querySelector(cls);

function renderBlocked() {
  const [k0] = kRange();
  DAYS.forEach((d, i) => {
    const ks = [...S.blocked].filter((x) => x.startsWith(d + '|')).map((x) => Number(x.split('|')[1])).sort((a, b) => a - b);
    let html = '', a = 0;
    while (a < ks.length) {
      let b = a;
      while (b + 1 < ks.length && ks[b + 1] === ks[b] + 1) b++;
      html += `<div class="blk" style="top:${(ks[a] - k0) * PX}px;height:${(ks[b] - ks[a] + 1) * PX}px"></div>`;
      a = b + 1;
    }
    const lb = layer(i, '.lb'); if (lb) lb.innerHTML = html;
  });
  document.querySelectorAll('#tt-days .dayhead').forEach((el) => el.classList.toggle('off', dayOff(el.dataset.day)));
}

function renderClasses() {
  const t = S.timetables[S.sel];
  const per = Object.fromEntries(DAYS.map((d) => [d, []]));
  if (t) {
    for (const p of t.picks) {
      const c = p.e.course, code = c.course_code, pin = S.pinned.has(code);
      const title = `${c.course_name} (${code}, ${p.section.id}분반) · ${c.category} ${c.credits}학점\n` +
        p.section.meetings.map((m) => `${m.day} ${fmt(m.s)}–${fmt(m.e)}`).join(', ');
      for (const m of p.section.meetings) {
        per[m.day].push(`<div class="cls${pin ? ' pin' : ''}" data-code="${esc(code)}" data-sec="${esc(p.section.id)}"
          style="top:${topOf(m.s)}px;height:${((m.e - m.s) / GRID.slot) * PX}px;background:${colorOf(code)}" title="${esc(title)}">
          <b>${esc(c.course_name)}</b><span class="t">${fmt(m.s)}–${fmt(m.e)}</span>
          <button type="button" class="x" aria-label="${esc(c.course_name)} 이번 시간표에서 빼기">×</button>${pin ? '<span class="pinmark">고정</span>' : ''}</div>`);
      }
    }
  }
  DAYS.forEach((d, i) => { const lc = layer(i, '.lc'); if (lc) lc.innerHTML = per[d].join(''); });
}

// 후보 과목에 마우스를 올리거나 누르면, 그 과목의 분반을 점선으로 미리 보여 준다.
function renderGhosts() {
  DAYS.forEach((d, i) => { const lg = layer(i, '.lg'); if (lg) lg.innerHTML = ''; });
  const code = S.preview || S.hover;
  if (!code || !S.result) return;
  const e = S.result.eligible.find((x) => x.course.course_code === code);
  if (!e || !e.sections.length) return;
  const t = S.timetables[S.sel];
  const others = t ? t.picks.filter((p) => p.e.course.course_code !== code && S.pinned.has(p.e.course.course_code)) : [];
  const per = Object.fromEntries(DAYS.map((d) => [d, []]));
  for (const s of e.sections) {
    const bad = hitsBlocked(s, S.blocked) || others.some((p) => overlap(p.section, s));
    const mine = S.pinned.get(code) === s.id;
    const tip = bad ? '제외 시간이나 고정한 과목과 겹칩니다' : '이 분반으로 직접 넣기';
    for (const m of s.meetings) {
      per[m.day].push(`<div class="ghost${bad ? ' bad' : ''}" data-code="${esc(code)}" data-sec="${esc(s.id)}" title="${esc(tip)}"
        style="top:${topOf(m.s)}px;height:${((m.e - m.s) / GRID.slot) * PX}px">${esc(s.id)}분반${mine ? ' (고정)' : ''}</div>`);
    }
  }
  DAYS.forEach((d, i) => { const lg = layer(i, '.lg'); if (lg) lg.innerHTML = per[d].join(''); });
}

function renderTabs() {
  $('tt-tabs').innerHTML = S.timetables.length
    ? S.timetables.map((t, i) => `<button type="button" class="tab" role="tab" data-i="${i}" aria-selected="${i === S.sel}" title="${esc(t.desc || '')}">${i + 1}안 ${esc(t.profile || '')} · ${t.credits}학점</button>`).join('')
    : '<span class="hint">만들 수 있는 시간표가 없습니다</span>';
}

function renderMeter() {
  const t = S.timetables[S.sel];
  const credits = t ? t.credits : 0;
  const fill = $('meter-fill');
  fill.style.width = Math.min(100, (credits / S.target) * 100) + '%';
  fill.classList.toggle('over', credits > S.target);
  $('meter-text').textContent = `${credits} / ${S.target}학점`;
}

function renderNotes() {
  const parts = S.notes.map((n) => `<div class="note warn">${esc(n)}</div>`);
  const t = S.timetables[S.sel];
  if (t) {
    const req = t.picks.filter((p) => p.e.course.category === '전공필수').length;
    const pins = t.picks.filter((p) => S.pinned.has(p.e.course.course_code)).length;
    const bits = [`총 ${t.credits}학점 (목표 ${S.target}학점)`, `등교 ${t.days}일`];
    if (t.credits < S.target && !t.short) bits.push(`목표보다 ${S.target - t.credits}학점 적은 안`);
    if (req) bits.push(`전공필수 ${req}과목`);
    if (pins) bits.push(`고정 ${pins}과목`);
    parts.push(`<div class="note"><b>${esc(t.profile)}</b> · ${esc(t.desc)}<br>${esc(bits.join(' · '))}</div>`);
    // 이 안에 들어간 과목별 추천 이유 (지식 기반 추천의 '설명' 단계)
    const why = [...t.picks].sort((a, b) => b.e.score - a.e.score).map((p) => {
      const c = p.e.course;
      const r = p.e.reasons.filter((x) => !x.startsWith('선수과목 충족')).slice(0, 3).join(' · ') || '조건을 충족하는 과목';
      const w = p.e.warnings.find((x) => x.startsWith('권장 선수과목') || x.startsWith('인정 한도') || x.startsWith('동일과목'));
      return `<li><b>${esc(c.course_name)}</b> <small>${esc(p.section.id)}분반 · ${c.credits}학점</small><br>` +
        `<span>${esc(r)}</span>${w ? ` <span class="w">· ${esc(w)}</span>` : ''}</li>`;
    }).join('');
    parts.push(`<details class="note why" open><summary>이 안의 추천 이유</summary><ul>${why}</ul></details>`);
  } else if (!S.notes.length) {
    const el = S.result ? S.result.eligible : [];
    if (!el.length) {
      parts.push('<div class="note warn">선택한 학과·입학연도에 수강 가능한 과목이 없습니다. 입학연도와 이수 과목을 확인하세요.</div>');
    } else if (!el.some((e) => e.sections.length)) {
      parts.push(`<div class="note warn">이 학기의 개설 강좌(요일·시간) 정보가 아직 없어 시간표를 만들 수 없습니다.
        수강 가능 과목과 졸업요건 현황은 그대로 볼 수 있고, 시간 정보는 <code>sections.csv</code>에 입력하면 나타납니다.</div>`);
    } else {
      parts.push('<div class="note warn">조건에 맞는 시간표가 없습니다. 제외 시간을 줄이거나 목표 학점을 낮춰 보세요.</div>');
    }
  }
  if (S.banned.size) {
    parts.push(`<div class="note">이번 시간표에서 뺀 과목: ${[...S.banned].map((c) =>
      `${esc(nameOf(c, S.admYear))} <button type="button" data-restore="${esc(c)}">되돌리기</button>`).join(' · ')}</div>`);
  }
  if (S.blocked.size) {
    parts.push(`<div class="note">제외한 시간: ${(S.blocked.size * GRID.slot / 60).toFixed(1).replace(/\.0$/, '')}시간</div>`);
  }
  $('tt-notes').innerHTML = parts.join('');
}

/* ------------------------------ 드래그로 제외 시간 칠하기 ------------------------------ */
function bindGrid() {
  const cols = $('tt-cols');
  let paint = null;     // { mode: 'add' | 'del' }

  const slotAt = (ev) => {
    for (const col of cols.children) {
      const r = col.getBoundingClientRect();
      if (ev.clientX >= r.left && ev.clientX < r.right) {
        const y = ev.clientY - r.top;
        if (y < 0 || y >= r.height) return null;
        // 칠하기 단위는 1시간: 30분 칸 번호를 정시(09:00 기준 짝수 칸)에 맞춰 내림한다
        return { day: col.dataset.day, k: Math.floor((Math.floor(y / PX) + kRange()[0]) / PER_HOUR) * PER_HOUR };
      }
    }
    return null;
  };
  const hourKeys = (sl) => Array.from({ length: PER_HOUR }, (_, j) => slotKey(sl.day, sl.k + j));
  const hourOff = (sl) => hourKeys(sl).every((key) => S.blocked.has(key));
  const apply = (sl) => {
    const keys = hourKeys(sl), had = hourOff(sl);
    if (paint.mode === 'add' && !had) keys.forEach((key) => S.blocked.add(key));
    else if (paint.mode === 'del' && keys.some((key) => S.blocked.has(key))) keys.forEach((key) => S.blocked.delete(key));
    else return;
    renderBlocked();
  };

  cols.addEventListener('pointerdown', (ev) => {
    if (!S.paintOn || ev.button > 0) return;
    if (ev.target.closest('.cls, .ghost')) return;
    const sl = slotAt(ev); if (!sl) return;
    paint = { mode: hourOff(sl) ? 'del' : 'add' };   // 칠해진 칸에서 시작하면 지우개
    apply(sl);
    cols.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  cols.addEventListener('pointermove', (ev) => { if (paint) { const sl = slotAt(ev); if (sl) apply(sl); } });
  const end = () => { if (paint) { paint = null; schedule(); } };
  cols.addEventListener('pointerup', end);
  cols.addEventListener('pointercancel', end);

  cols.addEventListener('click', (ev) => {
    const x = ev.target.closest('.cls .x');
    if (x) {                                                   // × : 이번 시간표에서 이 과목 빼기
      const code = x.closest('.cls').dataset.code;
      S.banned.add(code); S.pinned.delete(code); schedule(); return;
    }
    const g = ev.target.closest('.ghost');
    if (g) {                                                   // 점선 블록: 그 분반으로 직접 넣기(고정)
      if (g.classList.contains('bad')) return;
      S.pinned.set(g.dataset.code, g.dataset.sec); S.preview = null; S.hover = null; schedule(); return;
    }
    const c = ev.target.closest('.cls');
    if (c) {                                                   // 과목 블록: 고정/해제
      const code = c.dataset.code;
      S.pinned.has(code) ? S.pinned.delete(code) : S.pinned.set(code, c.dataset.sec);
      schedule();
    }
  });

  $('tt-days').addEventListener('click', (ev) => {             // 요일 이름: 하루 전체 제외/해제
    const b = ev.target.closest('button[data-day]'); if (!b) return;
    const d = b.dataset.day, off = dayOff(d), [k0, k1] = kRange();
    for (let k = k0; k < k1; k++) off ? S.blocked.delete(slotKey(d, k)) : S.blocked.add(slotKey(d, k));
    renderBlocked(); schedule();
  });
}

/* ------------------------------ 수강 가능 과목 목록 ------------------------------ */
function candMatches(e) {
  const c = e.course;
  if (S.q && !`${c.course_name} ${c.course_code}`.toLowerCase().includes(S.q.trim().toLowerCase())) return false;
  return filterTest(S.filter, e);
}
function filterTest(f, e) {
  if (f === '전체') return true;
  if (f === '시간표 있음') return e.sections.length > 0;
  if (f === '타과인정') return !!e.course.recognized_from;
  return e.course.category === f;
}

function renderCandidates() {
  const all = S.result ? S.result.eligible : [];
  $('cand-count').textContent = `${all.length}과목`;
  $('cand-filters').innerHTML = FILTERS.map((f) => {
    const n = all.filter((e) => filterTest(f, e)).length;
    return `<button type="button" class="chip${S.filter === f ? ' on' : ''}" data-f="${esc(f)}">${esc(f)} ${n}</button>`;
  }).join('');
  const rows = all.filter(candMatches);
  $('cand-list').innerHTML = rows.length ? rows.map((e) => {
    const c = e.course, code = c.course_code;
    const inCart = S.cart.has(code), pin = S.pinned.has(code);
    const tagCls = c.category === '전공필수' ? 'tag req' : 'tag';
    const reason = e.reasons.filter((r) => !r.startsWith('선수과목 충족')).slice(0, 2).join(' · ');
    const warn = !e.sections.length ? '이 학기 시간 정보 없음'
      : (e.warnings.find((w) => !w.startsWith('권장 학년') && !w.includes('추가 확인')) || '');
    return `<li class="cand${S.preview === code ? ' preview' : ''}${e.sections.length ? '' : ' dim'}" data-code="${esc(code)}">
      <div class="cand-top"><b>${esc(c.course_name)}</b><small>${esc(code)}</small>
        <span class="${tagCls}">${esc(c.category)}</span>${c.recognized_from ? '<span class="tag rec">타과 인정</span>' : ''}<span class="tag">${c.credits}학점</span></div>
      <div class="cand-sub">${esc(reason || '조건을 충족하는 과목')}${warn ? ` <span class="w">· ${esc(warn)}</span>` : ''}</div>
      <div class="cand-actions">
        <button type="button" class="btn${inCart ? ' on' : ''}" data-act="cart" aria-pressed="${inCart}">${inCart ? '장바구니 담음' : '장바구니'}</button>
        <button type="button" class="btn${pin ? ' on' : ''}" data-act="pin" aria-pressed="${pin}" ${e.sections.length ? '' : 'disabled'}>${pin ? '고정됨' : '고정'}</button>
      </div></li>`;
  }).join('') : '<li class="cand dim">조건에 맞는 과목이 없습니다.</li>';
}

function onCandClick(ev) {
  const li = ev.target.closest('li.cand'); if (!li || !li.dataset.code) return;
  const code = li.dataset.code;
  const b = ev.target.closest('button[data-act]');
  if (b) {
    if (b.dataset.act === 'cart') S.cart.has(code) ? S.cart.delete(code) : S.cart.add(code);
    else S.pinned.has(code) ? S.pinned.delete(code) : S.pinned.set(code, null);
    schedule();
    return;
  }
  S.preview = S.preview === code ? null : code;       // 행을 누르면 가능한 시간을 계속 보여 준다 (터치 화면용)
  renderCandidates(); renderGhosts();
}

/* ------------------------------ 장바구니·졸업요건 ------------------------------ */
function renderCart() {
  const items = [...S.cart];
  $('cart-count').textContent = items.length ? `${items.length}과목` : '';
  $('cart-list').innerHTML = items.length ? items.map((code) => {
    const e = S.result && S.result.eligible.find((x) => x.course.course_code === code);
    const miss = S.cartMissing[code];
    return `<li><div class="row"><b>${esc(nameOf(code, S.admYear))}${e ? ` <small>${e.course.credits}학점</small>` : ''}</b>
      <button type="button" class="btn" data-del="${esc(code)}" aria-label="장바구니에서 빼기">빼기</button></div>
      <span class="state${miss ? ' miss' : ''}">${esc(miss || '시간표에 반영됨')}</span></li>`;
  }).join('') : '<li class="cart-empty">아직 없습니다. 오른쪽 목록에서 담아 보세요.</li>';
}

function renderGrad() {
  const g = S.result ? S.result.grad : { reqs: [] };
  $('grad-box').hidden = !g.reqs.length;
  if (!g.reqs.length) return;
  const t = S.timetables[S.sel];
  const picks = t ? t.picks.map((p) => p.e.course) : [];
  $('grad-list').innerHTML = g.reqs.map((r) => {
    const need = r.req_credits;
    if (r.have === null) {
      return `<div class="req"><div class="req-head"><b>${esc(r.req_type)}</b><span>필요 ${need}학점 <small>(계산 안 함)</small></span></div></div>`;
    }
    const plus = picks.filter((c) => r.cats === null || r.cats.includes(c.category)).reduce((s, c) => s + c.credits, 0);
    const pct = Math.min(100, (r.have / need) * 100);
    const pctPlus = Math.min(100 - pct, (plus / need) * 100);
    return `<div class="req${r.left === 0 ? ' done' : ''}">
      <div class="req-head"><b>${esc(r.req_type)}</b><span>${r.have}${plus ? `<span class="gain"> +${plus}</span>` : ''} / ${need}학점</span></div>
      <div class="bar"><span class="have" style="width:${pct}%"></span><span class="plus" style="left:${pct}%;width:${pctPlus}%"></span></div></div>`;
  }).join('');
}

/* ------------------------------ 시작 ------------------------------ */
window.initUI = function initUI() {
  loadSaved();
  fillControls();
  if (window.matchMedia && !localStorage_has()) S.paintOn = !window.matchMedia('(pointer: coarse)').matches;   // 터치 화면은 처음에 꺼 둔다
  syncPaintToggle();
  bindControls();
  renderCompleted();
  regenerate();
};
function localStorage_has() { try { return !!localStorage.getItem(STORE_KEY); } catch (e) { return false; } }

if (window.__dataReady) window.initUI();      // 데이터가 ui.js 보다 먼저 준비된 경우
