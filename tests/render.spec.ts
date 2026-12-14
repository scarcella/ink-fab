import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The editor re-renders only the blocks a change can affect. These tests
// hammer it with random edits and caret moves and check, after every step,
// that the result is identical to rendering the whole document from scratch.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  app = await electron.launch({
    args: [path.join(repoRoot, 'dist-electron/main.js')],
    cwd: repoRoot,
    env: { ...process.env, INKFAB_TEST: '1' },
  });
  page = await app.firstWindow();
  await page.locator('.cm-editor').waitFor({ state: 'visible', timeout: 15_000 });
});

test.afterAll(async () => {
  if (page && !page.isClosed()) await page.evaluate(() => window.inkfab.setDirty(false));
  await app?.close();
});

const DOC = `# Notes

[[toc]]

Some **bold**, *italic*, \`code\` and a [link](https://example.com).
Inline math $a^2 + b^2$ here.

## Tasks

- [ ] open task
- [x] done task
  - nested bullet
1. first
2. second

> a quote
> continues

$$
x = \\frac{1}{2}
$$

\`\`\`js
const a = 1;
\`\`\`

\`\`\`mermaid
graph TD; A-->B;
\`\`\`

| a | b |
|---|---|
| 1 | 2 |

---

Setext heading
--------------

## Tasks

Last paragraph.
`;

// Edits chosen to hit the cases that ripple beyond one block: fences,
// display math, headings (ids and the toc), list and quote markers.
const SNIPPETS = ['a', ' ', '\n', '\n\n', '```', '$$', '$', '# ', '## ', '- ', '- [ ] ', '> ', '---', '|', '*', '`', '[[toc]]', '\n```js\n'];

for (const seed of (process.env.RENDER_SEEDS ?? '1,2,3').split(',').map(Number)) {
  test(`incremental rendering matches a full render (seed ${seed})`, async () => {
    const result = await page.evaluate(
      async ({ doc, snippets, seed }) => {
        const view = (document.querySelector('.cm-content') as any).cmTile.root.view;
        const diff = (globalThis as any).__inkfabDiffDecorations as (v: unknown) => string[];
        let s = seed;
        const rand = (n: number) => {
          s = (s * 1103515245 + 12345) & 0x7fffffff;
          return s % n;
        };
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } });
        view.focus();
        const log: string[] = [];
        for (let step = 0; step < 400; step++) {
          const len = view.state.doc.length;
          const at = rand(len + 1);
          const kind = rand(6);
          let desc: string;
          if (kind === 5 && rand(4) === 0) {
            // Losing focus re-renders whatever the caret was revealing.
            desc = view.hasFocus ? 'blur' : 'focus';
            if (view.hasFocus) view.contentDOM.blur();
            else view.focus();
            await new Promise((r) => setTimeout(r, 0));
          } else if (kind === 0 || kind === 5) {
            desc = `move ${at}`;
            view.dispatch({ selection: { anchor: at } });
          } else if (kind === 1 && len > 0) {
            const to = Math.min(len, at + rand(12));
            desc = `delete ${at}-${to}`;
            view.dispatch({ changes: { from: at, to }, selection: { anchor: at } });
          } else if (kind === 2) {
            const to = Math.min(len, at + rand(40));
            desc = `select ${at}-${to}`;
            view.dispatch({ selection: { anchor: at, head: to } });
          } else {
            const text = snippets[rand(snippets.length)];
            desc = `insert ${JSON.stringify(text)} at ${at}`;
            view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
          }
          log.push(desc);
          const d = diff(view);
          if (d.length) return { ok: false, step, diff: d.slice(0, 8), log: log.slice(-4), doc: view.state.doc.toString() };
        }
        return { ok: true };
      },
      { doc: DOC, snippets: SNIPPETS, seed }
    );
    expect(result, JSON.stringify(result, null, 2)).toEqual({ ok: true });
  });
}

test('the code-colouring language list matches highlight.js', async () => {
  const { default: hljs } = await import('highlight.js');
  const { HLJS_LANGUAGES } = await import('../src/plugins/lib/hljs-languages');
  const known = new Set<string>();
  for (const name of hljs.listLanguages()) {
    known.add(name.toLowerCase());
    for (const alias of hljs.getLanguage(name)?.aliases ?? []) known.add(alias.toLowerCase());
  }
  // If this fails after upgrading highlight.js: node scripts/hljs-languages.mjs
  expect([...HLJS_LANGUAGES].sort()).toEqual([...known].sort());
});
