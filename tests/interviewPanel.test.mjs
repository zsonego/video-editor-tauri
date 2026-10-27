import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compileScript, parse } from 'vue/compiler-sfc';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>');
for (const name of ['window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node']) {
  globalThis[name] = name === 'window' ? dom.window : dom.window[name];
}
// Runtime DOM must initialize only after this test's document is available.
const { compile, computed, createApp, nextTick, reactive, ref } = await import('vue');

const source = readFileSync(new URL('../src/components/VideoTransformer.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'interview-panel-test' });
const code = descriptor.scriptSetup.content;
const declarations = script.scriptSetupAst.filter((node) => node.type === 'VariableDeclaration')
  .flatMap((node) => node.declarations);
const bindingCode = (name) => {
  const node = declarations.find((item) => item.id.name === name);
  assert.ok(node, `missing component binding: ${name}`);
  return code.slice(node.init.start, node.init.end);
};
const functionCode = (name) => {
  const node = script.scriptSetupAst.find((item) => item.type === 'FunctionDeclaration' && item.id.name === name);
  assert.ok(node, `missing component function: ${name}`);
  return code.slice(node.start, node.end);
};
function findNode(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
}
const hasClass = (node, value) => node.props?.some((prop) =>
  prop.type === 6 && prop.name === 'class' && prop.value?.content.split(/\s+/).includes(value));
const content = findNode(descriptor.template.ast, (node) => hasClass(node, 'properties-content'));
assert.ok(content, 'render the real component properties content');
const render = compile(content.loc.source);

function mountProperties({ interview = true, locked = true } = {}) {
  const calls = [];
  const context = runInNewContext(`
    const isInterviewExpanded = ${bindingCode('isInterviewExpanded')};
    const interviewPreviewMode = ${bindingCode('interviewPreviewMode')};
    const INTERVIEW_PREVIEW_TABS = ${bindingCode('INTERVIEW_PREVIEW_TABS')};
    ${functionCode('setInterviewPreviewMode')}
    ${functionCode('handleInterviewTabKeydown')}
    ({ isInterviewExpanded, interviewPreviewMode, INTERVIEW_PREVIEW_TABS,
      setInterviewPreviewMode, handleInterviewTabKeydown });
  `, { ref });
  const bindings = {
    ...context,
    interviewSource: ref(interview),
    propertiesLocked: ref(locked),
    isTransformExpanded: ref(true),
    isBeautyExpanded: ref(true),
    isReady: ref(true),
    transform: reactive({ x: 960, y: 540, angle: 0, scale: 1 }),
    beauty: reactive({
      lutStyle: 'none', lutIntensity: 50, skinTone: 'off', skinIntensity: 60,
      smoothing: 0, whitening: 0, saturation: 100, stabilization: false,
      oneClickBeauty: false,
    }),
    LUT_OPTIONS: [], SKIN_TONE_OPTIONS: [],
    round: Math.round,
  };
  for (const name of [
    'resetTransform', 'setNumericTransform', 'setScalePercent', 'resetRotation',
    'resetBeauty', 'setLutStyle', 'setBeautyPercent', 'setSkinTone', 'emitTransform',
  ]) bindings[name] = (...args) => calls.push([name, ...args]);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const app = createApp({ setup: () => bindings, render });
  app.mount(container);
  return {
    container, bindings, calls,
    tab: (mode) => container.querySelector(`[data-interview-mode="${mode}"]`),
    cleanup() { app.unmount(); container.remove(); },
  };
}

test('ordinary footage has no interview category and keeps its existing editable categories', () => {
  const ui = mountProperties({ interview: false, locked: false });
  try {
    assert.equal(ui.container.querySelector('.interview-property-section'), null);
    const sections = [...ui.container.querySelectorAll('.property-section')];
    assert.equal(sections.length, 2);
    assert.deepEqual(sections.map((section) => section.querySelector('.section-name').textContent.trim()), ['变换', '美颜']);
    assert.ok(sections.every((section) => !section.hasAttribute('inert')));
  } finally { ui.cleanup(); }
});

test('online interview footage defaults to original and can switch tabs without invoking existing edit actions', async () => {
  const ui = mountProperties();
  try {
    const section = ui.container.querySelector('.interview-property-section');
    assert.equal(section, ui.container.querySelector('.property-section'));
    assert.equal(section.querySelector('.section-name').textContent.trim(), '店内采访');
    assert.deepEqual([...section.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent.trim()), ['原素材', '生成数字人']);
    assert.equal(ui.tab('original').getAttribute('aria-selected'), 'true');
    assert.equal(ui.tab('original').getAttribute('tabindex'), '0');
    assert.equal(ui.tab('digital-avatar').getAttribute('tabindex'), '-1');
    assert.equal(section.closest('[inert]'), null);
    assert.equal(section.closest('.is-locked'), null);

    ui.tab('digital-avatar').click();
    await nextTick();
    assert.equal(ui.bindings.interviewPreviewMode.value, 'digital-avatar');
    assert.equal(ui.tab('digital-avatar').getAttribute('aria-selected'), 'true');
    assert.equal(ui.tab('digital-avatar').classList.contains('is-active'), true);
    assert.equal(ui.tab('original').getAttribute('aria-selected'), 'false');
    assert.equal(ui.container.querySelector('#interview-panel-original').style.display, 'none');
    assert.notEqual(ui.container.querySelector('#interview-panel-digital-avatar').style.display, 'none');
    assert.deepEqual(ui.calls, []);
  } finally { ui.cleanup(); }
});

test('the interview heading collapses and opens while locked, retaining the selected tab', async () => {
  const ui = mountProperties();
  try {
    ui.tab('digital-avatar').click();
    const heading = ui.container.querySelector('.interview-property-section .section-name');
    heading.click();
    await nextTick();
    assert.equal(heading.getAttribute('aria-expanded'), 'false');
    assert.equal(ui.container.querySelector('#interview-properties').style.display, 'none');
    heading.click();
    await nextTick();
    assert.equal(heading.getAttribute('aria-expanded'), 'true');
    assert.notEqual(ui.container.querySelector('#interview-properties').style.display, 'none');
    assert.equal(ui.tab('digital-avatar').getAttribute('aria-selected'), 'true');
  } finally { ui.cleanup(); }
});

test('interview tabs do not unlock transform or beauty sections for online footage', () => {
  const ui = mountProperties();
  try {
    const contentElement = ui.container.querySelector('.properties-content');
    assert.equal(contentElement.hasAttribute('inert'), false);
    assert.equal(contentElement.classList.contains('is-locked'), false);
    const lockedSections = [...ui.container.querySelectorAll('.property-section.is-locked')];
    assert.equal(lockedSections.length, 2);
    assert.deepEqual(lockedSections.map((section) => section.querySelector('.section-name').textContent.trim()), ['变换', '美颜']);
    assert.ok(lockedSections.every((section) => section.hasAttribute('inert')));
    assert.ok(lockedSections.every((section) => section.getAttribute('aria-disabled') === 'true'));
    const styles = descriptor.styles.map((style) => style.content).join('\n');
    assert.match(styles, /\.property-section\.is-locked\s*\{[^}]*pointer-events:\s*none/s);
    assert.doesNotMatch(styles, /\.properties-content\.is-locked/);
  } finally { ui.cleanup(); }
});

test('interview tabs support arrows, wrapping, Home and End with correct keyboard focus', async () => {
  const ui = mountProperties();
  try {
    for (const [key, expected] of [
      ['ArrowRight', 'digital-avatar'], ['ArrowRight', 'original'],
      ['ArrowLeft', 'digital-avatar'], ['Home', 'original'], ['End', 'digital-avatar'],
    ]) {
      const selected = ui.container.querySelector('[role="tab"][aria-selected="true"]');
      selected.focus();
      const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      selected.dispatchEvent(event);
      await nextTick();
      assert.equal(event.defaultPrevented, true);
      assert.equal(ui.bindings.interviewPreviewMode.value, expected);
      assert.equal(document.activeElement, ui.tab(expected));
      assert.equal(ui.tab(expected).getAttribute('tabindex'), '0');
    }
    const event = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    ui.tab('digital-avatar').dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
    assert.equal(ui.bindings.interviewPreviewMode.value, 'digital-avatar');
    ui.bindings.setInterviewPreviewMode('unsupported');
    assert.equal(ui.bindings.interviewPreviewMode.value, 'digital-avatar');
    assert.deepEqual(ui.calls, []);
  } finally { ui.cleanup(); }
});

test('Workspace passes selected interview identity independently of URL and online locks', () => {
  const workspaceSource = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
  const { descriptor: workspaceDescriptor } = parse(workspaceSource);
  const workspaceScript = compileScript(workspaceDescriptor, { id: 'interview-panel-workspace-test' });
  const player = findNode(workspaceDescriptor.template.ast, (node) => node.tag === 'VideoTransformer');
  assert.ok(player.props.some((prop) => prop.name === 'bind' && prop.arg?.content === 'interview-source'
    && prop.exp?.content === 'selectedVideoIsInterview'));
  assert.ok(player.props.some((prop) => prop.name === 'bind' && prop.arg?.content === 'key'
    && prop.exp?.content.includes('selectedVideoKey')));
  const binding = workspaceScript.scriptSetupAst.filter((node) => node.type === 'VariableDeclaration')
    .flatMap((node) => node.declarations).find((node) => node.id.name === 'selectedVideoIsInterview');
  const selectedVideoKey = ref('online-interview');
  const videos = new Map([
    ['online-interview', { generatedInterview: true, onlineOnly: true }],
    ['local-interview', { generatedInterview: true, onlineOnly: false }],
    ['ordinary', { generatedInterview: false, onlineOnly: true }],
  ]);
  const selected = runInNewContext(workspaceDescriptor.scriptSetup.content.slice(binding.init.start, binding.init.end), {
    computed, selectedVideoKey, findTemplateVideoByKey: (key) => videos.get(key),
  });
  assert.equal(selected.value, true);
  selectedVideoKey.value = 'local-interview';
  assert.equal(selected.value, true);
  selectedVideoKey.value = 'ordinary';
  assert.equal(selected.value, false);
  selectedVideoKey.value = 'missing';
  assert.equal(selected.value, false);
});
