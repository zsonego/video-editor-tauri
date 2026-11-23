import {
  assertNarrationVideoResponse,
  pollNarrationVideoStatus,
} from './narrationVideo.js';

function normalizeIndex(value, label) {
  const index = Number(value);
  if (!Number.isInteger(index) || index < 0) throw new Error(`${label}无效`);
  return index;
}

export function getInterviewVideoCandidateData(sourceRecord, segmentIndex) {
  const normalizedSegmentIndex = normalizeIndex(segmentIndex, '采访片段索引');
  const sourceResult = sourceRecord?.sourceResult;
  const status = String(sourceResult?.data?.status || '').trim().toLowerCase();
  const segment = sourceResult?.data?.segments?.[normalizedSegmentIndex];
  if (status !== 'completed' || !segment) {
    return { candidates: [], subSegments: [] };
  }
  const originalVideos = Array.isArray(segment.original_video)
    ? segment.original_video
    : [];
  return {
    candidates: originalVideos.map((candidate, index) => ({
      index,
      label: `视频切片${index + 1}`,
      candidate,
    })),
    subSegments: Array.isArray(segment.sub_segments) ? segment.sub_segments : [],
  };
}

export function buildInterviewVideoCandidatePayload(
  sourceRecord,
  segmentIndex,
  candidateIndex,
) {
  const normalizedSegmentIndex = normalizeIndex(segmentIndex, '采访片段索引');
  const normalizedCandidateIndex = normalizeIndex(candidateIndex, '视频切片索引');
  const sourceTaskId = String(sourceRecord?.sourceTaskId || '').trim();
  if (!sourceTaskId) throw new Error('当前采访素材缺少一键导入任务 ID');
  const { candidates } = getInterviewVideoCandidateData(
    sourceRecord,
    normalizedSegmentIndex,
  );
  if (!candidates[normalizedCandidateIndex]) {
    throw new Error('当前采访片段不存在所选视频切片');
  }
  return {
    source_task_id: sourceTaskId,
    segment_index: normalizedSegmentIndex,
    original_video_candidate_index: normalizedCandidateIndex,
  };
}

export function getSubmittedSubSegmentsTaskId(response) {
  return String(response?.data?.taskId || response?.data?.task_id || '').trim();
}

export function buildInterviewVideoCandidateMediaPatch(
  xmlContent,
  mediaAssetId,
  response,
  payload,
  Parser = globalThis.DOMParser,
) {
  assertNarrationVideoResponse(response, '采访视频切片生成失败');
  const data = response?.data;
  if (String(data?.status || '').trim().toLowerCase() !== 'completed') {
    throw new Error('采访视频切片尚未生成完成');
  }
  const sourceTaskId = String(payload?.source_task_id || '').trim();
  const segmentIndex = Number(payload?.segment_index);
  const candidateIndex = Number(payload?.original_video_candidate_index);
  if (!sourceTaskId || data.source_task_id !== sourceTaskId ||
      data.segment_index !== segmentIndex ||
      data.original_video_candidate_index !== candidateIndex) {
    throw new Error('采访视频切片结果与当前选择不匹配');
  }
  const xml = new Parser().parseFromString(String(xmlContent || ''), 'text/xml');
  if (xml.querySelector('parsererror')) throw new Error('当前工程模板 XML 无效');
  const groups = Array.from(xml.querySelectorAll('media-asset')).filter(
    (node) => node.getAttribute('id') === String(mediaAssetId || '') &&
      String(node.getAttribute('special') || '').trim().toLowerCase() === 'true',
  );
  if (groups.length !== 1) throw new Error('当前工程未找到唯一的店内采访分类');
  const segments = Array.from(groups[0].children).filter(
    (node) => node.tagName.toLowerCase() === 'segments',
  );
  const segment = segments[segmentIndex];
  if (!segment) throw new Error('采访主片段已变化，请重新选择');
  const expected = Array.from(segment.children).filter(
    (node) => node.tagName.toLowerCase() === 'subsegments',
  );
  const returned = data.sub_segments;
  if (!expected.length || !Array.isArray(returned) || returned.length !== expected.length) {
    throw new Error('采访视频切片结果与子片段数量不一致');
  }
  const updates = expected.map((subSegment, subSegmentIndex) => {
    const result = returned[subSegmentIndex];
    const assetId = String(subSegment.getAttribute('asset-id') || '').trim();
    const start = Number(subSegment.getAttribute('start'));
    const end = Number(subSegment.getAttribute('end'));
    const voiceOnly = String(subSegment.getAttribute('voiceOnly') || '')
      .trim().toLowerCase() === 'true';
    if (!assetId || result?.start !== start || result?.end !== end ||
        result?.voice_only !== voiceOnly) {
      throw new Error('采访视频切片结果的时间或音视频类型不匹配');
    }
    const mediaUrl = String(result.media_url || '').trim();
    let url;
    try { url = new URL(mediaUrl); } catch { /* Avoid exposing signed URLs in errors. */ }
    if (!url || !['http:', 'https:'].includes(url.protocol)) {
      throw new Error('采访视频切片结果未返回有效的 media_url');
    }
    return {
      segmentIndex,
      subSegmentIndex,
      assetId,
      start,
      end,
      voiceOnly,
      mediaUrl,
    };
  });
  return { mediaAssetId, segmentIndex, updates };
}

export async function queryInterviewVideoCandidate(payload, {
  defaultSubSegments = [],
  submit,
  getStatus,
  signal,
  poll = pollNarrationVideoStatus,
} = {}) {
  if (payload?.original_video_candidate_index === 0) {
    return { payload, defaultSubSegments, completed: null };
  }
  const submitted = await submit(payload, { signal });
  assertNarrationVideoResponse(submitted, '采访视频切片任务提交失败');
  const taskId = getSubmittedSubSegmentsTaskId(submitted);
  if (!taskId) throw new Error('采访视频切片提交接口未返回 taskId');
  const completed = await poll(taskId, {
    getStatus,
    signal,
    messages: {
      aborted: '采访视频切片查询已取消',
      missingTaskId: '采访视频切片提交接口未返回 taskId',
      queryFailed: '采访视频切片状态查询失败',
      failed: '采访视频切片生成失败',
      unknownStatus: '未知的采访视频切片状态',
      missingStatus: '采访视频切片状态接口未返回 data.status',
    },
  });
  return { payload, defaultSubSegments, taskId, completed };
}
