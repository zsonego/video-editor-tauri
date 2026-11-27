import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getBosDownloadUrl } from '../api/file';
import { getTemplateDetail } from '../api/template';
import { encodeBase64Url } from '../config/windowsRuntime';
import { ensureLutReady } from './lutCatalog';
import { getStoredUploadBucket } from './uploadBuckets';

const RESOURCE_EXTENSIONS = /\.(mp4|mov|m4v|avi|mkv|webm|wav|mp3|m4a|aac|flac|ogg)$/i;

function readTask(response) {
  if (Number(response?.code) !== 0) throw new Error(response?.msg || '样例任务无效');
  const { templateId, materialList } = response.data || {};
  if (!/^[1-9]\d*$/.test(String(templateId)) || !Number.isSafeInteger(Number(templateId))) {
    throw new Error('样例任务缺少有效的模板 ID');
  }
  if (!Array.isArray(materialList) || !materialList.length) {
    throw new Error('样例任务缺少素材');
  }
  return {
    templateId: String(templateId),
    materialList: materialList.map((url, index) => {
      if (typeof url !== 'string' || !/^https:\/\//i.test(url.trim())) {
        throw new Error(`第 ${index + 1} 条素材缺少有效的 HTTPS 下载地址`);
      }
      return url.trim();
    }),
  };
}

async function getResourceUrl(objectPath) {
  const response = await getBosDownloadUrl(encodeBase64Url(objectPath));
  const url = String(response?.data?.url || response?.url || '').trim();
  if ((response?.code !== undefined && ![0, 200].includes(Number(response.code))) || !url) {
    throw new Error(response?.msg || '模板资源下载地址获取失败');
  }
  return url;
}

async function prepareTemplate(templateId, runId) {
  const response = await getTemplateDetail({ templateId: Number(templateId) });
  if (response?.code !== undefined && Number(response.code) !== 0) {
    throw new Error(response.msg || '模板详情查询失败');
  }
  const detail = response?.data || response;
  const templateVersion = String(detail?.version || detail?.templateVersion || '').trim();
  const templateBucket = getStoredUploadBucket('template-bucket');
  if (!templateVersion || !templateBucket) throw new Error('模板版本或存储桶配置缺失');
  const params = { templateId, templateVersion, templateBucket };
  const cached = await invoke('get_cached_template_assets', params);
  if (cached) return cached;
  const objectPrefix = `${templateBucket}/${templateId}`;
  for (let attempt = 0; ; attempt += 1) {
    const [templateFileUrl, materialPackageUrl] = await Promise.all([
      getResourceUrl(`${objectPrefix}/template.xml`),
      getResourceUrl(`${objectPrefix}/assets.zip`),
    ]);
    try {
      return await invoke('prepare_template_assets', {
        ...params, templateFileUrl, materialPackageUrl, downloadId: runId,
      });
    } catch (error) {
      if (attempt !== 0 || !/BOS download failed \(HTTP (401|403)\)/i.test(String(error))) {
        throw error;
      }
    }
  }
}

const children = (node, name) => Array.from(node?.children || []).filter((child) => child.tagName === name);
const child = (node, name) => children(node, name)[0];
const value = (node, name) => child(node, name)?.textContent.trim() || '';
const duration = (node) => Math.max(0, Number(value(node, 'duration')) || 0);

function transition(clip) {
  const filter = child(clip, 'filter');
  const effect = value(filter, 'effect');
  const length = duration(filter);
  return effect && effect.toLowerCase() !== 'yellow_glare' && length > 0
    ? { effect, length: length / 2 }
    : { effect: '', length: 0 };
}

export function readAutoModeTemplate(xml, Parser = globalThis.DOMParser) {
  const document = new Parser().parseFromString(xml, 'text/xml');
  const template = document.querySelector('template');
  if (document.querySelector('parsererror') || !template) throw new Error('模板 XML 无效');
  const categories = Array.from(template.children).flatMap((node) => {
    if (node.tagName === 'media-asset') return [node];
    return node.tagName === 'media-assets' ? children(node, 'media-asset') : [];
  });
  if (categories.some((node) => node.getAttribute('special')?.trim().toLowerCase() === 'true') ||
      template.querySelector('tracks > track[id="recording"] > clip')) {
    throw new Error('自动处理只支持不包含旁白或店内采访的模板');
  }

  const areasByAsset = new Map();
  for (const group of children(template, 'clips')) {
    const clips = children(group, 'clip');
    for (const [index, clip] of clips.entries()) {
      for (const area of children(clip, 'area')) {
        const assetId = area.getAttribute('asset-id');
        if (!areasByAsset.has(assetId)) areasByAsset.set(assetId, []);
        areasByAsset.get(assetId).push({
          areaId: area.getAttribute('id') || '',
          durationMs: duration(child(area, 'source')),
          explicitOffset: area.hasAttribute('offset'),
          offsetMs: Math.max(0, Number(area.getAttribute('offset')) || 0),
          property: child(area, 'property'),
          clipDuration: value(clip, 'duration') ? duration(clip) : '',
          startTransition: transition(clips[index - 1]),
          endTransition: transition(clip),
        });
      }
    }
  }
  const slots = categories.flatMap((node) =>
    children(child(node, 'default-asset'), 'asset')
      .filter((asset) => asset.getAttribute('hidden')?.trim().toLowerCase() !== 'true')
      .map((asset) => {
        const assetId = asset.getAttribute('id')?.trim();
        const areas = areasByAsset.get(assetId);
        if (!assetId || !areas?.length) throw new Error('模板素材缺少对应的片段区域');
        return { assetId, areas, requiredMs: Math.max(...areas.map((area) => area.durationMs)) };
      }),
  );
  if (!slots.length || new Set(slots.map((slot) => slot.assetId)).size !== slots.length) {
    throw new Error('模板素材槽位为空或 ID 重复');
  }
  const resolution = value(child(template, 'video'), 'resolution').match(/^(\d+)\s*[*xX×]\s*(\d+)$/);
  const width = Number(resolution?.[1] || 1920);
  const height = Number(resolution?.[2] || 1080);
  return { document, slots, width, height };
}

async function downloadFixedTemplateResources(local, templateId, layout, runId) {
  if (!['assets-online', 'row-online'].includes(local.cacheMode)) return;
  const normalize = (path) => path.replaceAll('\\', '/');
  const assetsDir = normalize(local.assetsDir).replace(/\/+$/, '').toLowerCase();
  const names = new Set();
  const importedIds = new Set(layout.slots.map((slot) => slot.assetId));
  const paths = [
    ...Array.from(layout.document.querySelectorAll('template filepath'), (element) => element.textContent.trim()),
    ...Array.from(layout.document.querySelectorAll('template asset[filepath]'))
      .filter((asset) => !importedIds.has(asset.getAttribute('id')))
      .map((asset) => asset.getAttribute('filepath')),
  ];
  for (const path of paths) {
    const normalized = normalize(path);
    const name = normalized.split('/').at(-1);
    const lowerPath = normalized.toLowerCase();
    if (RESOURCE_EXTENSIONS.test(name) &&
        (lowerPath.startsWith('template/assets/') || lowerPath.startsWith(`${assetsDir}/`))) {
      names.add(name);
    }
  }
  if (!names.size) return;
  const statuses = await invoke('inspect_template_video_files', { templateId, fileNames: [...names] });
  for (const [index, { fileName, exists }] of statuses.entries()) {
    if (exists) continue;
    const objectPath = `${local.templateBucket}/${templateId}/${fileName}`;
    const downloadUrl = await getResourceUrl(objectPath);
    await invoke('download_template_asset', {
      templateId, fileName, objectPath, downloadUrl, downloadId: `${runId}-fixed-${index}`,
    });
  }
}

function probeVideoDuration(filePath, index) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const finish = (durationMs) => {
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      if (durationMs > 0) resolve(durationMs);
      else reject(new Error(`第 ${index + 1} 条素材无法读取视频时长`));
    };
    const timer = setTimeout(() => finish(0), 20_000);
    video.preload = 'metadata';
    video.onloadedmetadata = () => finish(Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0);
    video.onerror = () => finish(0);
    video.src = convertFileSrc(filePath);
    video.load();
  });
}

export function assignAutoModeMaterials(slots, materialDurations) {
  if (!materialDurations.length) throw new Error('没有可导入的素材');
  const rankedFiles = materialDurations.map((durationMs, fileIndex) => ({ fileIndex, durationMs }))
    .sort((a, b) => b.durationMs - a.durationMs || a.fileIndex - b.fileIndex);
  const rankedSlots = slots.map((slot, index) => ({ slot, index }))
    .sort((a, b) => b.slot.requiredMs - a.slot.requiredMs || a.index - b.index);
  const assignments = Array(slots.length);
  for (const [rank, { slot, index }] of rankedSlots.entries()) {
    const { fileIndex, durationMs } = rankedFiles[rank % rankedFiles.length];
    const explicit = slot.areas.some((area) => area.explicitOffset);
    const requiredMs = slot.requiredMs || durationMs;
    const startMs = explicit
      ? Math.max(...slot.areas.map((area) => area.offsetMs))
      : Math.max(0, Math.round((durationMs - requiredMs) / 2));
    if (startMs >= durationMs) throw new Error(`素材 ${slot.assetId} 短于模板指定的入点`);
    assignments[index] = {
      assetId: slot.assetId,
      fileIndex,
      sourceDurationMs: durationMs,
      startMs,
      lengthMs: Math.min(Math.max(1000, requiredMs), durationMs - startMs),
      keepOffsets: explicit,
      areaOffsets: explicit ? [] : slot.areas.filter((area) => area.areaId).map((area) => ({
        areaId: area.areaId,
        offsetMs: Math.round(startMs + Math.max(0, requiredMs - (area.durationMs || requiredMs)) / 2),
      })),
    };
  }
  return assignments;
}

async function preprocessingParams(slot, layout, assignment) {
  const property = slot.areas.find((area) => area.property)?.property;
  const number = (name, fallback) => {
    const text = value(property, name);
    return text && Number.isFinite(Number(text)) ? Number(text) : fallback;
  };
  const lut = value(property, 'lut_style');
  const lutFile = lut && lut !== 'none' ? (await ensureLutReady(lut)) || lut : '';
  const area = slot.areas.reduce((best, item) =>
    item.startTransition.length + item.endTransition.length >
    best.startTransition.length + best.endTransition.length ? item : best,
  );
  return {
    whiteness: number('whiteness', 0),
    smoothing: number('smoothing', 0),
    saturation: number('saturation', 100),
    skin_tone: number('skin_tone', 0),
    face_detect: 1,
    rotation: 0,
    lut_file: lutFile,
    lut_intensity: lutFile ? number('lut_intensity', 0.5) : 0,
    positionX: property ? 960 : layout.width / 2,
    positionY: property ? 540 : layout.height / 2,
    scale: 1,
    canvas_width: layout.width,
    canvas_height: layout.height,
    transform_origin: value(property, 'transform_origin') || 'center',
    stabilization: value(property, 'stabilization') === 'true',
    one_click_beauty: value(property, 'one_click_beauty') === 'true',
    clipStartTime: assignment.startMs,
    clipDuration: area.clipDuration,
    startFilterEffect: area.startTransition.effect,
    startFilterDuration: area.startTransition.length,
    endFilterEffect: area.endTransition.effect,
    endFilterDuration: area.endTransition.length,
  };
}

export async function runAutoModeSample(onProgress) {
  const runId = `auto-mode-${globalThis.crypto?.randomUUID?.() || Date.now()}`;
  const unlisten = [];
  try {
    onProgress('task', '正在读取 result.json…', 0);
    const { templateId, materialList } = readTask(await invoke('read_auto_mode_sample'));
    unlisten.push(await listen('template-download-progress', ({ payload }) => {
      if (payload.downloadId === runId) {
        onProgress('template', payload.status, 5 + Math.round(payload.progress * 0.15));
      }
    }));
    unlisten.push(await listen('auto-mode-progress', ({ payload }) => {
      if (payload.exportId === runId) {
        onProgress(payload.step, payload.status, payload.progress);
      }
    }));
    unlisten.push(await listen('composer-export-progress', ({ payload }) => {
      if (payload.exportId === `${runId}-preview`) {
        onProgress('preview', payload.status, 60 + Math.round(payload.progress * 0.2));
      }
      if (payload.exportId === `${runId}-final`) {
        onProgress('export', payload.status, 80 + Math.round(payload.progress * 0.19));
      }
    }));
    onProgress('template', `正在准备模板 ${templateId}…`, 5);
    const local = await prepareTemplate(templateId, runId);
    const layout = readAutoModeTemplate(local.xmlContent);
    await downloadFixedTemplateResources(local, templateId, layout, runId);
    onProgress('download', '正在下载素材…', 20);
    const workspace = await invoke('prepare_auto_mode_project', {
      templateId, materialList, runId,
    });
    onProgress('match', '正在读取视频时长并分配到模板槽位…', 40);
    const durations = await Promise.all(workspace.materialPaths.map(probeVideoDuration));
    const assignments = assignAutoModeMaterials(layout.slots, durations);
    onProgress('preprocess', '正在准备素材预处理参数…', 40);
    for (const [index, assignment] of assignments.entries()) {
      assignment.params = await preprocessingParams(layout.slots[index], layout, assignment);
    }
    return await invoke('render_auto_mode_project', {
      templateId, timestamp: workspace.timestamp, assignments,
      resolution: layout.height > layout.width ? '1080*1920' : '1920*1080',
      runId,
    });
  } finally {
    unlisten.forEach((remove) => remove());
  }
}
