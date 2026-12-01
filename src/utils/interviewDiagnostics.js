import { invoke } from '@tauri-apps/api/core';

const MAX_LOG_TEXT_LENGTH = 4_000;

function limitText(value, maximum = MAX_LOG_TEXT_LENGTH) {
  const text = String(value ?? '').replace(
    /https?:\/\/[^\s"'<>]+/gi,
    (match) => describeInterviewMediaUrl(match),
  );
  return text.length > maximum ? `${text.slice(0, maximum)}...[truncated]` : text;
}

export function describeInterviewMediaUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    const normalized = text.replaceAll('\\', '/');
    return normalized.split('/').pop() || '[invalid-media-url]';
  }
}

function describeSubSegment(item, index) {
  return {
    index,
    start: item?.start,
    end: item?.end,
    voiceOnly: item?.voice_only,
    hasMediaUrl: Boolean(String(item?.media_url || '').trim()),
    media: describeInterviewMediaUrl(item?.media_url),
  };
}

export function summarizeInterviewStatusResponse(response, taskId = '') {
  const data = response?.data;
  const segments = Array.isArray(data?.segments) ? data.segments : [];
  return {
    taskId: String(taskId || data?.taskId || data?.task_id || '').trim(),
    code: response?.code,
    result: response?.result,
    message: limitText(response?.msg || response?.description || '', 500),
    responseKeys: response && typeof response === 'object' ? Object.keys(response) : [],
    dataKeys: data && typeof data === 'object' ? Object.keys(data) : [],
    status: String(data?.status || '').trim(),
    segmentCount: segments.length,
    segments: segments.map((segment, index) => ({
      index,
      originalVideoCount: Array.isArray(segment?.original_video)
        ? segment.original_video.length
        : 0,
      subSegmentCount: Array.isArray(segment?.sub_segments)
        ? segment.sub_segments.length
        : 0,
      subSegments: Array.isArray(segment?.sub_segments)
        ? segment.sub_segments.map(describeSubSegment)
        : [],
    })),
  };
}

export function summarizeInterviewMediaPatch(patch) {
  const updates = Array.isArray(patch?.updates) ? patch.updates : [];
  return {
    mediaAssetId: String(patch?.mediaAssetId || '').trim(),
    updateCount: updates.length,
    updates: updates.map((update) => ({
      segmentIndex: update.segmentIndex,
      subSegmentIndex: update.subSegmentIndex,
      assetId: String(update.assetId || '').trim(),
      start: update.start,
      end: update.end,
      voiceOnly: Boolean(update.voiceOnly),
      durationMs: update.durationMs,
      media: describeInterviewMediaUrl(update.mediaUrl),
    })),
  };
}

export function summarizeRenderedInterviewSegment(segment) {
  const videos = Array.isArray(segment?.videos) ? segment.videos : [];
  return {
    segmentId: String(segment?.id || '').trim(),
    mediaAssetId: String(segment?.sourceId || '').trim(),
    videoCount: videos.length,
    videos: videos.map((video) => ({
      segmentIndex: video?.interviewSegmentIndex,
      source: describeInterviewMediaUrl(video?.source || video?.localPath),
      generatedInterview: Boolean(video?.generatedInterview),
      subSegmentCount: Array.isArray(video?.subSegmentItems)
        ? video.subSegmentItems.length
        : 0,
      subSegments: Array.isArray(video?.subSegmentItems)
        ? video.subSegmentItems.map((item) => ({
          subSegmentIndex: item?.subSegmentIndex,
          assetId: String(item?.assetId || '').trim(),
          voiceOnly: Boolean(item?.voiceOnly),
          source: describeInterviewMediaUrl(item?.source || item?.localPath),
          generatedInterview: Boolean(item?.generatedInterview),
        }))
        : [],
    })),
  };
}

export function summarizeInterviewError(error, phase = '') {
  return {
    phase,
    name: String(error?.name || '').trim(),
    code: error?.code,
    message: limitText(error?.message || String(error || '未知错误')),
    stack: limitText(error?.stack || ''),
  };
}

export async function appendInterviewDiagnosticLog(event, details = {}, level = 'info') {
  const payload = limitText(JSON.stringify({ event, ...details }), 20_000);
  const method = String(level).toLowerCase() === 'error' ? 'error' : 'info';
  console[method](`[interview-import] ${payload}`);
  try {
    await invoke('append_interview_diagnostic_log', { level: method, message: payload });
  } catch (error) {
    console.warn('[interview-import] failed to write app log:', error);
  }
}
