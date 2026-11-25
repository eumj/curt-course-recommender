# -*- coding: utf-8 -*-
"""
CURT 지식 기반(제약 기반) 시간표 추천 — 뼈대 코드
=====================================================

실행:   python curt_kb_timetable.py                 (가상 데이터로 시연 학생 3명 실행)
        python curt_kb_timetable.py --data data      (CURT 실제 data 폴더로 실행)

처음 실행하면 같은 폴더에 data_kb/ (가상 데이터 CSV)가 없을 때 만들어집니다. 웹 화면은 ?data=kb 로 같은 데이터를 씁니다.
CSV 열 이름은 CURT 웹 프로토타입(data/*.csv)과 같고, equivalents.csv(동일과목)만 새로 추가했습니다.
가상 데이터의 과목 시간·선수과목은 시연용으로 지어낸 값이며, 확인상태가 모두 '예시'입니다.

지식 기반 추천의 구성 요소와 코드 위치
  ① 지식 베이스     [1] load_kb(), validate_kb()        CSV → 과목·규칙·관계
  ② 사용자 요구사항 [2] Student                          학번·학년·이수 과목·학점·공강·고정·장바구니
  ③ 매칭(추론)      [3] filter_courses()                 반드시 지킬 규칙(학교 규칙 + 학생 조건)
                    [4] score_course()                   우리가 정한 판단 기준(가중치)
                    [5] enumerate_timetables()           조건을 지키는 조합을 모두 찾고 목표별 최적안 선택
  ④ 설명            [6] print_*()                        추천 이유, 제외 이유, 졸업요건 변화

필요한 것: Python 3.8 이상 (외부 라이브러리 없음).
선택: pip install pulp 를 하면 정수계획법(ILP)으로도 풀어 결과를 비교합니다.
"""
import argparse
import csv
import os
import sys
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, field

BASE = os.path.dirname(os.path.abspath(__file__))
SAMPLE_DIR = os.path.join(BASE, 'data_kb')        # 웹에서는 ?data=kb 로 같은 데이터를 본다
DAYS = ['월', '화', '수', '목', '금']
PERIODS = range(1, 10)            # 1교시 09:00~09:50 … 9교시 17:00~17:50 (50분 수업)
CAT2REQ = {'전공필수': '전공필수학점', '전공선택': '전공선택학점', '학문의기초': '학문의기초학점'}

# 우리가 정하는 판단 기준(가중치). 합이 1이 되게 둔다. AHP 설문 등으로 근거를 만든 뒤 바꾼다.
WEIGHTS = {
    'core':   0.30,   # 이수구분 중요도 (전공필수 > 학문의기초 > 전공선택)
    'grade':  0.20,   # 권장 학년 적합성
    'grad':   0.25,   # 졸업요건 기여 (아직 학점이 남은 요건을 채우는가)
    'link':   0.15,   # 후속 과목 연결성 (이 과목이 다른 과목의 선수과목인가)
    'basket': 0.10,   # 장바구니(학생이 관심 표시)
}


# ═════════════════════════════════════════════════════════════════════════════
# [0] 가상 데이터셋 만들기 (CURT CSV와 같은 열 구조)
# ═════════════════════════════════════════════════════════════════════════════
SRC, ST = 'S-900', '예시'

# (과목코드, 과목명, 전공코드, 권장학년, 개설학기, 20~23학번 이수구분, 24학번~ 이수구분, 인정그룹)
COURSE_BASE = [
    ('DIGB163', '스프레드시트활용',                 'DIGB', 1, '매학기', '학문의기초', '학문의기초', ''),
    ('DIGB164', '비즈니스프로그래밍',               'DIGB', 1, '매학기', '학문의기초', '학문의기초', ''),
    ('DIGB173', '디지털비즈니스의이해',             'DIGB', 1, '2학기', '전공필수', '전공선택', ''),
    ('DIGB174', '디지털경영수학',                   'DIGB', 1, '2학기', '전공선택', '전공필수', ''),
    ('DIGB217', '응용경영통계',                     'DIGB', 2, '1학기', '전공선택', '전공필수', ''),
    ('DIGB225', '머신러닝',                         'DIGB', 2, '2학기', '전공선택', '전공필수', ''),
    ('DIGB231', '시스템분석및설계',                 'DIGB', 2, '2학기', '전공필수', '전공선택', ''),
    ('DIGB241', '디지털마케팅',                     'DIGB', 2, '2학기', '전공필수', '전공필수', ''),
    ('DIGB243', '디지털디자인사고',                 'DIGB', 2, '2학기', '전공선택', '전공선택', ''),
    ('DIGB244', '디지털창업',                       'DIGB', 2, '2학기', '전공선택', '전공선택', ''),
    ('DIGB249', '데이터베이스설계',                 'DIGB', 2, '1학기', '전공필수', '전공선택', ''),
    ('DIGB251', '파이썬을활용한BusinessDataAnalytics', 'DIGB', 2, '매학기', '전공선택', '전공필수', ''),
    ('DIGB337', '경영계량분석',                     'DIGB', 3, '2학기', '전공선택', '전공필수', ''),
    ('DIGB338', '경영과학',                         'DIGB', 3, '2학기', '전공선택', '전공선택', ''),
    ('DIGB343', '비즈니스분석및BI',                 'DIGB', 3, '2학기', '전공선택', '전공선택', ''),
    ('DIGB344', '마케터를위한데이터분석',           'DIGB', 3, '2학기', '전공선택', '전공선택', ''),
    ('DIGB345', '마케터를위한데이터분석심화',       'DIGB', 3, '1학기', '전공선택', '전공선택', ''),
    ('DIGB352', '디지털비즈니스캡스톤디자인Ⅰ',      'DIGB', 3, '2학기', '전공선택', '전공선택', ''),
    ('DIGB363', '웹어플리케이션Ⅰ',                  'DIGB', 3, '2학기', '전공선택', '전공선택', ''),
    ('DIGB364', '웹어플리케이션Ⅱ',                  'DIGB', 3, '1학기', '전공선택', '전공선택', ''),
    ('DIGB368', '데이터기반개인화전략과추천시스템', 'DIGB', 3, '2학기', '전공선택', '전공선택', ''),
    ('DIGB441', '알고리즘투자전략',                 'DIGB', 4, '2학기', '전공선택', '전공선택', ''),
    ('DIGB444', '디지털경영세미나',                 'DIGB', 4, '2학기', '전공선택', '전공선택', ''),
    # 글로벌경영 개설 (디지털경영에서 타과 인정)
    ('GLOB164', '회계정보의이해',                   'GLOB', 1, '매학기', '학문의기초', '학문의기초', ''),
    ('GLOB341', '경영계량분석',                     'GLOB', 3, '2학기', '전공선택', '전공선택', ''),
    ('GLOB347', '데이터사이언스개론',               'GLOB', 3, '2학기', '전공선택', '전공선택', ''),
    ('GLOB442', '경영과학',                         'GLOB', 4, '2학기', '전공선택', '전공선택', ''),
    # 크림슨산학융합원 개설 (디지털경영 전공선택 인정, 최대 9학점)
    ('EICI131', '산학협력프로젝트Ⅰ',               'EICI', 3, '매학기', '전공선택', '전공선택', 'EICI'),
    ('EICI132', '산학협력프로젝트Ⅱ',               'EICI', 3, '매학기', '전공선택', '전공선택', 'EICI'),
    ('EICI133', '산학협력프로젝트Ⅲ',               'EICI', 3, '1학기', '전공선택', '전공선택', 'EICI'),
    ('EICI134', '산학협력프로젝트Ⅳ',               'EICI', 3, '매학기', '전공선택', '전공선택', 'EICI'),
]

# 2026-2 개설 강좌: 과목코드 → 분반 목록, 분반 = 수업 목록 [(요일, 시작교시, 끝교시)] (최대 2회)
SECTION_PLAN = {
    'DIGB163': [[('수', 4, 4), ('금', 5, 6)]],
    'DIGB164': [[('월', 9, 9), ('수', 8, 9)]],
    'DIGB173': [[('화', 1, 2), ('목', 1, 1)]],
    'DIGB174': [[('월', 1, 2), ('수', 1, 1)]],
    'DIGB225': [[('월', 5, 6), ('수', 5, 5)]],
    'DIGB231': [[('화', 9, 9), ('목', 8, 9)]],
    'DIGB241': [[('월', 3, 4), ('수', 3, 3)]],
    'DIGB243': [[('목', 6, 8)]],
    'DIGB244': [[('월', 7, 8), ('수', 7, 7)]],
    'DIGB251': [[('화', 3, 4), ('목', 3, 3)], [('금', 1, 3)]],          # 분반 2개
    'DIGB337': [[('화', 5, 6), ('목', 5, 5)]],
    'DIGB338': [[('수', 8, 9), ('금', 4, 4)]],
    'DIGB343': [[('월', 1, 1), ('금', 1, 2)]],
    'DIGB344': [[('월', 5, 6), ('수', 6, 6)]],
    'DIGB352': [[('목', 3, 5)]],
    'DIGB363': [[('수', 2, 4)]],
    'DIGB368': [[('화', 7, 8), ('목', 7, 7)]],
    'DIGB441': [[('화', 1, 2), ('목', 2, 2)]],
    'DIGB444': [[('금', 7, 9)]],
    'GLOB164': [[('화', 3, 4), ('목', 4, 4)]],
    'GLOB341': [[('월', 7, 8), ('금', 3, 3)]],
    'GLOB347': [[('수', 7, 9)]],
    'GLOB442': [[('화', 5, 6), ('목', 6, 6)]],
    'EICI131': [[('금', 4, 6)]],
    'EICI132': [[('금', 1, 3)]],
    'EICI134': [[('금', 7, 9)]],
}

PREREQ_PLAN = [  # (과목, 선수과목, 필수/권장)
    ('DIGB225', 'DIGB251', '필수'), ('DIGB343', 'DIGB249', '필수'),
    ('DIGB345', 'DIGB344', '필수'), ('DIGB364', 'DIGB363', '필수'),
    ('DIGB337', 'DIGB217', '권장'), ('DIGB344', 'DIGB241', '권장'),
    ('DIGB368', 'DIGB251', '권장'), ('DIGB441', 'DIGB251', '권장'),
    ('DIGB352', 'DIGB243', '권장'),
]


def hhmm(p, end=False):
    return f'{8 + p:02d}:{50 if end else 0:02d}'


def write_csv(path, header, rows):
    with open(path, 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def make_sample_data(d):
    os.makedirs(d, exist_ok=True)
    out = lambda name, header, rows: write_csv(os.path.join(d, name + '.csv'), header, rows)

    out('programs', ['전공코드', '전공명', '소속', '상태'], [
        ['DIGB', '디지털경영전공', '융합경영학부', '확인됨'],
        ['GLOB', '글로벌경영전공', '융합경영학부', '미구축'],
        ['EICI', '크림슨산학융합원', '크림슨산학융합원', '미구축']])
    out('sources', ['출처번호', '자료명', '자료유형', '위치', '기준일', '적용대상', '검토자', '확인상태'], [
        [SRC, 'CURT 지식 기반 모델 시연용 가상 데이터', '예시', 'curt_kb_timetable.py', '2026-10-28', '시연용', '', ST]])

    rows = []
    for code, name, prog, g, sem, c_old, c_new, grp in COURSE_BASE:
        if prog != 'DIGB' or c_old == c_new:            # 학번에 따라 달라지지 않으면 한 행
            rows.append([code, name, 3, prog, c_new, g, sem, 2020, 2099, SRC, ST, '', grp])
        else:                                            # 학번에 따라 이수구분이 다르면 두 행
            rows.append([code, name, 3, prog, c_old, g, sem, 2020, 2023, SRC, ST, '', grp])
            rows.append([code, name, 3, prog, c_new, g, sem, 2024, 2099, SRC, ST, '', grp])
    out('courses', ['과목코드', '과목명', '학점', '전공코드', '교과구분', '권장학년', '개설학기',
                    '적용시작입학연도', '적용종료입학연도', '출처번호', '확인상태', '비고', '인정그룹'], rows)

    out('prerequisites', ['과목코드', '선수과목코드', '구분', '출처번호', '확인상태'],
        [[a, b, k, SRC, ST] for a, b, k in PREREQ_PLAN])

    rows = []
    for code, secs in SECTION_PLAN.items():
        for i, meets in enumerate(secs, 1):
            m = [[day, hhmm(s), hhmm(e, end=True)] for day, s, e in meets] + [['', '', '']]
            rows.append(['2026-2', code, f'{i:02d}', *m[0], *m[1], SRC, ST])
    out('sections', ['학기', '과목코드', '분반', '요일1', '시작시각1', '종료시각1',
                     '요일2', '시작시각2', '종료시각2', '출처번호', '확인상태'], rows)

    out('graduation', ['전공코드', '적용시작입학연도', '적용종료입학연도', '요건구분', '필요학점', '비고', '출처번호', '확인상태'], [
        ['DIGB', 2020, 2023, '총이수학점', 130, '', SRC, ST], ['DIGB', 2020, 2023, '전공필수학점', 15, '', SRC, ST],
        ['DIGB', 2020, 2023, '전공선택학점', 30, '', SRC, ST], ['DIGB', 2020, 2023, '학문의기초학점', 6, '', SRC, ST],
        ['DIGB', 2024, 2099, '총이수학점', 130, '', SRC, ST], ['DIGB', 2024, 2099, '전공필수학점', 18, '', SRC, ST],
        ['DIGB', 2024, 2099, '전공선택학점', 27, '', SRC, ST], ['DIGB', 2024, 2099, '학문의기초학점', 6, '', SRC, ST]])

    rec = [[c, 'DIGB', '전공선택', 2020, 2099, '', SRC, ST]
           for c in ['GLOB341', 'GLOB347', 'GLOB442', 'EICI131', 'EICI132', 'EICI133', 'EICI134']]
    rec += [['GLOB164', 'DIGB', '전공필수', 2020, 2023, '20~23학번은 전공필수로 인정', SRC, ST],
            ['GLOB164', 'DIGB', '학문의기초', 2024, 2099, '24학번부터 학문의기초로 인정', SRC, ST]]
    out('recognitions', ['과목코드', '인정전공코드', '인정구분', '적용시작입학연도', '적용종료입학연도', '비고', '출처번호', '확인상태'], rec)

    out('limits', ['그룹코드', '그룹명', '전공코드', '적용시작입학연도', '적용종료입학연도', '최대인정학점', '비고', '출처번호', '확인상태'], [
        ['EICI', '크림슨산학융합원 개설 과목', 'DIGB', 2020, 2099, 9, '', SRC, ST]])

    # 새 파일: 동일과목 (둘 중 하나만 인정 → 하나를 들었으면 다른 하나는 추천하지 않고, 한 시간표에 함께 넣지 않음)
    out('equivalents', ['과목코드', '동일과목코드', '비고', '출처번호', '확인상태'], [
        ['DIGB337', 'GLOB341', '경영계량분석 (디지털경영·글로벌경영 개설)', SRC, ST],
        ['DIGB338', 'GLOB442', '경영과학 (디지털경영·글로벌경영 개설)', SRC, ST]])


# ═════════════════════════════════════════════════════════════════════════════
# [1] 지식 베이스: CSV 읽기와 점검
# ═════════════════════════════════════════════════════════════════════════════
def read_csv(path, required=True):
    if not os.path.exists(path):
        if required:
            sys.exit(f'필수 파일이 없습니다: {path}')
        return []
    with open(path, encoding='utf-8-sig', newline='') as f:
        return [{k.strip(): (v or '').strip() for k, v in row.items() if k} for row in csv.DictReader(f)]


def to_int(v, default=0):
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return default


def to_min(t):
    h, m = t.split(':')[:2]
    return int(h) * 60 + int(m)


def in_range(row, year):
    return row['_from'] <= year <= row['_to']


class KB:
    """지식 베이스: 과목, 규칙, 관계를 한곳에 모은 것."""

    def __init__(self, d):
        r = lambda n, req=True: read_csv(os.path.join(d, n + '.csv'), req)
        self.dir = d
        self.programs = r('programs')
        self.courses = r('courses')
        self.prereqs = r('prerequisites')
        self.sections_raw = r('sections')
        self.graduation = r('graduation', False)
        self.recognitions = r('recognitions', False)
        self.limits = r('limits', False)
        self.equivalents = r('equivalents', False)
        for rows in (self.courses, self.graduation, self.recognitions, self.limits):
            for x in rows:
                x['_from'] = to_int(x.get('적용시작입학연도'), 0)
                x['_to'] = to_int(x.get('적용종료입학연도'), 9999)
        for c in self.courses:
            c['학점'] = to_int(c['학점'], 3)
            c['권장학년'] = to_int(c['권장학년'], 0)
        self.errors = []
        self.sections = self._parse_sections()
        self.errors += validate_kb(self)

        # 관계(그래프의 간선)
        self.equiv_group = {}                     # 과목코드 → 동일과목 묶음 대표코드
        for e in self.equivalents:
            a, b = e['과목코드'], e['동일과목코드']
            g = self.equiv_group.get(a) or self.equiv_group.get(b) or min(a, b)
            self.equiv_group[a] = self.equiv_group[b] = g
        self.prereq_of = defaultdict(list)        # 과목 → [(선수과목, 구분)]
        self.unlocks = defaultdict(list)          # 선수과목 → [(후속 과목, 구분)]
        for p in self.prereqs:
            self.prereq_of[p['과목코드']].append((p['선수과목코드'], p['구분']))
            self.unlocks[p['선수과목코드']].append((p['과목코드'], p['구분']))

    def _parse_sections(self):
        """개설 강좌 → {(학기, 과목코드): [분반]}, 분반 = 차지하는 (요일, 교시) 칸 집합."""
        out = defaultdict(list)
        for i, s in enumerate(self.sections_raw, start=2):
            slots, texts, bad = set(), [], None
            for k in ('1', '2'):
                day, st, en = s.get('요일' + k, ''), s.get('시작시각' + k, ''), s.get('종료시각' + k, '')
                if not day and not st and not en:
                    continue
                try:
                    a, b = to_min(st), to_min(en)
                except ValueError:
                    bad = f'시각 형식 오류({st}~{en})'
                    break
                if day not in DAYS:
                    bad = f'요일 오류({day})'
                elif b <= a:
                    bad = f'종료시각({en})이 시작시각({st})보다 빠름'
                elif a % 60 != 0 or b % 60 != 50:
                    bad = f'50분 수업 단위가 아님({st}~{en})'
                if bad:
                    break
                ps = [p for p in PERIODS if a <= (8 + p) * 60 and (8 + p) * 60 + 50 <= b]
                slots |= {(day, p) for p in ps}
                texts.append(f'{day}{ps[0]}' + (f'-{ps[-1]}' if len(ps) > 1 else ''))
            if bad or not slots:
                self.errors.append(f'sections.csv {i}행 {s.get("과목코드")} {s.get("분반")}분반: '
                                   f'{bad or "수업 시간이 없음"} → 이 분반은 제외')
                continue
            term = s['학기'].strip()
            out[(term, s['과목코드'])].append({
                'code': s['과목코드'], 'sec': s['분반'].zfill(2),
                'slots': frozenset(slots), 'text': ', '.join(texts) + '교시'})
        return out

    def course_row(self, code, year):
        return next((c for c in self.courses if c['과목코드'] == code and in_range(c, year)), None)

    def limit_cap(self, group, program, year):
        l = next((l for l in self.limits if l['그룹코드'] == group and l['전공코드'] == program
                  and in_range(l, year)), None)
        return to_int(l['최대인정학점'], None) if l else None


def validate_kb(kb):
    """데이터 점검: 규칙끼리 모순되거나 존재하지 않는 과목을 가리키는 행을 찾는다."""
    errs = []
    codes = {c['과목코드'] for c in kb.courses}
    progs = {p['전공코드'] for p in kb.programs}
    by_code = defaultdict(list)
    for c in kb.courses:
        by_code[c['과목코드']].append(c)
        if c['_from'] > c['_to']:
            errs.append(f'courses.csv {c["과목코드"]}: 적용시작입학연도가 적용종료입학연도보다 큼')
    for code, rows in by_code.items():
        for i in range(len(rows)):
            for j in range(i + 1, len(rows)):
                a, b = rows[i], rows[j]
                if a['_from'] <= b['_to'] and b['_from'] <= a['_to']:
                    errs.append(f'courses.csv {code}: 입학연도 범위가 겹치는 행이 있음')
    for p in kb.prereqs:
        for k in ('과목코드', '선수과목코드'):
            if p[k] not in codes:
                errs.append(f'prerequisites.csv {p[k]}: 과목 목록에 없는 코드')
    for s in kb.sections_raw:
        if s['과목코드'] not in codes:
            errs.append(f'sections.csv {s["과목코드"]}: 과목 목록에 없는 코드')
    for r in kb.recognitions:
        if r['과목코드'] not in codes:
            errs.append(f'recognitions.csv {r["과목코드"]}: 과목 목록에 없는 코드')
        if r['인정전공코드'] not in progs:
            errs.append(f'recognitions.csv {r["과목코드"]}: 전공 목록에 없는 인정전공코드 {r["인정전공코드"]}')
    for e in kb.equivalents:
        for k in ('과목코드', '동일과목코드'):
            if e[k] not in codes:
                errs.append(f'equivalents.csv {e[k]}: 과목 목록에 없는 코드')
    groups = {l['그룹코드'] for l in kb.limits}
    for c in kb.courses:
        if c.get('인정그룹') and c['인정그룹'] not in groups:
            errs.append(f'courses.csv {c["과목코드"]}: 인정그룹 {c["인정그룹"]}가 limits.csv에 없음')
    return errs


def pool_for(kb, program, year):
    """학번 요건 적용: 이 학생에게 적용되는 과목(자기 전공 + 타과 인정)과 그 이수구분."""
    pool = {}
    for c in kb.courses:
        if c['전공코드'] in (program, 'COMMON') and in_range(c, year):
            pool[c['과목코드']] = dict(c, 인정='')
    for r in kb.recognitions:
        if r['인정전공코드'] != program or not in_range(r, year) or r['과목코드'] in pool:
            continue
        c = kb.course_row(r['과목코드'], year)
        if c:
            pool[c['과목코드']] = dict(c, 교과구분=r['인정구분'] or '전공선택', 인정=c['전공코드'])
    return pool


# ═════════════════════════════════════════════════════════════════════════════
# [2] 사용자 요구사항
# ═════════════════════════════════════════════════════════════════════════════
@dataclass
class Student:
    label: str
    program: str
    adm_year: int                 # 학번 앞 4자리(입학연도) → 적용 교육과정 결정
    grade: int
    term: str                     # 예: '2026-2'
    completed: set
    max_credits: int
    min_credits: int = None       # 비우면 최대 - 3
    off_days: list = field(default_factory=list)     # 공강 원하는 요일
    off_slots: list = field(default_factory=list)    # 빼고 싶은 칸 [('월', 1), ...]
    fixed: list = field(default_factory=list)        # 꼭 넣을 과목
    basket: list = field(default_factory=list)       # 관심 과목

    def __post_init__(self):
        if self.min_credits is None:
            self.min_credits = max(0, self.max_credits - 3)
        self.blocked = {(d, p) for d in self.off_days for p in PERIODS} | set(self.off_slots)


# ═════════════════════════════════════════════════════════════════════════════
# [3] 매칭 ① 필터링: 반드시 지킬 규칙
# ═════════════════════════════════════════════════════════════════════════════
def grad_progress(kb, st, pool, extra=()):
    """졸업요건별 (필요, 이수) 학점. 인정 한도가 있는 묶음은 한도까지만 센다."""
    reqs = {g['요건구분']: to_int(g['필요학점'])
            for g in kb.graduation if g['전공코드'] == st.program and in_range(g, st.adm_year)}
    have, group_used = defaultdict(int), defaultdict(int)
    for code in list(st.completed) + list(extra):
        c = pool.get(code)
        if not c:
            continue
        cr, counted = c['학점'], c['학점']
        if c.get('인정그룹'):
            cap = kb.limit_cap(c['인정그룹'], st.program, st.adm_year)
            if cap is not None:
                counted = max(0, min(cr, cap - group_used[c['인정그룹']]))
            group_used[c['인정그룹']] += cr
        req = CAT2REQ.get(c['교과구분'])
        if req:
            have[req] += counted
        have['총이수학점'] += cr
    return reqs, have, group_used


def filter_courses(kb, st):
    pool = pool_for(kb, st.program, st.adm_year)
    semester = st.term.split('-')[1] + '학기'
    eligible, excluded, notices = [], [], []
    done_groups = {kb.equiv_group[c] for c in st.completed if c in kb.equiv_group}

    for code, c in pool.items():
        name = c['과목명']
        warn = []
        # 규칙 1. 이미 이수한 과목
        if code in st.completed:
            continue
        # 규칙 2. 동일과목을 이미 이수
        g = kb.equiv_group.get(code)
        if g and g in done_groups:
            twin = next(x for x in st.completed if kb.equiv_group.get(x) == g)
            excluded.append((code, name, f'동일과목 이수함: {twin}'))
            continue
        # 규칙 3. 선수과목
        missing_req = [p for p, k in kb.prereq_of.get(code, []) if k == '필수' and p not in st.completed]
        if missing_req:
            excluded.append((code, name, '필수 선수과목 미이수: ' + ', '.join(missing_req)))
            continue
        warn += [f'권장 선수과목 {p} 미이수' for p, k in kb.prereq_of.get(code, [])
                 if k == '권장' and p not in st.completed]
        # 규칙 4. 이번 학기 개설 여부(폐강 포함): 개설학기 → 실제 개설 강좌
        sem = c.get('개설학기', '')
        if sem in ('1학기', '2학기') and sem != semester:
            excluded.append((code, name, f'이번 학기 미개설: {sem} 개설'))
            continue
        secs = kb.sections.get((st.term, code), [])
        if not secs:
            excluded.append((code, name, '이번 학기 개설 강좌(시간) 정보 없음'))
            continue
        if sem not in ('1학기', '2학기', '매학기'):
            warn.append('개설학기 미확인')
        # 규칙 5. 학생이 뺀 요일·시간 (고정 과목은 예외)
        fixed = code in st.fixed
        ok_secs = secs if fixed else [s for s in secs if not (s['slots'] & st.blocked)]
        if fixed and any(s['slots'] & st.blocked for s in secs):
            warn.append('고정 과목이라 제외 시간과 겹쳐도 넣음')
        if not ok_secs:
            excluded.append((code, name, '제외한 요일·시간에만 개설'))
            if c['교과구분'] == '전공필수' and 0 < c['권장학년'] <= st.grade:
                notices.append(f'{name}({c["권장학년"]}학년 권장 전공필수)은 '
                               f'{" / ".join(s["text"] for s in secs)}에만 열려서, 선택한 공강 조건으로는 넣을 수 없습니다.')
            continue
        if c.get('확인상태') in ('추정됨', '미확인'):
            warn.append(f'과목 정보 {c["확인상태"]}')
        eligible.append({'code': code, 'course': c, 'sections': ok_secs, 'warn': warn,
                         'fixed': fixed, 'eq': g or code})

    for f in st.fixed:
        if f not in {e['code'] for e in eligible}:
            why = next((r for cd, _, r in excluded if cd == f), '이 학생에게 적용되는 과목이 아니거나 이미 이수함')
            notices.append(f'고정 과목 {f}을(를) 넣을 수 없습니다: {why}')
    return pool, eligible, excluded, notices


# ═════════════════════════════════════════════════════════════════════════════
# [4] 매칭 ② 점수화: 우리가 정한 판단 기준
#     모든 점수 모듈은 같은 모양: (과목, ctx) → (0~1 점수, 이유 문장)
#     새 방법(콘텐츠 기반, 협업필터링 등)은 함수 하나 + WEIGHTS 한 줄로 추가한다.
# ═════════════════════════════════════════════════════════════════════════════
def s_core(e, ctx):
    cat = e['course']['교과구분']
    v = {'전공필수': 1.0, '학문의기초': 0.6, '전공선택': 0.3}.get(cat, 0.1)
    src = f'({e["course"]["인정"]} 개설, 타과 인정)' if e['course']['인정'] else ''
    return v, cat + src


def s_grade(e, ctx):
    g, rec = ctx['st'].grade, e['course']['권장학년']
    if not rec:
        return 0.5, None
    if rec == g:
        return 1.0, f'권장 학년({rec}학년) 일치'
    if rec < g:
        return 0.8, f'{rec}학년 권장 과목 미이수'
    if rec == g + 1:
        return 0.4, f'다음 학년({rec}학년) 권장'
    return 0.1, f'{rec}학년 권장'


def s_grad(e, ctx):
    c = e['course']
    req = CAT2REQ.get(c['교과구분'])
    if not req or req not in ctx['reqs']:
        return 0.0, None
    grp = c.get('인정그룹')
    if grp:
        cap = ctx['kb'].limit_cap(grp, ctx['st'].program, ctx['st'].adm_year)
        if cap is not None and ctx['group_used'][grp] >= cap:
            e['warn'].append(f'인정 한도({grp} {cap}학점) 도달: 졸업요건에 반영 안 됨')
            return 0.0, None
    left = ctx['reqs'][req] - ctx['have'][req]
    if left <= 0:
        return 0.0, None
    return 1.0, f'{req.replace("학점", "")} {left}학점 남음'


def s_link(e, ctx):
    nxt = [(n, k) for n, k in ctx['kb'].unlocks.get(e['code'], [])
           if n in ctx['pool'] and n not in ctx['st'].completed]
    if not nxt:
        return 0.0, None
    v = sum(1.0 if k == '필수' else 0.5 for _, k in nxt)
    names = ', '.join(ctx['pool'][n]['과목명'] for n, _ in nxt)
    return min(1.0, v / 2), f'후속 과목({names})의 선수과목'


def s_basket(e, ctx):
    return (1.0, '장바구니') if e['code'] in ctx['st'].basket else (0.0, None)


SCORERS = {'core': s_core, 'grade': s_grade, 'grad': s_grad, 'link': s_link, 'basket': s_basket}


def score_course(e, ctx):
    total, reasons = 0.0, []
    for key, fn in SCORERS.items():
        w = WEIGHTS.get(key, 0)
        if w == 0:
            continue
        v, why = fn(e, ctx)
        total += w * v
        if why:
            reasons.append(why)
    e['score'] = round(total, 4)
    e['reasons'] = reasons
    e['grad_hit'] = s_grad(dict(e, warn=[]), ctx)[0] > 0
    return e


# ═════════════════════════════════════════════════════════════════════════════
# [5] 매칭 ③ 시간표 조합: 조건을 모두 지키는 조합을 전부 찾고, 목표별로 가장 좋은 안을 고른다
#     제약: 학점 범위, 시간 충돌 없음, 과목당 분반 1개, 동일과목은 하나만, 고정 과목 포함
# ═════════════════════════════════════════════════════════════════════════════
def enumerate_timetables(cands, st, min_credits=None):
    """깊이 우선 탐색(백트래킹)으로 조건을 지키는 모든 조합을 찾는다. (조합 목록, 넣을 수 있는 최대 학점)"""
    min_cr = st.min_credits if min_credits is None else min_credits
    cands = sorted(cands, key=lambda e: (not e['fixed'], -e['score']))
    n = len(cands)
    suffix = [0] * (n + 1)                       # 남은 과목을 다 넣어도 최소 학점에 못 미치면 가지치기
    for i in range(n - 1, -1, -1):
        suffix[i] = suffix[i + 1] + cands[i]['course']['학점']
    plans, best_cr = [], [0]

    def dfs(i, chosen, used, cr, eqs):
        if cr + suffix[i] < min_cr:
            return
        if i == n:
            best_cr[0] = max(best_cr[0], cr)
            plans.append(list(chosen))
            return
        e = cands[i]
        c_cr = e['course']['학점']
        if cr + c_cr <= st.max_credits and e['eq'] not in eqs:
            for s in e['sections']:
                if used & s['slots']:
                    continue
                chosen.append((e, s))
                dfs(i + 1, chosen, used | s['slots'], cr + c_cr, eqs | {e['eq']})
                chosen.pop()
        if not e['fixed']:
            dfs(i + 1, chosen, used, cr, eqs)

    dfs(0, [], frozenset(), 0, frozenset())
    return [summarize(p, st.basket) for p in plans], best_cr[0]


def summarize(plan, basket=()):
    days = {d for _, s in plan for d, _ in s['slots']}
    return {
        'items': plan,
        'key': frozenset(e['code'] for e, _ in plan),
        'credits': sum(e['course']['학점'] for e, _ in plan),
        'score': round(sum(e['score'] for e, _ in plan), 4),
        'days': len(days),
        'cart': sum(1 for e, _ in plan if e['code'] in basket),
        'grad': sum(e['course']['학점'] * (2 if e['course']['교과구분'] == '전공필수' else 1)
                    for e, _ in plan if e['grad_hit']),
    }


PROFILES = [  # (이름, 설명, 크게 할수록 좋은 값)
    ('추천 점수형', '장바구니 과목을 먼저 넣고, 추천 점수 합이 가장 높은 조합', lambda p: (p['cart'], p['score'], p['credits'])),
    ('공강형', '등교 요일 수가 가장 적은 조합', lambda p: (-p['days'], p['cart'], p['score'])),
    ('졸업 집중형', '졸업요건(특히 전공필수)을 가장 많이 채우는 조합', lambda p: (p['grad'], p['cart'], p['score'])),
]


def pick_plans(plans):
    picked, seen = [], set()
    for name, desc, key in PROFILES:
        for p in sorted(plans, key=key, reverse=True):
            if p['key'] not in seen:
                seen.add(p['key'])
                picked.append((name, desc, p))
                break
    return picked


def ilp_check(cands, st):
    """선택: 정수계획법(0-1 ILP)으로 '추천 점수형'을 다시 풀어 전수 탐색 결과와 최적값을 비교한다.

    변수   x_k = 1 (분반 k를 넣음) / 0
    최대화 Σ 점수_k · x_k
    조건   Σ 학점_k · x_k ∈ [최소 학점, 최대 학점]
           과목마다 Σ x_k ≤ 1 (고정 과목은 = 1)
           동일과목 묶음마다 Σ x_k ≤ 1
           시간이 겹치는 두 분반 a, b:  x_a + x_b ≤ 1
    """
    try:
        import numpy as np
        from scipy.optimize import milp, LinearConstraint, Bounds
    except ImportError:
        return None                                   # scipy가 없으면 건너뜀 (pip install scipy)
    keys = [(i, j) for i, e in enumerate(cands) for j in range(len(e['sections']))]
    if not keys:
        return 'infeasible'
    n = len(keys)
    score = np.array([cands[i]['score'] for i, _ in keys])
    cr = np.array([cands[i]['course']['학점'] for i, _ in keys], dtype=float)
    rows, lo, hi = [cr], [st.min_credits], [st.max_credits]
    for i, e in enumerate(cands):
        rows.append(np.array([1.0 if k[0] == i else 0.0 for k in keys]))
        lo.append(1 if e['fixed'] else 0)
        hi.append(1)
    groups = defaultdict(set)
    for i, e in enumerate(cands):
        groups[e['eq']].add(i)
    for g in groups.values():
        if len(g) > 1:
            rows.append(np.array([1.0 if k[0] in g else 0.0 for k in keys]))
            lo.append(0)
            hi.append(1)
    for a in range(n):
        for b in range(a + 1, n):
            (i, j), (k, l) = keys[a], keys[b]
            if i != k and cands[i]['sections'][j]['slots'] & cands[k]['sections'][l]['slots']:
                r = np.zeros(n)
                r[a] = r[b] = 1
                rows.append(r)
                lo.append(0)
                hi.append(1)
    res = milp(c=-(score + 1e-4 * cr), constraints=LinearConstraint(np.vstack(rows), lo, hi),
               integrality=np.ones(n), bounds=Bounds(0, 1))
    if not res.success:
        return 'infeasible'
    return round(sum(score[a] for a in range(n) if res.x[a] > 0.5), 4)


# ═════════════════════════════════════════════════════════════════════════════
# [6] 설명과 출력
# ═════════════════════════════════════════════════════════════════════════════
def dw(s):
    return sum(2 if unicodedata.east_asian_width(ch) in 'WF' else 1 for ch in s)


def fit(s, w):
    out = ''
    for ch in s:
        if dw(out + ch) > w:
            break
        out += ch
    return out + ' ' * (w - dw(out))


def print_grid(plan):
    cell = {}
    for e, s in plan['items']:
        for slot in s['slots']:
            cell[slot] = e['course']['과목명']
    W = 12
    used_p = [p for p in PERIODS if any((d, p) in cell for d in DAYS)]
    if not used_p:
        return
    print('      ' + ''.join(fit(d, W) for d in DAYS))
    for p in range(min(used_p), max(used_p) + 1):
        print(f'  {p}교시 ' + ''.join(fit(cell.get((d, p), '·'), W) for d in DAYS))


def print_student(kb, st, show_top=8):
    line = '═' * 78
    print(f'\n{line}\n {st.label}\n{line}')
    print(f'요구사항: {st.program} {st.adm_year}학번 {st.grade}학년 · {st.term} · '
          f'{st.min_credits}~{st.max_credits}학점')
    if st.off_days or st.off_slots:
        print(f'          공강 요일 {st.off_days or "-"} · 뺀 시간 {st.off_slots or "-"}')
    if st.fixed or st.basket:
        print(f'          고정 {st.fixed or "-"} · 장바구니 {st.basket or "-"}')

    pool, eligible, excluded, notices = filter_courses(kb, st)
    reqs, have, group_used = grad_progress(kb, st, pool)
    ctx = {'kb': kb, 'st': st, 'pool': pool, 'reqs': reqs, 'have': have, 'group_used': group_used}
    for e in eligible:
        score_course(e, ctx)

    # 필터링 결과
    print(f'\n[필터링] 적용 과목 {len(pool)}개 → 이수 {len(st.completed & pool.keys())}개 제외 → '
          f'규칙으로 {len(excluded)}개 제외 → 후보 {len(eligible)}개')
    by_reason = defaultdict(list)
    for code, name, why in excluded:
        head, _, detail = why.partition(': ')
        by_reason[head].append(f'{name}({detail})' if detail else name)
    for why, names in by_reason.items():
        more = f' 외 {len(names) - 8}개' if len(names) > 8 else ''
        print(f'  - {why} [{len(names)}개]: {", ".join(names[:8])}{more}')
    for msg in notices:
        print(f'  ⚠ {msg}')

    # 점수화 결과
    print(f'\n[점수화] 후보 상위 {min(show_top, len(eligible))}개 (가중치 {WEIGHTS})')
    for e in sorted(eligible, key=lambda e: -e['score'])[:show_top]:
        print(f'  {e["score"]:.2f}  {fit(e["course"]["과목명"], 34)} {" · ".join(e["reasons"])}')

    # 시간표 조합
    limit_warn = sorted({w for e in eligible for w in e['warn'] if w.startswith('인정 한도')})
    for w in limit_warn:
        print(f'  ! {w} → 해당 과목은 졸업요건 점수 0')

    plans, _ = enumerate_timetables(eligible, st)
    if not plans:
        print('\n[시간표] 조건을 모두 만족하는 시간표가 없습니다.')
        _, best_cr = enumerate_timetables(eligible, st, min_credits=0)   # 최소 학점 없이 넣을 수 있는 최대치
        diagnose(eligible, st, best_cr)
        return
    picked = pick_plans(plans)
    print(f'\n[시간표] 조건을 모두 만족하는 조합 {len(plans):,}개 중 목표별 최적안 {len(picked)}개')
    ilp = ilp_check(eligible, st)
    if ilp is not None:
        exh = max(p['score'] for p in plans)
        print(f'  정수계획법(ILP) 최적 점수 {ilp} / 전수 탐색 최적 점수 {exh} → '
              f'{"일치" if ilp == exh else "불일치"}')

    for n, (name, desc, p) in enumerate(picked, 1):
        print(f'\n── {n}안 · {name} ({desc}) ── {p["credits"]}학점 · 등교 {p["days"]}일 · 점수 {p["score"]:.2f}')
        print_grid(p)
        for e, s in sorted(p['items'], key=lambda x: -x[0]['score']):
            c = e['course']
            print(f'  • {c["과목명"]} [{e["code"]}-{s["sec"]}] {s["text"]} · {" · ".join(e["reasons"])}')
            for w in dict.fromkeys(e['warn']):
                print(f'      ! {w}')
        _, after, _ = grad_progress(kb, st, pool, extra=[e['code'] for e, _ in p['items']])
        prog = [f'{k.replace("학점", "")} {have[k]}→{after[k]}/{v}' for k, v in reqs.items()]
        print('  졸업요건: ' + ' · '.join(prog))


def diagnose(eligible, st, best_cr):
    """추천 실패 원인 안내."""
    fixed = [e for e in eligible if e['fixed']]
    for i in range(len(fixed)):
        for j in range(i + 1, len(fixed)):
            a, b = fixed[i], fixed[j]
            if all(sa['slots'] & sb['slots'] for sa in a['sections'] for sb in b['sections']):
                print(f'  원인: 고정 과목 {a["course"]["과목명"]}와(과) {b["course"]["과목명"]}의 시간이 겹칩니다.')
                return
            if a['eq'] == b['eq']:
                print(f'  원인: 고정 과목 {a["code"]}와(과) {b["code"]}는 동일과목이라 함께 들을 수 없습니다.')
                return
    fixed_cr = sum(e['course']['학점'] for e in fixed)
    if fixed_cr > st.max_credits:
        print(f'  원인: 고정 과목만 {fixed_cr}학점으로 최대 학점({st.max_credits})을 넘습니다.')
        return
    print(f'  원인: 지금 조건(공강·제외 시간·시간 충돌)으로는 최대 {best_cr}학점까지만 넣을 수 있어 '
          f'최소 {st.min_credits}학점에 못 미칩니다. 공강 조건을 줄이거나 목표 학점을 낮춰 보세요.')


# ═════════════════════════════════════════════════════════════════════════════
# 시연용 학생 (자유롭게 고쳐서 돌려 보세요)
# ═════════════════════════════════════════════════════════════════════════════
DEMO_STUDENTS = [
    Student(label='학생 A: 24학번 2학년, 월·금 공강 원함, 추천시스템 관심',
            program='DIGB', adm_year=2024, grade=2, term='2026-2',
            completed={'DIGB163', 'DIGB173', 'DIGB174', 'DIGB217', 'DIGB249', 'GLOB164'},
            max_credits=18, off_days=['월', '금'], basket=['DIGB368']),
    Student(label='학생 B: 23학번 3학년, 아침 1교시 싫음, 캡스톤 꼭 듣기, 크림슨 과목 9학점 이수',
            program='DIGB', adm_year=2023, grade=3, term='2026-2',
            completed={'DIGB163', 'DIGB164', 'DIGB173', 'DIGB174', 'DIGB217', 'DIGB231', 'DIGB241',
                       'DIGB243', 'DIGB249', 'DIGB251', 'DIGB337', 'GLOB164',
                       'EICI131', 'EICI132', 'EICI133'},
            max_credits=15, off_slots=[(d, 1) for d in DAYS], fixed=['DIGB352']),
    Student(label='학생 C: 25학번 2학년, 시간이 겹치는 두 과목을 고정 (추천 실패 안내 시연)',
            program='DIGB', adm_year=2025, grade=2, term='2026-2',
            completed={'DIGB163', 'DIGB174', 'DIGB251'},
            max_credits=18, fixed=['DIGB225', 'DIGB344']),
]


def main():
    ap = argparse.ArgumentParser(description='CURT 지식 기반 시간표 추천')
    ap.add_argument('--data', help='데이터 폴더 (기본: 가상 데이터 kb_sample_data)')
    args = ap.parse_args()
    if args.data:
        d = args.data if os.path.isabs(args.data) else os.path.join(os.getcwd(), args.data)
    else:
        d = SAMPLE_DIR
        if not os.path.exists(os.path.join(d, 'courses.csv')):
            make_sample_data(d)
            print(f'가상 데이터를 만들었습니다: {d}')

    kb = KB(d)
    print(f'[지식 베이스] {d}')
    print(f'  과목 {len(kb.courses)}행 · 선수관계 {len(kb.prereqs)} · 개설 분반 {sum(map(len, kb.sections.values()))} · '
          f'졸업요건 {len(kb.graduation)} · 타과인정 {len(kb.recognitions)} · 인정한도 {len(kb.limits)} · '
          f'동일과목 {len(kb.equivalents)}')
    print(f'  데이터 점검: 오류 {len(kb.errors)}건')
    for e in kb.errors[:10]:
        print(f'    - {e}')

    for st in DEMO_STUDENTS:
        if any(t == st.term for t, _ in kb.sections):
            print_student(kb, st)
        else:
            print(f'\n{st.label}: {st.term} 개설 강좌 데이터가 없어 건너뜁니다.')


if __name__ == '__main__':
    main()
