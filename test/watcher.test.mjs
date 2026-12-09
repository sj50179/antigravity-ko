import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMainAntigravityProcesses } from '../src/watcher.mjs';

test('parseMainAntigravityProcesses filters Electron helpers, headless instances, and agy-ko scripts on macOS', () => {
  const samplePs = `
  101 /Applications/Antigravity.app/Contents/MacOS/Antigravity
  102 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer) --type=renderer
  103 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (GPU).app/Contents/MacOS/Antigravity Helper (GPU) --type=gpu-process
  104 /Applications/Antigravity.app/Contents/MacOS/Antigravity --remote-debugging-port=0
  105 /Applications/Antigravity.app/Contents/MacOS/Antigravity --headless
  106 /Applications/Antigravity.app/Contents/MacOS/Antigravity /Users/me/.agy-ko/bin/agy-ko.mjs status
  107 /Applications/Antigravity.app/Contents/MacOS/Antigravity /Users/me/.agy-ko/src/watcher.mjs
  108 /Applications/Antigravity.app/Contents/Resources/bin/language_server --port=1234
  `;

  const procs = parseMainAntigravityProcesses(samplePs, 'darwin');
  assert.deepEqual(procs, [
    {
      pid: 101,
      command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity',
      hasDebugPort: false,
    },
    {
      pid: 104,
      command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity --remote-debugging-port=0',
      hasDebugPort: true,
    },
  ]);
});

test('parseMainAntigravityProcesses detects Windows Antigravity.exe main processes accurately', () => {
  const sampleWin = `
  201 "C:\\Users\\user\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe" --remote-debugging-port=9222
  202 "C:\\Users\\user\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe" --type=utility
  203 "C:\\Users\\user\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe" "C:\\Users\\user\\.agy-ko\\src\\bridge.mjs"
  `;
  const procs = parseMainAntigravityProcesses(sampleWin, 'win32');
  assert.deepEqual(procs, [
    {
      pid: 201,
      command: '"C:\\Users\\user\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe" --remote-debugging-port=9222',
      hasDebugPort: true,
    },
  ]);
});
