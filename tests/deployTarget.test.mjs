import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  normalizeDeployTarget,
  resolveDeployTitle,
} from '../src/config/deployTarget.js';

test('custom deployments use an empty native and document title', () => {
  assert.equal(normalizeDeployTarget(' CUSTOM '), 'custom');
  assert.equal(normalizeDeployTarget('unknown'), 'aicut');
  assert.equal(resolveDeployTitle('艾咔', 'custom'), '');
  assert.equal(resolveDeployTitle('登录 - 艾咔', 'aicut'), '登录 - 艾咔');
});

test('the app applies the deployment title to the native Tauri window', () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /getCurrentWindow\(\)\.setTitle\(NATIVE_WINDOW_TITLE\)/);
});
