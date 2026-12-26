#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  isLoopbackPortAlive,
  readDevToolsActivePort,
  startBridge,
  waitForDevToolsActivePort,
} from '../src/bridge.mjs';
import { loadLocaleBundle } from '../src/injector.mjs';
import {
  clearSyncedLocales,
  isAutoSyncEnabled,
  readSyncState,
  syncLocales,
} from '../src/locale-sync.mjs';
import {
  checkSelfUpdate,
  isAutoUpdateEnabled,
  readUpdateState,
} from '../src/self-update.mjs';
import {
  PROJECT_ROOT,
  detectAntigravityExecutable,
  detectAntigravityVersion,
  detectLanguageServerBinary,
  detectMacAppBundle,
  getAgyKoHome,
  getBridgeLogPath,
  getBridgePidPath,
  getCustomLocalePath,
  getDevToolsActivePortPath,
  getLaunchAgentPlistPath,
  getSystemdServicePath,
  getWatcherLogPath,
  getWatcherPidPath,
} from '../src/paths.mjs';
import { startWatcher } from '../src/watcher.mjs';
import { runExtract } from '../scripts/extract-strings.mjs';

function readCliVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    return pkg.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readRunningPidFile(pidPath) {
  if (!fs.existsSync(pidPath)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(pidPath, 'utf8'));
    if (isPidAlive(data.pid)) {
      return data;
    }
    fs.unlinkSync(pidPath);
    return null;
  } catch {
    return null;
  }
}

function readRunningBridgeInfo() {
  return readRunningPidFile(getBridgePidPath());
}

function readRunningWatcherInfo() {
  return readRunningPidFile(getWatcherPidPath());
}

function isAntigravityProcessRunning() {
  try {
    if (process.platform === 'darwin') {
      const res = spawnSync('pgrep', ['-x', 'Antigravity'], { stdio: 'ignore' });
      return res.status === 0;
    }
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Antigravity.exe', '/NH'], {
        encoding: 'utf8',
      });
      return out.toLowerCase().includes('antigravity.exe');
    }
    const res = spawnSync('pgrep', ['-x', 'antigravity'], { stdio: 'ignore' });
    return res.status === 0;
  } catch {
    return false;
  }
}

async function quitAntigravityAndWait(timeoutMs = 10000) {
  try {
    if (process.platform === 'darwin') {
      execFileSync('osascript', ['-e', 'tell application "Antigravity" to quit'], {
        stdio: 'ignore',
      });
    } else if (process.platform === 'win32') {
      execFileSync('taskkill', ['/IM', 'Antigravity.exe'], { stdio: 'ignore' });
    } else {
      execFileSync('pkill', ['-TERM', '-x', 'antigravity'], { stdio: 'ignore' });
    }
  } catch {
    // fallback if already closing
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAntigravityProcessRunning()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return !isAntigravityProcessRunning();
}

function focusOrLaunchAntigravity(exePath, extraArgs = []) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  delete cleanEnv.NODE_OPTIONS;

  if (process.platform === 'darwin') {
    const bundle = detectMacAppBundle();
    const openArgs = bundle ? ['-a', bundle] : [exePath];
    if (extraArgs.length > 0) {
      openArgs.push('--args', ...extraArgs);
    }
    execFileSync('open', openArgs, { env: cleanEnv, stdio: 'ignore' });
    return;
  }

  const child = spawn(exePath, extraArgs, {
    env: cleanEnv,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

function spawnDetachedBridge({ collectMissing = false } = {}) {
  const homeDir = getAgyKoHome();
  fs.mkdirSync(homeDir, { recursive: true });
  const logPath = getBridgeLogPath();
  const logFd = fs.openSync(logPath, 'a');

  const bridgeScript = path.join(PROJECT_ROOT, 'src', 'bridge.mjs');
  const args = [bridgeScript, '--daemon-log'];
  if (collectMissing) args.push('--collect-missing');

  const childEnv = { ...process.env };
  if (process.versions.electron) {
    childEnv.ELECTRON_RUN_AS_NODE = '1';
  }

  const child = spawn(process.execPath, args, {
    env: childEnv,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);
  return child.pid;
}

function spawnDetachedWatcher({ collectMissing = false } = {}) {
  const homeDir = getAgyKoHome();
  fs.mkdirSync(homeDir, { recursive: true });
  const logPath = getWatcherLogPath();
  const logFd = fs.openSync(logPath, 'a');

  const watcherScript = path.join(PROJECT_ROOT, 'src', 'watcher.mjs');
  const args = [watcherScript];
  if (collectMissing) args.push('--collect-missing');

  const childEnv = { ...process.env };
  if (process.versions.electron) {
    childEnv.ELECTRON_RUN_AS_NODE = '1';
  }

  const child = spawn(process.execPath, args, {
    env: childEnv,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);
  return child.pid;
}

async function cmdLaunch(args) {
  const restart = args.includes('--restart');
  const collectMissing = args.includes('--collect-missing');
  const foreground = args.includes('--foreground');

  const exePath = detectAntigravityExecutable();
  if (!exePath) {
    console.error('[agy-ko] Antigravity 앱을 찾을 수 없습니다. 먼저 Antigravity를 설치해 주세요.');
    process.exit(1);
  }

  const activeInfo = readDevToolsActivePort();
  const debugPortAlive = activeInfo ? await isLoopbackPortAlive(activeInfo.port) : false;
  const appRunning = isAntigravityProcessRunning();

  if (appRunning && debugPortAlive) {
    focusOrLaunchAntigravity(exePath, []);
    const existingBridge = readRunningBridgeInfo();
    if (existingBridge && existingBridge.port === activeInfo.port) {
      console.log(
        `[agy-ko] 이미 한국어 브리지가 실행 중입니다 (PID=${existingBridge.pid}, CDP=${activeInfo.port}).`,
      );
      return;
    }
    if (foreground) {
      await startBridge({ collectMissing });
    } else {
      const pid = spawnDetachedBridge({ collectMissing });
      console.log(`[agy-ko] 실행 중인 Antigravity에 한국어 패치를 연결했습니다 (PID=${pid}, CDP=${activeInfo.port}).`);
    }
    return;
  }

  if (appRunning && !debugPortAlive) {
    if (!restart) {
      console.error(
        '[agy-ko] Antigravity가 이미 실행 중입니다 (원격 디버깅 포트 없음).\n' +
          '  한국어 패치를 적용하려면 Antigravity를 종료한 뒤 다시 실행하거나,\n' +
          '  다음 명령어로 재시작하세요: agy-ko launch --restart',
      );
      process.exit(1);
    }

    console.log('[agy-ko] 기존 Antigravity를 종료하는 중...');
    const exited = await quitAntigravityAndWait(10000);
    if (!exited) {
      console.error('[agy-ko] 기존 Antigravity를 자동으로 종료하지 못했습니다. 직접 종료한 후 다시 실행해 주세요.');
      process.exit(1);
    }
  }

  console.log('[agy-ko] 한국어 패치 모드로 Antigravity를 실행합니다...');
  focusOrLaunchAntigravity(exePath, ['--remote-debugging-port=0']);

  const readyInfo = await waitForDevToolsActivePort({ timeoutMs: 25000 });
  if (foreground) {
    await startBridge({ wsUrl: readyInfo.wsUrl, collectMissing });
  } else {
    const pid = spawnDetachedBridge({ collectMissing });
    console.log(`[agy-ko] 한국어 패치 연결 완료 (PID=${pid}, CDP=${readyInfo.port}).`);
    console.log('[agy-ko] 단축키 Cmd+Option+Shift+K (macOS) / Ctrl+Alt+Shift+K (Win/Linux) 로 한/영 전환 가능');
  }
}

async function cmdAttach(args) {
  const collectMissing = args.includes('--collect-missing');
  const foreground = args.includes('--foreground');
  const activeInfo = readDevToolsActivePort();
  if (!activeInfo || !(await isLoopbackPortAlive(activeInfo.port))) {
    console.error(
      '[agy-ko] 연결할 수 있는 DevToolsActivePort가 없습니다.\n' +
        '  먼저 "agy-ko launch" 로 Antigravity를 실행해 주세요.',
    );
    process.exit(1);
  }

  if (foreground) {
    await startBridge({ wsUrl: activeInfo.wsUrl, collectMissing });
  } else {
    const pid = spawnDetachedBridge({ collectMissing });
    console.log(`[agy-ko] 한국어 브리지 연결 완료 (PID=${pid}, CDP=${activeInfo.port}).`);
  }
}

function cmdStop() {
  let stoppedAny = false;
  const bridge = readRunningBridgeInfo();
  if (bridge) {
    try {
      process.kill(bridge.pid, 'SIGTERM');
      console.log(`[agy-ko] 한국어 브리지를 중지했습니다 (PID=${bridge.pid}).`);
      stoppedAny = true;
    } catch (err) {
      console.error(`[agy-ko] 브리지 중지 실패 (PID=${bridge.pid}): ${err.message}`);
    }
  }
  const watcher = readRunningWatcherInfo();
  if (watcher) {
    try {
      process.kill(watcher.pid, 'SIGTERM');
      console.log(`[agy-ko] 자동 감시 워처를 중지했습니다 (PID=${watcher.pid}).`);
      stoppedAny = true;
    } catch (err) {
      console.error(`[agy-ko] 워처 중지 실패 (PID=${watcher.pid}): ${err.message}`);
    }
  }
  if (!stoppedAny) {
    console.log('[agy-ko] 실행 중인 브리지 또는 워처가 없습니다.');
  }
}

async function cmdWatch(args) {
  const foreground = args.includes('--foreground');
  const collectMissing = args.includes('--collect-missing');
  const existing = readRunningWatcherInfo();
  if (existing) {
    console.log(`[agy-ko] 자동 감시 워처가 이미 실행 중입니다 (PID=${existing.pid}).`);
    return;
  }
  if (foreground) {
    await startWatcher({ collectMissing });
    return;
  }
  const pid = spawnDetachedWatcher({ collectMissing });
  console.log(`[agy-ko] 백그라운드 자동 감시 워처를 시작했습니다 (PID=${pid}).`);
}

function getServiceStatus() {
  if (process.platform === 'darwin') {
    const plistPath = getLaunchAgentPlistPath();
    const installed = fs.existsSync(plistPath);
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    const res = spawnSync('launchctl', ['print', `gui/${uid}/io.github.sj50179.antigravity-ko`], {
      stdio: 'ignore',
    });
    return { installed, loaded: res.status === 0, path: plistPath };
  }
  if (process.platform === 'linux') {
    const svcPath = getSystemdServicePath();
    const installed = fs.existsSync(svcPath);
    const res = spawnSync('systemctl', ['--user', 'is-active', '--quiet', 'antigravity-ko.service'], {
      stdio: 'ignore',
    });
    return { installed, loaded: res.status === 0, path: svcPath };
  }
  const watcher = readRunningWatcherInfo();
  return { installed: Boolean(watcher), loaded: Boolean(watcher), path: 'Windows Startup Watcher' };
}

function buildMacLaunchAgentPlist() {
  const watcherScript = path.join(PROJECT_ROOT, 'src', 'watcher.mjs');
  const logPath = getWatcherLogPath();
  const isElectron = Boolean(process.versions.electron);
  const envXml = isElectron
    ? `  <key>EnvironmentVariables</key>
  <dict>
    <key>ELECTRON_RUN_AS_NODE</key>
    <string>1</string>
  </dict>
`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>io.github.sj50179.antigravity-ko</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${watcherScript}</string>
  </array>
${envXml}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${logPath}</string>
  <key>StandardErrorPath</key>
  <string>${logPath}</string>
</dict>
</plist>
`;
}

function cmdService(args) {
  const sub = args[0] || 'status';
  if (sub === 'status') {
    const svc = getServiceStatus();
    const watcher = readRunningWatcherInfo();
    console.log(`자동 감시 서비스: ${svc.installed ? '등록됨' : '미등록'} / ${svc.loaded || watcher ? '실행 중' : '중지됨'}`);
    console.log(`  서비스 파일    : ${svc.path}`);
    if (watcher) {
      console.log(`  워처 PID       : ${watcher.pid}`);
    }
    return;
  }

  if (process.platform === 'darwin') {
    const plistPath = getLaunchAgentPlistPath();
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    const domainTarget = `gui/${uid}`;
    const serviceTarget = `${domainTarget}/io.github.sj50179.antigravity-ko`;

    if (sub === 'install' || sub === 'start') {
      fs.mkdirSync(path.dirname(plistPath), { recursive: true });
      fs.mkdirSync(getAgyKoHome(), { recursive: true });
      fs.writeFileSync(plistPath, buildMacLaunchAgentPlist(), 'utf8');
      spawnSync('launchctl', ['bootout', serviceTarget], { stdio: 'ignore' });
      const bootRes = spawnSync('launchctl', ['bootstrap', domainTarget, plistPath], {
        encoding: 'utf8',
      });
      if (bootRes.status !== 0) {
        spawnSync('launchctl', ['load', '-w', plistPath], { stdio: 'inherit' });
      }
      console.log(`[agy-ko] macOS 자동 감시 서비스 등록 및 시작 완료: ${plistPath}`);
      return;
    }

    if (sub === 'stop') {
      spawnSync('launchctl', ['bootout', serviceTarget], { stdio: 'ignore' });
      spawnSync('launchctl', ['unload', plistPath], { stdio: 'ignore' });
      cmdStop();
      console.log('[agy-ko] macOS 자동 감시 서비스를 중지했습니다.');
      return;
    }

    if (sub === 'uninstall') {
      spawnSync('launchctl', ['bootout', serviceTarget], { stdio: 'ignore' });
      spawnSync('launchctl', ['unload', '-w', plistPath], { stdio: 'ignore' });
      if (fs.existsSync(plistPath)) fs.unlinkSync(plistPath);
      cmdStop();
      console.log('[agy-ko] macOS 자동 감시 서비스를 제거했습니다.');
      return;
    }
  } else if (process.platform === 'linux') {
    const svcPath = getSystemdServicePath();
    const watcherScript = path.join(PROJECT_ROOT, 'src', 'watcher.mjs');
    const envLine = process.versions.electron ? 'Environment=ELECTRON_RUN_AS_NODE=1\n' : '';
    if (sub === 'install' || sub === 'start') {
      fs.mkdirSync(path.dirname(svcPath), { recursive: true });
      fs.writeFileSync(
        svcPath,
        `[Unit]\nDescription=Antigravity Korean Language Patch Auto-Attach Watcher\nAfter=graphical-session.target\n\n[Service]\nType=simple\n${envLine}ExecStart=${process.execPath} ${watcherScript}\nRestart=always\nRestartSec=3\n\n[Install]\nWantedBy=default.target\n`,
        'utf8',
      );
      spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
      spawnSync('systemctl', ['--user', 'enable', '--now', 'antigravity-ko.service'], {
        stdio: 'inherit',
      });
      console.log(`[agy-ko] systemd 사용자 서비스 등록 완료: ${svcPath}`);
      return;
    }
    if (sub === 'stop') {
      spawnSync('systemctl', ['--user', 'stop', 'antigravity-ko.service'], { stdio: 'ignore' });
      cmdStop();
      return;
    }
    if (sub === 'uninstall') {
      spawnSync('systemctl', ['--user', 'disable', '--now', 'antigravity-ko.service'], {
        stdio: 'ignore',
      });
      if (fs.existsSync(svcPath)) fs.unlinkSync(svcPath);
      spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
      cmdStop();
      console.log('[agy-ko] systemd 사용자 서비스를 제거했습니다.');
      return;
    }
  } else {
    if (sub === 'start') {
      const pid = spawnDetachedWatcher();
      console.log(`[agy-ko] Windows 워처를 시작했습니다 (PID=${pid}).`);
      return;
    }
    if (sub === 'stop' || sub === 'uninstall') {
      cmdStop();
      return;
    }
  }

  console.error(`[agy-ko] 지원하지 않는 service 하위 명령어: ${sub}`);
  process.exit(1);
}

async function cmdStatus() {
  const cliVersion = readCliVersion();
  const exePath = detectAntigravityExecutable();
  const appVersion = detectAntigravityVersion();
  const lsBinary = detectLanguageServerBinary();
  const bundle = loadLocaleBundle();
  const appRunning = isAntigravityProcessRunning();
  const activePortPath = getDevToolsActivePortPath();
  const activeInfo = readDevToolsActivePort(activePortPath);
  const cdpAlive = activeInfo ? await isLoopbackPortAlive(activeInfo.port) : false;
  const bridge = readRunningBridgeInfo();
  const watcher = readRunningWatcherInfo();
  const svc = getServiceStatus();
  const customPath = getCustomLocalePath();
  const syncState = readSyncState();
  const autoSyncOn = isAutoSyncEnabled();
  const updateState = readUpdateState();
  const autoUpdateOn = isAutoUpdateEnabled();
  const sourceLabel = bundle.source === 'synced' ? '자동 동기화 사전' : '내장 기본 사전';

  const formatSyncTime = (ms) => {
    const n = Number(ms);
    return Number.isFinite(n) && n > 0 ? new Date(n).toLocaleString('ko-KR') : null;
  };
  const lastChecked = formatSyncTime(syncState?.lastCheckedAt);
  const lastUpdated = formatSyncTime(syncState?.lastUpdatedAt);
  let syncSummary = autoSyncOn ? '활성 (24시간 주기)' : '비활성 (AGY_KO_AUTO_SYNC=0)';
  if (lastChecked) syncSummary += `, 최근 확인: ${lastChecked}`;
  if (lastUpdated) syncSummary += `, 최근 갱신: ${lastUpdated}`;

  const updChecked = formatSyncTime(updateState?.lastCheckedAt);
  const updUpdated = formatSyncTime(updateState?.lastUpdatedAt);
  let updateSummary = autoUpdateOn ? '활성 (24시간 주기)' : '비활성 (AGY_KO_AUTO_UPDATE=0)';
  if (updChecked) updateSummary += `, 최근 확인: ${updChecked}`;
  if (updUpdated) updateSummary += `, 최근 갱신: ${updUpdated}`;

  console.log(`antigravity-ko (CLI: agy-ko) v${cliVersion}`);
  console.log(`  Antigravity 앱   : ${exePath ? `${exePath} (v${appVersion || 'unknown'})` : '설치되지 않음'}`);
  console.log(`  Language Server  : ${lsBinary || '찾을 수 없음'}`);
  console.log(`  번역 사전        : ${bundle.stringCount}개 문구, ${bundle.patternCount}개 패턴 (${sourceLabel}, 사용자 재정의 ${bundle.customStringCount}개)`);
  console.log(`  사전 자동 동기화 : ${syncSummary}`);
  console.log(`  코드 자동 업데이트 : ${updateSummary}`);
  console.log(`  사용자 재정의    : ${customPath}${fs.existsSync(customPath) ? ' (적용됨)' : ' (없음)'}`);
  console.log(`  앱 실행 상태     : ${appRunning ? '실행 중' : '종료됨'}`);
  console.log(`  CDP 디버깅 포트  : ${cdpAlive ? `활성 (127.0.0.1:${activeInfo.port})` : '비활성'}`);
  console.log(`  한글 브리지      : ${bridge ? `실행 중 (PID=${bridge.pid}, port=${bridge.port})` : '중지됨'}`);
  console.log(`  자동 감시 서비스 : ${svc.installed ? '등록됨' : '미등록'} / ${watcher ? `실행 중 (PID=${watcher.pid})` : svc.loaded ? '실행 중' : '중지됨'}`);
}

function cmdExtract(args) {
  let outPath;
  let binaryPath;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) outPath = path.resolve(args[++i]);
    if (args[i] === '--binary' && args[i + 1]) binaryPath = path.resolve(args[++i]);
  }
  const res = runExtract({
    ...(outPath ? { outPath } : {}),
    ...(binaryPath ? { binaryPath } : {}),
  });
  console.log(`[agy-ko extract] Antigravity v${res.appVersion}`);
  console.log(`  후보 문자열 : ${res.totalCandidates}`);
  console.log(`  번역 커버   : ${res.translatedCount} (${res.coveragePct}%)`);
  console.log(`  미번역 항목 : ${res.missingCount} -> ${res.outPath}`);
}

async function cmdSync() {
  console.log('[agy-ko] GitHub에서 최신 한국어 사전을 확인하는 중...');
  const res = await syncLocales({ force: true });
  if (res.status === 'updated') {
    console.log(
      `[agy-ko] 최신 사전을 검증 후 적용했습니다 (${res.stringCount}개 문구, ${res.patternCount}개 패턴).`,
    );
    return;
  }
  if (res.status === 'up-to-date') {
    console.log('[agy-ko] 이미 최신 번역 사전을 사용 중입니다.');
    return;
  }
  console.error(`[agy-ko] 사전 동기화에 실패했습니다: ${res.error}`);
  if (Array.isArray(res.errors) && res.errors.length > 0) {
    for (const msg of res.errors.slice(0, 5)) {
      console.error(`  - ${msg}`);
    }
  }
  process.exit(1);
}

async function cmdUpdate() {
  console.log('[agy-ko] GitHub에서 최신 버전(코드 + 번역 사전)을 확인하는 중...');
  const res = await checkSelfUpdate({ force: true });
  if (res.status === 'updated') {
    console.log(
      `[agy-ko] 최신 버전으로 업데이트했습니다 (v${res.version || 'latest'}, ${res.commitSha ? res.commitSha.slice(0, 7) : 'ok'}).`,
    );
    console.log('  ~/.agy-ko/custom.json 사용자 번역 파일은 그대로 보존되었습니다.');
    return;
  }
  if (res.status === 'up-to-date') {
    console.log('[agy-ko] 이미 최신 버전입니다.');
    return;
  }
  if (res.status === 'skipped' && res.reason === 'dirty-repo') {
    console.log('[agy-ko] 로컬 Git 작업 트리에 커밋되지 않은 변경 사항이 있어 자동 덮어쓰기를 건너뛰었습니다.');
    return;
  }
  console.error(`[agy-ko] 업데이트에 실패했습니다: ${res.error}`);
  process.exit(1);
}

function printHelp() {
  console.log(`antigravity-ko (CLI: agy-ko) v${readCliVersion()} — Antigravity 2.0 무손상 한국어 언어 패치

사용법:
  agy-ko launch [옵션]          한국어 패치가 적용된 상태로 Antigravity 실행
    --restart                   이미 실행 중이면 재시작 후 한국어 패치 연결
    --foreground                브리지를 백그라운드가 아닌 포그라운드에서 실행
    --collect-missing           실행 중 미번역 UI 문자열 수집 활성화

  agy-ko watch [--foreground]   새 Antigravity 실행 시 자동 감지해 한글 패치 적용
  agy-ko service <subcmd>       백그라운드 자동 감시 서비스 관리 (install|uninstall|status|start|stop)
  agy-ko attach                 원격 디버깅 포트로 실행 중인 Antigravity에 연결
  agy-ko stop                   실행 중인 agy-ko 브리지/워처 프로세스 종료
  agy-ko status                 설치 정보, 번역 수, 앱/브리지/서비스/동기화 상태 확인
  agy-ko sync                   GitHub에서 최신 한국어 사전(ko.json/patterns.json) 즉시 동기화
  agy-ko extract [--out]        설치된 Antigravity에서 새 UI 문자열 추출
  agy-ko update                 antigravity-ko 최신 번역/코드로 업데이트
  agy-ko help                   도움말 표시

환경 변수:
  AGY_KO_AUTO_SYNC=0            하루 1회 사전 자동 동기화 비활성화
  AGY_KO_AUTO_UPDATE=0          하루 1회 코드·사전 자동 업데이트 비활성화

실행 중 한/영 실시간 전환 단축키:
  macOS   : Cmd + Option + Shift + K
  Win/Lin : Ctrl + Alt + Shift + K`);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || 'help';
  const rest = argv.slice(1);

  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    console.log(`agy-ko ${readCliVersion()}`);
    return;
  }

  switch (cmd) {
    case 'launch':
      await cmdLaunch(rest);
      break;
    case 'watch':
      await cmdWatch(rest);
      break;
    case 'service':
      cmdService(rest);
      break;
    case 'attach':
      await cmdAttach(rest);
      break;
    case 'stop':
      cmdStop();
      break;
    case 'status':
      await cmdStatus();
      break;
    case 'sync':
      await cmdSync();
      break;
    case 'extract':
      cmdExtract(rest);
      break;
    case 'update':
      await cmdUpdate();
      break;
    case 'help':
    case '--help':
    case '-h':
      printHelp();
      break;
    default:
      console.error(`[agy-ko] 알 수 없는 명령어: ${cmd}`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[agy-ko] 오류: ${err.message}`);
  process.exit(1);
});
