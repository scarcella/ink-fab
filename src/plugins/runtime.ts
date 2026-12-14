import { syntaxTree } from '@codemirror/language';
import {
  EditorState,
  Extension,
  Range,
  StateEffect,
  StateField,
  Text,
  Transaction,
} from '@codemirror/state';
import { Prec } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, keymap } from '@codemirror/view';
import { commandsFacet } from './lib/commands';
import type {
  FencedLangRenderer,
  InkFabPlugin,
  NodeRenderer,
  PluginContext,
  ScanRenderer,
} from './types';

const focusEffect = StateEffect.define<boolean>();

const focusField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(focusEffect)) return e.value;
    return value;
  },
});

const focusTracker = EditorView.focusChangeEffect.of((_state, focusing) =>
  focusEffect.of(focusing)
);

const injectedStyles = new Set<string>();
function injectStyleOnce(name: string, css: string) {
  if (injectedStyles.has(name)) return;
  injectedStyles.add(name);
  if (typeof document === 'undefined') return;
  const el = document.createElement('style');
  el.setAttribute('data-inkfab-plugin', name);
  el.textContent = css;
  document.head.appendChild(el);
}

function safely<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[inkfab plugin]', err);
    return null;
  }
}

function indexNodes(plugins: InkFabPlugin[]): Map<string, NodeRenderer[]> {
  const map = new Map<string, NodeRenderer[]>();
  for (const p of plugins) {
    for (const n of p.nodes ?? []) {
      const list = map.get(n.node) ?? [];
      list.push(n);
      map.set(n.node, list);
    }
  }
  return map;
}

type FencedIndex = {
  exact: Map<string, FencedLangRenderer>;
  predicates: FencedLangRenderer[];
};

function indexFenced(plugins: InkFabPlugin[]): FencedIndex {
  const exact = new Map<string, FencedLangRenderer>();
  const predicates: FencedLangRenderer[] = [];
  for (const p of plugins) {
    for (const f of p.fencedLangs ?? []) {
      if (typeof f.lang === 'function') {
        predicates.push(f);
      } else {
        const langs = Array.isArray(f.lang) ? f.lang : [f.lang];
        for (const l of langs) exact.set(l.toLowerCase(), f);
      }
    }
  }
  return { exact, predicates };
}

// Exact langs win over predicates; predicates run in registry order.
function findFenced(idx: FencedIndex, lang: string): FencedLangRenderer | null {
  const hit = idx.exact.get(lang);
  if (hit) return hit;
  for (const f of idx.predicates) {
    if ((f.lang as (l: string) => boolean)(lang)) return f;
  }
  return null;
}

function parseFence(state: EditorState, from: number, to: number) {
  const raw = state.doc.sliceString(from, to);
  const match = raw.match(/^```\s*([A-Za-z0-9_+-]*)\s*\n([\s\S]*?)\n?```\s*$/);
  if (!match) return null;
  return { lang: match[1].toLowerCase(), body: match[2] };
}

function makeContext(
  state: EditorState,
  filePath: string | null,
  codeRanges: Array<[number, number]>
): PluginContext {
  const sel = state.selection.main;
  const focused = state.field(focusField, false) ?? false;
  return {
    state,
    filePath,
    touches: (from, to) => focused && sel.from <= to && sel.to >= from,
    inCode: (pos) => codeRanges.some(([f, t]) => pos >= f && pos < t),
  };
}

// Matches of `pattern` in `text`, with indexes shifted to document positions.
function scanText(pattern: RegExp, text: string, offset: number): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  pattern.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(text))) {
    if (m[0].length === 0) pattern.lastIndex++;
    m.index += offset;
    out.push(m);
  }
  return out;
}

// A multi-line pattern pairs its delimiters across the whole document, so it
// is always matched against all of it (cheap: one regex pass per edit).
const multilineCache = new WeakMap<Text, Map<ScanRenderer, RegExpExecArray[]>>();
function multilineMatches(state: EditorState, scan: ScanRenderer): RegExpExecArray[] {
  let byScan = multilineCache.get(state.doc);
  if (!byScan) multilineCache.set(state.doc, (byScan = new Map()));
  let hit = byScan.get(scan);
  if (!hit) byScan.set(scan, (hit = scanText(scan.pattern, state.doc.toString(), 0)));
  return hit;
}

type Indexes = { nodeIdx: Map<string, NodeRenderer[]>; fencedIdx: FencedIndex };

// Renders decorations for [from, to]. Callers pass whole top-level blocks (or
// the whole document), so every node and scan match in range is complete.
function build(
  state: EditorState,
  plugins: InkFabPlugin[],
  idx: Indexes,
  filePath: string | null,
  from = 0,
  to = state.doc.length
): Range<Decoration>[] {
  const decos: Range<Decoration>[] = [];
  const codeRanges: Array<[number, number]> = [];
  const { nodeIdx, fencedIdx } = idx;
  const tree = syntaxTree(state);

  tree.iterate({
    from,
    to,
    enter: (node) => {
      const { name, from, to } = node;
      if (name === 'InlineCode' || name === 'FencedCode' || name === 'CodeBlock') {
        codeRanges.push([from, to]);
      }
    },
  });

  const ctx = makeContext(state, filePath, codeRanges);

  tree.iterate({
    from,
    to,
    enter: (node) => {
      const { name, from, to } = node;

      if (name === 'FencedCode' && !ctx.touches(from, to)) {
        const parsed = parseFence(state, from, to);
        if (parsed) {
          const handler = findFenced(fencedIdx, parsed.lang);
          if (handler) {
            const widget = safely(() => handler.toWidget(parsed.body, parsed.lang, ctx));
            if (widget) {
              decos.push(
                Decoration.replace({ widget, block: true }).range(from, to)
              );
            }
          }
        }
      }

      const handlers = nodeIdx.get(name);
      if (handlers) {
        for (const h of handlers) {
          const ranges = safely(() => h.render(node.node, ctx));
          if (ranges) decos.push(...ranges);
        }
      }
    },
  });

  const text = state.doc.sliceString(from, to);
  for (const p of plugins) {
    for (const scan of p.scans ?? []) {
      const matches = scan.multiline
        ? multilineMatches(state, scan).filter((m) => m.index >= from && m.index + m[0].length <= to)
        : scanText(scan.pattern, text, from);
      for (const m of matches) {
        if (ctx.inCode(m.index)) continue;
        if (ctx.touches(m.index, m.index + m[0].length)) continue;
        const ranges = safely(() => scan.render(m, ctx));
        if (ranges) decos.push(...ranges);
      }
    }
  }

  return decos;
}

// ---- Incremental updates ---------------------------------------------------
//
// Rebuilding every decoration on every keystroke or caret move costs ~10ms at
// 10k lines. Instead we re-render only the regions a transaction can affect:
// the changed text and the old and new caret (raw markdown is revealed around
// it), each widened to whole top-level blocks in both the old and new syntax
// tree, then to any existing decoration or multi-line match overlapping them
// ($$ math can span blocks). Everything else is mapped through the change.
//
// Some things are document-wide, so a few cases still rebuild everything:
// heading edits (anchor ids are de-duplicated across the document and feed
// the table of contents), `$$` edits (display math pairs its delimiters
// across the document), and background parse progress (newly parsed regions
// need rendering). tests/render.spec.ts checks this against full rebuilds.

type Span = [number, number];
type Tree = ReturnType<typeof syntaxTree>;

const HEADING = /^(ATX|Setext)Heading\d$/;

// Union of [from, to] and the top-level blocks it overlaps (inclusive).
function widenToBlocks(tree: Tree, from: number, to: number): Span {
  let lo = from;
  let hi = to;
  const cursor = tree.cursor();
  if (cursor.firstChild()) {
    do {
      if (cursor.to < from) continue;
      if (cursor.from > to) break;
      lo = Math.min(lo, cursor.from);
      hi = Math.max(hi, cursor.to);
    } while (cursor.nextSibling());
  }
  return [lo, hi];
}

function hasHeading(tree: Tree, from: number, to: number): boolean {
  let found = false;
  tree.iterate({
    from,
    to,
    enter: (n) => {
      if (found) return false;
      if (HEADING.test(n.name)) found = true;
    },
  });
  return found;
}

function mergeSpans(spans: Span[]): Span[] {
  spans.sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1] + 1) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}

function lineSpan(state: EditorState, from: number, to: number): Span {
  return [state.doc.lineAt(from).from, state.doc.lineAt(to).to];
}

/** Regions to re-render, or null when the whole document must be. */
function dirtySpans(
  tr: Transaction,
  mapped: DecorationSet,
  plugins: InkFabPlugin[]
): Span[] | null {
  const before = tr.startState;
  const after = tr.state;
  const oldTree = syntaxTree(before);
  const newTree = syntaxTree(after);
  if (!tr.docChanged && oldTree !== newTree) return null; // parser caught up

  const spans: Span[] = [];
  // A region of the old document: widened in the old tree, mapped forward.
  const fromOld = (from: number, to: number) => {
    const [lo, hi] = widenToBlocks(oldTree, ...lineSpan(before, from, to));
    if (tr.docChanged && hasHeading(oldTree, lo, hi)) return false;
    spans.push([tr.changes.mapPos(lo, -1), tr.changes.mapPos(hi, 1)]);
    return true;
  };

  const oldSel = before.selection.main;
  if (!fromOld(oldSel.from, oldSel.to)) return null;
  spans.push([after.selection.main.from, after.selection.main.to]);

  let global = false;
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (global) return;
    if (!fromOld(fromA, toA)) global = true;
    const [la, ha] = lineSpan(before, fromA, toA);
    const [lb, hb] = lineSpan(after, fromB, toB);
    if (before.doc.sliceString(la, ha).includes('$$')) global = true;
    if (after.doc.sliceString(lb, hb).includes('$$')) global = true;
    spans.push([lb, hb]);
  });
  if (global) return null;

  const multiline = plugins.flatMap((p) => p.scans ?? []).filter((s) => s.multiline);
  const matches = multiline.flatMap((s) => multilineMatches(after, s));

  // Widen to whole blocks of the new tree, then to anything that straddles a
  // span's edge (existing decorations, multi-line matches), until stable.
  let merged = mergeSpans(spans.map(([a, b]) => lineSpan(after, a, b)));
  for (;;) {
    const next = merged.map(([a, b]): Span => {
      let [lo, hi] = widenToBlocks(newTree, a, b);
      if (tr.docChanged) {
        // Blocks as they were: a fence closing elsewhere reshapes neighbours.
        const back = tr.changes.invertedDesc;
        const [ol, oh] = widenToBlocks(oldTree, back.mapPos(lo, -1), back.mapPos(hi, 1));
        if (hasHeading(oldTree, ol, oh)) return [-1, -1];
        lo = Math.min(lo, tr.changes.mapPos(ol, -1));
        hi = Math.max(hi, tr.changes.mapPos(oh, 1));
      }
      mapped.between(lo, hi, (f, t) => {
        lo = Math.min(lo, f);
        hi = Math.max(hi, t);
      });
      for (const m of matches) {
        const end = m.index + m[0].length;
        if (end >= lo && m.index <= hi) {
          lo = Math.min(lo, m.index);
          hi = Math.max(hi, end);
        }
      }
      return lineSpan(after, lo, hi);
    });
    if (next.some((s) => s[0] < 0)) return null;
    const again = mergeSpans(next);
    const stable =
      again.length === merged.length &&
      again.every((s, i) => s[0] === merged[i][0] && s[1] === merged[i][1]);
    merged = again;
    if (stable) break;
  }

  if (tr.docChanged && merged.some(([a, b]) => hasHeading(newTree, a, b))) return null;
  return merged;
}

/** Test hook: decorations present in only one of the two sets (empty = same). */
export function diffDecorations(a: DecorationSet, b: DecorationSet): string[] {
  type D = { from: number; to: number; value: Decoration };
  const list = (s: DecorationSet) => {
    const out: D[] = [];
    s.between(0, 1e12, (from, to, value) => {
      out.push({ from, to, value });
    });
    return out;
  };
  const show = (d: D) => {
    const spec = d.value.spec as { class?: string; widget?: object };
    return `${d.from}-${d.to} ${spec.widget?.constructor.name ?? spec.class ?? '?'}`;
  };
  const missing = (x: D[], y: D[]) =>
    x.filter((d) => !y.some((e) => e.from === d.from && e.to === d.to && e.value.eq(d.value)));
  const x = list(a);
  const y = list(b);
  return [
    ...missing(x, y).map((d) => `extra ${show(d)}`),
    ...missing(y, x).map((d) => `lacking ${show(d)}`),
  ];
}

export function createPluginExtension(
  plugins: InkFabPlugin[],
  filePath: string | null
): Extension {
  plugins.forEach((p) => p.styles && injectStyleOnce(p.name, p.styles));

  const idx: Indexes = { nodeIdx: indexNodes(plugins), fencedIdx: indexFenced(plugins) };
  const full = (s: EditorState) => Decoration.set(build(s, plugins, idx, filePath), true);

  const field = StateField.define<DecorationSet>({
    create: full,
    update: (v, tr) => {
      const focusChanged = tr.effects.some((e) => e.is(focusEffect));
      const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState);
      if (!tr.docChanged && !tr.selection && !focusChanged && !treeChanged) return v;
      let next = v.map(tr.changes);
      const spans = dirtySpans(tr, next, plugins);
      if (!spans) return full(tr.state);
      for (const [from, to] of spans) {
        next = next.update({
          filter: (f, t) => t < from || f > to,
          filterFrom: from,
          filterTo: to,
          add: build(tr.state, plugins, idx, filePath, from, to),
          sort: true,
        });
      }
      return next;
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  // Commands get their key bound here and are published for the / menu.
  // High precedence so they win over the stock keymap (Mod-Enter etc.).
  const commands = plugins.flatMap((p) => p.commands ?? []);
  const bindings = commands
    .filter((c) => c.key)
    .map((c) => ({ key: c.key!, run: (view: EditorView) => safely(() => c.run(view)) ?? false }));

  // Lets tests assert the incremental set matches a from-scratch build.
  (globalThis as { __inkfabDiffDecorations?: (v: EditorView) => string[] })
    .__inkfabDiffDecorations = (v) => {
    const current = v.state.field(field, false);
    return current ? diffDecorations(current, full(v.state)) : [];
  };

  return [
    focusField,
    focusTracker,
    field,
    commandsFacet.of(commands),
    Prec.high(keymap.of(bindings)),
    ...plugins.flatMap((p) => p.extensions ?? []),
  ];
}

export const applyOpenTransforms = (
  content: string,
  filePath: string,
  plugins: InkFabPlugin[]
): string =>
  plugins.reduce(
    (acc, p) => (p.onOpen ? p.onOpen(acc, filePath) : acc),
    content
  );

export const applySaveTransforms = (
  content: string,
  filePath: string,
  plugins: InkFabPlugin[]
): string =>
  plugins.reduce(
    (acc, p) => (p.onSave ? p.onSave(acc, filePath) : acc),
    content
  );
