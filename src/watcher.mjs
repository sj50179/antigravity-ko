#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  isLoopbackPortAlive,
  readDevToolsActivePort,
  startBridge,
  waitForDevToolsActivePort,
} from './bridge.mjs';
import {
  detectAntigravityExecutable,
  detectMacAppBundle,
  getAgyKoHome,
  getDevToolsActivePortPath,
  getWatcherLogPath,
  getWatcherPidPath,
} from './paths.mjs';
import { checkSelfUpdateIfDue } from './self-update.mjs';

/**
 * Parse `ps -ax -o pid=,command=` lines (or Windows process JSON list) into
 * main Antigravity GUI process records.
 * Strictly excludes Electron helper processes (`--type=`), `--headless`,
 * and `agy-ko` scripts (`agy-ko.mjs`, `bridge.mjs`, `watcher.mjs`).
 *
 * @param {string} psOutput
 * @param {NodeJS.Platform} [platform]
 * @returns {Array<{ pid: number, command: string, hasDebugPort: boolean }>}
 */
export function parseMainAntigravityProcesses(psOutput, platform = process.platform) {
  const results = [];
  if (!psOutput) return results;

  const lines = psOutput.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d+)\s+([\s\S]+)$/);
    if (!match) continue;

    const pid = Number(match[1]);
    const command = match[2];
    if (!Number.isInteger(pid) || pid <= 0) continue;

    // Exclude Electron helper sub-processes and our own Node/Electron CLI/daemon scripts
    if (
      command.includes('--type=') ||
      command.includes('--headless') ||
      command.includes('agy-ko.mjs') ||
      command.includes('bridge.mjs') ||
      command.includes('watcher.mjs') ||
      command.includes('language_server') ||
      command.includes('agy-desktop-')
    ) {
      continue;
    }

    let isMainApp = false;
    if (platform === 'darwin') {
      isMainApp = /(?:^|\/|\s)Antigravity\.app\/Contents\/MacOS\/Antigravity(?:\s|$)/i.test(command);
    } else if (platform === 'win32') {
      isMainApp = /(?:^|\\|\s)Antigravity\.exe(?:"|\s|$)/i.test(command);
    } else {
      isMainApp = /(?:^|\/|\s)antigravity(?:\s|$)/i.test(command);
    }

    if (!isMainApp) continue;

    results.push({
      pid,
      command,
      hasDebugPort: /--remote-debugging-port(?:=|\s)\d+/i.test(command),
    });
  }

  return results;
}

/**
 * List currently running main Antigravity GUI processes across platforms.
 * @returns {Array<{ pid: number, command: string, hasDebugPort: boolean }>}
 */
export function listMainAntigravityProcesses() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          "Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }",
        ],
        { encoding: 'utf8', timeout: 4000 },
      );
      return parseMainAntigravityProcesses(out, 'win32');
    }

    const out = execFileSync('ps', ['-ax', '-o', 'pid=,command='], {
      encoding: 'utf8',
      timeout: 4000,
    });
    return parseMainAntigravityProcesses(out, process.platform);
  } catch {
    return [];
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

function logLine(msg) {
  console.log(`[${new Date().toISOString()}] [watcher] ${msg}`);
}

async function quitAntigravityGracefully(timeoutMs = 6000) {
  try {
    if (process.platform === 'darwin') {
      execFileSync('osascript', ['-e', 'tell application "Antigravity" to quit'], {
        stdio: 'ignore',
        timeout: 4000,
      });
    } else if (process.platform === 'win32') {
      execFileSync('taskkill', ['/IM', 'Antigravity.exe'], { stdio: 'ignore', timeout: 4000 });
    } else {
      execFileSync('pkill', ['-TERM', '-x', 'antigravity'], { stdio: 'ignore', timeout: 4000 });
    }
  } catch {
    // ignore
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (listMainAntigravityProcesses().length === 0) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return listMainAntigravityProcesses().length === 0;
}

function launchAntigravityWithDebugPort() {
  const exePath = detectAntigravityExecutable();
  if (!exePath) {
    throw new Error('Antigravity executable not found.');
  }
  const cleanEnv = { ...process.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  delete cleanEnv.NODE_OPTIONS;

  if (process.platform === 'darwin') {
    const bundle = detectMacAppBundle();
    const openArgs = bundle ? ['-a', bundle] : [exePath];
    openArgs.push('--args', '--remote-debugging-port=0');
    execFileSync('open', openArgs, { env: cleanEnv, stdio: 'ignore' });
    return;
  }

  const child = spawn(exePath, ['--remote-debugging-port=0'], {
    env: cleanEnv,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

/**
 * Start the background auto-attach watcher.
 * - Never kills an already-running non-debug Antigravity session present on startup.
 * - Automatically attaches to any Antigravity session with `--remote-debugging-port`.
 * - Automatically restarts newly launched non-debug Antigravity instances with
 *   `--remote-debugging-port=0` and attaches the Korean CDP bridge.
 */
export async function startWatcher(opts = {}) {
  const pollMs = opts.pollMs ?? 1500;
  const collectMissing = Boolean(opts.collectMissing);
  const homeDir = getAgyKoHome();
  fs.mkdirSync(homeDir, { recursive: true });

  const pidPath = getWatcherPidPath();
  fs.writeFileSync(
    pidPath,
    JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
    }) + '\n',
    'utf8',
  );

  const cleanupPid = () => {
    try {
      if (fs.existsSync(pidPath)) {
        const data = JSON.parse(fs.readFileSync(pidPath, 'utf8'));
        if (data.pid === process.pid) fs.unlinkSync(pidPath);
      }
    } catch {
      // ignore
    }
  };

  let running = true;
  let activeBridge = null; // { pid, stop }
  let lastRestartAt = 0;
  const ignoredPids = new Set();

  // Startup safety: never kill pre-existing non-debug sessions!
  const initialProcs = listMainAntigravityProcesses();
  for (const proc of initialProcs) {
    if (!proc.hasDebugPort) {
      ignoredPids.add(proc.pid);
      logLine(`Existing non-debug Antigravity PID=${proc.pid} detected on startup; leaving untouched until next launch.`);
    }
  }

  function spawnBridgeChild(wsUrl) {
    const bridgeScript = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bridge.mjs');
    const args = [bridgeScript];
    if (collectMissing) args.push('--collect-missing');

    const childEnv = { ...process.env };
    if (process.versions.electron) {
      childEnv.ELECTRON_RUN_AS_NODE = '1';
    }
    if (wsUrl) {
      childEnv.AGY_KO_CDP_URL = wsUrl;
    }

    const logFd = fs.openSync(getWatcherLogPath(), 'a');
    const child = spawn(process.execPath, args, {
      env: childEnv,
      stdio: ['ignore', logFd, logFd],
    });
    fs.closeSync(logFd);
    return child;
  }

  async function tick() {
    if (!running) return;

    // Clean up exited ignored PIDs
    for (const pid of [...ignoredPids]) {
      if (!isPidAlive(pid)) {
        ignoredPids.delete(pid);
      }
    }

    // If bridge child is active and its Antigravity PID is still alive, wait.
    if (activeBridge) {
      if (isPidAlive(activeBridge.appPid) && activeBridge.child.exitCode === null) {
        return;
      }
      if (activeBridge.child.exitCode === null) {
        try {
          activeBridge.child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      activeBridge = null;
    }

    const procs = listMainAntigravityProcesses();
    if (procs.length === 0) return;

    // 1. Prefer any process already running with a live DevToolsActivePort
    const debugProc = procs.find((p) => p.hasDebugPort);
    if (debugProc) {
      const info = readDevToolsActivePort(getDevToolsActivePortPath());
      if (info && (await isLoopbackPortAlive(info.port, 500))) {
        logLine(`Attaching bridge to Antigravity PID=${debugProc.pid} (CDP=${info.port})`);
        const child = spawnBridgeChild(info.wsUrl);
        activeBridge = { appPid: debugProc.pid, child };
        child.once('exit', () => {
          if (activeBridge?.child === child) activeBridge = null;
        });
      }
      return;
    }

    // 2. Check for a newly launched non-debug Antigravity process
    const newProc = procs.find((p) => !ignoredPids.has(p.pid));
    if (!newProc) return;

    const now = Date.now();
    if (now - lastRestartAt < 15000) {
      return;
    }
    lastRestartAt = now;

    logLine(`New Antigravity launch detected (PID=${newProc.pid}) without debug port; relaunching with Korean patch...`);
    const exited = await quitAntigravityGracefully(6000);
    if (!exited) {
      logLine(`Could not gracefully quit Antigravity PID=${newProc.pid}; skipping to avoid disrupting session.`);
      ignoredPids.add(newProc.pid);
      return;
    }

    try {
      launchAntigravityWithDebugPort();
      const readyInfo = await waitForDevToolsActivePort({ timeoutMs: 20000 });
      const latestProcs = listMainAntigravityProcesses();
      const launchedProc = latestProcs.find((p) => p.hasDebugPort) || latestProcs[0];
      const appPid = launchedProc ? launchedProc.pid : 0;
      const child = spawnBridgeChild(readyInfo.wsUrl);
      activeBridge = { appPid, child };
      child.once('exit', () => {
        if (activeBridge?.child === child) activeBridge = null;
      });
      logLine(`Attached bridge after relaunch (PID=${appPid}, CDP=${readyInfo.port}).`);
    } catch (err) {
      logLine(`Relaunch/attach failed: ${err.message}`);
    }
  }

  const shutdown = () => {
    running = false;
    if (updateTimer) clearInterval(updateTimer);
    if (activeBridge?.child && activeBridge.child.exitCode === null) {
      try {
        activeBridge.child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    cleanupPid();
    process.exit(0);
  };

  let updateTimer = null;
  let selfUpdateInFlight = false;
  const runSelfUpdateCheck = async () => {
    if (selfUpdateInFlight || opts.disableAutoUpdate) return;
    selfUpdateInFlight = true;
    try {
      const res = await checkSelfUpdateIfDue();
      if (res.status === 'updated') {
        logLine(
          `Auto-updated antigravity-ko (${res.version || 'latest'}, ${res.commitSha ? res.commitSha.slice(0, 7) : 'ok'}); restarting bridge to apply.`,
        );
        if (activeBridge?.child && activeBridge.child.exitCode === null) {
          try {
            activeBridge.child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      } else if (res.status === 'error') {
        logLine(`Self-update check failed (keeping current version): ${res.error}`);
      }
    } catch (err) {
      logLine(`Self-update check error: ${err.message}`);
    } finally {
      selfUpdateInFlight = false;
    }
  };

  if (!opts.disableAutoUpdate) {
    void runSelfUpdateCheck();
    updateTimer = setInterval(() => {
      void runSelfUpdateCheck();
    }, 6 * 60 * 60 * 1000);
    if (typeof updateTimer.unref === 'function') {
      updateTimer.unref();
    }
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  logLine(`Started auto-attach watcher (PID=${process.pid}, pollMs=${pollMs}).`);
  while (running) {
    try {
      await tick();
    } catch (err) {
      logLine(`Tick error: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const collectMissing = process.argv.includes('--collect-missing');
  startWatcher({ collectMissing }).catch((err) => {
    console.error(`[agy-ko watcher] Fatal: ${err.message}`);
    process.exit(1);
  });
}
