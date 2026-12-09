import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  extractUiStringsFromJs,
  extractZipEntryFromBuffer,
  isLikelyUiString,
  readJsStringLiteral,
  runExtract,
} from '../scripts/extract-strings.mjs';

function buildSyntheticZipEntry(name, contentBuf) {
  const nameBuf = Buffer.from(name, 'utf8');
  const compressed = zlib.deflateRawSync(contentBuf);
  const hdr = Buffer.alloc(30 + nameBuf.length);
  hdr.writeUInt32LE(0x04034b50, 0);
  hdr.writeUInt16LE(20, 4);
  hdr.writeUInt16LE(0, 6);
  hdr.writeUInt16LE(8, 8); // deflate
  hdr.writeUInt32LE(compressed.length, 18);
  hdr.writeUInt32LE(contentBuf.length, 22);
  hdr.writeUInt16LE(nameBuf.length, 26);
  hdr.writeUInt16LE(0, 28);
  nameBuf.copy(hdr, 30);
  return Buffer.concat([hdr, compressed]);
}

test('readJsStringLiteral handles escaped quotes and unicode escapes', () => {
  const src = `"Hello \\"World\\" \\u0026 Friends"`;
  const parsed = readJsStringLiteral(src, 0);
  assert.equal(parsed.value, 'Hello "World" & Friends');
  assert.equal(parsed.endIdx, src.length - 1);
});

test('isLikelyUiString filters CSS classes, URLs, and code identifiers', () => {
  assert.equal(isLikelyUiString('New Conversation'), true);
  assert.equal(isLikelyUiString('Search conversations...'), true);
  assert.equal(isLikelyUiString('flex items-center gap-2 px-3'), false);
  assert.equal(isLikelyUiString('https://example.com/api'), false);
  assert.equal(isLikelyUiString('snake_case_identifier'), false);
  assert.equal(isLikelyUiString('SCREAMING_CONSTANT'), false);
});

test('extractZipEntryFromBuffer and runExtract parse embedded main.js and compute coverage', () => {
  const fakeJs = `
    const x = React.createElement("button", {
      title: "Check for Updates",
      "aria-label": "Close Panel",
      className: "flex items-center px-2"
    }, "New Conversation");
    const y = React.createElement("input", {
      placeholder: "Brand New Search Box"
    });
    const z = React.createElement("span", null, "Settings");
  `;
  const entryBuf = buildSyntheticZipEntry('main.js', Buffer.from(fakeJs, 'utf8'));
  const noisePrefix = Buffer.from('FAKE_GO_BINARY_HEADER_DATA_BEFORE_ZIP');
  const noiseSuffix = Buffer.from('TRAILING_BINARY_BYTES');
  const fakeBinary = Buffer.concat([noisePrefix, entryBuf, noiseSuffix]);

  const extractedBuf = extractZipEntryFromBuffer(fakeBinary, 'main.js');
  assert.ok(extractedBuf);
  assert.equal(extractedBuf.toString('utf8'), fakeJs);

  const ui = extractUiStringsFromJs(fakeJs);
  assert.deepEqual(ui.all, [
    'Brand New Search Box',
    'Check for Updates',
    'Close Panel',
    'New Conversation',
    'Settings',
  ]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-extract-test-'));
  try {
    const binPath = path.join(tmpDir, 'language_server');
    const outPath = path.join(tmpDir, 'missing.json');
    fs.writeFileSync(binPath, fakeBinary);

    const res = runExtract({ binaryPath: binPath, outPath });
    assert.equal(res.totalCandidates, 5);
    assert.equal(res.translatedCount, 4);
    assert.equal(res.missingCount, 1);

    const missingJson = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    assert.deepEqual(Object.keys(missingJson.strings), ['Brand New Search Box']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extractUiStringsFromJs captures getters, arrow callbacks, and switch/case return strings', () => {
  const js = `
    const reg = [
      ["keepComputerAwake", { get label(){return"Prevent sleep"}, get description(){return"Prevent the computer from sleeping while the app is running."} }],
      ["verboseSteps", { resolveOptionToString: f => f ? "Verbose" : "Default" }],
    ];
    function policyDesc(a) {
      switch(a) {
        case "turbo": return "Run all commands without restrictions.";
        default: return "Ask before sensitive operations.";
      }
    }
  `;
  const ui = extractUiStringsFromJs(js);
  assert.ok(ui.byCategory.getter.includes('Prevent sleep'));
  assert.ok(ui.byCategory.getter.includes('Prevent the computer from sleeping while the app is running.'));
  assert.ok(ui.byCategory.callback.includes('Verbose'));
  assert.ok(ui.byCategory.returnVal.includes('Run all commands without restrictions.'));
  assert.ok(ui.byCategory.returnVal.includes('Ask before sensitive operations.'));
});
