import fs from 'node:fs';
import path from 'node:path';
import {
  PROJECT_ROOT,
  getCustomLocalePath,
  getDefaultLocalesDir,
} from './paths.mjs';

/**
 * Load ko.json, patterns.json, and optional ~/.agy-ko/custom.json overrides.
 * @param {{ localesDir?: string, customPath?: string }} [opts]
 */
export function loadLocaleBundle(opts = {}) {
  const localesDir = opts.localesDir || getDefaultLocalesDir();
  const customPath = opts.customPath || getCustomLocalePath();

  const koPath = path.join(localesDir, 'ko.json');
  const patternsPath = path.join(localesDir, 'patterns.json');
  const pkgPath = path.join(PROJECT_ROOT, 'package.json');

  const koData = fs.existsSync(koPath)
    ? JSON.parse(fs.readFileSync(koPath, 'utf8'))
    : { strings: {}, _meta: {} };

  const patternsData = fs.existsSync(patternsPath)
    ? JSON.parse(fs.readFileSync(patternsPath, 'utf8'))
    : { patterns: [] };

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
 * @param {{ localesDir?: string, customPath?: string, collectMissing?: boolean }} [opts]
 * @returns {{ source: string, stats: { version: string, stringCount: number, patternCount: number, customStringCount: number } }}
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
      stringCount: bundle.stringCount,
      patternCount: bundle.patternCount,
      customStringCount: bundle.customStringCount,
    },
  };
}
