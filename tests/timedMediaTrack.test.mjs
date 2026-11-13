import assert from 'node:assert/strict';
import test from 'node:test';
import { createTimedMediaTrackPlayer } from '../src/utils/timedMediaTrack.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function fakeMedia({ playError } = {}) {
  return {
    readyState: 1,
    currentTime: 0,
    volume: 1,
    paused: true,
    src: '',
    loadCount: 0,
    pauseCount: 0,
    async play() {
      if (playError) throw playError;
      this.paused = false;
    },
    pause() {
      this.paused = true;
      this.pauseCount += 1;
    },
    load() { this.loadCount += 1; },
    removeAttribute(name) {
      if (name === 'src') this.src = '';
    },
  };
}

function harness(options = {}) {
  const frames = [];
  const cancelled = [];
  const media = [];
  const times = [];
  const playing = [];
  const errors = [];
  let now = 0;
  let volume = 0.5;
  const player = createTimedMediaTrackPlayer({
    createMedia: (clip) => {
      const item = fakeMedia(options.mediaOptions?.(clip));
      item.mediaType = clip.mediaType;
      media.push(item);
      return item;
    },
    requestFrame: (callback) => {
      frames.push(callback);
      return frames.length;
    },
    cancelFrame: (frame) => cancelled.push(frame),
    now: () => now,
    maxFallbackAttempts: options.maxFallbackAttempts,
    getFallbackSource: options.getFallbackSource,
    getVolume: () => volume,
    onTime: (time) => times.push(time),
    onPlayingChange: (value) => playing.push(value),
    onError: (error) => errors.push(error.message),
  });
  return {
    player, frames, cancelled, media, times, playing, errors,
    setNow: (value) => { now = value; },
    setVolume: (value) => { volume = value; },
  };
}

test('plays sequential audio and hidden-video clips and stops at the timeline end', async () => {
  const h = harness();
  await h.player.play({
    clips: [
      { name: '音频', mediaType: 'audio', source: 'a.wav', startTimeMs: 0, endTimeMs: 1000 },
      { name: '视频声音', mediaType: 'video', source: 'v.mp4', startTimeMs: 1000, endTimeMs: 2000 },
    ],
    durationMs: 2000,
  });
  assert.deepEqual(h.playing, [true]);
  assert.equal(h.media[0].mediaType, 'audio');
  assert.equal(h.media[0].src, 'a.wav');
  assert.equal(h.media[0].volume, 0.5);

  h.media[0].currentTime = 1;
  h.frames.shift()();
  await flush();
  assert.equal(h.media.length, 2);
  assert.equal(h.media[1].mediaType, 'video');
  assert.equal(h.media[1].src, 'v.mp4');

  h.media[1].currentTime = 1;
  h.frames.shift()();
  await flush();
  assert.equal(h.player.playing, false);
  assert.deepEqual(h.playing, [true, false]);
  assert.equal(h.times.at(-1), 2);
});

test('advances silent gaps before starting the next media clip', async () => {
  const h = harness();
  const playPromise = h.player.play({
    clips: [{ name: '稍后播放', mediaType: 'audio', source: 'later.wav', startTimeMs: 1000, endTimeMs: 2000 }],
    durationMs: 2000,
  });
  await playPromise;
  assert.equal(h.media.length, 0);

  h.setNow(500);
  h.frames.shift()();
  assert.equal(h.times.at(-1), 0.5);
  h.setNow(1000);
  h.frames.shift()();
  await flush();
  assert.equal(h.media.length, 1);
  assert.equal(h.media[0].src, 'later.wav');
});

test('syncs live volume and stopping cancels the active media and frame', async () => {
  const h = harness();
  await h.player.play({
    clips: [{ name: '音频', mediaType: 'audio', source: 'a.wav', startTimeMs: 0, endTimeMs: 1000 }],
    durationMs: 1000,
  });
  h.setVolume(0.25);
  h.player.syncVolume();
  assert.equal(h.media[0].volume, 0.25);
  h.player.stop();
  assert.equal(h.media[0].paused, true);
  assert.equal(h.media[0].src, '');
  assert.equal(h.player.playing, false);
  assert.equal(h.cancelled.length, 1);
});

test('a media play failure reports the error once and ends playback', async () => {
  const h = harness({ mediaOptions: () => ({ playError: new Error('blocked') }) });
  const result = await h.player.play({
    clips: [{ name: '失败音频', mediaType: 'audio', source: 'bad.wav', startTimeMs: 0, endTimeMs: 1000 }],
    durationMs: 1000,
  });
  assert.equal(result, false);
  assert.deepEqual(h.errors, ['失败音频播放失败：blocked']);
  assert.equal(h.player.playing, false);
  assert.deepEqual(h.playing, [true, false]);
});

test('a missing local clip retries with its BOS online source without reporting an error', async () => {
  const fallbackCalls = [];
  const h = harness({
    mediaOptions: (clip) => clip.source.startsWith('asset://')
      ? { playError: new Error('local file missing') }
      : {},
    getFallbackSource: async (clip, context) => {
      fallbackCalls.push({ source: clip.source, attempt: context.attempt });
      return 'https://bos.example.test/interview.mp4?authorization=fresh';
    },
  });
  const result = await h.player.play({
    clips: [{
      name: '采访视频',
      mediaType: 'video',
      source: 'asset:///missing/DN001.mp4',
      filepath: '/aicut/template/100/assets/DN001.mp4',
      startTimeMs: 0,
      endTimeMs: 1000,
    }],
    durationMs: 1000,
  });
  assert.equal(result, true);
  assert.equal(h.media.length, 2);
  assert.equal(h.media[1].src, 'https://bos.example.test/interview.mp4?authorization=fresh');
  assert.deepEqual(fallbackCalls, [{ source: 'asset:///missing/DN001.mp4', attempt: 0 }]);
  assert.deepEqual(h.errors, []);
  assert.equal(h.player.playing, true);
});

test('BOS fallback retries are bounded when every source fails', async () => {
  const attempts = [];
  const h = harness({
    maxFallbackAttempts: 2,
    mediaOptions: () => ({ playError: new Error('unavailable') }),
    getFallbackSource: async (_clip, { attempt }) => {
      attempts.push(attempt);
      return `https://bos.example.test/retry-${attempt}.mp4`;
    },
  });
  const result = await h.player.play({
    clips: [{ name: '采访视频', source: 'asset:///missing.mp4', startTimeMs: 0, endTimeMs: 1000 }],
    durationMs: 1000,
  });
  assert.equal(result, false);
  assert.deepEqual(attempts, [0, 1]);
  assert.equal(h.media.length, 3);
  assert.equal(h.errors.length, 1);
  assert.equal(h.player.playing, false);
});
