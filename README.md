# Team Drive — 2인용 임시 웹하드

[웹사이트 열기](https://shironeharu.github.io/team-drive/) · [배포 설정](https://github.com/shironeharu/team-drive/settings/pages)

두 사람이 공용 비밀번호로 Google Drive의 `TEAM_STORAGE` 폴더에 파일을 올리고 받는 웹앱입니다. GitHub Pages는 접속 링크를 제공하며 Cloudflare Worker가 로그인 화면과 API를 같은 주소에서 제공합니다. 실제 파일은 Google Drive에 저장합니다. 소스 코드는 공개되지만 비밀번호와 Google 인증 정보는 Worker Secrets에만 등록합니다.

**처음 접속하면 준비 중 화면이 보입니다.** Google OAuth를 설정한 뒤 Worker를 배포하고, Worker Secrets를 등록한 다음 `docs/config.js`에 배포 주소를 입력하세요. 화면에서 `/api/ready` 응답을 확인한 뒤에만 로그인할 수 있습니다. 이 확인은 설정값이 있는지만 검사합니다. Google 계정 연결은 로그인 후 폴더 목록을 불러올 때 확인합니다.

## 기능

공용 비밀번호, 폴더 탐색·검색(현재 불러온 목록), 다중 파일 업로드/다운로드, 8 MiB 분할 업로드, 일시정지·재개, 파일별 진행률, 새 폴더, 휴지통 이동, 전체 계정 저장 공간. 모바일 대응. 동일 파일을 다시 선택하면 저장된 업로드 세션으로 재개할 수 있습니다(파일 이름·크기·수정일·처음/끝 일부 내용과 폴더가 일치해야 함). 폴더 자체의 ZIP 다운로드/폴더 드래그 업로드는 구현하지 않았습니다. 다중 다운로드는 각 파일을 개별 다운로드하며 브라우저가 추가 확인할 수 있습니다.

### 사진과 동영상

- 파일 목록 오른쪽에서 **목록 보기**와 **썸네일 보기**를 전환할 수 있습니다. 선택한 보기 방식은 이 브라우저에 저장됩니다. 썸네일은 화면 가까이에 있는 항목부터 불러옵니다. Google Drive가 미리보기 이미지를 준비하는 동안 최대 세 번 자동으로 다시 요청합니다. 이후에도 아이콘만 보이면 잠시 뒤 새로고침하세요. 썸네일이 준비되기 전에도 파일을 눌러 볼 수 있습니다.
- 사진이나 동영상 이름 또는 썸네일을 눌러 미리보기를 엽니다. 현재 폴더에서 불러온 검색 결과 중 미리볼 수 있는 항목을 이전·다음 버튼이나 좌우 화살표로 넘깁니다. Esc로 닫습니다. **받기**로 원본을 바로 다운로드할 수 있습니다.
- 사진과 GIF는 확대·축소하거나 화면에 맞출 수 있습니다. 확대하면 드래그하거나 스크롤해서 이동합니다. 동영상은 브라우저 재생 컨트롤로 탐색·전체화면 전환이 가능하며 속도는 0.5배부터 2배까지 선택합니다. 동영상은 구간 요청을 지원하며 변환하지 않습니다. 기기에서 지원하지 않는 코덱이거나 미리보기 링크가 만료되면 파일을 다시 열거나 내려받아 주세요.
- JPEG, PNG, GIF, WebP, AVIF, BMP, APNG와 MP4, M4V, WebM, MOV, OGV 형식을 대상으로 합니다. 실제 재생은 브라우저와 코덱에 따라 달라집니다. SVG, HTML 등은 미리보기로 열지 않습니다.

## 1. Google OAuth 준비

[Google Cloud Console](https://console.cloud.google.com/)에서:
1. 프로젝트 생성 → **API 및 서비스 > 라이브러리** → Google Drive API 사용 설정.
2. Google Auth Platform > Branding / Audience / Data Access 구성. 개인 계정이면 External(외부)로 선택하고 테스트 사용자에 본인 Google 이메일을 추가합니다.
3. 기본 모드는 Data Access에서 `https://www.googleapis.com/auth/drive.file` 범위를 사용합니다(앱이 만든/승인된 파일만 접근). 기존 TEAM_STORAGE를 그대로 사용할 경우에만 `https://www.googleapis.com/auth/drive` 범위가 필요합니다.
4. Clients > Create client > **Desktop app** 선택 → OAuth JSON 다운로드. 파일을 프로젝트 루트의 `oauth-client.json`으로 저장(비공개).
5. Python 3 설치 후 Windows PowerShell 또는 터미널에서 프로젝트 루트로 이동:

```powershell
python tools/setup_google.py oauth-client.json
```

Windows에서 `python`이 인식되지 않으면 `py`로 실행합니다. 브라우저에서 저장소 소유자의 Google 계정으로 승인하면 앱 전용 TEAM_STORAGE를 생성하고 `worker/team.secret.json`을 작성합니다. **새 폴더를 생성하는 기본 모드가 가장 안전합니다.** 해당 폴더에 웹으로 업로드한 것은 모두 본인 계정 소유이며 기존 개인 파일은 표시하지 않습니다. 앱 외부에서 생성/이동한 기존 파일은 drive.file 권한상 보이지 않을 수 있습니다.

이미 만든 TEAM_STORAGE를 꼭 그대로 사용한다면 브라우저의 폴더 URL에서 ID를 복사:

```powershell
python tools/setup_google.py oauth-client.json --existing-folder-id "여기에_폴더_ID"
```

이 모드는 OAuth 토큰 자체에 전체 Drive 접근 권한을 부여합니다. Worker는 매 요청 시 루트 조상 검증으로 개인 폴더를 차단하지만 토큰 유출 시 위험이 더 크므로 기본 모드를 추천합니다.

**테스트 모드의 OAuth 갱신 토큰은 7일 후 만료될 수 있습니다.** 일시 사용에는 적합합니다. 만료됐을 경우 Google 승인 및 갱신 토큰 발급을 다시 해야 합니다. 기존 데이터를 보존하려면 새 폴더를 생성하지 말고 아래 갱신 안내를 따르세요. 장기간 사용하려면 Google OAuth 게시 상태 및 필요한 검증 요구 사항을 확인하세요.

## 2. Cloudflare Workers 배포

무료 Cloudflare 계정과 Node.js LTS 설치 후:

1. 배포 루트는 `worker/`입니다. 정적 파일은 `worker/public/`에서만 제공됩니다. 기본 접속 주소는 `https://team-drive.<계정의 하위 도메인>.workers.dev` 형식입니다. 배포 미리보기 주소는 비활성화했습니다.
2. 터미널에서:

```powershell
cd worker
npx wrangler login
npx wrangler deploy
npx wrangler secret bulk team.secret.json
```

배포 마지막에 표시되는 Worker URL을 복사하세요. Secrets 등록 전까지는 로그인할 수 없고 `/api/ready`에서 503을 반환합니다. 공개 변수 ROOT_FOLDER_ID가 아니라 Secrets로 전달합니다. 생성된 JSON은 브라우저나 채팅에 붙여넣지 마세요.

3. 로컬 `worker/team.secret.json`, `oauth-client.json`은 공개 저장소에 넣지 마세요. .gitignore 포함. Secret 업로드 성공 후 안전한 비공개 장소로 이동하거나 삭제하세요. 만약 공개한 적 있다면 즉시 Google 앱 권한을 취소하고 비밀번호/세션 비밀을 교체하세요.
4. [docs/config.js](docs/config.js)에서 `window.TEAM_DRIVE_API`의 빈 따옴표 안에 본인이 배포한 Worker의 HTTPS 주소만 넣고 `main`에 반영하세요. 경로, 쿼리, 인증 정보는 넣지 마세요.

### Cloudflare 대시보드에서 직접 배포하기

저장소 루트에서 `node tools/build_dashboard.mjs`를 실행하면 서버 코드와 화면 파일 세 개가 `dist/TeamDriveDashboard.mjs`로 합쳐집니다. 소스를 수정할 때마다 다시 실행하세요.

1. **Workers & Pages**에서 `team-drive` Worker를 만들거나 열고 **Settings**에서 미리보기 URL을 끄세요.
2. **Edit code**에서 기본 코드를 생성한 파일의 전체 내용으로 교체하고 **Deploy**를 누르세요.
3. **Settings → Variables and Secrets**에서 `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `ROOT_FOLDER_ID`, `SESSION_SECRET`, `TEAM_PASSWORD`를 각각 **Secret**으로 등록하세요. 값은 코드에 넣지 마세요. 연결을 확인한 뒤 위 4번에 따라 접속 주소를 설정하세요.

## 3. GitHub Pages 배포

1. 저장소의 **Settings → Pages → Build and deployment**에서 **Deploy from a branch → main → /docs**를 선택하고 저장합니다. 이미 설정되어 있다면 변경할 필요가 없습니다.
2. [배포 기록](https://github.com/shironeharu/team-drive/actions)에서 성공을 확인한 다음 [웹사이트](https://shironeharu.github.io/team-drive/)를 엽니다. 준비 중 안내가 계속 나오면 `docs/config.js`의 주소를 확인하세요. Worker에서 연결 오류가 표시되면 Secrets 등록 상태를 확인하세요.
3. GitHub Pages에 올린 화면은 누구나 열 수 있습니다. [GitHub의 Pages 사용 지침](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)에 따라 GitHub Pages에는 비밀번호 입력란이 없습니다. 링크로 이동한 뒤 본인이 배포한 Worker 주소를 확인하고 로그인하세요.
4. 로그인에는 두 사람만 아는 전용 공용 비밀번호를 사용합니다. Google 계정 비밀번호를 입력하지 마세요. 서버는 16자 이상 비밀번호 또는 숫자 네 자리 PIN을 지원합니다. 파일 보호를 위해 설정 도구가 생성하는 긴 무작위 비밀번호를 권장합니다.

짧은 PIN은 추측하기 쉽습니다. PIN 모드에서는 Cloudflare 접속 지점별로 10분 동안 같은 IP에서 3회 또는 해당 지점 전체에서 12회 실패하면 남은 시간 동안 로그인 시도를 제한합니다. 캐시 만료와 동시 요청, 접속 지점 변경으로 실제 횟수는 달라질 수 있습니다. IP 정보나 캐시 기능이 없으면 PIN 로그인을 거부합니다. 비밀번호를 아는 사람은 누구나 접속할 수 있습니다.

> 공개 저장소에 인증용 JSON, 비밀번호, 토큰, 개인 파일을 올리지 마세요. GitHub 웹 업로드는 `.gitignore`로 자동 필터링되지 않습니다.

## 4. 확인

- 새 폴더를 만들고 작은 파일, 20MB 이상 파일을 업로드합니다.
- 업로드 중 일시정지 후 재개. 브라우저 새로고침 후 같은 폴더에서 같은 파일을 선택하면 이전 세션 재개를 시도합니다.
- 다운로드 후 원본과 파일 크기 또는 SHA-256 해시를 비교합니다.
- 삭제 후 Google Drive 휴지통에서 복구 가능한지 확인합니다.
- 구글 드라이브의 TEAM_STORAGE 외부 접근이 안 되는지 확인합니다.
- 용량은 Google 계정 전체 사용량(개인 파일 포함)을 표시합니다. Google API가 한도를 제공하지 않으면 숫자는 제한적으로 표시될 수 있습니다.

## 5. 보안 및 제한

- 로그인 세션은 12시간, 다운로드와 미리보기 링크는 발급 후 1시간 동안 유효합니다. 링크를 다른 사람에게 전달하지 마세요. 서버의 Google 토큰 및 업로드 세션 주소는 클라이언트에 노출하지 않습니다. 썸네일은 로그인한 탭에서 Worker를 거쳐 불러오며, 원본이나 Google 썸네일 주소를 공개하지 않습니다.
- DB 없이 두 명의 동일 권한을 제공하기 때문에 개인별 감사 기록, 사용자별 권한과 완전한 분산 로그인 요청 제한은 없습니다. 무차별 대입 방지를 위해 설정 도구가 생성한 긴 무작위 비밀번호를 그대로 사용하세요. Workers 무료 CPU/요청 제한에 따른 서비스 거부 가능성은 남습니다.
- 루트 삭제 금지, 바로가기 차단, 최대 20단계 조상 확인, 삭제는 휴지통으로 이동합니다. 기존 파일의 직접 공유 링크는 별도로 관리하세요.
- 8MiB 단위로 순차 업로드합니다. 무료 Workers의 요청/CPU/메모리 등 한도가 적용됩니다. 서버는 다운로드 전체를 메모리에 올리지 않고 스트리밍합니다. Google API 제한과 네트워크 환경, 사용량에 따라 무료 운영 또는 대용량 전송 성공을 보장할 수 없습니다.
- Google Docs/Sheets/Slides 등 원생 문서 및 폴더 다운로드는 지원하지 않습니다.
- 기본 최대 논리적 파일 크기는 5 TB이며 실제 계정 저장 가능 공간/서비스 한도에 따릅니다. 업로드 세션은 최대 6일 보관하며 Google 측 만료는 더 이를 수 있습니다. 영구 보존되는 전송 상태가 아니므로 원본을 유지하세요.
- 업로드 후 응답이 끊긴 경우 목록에 이미 저장된 파일이 없는지 확인한 뒤 다시 시작하세요(중복 업로드 가능).
- 같은 공용 비밀번호를 다른 서비스에 재사용하지 마세요.

## 6. 인증 갱신 / 비밀번호 변경

Google OAuth가 만료되면 동일 프로젝트의 데스크톱 클라이언트로 다시 승인하세요. 기본 drive.file 모드에서 기존 앱 생성 폴더와 동일 client/project를 유지하고 Google OAuth 토큰 갱신 시 ROOT_FOLDER_ID는 바꾸지 않습니다. 간단하게 로컬 설정 도구를 수정하지 않고 재발급하려면 아래 절차를 사용합니다:
- 기존 폴더를 그대로 유지하려면 프로젝트 루트에서 `python tools/setup_google.py oauth-client.json --refresh-only` 실행. 기존에 전체 Drive 범위를 사용한 경우에는 같은 `--existing-folder-id` 옵션도 함께 지정합니다. 동일한 Google 계정 및 OAuth 클라이언트를 사용하세요.
- Worker 디렉터리에서 `npx wrangler secret bulk refresh.secret.json` 실행 후 생성된 토큰 파일 삭제.
- Cloudflare의 `TEAM_PASSWORD` Secret을 편집하거나 `npx wrangler secret put TEAM_PASSWORD`로 공용 비밀번호를 변경하세요. 비밀번호 또는 `SESSION_SECRET`이 바뀌면 기존 로그인과 업로드·다운로드 티켓이 모두 만료됩니다. 이전 값을 재사용하지 마세요.

## 7. 사용 종료

1. 진행 중인 파일 전송을 완료하고 Google Drive에서 파일을 확인합니다.
2. GitHub Settings > Pages에서 사이트 게시 해제.
3. Cloudflare Dashboard > Workers & Pages > team-drive > Settings에서 Worker 삭제(또는 `npx wrangler delete`).
4. [Google 계정의 타사 연결 관리](https://myaccount.google.com/connections)에서 해당 OAuth 앱 연결을 제거하고 필요한 경우 Google Cloud 프로젝트도 삭제합니다.
5. 로컬 비밀정보 파일 삭제. TEAM_STORAGE와 업로드한 파일 자체는 Google Drive에 남으며 별도로 삭제해야 합니다.

## 구조

- docs/ — GitHub Pages 접속 안내
- worker/ — Cloudflare Worker API와 배포 설정
- worker/public/ — 로그인과 파일 관리 화면
- tools/ : 로컬 OAuth 준비 도구
- tests/ : 모의 API 테스트

프로젝트 루트에서 `node --test tests/worker.test.mjs tests/media.test.mjs`로 테스트합니다. 실제 Google 계정과 Cloudflare로 배포한 뒤에는 위 4단계와 사진·동영상 미리보기를 확인하세요.

## 공식 참고 문서

- [Google OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Drive resumable uploads](https://developers.google.com/workspace/drive/api/guides/manage-uploads)
- [Drive limits](https://developers.google.com/workspace/drive/api/guides/quotas)
- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
- [GitHub Pages publishing source](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
