import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getProjectWorkspaceErrorMessage,
  isProjectWorkspaceMissingError,
} from '../src/utils/projectWorkspace.js';

test('missing local project errors are recognized from Tauri strings and Error objects', () => {
  for (const error of [
    '本地工程目录不存在',
    new Error('本地工程缺少 template.xml 或 projectFile.xml'),
    'No such file or directory (os error 2)',
    new Error('系统找不到指定的路径'),
  ]) {
    assert.equal(isProjectWorkspaceMissingError(error), true);
  }
});

test('other project opening failures remain errors', () => {
  for (const error of [
    new Error('工程 XML 解析失败'),
    '网络请求失败',
    null,
  ]) {
    assert.equal(isProjectWorkspaceMissingError(error), false);
  }
});

test('workspace error messages preserve string rejections from Tauri', () => {
  assert.equal(getProjectWorkspaceErrorMessage('文件被占用'), '文件被占用');
  assert.equal(getProjectWorkspaceErrorMessage(new Error('读取失败')), '读取失败');
});
