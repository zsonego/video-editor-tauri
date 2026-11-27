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
const footer = findNode(descriptor.template.ast, (node) => hasClass(node, 'properties-footer'));
assert.ok(footer, 'render the real component properties footer');
const renderFooter = compile(footer.loc.source);

function mountFooter({ readOnly = true, editAgainVisible = false } = {}) {
  const events = [];
  const bindings = {
    projectReadOnly: ref(readOnly),
    editAgainVisible: ref(editAgainVisible),
    materialResetLoading: ref(false),
    onlineSource: ref(false),
    editAgainLoading: ref(false),
    propertiesLocked: ref(true),
    isReady: ref(true),
    previewLoading: ref(false),
    applyLoading: ref(false),
    beautyPreviewVideoSource: ref(''),
    emit: (...args) => events.push(args),
    requestFooterPrimaryAction() {},
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const app = createApp({ setup: () => bindings, render: renderFooter });
  app.mount(container);
  return {
    container,
    events,
    cleanup() { app.unmount(); container.remove(); },
  };
}

function mountProperties({
  interview = true, locked = true, mode = 'original', loading = false,
  submitted = false, readOnly = false, editAgainVisible = false, acceptMode = true,
  candidates = [], candidateIndex = 0, candidateLoading = false,
  subSegments = [], sourceImported = true,
} = {}) {
  const calls = [];
  const events = [];
  const props = reactive({
    interviewMode: mode, interviewAvatarLoading: loading,
    interviewAvatarSubmitted: submitted, projectReadOnly: readOnly,
    editAgainVisible,
    interviewVideoCandidates: candidates,
    interviewVideoCandidateIndex: candidateIndex,
    interviewVideoCandidateLoading: candidateLoading,
    interviewSubSegments: subSegments,
    interviewSourceImported: sourceImported,
  });
  const emit = (name, value) => {
    events.push([name, value]);
    if (acceptMode && name === 'interview-mode-change') props.interviewMode = value;
    if (name === 'interview-video-candidate-change') {
      props.interviewVideoCandidateIndex = value;
    }
  };
  const context = runInNewContext(`
    const isInterviewExpanded = ${bindingCode('isInterviewExpanded')};
    const interviewPreviewMode = ${bindingCode('interviewPreviewMode')};
    const INTERVIEW_PREVIEW_TABS = ${bindingCode('INTERVIEW_PREVIEW_TABS')};
    ${functionCode('isInterviewTabDisabled')}
    ${functionCode('setInterviewPreviewMode')}
    ${functionCode('handleInterviewTabKeydown')}
    ${functionCode('handleInterviewVideoCandidateChange')}
    ${functionCode('selectInterviewSubSegment')}
    ({ isInterviewExpanded, interviewPreviewMode, INTERVIEW_PREVIEW_TABS,
      isInterviewTabDisabled, setInterviewPreviewMode, handleInterviewTabKeydown,
      handleInterviewVideoCandidateChange, selectInterviewSubSegment });
  `, { ref, computed, props, emit });
  const bindings = {
    ...context,
    interviewSource: ref(interview),
    interviewAvatarLoading: computed(() => props.interviewAvatarLoading),
    interviewAvatarSubmitted: computed(() => props.interviewAvatarSubmitted),
    interviewVideoCandidates: computed(() => props.interviewVideoCandidates),
    interviewVideoCandidateIndex: computed(() => props.interviewVideoCandidateIndex),
    interviewVideoCandidateLoading: computed(() => props.interviewVideoCandidateLoading),
    interviewSubSegments: computed(() => props.interviewSubSegments),
    interviewSourceImported: computed(() => props.interviewSourceImported),
    projectReadOnly: computed(() => props.projectReadOnly),
    editAgainVisible: computed(() => props.editAgainVisible),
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
    container, bindings, calls, events, props,
    tab: (mode) => container.querySelector(`[data-interview-mode="${mode}"]`),
    candidateSelect: () => container.querySelector('[aria-label="采访主片段选择"]'),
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

test('interview candidate dropdown emits zero-based candidate indexes', async () => {
  const ui = mountProperties({
    candidates: [
      { index: 0, label: '视频切片1' },
      { index: 1, label: '视频切片2' },
      { index: 2, label: '视频切片3' },
    ],
  });
  try {
    const select = ui.candidateSelect();
    assert.ok(select);
    assert.equal(
      select.closest('.interview-video-candidate-row').querySelector('.property-label').textContent.trim(),
      '主片段选择',
    );
    assert.equal(
      select.compareDocumentPosition(ui.container.querySelector('#interview-panel-original'))
        & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    );
    assert.deepEqual([...select.options].map((option) => option.textContent.trim()), [
      '视频切片1', '视频切片2', '视频切片3',
    ]);
    assert.equal(select.value, '0');
    select.value = '2';
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await nextTick();
    assert.deepEqual(ui.events.at(-1), ['interview-video-candidate-change', 2]);
    assert.equal(select.value, '2');
    ui.props.interviewVideoCandidateLoading = true;
    await nextTick();
    assert.equal(select.disabled, true);
    assert.equal(select.getAttribute('aria-busy'), 'true');
  } finally { ui.cleanup(); }
});

test('candidate dropdown and typed sub-segments render above tabs; only videos request preview', () => {
  const ui = mountProperties({
    candidates: [{ index: 0, label: '视频切片1' }],
    subSegments: [
      { id: 'audio-1', label: '子片段1', voiceOnly: true, selected: false },
      { id: 'video-1', label: '子片段2', voiceOnly: false, selected: true },
    ],
  });
  try {
    const section = ui.container.querySelector('.interview-property-rows');
    const select = ui.candidateSelect();
    const list = section.querySelector('.interview-sub-segment-list');
    const tabs = section.querySelector('.interview-preview-tabs');
    assert.ok(select.compareDocumentPosition(list) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.ok(list.compareDocumentPosition(tabs) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(section.querySelector('.interview-sub-segment-title').textContent.trim(), '子片段');
    const items = [...list.querySelectorAll('.interview-sub-segment-item')];
    assert.equal(items[0].disabled, true);
    assert.match(items[0].getAttribute('aria-label'), /音频/);
    assert.equal(items[1].disabled, false);
    assert.equal(items[1].classList.contains('is-selected'), true);
    items[0].click();
    assert.equal(ui.events.some(([name]) => name === 'interview-sub-segment-select'), false);
    items[1].click();
    assert.deepEqual(ui.events.at(-1), ['interview-sub-segment-select', 'video-1']);
  } finally { ui.cleanup(); }
});

test('before one-click import only sub-segments remain visible', () => {
  const ui = mountProperties({
    sourceImported: false,
    candidates: [{ index: 0, label: '视频切片1' }],
    subSegments: [
      { id: 'video-1', label: '子片段', voiceOnly: false, selected: true },
    ],
  });
  try {
    const section = ui.container.querySelector('.interview-property-rows');
    assert.equal(ui.candidateSelect(), null);
    assert.equal(section.querySelector('.interview-preview-tabs'), null);
    assert.equal(section.querySelector('.interview-sub-segment-item').textContent.includes('子片段'), true);
    assert.equal(section.querySelector('#interview-panel-original').style.display, 'none');
    assert.equal(section.querySelector('#interview-panel-digital-avatar').style.display, 'none');
  } finally { ui.cleanup(); }
});

test('online interview footage defaults to original and requests controlled tab changes without invoking edit actions', async () => {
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
    assert.deepEqual(ui.events, [['interview-mode-change', 'digital-avatar']]);
    assert.deepEqual(ui.calls, []);
  } finally { ui.cleanup(); }
});

test('tab selection only emits requests and follows parent mode updates', async () => {
  const ui = mountProperties({ acceptMode: false });
  try {
    ui.tab('digital-avatar').click();
    await nextTick();
    assert.deepEqual(ui.events, [['interview-mode-change', 'digital-avatar']]);
    assert.equal(ui.tab('original').getAttribute('aria-selected'), 'true');
    ui.props.interviewMode = 'digital-avatar';
    await nextTick();
    assert.equal(ui.tab('digital-avatar').getAttribute('aria-selected'), 'true');
    ui.tab('digital-avatar').click();
    assert.deepEqual(ui.events.at(-1), ['interview-mode-change', 'digital-avatar']);
    assert.equal(ui.events.length, 2, 'the selected digital-avatar tab can request regeneration');
    ui.tab('original').click();
    assert.deepEqual(ui.events.at(-1), ['interview-mode-change', 'original']);
    ui.props.interviewMode = 'original';
    await nextTick();
    assert.equal(ui.tab('original').getAttribute('aria-selected'), 'true');
  } finally { ui.cleanup(); }
});

test('avatar submission immediately changes the label, including while on original and processing', async () => {
  const ui = mountProperties();
  try {
    assert.equal(ui.tab('digital-avatar').textContent.trim(), '生成数字人');
    ui.props.interviewAvatarSubmitted = true;
    ui.props.interviewAvatarLoading = true;
    await nextTick();
    assert.equal(ui.tab('original').getAttribute('aria-selected'), 'true');
    assert.equal(ui.tab('digital-avatar').textContent.trim(), '重新生成数字人');
    ui.props.interviewAvatarLoading = false;
    await nextTick();
    assert.equal(ui.tab('digital-avatar').textContent.trim(), '重新生成数字人');
  } finally { ui.cleanup(); }
});

test('loading shows an animated spinner and prevents duplicate clicks or programmatic avatar requests', async () => {
  const ui = mountProperties({ mode: 'digital-avatar', loading: true, submitted: true });
  try {
    const digital = ui.tab('digital-avatar');
    assert.equal(digital.disabled, true);
    assert.equal(digital.getAttribute('aria-busy'), 'true');
    assert.equal(digital.getAttribute('tabindex'), '-1');
    assert.ok(digital.querySelector('svg.interview-avatar-spinner[aria-hidden="true"]'));
    const styles = descriptor.styles.map((style) => style.content).join('\n');
    assert.match(styles, /\.interview-avatar-spinner\s*\{[^}]*animation:\s*interview-avatar-spin\s+0\.8s\s+linear\s+infinite/s);
    digital.click();
    ui.bindings.setInterviewPreviewMode('digital-avatar');
    assert.deepEqual(ui.events, []);
    assert.equal(ui.tab('original').disabled, false);
    assert.equal(ui.tab('original').getAttribute('tabindex'), '0');
    ui.tab('original').click();
    await nextTick();
    assert.deepEqual(ui.events, [['interview-mode-change', 'original']]);
    assert.equal(ui.tab('original').getAttribute('aria-selected'), 'true');
    assert.equal(ui.tab('digital-avatar').disabled, true, 'parent loading stays active after switching back');
    ui.props.interviewAvatarLoading = false;
    await nextTick();
    assert.equal(ui.tab('digital-avatar').disabled, false);
    assert.equal(ui.tab('digital-avatar').hasAttribute('aria-busy'), false);
    assert.equal(ui.tab('digital-avatar').querySelector('.interview-avatar-spinner'), null);
    ui.tab('digital-avatar').click();
    assert.deepEqual(ui.events.at(-1), ['interview-mode-change', 'digital-avatar']);
  } finally { ui.cleanup(); }
});

test('read-only projects prevent avatar generation but keep original selection and folding accessible', async () => {
  const ui = mountProperties({ mode: 'digital-avatar', readOnly: true });
  try {
    assert.equal(ui.tab('digital-avatar').disabled, true);
    assert.equal(ui.tab('digital-avatar').hasAttribute('aria-busy'), false);
    assert.equal(ui.tab('digital-avatar').querySelector('.interview-avatar-spinner'), null);
    ui.tab('digital-avatar').click();
    ui.bindings.setInterviewPreviewMode('digital-avatar');
    assert.deepEqual(ui.events, []);
    ui.tab('original').click();
    await nextTick();
    assert.deepEqual(ui.events, [['interview-mode-change', 'original']]);
    const heading = ui.container.querySelector('.interview-property-section .section-name');
    heading.click();
    await nextTick();
    assert.equal(heading.getAttribute('aria-expanded'), 'false');
  } finally { ui.cleanup(); }
});

test('read-only projects only show edit again when the parent marks it visible', () => {
  const hidden = mountFooter({ readOnly: true, editAgainVisible: false });
  try {
    assert.equal(
      Array.from(hidden.container.querySelectorAll('button')).some(
        (button) => button.textContent.trim() === '再次编辑',
      ),
      false,
    );
  } finally { hidden.cleanup(); }

  const visible = mountFooter({ readOnly: true, editAgainVisible: true });
  try {
    assert.equal(
      Array.from(visible.container.querySelectorAll('button')).some(
        (button) => button.textContent.trim() === '再次编辑',
      ),
      true,
    );
  } finally { visible.cleanup(); }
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

test('keyboard navigation skips the disabled avatar tab during loading or in read-only projects', async () => {
  for (const options of [{ loading: true }, { readOnly: true }]) {
    const ui = mountProperties(options);
    try {
      for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
        const original = ui.tab('original');
        original.focus();
        const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        original.dispatchEvent(event);
        await nextTick();
        assert.equal(event.defaultPrevented, true);
        assert.equal(document.activeElement, original);
        assert.equal(ui.bindings.interviewPreviewMode.value, 'original');
        assert.deepEqual(ui.events.at(-1), ['interview-mode-change', 'original']);
      }
      assert.ok(ui.events.every(([, mode]) => mode !== 'digital-avatar'));
    } finally { ui.cleanup(); }
  }
});

test('Workspace passes selected main-segment interview identity independently of URL and online locks', () => {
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
  const selectedInterviewMediaAssetId = ref('interview');
  const selectedInterviewSegmentIndex = ref(0);
  const selected = runInNewContext(workspaceDescriptor.scriptSetup.content.slice(binding.init.start, binding.init.end), {
    computed, selectedInterviewMediaAssetId, selectedInterviewSegmentIndex,
  });
  assert.equal(selected.value, true);
  selectedInterviewSegmentIndex.value = -1;
  assert.equal(selected.value, false);
  selectedInterviewSegmentIndex.value = 1;
  selectedInterviewMediaAssetId.value = '';
  assert.equal(selected.value, false);
});
