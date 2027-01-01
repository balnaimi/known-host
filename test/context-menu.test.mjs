import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  CONTEXT_LABEL_KEYS,
  buildMenuTemplate,
  contextMenuItems,
  menuLabels,
} = require('../electron/context-menu.cjs');

const read = (file) => fs.readFile(file, 'utf8');

async function locales() {
  const [en, ar] = await Promise.all([
    read('public/locales/en.json').then(JSON.parse),
    read('public/locales/ar.json').then(JSON.parse),
  ]);
  return { en, ar };
}

const EDIT_FLAGS = {
  canUndo: true,
  canRedo: false,
  canCut: true,
  canCopy: true,
  canPaste: true,
  canDelete: true,
  canSelectAll: true,
};

test('editable fields get a localized cut, copy, and paste menu', async () => {
  const { en, ar } = await locales();
  const items = contextMenuItems({ isEditable: true, selectionText: 'hello', editFlags: EDIT_FLAGS }, menuLabels({ en, ar }, 'en'));

  assert.deepEqual(
    items.filter((item) => item.action).map((item) => item.action),
    ['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll'],
  );
  assert.equal(items.find((item) => item.action === 'paste').label, en['context.paste']);
  assert.equal(items.find((item) => item.action === 'paste').enabled, true);
  assert.equal(items.find((item) => item.action === 'redo').enabled, false);

  const arabic = contextMenuItems({ isEditable: true, editFlags: EDIT_FLAGS }, menuLabels({ en, ar }, 'ar'));
  assert.equal(arabic.find((item) => item.action === 'copy').label, ar['context.copy']);
  assert.notEqual(ar['context.copy'], en['context.copy']);
});

test('selected read-only text gets a copy menu and blank areas get no menu', async () => {
  const { en, ar } = await locales();
  const labels = menuLabels({ en, ar }, 'en');
  const selected = contextMenuItems({
    isEditable: false,
    selectionText: 'fingerprint',
    editFlags: { canCopy: true, canSelectAll: true },
  }, labels);
  assert.deepEqual(selected.filter((item) => item.action).map((item) => item.action), ['copy']);
  assert.equal(selected[0].label, en['context.copy']);

  assert.deepEqual(contextMenuItems({ isEditable: false, selectionText: '   ', editFlags: {} }, labels), []);
  assert.deepEqual(contextMenuItems(null, labels), []);
});

test('the menu template calls the matching webContents editing methods', async () => {
  const { en } = await locales();
  const items = contextMenuItems({ isEditable: true, editFlags: EDIT_FLAGS }, menuLabels({ en }, 'en'));
  const calls = [];
  const contents = {};
  for (const action of ['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll']) {
    contents[action] = () => calls.push(action);
  }
  const template = buildMenuTemplate(items, contents);
  const paste = template.find((item) => item.label === en['context.paste']);
  assert.ok(paste);
  paste.click();
  assert.deepEqual(calls, ['paste']);
  const redo = template.find((item) => item.label === en['context.redo']);
  assert.equal(redo.enabled, false);

  const trimmed = buildMenuTemplate([
    { type: 'separator' },
    { action: 'copy', label: 'Copy', enabled: true },
    { action: 'missing', label: 'Missing', enabled: true },
    { type: 'separator' },
  ], { copy() {} });
  assert.deepEqual(trimmed.map((item) => item.label), ['Copy']);
});

test('the desktop window registers the context menu and the locale files provide every label', async () => {
  const { en, ar } = await locales();
  const main = await read('electron/main.cjs');
  for (const key of Object.values(CONTEXT_LABEL_KEYS)) {
    assert.equal(typeof en[key], 'string', key);
    assert.equal(typeof ar[key], 'string', key);
  }
  assert.match(main, /require\('\.\/context-menu\.cjs'\)/);
  assert.match(main, /webContents\.on\('context-menu'/);
  assert.match(main, /contextMenuItems\(params, menuLabels\(CONTEXT_LOCALES, language\)\)/);
  assert.match(main, /Menu\.buildFromTemplate\(buildMenuTemplate\(items, mainWindow\.webContents\)\)/);
  assert.match(main, /preferences\.get\('kh-lang'\) === 'ar'/);
});
