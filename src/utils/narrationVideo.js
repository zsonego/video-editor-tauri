// Read only the selected special category from the current project XML, not a demo fixture.
export function parseSpecialVideoSegments(xmlContent, mediaAssetId, Parser = globalThis.DOMParser) {
  const xml = new Parser().parseFromString(String(xmlContent || ''), 'text/xml');
  if (xml.querySelector('parsererror')) throw new Error('当前工程模板 XML 无效');
  const template = xml.querySelector('template');
  const mediaAsset = Array.from(template?.getElementsByTagName('media-asset') || []).find(
    (node) => node.getAttribute('id') === String(mediaAssetId || '') &&
      String(node.getAttribute('special') || '').trim().toLowerCase() === 'true',
  );
  if (!mediaAsset) throw new Error('当前工程模板中未找到对应的 special 采访分类');
  const children = (node, tag) => Array.from(node.children).filter((child) => child.tagName.toLowerCase() === tag);
  const readTime = (node, name) => {
    const value = String(node.getAttribute(name) ?? '').trim();
    const number = value ? Number(value) : NaN;
    if (!Number.isFinite(number) || number < 0) throw new Error(`采访片段的 ${name} 必须是有效的毫秒数`);
    return number;
  };
  const segments = children(mediaAsset, 'segments').map((node, index) => {
    const duration = readTime(node, 'duration');
    if (duration <= 0) throw new Error('采访片段的 duration 必须大于 0');
    return {
      order: index + 1,
      duration,
      prompt: node.getAttribute('prompt') || '',
      subSegments: children(node, 'subsegments').map((child) => {
        const start = readTime(child, 'start');
        const end = readTime(child, 'end');
        if (end <= start) throw new Error('采访子片段的 end 必须大于 start');
        // These are the template's timestamps; later segments need not restart at zero.
        return { start, end, voiceOnly: String(child.getAttribute('voiceOnly') || '').trim().toLowerCase() === 'true' };
      }),
    };
  });
  if (!segments.length) throw new Error('当前采访分类未配置 segments，请更新工程模板');
  return segments;
}

export function assertNarrationVideoResponse(response, fallback) {
  const code = response?.code;
  const result = response?.result;
  if ((code !== undefined && ![0, 200].includes(Number(code))) ||
      (result !== undefined && Number(result) !== 0)) {
    const error = new Error(response?.msg || response?.description || fallback);
    error.code = code ?? result;
    throw error;
  }
}

export function throwIfNarrationVideoAborted(signal, message = '采访视频处理查询已取消') {
  if (signal?.aborted) {
    const error = new Error(message);
    error.name = 'AbortError';
    throw error;
  }
}

function waitForNextPoll(milliseconds, signal, abortMessage) {
  return new Promise((resolve, reject) => {
    try { throwIfNarrationVideoAborted(signal, abortMessage); } catch (error) { reject(error); return; }
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const timer = setTimeout(() => { cleanup(); resolve(); }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      try { throwIfNarrationVideoAborted(signal, abortMessage); } catch (error) { reject(error); }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isTransientRequestError(error) {
  const code = Number(error?.code);
  return code === 408 || code === 429 || code >= 500 ||
    ['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT', 'ERR_BAD_RESPONSE'].includes(error?.code);
}

// One request at a time, with no overall time/attempt limit for long-running jobs.
export async function pollNarrationVideoStatus(taskId, {
  getStatus,
  signal,
  intervalMs = 3000,
  wait = waitForNextPoll,
  messages = {},
}) {
  const abortMessage = messages.aborted || '采访视频处理查询已取消';
  if (!String(taskId || '').trim()) throw new Error(messages.missingTaskId || '视频提交接口未返回 taskId');
  while (true) {
    throwIfNarrationVideoAborted(signal, abortMessage);
    let response;
    try {
      response = await getStatus(taskId, { signal });
    } catch (error) {
      throwIfNarrationVideoAborted(signal, abortMessage);
      if (!isTransientRequestError(error)) throw error;
      await wait(intervalMs, signal, abortMessage);
      continue;
    }
    throwIfNarrationVideoAborted(signal, abortMessage);
    assertNarrationVideoResponse(response, messages.queryFailed || '视频处理状态查询失败');
    const status = String(response?.data?.status || '').trim().toLowerCase();
    if (status === 'completed') return response;
    if (status === 'failed') {
      throw new Error(response?.data?.error_message || response?.data?.errorMessage ||
        response?.data?.error?.message || response?.data?.error || response?.data?.message || messages.failed || '采访视频处理失败');
    }
    if (!['processing', 'pending', 'queued'].includes(status)) {
      throw new Error(status ? `${messages.unknownStatus || '未知的视频处理状态'}：${status}` :
        messages.missingStatus || '视频状态接口未返回 data.status');
    }
    await wait(intervalMs, signal, abortMessage);
  }
}
