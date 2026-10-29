import { assertNarrationVideoResponse, pollNarrationVideoStatus } from './narrationVideo.js';

const children = (node, name) => Array.from(node?.children || [])
  .filter((child) => child.tagName.toLowerCase() === name.toLowerCase());

// The selected video is identified by subSegments@asset-id, not by its list index.
function findInterviewAvatarTarget(xmlContent, assetId, Parser) {
  const selectedId = String(assetId || '').trim();
  if (!selectedId) throw new Error('未选择店内采访视频素材');
  const xml = new Parser().parseFromString(String(xmlContent || ''), 'text/xml');
  if (xml.querySelector('parsererror')) throw new Error('当前工程模板 XML 无效');
  const matches = [];
  for (const mediaAsset of Array.from(xml.querySelector('template')?.getElementsByTagName('media-asset') || [])) {
    if (String(mediaAsset.getAttribute('special') || '').trim().toLowerCase() !== 'true') continue;
    children(mediaAsset, 'segments').forEach((segment, segmentIndex) => {
      for (const subSegment of children(segment, 'subSegments')) {
        if (String(subSegment.getAttribute('asset-id') || '').trim() !== selectedId ||
            String(subSegment.getAttribute('voiceOnly') || '').trim().toLowerCase() !== 'false') continue;
        const mediaAssetId = String(mediaAsset.getAttribute('id') || '').trim();
        if (!mediaAssetId) throw new Error('当前店内采访分类缺少 id');
        matches.push({ mediaAsset, segment, context: {
          mediaAssetId, segmentIndex, generatedText: segment.getAttribute('prompt') || '',
        } });
      }
    });
  }
  if (matches.length !== 1) {
    throw new Error(matches.length ? '店内采访素材对应多个 segments，无法确定数字人生成片段' :
      '当前工程模板中未找到对应的店内采访视频 subSegments');
  }
  return matches[0];
}

export function getInterviewAvatarContext(xmlContent, assetId, Parser = globalThis.DOMParser) {
  return findInterviewAvatarTarget(xmlContent, assetId, Parser).context;
}

export function getInterviewAvatarPreviewMode(xmlContent, assetId, Parser = globalThis.DOMParser) {
  const { segment } = findInterviewAvatarTarget(xmlContent, assetId, Parser);
  return segment.getAttribute('preview-mode') === 'digital-avatar' ? 'digital-avatar' : 'original';
}

export function buildNarrationAvatarPayload(xmlContent, assetId, sourceRecord, Parser = globalThis.DOMParser) {
  const context = getInterviewAvatarContext(xmlContent, assetId, Parser);
  const sourceTaskId = typeof sourceRecord?.sourceTaskId === 'string' ? sourceRecord.sourceTaskId.trim() : '';
  if (!sourceTaskId || sourceRecord?.mediaAssetId !== context.mediaAssetId) {
    throw new Error('店内采访缺少对应的一键导入任务，请先重新导入');
  }
  return {
    sourceTaskId,
    segmentIndex: context.segmentIndex,
    originalVideoCandidateIndex: 0,
    useCache: true,
  };
}

// Match completed avatar sub-segments to the submitted XML identities. API media
// durations may differ; only paths change, while the project's timing stays intact.
export function buildInterviewAvatarPatch(xmlContent, assetId, response, {
  sourceTaskId,
  segmentIndex,
} = {}, Parser = globalThis.DOMParser) {
  const { segment, context } = findInterviewAvatarTarget(xmlContent, assetId, Parser);
  if (segmentIndex !== undefined && segmentIndex !== context.segmentIndex) {
    throw new Error('数字人结果与提交的采访片段不匹配');
  }
  assertNarrationVideoResponse(response, '数字人生成失败');
  const data = response?.data;
  if (String(data?.status || '').trim().toLowerCase() !== 'completed') {
    throw new Error('数字人尚未生成完成');
  }
  if (Object.prototype.hasOwnProperty.call(data, 'segment_index') && data.segment_index !== context.segmentIndex) {
    throw new Error('数字人结果的 segment_index 与提交片段不匹配');
  }
  if (Object.prototype.hasOwnProperty.call(data, 'source_task_id') &&
      (typeof sourceTaskId !== 'string' || !sourceTaskId.trim() || data.source_task_id !== sourceTaskId.trim())) {
    throw new Error('数字人结果的 source_task_id 与来源任务不匹配');
  }
  const expected = children(segment, 'subSegments');
  const returned = data.sub_segments;
  if (!expected.length || !Array.isArray(returned) || returned.length !== expected.length) {
    throw new Error('数字人结果与模板的子片段数量不一致');
  }
  const ids = new Set();
  const updates = expected.map((subSegment, subSegmentIndex) => {
    const assetId = String(subSegment.getAttribute('asset-id') || '').trim();
    const voiceType = String(subSegment.getAttribute('voiceOnly') || '').trim().toLowerCase();
    const voiceOnly = voiceType === 'true';
    const result = returned[subSegmentIndex];
    if (!assetId || ids.has(assetId) || !['true', 'false'].includes(voiceType) ||
        typeof result?.voice_only !== 'boolean' || result.voice_only !== voiceOnly) {
      throw new Error('数字人子片段与模板的 asset-id 或音视频类型不匹配');
    }
    ids.add(assetId);
    const mediaUrl = typeof result.media_url === 'string' ? result.media_url.trim() : '';
    let url;
    try { url = new URL(mediaUrl); } catch { /* Never expose signed URLs in validation errors. */ }
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('数字人结果未返回有效的 media_url');
    return { subSegmentIndex, assetId, voiceOnly, mediaUrl };
  });
  return { mediaAssetId: context.mediaAssetId, segmentIndex: context.segmentIndex, updates };
}

// Keep retries, cancellation and serial polling identical to interview video jobs.
export function pollNarrationAvatarStatus(taskId, options) {
  return pollNarrationVideoStatus(taskId, {
    ...options,
    messages: {
      aborted: '数字人生成查询已取消',
      missingTaskId: '数字人提交接口未返回 taskId',
      queryFailed: '数字人生成状态查询失败',
      failed: '数字人生成失败',
      unknownStatus: '未知的数字人生成状态',
      missingStatus: '数字人状态接口未返回 data.status',
    },
  });
}
