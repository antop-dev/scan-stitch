// Windows WIA 스캐너 제어 (메인 프로세스 전용).
// PowerShell + WIA COM(Wia.DeviceManager)을 사용하므로 별도 네이티브 모듈이 필요 없다.
// 스크립트는 -EncodedCommand 로 넘기고, 사용자 입력값은 환경 변수로만 전달한다(명령 주입 방지).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PS_HEAD = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
`;

const LIST_SCRIPT = PS_HEAD + `
$dm = New-Object -ComObject WIA.DeviceManager
$list = @()
foreach ($info in $dm.DeviceInfos) {
  if ($info.Type -ne 1) { continue }   # 1 = 스캐너
  $name = $info.DeviceID
  try { $name = $info.Properties.Item('Name').Value } catch {}
  $list += [pscustomobject]@{ id = [string]$info.DeviceID; name = [string]$name }
}
ConvertTo-Json -InputObject @($list) -Compress
`;

const SCAN_SCRIPT = PS_HEAD + `
$dm = New-Object -ComObject WIA.DeviceManager
$info = $null
foreach ($i in $dm.DeviceInfos) { if ([string]$i.DeviceID -eq $env:SCAN_DEVICE) { $info = $i } }
if ($null -eq $info) { throw '선택한 스캐너를 찾을 수 없습니다. 연결을 확인하고 목록을 새로고침하세요.' }
$dev = $info.Connect()
$item = $dev.Items.Item(1)

function Set-Prop($item, [int]$id, [int]$value) {
  foreach ($p in $item.Properties) {
    if ($p.PropertyID -eq $id) { try { $p.Value = $value } catch {} ; return }
  }
}
function Set-Percent($item, [int]$id, [int]$percent) {   # -100..100 -> 장치가 허용하는 범위
  foreach ($p in $item.Properties) {
    if ($p.PropertyID -eq $id) {
      try {
        $min = [double]$p.SubTypeMin; $max = [double]$p.SubTypeMax
        $v = [math]::Round($min + ($percent + 100) / 200.0 * ($max - $min))
        $p.Value = [int]$v
      } catch {}
      return
    }
  }
}

Set-Prop $item 6146 1                                  # 컬러
Set-Prop $item 6147 ([int]$env:SCAN_DPI)               # 가로 해상도
Set-Prop $item 6148 ([int]$env:SCAN_DPI)               # 세로 해상도
Set-Percent $item 6154 ([int]$env:SCAN_BRIGHTNESS)     # 밝기

$img = $item.Transfer('{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}')   # PNG
$img.SaveFile($env:SCAN_OUT)
`;

function encode(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

let current = null;

function runPowerShell(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encode(script)],
      { env: { ...process.env, ...env }, windowsHide: true }
    );
    current = child;
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (current === child) current = null;
      if (signal || child.killedByUs) return reject(new Error('스캔을 취소했습니다.'));
      if (code !== 0) return reject(new Error(cleanError(err) || `PowerShell 종료 코드 ${code}`));
      resolve(out);
    });
    child.killedByUs = false;
  });
}

// PowerShell 오류 출력에서 메시지 본문만 추린다
function cleanError(text) {
  const first = String(text || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s && !s.startsWith('At line') && !s.startsWith('+') && !/^#</.test(s));
  return first || '';
}

function twainHelperPath() {
  const base = __dirname.includes('app.asar')
    ? path.join(process.resourcesPath, 'native')
    : path.join(__dirname, 'native');
  return path.join(base, 'twain-helper.exe');
}

// onProgress: 도우미가 내보내는 "PROGRESS <0..100>" 줄마다 호출 (scan 전용)
function runTwain(args, onProgress) {
  return new Promise((resolve, reject) => {
    const exe = twainHelperPath();
    if (!fs.existsSync(exe)) return reject(new Error('TWAIN 도우미(twain-helper.exe)가 없습니다. npm run build:native 를 실행하세요.'));
    const child = spawn(exe, args, { windowsHide: true });
    current = child;
    let out = '';
    let err = '';
    let line = ''; // 아직 줄이 끝나지 않은 조각
    child.stdout.setEncoding('utf8').on('data', (d) => {
      const lines = (line + d).split('\n');
      line = lines.pop();
      for (const l of lines) {
        const m = /^PROGRESS (\d+)\s*$/.exec(l);
        if (!m) out += l + '\n';
        else if (onProgress && !child.killedByUs) onProgress(Number(m[1]));
      }
    });
    child.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      out += line;
      if (current === child) current = null;
      if (signal || child.killedByUs) return reject(new Error('스캔을 취소했습니다.'));
      if (code !== 0) return reject(new Error(err.trim() || `TWAIN 도우미 종료 코드 ${code}`));
      resolve(out);
    });
    child.killedByUs = false;
  });
}

// id 는 "wia:<장치ID>" 또는 "twain:<소스이름>"
async function listScanners() {
  if (process.platform !== 'win32') throw new Error('스캔 기능은 Windows 에서만 지원합니다.');
  const [wia, twain] = await Promise.allSettled([
    runPowerShell(LIST_SCRIPT, {}).then((o) => {
      const t = o.trim();
      if (!t) return [];
      const parsed = JSON.parse(t);
      return (Array.isArray(parsed) ? parsed : [parsed]).map((d) => ({ id: 'wia:' + d.id, name: `${d.name} (WIA)` }));
    }),
    runTwain(['list']).then((o) => JSON.parse(o || '[]').map((n) => ({ id: 'twain:' + n, name: `${n} (TWAIN)` }))),
  ]);
  const list = [];
  for (const r of [twain, wia]) if (r.status === 'fulfilled') list.push(...r.value);
  if (!list.length && wia.status === 'rejected' && twain.status === 'rejected') throw twain.reason;
  return list;
}

// onProgress(0..100): TWAIN 만 알려준다. WIA 는 진행률을 얻을 수 없어 호출되지 않는다
async function scan({ deviceId, dpi, brightness }, onProgress) {
  if (process.platform !== 'win32') throw new Error('스캔 기능은 Windows 에서만 지원합니다.');
  if (typeof deviceId !== 'string' || !/^(wia|twain):./.test(deviceId)) throw new Error('스캐너가 선택되지 않았습니다.');
  const d = Math.round(Number(dpi));
  const b = Math.round(Number(brightness));
  if (!(d >= 50 && d <= 1200)) throw new Error('해상도(DPI) 값이 올바르지 않습니다.');
  if (!(b >= -100 && b <= 100)) throw new Error('밝기 값이 올바르지 않습니다.');

  const outPath = path.join(os.tmpdir(), `scan-stitch-${process.pid}-${Date.now()}.png`);
  try {
    if (deviceId.startsWith('twain:')) {
      await runTwain(['scan', deviceId.slice(6), String(d), String(b), outPath, '0'], onProgress);
    } else {
      await runPowerShell(SCAN_SCRIPT, {
        SCAN_DEVICE: deviceId.slice(4),
        SCAN_DPI: String(d),
        SCAN_BRIGHTNESS: String(b),
        SCAN_OUT: outPath,
      });
    }
    return new Uint8Array(await fs.promises.readFile(outPath));
  } finally {
    fs.promises.unlink(outPath).catch(() => {});
  }
}

function cancelScan() {
  if (current) {
    current.killedByUs = true;
    current.kill();
  }
}

module.exports = { listScanners, scan, cancelScan };
