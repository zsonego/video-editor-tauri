import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compile, computed, createSSRApp, h, reactive, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { compileScript, parse } from 'vue/compiler-sfc';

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
const functions = ['isSpecialMediaAssetUploading', 'uploadSpecialMediaAsset', 'requestOneClickImport'].map(functionSource).join('\n');
const parsers = runInNewContext(`
  ${['parseMediaAssetElement', 'parseTemplateSegments', 'parseTemplateSegmentsFromText', 'parseMediaAssetText', 'parseAssetTags', 'getElementText', 'getAttributeValue'].map(functionSource).join('\n')}
  ({ parseTemplateSegments, parseTemplateSegmentsFromText });
`, { DOMParser, formatMaterialDurationRange: () => '--' });

function harness({ picker = async () => '/tmp/test-video.mp4', upload = async () => ({}) } = {}) {
  let pickCount = 0;
  let uploadCount = 0;
  const errors = [];
  const normalImports = [];
  const activeProjectReadOnly = ref(false);
  const context = {
    reactive,
    activeProjectReadOnly,
    activeBackendProjectId: ref('test-project'),
    pickMp4VideoPath: async () => { pickCount += 1; return picker(); },
    getStoredUploadBucket: () => 'test-video',
    getStoredTenantId: () => 'test-tenant',
    getUploadCredential: async () => ({}),
    normalizeBosUploadCredential: () => ({
      bucket: 'test-video', objectKeyPrefix: 'test-tenant/test-project/tmp/',
      endpoint: 'https://bos.example.test', accessKeyId: 'test-ak',
      secretAccessKey: 'test-sk', sessionToken: 'test-token',
    }),
    createRandomBosVideoFileName: () => 'test.mp4',
    uploadLocalMp4ToBos: async (options) => { uploadCount += 1; return upload(options); },
    requestOneClickImportTarget: (target) => normalImports.push(target),
    systemMessage: { error: (message) => errors.push(message) },
    console: { log() {}, error() {} },
  };
  const bindings = runInNewContext(`
    const specialMediaAssetUploadIds = ${code.slice(state.init.start, state.init.end)};
    ${functions}
    ({ specialMediaAssetUploadIds, isSpecialMediaAssetUploading, uploadSpecialMediaAsset, requestOneClickImport });
  `, context);
  return { ...bindings, activeProjectReadOnly, errors, normalImports,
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
  assert.equal(bindings.isSpecialMediaAssetUploading({ ...segment, id: 'other' }), false);
  const uploading = await buttonHtml(bindings);
  assert.match(uploading, /<button[^>]*\sdisabled(?:[\s>])/);
  assert.match(uploading, /aria-busy="true"/);
  assert.match(uploading, /start-editing-spinner/);
  assert.match(uploading, /data-icon="progress_activity"/);
  assert.match(uploading, /上传中…/);

  await bindings.uploadSpecialMediaAsset(segment);
  assert.equal(bindings.pickCount, 1);
  assert.equal(bindings.uploadCount, 1);
  finish({});
  await task;
  assert.equal(busy.value, false);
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
  assert.equal(cancelled.errors.length, 0);

  const failed = harness({ upload: async () => { throw new Error('upload failed'); } });
  await failed.uploadSpecialMediaAsset(segment);
  assert.equal(failed.isSpecialMediaAssetUploading(segment), false);
  assert.deepEqual(failed.errors, ['upload failed']);
  assert.doesNotMatch(await buttonHtml(failed), /<button[^>]*\sdisabled(?:[\s>])/);
});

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
