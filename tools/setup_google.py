#!/usr/bin/env python3
"""Local-only OAuth setup. Python 3 standard library; no dependencies."""
import argparse, base64, hashlib, http.server, json, os, secrets, sys, time, urllib.parse, urllib.request, webbrowser
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent

def call(url, payload=None, token=None, form=False):
    headers = {}
    data = None
    if payload is not None:
        data = (urllib.parse.urlencode(payload) if form else json.dumps(payload)).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded" if form else "application/json"
    if token:
        headers["Authorization"] = "Bearer " + token
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=headers), timeout=60) as response:
        return json.load(response)

def main():
    p = argparse.ArgumentParser()
    p.add_argument("client_json", help="Google OAuth 데스크톱 클라이언트 JSON")
    p.add_argument("--existing-folder-id", help="기존 내 드라이브 폴더 ID (전체 Drive OAuth 권한 필요)")
    p.add_argument("--refresh-only", action="store_true", help="기존 Secret 파일의 갱신 토큰만 재발급")
    args = p.parse_args()
    output = ROOT / "worker" / "team.secret.json"
    if output.exists() and not args.refresh_only:
        sys.exit("기존 team.secret.json이 있습니다. 안전하게 백업/삭제한 뒤 재실행하세요.")
    if args.refresh_only and not output.exists():
        # Reissue refresh token without creating or modifying any Drive folder.
        output = ROOT / "worker" / "refresh.secret.json"
        if output.exists():
            sys.exit("기존 refresh.secret.json을 먼저 안전하게 제거하세요.")
    client = json.loads(Path(args.client_json).read_text(encoding="utf-8"))["installed"]
    if args.existing_folder_id:
        if not all(c.isalnum() or c in "-_" for c in args.existing_folder_id):
            sys.exit("잘못된 폴더 ID")
        print("기존 폴더를 사용하려면 전체 Drive OAuth 권한이 필요합니다. 서버는 지정 폴더만 허용합니다.")
        if input("계속하려면 YES 입력: ") != "YES":
            return
    scope = "https://www.googleapis.com/auth/drive" if args.existing_folder_id else "https://www.googleapis.com/auth/drive.file"
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    result = {}
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass
        def do_GET(self):
            query = urllib.parse.urlparse(self.path)
            if query.path != "/callback":
                self.send_error(404)
                return
            q = urllib.parse.parse_qs(query.query)
            if q.get("state", [""])[0] != state:
                self.send_error(400)
                return
            result.update({k: v[0] for k, v in q.items()})
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write("인증 응답을 받았습니다. 이 탭을 닫고 터미널을 확인하세요.".encode())
    with http.server.HTTPServer(("127.0.0.1", 0), Handler) as server:
        server.timeout = 2
        redirect = f"http://127.0.0.1:{server.server_port}/callback"
        url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode({
            "client_id":client["client_id"], "redirect_uri":redirect, "response_type":"code",
            "scope":scope, "access_type":"offline", "prompt":"consent", "state":state,
            "code_challenge":challenge,"code_challenge_method":"S256"})
        print("브라우저에서 저장소 소유자의 Google 계정으로 승인하세요. 자동으로 열리지 않으면 아래 URL을 사용하세요.\n"+url)
        webbrowser.open(url)
        until = time.monotonic()+300
        while not result and time.monotonic()<until:
            server.handle_request()
    if not result.get("code"):
        sys.exit("OAuth 인증 실패 또는 제한 시간 초과")
    tokens = call("https://oauth2.googleapis.com/token", {
        "client_id":client["client_id"],"client_secret":client["client_secret"],"code":result["code"],
        "code_verifier":verifier,"redirect_uri":redirect,"grant_type":"authorization_code"},form=True)
    refresh = tokens.get("refresh_token")
    if not refresh:
        sys.exit("갱신 토큰을 받지 못했습니다. Google 계정의 앱 권한을 확인하세요.")
    if args.refresh_only:
        fd = os.open(output if output.name == "refresh.secret.json" else ROOT / "worker" / "refresh.secret.json", os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"GOOGLE_REFRESH_TOKEN":refresh}, f, indent=2)
        print("갱신 완료. worker에서 npx wrangler secret bulk refresh.secret.json 실행 후 파일을 삭제하세요.")
        return
    at = tokens["access_token"]
    fields = "?fields=id,name,mimeType,ownedByMe,trashed"
    if args.existing_folder_id:
        folder = call("https://www.googleapis.com/drive/v3/files/"+args.existing_folder_id+fields, token=at)
    else:
        folder = call("https://www.googleapis.com/drive/v3/files"+fields, {"name":"TEAM_STORAGE","mimeType":"application/vnd.google-apps.folder"},at)
    if folder["mimeType"]!="application/vnd.google-apps.folder" or folder.get("trashed") or not folder.get("ownedByMe") or folder["name"]!="TEAM_STORAGE":
        sys.exit("본인 소유의 TEAM_STORAGE 폴더가 필요합니다.")
    password = secrets.token_urlsafe(24)
    data = {
        "GOOGLE_CLIENT_ID":client["client_id"], "GOOGLE_CLIENT_SECRET":client["client_secret"],
        "GOOGLE_REFRESH_TOKEN":refresh, "ROOT_FOLDER_ID":folder["id"],
        "SESSION_SECRET":secrets.token_urlsafe(48), "TEAM_PASSWORD":password
    }
    fd=os.open(output,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    with os.fdopen(fd,"w",encoding="utf-8") as f:
        json.dump(data,f,indent=2)
    print("\n설정 완료. worker/team.secret.json을 GitHub에 올리지 마세요.")
    print("공용 비밀번호:",password)
    print("팀 폴더: https://drive.google.com/drive/folders/"+folder["id"])
    print("다음: worker 디렉터리에서 npx wrangler secret bulk team.secret.json 실행.")

if __name__=="__main__":
    try:
        main()
    except Exception as e:
        print("설정 실패:", type(e).__name__, str(e), file=sys.stderr)
        sys.exit(1)
