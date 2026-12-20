'use strict';
// This page never collects a password or session token.
const site = String(window.TEAM_DRIVE_API || '').trim();
if (/^https:\/\/team-drive\.[a-z0-9-]+\.workers\.dev\/?$/.test(site)) {
  document.getElementById('title').textContent = '팀 드라이브에 접속';
  document.getElementById('setupMessage').textContent = '공용 비밀번호는 다음 화면에서 입력하세요.';
  const launch = document.getElementById('launch');
  launch.href = site;
  launch.hidden = false;
}
