const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function generateId(length = 21) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(
    bytes,
    (value) => ID_ALPHABET[value % ID_ALPHABET.length],
  ).join('');
}

const attr = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

const text = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

const n = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const opacity = (value) => Math.min(1, Math.max(0, n(value, 1)));
const percent = (value, fallback = 0) =>
  Math.min(100, Math.max(0, n(value, fallback)));
const saturationPercent = (value, fallback = 100) =>
  Math.min(200, Math.max(0, n(value, fallback)));
const bool = (value) => value === true || value === 'true' || value === '1';
const TEMPLATE_LAYOUT_WIDTH = 1920;
const TEMPLATE_LAYOUT_HEIGHT = 1080;

const resolutionSize = (value) => {
  const match = String(value || '').match(/(\d+)\s*[x*×]\s*(\d+)/i);
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  return {
    width: Number.isFinite(width) && width > 0 ? width : TEMPLATE_LAYOUT_WIDTH,
    height:
      Number.isFinite(height) && height > 0 ? height : TEMPLATE_LAYOUT_HEIGHT,
  };
};

const directChild = (node, tag) =>
  Array.from(node?.children ?? []).find((child) => child.tagName === tag) ??
  null;

const directChildren = (node, tag) =>
  Array.from(node?.children ?? []).filter((child) => child.tagName === tag);

const childText = (node, tag, fallback = '') =>
  directChild(node, tag)?.textContent?.trim() ?? fallback;

const filepathName = (path = '') => path.split(/[\\/]/).pop() || '';

export function assetPath(filename) {
  return filename ? `template/assets/${filename}` : '';
}

// 采访录音（recording 轨）统一由模板的采访素材生成：
// - audioParts：每个 S 的完整音频（默认）
// - subSegments：仅老模板没有 audioParts 时兜底（音频分段本身只给 AI 用）
// 旧版本保存回来的自动片段会被过滤掉，避免沿用被裁短的时长。
export function collectInterviewRecordingClips(model) {
  // 旧版本 client 会把自动生成的采访 recording clip 一起存回模板；
  // 再次保存时这些旧片段的时长可能是错误的（例如被音频分段裁短），
  // 这里按文件名识别出采访素材并丢弃，统一由 audioParts 重新生成。
  const interviewAssetNames = new Set();
  (model.mediaGroups || [])
    .filter((group) => group.special)
    .forEach((group) => {
      (group.assets || []).forEach((assetItem) => {
        const name = filepathName(String(assetItem?.filepath || '')).toLowerCase();
        if (name) interviewAssetNames.add(name);
      });
      (group.segments || []).forEach((segment) => {
        (segment.audioParts || []).forEach((part) => {
          const name = filepathName(String(part.filepath || '')).toLowerCase();
          if (name) interviewAssetNames.add(name);
        });
      });
    });
  const userRecordingClips = (model.tracks.recordingClips || []).filter(
    (clip) => !interviewAssetNames.has(filepathName(String(clip.filepath || '')).toLowerCase()),
  );
  const recordingEntryKeys = new Set(
    userRecordingClips.map((clip) => (
      `${Math.round(n(clip.starttime))}:${filepathName(String(clip.filepath || '')).toLowerCase()}`
    )),
  );
  const assetById = new Map();
  (model.mediaGroups || []).forEach((group) => {
    (group.assets || []).forEach((assetItem) => {
      if (assetItem?.id) assetById.set(assetItem.id, assetItem);
    });
  });
  const interviewRecordingClips = [];
  const recordingClipAssetIds = new Set();
  // 旧模板里保存过的采访 recording clip 带用户填写的旁白/提示词，
  // 按 asset id 记下来，重建录音片段时沿用。
  const existingClipMetaById = new Map();
  (model.tracks.recordingClips || []).forEach((clip) => {
    const id = String(clip.id || '').trim();
    if (!id || existingClipMetaById.has(id)) return;
    existingClipMetaById.set(id, {
      narration: String(clip.narration || ''),
      prompt: String(clip.prompt || ''),
    });
  });
  const appendInterviewRecordingClip = (starttime, endtime, asset, sourcePart = null) => {
    const filepath = String(asset?.filepath || '');
    if (!filepath) return;
    const safeStart = Math.round(starttime);
    const safeEnd = Math.round(endtime);
    if (!Number.isFinite(safeStart) || !Number.isFinite(safeEnd) || safeEnd <= safeStart) {
      return;
    }
    const entryKey = `${safeStart}:${filepathName(filepath).toLowerCase()}`;
    if (recordingEntryKeys.has(entryKey)) return;
    recordingEntryKeys.add(entryKey);
    // recording 片段的 id 对应音频 asset，interviewMedia 用它找到音量和文件名。
    const assetId = String(asset?.id || '');
    const recordingId = assetId && !recordingClipAssetIds.has(assetId)
      ? assetId
      : '';
    if (recordingId) recordingClipAssetIds.add(recordingId);
    const meta = existingClipMetaById.get(assetId);
    const narration = sourcePart && sourcePart.narration !== undefined
      ? String(sourcePart.narration)
      : (meta ? meta.narration : '');
    const prompt = sourcePart && sourcePart.prompt !== undefined
      ? String(sourcePart.prompt)
      : (meta ? meta.prompt : '');
    interviewRecordingClips.push({
      ...(recordingId ? { id: recordingId } : {}),
      starttime: safeStart,
      // 音频文件可能比源范围少一帧，留 50ms 余量
      endtime: safeStart + Math.max(1, safeEnd - safeStart - 50),
      narration,
      prompt,
      // 编辑时把旁白/提示词写回这个 audioParts 条目，重建时才能保留
      ...(sourcePart ? { audioPartRef: sourcePart } : {}),
      filepath,
      // 预览模板需要绝对路径给 composer 直接打开；持久化模板仍用相对 filepath
      ...(asset?.sourcePath ? { sourcePath: String(asset.sourcePath) } : {}),
    });
  };

  const appendSegmentVideoAudio = (segment) => {
    const key = String(segment?.key || '').trim();
    if (!key) return false;
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const clipPattern = new RegExp(`^#SEG_VIDEO_${escapedKey}_S\\d+$`, 'i');
    const clip = (model.clips || []).find((candidate) =>
      clipPattern.test(String(candidate?.name || '')),
    );
    if (!clip) return false;
    const starttime = Math.round(n(clip.starttime));
    const duration = n(clip.duration);
    if (!Number.isFinite(starttime) || !Number.isFinite(duration) || duration <= 0) {
      return false;
    }
    const area = (clip.areas || []).find((candidate) => candidate?.assetId);
    if (!area) return false;
    const asset = area.asset || assetById.get(area.assetId);
    if (!asset) return false;
    appendInterviewRecordingClip(starttime, starttime + duration, asset);
    return true;
  };

  (model.mediaGroups || [])
    .filter((group) => group.special)
    .forEach((group) => {
      (group.segments || []).forEach((segment) => {
        const offset = Math.round(n(segment.offset));
        const voiceSubSegments = (segment.subSegments || [])
          .filter((subSegment) => subSegment.voiceOnly && subSegment.assetId);
        const audioParts = (segment.audioParts || [])
          .filter((part) => part.assetId || part.filepath);
        // 音频分段（subSegments）只是给 AI Agent 的分段配置，不参与视频合成；
        // recording 轨始终使用每个 S 的完整音频，只有老模板没有 audioParts 时才退回 subSegments。
        const entries = audioParts.length ? audioParts : voiceSubSegments;
        // 同一个音频 asset 被切分成多段时合并成一条 recording clip：
        // composer 每个 clip 都从文件 0 开始读，拆成多条会重复播放同一段音频。
        const entriesByAsset = new Map();
        entries.forEach((entry) => {
          const assetKey = String(entry.assetId || entry.filepath || '');
          if (!assetKey) return;
          const start = n(entry.start);
          const end = n(entry.end);
          if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
          const existing = entriesByAsset.get(assetKey);
          if (existing) {
            existing.start = Math.min(existing.start, start);
            existing.end = Math.max(existing.end, end);
          } else {
            entriesByAsset.set(assetKey, { entry, start, end });
          }
        });
        entriesByAsset.forEach(({ entry, start, end }) => {
          const asset = assetById.get(entry.assetId) ||
            (entry.filepath ? { filepath: entry.filepath } : null);
          if (!asset) return;
          appendInterviewRecordingClip(
            offset + start,
            offset + end,
            asset,
            audioParts.length ? entry : null,
          );
        });
        // 该 O 没有独立采访音频时（旧模板或 PR 未标 #SEG_AUDIO），
        // 用 ITV 视频自带音频补一条，避免混合工程里某几段没声音。
        if (entries.length === 0) appendSegmentVideoAudio(segment);
      });
    });

  // 兼容没有独立音频 asset 的旧模板：用 #SEG_VIDEO clip 的 ITV 音频
  if (interviewRecordingClips.length === 0) {
    (model.clips || []).forEach((clip) => {
      if (!/^#SEG_VIDEO_/i.test(String(clip?.name || ''))) return;
      const starttime = Math.round(n(clip.starttime));
      const duration = n(clip.duration);
      if (!Number.isFinite(starttime) || !Number.isFinite(duration) || duration <= 0) {
        return;
      }
      const area = (clip.areas || []).find((candidate) => candidate?.assetId);
      if (!area) return;
      const asset = area.asset || assetById.get(area.assetId);
      if (!asset) return;
      appendInterviewRecordingClip(starttime, starttime + duration, asset);
    });
  }
  return { userRecordingClips, interviewRecordingClips };
}

export function buildXml(model, options = {}) {
  const layout = resolutionSize(model.resolution);
  const resolveLutStyle =
    typeof options.resolveLutStyle === 'function'
      ? options.resolveLutStyle
      : (value) => value;
  const resolveResourcePath =
    typeof options.resolveResourcePath === 'function'
      ? options.resolveResourcePath
      : (value) => value;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE xmeml>',
    '<xmeml version="5">',
    `    <template id="${attr(model.id)}" name="${attr(model.name)}" version="1.0" timeunit="millisecond">`,
    '        <video>',
    `            <duration>${n(model.duration)}</duration>`,
    `            <resolution>${text(model.resolution)}</resolution>`,
    `            <demo-path>${text(resolveResourcePath(model.demoPath, { type: 'demo' }))}</demo-path>`,
    '        </video>',
    '        <tracks>',
  ];

  if (model.tracks.background) {
    lines.push(
      '            <track id="bg" z-index="0">',
      `                <filepath>${text(resolveResourcePath(model.tracks.background, { type: 'track', key: 'background' }))}</filepath>`,
      '            </track>',
    );
  }

  lines.push('            <track id="clips" z-index="1" />');
  if (model.tracks.overlay) {
    lines.push(
      '            <track id="overlay" z-index="2">',
      `                <filepath>${text(resolveResourcePath(model.tracks.overlay, { type: 'track', key: 'overlay' }))}</filepath>`,
      '            </track>',
    );
  }

  if (model.tracks.audioBackground) {
    lines.push(
      '            <track id="audio-bg" z-index="3">',
      `                <filepath>${text(resolveResourcePath(model.tracks.audioBackground, { type: 'track', key: 'audioBackground' }))}</filepath>`,
      '            </track>',
    );
  }

  const { userRecordingClips, interviewRecordingClips } =
    collectInterviewRecordingClips(model);
  const allRecordingClips = userRecordingClips.concat(interviewRecordingClips);
  if (allRecordingClips.length) {
    lines.push('            <track id="recording" z-index="4">');
    allRecordingClips.forEach((clip) => {
      lines.push(
        `                <clip starttime="${attr(n(clip.starttime))}" endtime="${attr(n(clip.endtime))}"${clip.id ? ` id="${attr(clip.id)}"` : ''}>`,
        `                    <narration>${text(clip.narration)}</narration>`,
        `                    <prompt>${text(clip.prompt)}</prompt>`,
        `                    <filepath>${text(resolveResourcePath(clip.filepath, { type: 'recordingClip', clip }))}</filepath>`,
        '                </clip>',
      );
    });
    // mode=1 走 sidechaincompress，能正确连接 voice 侧链；其它 mode 会触发
    // composer 未连接 asplit 侧链的原生 -6 bug。
    lines.push('                <ducking depth="0.5" mode="1" />');
    lines.push('            </track>');
  } else if (model.tracks.recording) {
    lines.push(
      '            <track id="recording" z-index="4">',
      `                <filepath>${text(resolveResourcePath(model.tracks.recording, { type: 'track', key: 'recording' }))}</filepath>`,
      '            </track>',
    );
  }

  lines.push('        </tracks>');

  model.mediaGroups.forEach((group) => {
    lines.push(
      `        <media-asset${group.special ? ' special="true"' : ''} id="${attr(group.id)}" name="${attr(group.name)}">`,
    );
    if (group.special && Array.isArray(group.segments)) {
      group.segments.forEach((segment) => {
        lines.push(
          `            <segments duration="${attr(n(segment.duration))}" prompt="${attr(segment.prompt || '')}" offset="${attr(n(segment.offset))}" key="${attr(segment.key || '')}">`,
        );
        (segment.subSegments || []).forEach((subSegment) => {
          lines.push(
            `                <subSegments asset-id="${attr(subSegment.assetId)}" start="${attr(n(subSegment.start))}" end="${attr(n(subSegment.end))}" voiceOnly="${subSegment.voiceOnly ? 'true' : 'false'}"></subSegments>`,
          );
        });
        (segment.audioParts || []).forEach((part) => {
          lines.push(
            `                <audioParts start="${attr(n(part.start))}" end="${attr(n(part.end))}"` +
              (part.assetId ? ` asset-id="${attr(part.assetId)}"` : '') +
              (part.filepath ? ` filepath="${attr(part.filepath)}"` : '') +
              '></audioParts>',
          );
        });
        lines.push('            </segments>');
      });
    }
    lines.push(
      `            <type>${group.mediaType === 'audio' ? 'audio' : 'video'}</type>`,
      '            <constraints>',
      `                <minDuration>${n(group.minDuration)}</minDuration>`,
      `                <maxDuration>${n(group.maxDuration)}</maxDuration>`,
      '            </constraints>',
      '            <default-asset>',
    );
    group.assets.forEach((assetItem) => {
      lines.push(
        `                <asset id="${attr(assetItem.id)}" filepath="${attr(resolveResourcePath(assetItem.filepath, { type: 'asset', asset: assetItem, group }))}" />`,
      );
    });
    lines.push('            </default-asset>', '        </media-asset>');
  });

  lines.push(
    `        <clips id="${attr(model.clipsId)}" target-track="clips">`,
  );

  model.clips.forEach((clip) => {
    lines.push(
      `            <clip id="${attr(clip.id)}" name="${attr(clip.name)}" material-type="${attr(clip.materialType === 'fixed' ? 'fixed' : 'variable')}">`,
      `                <starttime>${n(clip.starttime)}</starttime>`,
      `                <duration>${n(clip.duration)}</duration>`,
    );

    if (clip.topVideo) {
      lines.push(
        `                <top-video>${text(resolveResourcePath(clip.topVideo, { type: 'topVideo', clip }))}</top-video>`,
      );
    }

    clip.areas.forEach((area) => {
      // 服务端要求 destination.position 的 x/y 为整数。
      const areaX = Math.round(n(area.x));
      const areaY = Math.round(n(area.y));
      const areaWidth = n(area.width, layout.width);
      const areaHeight = n(area.height, layout.height);
      const destinationWidth = Math.round(areaWidth);
      const destinationHeight = Math.round(areaHeight);
      const propertyPositionX = areaX + areaWidth / 2;
      const propertyPositionY = areaY + areaHeight / 2;
      const propertyScale = Math.max(
        areaWidth / layout.width,
        areaHeight / layout.height,
      );
      const beauty = area.beauty || {};
      const skinIntensity = percent(beauty.skinIntensity, 60) / 100;
      const skinTone =
        beauty.skinTone === 'natural'
          ? -skinIntensity
          : beauty.skinTone === 'warm'
            ? skinIntensity
            : 0;
      const selectedLutStyle = beauty.lutStyle || 'none';
      const lutStyle =
        selectedLutStyle === 'none'
          ? 'none'
          : resolveLutStyle(selectedLutStyle);
      const lutIntensity =
        selectedLutStyle === 'none'
          ? 0
          : percent(beauty.lutIntensity, 100) / 100;
      const rotation = n(area.rotate);
      // offset：从源素材第几毫秒开始取（PR 生成的采访片段靠它表达原片入点）。
      // hasOffset 用来区分“显式从 0 开始”和“老模板没有入点”，前者不能被自动居中覆盖。
      const areaOffset = Math.max(0, Math.round(n(area.offset)));
      const hasAreaOffset = area.hasOffset === true || areaOffset > 0;
      // sourceDuration：真正从源素材读取的时长；缺省与片段时长一致。
      const areaSourceDurationRaw = Math.round(n(area.sourceDuration, 0));
      const clipDurationMs = Math.max(1, Math.round(n(clip.duration, 1)));
      const areaSourceDuration = Math.max(
        1,
        areaSourceDurationRaw > 0 ? areaSourceDurationRaw : clipDurationMs,
      );
      lines.push(
        `                <area id="${attr(area.id)}" asset-id="${attr(area.assetId)}" index="${attr(Math.max(0, Math.round(n(area.index, 1))))}" opacity="${attr(opacity(area.opacity))}"${hasAreaOffset ? ` offset="${attr(areaOffset)}"` : ''}>`,
        '                    <source>',
        `                        <duration>${areaSourceDuration}</duration>`,
        '                    </source>',
        '                    <transform>',
        `                        <mirror>${text(area.mirror)}</mirror>`,
        `                        <speed>${n(area.speed, 1)}</speed>`,
        '                    </transform>',
        '                    <property>',
        `                        <whiteness>${percent(beauty.whitening) / 100}</whiteness><!-- 美白强度 -->`,
        `                        <smoothing>${percent(beauty.smoothing) / 100}</smoothing><!-- 磨皮强度 -->`,
        `                        <saturation>${saturationPercent(beauty.saturation)}</saturation><!-- 饱和度 -->`,
        `                        <skin_tone>${skinTone}</skin_tone><!-- 肤色调节 -->`,
        '                        <face_detect>1</face_detect><!-- 人脸识别开关 -->',
        `                        <rotation>${rotation}</rotation><!-- 旋转角度 -->`,
        `                        <lut_style>${text(lutStyle)}</lut_style><!-- LUT 风格 -->`,
        `                        <lut_intensity>${lutIntensity}</lut_intensity><!-- LUT 强度 -->`,
        `                        <positionX>${propertyPositionX}</positionX><!-- 中心点横坐标 -->`,
        `                        <positionY>${propertyPositionY}</positionY><!-- 中心点纵坐标 -->`,
        `                        <scale>${propertyScale}</scale><!-- 缩放比例 -->`,
        `                        <canvas_width>${layout.width}</canvas_width><!-- 画布宽度 -->`,
        `                        <canvas_height>${layout.height}</canvas_height><!-- 画布高度 -->`,
        '                        <transform_origin>center</transform_origin><!-- 变换基准点 -->',
        `                        <stabilization>${Boolean(beauty.stabilization)}</stabilization><!-- 视频去抖动开关 -->`,
        `                        <one_click_beauty>${Boolean(beauty.oneClickBeauty)}</one_click_beauty><!-- 一键美颜开关 -->`,
        '                    </property>',
        '                    <destination>',
        `                        <position x="${attr(areaX)}" y="${attr(areaY)}" />`,
        `                        <width>${destinationWidth}</width>`,
        `                        <height>${destinationHeight}</height>`,
        '                    </destination>',
        '                </area>',
      );
    });

    clip.subtitles.forEach((subtitle) => {
      const timeAttribute =
        subtitle.timeMode === 'absolute' ? 'absoluteStartTime' : 'startTime';
      lines.push(
        `                <subtitle id="${attr(subtitle.id)}" ${timeAttribute}="${attr(n(subtitle.time))}" duration="${attr(n(subtitle.duration))}">`,
        `                    <minlen>${n(subtitle.minlen)}</minlen>`,
        `                    <maxlen>${n(subtitle.maxlen)}</maxlen>`,
        `                    <default>${text(subtitle.defaultText)}</default>`,
        `                    <font family="${attr(subtitle.fontFamily)}" size="${attr(n(subtitle.fontSize))}" color="${attr(subtitle.color)}" />`,
        `                    <position x="${attr(n(subtitle.x))}" y="${attr(n(subtitle.y))}" />`,
        `                    <direction>${subtitle.direction === 'vertical' ? 'vertical' : 'horizontal'}</direction>`,
        '                </subtitle>',
      );
    });

    if (clip.transition.enabled) {
      lines.push(
        '                <filter>',
        `                    <effect>${text(clip.transition.effect)}</effect>`,
        `                    <duration>${n(clip.transition.duration)}</duration>`,
        '                </filter>',
      );
    }

    lines.push('            </clip>');
  });

  lines.push('        </clips>', '    </template>', '</xmeml>', '');
  return lines.join('\n');
}

export function parseXml(xmlText, { preserveIds = false } = {}) {
  const documentNode = new DOMParser().parseFromString(
    xmlText,
    'application/xml',
  );
  const parserError = documentNode.querySelector('parsererror');
  if (parserError) {
    throw new Error('XML 格式无法解析，请检查标签是否完整。');
  }

  const template = documentNode.querySelector('template');
  if (!template) throw new Error('未找到 template 节点。');
  const parsedId = (value) =>
    preserveIds && value ? value : generateId();

  const video = directChild(template, 'video');
  const resolution =
    childText(video, 'resolution', '1920*1080') || '1920*1080';
  const layout = resolutionSize(resolution);
  const tracksNode = directChild(template, 'tracks');
  const trackNodes = directChildren(tracksNode, 'track');
  const findTrack = (id) =>
    trackNodes.find((track) => track.getAttribute('id') === id);
  const readTrackPath = (id) => childText(findTrack(id), 'filepath');
  const recordingClips = directChildren(findTrack('recording'), 'clip').map(
    (clipNode) => ({
      id: clipNode.getAttribute('id') || '',
      starttime: n(clipNode.getAttribute('starttime')),
      endtime: n(clipNode.getAttribute('endtime')),
      narration: childText(clipNode, 'narration'),
      prompt: childText(clipNode, 'prompt'),
      filepath: childText(clipNode, 'filepath'),
      sourcePath: '',
    }),
  );

  const assetIdMap = new Map();
  const mediaGroups = directChildren(template, 'media-asset').map(
    (groupNode) => {
      const groupName = groupNode.getAttribute('name') || '未命名目录';
      const mediaType =
        childText(groupNode, 'type', 'video') === 'audio' ||
        groupName === '默认音频' ||
        groupName === '录音音频'
          ? 'audio'
          : 'video';
      const constraints = directChild(groupNode, 'constraints');
      const assetsNode = directChild(groupNode, 'default-asset');
      const assets = directChildren(assetsNode, 'asset').map((assetNode) => {
        const oldId = assetNode.getAttribute('id') || generateId();
        const newId = parsedId(oldId);
        assetIdMap.set(oldId, newId);
        const filepath = assetNode.getAttribute('filepath') || '';
        return {
          id: newId,
          name: filepathName(filepath),
          filepath,
          sourcePath: '',
          mediaType,
          thumbnailUrl: '',
          thumbnailStatus: 'unavailable',
          durationMs: 0,
          width: 0,
          height: 0,
          disposed: false,
        };
      });
      const segments = directChildren(groupNode, 'segments').map(
        (segmentNode) => ({
          key: segmentNode.getAttribute('key') || '',
          duration: n(segmentNode.getAttribute('duration')),
          prompt: segmentNode.getAttribute('prompt') || '',
          offset: n(segmentNode.getAttribute('offset')),
          subSegments: directChildren(segmentNode, 'subSegments').map(
            (subSegmentNode) => {
              const oldAssetId = subSegmentNode.getAttribute('asset-id') || '';
              return {
                assetId: assetIdMap.get(oldAssetId) || oldAssetId,
                start: n(subSegmentNode.getAttribute('start')),
                end: n(subSegmentNode.getAttribute('end')),
                voiceOnly: subSegmentNode.getAttribute('voiceOnly') === 'true',
              };
            },
          ),
          audioParts: directChildren(segmentNode, 'audioParts').map(
            (audioPartNode) => {
              const oldAssetId = audioPartNode.getAttribute('asset-id') || '';
              return {
                start: n(audioPartNode.getAttribute('start')),
                end: n(audioPartNode.getAttribute('end')),
                assetId: assetIdMap.get(oldAssetId) || oldAssetId,
                filepath: audioPartNode.getAttribute('filepath') || '',
              };
            },
          ),
        }),
      );
      return {
        id: parsedId(groupNode.getAttribute('id')),
        name: groupName,
        special: groupNode.getAttribute('special') === 'true',
        segments,
        mediaType,
        minDuration: n(childText(constraints, 'minDuration'), 3000),
        maxDuration: n(childText(constraints, 'maxDuration'), 10000),
        expanded: true,
        assets,
      };
    },
  );

  recordingClips.forEach((clip) => {
    if (clip.id && assetIdMap.has(clip.id)) {
      clip.id = assetIdMap.get(clip.id);
    }
  });

  const clipsNode = directChild(template, 'clips');
  const clips = directChildren(clipsNode, 'clip').map((clipNode, clipIndex) => {
    const clipDuration = n(childText(clipNode, 'duration'), 3000);
    const areas = directChildren(clipNode, 'area').map(
      (areaNode, areaIndex) => {
        const transform = directChild(areaNode, 'transform');
        const property = directChild(areaNode, 'property');
        const destination = directChild(areaNode, 'destination');
        const position = directChild(destination, 'position');
        const oldAssetId = areaNode.getAttribute('asset-id') || '';
        const legacyX = n(position?.getAttribute('x'));
        const legacyY = n(position?.getAttribute('y'));
        const legacyWidth = n(
          childText(destination, 'width'),
          layout.width,
        );
        const legacyHeight = n(
          childText(destination, 'height'),
          layout.height,
        );
        const propertyNumber = (tag, fallback) => {
          const value = childText(property, tag);
          return value === '' ? fallback : n(value, fallback);
        };
        const propertyCanvasWidth = Math.max(
          1,
          propertyNumber('canvas_width', layout.width),
        );
        const propertyCanvasHeight = Math.max(
          1,
          propertyNumber('canvas_height', layout.height),
        );
        const propertyScale = propertyNumber(
          'scale',
          Math.max(
            legacyWidth / layout.width,
            legacyHeight / layout.height,
          ),
        );
        const propertyWidth =
          propertyScale * layout.width * (layout.width / propertyCanvasWidth);
        const propertyHeight =
          propertyScale *
          layout.height *
          (layout.height / propertyCanvasHeight);
        const propertyCenterX = propertyNumber(
          'positionX',
          (legacyX + legacyWidth / 2) *
            (propertyCanvasWidth / layout.width),
        );
        const propertyCenterY = propertyNumber(
          'positionY',
          (legacyY + legacyHeight / 2) *
            (propertyCanvasHeight / layout.height),
        );
        const propertyRotationText = childText(property, 'rotation');
        const skinToneText = childText(property, 'skin_tone', '0');
        const skinToneValue = n(skinToneText);
        const hasPropertyGeometry = Boolean(
          directChild(property, 'positionX') &&
            directChild(property, 'positionY') &&
            directChild(property, 'scale'),
        );
        const usePropertyGeometry =
          hasPropertyGeometry &&
          legacyX === 0 &&
          legacyY === 0 &&
          legacyWidth === layout.width &&
          legacyHeight === layout.height;
        return {
          id: parsedId(areaNode.getAttribute('id')),
          assetId: assetIdMap.get(oldAssetId) || '',
          index: Math.max(
            0,
            Math.round(n(areaNode.getAttribute('index'), areaIndex + 1)),
          ),
          opacity: opacity(areaNode.getAttribute('opacity')),
          mirror: childText(transform, 'mirror', 'none') || 'none',
          speed: n(childText(transform, 'speed'), 1),
          rotate:
            propertyRotationText === ''
              ? n(childText(transform, 'rotate'), 0)
              : n(propertyRotationText),
          beauty: {
            lutStyle: childText(property, 'lut_style', 'none') || 'none',
            lutIntensity: percent(
              n(childText(property, 'lut_intensity', '0.5')) * 100,
            ),
            skinTone:
              skinToneValue < 0
                ? 'natural'
                : skinToneValue > 0
                  ? 'warm'
                  : 'off',
            skinIntensity:
              skinToneValue === 0
                ? 60
                : percent(Math.abs(skinToneValue) * 100),
            smoothing: percent(
              n(childText(property, 'smoothing', '0')) * 100,
            ),
            whitening: percent(
              n(childText(property, 'whiteness', '0')) * 100,
            ),
            saturation: saturationPercent(
              childText(property, 'saturation', '100'),
            ),
            stabilization: bool(
              childText(property, 'stabilization', 'false'),
            ),
            oneClickBeauty: bool(
              childText(property, 'one_click_beauty', 'false'),
            ),
          },
          x: usePropertyGeometry
            ? propertyCenterX *
                (layout.width / propertyCanvasWidth) -
              propertyWidth / 2
            : legacyX,
          y: usePropertyGeometry
            ? propertyCenterY *
                (layout.height / propertyCanvasHeight) -
              propertyHeight / 2
            : legacyY,
          width: usePropertyGeometry ? propertyWidth : legacyWidth,
          height: usePropertyGeometry ? propertyHeight : legacyHeight,
          // 源素材入点（毫秒）。老模板没有该属性时保持 0。
          offset: Math.max(0, Math.round(n(areaNode.getAttribute('offset')))),
          // 是否显式写了 offset（包括 offset="0"），用于区分"从 0 开始"和"没有入点"。
          hasOffset: areaNode.hasAttribute('offset'),
        };
      },
    );

    const subtitles = directChildren(clipNode, 'subtitle').map(
      (subtitleNode) => {
        const font = directChild(subtitleNode, 'font');
        const position = directChild(subtitleNode, 'position');
        const isAbsolute = subtitleNode.hasAttribute('absoluteStartTime');
        return {
          id: parsedId(subtitleNode.getAttribute('id')),
          timeMode: isAbsolute ? 'absolute' : 'relative',
          time: n(
            subtitleNode.getAttribute(
              isAbsolute ? 'absoluteStartTime' : 'startTime',
            ),
          ),
          duration: n(subtitleNode.getAttribute('duration'), 5000),
          minlen: n(childText(subtitleNode, 'minlen'), 2),
          maxlen: n(childText(subtitleNode, 'maxlen'), 20),
          defaultText: childText(subtitleNode, 'default'),
          fontFamily: font?.getAttribute('family') || 'Songti SC',
          fontSize: n(font?.getAttribute('size'), 60),
          color: font?.getAttribute('color') || '#ffffff',
          x: n(position?.getAttribute('x'), layout.width / 2),
          y: n(position?.getAttribute('y'), layout.height * (5 / 6)),
          direction:
            childText(subtitleNode, 'direction') === 'vertical'
              ? 'vertical'
              : 'horizontal',
          expanded: true,
        };
      },
    );

    const filter = directChild(clipNode, 'filter');
    return {
      id: parsedId(clipNode.getAttribute('id')),
      name: clipNode.getAttribute('name') || `片段 ${clipIndex + 1}`,
      materialType:
        clipNode.getAttribute('material-type') === 'fixed'
          ? 'fixed'
          : 'variable',
      starttime: n(childText(clipNode, 'starttime')),
      duration: clipDuration,
      topVideo: childText(clipNode, 'top-video'),
      topVideoSourcePath: '',
      areas,
      subtitles,
      transition: {
        enabled: Boolean(filter),
        effect: childText(filter, 'effect', 'Fade') || 'Fade',
        duration: n(childText(filter, 'duration'), 500),
      },
    };
  }).sort((left, right) => left.starttime - right.starttime);

  return {
    id: parsedId(template.getAttribute('id')),
    clipsId: parsedId(clipsNode?.getAttribute('id')),
    name: template.getAttribute('name') || '未命名模板',
    duration: n(childText(video, 'duration')),
    resolution,
    videoStyle: 'none',
    progress: 0,
    demoPath: childText(video, 'demo-path'),
    tracks: {
      fixedMaterial: '',
      background: readTrackPath('bg'),
      overlay: readTrackPath('overlay'),
      audioBackground: readTrackPath('audio-bg'),
      recording: readTrackPath('recording'),
      recordingClips,
    },
    mediaGroups,
    clips,
  };
}
