import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { parseNarrationScenePlanResponse } from '../src/utils/narrationScenePlan.js';
import {
  getNarrationExpectedTimeMs,
  normalizeAudioVolume,
} from '../src/utils/projectAudio.js';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const DOMParser = new JSDOM('').window.DOMParser;
const source = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'narration-task-test' });
const functions = [
  'templateAllowsNarrationTask', 'hasBackendId', 'normalizeBackendId',
  'normalizeBackendBoolean', 'normalizeProjectStatus',
  'ensureNarrationTask', 'syncProjectTemplateUpdate', 'applyActiveProjectTemplateXml',
  'cloneLoadedNarrationScenePlan', 'restoreLoadedNarrationScenePlan',
  'startPendingNarrationScenePlanPolling', 'startNarrationScenePlanPolling',
  'stopNarrationScenePlanPolling', 'stopProjectNarrationScenePlanPolling',
  'activateDraftProjectWorkspace',
].map((name) => {
  const node = script.scriptSetupAst.find((item) => item.type === 'FunctionDeclaration' && item.id.name === name);
  assert.ok(node, `missing component function: ${name}`);
  return descriptor.scriptSetup.content.slice(node.start, node.end);
}).join('\n');

const recordingXml = (assets = '') => `<xmeml><template>${assets}<tracks>
  <track id="recording" z-index="4"><clip starttime="0" endtime="1000" />
    <clip starttime="2000" endtime="3500" /></track>
</tracks></template></xmeml>`;
const normalXml = recordingXml();
const specialXml = recordingXml('<media-asset id="interview" special="true" />');
const completedPlan = { code: 0, data: [{ data: JSON.stringify({ type: 1, optionList: [] }) }] };

function harness({
  xml = normalXml,
  cachedTask = '',
  create = async () => ({ code: 0, data: { taskDbId: 'created-task' } }),
  list = async () => ({ code: 0, data: [] }),
} = {}) {
  const creates = [];
  const polls = [];
  const savedTasks = [];
  const errors = [];
  const applied = [];
  const timers = new Map();
  const activeBackendProjectId = ref('666');
  const activeTemplateLocalInfo = ref({ xmlContent: xml });
  const narrationScenePlan = ref(null);
  let timerId = 0;
  const context = {
    DOMParser, activeBackendProjectId, activeTemplateLocalInfo, narrationScenePlan,
    narrationAudioSelections: {}, trackVolumes: {}, normalizeAudioVolume,
    currentViewState: ref('import'),
    narrationScenePlanLoading: ref(false), narrationScenePlanError: ref(''),
    NARRATION_SCENE_PLAN_POLL_INTERVAL_MS: 3000,
    window: {
      setTimeout: (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; },
      clearTimeout: (id) => timers.delete(id),
    },
    console: { log() {}, warn() {}, error() {} },
    systemMessage: { error: (message) => errors.push(message) },
    createNarrationTask: async (payload) => { creates.push(JSON.parse(JSON.stringify(payload))); return create(payload); },
    getNarrationScenePlanList: async (id) => { polls.push(id); return list(id); },
    readNarrationTaskDbId: () => cachedTask,
    saveNarrationTaskDbId: (...args) => savedTasks.push(args),
    getNarrationExpectedTimeMs: (content) => getNarrationExpectedTimeMs(content, DOMParser),
    getResponsePayload: (response) => response.data,
    getStoredUserId: () => '37',
    updateProject: async () => ({ code: 0 }),
    scheduleProjectTemplateUpdate() {},
    parseNarrationScenePlanResponse,
    applyNarrationScenePlan: (plan) => { applied.push(plan); narrationScenePlan.value = plan; },
    // Draft activation dependencies unrelated to narration task eligibility.
    cancelPendingProjectWorkspaceTasks() {}, hydrateProjectAudioVolumes() {},
    activeProjectHasPaid: ref(false), activeProjectExported: ref(false),
    activeProjectIsLatest: ref(false),
    activeProjectFileXmlContent: ref(''),
    editingFromDraftLibrary: ref(false), activeTemplateId: ref(''),
    originalTemplateXmlContent: ref(''), activeTemplateExportCredit: ref(0),
    activeTemplateName: ref(''), previewTitle: ref(''), activeProjectDir: ref(''),
    activeTemplateSegments: ref([]), activeTemplateDemoSource: ref(''),
    getStoredUploadBucket: () => 'templates', parseTemplateSegments: () => [],
    parseTemplateDemoPath: () => '', resolveTemplateVideoSource: () => '',
    initializeDefaultTemplateAssets: async () => {}, restoreProjectVideoOffsets() {},
    activeProjectReadOnly: ref(true), refreshInvalidDurationVideoState() {},
    draftLibraryVisible: ref(true), resetDraftBatchDelete() {}, sidebarHidden: ref(true),
    mainMode: ref('grid'), timelineCollapsed: ref(true), showFinishedControls: ref(false),
    importSegments: ref([]), selectVideoForTimeline() {}, nextTick() {}, schedulePlayerResize() {},
  };
  const bindings = runInNewContext(`
    let activeNarrationTaskProjectId = '';
    let activeNarrationTaskDbId = '';
    let pendingNarrationScenePlanTaskId = '';
    let pendingNarrationScenePlanProjectId = '';
    let narrationScenePlanPollTimer = null;
    let narrationScenePlanPollGeneration = 0;
    let narrationScenePlanTaskId = '';
    let projectUpdateInFlight = Promise.resolve();
    let activeTemplateDemoRequestId = 0;
    let pendingModalPreviewSeekTime = null;
    function resetNarrationScenePlan() {
      stopNarrationScenePlanPolling();
      narrationScenePlanTaskId = '';
      narrationScenePlan.value = null;
    }
    function clearProjectEditingState() { resetNarrationScenePlan(); }
    ${functions}
    ({ templateAllowsNarrationTask, ensureNarrationTask, syncProjectTemplateUpdate,
      applyActiveProjectTemplateXml, startNarrationScenePlanPolling,
      startPendingNarrationScenePlanPolling, activateDraftProjectWorkspace,
      cloneLoadedNarrationScenePlan, restoreLoadedNarrationScenePlan,
      setPending(taskId, projectId = '666') {
        pendingNarrationScenePlanTaskId = taskId;
        pendingNarrationScenePlanProjectId = projectId;
      },
      state: () => ({ pendingNarrationScenePlanTaskId, pendingNarrationScenePlanProjectId,
        activeNarrationTaskDbId, loading: narrationScenePlanLoading.value }) });
  `, context);
  return { ...bindings, creates, polls, savedTasks, errors, applied, timers,
    activeBackendProjectId, activeTemplateLocalInfo, narrationScenePlan,
    activeProjectHasPaid: context.activeProjectHasPaid,
    activeProjectExported: context.activeProjectExported,
    activeProjectIsLatest: context.activeProjectIsLatest,
    sync: () => bindings.syncProjectTemplateUpdate({ projectId: '666', projectXml: xml }),
    openDraft: (content = xml, detail = {}, options = {}) => bindings.activateDraftProjectWorkspace(
      { projectId: '666', templateId: '122', ...detail },
      { templateXml: content, projectFileXml: '<project />', projectDir: '/project/666' },
      options,
    ),
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('task eligibility requires recording clips and no special media-asset', () => {
  const { templateAllowsNarrationTask: allows } = harness();
  for (const xml of [
    normalXml,
    recordingXml('<media-asset special="false" />'),
    recordingXml('<media-asset hidden="true" />'),
    recordingXml('<!-- <media-asset special="true" /> -->'),
    recordingXml('<default-asset><asset special="true" /></default-asset>'),
  ]) assert.equal(allows(xml), true, xml);
  for (const xml of [
    specialXml,
    recordingXml('<media-asset /><media-asset special=" TRUE " />'),
    recordingXml('<media-asset special="true"><segments /></media-asset>'),
    '', '<template />', '<template><track id="recording" /></template>',
    '<template><track id="other"><clip /></track></template>', '<template><tracks></template>',
  ]) assert.equal(allows(xml), false, xml);
});

test('draft activation records exported latest status from project detail', async () => {
  const ui = harness();
  await ui.openDraft(normalXml, {
    hasPaid: 1,
    status: 1,
    statusName: '已导出',
    isLatest: true,
  });
  assert.equal(ui.activeProjectHasPaid.value, true);
  assert.equal(ui.activeProjectExported.value, true);
  assert.equal(ui.activeProjectIsLatest.value, true);

  await ui.openDraft(normalXml, {
    hasPaid: 1,
    status: 1,
    statusName: '已导出',
    isLatest: false,
  });
  assert.equal(ui.activeProjectIsLatest.value, false);
});

test('an edit-again activation restores the already loaded narration timeline', async () => {
  const h = harness();
  const loadedPlan = {
    type: '4',
    clips: [{
      id: 'narration-clip-0',
      startTimeMs: 0,
      endTimeMs: 1000,
      volume: 35,
      selectedOptionId: 'option-b',
      filepath: 'C:/project/source/media/b.wav',
      options: [{
        id: 'option-b',
        label: '旁白 B',
        audioUrl: 'C:/project/source/media/b.wav',
      }],
    }],
  };

  await h.openDraft(normalXml, {}, { narrationScenePlan: loadedPlan });

  assert.notEqual(h.narrationScenePlan.value, loadedPlan);
  assert.deepEqual(
    JSON.parse(JSON.stringify(h.narrationScenePlan.value)),
    loadedPlan,
  );
});

test('starting a replacement narration task keeps loaded clips visible while polling', () => {
  const h = harness();
  const loadedPlan = { type: '4', clips: [{ id: 'loaded-clip' }] };
  h.narrationScenePlan.value = loadedPlan;

  h.startNarrationScenePlanPolling('replacement-task');

  assert.equal(h.narrationScenePlan.value.clips[0].id, 'loaded-clip');
  assert.deepEqual(h.polls, ['replacement-task']);
  assert.equal(h.state().loading, true);
});

test('special groups skip creation, cached task reuse and queued polling without failing project sync', async () => {
  for (const cachedTask of ['', 'old-task']) {
    const h = harness({ xml: specialXml, cachedTask });
    h.setPending('old-task');
    assert.equal(await h.sync(), true);
    assert.equal(h.creates.length, 0);
    assert.equal(h.polls.length, 0);
    assert.equal(h.savedTasks.length, 0);
    assert.equal(h.timers.size, 0);
    assert.equal(h.state().pendingNarrationScenePlanTaskId, '');
    assert.equal(h.state().pendingNarrationScenePlanProjectId, '');
    assert.equal(h.state().loading, false);
    assert.deepEqual(h.errors, []);
  }
});

test('ordinary templates still create with expectTime, poll and reuse cached tasks', async () => {
  const h = harness();
  assert.equal(await h.sync(), true);
  await settle();
  assert.deepEqual(h.creates, [{ renterId: '-1', userId: 37, projectId: 666, expectTime: 2500 }]);
  assert.deepEqual(h.polls, ['created-task']);
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].delay, 3000);
  assert.equal(await h.sync(), true);
  assert.equal(h.creates.length, 1);
  assert.equal(h.polls.length, 1);

  const cached = harness({ cachedTask: 'cached-task' });
  assert.equal(await cached.sync(), true);
  await settle();
  assert.equal(cached.creates.length, 0);
  assert.deepEqual(cached.polls, ['cached-task']);
});

test('ordinary templates still apply completed plans and stop polling', async () => {
  const h = harness({ list: async () => completedPlan });
  assert.equal(await h.sync(), true);
  await settle();
  assert.equal(h.applied.length, 1);
  assert.equal(h.state().loading, false);
  assert.equal(h.timers.size, 0);
});

test('original user/project validation and no-recording skip remain intact', async () => {
  const h = harness();
  assert.equal(await h.ensureNarrationTask('666', ''), false);
  assert.equal(await h.ensureNarrationTask('', '37'), false);
  assert.equal(h.creates.length, 0);
  const empty = harness({ xml: '<template />' });
  assert.equal(await empty.sync(), true);
  assert.equal(empty.creates.length, 0);
  assert.equal(empty.polls.length, 0);
});

test('reopening a special draft with an old cached task cannot resume polling', async () => {
  const h = harness({ xml: specialXml, cachedTask: 'old-task' });
  await h.openDraft();
  assert.equal(h.creates.length, 0);
  assert.equal(h.polls.length, 0);
  assert.equal(h.state().loading, false);
  const ordinary = harness({ cachedTask: 'cached-task' });
  await ordinary.openDraft();
  assert.deepEqual(ordinary.polls, ['cached-task']);
});

test('direct and pending polling entry points cannot bypass special template eligibility', async () => {
  const h = harness({ xml: specialXml });
  h.setPending('old-task');
  h.startPendingNarrationScenePlanPolling('666');
  h.startNarrationScenePlanPolling('old-task');
  await settle();
  assert.equal(h.polls.length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.state().pendingNarrationScenePlanTaskId, '');
});

test('updated special XML cancels scheduled polling and stale ordinary sync cannot create a task', async () => {
  const h = harness();
  h.startNarrationScenePlanPolling('old-task');
  await settle();
  assert.equal(h.timers.size, 1);
  h.setPending('old-task');
  h.applyActiveProjectTemplateXml(specialXml);
  assert.equal(h.timers.size, 0);
  assert.equal(h.state().loading, false);
  assert.equal(h.state().pendingNarrationScenePlanTaskId, '');
  assert.equal(await h.sync(), true);
  assert.equal(h.creates.length, 0);
  assert.deepEqual(h.polls, ['old-task']);
});

test('an in-flight plan response is ignored if the current XML becomes special', async () => {
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const h = harness({ list: () => pending });
  h.startNarrationScenePlanPolling('old-task');
  assert.deepEqual(h.polls, ['old-task']);
  h.activeTemplateLocalInfo.value = { xmlContent: specialXml };
  resolve(completedPlan);
  await settle();
  assert.equal(h.applied.length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.state().loading, false);
});

test('a queued timer rechecks eligibility before sending its next request', async () => {
  const h = harness();
  h.startNarrationScenePlanPolling('old-task');
  await settle();
  const [{ fn }] = h.timers.values();
  h.timers.clear();
  h.activeTemplateLocalInfo.value = { xmlContent: specialXml };
  await fn();
  assert.deepEqual(h.polls, ['old-task']);
  assert.equal(h.timers.size, 0);
  assert.equal(h.state().loading, false);
});

test('an unrelated special project sync does not cancel the current ordinary project polling', async () => {
  const h = harness();
  h.startNarrationScenePlanPolling('current-task');
  await settle();
  assert.equal(await h.ensureNarrationTask('999', '37', specialXml), true);
  assert.equal(h.creates.length, 0);
  assert.equal(h.timers.size, 1);
  assert.equal(h.state().loading, true);
});
