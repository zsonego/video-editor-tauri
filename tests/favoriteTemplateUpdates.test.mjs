import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acknowledgeFavoriteTemplateUpdates,
  collectFavoriteTemplateUpdates,
  formatFavoriteTemplateUpdateMessage,
  isTemplateVersionOutdated,
} from '../src/utils/favoriteTemplateUpdates.js';

const templates = [
  {
    templateId: 64,
    title: '如果时光',
    templateVersion: '1.0',
    latestTemplateVersion: '2.0',
  },
  {
    templateId: 71,
    title: '生生不息模板',
    templateVersion: '1.0',
    latestTemplateVersion: '1.0',
  },
];

test('template version update requires two non-empty different versions', () => {
  assert.equal(isTemplateVersionOutdated('1.0', '2.0'), true);
  assert.equal(isTemplateVersionOutdated('1.0', '1.0'), false);
  assert.equal(isTemplateVersionOutdated('', '2.0'), false);
  assert.equal(isTemplateVersionOutdated('1.0', null), false);
});

test('favorites whose current and latest versions differ are reported', () => {
  const updates = collectFavoriteTemplateUpdates(templates, {});
  assert.deepEqual(updates, [
    {
      templateId: '64',
      name: '如果时光模板',
      templateVersion: '1.0',
      latestTemplateVersion: '2.0',
      noticeVersion: '1.0=>2.0',
    },
  ]);
  assert.equal(formatFavoriteTemplateUpdateMessage(updates), '如果时光模板已更新');
});

test('acknowledgement suppresses the same version pair but changed data is shown again', () => {
  const first = collectFavoriteTemplateUpdates(templates);
  const acknowledged = acknowledgeFavoriteTemplateUpdates({}, first);
  assert.deepEqual(acknowledged, { 64: '1.0=>2.0' });
  assert.deepEqual(collectFavoriteTemplateUpdates(templates, acknowledged), []);

  const nextTemplates = [{ ...templates[0], latestTemplateVersion: '3.0' }];
  assert.equal(
    collectFavoriteTemplateUpdates(nextTemplates, acknowledged)[0].noticeVersion,
    '1.0=>3.0',
  );
});

test('multiple changed templates use slash-separated names and duplicate IDs are ignored', () => {
  const updates = collectFavoriteTemplateUpdates(
    [
      templates[0],
      { ...templates[0], title: '重复项' },
      {
        ...templates[1],
        latestTemplateVersion: '2.0',
      },
    ],
  );
  assert.equal(
    formatFavoriteTemplateUpdateMessage(updates),
    '如果时光模板/生生不息模板已更新',
  );
});
