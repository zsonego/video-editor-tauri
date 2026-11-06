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
        (asset) => isTemplatePlaceholderVideoPath(asset.getAttribute('filepath')),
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
