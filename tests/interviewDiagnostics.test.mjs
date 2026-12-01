import assert from 'node:assert/strict';
import test from 'node:test';

import {
  describeInterviewMediaUrl,
  summarizeInterviewMediaPatch,
  summarizeInterviewStatusResponse,
} from '../src/utils/interviewDiagnostics.js';

test('interview diagnostics remove signed URL query parameters', () => {
  assert.equal(
    describeInterviewMediaUrl('https://media.example.test/a/video.mp4?authorization=secret#part'),
    'https://media.example.test/a/video.mp4',
  );
});

test('interview status diagnostics retain segment matching information', () => {
  const summary = summarizeInterviewStatusResponse({
    code: 0,
    data: {
      status: 'completed',
      segments: [{
        original_video: [{ url: 'unused' }],
        sub_segments: [{
          start: 0,
          end: 1200,
          voice_only: false,
          media_url: 'https://media.example.test/video.mp4?token=secret',
        }],
      }],
    },
  }, 'task-1');

  assert.equal(summary.taskId, 'task-1');
  assert.equal(summary.status, 'completed');
  assert.equal(summary.segmentCount, 1);
  assert.deepEqual(summary.segments[0], {
    index: 0,
    originalVideoCount: 1,
    subSegmentCount: 1,
    subSegments: [{
      index: 0,
      start: 0,
      end: 1200,
      voiceOnly: false,
      hasMediaUrl: true,
      media: 'https://media.example.test/video.mp4',
    }],
  });
});

test('interview patch diagnostics expose target indexes without URL credentials', () => {
  assert.deepEqual(summarizeInterviewMediaPatch({
    mediaAssetId: 'interview',
    updates: [{
      segmentIndex: 1,
      subSegmentIndex: 2,
      assetId: 'asset-3',
      start: 100,
      end: 500,
      voiceOnly: true,
      durationMs: 400,
      mediaUrl: 'https://media.example.test/audio.wav?signature=secret',
    }],
  }), {
    mediaAssetId: 'interview',
    updateCount: 1,
    updates: [{
      segmentIndex: 1,
      subSegmentIndex: 2,
      assetId: 'asset-3',
      start: 100,
      end: 500,
      voiceOnly: true,
      durationMs: 400,
      media: 'https://media.example.test/audio.wav',
    }],
  });
});
