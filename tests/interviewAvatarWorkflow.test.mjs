import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { computed, reactive, ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { createInterviewAvatarStore } from '../src/utils/interviewAvatarState.js';
import {
  buildInterviewAvatarPatch, buildNarrationAvatarPayload, getInterviewAvatarContext,
  getInterviewAvatarPreviewMode, pollNarrationAvatarStatus,
} from '../src/utils/narrationAvatar.js';
import { assertNarrationVideoResponse, throwIfNarrationVideoAborted } from '../src/utils/narrationVideo.js';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const { DOMParser: Parser, XMLSerializer } = new JSDOM('').window;
const source = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'interview-avatar-workflow-test' });
const code = descriptor.scriptSetup.content;
const declarations = script.scriptSetupAst.filter((node) => node.type === 'VariableDeclaration')
  .flatMap((node) => node.declarations);
const bindingCode = (name) => {
  const declaration = declarations.find((node) => node.id.name === name);
  assert.ok(declaration, `missing WorkspacePage binding: ${name}`);
  return code.slice(declaration.init.start, declaration.init.end);
};
const functionCode = (name) => {
  const declaration = script.scriptSetupAst.find((node) => node.type === 'FunctionDeclaration' && node.id.name === name);
  assert.ok(declaration, `missing WorkspacePage function: ${name}`);
  return code.slice(declaration.start, declaration.end);
};

const xml = `<xmeml><template>
  <media-asset id="interview"><segments prompt="普通分类"><subSegments asset-id="video-first" voiceOnly="false" /></segments></media-asset>
  <media-asset special="true" id="interview">
    <segments duration="17080" prompt="第一个采访问题" offset="79520">
      <subSegments asset-id="audio-first" start="0" end="1880" voiceOnly="true" />
      <subSegments asset-id="video-first" start="1880" end="17080" voiceOnly="false" />
    </segments>
    <segments duration="22720" prompt="第二个采访问题" offset="128880">
      <subSegments asset-id="video-second" start="0" end="16560" voiceOnly="false" />
      <subSegments asset-id="audio-second" start="16560" end="22720" voiceOnly="true" />
    </segments>
    <default-asset>
      <asset id="video-first" filepath="https://example.test/original-first.mp4" />
      <asset id="video-second" filepath="https://example.test/original-second.mp4" />
    </default-asset>
  </media-asset>
  <tracks><track id="recording" z-index="4" volumn="83">
    <clip id="audio-first" starttime="79520" endtime="81400" volumn="71"><filepath>https://example.test/original-first.wav</filepath></clip>
    <clip id="audio-second" starttime="145440" endtime="151600" volumn="62"><filepath>https://example.test/original-second.wav</filepath></clip>
    <ducking depth="0.5" mode="1" />
  </track></tracks>
</template></xmeml>`;
const sourceResult = { code: 0, data: { status: 'completed', segments: [
  { original_video: [{ idx: [4, 5, 6] }] },
  { original_video: [{ idx: [11, 12] }] },
] } };
function completionFor(index = 0, version = '') {
  const voiceOrder = index === 0 ? [true, false] : [false, true];
  return { code: 0, data: {
    status: 'completed', source_task_id: 'source-video-task', segment_index: index,
    sub_segments: voiceOrder.map((voice_only, subIndex) => ({
      voice_only,
      media_url: `https://example.test/avatar-${index}-${subIndex}${version}.${voice_only ? 'wav' : 'mp4'}`,
    })),
  } };
}
const completed = completionFor();
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness({
  remember = true,
  initialXml = xml,
  submit = async (payload) => ({ code: 0, data: { taskId: `avatar-task-${payload.segmentIndex}` } }),
  status,
  native = async (name, args, apply) => apply(),
  flush = async () => {},
  refresh = async () => {},
} = {}) {
  const storageData = new Map();
  const store = createInterviewAvatarStore({ storage: {
    getItem: (key) => storageData.get(key) || null,
    setItem: (key, value) => storageData.set(key, value),
  } });
  if (remember) store.remember('/project/666', 'interview', 'source-video-task', sourceResult);
  const context = {
    AbortController, computed, reactive, ref,
    activeProjectDir: ref('/project/666'),
    activeBackendProjectId: ref('666'),
    activeTemplateLocalInfo: ref({ xmlContent: initialXml }),
    activeProjectReadOnly: ref(false),
    projectAudioControlsLocked: ref(false),
    selectedVideoIsInterview: ref(true),
    selectedVideoAssetId: ref('video-first'),
    importSegments: ref([{ id: 'special', sourceId: 'interview', special: true }]),
    interviewAvatarStore: store,
    isSpecialMediaAssetUploading: () => context.importing.value,
    importing: ref(false),
    getInterviewAvatarContext: (content, id) => getInterviewAvatarContext(content, id, Parser),
    getInterviewAvatarPreviewMode: (content, id) => getInterviewAvatarPreviewMode(content, id, Parser),
    buildNarrationAvatarPayload: (content, id, record) => buildNarrationAvatarPayload(content, id, record, Parser),
    buildInterviewAvatarPatch: (content, id, response, options) => buildInterviewAvatarPatch(content, id, response, options, Parser),
    assertNarrationVideoResponse, throwIfNarrationVideoAborted,
    pollNarrationAvatarStatus: (id, options) => pollNarrationAvatarStatus(id, {
      ...options, wait: async (ms) => { waits.push(ms); },
    }),
    submitNarrationAvatar: async (payload, options) => {
      submissions.push(JSON.parse(JSON.stringify(payload)));
      signals.push(options.signal);
      const response = await submit(payload, options);
      if (response?.data?.taskId) submittedSegments.set(response.data.taskId, payload.segmentIndex);
      return response;
    },
    getNarrationAvatarStatus: async (id, options) => {
      statusCalls.push(id);
      return status ? status(id, options) : completionFor(submittedSegments.get(id) || 0);
    },
    projectAudioWriter: { flush: async () => { flushCalls += 1; await flush(); } },
    invoke: async (name, args) => {
      nativeCalls.push([name, JSON.parse(JSON.stringify(args))]);
      return native(name, args, () => applyNative(name, args));
    },
    applyActiveProjectTemplateXml: (projectXml) => {
      context.activeTemplateLocalInfo.value = { xmlContent: projectXml };
      appliedXml.push(projectXml);
    },
    hydrateProjectAudioVolumes: () => { hydrationCalls += 1; },
    stopNarrationAudioPreview: () => { audioStopCalls += 1; },
    stopNarrationTrackPlayback: () => { trackStopCalls += 1; },
    refreshInterviewVideoAssets: async (projectXml, projectDir) => {
      refreshes.push([projectXml, projectDir]);
      await refresh(projectXml, projectDir);
    },
    syncDownloadedInterviewAssetIds: () => {},
    console: { log: (...args) => logs.push(args), error: (...args) => consoleErrors.push(args) },
    systemMessage: { error: (message) => errors.push(message), info: (message) => infos.push(message) },
  };
  context.selectedInterviewMediaAssetId = ref('interview');
  context.selectedInterviewSegmentIndex = computed(() =>
    context.selectedVideoAssetId.value === 'video-second' ? 1 : 0,
  );
  context.selectedInterviewPrimaryVideo = computed(() => ({
    assetId: context.selectedVideoAssetId.value,
  }));
  const submissions = [];
  const signals = [];
  const statusCalls = [];
  const waits = [];
  const logs = [];
  const errors = [];
  const consoleErrors = [];
  const infos = [];
  const nativeCalls = [];
  const appliedXml = [];
  const refreshes = [];
  const submittedSegments = new Map();
  let flushCalls = 0;
  let hydrationCalls = 0;
  let audioStopCalls = 0;
  let trackStopCalls = 0;
  let diskXml = initialXml;
  const directChildren = (node, name) => [...node.children].filter((child) => child.tagName === name);
  const parseXml = (content) => new Parser().parseFromString(content, 'text/xml');
  const mediaTarget = (doc, id, voiceOnly) => voiceOnly
    ? [...doc.querySelectorAll('track[id="recording"] > clip')].find((clip) => clip.getAttribute('id') === id)
    : [...doc.querySelectorAll('media-asset[special="true"] > default-asset > asset')].find((asset) => asset.getAttribute('id') === id);
  const getPath = (node) => node.tagName === 'asset' ? node.getAttribute('filepath') : node.querySelector('filepath').textContent;
  const setPath = (node, path) => {
    if (node.tagName === 'asset') node.setAttribute('filepath', path);
    else node.querySelector('filepath').textContent = path;
  };
  function applyNative(name, args) {
    assert.equal(args.projectDir, '/project/666');
    const patch = name === 'update_project_interview_avatar' ? args.patch : args;
    assert.ok(['update_project_interview_avatar', 'set_project_interview_mode'].includes(name));
    const doc = parseXml(diskXml);
    const category = [...doc.querySelectorAll('media-asset[special="true"]')]
      .find((node) => node.getAttribute('id') === patch.mediaAssetId);
    const segment = directChildren(category, 'segments')[patch.segmentIndex];
    const oldMode = segment.getAttribute('preview-mode') || 'original';
    if (name === 'set_project_interview_mode') {
      assert.equal(patch.mode, 'original');
      if (oldMode === 'digital-avatar') {
        for (const sub of directChildren(segment, 'subSegments')) {
          const node = mediaTarget(doc, sub.getAttribute('asset-id'), sub.getAttribute('voiceOnly') === 'true');
          const oldPath = getPath(node);
          assert.ok(node.hasAttribute('backup'));
          setPath(node, node.getAttribute('backup'));
          node.setAttribute('backup', oldPath);
        }
      }
      segment.setAttribute('preview-mode', 'original');
    } else {
      for (const update of patch.updates) {
        const node = mediaTarget(doc, update.assetId, update.voiceOnly);
        if (patch.activate) {
          if (oldMode !== 'digital-avatar') node.setAttribute('backup', getPath(node));
          setPath(node, update.mediaUrl);
        } else {
          if (oldMode === 'digital-avatar') setPath(node, node.getAttribute('backup'));
          node.setAttribute('backup', update.mediaUrl);
        }
      }
      segment.setAttribute('preview-mode', patch.activate ? 'digital-avatar' : 'original');
    }
    diskXml = new XMLSerializer().serializeToString(doc);
    return diskXml;
  }
  const bindings = runInNewContext(`
    const interviewAvatarControllers = new Map();
    const interviewAvatarProcessingIds = reactive(new Set());
    const interviewVideoCandidateProcessingIds = reactive(new Set());
    const specialMediaAssetUploadIds = reactive(new Set());
    const materialImportRunning = ref(false);
    const materialProcessingBusy = ${bindingCode('materialProcessingBusy')};
    let interviewMediaWriteQueue = Promise.resolve();
    const DEFAULT_INTERVIEW_AVATAR_STATE = ${bindingCode('DEFAULT_INTERVIEW_AVATAR_STATE')};
    const selectedInterviewAvatarState = ${bindingCode('selectedInterviewAvatarState')};
    ${functionCode('cancelInterviewAvatarProcessing')}
    ${functionCode('queueInterviewMediaWrite')}
    ${functionCode('handleInterviewModeChange')}
    ({ selectedInterviewAvatarState, interviewAvatarControllers,
      interviewAvatarProcessingIds, materialProcessingBusy,
      cancelInterviewAvatarProcessing, handleInterviewModeChange });
  `, context);
  return {
    ...context, ...bindings, store, storageData, submissions, signals, statusCalls, waits, logs, errors, infos, consoleErrors,
    nativeCalls, appliedXml, refreshes,
    get flushCalls() { return flushCalls; },
    get hydrationCalls() { return hydrationCalls; },
    get audioStopCalls() { return audioStopCalls; },
    get trackStopCalls() { return trackStopCalls; },
    get diskXml() { return diskXml; },
    media(id) {
      const doc = parseXml(context.activeTemplateLocalInfo.value.xmlContent);
      const node = mediaTarget(doc, id, id.startsWith('audio'));
      return { filepath: getPath(node), backup: node.getAttribute('backup') };
    },
    segment(index = 0) {
      const doc = parseXml(context.activeTemplateLocalInfo.value.xmlContent);
      return directChildren(doc.querySelector('media-asset[special="true"]'), 'segments')[index];
    },
    state(index = 0) { return store.get('/project/666', 'interview')?.avatars[index]; },
  };
}

test('selected interviews submit fixed candidate zero without generatedText and update only their own audio and video XML', async () => {
  const ui = harness();
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  await ui.handleInterviewModeChange('digital-avatar');
  assert.deepEqual(ui.media('video-first'), {
    filepath: 'https://example.test/avatar-0-1.mp4', backup: 'https://example.test/original-first.mp4',
  });
  assert.deepEqual(ui.media('audio-first'), {
    filepath: 'https://example.test/avatar-0-0.wav', backup: 'https://example.test/original-first.wav',
  });
  assert.deepEqual(ui.media('video-second'), { filepath: 'https://example.test/original-second.mp4', backup: null });
  ui.selectedVideoAssetId.value = 'video-second';
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  await ui.handleInterviewModeChange('digital-avatar');
  assert.deepEqual(ui.submissions, [
    { sourceTaskId: 'source-video-task', segmentIndex: 0, originalVideoCandidateIndex: 0, useCache: true },
    { sourceTaskId: 'source-video-task', segmentIndex: 1, originalVideoCandidateIndex: 0, useCache: true },
  ]);
  assert.deepEqual(ui.logs, [[completionFor(0)], [completionFor(1)]]);
  assert.equal(ui.nativeCalls.length, 2);
  assert.deepEqual(ui.nativeCalls[0], ['update_project_interview_avatar', {
    projectDir: '/project/666', patch: { mediaAssetId: 'interview', segmentIndex: 0, activate: true, updates: [
      { subSegmentIndex: 0, assetId: 'audio-first', voiceOnly: true, mediaUrl: 'https://example.test/avatar-0-0.wav' },
      { subSegmentIndex: 1, assetId: 'video-first', voiceOnly: false, mediaUrl: 'https://example.test/avatar-0-1.mp4' },
    ] },
  }]);
  assert.deepEqual(ui.media('video-second'), {
    filepath: 'https://example.test/avatar-1-0.mp4', backup: 'https://example.test/original-second.mp4',
  });
  assert.deepEqual(ui.media('audio-second'), {
    filepath: 'https://example.test/avatar-1-1.wav', backup: 'https://example.test/original-second.wav',
  });
  assert.equal(ui.segment(0).getAttribute('preview-mode'), 'digital-avatar');
  assert.equal(ui.segment(1).getAttribute('preview-mode'), 'digital-avatar');
  const saved = new Parser().parseFromString(ui.activeTemplateLocalInfo.value.xmlContent, 'text/xml');
  const audioClip = saved.querySelector('clip[id="audio-first"]');
  assert.equal(audioClip.getAttribute('starttime'), '79520');
  assert.equal(audioClip.getAttribute('endtime'), '81400');
  assert.equal(audioClip.getAttribute('volumn'), '71');
  assert.equal(saved.querySelector('track[id="recording"]').getAttribute('volumn'), '83');
  assert.equal(saved.querySelector('ducking').getAttribute('depth'), '0.5');
  assert.equal(ui.flushCalls, 2);
  assert.equal(ui.hydrationCalls, 2);
  assert.equal(ui.audioStopCalls, 2);
  assert.equal(ui.refreshes.length, 2);
  assert.equal(ui.activeTemplateLocalInfo.value.xmlContent, ui.diskXml);
  assert.equal(ui.state(0).submitted, true);
  assert.equal(ui.state(1).submitted, true);
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'digital-avatar');
  assert.equal(ui.selectedInterviewAvatarState.value.loading, false);
  assert.deepEqual(ui.errors, []);
});

test('the label changes only after POST returns a valid taskId and stays submitted throughout status polling', async () => {
  const submission = deferred();
  const queried = deferred();
  const completion = deferred();
  const ui = harness({
    submit: () => submission.promise,
    status: () => { queried.resolve(); return completion.promise; },
  });
  const task = ui.handleInterviewModeChange('digital-avatar');
  assert.equal(ui.state().mode, 'digital-avatar');
  assert.equal(ui.state().loading, true);
  assert.equal(ui.state().submitted, false);
  assert.equal(ui.statusCalls.length, 0);
  submission.resolve({ code: 0, data: { taskId: 'fresh-avatar-task' } });
  await queried.promise;
  assert.equal(ui.state().loading, true);
  assert.equal(ui.state().submitted, true);
  assert.equal(ui.state().avatarTaskId, 'fresh-avatar-task');
  assert.match([...ui.storageData.values()].join(''), /fresh-avatar-task/);
  assert.equal(ui.logs.length, 0);
  completion.resolve(completed);
  await task;
  assert.equal(ui.state().loading, false);
  assert.equal(ui.state().submitted, true);
  assert.deepEqual(ui.logs, [[completed]]);
});

test('avatar generation keeps the project preview/export processing gate busy until completion', async () => {
  const queried = deferred();
  const completion = deferred();
  const ui = harness({ status: () => { queried.resolve(); return completion.promise; } });

  assert.equal(ui.materialProcessingBusy.value, false);
  const task = ui.handleInterviewModeChange('digital-avatar');
  await queried.promise;
  assert.equal(ui.interviewAvatarProcessingIds.size, 1);
  assert.equal(ui.materialProcessingBusy.value, true);

  completion.resolve(completed);
  await task;
  assert.equal(ui.interviewAvatarProcessingIds.size, 0);
  assert.equal(ui.materialProcessingBusy.value, false);
});

test('processing status queries are sequential and completed media is saved and refreshed exactly once', async () => {
  let inFlight = 0;
  let calls = 0;
  const ui = harness({ status: async () => {
    assert.equal(++inFlight, 1);
    await Promise.resolve();
    inFlight -= 1;
    return ++calls < 3 ? { data: { status: 'processing' } } : completed;
  } });
  await ui.handleInterviewModeChange('digital-avatar');
  assert.equal(calls, 3);
  assert.deepEqual(ui.waits, [3000, 3000]);
  assert.deepEqual(ui.logs, [[completed]]);
  assert.equal(ui.nativeCalls.length, 1);
  assert.equal(ui.refreshes.length, 1);
  assert.equal(ui.media('video-first').filepath, 'https://example.test/avatar-0-1.mp4');
  assert.equal(ui.interviewAvatarControllers.size, 0);
});

test('busy avatar requests are ignored while a later click on the already-selected tab regenerates', async () => {
  const submission = deferred();
  const ui = harness({ submit: () => submission.promise });
  const task = ui.handleInterviewModeChange('digital-avatar');
  await ui.handleInterviewModeChange('digital-avatar');
  assert.equal(ui.submissions.length, 1);
  assert.equal(ui.interviewAvatarControllers.size, 1);
  submission.resolve({ code: 0, data: { taskId: 'avatar-task' } });
  await task;
  assert.equal(ui.state().mode, 'digital-avatar');
  await ui.handleInterviewModeChange('digital-avatar');
  assert.equal(ui.submissions.length, 2);
  assert.equal(ui.logs.length, 2);
  assert.equal(ui.state().submitted, true);
});

test('the original tab never submits, can be selected while polling and is not forced back on completion', async () => {
  const queried = deferred();
  const completion = deferred();
  const ui = harness({ status: () => { queried.resolve(); return completion.promise; } });
  await ui.handleInterviewModeChange('original');
  assert.equal(ui.submissions.length, 0);
  const task = ui.handleInterviewModeChange('digital-avatar');
  await queried.promise;
  await ui.handleInterviewModeChange('original');
  assert.equal(ui.state().mode, 'original');
  assert.equal(ui.state().loading, true);
  assert.equal(ui.state().submitted, true);
  assert.equal(ui.submissions.length, 1);
  completion.resolve(completed);
  await task;
  assert.equal(ui.state().mode, 'original');
  assert.equal(ui.state().loading, false);
  assert.equal(ui.state().submitted, true);
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  assert.deepEqual(ui.media('video-first'), {
    filepath: 'https://example.test/original-first.mp4', backup: 'https://example.test/avatar-0-1.mp4',
  });
  assert.deepEqual(ui.media('audio-first'), {
    filepath: 'https://example.test/original-first.wav', backup: 'https://example.test/avatar-0-0.wav',
  });
  assert.equal(ui.nativeCalls.at(-1)[1].patch.activate, false);
});

test('switching back swaps original and avatar audio/video paths together without another POST', async () => {
  const ui = harness();
  await ui.handleInterviewModeChange('digital-avatar');
  await ui.handleInterviewModeChange('original');
  assert.equal(ui.submissions.length, 1);
  assert.deepEqual(ui.nativeCalls.at(-1), ['set_project_interview_mode', {
    projectDir: '/project/666', mediaAssetId: 'interview', segmentIndex: 0, mode: 'original',
  }]);
  assert.deepEqual(ui.media('video-first'), {
    filepath: 'https://example.test/original-first.mp4', backup: 'https://example.test/avatar-0-1.mp4',
  });
  assert.deepEqual(ui.media('audio-first'), {
    filepath: 'https://example.test/original-first.wav', backup: 'https://example.test/avatar-0-0.wav',
  });
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  assert.equal(ui.selectedInterviewAvatarState.value.submitted, true);
  const switchedXml = ui.activeTemplateLocalInfo.value.xmlContent;
  await ui.handleInterviewModeChange('original');
  assert.equal(ui.activeTemplateLocalInfo.value.xmlContent, switchedXml, 'original mode is idempotent and never swaps into avatar');
  assert.equal(ui.submissions.length, 1);
});

test('regeneration replaces active avatar paths while preserving original backups across repeated clicks', async () => {
  let generation = 0;
  const ui = harness({ status: async () => completionFor(0, `-v${++generation}`) });
  for (const version of [1, 2]) {
    await ui.handleInterviewModeChange('digital-avatar');
    assert.equal(ui.selectedInterviewAvatarState.value.mode, 'digital-avatar');
    assert.deepEqual(ui.media('video-first'), {
      filepath: `https://example.test/avatar-0-1-v${version}.mp4`, backup: 'https://example.test/original-first.mp4',
    });
    assert.deepEqual(ui.media('audio-first'), {
      filepath: `https://example.test/avatar-0-0-v${version}.wav`, backup: 'https://example.test/original-first.wav',
    });
  }
  assert.equal(ui.submissions.length, 2, 'clicking selected avatar always regenerates rather than merely swapping backup');
  await ui.handleInterviewModeChange('original');
  assert.equal(ui.media('video-first').backup, 'https://example.test/avatar-0-1-v2.mp4');
  assert.equal(ui.media('audio-first').backup, 'https://example.test/avatar-0-0-v2.wav');
  await ui.handleInterviewModeChange('digital-avatar');
  assert.equal(ui.submissions.length, 3, 'returning from original starts a new generation');
  assert.equal(ui.media('video-first').filepath, 'https://example.test/avatar-0-1-v3.mp4');
  assert.equal(ui.media('video-first').backup, 'https://example.test/original-first.mp4');
});

test('reopened projects read applied XML mode and can restore original media even without source task cache', async () => {
  const first = harness();
  await first.handleInterviewModeChange('digital-avatar');
  const reopened = harness({ remember: false, initialXml: first.diskXml });
  assert.equal(reopened.selectedInterviewAvatarState.value.mode, 'digital-avatar');
  assert.equal(reopened.selectedInterviewAvatarState.value.submitted, true);
  await reopened.handleInterviewModeChange('original');
  assert.equal(reopened.selectedInterviewAvatarState.value.mode, 'original');
  assert.equal(reopened.media('video-first').filepath, 'https://example.test/original-first.mp4');
  assert.equal(reopened.media('audio-first').filepath, 'https://example.test/original-first.wav');
  assert.equal(reopened.nativeCalls.length, 1);
  assert.equal(reopened.submissions.length, 0);
  assert.deepEqual(reopened.errors, []);
});

test('original chosen while a completed result waits for the write queue saves it as backup without activation', async () => {
  const entered = deferred();
  const release = deferred();
  let flushes = 0;
  const ui = harness({ flush: async () => {
    if (++flushes === 1) { entered.resolve(); await release.promise; }
  } });
  const generation = ui.handleInterviewModeChange('digital-avatar');
  await entered.promise;
  assert.equal(ui.nativeCalls.length, 0);
  const original = ui.handleInterviewModeChange('original');
  assert.equal(ui.state().switching, true);
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  await ui.handleInterviewModeChange('original');
  release.resolve();
  await Promise.all([generation, original]);
  assert.equal(ui.nativeCalls.length, 2, 'repeated original clicks during switching do not queue duplicate writes');
  assert.equal(ui.nativeCalls[0][1].patch.activate, false);
  assert.equal(ui.nativeCalls[1][0], 'set_project_interview_mode');
  assert.equal(ui.selectedInterviewAvatarState.value.loading, false);
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  assert.deepEqual(ui.media('video-first'), {
    filepath: 'https://example.test/original-first.mp4', backup: 'https://example.test/avatar-0-1.mp4',
  });
  assert.deepEqual(ui.media('audio-first'), {
    filepath: 'https://example.test/original-first.wav', backup: 'https://example.test/avatar-0-0.wav',
  });
});

test('an original click during an in-flight native avatar save is serialized after save and UI refresh', async () => {
  const writing = deferred();
  const finishWrite = deferred();
  const refreshing = deferred();
  const finishRefresh = deferred();
  let refreshes = 0;
  const ui = harness({
    native: async (name, args, apply) => {
      if (name === 'update_project_interview_avatar') {
        writing.resolve();
        await finishWrite.promise;
      }
      return apply();
    },
    refresh: async () => {
      if (++refreshes === 1) { refreshing.resolve(); await finishRefresh.promise; }
    },
  });
  const generation = ui.handleInterviewModeChange('digital-avatar');
  await writing.promise;
  assert.equal(ui.nativeCalls[0][1].patch.activate, true);
  const original = ui.handleInterviewModeChange('original');
  assert.equal(ui.nativeCalls.length, 1);
  finishWrite.resolve();
  await refreshing.promise;
  assert.equal(ui.nativeCalls.length, 1, 'the next native write waits until the previous UI refresh ends');
  finishRefresh.resolve();
  await Promise.all([generation, original]);
  assert.deepEqual(ui.nativeCalls.map(([name]) => name), ['update_project_interview_avatar', 'set_project_interview_mode']);
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  assert.equal(ui.selectedInterviewAvatarState.value.loading, false);
  assert.deepEqual(ui.media('video-first'), {
    filepath: 'https://example.test/original-first.mp4', backup: 'https://example.test/avatar-0-1.mp4',
  });
  assert.deepEqual(ui.media('audio-first'), {
    filepath: 'https://example.test/original-first.wav', backup: 'https://example.test/avatar-0-0.wav',
  });
});

test('native save failures do not activate unsaved avatar media or replace active project XML', async () => {
  const ui = harness({ native: async () => { throw new Error('XML write failed'); } });
  await ui.handleInterviewModeChange('digital-avatar');
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  assert.equal(ui.selectedInterviewAvatarState.value.loading, false);
  assert.equal(ui.selectedInterviewAvatarState.value.submitted, true);
  assert.equal(ui.activeTemplateLocalInfo.value.xmlContent, xml);
  assert.equal(ui.diskXml, xml);
  assert.equal(ui.refreshes.length, 0);
  assert.equal(ui.logs.length, 0);
  assert.deepEqual(ui.errors, ['XML write failed']);
});

test('failed restoration retains the applied avatar mode and releases switching guards', async () => {
  const ui = harness({ native: async (name, args, apply) => {
    if (name === 'set_project_interview_mode') throw new Error('restore failed');
    return apply();
  } });
  await ui.handleInterviewModeChange('digital-avatar');
  const avatarXml = ui.activeTemplateLocalInfo.value.xmlContent;
  await ui.handleInterviewModeChange('original');
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'digital-avatar');
  assert.equal(ui.selectedInterviewAvatarState.value.loading, false);
  assert.equal(ui.state().switching, false);
  assert.equal(ui.activeTemplateLocalInfo.value.xmlContent, avatarXml);
  assert.equal(ui.diskXml, avatarXml);
  assert.deepEqual(ui.errors, ['restore failed']);
});

test('malformed completed media is rejected before native writes or UI refreshes', async () => {
  for (const response of [
    { data: { status: 'completed', sub_segments: [] } },
    { ...completed, data: { ...completed.data, segment_index: 1 } },
    { ...completed, data: { ...completed.data, source_task_id: 'unrelated-source' } },
  ]) {
    const ui = harness({ status: async () => response });
    await ui.handleInterviewModeChange('digital-avatar');
    assert.equal(ui.nativeCalls.length, 0);
    assert.equal(ui.refreshes.length, 0);
    assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
    assert.equal(ui.activeTemplateLocalInfo.value.xmlContent, xml);
    assert.equal(ui.errors.length, 1);
  }
});

test('failed submissions or missing task IDs restore the original mode and release the loading guard', async () => {
  for (const submit of [
    async () => { throw new Error('network failed'); },
    async () => ({ code: 403, msg: 'not allowed' }),
    async () => ({ code: 0, data: {} }),
  ]) {
    const ui = harness({ submit });
    await ui.handleInterviewModeChange('digital-avatar');
    assert.equal(ui.state().loading, false);
    assert.equal(ui.state().submitted, false);
    assert.equal(ui.state().mode, 'original');
    assert.equal(ui.statusCalls.length, 0);
    assert.equal(ui.interviewAvatarControllers.size, 0);
    assert.equal(ui.errors.length, 1);
    assert.equal(ui.logs.length, 0);
  }
});

test('failed status queries restore loading while preserving the successful-submit regeneration label', async () => {
  const ui = harness({ status: async () => ({ code: 0, data: { status: 'failed', error_message: 'avatar model failed' } }) });
  await ui.handleInterviewModeChange('digital-avatar');
  assert.equal(ui.state().loading, false);
  assert.equal(ui.state().submitted, true);
  assert.equal(ui.state().mode, 'digital-avatar');
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original', 'failed generation cannot activate unsaved media');
  assert.equal(ui.interviewAvatarControllers.size, 0);
  assert.deepEqual(ui.errors, ['avatar model failed']);
  assert.equal(ui.logs.length, 0);
});

test('missing source cache asks for reimport, readonly projects do not submit, and ordinary/unknown tabs are ignored', async () => {
  const missing = harness({ remember: false });
  assert.equal(missing.selectedInterviewAvatarState.value.mode, 'original');
  await missing.handleInterviewModeChange('digital-avatar');
  assert.equal(missing.submissions.length, 0);
  assert.match(missing.errors[0], /重新一键导入/);

  const readonly = harness();
  readonly.activeProjectReadOnly.value = true;
  await readonly.handleInterviewModeChange('digital-avatar');
  assert.equal(readonly.submissions.length, 0);
  assert.match(readonly.errors[0], /只读/);
  readonly.state().mode = 'digital-avatar';
  await readonly.handleInterviewModeChange('original');
  assert.equal(readonly.state().mode, 'digital-avatar');
  assert.equal(readonly.nativeCalls.length, 0);
  assert.equal(readonly.selectedInterviewAvatarState.value.mode, 'original');

  const ignored = harness();
  await ignored.handleInterviewModeChange('unknown');
  ignored.selectedVideoIsInterview.value = false;
  await ignored.handleInterviewModeChange('digital-avatar');
  assert.equal(ignored.selectedInterviewAvatarState.value.mode, 'original');
  assert.equal(ignored.submissions.length, 0);
  assert.deepEqual(ignored.errors, []);
});

test('one-click import processing blocks avatar generation before any submission starts', async () => {
  const ui = harness();
  ui.importing.value = true;
  await ui.handleInterviewModeChange('digital-avatar');
  assert.equal(ui.submissions.length, 0);
  assert.equal(ui.state().loading, false);
  assert.match(ui.infos[0], /正在处理中/);
});

test('media preparation or composition blocks avatar and original writes before any network requests', async () => {
  const ui = harness();
  ui.projectAudioControlsLocked.value = true;
  await ui.handleInterviewModeChange('digital-avatar');
  await ui.handleInterviewModeChange('original');
  assert.equal(ui.submissions.length, 0);
  assert.equal(ui.nativeCalls.length, 0);
  assert.equal(ui.state().loading, false);
  assert.equal(ui.state().switching, false);
  assert.equal(ui.infos.length, 2);
  assert.match(ui.infos[0], /准备|合成/);
});

test('cancelling a job ignores late submit and completed responses without leaking errors or loading state', async () => {
  for (const stage of ['submit', 'status']) {
    const pending = deferred();
    const entered = deferred();
    const ui = harness({
      submit: stage === 'submit' ? () => { entered.resolve(); return pending.promise; } : undefined,
      status: stage === 'status' ? () => { entered.resolve(); return pending.promise; } : undefined,
    });
    const task = ui.handleInterviewModeChange('digital-avatar');
    await entered.promise;
    ui.cancelInterviewAvatarProcessing();
    assert.equal(ui.signals[0].aborted, true);
    assert.equal(ui.state().loading, false);
    assert.equal(ui.interviewAvatarControllers.size, 0);
    pending.resolve(stage === 'submit' ? { code: 0, data: { taskId: 'late-task' } } : completed);
    await task;
    assert.equal(ui.state().submitted, stage === 'status');
    assert.deepEqual(ui.logs, []);
    assert.deepEqual(ui.errors, []);
  }
});

test('switching project ID or directory ignores a late response even before explicit cancellation runs', async () => {
  for (const change of ['directory', 'backendId']) {
    const pending = deferred();
    const entered = deferred();
    const ui = harness({ status: () => { entered.resolve(); return pending.promise; } });
    const task = ui.handleInterviewModeChange('digital-avatar');
    await entered.promise;
    if (change === 'directory') ui.activeProjectDir.value = '/project/777';
    else ui.activeBackendProjectId.value = '777';
    pending.resolve(completed);
    await task;
    assert.equal(ui.signals[0].aborted, true);
    assert.equal(ui.state().loading, false);
    assert.deepEqual(ui.logs, []);
    assert.deepEqual(ui.errors, []);
    assert.equal(ui.interviewAvatarControllers.size, 0);
  }
});

test('switching video selection preserves same-project background jobs and isolates segment state and payloads', async () => {
  const pending = [deferred(), deferred()];
  const entered = [deferred(), deferred()];
  const ui = harness({
    submit: async (payload) => ({ code: 0, data: { taskId: `avatar-${payload.segmentIndex}` } }),
    status: (id) => {
      const index = Number(id.at(-1));
      entered[index].resolve();
      return pending[index].promise;
    },
  });
  const first = ui.handleInterviewModeChange('digital-avatar');
  await entered[0].promise;
  ui.selectedVideoAssetId.value = 'video-second';
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  assert.equal(ui.selectedInterviewAvatarState.value.loading, false);
  assert.equal(ui.state(0).loading, true);
  const second = ui.handleInterviewModeChange('digital-avatar');
  await entered[1].promise;
  assert.equal(ui.interviewAvatarControllers.size, 2);
  pending[0].resolve(completionFor(0));
  await first;
  assert.equal(ui.signals[0].aborted, false);
  assert.equal(ui.state(0).loading, false);
  assert.equal(ui.state(1).loading, true);
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'digital-avatar');
  assert.equal(ui.selectedInterviewAvatarState.value.loading, true);
  assert.equal(ui.selectedVideoAssetId.value, 'video-second');
  pending[1].resolve(completionFor(1));
  await second;
  assert.equal(ui.state(1).loading, false);
  assert.equal(ui.state(0).avatarTaskId, 'avatar-0');
  assert.equal(ui.state(1).avatarTaskId, 'avatar-1');
  assert.deepEqual(ui.submissions.map((payload) => [payload.segmentIndex, payload.originalVideoCandidateIndex]), [[0, 0], [1, 0]]);
  assert.deepEqual(ui.logs.map((args) => args[0].data.segment_index), [0, 1]);
  assert.equal(ui.media('video-first').filepath, 'https://example.test/avatar-0-1.mp4');
  assert.equal(ui.media('video-second').filepath, 'https://example.test/avatar-1-0.mp4');
});

test('filtered cancellation does not abort another category/project and an old finally cannot release a replacement job', async () => {
  const firstSubmit = deferred();
  const secondSubmit = deferred();
  let call = 0;
  const ui = harness({ submit: () => ++call === 1 ? firstSubmit.promise : secondSubmit.promise });
  const first = ui.handleInterviewModeChange('digital-avatar');
  ui.cancelInterviewAvatarProcessing('/project/other', 'interview');
  ui.cancelInterviewAvatarProcessing('/project/666', 'other-category');
  assert.equal(ui.signals[0].aborted, false);
  assert.equal(ui.state().loading, true);
  ui.cancelInterviewAvatarProcessing('/project/666', 'interview');
  const second = ui.handleInterviewModeChange('digital-avatar');
  assert.equal(ui.submissions.length, 2);
  firstSubmit.resolve({ code: 0, data: { taskId: 'cancelled-old-task' } });
  await first;
  assert.equal(ui.state().loading, true);
  assert.equal(ui.interviewAvatarControllers.size, 1);
  secondSubmit.resolve({ code: 0, data: { taskId: 'replacement-task' } });
  await second;
  assert.equal(ui.state().loading, false);
  assert.equal(ui.state().avatarTaskId, 'replacement-task');
  assert.deepEqual(ui.statusCalls, ['replacement-task']);
  assert.deepEqual(ui.logs, [[completed]]);
});

test('replacing source task data while an old job is running cancels old completion without altering the new source record', async () => {
  const pending = deferred();
  const entered = deferred();
  const ui = harness({ status: () => { entered.resolve(); return pending.promise; } });
  const oldState = ui.state();
  const task = ui.handleInterviewModeChange('digital-avatar');
  await entered.promise;
  ui.store.remember('/project/666', 'interview', 'new-source-task', sourceResult);
  assert.notEqual(ui.state(), oldState);
  assert.equal(ui.selectedInterviewAvatarState.value.mode, 'original');
  pending.resolve(completed);
  await task;
  assert.equal(ui.signals[0].aborted, true);
  assert.equal(oldState.loading, false);
  assert.equal(ui.state().submitted, false);
  assert.equal(ui.state().loading, false);
  assert.deepEqual(ui.logs, []);
  assert.deepEqual(ui.errors, []);
});
