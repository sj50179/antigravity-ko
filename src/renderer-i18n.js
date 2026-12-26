/**
 * agy-ko Runtime DOM i18n Engine
 *
 * React-safe:
 * - Never calls innerHTML, insertBefore, appendChild (except transient toggle toast),
 *   or removeChild on application nodes.
 * - Only updates Text.prototype.nodeValue and safe UI attributes in-place.
 * - Uses WeakMap caches to avoid MutationObserver loops and enable live EN <-> KO toggle.
 */
function installAgyKo(win, doc, config) {
  const cfg = config || {};
  if (!cfg.skipHostGuard) {
    const host = win.location && win.location.hostname;
    const isLocalHost = host === '127.0.0.1' || host === 'localhost';
    const hasRoot = typeof doc.getElementById === 'function' && Boolean(doc.getElementById('root'));
    if (!isLocalHost || !hasRoot) {
      return null;
    }
  }

  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'SVG',
    'MATH',
    'CANVAS',
    'PRE',
    'CODE',
    'KBD',
    'SAMP',
    'VAR',
    'TEXTAREA',
    'INPUT',
    'IFRAME',
    'WEBVIEW',
    'OBJECT',
    'EMBED',
  ]);

  const HARD_PROTECTED_SELECTOR = [
    '[data-agy-ko-toast="1"]',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[data-lexical-editor]',
    '.xterm',
    '.xterm-rows',
    '.monaco-editor',
    '.cm-editor',
    '.ProseMirror',
    'pre',
    'code',
  ].join(', ');

  const CONTENT_PROTECTED_SELECTOR = [
    '[data-testid="user-message-bubble"]',
    '[data-testid="agent-message-bubble"]',
    '[data-testid="teammate-message-bubble"]',
    '[data-testid="live-user-turn"]',
    '[data-testid="agent-response"]',
    '[data-testid="artifact-view"]',
    '[data-testid="standalone-terminal-view"]',
    '[data-testid="code-gutter"]',
    '[data-testid="code-gutter-diff"]',
    '[data-testid="tab-file-tree-sidebar"]',
  ].join(', ');

  const CHROME_OVERRIDE_SELECTOR = [
    'button',
    '[role="menuitem"]',
    '[role="tab"]',
    '[data-testid$="-button"]',
    '[data-testid$="-btn"]',
    '[data-testid$="-menu"]',
    '[data-testid$="-header"]',
    '[data-testid$="-toolbar"]',
    '[data-testid$="-actions"]',
    '[data-testid$="-footer"]',
    '[data-testid="file-tree-filter-empty"]',
    '[data-lexical-placeholder="true"]',
  ].join(', ');

  const TRANSLATABLE_ATTRS = [
    'placeholder',
    'title',
    'aria-label',
    'data-tooltip',
    'data-placeholder',
    'alt',
  ];

  // If already installed in this window, hot-reload dictionary and return controller.
  if (win.__agyKo && typeof win.__agyKo.setDictionary === 'function') {
    win.__agyKo.setDictionary(cfg.strings || {}, cfg.patterns || [], {
      collectMissing: Boolean(cfg.collectMissing),
    });
    return win.__agyKo;
  }

  let exactMap = new Map();
  let lowerMap = new Map();
  let compiledPatterns = [];
  let collectMissing = Boolean(cfg.collectMissing);
  let enabled = cfg.enabled !== false;

  const textMap = new WeakMap();
  const attrMap = new WeakMap();
  const missingSet = new Set();
  const stats = {
    translatedTextNodes: 0,
    translatedAttrs: 0,
    reloads: 0,
  };

  let originalTitle = doc.title || '';
  let observer = null;
  let scheduledFlush = false;
  const pendingRoots = new Set();
  const pendingTextNodes = new Set();
  const pendingAttrElements = new Set();

  function loadDictionary(stringsObj, patternsArr, opts) {
    const nextMap = new Map();
    const nextLowerMap = new Map();
    if (stringsObj && typeof stringsObj === 'object') {
      const keys = Object.keys(stringsObj);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = stringsObj[k];
        if (typeof v === 'string' && v.trim().length > 0) {
          nextMap.set(k, v);
          if (k.length >= 3 && !(k.length <= 4 && /^[A-Z0-9]+$/.test(k))) {
            const lk = k.toLowerCase();
            if (!nextLowerMap.has(lk)) {
              nextLowerMap.set(lk, v);
            }
          }
        }
      }
    }
    const nextPatterns = [];
    if (Array.isArray(patternsArr)) {
      for (let i = 0; i < patternsArr.length; i++) {
        const item = patternsArr[i];
        if (item && typeof item.pattern === 'string' && typeof item.replace === 'string') {
          try {
            nextPatterns.push({
              rx: new RegExp(item.pattern, item.flags || ''),
              replace: item.replace,
            });
          } catch {
            // Ignore invalid pattern entries gracefully.
          }
        }
      }
    }
    exactMap = nextMap;
    lowerMap = nextLowerMap;
    compiledPatterns = nextPatterns;
    if (opts && typeof opts.collectMissing === 'boolean') {
      collectMissing = opts.collectMissing;
    }
  }

  loadDictionary(cfg.strings || {}, cfg.patterns || []);

  function isSkippableCore(core) {
    if (!core || core.length > 800) return true;
    if (/[\uAC00-\uD7A3]/.test(core)) return true;
    if (!/[A-Za-z]/.test(core)) return true;
    if (/^([a-z][a-z0-9+.-]*:\/\/|\/|~\/|\.\.?\/)/i.test(core)) return true;
    return false;
  }

  function lookupDictionary(text) {
    const exact = exactMap.get(text);
    if (exact !== undefined) return exact;
    // Skip case-insensitive fallback for single all-lowercase identifiers/slash commands
    // (e.g. "goal", "schedule", "browser", "plan") so /command names stay literal.
    if (/^[a-z][a-z0-9_-]*$/.test(text)) {
      return null;
    }
    if (text.length >= 3 && !(text.length <= 4 && /^[A-Z0-9]+$/.test(text))) {
      const lowered = lowerMap.get(text.toLowerCase());
      if (lowered !== undefined) return lowered;
    }
    return null;
  }

  function translateCore(core, recordMissing) {
    if (isSkippableCore(core)) return null;

    const direct = lookupDictionary(core);
    if (direct !== null) {
      return direct;
    }

    if (core.length <= 160) {
      for (let i = 0; i < compiledPatterns.length; i++) {
        const p = compiledPatterns[i];
        if (p.rx.test(core)) {
          return core.replace(p.rx, p.replace);
        }
      }

      const shortcutMatch = core.match(
        /^(.+?)\s+((?:[⌘⌃⌥⇧↵↩⏎⇥⌫⌦⎋↑↓←→]+[^\s]*|(?:Cmd|Ctrl|Alt|Opt|Shift)\+[^\s]+|\((?:[⌘⌃⌥⇧↵↩⏎⇥⌫⌦⎋]+|(?:Cmd|Ctrl|Alt|Opt|Shift|Enter|Esc|Tab)[^)]*)\)))$/,
      );
      if (shortcutMatch) {
        const label = lookupDictionary(shortcutMatch[1]);
        if (label !== null) {
          return label + ' ' + shortcutMatch[2];
        }
      }
    }

    if (recordMissing && collectMissing && core.length >= 2 && core.length <= 140 && /[A-Za-z]{2,}/.test(core)) {
      missingSet.add(core);
    }
    return null;
  }

  function translateWithWhitespace(raw, recordMissing) {
    if (typeof raw !== 'string' || raw.length === 0) return null;
    const m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m || !m[2]) return null;
    const translated = translateCore(m[2], recordMissing);
    if (translated === null) return null;
    return m[1] + translated + m[3];
  }

  function closestMatch(el, selector) {
    if (!el || typeof el.closest !== 'function') return null;
    return el.closest(selector);
  }

  function isTextNodeProtected(textNode) {
    const parent = textNode && textNode.parentElement;
    if (!parent) return true;
    if (SKIP_TAGS.has(parent.tagName)) return true;
    if (
      closestMatch(parent, '[data-lexical-placeholder="true"]') &&
      !closestMatch(parent, 'pre, code, .xterm, .monaco-editor, .cm-editor')
    ) {
      return false;
    }
    if (closestMatch(parent, HARD_PROTECTED_SELECTOR)) return true;

    const contentAncestor = closestMatch(parent, CONTENT_PROTECTED_SELECTOR);
    if (!contentAncestor) return false;

    const chromeEl = closestMatch(parent, CHROME_OVERRIDE_SELECTOR);
    if (
      chromeEl &&
      chromeEl !== contentAncestor &&
      typeof contentAncestor.contains === 'function' &&
      contentAncestor.contains(chromeEl)
    ) {
      return false;
    }
    return true;
  }

  function isElementAttrProtected(el) {
    if (!el || !el.tagName) return true;
    const tag = el.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG' || tag === 'PATH' || tag === 'IFRAME' || tag === 'WEBVIEW') {
      return true;
    }
    if (closestMatch(el, HARD_PROTECTED_SELECTOR)) return true;
    return false;
  }

  function applyTextNode(textNode, forceRecompute) {
    if (!textNode || textNode.nodeType !== 3) return;
    if (isTextNodeProtected(textNode)) return;

    const current = textNode.nodeValue || '';
    let entry = textMap.get(textNode);

    if (!enabled) {
      if (entry && current === entry.ko) {
        if (textNode.nodeValue !== entry.en) {
          textNode.nodeValue = entry.en;
        }
      } else if (entry && current !== entry.en) {
        // React updated text while disabled
        const nextKo = translateWithWhitespace(current, collectMissing);
        if (nextKo !== null) {
          textMap.set(textNode, { en: current, ko: nextKo });
        } else {
          textMap.delete(textNode);
        }
      }
      return;
    }

    if (entry && !forceRecompute && current === entry.ko) {
      return;
    }

    const sourceEn = entry && (current === entry.ko || current === entry.en) ? entry.en : current;
    const ko = translateWithWhitespace(sourceEn, true);
    if (ko === null) {
      if (entry && current === entry.ko && sourceEn !== current) {
        textNode.nodeValue = sourceEn;
      }
      textMap.delete(textNode);
      return;
    }

    if (!entry) {
      stats.translatedTextNodes++;
    }
    textMap.set(textNode, { en: sourceEn, ko: ko });
    if (textNode.nodeValue !== ko) {
      textNode.nodeValue = ko;
    }
  }

  function applyElementAttrs(el, forceRecompute) {
    if (!el || el.nodeType !== 1 || isElementAttrProtected(el)) return;

    let map = attrMap.get(el);
    for (let i = 0; i < TRANSLATABLE_ATTRS.length; i++) {
      const attr = TRANSLATABLE_ATTRS[i];
      if (typeof el.hasAttribute === 'function' && !el.hasAttribute(attr)) {
        if (map && map[attr]) delete map[attr];
        continue;
      }
      const current = typeof el.getAttribute === 'function' ? el.getAttribute(attr) : null;
      if (current === null || current === '') continue;

      const entry = map && map[attr];

      if (!enabled) {
        if (entry && current === entry.ko) {
          if (current !== entry.en) {
            el.setAttribute(attr, entry.en);
          }
        } else if (entry && current !== entry.en) {
          const nextKo = translateWithWhitespace(current, collectMissing);
          if (nextKo !== null) {
            map[attr] = { en: current, ko: nextKo };
          } else {
            delete map[attr];
          }
        }
        continue;
      }

      if (entry && !forceRecompute && current === entry.ko) {
        continue;
      }

      const sourceEn = entry && (current === entry.ko || current === entry.en) ? entry.en : current;
      const ko = translateWithWhitespace(sourceEn, true);
      if (ko === null) {
        if (entry && current === entry.ko && sourceEn !== current) {
          el.setAttribute(attr, sourceEn);
        }
        if (map) delete map[attr];
        continue;
      }

      if (!map) {
        map = {};
        attrMap.set(el, map);
      }
      if (!entry) {
        stats.translatedAttrs++;
      }
      map[attr] = { en: sourceEn, ko: ko };
      if (current !== ko) {
        el.setAttribute(attr, ko);
      }
    }
  }

  function walkSubtree(root, forceRecompute) {
    if (!root) return;

    if (root.nodeType === 3) {
      applyTextNode(root, forceRecompute);
      return;
    }

    if (root.nodeType !== 1 && root.nodeType !== 11 && root.nodeType !== 9) {
      return;
    }

    if (root.nodeType === 1) {
      if (SKIP_TAGS.has(root.tagName)) {
        if (root.tagName === 'INPUT' || root.tagName === 'TEXTAREA') {
          applyElementAttrs(root, forceRecompute);
        }
        return;
      }
      applyElementAttrs(root, forceRecompute);
    }

    if (typeof doc.createTreeWalker === 'function') {
      const SHOW_ELEMENT_AND_TEXT = 1 | 4;
      const walker = doc.createTreeWalker(root, SHOW_ELEMENT_AND_TEXT, null);
      let node = walker.nextNode();
      while (node) {
        if (node.nodeType === 1) {
          applyElementAttrs(node, forceRecompute);
        } else if (node.nodeType === 3) {
          applyTextNode(node, forceRecompute);
        }
        node = walker.nextNode();
      }
      return;
    }

    // Minimal fallback traversal for mock DOMs without TreeWalker
    const children = root.childNodes || [];
    for (let i = 0; i < children.length; i++) {
      walkSubtree(children[i], forceRecompute);
    }
  }

  function applyDocumentMeta() {
    if (doc.documentElement) {
      if (typeof doc.documentElement.setAttribute === 'function') {
        doc.documentElement.setAttribute('lang', enabled ? 'ko' : 'en');
      } else {
        doc.documentElement.lang = enabled ? 'ko' : 'en';
      }
    }
    if (typeof doc.title === 'string' && doc.title.length > 0) {
      if (!originalTitle || (doc.title !== originalTitle && !/[\uAC00-\uD7A3]/.test(doc.title))) {
        originalTitle = doc.title;
      }
      if (enabled) {
        const nextTitle = translateWithWhitespace(originalTitle, false);
        if (nextTitle !== null && doc.title !== nextTitle) {
          doc.title = nextTitle;
        }
      } else if (originalTitle && doc.title !== originalTitle) {
        doc.title = originalTitle;
      }
    }
  }

  function translateAll(forceRecompute) {
    applyDocumentMeta();
    const root = doc.body || doc.documentElement;
    if (root) {
      walkSubtree(root, Boolean(forceRecompute));
    }
  }

  function flushPending() {
    scheduledFlush = false;
    const roots = Array.from(pendingRoots);
    const texts = Array.from(pendingTextNodes);
    const attrs = Array.from(pendingAttrElements);
    pendingRoots.clear();
    pendingTextNodes.clear();
    pendingAttrElements.clear();

    for (let i = 0; i < roots.length; i++) {
      walkSubtree(roots[i], false);
    }
    for (let i = 0; i < texts.length; i++) {
      applyTextNode(texts[i], false);
    }
    for (let i = 0; i < attrs.length; i++) {
      applyElementAttrs(attrs[i], false);
    }
  }

  function scheduleFlush() {
    if (scheduledFlush) return;
    scheduledFlush = true;
    const raf = typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame : null;
    if (raf) {
      raf(flushPending);
    } else if (typeof queueMicrotask === 'function') {
      queueMicrotask(flushPending);
    } else {
      setTimeout(flushPending, 0);
    }
  }

  function startObserver() {
    const target = doc.body || doc.documentElement;
    if (!target || typeof win.MutationObserver !== 'function') return;

    observer = new win.MutationObserver((mutations) => {
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.type === 'childList') {
          for (let j = 0; j < m.addedNodes.length; j++) {
            const added = m.addedNodes[j];
            if (added.nodeType === 1 && added.getAttribute && added.getAttribute('data-agy-ko-toast') === '1') {
              continue;
            }
            if (added.nodeType === 3) {
              pendingTextNodes.add(added);
            } else if (added.nodeType === 1) {
              pendingRoots.add(added);
            }
          }
        } else if (m.type === 'characterData') {
          if (m.target && m.target.nodeType === 3) {
            pendingTextNodes.add(m.target);
          }
        } else if (m.type === 'attributes') {
          if (m.target && m.target.nodeType === 1) {
            pendingAttrElements.add(m.target);
          }
        }
      }
      if (pendingRoots.size > 0 || pendingTextNodes.size > 0 || pendingAttrElements.size > 0) {
        scheduleFlush();
      }
    });

    observer.observe(target, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: TRANSLATABLE_ATTRS,
    });
  }

  function showToast(message) {
    if (!doc.body || typeof doc.createElement !== 'function') return;
    try {
      const existing = doc.querySelector && doc.querySelector('[data-agy-ko-toast="1"]');
      if (existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
      }
      const el = doc.createElement('div');
      el.setAttribute('data-agy-ko-toast', '1');
      el.textContent = message;
      el.style.cssText = [
        'position:fixed',
        'right:16px',
        'bottom:16px',
        'z-index:2147483647',
        'padding:8px 14px',
        'border-radius:8px',
        'background:rgba(24,24,27,0.92)',
        'color:#fafafa',
        'font-size:12px',
        'font-weight:500',
        'box-shadow:0 4px 16px rgba(0,0,0,0.28)',
        'pointer-events:none',
        'transition:opacity 180ms ease',
      ].join(';');
      doc.body.appendChild(el);
      setTimeout(() => {
        if (el.parentNode) {
          el.parentNode.removeChild(el);
        }
      }, 1600);
    } catch {
      // Non-fatal in minimal environments
    }
  }

  function bindShortcut() {
    if (typeof win.addEventListener !== 'function') return;
    win.addEventListener('keydown', (e) => {
      const isK = e.code === 'KeyK' || (typeof e.key === 'string' && e.key.toLowerCase() === 'k');
      if (!isK) return;
      const isMacShortcut = e.metaKey && e.altKey && e.shiftKey && !e.ctrlKey;
      const isOtherShortcut = e.ctrlKey && e.altKey && e.shiftKey && !e.metaKey;
      if (isMacShortcut || isOtherShortcut) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        controller.toggle();
        showToast(controller.enabled ? '한국어 패치: 켜짐' : '한국어 패치: 꺼짐 (English)');
      }
    });
  }

  const controller = {
    version: cfg.version || '0.1.0',
    get enabled() {
      return enabled;
    },
    enable() {
      if (enabled) return;
      enabled = true;
      translateAll(false);
    },
    disable() {
      if (!enabled) return;
      enabled = false;
      translateAll(false);
    },
    toggle() {
      if (enabled) {
        this.disable();
      } else {
        this.enable();
      }
      return enabled;
    },
    setDictionary(nextStrings, nextPatterns, opts) {
      loadDictionary(nextStrings, nextPatterns, opts);
      stats.reloads++;
      translateAll(true);
    },
    getStats() {
      return {
        enabled,
        dictionarySize: exactMap.size,
        patternCount: compiledPatterns.length,
        translatedTextNodes: stats.translatedTextNodes,
        translatedAttrs: stats.translatedAttrs,
        reloads: stats.reloads,
        missingCount: missingSet.size,
      };
    },
    dumpMissing() {
      return Array.from(missingSet).sort();
    },
    destroy() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      this.disable();
      delete win.__agyKo;
    },
  };

  win.__agyKo = controller;
  win.__AGY_KO_INSTALLED__ = true;
  translateAll(false);
  startObserver();
  bindShortcut();

  return controller;
}

if (typeof globalThis !== 'undefined' && globalThis.__AGY_KO_NODE_TEST__) {
  globalThis.__AGY_KO_INSTALL__ = installAgyKo;
} else if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const runInstall = () =>
    installAgyKo(
      window,
      document,
      typeof __AGY_KO_CONFIG__ !== 'undefined' ? __AGY_KO_CONFIG__ : {},
    );
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', runInstall, { once: true });
  } else {
    runInstall();
  }
}
