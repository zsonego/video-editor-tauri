import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_VIDEO_EXPORT_OPTION,
  orientVideoExportResolution,
  parseVideoExportDictionary,
} from '../src/utils/videoExportOptions.js';

const example = JSON.parse(readFileSync(new URL('../result.json', import.meta.url), 'utf8'));

test('parses resolution labels, dict codes and comma-separated decimal Mbps values', () => {
  const parsed = parseVideoExportDictionary(example);
  assert.deepEqual(
    parsed.options.map(({ code, label, resolution }) => ({ code, label, resolution })),
    [
      { code: '412', label: '4K', resolution: '3840*2160' },
      { code: '413', label: '2K', resolution: '2560*1440' },
      { code: '414', label: '1080P', resolution: '1920*1080' },
    ],
  );
  assert.deepEqual(parsed.options[0].bitrates.map((item) => item.bps), [35_000_000, 20_000_000, 10_000_000]);
  assert.deepEqual(parsed.options[1].bitrates.map((item) => item.bps), [16_000_000, 10_000_000, 6_500_000]);
  assert.deepEqual(parsed.options[2].bitrates.map((item) => item.bps), [8_000_000, 5_000_000, 2_500_000]);
  assert.equal(parsed.defaultResolution.label, '1080P');
  assert.equal(parsed.defaultBitrate.bps, 5_000_000);
});

test('uses the middle 1080P bitrate from the response and falls back to 1080P/8Mbps', () => {
  assert.equal(DEFAULT_VIDEO_EXPORT_OPTION.resolution, '1920*1080');
  assert.equal(DEFAULT_VIDEO_EXPORT_OPTION.bitrates[0].bps, 8_000_000);
  assert.throws(() => parseVideoExportDictionary({ code: 1, msg: 'failed' }), /failed/);
  assert.throws(() => parseVideoExportDictionary({ code: 0, data: [] }), /1080P/);
  const parsed = parseVideoExportDictionary({ code: 0, data: [{
    dictCode: 1, dictSort: 1, dictLabel: '1080P', dictValue: '8,2.5', status: '0',
  }] });
  assert.equal(parsed.defaultBitrate.bps, 2_500_000);
});

test('orients the selected export resolution to match portrait templates', () => {
  assert.equal(
    orientVideoExportResolution('1920*1080', '1080*1920'),
    '1080*1920',
  );
  assert.equal(
    orientVideoExportResolution('2560*1440', { width: 1080, height: 1920 }),
    '1440*2560',
  );
  assert.equal(
    orientVideoExportResolution('3840*2160', '1080×1920'),
    '2160*3840',
  );
  assert.equal(
    orientVideoExportResolution('1920*1080', '1920*1080'),
    '1920*1080',
  );
});
