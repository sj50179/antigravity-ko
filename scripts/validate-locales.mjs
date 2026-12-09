#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateLocaleObjects } from '../src/locale-validator.mjs';
import { getDefaultLocalesDir } from '../src/paths.mjs';

/**
 * Validate locales/ko.json and locales/patterns.json.
 * @param {string} [localesDir]
 */
export function validateLocales(localesDir = getDefaultLocalesDir()) {
  const koPath = path.join(localesDir, 'ko.json');
  const patternsPath = path.join(localesDir, 'patterns.json');

  if (!fs.existsSync(koPath)) {
    return {
      ok: false,
      errors: [`Missing file: ${koPath}`],
      warnings: [],
      stringCount: 0,
      patternCount: 0,
    };
  }
  if (!fs.existsSync(patternsPath)) {
    return {
      ok: false,
      errors: [`Missing file: ${patternsPath}`],
      warnings: [],
      stringCount: 0,
      patternCount: 0,
    };
  }

  let koData;
  try {
    koData = JSON.parse(fs.readFileSync(koPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid JSON in ko.json: ${err.message}`],
      warnings: [],
      stringCount: 0,
      patternCount: 0,
    };
  }

  let patternsData;
  try {
    patternsData = JSON.parse(fs.readFileSync(patternsPath, 'utf8'));
  } catch (err) {
    const partial = validateLocaleObjects(koData, []);
    return {
      ok: false,
      errors: [`Invalid JSON in patterns.json: ${err.message}`],
      warnings: partial.warnings,
      stringCount: partial.stringCount,
      patternCount: 0,
    };
  }

  return validateLocaleObjects(koData, patternsData);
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
