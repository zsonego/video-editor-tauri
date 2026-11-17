#!/usr/bin/env node
/**
 * macOS 更新包一键构建脚本
 *
 * 用法：
 *   pnpm release:mac 1.6.9                    # 接口/endpoint 跟随 .env.production 与 tauri.conf.json
 *   pnpm release:mac 1.6.9 --local            # 本地联调（接口指向 192.168.0.245:8080，endpoint 用 tauri.local.conf.json）
 *   pnpm release:mac 1.6.9 --api-base=<url>   # 只覆盖前端接口地址
 *   pnpm release:mac 1.6.9 --brand=aicut      # 覆盖品牌（aicut=艾咔 / custom=视频编辑系统）
 *   pnpm release:mac 1.6.9 --local --dry-run  # 只打印将要执行的动作，不改文件
 *
 * 品牌与 App 名由 scripts/tauri-with-brand.mjs 按 VITE_DEPLOY_TARGET 决定：
 *   aicut  → 艾咔.app
 *   custom → 视频编辑系统.app
 * 归档时统一改名成 aicut*，不影响签名校验。
 *
 * 流程：
 *   1. 同步 package.json / src-tauri/Cargo.toml / src-tauri/tauri.conf.json 的版本号
 *   2. 准备 macOS 动态库 → tauri build（app + dmg，带 updater 签名）
 *   3. 校验 Info.plist 版本与 codesign
 *   4. 按 aicut 前缀归档到 ~/Desktop/aicut-release/<版本>/
 *   5. 打印 sha256
 *
 * 签名私钥/密码来源（按优先级）：
 *   TAURI_SIGNING_PRIVATE_KEY / TAURI_SIGNING_PRIVATE_KEY_PASSWORD 环境变量
 *   <仓库根目录>/.aicut-release.env（已被 .gitignore 忽略）
 *   <仓库根目录>/aicut-updater.key（仅私钥路径有默认值，密码必须显式提供）
 *
 * 构建失败会自动把版本号文件（含 Cargo.lock）恢复原样。
 */

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDeploymentBrand } from './deploy-branding.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rawArgs = process.argv.slice(2);
const options = new Map();
const positional = [];
for (const arg of rawArgs) {
  if (!arg.startsWith('--')) {
    positional.push(arg);
    continue;
  }
  const [key, ...rest] = arg.slice(2).split('=');
  options.set(key, rest.length ? rest.join('=') : true);
}
const version = (positional[0] || '').trim();

const isLocal = options.has('local');
const isDryRun = options.has('dry-run');
const brandOption = options.get('brand');
const apiBaseOption = options.get('api-base');

const LOCAL_API_BASE_URL = 'http://192.168.0.245:8080';
const LOCAL_UPDATER_CONFIG = 'src-tauri/tauri.local.conf.json';
const TARGET = 'aarch64-apple-darwin';

const VERSION_FILES = [
  {
    path: join(rootDir, 'package.json'),
    pattern: /("version"\s*:\s*")[^"]+(")/,
  },
  {
    path: join(rootDir, 'src-tauri/tauri.conf.json'),
    pattern: /("version"\s*:\s*")[^"]+(")/,
  },
  {
    path: join(rootDir, 'src-tauri/Cargo.toml'),
    pattern: new RegExp('^(version\\s*=\\s*")[^"]+(")', 'm'),
  },
  {
    // Cargo.lock 由 cargo 自己更新，这里登记是为了失败时能一起还原
    path: join(rootDir, 'src-tauri/Cargo.lock'),
    pattern: new RegExp('(name = "aicut"\\r?\\nversion = ")[^"]+(")'),
  },
];

function log(message = '') {
  console.log(message);
}

function fail(message) {
  console.error(`\n[release:mac] ${message}`);
  process.exit(1);
}

function loadEnvFile() {
  const envPath = join(rootDir, '.aicut-release.env');
  if (!existsSync(envPath)) {
    return {};
  }
  const values = {};
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || line.trim().startsWith('#')) {
      continue;
    }
    values[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
  return values;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function formatSize(bytes) {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function run(command, args, env) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
    env,
  });
  if (result.error) {
    throw new Error(`无法执行 ${command}：${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} 执行失败（exit=${result.status}）`);
  }
}

function capture(command, args) {
  const result = spawnSync(command, args, { cwd: rootDir, encoding: 'utf8' });
  return result.status === 0 ? (result.stdout || '').trim() : '';
}

function sha256(path) {
  return capture('shasum', ['-a', '256', path]).split(/\s+/)[0] || '';
}

// 品牌切换后 App 名不再固定是「艾咔」，所以按「构建开始时间 + 后缀」找最新产物
function newestMatch(dir, suffix, sinceMs) {
  if (!existsSync(dir)) {
    return null;
  }
  let best = null;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(suffix)) {
      continue;
    }
    const path = join(dir, name);
    const { mtimeMs } = statSync(path);
    if (mtimeMs < sinceMs) {
      continue;
    }
    if (!best || mtimeMs > best.mtimeMs) {
      best = { path, mtimeMs };
    }
  }
  return best?.path || null;
}

function updateVersionFiles(targetVersion) {
  const originals = new Map();
  for (const file of VERSION_FILES) {
    const content = readFileSync(file.path, 'utf8');
    originals.set(file.path, content);
    if (!file.pattern.test(content)) {
      throw new Error(`在 ${file.path} 里找不到版本号字段`);
    }
    file.pattern.lastIndex = 0;
    writeFileSync(file.path, content.replace(file.pattern, `$1${targetVersion}$2`));
  }
  return originals;
}

function restoreVersionFiles(originals) {
  for (const [path, content] of originals) {
    try {
      writeFileSync(path, content);
    } catch {
      // 恢复失败不掩盖原始错误
    }
  }
}

function main() {
  if (process.platform !== 'darwin') {
    fail('这个脚本只用于 macOS 打包');
  }
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    fail('请传入 X.Y.Z 格式的版本号，例如：pnpm release:mac 1.6.9');
  }

  const tauriConfig = readJson(join(rootDir, 'src-tauri/tauri.conf.json'));
  const currentVersion = tauriConfig.version;

  if (brandOption !== undefined && !['aicut', 'custom'].includes(brandOption)) {
    fail('--brand 只能是 aicut 或 custom，例如：--brand=aicut');
  }
  if (apiBaseOption === true) {
    fail('--api-base 需要带地址，例如：--api-base=http://192.168.0.245:8080');
  }

  const fileEnv = loadEnvFile();
  const signingKey =
    process.env.TAURI_SIGNING_PRIVATE_KEY ||
    fileEnv.TAURI_SIGNING_PRIVATE_KEY ||
    join(rootDir, 'aicut-updater.key');
  const signingPassword =
    process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ||
    fileEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ||
    '';

  const keyLooksLikePath = !signingKey.includes('\n');
  if (!isDryRun) {
    if (keyLooksLikePath && !existsSync(isAbsolute(signingKey) ? signingKey : resolve(rootDir, signingKey))) {
      fail(
        `找不到签名私钥：${signingKey}\n` +
          '请设置 TAURI_SIGNING_PRIVATE_KEY，或把私钥放到仓库根目录的 aicut-updater.key',
      );
    }
    if (!signingPassword) {
      fail(
        '缺少签名私钥密码。任选一种方式提供：\n' +
          '  1) export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="你的密码"\n' +
          `  2) 在 ${join(rootDir, '.aicut-release.env')} 里写 TAURI_SIGNING_PRIVATE_KEY_PASSWORD=你的密码（该文件已被 gitignore）`,
      );
    }
  }

  const env = {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: signingKey,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: signingPassword,
  };

  if (apiBaseOption) {
    env.VITE_API_BASE_URL = String(apiBaseOption);
  } else if (isLocal) {
    env.VITE_API_BASE_URL = LOCAL_API_BASE_URL;
  } else {
    // 不继承 shell 里的临时地址，交给 .env.production 决定
    delete env.VITE_API_BASE_URL;
  }

  if (brandOption) {
    env.VITE_DEPLOY_TARGET = brandOption;
  }

  // 与 scripts/tauri-with-brand.mjs 用同一套规则推导 App 名
  const brand = resolveDeploymentBrand({ mode: 'production', rootDir, env });
  const productName = brand.productName;
  const brandLabel = brand.deployTarget === 'custom' ? '视频编辑系统（custom）' : '艾咔（aicut）';
  const apiBase = env.VITE_API_BASE_URL || '（跟随 .env.production）';
  const endpointLabel = isLocal
    ? `本地联调（${LOCAL_UPDATER_CONFIG}）`
    : '（跟随 tauri.conf.json）';

  const buildArgs = [
    'tauri',
    'build',
    '--config',
    'src-tauri/tauri.dmg.conf.json',
  ];
  if (isLocal) {
    buildArgs.push('--config', LOCAL_UPDATER_CONFIG);
  }
  buildArgs.push('--target', TARGET, '--bundles', 'app,dmg');

  const bundleDir = join(rootDir, 'src-tauri/target', TARGET, 'release/bundle');
  const macosDir = join(bundleDir, 'macos');
  const dmgDir = join(bundleDir, 'dmg');
  const outDir =
    process.env.AICUT_RELEASE_OUT || join(homedir(), 'Desktop', 'aicut-release', version);

  log('');
  log('================ macOS 更新包构建 ================');
  log(`版本号      : ${currentVersion} → ${version}`);
  log(`品牌 / App  : ${brandLabel} → ${productName}.app`);
  log(`接口地址    : ${apiBase}`);
  log(`更新 endpoint: ${endpointLabel}`);
  log(`签名私钥    : ${keyLooksLikePath ? signingKey : '（环境变量中的私钥内容）'}`);
  log(`产物目录    : ${outDir}`);
  log('==================================================');
  log('');

  if (isDryRun) {
    log('[dry-run] 将执行：');
    log(`  1) 更新版本号：${VERSION_FILES.map((f) => f.path.replace(rootDir + '/', '')).join(', ')}`);
    log(`  2) node scripts/prepare-macos-dylibs.mjs`);
    log(`  3) pnpm ${buildArgs.join(' ')}`);
    log(`  4) 校验 ${productName}.app 的 Info.plist 版本与 codesign`);
    log(`  5) 归档 ${productName}.app.tar.gz(+.sig) / ${productName}_${version}_aarch64.dmg 到 ${outDir}`);
    return;
  }

  const originals = updateVersionFiles(version);
  const buildStart = Date.now();
  let buildSucceeded = false;

  try {
    log('[1/5] 准备 macOS 动态库…');
    run('node', ['scripts/prepare-macos-dylibs.mjs'], env);

    log('[2/5] 执行 tauri build（这一步比较久）…');
    try {
      run('pnpm', buildArgs, env);
    } catch {
      // DMG 阶段偶发 Finder/AppleScript 失败，重跑一次通常就能过（Rust 已编译好，很快）
      log('');
      log('[2/5] 构建失败，重试一次…');
      run('pnpm', buildArgs, env);
    }
    buildSucceeded = true;

    log('[3/5] 校验产物…');
    const appPath = newestMatch(macosDir, '.app', buildStart);
    const tarPath = newestMatch(macosDir, '.app.tar.gz', buildStart);
    const dmgPath = newestMatch(dmgDir, '.dmg', buildStart);
    const sigPath = tarPath ? `${tarPath}.sig` : null;
    for (const [label, path] of [
      ['.app', appPath],
      ['.app.tar.gz', tarPath],
      ['.app.tar.gz.sig', sigPath],
      ['.dmg', dmgPath],
    ]) {
      if (!path || !existsSync(path)) {
        throw new Error(`没有找到本次构建的 ${label} 产物（目录：${label === '.dmg' ? dmgDir : macosDir}）`);
      }
    }
    if (!dmgPath.endsWith(`_${version}_aarch64.dmg`)) {
      throw new Error(`DMG 名称与版本号不匹配：${dmgPath}`);
    }
    const builtVersion = capture('plutil', [
      '-extract',
      'CFBundleShortVersionString',
      'raw',
      join(appPath, 'Contents/Info.plist'),
    ]);
    if (builtVersion !== version) {
      throw new Error(`Info.plist 版本是 ${builtVersion}，与期望的 ${version} 不一致`);
    }
    run('codesign', ['--verify', '--deep', '--strict', appPath], env);
    log(`  App 产物：${appPath}`);

    log('[4/5] 归档并按 aicut 命名…');
    mkdirSync(outDir, { recursive: true });
    const tarOut = join(outDir, 'aicut.app.tar.gz');
    const sigOut = `${tarOut}.sig`;
    const dmgOut = join(outDir, `aicut_${version}_aarch64.dmg`);
    copyFileSync(tarPath, tarOut);
    copyFileSync(sigPath, sigOut);
    copyFileSync(dmgPath, dmgOut);

    log('[5/5] 计算 sha256…');
    log('');
    log('构建完成：');
    for (const path of [tarOut, sigOut, dmgOut]) {
      log(`  ${path}`);
      log(`    大小   ${formatSize(statSync(path).size)}`);
      log(`    sha256 ${sha256(path)}`);
    }
    log('');
    log(`上传提示：终端选 MAC，版本号填 ${version}，` +
      `${'aicut.app.tar.gz'} 和 ${'aicut.app.tar.gz.sig'} 必须来自同一次构建。`);
    log(`本地测试前可清理缓存：rm -rf "${join(homedir(), 'Library/Application Support/aicut/updater-cache')}"`);
  } catch (error) {
    if (!buildSucceeded) {
      restoreVersionFiles(originals);
      log('');
      log('[release:mac] 构建失败，已把版本号文件恢复原样。');
    }
    throw error;
  }
}

try {
  main();
} catch (error) {
  fail(error?.message || String(error));
}
