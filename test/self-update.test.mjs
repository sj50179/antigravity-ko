import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  checkSelfUpdate,
  isAutoUpdateEnabled,
} from '../src/self-update.mjs';

function makeMinimalTree(rootDir, { version = '0.3.0', koCount = 110, badSyntax = false, badLocale = false } = {}) {
  for (const dir of ['bin', 'src', 'locales', 'scripts']) {
    fs.mkdirSync(path.join(rootDir, dir), { recursive: true });
  }
  fs.writeFileSync(path.join(rootDir, 'package.json'), JSON.stringify({ name: 'antigravity-ko', version }));
  const validJs = 'export const ok = true;\n';
  for (const rel of [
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
  ]) {
    const content = badSyntax && rel === 'src/renderer-i18n.js' ? 'function broken( {\n' : validJs;
    fs.writeFileSync(path.join(rootDir, rel), content, 'utf8');
  }

  const strings = {};
  for (let i = 0; i < koCount; i++) {
    strings[`Key ${i}`] = badLocale && i === 0 ? '<script>bad</script>' : `키 ${i}`;
  }
  fs.writeFileSync(path.join(rootDir, 'locales', 'ko.json'), JSON.stringify({ strings }));
  fs.writeFileSync(
    path.join(rootDir, 'locales', 'patterns.json'),
    JSON.stringify({
      patterns: [{ pattern: '^(\\d+)d$', flags: '', replace: '$1일', example: '2d' }],
    }),
  );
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

test('isAutoUpdateEnabled respects AGY_KO_AUTO_UPDATE=0 and AGY_KO_OFFLINE=1', () => {
  assert.equal(isAutoUpdateEnabled({}), true);
  assert.equal(isAutoUpdateEnabled({ AGY_KO_AUTO_UPDATE: '0' }), false);
  assert.equal(isAutoUpdateEnabled({ AGY_KO_AUTO_UPDATE: 'false' }), false);
  assert.equal(isAutoUpdateEnabled({ AGY_KO_OFFLINE: '1' }), false);
});

test('checkSelfUpdate downloads, verifies syntax & locales, updates files, and preserves custom.json', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-upd-'));
  const installDir = path.join(tmpDir, 'install');
  const stageSrc = path.join(tmpDir, 'upstream-src', 'antigravity-ko-main');
  const archiveFile = path.join(tmpDir, 'release.tar.gz');
  const statePath = path.join(installDir, 'update-state.json');
  const syncedDir = path.join(installDir, 'synced-locales');

  makeMinimalTree(installDir, { version: '0.2.0', koCount: 105 });
  fs.writeFileSync(path.join(installDir, 'custom.json'), '{"strings":{"Hi":"안녕"}}');
  makeMinimalTree(stageSrc, { version: '0.3.0', koCount: 115 });

  execFileSync('tar', ['-czf', archiveFile, '-C', path.join(tmpDir, 'upstream-src'), 'antigravity-ko-main']);
  const archiveBytes = fs.readFileSync(archiveFile);

  let sha = 'sha-v030-1111111';
  let etag = '"etag-1"';

  await withMockServer(
    (req, res) => {
      if (req.url === '/commit.json') {
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, { ETag: etag });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag });
        res.end(JSON.stringify({ sha }));
        return;
      }
      if (req.url === '/archive.tar.gz') {
        res.writeHead(200, { 'Content-Type': 'application/gzip' });
        res.end(archiveBytes);
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async (baseUrl) => {
      const t0 = 1_700_000_000_000;
      const first = await checkSelfUpdate({
        baseUrl,
        projectRoot: installDir,
        statePath,
        syncedDir,
        minStrings: 100,
        now: t0,
      });

      assert.equal(first.status, 'updated');
      assert.equal(first.version, '0.3.0');
      assert.equal(JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version, '0.3.0');
      assert.equal(fs.readFileSync(path.join(installDir, 'custom.json'), 'utf8'), '{"strings":{"Hi":"안녕"}}');

      // Within 24h -> skipped
      const skipped = await checkSelfUpdate({
        baseUrl,
        projectRoot: installDir,
        statePath,
        syncedDir,
        now: t0 + 60_000,
      });
      assert.equal(skipped.status, 'skipped');
      assert.equal(skipped.reason, 'interval');

      // Forced with matching ETag -> 304 up-to-date
      const upToDate = await checkSelfUpdate({
        baseUrl,
        projectRoot: installDir,
        statePath,
        syncedDir,
        force: true,
        now: t0 + 120_000,
      });
      assert.equal(upToDate.status, 'up-to-date');
    },
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('checkSelfUpdate rejects archives with syntax errors or invalid locales without touching install', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-upd-bad-'));
  const installDir = path.join(tmpDir, 'install');
  const stageBadSyntax = path.join(tmpDir, 'bad-syntax', 'antigravity-ko-main');
  const stageBadLocale = path.join(tmpDir, 'bad-locale', 'antigravity-ko-main');
  const archiveBadSyntax = path.join(tmpDir, 'bad-syntax.tar.gz');
  const archiveBadLocale = path.join(tmpDir, 'bad-locale.tar.gz');

  makeMinimalTree(installDir, { version: '0.2.0', koCount: 105 });
  makeMinimalTree(stageBadSyntax, { version: '0.9.9', koCount: 110, badSyntax: true });
  makeMinimalTree(stageBadLocale, { version: '0.9.9', koCount: 110, badLocale: true });

  execFileSync('tar', ['-czf', archiveBadSyntax, '-C', path.join(tmpDir, 'bad-syntax'), 'antigravity-ko-main']);
  execFileSync('tar', ['-czf', archiveBadLocale, '-C', path.join(tmpDir, 'bad-locale'), 'antigravity-ko-main']);

  let currentArchive = fs.readFileSync(archiveBadSyntax);
  let sha = 'sha-bad-1';

  await withMockServer(
    (req, res) => {
      if (req.url === '/commit.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sha }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(currentArchive);
    },
    async (baseUrl) => {
      const r1 = await checkSelfUpdate({
        baseUrl,
        projectRoot: installDir,
        statePath: path.join(installDir, 'update-state.json'),
        syncedDir: path.join(installDir, 'synced-locales'),
        force: true,
        minStrings: 100,
      });
      assert.equal(r1.status, 'error');
      assert.match(r1.error, /Syntax check failed/);
      assert.equal(JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version, '0.2.0');

      currentArchive = fs.readFileSync(archiveBadLocale);
      sha = 'sha-bad-2';
      const r2 = await checkSelfUpdate({
        baseUrl,
        projectRoot: installDir,
        statePath: path.join(installDir, 'update-state.json'),
        syncedDir: path.join(installDir, 'synced-locales'),
        force: true,
        minStrings: 100,
      });
      assert.equal(r2.status, 'error');
      assert.match(r2.error, /failed validation/);
      assert.equal(JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version, '0.2.0');
    },
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
