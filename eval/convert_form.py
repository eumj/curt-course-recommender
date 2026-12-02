# -*- coding: utf-8 -*-
"""구글 폼 응답 CSV -> students.csv, student_courses.csv 로 바꾸기

사용:
  1) 폼 응답이 쌓이는 구글 시트에서 [파일 > 다운로드 > 쉼표로 구분된 값(.csv)] 으로 내려받아
     eval/form_responses.csv 로 저장합니다.
  2) 이 폴더에서:  python convert_form.py
     (다른 이름이면  python convert_form.py 내파일.csv)
  3) eval/students.csv, eval/student_courses.csv 가 만들어집니다. 학생ID는 S01, S02 ... 순서로 새로 붙이므로
     이름·학번·타임스탬프는 결과에 남지 않습니다.

주의: 이미 students.csv 가 있으면 덮어쓰기 전에 students_backup.csv 로 복사해 둡니다.
외부 라이브러리 없음(Python 3.8 이상).
"""
import csv, re, shutil, sys, os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'form_responses.csv')
TERM = '2026-2'
MAJOR_CODE = {'디지털경영전공': 'DIGB', '글로벌경영전공': 'GLOB'}
REASONS = ['전공필수', '졸업요건', '학년적합', '후속과목', '관심', '시간대', '교수', '친구', '난이도', '기타']
CODE = re.compile(r'[A-Z]{4}\d{3}')
ROW = re.compile(r'\(([A-Z]{4}\d{3})-(\w+)\)')
BLOCK = re.compile(r'^(월|화|수|목|금)\s*(\d{1,2})\s*-\s*(\d{1,2})$')
FULLDAY = re.compile(r'^(월|화|수|목|금)\s*(?:요일)?\s*(?:하루\s*종일|종일|하루|전체)$')


def find(headers, *needles):
    for h in headers:
        if all(n in h for n in needles):
            return h
    return None


def main():
    with open(SRC, encoding='utf-8-sig', newline='') as f:
        rows = list(csv.DictReader(f))
    if not rows:
        print('응답이 없습니다.'); return
    headers = list(rows[0].keys())
    h_consent = find(headers, '동의')
    h_year, h_grade = find(headers, '입학연도'), find(headers, '현재 학년')
    h_target, h_block, h_major = find(headers, '목표 학점'), find(headers, '일부러 비워 둔 시간'), find(headers, '전공')
    if h_major and h_major.startswith('이전에'):
        h_major = next((h for h in headers if h.strip() == '전공'), h_major)
    missing = [n for n, h in [('동의', h_consent), ('입학연도', h_year), ('현재 학년', h_grade), ('목표 학점', h_target), ('전공', h_major)] if not h]
    if missing:
        print('열을 찾지 못했습니다:', missing); print('헤더:', headers); sys.exit(1)

    students, courses, notes = [], [], []
    n = 0
    for r in rows:
        if not (r.get(h_consent) or '').startswith('예'):
            notes.append('동의하지 않았거나 비어 있어 제외: 타임스탬프 응답 1건'); continue
        major_label = (r.get(h_major) or '').strip()
        code = MAJOR_CODE.get(major_label)
        if not code:
            notes.append(f'전공 "{major_label}"를 알 수 없어 제외'); continue
        label = major_label.replace('전공', '')
        h_done = next((h for h in headers if h.startswith('이전에 이수한 과목') and f'({label})' in h), None)
        grid_cols = [h for h in headers if h.startswith('이번 학기(') and f'({label})' in h.split('[')[0] and '[' in h]
        n += 1
        sid = f'S{n:02d}'
        done = sorted(set(CODE.findall(r.get(h_done) or ''))) if h_done else []
        # 제외 시간 정리
        blocks = []
        for part in (r.get(h_block) or '').replace('；', ';').split(';'):
            part = part.strip()
            if not part: continue
            m = BLOCK.match(part)
            full = FULLDAY.match(part)
            if m: blocks.append(f'{m.group(1)} {m.group(2)}-{m.group(3)}')
            elif full: blocks.append(f'{full.group(1)} 9-19')           # "금 하루종일" 같은 표현은 그날 9~19시로 바꾼다
            else: notes.append(f'{sid}: 제외시간 "{part}"은 형식이 달라 뺐습니다(예: 월 9-10).')
        grade = re.sub(r'\D', '', r.get(h_grade) or '')
        h_memo = next((h for h in headers if h.startswith('덧붙이고 싶은 말') and h.endswith(label)), None)
        memo = (r.get(h_memo) or '').strip() if h_memo else ''
        students.append([sid, code, (r.get(h_year) or '').strip(), grade, TERM, (r.get(h_target) or '').strip(), ';'.join(done), ';'.join(blocks), '예', memo])
        got = 0
        for h in grid_cols:
            val = (r.get(h) or '').strip()
            if not val: continue
            m = ROW.search(h)
            if not m:
                notes.append(f'{sid}: 열 이름에서 과목코드를 읽지 못함 - {h[:40]}'); continue
            reasons = [x.strip() for x in val.split(',') if x.strip() in REASONS]
            courses.append([sid, TERM, m.group(1), m.group(2), ';'.join(reasons), ''])
            got += 1
        if got == 0:
            notes.append(f'{sid}: 수강 과목을 하나도 체크하지 않았습니다(분석에서 빠집니다).')

    for name in ('students.csv', 'student_courses.csv'):
        p = os.path.join(HERE, name)
        if os.path.exists(p):
            shutil.copyfile(p, p.replace('.csv', '_backup.csv'))
    with open(os.path.join(HERE, 'students.csv'), 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f); w.writerow(['학생ID', '전공코드', '입학연도', '현재학년', '수강학기', '목표학점', '이수과목', '제외시간', '동의여부', '비고']); w.writerows(students)
    with open(os.path.join(HERE, 'student_courses.csv'), 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f); w.writerow(['학생ID', '학기', '과목코드', '분반', '선택이유', '이유메모']); w.writerows(courses)
    print(f'학생 {len(students)}명, 선택 과목 {len(courses)}행을 저장했습니다.')
    for s in notes: print(' -', s)


if __name__ == '__main__':
    main()
