import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { renameCachedProjectTemplate } from '../src/utils/projectTitle.js';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const { DOMParser, XMLSerializer } = new JSDOM('').window;
const xml = '<?xml version="1.0"?><xmeml><!-- <template name="not real"/> --><template id="random-template-id" name="旧名字" version="1.0"><video><duration>1234</duration></video><area><property><scale>0.8</scale></property></area></template></xmeml>';
const patchXml = (content, name) => renameCachedProjectTemplate(content, name, DOMParser, XMLSerializer);
const nameOf = (content) => new DOMParser().parseFromString(content, 'text/xml').querySelector('template')?.getAttribute('name');

test('cached XML renaming only changes the template name and safely escapes special characters', () => {
  const title = '采访 "宝贝" & <未来>';
  const updated = patchXml(xml, title);
  const parsed = new DOMParser().parseFromString(updated, 'text/xml');
  assert.equal(nameOf(updated), title);
  assert.equal(parsed.querySelector('template').getAttribute('id'), 'random-template-id');
  assert.equal(parsed.querySelector('duration').textContent, '1234');
  assert.equal(parsed.querySelector('scale').textContent, '0.8');
  assert.ok(updated.includes('<!-- <template name="not real"/> -->'));
  assert.throws(() => patchXml('<template>', title));
  assert.throws(() => patchXml('<project/>', title));
});

const source = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'project-title-test' });
const functions = ['saveDraftTitle', 'syncRenamedProjectTitle', 'getDraftProjectDeleteId', 'resetDraftTitleEdit'].map((name) => {
  const node = compiled.scriptSetupAst.find((item) => item.type === 'FunctionDeclaration' && item.id.name === name);
  return descriptor.scriptSetup.content.slice(node.start, node.end);
}).join('\n');
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
function harness({ rename = async () => ({ code: 0 }), save = async () => xml, flush = async () => true } = {}) {
  const events = [];
  const errors = [];
  const successes = [];
  const project = { id: 666, projectId: 666, templateId: 26, title: '旧名字', projectName: '旧名字' };
  const context = {
    editingDraftId: ref(666), draftEditTitle: ref('新名字'), draftRenamingId: ref(''),
    activeBackendProjectId: ref(666), activeTemplateName: ref('旧名字'), previewTitle: ref('旧名字'),
    activeTemplateLocalInfo: ref({ xmlContent: xml }),
    renameCachedProjectTemplate: patchXml,
    flushPendingProjectTemplateUpdate: async () => { events.push(['flush']); return flush(); },
    renameProject: async (payload) => { events.push(['remote', { ...payload }]); return rename(payload); },
    invoke: async (command, args) => { events.push(['local', command, { ...args }]); return save(command, args); },
    systemMessage: { error: (message) => errors.push(message), success: (message) => successes.push(message) },
    console: { warn() {} },
  };
  const bindings = runInNewContext(`
    let pendingProjectUpdate = null;
    ${functions}
    ({ saveDraftTitle, syncRenamedProjectTitle,
      setPending(value) { pendingProjectUpdate = value; },
      getPending() { return pendingProjectUpdate; } });
  `, context);
  return { ...context, ...bindings, project, events, errors, successes };
}

test('a project rename calls the server then synchronizes the exact local project template', async () => {
  const ui = harness();
  await ui.saveDraftTitle(ui.project);
  assert.deepEqual(ui.events, [
    ['flush'], ['remote', { projectId: 666, projectName: '新名字' }],
    ['local', 'rename_project_template', { projectId: '666', templateId: '26', projectName: '新名字' }],
  ]);
  assert.equal(ui.project.title, '新名字');
  assert.equal(ui.project.projectName, '新名字');
  assert.equal(ui.project.localTitleSyncPending, false);
  assert.equal(ui.activeTemplateName.value, '新名字');
  assert.equal(ui.previewTitle.value, '新名字');
  assert.equal(nameOf(ui.activeTemplateLocalInfo.value.xmlContent), '新名字');
  assert.equal(ui.successes.length, 1);
  assert.equal(ui.errors.length, 0);
});

test('server failures do not change local XML or the project title', async () => {
  for (const rename of [async () => ({ code: 500, msg: '更名失败' }), async () => { throw new Error('network failed'); }]) {
    const ui = harness({ rename });
    await ui.saveDraftTitle(ui.project);
    assert.equal(ui.events.some(([kind]) => kind === 'local'), false);
    assert.equal(ui.project.title, '旧名字');
    assert.equal(ui.activeTemplateLocalInfo.value.xmlContent, xml);
    assert.equal(ui.successes.length, 0);
    assert.equal(ui.errors.length, 1);
  }
});

test('local sync failures report partial success and saving the same title retries only local XML', async () => {
  let fail = true;
  const ui = harness({ save: async () => { if (fail) throw '文件被占用'; return xml; } });
  await ui.saveDraftTitle(ui.project);
  assert.equal(ui.project.title, '新名字');
  assert.equal(ui.project.localTitleSyncPending, true);
  assert.equal(ui.successes.length, 0);
  assert.match(ui.errors[0], /服务器名称已修改.*本地工程名称同步失败.*文件被占用/);
  fail = false;
  ui.editingDraftId.value = 666;
  ui.draftEditTitle.value = '新名字';
  await ui.saveDraftTitle(ui.project);
  assert.equal(ui.events.filter(([kind]) => kind === 'remote').length, 1);
  assert.equal(ui.events.filter(([kind]) => kind === 'local').length, 2);
  assert.equal(ui.project.localTitleSyncPending, false);
  assert.equal(ui.successes.length, 1);
});

test('unavailable local projects are not recreated and older list data may omit templateId', async () => {
  const ui = harness({ save: async () => null });
  delete ui.project.templateId;
  await ui.saveDraftTitle(ui.project);
  assert.equal(ui.events.find(([kind]) => kind === 'local')[2].templateId, '');
  assert.equal(ui.successes.length, 1);
  assert.equal(ui.project.localTitleSyncPending, false);
});

test('a changed selection does not rename another active project and latest cached edits are retained', async () => {
  const pending = deferred();
  const ui = harness({ rename: () => pending.promise });
  const task = ui.saveDraftTitle(ui.project);
  await Promise.resolve();
  await Promise.resolve();
  ui.activeTemplateLocalInfo.value = { xmlContent: xml.replace('<scale>0.8</scale>', '<scale>0.6</scale>') };
  ui.setPending({ projectId: '666', projectName: '旧名字', projectXml: ui.activeTemplateLocalInfo.value.xmlContent });
  pending.resolve({ code: 0 });
  await task;
  assert.equal(new DOMParser().parseFromString(ui.activeTemplateLocalInfo.value.xmlContent, 'text/xml').querySelector('scale').textContent, '0.6');
  assert.equal(ui.getPending().projectName, '新名字');
  assert.equal(nameOf(ui.getPending().projectXml), '新名字');
  ui.activeBackendProjectId.value = 777;
  ui.activeTemplateName.value = '另一个工程';
  ui.activeTemplateLocalInfo.value = { xmlContent: xml };
  ui.syncRenamedProjectTitle(666, '不能覆盖另一个工程');
  assert.equal(ui.activeTemplateName.value, '另一个工程');
  assert.equal(ui.activeTemplateLocalInfo.value.xmlContent, xml);
});

test('an unchanged server title still repairs local XML without another server request', async () => {
  const ui = harness();
  ui.draftEditTitle.value = '旧名字';
  await ui.saveDraftTitle(ui.project);
  assert.equal(ui.events.filter(([kind]) => kind === 'remote').length, 0);
  assert.equal(ui.events.filter(([kind]) => kind === 'local').length, 1);
  assert.deepEqual(ui.successes, ['工程名称同步成功']);
});

test('empty names and duplicate saves do not call either rename API', async () => {
  const ui = harness();
  for (const name of ['  ']) {
    ui.editingDraftId.value = 666;
    ui.draftEditTitle.value = name;
    await ui.saveDraftTitle(ui.project);
  }
  ui.editingDraftId.value = 666;
  ui.draftEditTitle.value = '新名字';
  ui.draftRenamingId.value = '666';
  await ui.saveDraftTitle(ui.project);
  assert.equal(ui.events.length, 0);
});
