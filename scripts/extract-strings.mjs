#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import {
  detectAntigravityVersion,
  detectLanguageServerBinary,
  getDefaultLocalesDir,
} from '../src/paths.mjs';

const ZIP_LOCAL_HEADER_SIG = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

const UI_PROP_NAMES = [
  'placeholder',
  'title',
  'aria-label',
  'label',
  'description',
  'tooltip',
  'heading',
  'subtitle',
  'subTitle',
  'sectionTitle',
  'emptyMessage',
  'emptyTitle',
  'emptyDescription',
  'confirmLabel',
  'cancelLabel',
  'confirmText',
  'cancelText',
  'buttonText',
  'buttonLabel',
  'tagTitle',
  'tagDescription',
  'shortDescription',
  'longDescription',
  'displayName',
  'sidebarLabel',
  'accessibilityLabel',
  'hint',
  'caption',
  'helperText',
];

/**
 * Scan a JS string literal starting at `quoteIdx` (the opening `"` or `'`).
 * Properly handles escape sequences (`\"`, `\\`, `\n`, `\uXXXX`, etc.).
 * @param {string} src
 * @param {number} quoteIdx
 * @returns {{ value: string, endIdx: number } | null}
 */
export function readJsStringLiteral(src, quoteIdx) {
  const quote = src[quoteIdx];
  if (quote !== '"' && quote !== "'") return null;

  let out = '';
  let i = quoteIdx + 1;
  const len = src.length;

  while (i < len) {
    const ch = src[i];
    if (ch === quote) {
      return { value: out, endIdx: i };
    }
    if (ch === '\n' || ch === '\r') {
      return null;
    }
    if (ch === '\\') {
      i++;
      if (i >= len) return null;
      const esc = src[i];
      switch (esc) {
        case 'n':
          out += '\n';
          break;
        case 'r':
          out += '\r';
          break;
        case 't':
          out += '\t';
          break;
        case '\\':
        case '"':
        case "'":
        case '/':
          out += esc;
          break;
        case 'x': {
          const hex = src.slice(i + 1, i + 3);
          if (/^[0-9a-fA-F]{2}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 2;
          } else {
            out += esc;
          }
          break;
        }
        case 'u': {
          if (src[i + 1] === '{') {
            const close = src.indexOf('}', i + 2);
            if (close !== -1) {
              const hex = src.slice(i + 2, close);
              if (/^[0-9a-fA-F]+$/.test(hex)) {
                out += String.fromCodePoint(parseInt(hex, 16));
                i = close;
                break;
              }
            }
          }
          const hex = src.slice(i + 1, i + 5);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
          } else {
            out += esc;
          }
          break;
        }
        default:
          out += esc;
          break;
      }
    } else {
      out += ch;
    }
    i++;
  }
  return null;
}

/**
 * Determine whether a candidate string looks like human-facing English UI copy.
 * Filters out CSS classes, SVG path data, URLs, file paths, code identifiers, etc.
 * @param {string} str
 * @returns {boolean}
 */
export function isLikelyUiString(str) {
  if (!str) return false;
  const trimmed = str.trim();
  if (trimmed.length < 2 || trimmed.length > 350) return false;
  if (/[\n\r\t]/.test(trimmed)) return false;
  if (!/[A-Za-z]{2,}/.test(trimmed)) return false;

  // Reject URLs, schemes, paths, CSS selectors/values, SVG paths
  if (
    /^(https?:\/\/|wss?:\/\/|mailto:|data:|blob:|file:\/\/|agy-|chrome-|devtools:|plugin:)/i.test(trimmed) ||
    /^[./~@#$_]/.test(trimmed) ||
    /^M\d+[\s,.\dLlHhVvCcSsQqTtAaZz-]+$/.test(trimmed) ||
    /^(rgb|rgba|hsl|hsla|var|calc|clamp|minmax|cubic-bezier|linear-gradient|radial-gradient)\(/i.test(trimmed)
  ) {
    return false;
  }

  // Reject single lowercase/kebab/snake/UPPER_SNAKE identifiers (unless capitalized word >= 2 chars)
  if (
    /^[a-z0-9_.:/-]+$/.test(trimmed) ||
    /^[A-Z0-9_]+$/.test(trimmed) ||
    /^[a-z]+([A-Z][a-z0-9]+)+$/.test(trimmed) // camelCase identifier
  ) {
    return false;
  }

  // Reject CSS tailwind-like multi-class strings (all lowercase tokens with at least one - / : class)
  const words = trimmed.split(/\s+/);
  if (
    words.length >= 2 &&
    words.every((w) => /^[a-z0-9_.:[\]()!/%-]+$/.test(w)) &&
    words.some((w) => w.includes('-') || w.includes(':'))
  ) {
    return false;
  }

  // Reject obvious JS/code fragments or MIME types
  if (
    /^(application|text|image|audio|video|font|multipart)\/[a-z0-9.+-]+$/i.test(trimmed) ||
    /[{};`]/.test(trimmed) ||
    trimmed.includes('=>') ||
    trimmed.includes('function(') ||
    trimmed.includes('return ')
  ) {
    return false;
  }

  return true;
}

/**
 * Extract ZIP entry bytes by entry name from a Buffer containing embedded ZIP entries
 * (such as the Go embed zip inside Antigravity's language_server binary).
 * @param {Buffer} buf
 * @param {string} targetEntryName
 * @returns {Buffer | null}
 */
export function extractZipEntryFromBuffer(buf, targetEntryName) {
  let pos = 0;
  while (pos < buf.length) {
    const idx = buf.indexOf(ZIP_LOCAL_HEADER_SIG, pos);
    if (idx === -1 || idx + 30 > buf.length) break;
    pos = idx + 4;

    const flags = buf.readUInt16LE(idx + 6);
    const compMethod = buf.readUInt16LE(idx + 8);
    const compSize = buf.readUInt32LE(idx + 18);
    const uncompSize = buf.readUInt32LE(idx + 22);
    const nameLen = buf.readUInt16LE(idx + 26);
    const extraLen = buf.readUInt16LE(idx + 28);

    if (nameLen === 0 || nameLen > 512 || (compMethod !== 0 && compMethod !== 8)) {
      continue;
    }

    const nameStart = idx + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart > buf.length) continue;

    const entryName = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    if (entryName !== targetEntryName) continue;

    // Handle standard size header or data-descriptor (flags & 0x08) fallback
    if (compSize > 0 && dataStart + compSize <= buf.length) {
      const payload = buf.subarray(dataStart, dataStart + compSize);
      if (compMethod === 0) return Buffer.from(payload);
      try {
        return zlib.inflateRawSync(payload);
      } catch {
        continue;
      }
    } else if ((flags & 0x08) !== 0 && compMethod === 8) {
      try {
        return zlib.inflateRawSync(buf.subarray(dataStart, Math.min(buf.length, dataStart + Math.max(uncompSize, 32 * 1024 * 1024))));
      } catch {
        continue;
      }
    }
  }
  return null;
}

function collectQuotedStringsFromSlice(slice, targetSet) {
  let i = 0;
  while (i < slice.length) {
    const ch = slice[i];
    if (ch === '"' || ch === "'") {
      const parsed = readJsStringLiteral(slice, i);
      if (parsed) {
        if (isLikelyUiString(parsed.value)) {
          targetSet.add(parsed.value.trim());
        }
        i = parsed.endIdx + 1;
        continue;
      }
    }
    i++;
  }
}

/**
 * Extract UI string candidates from a bundled React/JS source string.
 * @param {string} jsSource
 * @returns {{ all: string[], byCategory: Record<string, string[]> }}
 */
export function extractUiStringsFromJs(jsSource) {
  const byCategory = {
    prop: new Set(),
    createElement: new Set(),
    getter: new Set(),
    callback: new Set(),
    returnVal: new Set(),
  };

  // 1. Extract UI prop strings: propName:"..." or "aria-label":"..."
  const propAlternation = UI_PROP_NAMES.map((p) => (p.includes('-') ? `"${p}"` : p)).join('|');
  const propRx = new RegExp(`(?:^|[,{\\s])(?:${propAlternation})\\s*:\\s*(?=["'])`, 'g');

  let match;
  while ((match = propRx.exec(jsSource)) !== null) {
    const quoteIdx = match.index + match[0].length;
    const parsed = readJsStringLiteral(jsSource, quoteIdx);
    if (parsed && isLikelyUiString(parsed.value)) {
      byCategory.prop.add(parsed.value.trim());
    }
  }

  // 2. Extract string arguments passed to createElement(type, props, ...children)
  const ceRx = /createElement\(/g;
  while ((match = ceRx.exec(jsSource)) !== null) {
    let i = match.index + match[0].length;
    let depth = 1;
    let argIndex = 0;
    const limit = Math.min(jsSource.length, i + 1200);

    while (i < limit && depth > 0) {
      const ch = jsSource[i];
      if (ch === '"' || ch === "'") {
        const parsed = readJsStringLiteral(jsSource, i);
        if (!parsed) break;
        if (depth === 1 && argIndex >= 2 && isLikelyUiString(parsed.value)) {
          byCategory.createElement.add(parsed.value.trim());
        }
        i = parsed.endIdx + 1;
        continue;
      }
      if (ch === '`') {
        i++;
        while (i < limit) {
          if (jsSource[i] === '\\') {
            i += 2;
            continue;
          }
          if (jsSource[i] === '`') break;
          i++;
        }
      } else if (ch === '(' || ch === '{' || ch === '[') {
        depth++;
      } else if (ch === ')' || ch === '}' || ch === ']') {
        depth--;
      } else if (ch === ',' && depth === 1) {
        argIndex++;
      }
      i++;
    }
  }

  // 3. Extract UI getters: get label(){return"..."}, get description(){...}
  const getterRx = /get\s+(?:label|title|description|tooltip|subtitle|accessibilityLabel|displayName|shortDisplayName|shortDescription|longDescription|message|historicalTooltip|sidebarLabel|section|heading|placeholder)\s*\(\)\s*\{([^}]{1,600})\}/g;
  while ((match = getterRx.exec(jsSource)) !== null) {
    collectQuotedStringsFromSlice(match[1], byCategory.getter);
  }

  // 4. Extract arrow callbacks on UI props (resolveOptionToString, label:()=>, etc.)
  const callbackRx = /(?:resolveOptionToString|resolveOptionToDescription|label|title|description|subtitle|tooltip|tagTitle|tagDescription)\s*:\s*(?:[a-zA-Z0-9_$,\s()]+=>)\s*(?:\{[^}]{1,900}\}|[^,}\]]{1,350})/g;
  while ((match = callbackRx.exec(jsSource)) !== null) {
    collectQuotedStringsFromSlice(match[0], byCategory.callback);
  }

  // 5. Extract helper function & switch/case return string literals
  const returnRx = /(?:function\s+[a-zA-Z0-9_$]+\([^)]*\)\s*\{return|case\s+[^:]{1,60}:\s*return|default\s*:\s*return)\s*(?=["'])/g;
  while ((match = returnRx.exec(jsSource)) !== null) {
    const quoteIdx = match.index + match[0].length;
    const parsed = readJsStringLiteral(jsSource, quoteIdx);
    if (parsed && isLikelyUiString(parsed.value)) {
      byCategory.returnVal.add(parsed.value.trim());
    }
  }

  const allSet = new Set([
    ...byCategory.prop,
    ...byCategory.createElement,
    ...byCategory.getter,
    ...byCategory.callback,
    ...byCategory.returnVal,
  ]);
  return {
    all: [...allSet].sort((a, b) => a.localeCompare(b)),
    byCategory: {
      prop: [...byCategory.prop].sort((a, b) => a.localeCompare(b)),
      createElement: [...byCategory.createElement].sort((a, b) => a.localeCompare(b)),
      getter: [...byCategory.getter].sort((a, b) => a.localeCompare(b)),
      callback: [...byCategory.callback].sort((a, b) => a.localeCompare(b)),
      returnVal: [...byCategory.returnVal].sort((a, b) => a.localeCompare(b)),
    },
  };
}

/**
 * Load existing locale dictionary & compiled pattern regexes for coverage comparison.
 * @param {string} [localesDir]
 * @returns {{ exactMap: Map<string, string>, patterns: RegExp[], koMeta: Record<string, any> }}
 */
export function loadLocaleMatchers(localesDir = getDefaultLocalesDir()) {
  const koPath = path.join(localesDir, 'ko.json');
  const patternsPath = path.join(localesDir, 'patterns.json');

  const exactMap = new Map();
  let koMeta = {};
  if (fs.existsSync(koPath)) {
    const data = JSON.parse(fs.readFileSync(koPath, 'utf8'));
    koMeta = data._meta || {};
    for (const [k, v] of Object.entries(data.strings || {})) {
      if (typeof v === 'string' && v.trim()) {
        exactMap.set(k, v);
      }
    }
  }

  const patterns = [];
  if (fs.existsSync(patternsPath)) {
    const pdata = JSON.parse(fs.readFileSync(patternsPath, 'utf8'));
    const list = Array.isArray(pdata) ? pdata : pdata.patterns || [];
    for (const item of list) {
      if (item?.pattern) {
        patterns.push(new RegExp(item.pattern, item.flags || ''));
      }
    }
  }

  return { exactMap, patterns, koMeta };
}

/**
 * Run extraction pipeline and compute missing translations.
 */
export function runExtract({
  binaryPath = detectLanguageServerBinary(),
  localesDir = getDefaultLocalesDir(),
  outPath = path.join(localesDir, 'missing.json'),
  dumpAllPath = null,
} = {}) {
  if (!binaryPath || !fs.existsSync(binaryPath)) {
    throw new Error(
      `Antigravity language_server binary not found${binaryPath ? ` at ${binaryPath}` : ''}. Pass --binary <path>.`,
    );
  }

  const binaryBuf = fs.readFileSync(binaryPath);
  const mainJsBuf = extractZipEntryFromBuffer(binaryBuf, 'main.js');
  if (!mainJsBuf) {
    throw new Error(`Could not locate embedded main.js ZIP entry in ${binaryPath}`);
  }

  const mainJs = mainJsBuf.toString('utf8');
  const extracted = extractUiStringsFromJs(mainJs);
  const appVersion = detectAntigravityVersion();
  const { exactMap, patterns } = loadLocaleMatchers(localesDir);

  if (dumpAllPath) {
    const dumpPayload = {
      _meta: {
        appVersion: appVersion || 'unknown',
        binaryPath,
        totalCandidates: extracted.all.length,
        extractedAt: new Date().toISOString(),
      },
      prop: extracted.byCategory.prop,
      createElement: extracted.byCategory.createElement,
      all: extracted.all,
    };
    fs.mkdirSync(path.dirname(path.resolve(dumpAllPath)), { recursive: true });
    fs.writeFileSync(dumpAllPath, JSON.stringify(dumpPayload, null, 2) + '\n', 'utf8');
  }

  const missing = {};
  let translatedCount = 0;

  for (const str of extracted.all) {
    if (exactMap.has(str) || patterns.some((rx) => rx.test(str))) {
      translatedCount++;
    } else {
      missing[str] = '';
    }
  }

  const coveragePct =
    extracted.all.length > 0
      ? Number(((translatedCount / extracted.all.length) * 100).toFixed(1))
      : 100;

  if (outPath) {
    const missingPayload = {
      _meta: {
        appVersion: appVersion || 'unknown',
        totalCandidates: extracted.all.length,
        translatedCount,
        missingCount: Object.keys(missing).length,
        coveragePct,
        generatedAt: new Date().toISOString(),
      },
      strings: missing,
    };
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(missingPayload, null, 2) + '\n', 'utf8');
  }

  return {
    appVersion: appVersion || 'unknown',
    binaryPath,
    mainJsBytes: mainJsBuf.length,
    totalCandidates: extracted.all.length,
    translatedCount,
    missingCount: Object.keys(missing).length,
    coveragePct,
    outPath,
    dumpAllPath,
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--binary' && argv[i + 1]) {
      opts.binaryPath = path.resolve(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outPath = path.resolve(argv[++i]);
    } else if (arg === '--dump-all' && argv[i + 1]) {
      opts.dumpAllPath = path.resolve(argv[++i]);
    } else if (arg === '--locales' && argv[i + 1]) {
      opts.localesDir = path.resolve(argv[++i]);
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--quiet') {
      opts.quiet = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    }
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`Usage: node scripts/extract-strings.mjs [options]

Options:
  --binary <path>     Path to Antigravity language_server binary
  --out <path>        Output path for missing strings JSON (default: locales/missing.json)
  --dump-all <path>   Write all extracted UI candidate strings to JSON
  --locales <dir>     Locales directory (default: ./locales)
  --json              Print machine-readable JSON summary
  --quiet             Suppress stdout summary
`);
    process.exit(0);
  }

  const res = runExtract(opts);
  if (!opts.quiet) {
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`[agy-ko extract] Antigravity v${res.appVersion}`);
      console.log(`  Binary       : ${res.binaryPath}`);
      console.log(`  main.js size : ${(res.mainJsBytes / (1024 * 1024)).toFixed(2)} MB`);
      console.log(`  Candidates   : ${res.totalCandidates}`);
      console.log(`  Covered      : ${res.translatedCount} (${res.coveragePct}%)`);
      console.log(`  Untranslated : ${res.missingCount} -> ${res.outPath}`);
      if (res.dumpAllPath) {
        console.log(`  Full dump    : ${res.dumpAllPath}`);
      }
    }
  }
}
