import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');

/**
 * Resolve agy-ko home directory (~/.agy-ko or AGY_KO_HOME override).
 * @returns {string}
 */
export function getAgyKoHome() {
  return process.env.AGY_KO_HOME
    ? path.resolve(process.env.AGY_KO_HOME)
    : path.join(os.homedir(), '.agy-ko');
}

export function getBridgePidPath() {
  return path.join(getAgyKoHome(), 'bridge.pid');
}

export function getBridgeLogPath() {
  return path.join(getAgyKoHome(), 'bridge.log');
}

export function getWatcherPidPath() {
  return path.join(getAgyKoHome(), 'watcher.pid');
}

export function getWatcherLogPath() {
  return path.join(getAgyKoHome(), 'watcher.log');
}

export function getLaunchAgentPlistPath() {
  return path.join(
    os.homedir(),
    'Library',
    'LaunchAgents',
    'io.github.sj50179.antigravity-ko.plist',
  );
}

export function getSystemdServicePath() {
  return path.join(
    process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
    'systemd',
    'user',
    'antigravity-ko.service',
  );
}

export function getCustomLocalePath() {
  return path.join(getAgyKoHome(), 'custom.json');
}

export function getDefaultLocalesDir() {
  return path.join(PROJECT_ROOT, 'locales');
}

export function getSyncedLocalesDir() {
  return path.join(getAgyKoHome(), 'synced-locales');
}

export function getLocaleSyncStatePath() {
  return path.join(getSyncedLocalesDir(), 'sync-state.json');
}

export function getUpdateStatePath() {
  return path.join(getAgyKoHome(), 'update-state.json');
}

/**
 * Resolve Antigravity Electron userData directory across platforms.
 * Matches Electron app.getPath('userData') for productName "Antigravity".
 * @returns {string}
 */
export function getUserDataDir() {
  const home = os.homedir();
  switch (process.platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', 'Antigravity');
    case 'win32':
      return path.join(
        process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
        'Antigravity',
      );
    default:
      return path.join(
        process.env.XDG_CONFIG_HOME || path.join(home, '.config'),
        'Antigravity',
      );
  }
}

export function getDevToolsActivePortPath() {
  return path.join(getUserDataDir(), 'DevToolsActivePort');
}

/**
 * Candidate Antigravity executable paths per OS.
 * @returns {string[]}
 */
export function getCandidateAppExecutables() {
  const home = os.homedir();
  if (process.env.ANTIGRAVITY_BIN) {
    return [process.env.ANTIGRAVITY_BIN];
  }
  switch (process.platform) {
    case 'darwin':
      return [
        '/Applications/Antigravity.app/Contents/MacOS/Antigravity',
        path.join(home, 'Applications', 'Antigravity.app', 'Contents', 'MacOS', 'Antigravity'),
      ];
    case 'win32': {
      const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
      return [
        path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
        path.join(programFiles, 'Antigravity', 'Antigravity.exe'),
      ];
    }
    default:
      return [
        '/opt/Antigravity/antigravity',
        '/usr/share/antigravity/antigravity',
        '/usr/lib/antigravity/antigravity',
        '/usr/bin/antigravity',
        path.join(home, '.local', 'share', 'Antigravity', 'antigravity'),
      ];
  }
}

/**
 * Detect installed Antigravity executable path.
 * @returns {string | null}
 */
export function detectAntigravityExecutable() {
  for (const candidate of getCandidateAppExecutables()) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore permission/stat errors on missing paths.
    }
  }
  return null;
}

/**
 * Detect macOS .app bundle directory if applicable.
 * @returns {string | null}
 */
export function detectMacAppBundle() {
  if (process.platform !== 'darwin') {
    return null;
  }
  const exe = detectAntigravityExecutable();
  if (!exe) {
    return null;
  }
  const marker = '.app' + path.sep;
  const idx = exe.indexOf(marker);
  if (idx !== -1) {
    return exe.slice(0, idx + 4);
  }
  if (exe.endsWith('.app')) {
    return exe;
  }
  return null;
}

/**
 * Candidate Resources directories inside Antigravity installation.
 * @returns {string[]}
 */
export function getCandidateResourcesDirs() {
  const home = os.homedir();
  const dirs = [];
  const exe = detectAntigravityExecutable();
  if (exe) {
    if (process.platform === 'darwin') {
      dirs.push(path.resolve(path.dirname(exe), '..', 'Resources'));
    } else {
      dirs.push(path.join(path.dirname(exe), 'resources'));
    }
  }
  switch (process.platform) {
    case 'darwin':
      dirs.push(
        '/Applications/Antigravity.app/Contents/Resources',
        path.join(home, 'Applications', 'Antigravity.app', 'Contents', 'Resources'),
      );
      break;
    case 'win32': {
      const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      dirs.push(path.join(localAppData, 'Programs', 'Antigravity', 'resources'));
      break;
    }
    default:
      dirs.push(
        '/opt/Antigravity/resources',
        '/usr/share/antigravity/resources',
        '/usr/lib/antigravity/resources',
      );
      break;
  }
  return [...new Set(dirs)];
}

/**
 * Detect installed Antigravity language_server binary path.
 * @returns {string | null}
 */
export function detectLanguageServerBinary() {
  if (process.env.CODEIUM_LANGUAGE_SERVER_BIN && fs.existsSync(process.env.CODEIUM_LANGUAGE_SERVER_BIN)) {
    return process.env.CODEIUM_LANGUAGE_SERVER_BIN;
  }
  const binName = process.platform === 'win32' ? 'language_server.exe' : 'language_server';
  for (const resDir of getCandidateResourcesDirs()) {
    const candidate = path.join(resDir, 'bin', binName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Read package.json from an Electron app.asar without external dependencies.
 * @param {string} asarPath
 * @returns {Record<string, any> | null}
 */
export function readAppAsarPackageJson(asarPath) {
  let fd;
  try {
    fd = fs.openSync(asarPath, 'r');
    const hdr = Buffer.alloc(16);
    if (fs.readSync(fd, hdr, 0, 16, 0) < 16) return null;
    const picklePayloadSize = hdr.readUInt32LE(4);
    const jsonLen = hdr.readUInt32LE(12);
    if (jsonLen <= 0 || jsonLen > 16 * 1024 * 1024) return null;
    const jsonBuf = Buffer.alloc(jsonLen);
    fs.readSync(fd, jsonBuf, 0, jsonLen, 16);
    const meta = JSON.parse(jsonBuf.toString('utf8'));
    const pkgEntry = meta?.files?.['package.json'];
    if (!pkgEntry || typeof pkgEntry.size !== 'number') return null;
    const dataBase = 8 + picklePayloadSize;
    const offset = Number(pkgEntry.offset);
    const pkgBuf = Buffer.alloc(pkgEntry.size);
    fs.readSync(fd, pkgBuf, 0, pkgEntry.size, dataBase + offset);
    return JSON.parse(pkgBuf.toString('utf8'));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Detect installed Antigravity version string (e.g. "2.39.0").
 * @returns {string | null}
 */
export function detectAntigravityVersion() {
  for (const resDir of getCandidateResourcesDirs()) {
    const asarPath = path.join(resDir, 'app.asar');
    if (fs.existsSync(asarPath)) {
      const pkg = readAppAsarPackageJson(asarPath);
      if (pkg?.version) {
        return String(pkg.version);
      }
    }
    if (process.platform === 'darwin') {
      const plistPath = path.resolve(resDir, '..', 'Info.plist');
      if (fs.existsSync(plistPath)) {
        try {
          const plist = fs.readFileSync(plistPath, 'utf8');
          const m = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
          if (m) return m[1].trim();
        } catch {
          // ignore
        }
      }
    }
  }
  return null;
}
