import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compile, computed, createSSRApp, h, reactive, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { compileScript, parse } from 'vue/compiler-sfc';
import {
  assertNarrationVideoResponse,
  parseSpecialVideoSegments,
  pollNarrationVideoStatus,
  throwIfNarrationVideoAborted,
} from '../src/utils/narrationVideo.js';
import {
  summarizeInterviewError,
  summarizeInterviewStatusResponse,
} from '../src/utils/interviewDiagnostics.js';

const source = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'special-media-upload-test' });
const code = descriptor.scriptSetup.content;
const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const DOMParser = new JSDOM('').window.DOMParser;
const stateSource = (name) => {
  const state = script.scriptSetupAst.filter((node) => node.type === 'VariableDeclaration')
    .flatMap((node) => node.declarations).find((node) => node.id.name === name);
  assert.ok(state, `missing component state: ${name}`);
  return code.slice(state.init.start, state.init.end);
};
const functionSource = (name) => {
  const node = script.scriptSetupAst.find((node) => node.type === 'FunctionDeclaration' && node.id.name === name);
  assert.ok(node, `missing component function: ${name}`);
  return code.slice(node.start, node.end);
};
const functions = ['isSpecialMediaAssetUploading', 'isSpecialMediaAssetTranscoding', 'uploadSpecialMediaSourceToBos', 'uploadSpecialMediaAsset', 'cancelSpecialMediaAssetProcessing', 'requestOneClickImport', 'blockWhileMaterialImporting', 'isSuccessfulBosPresignedUrlResponse', 'normalizeBackendId'].map(functionSource).join('\n');
const parsers = runInNewContext(`
  ${['parseMediaAssetElement', 'parseTemplateSegments', 'parseTemplateSegmentsFromText', 'parseMediaAssetText', 'parseAssetTags', 'getElementText', 'getAttributeValue'].map(functionSource).join('\n')}
  ({ parseTemplateSegments, parseTemplateSegmentsFromText });
`, { DOMParser, formatMaterialDurationRange: () => '--' });

const selectedFileSha256 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const returnedUrl = 'https://bos.example.test/download.mp4';
const transcodedPath = '/aicut/custom/uploadTmp/test-video_1794356895123.mp4';
const preparedVideo = {
  filePath: transcodedPath,
  fileSha256: selectedFileSha256,
  sourceFileSha256: 'abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd',
  cacheHit: false,
};
const completedResult = { result: 0, description: 'ok', data: { status: 'completed', task_id: 'video-task', segments: [] } };
const interviewXml = `<xmeml><template>
  <media-asset id="xml-interview" name="普通分类" />
  <media-asset special="true" id="xml-interview" name="店内采访">
    <segments duration="10000" prompt="第一个问题"><subSegments start="0" end="10000" voiceOnly="true" /></segments>
    <segments duration="10000" prompt="第二个问题"><subSegments start="10000" end="20000" voiceOnly="false" /></segments>
  </media-asset>
</template></xmeml>`;
function harness({
  picker = async () => '/tmp/test-video.mp4',
  transcode = async () => ({ ...preparedVideo }),
  upload = async () => ({}),
  download = async () => ({ code: 0, data: { url: returnedUrl } }),
  submit = async () => ({ code: 0, data: { taskId: 'video-task' } }),
  status = async () => completedResult,
  applyResult = async () => {},
  xml = interviewXml,
  projectId = 'test-project',
  templateResolution = { width: 1920, height: 1080 },
} = {}) {
  let pickCount = 0;
  let uploadCount = 0;
  const errors = [];
  const infos = [];
  const normalImports = [];
  const downloadPaths = [];
  const transcodePaths = [];
  const transcodeRequests = [];
  const uploadPaths = [];
  const logs = [];
  const diagnosticLogs = [];
  const submissions = [];
  const statusCalls = [];
  const appliedResults = [];
  const sourceTaskIds = [];
  const activeProjectReadOnly = ref(false);
  const context = {
    computed,
    reactive,
    ref,
    AbortController,
    assertNarrationVideoResponse,
    throwIfNarrationVideoAborted,
    parseSpecialVideoSegments: (content, id) => parseSpecialVideoSegments(content, id, DOMParser),
    pollNarrationVideoStatus: (id, options) => pollNarrationVideoStatus(id, { ...options, wait: async () => {} }),
    appendInterviewDiagnosticLog: async (event, details, level = 'info') => {
      diagnosticLogs.push({ event, details, level });
    },
    summarizeInterviewError,
    summarizeInterviewStatusResponse,
    activeProjectReadOnly,
    activeBackendProjectId: ref(projectId),
    activeProjectDir: ref(`/project/${projectId}`),
    activeTemplateLocalInfo: ref({ xmlContent: xml }),
    activeTemplateResolution: ref(templateResolution),
    pickMp4VideoPath: async () => { pickCount += 1; return picker(); },
    invoke: async (command, args) => {
      if (command === 'transcode_special_interview_video') {
        transcodePaths.push(args.inputPath);
        transcodeRequests.push({ ...args });
        return transcode(args.inputPath, args);
      }
      throw new Error(`unexpected native command: ${command}`);
    },
    getStoredUploadBucket: () => 'test-video',
    getStoredTenantId: () => 'test-tenant',
    getUploadCredential: async () => ({}),
    normalizeBosUploadCredential: () => ({
      bucket: 'test-video', objectKeyPrefix: `test-tenant/${projectId}/tmp/`,
      endpoint: 'https://bos.example.test', accessKeyId: 'test-ak',
      secretAccessKey: 'test-sk', sessionToken: 'test-token',
    }),
    createRandomBosVideoFileName: () => 'test.mp4',
    uploadLocalMp4ToBos: async (options) => {
      uploadCount += 1;
      uploadPaths.push(options.filePath);
      return upload(options);
    },
    encodeBase64Url: (value) => Buffer.from(value, 'utf8').toString('base64url'),
    getBosDownloadUrl: async (path) => { downloadPaths.push(path); return download(path); },
    submitNarrationVideo: async (data, options) => {
      submissions.push(JSON.parse(JSON.stringify(data)));
      return submit(data, options);
    },
    getNarrationVideoStatus: async (id, options) => { statusCalls.push(id); return status(id, options); },
    cancelInterviewAvatarProcessing() {},
    cancelInterviewVideoCandidateProcessing() {},
    applyInterviewVideoResult: async (...args) => {
      args[4]();
      appliedResults.push(args.slice(0, 4));
      sourceTaskIds.push(args[5]);
      await applyResult(...args);
    },
    requestOneClickImportTarget: (target) => normalImports.push(target),
    systemMessage: {
      error: (message) => errors.push(message),
      info: (message) => infos.push(message),
    },
    console: { log: (...args) => logs.push(args), error() {}, warn() {} },
  };
  const bindings = runInNewContext(`
    const specialMediaAssetUploadIds = ${stateSource('specialMediaAssetUploadIds')};
    const specialMediaAssetTranscodingIds = ${stateSource('specialMediaAssetTranscodingIds')};
    const interviewAvatarProcessingIds = reactive(new Set());
    const interviewVideoCandidateProcessingIds = reactive(new Set());
    const materialImportRunning = ref(false);
    const materialProcessingBusy = ${stateSource('materialProcessingBusy')};
    const specialMediaAssetControllers = new Map();
    ${functions}
    ({ specialMediaAssetUploadIds, specialMediaAssetTranscodingIds, materialImportRunning, materialProcessingBusy, isSpecialMediaAssetUploading, isSpecialMediaAssetTranscoding, uploadSpecialMediaAsset, cancelSpecialMediaAssetProcessing, requestOneClickImport, blockWhileMaterialImporting });
  `, context);
  return { ...bindings, activeProjectReadOnly, activeBackendProjectId: context.activeBackendProjectId,
    activeTemplateLocalInfo: context.activeTemplateLocalInfo, errors, infos, normalImports, downloadPaths, transcodePaths, transcodeRequests, uploadPaths, logs, diagnosticLogs, submissions, statusCalls, appliedResults, sourceTaskIds,
    get pickCount() { return pickCount; }, get uploadCount() { return uploadCount; } };
}

const segment = { id: 'interview', sourceId: 'xml-interview', special: true };

function findImportButton(node, clickExpression = 'requestOneClickImport(style)') {
  if (node.tag === 'button' && node.props?.some((prop) => prop.name === 'on' && prop.exp?.content === clickExpression)) return node;
  for (const child of node.children || []) {
    const found = findImportButton(child, clickExpression);
    if (found) return found;
  }
}
const button = findImportButton(descriptor.template.ast);
assert.ok(button);
const renderButton = compile(button.loc.source);
const buttonHtml = (bindings) => renderToString(createSSRApp({
  components: { AppIcon: { props: ['name'], setup: (props) => () => h('svg', { 'data-icon': props.name }) } },
  setup: () => ({
    style: segment, collection: { isGroup: false }, activeProjectReadOnly: bindings.activeProjectReadOnly,
    isSegmentFullyImported: () => false,
    isSpecialMediaAssetUploading: bindings.isSpecialMediaAssetUploading,
    isSpecialMediaAssetTranscoding: bindings.isSpecialMediaAssetTranscoding,
    requestOneClickImport() {},
  }),
  render: renderButton,
}));

test('import button is disabled and spinning until the cache query settles; duplicate clicks are ignored', async () => {
  let finish;
  let started;
  const pending = new Promise((resolve) => { finish = resolve; });
  const entered = new Promise((resolve) => { started = resolve; });
  const bindings = harness({ status: () => { started(); return pending; } });
  const busy = computed(() => bindings.isSpecialMediaAssetUploading(segment));
  assert.equal(busy.value, false);
  const task = bindings.uploadSpecialMediaAsset(segment);
  await entered;
  assert.equal(busy.value, true);
  assert.equal(bindings.isSpecialMediaAssetUploading({ ...segment, id: 'other' }), false);
  const uploading = await buttonHtml(bindings);
  assert.match(uploading, /<button[^>]*\sdisabled(?:[\s>])/);
  assert.match(uploading, /aria-busy="true"/);
  assert.match(uploading, /start-editing-spinner/);
  assert.match(uploading, /data-icon="progress_activity"/);
  assert.match(uploading, /处理中…/);

  await bindings.uploadSpecialMediaAsset(segment);
  assert.equal(bindings.pickCount, 1);
  assert.equal(bindings.submissions.length, 1);
  assert.deepEqual(bindings.statusCalls, ['video-task']);
  finish(completedResult);
  await task;
  assert.equal(busy.value, false);
  assert.deepEqual(bindings.logs, [[completedResult]]);
  const idle = await buttonHtml(bindings);
  assert.doesNotMatch(idle, /<button[^>]*\sdisabled(?:[\s>])/);
  assert.doesNotMatch(idle, /start-editing-spinner/);
  assert.match(idle, /一键导入/);
});

test('special interview processing blocks project preview and export until processing settles', async () => {
  let finish;
  let started;
  const pending = new Promise((resolve) => { finish = resolve; });
  const entered = new Promise((resolve) => { started = resolve; });
  const bindings = harness({ status: () => { started(); return pending; } });

  assert.equal(bindings.materialProcessingBusy.value, false);
  const task = bindings.uploadSpecialMediaAsset(segment);
  await entered;

  assert.equal(bindings.materialProcessingBusy.value, true);
  assert.equal(bindings.blockWhileMaterialImporting(), true);
  assert.deepEqual(bindings.infos, ['素材正在处理中，请等待当前素材处理完成']);

  finish(completedResult);
  await task;
  assert.equal(bindings.materialProcessingBusy.value, false);
  assert.equal(bindings.blockWhileMaterialImporting(), false);
});

test('project preview and export buttons use the combined material processing gate', () => {
  for (const clickExpression of ['handleSidebarVideoPreview', 'showExportConfirmation']) {
    const actionButton = findImportButton(descriptor.template.ast, clickExpression);
    assert.ok(actionButton, `missing action button: ${clickExpression}`);
    const disabled = actionButton.props.find(
      (prop) => prop.name === 'bind' && prop.arg?.content === 'disabled',
    );
    assert.match(disabled?.exp?.content || '', /materialProcessingBusy/);
  }
});

test('the import button shows conversion status only while composer transcodes the selected file', async () => {
  let finish;
  let started;
  const pending = new Promise((resolve) => { finish = resolve; });
  const entered = new Promise((resolve) => { started = resolve; });
  const bindings = harness({ transcode: () => { started(); return pending; } });
  const task = bindings.uploadSpecialMediaAsset(segment);
  await entered;

  assert.equal(bindings.isSpecialMediaAssetUploading(segment), true);
  assert.equal(bindings.isSpecialMediaAssetTranscoding(segment), true);
  const converting = await buttonHtml(bindings);
  assert.match(converting, /转换中\.\.\./);
  assert.match(converting, /start-editing-spinner/);

  finish({ ...preparedVideo });
  await task;
  assert.equal(bindings.isSpecialMediaAssetTranscoding(segment), false);
  assert.deepEqual(bindings.transcodePaths, ['/tmp/test-video.mp4']);
  assert.deepEqual(bindings.transcodeRequests, [{
    inputPath: '/tmp/test-video.mp4', width: 1920, height: 1080,
  }]);
});

test('portrait templates swap interview transcode width and height', async () => {
  const bindings = harness({ templateResolution: { width: 1080, height: 1920 } });
  await bindings.uploadSpecialMediaAsset(segment);

  assert.deepEqual(bindings.transcodeRequests, [{
    inputPath: '/tmp/test-video.mp4', width: 1080, height: 1920,
  }]);
  assert.deepEqual(bindings.errors, []);
});

test('cancelled selection and failed native preparation always restore the button', async () => {
  const cancelled = harness({ picker: async () => '' });
  await cancelled.uploadSpecialMediaAsset(segment);
  assert.equal(cancelled.isSpecialMediaAssetUploading(segment), false);
  assert.equal(cancelled.submissions.length, 0);
  assert.equal(cancelled.errors.length, 0);

  const transcodeFailed = harness({
    transcode: async () => { throw new Error('transcode failed'); },
  });
  await transcodeFailed.uploadSpecialMediaAsset(segment);
  assert.equal(transcodeFailed.isSpecialMediaAssetUploading(segment), false);
  assert.equal(transcodeFailed.isSpecialMediaAssetTranscoding(segment), false);
  assert.deepEqual(transcodeFailed.errors, ['transcode failed']);

  const failed = harness({ transcode: async () => { throw new Error('hash failed'); } });
  await failed.uploadSpecialMediaAsset(segment);
  assert.equal(failed.isSpecialMediaAssetUploading(segment), false);
  assert.deepEqual(failed.errors, ['hash failed']);
  assert.equal(failed.submissions.length, 0);
  assert.equal(failed.logs.length, 0);
  assert.doesNotMatch(await buttonHtml(failed), /<button[^>]*\sdisabled(?:[\s>])/);
});

test('file hash and current project XML produce a video-submit payload without videoUrl', async () => {
  const bindings = harness({ projectId: '666' });
  const before = bindings.activeTemplateLocalInfo.value.xmlContent;
  await bindings.uploadSpecialMediaAsset(segment);
  assert.deepEqual(bindings.submissions, [{
    projectId: 666,
    fileSha256: selectedFileSha256,
    language: 'zh',
    genDigitalAvatar: false,
    analyzeVideo: false,
    useCache: true,
    segments: [
      { order: 1, duration: 10000, prompt: '第一个问题', subSegments: [{ start: 0, end: 10000, voiceOnly: true }] },
      { order: 2, duration: 10000, prompt: '第二个问题', subSegments: [{ start: 10000, end: 20000, voiceOnly: false }] },
    ],
  }]);
  assert.equal(bindings.uploadCount, 0);
  assert.deepEqual(bindings.downloadPaths, []);
  assert.deepEqual(bindings.statusCalls, ['video-task']);
  assert.deepEqual(bindings.transcodePaths, ['/tmp/test-video.mp4']);
  assert.equal(bindings.appliedResults.length, 1);
  assert.equal(bindings.appliedResults[0][0], completedResult);
  assert.equal(bindings.appliedResults[0][1], 'xml-interview');
  assert.equal(bindings.appliedResults[0][2], before);
  assert.equal(bindings.appliedResults[0][3], '/project/666');
  assert.deepEqual(bindings.sourceTaskIds, ['video-task']);
  assert.deepEqual(bindings.logs, [[completedResult]]);
  assert.deepEqual(
    bindings.diagnosticLogs.map((entry) => entry.event),
    ['task-submitted', 'status-response'],
  );
  assert.equal(bindings.diagnosticLogs[1].details.status, 'completed');
  assert.equal(bindings.diagnosticLogs[1].details.taskId, 'video-task');
  assert.equal(bindings.activeTemplateLocalInfo.value.xmlContent, before);
});

test('code 1 uploads to BOS, resubmits with videoUrl, then starts status polling', async () => {
  let submitCount = 0;
  const bindings = harness({
    projectId: '666',
    submit: async () => {
      submitCount += 1;
      if (submitCount === 1) {
        return {
          code: 1,
          msg: '未找到 file_sha256 对应的有效原文件，请先上传文件到桶等可下载位置并提供 video_url',
          data: {},
        };
      }
      return { code: 0, data: { taskId: 'uploaded-video-task' } };
    },
  });
  await bindings.uploadSpecialMediaAsset(segment);
  assert.equal(bindings.uploadCount, 1);
  assert.deepEqual(bindings.uploadPaths, [transcodedPath]);
  assert.deepEqual(bindings.downloadPaths, [
    Buffer.from('test-video/test-tenant/666/tmp/test.mp4', 'utf8').toString('base64url'),
  ]);
  assert.equal(bindings.submissions.length, 2);
  assert.equal(Object.hasOwn(bindings.submissions[0], 'videoUrl'), false);
  assert.deepEqual(bindings.submissions[1], {
    ...bindings.submissions[0],
    videoUrl: returnedUrl,
  });
  assert.deepEqual(bindings.statusCalls, ['uploaded-video-task']);
  assert.deepEqual(bindings.logs, [[completedResult]]);
});

test('code 1 upload failure stops before the second submit and status query', async () => {
  const bindings = harness({
    submit: async () => ({ code: 1, data: {} }),
    upload: async () => { throw new Error('upload failed'); },
  });
  await bindings.uploadSpecialMediaAsset(segment);
  assert.equal(bindings.uploadCount, 1);
  assert.equal(bindings.submissions.length, 1);
  assert.equal(bindings.statusCalls.length, 0);
  assert.deepEqual(bindings.errors, ['upload failed']);
});

test('successful processing retains the prepared cache file for later imports', async () => {
  const bindings = harness();
  await bindings.uploadSpecialMediaAsset(segment);

  assert.deepEqual(bindings.errors, []);
  assert.deepEqual(bindings.logs, [[completedResult]]);
});

test('prepared file SHA-256 is normalized to lowercase and must contain exactly 64 hexadecimal characters', async () => {
  const uppercase = harness({
    transcode: async () => ({ ...preparedVideo, fileSha256: selectedFileSha256.toUpperCase() }),
  });
  await uppercase.uploadSpecialMediaAsset(segment);
  assert.equal(uppercase.submissions[0].fileSha256, selectedFileSha256);

  const invalid = harness({
    transcode: async () => ({ ...preparedVideo, fileSha256: 'not-a-sha256' }),
  });
  await invalid.uploadSpecialMediaAsset(segment);
  assert.deepEqual(invalid.errors, ['上传视频的 SHA-256 计算结果无效']);
  assert.equal(invalid.submissions.length, 0);
});

test('the import button remains busy while completed results are saved and rendered', async () => {
  let finish;
  let entered;
  const saving = new Promise((resolve) => { entered = resolve; });
  const pending = new Promise((resolve) => { finish = resolve; });
  const bindings = harness({ applyResult: () => { entered(); return pending; } });
  const task = bindings.uploadSpecialMediaAsset(segment);
  await saving;
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), true);
  assert.equal(bindings.logs.length, 0);
  finish();
  await task;
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
  assert.deepEqual(bindings.logs, [[completedResult]]);
});

test('the button remains disabled through submit and status polling until completed', async () => {
  let finish;
  let started;
  const pending = new Promise((resolve) => { finish = resolve; });
  const entered = new Promise((resolve) => { started = resolve; });
  let count = 0;
  const bindings = harness({ status: async () => {
    if (++count === 1) {
      return { result: 0, data: { status: 'processing', current_stage: 'cache_restore', cache_hit: false } };
    }
    started();
    return pending;
  } });
  const task = bindings.uploadSpecialMediaAsset(segment);
  await entered;
  assert.equal(bindings.submissions.length, 1);
  assert.deepEqual(bindings.statusCalls, ['video-task', 'video-task']);
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), true);
  assert.match(await buttonHtml(bindings), /<button[^>]*\sdisabled(?:[\s>])/);
  assert.equal(bindings.logs.length, 0);
  finish(completedResult);
  await task;
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
  assert.deepEqual(bindings.logs, [[completedResult]]);
});

for (const [name, options, message] of [
  ['missing template segments', { xml: '<template><media-asset special="true" id="xml-interview" /></template>' }, '未配置 segments'],
  ['submit failure', { submit: async () => ({ code: 400, msg: 'submit failed' }) }, 'submit failed'],
  ['missing taskId', { submit: async () => ({ code: 0, data: {} }) }, '未返回 taskId'],
  ['failed task', { status: async () => ({ result: 0, data: { status: 'failed', error: 'processing failed' } }) }, 'processing failed'],
]) {
  test(`${name} restores the button and never logs a success result`, async () => {
    const bindings = harness(options);
    await bindings.uploadSpecialMediaAsset(segment);
    assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
    assert.equal(bindings.errors.length, 1);
    assert.ok(bindings.errors[0].includes(message));
    assert.equal(bindings.logs.length, 0);
    if (name !== 'failed task') assert.equal(bindings.statusCalls.length, 0);
    if (name !== 'missing template segments') {
      assert.deepEqual(bindings.transcodePaths, ['/tmp/test-video.mp4']);
    }
  });
}

test('switching projects while preparing the cached transcode does not submit to either project', async () => {
  let finish;
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  const pending = new Promise((resolve) => { finish = resolve; });
  const bindings = harness({ transcode: () => { started(); return pending; } });
  const task = bindings.uploadSpecialMediaAsset(segment);
  await entered;
  bindings.activeBackendProjectId.value = 'another-project';
  finish({ ...preparedVideo });
  await task;
  assert.equal(bindings.submissions.length, 0);
  assert.equal(bindings.logs.length, 0);
  assert.equal(bindings.errors.length, 0);
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
});

test('leaving the page cancels polling and ignores a late completed response', async () => {
  let finish;
  let started;
  const pending = new Promise((resolve) => { finish = resolve; });
  const entered = new Promise((resolve) => { started = resolve; });
  const bindings = harness({ status: () => { started(); return pending; } });
  const task = bindings.uploadSpecialMediaAsset(segment);
  await entered;
  bindings.cancelSpecialMediaAssetProcessing();
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
  finish(completedResult);
  await task;
  assert.equal(bindings.logs.length, 0);
  assert.equal(bindings.errors.length, 0);
  assert.equal(bindings.statusCalls.length, 1);
});

test('an older cancelled operation cannot clear the loading flag of a newer operation', async () => {
  const finishes = [];
  const entered = [];
  const bindings = harness({ transcode: () => new Promise((resolve) => { finishes.push(resolve); entered.shift()?.(); }) });
  const firstReady = new Promise((resolve) => entered.push(resolve));
  const first = bindings.uploadSpecialMediaAsset(segment);
  await firstReady;
  bindings.cancelSpecialMediaAssetProcessing();
  const secondReady = new Promise((resolve) => entered.push(resolve));
  const second = bindings.uploadSpecialMediaAsset(segment);
  await secondReady;
  finishes[0]({ ...preparedVideo });
  await first;
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), true);
  finishes[1]({ ...preparedVideo });
  await second;
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
  assert.deepEqual(bindings.logs, [[completedResult]]);
});

test('read-only projects remain disabled without starting an upload', async () => {
  const bindings = harness();
  bindings.activeProjectReadOnly.value = true;
  await bindings.uploadSpecialMediaAsset(segment);
  assert.equal(bindings.pickCount, 0);
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
  assert.match(await buttonHtml(bindings), /<button[^>]*\sdisabled(?:[\s>])/);
});

test('only special=true uses the hash-only cache action; hidden alone no longer does', async () => {
  const bindings = harness({ picker: async () => '' });
  const legacy = { id: 'legacy', hidden: true };
  const normal = { id: 'normal', hidden: true, special: false };
  bindings.requestOneClickImport(legacy);
  bindings.requestOneClickImport(normal);
  assert.equal(bindings.normalImports.length, 2);
  assert.equal(bindings.pickCount, 0);
  await bindings.uploadSpecialMediaAsset(legacy);
  assert.equal(bindings.pickCount, 0);
  bindings.requestOneClickImport(segment);
  assert.equal(bindings.pickCount, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
});

for (const name of ['parseTemplateSegments', 'parseTemplateSegmentsFromText']) {
  test(`${name} counts visible default assets for ordinary and interview categories`, () => {
    const xml = `<xmeml><template>
      <media-asset special="true" id="interview" name="店内采访"></media-asset>
      <media-asset hidden="true" id="legacy" name="旧分类"><default-asset>
        <asset id="visible" filepath="visible.mp4" />
        <asset hidden="true" id="hidden-video" filepath="hidden.mp4" />
      </default-asset></media-asset>
      <media-assets id="group" name="分组">
        <media-asset special=" TRUE " hidden="true" id="grouped-special" name="特殊分类">
          <segments duration="1000"><subSegments voiceOnly="true" /></segments>
          <default-asset>
            <asset id="first" filepath="first.mp4" />
            <asset id="second" filepath="" />
            <asset id="hidden-interview" hidden="true" filepath="hidden.mp4" />
          </default-asset>
        </media-asset>
        <media-asset special="false" hidden="true" id="normal" name="普通分类">
          <default-asset><asset id="normal-video" filepath="normal.mp4" /></default-asset>
        </media-asset>
      </media-assets>
    </template></xmeml>`;
    const clips = parsers[name](xml);
    assert.equal(clips.length, 4);
    const byId = Object.fromEntries(clips.map((clip) => [clip.sourceId, clip]));
    assert.equal(byId.interview.special, true);
    assert.equal(byId.interview.count, 0);
    assert.equal(byId.legacy.special, false);
    assert.equal(byId.legacy.count, 1);
    assert.equal(byId.legacy.defaultAssets[0].id, 'visible');
    assert.equal(byId['grouped-special'].special, true);
    assert.equal(byId['grouped-special'].count, 2);
    assert.equal(byId['grouped-special'].parentGroupId, 'group');
    assert.equal(byId.normal.special, false);
    assert.equal(byId.normal.count, 1);
  });
}
