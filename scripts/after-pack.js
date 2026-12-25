// electron-builder 의 signAndEditExecutable 은 winCodeSign(심볼릭 링크 권한 필요)에 의존해서 꺼 두었으므로,
// 앱 본체 exe 의 아이콘은 rcedit 로 직접 입힌다. (포터블 exe 껍데기의 아이콘은 win.icon 으로 이미 적용됨)
const path = require('path');
const fs = require('fs');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const { rcedit } = require('rcedit');
  const exeName = fs.readdirSync(context.appOutDir).find((f) => f.toLowerCase().endsWith('.exe'));
  if (!exeName) return;
  await rcedit(path.join(context.appOutDir, exeName), {
    icon: path.join(context.packager.projectDir, 'assets', 'icon.ico'),
  });
};
