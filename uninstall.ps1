$ErrorActionPreference = "Stop"

$HomeDir = if ($env:AGY_KO_HOME) { $env:AGY_KO_HOME } else { Join-Path $env:USERPROFILE ".agy-ko" }
$CmdShim = Join-Path $HomeDir "shim\agy-ko.cmd"
$StartupVbs = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup\AntigravityKoWatcher.vbs"

Write-Host "=== antigravity-ko (agy-ko) 제거 시작 ==="

if (Test-Path $CmdShim) {
  try { & $CmdShim stop | Out-Null } catch {}
}

if (Test-Path $StartupVbs) {
  Remove-Item -Force $StartupVbs
  Write-Host "[agy-ko] 시작프로그램 워처 제거됨: $StartupVbs"
}

foreach ($dir in @([Environment]::GetFolderPath("Desktop"), (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"))) {
  $LnkPath = Join-Path $dir "Antigravity (한국어).lnk"
  if (Test-Path $LnkPath) {
    Remove-Item -Force $LnkPath
  }
}

if (Test-Path $HomeDir) {
  Remove-Item -Recurse -Force $HomeDir
  Write-Host "[agy-ko] 디렉터리 제거됨: $HomeDir"
}

Write-Host "=== 제거 완료 (원본 Antigravity 앱은 건드리지 않았습니다) ==="
