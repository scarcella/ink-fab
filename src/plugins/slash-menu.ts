import {
  autocompletion,
  completionStatus,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { EditorView, keymap } from '@codemirror/view';
import { Prec, type EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import type { Command, InkFabPlugin } from './types';
import { commandsFacet, formatKey } from './lib/commands';

// Typing `/` at the start of a line or after a space opens a menu of every
// plugin's commands, each with its shortcut, so the menu teaches the keys.
// The `/` is ordinary text the whole time: keep typing and the menu filters,
// and once nothing matches (`/usr/bin`), or on Space or Esc, it closes and
// leaves what you typed. Mid-word slashes (and/or, 1/2, https://), pasted
// text and code never open it.

const CODE_NODES = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'CodeText']);

function inCode(state: EditorState, pos: number) {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (CODE_NODES.has(n.name)) return true;
  }
  return false;
}

// The `/query` ending at pos and the commands it matches, or null.
function slashQuery(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos);
  const m = /(?:^|\s)(\/\w*)$/.exec(state.sliceDoc(line.from, pos));
  if (!m) return null;
  const from = pos - m[1].length;
  if (inCode(state, from)) return null;

  // Match the start of any word in the name or its aliases: "/todo", "/h2".
  const q = ' ' + m[1].slice(1).toLowerCase();
  const commands = state
    .facet(commandsFacet)
    .filter((c) => [c.name, ...(c.aliases ?? [])].some((w) => (' ' + w.toLowerCase()).includes(q)));
  return commands.length ? { from, commands } : null;
}

function runCommand(view: EditorView, command: Command, from: number, to: number) {
  view.dispatch({ changes: { from, to }, userEvent: 'delete.slash' });
  command.run(view);
}

function slashSource(ctx: CompletionContext): CompletionResult | null {
  const hit = slashQuery(ctx.state, ctx.pos);
  if (!hit) return null;
  return {
    from: hit.from,
    filter: false, // we filtered above, aliases included
    options: hit.commands.map((c) => ({
      label: c.name,
      detail: c.key ? formatKey(c.key) : undefined,
      apply: (view: EditorView, _completion: unknown, from: number, to: number) =>
        runCommand(view, c, from, to),
    })),
  };
}

// After each keystroke the menu re-queries, and until that lands it ignores
// Enter, which then falls through as a newline: a quick "/todo⏎" would leave
// "/todo" behind. While that refresh is pending, Enter runs the top match for
// what's typed now, exactly what the refreshed menu would have offered.
const enterWhileRefreshing = Prec.highest(
  keymap.of([
    {
      key: 'Enter',
      run: (view) => {
        if (completionStatus(view.state) !== 'pending') return false;
        const sel = view.state.selection.main;
        if (!sel.empty) return false;
        const hit = slashQuery(view.state, sel.head);
        if (!hit) return false;
        runCommand(view, hit.commands[0], hit.from, sel.head);
        return true;
      },
    },
  ])
);

const menuTheme = EditorView.theme({
  '.cm-tooltip.cm-tooltip-autocomplete': {
    background: 'var(--bg)',
    border: '1px solid var(--border)',
    borderRadius: '6px',
    boxShadow: '0 4px 16px var(--shadow)',
    padding: '4px',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': {
    fontFamily: 'var(--font-sans)',
    fontSize: '13px',
    minWidth: '220px',
    maxHeight: '18em',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
    display: 'flex',
    justifyContent: 'space-between',
    gap: '24px',
    padding: '4px 8px',
    borderRadius: '4px',
    color: 'var(--fg)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    background: 'var(--accent-soft)',
    color: 'var(--fg)',
  },
  '.cm-completionDetail': {
    fontStyle: 'normal',
    color: 'var(--fg-muted)',
    marginLeft: 'auto',
  },
});

export function slashMenu(): InkFabPlugin {
  return {
    name: 'slash-menu',
    extensions: [
      autocompletion({
        override: [slashSource],
        icons: false,
        // The source is synchronous and only filters, so there's nothing to
        // debounce or guard against: a quick "/h2⏎" should make a heading,
        // not a newline (the defaults swallow Enter for 75ms after updates).
        activateOnTypingDelay: 0,
        interactionDelay: 0,
      }),
      enterWhileRefreshing,
      menuTheme,
    ],
  };
}
