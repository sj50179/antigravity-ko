import fs from 'node:fs';
import path from 'node:path';
import {
  PROJECT_ROOT,
  getCustomLocalePath,
  getDefaultLocalesDir,
  getSyncedLocalesDir,
} from './paths.mjs';

function readPreferredJson(bundledPath, syncedPath, fallback, isValid) {
  if (syncedPath && fs.existsSync(syncedPath)) {
    try {
      const bundledExists = fs.existsSync(bundledPath);
      const useSynced =
        !bundledExists || fs.statSync(syncedPath).mtimeMs > fs.statSync(bundledPath).mtimeMs;
      if (useSynced) {
        const parsed = JSON.parse(fs.readFileSync(syncedPath, 'utf8'));
        if (isValid(parsed)) {
          return { data: parsed, fromSynced: true };
        }
      }
    } catch {
      // Fall back to bundled locale if synced file is unreadable or malformed.
    }
  }

  if (bundledPath && fs.existsSync(bundledPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(bundledPath, 'utf8'));
      if (isValid(parsed)) {
        return { data: parsed, fromSynced: false };
      }
    } catch {
      // ignore malformed bundled fallback
    }
  }

  return { data: fallback, fromSynced: false };
}

/**
 * Load ko.json, patterns.json, and optional ~/.agy-ko/custom.json overrides.
 * Prefers newer validated synced-locales/ over bundled locales/, while always
 * applying custom.json overrides last.
 *
 * @param {{ localesDir?: string, syncedLocalesDir?: string | null, customPath?: string }} [opts]
 */
export function loadLocaleBundle(opts = {}) {
  const localesDir = opts.localesDir || getDefaultLocalesDir();
  const syncedDir =
    opts.syncedLocalesDir !== undefined
      ? opts.syncedLocalesDir
      : opts.localesDir
        ? null
        : getSyncedLocalesDir();
  const customPath = opts.customPath || getCustomLocalePath();

  const koBundledPath = path.join(localesDir, 'ko.json');
  const koSyncedPath = syncedDir ? path.join(syncedDir, 'ko.json') : null;
  const patternsBundledPath = path.join(localesDir, 'patterns.json');
  const patternsSyncedPath = syncedDir ? path.join(syncedDir, 'patterns.json') : null;
  const pkgPath = path.join(PROJECT_ROOT, 'package.json');

  const koRes = readPreferredJson(
    koBundledPath,
    koSyncedPath,
    { strings: {}, _meta: {} },
    (d) => Boolean(d && typeof d === 'object' && !Array.isArray(d) && d.strings && typeof d.strings === 'object' && !Array.isArray(d.strings)),
  );

  const patternsRes = readPreferredJson(
    patternsBundledPath,
    patternsSyncedPath,
    { patterns: [] },
    (d) => Boolean(Array.isArray(d) || (d && typeof d === 'object' && Array.isArray(d.patterns))),
  );

  const koData = koRes.data;
  const patternsData = patternsRes.data;

  const mergedStrings = { ...(koData.strings || {}) };
  let mergedPatterns = Array.isArray(patternsData)
    ? [...patternsData]
    : [...(patternsData.patterns || [])];

  let customStringCount = 0;
  if (customPath && fs.existsSync(customPath)) {
    try {
      const custom = JSON.parse(fs.readFileSync(customPath, 'utf8'));
      const customStrings = custom?.strings && typeof custom.strings === 'object' ? custom.strings : custom;
      if (customStrings && typeof customStrings === 'object' && !Array.isArray(customStrings)) {
        for (const [k, v] of Object.entries(customStrings)) {
          if (k === '_meta' || k === 'patterns') continue;
          if (typeof v === 'string' && v.trim()) {
            mergedStrings[k] = v;
            customStringCount++;
          }
        }
      }
      if (Array.isArray(custom?.patterns)) {
        mergedPatterns = [...custom.patterns, ...mergedPatterns];
      }
    } catch {
      // Ignore malformed custom.json without breaking the main patch.
    }
  }

  let version = '0.1.0';
  if (fs.existsSync(pkgPath)) {
    try {
      version = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || version;
    } catch {
      // ignore
    }
  }

  return {
    version,
    source: koRes.fromSynced || patternsRes.fromSynced ? 'synced' : 'bundled',
    meta: koData._meta || {},
    strings: mergedStrings,
    patterns: mergedPatterns,
    stringCount: Object.keys(mergedStrings).length,
    patternCount: mergedPatterns.length,
    customStringCount,
  };
}

/**
 * Build the self-contained browser JS script for CDP Runtime.evaluate and
 * Page.addScriptToEvaluateOnNewDocument.
 * @param {{ localesDir?: string, syncedLocalesDir?: string | null, customPath?: string, collectMissing?: boolean }} [opts]
 * @returns {{ source: string, stats: { version: string, source: string, stringCount: number, patternCount: number, customStringCount: number } }}
 */
export function buildInjectionScript(opts = {}) {
  const bundle = loadLocaleBundle(opts);
  const rendererPath = path.join(PROJECT_ROOT, 'src', 'renderer-i18n.js');
  const rendererSource = fs.readFileSync(rendererPath, 'utf8');

  const config = {
    version: bundle.version,
    enabled: true,
    collectMissing: Boolean(opts.collectMissing),
    strings: bundle.strings,
    patterns: bundle.patterns,
  };

  const source = `(() => {\nconst __AGY_KO_CONFIG__ = ${JSON.stringify(config)};\n${rendererSource}\n})();`;
  return {
    source,
    stats: {
      version: bundle.version,
      source: bundle.source,
      stringCount: bundle.stringCount,
      patternCount: bundle.patternCount,
      customStringCount: bundle.customStringCount,
    },
  };
}
