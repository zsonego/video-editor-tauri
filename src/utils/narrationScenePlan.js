// 返回 null 表示方案仍在生成；非空列表只读取第一条记录。
export function parseNarrationScenePlanResponse(response) {
  if (response?.code !== undefined && Number(response.code) !== 0) {
    throw new Error(response?.msg || '旁白方案查询失败');
  }
  if (!Array.isArray(response?.data)) {
    throw new Error('旁白方案列表格式不正确');
  }
  if (response.data.length === 0) return null;

  const rawPlan = response.data[0]?.data;
  let plan;
  try {
    plan = typeof rawPlan === 'string' ? JSON.parse(rawPlan) : rawPlan;
  } catch {
    throw new Error('旁白方案 JSON 解析失败');
  }
  if (!plan || !Array.isArray(plan.optionList)) {
    throw new Error('旁白方案缺少 optionList');
  }

  const clips = plan.optionList.flatMap((item, index) => {
    const startTime = String(item?.startTime ?? '').trim();
    const endTime = String(item?.endTime ?? '').trim();
    const startTimeMs = Number(startTime);
    const endTimeMs = Number(endTime);
    if (
      !startTime ||
      !endTime ||
      !Number.isFinite(startTimeMs) ||
      !Number.isFinite(endTimeMs) ||
      startTimeMs < 0 ||
      endTimeMs <= startTimeMs
    ) {
      return [];
    }
    const id = `narration-clip-${index}`;
    const originalAudio = Array.isArray(item.originalAudio)
      ? item.originalAudio
      : [];
    const options = originalAudio.map((audio, optionIndex) => {
      const audioText = String(audio?.audio_text || '').trim();
      return {
        id: `${id}-option-${optionIndex}`,
        label: audioText || `音频方案 ${optionIndex + 1}`,
        audioText,
        audioUrl: String(audio?.audio_url || '').trim(),
      };
    });
    return [{ id, name: `旁白 ${index + 1}`, startTimeMs, endTimeMs, options }];
  });

  return { type: plan.type, clips };
}

export function getNarrationClipStyle(clip, totalDurationMs) {
  if (!Number.isFinite(totalDurationMs) || totalDurationMs <= 0) {
    return { left: '0%', width: '0%' };
  }
  const start = Math.min(totalDurationMs, Math.max(0, clip.startTimeMs));
  const end = Math.min(totalDurationMs, Math.max(start, clip.endTimeMs));
  return {
    left: `${(start / totalDurationMs) * 100}%`,
    width: `${((end - start) / totalDurationMs) * 100}%`,
  };
}

export function getNarrationDropdownLayout(anchor, viewportWidth, viewportHeight) {
  const viewportGap = 8;
  const clipGap = 4;
  const menuWidth = Math.min(184, Math.max(0, viewportWidth - 2 * viewportGap));
  const menuMaxHeight = 176;
  const left = Math.max(viewportGap, Math.min(anchor.left, viewportWidth - menuWidth - viewportGap));
  const above = anchor.top - clipGap - viewportGap;
  const below = viewportHeight - anchor.bottom - clipGap - viewportGap;
  const opensAbove = above >= menuMaxHeight || above >= below;
  return {
    style: {
      left: `${left}px`,
      width: `${menuWidth}px`,
      // Anchor the near edge so short menus still sit next to the clip.
      ...(opensAbove
        ? { bottom: `${viewportHeight - anchor.top + clipGap}px` }
        : { top: `${anchor.bottom + clipGap}px` }),
      '--audio-dropdown-max-height': `${Math.max(0, Math.min(menuMaxHeight, opensAbove ? above : below))}px`,
    },
    textOnLeft: left + menuWidth + 7 + 230 + viewportGap > viewportWidth,
  };
}
