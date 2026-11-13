import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';

const source = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'project-preview-workflow-test' });
const code = descriptor.scriptSetup.content;
const functionNode = script.scriptSetupAst.find(
  (node) => node.type === 'FunctionDeclaration' && node.id.name === 'startSidebarVideoPreview',
);
assert.ok(functionNode, 'missing startSidebarVideoPreview');
const functionCode = code.slice(functionNode.start, functionNode.end);

function harness({ prepare = async () => ({ downloadedCount: 0 }) } = {}) {
  const errors = [];
  const invocations = [];
  let unlistenCount = 0;
  const context = {
    activeTemplateLocalInfo: ref({ templateFilePath: '/project/template.xml' }),
    activeProjectDir: ref('/project/1'),
    projectPreviewModalVisible: ref(false),
    projectPreviewRunning: ref(false),
    projectPreviewProgress: ref(0),
    projectPreviewStatus: ref(''),
    projectPreviewSource: ref('old-source'),
    stopNarrationTrackPlayback() {},
    processCurrentDirtyAssetVideoBeforeCompose: async () => {},
    ensureAllMaterialVideosPreprocessed: async () => ({ generatedCount: 0 }),
    prepareCurrentProjectMedia: prepare,
    PROJECT_MEDIA_PREPARATION_PROGRESS_SIZE: 5,
    listen: async () => () => { unlistenCount += 1; },
    invoke: async (name, args) => {
      invocations.push([name, args]);
      return { outputPath: '/project/preview.mp4' };
    },
    convertFileSrc: (path) => `asset://${path}`,
    systemMessage: { error: (message) => errors.push(message) },
    Date,
    Math,
    String,
  };
  const bindings = runInNewContext(`
    let projectPreviewProgressUnlisten = null;
    ${functionCode}
    ({ startSidebarVideoPreview });
  `, context);
  return {
    ...context,
    ...bindings,
    errors,
    invocations,
    get unlistenCount() { return unlistenCount; },
  };
}

test('whole-project preview opens its modal and resolves the generated source', async () => {
  const ui = harness();
  await ui.startSidebarVideoPreview();

  assert.equal(ui.projectPreviewModalVisible.value, true);
  assert.equal(ui.projectPreviewRunning.value, false);
  assert.equal(ui.projectPreviewProgress.value, 100);
  assert.equal(ui.projectPreviewStatus.value, '预览生成完成');
  assert.match(ui.projectPreviewSource.value, /^asset:\/\/\/project\/preview\.mp4\?v=\d+$/);
  assert.equal(ui.invocations[0][0], 'preview_project_video');
  assert.equal(ui.unlistenCount, 1);
  assert.deepEqual(ui.errors, []);
});

test('preview preparation failures still leave an open error modal and release loading', async () => {
  const ui = harness({ prepare: async () => { throw new Error('media failed'); } });
  await ui.startSidebarVideoPreview();

  assert.equal(ui.projectPreviewModalVisible.value, true);
  assert.equal(ui.projectPreviewRunning.value, false);
  assert.equal(ui.projectPreviewStatus.value, 'media failed');
  assert.deepEqual(ui.errors, ['media failed']);
  assert.equal(ui.invocations.length, 0);
});
