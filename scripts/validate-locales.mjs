#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getDefaultLocalesDir } from '../src/paths.mjs';

/**
 * Count capturing groups in a regex pattern string (approximate, handles escaped parens & char classes).
 * @param {string} pattern
 * @returns {number}
 */
function countCaptureGroups(pattern) {
  let count = 0;
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      continue;
    }
    if (ch === ']' && inClass) {
      inClass = false;
      continue;
    }
    if (!inClass && ch === '(' && pattern[i + 1] !== '?') {
      count++;
    }
  }
  return count;
}

/**
 * Validate locales/ko.json and locales/patterns.json.
 * @param {string} [localesDir]
 */
export function validateLocales(localesDir = getDefaultLocalesDir()) {
  const errors = [];
  const warnings = [];

  const koPath = path.join(localesDir, 'ko.json');
  const patternsPath = path.join(localesDir, 'patterns.json');

  if (!fs.existsSync(koPath)) {
    errors.push(`Missing file: ${koPath}`);
    return { ok: false, errors, warnings, stringCount: 0, patternCount: 0 };
  }
  if (!fs.existsSync(patternsPath)) {
    errors.push(`Missing file: ${patternsPath}`);
    return { ok: false, errors, warnings, stringCount: 0, patternCount: 0 };
  }

  let koData;
  try {
    koData = JSON.parse(fs.readFileSync(koPath, 'utf8'));
  } catch (err) {
    errors.push(`Invalid JSON in ko.json: ${err.message}`);
    return { ok: false, errors, warnings, stringCount: 0, patternCount: 0 };
  }

  if (!koData || typeof koData !== 'object' || !koData.strings || typeof koData.strings !== 'object') {
    errors.push('ko.json must contain a top-level "strings" object.');
    return { ok: false, errors, warnings, stringCount: 0, patternCount: 0 };
  }

  const seenTrimmed = new Map();
  let stringCount = 0;

  for (const [key, val] of Object.entries(koData.strings)) {
    stringCount++;
    if (typeof key !== 'string' || key.length === 0) {
      errors.push('Empty key found in ko.json strings.');
      continue;
    }
    if (typeof val !== 'string' || val.trim().length === 0) {
      errors.push(`Empty or non-string translation for key: ${JSON.stringify(key)}`);
      continue;
    }
    if (/<[a-z][\s\S]*>/i.test(val)) {
      errors.push(`Translation contains HTML-like tags for key ${JSON.stringify(key)}: ${val}`);
    }
    const trimmedKey = key.trim();
    if (trimmedKey !== key) {
      warnings.push(`Key has leading/trailing whitespace: ${JSON.stringify(key)}`);
    }
    if (seenTrimmed.has(trimmedKey)) {
      warnings.push(`Duplicate trimmed key: ${JSON.stringify(trimmedKey)}`);
    }
    seenTrimmed.set(trimmedKey, val);
  }

  let patternsData;
  try {
    patternsData = JSON.parse(fs.readFileSync(patternsPath, 'utf8'));
  } catch (err) {
    errors.push(`Invalid JSON in patterns.json: ${err.message}`);
    return { ok: false, errors, warnings, stringCount, patternCount: 0 };
  }

  const patternList = Array.isArray(patternsData) ? patternsData : patternsData?.patterns;
  if (!Array.isArray(patternList)) {
    errors.push('patterns.json must contain a "patterns" array.');
    return { ok: false, errors, warnings, stringCount, patternCount: 0 };
  }

  let patternCount = 0;
  for (let idx = 0; idx < patternList.length; idx++) {
    const item = patternList[idx];
    patternCount++;
    if (!item || typeof item.pattern !== 'string' || typeof item.replace !== 'string') {
      errors.push(`Pattern #${idx} must have string "pattern" and "replace" fields.`);
      continue;
    }
    if (item.replace.trim().length === 0) {
      errors.push(`Pattern #${idx} has empty "replace".`);
    }
    if (/<[a-z][\s\S]*>/i.test(item.replace)) {
      errors.push(`Pattern #${idx} contains HTML-like tags in "replace".`);
    }
    let rx;
    try {
      rx = new RegExp(item.pattern, item.flags || '');
    } catch (err) {
      errors.push(`Pattern #${idx} invalid RegExp (${item.pattern}): ${err.message}`);
      continue;
    }

    const groupCount = countCaptureGroups(item.pattern);
    const refs = [...item.replace.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    for (const refNum of refs) {
      if (refNum < 1 || refNum > groupCount) {
        errors.push(`Pattern #${idx} references $${refNum} but only has ${groupCount} capture group(s).`);
      }
    }

    if (item.example && !rx.test(item.example)) {
      errors.push(`Pattern #${idx} example "${item.example}" does not match pattern /${item.pattern}/${item.flags || ''}.`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stringCount,
    patternCount,
    meta: koData._meta || {},
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const res = validateLocales();
  console.log(`[agy-ko validate] strings=${res.stringCount}, patterns=${res.patternCount}, warnings=${res.warnings.length}, errors=${res.errors.length}`);
  for (const w of res.warnings) {
    console.warn(`  WARN: ${w}`);
  }
  for (const e of res.errors) {
    console.error(`  ERR : ${e}`);
  }
  if (!res.ok) {
    process.exit(1);
  }
}
