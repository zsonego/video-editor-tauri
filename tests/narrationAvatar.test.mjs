import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildInterviewAvatarPatch, buildNarrationAvatarPayload, getInterviewAvatarContext, getInterviewAvatarPreviewMode, pollNarrationAvatarStatus } from '../src/utils/narrationAvatar.js';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const Parser = new JSDOM('').window.DOMParser;
const xml = `<xmeml><template>
  <media-asset id="interview"><segments prompt="普通分类不可被选中"><subSegments asset-id="video-first" voiceOnly="false" /></segments></media-asset>
  <media-asset special="true" id="interview">
    <segments duration="17080" prompt="第一个采访问题" offset="79520">
      <subSegments asset-id="audio-first" start="0" end="1880" voiceOnly="true" />
      <subSegments asset-id="video-first" start="1880" end="17080" voiceOnly="false" />
    </segments>
    <segments duration="22720" prompt="第二个采访问题" offset="128880">
      <subSegments asset-id="video-second" start="0" end="16560" voiceOnly="false" />
      <subSegments asset-id="audio-second" start="16560" end="22720" voiceOnly="true" />
    </segments>
    <default-asset><asset id="video-first" filepath="" /><asset id="video-second" filepath="" /></default-asset>
  </media-asset>
</template></xmeml>`;
const source = {
  sourceTaskId: 'interview-source-task',
  mediaAssetId: 'interview',
  result: { result: 0, data: { status: 'completed', segments: [
    { original_video: [{ idx: [0, 7] }, { idx: [999] }] },
    { original_video: [{ idx: [42, 2] }] },
  ] } },
};

test('avatar context selects the video subSegment in the special category and keeps zero-based parent segment indexes', () => {
  assert.deepEqual(getInterviewAvatarContext(xml, 'video-first', Parser), {
    mediaAssetId: 'interview', segmentIndex: 0, generatedText: '第一个采访问题',
  });
  assert.deepEqual(getInterviewAvatarContext(xml, 'video-second', Parser), {
    mediaAssetId: 'interview', segmentIndex: 1, generatedText: '第二个采访问题',
  });
  assert.throws(() => getInterviewAvatarContext(xml, 'audio-first', Parser), /未找到/);
  assert.throws(() => getInterviewAvatarContext(xml, 'missing', Parser), /未找到/);
  assert.throws(() => getInterviewAvatarContext(xml, '', Parser), /未选择/);
  assert.throws(() => getInterviewAvatarContext('<template>', 'video-first', Parser), /XML/);
});

test('ambiguous or incomplete video identities fail instead of generating for a different clip', () => {
  assert.throws(() => getInterviewAvatarContext(xml.replace('asset-id="video-second"', 'asset-id="video-first"'), 'video-first', Parser), /多个 segments/);
  assert.throws(() => getInterviewAvatarContext(xml.replace('special="true" id="interview"', 'special="true"'), 'video-first', Parser), /缺少 id/);
  assert.throws(() => getInterviewAvatarContext(xml.replace('special="true"', 'special="false"'), 'video-first', Parser), /未找到/);
});

test('avatar payload always sends candidate zero and excludes generatedText regardless of source candidates', () => {
  assert.deepEqual(buildNarrationAvatarPayload(xml, 'video-first', source, Parser), {
    sourceTaskId: 'interview-source-task', segmentIndex: 0,
    originalVideoCandidateIndex: 0, useCache: true,
  });
  assert.deepEqual(buildNarrationAvatarPayload(xml, 'video-second', source, Parser), {
    sourceTaskId: 'interview-source-task', segmentIndex: 1,
    originalVideoCandidateIndex: 0, useCache: true,
  });
  const minimal = { sourceTaskId: source.sourceTaskId, mediaAssetId: 'interview' };
  assert.deepEqual(buildNarrationAvatarPayload(xml, 'video-second', minimal, Parser), {
    sourceTaskId: 'interview-source-task', segmentIndex: 1, originalVideoCandidateIndex: 0, useCache: true,
  });
  assert.equal(xml.includes('backup='), false, 'payload generation never mutates the XML');
});

test('missing task identity or absent/mismatched source category cannot submit an avatar', () => {
  for (const record of [null, {}, { ...source, sourceTaskId: '' }, { ...source, sourceTaskId: 123 },
    { ...source, mediaAssetId: 'other' }, { sourceTaskId: source.sourceTaskId },
  ]) {
    assert.throws(() => buildNarrationAvatarPayload(xml, 'video-first', record, Parser));
  }
});

test('source result and old candidate metadata are no longer read by avatar submit', () => {
  for (const index of [undefined, null, '', '42', -1, 1.5, NaN, Infinity]) {
    const record = { ...source, result: { data: { status: 'completed', segments: [
      { original_video: [{ idx: [index] }] },
    ] } } };
    assert.equal(buildNarrationAvatarPayload(xml, 'video-first', record, Parser).originalVideoCandidateIndex, 0);
  }
  for (const result of [undefined, null, {}, { data: { status: 'processing', segments: [] } }]) {
    assert.equal(buildNarrationAvatarPayload(xml, 'video-second', { ...source, result }, Parser).originalVideoCandidateIndex, 0);
  }
});

test('preview mode comes from the parent segments and defaults safely to original', () => {
  assert.equal(getInterviewAvatarPreviewMode(xml, 'video-first', Parser), 'original');
  const updated = xml.replace('duration="17080"', 'duration="17080" preview-mode="digital-avatar"');
  assert.equal(getInterviewAvatarPreviewMode(updated, 'video-first', Parser), 'digital-avatar');
  assert.equal(getInterviewAvatarPreviewMode(updated, 'video-second', Parser), 'original');
  assert.equal(getInterviewAvatarPreviewMode(updated.replace('digital-avatar', 'unknown'), 'video-first', Parser), 'original');
  assert.equal(getInterviewAvatarPreviewMode(updated.replace('digital-avatar', 'original'), 'video-first', Parser), 'original');
});

const avatarResult = { code: 0, data: {
  status: 'completed', source_task_id: 'interview-source-task', segment_index: 0,
  sub_segments: [
    { start: 100, end: 3000, voice_only: true, media_url: 'https://example.test/generated.mp3' },
    { start: 3000, end: 15000, voice_only: false, media_url: 'https://example.test/generated.mp4' },
  ],
} };
const submittedContext = { sourceTaskId: 'interview-source-task', segmentIndex: 0 };

test('avatar completion maps XML child identities to returned media paths while preserving XML timing despite API duration changes', () => {
  assert.deepEqual(buildInterviewAvatarPatch(xml, 'video-first', avatarResult, submittedContext, Parser), {
    mediaAssetId: 'interview', segmentIndex: 0, updates: [
      { subSegmentIndex: 0, assetId: 'audio-first', voiceOnly: true, mediaUrl: 'https://example.test/generated.mp3' },
      { subSegmentIndex: 1, assetId: 'video-first', voiceOnly: false, mediaUrl: 'https://example.test/generated.mp4' },
    ],
  });
  assert.match(xml, /start="0" end="1880"/);
  assert.match(xml, /start="1880" end="17080"/);
  const withoutMetadata = { data: { status: 'completed', sub_segments: avatarResult.data.sub_segments } };
  assert.equal(buildInterviewAvatarPatch(xml, 'video-first', withoutMetadata, {}, Parser).updates.length, 2);
});

test('avatar completion also maps a second segment with reversed audio/video child order', () => {
  const second = { code: 0, data: { ...avatarResult.data, segment_index: 1,
    sub_segments: [avatarResult.data.sub_segments[1], avatarResult.data.sub_segments[0]],
  } };
  assert.deepEqual(buildInterviewAvatarPatch(xml, 'video-second', second, { ...submittedContext, segmentIndex: 1 }, Parser), {
    mediaAssetId: 'interview', segmentIndex: 1, updates: [
      { subSegmentIndex: 0, assetId: 'video-second', voiceOnly: false, mediaUrl: 'https://example.test/generated.mp4' },
      { subSegmentIndex: 1, assetId: 'audio-second', voiceOnly: true, mediaUrl: 'https://example.test/generated.mp3' },
    ],
  });
});

test('avatar completion requires completed status and strictly matches present task/segment metadata to the submission', () => {
  for (const [response, context] of [
    [{ code: 403, msg: 'denied' }, submittedContext],
    [{ data: { ...avatarResult.data, status: 'processing' } }, submittedContext],
    [{ data: { ...avatarResult.data, segment_index: 1 } }, submittedContext],
    [{ data: { ...avatarResult.data, segment_index: '0' } }, submittedContext],
    [{ data: { ...avatarResult.data, source_task_id: 'another-task' } }, submittedContext],
    [{ data: { ...avatarResult.data, source_task_id: null } }, submittedContext],
    [avatarResult, { sourceTaskId: 'interview-source-task', segmentIndex: 1 }],
    [avatarResult, { sourceTaskId: 'interview-source-task', segmentIndex: '0' }],
    [avatarResult, {}],
  ]) {
    assert.throws(() => buildInterviewAvatarPatch(xml, 'video-first', response, context, Parser));
  }
});

test('avatar completion rejects missing, extra or reordered audio/video children instead of misrouting media', () => {
  for (const sub_segments of [undefined, null, {}, [], [avatarResult.data.sub_segments[0]],
    [...avatarResult.data.sub_segments, avatarResult.data.sub_segments[0]],
    [avatarResult.data.sub_segments[1], avatarResult.data.sub_segments[0]],
    [{ ...avatarResult.data.sub_segments[0], voice_only: 'true' }, avatarResult.data.sub_segments[1]],
    [{ ...avatarResult.data.sub_segments[0], voice_only: undefined }, avatarResult.data.sub_segments[1]],
  ]) {
    assert.throws(() => buildInterviewAvatarPatch(xml, 'video-first', {
      ...avatarResult, data: { ...avatarResult.data, sub_segments },
    }, submittedContext, Parser));
  }
});

test('avatar completion only accepts nonempty HTTP(S) media URLs and valid unique XML asset identities', () => {
  for (const media_url of [undefined, null, '', ' ', 123, {}, 'not-a-url', 'file:///tmp/avatar.mp4', 'javascript:alert(1)', 'https://']) {
    assert.throws(() => buildInterviewAvatarPatch(xml, 'video-first', {
      ...avatarResult, data: { ...avatarResult.data, sub_segments: [
        { ...avatarResult.data.sub_segments[0], media_url }, avatarResult.data.sub_segments[1],
      ] },
    }, submittedContext, Parser), /media_url/);
  }
  assert.throws(() => buildInterviewAvatarPatch(xml.replace('asset-id="audio-first"', 'asset-id=""'),
    'video-first', avatarResult, submittedContext, Parser), /asset-id/);
  assert.throws(() => buildInterviewAvatarPatch(xml.replace('asset-id="audio-first"', 'asset-id="video-first"'),
    'video-first', avatarResult, submittedContext, Parser), /asset-id/);
  assert.throws(() => buildInterviewAvatarPatch(xml.replace('voiceOnly="true"', 'voiceOnly="invalid"'),
    'video-first', avatarResult, submittedContext, Parser), /音视频类型/);
});

const completed = { code: 0, data: { status: 'completed', future_avatar_result: { untouched: true } } };

test('avatar processing polls serially every 3 seconds and returns the full unknown completion payload unchanged', async () => {
  const responses = ['processing', 'pending', 'queued'].map((status) => ({ code: 0, data: { status } })).concat(completed);
  const waits = [];
  let inFlight = 0;
  let calls = 0;
  const controller = new AbortController();
  const result = await pollNarrationAvatarStatus('avatar-task', {
    signal: controller.signal,
    getStatus: async (taskId, options) => {
      assert.equal(taskId, 'avatar-task');
      assert.equal(options.signal, controller.signal);
      assert.equal(++inFlight, 1);
      await Promise.resolve();
      inFlight -= 1;
      return responses[calls++];
    },
    wait: async (ms) => { waits.push(ms); },
  });
  assert.equal(result, completed);
  assert.equal(calls, 4);
  assert.deepEqual(waits, [3000, 3000, 3000]);
});

test('avatar terminal errors and malformed responses stop with avatar-specific messages', async () => {
  for (const [response, message] of [
    [{ code: 0, data: { status: 'failed' } }, /数字人生成失败/],
    [{ code: 0, data: { status: 'failed', error_message: '模型失败' } }, /模型失败/],
    [{ code: 400 }, /数字人生成状态查询失败/],
    [{ code: 0, data: { status: 'unknown' } }, /未知的数字人生成状态/],
    [{ code: 0, data: {} }, /数字人状态接口/],
  ]) {
    let calls = 0;
    await assert.rejects(pollNarrationAvatarStatus('task', {
      getStatus: async () => { calls += 1; return response; },
      wait: async () => assert.fail('terminal responses must not poll again'),
    }), message);
    assert.equal(calls, 1);
  }
  await assert.rejects(pollNarrationAvatarStatus('', { getStatus: async () => assert.fail() }), /数字人提交接口未返回 taskId/);
});

test('avatar transient transport failures retry, while authentication errors stop immediately', async () => {
  let calls = 0;
  let waits = 0;
  assert.equal(await pollNarrationAvatarStatus('task', {
    getStatus: async () => {
      if (++calls <= 2) throw Object.assign(new Error('offline'), { code: calls === 1 ? 'ERR_NETWORK' : 503 });
      return completed;
    },
    wait: async () => { waits += 1; },
  }), completed);
  assert.equal(calls, 3);
  assert.equal(waits, 2);
  await assert.rejects(pollNarrationAvatarStatus('task', {
    getStatus: async () => { throw Object.assign(new Error('login expired'), { code: 401 }); },
    wait: async () => assert.fail('authentication errors must not retry'),
  }), /login expired/);
});

test('avatar polling cancellation clears an active wait and uses the avatar cancellation message', { timeout: 1000 }, async () => {
  const controller = new AbortController();
  let calls = 0;
  const pending = pollNarrationAvatarStatus('task', {
    signal: controller.signal,
    intervalMs: 60000,
    getStatus: async () => { calls += 1; return { data: { status: 'processing' } }; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError', message: '数字人生成查询已取消' });
  assert.equal(calls, 1);
});

test('an avatar completion received after cancellation is ignored', async () => {
  const controller = new AbortController();
  await assert.rejects(pollNarrationAvatarStatus('task', {
    signal: controller.signal,
    getStatus: async () => { controller.abort(); return completed; },
  }), { name: 'AbortError', message: '数字人生成查询已取消' });
});

test('avatar APIs submit exact POST data and query GET status by the returned taskId with cancellation signals', async () => {
  const calls = [];
  const apiSource = readFileSync(new URL('../src/api/narration.js', import.meta.url), 'utf8')
    .replace(/^import[^\n]*\n/gm, '').replaceAll('export function ', 'function ');
  const api = runInNewContext(`${apiSource}\n({ submitNarrationAvatar, getNarrationAvatarStatus });`, {
    request: async (path, options) => { calls.push({ path, options }); return {}; }, URLSearchParams,
  });
  const controller = new AbortController();
  const payload = buildNarrationAvatarPayload(xml, 'video-second', source, Parser);
  await api.submitNarrationAvatar(payload, { signal: controller.signal });
  await api.getNarrationAvatarStatus('avatar-task', { signal: controller.signal });
  assert.equal(calls[0].path, '/api/narration/avatar-submit');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.data, payload);
  assert.equal(calls[0].options.signal, controller.signal);
  assert.equal(calls[1].path, '/api/narration/avatar/status');
  assert.equal(calls[1].options.method, 'GET');
  assert.equal(calls[1].options.data.taskId, 'avatar-task');
  assert.equal(calls[1].options.signal, controller.signal);
});
