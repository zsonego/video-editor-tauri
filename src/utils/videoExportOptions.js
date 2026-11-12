const RESOLUTION_BY_LABEL = Object.freeze({
  '1080P': '1920*1080',
  '2K': '2560*1440',
  '4K': '3840*2160',
});

export const DEFAULT_VIDEO_EXPORT_OPTION = Object.freeze({
  code: 'fallback-1080p',
  label: '1080P',
  resolution: '1920*1080',
  bitrates: Object.freeze([
    Object.freeze({ key: '5000000', label: '5Mbps', mbps: 5, bps: 5_000_000 }),
  ]),
});

function normalizeResolutionLabel(value) {
  return String(value || '').trim().toUpperCase().replaceAll(' ', '');
}

function parseResolution(value) {
  if (value && typeof value === 'object') {
    const width = Number(value.width);
    const height = Number(value.height);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  const match = String(value || '').trim().match(/^(\d+)\s*[xX*×]\s*(\d+)$/);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function orientVideoExportResolution(resolution, templateResolution) {
  const target = parseResolution(resolution);
  const template = parseResolution(templateResolution);
  if (!target || !template) return String(resolution || '').trim();

  const targetIsPortrait = target.height > target.width;
  const templateIsPortrait = template.height > template.width;
  if (targetIsPortrait === templateIsPortrait || template.height === template.width) {
    return `${target.width}*${target.height}`;
  }
  return `${target.height}*${target.width}`;
}

function parseBitrates(value) {
  const seen = new Set();
  return String(value || '').split(',').flatMap((item) => {
    const text = item.trim();
    const mbps = Number(text);
    if (!text || !Number.isFinite(mbps) || mbps <= 0) return [];
    const bps = Math.round(mbps * 1_000_000);
    if (!Number.isSafeInteger(bps) || bps <= 0 || seen.has(bps)) return [];
    seen.add(bps);
    return [{ key: String(bps), label: `${text}Mbps`, mbps, bps }];
  });
}

export function parseVideoExportDictionary(response) {
  if (response?.code !== undefined && Number(response.code) !== 0) {
    throw new Error(response?.msg || '获取视频分辨率和码率失败');
  }
  if (!Array.isArray(response?.data)) {
    throw new Error('视频分辨率和码率接口返回格式不正确');
  }

  const seenCodes = new Set();
  const options = response.data
    .filter((item) => String(item?.status ?? '0') === '0')
    .sort((left, right) => Number(left?.dictSort) - Number(right?.dictSort))
    .flatMap((item) => {
      const code = String(item?.dictCode ?? '').trim();
      const label = normalizeResolutionLabel(item?.dictLabel);
      const resolution = RESOLUTION_BY_LABEL[label];
      const bitrates = parseBitrates(item?.dictValue);
      if (!code || seenCodes.has(code) || !resolution || !bitrates.length) return [];
      seenCodes.add(code);
      return [{ code, label, resolution, bitrates }];
    });

  const defaultResolution = options.find((option) => option.label === '1080P');
  const defaultBitrate = defaultResolution?.bitrates.find((option) => option.bps === 5_000_000);
  if (!defaultResolution || !defaultBitrate) {
    throw new Error('视频参数接口缺少默认的 1080P 或 5Mbps 配置');
  }
  return { options, defaultResolution, defaultBitrate };
}
