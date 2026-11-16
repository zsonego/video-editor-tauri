import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import {
  createTauriInvocation, projectRoot, resolveDeploymentBrand,
} from '../scripts/deploy-branding.mjs';

const originalTarget = process.env.VITE_DEPLOY_TARGET;
delete process.env.VITE_DEPLOY_TARGET;
after(() => {
  if (originalTarget === undefined) delete process.env.VITE_DEPLOY_TARGET;
  else process.env.VITE_DEPLOY_TARGET = originalTarget;
});

function fixture(files = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'aicut-brand-test-'));
  for (const [name, content] of Object.entries(files)) {
    const path = join(rootDir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return { rootDir, cleanup: () => rmSync(rootDir, { recursive: true, force: true }) };
}

function configOf(invocation) {
  const index = invocation.args.lastIndexOf('--config');
  assert.notEqual(index, -1);
  return JSON.parse(invocation.args[index + 1]);
}

test('deployment mapping matches frontend normalization and defaults to aicut', () => {
  const files = fixture();
  try {
    for (const [value, expectedTarget, expectedName] of [
      [undefined, 'aicut', '艾咔'], ['', 'aicut', '艾咔'],
      ['aicut', 'aicut', '艾咔'], ['custom', 'custom', '视频编辑系统'],
      [' CUSTOM ', 'custom', '视频编辑系统'], ['unknown', 'aicut', '艾咔'],
    ]) {
      assert.deepEqual(resolveDeploymentBrand({
        rootDir: files.rootDir, env: { VITE_DEPLOY_TARGET: value },
      }), { deployTarget: expectedTarget, productName: expectedName });
    }
  } finally { files.cleanup(); }
});

test('development and production use their own Vite env files and local overrides', () => {
  const files = fixture({
    '.env': 'VITE_DEPLOY_TARGET=aicut\n',
    '.env.local': 'VITE_DEPLOY_TARGET=custom\n',
    '.env.development': 'VITE_DEPLOY_TARGET=aicut\n',
    '.env.production': 'VITE_DEPLOY_TARGET=custom\n',
    '.env.production.local': 'VITE_DEPLOY_TARGET=aicut\n',
  });
  try {
    const options = { rootDir: files.rootDir, env: {} };
    assert.equal(resolveDeploymentBrand({ ...options, mode: 'development' }).productName, '艾咔');
    assert.equal(resolveDeploymentBrand({ ...options, mode: 'production' }).productName, '艾咔');
    rmSync(join(files.rootDir, '.env.production.local'));
    assert.equal(resolveDeploymentBrand({ ...options, mode: 'production' }).productName, '视频编辑系统');
    assert.equal(resolveDeploymentBrand({
      ...options, mode: 'production', env: { VITE_DEPLOY_TARGET: 'aicut' },
    }).productName, '艾咔');
  } finally { files.cleanup(); }
});

test('Vite variable expansion and real shell overrides select the same native and frontend brand', () => {
  const files = fixture({
    '.env.development': 'BRAND=custom\nVITE_DEPLOY_TARGET=${BRAND}\n',
  });
  try {
    assert.equal(resolveDeploymentBrand({ rootDir: files.rootDir, mode: 'development' }).productName, '视频编辑系统');
    process.env.VITE_DEPLOY_TARGET = 'aicut';
    assert.equal(resolveDeploymentBrand({ rootDir: files.rootDir, mode: 'development' }).productName, '艾咔');
  } finally {
    delete process.env.VITE_DEPLOY_TARGET;
    files.cleanup();
  }
});

test('macOS start/build/bundle apply the name after existing overlays without replacing window or signing config', () => {
  const files = fixture({
    '.env.development': 'VITE_DEPLOY_TARGET=custom\nUNRELATED_SECRET=test-only\n',
    '.env.production': 'VITE_DEPLOY_TARGET=aicut\n',
  });
  try {
    for (const command of ['dev', 'build', 'bundle']) {
      const args = [command, '--config', 'one.json', '--config=two.json', '--verbose'];
      const invocation = createTauriInvocation(args, { platform: 'darwin', rootDir: files.rootDir, env: {} });
      const name = command === 'dev' ? '视频编辑系统' : '艾咔';
      assert.deepEqual(invocation.args.slice(0, args.length), args);
      assert.deepEqual(configOf(invocation), {
        productName: name, bundle: { macOS: { bundleName: name } },
      });
      assert.deepEqual(invocation.envOverrides, {
        VITE_DEPLOY_TARGET: command === 'dev' ? 'custom' : 'aicut',
      });
      assert.equal(JSON.stringify(invocation).includes('UNRELATED_SECRET'), false);
    }
  } finally { files.cleanup(); }
});

test('the final config is inserted before forwarded app arguments, and debug builds still use production env', () => {
  const files = fixture({
    '.env.development': 'VITE_DEPLOY_TARGET=custom\n',
    '.env.production': 'VITE_DEPLOY_TARGET=aicut\n',
  });
  try {
    const options = { platform: 'darwin', rootDir: files.rootDir, env: {} };
    const invocation = createTauriInvocation(['dev', '--', '--config', 'app-only.json'], options);
    assert.equal(JSON.parse(invocation.args[2]).productName, '视频编辑系统');
    assert.deepEqual(invocation.args.slice(3), ['--', '--config', 'app-only.json']);
    assert.equal(configOf(createTauriInvocation(['build', '--debug'], options)).productName, '艾咔');
    assert.equal(configOf(createTauriInvocation(['dev', '--release'], options)).productName, '视频编辑系统');
  } finally { files.cleanup(); }
});

test('Windows uses the same product name as macOS and clears the native title for custom deployments', () => {
  const baseWindow = {
    title: '艾咔', hiddenTitle: true, width: 1280, height: 850, center: true,
  };
  const files = fixture({
    '.env.development': 'VITE_DEPLOY_TARGET=custom\n',
    '.env.production': 'VITE_DEPLOY_TARGET=custom\n',
    'src-tauri/tauri.conf.json': JSON.stringify({
      productName: '艾咔', app: { windows: [baseWindow] },
    }),
  });
  try {
    for (const command of ['dev', 'build', 'bundle']) {
      const invocation = createTauriInvocation([command], {
        platform: 'win32', rootDir: files.rootDir, env: {},
      });
      assert.deepEqual(configOf(invocation), {
        productName: '视频编辑系统',
        app: { windows: [{ ...baseWindow, title: '' }] },
      });
      assert.deepEqual(invocation.envOverrides, { VITE_DEPLOY_TARGET: 'custom' });
    }

    const aicut = createTauriInvocation(['build'], {
      platform: 'win32',
      rootDir: files.rootDir,
      env: { VITE_DEPLOY_TARGET: 'aicut' },
    });
    assert.equal(configOf(aicut).productName, '艾咔');
    assert.equal(configOf(aicut).app.windows[0].title, '艾咔');
  } finally { files.cleanup(); }
});

test('Linux and icon/info commands remain untouched', () => {
  const args = ['build', '--config', 'src-tauri/tauri.windows.conf.json'];
  assert.deepEqual(createTauriInvocation(args, { platform: 'linux' }), { args, envOverrides: {} });
  for (const args of [[], ['icon', './app-icon.png'], ['info'], ['--version'], ['--help']]) {
    assert.deepEqual(createTauriInvocation(args, { platform: 'darwin' }), { args, envOverrides: {} });
  }
});

test('explicit target triples take precedence over the host without reading forwarded app flags', () => {
  const files = fixture({ '.env.production': 'VITE_DEPLOY_TARGET=custom\n' });
  try {
    const options = { platform: 'darwin', rootDir: files.rootDir, env: {} };
    for (const args of [
      ['build', '--target=aarch64-unknown-linux-gnu'],
      ['dev', '-t', 'aarch64-apple-ios'],
    ]) {
      assert.deepEqual(createTauriInvocation(args, options), { args, envOverrides: {} });
    }
    for (const args of [
      ['build', '--target', 'x86_64-pc-windows-msvc'],
      ['build', '-tx86_64-pc-windows-msvc'],
      ['build', '-t=x86_64-pc-windows-msvc'],
    ]) {
      const invocation = createTauriInvocation(args, options);
      assert.equal(configOf(invocation).productName, '视频编辑系统');
      assert.equal(configOf(invocation).app.windows[0].title, '');
      assert.deepEqual(invocation.envOverrides, { VITE_DEPLOY_TARGET: 'custom' });
    }
    assert.equal(configOf(createTauriInvocation([
      'build', '--target=aarch64-apple-darwin',
    ], { ...options, platform: 'linux' })).productName, '视频编辑系统');
    const forwarded = createTauriInvocation(['dev', '--', '--target', 'app-only'], options);
    assert.deepEqual(forwarded.args.slice(3), ['--', '--target', 'app-only']);
  } finally { files.cleanup(); }
});

test('desktop npm entrypoints use the shared branding wrapper and MAS packaging resolves the same production name', () => {
  const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
  for (const command of [
    'tauri', 'start', 'start:local', 'build:dmg', 'build:mas:app', 'build:win', 'build:win:local',
  ]) {
    assert.match(pkg.scripts[command], /^node scripts\/tauri-with-brand\.mjs(?: |$)/);
  }
  assert.match(pkg.scripts['build:mas:pkg'], /npm run build:mas:app/);
  const packager = readFileSync(join(projectRoot, 'scripts/package-mas-pkg.mjs'), 'utf8');
  assert.match(packager, /resolveDeploymentBrand\(\{ mode: 'production', rootDir \}\)\.productName/);
  assert.match(packager, /process\.env\.TAURI_MAS_PRODUCT_NAME/);
});

test('the macOS title is hidden without removing decorations or changing app identity, and localizations no longer force the old name', () => {
  const config = JSON.parse(readFileSync(join(projectRoot, 'src-tauri/tauri.conf.json'), 'utf8'));
  assert.equal(config.app.windows[0].hiddenTitle, true);
  assert.notEqual(config.app.windows[0].decorations, false);
  assert.equal(config.identifier, 'com.loogear.aicut');
  assert.equal(config.productName, '艾咔');
  const localizations = join(projectRoot, 'src-tauri/infoplist');
  for (const name of readdirSync(localizations)) {
    const strings = readFileSync(join(localizations, name, 'InfoPlist.strings'), 'utf8');
    assert.doesNotMatch(strings, /"CFBundle(?:DisplayName|Name)"\s*=/);
  }
  const native = readFileSync(join(projectRoot, 'src-tauri/src/lib.rs'), 'utf8');
  assert.match(native, /let app_name = package_info\.name\.clone\(\);/);
  assert.match(native, /PredefinedMenuItem::quit/);
});
