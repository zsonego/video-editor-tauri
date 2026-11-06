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

const source = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'special-media-upload-test' });
const code = descriptor.scriptSetup.content;
const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const DOMParser = new JSDOM('').window.DOMParser;
const state = script.scriptSetupAst.filter((node) => node.type === 'VariableDeclaration')
  .flatMap((node) => node.declarations).find((node) => node.id.name === 'specialMediaAssetUploadIds');
const functionSource = (name) => {
  const node = script.scriptSetupAst.find((node) => node.type === 'FunctionDeclaration' && node.id.name === name);
  assert.ok(node, `missing component function: ${name}`);
  return code.slice(node.start, node.end);
};
const functions = ['isSpecialMediaAssetUploading', 'uploadSpecialMediaAsset', 'cancelSpecialMediaAssetProcessing', 'requestOneClickImport', 'isSuccessfulBosPresignedUrlResponse', 'normalizeBackendId'].map(functionSource).join('\n');
const parsers = runInNewContext(`
  ${['parseMediaAssetElement', 'parseTemplateSegments', 'parseTemplateSegmentsFromText', 'parseMediaAssetText', 'parseAssetTags', 'getElementText', 'getAttributeValue'].map(functionSource).join('\n')}
  ({ parseTemplateSegments, parseTemplateSegmentsFromText });
`, { DOMParser, formatMaterialDurationRange: () => '--' });

const returnedUrl = 'https://bos.example.test/download.mp4';
const selectedFileSha256 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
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
  hash = async () => selectedFileSha256,
  upload = async () => ({}),
  download = async () => ({ code: 0, data: { url: returnedUrl, expiration: '2026-10-26T18:04:11+08:00' } }),
  submit = async () => ({ code: 0, data: { taskId: 'video-task' } }),
  status = async () => completedResult,
  applyResult = async () => {},
  xml = interviewXml,
  projectId = 'test-project',
} = {}) {
  let pickCount = 0;
  let uploadCount = 0;
  const errors = [];
  const normalImports = [];
  const downloadPaths = [];
  const hashPaths = [];
  const logs = [];
  const submissions = [];
  const statusCalls = [];
  const appliedResults = [];
  const sourceTaskIds = [];
  const activeProjectReadOnly = ref(false);
  const context = {
    reactive,
    AbortController,
    assertNarrationVideoResponse,
    throwIfNarrationVideoAborted,
    parseSpecialVideoSegments: (content, id) => parseSpecialVideoSegments(content, id, DOMParser),
    pollNarrationVideoStatus: (id, options) => pollNarrationVideoStatus(id, { ...options, wait: async () => {} }),
    activeProjectReadOnly,
    activeBackendProjectId: ref(projectId),
    activeProjectDir: ref(`/project/${projectId}`),
    activeTemplateLocalInfo: ref({ xmlContent: xml }),
    pickMp4VideoPath: async () => { pickCount += 1; return picker(); },
    invoke: async (command, args) => {
      assert.equal(command, 'get_bos_upload_file_sha256');
      hashPaths.push(args.filePath);
      return hash(args.filePath);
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
    uploadLocalMp4ToBos: async (options) => { uploadCount += 1; return upload(options); },
    encodeBase64Url: (value) => Buffer.from(value, 'utf8').toString('base64url'),
    getBosDownloadUrl: async (path) => { downloadPaths.push(path); return download(path); },
    submitNarrationVideo: async (data, options) => {
      submissions.push(JSON.parse(JSON.stringify(data)));
      return submit(data, options);
    },
    getNarrationVideoStatus: async (id, options) => { statusCalls.push(id); return status(id, options); },
    cancelInterviewAvatarProcessing() {},
    applyInterviewVideoResult: async (...args) => {
      args[4]();
      appliedResults.push(args.slice(0, 4));
      sourceTaskIds.push(args[5]);
      await applyResult(...args);
    },
    requestOneClickImportTarget: (target) => normalImports.push(target),
    systemMessage: { error: (message) => errors.push(message) },
    console: { log: (...args) => logs.push(args), error() {} },
  };
  const bindings = runInNewContext(`
    const specialMediaAssetUploadIds = ${code.slice(state.init.start, state.init.end)};
    const specialMediaAssetControllers = new Map();
    ${functions}
    ({ specialMediaAssetUploadIds, isSpecialMediaAssetUploading, uploadSpecialMediaAsset, cancelSpecialMediaAssetProcessing, requestOneClickImport });
  `, context);
  return { ...bindings, activeProjectReadOnly, activeBackendProjectId: context.activeBackendProjectId,
    activeTemplateLocalInfo: context.activeTemplateLocalInfo, errors, normalImports, downloadPaths, hashPaths, logs, submissions, statusCalls, appliedResults, sourceTaskIds,
    get pickCount() { return pickCount; }, get uploadCount() { return uploadCount; } };
}

const segment = { id: 'interview', sourceId: 'xml-interview', special: true };

function findImportButton(node) {
  if (node.tag === 'button' && node.props?.some((prop) => prop.name === 'on' && prop.exp?.content === 'requestOneClickImport(style)')) return node;
  for (const child of node.children || []) {
    const found = findImportButton(child);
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
    requestOneClickImport() {},
  }),
  render: renderButton,
}));

test('upload button is disabled and spinning until upload settles; duplicate clicks are ignored', async () => {
  let finish;
  let started;
  const pending = new Promise((resolve) => { finish = resolve; });
  const entered = new Promise((resolve) => { started = resolve; });
  const bindings = harness({ upload: () => { started(); return pending; } });
  const busy = computed(() => bindings.isSpecialMediaAssetUploading(segment));
  assert.equal(busy.value, false);
  const task = bindings.uploadSpecialMediaAsset(segment);
  await entered;
  assert.equal(busy.value, true);
  assert.equal(bindings.downloadPaths.length, 0);
  assert.equal(bindings.isSpecialMediaAssetUploading({ ...segment, id: 'other' }), false);
  const uploading = await buttonHtml(bindings);
  assert.match(uploading, /<button[^>]*\sdisabled(?:[\s>])/);
  assert.match(uploading, /aria-busy="true"/);
  assert.match(uploading, /start-editing-spinner/);
  assert.match(uploading, /data-icon="progress_activity"/);
  assert.match(uploading, /处理中…/);

  await bindings.uploadSpecialMediaAsset(segment);
  assert.equal(bindings.pickCount, 1);
  assert.equal(bindings.uploadCount, 1);
  finish({});
  await task;
  assert.equal(busy.value, false);
  assert.deepEqual(bindings.downloadPaths, [
    Buffer.from('test-video/test-tenant/test-project/tmp/test.mp4', 'utf8').toString('base64url'),
  ]);
  assert.deepEqual(bindings.logs, [[completedResult]]);
  const idle = await buttonHtml(bindings);
  assert.doesNotMatch(idle, /<button[^>]*\sdisabled(?:[\s>])/);
  assert.doesNotMatch(idle, /start-editing-spinner/);
  assert.match(idle, /一键导入/);
});

test('cancelled file selection and failed uploads always restore the button', async () => {
  const cancelled = harness({ picker: async () => '' });
  await cancelled.uploadSpecialMediaAsset(segment);
  assert.equal(cancelled.isSpecialMediaAssetUploading(segment), false);
  assert.equal(cancelled.uploadCount, 0);
  assert.equal(cancelled.downloadPaths.length, 0);
  assert.equal(cancelled.errors.length, 0);

  const failed = harness({ upload: async () => { throw new Error('upload failed'); } });
  await failed.uploadSpecialMediaAsset(segment);
  assert.equal(failed.isSpecialMediaAssetUploading(segment), false);
  assert.deepEqual(failed.errors, ['upload failed']);
  assert.equal(failed.downloadPaths.length, 0);
  assert.equal(failed.logs.length, 0);
  assert.doesNotMatch(await buttonHtml(failed), /<button[^>]*\sdisabled(?:[\s>])/);
});

test('the button stays busy until the uploaded video download URL is fetched', async () => {
  let finish;
  let started;
  const pending = new Promise((resolve) => { finish = resolve; });
  const entered = new Promise((resolve) => { started = resolve; });
  const bindings = harness({ download: () => { started(); return pending; } });
  const task = bindings.uploadSpecialMediaAsset(segment);
  await entered;
  assert.equal(bindings.uploadCount, 1);
  assert.equal(bindings.downloadPaths.length, 1);
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), true);
  assert.equal(bindings.logs.length, 0);
  // Only data.url is required for this flow; expiration is not consumed or saved.
  finish({ code: 0, data: { url: returnedUrl } });
  await task;
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
  assert.deepEqual(bindings.logs, [[completedResult]]);
});

test('uploaded URL and current project XML produce the exact video-submit payload', async () => {
  const bindings = harness({ projectId: '666' });
  const before = bindings.activeTemplateLocalInfo.value.xmlContent;
  await bindings.uploadSpecialMediaAsset(segment);
  assert.deepEqual(bindings.submissions, [{
    projectId: 666,
    videoUrl: returnedUrl,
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
  assert.deepEqual(bindings.statusCalls, ['video-task']);
  assert.deepEqual(bindings.hashPaths, ['/tmp/test-video.mp4']);
  assert.equal(bindings.appliedResults.length, 1);
  assert.equal(bindings.appliedResults[0][0], completedResult);
  assert.equal(bindings.appliedResults[0][1], 'xml-interview');
  assert.equal(bindings.appliedResults[0][2], before);
  assert.equal(bindings.appliedResults[0][3], '/project/666');
  assert.deepEqual(bindings.sourceTaskIds, ['video-task']);
  assert.deepEqual(bindings.logs, [[completedResult]]);
  assert.equal(bindings.activeTemplateLocalInfo.value.xmlContent, before);
});

test('file SHA-256 is normalized to lowercase and must contain exactly 64 hexadecimal characters', async () => {
  const uppercase = harness({ hash: async () => selectedFileSha256.toUpperCase() });
  await uppercase.uploadSpecialMediaAsset(segment);
  assert.equal(uppercase.submissions[0].fileSha256, selectedFileSha256);

  const invalid = harness({ hash: async () => 'not-a-sha256' });
  await invalid.uploadSpecialMediaAsset(segment);
  assert.deepEqual(invalid.errors, ['上传视频的 SHA-256 计算结果无效']);
  assert.equal(invalid.uploadCount, 0);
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
    if (++count === 1) return { result: 0, data: { status: 'processing' } };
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
    if (name === 'missing template segments') assert.equal(bindings.uploadCount, 0);
  });
}

test('switching projects during upload does not submit the URL to either project', async () => {
  let finish;
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  const pending = new Promise((resolve) => { finish = resolve; });
  const bindings = harness({ upload: () => { started(); return pending; } });
  const task = bindings.uploadSpecialMediaAsset(segment);
  await entered;
  bindings.activeBackendProjectId.value = 'another-project';
  finish({});
  await task;
  assert.equal(bindings.submissions.length, 0);
  assert.equal(bindings.downloadPaths.length, 0);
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
  const bindings = harness({ upload: () => new Promise((resolve) => { finishes.push(resolve); entered.shift()?.(); }) });
  const firstReady = new Promise((resolve) => entered.push(resolve));
  const first = bindings.uploadSpecialMediaAsset(segment);
  await firstReady;
  bindings.cancelSpecialMediaAssetProcessing();
  const secondReady = new Promise((resolve) => entered.push(resolve));
  const second = bindings.uploadSpecialMediaAsset(segment);
  await secondReady;
  finishes[0]({});
  await first;
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), true);
  finishes[1]({});
  await second;
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
  assert.deepEqual(bindings.logs, [[completedResult]]);
});

for (const [name, download, message] of [
  ['business failure', async () => ({ code: 403, msg: 'download denied' }), 'download denied'],
  ['missing URL', async () => ({ code: 0, data: { expiration: '2026-10-26T18:04:11+08:00' } }), '视频下载接口未返回地址'],
  ['network error', async () => { throw new Error('network failed'); }, 'network failed'],
]) {
  test(`download URL ${name} restores the button and does not print the object path`, async () => {
    const bindings = harness({ download });
    await bindings.uploadSpecialMediaAsset(segment);
    assert.equal(bindings.uploadCount, 1);
    assert.equal(bindings.downloadPaths.length, 1);
    assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
    assert.deepEqual(bindings.errors, [message]);
    assert.equal(bindings.logs.length, 0);
  });
}

test('read-only projects remain disabled without starting an upload', async () => {
  const bindings = harness();
  bindings.activeProjectReadOnly.value = true;
  await bindings.uploadSpecialMediaAsset(segment);
  assert.equal(bindings.pickCount, 0);
  assert.equal(bindings.isSpecialMediaAssetUploading(segment), false);
  assert.match(await buttonHtml(bindings), /<button[^>]*\sdisabled(?:[\s>])/);
});

test('only special=true uses the BOS upload action; hidden alone no longer does', async () => {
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
  test(`${name} reads special classification and preserves individual hidden assets`, () => {
    const xml = `<xmeml><template>
      <media-asset special="true" id="interview" name="店内采访"></media-asset>
      <media-asset hidden="true" id="legacy" name="旧分类"><default-asset>
        <asset id="visible" filepath="visible.mp4" />
        <asset hidden="true" id="hidden-video" filepath="hidden.mp4" />
      </default-asset></media-asset>
      <media-assets id="group" name="分组">
        <media-asset special=" TRUE " hidden="true" id="grouped-special" name="特殊分类">
          <default-asset><asset id="ignored" filepath="ignored.mp4" /></default-asset>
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
    assert.equal(byId['grouped-special'].count, 0);
    assert.equal(byId['grouped-special'].parentGroupId, 'group');
    assert.equal(byId.normal.special, false);
    assert.equal(byId.normal.count, 1);
  });
}
