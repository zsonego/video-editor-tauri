<script setup>
import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { getFileDownloadUrl } from './api/file';
import { getUserInfo } from './api/user';
import AppUpdateNoticeDialog from './components/AppUpdateNoticeDialog.vue';
import SessionExpiredDialogHost from './components/SessionExpiredDialogHost.vue';
import SystemMessageHost from './components/SystemMessageHost.vue';
import StorageCleanupDialogHost from './components/StorageCleanupDialogHost.vue';
import { queryAppUpdate, toUpdateInfo } from './utils/appUpdate';
import { systemMessage } from './utils/message';
import {
  UPDATE_MODE_AUTO,
  UPDATE_MODE_DOWNLOAD,
  UPDATE_MODE_PROMPT,
  clearUpdateSnooze,
  getUpdateMode,
  isUpdateSnoozed,
  snoozeUpdate,
} from './utils/updatePreference';
import {
  encodeBase64Url,
  WINDOWS_RUNTIME_AUTO_DOWNLOAD_ENABLED,
  WINDOWS_RUNTIME_DOWNLOAD_PATH,
  WINDOWS_RUNTIME_VERSION,
} from './config/windowsRuntime';
import {
  clearCurrentPermissions,
  setCurrentPermissions,
} from './utils/permissions';
import {
  clearStoredUploadBuckets,
  refreshStoredUploadBuckets,
} from './utils/uploadBuckets';
import { refreshComposerBeautyPresets } from './utils/beautyPresets';
import {
  handleLutLogout,
  initializeLutCatalog,
  synchronizeLutCatalog,
} from './utils/lutCatalog';
import { reportUpgradeIfNeeded } from './utils/upgradeReport';

const router = useRouter();
// Decide storage cleanup before mounting any route (including login). A low-space
// dialog can clean several batches before the user releases the startup gate.
const storageStartupReady = ref(false);
let finishStorageStartup;
const storageStartupCompletion = new Promise((resolve) => {
  finishStorageStartup = resolve;
});
let appUnmounted = false;

function handleStorageStartupReady() {
  if (storageStartupReady.value) return;
  storageStartupReady.value = true;
  finishStorageStartup();
}

const appBootLoading = ref(false);
const appBootReady = ref(false);
const appBootVisible = ref(false);
const appBootProgress = ref(0);
const appBootStatus = ref('正在检查运行环境...');
const appBootPhase = ref('check');
const appBootDownloadedBytes = ref(0);
const appBootTotalBytes = ref(0);
const appBootError = ref('');
const activeRuntimeDownloadId = ref('');
let unlistenRuntimeProgress = null;
const updateDialogVisible = ref(false);
const updateInfo = ref(null);
let updateCheckRunning = false;
const updatePhase = ref('ready');
const updateProgress = ref(0);
const updateError = ref('');
const silentUpdateDownloading = ref(false);
const silentUpdateProgress = ref(0);
let currentUpdateReady = false;
const updateAllowSkip = ref(true);
let currentUpdateMode = UPDATE_MODE_PROMPT;

function getStoredUserIdentity() {
  try {
    const stored = JSON.parse(localStorage.getItem('userInfo') || 'null') || {};
    const profile = stored.user || stored.profile || stored.sysUser || stored;
    return {
      renterId:
        stored.renterId ||
        stored.tenantId ||
        profile.renterId ||
        profile.tenantId ||
        '',
      userId: stored.userId || profile.userId || '',
    };
  } catch {
    return { renterId: '', userId: '' };
  }
}

async function refreshStartupPermissions() {
  if (!localStorage.getItem('token')) {
    clearCurrentPermissions();
    clearStoredUploadBuckets();
    return;
  }

  clearCurrentPermissions();
  try {
    const response = await getUserInfo(getStoredUserIdentity());
    if (response?.code !== undefined && Number(response.code) !== 0) {
      throw new Error(response?.msg || '用户权限查询失败');
    }
    const permissions = Array.isArray(response?.permissions)
      ? response.permissions
      : response?.data?.permissions;
    setCurrentPermissions(permissions);
    await refreshStoredUploadBuckets();
    try {
      await refreshComposerBeautyPresets();
    } catch (error) {
      console.warn('[beauty] startup preset refresh failed:', error);
    }
  } catch (error) {
    console.warn('[permissions] startup refresh failed:', error);
  }
}

const appBootByteProgress = computed(() => {
  if (appBootPhase.value !== 'download' || !appBootTotalBytes.value) return '';
  return `${formatFileSize(appBootDownloadedBytes.value)} / ${formatFileSize(appBootTotalBytes.value)}`;
});

function formatFileSize(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}

function runtimeErrorMessage(error) {
  const message = String(error?.message || error || '运行环境准备失败');
  if (/HTTP (401|403)/i.test(message)) {
    return '运行环境下载链接已失效，请重试';
  }
  return message;
}

async function fetchWindowsRuntimeDownloadUrl() {
  const encodedPath = encodeBase64Url(WINDOWS_RUNTIME_DOWNLOAD_PATH);
  const response = await getFileDownloadUrl(encodedPath);
  if (response?.code !== undefined && Number(response.code) !== 0) {
    throw new Error(response.msg || '获取运行库下载地址失败');
  }
  const downloadUrl = String(response?.data?.url || '').trim();
  if (!downloadUrl) {
    throw new Error('运行库下载接口未返回下载地址');
  }
  return downloadUrl;
}

async function prepareWindowsRuntime() {
  appBootVisible.value = true;
  appBootLoading.value = true;
  appBootError.value = '';
  appBootProgress.value = 0;
  appBootStatus.value = '正在检查运行环境...';
  appBootPhase.value = 'check';
  appBootDownloadedBytes.value = 0;
  appBootTotalBytes.value = 0;

  const downloadId = `windows-runtime-${Date.now()}`;
  activeRuntimeDownloadId.value = downloadId;

  try {
    appBootStatus.value = '正在获取运行库下载地址...';
    const downloadUrl = await fetchWindowsRuntimeDownloadUrl();
    const result = await invoke('prepare_windows_runtime', {
      downloadUrl,
      runtimeVersion: WINDOWS_RUNTIME_VERSION,
      downloadId,
    });
    if (!result?.ready) throw new Error('运行环境校验未通过');
    appBootProgress.value = 100;
    appBootStatus.value = '运行环境准备完成';
    appBootReady.value = true;
    appBootVisible.value = false;
  } catch (error) {
    console.error('[windows-runtime] preparation failed', error);
    appBootError.value = runtimeErrorMessage(error);
    appBootStatus.value = '运行环境准备失败';
  } finally {
    appBootLoading.value = false;
  }
}

onMounted(async () => {
  await storageStartupCompletion;
  if (appUnmounted) return;
  if (!WINDOWS_RUNTIME_AUTO_DOWNLOAD_ENABLED || !window.__TAURI_INTERNALS__) {
    appBootReady.value = true;
    return;
  }

  try {
    const runtimeReady = await invoke('is_windows_runtime_ready');
    if (runtimeReady) {
      appBootReady.value = true;
      return;
    }

    appBootVisible.value = true;
    appBootLoading.value = true;
    unlistenRuntimeProgress = await listen(
      'windows-runtime-download-progress',
      (event) => {
        const payload = event.payload || {};
        if (payload.downloadId !== activeRuntimeDownloadId.value) return;
        appBootProgress.value = Math.max(
          0,
          Math.min(100, Number(payload.progress) || 0),
        );
        appBootStatus.value = payload.status || appBootStatus.value;
        appBootPhase.value = payload.phase || '';
        appBootDownloadedBytes.value = Number(payload.downloadedBytes) || 0;
        appBootTotalBytes.value = Number(payload.totalBytes) || 0;
      },
    );
    await prepareWindowsRuntime();
  } catch (error) {
    appBootVisible.value = true;
    appBootLoading.value = false;
    appBootError.value = runtimeErrorMessage(error);
    appBootStatus.value = '运行环境准备失败';
  }
});

function handleManualUpdateCheck() {
  if (updateDialogVisible.value) {
    return;
  }
  if (updateCheckRunning) {
    systemMessage.info('正在检查或下载更新，请稍候…');
    return;
  }
  clearUpdateSnooze();
  void runAppUpdateCheck({ manual: true });
}

onMounted(async () => {
  await storageStartupCompletion;
  if (appUnmounted) {
    return;
  }
  void refreshStartupPermissions();
  void initializeLutCatalog();
  void reportUpgradeIfNeeded();
  window.addEventListener('aicut:check-update', handleManualUpdateCheck);
});

// 已登录状态（恢复会话）启动时也检查一次更新，不必等重新登录
watch(
  appBootReady,
  (ready) => {
    if (ready && localStorage.getItem('token') && !updateCheckRunning) {
      void runAppUpdateCheck();
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  appUnmounted = true;
  unlistenRuntimeProgress?.();
  window.removeEventListener('aicut:check-update', handleManualUpdateCheck);
});

function handleLoginSuccess() {
  const redirect =
    typeof router.currentRoute.value.query.redirect === 'string'
      ? router.currentRoute.value.query.redirect
      : '/home';

  router.replace(redirect);
  void synchronizeLutCatalog();
  void runAppUpdateCheck();
  void reportUpgradeIfNeeded();
}

const UPDATE_DEBUG_LOG_ENABLED = true;

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (!Number.isFinite(value) || value <= 0) {
    return '未知大小';
  }
  if (value < 1024 * 1024) {
    return `${(value / 1024).toFixed(1)} KB`;
  }
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function describeUpdateUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return String(url || '');
  }
}

/** 升级流程日志：控制台 + 应用日志 app.log（可用 UPDATE_DEBUG_LOG_ENABLED 关闭） */
async function updateLog(message) {
  console.info('[app-update]', message);
  if (!UPDATE_DEBUG_LOG_ENABLED || !window.__TAURI_INTERNALS__) {
    return;
  }
  try {
    await invoke('append_update_log', { message: `[updater] ${message}` });
  } catch (error) {
    // 日志失败不影响升级
  }
}

/**
 * 检查更新（Tauri 官方 updater）。
 * 升级包下载到本地磁盘缓存，重启后仍可复用；安装时再交给官方插件执行。
 * 强制更新：忽略用户设置，弹窗 + 下载 + 自动安装；
 * 非强制：按“更新设置”走 prompt / download / auto 三种模式。
 */
async function runAppUpdateCheck({ manual = false } = {}) {
  if (updateCheckRunning || updateDialogVisible.value) {
    return;
  }
  const { userId } = getStoredUserIdentity();
  if (!userId) {
    console.warn('[app-update] 未获取到 userId，跳过版本检查');
    return;
  }

  updateCheckRunning = true;
  try {
    const mode = getUpdateMode();
    currentUpdateMode = mode;
    await updateLog(
      `开始检查更新（userId=${userId}，更新设置=${mode}，手动=${manual}）`,
    );
    const update = await queryAppUpdate({ userId });
    if (!update) {
      currentUpdateReady = false;
      await updateLog('检查完成：当前已是最新版本');
      await pruneUpdateCache();
      if (manual) {
        systemMessage.info('当前已是最新版本');
      }
      return;
    }

    const info = toUpdateInfo(update);
    const downloadUrl = update.rawJson?.url;
    const signatureLength = String(update.rawJson?.signature || '').length;
    try {
      await update.close();
    } catch (error) {
      // ignore
    }

    await updateLog(
      `发现新版本 ${info.latestVersion}（当前 ${info.currentVersion}，强制=${info.forceUpdate}，设置=${mode}，手动=${manual}）`,
    );
    if (downloadUrl) {
      await updateLog(`下载地址：${describeUpdateUrl(downloadUrl)}`);
    }
    await updateLog(`签名内容长度：${signatureLength} 字符`);

    const cached = await queryCachedUpdate(info.latestVersion);
    const canUseCache = Boolean(cached);
    if (canUseCache) {
      await updateLog(`本地已有安装包：${info.latestVersion}`);
    }

    // 手动检查：先弹提示；已有下载好的包直接进入“待安装”
    if (manual) {
      currentUpdateReady = canUseCache;
      updateInfo.value = info;
      updateError.value = '';
      updateProgress.value = 0;
      updateAllowSkip.value = !info.forceUpdate;
      updatePhase.value = canUseCache ? 'ready' : 'available';
      updateDialogVisible.value = true;
      await updateLog(
        canUseCache
          ? `手动检查：复用已下载的安装包 ${info.latestVersion}`
          : `手动检查：等待用户确认更新 ${info.latestVersion}`,
      );
      return;
    }

    // 强制升级：忽略设置；有缓存直接安装，否则下载后安装
    if (info.forceUpdate) {
      currentUpdateReady = canUseCache;
      updateInfo.value = info;
      updateError.value = '';
      updateProgress.value = 0;
      updateAllowSkip.value = false;
      updateDialogVisible.value = true;
      if (canUseCache) {
        await installCachedUpdate(info.latestVersion);
      } else {
        await downloadAndInstallUpdate(info.latestVersion);
      }
      return;
    }

    // 同一版本点过“稍后”后，不再自动下载/提示（缓存仍保留，可手动触发）
    if (isUpdateSnoozed(info.latestVersion)) {
      await updateLog(`版本 ${info.latestVersion} 已选择稍后，跳过自动下载`);
      return;
    }

    // 自动检查：已有缓存时直接使用（自动安装模式直接装，其它模式弹提示）
    if (canUseCache) {
      currentUpdateReady = true;
      updateInfo.value = info;
      updateError.value = '';
      updateProgress.value = 0;
      updateAllowSkip.value = mode !== UPDATE_MODE_AUTO;
      updateDialogVisible.value = true;
      if (mode === UPDATE_MODE_AUTO) {
        await installCachedUpdate(info.latestVersion);
      } else {
        updatePhase.value = 'ready';
        await updateLog(`使用已下载的安装包：${info.latestVersion}`);
      }
      return;
    }

    currentUpdateReady = false;
    updateInfo.value = info;
    updateError.value = '';
    updateProgress.value = 0;
    updateAllowSkip.value = mode !== UPDATE_MODE_AUTO;

    if (mode === UPDATE_MODE_AUTO) {
      updatePhase.value = 'downloading';
      updateDialogVisible.value = true;
      await downloadAndInstallUpdate(info.latestVersion);
      return;
    }

    if (mode === UPDATE_MODE_PROMPT) {
      updatePhase.value = 'available';
      updateDialogVisible.value = true;
      return;
    }

    // 自动下载：静默下载到磁盘，完成后提示安装
    silentUpdateDownloading.value = true;
    silentUpdateProgress.value = 0;
    try {
      await downloadUpdateToCache(info.latestVersion, (percent) => {
        silentUpdateProgress.value = percent;
      });
      currentUpdateReady = true;
      silentUpdateDownloading.value = false;
      updatePhase.value = 'ready';
      updateDialogVisible.value = true;
    } catch (error) {
      silentUpdateDownloading.value = false;
      await updateLog(`下载失败：${error?.message || error}`);
      updatePhase.value = 'error';
      updateError.value = error?.message || '下载更新失败，请重试';
      updateDialogVisible.value = true;
      console.warn('[app-update] 下载更新失败:', error?.message || error);
    }
  } catch (error) {
    await updateLog(`检查更新失败：${error?.message || error}`);
    if (manual) {
      systemMessage.error(`检查更新失败：${error?.message || error}`);
    }
    console.warn('[app-update] 检查更新失败:', error?.message || error);
  } finally {
    updateCheckRunning = false;
  }
}

/** 查询磁盘上是否已有某个版本的安装包（重启后仍然有效） */
async function queryCachedUpdate(version) {
  if (!version) {
    return null;
  }
  try {
    const cached = await invoke('updater_cached_info', { version });
    return cached || null;
  } catch (error) {
    console.warn('[app-update] 查询本地安装包失败:', error);
    return null;
  }
}

/** 已安装完成后清理旧的缓存安装包 */
async function pruneUpdateCache() {
  try {
    await invoke('updater_prune_cache');
  } catch (error) {
    console.warn('[app-update] 清理升级包缓存失败:', error);
  }
}

/** 下载安装包到磁盘缓存（失败自动重试一次）；Rust 侧负责签名校验 */
async function downloadUpdateToCache(version, onProgress) {
  const attempts = 2;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await downloadOnceToCache(version, onProgress);
      await updateLog('签名校验通过');
      return;
    } catch (error) {
      lastError = error;
      if (attempt >= attempts) {
        break;
      }
      await updateLog(
        `下载失败，准备第 ${attempt + 1} 次重试：${error?.message || error}`,
      );
      onProgress(0);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  throw lastError || new Error('下载更新失败');
}

async function downloadOnceToCache(version, onProgress) {
  const { userId } = getStoredUserIdentity();
  const onEvent = new Channel();
  let totalBytes = 0;
  let downloadedBytes = 0;
  let nextLogPercent = 25;

  onEvent.onmessage = (message) => {
    const event = String(message?.event || '');
    if (event === 'started') {
      totalBytes = Number(message.totalBytes) || 0;
      onProgress(0);
      void updateLog(`下载开始，文件大小 ${formatBytes(totalBytes)}`);
      return;
    }
    if (event === 'progress') {
      downloadedBytes = Number(message.downloadedBytes) || downloadedBytes;
      const percent =
        totalBytes > 0
          ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
          : 0;
      onProgress(percent);
      if (percent >= nextLogPercent) {
        void updateLog(`下载进度 ${percent}%`);
        nextLogPercent += 25;
      }
      return;
    }
    if (event === 'finished') {
      onProgress(100);
      void updateLog('下载完成，开始校验签名');
    }
  };

  await updateLog('开始下载安装包');
  await invoke('updater_download', {
    userId: String(userId || ''),
    version,
    onEvent,
  });
}

/** 下载完自动安装（Windows 上会退出进程并拉起安装器） */
async function downloadAndInstallUpdate(version) {
  updatePhase.value = 'downloading';
  updateProgress.value = 0;
  updateError.value = '';
  try {
    await downloadUpdateToCache(version, (percent) => {
      updateProgress.value = percent;
    });
    currentUpdateReady = true;
    await installCachedUpdate(version);
  } catch (error) {
    console.error('[app-update] 更新失败:', error);
    await updateLog(`下载或安装失败：${error?.message || error}`);
    updatePhase.value = 'error';
    updateError.value = error?.message || '下载或安装失败，请重试';
    updateDialogVisible.value = true;
  }
}

/** 使用磁盘缓存的安装包启动安装 */
async function installCachedUpdate(version) {
  updatePhase.value = 'installing';
  updateProgress.value = 100;
  updateError.value = '';
  updateDialogVisible.value = true;
  const { userId } = getStoredUserIdentity();
  try {
    await updateLog(`开始安装（使用已下载的安装包 ${version}）`);
    clearUpdateSnooze();
    await invoke('updater_install_cached', {
      userId: String(userId || ''),
      version,
    });
    await updateLog('安装程序已启动');
  } catch (error) {
    console.error('[app-update] 安装失败:', error);
    await updateLog(`安装失败：${error?.message || error}`);
    updatePhase.value = 'error';
    updateError.value = error?.message || '安装失败，请重试';
  }
}

/** 用户确认：available = 开始下载并安装；ready = 直接安装已下载的包 */
async function handleUpdateConfirm() {
  const version = updateInfo.value?.latestVersion;
  if (!version) {
    return;
  }
  if (updatePhase.value === 'available') {
    updatePhase.value = 'downloading';
    updateProgress.value = 0;
    updateError.value = '';
    try {
      await updateLog('用户确认更新');
      await downloadUpdateToCache(version, (percent) => {
        updateProgress.value = percent;
      });
      currentUpdateReady = true;
      await installCachedUpdate(version);
    } catch (error) {
      console.error('[app-update] 更新失败:', error);
      await updateLog(`下载或安装失败：${error?.message || error}`);
      updatePhase.value = 'error';
      updateError.value = error?.message || '下载或安装失败，请重试';
    }
    return;
  }

  if (updatePhase.value !== 'ready') {
    return;
  }
  await updateLog('用户确认安装');
  await installCachedUpdate(version);
}

/** 稍后：download/auto 模式同一版本不再自动下载；已下载的包保留供下次安装 */
async function handleUpdateClose() {
  const phase = updatePhase.value;
  const version = updateInfo.value?.latestVersion;
  const force = updateInfo.value?.forceUpdate === true;
  const keepDownloaded = currentUpdateReady && phase === 'ready';
  updateDialogVisible.value = false;
  updatePhase.value = 'ready';
  updateProgress.value = 0;
  updateError.value = '';

  if (keepDownloaded) {
    if (!force && version) {
      snoozeUpdate(version);
    }
    await updateLog(
      `保留已下载的安装包：${version || ''}${
        force ? '' : '（同一版本不再自动下载）'
      }`,
    );
    return;
  }

  if (
    !force &&
    version &&
    (currentUpdateMode === UPDATE_MODE_DOWNLOAD ||
      currentUpdateMode === UPDATE_MODE_AUTO)
  ) {
    snoozeUpdate(version);
    await updateLog(`用户选择稍后：${version}（同一版本不再自动下载）`);
  } else {
    await updateLog(`用户选择稍后（${phase}）`);
  }
  currentUpdateReady = false;
}

/** 失败重试：优先使用磁盘缓存，没有则重新下载 */
async function handleUpdateRetry() {
  await updateLog('用户点击重试');
  const version = updateInfo.value?.latestVersion;
  if (!version) {
    updateCheckRunning = false;
    void runAppUpdateCheck({ manual: true });
    return;
  }

  const cached = await queryCachedUpdate(version);
  currentUpdateReady = Boolean(cached);
  if (currentUpdateReady) {
    await installCachedUpdate(version);
    return;
  }

  if (updateInfo.value?.forceUpdate || currentUpdateMode === UPDATE_MODE_AUTO) {
    await downloadAndInstallUpdate(version);
    return;
  }

  updatePhase.value = 'downloading';
  updateProgress.value = 0;
  updateError.value = '';
  updateDialogVisible.value = true;
  try {
    await downloadUpdateToCache(version, (percent) => {
      updateProgress.value = percent;
    });
    currentUpdateReady = true;
    updatePhase.value = 'ready';
  } catch (error) {
    updatePhase.value = 'error';
    updateError.value = error?.message || '下载失败，请重试';
    await updateLog(`重试失败：${error?.message || error}`);
  }
}

async function handleUpdateExit() {
  await updateLog('用户选择退出客户端');
  try {
    await invoke('quit_app');
  } catch (error) {
    console.warn('[app-update] 退出客户端失败:', error);
    window.close();
  }
}

function handleLogout() {
  handleLutLogout();
  localStorage.removeItem('token');
  localStorage.removeItem('userInfo');
  clearStoredUploadBuckets();
  clearCurrentPermissions();
  router.replace('/login');
}

function handleSessionExpiredConfirm() {
  handleLutLogout();
  localStorage.clear();
  sessionStorage.clear();
  clearCurrentPermissions();
  router.replace('/login');
}

const routeViewListeners = computed(() => {
  if (router.currentRoute.value.name === 'login') {
    return { login: handleLoginSuccess };
  }
  if (router.currentRoute.value.name === 'home') {
    return { logout: handleLogout };
  }
  return {};
});
</script>

<template>
  <StorageCleanupDialogHost @ready="handleStorageStartupReady" />
  <Transition name="app-boot-fade">
    <div v-if="appBootVisible && !appBootReady" class="app-boot-overlay">
      <div class="app-boot-panel">
        <div v-if="appBootLoading" class="app-boot-ring"></div>
        <div class="app-boot-title">准备AICut运行环境</div>
        <div class="app-boot-status">{{ appBootStatus }}</div>
        <div class="app-boot-progress-track">
          <div
            class="app-boot-progress-value"
            :style="{ width: `${appBootProgress}%` }"
          ></div>
        </div>
        <div class="app-boot-progress-meta">
          <span>{{ Math.round(appBootProgress) }}%</span>
          <span v-if="appBootByteProgress">{{ appBootByteProgress }}</span>
        </div>
        <div v-if="appBootError" class="app-boot-error">
          {{ appBootError }}
        </div>
        <button
          v-if="appBootError && !appBootLoading"
          type="button"
          class="app-boot-retry"
          @click="prepareWindowsRuntime"
        >
          重新下载
        </button>
      </div>
    </div>
  </Transition>
  <RouterView v-if="appBootReady && storageStartupReady" v-slot="{ Component }">
    <KeepAlive include="CreateTemplatePage">
      <component :is="Component" v-on="routeViewListeners" />
    </KeepAlive>
  </RouterView>
  <SessionExpiredDialogHost @confirm="handleSessionExpiredConfirm" />
  <SystemMessageHost />
  <AppUpdateNoticeDialog
    :visible="updateDialogVisible"
    :update="updateInfo"
    :phase="updatePhase"
    :progress="updateProgress"
    :error="updateError"
    :allow-skip="updateAllowSkip"
    @close="handleUpdateClose"
    @confirm="handleUpdateConfirm"
    @retry="handleUpdateRetry"
    @exit="handleUpdateExit"
  />
  <div v-if="silentUpdateDownloading" class="app-update-silent">
    正在下载更新 {{ silentUpdateProgress }}%
  </div>
</template>

<style>
* {
  box-sizing: border-box;
}

html,
body,
#app {
  width: 100%;
  min-height: 100%;
  margin: 0;
}

body {
  min-width: 320px;
  color: #ffffff;
  background: #030617;
  font-synthesis: none;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  -webkit-text-size-adjust: 100%;
}

button,
input {
  font-family: inherit;
}

.app-boot-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  background:
    radial-gradient(
      circle at 50% 42%,
      rgba(74, 142, 255, 0.18),
      transparent 34%
    ),
    #07122a;
  color: #d9e2ff;
}

.app-boot-panel {
  width: min(440px, calc(100vw - 48px));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 34px 38px;
  border: 1px solid rgba(125, 166, 255, 0.16);
  border-radius: 18px;
  background: rgba(12, 26, 57, 0.86);
  box-shadow: 0 24px 72px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(18px);
}

.app-boot-ring {
  width: 52px;
  height: 52px;
  border-radius: 999px;
  border: 3px solid rgba(217, 226, 255, 0.16);
  border-top-color: #4a8eff;
  box-shadow: 0 0 22px rgba(74, 142, 255, 0.28);
  animation: appBootSpin 0.8s linear infinite;
}

.app-boot-title {
  margin-top: 2px;
  font-size: 17px;
  font-weight: 800;
  color: #f2f6ff;
}

.app-boot-status {
  min-height: 20px;
  font-size: 13px;
  color: rgba(217, 226, 255, 0.72);
  text-align: center;
}

.app-boot-progress-track {
  width: 100%;
  height: 8px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
}

.app-boot-progress-value {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #397cff, #69a3ff);
  transition: width 0.16s linear;
}

.app-boot-progress-meta {
  width: 100%;
  display: flex;
  justify-content: space-between;
  min-height: 18px;
  font-size: 12px;
  color: rgba(217, 226, 255, 0.56);
}

.app-boot-error {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid rgba(255, 111, 111, 0.25);
  border-radius: 9px;
  background: rgba(255, 75, 75, 0.08);
  color: #ffb1b1;
  font-size: 12px;
  line-height: 1.5;
  text-align: center;
  word-break: break-word;
}

.app-boot-retry {
  min-width: 112px;
  height: 36px;
  padding: 0 20px;
  border: 0;
  border-radius: 9px;
  color: #ffffff;
  background: #397cff;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}

.app-boot-retry:hover {
  background: #4b89ff;
}

.app-boot-fade-leave-active {
  transition: opacity 0.2s ease;
}

.app-boot-fade-leave-to {
  opacity: 0;
}

@keyframes appBootSpin {
  to {
    transform: rotate(360deg);
  }
}

::-webkit-scrollbar {
  width: 6px;
}

::-webkit-scrollbar-track {
  background: rgba(0, 0, 0, 0.1);
}

::-webkit-scrollbar-thumb {
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.2);
}

.app-update-silent {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 9000;
  padding: 8px 14px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  background: rgba(16, 24, 47, 0.92);
  color: rgba(255, 255, 255, 0.78);
  font-size: 12px;
  pointer-events: none;
}
</style>
