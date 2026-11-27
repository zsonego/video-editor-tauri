import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getNarrationClipStyle,
  getNarrationDropdownLayout,
  parseNarrationScenePlanResponse,
} from '../src/utils/narrationScenePlan.js';

test('menu bottom stays against the clip even when the list is short', () => {
  const { style, textOnLeft } = getNarrationDropdownLayout(
    { left: 600, top: 720, bottom: 744 }, 1280, 800,
  );
  assert.equal(style.bottom, '84px');
  assert.equal(style.top, undefined);
  assert.equal(style.left, '600px');
  assert.equal(textOnLeft, false);
});

test('near the right edge only the menu width affects its placement', () => {
  const { style, textOnLeft } = getNarrationDropdownLayout(
    { left: 1050, top: 720, bottom: 744 }, 1280, 800,
  );
  assert.equal(style.left, '1050px');
  assert.equal(textOnLeft, true);
  const farRight = getNarrationDropdownLayout(
    { left: 1180, top: 720, bottom: 744 }, 1280, 800,
  );
  assert.equal(farRight.style.left, '1088px');
});

test('menu opens below a clip near the top of the viewport', () => {
  const { style } = getNarrationDropdownLayout(
    { left: 20, top: 28, bottom: 52 }, 1280, 160,
  );
  assert.equal(style.top, '56px');
  assert.equal(style.bottom, undefined);
  assert.equal(style['--audio-dropdown-max-height'], '96px');
});

const responseFor = (optionList, type = 1) => ({
  code: 0,
  data: [{ data: JSON.stringify({ type, optionList }) }],
});

test('empty results stay pending; an empty optionList is a completed plan', () => {
  assert.equal(parseNarrationScenePlanResponse({ code: 0, data: [] }), null);
  assert.deepEqual(parseNarrationScenePlanResponse(responseFor([])), {
    type: 1, clips: [],
  });
});

test('only the first record is decoded and all ordered audio choices are retained', () => {
  const response = responseFor([{
    startTime: '79520', endTime: '99680',
    originalAudio: [
      { audio_url: 'https://audio.example/generated.wav', audio_text: '同一句字幕' },
      { audio_url: 'https://audio.example/original.wav', audio_text: '同一句字幕' },
    ],
  }]);
  response.data.push({ data: 'invalid second record, must not be parsed' });
  const plan = parseNarrationScenePlanResponse(response);
  assert.equal(plan.type, 1);
  assert.equal(plan.clips.length, 1);
  const clip = plan.clips[0];
  assert.equal(clip.startTimeMs, 79520);
  assert.equal(clip.endTimeMs, 99680);
  assert.equal(clip.options.length, 2);
  assert.notEqual(clip.options[0].id, clip.options[1].id);
  assert.equal(clip.options[0].audioUrl, 'https://audio.example/generated.wav');
  assert.equal(clip.options[0].audioText, '同一句字幕');
});

test('clips are positioned in milliseconds against the full template duration', () => {
  const plan = parseNarrationScenePlanResponse(responseFor([
    { startTime: '79520', endTime: '99680', originalAudio: [] },
    { startTime: '128880', endTime: '152000', originalAudio: [] },
  ]));
  const style = getNarrationClipStyle(plan.clips[0], 177480);
  assert.ok(Math.abs(parseFloat(style.left) - 44.80504845616408) < 1e-9);
  assert.ok(Math.abs(parseFloat(style.width) - (20160 / 177480) * 100) < 1e-9);
  const later = getNarrationClipStyle(plan.clips[1], 177480);
  assert.ok(parseFloat(later.left) > parseFloat(style.left) + parseFloat(style.width));
});

test('clips stay within template bounds; unknown template duration yields no NaN', () => {
  assert.deepEqual(getNarrationClipStyle({ startTimeMs: 900, endTimeMs: 1500 }, 1000), {
    left: '90%', width: '10%',
  });
  assert.deepEqual(getNarrationClipStyle({ startTimeMs: 1500, endTimeMs: 1800 }, 1000), {
    left: '100%', width: '0%',
  });
  assert.deepEqual(getNarrationClipStyle({ startTimeMs: 0, endTimeMs: 1000 }, 0), {
    left: '0%', width: '0%',
  });
});

test('invalid intervals are skipped without removing valid siblings or zero starts', () => {
  const plan = parseNarrationScenePlanResponse(responseFor([
    { startTime: '0', endTime: '1000' },
    { startTime: '1000', endTime: '1000' },
    { startTime: '-1', endTime: '1000' },
    { startTime: 'bad', endTime: '1000' },
    { startTime: ' ', endTime: '1000' },
    { startTime: null, endTime: '1000' },
  ]));
  assert.equal(plan.clips.length, 1);
  assert.equal(plan.clips[0].startTimeMs, 0);
  assert.deepEqual(plan.clips[0].options, []);
});

test('business errors and malformed JSON do not become successful empty plans', () => {
  assert.throws(() => parseNarrationScenePlanResponse({ code: 401, data: [] }));
  assert.throws(() => parseNarrationScenePlanResponse({ code: 0, data: {} }));
  assert.throws(() => parseNarrationScenePlanResponse({ data: [{ data: '{' }] }));
  assert.throws(() => parseNarrationScenePlanResponse({ data: [{ data: '{"type":1}' }] }));
});
