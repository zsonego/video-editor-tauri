import { computed, reactive } from 'vue';

export const storageCleanupKey = (item) => JSON.stringify([item.kind, String(item.id)]);

export function formatStorageBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const unit = bytes ? Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024))) : 0;
  return `${(bytes / (1024 ** unit)).toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

export function formatStorageDelta(value) {
  const bytes = Number(value) || 0;
  return `${bytes > 0 ? '+' : bytes < 0 ? '−' : ''}${formatStorageBytes(Math.abs(bytes))}`;
}

export function formatStorageDate(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '暂无记录';
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false });
}

// This controller only calls explicit local Tauri commands. All destructive work,
// path validation and final reference checks remain in the native implementation.
export function createStorageCleanupController({
  invoke,
  isNative = () => false,
  onReady = () => {},
  onCheckError = () => {},
  onBusyChange = () => {},
  onCleaned = () => {},
}) {
  const state = reactive({
    visible: false, loading: false, deleting: false, confirming: false,
    ready: false, error: '', space: null, projects: [], templates: [], warnings: [],
    selected: new Set(), lastResult: null,
    cumulativeDeletedBytes: 0, cumulativeFreedBytes: 0,
  });
  let started = false;
  const items = computed(() => [...state.projects, ...state.templates]);
  const selectableItems = computed(() => items.value.filter((item) => !item.blockedReason));
  const selectedItems = computed(() => selectableItems.value.filter((item) => state.selected.has(storageCleanupKey(item))));
  const selectedBytes = computed(() => selectedItems.value.reduce((total, item) => total + Math.max(0, Number(item.sizeBytes) || 0), 0));
  const allSelected = computed(() => selectableItems.value.length > 0 && selectedItems.value.length === selectableItems.value.length);
  const blockers = computed(() => selectedItems.value.flatMap((item) => {
    const references = (item.referencedBy || []).filter((reference) => !state.selected.has(storageCleanupKey(reference)));
    return references.length ? [{ item, references }] : [];
  }));
  const markReady = () => {
    if (state.ready) return;
    state.ready = true;
    onReady();
  };
  const applySnapshot = (snapshot) => {
    if (!snapshot || !Array.isArray(snapshot.projects) || !Array.isArray(snapshot.templates)) {
      throw new Error('本地清理列表返回格式无效，请刷新重试');
    }
    state.space = snapshot.space || state.space;
    state.projects = snapshot.projects;
    state.templates = snapshot.templates;
    state.warnings = Array.isArray(snapshot.warnings) ? snapshot.warnings : [];
    const allowed = new Set(selectableItems.value.map(storageCleanupKey));
    for (const key of state.selected) if (!allowed.has(key)) state.selected.delete(key);
  };
  async function refresh() {
    if (state.deleting || state.loading) return;
    state.loading = true;
    state.confirming = false;
    state.error = '';
    try {
      applySnapshot(await invoke('list_storage_cleanup_items'));
    } catch (error) {
      state.error = error?.message || String(error) || '读取本地清理列表失败';
    } finally {
      state.loading = false;
    }
  }
  async function start() {
    if (started) return;
    started = true;
    if (!isNative()) { markReady(); return; }
    try {
      const space = await invoke('check_storage_space');
      state.space = space;
      if (!space?.lowSpace) { markReady(); return; }
      state.visible = true;
      await refresh();
    } catch (error) {
      // A disk-information failure must not permanently block app startup.
      state.error = error?.message || String(error) || '检查磁盘空间失败';
      onCheckError(error);
      markReady();
    }
  }
  function close() {
    if (state.deleting) return false;
    state.visible = false;
    state.confirming = false;
    markReady();
    return true;
  }
  function toggleItem(item, selected) {
    if (state.deleting || state.loading || item.blockedReason) return;
    const key = storageCleanupKey(item);
    if (!selectableItems.value.some((candidate) => storageCleanupKey(candidate) === key)) return;
    if (selected) state.selected.add(key);
    else state.selected.delete(key);
    state.confirming = false;
  }
  function toggleAll(selected) {
    if (state.deleting || state.loading) return;
    for (const item of selectableItems.value) toggleItem(item, selected);
  }
  function requestDeletion() {
    if (state.deleting || state.loading || !selectedItems.value.length || blockers.value.length) return false;
    state.error = '';
    state.confirming = true;
    return true;
  }
  function cancelDeletion() {
    if (!state.deleting) state.confirming = false;
  }
  async function deleteSelected() {
    if (!state.confirming || state.deleting || state.loading || !selectedItems.value.length || blockers.value.length) return;
    const targets = selectedItems.value.map(({ kind, id }) => ({ kind, id }));
    state.deleting = true;
    state.error = '';
    onBusyChange(true);
    try {
      const result = await invoke('delete_storage_cleanup_items', { items: targets });
      applySnapshot(result.snapshot);
      for (const item of result.deleted || []) state.selected.delete(storageCleanupKey(item));
      state.lastResult = result;
      state.cumulativeDeletedBytes += Math.max(0, Number(result.deletedBytes) || 0);
      state.cumulativeFreedBytes += Number(result.freedBytes) || 0;
      onCleaned(result);
    } catch (error) {
      state.error = error?.message || String(error) || '清理失败，请刷新后重试';
    } finally {
      state.confirming = false;
      state.deleting = false;
      onBusyChange(false);
    }
  }
  return {
    state, items, selectableItems, selectedItems, selectedBytes, allSelected, blockers,
    start, refresh, close, toggleItem, toggleAll, requestDeletion, cancelDeletion, deleteSelected,
  };
}
