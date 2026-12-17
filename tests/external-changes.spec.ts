import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Notes change underneath the app: iCloud Drive syncing an edit from the
// phone, git, another editor. Clean tabs follow the disk; tabs with unsaved
// edits keep them and ask, and a save never silently overwrites.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let app: ElectronApplication;
let page: Page;
let dir: string;
let note: string;

const send = (channel: string, arg?: string) =>
  app.evaluate(
    ({ BrowserWindow }, [c, a]) => BrowserWindow.getAllWindows()[0]?.webContents.send(c!, a),
    [channel, arg]
  );

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'inkfab-sync-'));
  note = path.join(dir, 'note.md');
  await writeFile(note, 'first line\n\nsecond line\n');
  app = await electron.launch({
    args: [path.join(repoRoot, 'dist-electron/main.js')],
    cwd: repoRoot,
    env: { ...process.env, INKFAB_TEST: '1' },
  });
  page = await app.firstWindow();
  await page.locator('.cm-editor').waitFor({ state: 'visible', timeout: 15_000 });
  await send('folder:opened', dir);
  await page.locator('.sidebar-file', { hasText: 'note' }).click();
  await expect(page.locator('.tab.active .title')).toHaveText('note.md');
});

test.afterAll(async () => {
  if (page && !page.isClosed()) await page.evaluate(() => window.inkfab.setDirty(false));
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

test('a note without unsaved edits follows changes made elsewhere', async () => {
  await writeFile(note, 'first line\n\nsecond line\n\nadded on the phone\n');
  await expect(page.locator('.cm-content')).toContainText('added on the phone');
  await expect(page.locator('.tab.active .dot')).toHaveCount(0);
});

test('unsaved edits are kept, and saving never overwrites the other version', async () => {
  await page.locator('.cm-content').click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.insertText('typed on the mac');
  await expect(page.locator('.tab.active .dot')).toHaveCount(1);

  await writeFile(note, 'first line\n\nedited on the phone\n');
  const bar = page.locator('.conflict-bar');
  await expect(bar).toBeVisible();
  await expect(page.locator('.cm-content')).toContainText('typed on the mac');

  // Saving while unresolved leaves the other version alone.
  await send('menu:save');
  await expect(bar).toBeVisible();
  expect(await readFile(note, 'utf-8')).toBe('first line\n\nedited on the phone\n');

  // Keep mine: the next save writes this version, deliberately.
  await bar.getByRole('button', { name: 'Keep mine' }).click();
  await expect(bar).toBeHidden();
  await send('menu:save');
  await expect.poll(() => readFile(note, 'utf-8')).toContain('typed on the mac');
  await expect(page.locator('.tab.active .dot')).toHaveCount(0);
});

test('choosing the other version replaces the unsaved edits', async () => {
  await page.locator('.cm-content').click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.insertText(' and more');
  await writeFile(note, 'the phone wins\n');
  const bar = page.locator('.conflict-bar');
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Use the other version' }).click();
  await expect(bar).toBeHidden();
  await expect(page.locator('.cm-content')).toHaveText('the phone wins');
  await expect(page.locator('.tab.active .dot')).toHaveCount(0);
});
