import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { clearSyncedLocales } from './locale-sync.mjs';
import { validateLocaleObjects } from './locale-validator.mjs';
import { PROJECT_ROOT, getSyncedLocalesDir, getUpdateStatePath } from './paths.mjs';

export const DEFAULT_UPDATE_REPO = 'sj50179/antigravity-ko';
export const DEFAULT_UPDATE_BRANCH = 'main';
export const DEFAULT_UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const ERROR_RETRY_INTERVAL_MS = 60 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 12000;
export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9_./-]+$/;

const REQUIRED_RUNTIME_FILES = [
  'package.json',
  'bin/agy-ko.mjs',
  'src/bridge.mjs',
  'src/cdp-client.mjs',
  'src/injector.mjs',
  'src/locale-sync.mjs',
  'src/locale-validator.mjs',
  'src/paths.mjs',
  'src/renderer-i18n.js',
  'src/self-update.mjs',
  'src/watcher.mjs',
  'locales/ko.json',
  'locales/patterns.json',
];

const SYNTAX_CHECK_FILES = [
  'bin/agy-ko.mjs',
  'src/bridge.mjs',
  'src/cdp-client.mjs',
  'src/injector.mjs',
  'src/locale-sync.mjs',
  'src/locale-validator.mjs',
  'src/paths.mjs',
  'src/renderer-i18n.js',
  'src/self-update.mjs',
  'src/watcher.mjs',
];

const UPDATE_DIRS = ['bin', 'src', 'locales', 'scripts'];
const UPDATE_FILES = ['package.json', 'README.md', 'LICENSE', 'uninstall.sh', 'uninstall.ps1'];

/**
 * Check whether automatic full code + dictionary updates are enabled.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function isAutoUpdateEnabled(env = process.env) {
  const autoUpdate = String(env.AGY_KO_AUTO_UPDATE ?? '').trim().toLowerCase();
  if (['0', 'false', 'off', 'no'].includes(autoUpdate)) {
    return false;
  }
  const offline = String(env.AGY_KO_OFFLINE ?? '').trim().toLowerCase();
  if (['1', 'true'].includes(offline)) {
    return false;
  }
  return true;
}

/**
 * Resolve auto-update check interval in milliseconds (default 24h).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {number}
 */
export function getUpdateIntervalMs(env = process.env) {
  const raw = env.AGY_KO_UPDATE_INTERVAL_HOURS;
  if (raw !== undefined && String(raw).trim() !== '') {
    const hours = Number(raw);
    if (Number.isFinite(hours) && hours > 0) {
      return Math.max(60_000, Math.round(hours * 3_600_000));
    }
  }
  return DEFAULT_UPDATE_INTERVAL_MS;
}

/**
 * Read update-state.json if present and valid JSON.
 * @param {string} [statePath]
 * @returns {Record<string, any> | null}
 */
export function readUpdateState(statePath = getUpdateStatePath()) {
  if (!statePath || !fs.existsSync(statePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`,
  );
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

function writeUpdateState(statePath, state) {
  writeFileAtomic(statePath, JSON.stringify(state, null, 2) + '\n');
}

function isAllowedUrl(urlObj, allowLoopbackHttp) {
  if (urlObj.protocol === 'https:') return true;
  if (
    allowLoopbackHttp &&
    urlObj.protocol === 'http:' &&
    (urlObj.hostname === '127.0.0.1' || urlObj.hostname === 'localhost')
  ) {
    return true;
  }
  return false;
}

function fetchBufferWithLimit(
  urlStr,
  { etag, accept = '*/*', timeoutMs, maxBytes, allowLoopbackHttp, redirectsLeft = 5 },
) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      reject(new Error(`Invalid URL: ${err.message}`));
      return;
    }

    if (!isAllowedUrl(parsed, allowLoopbackHttp)) {
      reject(new Error(`Disallowed URL for self-update: ${parsed.protocol}//${parsed.host}`));
      return;
    }

    const mod = parsed.protocol === 'https:' ? https : http;
    const headers = {
      'User-Agent': 'antigravity-ko-updater',
      Accept: accept,
    };
    if (etag) {
      headers['If-None-Match'] = etag;
    }

    let settled = false;
    const done = (fn, arg) => {
      if (settled) return;
      settled = true;
      fn(arg);
    };

    const req = mod.request(parsed, { method: 'GET', headers }, (res) => {
      const status = res.statusCode || 0;

      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          done(reject, new Error('Too many redirects during update check'));
          return;
        }
        const nextUrl = new URL(res.headers.location, parsed).toString();
        fetchBufferWithLimit(nextUrl, {
          etag,
          accept,
          timeoutMs,
          maxBytes,
          allowLoopbackHttp,
          redirectsLeft: redirectsLeft - 1,
        }).then(
          (r) => done(resolve, r),
          (e) => done(reject, e),
        );
        return;
      }

      if (status === 304) {
        res.resume();
        done(resolve, {
          status: 304,
          etag: res.headers.etag || etag || null,
          body: Buffer.alloc(0),
        });
        return;
      }

      if (status !== 200) {
        res.resume();
        done(reject, new Error(`HTTP ${status} fetching ${parsed.pathname}`));
        return;
      }

      const contentLength = Number(res.headers['content-length']);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        res.destroy();
        done(reject, new Error(`Update payload exceeds limit (${contentLength} > ${maxBytes} bytes)`));
        return;
      }

      const chunks = [];
      let totalBytes = 0;

      res.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          res.destroy();
          done(reject, new Error(`Update payload exceeded ${maxBytes} byte limit`));
          return;
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        done(resolve, {
          status: 200,
          etag: res.headers.etag || null,
          body: Buffer.concat(chunks),
        });
      });

      res.on('error', (err) => done(reject, err));
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timed out after ${timeoutMs}ms fetching ${parsed.pathname}`));
    });
    req.on('error', (err) => done(reject, err));
    req.end();
  });
}

function readPackageVersion(rootDir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    return pkg?.version ? String(pkg.version) : null;
  } catch {
    return null;
  }
}

function verifyExtractedTree(rootDir, { minStrings = 100, disableSyntaxCheck = false } = {}) {
  for (const rel of REQUIRED_RUNTIME_FILES) {
    if (!fs.existsSync(path.join(rootDir, rel))) {
      return { ok: false, error: `Missing required file in update: ${rel}` };
    }
  }

  let koData;
  let patternsData;
  try {
    koData = JSON.parse(fs.readFileSync(path.join(rootDir, 'locales', 'ko.json'), 'utf8'));
    patternsData = JSON.parse(fs.readFileSync(path.join(rootDir, 'locales', 'patterns.json'), 'utf8'));
  } catch (err) {
    return { ok: false, error: `Invalid JSON in updated locales: ${err.message}` };
  }

  const localeCheck = validateLocaleObjects(koData, patternsData, { minStrings });
  if (!localeCheck.ok) {
    return {
      ok: false,
      error: `Updated locales failed validation: ${localeCheck.errors[0] || 'invalid schema'}`,
    };
  }

  if (!disableSyntaxCheck) {
    const checkEnv = { ...process.env };
    if (process.versions.electron) {
      checkEnv.ELECTRON_RUN_AS_NODE = '1';
    }
    for (const rel of SYNTAX_CHECK_FILES) {
      const targetFile = path.join(rootDir, rel);
      const res = spawnSync(process.execPath, ['--check', targetFile], {
        env: checkEnv,
        encoding: 'utf8',
        timeout: 5000,
      });
      if (res.status !== 0) {
        return {
          ok: false,
          error: `Syntax check failed for ${rel}: ${(res.stderr || res.stdout || '').trim()}`,
        };
      }
    }
  }

  return {
    ok: true,
    version: readPackageVersion(rootDir),
    stringCount: localeCheck.stringCount,
    patternCount: localeCheck.patternCount,
  };
}

function applyVerifiedTree(stageRoot, targetRoot) {
  for (const dirName of UPDATE_DIRS) {
    const srcDir = path.join(stageRoot, dirName);
    if (!fs.existsSync(srcDir)) continue;
    const destDir = path.join(targetRoot, dirName);
    const bakDir = path.join(targetRoot, `.agy-ko-bak-${dirName}-${Date.now()}`);
    if (fs.existsSync(destDir)) {
      fs.renameSync(destDir, bakDir);
    }
    try {
      fs.cpSync(srcDir, destDir, { recursive: true });
      if (fs.existsSync(bakDir)) {
        fs.rmSync(bakDir, { recursive: true, force: true });
      }
    } catch (err) {
      if (!fs.existsSync(destDir) && fs.existsSync(bakDir)) {
        fs.renameSync(bakDir, destDir);
      }
      throw err;
    }
  }

  for (const fileName of UPDATE_FILES) {
    const srcFile = path.join(stageRoot, fileName);
    if (!fs.existsSync(srcFile)) continue;
    writeFileAtomic(path.join(targetRoot, fileName), fs.readFileSync(srcFile));
  }

  if (process.platform !== 'win32') {
    for (const rel of [
      'bin/agy-ko.mjs',
      'src/bridge.mjs',
      'src/watcher.mjs',
      'scripts/extract-strings.mjs',
      'scripts/validate-locales.mjs',
      'uninstall.sh',
    ]) {
      const p = path.join(targetRoot, rel);
      if (fs.existsSync(p)) {
        try {
          fs.chmodSync(p, 0o755);
        } catch {
          // ignore
        }
      }
    }
  }
}

function extractArchiveToDir(archivePath, destDir, format) {
  fs.mkdirSync(destDir, { recursive: true });
  if (format === 'zip') {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Expand-Archive -Path '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: 'pipe', timeout: 20000 },
    );
  } else {
    execFileSync('tar', ['-xzf', archivePath, '-C', destDir], {
      stdio: 'pipe',
      timeout: 20000,
    });
  }

  const entries = fs
    .readdirSync(destDir, { withFileTypes: true })
    .filter((d) => d.isDirectory());
  if (entries.length === 1 && fs.existsSync(path.join(destDir, entries[0].name, 'package.json'))) {
    return path.join(destDir, entries[0].name);
  }
  return destDir;
}

/**
 * Check for and apply verified code + dictionary updates for antigravity-ko.
 * Preserves custom.json, *.pid, *.log, and dirty git working trees.
 *
 * @param {{
 *   force?: boolean,
 *   projectRoot?: string,
 *   statePath?: string,
 *   syncedDir?: string,
 *   repo?: string,
 *   branch?: string,
 *   baseUrl?: string,
 *   intervalMs?: number,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   minStrings?: number,
 *   disableSyntaxCheck?: boolean,
 *   env?: NodeJS.ProcessEnv,
 *   now?: number,
 * }} [opts]
 */
export async function checkSelfUpdate(opts = {}) {
  const env = opts.env || process.env;
  const force = Boolean(opts.force);
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const projectRoot = opts.projectRoot || PROJECT_ROOT;
  const statePath = opts.statePath || getUpdateStatePath();
  const syncedDir = opts.syncedDir || getSyncedLocalesDir();
  const intervalMs = opts.intervalMs ?? getUpdateIntervalMs(env);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? MAX_ARCHIVE_BYTES;
  const minStrings = opts.minStrings ?? 100;

  if (!force && !isAutoUpdateEnabled(env)) {
    return { status: 'disabled' };
  }

  const existingState = readUpdateState(statePath);
  if (!force && existingState) {
    const lastCheckedAt = Number(existingState.lastCheckedAt);
    if (Number.isFinite(lastCheckedAt) && now - lastCheckedAt >= 0 && now - lastCheckedAt < intervalMs) {
      return { status: 'skipped', reason: 'interval', state: existingState };
    }
    const lastErrorAt = Number(existingState.lastErrorAt);
    const backoffMs = Math.min(ERROR_RETRY_INTERVAL_MS, intervalMs);
    if (Number.isFinite(lastErrorAt) && now - lastErrorAt >= 0 && now - lastErrorAt < backoffMs) {
      return { status: 'skipped', reason: 'backoff', state: existingState };
    }
  }

  const repo = opts.repo ?? env.AGY_KO_REPO ?? DEFAULT_UPDATE_REPO;
  const branch = opts.branch ?? env.AGY_KO_BRANCH ?? DEFAULT_UPDATE_BRANCH;
  if (!REPO_RE.test(repo) || repo.includes('..')) {
    return { status: 'error', error: `Invalid repository format: ${repo}` };
  }
  if (!BRANCH_RE.test(branch) || branch.includes('..')) {
    return { status: 'error', error: `Invalid branch format: ${branch}` };
  }

  const recordError = (errorMsg) => {
    const nextState = {
      ...(existingState || {}),
      repo,
      branch,
      lastErrorAt: now,
      lastError: errorMsg,
    };
    try {
      writeUpdateState(statePath, nextState);
    } catch {
      // ignore
    }
    return { status: 'error', error: errorMsg, state: nextState };
  };

  // Mode A: Git-based installation (only when not using a mock baseUrl)
  if (!opts.baseUrl && fs.existsSync(path.join(projectRoot, '.git'))) {
    const localHeadRes = spawnSync('git', ['-C', projectRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const localSha = localHeadRes.status === 0 ? localHeadRes.stdout.trim() : null;

    const dirtyRes = spawnSync('git', ['-C', projectRoot, 'status', '--porcelain'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    if (dirtyRes.status === 0 && dirtyRes.stdout.trim().length > 0) {
      const nextState = {
        ...(existingState || {}),
        mode: 'git',
        repo,
        branch,
        commitSha: localSha,
        version: readPackageVersion(projectRoot),
        lastCheckedAt: now,
      };
      delete nextState.lastErrorAt;
      delete nextState.lastError;
      writeUpdateState(statePath, nextState);
      return { status: 'skipped', reason: 'dirty-repo', state: nextState };
    }

    const lsRemote = spawnSync(
      'git',
      ['-C', projectRoot, 'ls-remote', 'origin', `refs/heads/${branch}`],
      { encoding: 'utf8', timeout: timeoutMs },
    );
    if (lsRemote.status !== 0) {
      return recordError((lsRemote.stderr || lsRemote.stdout || 'git ls-remote failed').trim());
    }
    const remoteSha = (lsRemote.stdout || '').trim().split(/\s+/)[0] || null;
    if (remoteSha && localSha && remoteSha === localSha) {
      const nextState = {
        ...(existingState || {}),
        mode: 'git',
        repo,
        branch,
        commitSha: localSha,
        version: readPackageVersion(projectRoot),
        lastCheckedAt: now,
      };
      delete nextState.lastErrorAt;
      delete nextState.lastError;
      writeUpdateState(statePath, nextState);
      return { status: 'up-to-date', mode: 'git', commitSha: localSha, state: nextState };
    }

    const pullRes = spawnSync('git', ['-C', projectRoot, 'pull', '--ff-only'], {
      encoding: 'utf8',
      timeout: Math.max(timeoutMs, 20000),
    });
    if (pullRes.status !== 0) {
      return recordError((pullRes.stderr || pullRes.stdout || 'git pull failed').trim());
    }

    const newShaRes = spawnSync('git', ['-C', projectRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const newSha = newShaRes.status === 0 ? newShaRes.stdout.trim() : remoteSha;
    clearSyncedLocales(syncedDir);
    const version = readPackageVersion(projectRoot);
    const nextState = {
      mode: 'git',
      repo,
      branch,
      commitSha: newSha,
      version,
      lastCheckedAt: now,
      lastUpdatedAt: now,
    };
    writeUpdateState(statePath, nextState);
    return { status: 'updated', mode: 'git', commitSha: newSha, version, state: nextState };
  }

  // Mode B: Non-Git / Windows / Tarball installation
  const allowLoopbackHttp = Boolean(opts.baseUrl);
  const archiveFormat = process.platform === 'win32' && !opts.baseUrl ? 'zip' : 'tar.gz';

  let commitMetaUrl;
  let archiveUrl;
  if (opts.baseUrl) {
    const cleanBase = opts.baseUrl.replace(/\/+$/, '');
    const parsedBase = new URL(cleanBase);
    if (!isAllowedUrl(parsedBase, true)) {
      return { status: 'error', error: `Disallowed baseUrl: ${opts.baseUrl}` };
    }
    commitMetaUrl = `${cleanBase}/commit.json`;
    archiveUrl = `${cleanBase}/archive.tar.gz`;
  } else {
    commitMetaUrl = `https://api.github.com/repos/${repo}/commits/${branch}`;
    archiveUrl =
      archiveFormat === 'zip'
        ? `https://github.com/${repo}/archive/refs/heads/${branch}.zip`
        : `https://github.com/${repo}/archive/refs/heads/${branch}.tar.gz`;
  }

  const sameSource =
    existingState && existingState.repo === repo && existingState.branch === branch;
  const ifNoneMatch = sameSource && existingState.etag ? existingState.etag : undefined;

  let metaRes;
  try {
    metaRes = await fetchBufferWithLimit(commitMetaUrl, {
      etag: ifNoneMatch,
      accept: 'application/vnd.github+json',
      timeoutMs,
      maxBytes: 1024 * 1024,
      allowLoopbackHttp,
    });
  } catch (err) {
    return recordError(err.message);
  }

  if (metaRes.status === 304) {
    const nextState = {
      ...(existingState || {}),
      mode: 'archive',
      repo,
      branch,
      lastCheckedAt: now,
      etag: metaRes.etag || existingState?.etag || null,
    };
    delete nextState.lastErrorAt;
    delete nextState.lastError;
    writeUpdateState(statePath, nextState);
    return { status: 'up-to-date', mode: 'archive', commitSha: existingState?.commitSha || null, state: nextState };
  }

  let remoteSha = null;
  try {
    const metaJson = JSON.parse(metaRes.body.toString('utf8'));
    remoteSha = typeof metaJson?.sha === 'string' ? metaJson.sha.trim() : null;
  } catch (err) {
    return recordError(`Invalid commit metadata JSON: ${err.message}`);
  }

  if (!remoteSha) {
    return recordError('Missing commit sha in upstream metadata');
  }

  if (sameSource && existingState.commitSha === remoteSha) {
    const nextState = {
      ...(existingState || {}),
      mode: 'archive',
      repo,
      branch,
      commitSha: remoteSha,
      etag: metaRes.etag || existingState?.etag || null,
      lastCheckedAt: now,
    };
    delete nextState.lastErrorAt;
    delete nextState.lastError;
    writeUpdateState(statePath, nextState);
    return { status: 'up-to-date', mode: 'archive', commitSha: remoteSha, state: nextState };
  }

  let archiveRes;
  try {
    archiveRes = await fetchBufferWithLimit(archiveUrl, {
      timeoutMs: Math.max(timeoutMs, 20000),
      maxBytes,
      allowLoopbackHttp,
    });
  } catch (err) {
    return recordError(`Failed downloading update archive: ${err.message}`);
  }

  const stageBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-update-'));
  try {
    const archivePath = path.join(stageBase, archiveFormat === 'zip' ? 'update.zip' : 'update.tar.gz');
    const extractDir = path.join(stageBase, 'extracted');
    fs.writeFileSync(archivePath, archiveRes.body);

    const stageRoot = extractArchiveToDir(archivePath, extractDir, archiveFormat);
    const verified = verifyExtractedTree(stageRoot, {
      minStrings,
      disableSyntaxCheck: Boolean(opts.disableSyntaxCheck),
    });
    if (!verified.ok) {
      return recordError(verified.error);
    }

    applyVerifiedTree(stageRoot, projectRoot);
    clearSyncedLocales(syncedDir);

    const nextState = {
      mode: 'archive',
      repo,
      branch,
      commitSha: remoteSha,
      version: verified.version,
      etag: metaRes.etag || null,
      lastCheckedAt: now,
      lastUpdatedAt: now,
    };
    writeUpdateState(statePath, nextState);

    return {
      status: 'updated',
      mode: 'archive',
      commitSha: remoteSha,
      version: verified.version,
      stringCount: verified.stringCount,
      patternCount: verified.patternCount,
      state: nextState,
    };
  } catch (err) {
    return recordError(`Failed applying update: ${err.message}`);
  } finally {
    try {
      fs.rmSync(stageBase, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * Convenience wrapper for background watcher startup/interval: never throws.
 * @param {Parameters<typeof checkSelfUpdate>[0]} [opts]
 */
export async function checkSelfUpdateIfDue(opts = {}) {
  try {
    return await checkSelfUpdate({ ...opts, force: false });
  } catch (err) {
    return { status: 'error', error: err.message };
  }
}
