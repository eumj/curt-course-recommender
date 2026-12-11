'use strict';
/* app.js 엔진과 index2(CurtEngine) 엔진을 같은 학생·같은 데이터로 비교한다.
 * 브라우저 콘솔에서 compareEngines()를 부른다. 결과 객체를 돌려준다. */
async function compareEngines(src) {
  src = src || 'synthetic';
  const base = src === 'synthetic' ? 'eval/synthetic/students_synthetic.csv' : 'eval/students.csv';
  const baseC = src === 'synthetic' ? 'eval/synthetic/student_courses_synthetic.csv' : 'eval/student_courses.csv';
  const stuText = await fetchText(base), courseText = await fetchText(baseC);
  const stuRows = parseCSV(stuText), courseRows = parseCSV(courseText);
  const built = buildStudents(stuRows, courseRows);
  const rawBlock = new Map(stuRows.map((r) => [(r['학생ID'] || '').trim(), r['제외시간'] || '']));

  const names = ['programs', 'courses', 'prerequisites', 'sections', 'graduation', 'recognitions', 'limits', 'equivalents'];
  const texts = {};
  for (const n of names) texts[n] = await fetchText('data/' + n + '.csv');
  const E2 = window.CurtEngine, kb = E2.KB(texts);

  const offSlots = (txt) => {
    const out = [];
    for (const part of (txt || '').split(';').map((x) => x.trim()).filter(Boolean)) {
      const m = part.match(/^(월|화|수|목|금)\s*(\d{1,2})\s*-\s*(\d{1,2})$/);
      if (!m) continue;
      for (const p of E2.PERIODS) if (8 + p >= +m[2] && 8 + p + 1 <= +m[3]) out.push([m[1], p]);
    }
    return out;
  };
  const mean2 = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
  const metricFrom = (order, courses) => {
    const R = courses.length, n = order.length;
    const rankOf = new Map(order.map((c, i) => [c, i + 1]));
    const top = (k) => new Set(order.slice(0, k));
    const hit = (k) => { const t = top(k); return courses.filter((c) => t.has(c.code)).length / R; };
    const ranks = courses.map((c) => rankOf.get(c.code)).filter(Boolean);
    const pc = ranks.map((r) => (n > 1 ? 1 - (r - 1) / (n - 1) : 1));
    return { hitR: hit(R), hit10: hit(10), hit20: hit(20), pctile: pc.length ? mean2(pc) : 0, inCand: ranks.length / R, n };
  };

  const res = { A: [], B: [], C: [] }, tt = { A: [], B: [], C: [] }, candOverlap = [];
  const w = { ...CONFIG.weights };
  const defUpper = E2.PREF_WEIGHTS.upper_year_for_1st;
  for (const s of built.students) {
    // A: app.js
    const p = prepare(s, false);
    if (!p.cands.length) continue;
    const mA = metrics(p, w);
    res.A.push({ hitR: mA.hitR, hit10: mA.hit10, hit20: mA.hit20, pctile: mA.pctile, inCand: mA.inCand / mA.R, n: mA.n });
    const t = timetableCompare(s, w); if (!t.error) tt.A.push(t);
    const candA = new Set(p.cands.map((c) => c.code));
    // B, C: index2
    for (const [key, upper] of [['B', defUpper], ['C', 1]]) {
      E2.PREF_WEIGHTS.upper_year_for_1st = upper;
      const st = E2.makeStudent({ program: s.program, adm_year: s.admYear, grade: s.grade, term: s.term,
        completed: s.completed, max_credits: s.target, off_slots: offSlots(rawBlock.get(s.id)) });
      const r = E2.predict(kb, st, 2);
      const order = r.eligible.slice().sort((a, b) => b.score - a.score || a.code.localeCompare(b.code)).map((e) => e.code);
      res[key].push(metricFrom(order, s.courses));
      const actual = new Set(s.courses.map((c) => c.code));
      const plans = r.picked.map(([, pl]) => {
        const codes = pl.items.map(([e]) => e.code);
        const inter = codes.filter((c) => actual.has(c)).length, uni = new Set([...codes, ...actual]).size;
        return uni ? inter / uni : 0;
      });
      if (plans.length) tt[key].push({ best: Math.max(...plans), first: plans[0] });
      if (key === 'B') {
        const candB = new Set(order);
        const inter = [...candA].filter((c) => candB.has(c)).length, uni = new Set([...candA, ...candB]).size;
        candOverlap.push({ id: s.id, a: candA.size, b: candB.size, j: uni ? inter / uni : 0,
          onlyA: [...candA].filter((c) => !candB.has(c)), onlyB: [...candB].filter((c) => !candA.has(c)) });
      }
    }
    E2.PREF_WEIGHTS.upper_year_for_1st = defUpper;
  }
  const sum = (arr, ttArr) => ({
    students: arr.length,
    hitR: mean2(arr.map((x) => x.hitR)), hit10: mean2(arr.map((x) => x.hit10)), hit20: mean2(arr.map((x) => x.hit20)),
    pctile: mean2(arr.map((x) => x.pctile)), inCand: mean2(arr.map((x) => x.inCand)), meanCand: mean2(arr.map((x) => x.n)),
    jBest: mean2(ttArr.map((x) => x.best)), jFirst: mean2(ttArr.map((x) => x.first)), ttN: ttArr.length,
  });
  const onlyA = {}, onlyB = {};
  candOverlap.forEach((c) => { c.onlyA.forEach((x) => (onlyA[x] = (onlyA[x] || 0) + 1)); c.onlyB.forEach((x) => (onlyB[x] = (onlyB[x] || 0) + 1)); });
  const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 8);
  return { A: sum(res.A, tt.A), B: sum(res.B, tt.B), C: sum(res.C, tt.C),
    candJaccard: mean2(candOverlap.map((c) => c.j)), meanA: mean2(candOverlap.map((c) => c.a)), meanB: mean2(candOverlap.map((c) => c.b)),
    onlyA: top(onlyA), onlyB: top(onlyB), log: built.log.length };
}
window.compareEngines = compareEngines;
