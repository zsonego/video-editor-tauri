import assert from 'node:assert/strict';
import test from 'node:test';
import { createStorageCleanupController, formatStorageBytes, formatStorageDate, formatStorageDelta, storageCleanupKey } from '../src/utils/storageCleanup.js';

const GB = 1024 ** 3;
const space = { storagePath: '/mock/aicut', totalBytes: 500 * GB, availableBytes: 10 * GB, thresholdBytes: 20 * GB, lowSpace: true };
const project = { kind: 'project', id: '26-3', name: '旧工程', path: '/mock/aicut/project/26-3', sizeBytes: 2 * GB, modifiedAtMs: 1000, templateId: '26', referencedBy: [] };
const template = { kind: 'template', id: '26', name: '旧模板', path: '/mock/aicut/template/26', sizeBytes: GB, modifiedAtMs: 500, lastUsedAtMs: 2000, referencedBy: [{ kind: 'project', id: '26-3', name: '旧工程' }] };
const snapshot = { space, projects: [project], templates: [template], warnings: [] };
const clone = (value) => JSON.parse(JSON.stringify(value));
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
function harness({ native = true, check = async () => clone(space), list = async () => clone(snapshot), deletion } = {}) {
  const calls = [];
  const busy = [];
  const cleaned = [];
  let ready = 0;
  const controller = createStorageCleanupController({
    isNative: () => native,
    invoke: async (name, args) => {
      calls.push([name, args]);
      if (name === 'check_storage_space') return check();
      if (name === 'list_storage_cleanup_items') return list();
      if (name === 'delete_storage_cleanup_items') return deletion(args);
      assert.fail(`unexpected command: ${name}`);
    },
    onBusyChange: (value) => busy.push(value), onCleaned: (value) => cleaned.push(value), onReady: () => { ready += 1; },
  });
  return { ...controller, calls, busy, cleaned, get readyCount() { return ready; } };
}

test('startup checks run once, skip web entirely and release startup immediately for enough space or check failures', async () => {
  for (const options of [
    { native: false },
    { check: async () => ({ ...space, availableBytes: 30 * GB, lowSpace: false }) },
    { check: async () => { throw new Error('disk unavailable'); } },
  ]) {
    const ui = harness(options);
    await Promise.all([ui.start(), ui.start()]);
    await ui.start();
    assert.equal(ui.readyCount, 1);
    assert.equal(ui.state.visible, false);
    assert.equal(ui.calls.length, options.native === false ? 0 : 1);
  }
});

test('low disk space opens one modal without ready and preserves native oldest-first ordering', async () => {
  const ui = harness({ list: async () => ({ ...clone(snapshot), projects: [project, { ...project, id: 'new', name: '新工程', modifiedAtMs: 9000 }] }) });
  await ui.start();
  assert.equal(ui.state.visible, true);
  assert.equal(ui.readyCount, 0);
  assert.deepEqual(ui.calls.map(([name]) => name), ['check_storage_space', 'list_storage_cleanup_items']);
  assert.deepEqual(ui.state.projects.map((item) => item.name), ['旧工程', '新工程']);
  await ui.start();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.close(), true);
  assert.equal(ui.readyCount, 1);
  ui.close();
  assert.equal(ui.readyCount, 1);
});

test('scan errors leave the modal open and retryable while scanning may be closed to release startup', async () => {
  const pending = deferred();
  const ui = harness({ list: () => pending.promise });
  const startup = ui.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.state.loading, true);
  assert.equal(ui.close(), true);
  assert.equal(ui.readyCount, 1);
  pending.resolve(clone(snapshot));
  await startup;
  assert.equal(ui.state.visible, false, 'late scan results never reopen the modal');
  const broken = harness({ list: async () => { throw new Error('scan denied'); } });
  await broken.start();
  assert.equal(broken.state.visible, true);
  assert.equal(broken.state.error, 'scan denied');
  assert.equal(broken.readyCount, 0);
  broken.close();
  assert.equal(broken.readyCount, 1);
});

test('multi-selection totals sizes and reference protection requires all referring items to be selected', async () => {
  const ui = harness();
  await ui.start();
  ui.toggleItem(template, true);
  assert.equal(ui.selectedBytes.value, GB);
  assert.equal(ui.blockers.value.length, 1);
  assert.equal(ui.requestDeletion(), false);
  ui.toggleItem(project, true);
  assert.equal(ui.blockers.value.length, 0);
  assert.equal(ui.selectedBytes.value, 3 * GB);
  assert.equal(ui.allSelected.value, true);
  assert.equal(ui.requestDeletion(), true);
  ui.cancelDeletion();
  assert.equal(ui.state.confirming, false);
  ui.toggleAll(false);
  assert.equal(ui.selectedBytes.value, 0);
  ui.toggleAll(true);
  assert.equal(ui.selectedItems.value.length, 2);
});

test('custom references remain protected, blocked entries cannot be selected and forged IDs cannot satisfy references', async () => {
  const protectedProject = { ...project, blockedReason: '正在使用' };
  const customReference = { kind: 'custom', id: 'private', name: '原创模板' };
  const protectedTemplate = { ...template, referencedBy: [customReference] };
  const ui = harness({ list: async () => ({ ...snapshot, projects: [protectedProject], templates: [protectedTemplate] }) });
  await ui.start();
  ui.toggleItem(protectedProject, true);
  assert.equal(ui.selectedItems.value.length, 0);
  ui.toggleAll(true);
  ui.toggleItem(customReference, true);
  assert.equal(ui.selectedItems.value.length, 1);
  assert.equal(ui.state.selected.has(storageCleanupKey(customReference)), false);
  assert.equal(ui.blockers.value[0].references[0].kind, 'custom');
  assert.equal(ui.requestDeletion(), false);
});

test('permanent deletion requires confirmation, disables all controller mutations and never closes the dialog or emits ready', async () => {
  const pending = deferred();
  const ui = harness({ deletion: () => pending.promise });
  await ui.start();
  ui.toggleAll(true);
  await ui.deleteSelected();
  assert.equal(ui.calls.length, 2, 'no command is issued before explicit confirmation');
  ui.requestDeletion();
  const task = ui.deleteSelected();
  assert.equal(ui.state.deleting, true);
  assert.deepEqual(ui.busy, [true]);
  assert.equal(ui.close(), false);
  ui.toggleAll(false);
  ui.toggleItem(project, false);
  ui.cancelDeletion();
  await ui.refresh();
  await ui.deleteSelected();
  assert.equal(ui.selectedItems.value.length, 2);
  assert.equal(ui.calls.length, 3);
  assert.deepEqual(ui.calls.at(-1), ['delete_storage_cleanup_items', { items: [{ kind: 'project', id: '26-3' }, { kind: 'template', id: '26' }] }]);
  pending.resolve({ snapshot: { ...clone(snapshot), projects: [], templates: [] }, deleted: [project, template], failed: [], deletedBytes: 3 * GB, freedBytes: 0 });
  await task;
  assert.deepEqual(ui.busy, [true, false]);
  assert.equal(ui.state.visible, true);
  assert.equal(ui.readyCount, 0);
  assert.equal(ui.selectedItems.value.length, 0);
  assert.equal(ui.state.lastResult.deletedBytes, 3 * GB);
  assert.equal(ui.state.lastResult.freedBytes, 0);
  assert.equal(ui.cleaned.length, 1);
});

test('partial failures retain failed selections and reasons, support repeated deletions and separately total directory bytes and disk gain', async () => {
  let times = 0;
  const ui = harness({ deletion: async () => ++times === 1 ? {
    snapshot: { ...clone(snapshot), projects: [], templates: [{ ...template, referencedBy: [] }], space: { ...space, availableBytes: 11 * GB } },
    deleted: [project], failed: [{ kind: 'template', id: '26', message: '文件被占用' }], deletedBytes: 2 * GB, freedBytes: GB,
  } : {
    snapshot: { ...clone(snapshot), projects: [], templates: [], space: { ...space, availableBytes: 11 * GB } },
    deleted: [template], failed: [], deletedBytes: GB, freedBytes: 0,
  } });
  await ui.start();
  ui.toggleAll(true);
  ui.requestDeletion();
  await ui.deleteSelected();
  assert.equal(ui.selectedItems.value.length, 1);
  assert.equal(ui.selectedItems.value[0].id, '26');
  assert.equal(ui.state.lastResult.failed[0].message, '文件被占用');
  assert.equal(ui.state.cumulativeDeletedBytes, 2 * GB);
  assert.equal(ui.state.cumulativeFreedBytes, GB);
  assert.equal(ui.readyCount, 0);
  ui.requestDeletion();
  await ui.deleteSelected();
  assert.equal(ui.state.cumulativeDeletedBytes, 3 * GB);
  assert.equal(ui.state.cumulativeFreedBytes, GB);
  assert.equal(ui.state.space.availableBytes, 11 * GB);
  assert.equal(ui.state.visible, true);
  assert.equal(ui.readyCount, 0);
  ui.close();
  assert.equal(ui.readyCount, 1);
});

test('native failures are recoverable without losing selection, readiness or leaking the busy state', async () => {
  const ui = harness({ deletion: async () => { throw new Error('权限不足'); } });
  await ui.start();
  ui.toggleAll(true);
  ui.requestDeletion();
  await ui.deleteSelected();
  assert.equal(ui.state.deleting, false);
  assert.equal(ui.state.confirming, false);
  assert.equal(ui.state.visible, true);
  assert.equal(ui.selectedItems.value.length, 2);
  assert.equal(ui.state.error, '权限不足');
  assert.equal(ui.readyCount, 0);
  assert.deepEqual(ui.busy, [true, false]);
  assert.equal(ui.requestDeletion(), true);
});

test('refresh removes stale selected IDs and updates local metadata without any remote calls', async () => {
  let scans = 0;
  const ui = harness({ list: async () => ++scans === 1 ? clone(snapshot) : { ...clone(snapshot), projects: [], templates: [] } });
  await ui.start();
  ui.toggleAll(true);
  await ui.refresh();
  assert.equal(ui.selectedItems.value.length, 0);
  assert.equal(ui.state.selected.size, 0);
  assert.ok(ui.calls.every(([name]) => ['check_storage_space', 'list_storage_cleanup_items'].includes(name)));
  assert.equal(ui.readyCount, 0);
});

test('storage formatting distinguishes directory sizes, actual signed gain and missing usage dates', () => {
  assert.equal(formatStorageBytes(0), '0 B');
  assert.equal(formatStorageBytes(20 * GB), '20.0 GB');
  assert.equal(formatStorageDelta(0), '0 B');
  assert.equal(formatStorageDelta(GB), '+1.0 GB');
  assert.equal(formatStorageDelta(-GB), '−1.0 GB');
  assert.equal(formatStorageDate(null), '暂无记录');
});
