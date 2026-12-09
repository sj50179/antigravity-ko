#!/usr/bin/env node
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CdpClient } from './cdp-client.mjs';
import { buildInjectionScript } from './injector.mjs';
import { syncLocalesIfDue } from './locale-sync.mjs';
import {
  getAgyKoHome,
  getBridgeLogPath,
  getBridgePidPath,
  getCustomLocalePath,
  getDefaultLocalesDir,
  getDevToolsActivePortPath,
  getSyncedLocalesDir,
} from './paths.mjs';

const HUB_URL_RE = /^https?:\/\/(127\.0\.0\.1|localhost):\d+(\/|$)/;

/**
 * Parse Antigravity's DevToolsActivePort file.
 * Format: line 1 = port, line 2 = WebSocket path (/devtools/browser/<uuid>).
 * @param {string} [activePortFile]
 * @returns {{ port: number, wsPath: string, wsUrl: string } | null}
 */
export function readDevToolsActivePort(activePortFile = getDevToolsActivePortPath()) {
  if (!fs.existsSync(activePortFile)) return null;
  try {
    const lines = fs
      .readFileSync(activePortFile, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) return null;
    const port = Number(lines[0]);
    const wsPath = lines[1];
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || !wsPath.startsWith('/')) {
      return null;
    }
    return {
      port,
      wsPath,
      wsUrl: `ws://127.0.0.1:${port}${wsPath}`,
    };
  } catch {
    return null;
  }
}

/**
 * Check if a TCP port on 127.0.0.1 is currently accepting connections.
 * @param {number} port
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>}
 */
export function isLoopbackPortAlive(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

/**
 * Wait until DevToolsActivePort exists and its loopback port responds.
 * @param {{ timeoutMs?: number, activePortFile?: string }} [opts]
 */
export async function waitForDevToolsActivePort(opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 20000;
  const activePortFile = opts.activePortFile || getDevToolsActivePortPath();
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const info = readDevToolsActivePort(activePortFile);
    if (info && (await isLoopbackPortAlive(info.port, 500))) {
      return info;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Antigravity DevToolsActivePort (${activePortFile})`);
}

/**
 * Determine whether a CDP target is an Antigravity Hub UI surface.
 * Strictly ignores external browser pages, devtools, extensions, and custom schemes.
 * @param {{ type?: string, url?: string }} targetInfo
 * @returns {boolean}
 */
export function isHubUiTarget(targetInfo) {
  if (!targetInfo || typeof targetInfo.url !== 'string') return false;
  const { type, url } = targetInfo;
  if (!HUB_URL_RE.test(url)) return false;
  return type === 'page' || type === 'webview' || type === 'other';
}

function logLine(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
}

/**
 * Start the live CDP bridge for an active Antigravity instance.
 */
export async function startBridge(opts = {}) {
  const homeDir = getAgyKoHome();
  fs.mkdirSync(homeDir, { recursive: true });

  const activeInfo = opts.wsUrl
    ? { wsUrl: opts.wsUrl, port: Number(new URL(opts.wsUrl).port) }
    : await waitForDevToolsActivePort({
        timeoutMs: opts.waitTimeoutMs ?? 20000,
        activePortFile: opts.activePortFile,
      });

  const pidPath = getBridgePidPath();
  fs.writeFileSync(
    pidPath,
    JSON.stringify({
      pid: process.pid,
      port: activeInfo.port,
      wsUrl: activeInfo.wsUrl,
      startedAt: new Date().toISOString(),
    }) + '\n',
    'utf8',
  );

  const cleanupPid = () => {
    try {
      if (fs.existsSync(pidPath)) {
        const data = JSON.parse(fs.readFileSync(pidPath, 'utf8'));
        if (data.pid === process.pid) {
          fs.unlinkSync(pidPath);
        }
      }
    } catch {
      // ignore
    }
  };

  let bundle = buildInjectionScript({
    localesDir: opts.localesDir,
    syncedLocalesDir: opts.syncedLocalesDir,
    customPath: opts.customPath,
    collectMissing: Boolean(opts.collectMissing),
  });

  const client = new CdpClient();
  // targetId -> { sessionId, url, scriptIdentifier }
  const attachedTargets = new Map();
  const attachingTargets = new Set();

  async function injectSession(sessionId, targetId) {
    try {
      await client.send('Page.enable', {}, sessionId).catch(() => {});
      await client.send('Runtime.enable', {}, sessionId).catch(() => {});
      const added = await client.send(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: bundle.source },
        sessionId,
      );
      await client.send(
        'Runtime.evaluate',
        { expression: bundle.source, awaitPromise: false },
        sessionId,
      );
      const prev = attachedTargets.get(targetId);
      if (prev) {
        if (prev.scriptIdentifier) {
          await client
            .send(
              'Page.removeScriptToEvaluateOnNewDocument',
              { identifier: prev.scriptIdentifier },
              sessionId,
            )
            .catch(() => {});
        }
        prev.scriptIdentifier = added?.identifier || prev.scriptIdentifier;
      }
      return added?.identifier || null;
    } catch (err) {
      logLine(`Failed injecting target ${targetId}: ${err.message}`);
      return null;
    }
  }

  async function maybeAttachTarget(targetInfo) {
    const targetId = targetInfo?.targetId;
    if (!targetId) return;
    if (!isHubUiTarget(targetInfo)) return;
    if (attachedTargets.has(targetId) || attachingTargets.has(targetId)) return;

    attachingTargets.add(targetId);
    try {
      const res = await client.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      const sessionId = res?.sessionId;
      if (!sessionId) return;
      attachedTargets.set(targetId, {
        sessionId,
        url: targetInfo.url,
        scriptIdentifier: null,
      });
      await injectSession(sessionId, targetId);
      logLine(`Attached & injected Hub target (${targetId}): ${targetInfo.url}`);
    } catch (err) {
      logLine(`Attach error (${targetId}): ${err.message}`);
    } finally {
      attachingTargets.delete(targetId);
    }
  }

  client.on('event:Target.targetCreated', ({ params }) => {
    void maybeAttachTarget(params?.targetInfo);
  });

  client.on('event:Target.targetInfoChanged', ({ params }) => {
    const info = params?.targetInfo;
    if (!info) return;
    if (isHubUiTarget(info) && !attachedTargets.has(info.targetId)) {
      void maybeAttachTarget(info);
    }
  });

  client.on('event:Target.targetDestroyed', ({ params }) => {
    if (params?.targetId) {
      attachedTargets.delete(params.targetId);
    }
  });

  client.on('event:Target.detachedFromTarget', ({ params }) => {
    if (params?.targetId) {
      attachedTargets.delete(params.targetId);
    }
  });

  await client.connect(activeInfo.wsUrl);
  logLine(
    `Connected to Antigravity CDP (port=${activeInfo.port}, strings=${bundle.stats.stringCount}, patterns=${bundle.stats.patternCount})`,
  );

  await client.send('Target.setDiscoverTargets', { discover: true });
  const { targetInfos = [] } = await client.send('Target.getTargets');
  for (const info of targetInfos) {
    await maybeAttachTarget(info);
  }

  // Hot-reload locale files & ~/.agy-ko/custom.json on change
  const watchers = [];
  let reloadTimer = null;
  const scheduleHotReload = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(async () => {
      try {
        bundle = buildInjectionScript({
          localesDir: opts.localesDir,
          syncedLocalesDir: opts.syncedLocalesDir,
          customPath: opts.customPath,
          collectMissing: Boolean(opts.collectMissing),
        });
        logLine(`Hot-reloading locale (${bundle.stats.stringCount} strings, ${bundle.stats.patternCount} patterns)...`);
        for (const [targetId, entry] of attachedTargets.entries()) {
          await injectSession(entry.sessionId, targetId);
        }
      } catch (err) {
        logLine(`Hot-reload error: ${err.message}`);
      }
    }, 200);
  };

  const localesDir = opts.localesDir || getDefaultLocalesDir();
  const syncedDir =
    opts.syncedLocalesDir !== undefined
      ? opts.syncedLocalesDir
      : opts.localesDir
        ? null
        : getSyncedLocalesDir();
  const watchTargets = [
    path.join(localesDir, 'ko.json'),
    path.join(localesDir, 'patterns.json'),
    opts.customPath || getCustomLocalePath(),
  ];
  for (const filePath of watchTargets) {
    try {
      if (fs.existsSync(filePath)) {
        watchers.push(fs.watch(filePath, scheduleHotReload));
      }
    } catch {
      // ignore watch failures
    }
  }

  let syncedDirWatched = false;
  const ensureSyncedDirWatch = () => {
    if (syncedDirWatched || !syncedDir || !fs.existsSync(syncedDir)) return;
    try {
      const w = fs.watch(syncedDir, (_, filename) => {
        if (!filename || filename === 'ko.json' || filename === 'patterns.json') {
          scheduleHotReload();
        }
      });
      watchers.push(w);
      syncedDirWatched = true;
    } catch {
      // ignore watch failures
    }
  };
  ensureSyncedDirWatch();

  let syncTimer = null;
  let syncInFlight = false;
  const runAutoSync = async () => {
    if (syncInFlight || opts.disableAutoSync) return;
    syncInFlight = true;
    try {
      const res = await syncLocalesIfDue({
        localesDir: opts.localesDir,
        ...(syncedDir ? { syncedDir } : {}),
      });
      if (res.status === 'updated') {
        logLine(`Auto-synced dictionary (${res.stringCount} strings, ${res.patternCount} patterns); reloading targets.`);
        ensureSyncedDirWatch();
        scheduleHotReload();
      } else if (res.status === 'error') {
        logLine(`Dictionary auto-sync failed (keeping existing dictionary): ${res.error}`);
      }
    } catch (err) {
      logLine(`Dictionary auto-sync error: ${err.message}`);
    } finally {
      syncInFlight = false;
    }
  };

  if (!opts.disableAutoSync) {
    void runAutoSync();
    syncTimer = setInterval(() => {
      void runAutoSync();
    }, 6 * 60 * 60 * 1000);
    if (typeof syncTimer.unref === 'function') {
      syncTimer.unref();
    }
  }

  const shutdown = () => {
    if (syncTimer) clearInterval(syncTimer);
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    cleanupPid();
    client.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  client.on('close', () => {
    logLine('Antigravity closed; exiting bridge.');
    if (syncTimer) clearInterval(syncTimer);
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    cleanupPid();
    process.exit(0);
  });

  client.on('error', (err) => {
    logLine(`CDP socket error: ${err.message}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const collectMissing = args.includes('--collect-missing');
  const logFile = getBridgeLogPath();
  if (args.includes('--daemon-log')) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
  }
  startBridge({
    collectMissing,
    ...(process.env.AGY_KO_CDP_URL ? { wsUrl: process.env.AGY_KO_CDP_URL } : {}),
  }).catch((err) => {
    console.error(`[agy-ko bridge] Fatal: ${err.message}`);
    process.exit(1);
  });
}
