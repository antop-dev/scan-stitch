// native/TwainHelper.cs -> native/twain-helper.exe (32비트). .NET Framework 4 의 csc.exe 가 있으면 된다.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

if (process.platform !== 'win32') process.exit(0);
const root = path.join(__dirname, '..');
const windir = process.env.windir || 'C:\Windows';
const csc = path.join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe');
if (!fs.existsSync(csc)) {
  console.error('csc.exe 를 찾을 수 없습니다: ' + csc);
  process.exit(1);
}
const r = spawnSync(
  csc,
  ['/nologo', '/platform:x86', '/target:exe', '/out:' + path.join('native', 'twain-helper.exe'), '/r:System.Drawing.dll', path.join('native', 'TwainHelper.cs')],
  { cwd: root, stdio: 'inherit' }
);
process.exit(r.status === null ? 1 : r.status);
