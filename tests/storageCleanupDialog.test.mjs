import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>');
for (const name of ['window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node']) {
  globalThis[name] = name === 'window' ? dom.window : dom.window[name];
}
const Vue = await import('vue');
const Storage = await import('../src/utils/storageCleanup.js');
const { createApp, nextTick } = Vue;
const source = readFileSync(new URL('../src/components/StorageCleanupDialogHost.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'storage-cleanup-dom-test' });
const template = compileTemplate({
  source: descriptor.template.content, filename: 'StorageCleanupDialogHost.vue', id: 'storage-cleanup-dom-test',
  compilerOptions: { bindingMetadata: script.bindings },
});
assert.deepEqual(template.errors, []);
function importsToBindings(code) {
  return code.replace(/import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?/g, (whole, names, module) => {
    const binding = module === 'vue' ? 'Vue' : module === '@tauri-apps/api/core' ? 'Api' : 'Storage';
    return `const {${names.replace(/\bas\b/g, ':')}} = ${binding};`;
  });
}
const compiled = `${importsToBindings(template.code).replace('export function render', 'function render')}
${importsToBindings(script.content).replace('export default', 'const Component =')}
Component.render = render; Component;`;
const GB = 1024 ** 3;
const space = { storagePath: '/mock/aicut', totalBytes: 500 * GB, availableBytes: 10 * GB, thresholdBytes: 20 * GB, lowSpace: true };
const project = { kind: 'project', id: '26-3', name: '最旧工程', path: '/mock/project/26-3', sizeBytes: 2 * GB, modifiedAtMs: 1000, referencedBy: [] };
const templateItem = { kind: 'template', id: '26', name: '最旧模板', path: '/mock/template/26', sizeBytes: GB, modifiedAtMs: 900, referencedBy: [{ kind: 'project', id: '26-3', name: '最旧工程' }] };
const snapshot = { space, projects: [project], templates: [templateItem], warnings: [] };
const clone = (value) => JSON.parse(JSON.stringify(value));
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
async function flush() { await new Promise((resolve) => setImmediate(resolve)); await nextTick(); }

async function mount({ native = true, check = async () => clone(space), list = async () => clone(snapshot), deletion } = {}) {
  if (native) window.__TAURI_INTERNALS__ = {};
  else delete window.__TAURI_INTERNALS__;
  const calls = [];
  const events = [];
  const component = runInNewContext(compiled, {
    Vue, Storage, window, document, console,
    Api: { invoke: async (name, args) => {
      calls.push([name, args && JSON.parse(JSON.stringify(args))]);
      if (name === 'check_storage_space') return check();
      if (name === 'list_storage_cleanup_items') return list();
      if (name === 'delete_storage_cleanup_items') return deletion(args);
      assert.fail(`unexpected local command: ${name}`);
    } },
  });
  const previousFocus = document.createElement('button');
  previousFocus.textContent = '外部按钮';
  document.body.appendChild(previousFocus);
  previousFocus.focus();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const app = createApp(component, {
    onReady: () => events.push(['ready']),
    'onBusy-change': (value) => events.push(['busy-change', value]),
    onCleaned: (value) => events.push(['cleaned', value]),
  });
  const vm = app.mount(container);
  await flush();
  return {
    calls, events, vm, app, container, previousFocus,
    dialog: () => document.querySelector('.storage-cleanup-dialog'),
    button: (text) => [...document.querySelectorAll('.storage-cleanup-dialog button')].find((button) => button.textContent.trim() === text),
    checkbox: (name) => document.querySelector(`input[aria-label="${name}"]`),
    async cleanup() { app.unmount(); container.remove(); previousFocus.remove(); await nextTick(); },
  };
}
function changeCheckbox(input, checked) {
  input.checked = checked;
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
}
function key(target, key, shiftKey = false) {
  const event = new dom.window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

test('the real dialog starts without login, checks once, renders both local lists and keeps startup gated until close', async () => {
  const ui = await mount();
  try {
    const dialog = ui.dialog();
    assert.ok(dialog);
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.match(dialog.textContent, /清理本地存储/);
    assert.match(dialog.textContent, /当前可用\s*10\.0 GB/);
    assert.match(dialog.textContent, /最旧工程/);
    assert.match(dialog.textContent, /最旧模板/);
    assert.doesNotMatch(dialog.textContent, /最近使用：|未使用过/);
    assert.doesNotMatch(dialog.textContent, /引用：/);
    assert.doesNotMatch(dialog.textContent, /仅清理本地文件，不操作云端数据。/);
    assert.doesNotMatch(dialog.textContent, /未使用 \/ 最久未使用的排在前面|按修改时间从旧到新/);
    assert.equal(dialog.querySelector('.cleanup-list-heading small'), null);
    assert.equal(dialog.querySelector('.cleanup-references'), null);
    assert.deepEqual(ui.events, []);
    assert.equal(document.activeElement, dialog.querySelector('.cleanup-close'));
    assert.equal(document.body.style.overflow, 'hidden');
    ui.vm.$forceUpdate();
    await flush();
    assert.equal(ui.calls.filter(([name]) => name === 'check_storage_space').length, 1);
    ui.button('关闭').click();
    await flush();
    assert.equal(ui.dialog(), null);
    assert.deepEqual(ui.events, [['ready']]);
    assert.equal(document.activeElement, ui.previousFocus);
    assert.equal(document.body.style.overflow, '');
  } finally { await ui.cleanup(); }
});

test('the cleanup dialog does not expose the native storage location in text or title attributes', async () => {
  const nativeSpace = { ...space, storagePath: '/private/native-storage/hidden-check-root' };
  const ui = await mount({
    check: async () => clone(nativeSpace),
    list: async () => ({ ...clone(snapshot), space: clone(nativeSpace) }),
  });
  try {
    const dialog = ui.dialog();
    assert.ok(dialog);
    assert.equal(dialog.querySelector('.cleanup-path'), null);
    assert.equal(dialog.textContent.includes('存储位置'), false);
    assert.equal(dialog.textContent.includes(nativeSpace.storagePath), false);
    assert.ok([...dialog.querySelectorAll('[title]')].every((element) =>
      !element.getAttribute('title').includes(nativeSpace.storagePath)));
    assert.match(dialog.textContent, /当前可用\s*10\.0 GB/);
    assert.match(dialog.textContent, /最旧工程/);
  } finally { await ui.cleanup(); }
});

test('the top-right close control uses a centered decorative SVG and remains accessible and functional', async () => {
  const ui = await mount();
  try {
    const closeButton = ui.dialog().querySelector('button[aria-label="关闭清理窗口"]');
    assert.ok(closeButton);
    assert.equal(closeButton.type, 'button');
    assert.equal(closeButton.disabled, false);
    assert.equal(closeButton.textContent.trim(), '', 'the X is not a font glyph with baseline offsets');
    const icon = closeButton.querySelector('svg');
    assert.ok(icon);
    assert.equal(icon.getAttribute('viewBox'), '0 0 24 24');
    assert.equal(icon.getAttribute('aria-hidden'), 'true');
    assert.equal(icon.getAttribute('focusable'), 'false');
    const styles = descriptor.styles.map((style) => style.content).join('\n');
    const buttonStyles = styles.match(/\.cleanup-close\s*\{([^}]*)\}/s)?.[1];
    assert.ok(buttonStyles);
    assert.match(buttonStyles, /display:\s*inline-flex\s*;/);
    assert.match(buttonStyles, /align-items:\s*center\s*;/);
    assert.match(buttonStyles, /justify-content:\s*center\s*;/);
    assert.match(buttonStyles, /padding:\s*0\s*;/);
    assert.match(buttonStyles, /line-height:\s*1\s*;/);
    const iconStyles = styles.match(/\.cleanup-close\s+svg\s*\{([^}]*)\}/s)?.[1];
    assert.ok(iconStyles);
    assert.match(iconStyles, /width:\s*18px\s*;/);
    assert.match(iconStyles, /height:\s*18px\s*;/);
    assert.match(iconStyles, /display:\s*block\s*;/);
    assert.match(iconStyles, /(?:flex-shrink:\s*0|flex:\s*none)\s*;/);
    closeButton.click();
    await flush();
    assert.equal(ui.dialog(), null);
    assert.deepEqual(ui.events, [['ready']]);
    assert.equal(document.activeElement, ui.previousFocus);
  } finally { await ui.cleanup(); }
});

test('web and sufficient-space starts never show a modal, scan, or delete and emit ready only once', async () => {
  for (const options of [{ native: false }, { check: async () => ({ ...space, lowSpace: false, availableBytes: 30 * GB }) }]) {
    const ui = await mount(options);
    try {
      assert.equal(ui.dialog(), null);
      assert.deepEqual(ui.events, [['ready']]);
      assert.equal(ui.calls.length, options.native === false ? 0 : 1);
      ui.vm.$forceUpdate();
      await flush();
      assert.deepEqual(ui.events, [['ready']]);
    } finally { await ui.cleanup(); }
  }
});

test('selection shows exact estimate, protects referenced templates and exposes a second permanent-delete confirmation', async () => {
  const ui = await mount();
  try {
    changeCheckbox(ui.checkbox('选择模板：最旧模板'), true);
    await nextTick();
    assert.match(ui.dialog().textContent, /已选 1 项，预计清理 1\.0 GB/);
    assert.match(ui.dialog().querySelector('.cleanup-blockers').textContent, /最旧工程/);
    assert.equal(ui.button('清理所选项目').disabled, true);
    changeCheckbox(ui.checkbox('选择工程：最旧工程'), true);
    await nextTick();
    assert.equal(ui.checkbox('全选可清理项目').checked, true);
    assert.match(ui.dialog().textContent, /预计清理 3\.0 GB/);
    assert.equal(ui.button('清理所选项目').disabled, false);
    ui.button('清理所选项目').click();
    await nextTick();
    assert.match(ui.dialog().querySelector('.cleanup-confirmation').textContent, /无法撤销/);
    assert.equal(ui.calls.filter(([name]) => name === 'delete_storage_cleanup_items').length, 0);
    ui.button('取消').click();
    await nextTick();
    assert.equal(ui.dialog().querySelector('.cleanup-confirmation'), null);
  } finally { await ui.cleanup(); }
});

test('native blocked items stay disabled and custom references prevent deletion even with select-all', async () => {
  const ui = await mount({ list: async () => ({
    ...clone(snapshot), projects: [{ ...project, blockedReason: '本地文件受保护' }],
    templates: [{ ...templateItem, referencedBy: [{ kind: 'custom', id: 'custom-1', name: '原创模板' }] }],
  }) });
  try {
    assert.equal(ui.checkbox('选择工程：最旧工程').disabled, true);
    assert.match(ui.dialog().textContent, /受保护：本地文件受保护/);
    changeCheckbox(ui.checkbox('全选可清理项目'), true);
    await nextTick();
    assert.equal(ui.button('清理所选项目').disabled, true);
    assert.match(ui.dialog().querySelector('.cleanup-blockers').textContent, /原创模板/);
  } finally { await ui.cleanup(); }
});

test('deleting shows a spinner, disables every action and checkbox, blocks Escape and keeps the modal open with partial failure details', async () => {
  const pending = deferred();
  const ui = await mount({ deletion: () => pending.promise });
  try {
    changeCheckbox(ui.checkbox('全选可清理项目'), true);
    await nextTick();
    ui.button('清理所选项目').click();
    await nextTick();
    ui.button('确认永久删除').click();
    await flush();
    assert.equal(ui.dialog().getAttribute('aria-busy'), 'true');
    assert.ok(ui.button('正在永久删除…').querySelector('.cleanup-spinner'));
    assert.ok([...ui.dialog().querySelectorAll('input, button')].every((element) => element.disabled));
    assert.equal(document.activeElement, ui.dialog());
    assert.deepEqual(ui.events, [['busy-change', true]]);
    ui.button('正在永久删除…').click();
    key(ui.dialog(), 'Escape');
    assert.ok(ui.dialog());
    assert.equal(ui.calls.filter(([name]) => name === 'delete_storage_cleanup_items').length, 1);
    pending.resolve({
      snapshot: { ...clone(snapshot), projects: [], templates: [{ ...templateItem, referencedBy: [] }], space: { ...space, availableBytes: 12 * GB } },
      deleted: [{ ...project, deletedBytes: 2 * GB }], failed: [{ kind: 'template', id: '26', message: '文件被占用' }],
      deletedBytes: 2 * GB, freedBytes: 0,
    });
    await flush();
    assert.ok(ui.dialog(), 'successful or partial deletion does not close the modal');
    assert.match(ui.dialog().textContent, /本次清理目录大小\s*2\.0 GB/);
    assert.match(ui.dialog().textContent, /实际可用空间增量\s*0 B/);
    assert.match(ui.dialog().textContent, /剩余空间 12\.0 GB/);
    assert.match(ui.dialog().querySelector('.cleanup-failures').textContent, /26：文件被占用/);
    assert.equal(ui.checkbox('选择工程：最旧工程'), null);
    assert.equal(ui.checkbox('选择模板：最旧模板').checked, true);
    assert.deepEqual(ui.events.map(([name]) => name), ['busy-change', 'cleaned', 'busy-change']);
    assert.equal(ui.events.some(([name]) => name === 'ready'), false);
    ui.button('关闭').click();
    await flush();
    assert.equal(ui.events.at(-1)[0], 'ready');
  } finally { await ui.cleanup(); }
});

test('focus cannot escape the modal and Escape closes only when idle, restoring focus', async () => {
  const ui = await mount();
  try {
    const elements = [...ui.dialog().querySelectorAll('button:not(:disabled), input:not(:disabled)')];
    const first = elements[0];
    const last = elements.at(-1);
    last.focus();
    assert.equal(key(last, 'Tab').defaultPrevented, true);
    assert.equal(document.activeElement, first);
    assert.equal(key(first, 'Tab', true).defaultPrevented, true);
    assert.equal(document.activeElement, last);
    ui.previousFocus.focus();
    assert.equal(document.activeElement, first, 'programmatic or mouse focus outside is redirected into the dialog');
    key(first, 'Escape');
    await flush();
    assert.equal(ui.dialog(), null);
    assert.equal(document.activeElement, ui.previousFocus);
    assert.deepEqual(ui.events, [['ready']]);
  } finally { await ui.cleanup(); }
});

test('scanning can be closed without waiting, and late native list results never reopen it', async () => {
  const scan = deferred();
  const ui = await mount({ list: () => scan.promise });
  try {
    assert.ok(ui.dialog().querySelector('.cleanup-loading'));
    assert.equal(ui.button('关闭').disabled, false);
    assert.equal(ui.button('刷新').disabled, true);
    ui.button('关闭').click();
    await flush();
    assert.equal(ui.dialog(), null);
    assert.deepEqual(ui.events, [['ready']]);
    scan.resolve(clone(snapshot));
    await flush();
    assert.equal(ui.dialog(), null);
    assert.deepEqual(ui.events, [['ready']]);
  } finally { await ui.cleanup(); }
});

test('backdrop, focus styling and spinner stay above existing app modals without using network or native confirm', () => {
  const styles = descriptor.styles.map((style) => style.content).join('\n');
  assert.match(styles, /\.storage-cleanup-mask\s*\{[^}]*position:\s*fixed[^}]*inset:\s*0[^}]*z-index:\s*11000/s);
  assert.match(styles, /\.cleanup-spinner\s*\{[^}]*animation:\s*cleanup-spin/s);
  assert.doesNotMatch(source, /\b(fetch|axios|alert|confirm)\s*\(/);
});
