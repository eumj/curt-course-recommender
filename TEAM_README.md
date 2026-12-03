# 팀원용 작업 안내 (커밋·푸시 방법)

이 파일은 팀원과 팀원의 **Claude Code**가 함께 읽는 안내서입니다. Claude는 사용자가 커밋, 푸시, 데이터 수정을 요청하면 이 문서의 순서와 규칙을 그대로 따릅니다. 먼저 `CLAUDE.md`(프로젝트 전체 안내)도 읽으세요.

- 저장소: https://github.com/eumj/curt-course-recommender (공개 저장소, 협업자로 초대된 사람만 푸시 가능)
- 배포 주소: https://eumj.github.io/curt-course-recommender/ (`main`에 푸시하면 1분쯤 뒤 자동 반영)

## 0. 가장 중요한 규칙
1. **저장소가 공개입니다. 개인정보를 절대 올리지 않습니다.** 학번, 이름, 연락처, 신청서·면담확인서·중간보고서(.hwp, .docx, .pdf), 실제 학생 응답 파일(`eval/students.csv`, `eval/student_courses.csv`)은 `.gitignore`에 있어 올라가지 않지만, 새 파일을 만들 때도 확인하세요.
2. **`git push --force`(강제 푸시)를 쓰지 않습니다.** 기록 정리가 필요하면 먼저 팀에 말합니다.
3. **`main`은 항상 동작하는 상태**로 둡니다. 푸시 전에 로컬에서 화면이 열리고 콘솔 오류가 없는지 확인합니다.
4. 시트에서 CSV로 반영하는 일(`data/`)은 **한 사람이 맡습니다.** 누가 하는지 팀에서 정하고, 그 사람이 아니면 `data/*.csv`를 덮어쓰기 전에 먼저 물어봅니다.
5. 같은 파일을 두 명이 동시에 고치지 않도록 역할을 나눕니다(예: 데이터, 화면).

## 1. 처음 한 번만: 받아서 준비하기
PowerShell 기준입니다. 작업 폴더 위치는 자유롭게 정하세요(OneDrive 안은 피하는 것을 권장합니다. 동기화가 git 파일과 충돌할 수 있습니다).

```powershell
git clone https://github.com/eumj/curt-course-recommender.git
cd curt-course-recommender
```

**커밋 이메일 설정(꼭 하세요).** 공개 저장소라서 커밋에 쓰는 이메일이 모두에게 보입니다. 본인 GitHub 비공개 이메일(noreply)을 쓰세요. GitHub → Settings → Emails에서 "Keep my email addresses private"를 켜고, 거기 나온 `숫자+아이디@users.noreply.github.com`을 사용합니다.

```powershell
git config user.name "본인 이름 또는 닉네임"
git config user.email "숫자+아이디@users.noreply.github.com"
```

이 저장소에서만 적용됩니다(`--global`을 붙이지 않음). 푸시할 때 로그인(브라우저 또는 토큰)이 한 번 필요할 수 있습니다. 푸시 권한은 협업자로 초대된 계정에만 있습니다.

## 2. 매번 하는 작업 순서
```powershell
git pull                      # 1) 작업 시작 전에 최신 내용을 받는다
# ... 파일을 고친다 ...
git status                    # 2) 어떤 파일이 바뀌었는지, 올리면 안 되는 파일이 없는지 확인
git diff                      # 3) (선택) 바뀐 내용을 눈으로 확인
git add 파일경로               # 4) 올릴 파일만 지정(가능하면 git add . 대신 파일을 지정)
git commit -m "한 줄 설명"     # 5) 커밋
git push                      # 6) 올리기
```

- 커밋 메시지는 무엇을 왜 바꿨는지 한 줄로 씁니다. 예: `데이터: 2027-1 개설 강좌 반영`, `화면: 제외 시간 드래그 버그 수정`.
- `git add .`을 쓸 때는 반드시 바로 앞에 `git status`로 올라갈 파일을 확인합니다.
- 한 번에 너무 많이 모으지 말고, 작은 단위로 자주 커밋합니다.

### 푸시가 거절될 때 (`rejected`, `non-fast-forward`)
다른 사람이 먼저 푸시한 것입니다. 강제 푸시하지 말고 아래 순서로 합니다.

```powershell
git pull --rebase
git push
```

같은 줄을 서로 고쳐서 충돌(conflict)이 나면 충돌 표시(`<<<<<<<`, `=======`, `>>>>>>>`)가 있는 파일을 열어 두 내용을 합친 뒤 `git add 파일` → `git rebase --continue`를 합니다. 판단이 안 서면 중단(`git rebase --abort`)하고 팀에 물어봅니다.

## 3. 무엇을 어디서 고치나
| 바꾸려는 것 | 고칠 곳 | 주의 |
|---|---|---|
| 과목·개설 강좌·졸업요건 데이터 | 구글 시트 → CSV로 내려받아 `data/`에 덮어쓰기 | 시트가 원본. 시트와 `data/`는 항상 같아야 함. 반영 담당자 1명 |
| 추천 규칙·가중치 | `app.js`의 `CONFIG.weights`, `SCORERS` | 바꾸면 `eval/evaluate.html`로 영향을 확인 |
| 시간표 화면 | `ui.js`, `style.css`, `index.html` | 고려대 적색 `#8b0029`. 바꾼 뒤 브라우저에서 동작과 콘솔 오류 확인 |
| 평가 도구 | `eval/` | 실제 학생 파일은 올리지 않음 |

데이터 입력 규칙(과목코드 기준, 출처번호, 확인상태 `확인됨/추정됨/미확인`, 확인하지 못한 값은 지어내지 않기)은 `CLAUDE.md`의 "입력 규칙"을 따릅니다.

## 4. 올리기 전 점검표
- [ ] `git pull`로 최신을 받은 뒤 작업했다.
- [ ] `git status`에 개인정보 문서, 실제 학생 CSV, 비밀번호·키 파일이 없다.
- [ ] 로컬에서 화면을 열어 동작을 확인했고 콘솔 오류가 없다. 데이터를 바꿨다면 화면 위쪽에 "데이터에 확인이 필요한 행이 있습니다" 경고가 새로 뜨지 않는다.

로컬에서 화면 열기(`index.html`을 더블클릭하면 CSV를 못 읽습니다):

```powershell
python -m http.server 8000
```

브라우저에서 `http://localhost:8000`을 엽니다. 캐시 때문에 바뀐 게 안 보이면 `Ctrl+Shift+R`.

## 5. 푸시한 뒤
- 1분쯤 지나 배포 주소를 `Ctrl+Shift+R`로 새로고침해 반영을 확인합니다.
- 푸시한 내용은 다른 팀원에게 자동으로 오지 않습니다. 각자 작업 전에 `git pull`을 해야 받습니다.
- 구글 시트의 변경은 모두에게 바로 보이지만, **웹사이트에는 CSV를 푸시해야만** 반영됩니다.

## Claude Code에게
- 사용자가 "커밋해줘", "올려줘", "푸시해줘"라고 하면 위 2번 순서를 따르고, `git status` 결과를 보여 준 뒤 올릴 파일을 확인받으세요.
- 올리기 전에 4번 점검표를 확인하고, 개인정보로 보이는 파일이나 `.gitignore` 대상이 섞여 있으면 멈추고 알리세요.
- 강제 푸시, `git reset --hard`, 기록 다시 쓰기는 사용자가 명시적으로 요청하고 팀 합의가 있을 때만 하세요.
- 커밋 이메일이 noreply 형식이 아니면(`git config user.email`로 확인) 사용자에게 설정을 안내하세요. 이메일을 직접 지어내 설정하지 마세요.
- 시트나 `data/`의 대량 수정은 사용자에게 먼저 확인받으세요.
