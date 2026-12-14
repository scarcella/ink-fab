import { WidgetType } from '@codemirror/view';
import type { HLJSApi } from 'highlight.js';
import type { InkFabPlugin } from './types';
import { blockShell } from './lib/block-shell';
import { HLJS_LANGUAGES } from './lib/hljs-languages';

// highlight.js (~1MB) loads the first time a code block is shown, not at
// startup. Until then a block shows as plain monospace text, then colours in.
let hljs: HLJSApi | null = null;
let loading: Promise<HLJSApi> | null = null;
const loadHljs = () =>
  (loading ??= import('highlight.js').then((m) => (hljs = m.default)));

function colour(code: HTMLElement, source: string, lang: string, lib: HLJSApi) {
  try {
    code.innerHTML = lib.highlight(source, { language: lang, ignoreIllegals: true }).value;
  } catch {
    code.textContent = source;
  }
}

// Fenced code in any language highlight.js knows renders as a highlighted
// card when the caret is outside the fence.

class HighlightedCodeWidget extends WidgetType {
  constructor(readonly source: string, readonly lang: string) {
    super();
  }
  eq(other: HighlightedCodeWidget) {
    return other.source === this.source && other.lang === this.lang;
  }
  toDOM() {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-code-block';
    const label = document.createElement('div');
    label.className = 'cm-code-lang';
    label.textContent = this.lang;
    wrapper.appendChild(label);

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.className = `hljs language-${this.lang}`;
    code.textContent = this.source;
    if (hljs) colour(code, this.source, this.lang, hljs);
    else void loadHljs().then((lib) => colour(code, this.source, this.lang, lib));
    pre.appendChild(code);
    wrapper.appendChild(pre);
    return blockShell(wrapper);
  }
  ignoreEvent() {
    return false;
  }
}

export function highlight(): InkFabPlugin {
  return {
    name: 'highlight',
    fencedLangs: [
      {
        // Every name and alias highlight.js knows (js, ts, py…), listed ahead
        // of time so deciding doesn't need the library itself.
        lang: (lang) => HLJS_LANGUAGES.has(lang),
        toWidget: (body, lang) =>
          body.length > 0 ? new HighlightedCodeWidget(body, lang) : null,
      },
    ],
    styles: `
.cm-code-block {
  margin: 0;
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  background: var(--bg-sunken);
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.55;
}
.cm-code-block .cm-code-lang {
  font-family: var(--font-sans);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--fg-muted);
  padding: 6px 14px;
  border-bottom: 1px solid var(--border-soft);
  background: rgba(0, 0, 0, 0.02);
}
.cm-code-block pre {
  margin: 0;
  padding: 12px 14px;
  overflow-x: auto;
}
.cm-code-block code.hljs {
  background: transparent;
  padding: 0;
  font-family: inherit;
  font-size: inherit;
  color: var(--fg);
}
/* Token colors come from the theme's --code-* variables (styles.css) rather
   than a stock highlight.js stylesheet, so all three themes restyle code. */
.cm-code-block :is(.hljs-comment, .hljs-quote) {
  color: var(--code-comment);
  font-style: italic;
}
.cm-code-block :is(.hljs-keyword, .hljs-selector-tag, .hljs-literal, .hljs-doctag, .hljs-operator) {
  color: var(--code-keyword);
}
.cm-code-block :is(.hljs-string, .hljs-regexp, .hljs-addition) {
  color: var(--code-string);
}
.cm-code-block :is(.hljs-number, .hljs-symbol, .hljs-bullet, .hljs-link, .hljs-selector-pseudo) {
  color: var(--code-number);
}
.cm-code-block :is(.hljs-title, .hljs-section, .hljs-name, .hljs-selector-id, .hljs-selector-class) {
  color: var(--code-title);
}
.cm-code-block :is(.hljs-attr, .hljs-attribute, .hljs-variable, .hljs-template-variable, .hljs-type, .hljs-built_in, .hljs-property) {
  color: var(--code-attr);
}
.cm-code-block :is(.hljs-meta, .hljs-deletion) {
  color: var(--code-meta);
}
.cm-code-block .hljs-emphasis { font-style: italic; }
.cm-code-block .hljs-strong { font-weight: 700; }
`,
  };
}
