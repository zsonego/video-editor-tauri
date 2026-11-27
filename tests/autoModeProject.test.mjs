import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { parse } from 'vue/compiler-sfc';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const { DOMParser } = new JSDOM('').window;
const service = readFileSync(new URL('../src/utils/autoModeProject.js', import.meta.url), 'utf8')
  .replace(/^import .+;$/gm, '')
  .replace(/^export /gm, '');
const template = `<xmeml><template version="1.0">
  <video><resolution>1080*1920</resolution></video>
  <media-asset><default-asset>
    <asset id="small"/><asset id="long"/><asset id="middle"/>
    <asset id="hidden" hidden="true"/>
  </default-asset></media-asset>
  <clips>
    <clip><duration>2000</duration><area id="a" asset-id="small" offset="500">
      <source><duration>2000</duration></source>
    </area></clip>
    <clip><duration>4000</duration><area id="b" asset-id="long">
      <source><duration>4000</duration></source>
      <property><smoothing>0.3</smoothing><lut_style>none</lut_style></property>
    </area></clip>
    <clip><duration>3000</duration><area id="c" asset-id="middle">
      <source><duration>3000</duration></source>
    </area><area id="d" asset-id="long"><source><duration>3000</duration></source></area></clip>
  </clips>
</template></xmeml>`;

const plain = (value) => JSON.parse(JSON.stringify(value));

function bindings(overrides = {}) {
  return runInNewContext(`${service}
    ({ readAutoModeTemplate, assignAutoModeMaterials, runAutoModeSample });
  `, { DOMParser, setTimeout, clearTimeout, ...overrides });
}

test('automatic import matches durations, repeats the sorted files and respects explicit offsets', () => {
  const { readAutoModeTemplate, assignAutoModeMaterials } = bindings();
  const layout = readAutoModeTemplate(template);
  assert.deepEqual(plain(layout.slots.map(({ assetId }) => assetId)), ['small', 'long', 'middle']);
  const assignments = plain(assignAutoModeMaterials(layout.slots, [2500, 6000]));
  assert.deepEqual(assignments.map(({ fileIndex }) => fileIndex), [1, 1, 0]);
  assert.deepEqual(assignments[0], {
    assetId: 'small', fileIndex: 1, sourceDurationMs: 6000, startMs: 500, lengthMs: 2000,
    keepOffsets: true, areaOffsets: [],
  });
  assert.deepEqual(assignments[1].areaOffsets, [
    { areaId: 'b', offsetMs: 1000 }, { areaId: 'd', offsetMs: 1500 },
  ]);
  assert.equal(assignments[2].startMs, 0);
  assert.equal(assignments[2].lengthMs, 2500);
});

test('template eligibility is checked before preparing the workspace or deleting previous output', async () => {
  const calls = [];
  const { runAutoModeSample } = bindings({
    listen: async () => () => {},
    getTemplateDetail: async () => ({ code: 0, data: { version: '1.0' } }),
    getStoredUploadBucket: () => 'templates',
    invoke: async (command) => {
      calls.push(command);
      if (command === 'read_auto_mode_sample') {
        return { code: 0, data: { templateId: 26, materialList: ['https://example.test/in.mp4'] } };
      }
      if (command === 'get_cached_template_assets') {
        return { xmlContent: template.replace('<media-asset>', '<media-asset special="true">') };
      }
      throw new Error(`Unexpected command: ${command}`);
    },
  });
  await assert.rejects(runAutoModeSample(() => {}), /只支持不包含旁白或店内采访/);
  assert.deepEqual(calls, ['read_auto_mode_sample', 'get_cached_template_assets']);
});

test('one start prepares and renders a single task and uses the existing BOS cache-miss flow', async () => {
  const calls = [];
  const resourcePaths = [];
  const progressSteps = [];
  let unlistened = 0;
  const { runAutoModeSample } = bindings({
    listen: async () => () => { unlistened += 1; },
    getStoredUploadBucket: () => 'templates',
    getTemplateDetail: async () => ({ code: 0, data: { version: '1.0' } }),
    getBosDownloadUrl: async (path) => {
      resourcePaths.push(path);
      return { code: 200, data: { url: 'https://example.test/template-resource' } };
    },
    encodeBase64Url: (path) => path,
    convertFileSrc: (path) => path,
    document: {
      createElement: () => ({
        duration: 6,
        load() { this.onloadedmetadata?.(); },
        removeAttribute() {},
      }),
    },
    invoke: async (command, params) => {
      calls.push({ command, params });
      if (command === 'read_auto_mode_sample') {
        return { code: 0, data: { templateId: 26, materialList: ['https://example.test/in.mp4'] } };
      }
      if (command === 'get_cached_template_assets') return null;
      if (command === 'prepare_template_assets') return { xmlContent: template, cacheMode: 'legacy-full' };
      if (command === 'prepare_auto_mode_project') return { timestamp: '1000', materialPaths: ['/auto/material-1.mp4'] };
      if (command === 'render_auto_mode_project') return { previewPath: '/auto/preview.mp4', outputPath: '/auto/final.mp4' };
      throw new Error(`Unexpected command: ${command}`);
    },
  });
  assert.deepEqual(await runAutoModeSample((step) => progressSteps.push(step)), {
    previewPath: '/auto/preview.mp4', outputPath: '/auto/final.mp4',
  });
  assert.deepEqual(resourcePaths.sort(), ['templates/26/assets.zip', 'templates/26/template.xml']);
  assert.deepEqual(calls.map(({ command }) => command), [
    'read_auto_mode_sample', 'get_cached_template_assets', 'prepare_template_assets',
    'prepare_auto_mode_project', 'render_auto_mode_project',
  ]);
  const render = calls.at(-1).params;
  assert.equal(render.resolution, '1080*1920');
  assert.equal(render.timestamp, '1000');
  assert.equal(render.assignments.length, 3);
  assert.equal(render.assignments[1].params.smoothing, 0.3);
  assert.equal(unlistened, 3);
  assert.deepEqual(progressSteps, ['task', 'template', 'download', 'match', 'preprocess']);
});

function dialogBindings(runAutoModeSample, events = []) {
  const { descriptor } = parse(
    readFileSync(new URL('../src/components/AutoModeDialog.vue', import.meta.url), 'utf8'),
  );
  const script = descriptor.scriptSetup.content.replace(/^import .+;$/gm, '');
  return runInNewContext(`
    ${script}
    ({ start, cancel, status, running, stopRequested, stepRows, stepDetail, error, progress });
  `, {
    ref: (value) => ({ value }),
    computed: (get) => ({ get value() { return get(); } }),
    defineEmits: () => (event) => events.push(event),
    onMounted() {},
    runAutoModeSample,
  });
}

test('cancel while running closes the dialog only after this task settles', async () => {
  const events = [];
  let complete;
  let starts = 0;
  const pending = new Promise((resolve) => { complete = resolve; });
  const { start, cancel, status, running, stopRequested, stepRows } = dialogBindings(() => {
    starts += 1;
    return pending;
  }, events);
  const task = start();
  await start();
  assert.equal(starts, 1);
  cancel();
  assert.equal(running.value, true);
  assert.equal(stopRequested.value, true);
  assert.deepEqual(events, []);
  complete({ previewPath: '/auto/preview.mp4', outputPath: '/auto/final.mp4' });
  await task;
  assert.equal(status.value, '处理完成');
  assert.equal(running.value, false);
  assert.deepEqual(events, ['close']);
  assert.equal(stepRows.value.length, 7);
  assert.ok(stepRows.value.every(({ state }) => state === 'done'));
});

test('shows only started steps and attaches a render error to its native phase', async () => {
  let report;
  let fail;
  const pending = new Promise((_, reject) => { fail = reject; });
  const { start, stepRows, stepDetail, error, progress } = dialogBindings((onProgress) => {
    report = onProgress;
    return pending;
  });
  const states = () => plain(stepRows.value.map(({ state }) => state));
  assert.deepEqual(states(), []);
  const task = start();
  assert.deepEqual(states(), ['active']);
  report('download', '正在下载第 2 条素材', 25);
  report('template', '较晚送达的模板进度', 19);
  assert.deepEqual(states(), ['done', 'done', 'active']);
  assert.equal(stepDetail.value, '正在下载第 2 条素材');
  assert.equal(progress.value, 25);

  // The native error can arrive before the preview progress event.
  fail({ step: 'preview', message: 'Composer 生成预览失败' });
  await task;
  assert.deepEqual(states(), ['done', 'done', 'done', 'done', 'done', 'failed']);
  assert.equal(error.value, 'Composer 生成预览失败');
});
