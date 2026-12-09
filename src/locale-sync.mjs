import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { validateLocaleObjects } from './locale-validator.mjs';
import {
  getDefaultLocalesDir,
  getLocaleSyncStatePath,
  getSyncedLocalesDir,
} from './paths.mjs';

export const DEFAULT_SYNC_REPO = 'sj50179/antigravity-ko';
export const DEFAULT_SYNC_BRANCH = 'main';
export const DEFAULT_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const ERROR_RETRY_INTERVAL_MS = 60 * 60 * 1000;
export const MAX_LOCALE_BYTES = 5 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 8000;

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9_./-]+$/;

/**
 * Check whether automatic dictionary synchronization is enabled.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function isAutoSyncEnabled(env = process.env) {
  const autoSync = String(env.AGY_KO_AUTO_SYNC ?? '').trim().toLowerCase();
  if (['0', 'false', 'off', 'no'].includes(autoSync)) {
    return false;
  }
  const offline = String(env.AGY_KO_OFFLINE ?? '').trim().toLowerCase();
  if (['1', 'true'].includes(offline)) {
    return false;
  }
  return true;
}

/**
 * Resolve sync interval in milliseconds (default 24h).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {number}
 */
export function getSyncIntervalMs(env = process.env) {
  const raw = env.AGY_KO_SYNC_INTERVAL_HOURS;
  if (raw !== undefined && String(raw).trim() !== '') {
    const hours = Number(raw);
    if (Number.isFinite(hours) && hours > 0) {
      return Math.max(60_000, Math.round(hours * 3_600_000));
    }
  }
  return DEFAULT_SYNC_INTERVAL_MS;
}

/**
 * Read sync-state.json if present and valid JSON.
 * @param {string} [statePath]
 * @returns {Record<string, any> | null}
 */
export function readSyncState(statePath = getLocaleSyncStatePath()) {
  if (!statePath || !fs.existsSync(statePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Remove cached ko.json and patterns.json from synced-locales directory.
 * @param {string} [syncedDir]
 */
export function clearSyncedLocales(syncedDir = getSyncedLocalesDir()) {
  for (const name of ['ko.json', 'patterns.json']) {
    const p = path.join(syncedDir, name);
    try {
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
      }
    } catch {
      // ignore
    }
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

function fetchTextWithLimit(
  urlStr,
  { etag, timeoutMs, maxBytes, allowLoopbackHttp, redirectsLeft = 3 },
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
      reject(new Error(`Disallowed protocol or host for locale sync: ${parsed.protocol}//${parsed.host}`));
      return;
    }

    const mod = parsed.protocol === 'https:' ? https : http;
    const headers = {
      'User-Agent': 'antigravity-ko-locale-sync',
      Accept: 'application/json',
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

    const req = mod.request(
      parsed,
      { method: 'GET', headers },
      (res) => {
        const status = res.statusCode || 0;

        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            done(reject, new Error('Too many redirects during locale sync'));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          fetchTextWithLimit(nextUrl, {
            etag,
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
            body: null,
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
          done(reject, new Error(`Locale payload exceeds limit (${contentLength} > ${maxBytes} bytes)`));
          return;
        }

        const chunks = [];
        let totalBytes = 0;

        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > maxBytes) {
            res.destroy();
            done(reject, new Error(`Locale payload exceeded ${maxBytes} byte limit`));
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          done(resolve, {
            status: 200,
            etag: res.headers.etag || null,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });

        res.on('error', (err) => {
          done(reject, err);
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timed out after ${timeoutMs}ms fetching ${parsed.pathname}`));
    });

    req.on('error', (err) => {
      done(reject, err);
    });

    req.end();
  });
}

function writeSyncState(statePath, state) {
  writeFileAtomic(statePath, JSON.stringify(state, null, 2) + '\n');
}

/**
 * Synchronize ONLY locales/ko.json and locales/patterns.json from GitHub,
 * validate integrity/schema/safety, and write atomically into synced-locales/.
 *
 * @param {{
 *   force?: boolean,
 *   syncedDir?: string,
 *   localesDir?: string,
 *   repo?: string,
 *   branch?: string,
 *   baseUrl?: string,
 *   intervalMs?: number,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   minStrings?: number,
 *   env?: NodeJS.ProcessEnv,
 *   now?: number,
 * }} [opts]
 */
export async function syncLocales(opts = {}) {
  const env = opts.env || process.env;
  const force = Boolean(opts.force);
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const syncedDir = opts.syncedDir || getSyncedLocalesDir();
  const localesDir = opts.localesDir || getDefaultLocalesDir();
  const statePath = path.join(syncedDir, 'sync-state.json');
  const intervalMs = opts.intervalMs ?? getSyncIntervalMs(env);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? MAX_LOCALE_BYTES;
  const minStrings = opts.minStrings ?? 100;

  if (!force && !isAutoSyncEnabled(env)) {
    return { status: 'disabled' };
  }

  const existingState = readSyncState(statePath);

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

  const repo = opts.repo ?? env.AGY_KO_REPO ?? DEFAULT_SYNC_REPO;
  const branch = opts.branch ?? env.AGY_KO_BRANCH ?? DEFAULT_SYNC_BRANCH;
  if (!REPO_RE.test(repo) || repo.includes('..')) {
    return { status: 'error', error: `Invalid repository format: ${repo}`, errors: [] };
  }
  if (!BRANCH_RE.test(branch) || branch.includes('..')) {
    return { status: 'error', error: `Invalid branch format: ${branch}`, errors: [] };
  }

  const allowLoopbackHttp = Boolean(opts.baseUrl);
  let koUrl;
  let patternsUrl;
  if (opts.baseUrl) {
    const cleanBase = opts.baseUrl.replace(/\/+$/, '');
    const parsedBase = new URL(cleanBase);
    if (!isAllowedUrl(parsedBase, true)) {
      return {
        status: 'error',
        error: `baseUrl must use https:// or loopback http:// (got ${opts.baseUrl})`,
        errors: [],
      };
    }
    koUrl = `${cleanBase}/ko.json`;
    patternsUrl = `${cleanBase}/patterns.json`;
  } else {
    koUrl = `https://raw.githubusercontent.com/${repo}/${branch}/locales/ko.json`;
    patternsUrl = `https://raw.githubusercontent.com/${repo}/${branch}/locales/patterns.json`;
  }

  const syncedKoPath = path.join(syncedDir, 'ko.json');
  const syncedPatternsPath = path.join(syncedDir, 'patterns.json');
  const sameSource =
    existingState && existingState.repo === repo && existingState.branch === branch;

  const koIfNoneMatch =
    sameSource && existingState.koEtag && fs.existsSync(syncedKoPath)
      ? existingState.koEtag
      : undefined;
  const patternsIfNoneMatch =
    sameSource && existingState.patternsEtag && fs.existsSync(syncedPatternsPath)
      ? existingState.patternsEtag
      : undefined;

  const recordError = (errorMsg, validationErrors = []) => {
    const nextState = {
      ...(existingState || {}),
      repo,
      branch,
      lastErrorAt: now,
      lastError: errorMsg,
    };
    try {
      writeSyncState(statePath, nextState);
    } catch {
      // ignore state write errors
    }
    return {
      status: 'error',
      error: errorMsg,
      errors: validationErrors,
      state: nextState,
    };
  };

  let koRes;
  let patternsRes;
  try {
    [koRes, patternsRes] = await Promise.all([
      fetchTextWithLimit(koUrl, {
        etag: koIfNoneMatch,
        timeoutMs,
        maxBytes,
        allowLoopbackHttp,
      }),
      fetchTextWithLimit(patternsUrl, {
        etag: patternsIfNoneMatch,
        timeoutMs,
        maxBytes,
        allowLoopbackHttp,
      }),
    ]);
  } catch (err) {
    return recordError(err.message);
  }

  if (koRes.status === 304 && patternsRes.status === 304) {
    const nextState = {
      ...(existingState || {}),
      repo,
      branch,
      lastCheckedAt: now,
      koEtag: koRes.etag || existingState?.koEtag || null,
      patternsEtag: patternsRes.etag || existingState?.patternsEtag || null,
    };
    delete nextState.lastErrorAt;
    delete nextState.lastError;
    writeSyncState(statePath, nextState);
    return { status: 'up-to-date', state: nextState };
  }

  let koData;
  let patternsData;
  try {
    if (koRes.status === 200) {
      koData = JSON.parse(koRes.body);
    } else {
      const existingKoPath = fs.existsSync(syncedKoPath)
        ? syncedKoPath
        : path.join(localesDir, 'ko.json');
      koData = JSON.parse(fs.readFileSync(existingKoPath, 'utf8'));
    }

    if (patternsRes.status === 200) {
      patternsData = JSON.parse(patternsRes.body);
    } else {
      const existingPatternsPath = fs.existsSync(syncedPatternsPath)
        ? syncedPatternsPath
        : path.join(localesDir, 'patterns.json');
      patternsData = JSON.parse(fs.readFileSync(existingPatternsPath, 'utf8'));
    }
  } catch (err) {
    return recordError(`Invalid JSON in synced locale: ${err.message}`);
  }

  const validation = validateLocaleObjects(koData, patternsData, { minStrings });
  if (!validation.ok) {
    return recordError(
      `Locale validation failed (${validation.errors[0] || 'invalid schema'})`,
      validation.errors,
    );
  }

  try {
    if (koRes.status === 200) {
      writeFileAtomic(syncedKoPath, koRes.body);
    }
    if (patternsRes.status === 200) {
      writeFileAtomic(syncedPatternsPath, patternsRes.body);
    }
  } catch (err) {
    return recordError(`Failed writing synced locales: ${err.message}`);
  }

  const nextState = {
    repo,
    branch,
    lastCheckedAt: now,
    lastUpdatedAt: now,
    koEtag: koRes.etag ?? existingState?.koEtag ?? null,
    patternsEtag: patternsRes.etag ?? existingState?.patternsEtag ?? null,
    stringCount: validation.stringCount,
    patternCount: validation.patternCount,
  };
  writeSyncState(statePath, nextState);

  return {
    status: 'updated',
    stringCount: validation.stringCount,
    patternCount: validation.patternCount,
    state: nextState,
  };
}

/**
 * Convenience wrapper for background bridge startup/interval: never throws.
 * @param {Parameters<typeof syncLocales>[0]} [opts]
 */
export async function syncLocalesIfDue(opts = {}) {
  try {
    return await syncLocales({ ...opts, force: false });
  } catch (err) {
    return { status: 'error', error: err.message, errors: [] };
  }
}
