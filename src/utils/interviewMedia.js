import { assertNarrationVideoResponse } from './narrationVideo.js';

const children = (node, name) => Array.from(node?.children || [])
  .filter((child) => child.tagName.toLowerCase() === name.toLowerCase());
const isTrue = (value) => String(value ?? '').trim().toLowerCase() === 'true';
export const isTemplatePlaceholderVideoPath = (value) => {
  const filepath = String(value || '').trim();
  if (!filepath) return true;
  if (/^https?:\/\//i.test(filepath)) return false;

  const normalized = filepath.replaceAll('\\', '/').replace(/^\.\//, '');
  return (
    /^assets\//i.test(normalized) ||
    /(^|\/)template\/(?:[^/]+\/)?assets\//i.test(normalized)
  );
};

export function hasSpecialMediaAsset(xmlContent, Parser = globalThis.DOMParser) {
  if (!xmlContent) return false;
  const xml = new Parser().parseFromString(xmlContent, 'text/xml');
  return !xml.querySelector('parsererror') && Array.from(xml.getElementsByTagName('media-asset'))
    .some((node) => isTrue(node.getAttribute('special')));
}

export function hasMissingSpecialMediaAssetVideo(xmlContent, Parser = globalThis.DOMParser) {
  if (!xmlContent) return false;
  const xml = new Parser().parseFromString(xmlContent, 'text/xml');
  if (xml.querySelector('parsererror')) return false;

  return Array.from(xml.getElementsByTagName('media-asset'))
    .filter((node) => isTrue(node.getAttribute('special')))
    .some((node) => {
      const assets = children(node, 'default-asset')
        .flatMap((defaultAsset) => children(defaultAsset, 'asset'));
      return assets.length === 0 || assets.some(
        (asset) => !String(asset.getAttribute('filepath') || '').trim(),
      );
    });
}

// Match the response against the XML that was submitted. The native writer rechecks
// these identities against the latest project copy before making any changes.
export function buildInterviewMediaPatch(xmlContent, mediaAssetId, response, Parser = globalThis.DOMParser) {
  assertNarrationVideoResponse(response, '采访视频处理失败');
  if (String(response?.data?.status || '').trim().toLowerCase() !== 'completed') throw new Error('采访视频尚未处理完成');
  const xml = new Parser().parseFromString(xmlContent, 'text/xml');
  if (xml.querySelector('parsererror')) throw new Error('当前工程模板 XML 无效');
  const asset = Array.from(xml.getElementsByTagName('media-asset')).find((node) =>
    node.getAttribute('id') === String(mediaAssetId) && isTrue(node.getAttribute('special')));
  if (!asset) throw new Error('当前工程模板中未找到对应的 special 采访分类');
  const segments = children(asset, 'segments');
  const results = response?.data?.segments;
  if (!segments.length || !Array.isArray(results) || results.length !== segments.length) {
    throw new Error('采访处理结果与模板的 segments 数量不一致');
  }
  const updates = [];
  segments.forEach((segment, segmentIndex) => {
    const subSegments = children(segment, 'subSegments');
    const returned = results[segmentIndex]?.sub_segments;
    if (!Array.isArray(returned) || !subSegments.length || returned.length !== subSegments.length) {
      throw new Error(`采访第 ${segmentIndex + 1} 段的子片段数量不一致`);
    }
    subSegments.forEach((sub, subSegmentIndex) => {
      const result = returned[subSegmentIndex];
      const assetId = String(sub.getAttribute('asset-id') || '').trim();
      const startText = String(sub.getAttribute('start') ?? '').trim();
      const endText = String(sub.getAttribute('end') ?? '').trim();
      const start = startText ? Number(startText) : NaN;
      const end = endText ? Number(endText) : NaN;
      const voiceOnly = isTrue(sub.getAttribute('voiceOnly'));
      if (!assetId || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start ||
          typeof result?.voice_only !== 'boolean' || result.voice_only !== voiceOnly ||
          result.start !== start || result.end !== end) {
        throw new Error('采访子片段与模板的 asset-id、时间或音视频类型不匹配');
      }
      const mediaUrl = String(result.media_url || '').trim();
      let url;
      try { url = new URL(mediaUrl); } catch { /* Report a safe error without signed URLs. */ }
      if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('采访结果未返回有效的 media_url');
      updates.push({ segmentIndex, subSegmentIndex, assetId, start, end, voiceOnly, mediaUrl });
    });
  });
  return { mediaAssetId: String(mediaAssetId), updates };
}

// Empty recording placeholders are timing definitions, not playable audio clips.
export function getInterviewNarrationClips(recording) {
  return (recording?.clips || []).filter((clip) => clip.filepath).map((clip) => {
    const id = `narration-clip-${clip.xmlIndex}`;
    const optionId = `interview-audio-${clip.assetId || clip.xmlIndex}`;
    const name = clip.narration || `采访旁白 ${clip.xmlIndex + 1}`;
    return { ...clip, id, name, selectedOptionId: optionId, options: [{
      id: optionId, label: name, audioText: name, audioUrl: clip.filepath,
    }] };
  });
}

// The special interview timeline is defined by segments/subSegments. A sub-segment's
// start/end are relative to its parent segment, so the editor must place it at
// segment@offset + subSegment@start/end instead of trusting recording clip times.
export function getInterviewTimelineClips(xmlContent, Parser = globalThis.DOMParser) {
  if (!xmlContent) return [];
  const xml = new Parser().parseFromString(xmlContent, 'text/xml');
  if (xml.querySelector('parsererror')) return [];

  const template = xml.documentElement?.tagName?.toLowerCase() === 'template'
    ? xml.documentElement
    : Array.from(xml.getElementsByTagName('template'))[0];
  if (!template) return [];

  const tracks = children(template, 'tracks')[0];
  const recording = children(tracks, 'track')
    .find((track) => track.getAttribute('id') === 'recording');
  const recordingByAssetId = new Map();
  children(recording, 'clip').forEach((clip, xmlIndex) => {
    const assetId = String(clip.getAttribute('id') || '').trim();
    if (!assetId || recordingByAssetId.has(assetId)) return;
    const xmlVolumeText = String(clip.getAttribute('volumn') ?? '').trim();
    const xmlVolume = xmlVolumeText ? Number(xmlVolumeText) : NaN;
    recordingByAssetId.set(assetId, {
      xmlIndex,
      narration: String(children(clip, 'narration')[0]?.textContent || '').trim(),
      filepath: String(children(clip, 'filepath')[0]?.textContent || '').trim(),
      volume: Number.isFinite(xmlVolume)
        ? Math.round(Math.max(0, Math.min(200, xmlVolume)) / 2)
        : 50,
    });
  });

  const videoVolumeByAssetId = new Map();
  children(children(template, 'clips')[0], 'clip').forEach((clip) => {
    const xmlVolumeText = String(clip.getAttribute('audio-volume') ?? '').trim();
    const xmlVolume = xmlVolumeText ? Number(xmlVolumeText) : NaN;
    const volume = Number.isFinite(xmlVolume)
      ? Math.round(Math.max(0, Math.min(200, xmlVolume)) / 2)
      : 50;
    Array.from(clip.getElementsByTagName('area')).forEach((area) => {
      const assetId = String(area.getAttribute('asset-id') || '').trim();
      if (assetId && !videoVolumeByAssetId.has(assetId)) {
        videoVolumeByAssetId.set(assetId, volume);
      }
    });
  });

  const clips = [];
  const specialAssets = Array.from(template.getElementsByTagName('media-asset'))
    .filter((asset) => isTrue(asset.getAttribute('special')));
  specialAssets.forEach((asset, assetIndex) => {
    const videoByAssetId = new Map();
    children(asset, 'default-asset').flatMap((node) => children(node, 'asset'))
      .forEach((video) => {
        const assetId = String(video.getAttribute('id') || '').trim();
        if (assetId && !videoByAssetId.has(assetId)) {
          videoByAssetId.set(assetId, String(video.getAttribute('filepath') || '').trim());
        }
      });

    const mediaAssetId = String(asset.getAttribute('id') || '').trim();
    children(asset, 'segments').forEach((segment, segmentIndex) => {
      const offset = Number(segment.getAttribute('offset'));
      if (!Number.isFinite(offset) || offset < 0) return;
      const parsedSubSegments = children(segment, 'subSegments').map(
        (subSegment, subSegmentIndex) => {
          const start = Number(subSegment.getAttribute('start'));
          const end = Number(subSegment.getAttribute('end'));
          const voiceType = String(subSegment.getAttribute('voiceOnly') || '').trim().toLowerCase();
          if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start ||
              !['true', 'false'].includes(voiceType)) return null;

          return {
            subSegmentIndex,
            start,
            end,
            voiceOnly: voiceType === 'true',
            assetId: String(subSegment.getAttribute('asset-id') || '').trim(),
          };
        },
      ).filter(Boolean);
      if (!parsedSubSegments.length) return;

      const declaredDuration = Number(segment.getAttribute('duration'));
      const maximumSubSegmentEnd = Math.max(...parsedSubSegments.map((item) => item.end));
      const segmentDuration = Number.isFinite(declaredDuration) && declaredDuration > 0
        ? Math.max(declaredDuration, maximumSubSegmentEnd)
        : maximumSubSegmentEnd;
      const prompt = String(segment.getAttribute('prompt') || '').trim();
      const segmentId = `interview-segment-${assetIndex}-${segmentIndex}`;
      const firstVolume = parsedSubSegments.map((item) => {
        if (item.voiceOnly) return recordingByAssetId.get(item.assetId)?.volume;
        return videoVolumeByAssetId.get(item.assetId);
      }).find((value) => Number.isFinite(value));
      const segmentVolume = Number.isFinite(firstVolume) ? firstVolume : 50;

      parsedSubSegments.forEach(({ subSegmentIndex, start, end, voiceOnly, assetId }) => {
        const audio = voiceOnly ? recordingByAssetId.get(assetId) : null;
        // 采访独立音频 asset 也挂在 default-asset 里；没有 recording 片段时直接用它
        const filepath = voiceOnly
          ? (audio?.filepath || videoByAssetId.get(assetId) || '')
          : (videoByAssetId.get(assetId) || '');
        const id = `interview-clip-${assetIndex}-${segmentIndex}-${subSegmentIndex}`;
        const optionId = `interview-audio-${assetIndex}-${segmentIndex}-${subSegmentIndex}`;
        let filename = filepath.split('?')[0].replaceAll('\\', '/').split('/').pop() || '';
        try { filename = decodeURIComponent(filename); } catch { /* Keep the encoded filename. */ }
        const name = voiceOnly
          ? audio?.narration || `采访音频 ${segmentIndex + 1}-${subSegmentIndex + 1}`
          : filename || `采访视频 ${segmentIndex + 1}-${subSegmentIndex + 1}`;
        const options = voiceOnly && filepath ? [{
          id: optionId,
          label: name,
          audioText: name,
          audioUrl: filepath,
        }] : [];

        clips.push({
          id,
          assetId,
          voiceOnly,
          mediaType: voiceOnly ? 'audio' : 'video',
          startTimeMs: offset + start,
          endTimeMs: offset + end,
          filepath,
          mediaAssetId,
          segmentId,
          segmentIndex,
          segmentStartTimeMs: offset,
          segmentEndTimeMs: offset + segmentDuration,
          segmentVolume,
          prompt,
          ...(audio ? { xmlIndex: audio.xmlIndex } : {}),
          volume: segmentVolume,
          name,
          selectable: false,
          volumeAdjustable: false,
          selectedOptionId: options[0]?.id || '',
          options,
          tone: voiceOnly ? 'source' : 'interview-video',
        });
      });
    });
  });
  return clips;
}
