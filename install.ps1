param(
  [switch]$CliOnly
)

$ErrorActionPreference = "Stop"

$Repo = if ($env:AGY_KO_REPO) { $env:AGY_KO_REPO } else { "sj50179/antigravity-ko" }
$Branch = if ($env:AGY_KO_BRANCH) { $env:AGY_KO_BRANCH } else { "main" }
$HomeDir = if ($env:AGY_KO_HOME) { $env:AGY_KO_HOME } else { Join-Path $env:USERPROFILE ".agy-ko" }
$BinDir = Join-Path $HomeDir "shim"

Write-Host "=== antigravity-ko (CLI: agy-ko) 설치 시작 ==="

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { "" }
$IsLocalRepo = $ScriptDir -and (Test-Path (Join-Path $ScriptDir "package.json")) -and (Test-Path (Join-Path $ScriptDir "bin\agy-ko.mjs"))

if (-not (Test-Path $HomeDir)) {
  New-Item -ItemType Directory -Path $HomeDir -Force | Out-Null
}

if ($IsLocalRepo) {
  foreach ($dir in @("bin", "src", "locales", "scripts")) {
    $Dest = Join-Path $HomeDir $dir
    if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest }
    Copy-Item -Recurse -Force (Join-Path $ScriptDir $dir) $Dest
  }
  foreach ($file in @("package.json", "README.md", "LICENSE", "uninstall.ps1")) {
    $SrcFile = Join-Path $ScriptDir $file
    if (Test-Path $SrcFile) {
      Copy-Item -Force $SrcFile (Join-Path $HomeDir $file)
    }
  }
} else {
  $ZipUrl = "https://github.com/$Repo/archive/refs/heads/$Branch.zip"
  $TmpDir = Join-Path $env:TEMP ("agy-ko-install-" + [guid]::NewGuid().ToString("N"))
  $ZipFile = Join-Path $TmpDir "agy-ko.zip"
  New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

  Write-Host "[agy-ko] 다운로드 중: $ZipUrl"
  Invoke-WebRequest -Uri $ZipUrl -OutFile $ZipFile
  Expand-Archive -Path $ZipFile -DestinationPath $TmpDir -Force
  $Extracted = Get-ChildItem -Path $TmpDir -Directory | Select-Object -First 1

  foreach ($dir in @("bin", "src", "locales", "scripts")) {
    $Dest = Join-Path $HomeDir $dir
    if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest }
    Copy-Item -Recurse -Force (Join-Path $Extracted.FullName $dir) $Dest
  }
  foreach ($file in @("package.json", "README.md", "LICENSE", "uninstall.ps1")) {
    $SrcFile = Join-Path $Extracted.FullName $file
    if (Test-Path $SrcFile) {
      Copy-Item -Force $SrcFile (Join-Path $HomeDir $file)
    }
  }
  Remove-Item -Recurse -Force $TmpDir
}

if (-not (Test-Path $BinDir)) {
  New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
}

$EntryJs = Join-Path $HomeDir "bin\agy-ko.mjs"
$CmdShim = Join-Path $BinDir "agy-ko.cmd"
$CmdContent = @"
@echo off
setlocal
where node >nul 2>nul
if %ERRORLEVEL%==0 (
  node "$EntryJs" %*
  exit /b %ERRORLEVEL%
)
set "AGY_EXE=%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe"
if not exist "%AGY_EXE%" set "AGY_EXE=%ProgramFiles%\Antigravity\Antigravity.exe"
if exist "%AGY_EXE%" (
  set "ELECTRON_RUN_AS_NODE=1"
  "%AGY_EXE%" "$EntryJs" %*
  exit /b %ERRORLEVEL%
)
echo [agy-ko] Node.js 또는 Antigravity.exe를 찾을 수 없습니다. 1>&2
exit /b 1
"@
Set-Content -Path $CmdShim -Value $CmdContent -Encoding Ascii

# Clean up any legacy duplicate shortcuts
foreach ($dir in @([Environment]::GetFolderPath("Desktop"), (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"))) {
  $OldLnk = Join-Path $dir "Antigravity (한국어).lnk"
  if (Test-Path $OldLnk) { Remove-Item -Force $OldLnk }
}

$StartupDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
$StartupVbs = Join-Path $StartupDir "AntigravityKoWatcher.vbs"

if (-not $CliOnly -and (Test-Path $StartupDir)) {
  $VbsContent = @"
Set shell = CreateObject("WScript.Shell")
shell.Run """$CmdShim"" watch --foreground", 0, False
"@
  Set-Content -Path $StartupVbs -Value $VbsContent -Encoding Unicode
  Start-Process -FilePath "wscript.exe" -ArgumentList """$StartupVbs""" -WindowStyle Hidden
}

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not $UserPath) { $UserPath = "" }
if ($UserPath.Split(";") -notcontains $BinDir) {
  $NewPath = if ($UserPath.Trim()) { "$UserPath;$BinDir" } else { $BinDir }
  [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
}

Write-Host ""
Write-Host "=== 설치 완료 ==="
if (-not $CliOnly) {
  Write-Host "  - 별도 바로가기 추가 없이 기존 Antigravity를 실행하면 자동으로 한국어가 적용됩니다."
} else {
  Write-Host "  - CLI 전용 모드로 설치되었습니다. 'agy-ko launch --restart' 로 실행하세요."
}
Write-Host "  - 실행 중 한/영 전환 단축키: Ctrl + Alt + Shift + K"
