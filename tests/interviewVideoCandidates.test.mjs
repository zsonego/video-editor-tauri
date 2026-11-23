import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  buildInterviewVideoCandidateMediaPatch,
  buildInterviewVideoCandidatePayload,
  getInterviewVideoCandidateData,
  getSubmittedSubSegmentsTaskId,
  queryInterviewVideoCandidate,
} from '../src/utils/interviewVideoCandidates.js';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const DOMParser = new JSDOM('').window.DOMParser;

const sourceRecord = {
  sourceTaskId: 'source-task',
  sourceResult: {
    data: {
      status: 'completed',
      segments: [
        {
          original_video: [
            { media_url: 'https://example.test/first.mp4' },
            { media_url: 'https://example.test/second.mp4' },
          ],
          sub_segments: [
            { media_url: 'https://example.test/default-1.mp4' },
            { media_url: 'https://example.test/default-2.mp4' },
          ],
        },
      ],
    },
  },
};

test('candidate list labels every original video while all default sub-segments belong to candidate zero', () => {
  const data = getInterviewVideoCandidateData(sourceRecord, 0);
  assert.deepEqual(data.candidates.map(({ index, label }) => ({ index, label })), [
    { index: 0, label: '视频切片1' },
    { index: 1, label: '视频切片2' },
  ]);
  assert.equal(data.subSegments, sourceRecord.sourceResult.data.segments[0].sub_segments);
});

test('secondary candidate payload uses the source task and zero-based segment/candidate indexes', () => {
  assert.deepEqual(buildInterviewVideoCandidatePayload(sourceRecord, 0, 1), {
    source_task_id: 'source-task',
    segment_index: 0,
    original_video_candidate_index: 1,
  });
  assert.throws(
    () => buildInterviewVideoCandidatePayload(sourceRecord, 0, 2),
    /不存在所选视频切片/,
  );
});

test('secondary submit task id accepts both response field styles', () => {
  assert.equal(getSubmittedSubSegmentsTaskId({ data: { taskId: 'camel' } }), 'camel');
  assert.equal(getSubmittedSubSegmentsTaskId({ data: { task_id: 'snake' } }), 'snake');
  assert.equal(getSubmittedSubSegmentsTaskId({ data: {} }), '');
});

test('candidate zero reuses current sub-segments without submitting another task', async () => {
  const payload = buildInterviewVideoCandidatePayload(sourceRecord, 0, 0);
  const result = await queryInterviewVideoCandidate(payload, {
    defaultSubSegments: sourceRecord.sourceResult.data.segments[0].sub_segments,
    submit: () => { throw new Error('must not submit'); },
    getStatus: () => { throw new Error('must not poll'); },
  });
  assert.equal(result.completed, null);
  assert.equal(
    result.defaultSubSegments,
    sourceRecord.sourceResult.data.segments[0].sub_segments,
  );
});

test('non-default candidates submit once and poll with the returned secondary task id', async () => {
  const payload = buildInterviewVideoCandidatePayload(sourceRecord, 0, 1);
  const calls = [];
  const completed = { code: 0, data: { status: 'completed', unknown: true } };
  const result = await queryInterviewVideoCandidate(payload, {
    submit: async (data, options) => {
      calls.push(['submit', data, options]);
      return { code: 0, data: { task_id: 'secondary-task' } };
    },
    getStatus: async () => completed,
    poll: async (taskId, options) => {
      calls.push(['poll', taskId, options]);
      return options.getStatus(taskId, { signal: options.signal });
    },
  });
  assert.equal(calls[0][0], 'submit');
  assert.equal(calls[0][1], payload);
  assert.equal(calls[1][0], 'poll');
  assert.equal(calls[1][1], 'secondary-task');
  assert.equal(result.completed, completed);
});

test('completed candidate response maps only the selected main segment to exact XML sub-segments', () => {
  const xml = `<template><tracks><track id="recording"><clip id="audio-1"><filepath /></clip></track></tracks>
    <media-asset special="true" id="interview">
      <segments><subSegments asset-id="audio-1" start="0" end="100" voiceOnly="true" /><subSegments asset-id="video-1" start="100" end="1000" voiceOnly="false" /></segments>
      <segments><subSegments asset-id="video-2" start="0" end="500" voiceOnly="false" /></segments>
      <default-asset><asset id="video-1" filepath="old-1.mp4" /><asset id="video-2" filepath="old-2.mp4" /></default-asset>
    </media-asset></template>`;
  const payload = {
    source_task_id: 'source-task',
    segment_index: 0,
    original_video_candidate_index: 1,
  };
  const response = { code: 0, data: {
    status: 'completed',
    source_task_id: 'source-task',
    segment_index: 0,
    original_video_candidate_index: 1,
    sub_segments: [
      { start: 0, end: 100, voice_only: true, media_url: 'https://example.test/audio.wav' },
      { start: 100, end: 1000, voice_only: false, media_url: 'https://example.test/video.mp4' },
    ],
  } };
  assert.deepEqual(
    buildInterviewVideoCandidateMediaPatch(xml, 'interview', response, payload, DOMParser),
    {
      mediaAssetId: 'interview',
      segmentIndex: 0,
      updates: [
        { segmentIndex: 0, subSegmentIndex: 0, assetId: 'audio-1', start: 0, end: 100,
          voiceOnly: true, mediaUrl: 'https://example.test/audio.wav' },
        { segmentIndex: 0, subSegmentIndex: 1, assetId: 'video-1', start: 100, end: 1000,
          voiceOnly: false, mediaUrl: 'https://example.test/video.mp4' },
      ],
    },
  );
  assert.throws(
    () => buildInterviewVideoCandidateMediaPatch(
      xml,
      'interview',
      { ...response, data: { ...response.data, segment_index: 1 } },
      payload,
      DOMParser,
    ),
    /当前选择不匹配/,
  );
});
