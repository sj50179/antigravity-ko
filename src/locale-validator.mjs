/**
 * Count capturing groups in a regex pattern string (approximate, handles escaped parens & char classes).
 * @param {string} pattern
 * @returns {number}
 */
export function countCaptureGroups(pattern) {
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
 * Pure validation of parsed ko.json and patterns.json objects.
 * Reused by both build-time CLI checks and runtime dictionary auto-sync.
 *
 * @param {unknown} koData
 * @param {unknown} patternsData
 * @param {{ minStrings?: number }} [opts]
 * @returns {{ ok: boolean, errors: string[], warnings: string[], stringCount: number, patternCount: number, meta: Record<string, any> }}
 */
export function validateLocaleObjects(koData, patternsData, opts = {}) {
  const minStrings = opts.minStrings ?? 0;
  const errors = [];
  const warnings = [];

  if (
    !koData ||
    typeof koData !== 'object' ||
    Array.isArray(koData) ||
    !koData.strings ||
    typeof koData.strings !== 'object' ||
    Array.isArray(koData.strings)
  ) {
    errors.push('ko.json must contain a top-level "strings" object.');
    return { ok: false, errors, warnings, stringCount: 0, patternCount: 0, meta: {} };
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

  if (minStrings > 0 && stringCount < minStrings) {
    errors.push(`ko.json contains only ${stringCount} strings (minimum required: ${minStrings}).`);
  }

  const patternList = Array.isArray(patternsData) ? patternsData : patternsData?.patterns;
  if (!Array.isArray(patternList)) {
    errors.push('patterns.json must contain a "patterns" array.');
    return {
      ok: false,
      errors,
      warnings,
      stringCount,
      patternCount: 0,
      meta: koData._meta || {},
    };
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
        errors.push(
          `Pattern #${idx} references $${refNum} but only has ${groupCount} capture group(s).`,
        );
      }
    }

    if (item.example && !rx.test(item.example)) {
      errors.push(
        `Pattern #${idx} example "${item.example}" does not match pattern /${item.pattern}/${item.flags || ''}.`,
      );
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
