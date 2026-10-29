<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import {
  createStorageCleanupController, formatStorageBytes, formatStorageDate,
  formatStorageDelta, storageCleanupKey,
} from '../utils/storageCleanup.js';

const emit = defineEmits(['ready', 'busy-change', 'cleaned']);
const controller = createStorageCleanupController({
  invoke,
  isNative: () => typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__),
  onReady: () => emit('ready'),
  onCheckError: (error) => console.warn('[storage-cleanup] 磁盘空间检查失败，继续启动：', error),
  onBusyChange: (busy) => emit('busy-change', busy),
  onCleaned: (result) => emit('cleaned', result),
});
const { state, selectedItems, selectedBytes, allSelected, selectableItems, blockers } = controller;
const dialogElement = ref(null);
const groups = [
  { key: 'projects', label: '本地工程', empty: '暂无本地工程' },
  { key: 'templates', label: '本地模板', empty: '暂无本地模板' },
];
let previousFocus = null;
let previousOverflow = '';
let overflowLocked = false;

function focusableElements() {
  return [...(dialogElement.value?.querySelectorAll(
    'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
  ) || [])].filter((element) => !element.closest('[hidden]'));
}

function handleKeydown(event) {
  if (!state.visible) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    controller.close();
  } else if (event.key === 'Tab') {
    const elements = focusableElements();
    const first = elements[0];
    const last = elements[elements.length - 1];
    const active = document.activeElement;
    if (!elements.length) {
      event.preventDefault();
      dialogElement.value?.focus();
    } else if (!dialogElement.value?.contains(active) || active === dialogElement.value ||
      (event.shiftKey && active === first) || (!event.shiftKey && active === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }
}

function handleFocusIn(event) {
  if (state.visible && !dialogElement.value?.contains(event.target)) {
    (focusableElements()[0] || dialogElement.value)?.focus();
  }
}

watch(() => state.visible, async (visible) => {
  if (visible) {
    previousFocus = document.activeElement;
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    overflowLocked = true;
    await nextTick();
    if (state.visible) (focusableElements()[0] || dialogElement.value)?.focus();
  } else {
    if (overflowLocked) document.body.style.overflow = previousOverflow;
    overflowLocked = false;
    await nextTick();
    if (previousFocus?.isConnected) previousFocus.focus();
  }
});

watch(() => state.deleting, async (deleting) => {
  await nextTick();
  if (!state.visible) return;
  if (deleting) dialogElement.value?.focus();
  else (focusableElements()[0] || dialogElement.value)?.focus();
});

onMounted(() => {
  document.addEventListener('keydown', handleKeydown, true);
  document.addEventListener('focusin', handleFocusIn, true);
  void controller.start();
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleKeydown, true);
  document.removeEventListener('focusin', handleFocusIn, true);
  if (overflowLocked) document.body.style.overflow = previousOverflow;
});
</script>

<template>
  <Teleport to="body">
    <div v-if="state.visible" class="storage-cleanup-mask" role="presentation">
      <section
        ref="dialogElement"
        class="storage-cleanup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="storage-cleanup-title"
        aria-describedby="storage-cleanup-description"
        :aria-busy="state.deleting || state.loading"
        tabindex="-1"
      >
        <header class="cleanup-heading">
          <div>
            <h2 id="storage-cleanup-title">清理本地存储</h2>
            <p id="storage-cleanup-description">启动时检测到磁盘可用空间不足 {{ formatStorageBytes(state.space?.thresholdBytes || 20 * 1024 ** 3) }}，请选择不再需要的工程和模板。</p>
          </div>
          <button class="cleanup-close" type="button" aria-label="关闭清理窗口" :disabled="state.deleting" @click="controller.close()">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false">
              <path d="M6 6L18 18M18 6L6 18" />
            </svg>
          </button>
        </header>

        <div class="cleanup-space-summary">
          <span>当前可用 <strong>{{ formatStorageBytes(state.space?.availableBytes) }}</strong></span>
          <span>磁盘总量 {{ formatStorageBytes(state.space?.totalBytes) }}</span>
        </div>

        <div v-if="state.error" class="cleanup-notice is-error" role="alert">{{ state.error }}</div>
        <ul v-if="state.warnings.length" class="cleanup-notice cleanup-warnings">
          <li v-for="(warning, index) in state.warnings" :key="index">{{ typeof warning === 'string' ? warning : warning.message || String(warning) }}</li>
        </ul>

        <div v-if="state.lastResult" class="cleanup-result" role="status" aria-live="polite">
          <div>本次清理目录大小 <strong>{{ formatStorageBytes(state.lastResult.deletedBytes) }}</strong> · 实际可用空间增量 <strong>{{ formatStorageDelta(state.lastResult.freedBytes) }}</strong></div>
          <div>累计清理目录大小 {{ formatStorageBytes(state.cumulativeDeletedBytes) }} · 累计可用空间增量 {{ formatStorageDelta(state.cumulativeFreedBytes) }} · 剩余空间 {{ formatStorageBytes(state.space?.availableBytes) }}</div>
          <small>目录大小与磁盘实际增量可能不同，实际增量为 0 也不代表未删除。</small>
          <ul v-if="state.lastResult.failed?.length" class="cleanup-failures">
            <li v-for="(failure, index) in state.lastResult.failed" :key="index">{{ failure.name || failure.id }}：{{ failure.message }}</li>
          </ul>
        </div>

        <div class="cleanup-selection-heading">
          <label class="cleanup-select-all">
            <input
              type="checkbox"
              aria-label="全选可清理项目"
              :checked="allSelected"
              :indeterminate="selectedItems.length > 0 && !allSelected"
              :disabled="state.loading || state.deleting || !selectableItems.length"
              @change="controller.toggleAll($event.target.checked)"
            />
            全选
          </label>
          <span>已选 {{ selectedItems.length }} 项，预计清理 {{ formatStorageBytes(selectedBytes) }}</span>
        </div>
        <div v-if="state.loading" class="cleanup-loading" role="status"><span class="cleanup-spinner" aria-hidden="true"></span>正在扫描本地文件…</div>

        <div class="cleanup-lists">
          <section v-for="group in groups" :key="group.key" class="cleanup-list-section" :aria-labelledby="`cleanup-${group.key}-title`">
            <div class="cleanup-list-heading">
              <h3 :id="`cleanup-${group.key}-title`">{{ group.label }} <span>{{ state[group.key].length }}</span></h3>
            </div>
            <div class="cleanup-list custom-scrollbar">
              <p v-if="!state.loading && !state[group.key].length" class="cleanup-empty">{{ group.empty }}</p>
              <label
                v-for="item in state[group.key]"
                :key="storageCleanupKey(item)"
                class="cleanup-item"
                :class="{ 'is-protected': item.blockedReason }"
              >
                <input
                  type="checkbox"
                  :aria-label="`选择${group.key === 'projects' ? '工程' : '模板'}：${item.name}`"
                  :checked="state.selected.has(storageCleanupKey(item))"
                  :disabled="state.deleting || state.loading || Boolean(item.blockedReason)"
                  @change="controller.toggleItem(item, $event.target.checked)"
                />
                <span class="cleanup-item-content">
                  <span class="cleanup-item-top"><strong :title="item.path">{{ item.name }}</strong><span>{{ formatStorageBytes(item.sizeBytes) }}</span></span>
                  <span class="cleanup-item-detail">修改时间：{{ formatStorageDate(item.modifiedAtMs) }}</span>
                  <span v-if="item.blockedReason" class="cleanup-protected">受保护：{{ item.blockedReason }}</span>
                </span>
              </label>
            </div>
          </section>
        </div>

        <div v-if="blockers.length" class="cleanup-notice cleanup-blockers" role="status">
          <div v-for="entry in blockers" :key="storageCleanupKey(entry.item)">
            “{{ entry.item.name }}”仍被 {{ entry.references.map((reference) => `“${reference.name || reference.id}”`).join('、') }} 引用，请一并选择引用项；列表外的引用不可清理。
          </div>
        </div>
        <div v-if="state.confirming" class="cleanup-confirmation" role="alert">
          <strong>永久删除所选 {{ selectedItems.length }} 项？</strong>
          <p>将删除本地文件，无法撤销。确认不再需要后再继续。</p>
          <div class="cleanup-confirmation-actions">
            <button type="button" class="cleanup-button" :disabled="state.deleting" @click="controller.cancelDeletion()">取消</button>
            <button type="button" class="cleanup-button is-danger" :disabled="state.deleting" @click="controller.deleteSelected()">
              <span v-if="state.deleting" class="cleanup-spinner" aria-hidden="true"></span>{{ state.deleting ? '正在永久删除…' : '确认永久删除' }}
            </button>
          </div>
        </div>

        <footer class="cleanup-footer">
          <div>
            <button type="button" class="cleanup-button" :disabled="state.loading || state.deleting" @click="controller.refresh()">刷新</button>
            <button type="button" class="cleanup-button" :disabled="state.deleting" @click="controller.close()">关闭</button>
            <button type="button" class="cleanup-button is-danger" :disabled="state.loading || state.deleting || !selectedItems.length || Boolean(blockers.length)" @click="controller.requestDeletion()">清理所选项目</button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.storage-cleanup-mask { position: fixed; inset: 0; z-index: 11000; display: grid; place-items: center; padding: 24px; background: #0009; backdrop-filter: blur(3px); }
.storage-cleanup-dialog { display: flex; flex-direction: column; gap: 14px; width: min(1000px, 100%); max-height: calc(100vh - 48px); max-height: calc(100dvh - 48px); padding: 24px; overflow: auto; border: 1px solid #ffffff21; border-radius: 16px; background: #10182f; color: #e7edfa; box-shadow: 0 28px 80px #0007; font-size: 13px; outline: none; }
.cleanup-heading, .cleanup-space-summary, .cleanup-selection-heading, .cleanup-item-top, .cleanup-footer { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.cleanup-heading { align-items: flex-start; }
.cleanup-heading h2 { margin: 0 0 8px; font-size: 20px; }
.cleanup-heading p, .cleanup-confirmation p { margin: 0; color: #a7b4cd; line-height: 1.6; }
.cleanup-close { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 6px; background: #ffffff0d; color: #b7c5df; line-height: 1; cursor: pointer; }
.cleanup-close svg { display: block; flex: none; width: 18px; height: 18px; }
.cleanup-space-summary { flex-wrap: wrap; padding: 12px 14px; border-radius: 8px; background: #ffffff08; color: #9eafce; }
.cleanup-space-summary strong { margin-left: 8px; color: #f4bc65; font-size: 18px; }
.cleanup-select-all, .cleanup-item { display: flex; gap: 10px; }
.cleanup-select-all { align-items: center; cursor: pointer; }
.cleanup-selection-heading > span { color: #a8b7d2; }
.cleanup-dialog input, .cleanup-item input, .cleanup-select-all input { accent-color: #4a8eff; }
.cleanup-lists { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.cleanup-list-section { min-width: 0; overflow: hidden; border: 1px solid #ffffff1a; border-radius: 10px; background: #07112666; }
.cleanup-list-heading { padding: 12px 14px; border-bottom: 1px solid #ffffff12; }
.cleanup-list-heading h3 { margin: 0; font-size: 14px; }
.cleanup-list-heading h3 span { margin-left: 6px; color: #91a4c6; font-weight: 400; }
.cleanup-list { height: min(30vh, 300px); min-height: 140px; overflow: auto; overscroll-behavior: contain; }
.cleanup-item { align-items: flex-start; padding: 12px 14px; border-bottom: 1px solid #ffffff0c; cursor: pointer; }
.cleanup-item:hover { background: #ffffff04; }
.cleanup-item input { margin: 3px 0 0; flex: none; }
.cleanup-item-content { display: grid; gap: 5px; flex: 1; min-width: 0; }
.cleanup-item-top { align-items: flex-start; gap: 10px; }
.cleanup-item-top strong { min-width: 0; overflow-wrap: anywhere; line-height: 1.4; }
.cleanup-item-top > span { flex: none; color: #bdcbe2; }
.cleanup-item-detail { color: #8d9fbf; font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.cleanup-protected { color: #e5b97d; font-size: 11px; }
.cleanup-item.is-protected { cursor: not-allowed; }
.cleanup-empty { padding: 28px 14px; color: #8293b3; text-align: center; }
.cleanup-notice, .cleanup-result, .cleanup-confirmation { padding: 12px 14px; border: 1px solid #f0bd662e; border-radius: 8px; background: #f0bd660a; color: #e4c18c; line-height: 1.65; overflow-wrap: anywhere; }
.cleanup-notice.is-error, .cleanup-failures { color: #ffb3b3; }
.cleanup-notice.is-error { border-color: #ff77774d; background: #ff77770a; }
.cleanup-warnings { margin: 0; padding-left: 30px; }
.cleanup-result { border-color: #6cbaad33; background: #6cbaad0a; color: #a7cfc9; }
.cleanup-result small { color: #94a7bf; }
.cleanup-failures { margin: 8px 0 0; padding-left: 18px; }
.cleanup-confirmation strong { color: #ffd2bd; }
.cleanup-confirmation-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
.cleanup-footer { flex-wrap: wrap; justify-content: flex-end; }
.cleanup-footer > div { display: flex; flex-wrap: wrap; gap: 8px; }
.cleanup-button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 7px 12px; border: 1px solid #ffffff24; border-radius: 7px; background: #ffffff0b; color: #dbe5f9; font-size: 12px; cursor: pointer; }
.cleanup-button:hover:not(:disabled), .cleanup-close:hover:not(:disabled) { background: #ffffff18; }
.cleanup-button.is-danger { border-color: #ef89774d; background: #b8523d33; color: #ffd4c9; }
.cleanup-button:disabled, .cleanup-close:disabled { cursor: not-allowed; opacity: 0.45; }
.cleanup-button:focus-visible, .cleanup-close:focus-visible, .cleanup-item input:focus-visible, .cleanup-select-all input:focus-visible { outline: 2px solid #75a9ff; outline-offset: 3px; }
.cleanup-loading { display: flex; align-items: center; justify-content: center; gap: 8px; color: #a9bfe0; }
.cleanup-spinner { display: inline-block; width: 14px; height: 14px; flex: none; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: cleanup-spin 0.8s linear infinite; }
@keyframes cleanup-spin { to { transform: rotate(360deg); } }
@media (max-width: 700px) { .storage-cleanup-mask { padding: 12px; } .storage-cleanup-dialog { padding: 16px; max-height: calc(100vh - 24px); max-height: calc(100dvh - 24px); } .cleanup-lists { grid-template-columns: 1fr; } .cleanup-list { height: 180px; } .cleanup-footer > div { width: 100%; justify-content: flex-end; } }
@media (prefers-reduced-motion: reduce) { .cleanup-spinner { animation-duration: 1.6s; } }
</style>
