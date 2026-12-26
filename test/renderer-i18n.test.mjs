import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PROJECT_ROOT } from '../src/paths.mjs';

class MockNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
}

class MockText extends MockNode {
  constructor(value) {
    super(3);
    this.nodeValue = value;
  }
}

class MockElement extends MockNode {
  constructor(tagName, attrs = {}) {
    super(1);
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map();
    for (const [k, v] of Object.entries(attrs)) {
      this.attributes.set(k, String(v));
    }
    this.style = { cssText: '' };
  }
  appendChild(child) {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  setAttribute(name, val) {
    this.attributes.set(name, String(val));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  matchesSelectorToken(token) {
    const t = token.trim();
    if (!t) return false;
    if (t.startsWith('.')) {
      const cls = (this.getAttribute('class') || '').split(/\s+/);
      return cls.includes(t.slice(1));
    }
    const attrEndMatch = t.match(/^\[([a-zA-Z0-9_-]+)\$="([^"]*)"\]$/);
    if (attrEndMatch) {
      const val = this.getAttribute(attrEndMatch[1]);
      return typeof val === 'string' && val.endsWith(attrEndMatch[2]);
    }
    const attrEqMatch = t.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (attrEqMatch) {
      return this.getAttribute(attrEqMatch[1]) === attrEqMatch[2];
    }
    const attrPresenceMatch = t.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (attrPresenceMatch) {
      return this.hasAttribute(attrPresenceMatch[1]);
    }
    return this.tagName === t.toUpperCase();
  }
  matches(selectorList) {
    const parts = selectorList.split(',');
    return parts.some((part) => this.matchesSelectorToken(part));
  }
  closest(selectorList) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
}

function createMockEnv({ hostname = '127.0.0.1', hasRoot = true } = {}) {
  const html = new MockElement('html');
  const body = new MockElement('body');
  html.appendChild(body);
  const root = hasRoot ? new MockElement('div', { id: 'root' }) : null;
  if (root) body.appendChild(root);

  let registeredObserver = null;
  const listeners = new Map();

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      registeredObserver = this;
    }
    observe() {}
    disconnect() {
      registeredObserver = null;
    }
    trigger(mutations) {
      this.cb(mutations);
    }
  }

  const doc = {
    documentElement: html,
    body,
    title: 'Jetski Web',
    getElementById(id) {
      return id === 'root' ? root : null;
    },
    createElement(tag) {
      return new MockElement(tag);
    },
    querySelector() {
      return null;
    },
  };

  const win = {
    location: { hostname },
    MutationObserver: MockMutationObserver,
    requestAnimationFrame: (fn) => queueMicrotask(fn),
    addEventListener(evt, fn) {
      listeners.set(evt, fn);
    },
  };

  return {
    win,
    doc,
    root,
    getObserver: () => registeredObserver,
    getListener: (evt) => listeners.get(evt),
  };
}

function loadInstaller() {
  const src = fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'renderer-i18n.js'), 'utf8');
  const sandbox = {
    globalThis: { __AGY_KO_NODE_TEST__: true },
    setTimeout,
    clearTimeout,
    queueMicrotask,
  };
  vm.runInNewContext(src, sandbox);
  return sandbox.globalThis.__AGY_KO_INSTALL__;
}

test('host guard rejects external websites and pages without #root', () => {
  const installAgyKo = loadInstaller();
  const ext = createMockEnv({ hostname: 'github.com', hasRoot: true });
  assert.equal(installAgyKo(ext.win, ext.doc, { strings: { Settings: '설정' } }), null);

  const noRoot = createMockEnv({ hostname: '127.0.0.1', hasRoot: false });
  assert.equal(installAgyKo(noRoot.win, noRoot.doc, { strings: { Settings: '설정' } }), null);
});

test('translates UI text in-place, preserves Text node identity, and skips protected zones', () => {
  const installAgyKo = loadInstaller();
  const env = createMockEnv();
  const ko = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'ko.json'), 'utf8'));
  const patterns = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'patterns.json'), 'utf8'));

  // Sidebar UI items
  const sidebarBtn = new MockElement('button');
  const sidebarText = new MockText('  New Conversation  ');
  sidebarBtn.appendChild(sidebarText);
  env.root.appendChild(sidebarBtn);

  // Dynamic pattern UI item
  const filesBadge = new MockElement('span');
  const filesBadgeText = new MockText('3 files changed');
  filesBadge.appendChild(filesBadgeText);
  env.root.appendChild(filesBadge);

  const timeBadge = new MockElement('span');
  const timeBadgeText = new MockText('5 minutes ago');
  timeBadge.appendChild(timeBadgeText);
  env.root.appendChild(timeBadge);

  // Input placeholder & button aria-label/title
  const searchInput = new MockElement('input', {
    placeholder: 'Search conversations...',
    'aria-label': 'Search Conversations',
  });
  env.root.appendChild(searchInput);

  // Protected: user message bubble & code block & lexical editor & terminal
  const userBubble = new MockElement('div', { 'data-testid': 'user-message-bubble' });
  const userText = new MockText('Settings');
  userBubble.appendChild(userText);
  env.root.appendChild(userBubble);

  const agentResp = new MockElement('div', { 'data-testid': 'agent-response' });
  const agentProse = new MockText('Settings');
  const agentCopyBtn = new MockElement('button');
  const agentCopyBtnText = new MockText('Copy');
  agentCopyBtn.appendChild(agentCopyBtnText);
  agentResp.appendChild(agentProse);
  agentResp.appendChild(agentCopyBtn);
  env.root.appendChild(agentResp);

  const pre = new MockElement('pre');
  const preText = new MockText('Cancel');
  pre.appendChild(preText);
  env.root.appendChild(pre);

  const fileTree = new MockElement('div', { 'data-testid': 'tab-file-tree-sidebar' });
  const fileName = new MockText('Settings');
  const emptyNotice = new MockElement('div', { 'data-testid': 'file-tree-filter-empty' });
  const emptyText = new MockText('No matching files');
  emptyNotice.appendChild(emptyText);
  fileTree.appendChild(fileName);
  fileTree.appendChild(emptyNotice);
  env.root.appendChild(fileTree);

  const missingEl = new MockElement('span');
  missingEl.appendChild(new MockText('Brand New Untranslated Menu'));
  env.root.appendChild(missingEl);

  const ctrl = installAgyKo(env.win, env.doc, {
    strings: ko.strings,
    patterns: patterns.patterns,
    collectMissing: true,
  });

  assert.ok(ctrl);
  assert.equal(env.doc.documentElement.getAttribute('lang'), 'ko');

  // Verify in-place mutation preserved Text node identity
  assert.equal(sidebarBtn.childNodes[0], sidebarText);
  assert.equal(sidebarText.nodeValue, '  새 대화  ');
  assert.equal(filesBadgeText.nodeValue, '변경된 파일 3개');
  assert.equal(timeBadgeText.nodeValue, '5분 전');
  assert.equal(searchInput.getAttribute('placeholder'), '대화 검색...');
  assert.equal(searchInput.getAttribute('aria-label'), '대화 검색');

  // Protected zones untouched
  assert.equal(userText.nodeValue, 'Settings');
  assert.equal(agentProse.nodeValue, 'Settings');
  assert.equal(preText.nodeValue, 'Cancel');
  assert.equal(fileName.nodeValue, 'Settings');

  // Allowed UI chrome inside protected zones translated
  assert.equal(agentCopyBtnText.nodeValue, '복사');
  assert.equal(emptyText.nodeValue, '일치하는 파일 없음');

  // Missing collection excludes protected zones and captures UI chrome
  assert.deepEqual(Array.from(ctrl.dumpMissing()), ['Brand New Untranslated Menu']);

  // Live toggle off restores exact English & whitespace
  ctrl.disable();
  assert.equal(env.doc.documentElement.getAttribute('lang'), 'en');
  assert.equal(sidebarText.nodeValue, '  New Conversation  ');
  assert.equal(filesBadgeText.nodeValue, '3 files changed');
  assert.equal(searchInput.getAttribute('placeholder'), 'Search conversations...');

  // Live toggle back on re-applies Korean
  ctrl.enable();
  assert.equal(sidebarText.nodeValue, '  새 대화  ');
  assert.equal(filesBadgeText.nodeValue, '변경된 파일 3개');

  // Hot-reload dictionary updates existing nodes
  ctrl.setDictionary({ ...ko.strings, 'Brand New Untranslated Menu': '완전히 새로운 메뉴' }, patterns.patterns);
  assert.equal(missingEl.childNodes[0].nodeValue, '완전히 새로운 메뉴');
});

test('MutationObserver translates newly added nodes asynchronously', async () => {
  const installAgyKo = loadInstaller();
  const env = createMockEnv();
  installAgyKo(env.win, env.doc, {
    strings: { 'New Tab': '새 탭' },
    patterns: [],
  });

  const newBtn = new MockElement('button');
  const txt = new MockText('New Tab');
  newBtn.appendChild(txt);
  env.root.appendChild(newBtn);

  env.getObserver().trigger([{ type: 'childList', addedNodes: [newBtn] }]);
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(txt.nodeValue, '새 탭');
});

test('supports case-insensitive fallback, lexical placeholder translation, greetings, and short timestamps without touching units', () => {
  const installAgyKo = loadInstaller();
  const env = createMockEnv();
  const ko = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'ko.json'), 'utf8'));
  const patterns = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'patterns.json'), 'utf8'));

  // Case-insensitive fallback (e.g. "AUTOMATIC CHECK FOR UPDATES" or "voice mode")
  const caseNode = new MockElement('span');
  const caseText = new MockText('voice mode');
  caseNode.appendChild(caseText);
  env.root.appendChild(caseNode);

  // Lexical placeholder vs actual lexical editor user content
  const editorContainer = new MockElement('div', { 'data-lexical-editor': 'true', contenteditable: 'true' });
  const userTypedText = new MockText('Ask anything');
  editorContainer.appendChild(userTypedText);
  env.root.appendChild(editorContainer);

  const placeholderP = new MockElement('p', { 'data-lexical-placeholder': 'true' });
  const placeholderText = new MockText('Ask anything, @ to mention, / for actions');
  placeholderP.appendChild(placeholderText);
  env.root.appendChild(placeholderP);

  // Greetings, Show N More, App settings, short timestamps, and units that must stay untouched
  const greeting = new MockElement('h1');
  const greetingText = new MockText('Welcome back, Alex. Where should we pick up?');
  greeting.appendChild(greetingText);
  env.root.appendChild(greeting);

  const showMore = new MockElement('button');
  const showMoreText = new MockText('Show 9 More');
  showMore.appendChild(showMoreText);
  env.root.appendChild(showMore);

  const appDesc = new MockElement('p');
  const appDescText = new MockText('Manage Antigravity app settings.');
  appDesc.appendChild(appDescText);
  env.root.appendChild(appDesc);

  const tsMin = new MockElement('span');
  const tsMinText = new MockText('9m');
  tsMin.appendChild(tsMinText);
  env.root.appendChild(tsMin);

  const tsMo = new MockElement('span');
  const tsMoText = new MockText('3mo');
  tsMo.appendChild(tsMoText);
  env.root.appendChild(tsMo);

  const fontUnit = new MockElement('span');
  const fontUnitText = new MockText('16px');
  fontUnit.appendChild(fontUnitText);
  env.root.appendChild(fontUnit);

  const speedUnit = new MockElement('span');
  const speedUnitText = new MockText('2x');
  speedUnit.appendChild(speedUnitText);
  env.root.appendChild(speedUnit);

  installAgyKo(env.win, env.doc, {
    strings: ko.strings,
    patterns: patterns.patterns,
  });

  assert.equal(caseText.nodeValue, '음성 모드');
  assert.equal(userTypedText.nodeValue, 'Ask anything');
  assert.equal(placeholderText.nodeValue, '무엇이든 물어보세요, @ 멘션, / 작업');
  assert.equal(greetingText.nodeValue, '다시 오신 것을 환영합니다, Alex님. 어디서부터 이어갈까요?');
  assert.equal(showMoreText.nodeValue, '9개 더 보기');
  assert.equal(appDescText.nodeValue, 'Antigravity 앱 설정을 관리합니다.');
  assert.equal(tsMinText.nodeValue, '9분');
  assert.equal(tsMoText.nodeValue, '3개월');
  assert.equal(fontUnitText.nodeValue, '16px');
  assert.equal(speedUnitText.nodeValue, '2x');
});

test('translates Quota, Plan, Token breakdown, and Feedback modal strings accurately', () => {
  const installAgyKo = loadInstaller();
  const env = createMockEnv();
  const ko = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'ko.json'), 'utf8'));
  const patterns = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'patterns.json'), 'utf8'));

  const samples = [
    'Your plan: Google AI Pro',
    'Upgrade to AI Ultra',
    'You have used some of your weekly limit, it will fully refresh in 5 days, 2 hours.',
    'You have used some of your 5-hour limit, it will fully refresh in 3 hours, 49 minutes.',
    'Show 104 breakdowns',
    '2,535 / 20,000 tokens (12.7%)',
    'Send feedback as user@example.com',
  ];

  const textNodes = samples.map((s) => {
    const el = new MockElement('span');
    const txt = new MockText(s);
    el.appendChild(txt);
    env.root.appendChild(el);
    return txt;
  });

  installAgyKo(env.win, env.doc, {
    strings: ko.strings,
    patterns: patterns.patterns,
  });

  assert.equal(textNodes[0].nodeValue, '현재 요금제: Google AI Pro');
  assert.equal(textNodes[1].nodeValue, 'AI Ultra로 업그레이드');
  assert.equal(textNodes[2].nodeValue, '주간 한도의 일부를 사용했습니다. 5일 2시간 후 완전히 초기화됩니다.');
  assert.equal(textNodes[3].nodeValue, '5시간 한도의 일부를 사용했습니다. 3시간 49분 후 완전히 초기화됩니다.');
  assert.equal(textNodes[4].nodeValue, '세부 내역 104개 표시');
  assert.equal(textNodes[5].nodeValue, '2,535 / 20,000 토큰 (12.7%)');
  assert.equal(textNodes[6].nodeValue, 'user@example.com 계정으로 피드백 보내기');
});

test('translates shortcut-suffixed tooltips, Voice mode tooltips, and Settings template literals', () => {
  const installAgyKo = loadInstaller();
  const env = createMockEnv();
  const ko = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'ko.json'), 'utf8'));
  const patterns = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'patterns.json'), 'utf8'));

  const samples = [
    'Send Message ↵',
    'Send Message ⌘↵',
    'Send Message Ctrl+Enter',
    'Start Voice mode',
    'End Voice mode',
    'Configure what the agent can do in local and remote conversations.',
    'Controls permissions for remote conversations.',
    'Configure global network secrets and environment variables for your remote environments.',
  ];

  const textNodes = samples.map((s) => {
    const el = new MockElement('span');
    const txt = new MockText(s);
    el.appendChild(txt);
    env.root.appendChild(el);
    return txt;
  });

  installAgyKo(env.win, env.doc, {
    strings: ko.strings,
    patterns: patterns.patterns,
  });

  assert.equal(textNodes[0].nodeValue, '메시지 보내기 ↵');
  assert.equal(textNodes[1].nodeValue, '메시지 보내기 ⌘↵');
  assert.equal(textNodes[2].nodeValue, '메시지 보내기 Ctrl+Enter');
  assert.equal(textNodes[3].nodeValue, '음성 모드 시작');
  assert.equal(textNodes[4].nodeValue, '음성 모드 종료');
  assert.equal(textNodes[5].nodeValue, '로컬 및 원격 대화에서 에이전트가 수행할 수 있는 작업을 설정합니다.');
  assert.equal(textNodes[6].nodeValue, '원격 대화의 권한을 제어합니다.');
  assert.equal(textNodes[7].nodeValue, '원격 환경의 전역 네트워크 시크릿 및 환경 변수를 설정합니다.');
});

test('translates agent footer timestamps, work durations, usage popover, and model tooltips', () => {
  const ko = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'ko.json'), 'utf8'));
  const patterns = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'patterns.json'), 'utf8'));
  const env = createMockEnv();
  const installAgyKo = loadInstaller();

  const bubble = new MockElement('div', { 'data-testid': 'agent-message-bubble' });
  const prose = new MockElement('p');
  const proseText = new MockText('Worked for 59s');
  prose.appendChild(proseText);
  const footer = new MockElement('div', { 'data-testid': 'session-agent-message-footer' });
  const footerSpan = new MockElement('span');
  const footerText = new MockText('9m ago');
  footerSpan.appendChild(footerText);
  footer.appendChild(footerSpan);
  bubble.appendChild(prose);
  bubble.appendChild(footer);
  env.root.appendChild(bubble);

  const uiSamples = [
    'Worked for 59s',
    'Worked for 2m',
    'Worked for 1m 23s',
    'Thought for 5s',
    '3/3 steps',
    'Weekly limit',
    '5h limit',
    '31% left',
    'Resets in 5d 1h',
    'Resets in 3h 31m',
    'For most deep reasoning and complex problems',
    'New',
    'Applies to /btw and messages sent after this turn',
    'Applies to messages sent after this turn',
  ];

  const uiNodes = uiSamples.map((s) => {
    const el = new MockElement('span');
    const txt = new MockText(s);
    el.appendChild(txt);
    env.root.appendChild(el);
    return txt;
  });

  installAgyKo(env.win, env.doc, {
    strings: ko.strings,
    patterns: patterns.patterns,
  });

  assert.equal(proseText.nodeValue, 'Worked for 59s');
  assert.equal(footerText.nodeValue, '9분 전');
  assert.equal(uiNodes[0].nodeValue, '59초 동안 작업함');
  assert.equal(uiNodes[1].nodeValue, '2분 동안 작업함');
  assert.equal(uiNodes[2].nodeValue, '1분 23초 동안 작업함');
  assert.equal(uiNodes[3].nodeValue, '5초 동안 생각함');
  assert.equal(uiNodes[4].nodeValue, '3/3 단계');
  assert.equal(uiNodes[5].nodeValue, '주간 한도');
  assert.equal(uiNodes[6].nodeValue, '5시간 한도');
  assert.equal(uiNodes[7].nodeValue, '31% 남음');
  assert.equal(uiNodes[8].nodeValue, '5일 1시간 후 초기화');
  assert.equal(uiNodes[9].nodeValue, '3시간 31분 후 초기화');
  assert.equal(uiNodes[10].nodeValue, '대부분의 심층 추론 및 복잡한 문제에 적합');
  assert.equal(uiNodes[11].nodeValue, '신규');
  assert.equal(uiNodes[12].nodeValue, '/btw 및 이 턴 이후에 보낸 메시지에 적용됩니다');
  assert.equal(uiNodes[13].nodeValue, '이 턴 이후에 보낸 메시지에 적용됩니다');
});

test('translates Side Panel, Plan, Network Secret, and Environment Variable modal strings & placeholders', () => {
  const ko = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'ko.json'), 'utf8'));
  const patterns = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'patterns.json'), 'utf8'));
  const env = createMockEnv();
  const installAgyKo = loadInstaller();

  const labels = [
    'Floating chat input',
    'Show a floating input bar at the bottom when the side panel is maximized.',
    'You are subscribed to the best Google AI plan.',
    'At least one host is required (comma-separated). Leaving this empty does not allow all hosts.',
    'Your environment gets a fake placeholder value under this name. The proxy swaps in the real secret only on requests to allowed hosts.',
    'Add Environment Variable',
    'Code in the environment can read this value directly. Use Network Secrets for API keys instead.',
    'Key',
  ];

  const textNodes = labels.map((s) => {
    const el = new MockElement('span');
    const txt = new MockText(s);
    el.appendChild(txt);
    env.root.appendChild(el);
    return txt;
  });

  const secretInput = new MockElement('input', { placeholder: 'e.g. Service API Key' });
  const envInput = new MockElement('input', { placeholder: 'e.g. App Environment' });
  const valueTextarea = new MockElement('textarea', {
    placeholder: 'Enter value (hidden after saving; multiline supported)',
  });
  env.root.appendChild(secretInput);
  env.root.appendChild(envInput);
  env.root.appendChild(valueTextarea);

  installAgyKo(env.win, env.doc, {
    strings: ko.strings,
    patterns: patterns.patterns,
  });

  assert.equal(textNodes[0].nodeValue, '플로팅 채팅 입력');
  assert.equal(textNodes[1].nodeValue, '사이드 패널이 최대화되었을 때 하단에 플로팅 입력창을 표시합니다.');
  assert.equal(textNodes[2].nodeValue, '최상위 Google AI 요금제를 구독 중입니다.');
  assert.equal(textNodes[5].nodeValue, '환경 변수 추가');
  assert.equal(textNodes[7].nodeValue, '키');
  assert.equal(secretInput.getAttribute('placeholder'), '예: 서비스 API 키');
  assert.equal(envInput.getAttribute('placeholder'), '예: 앱 환경');
  assert.equal(
    valueTextarea.getAttribute('placeholder'),
    '값을 입력하세요 (저장 후 숨겨짐, 여러 줄 지원)',
  );
});

test('keeps lowercase slash command names literal while translating their descriptions and Title Case headings', () => {
  const ko = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'ko.json'), 'utf8'));
  const patterns = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'patterns.json'), 'utf8'));
  const env = createMockEnv();
  const installAgyKo = loadInstaller();

  const items = [
    'goal',
    'schedule',
    'browser',
    'plan',
    'Plan',
    'Browser',
    'Run until the specified goal is completely finished.',
    'Compact the conversation now (summarize history to free up the context window).',
    'Run an instruction on a recurring schedule or as a one-time timer.',
    'Invoke a browser agent for web tasks.',
    'Plan carefully before executing a task.',
    'Interview me to align on a plan.',
    'Invoke a team of agents to autonomously tackle large projects.',
  ];

  const nodes = items.map((s) => {
    const el = new MockElement('span');
    const txt = new MockText(s);
    el.appendChild(txt);
    env.root.appendChild(el);
    return txt;
  });

  installAgyKo(env.win, env.doc, {
    strings: ko.strings,
    patterns: patterns.patterns,
  });

  assert.equal(nodes[0].nodeValue, 'goal');
  assert.equal(nodes[1].nodeValue, 'schedule');
  assert.equal(nodes[2].nodeValue, 'browser');
  assert.equal(nodes[3].nodeValue, 'plan');
  assert.equal(nodes[4].nodeValue, '계획');
  assert.equal(nodes[5].nodeValue, '브라우저');
  assert.equal(nodes[6].nodeValue, '지정된 목표가 완전히 끝날 때까지 실행합니다.');
  assert.equal(nodes[7].nodeValue, '지금 대화를 압축합니다(이전 기록을 요약해 컨텍스트 창을 확보합니다).');
  assert.equal(nodes[8].nodeValue, '반복 일정 또는 일회성 타이머로 지침을 실행합니다.');
  assert.equal(nodes[9].nodeValue, '웹 작업을 위해 브라우저 에이전트를 호출합니다.');
  assert.equal(nodes[10].nodeValue, '작업을 실행하기 전에 신중하게 계획을 세웁니다.');
  assert.equal(nodes[11].nodeValue, '계획을 조율하기 위해 나에게 질문(인터뷰)합니다.');
  assert.equal(nodes[12].nodeValue, '대규모 프로젝트를 자율적으로 처리할 에이전트 팀을 호출합니다.');
});

test('translates built-in Antigravity skill descriptions (including >400 char entries) and /boost', () => {
  const ko = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'ko.json'), 'utf8'));
  const patterns = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'locales', 'patterns.json'), 'utf8'));
  const env = createMockEnv();
  const installAgyKo = loadInstaller();

  const items = [
    'boost',
    'Invoke the Boost multi-agent orchestrator for complex tasks.',
    'automation',
    'mcp-app-development',
    'plugin',
    'How to manage and create plugins — namespaced bundles of skills, agents, rules, MCP servers and hooks that install, enable and disable as a single unit. Use this skill when the user wants to enable, disable, install or uninstall a plugin, when they want to create a new plugin, or when a new customization should be packaged into a plugin rather than left loose. Also triggered by the /plugin slash command. Don\'t use for the underlying customization system itself — discovery roots, loading priority, or authoring a standalone skill, agent, rule, hook or MCP server outside a plugin; see the customizations guide skill for those.',
  ];

  const nodes = items.map((s) => {
    const el = new MockElement('span');
    const txt = new MockText(s);
    el.appendChild(txt);
    env.root.appendChild(el);
    return txt;
  });

  installAgyKo(env.win, env.doc, {
    strings: ko.strings,
    patterns: patterns.patterns,
  });

  assert.equal(nodes[0].nodeValue, 'boost');
  assert.equal(nodes[1].nodeValue, '복잡한 작업을 위해 Boost 멀티 에이전트 오케스트레이터를 호출합니다.');
  assert.equal(nodes[2].nodeValue, 'automation');
  assert.equal(nodes[3].nodeValue, 'mcp-app-development');
  assert.equal(nodes[4].nodeValue, 'plugin');
  assert.match(nodes[5].nodeValue, /^플러그인\(스킬·에이전트·규칙·MCP 서버·훅 묶음\)/);
});

test('defers auto-install until DOMContentLoaded when injected at document_start', () => {
  const env = createMockEnv({ hasRoot: false });
  env.doc.readyState = 'loading';
  const listeners = new Map();
  env.doc.addEventListener = (type, fn) => {
    listeners.set(type, fn);
  };

  const code = fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'renderer-i18n.js'), 'utf8');
  const context = {
    window: env.win,
    document: env.doc,
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: env.win.MutationObserver,
    __AGY_KO_CONFIG__: {
      strings: { '2d': '2일', 'New Conversation': '새 대화' },
      patterns: [{ pattern: '^(\\d+)d$', flags: '', replace: '$1일' }],
    },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(code, context);

  // Not yet installed before #root exists
  assert.equal(env.win.__agyKo, undefined);
  assert.equal(typeof listeners.get('DOMContentLoaded'), 'function');

  // Simulate HTML parse completing with #root and an untranslated node
  const root = new MockElement('div', { id: 'root' });
  const span = new MockElement('span');
  const txt = new MockText('2d');
  span.appendChild(txt);
  root.appendChild(span);
  env.doc.body.appendChild(root);
  env.doc.getElementById = (id) => (id === 'root' ? root : null);
  env.doc.querySelector = (sel) => (sel === '#root' ? root : null);
  env.doc.readyState = 'interactive';

  listeners.get('DOMContentLoaded')();
  assert.equal(env.win.__AGY_KO_INSTALLED__, true);
  assert.equal(txt.nodeValue, '2일');
});
