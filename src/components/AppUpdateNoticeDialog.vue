<script setup>
import { computed } from 'vue';

const props = defineProps({
  visible: {
    type: Boolean,
    default: false,
  },
  update: {
    type: Object,
    default: null,
  },
  phase: {
    type: String,
    default: 'ready',
  },
  progress: {
    type: Number,
    default: 0,
  },
  error: {
    type: String,
    default: '',
  },
  allowSkip: {
    type: Boolean,
    default: true,
  },
});

const emit = defineEmits(['close', 'confirm', 'retry', 'exit']);

const downloading = computed(() => props.phase === 'downloading');
const installing = computed(() => props.phase === 'installing');
const failed = computed(() => props.phase === 'error');
const available = computed(() => props.phase === 'available');
const ready = computed(() => props.phase === 'ready');
const canClose = computed(
  () => props.allowSkip && !downloading.value && !installing.value,
);

const progressLabel = computed(() => {
  if (installing.value) {
    return '正在安装，完成后客户端会自动重启…';
  }
  if (failed.value) {
    return props.error || '更新失败';
  }
  if (downloading.value) {
    return `正在下载安装包 ${Math.max(0, Math.min(100, Math.round(props.progress)))}%`;
  }
  if (available.value) {
    return '点击“立即更新”开始下载并安装';
  }
  if (ready.value) {
    return '安装包已下载并通过签名校验';
  }
  return '';
});

function close() {
  if (!canClose.value) {
    return;
  }
  emit('close');
}

function confirm() {
  emit('confirm');
}

function retry() {
  emit('retry');
}

function exit() {
  emit('exit');
}
</script>

<template>
  <teleport to="body">
    <transition name="app-update-fade">
      <div
        v-if="visible && update"
        class="app-update-mask"
        role="presentation"
        @click.self="close"
      >
        <section
          class="app-update-dialog"
          aria-modal="true"
          role="dialog"
          aria-labelledby="app-update-title"
        >
          <h2 id="app-update-title">发现新版本</h2>

          <div class="app-update-versions">
            <span class="app-update-version">
              当前 <strong>{{ update.currentVersion || '-' }}</strong>
            </span>
            <span class="app-update-arrow">→</span>
            <span class="app-update-version is-latest">
              最新 <strong>{{ update.latestVersion }}</strong>
            </span>
          </div>

          <div v-if="update.changelog" class="app-update-notes">
            {{ update.changelog }}
          </div>

          <div v-if="downloading || installing" class="app-update-progress">
            <div class="app-update-progress-track">
              <div
                class="app-update-progress-value"
                :class="{ 'is-installing': installing }"
                :style="{ width: `${installing ? 100 : progress}%` }"
              ></div>
            </div>
            <span class="app-update-progress-label">{{ progressLabel }}</span>
          </div>

          <p v-else-if="available || ready" class="app-update-hint">
            {{ progressLabel }}
          </p>
          <p v-else-if="failed" class="app-update-error">{{ progressLabel }}</p>

          <div class="app-update-actions">
            <template v-if="downloading">
              <button type="button" class="app-update-button" @click="exit">
                退出客户端
              </button>
            </template>
            <template v-else-if="installing">
              <button type="button" class="app-update-button" disabled>
                正在安装…
              </button>
            </template>
            <template v-else-if="failed">
              <button
                v-if="allowSkip"
                type="button"
                class="app-update-button"
                @click="close"
              >
                稍后再说
              </button>
              <button
                v-else
                type="button"
                class="app-update-button"
                @click="exit"
              >
                退出客户端
              </button>
              <button
                type="button"
                class="app-update-button is-primary"
                @click="retry"
              >
                重试
              </button>
            </template>
            <template v-else-if="available">
              <button
                v-if="allowSkip"
                type="button"
                class="app-update-button"
                @click="close"
              >
                稍后再说
              </button>
              <button
                v-else
                type="button"
                class="app-update-button"
                @click="exit"
              >
                退出客户端
              </button>
              <button
                type="button"
                class="app-update-button is-primary"
                @click="confirm"
              >
                立即更新
              </button>
            </template>
            <template v-else>
              <button
                v-if="allowSkip"
                type="button"
                class="app-update-button"
                @click="close"
              >
                稍后再说
              </button>
              <button
                v-else
                type="button"
                class="app-update-button"
                @click="exit"
              >
                退出客户端
              </button>
              <button
                type="button"
                class="app-update-button is-primary"
                @click="confirm"
              >
                立即安装
              </button>
            </template>
          </div>
        </section>
      </div>
    </transition>
  </teleport>
</template>

<style scoped>
.app-update-mask {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.56);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
}

.app-update-dialog {
  width: min(440px, 100%);
  padding: 24px 24px 20px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 16px;
  background: #10182f;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.46);
  color: #ffffff;
}

.app-update-dialog h2 {
  margin: 0;
  color: rgba(255, 255, 255, 0.96);
  font-size: 18px;
  font-weight: 800;
  line-height: 1.35;
}

.app-update-versions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 18px;
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(74, 142, 255, 0.08);
  font-size: 13px;
  color: rgba(255, 255, 255, 0.72);
}

.app-update-version strong {
  color: rgba(255, 255, 255, 0.96);
  font-weight: 700;
}

.app-update-version.is-latest strong {
  color: #6ea8ff;
}

.app-update-arrow {
  color: rgba(255, 255, 255, 0.4);
}

.app-update-notes {
  max-height: 180px;
  margin-top: 14px;
  overflow-y: auto;
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
  color: rgba(255, 255, 255, 0.78);
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}

.app-update-progress {
  margin-top: 16px;
}

.app-update-progress-track {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
}

.app-update-progress-value {
  height: 100%;
  border-radius: 999px;
  background: #2f6bff;
  transition: width 200ms ease;
}

.app-update-progress-value.is-installing {
  background: #3fbf7f;
}

.app-update-progress-label {
  display: block;
  margin-top: 8px;
  color: rgba(255, 255, 255, 0.6);
  font-size: 12px;
}

.app-update-hint {
  margin: 14px 0 0;
  color: rgba(255, 255, 255, 0.6);
  font-size: 12px;
  line-height: 1.6;
}

.app-update-error {
  margin: 14px 0 0;
  color: #ff8b8b;
  font-size: 12px;
  line-height: 1.6;
  word-break: break-word;
}

.app-update-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 18px;
}

.app-update-button {
  min-width: 96px;
  height: 36px;
  padding: 0 16px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 8px;
  background: transparent;
  color: rgba(255, 255, 255, 0.82);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: 160ms ease;
}

.app-update-button:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.3);
  color: #ffffff;
}

.app-update-button:disabled {
  cursor: default;
  opacity: 0.6;
}

.app-update-button.is-primary {
  border-color: transparent;
  background: #2f6bff;
  color: #ffffff;
}

.app-update-button.is-primary:hover {
  background: #4a80ff;
}

.app-update-fade-enter-active,
.app-update-fade-leave-active {
  transition: opacity 160ms ease;
}

.app-update-fade-enter-from,
.app-update-fade-leave-to {
  opacity: 0;
}
</style>
