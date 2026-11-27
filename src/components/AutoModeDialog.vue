<script setup>
import { computed, onMounted, ref } from 'vue';
import { runAutoModeSample } from '../utils/autoModeProject';
import AppIcon from './AppIcon.vue';

const emit = defineEmits(['close']);
const dialog = ref(null);
const running = ref(false);
const stopRequested = ref(false);
const status = ref('等待开始');
const progress = ref(0);
const error = ref('');
const result = ref(null);
const stepIndex = ref(-1);
const stepDetail = ref('');

const steps = [
  { id: 'task', label: '读取任务' },
  { id: 'template', label: '准备模板' },
  { id: 'download', label: '下载素材' },
  { id: 'match', label: '匹配素材' },
  { id: 'preprocess', label: '预处理素材' },
  { id: 'preview', label: '生成预览视频' },
  { id: 'export', label: '生成成片' },
];
const stepAppearance = {
  active: { text: '进行中' },
  done: { icon: 'check_box', text: '已完成' },
  failed: { icon: 'warning', text: '失败' },
};
const stepRows = computed(() => steps.slice(0, stepIndex.value + 1).map((step, index) => {
  let state = 'done';
  if (index === stepIndex.value) state = error.value ? 'failed' : 'active';
  return { ...step, state, ...stepAppearance[state] };
}));

onMounted(() => dialog.value.showModal());

async function start() {
  if (running.value || stopRequested.value) return;
  running.value = true;
  error.value = '';
  result.value = null;
  status.value = '正在处理';
  progress.value = 0;
  stepIndex.value = 0;
  stepDetail.value = '';
  try {
    result.value = await runAutoModeSample((stepId, message, percent) => {
      const index = steps.findIndex((step) => step.id === stepId);
      if (!running.value || index < stepIndex.value) return;
      stepIndex.value = index;
      stepDetail.value = message;
      progress.value = Math.max(progress.value, Math.min(100, percent));
    });
    stepIndex.value = steps.length;
    status.value = '处理完成';
    progress.value = 100;
  } catch (cause) {
    // 命令返回的阶段能准确归位，即使对应的进度事件还没送到前端。
    const failedIndex = steps.findIndex((step) => step.id === cause?.step);
    if (failedIndex >= 0) stepIndex.value = failedIndex;
    status.value = '处理失败';
    error.value = cause?.message || String(cause || '自动处理失败');
  } finally {
    running.value = false;
    if (stopRequested.value) emit('close');
  }
}

function cancel() {
  if (running.value) {
    stopRequested.value = true;
  } else {
    emit('close');
  }
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="auto-mode-dialog"
      aria-labelledby="auto-mode-title"
      @cancel.prevent
    >
      <h2 id="auto-mode-title" class="text-lg font-bold">自动处理</h2>
      <p class="mt-4 text-sm" role="status">{{ status }}</p>
      <progress class="auto-mode-progress" :value="progress" max="100" :aria-label="status" />
      <ol v-if="stepRows.length" class="auto-mode-steps" aria-label="处理步骤">
        <li
          v-for="step in stepRows"
          :key="step.id"
          class="auto-mode-step"
          :class="`is-${step.state}`"
          :aria-current="step.state === 'active' ? 'step' : undefined"
        >
          <span
            v-if="step.state === 'active'"
            class="auto-mode-step-icon auto-mode-step-spinner"
            aria-hidden="true"
          ></span>
          <AppIcon
            v-else
            :name="step.icon"
            :size="16"
            class="auto-mode-step-icon"
          />
          <div class="auto-mode-step-content">
            <div class="auto-mode-step-heading">
              <span>{{ step.label }}</span>
              <span class="auto-mode-step-state">{{ step.text }}</span>
            </div>
            <p v-if="step.state === 'active' && stepDetail" class="auto-mode-step-detail">
              {{ stepDetail }}
            </p>
            <p v-if="step.state === 'failed'" class="auto-mode-step-error" role="alert">
              {{ error }}
            </p>
          </div>
        </li>
      </ol>
      <p v-if="stopRequested && running" class="mt-2 text-xs text-white/60">
        当前任务结束后关闭窗口。
      </p>
      <dl v-if="result" class="auto-mode-output mt-3 text-xs text-white/75">
        <dt>成片预览</dt>
        <dd>{{ result.previewPath }}</dd>
        <dt>成片</dt>
        <dd>{{ result.outputPath }}</dd>
      </dl>
      <div class="mt-6 flex justify-end gap-3">
        <button
          class="rounded-lg border border-white/20 px-4 py-2 text-sm disabled:opacity-50"
          type="button"
          :disabled="stopRequested && running"
          @click="cancel"
        >
          {{ stopRequested && running ? '等待当前任务结束' : '取消自动处理' }}
        </button>
        <button
          class="rounded-lg bg-electric-blue px-4 py-2 text-sm font-bold disabled:opacity-50"
          type="button"
          :disabled="running || stopRequested"
          autofocus
          @click="start"
        >
          开始处理
        </button>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.auto-mode-dialog {
  position: fixed;
  inset: 0;
  margin: auto;
  width: min(500px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  padding: 24px;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 16px;
  background: #1a2237;
  color: #fff;
  box-shadow: 0 24px 60px rgb(0 0 0 / 50%);
}

.auto-mode-dialog::backdrop {
  background: rgb(0 0 0 / 65%);
}

.auto-mode-progress {
  display: block;
  width: 100%;
  height: 8px;
  margin-top: 12px;
  accent-color: #4a8eff;
}

.auto-mode-steps {
  display: grid;
  gap: 4px;
  margin: 16px 0 0;
  padding: 0;
  list-style: none;
}

.auto-mode-step {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 7px;
  color: rgb(226 232 240 / 63%);
  font-size: 13px;
}

.auto-mode-step.is-active,
.auto-mode-step.is-failed {
  background: rgb(255 255 255 / 5%);
  color: #fff;
}

.auto-mode-step-icon {
  flex: none;
  margin-top: 2px;
}

.is-done .auto-mode-step-icon,
.is-done .auto-mode-step-state {
  color: #86efac;
}

.is-active .auto-mode-step-state {
  color: #93c5fd;
}

.is-failed .auto-mode-step-icon,
.is-failed .auto-mode-step-state,
.auto-mode-step-error {
  color: #fca5a5;
}

.auto-mode-step-spinner {
  display: inline-block;
  width: 16px;
  height: 16px;
  border: 2px solid rgb(147 197 253 / 28%);
  border-top-color: #93c5fd;
  border-radius: 50%;
  animation: auto-mode-spin 0.85s linear infinite;
}

@keyframes auto-mode-spin {
  to { transform: rotate(360deg); }
}

.auto-mode-step-content {
  flex: 1;
  min-width: 0;
}

.auto-mode-step-heading {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

.auto-mode-step-state,
.auto-mode-step-detail,
.auto-mode-step-error {
  font-size: 12px;
}

.auto-mode-step-detail,
.auto-mode-step-error {
  margin: 4px 0 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.auto-mode-output {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 6px 12px;
}

.auto-mode-output dd {
  overflow-wrap: anywhere;
}
</style>
