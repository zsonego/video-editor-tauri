import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';

const source = readFileSync(
  new URL('../src/views/WorkspacePage.vue', import.meta.url),
  'utf8',
);
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'project-sync-test' });
const functionCode = (name) => {
  const node = script.scriptSetupAst.find(
    (item) => item.type === 'FunctionDeclaration' && item.id.name === name,
  );
  assert.ok(node, `missing component function: ${name}`);
  return descriptor.scriptSetup.content.slice(node.start, node.end);
};

function harness({
  activeProjectId = 'new-project',
  inFlightProjectId = 'old-project',
  inFlightResult = false,
  readOnly = false,
} = {}) {
  const syncedPayloads = [];
  const bindings = runInNewContext(`
    let projectUpdateTimer = null;
    let pendingProjectUpdate = null;
    let projectUpdateInFlight = Promise.resolve(${JSON.stringify(inFlightResult)});
    let projectUpdateInFlightProjectId = ${JSON.stringify(inFlightProjectId)};
    ${functionCode('flushPendingProjectTemplateUpdate')}
    ${functionCode('ensureProjectTemplateSyncedForExport')}
    ({
      flushPendingProjectTemplateUpdate,
      ensureProjectTemplateSyncedForExport,
      setPending(payload) { pendingProjectUpdate = payload; },
    });
  `, {
    activeBackendProjectId: ref(activeProjectId),
    activeProjectReadOnly: ref(readOnly),
    syncProjectTemplateUpdate: async (payload) => {
      syncedPayloads.push(payload);
      return true;
    },
    window: { clearTimeout() {} },
  }, { filename: 'project-sync.test.vm.js' });
  return { ...bindings, syncedPayloads };
}

test('a previous project sync failure does not block the active project', async () => {
  const ui = harness();
  assert.equal(await ui.flushPendingProjectTemplateUpdate(), true);
});

test('the active project still waits for its own in-flight sync result', async () => {
  const ui = harness({
    activeProjectId: 'same-project',
    inFlightProjectId: 'same-project',
    inFlightResult: false,
  });
  assert.equal(await ui.flushPendingProjectTemplateUpdate(), false);
});

test('read-only exported projects skip template synchronization before export', async () => {
  const ui = harness({
    activeProjectId: 'exported-project',
    inFlightProjectId: 'exported-project',
    inFlightResult: false,
    readOnly: true,
  });
  assert.equal(await ui.ensureProjectTemplateSyncedForExport(), true);
});

test('pending updates belonging to another project are not submitted', async () => {
  const ui = harness({ activeProjectId: 'active-project' });
  ui.setPending({ projectId: 'previous-project', projectXml: '<template />' });
  assert.equal(await ui.flushPendingProjectTemplateUpdate(), true);
  assert.deepEqual(ui.syncedPayloads, []);
});
