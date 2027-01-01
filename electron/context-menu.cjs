'use strict';

/**
 * Native context-menu model for editable text and selected copyable text.
 *
 * Electron does not show a context menu by default, so the window builds one
 * from the webContents context-menu event. Keeping the item list pure makes it
 * straightforward to test and to localize.
 */

const EDIT_ACTIONS = [
  ['undo', 'canUndo', 'context.undo'],
  ['redo', 'canRedo', 'context.redo'],
  ['cut', 'canCut', 'context.cut'],
  ['copy', 'canCopy', 'context.copy'],
  ['paste', 'canPaste', 'context.paste'],
  ['delete', 'canDelete', 'context.delete'],
  ['selectAll', 'canSelectAll', 'context.selectAll'],
];

const LABEL_KEYS = Object.fromEntries(EDIT_ACTIONS.map(([action, , key]) => [action, key]));
const FLAG_NAMES = Object.fromEntries(EDIT_ACTIONS.map(([action, flag]) => [action, flag]));

function menuLabels(locales, language) {
  const selected = (locales && (locales[language] || locales.en)) || {};
  const fallback = (locales && locales.en) || {};
  return (key) => {
    if (typeof selected[key] === 'string' && selected[key]) return selected[key];
    if (typeof fallback[key] === 'string' && fallback[key]) return fallback[key];
    return key;
  };
}

function actionItem(action, flags, labelFor) {
  return {
    action,
    label: labelFor(LABEL_KEYS[action]),
    enabled: Boolean(flags[FLAG_NAMES[action]]),
  };
}

function contextMenuItems(params, labelFor) {
  const label = typeof labelFor === 'function' ? labelFor : (key) => key;
  const flags = (params && params.editFlags) || {};
  const items = [];

  if (params && params.isEditable) {
    items.push(
      actionItem('undo', flags, label),
      actionItem('redo', flags, label),
      { type: 'separator' },
      actionItem('cut', flags, label),
      actionItem('copy', flags, label),
      actionItem('paste', flags, label),
      actionItem('delete', flags, label),
      { type: 'separator' },
      actionItem('selectAll', flags, label),
    );
  } else if (params && String(params.selectionText || '').trim()) {
    items.push(actionItem('copy', flags, label));
  }

  return items;
}

function buildMenuTemplate(items, contents) {
  const template = [];
  for (const item of items || []) {
    if (item && item.type === 'separator') {
      if (template.length && template[template.length - 1].type !== 'separator') {
        template.push({ type: 'separator' });
      }
      continue;
    }
    if (!item || typeof contents[item.action] !== 'function') continue;
    template.push({
      label: item.label,
      enabled: Boolean(item.enabled),
      click: () => contents[item.action](),
    });
  }
  while (template.length && template[template.length - 1].type === 'separator') template.pop();
  return template;
}

module.exports = {
  CONTEXT_LABEL_KEYS: LABEL_KEYS,
  buildMenuTemplate,
  contextMenuItems,
  menuLabels,
};
