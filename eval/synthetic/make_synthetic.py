# -*- coding: utf-8 -*-
"""합성(가상) 학생 시간표 데이터 만들기  -  실제 학생 데이터가 아닙니다.

실제 응답이 부족할 때 평가 도구(evaluate.html)와 태그 기반 추천(단어 유사도)을 시험하려고 만듭니다.
  python make_synthetic.py            -> students_synthetic.csv, student_courses_synthetic.csv
시드가 고정되어 있어 같은 데이터가 다시 만들어집니다(SEED를 바꾸면 다른 데이터).

만드는 규칙(지도교수 면담 11/26 이후 팀 합의 내용)
- 학번: 디지털경영 2020~2026, 글로벌경영 2021~2026(2020학번 글로벌경영은 교육과정 데이터가 없어 뺌), 학번마다 10명
- 학년: 학번에서 예상되는 학년(e)을 기준으로 e(60%), e-1(30%), e-2(10%) 중 무작위(휴학 등 반영). 2026학번은 1학년만.
- 1학년: 학문의기초 우선. 2학년: 학문의기초 + 전공필수 2개 이상. 3학년: 학문의기초 + 전공필수 4개 이상(개설된 전공필수가 모자라면 있는 만큼).
- 4학년: 이수 이력이 많고 졸업요건 때문에 전공선택 2~4개만 남음. 월/금 공강, 아침 피하기를 자주 반영.
- 피하고 싶은 시간: 아침, 요일 공강(월/금 많음), 점심, 저녁, 특정 요일 오전/오후 중 무작위. 시간표는 이 시간을 피해서 짬.
- 선택 이유는 과목 성격에 맞춰 무작위(전공필수 과목이면 '전공필수'가 자주 붙는 식).
- 비고(덧붙이고 싶은 말): 6개 문구 중 하나를 무작위로 넣음(과목 선택과는 상관없이 무작위).
"""
import csv, os, random, collections

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, '..', '..', 'data')
TERM = '2026-2'
SEED = 20261203
PER_GROUP = 10
MAJOR_YEARS = {'DIGB': range(2020, 2027), 'GLOB': range(2021, 2027)}
TARGET_OPTIONS = [9, 12, 15, 16, 17, 18, 19, 20, 21]
REMARKS = ['특정교수님은 피하고 싶음', '시험있는 과목싫음', '팀플 싫음', '발표 싫음', 'pass/fail 과목 원함', 'mooc강의 원함']
DAYS = ['월', '화', '수', '목', '금']


def rd(name):
    with open(os.path.join(DATA, name + '.csv'), encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))


courses = rd('courses')
sections = [s for s in rd('sections') if s['학기'] == TERM]
recs = rd('recognitions')
prereq = rd('prerequisites')
FOLLOWUP = {p['선수과목코드'] for p in prereq}          # 다른 과목의 선수과목인 과목(후속과목 이유 대상)

SEC = collections.defaultdict(list)                      # 과목코드 -> [(분반, 점유 시간칸)]
for s in sections:
    slots = set()
    for k in '12':
        d = s['요일' + k]
        if d:
            a, b = int(s['시작시각' + k].split(':')[0]), int(s['종료시각' + k].split(':')[0])
            slots |= {(d, h) for h in range(a, b + 1)}
    SEC[s['과목코드']].append((s['분반'], slots))


def gnum(v, default=2):
    return int(v) if str(v).strip().isdigit() else default


def info(code, major, y):
    for c in courses:
        if c['과목코드'] == code and c['전공코드'] == major and int(c['적용시작입학연도']) <= y <= int(c['적용종료입학연도']):
            return dict(cat=c['교과구분'], grade=gnum(c['권장학년']), credit=gnum(c['학점'], 3), name=c['과목명'])
    for r in recs:
        if r['과목코드'] == code and r['인정전공코드'] == major and int(r['적용시작입학연도']) <= y <= int(r['적용종료입학연도']):
            base = next((c for c in courses if c['과목코드'] == code), None)
            if base:
                return dict(cat=r['인정구분'], grade=gnum(base['권장학년']), credit=gnum(base['학점'], 3), name=base['과목명'])
    return None


ALL_CODES = sorted({c['과목코드'] for c in courses})


def complete_prob(cat, rec_grade, g):
    if g == 4:
        return {'학문의기초': .95, '전공필수': .95, '전공선택': .78}.get(cat, .5)
    if g == 3:
        return {'학문의기초': .75, '전공필수': .5, '전공선택': .45}.get(cat, .4)
    return {'학문의기초': .5, '전공필수': .5, '전공선택': .3}.get(cat, .3)


def make_blocks(g, rng):
    """피하고 싶은 시간 목록 [(요일, 시작, 끝)]. 4학년은 월/금 공강과 아침 피하기를 자주."""
    blocks = []
    if g == 4:
        if rng.random() < .8:
            blocks += [(d, 9, 19) for d in rng.choice([['월'], ['금'], ['월', '금']])]
        if rng.random() < .55:
            h = rng.choice([10, 11])
            blocks += [(d, 9, h) for d in DAYS]
        if rng.random() < .15:
            blocks += [(d, 12, 13) for d in DAYS]
        return blocks
    if rng.random() < .55:
        for _ in range(rng.choice([1, 1, 2])):
            kind = rng.choice(['아침', '요일공강', '요일공강', '점심', '저녁', '요일오전', '요일오후'])
            day = rng.choices(DAYS, weights=[.3, .1, .1, .1, .3])[0]
            if kind == '아침':
                h = rng.choice([10, 11, 12]); blocks += [(d, 9, h) for d in DAYS]
            elif kind == '요일공강':
                blocks.append((day, 9, 19))
            elif kind == '점심':
                blocks += [(d, 12, 13) for d in DAYS]
            elif kind == '저녁':
                blocks += [(d, 17, 19) for d in DAYS]
            elif kind == '요일오전':
                blocks.append((day, 9, 12))
            else:
                blocks.append((day, 13, 19))
    return blocks


def block_slots(blocks):
    return {(d, h) for d, a, b in blocks for h in range(a, b)}


def block_text(blocks):
    seen, out = set(), []
    for b in blocks:
        if b not in seen:
            seen.add(b); out.append(f'{b[0]} {b[1]}-{b[2]}')
    return ';'.join(out)


def make_student(major, y, rng):
    e = min(4, 2026 - y + 1)
    g = rng.choices([e, e - 1, e - 2], weights=[.6, .3, .1])[0]
    g = max(1, g)

    # 이수 이력
    completed = set()
    if g >= 2:
        for code in ALL_CODES:
            i = info(code, major, y)
            if not i: continue
            ok = i['grade'] <= g if g == 4 else i['grade'] < g
            if ok and rng.random() < complete_prob(i['cat'], i['grade'], g):
                completed.add(code)
    # 선수과목: 후속 과목을 들었으면 선수과목도 들은 것으로
    for p in prereq:
        if p['과목코드'] in completed:
            completed.add(p['선수과목코드'])

    def eligible_now():
        out = []
        for code in SEC:
            i = info(code, major, y)
            if not i or code in completed: continue
            if any(p['과목코드'] == code and p['선수과목코드'] not in completed and p['구분'] == '필수' for p in prereq): continue
            out.append((code, i))
        return out

    # 2·3학년은 전공필수 최소 개수를 맞추기 위해 개설된 전공필수가 모자라면 이수 이력을 줄임
    need_r = {2: 2, 3: 4}.get(g, 0)
    if need_r:
        for _ in range(20):
            R = [c for c, i in eligible_now() if i['cat'] == '전공필수']
            if len(R) >= need_r: break
            back = [c for c in completed if c in SEC and (info(c, major, y) or {}).get('cat') == '전공필수'
                    and not any(p['선수과목코드'] == c for p in prereq if p['과목코드'] in completed)]
            if not back: break
            completed.discard(rng.choice(back))

    pool = eligible_now()
    blocks = make_blocks(g, rng)

    for _ in range(8):                                   # 피하고 싶은 시간 때문에 안 풀리면 하나씩 줄임
        best = None
        for _try in range(300):
            res = try_pick(pool, g, blocks, rng)
            if res is not None:
                best = res; break
        if best is not None or not blocks:
            break
        blocks = blocks[:-1] if len(blocks) > 1 else []
    if best is None:
        blocks = []                                      # 끝내 안 풀리면 제외 시간을 모두 없애고 다시 짬
        best = try_pick(pool, g, blocks, rng, strict=False) or []
    return dict(major=major, year=y, grade=g, completed=sorted(completed), blocks=blocks, picks=best, info={c: i for c, i in pool})


def try_pick(pool, g, blocks, rng, strict=True):
    used = set(block_slots(blocks))
    chosen = []                                          # (과목코드, 분반)

    def add(code):
        opts = SEC[code][:]
        rng.shuffle(opts)
        for secno, slots in opts:
            if not (slots & used):
                used.update(slots); chosen.append((code, secno)); return True
        return False

    def take(cands, n):
        cands = sorted(cands, key=lambda ci: abs(ci[1]['grade'] - g) + rng.random() * 1.5)
        got = 0
        for code, _i in cands:
            if got >= n: break
            if add(code): got += 1
        return got

    B = [(c, i) for c, i in pool if i['cat'] == '학문의기초']
    R = [(c, i) for c, i in pool if i['cat'] == '전공필수']
    E = [(c, i) for c, i in pool if i['cat'] == '전공선택']

    def feasible(cands):                                 # 피하고 싶은 시간만 고려했을 때 들을 수 있는 과목 수
        return sum(1 for c, _ in cands if any(not (s & block_slots(blocks)) for _n, s in SEC[c]))

    if g == 1:
        take(B, rng.randint(3, 4)); take(R + E, rng.randint(1, 2))
        need = min(3, feasible(B) + feasible(R + E))
    elif g == 2:
        take(B, rng.randint(1, 3)); take(R, rng.randint(2, 3)); take([x for x in E if x[1]['grade'] <= 3], rng.randint(0, 2))
        need = min(2, feasible(R))
    elif g == 3:
        take(B, rng.randint(0, 2)); take(R, rng.randint(4, 5)); take([x for x in E if x[1]['grade'] <= 4], rng.randint(0, 2))
        need = min(4, feasible(R))
    else:
        take(R, 3); take(B, 1); take(E, rng.randint(2, 4))
        need = 0
    nR = sum(1 for c, _ in chosen if any(c == r for r, _i in R))
    if strict:
        if len(chosen) < 2 and (pool): return None
        if g in (2, 3) and nR < need: return None
        if g == 4 and len(chosen) < 2 and feasible(R + E) >= 2: return None
    return chosen


def reasons_for(code, secno, st, rng):
    i = st['info'][code]
    g = st['grade']
    r = []
    if i['cat'] == '전공필수' and rng.random() < .95: r.append('전공필수')
    gr = .8 if i['cat'] == '학문의기초' else (.5 if i['cat'] == '전공필수' else (.9 if g == 4 else .35))
    if rng.random() < gr: r.append('졸업요건')
    if (i['grade'] == g and rng.random() < .7) or (i['grade'] < g and rng.random() < .5): r.append('학년적합')
    if (code in FOLLOWUP and rng.random() < .7) or rng.random() < .06: r.append('후속과목')
    if rng.random() < (.5 if i['cat'] == '전공선택' else .12): r.append('관심')
    slots = dict(SEC[code])[secno]
    if st['blocks'] and rng.random() < .6: r.append('시간대')
    elif rng.random() < .12: r.append('시간대')
    if rng.random() < .12: r.append('교수')
    if rng.random() < .10: r.append('친구')
    if rng.random() < .15: r.append('난이도')
    memo = ''
    if rng.random() < .05:
        r.append('기타'); memo = '다른 과목과 시간이 맞아서'
    if not r: r.append('관심')
    order = ['전공필수', '졸업요건', '학년적합', '후속과목', '관심', '시간대', '교수', '친구', '난이도', '기타']
    return [x for x in order if x in r], memo


def main():
    rng = random.Random(SEED)
    students, rows = [], []
    n = 0
    for major, years in MAJOR_YEARS.items():
        for y in years:
            for _ in range(PER_GROUP):
                n += 1
                sid = f'SYN{n:03d}'
                st = make_student(major, y, rng)
                credit = sum(st['info'][c]['credit'] for c, _ in st['picks'])
                want = credit + 3 * rng.randint(0, 2)               # 교양 등 데이터에 없는 과목 몫
                target = next((t for t in TARGET_OPTIONS if t >= want), 21)
                remark = rng.choice(REMARKS)
                students.append([sid, major, y, st['grade'], TERM, target, ';'.join(st['completed']), block_text(st['blocks']), '예', remark])
                for code, secno in sorted(st['picks']):
                    rs, memo = reasons_for(code, secno, st, rng)
                    rows.append([sid, TERM, code, secno, ';'.join(rs), memo])
    with open(os.path.join(HERE, 'students_synthetic.csv'), 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(['학생ID', '전공코드', '입학연도', '현재학년', '수강학기', '목표학점', '이수과목', '제외시간', '동의여부', '비고'])
        w.writerows(students)
    with open(os.path.join(HERE, 'student_courses_synthetic.csv'), 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(['학생ID', '학기', '과목코드', '분반', '선택이유', '이유메모'])
        w.writerows(rows)
    print(f'학생 {len(students)}명, 선택 과목 {len(rows)}행을 저장했습니다.')


if __name__ == '__main__':
    main()
