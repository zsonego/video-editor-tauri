import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  buildNarrationTimelineFromRecording,
  createProjectAudioWriter,
  getNarrationExpectedTimeMs,
  mergeProjectAudioPatches,
  normalizeAudioVolume,
  parseProjectAudioTracks,
  restoreNarrationAudio,
} from '../src/utils/projectAudio.js';

// Fabric already includes jsdom for its Node runtime; no extra production dependency.
const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const Parser = new JSDOM('').window.DOMParser;

test('parses real xmeml wrapper, one background and millisecond narration with volumn', () => {
  const tracks = parseProjectAudioTracks(`<?xml version="1.0"?><xmeml><template><tracks>
    <track id="bg"><filepath>not-background.mp4</filepath></track>
    <track id="audio-bg" z-index="3" volumn="0"><filepath>/project/media/bg.mp3</filepath></track>
    <track id="recording" z-index="4" volumn="75">
      <clip starttime="79520" endtime="99680" volumn="25" data-audio-option="b"><filepath>https://example.test/b.mp3?a=1&amp;b=2</filepath></clip>
      <ducking depth="0.5" mode="1" />
    </track>
  </tracks></template></xmeml>`, Parser);
  assert.equal(tracks.background.filepath, '/project/media/bg.mp3');
  assert.equal(tracks.background.volume, 0);
  assert.equal(tracks.recording.volume, 75);
  assert.deepEqual(tracks.recording.clips, [{ xmlIndex: 0, startTimeMs: 79520, endTimeMs: 99680, volume: 25, filepath: 'https://example.test/b.mp3?a=1&b=2', optionId: 'b' }]);
});

test('rebuilds persisted narration timeline clips and ignores empty placeholders', () => {
  const clips = buildNarrationTimelineFromRecording({ clips: [
    {
      xmlIndex: 0,
      narration: '第一段旁白',
      startTimeMs: 1000,
      endTimeMs: 3000,
      volume: 35,
      filepath: '/project/media/voice-1.mp3',
      optionId: 'option-a',
    },
    {
      xmlIndex: 1,
      startTimeMs: 4000,
      endTimeMs: 6000,
      volume: 80,
      filepath: '',
    },
    {
      xmlIndex: 2,
      startTimeMs: 7000,
      endTimeMs: 9000,
      volume: 0,
      filepath: '/project/media/voice-3.wav',
    },
  ] });

  assert.equal(clips.length, 2);
  assert.deepEqual(clips[0], {
    id: 'narration-clip-0',
    name: '第一段旁白',
    startTimeMs: 1000,
    endTimeMs: 3000,
    volume: 35,
    filepath: '/project/media/voice-1.mp3',
    xmlIndex: 0,
    selectable: false,
    selectedOptionId: 'option-a',
    options: [{
      id: 'option-a',
      label: '第一段旁白',
      audioText: '第一段旁白',
      audioUrl: '/project/media/voice-1.mp3',
    }],
  });
  assert.equal(clips[1].id, 'narration-clip-2');
  assert.equal(clips[1].name, '旁白 3');
  assert.equal(clips[1].volume, 0);
  assert.equal(clips[1].selectedOptionId, 'narration-clip-2-saved');
});

test('no audio-bg means no background; unrelated and commented tracks are ignored', () => {
  const tracks = parseProjectAudioTracks(`<template><tracks><!-- <track id="audio-bg" /> --><track id="bg" /></tracks><other><track id="audio-bg" /></other></template>`, Parser);
  assert.equal(tracks.background, null);
  assert.equal(tracks.recording, null);
  assert.deepEqual(parseProjectAudioTracks('<template><tracks></template>', Parser), { background: null, recording: null });
  assert.equal(parseProjectAudioTracks('<template><tracks><track id="audio-bg" /></tracks></template>', Parser).background.volume, 100);
});

test('volumes retain mute, default missing values and clamp invalid ranges', () => {
  assert.equal(normalizeAudioVolume('0'), 0);
  assert.equal(normalizeAudioVolume(null), 100);
  assert.equal(normalizeAudioVolume(''), 100);
  assert.equal(normalizeAudioVolume('35'), 35);
  assert.equal(normalizeAudioVolume(200), 100);
  assert.equal(normalizeAudioVolume(-5), 0);
  assert.equal(normalizeAudioVolume(NaN), 100);
});

test('expectTime sums every recording clip duration in milliseconds', () => {
  const xml = `<xmeml><template><video><duration>177480</duration></video><tracks>
    <track id="audio-bg"><clip starttime="0" endtime="177480" /></track>
    <track id="recording" z-index="4">
      <clip starttime="0" endtime="11000" />
      <clip starttime="11000" endtime="21000" />
      <ducking depth="0.5" mode="1" />
    </track>
  </tracks></template></xmeml>`;
  assert.equal(getNarrationExpectedTimeMs(xml, Parser), 21000);
});

test('expectTime excludes gaps and counts overlapping clips separately', () => {
  const xml = `<template><tracks><track id="recording" z-index="4">
    <clip starttime="5000" endtime="8000" />
    <clip starttime="20000" endtime="24000" />
    <clip starttime="22000" endtime="25000" />
  </track></tracks></template>`;
  assert.equal(getNarrationExpectedTimeMs(xml, Parser), 10000);
});

test('expectTime ignores invalid intervals and returns zero without recording clips', () => {
  const xml = `<template><tracks><track id="recording">
    <clip starttime="0" endtime="1500" />
    <clip endtime="9999" />
    <clip starttime=" " endtime="9999" />
    <clip starttime="invalid" endtime="9999" />
    <clip starttime="0" endtime="Infinity" />
    <clip starttime="-5" endtime="9999" />
    <clip starttime="10" endtime="10" />
    <clip starttime="11" endtime="10" />
  </track></tracks></template>`;
  assert.equal(getNarrationExpectedTimeMs(xml, Parser), 1500);
  for (const content of ['', '<template />', '<template><tracks><track id="recording" /></tracks></template>', '<template><tracks></template>']) {
    assert.equal(getNarrationExpectedTimeMs(content, Parser), 0);
  }
});

const plan = { type: '4', clips: [{ id: 'clip-0', startTimeMs: 5000, endTimeMs: 8000, options: [
  { id: 'a', audioUrl: 'https://example.test/a.mp3' },
  { id: 'b', audioUrl: 'https://example.test/b.mp3' },
] }] };

test('new narration defaults to first choice; saved downloaded choice and volume survive re-open', () => {
  const [initial] = restoreNarrationAudio(plan, null);
  assert.equal(initial.selectable, true);
  assert.equal(initial.options.length, 2);
  assert.equal(initial.selectedOptionId, 'a');
  assert.equal(initial.filepath, 'https://example.test/a.mp3');
  const [restored] = restoreNarrationAudio(plan, { clips: [{ startTimeMs: 5000, endTimeMs: 8000, optionId: 'b', filepath: '/project/media/b.mp3', volume: 0 }] });
  assert.equal(restored.selectedOptionId, 'b');
  assert.equal(restored.filepath, '/project/media/b.mp3');
  assert.equal(restored.volume, 0);
  const [changed] = restoreNarrationAudio(plan, { clips: [{ startTimeMs: 0, endTimeMs: 1000, optionId: 'b', filepath: '/old.mp3', volume: 20 }] });
  assert.equal(changed.selectedOptionId, 'a');
  assert.equal(changed.volume, 100);
});

test('fixed narration types select the first audio even when an older selection was saved', () => {
  const saved = { clips: [{
    startTimeMs: 5000, endTimeMs: 8000, optionId: 'b',
    filepath: '/project/media/b.mp3', volume: 25,
  }] };
  for (const type of [1, 2, 3]) {
    const [clip] = restoreNarrationAudio({ ...plan, type }, saved);
    assert.equal(clip.selectable, false);
    assert.equal(clip.selectedOptionId, 'a');
    assert.equal(clip.filepath, 'https://example.test/a.mp3');
    assert.equal(clip.volume, 25);
  }
  saved.clips[0].optionId = 'a';
  saved.clips[0].filepath = '/project/media/a.mp3';
  const [restored] = restoreNarrationAudio({ ...plan, type: 1 }, saved);
  assert.equal(restored.filepath, '/project/media/a.mp3');
});

const interval = { index: 0, startTimeMs: 5000, endTimeMs: 8000 };
test('rapid clip selection and volume changes merge without overwriting paths', () => {
  const merged = mergeProjectAudioPatches(
    {
      clipUpdates: [{ ...interval, filepath: 'https://example.test/b.mp3', optionId: 'b' }],
      interviewSegmentUpdates: [{ mediaAssetId: 'interview', segmentIndex: 0, volume: 35 }],
    },
    {
      recordingVolume: 50,
      clipUpdates: [{ ...interval, volume: 23 }],
      interviewSegmentUpdates: [
        { mediaAssetId: 'interview', segmentIndex: 0, volume: 42 },
        { mediaAssetId: 'interview', segmentIndex: 1, volume: 70 },
      ],
    },
  );
  assert.equal(merged.recordingVolume, 50);
  assert.deepEqual(merged.clipUpdates, [{ ...interval, filepath: 'https://example.test/b.mp3', optionId: 'b', volume: 23 }]);
  assert.deepEqual(merged.interviewSegmentUpdates, [
    { mediaAssetId: 'interview', segmentIndex: 0, volume: 42 },
    { mediaAssetId: 'interview', segmentIndex: 1, volume: 70 },
  ]);
  const folded = mergeProjectAudioPatches({ clips: [{ startTimeMs: 5000, endTimeMs: 8000, filepath: 'a.mp3', volume: 100 }] }, merged);
  assert.equal(folded.clips[0].filepath, 'https://example.test/b.mp3');
  assert.equal(folded.clips[0].volume, 23);
  assert.deepEqual(folded.clipUpdates, []);
  const replaced = mergeProjectAudioPatches(merged, { clips: [] });
  assert.deepEqual(replaced.clips, []);
  assert.deepEqual(replaced.clipUpdates, []);
});

test('queued writes capture project directory and flush before returning', async () => {
  const calls = [];
  const writer = createProjectAudioWriter({ save: async (...args) => { calls.push(args); return '<xml/>'; }, delay: 10000 });
  writer.queue('/project/one', { backgroundVolume: 0 });
  writer.queue('/project/one', { recordingVolume: 75 });
  writer.queue('/project/two', { backgroundVolume: 90 });
  await writer.flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], '/project/one');
  assert.equal(calls[0][1].backgroundVolume, 0);
  assert.equal(calls[0][1].recordingVolume, 75);
  assert.equal(calls[1][0], '/project/two');
});

test('failed saves reject flush and retain the patch for retry', async () => {
  let attempts = 0;
  let saved;
  const writer = createProjectAudioWriter({ save: async (_dir, patch) => {
    if (++attempts === 1) throw new Error('disk error');
    saved = patch;
  }, delay: 10000 });
  writer.queue('/project/one', { backgroundVolume: 30 });
  await assert.rejects(writer.flush(), /disk error/);
  writer.queue('/project/one', { recordingVolume: 0 });
  await writer.flush();
  assert.equal(saved.backgroundVolume, 30);
  assert.equal(saved.recordingVolume, 0);
});

test('edits made during an in-flight save are drained in order', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const writer = createProjectAudioWriter({ save: async (_dir, patch) => { calls.push(patch); if (calls.length === 1) await gate; }, delay: 10000 });
  writer.queue('/project/one', { backgroundVolume: 10 });
  const flushing = writer.flush();
  writer.queue('/project/one', { backgroundVolume: 20 });
  release();
  await flushing;
  await writer.flush(); // Clear any pending debounce timer.
  assert.deepEqual(calls.map((patch) => patch.backgroundVolume), [10, 20]);
});
