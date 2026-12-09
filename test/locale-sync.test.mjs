import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadLocaleBundle } from '../src/injector.mjs';
import { syncLocales } from '../src/locale-sync.mjs';

function makeValidKoJson(count = 120, extra = {}) {
  const strings = {};
  for (let i = 0; i < count; i++) {
    strings[`Sample Key ${i}`] = `샘플 키 ${i}`;
  }
  Object.assign(strings, extra);
  return JSON.stringify({ _meta: { schemaVersion: 1 }, strings });
}

function makeValidPatternsJson(extra = []) {
  return JSON.stringify({
    _meta: { schemaVersion: 1 },
    patterns: [
      { pattern: '^(\\d+)s ago$', flags: '', replace: '$1초 전', example: '5s ago' },
      ...extra,
    ],
  });
}

async function withMockServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('syncLocales downloads, validates, caches, skips within 24h, and honors 304 ETag', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-sync-'));
  const syncedDir = path.join(tmpDir, 'synced-locales');
  const bundledDir = path.join(tmpDir, 'locales');
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.writeFileSync(path.join(bundledDir, 'ko.json'), makeValidKoJson(5), 'utf8');
  fs.writeFileSync(path.join(bundledDir, 'patterns.json'), makeValidPatternsJson(), 'utf8');

  let requestCount = 0;
  let koEtag = '"ko-v1"';
  let patternsEtag = '"pat-v1"';
  let koPayload = makeValidKoJson(105, { 'Weekly limit': '주간 한도' });
  let patternsPayload = makeValidPatternsJson();

  await withMockServer(
    (req, res) => {
      requestCount++;
      if (req.url === '/ko.json') {
        if (req.headers['if-none-match'] === koEtag) {
          res.writeHead(304, { ETag: koEtag });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: koEtag });
        res.end(koPayload);
        return;
      }
      if (req.url === '/patterns.json') {
        if (req.headers['if-none-match'] === patternsEtag) {
          res.writeHead(304, { ETag: patternsEtag });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: patternsEtag });
        res.end(patternsPayload);
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      const t0 = 1_700_000_000_000;
      const first = await syncLocales({
        baseUrl,
        syncedDir,
        localesDir: bundledDir,
        minStrings: 100,
        now: t0,
      });

      assert.equal(first.status, 'updated');
      assert.equal(first.stringCount, 106);
      assert.equal(first.patternCount, 1);
      assert.equal(requestCount, 2);
      assert.equal(fs.existsSync(path.join(syncedDir, 'ko.json')), true);
      assert.equal(fs.existsSync(path.join(syncedDir, 'patterns.json')), true);

      // Subsequent non-forced call within 24h must skip without hitting the server
      const second = await syncLocales({
        baseUrl,
        syncedDir,
        localesDir: bundledDir,
        minStrings: 100,
        now: t0 + 60_000,
      });
      assert.equal(second.status, 'skipped');
      assert.equal(second.reason, 'interval');
      assert.equal(requestCount, 2);

      // Forced call with matching ETag receives 304 Not Modified
      const koMtimeBefore = fs.statSync(path.join(syncedDir, 'ko.json')).mtimeMs;
      const third = await syncLocales({
        baseUrl,
        syncedDir,
        localesDir: bundledDir,
        force: true,
        minStrings: 100,
        now: t0 + 120_000,
      });
      assert.equal(third.status, 'up-to-date');
      assert.equal(requestCount, 4);
      assert.equal(fs.statSync(path.join(syncedDir, 'ko.json')).mtimeMs, koMtimeBefore);
    },
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('syncLocales rejects invalid upstream payloads and preserves previously synced files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-sync-err-'));
  const syncedDir = path.join(tmpDir, 'synced-locales');
  const bundledDir = path.join(tmpDir, 'locales');
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.writeFileSync(path.join(bundledDir, 'ko.json'), makeValidKoJson(10), 'utf8');
  fs.writeFileSync(path.join(bundledDir, 'patterns.json'), makeValidPatternsJson(), 'utf8');

  let mode = 'valid';

  await withMockServer(
    (req, res) => {
      if (mode === 'valid') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(req.url === '/ko.json' ? makeValidKoJson(105) : makeValidPatternsJson());
        return;
      }
      if (mode === 'html') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          req.url === '/ko.json'
            ? makeValidKoJson(105, { Bad: '<script>alert(1)</script>' })
            : makeValidPatternsJson(),
        );
        return;
      }
      if (mode === 'bad-regex') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          req.url === '/ko.json'
            ? makeValidKoJson(105)
            : makeValidPatternsJson([{ pattern: '([unclosed', replace: 'x' }]),
        );
        return;
      }
      if (mode === 'too-small') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(req.url === '/ko.json' ? makeValidKoJson(3) : makeValidPatternsJson());
        return;
      }
      if (mode === 'bad-json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(req.url === '/ko.json' ? '{not json' : makeValidPatternsJson());
      }
    },
    async (baseUrl) => {
      const okRes = await syncLocales({
        baseUrl,
        syncedDir,
        localesDir: bundledDir,
        minStrings: 100,
      });
      assert.equal(okRes.status, 'updated');
      const goodSnapshot = fs.readFileSync(path.join(syncedDir, 'ko.json'), 'utf8');

      for (const badMode of ['html', 'bad-regex', 'too-small', 'bad-json']) {
        mode = badMode;
        const errRes = await syncLocales({
          baseUrl,
          syncedDir,
          localesDir: bundledDir,
          force: true,
          minStrings: 100,
        });
        assert.equal(errRes.status, 'error', `expected error for mode=${badMode}`);
        assert.equal(fs.readFileSync(path.join(syncedDir, 'ko.json'), 'utf8'), goodSnapshot);
      }
    },
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('syncLocales respects AGY_KO_AUTO_SYNC=0 without network calls', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-sync-off-'));
  let hit = false;
  await withMockServer(
    (_req, res) => {
      hit = true;
      res.writeHead(200);
      res.end('{}');
    },
    async (baseUrl) => {
      const res = await syncLocales({
        baseUrl,
        syncedDir: path.join(tmpDir, 'synced-locales'),
        localesDir: tmpDir,
        env: { AGY_KO_AUTO_SYNC: '0' },
      });
      assert.equal(res.status, 'disabled');
      assert.equal(hit, false);
    },
  );
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('loadLocaleBundle prefers newer synced-locales over bundled locales and applies custom.json last', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-layer-'));
  const bundledDir = path.join(tmpDir, 'locales');
  const syncedDir = path.join(tmpDir, 'synced-locales');
  const customPath = path.join(tmpDir, 'custom.json');
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.mkdirSync(syncedDir, { recursive: true });

  const bundledKo = path.join(bundledDir, 'ko.json');
  const bundledPat = path.join(bundledDir, 'patterns.json');
  const syncedKo = path.join(syncedDir, 'ko.json');
  const syncedPat = path.join(syncedDir, 'patterns.json');

  fs.writeFileSync(bundledKo, JSON.stringify({ strings: { A: '번들A', B: '번들B' } }));
  fs.writeFileSync(bundledPat, makeValidPatternsJson());
  fs.writeFileSync(syncedKo, JSON.stringify({ strings: { A: '동기화A', B: '동기화B' } }));
  fs.writeFileSync(syncedPat, makeValidPatternsJson());
  fs.writeFileSync(customPath, JSON.stringify({ strings: { B: '커스텀B' } }));

  const oldSec = 1_700_000_000;
  const newSec = 1_700_000_100;

  // Case 1: synced-locales newer than bundled -> uses synced + custom override
  fs.utimesSync(bundledKo, oldSec, oldSec);
  fs.utimesSync(bundledPat, oldSec, oldSec);
  fs.utimesSync(syncedKo, newSec, newSec);
  fs.utimesSync(syncedPat, newSec, newSec);

  const fromSynced = loadLocaleBundle({
    localesDir: bundledDir,
    syncedLocalesDir: syncedDir,
    customPath,
  });
  assert.equal(fromSynced.source, 'synced');
  assert.equal(fromSynced.strings.A, '동기화A');
  assert.equal(fromSynced.strings.B, '커스텀B');

  // Case 2: bundled newer than synced -> falls back to bundled + custom override
  const evenNewerSec = 1_700_000_200;
  fs.utimesSync(bundledKo, evenNewerSec, evenNewerSec);
  fs.utimesSync(bundledPat, evenNewerSec, evenNewerSec);

  const fromBundled = loadLocaleBundle({
    localesDir: bundledDir,
    syncedLocalesDir: syncedDir,
    customPath,
  });
  assert.equal(fromBundled.source, 'bundled');
  assert.equal(fromBundled.strings.A, '번들A');
  assert.equal(fromBundled.strings.B, '커스텀B');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
