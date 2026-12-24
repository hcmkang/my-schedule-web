# 나의 스케줄 웹판 (시험판)

여러 사람이 인터넷에서 개인 일정과 조직의 공동 일정을 함께 쓰는 앱입니다.
화면은 `public/`, 서버는 `api/`와 `server/`, 자료는 Postgres 데이터베이스(Neon)에 있습니다.

**시험판입니다.** 환자 정보나 실제 고객 자료를 넣지 마세요. 자동 백업, 이메일 확인, 비밀번호 찾기, 결제, 알림이 아직 없습니다.

## Vercel에 올리기

1. Vercel에서 이 저장소를 가져옵니다(Import). 설정은 그대로 두면 됩니다.
2. Storage에서 Neon을 만들어 프로젝트에 연결합니다. 지역은 서버와 같은 **싱가포르**로 고릅니다. `DATABASE_URL`은 저절로 들어옵니다. 표도 첫 요청 때 저절로 만들어집니다.
3. Settings → Environment Variables에 아래 두 개를 직접 정해 넣습니다. 서로 다르게, 추측하기 어렵게 12자 이상으로 정합니다. 8자보다 짧으면 동작하지 않습니다.

| 이름 | 쓰는 곳 |
|---|---|
| `SIGNUP_CODE` | 가입할 때 적는 번호. 초대할 사람에게만 알려 줍니다 |
| `STAFF_SETUP_CODE` | 첫 직원 계정을 만들 때 한 번 적는 번호. 아무에게도 알려 주지 않습니다 |

4. 환경 변수를 넣거나 바꾼 뒤에는 다시 배포(Redeploy)해야 적용됩니다.

고객 화면은 `/`, 직원 화면은 `/N07_admin.html`입니다.

## 고칠 때 열어 볼 파일

| 모듈 | 파일 |
|---|---|
| S01~S08 화면 | `public/S01_base.js` ~ `public/S08_style.css`, `public/index.html` |
| N01 회원과 로그인 | `server/N01_auth.js`, `public/N01_member.js` |
| N02 조직과 권한 | `server/N02_orgs.js`, `public/N02_org.js` |
| N03 서버와 데이터베이스 | `api/index.js`, `server/N03_server.js`, `server/N03_data.js` |
| N04 공동 일정 | `server/N04_events.js` |
| N07 관리자 | `server/N07_admin.js`, `public/N07_admin.html`, `public/N07_admin.js` |
| N08 기록 | `server/N08_log.js` (백업은 아직 없음) |
| N09 약관과 개인정보 초안 | `public/terms.html`, `public/privacy.html` |

## 시험하기

Node.js를 설치하지 않아도 됩니다. 브라우저 안에서 진짜 Postgres(PGlite)를 켜서 시험합니다. 인터넷이 필요합니다.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\test\serve.ps1
```

- `http://localhost:8190/test/run.html`: 서버 시험. 끝에 `실패 0개`가 나와야 합니다.
- `http://localhost:8190/test/ui.html`: 두 사람의 화면을 나란히 써 보기. 가입 번호는 `trial-signup-code`입니다(이 시험에서만 쓰는 값).

## 요금

Vercel의 무료 요금제(Hobby)는 개인적이거나 비상업적인 용도로만 쓸 수 있습니다. 판매하려면 유료 요금제가 필요합니다. (2026-12-25 약관 4조 확인)
