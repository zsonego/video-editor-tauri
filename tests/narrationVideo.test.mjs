import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { assertNarrationVideoResponse, parseSpecialVideoSegments, pollNarrationVideoStatus } from '../src/utils/narrationVideo.js';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const Parser = new JSDOM('').window.DOMParser;
const xml = `<xmeml><template>
  <media-asset id="interview" name="普通分类"><segments duration="999" prompt="不要读取这项" /></media-asset>
  <media-asset special="true" id="interview" name="店内采访">
    <segments duration="10000" prompt="在父母眼里，我们的宝贝是什么样的孩子？">
      <subSegments start="0" end="2500" voiceOnly="true" />
      <subSegments start="2500" end="5000" voiceOnly="false" />
      <subSegments start="5000" end="10000" voiceOnly="false" />
    </segments>
    <segments duration="10000" prompt="谈谈宝宝出生的感想？">
      <subSegments start="10000" end="12500" voiceOnly="false" />
      <subSegments start="12500" end="15000" voiceOnly="true" />
      <subSegments start="15000" end="20000" voiceOnly="false" />
    </segments>
  </media-asset>
  <media-assets id="group"><media-asset special="true" id="another"><segments duration="3000" prompt="另一个分类" /></media-asset></media-assets>
</template></xmeml>`;

test('special category XML maps segments, ordered numbers and boolean subSegments without rebasing timestamps', () => {
  const segments = parseSpecialVideoSegments(xml, 'interview', Parser);
  assert.deepEqual(segments, [
    { order: 1, duration: 10000, prompt: '在父母眼里，我们的宝贝是什么样的孩子？', subSegments: [
      { start: 0, end: 2500, voiceOnly: true }, { start: 2500, end: 5000, voiceOnly: false }, { start: 5000, end: 10000, voiceOnly: false },
    ] },
    { order: 2, duration: 10000, prompt: '谈谈宝宝出生的感想？', subSegments: [
      { start: 10000, end: 12500, voiceOnly: false }, { start: 12500, end: 15000, voiceOnly: true }, { start: 15000, end: 20000, voiceOnly: false },
    ] },
  ]);
  assert.equal(parseSpecialVideoSegments(xml, 'another', Parser)[0].order, 1);
  assert.throws(() => parseSpecialVideoSegments(xml, 'missing', Parser), /未找到/);
});

test('invalid XML, missing segments and invalid times fail before any upload', () => {
  assert.throws(() => parseSpecialVideoSegments('<template>', 'interview', Parser), /XML/);
  assert.throws(() => parseSpecialVideoSegments('<template><media-asset special="true" id="interview" /></template>', 'interview', Parser), /未配置 segments/);
  for (const duration of ['', 'bad', '0', '-1', 'Infinity']) {
    assert.throws(() => parseSpecialVideoSegments(`<template><media-asset special="true" id="interview"><segments duration="${duration}" /></media-asset></template>`, 'interview', Parser));
  }
  assert.throws(() => parseSpecialVideoSegments(xml.replace('end="2500"', 'end="0"'), 'interview', Parser), /end 必须大于 start/);
});

const processing = { result: 0, data: { status: 'processing' } };
const completed = { result: 0, description: 'ok', data: { status: 'completed', original_videos: [], segments: [], transcript: '测试字幕' } };

test('processing polls sequentially every 3 seconds and returns the full completed response unchanged', async () => {
  const responses = [processing, processing, completed];
  let calls = 0;
  let inFlight = 0;
  const waits = [];
  const result = await pollNarrationVideoStatus('task-123', {
    getStatus: async (id) => {
      assert.equal(id, 'task-123');
      assert.equal(++inFlight, 1);
      await Promise.resolve();
      inFlight -= 1;
      return responses[calls++];
    },
    wait: async (ms) => { waits.push(ms); },
  });
  assert.equal(result, completed);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [3000, 3000]);
});

test('failed processing, failed API responses and malformed statuses stop polling', async () => {
  for (const response of [
    { result: 0, data: { status: 'failed', error: 'processing failed' } },
    { code: 403, msg: 'denied' }, { result: 1, description: 'failed' },
    { result: 0, data: {} }, { data: { status: 'unknown' } },
  ]) {
    let calls = 0;
    let waits = 0;
    await assert.rejects(pollNarrationVideoStatus('task', {
      getStatus: async () => { calls += 1; return response; },
      wait: async () => { waits += 1; },
    }));
    assert.equal(calls, 1);
    assert.equal(waits, 0);
  }
  assert.doesNotThrow(() => assertNarrationVideoResponse(completed));
});

test('transient network failures retry without concurrent requests; authentication errors do not retry', async () => {
  let calls = 0;
  let waits = 0;
  const result = await pollNarrationVideoStatus('task', {
    getStatus: async () => {
      if (++calls === 1) throw Object.assign(new Error('offline'), { code: 'ERR_NETWORK' });
      return completed;
    },
    wait: async () => { waits += 1; },
  });
  assert.equal(result, completed);
  assert.equal(calls, 2);
  assert.equal(waits, 1);
  await assert.rejects(pollNarrationVideoStatus('task', {
    getStatus: async () => { throw Object.assign(new Error('login expired'), { code: 401 }); },
    wait: async () => { assert.fail('401 should not retry'); },
  }), /login expired/);
});

test('aborting while waiting clears the poll timer immediately', { timeout: 1000 }, async () => {
  const controller = new AbortController();
  let calls = 0;
  const pending = pollNarrationVideoStatus('task', {
    getStatus: async () => { calls += 1; return processing; },
    intervalMs: 60000,
    signal: controller.signal,
  });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('an aborted in-flight response is ignored and never treated as completed', async () => {
  const controller = new AbortController();
  await assert.rejects(pollNarrationVideoStatus('task', {
    signal: controller.signal,
    getStatus: async () => { controller.abort(); return completed; },
  }), { name: 'AbortError' });
});

test('video APIs use POST submit and GET status with taskId query parameters', async () => {
  const calls = [];
  const apiSource = readFileSync(new URL('../src/api/narration.js', import.meta.url), 'utf8')
    .replace(/^import[^\n]*\n/gm, '').replaceAll('export function ', 'function ');
  const api = runInNewContext(`${apiSource}\n({
    submitNarrationVideo, getNarrationVideoStatus,
    submitNarrationVideoSubSegments, getNarrationVideoSubSegmentsStatus,
  });`, {
    request: async (path, options) => { calls.push({ path, options }); return {}; },
    URLSearchParams,
  });
  const controller = new AbortController();
  const payload = { projectId: 666, videoUrl: 'https://example.test/video.mp4', segments: [] };
  await api.submitNarrationVideo(payload, { signal: controller.signal });
  await api.getNarrationVideoStatus('task-123', { signal: controller.signal });
  const candidatePayload = {
    source_task_id: 'source-task',
    segment_index: 1,
    original_video_candidate_index: 2,
  };
  await api.submitNarrationVideoSubSegments(candidatePayload, { signal: controller.signal });
  await api.getNarrationVideoSubSegmentsStatus('candidate-task', {
    signal: controller.signal,
  });
  assert.equal(calls[0].path, '/api/narration/video-submit');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.data, payload);
  assert.equal(calls[1].path, '/api/narration/video/status');
  assert.equal(calls[1].options.method, 'GET');
  assert.equal(calls[1].options.data.taskId, 'task-123');
  assert.equal(calls[1].options.signal, controller.signal);
  assert.equal(calls[2].path, '/api/narration/video/sub-segments/submit');
  assert.equal(calls[2].options.method, 'POST');
  assert.equal(calls[2].options.data, candidatePayload);
  assert.equal(calls[3].path, '/api/narration/video/sub-segments/status');
  assert.equal(calls[3].options.method, 'GET');
  assert.equal(calls[3].options.data.taskId, 'candidate-task');
  assert.equal(calls[3].options.signal, controller.signal);
});
