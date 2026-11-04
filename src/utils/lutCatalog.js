import { invoke } from '@tauri-apps/api/core';
import { reactive } from 'vue';
import { getBosDownloadUrl } from '../api/file';
import { getLutList } from '../api/lut';
import { encodeBase64Url } from '../config/windowsRuntime';

const LUT_MANIFEST_VERSION = 1;
const LUT_DOWNLOAD_CONCURRENCY = 4;
const LUT_RETRY_DELAY_MS = 30_000;
const SUPPORTED_LUT_EXTENSIONS = new Set(['cube', '3dl', 'dat', 'm3d', 'csp']);

export const lutCatalogState = reactive({
  options: [],
  initialized: false,
  syncing: false,
  lastError: '',
});

let manifestLoadPromise = null;
let initializePromise = null;
let activeSyncPromise = null;
let activeSyncToken = '';
let manifestWritePromise = Promise.resolve();
let retryTimer = null;
const downloadPromises = new Map();

function toText(value) {
  return String(value ?? '').trim();
}

function stripLastExtension(fileName) {
  const value = toText(fileName);
  return value.replace(/\.[^./\\]+$/u, '');
}

function extensionFromValue(value) {
  const normalized = toText(value).split(/[?#]/u)[0].replaceAll('\\', '/');
  const fileName = normalized.split('/').pop() || '';
  const match = fileName.match(/\.([^.]+)$/u);
  return toText(match?.[1]).toLowerCase();
}

function parseLutObjectLocation(fileUrl) {
  const value = toText(fileUrl);
  if (!value) throw new Error('LUT 下载地址为空');

  let parsed;
  try {
    parsed = new URL(value, 'https://aicut.local');
  } catch {
    throw new Error('LUT 下载地址格式无效');
  }

  const bucket = toText(parsed.searchParams.get('bucket'));
  const objectPath = toText(parsed.searchParams.get('path'))
    .replaceAll('\\', '/')
    .replace(/^\/+/, '');
  if (!bucket || !objectPath) {
    throw new Error('LUT 下载地址缺少 bucket 或 path');
  }
  return { bucket, objectPath };
}

function resolveLutExtension(row) {
  const candidates = [
    (() => {
      try {
        return parseLutObjectLocation(row?.fileUrl).objectPath;
      } catch {
        return '';
      }
    })(),
    row?.fileName,
    row?.originalFilename,
  ];
  const extension = candidates.map(extensionFromValue).find(Boolean) || '';
  if (!SUPPORTED_LUT_EXTENSIONS.has(extension)) {
    throw new Error(`LUT 文件格式不受支持：${extension || '未知格式'}`);
  }
  return extension;
}

function normalizeServerRow(row, previousById) {
  const id = toText(row?.lutId);
  if (!id) throw new Error('LUT 数据缺少 lutId');
  const originalFilename = toText(row?.originalFilename);
  const name = stripLastExtension(originalFilename) || toText(row?.name) || `LUT ${id}`;
  const fileUrl = toText(row?.fileUrl);
  parseLutObjectLocation(fileUrl);
  const previous = previousById.get(id);

  return {
    id,
    name,
    originalFilename,
    fileName: toText(row?.fileName),
    fileUrl,
    extension: resolveLutExtension(row),
    localPath: toText(previous?.localPath),
    availability: 'queued',
    error: '',
  };
}

function normalizeManifestItem(item) {
  const id = toText(item?.id || item?.lutId);
  const extension = toText(item?.extension).toLowerCase();
  const localPath = toText(item?.localPath);
  if (!id || !localPath || !SUPPORTED_LUT_EXTENSIONS.has(extension)) return null;
  return {
    id,
    name:
      toText(item?.name) ||
      stripLastExtension(item?.originalFilename) ||
      `LUT ${id}`,
    originalFilename: toText(item?.originalFilename),
    fileName: toText(item?.fileName),
    fileUrl: toText(item?.fileUrl),
    extension,
    localPath,
    availability: 'ready',
    error: '',
  };
}

function manifestSnapshot() {
  return {
    version: LUT_MANIFEST_VERSION,
    updatedAt: new Date().toISOString(),
    luts: lutCatalogState.options.map((option) => ({
      id: option.id,
      name: option.name,
      originalFilename: option.originalFilename,
      fileName: option.fileName,
      fileUrl: option.fileUrl,
      extension: option.extension,
      localPath:
        option.availability === 'ready' ? toText(option.localPath) : '',
    })),
  };
}

function persistManifest() {
  const manifestJson = JSON.stringify(manifestSnapshot());
  manifestWritePromise = manifestWritePromise
    .catch(() => undefined)
    .then(() => invoke('write_lut_cache_manifest', { manifestJson }))
    .catch((error) => {
      console.warn('[lut] failed to persist cache manifest:', error);
    });
  return manifestWritePromise;
}

async function loadCachedManifest() {
  if (manifestLoadPromise) return manifestLoadPromise;
  manifestLoadPromise = (async () => {
    try {
      const manifestJson = await invoke('read_lut_cache_manifest');
      if (!manifestJson) return;
      const manifest = JSON.parse(manifestJson);
      const candidates = Array.isArray(manifest?.luts)
        ? manifest.luts.map(normalizeManifestItem).filter(Boolean)
        : [];
      const checked = await Promise.all(
        candidates.map(async (option) => {
          try {
            option.localPath = await invoke('resolve_lut_resource_path', {
              lutFile: option.localPath,
            });
            return option;
          } catch {
            return null;
          }
        }),
      );
      if (lutCatalogState.options.length === 0) {
        lutCatalogState.options = checked.filter(Boolean);
      }
    } catch (error) {
      console.warn('[lut] failed to read cache manifest:', error);
    }
  })();
  return manifestLoadPromise;
}

function getDownloadUrl(response) {
  if (response?.code !== undefined && Number(response.code) !== 0) {
    throw new Error(response?.msg || '获取 LUT 下载地址失败');
  }
  const downloadUrl = toText(response?.data?.url);
  if (!downloadUrl) throw new Error('LUT 下载接口未返回下载地址');
  return downloadUrl;
}

function findOptionById(id) {
  const normalizedId = toText(id);
  return lutCatalogState.options.find((option) => option.id === normalizedId) || null;
}

async function downloadLutOption(option) {
  if (!option) throw new Error('LUT 配置不存在');
  if (option.availability === 'ready' && option.localPath) {
    return option.localPath;
  }
  if (downloadPromises.has(option.id)) return downloadPromises.get(option.id);

  const task = (async () => {
    option.availability = 'downloading';
    option.error = '';
    try {
      const { bucket, objectPath } = parseLutObjectLocation(option.fileUrl);
      const encodedPath = encodeBase64Url(`${bucket}/${objectPath}`);
      const response = await getBosDownloadUrl(encodedPath);
      const downloadUrl = getDownloadUrl(response);
      const downloaded = await invoke('download_lut_file', {
        lutId: option.id,
        fileExtension: option.extension,
        downloadUrl,
      });
      option.localPath = toText(downloaded?.localPath);
      if (!option.localPath) throw new Error('LUT 下载完成但未返回本地路径');
      option.availability = 'ready';
      await persistManifest();
      return option.localPath;
    } catch (error) {
      option.localPath = '';
      option.availability = 'error';
      option.error = error?.message || String(error || 'LUT 下载失败');
      throw error;
    }
  })();

  downloadPromises.set(option.id, task);
  return task.finally(() => {
    if (downloadPromises.get(option.id) === task) downloadPromises.delete(option.id);
  });
}

async function runDownloadPool(options) {
  let cursor = 0;
  const workerCount = Math.min(LUT_DOWNLOAD_CONCURRENCY, options.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < options.length) {
      const option = options[cursor];
      cursor += 1;
      try {
        await downloadLutOption(option);
      } catch (error) {
        console.warn(`[lut] download failed for ${option.id}:`, error);
      }
    }
  });
  await Promise.all(workers);
}

function scheduleRetry(mode) {
  if (retryTimer || !localStorage.getItem('token')) return;
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    if (!localStorage.getItem('token')) return;
    if (mode === 'list') {
      void synchronizeLutCatalog();
      return;
    }
    const failed = lutCatalogState.options.filter(
      (option) => option.availability === 'error',
    );
    if (!failed.length) return;
    void runDownloadPool(failed).then(() => {
      if (lutCatalogState.options.some((option) => option.availability === 'error')) {
        scheduleRetry('downloads');
      }
    });
  }, LUT_RETRY_DELAY_MS);
}

export async function synchronizeLutCatalog() {
  await loadCachedManifest();
  const token = localStorage.getItem('token') || '';
  if (!token) return lutCatalogState.options;
  if (activeSyncPromise) {
    if (activeSyncToken === token) return activeSyncPromise;
    return activeSyncPromise.finally(() => synchronizeLutCatalog());
  }

  if (retryTimer) {
    window.clearTimeout(retryTimer);
    retryTimer = null;
  }

  const sync = (async () => {
    lutCatalogState.syncing = true;
    lutCatalogState.lastError = '';
    try {
      const response = await getLutList();
      if (response?.code !== undefined && Number(response.code) !== 0) {
        throw new Error(response?.msg || '获取 LUT 列表失败');
      }
      const rows = Array.isArray(response?.rows) ? response.rows : [];
      const activeRows = rows.filter(
        (row) => row?.status === undefined || Number(row.status) === 0,
      );
      const previousById = new Map(
        lutCatalogState.options.map((option) => [option.id, option]),
      );
      const options = [];
      for (const row of activeRows) {
        try {
          options.push(normalizeServerRow(row, previousById));
        } catch (error) {
          console.warn('[lut] ignored invalid list item:', row, error);
        }
      }
      lutCatalogState.options = options;
      await runDownloadPool(options);
      await persistManifest();
      if (options.some((option) => option.availability === 'error')) {
        scheduleRetry('downloads');
      }
      return options;
    } catch (error) {
      lutCatalogState.lastError = error?.message || String(error || 'LUT 同步失败');
      console.warn('[lut] catalog synchronization failed:', error);
      scheduleRetry('list');
      return lutCatalogState.options;
    } finally {
      lutCatalogState.syncing = false;
    }
  })();

  activeSyncPromise = sync;
  activeSyncToken = token;
  return sync.finally(() => {
    if (activeSyncPromise === sync) {
      activeSyncPromise = null;
      activeSyncToken = '';
    }
  });
}

export function initializeLutCatalog() {
  if (initializePromise) return initializePromise;
  initializePromise = (async () => {
    await loadCachedManifest();
    lutCatalogState.initialized = true;
    if (localStorage.getItem('token')) void synchronizeLutCatalog();
    return lutCatalogState.options;
  })();
  return initializePromise;
}

export function handleLutLogout() {
  if (retryTimer) {
    window.clearTimeout(retryTimer);
    retryTimer = null;
  }
}

export function getLutOption(id) {
  return findOptionById(id);
}

export function isLutReady(id) {
  const option = findOptionById(id);
  return Boolean(option?.availability === 'ready' && option.localPath);
}

export function getLutLocalPath(id) {
  return toText(findOptionById(id)?.localPath);
}

export function resolveLutIdFromStoredValue(value) {
  const storedValue = toText(value);
  if (!storedValue || storedValue === 'none') return 'none';
  if (findOptionById(storedValue)) return storedValue;
  if (!storedValue.includes('/') && !storedValue.includes('\\')) {
    return storedValue;
  }
  const normalizedValue = storedValue.replaceAll('\\', '/').toLowerCase();
  const matchingOption = lutCatalogState.options.find(
    (option) =>
      toText(option.localPath).replaceAll('\\', '/').toLowerCase() ===
      normalizedValue,
  );
  if (matchingOption) return matchingOption.id;
  const pathMatch = normalizedValue.match(/(?:^|\/)luts\/([^/]+)\/lut\.[^/]+$/u);
  return pathMatch?.[1] || 'none';
}

export async function ensureLutReady(value) {
  const id = resolveLutIdFromStoredValue(value);
  if (id === 'none') return '';
  let option = findOptionById(id);
  if (!option && activeSyncPromise) {
    await activeSyncPromise;
    option = findOptionById(id);
  }
  if (!option) throw new Error(`LUT 配置不存在：${id}`);
  return downloadLutOption(option);
}

export async function ensureBeautyLutReady(values) {
  const source = values && typeof values === 'object' ? values : {};
  const beauty =
    source.beauty && typeof source.beauty === 'object' ? source.beauty : {};
  const lutValue = beauty.lutStyle || beauty.lutFile || 'none';
  const lutId = resolveLutIdFromStoredValue(lutValue);
  if (lutId === 'none') return source;
  const localPath = await ensureLutReady(lutId);
  return {
    ...source,
    beauty: {
      ...beauty,
      lutStyle: lutId,
      lutFile: localPath,
    },
  };
}
