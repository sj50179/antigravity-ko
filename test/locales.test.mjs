import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateLocales } from '../scripts/validate-locales.mjs';
import { PROJECT_ROOT } from '../src/paths.mjs';

test('locales/ko.json and locales/patterns.json pass schema and integrity checks', () => {
  const res = validateLocales(path.join(PROJECT_ROOT, 'locales'));
  assert.equal(res.ok, true, `Validation errors: ${res.errors.join('; ')}`);
  assert.equal(res.errors.length, 0);
  assert.ok(res.stringCount >= 700, `Expected >= 700 strings, got ${res.stringCount}`);
  assert.ok(res.patternCount >= 25, `Expected >= 25 patterns, got ${res.patternCount}`);
});

test('core Antigravity UI strings are present in ko.json', () => {
  const ko = JSON.parse(
    fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'ko.json'), 'utf8'),
  );
  assert.equal(ko.strings['New Conversation'], '새 대화');
  assert.equal(ko.strings['Settings'], '설정');
  assert.equal(ko.strings['Ask anything'], '무엇이든 물어보세요');
  assert.equal(ko.strings['Check for Updates'], '업데이트 확인');
  assert.equal(ko.strings['Subagents'], '서브에이전트');
  assert.equal(ko.strings['Artifacts'], '아티팩트');
  assert.equal(ko.strings['Files Changed'], '변경된 파일');
  assert.equal(ko.strings['Background Tasks'], '백그라운드 작업');
  assert.equal(ko.strings['Prevent sleep'], '잠자기 방지');
  assert.equal(ko.strings['Keep in menu bar'], '메뉴 막대에 유지');
  assert.equal(ko.strings['Automatic check for updates'], '자동 업데이트 확인');
  assert.equal(ko.strings['Screen reader mode'], '스크린 리더 모드');
  assert.equal(ko.strings['Ask anything, @ to mention, / for actions'], '무엇이든 물어보세요, @ 멘션, / 작업');
  assert.equal(ko.strings['Fork in Current Folder'], '현재 폴더에서 분기');
  assert.equal(ko.strings['Knowledge Work'], '지식 작업');
  assert.equal(ko.strings['Software Engineering'], '소프트웨어 엔지니어링');
  assert.equal(ko.strings['Run commands in sandbox; ask before sensitive operations.'], '샌드박스에서 명령을 실행하고, 민감한 작업 전에는 확인을 요청합니다.');
  assert.equal(ko.strings['Full interface for coding, developer tools, and managing agents.'], '코딩, 개발자 도구 및 에이전트 관리를 위한 전체 인터페이스입니다.');
  assert.equal(ko.strings['Show how full the context window is next to the send button. Click it for a breakdown and to see your model quota.'], '전송 버튼 옆에 컨텍스트 윈도우 사용량을 표시합니다. 클릭하면 세부 내역과 모델 할당량을 볼 수 있습니다.');
  assert.equal(ko.strings['Weekly Limit Remaining'], '주간 남은 한도');
  assert.equal(ko.strings['Five Hour Limit Remaining'], '5시간 남은 한도');
  assert.equal(ko.strings['Gemini Models'], 'Gemini 모델');
  assert.equal(ko.strings['Claude and GPT models'], 'Claude 및 GPT 모델');
});
