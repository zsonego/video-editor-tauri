import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv } from 'vite';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));

// Use Vite's env loading order so the native name matches the frontend brand.
export function resolveDeploymentBrand({
  mode = 'production', rootDir = projectRoot, env = process.env,
} = {}) {
  const loaded = loadEnv(mode, rootDir, 'VITE_DEPLOY_TARGET');
  const configured = String(
    env.VITE_DEPLOY_TARGET || loaded.VITE_DEPLOY_TARGET || 'aicut',
  ).trim().toLowerCase();
  const deployTarget = configured === 'custom' ? 'custom' : 'aicut';
  return {
    deployTarget,
    productName: deployTarget === 'custom' ? '视频编辑系统' : '艾咔',
  };
}

export function createTauriInvocation(args, {
  platform = process.platform, rootDir = projectRoot, env = process.env,
} = {}) {
  const separator = args.indexOf('--');
  const insertAt = separator === -1 ? args.length : separator;
  const options = args.slice(0, insertAt);
  let target;
  for (let index = 1; index < options.length; index += 1) {
    if (['--target', '-t'].includes(options[index])) target = options[++index];
    else if (options[index].startsWith('--target=')) target = options[index].slice('--target='.length);
    else if (options[index].startsWith('-t') && !options[index].startsWith('--')) {
      target = options[index].slice(2).replace(/^=/, '');
    }
  }
  const isMacOS = target ? target.endsWith('-apple-darwin') : platform === 'darwin';
  const isWindows = target
    ? /-windows-(?:msvc|gnu|gnullvm)$/.test(target)
    : platform === 'win32';
  if ((!isMacOS && !isWindows) || !['dev', 'build', 'bundle'].includes(args[0])) {
    return { args: [...args], envOverrides: {} };
  }

  const brand = resolveDeploymentBrand({
    mode: args[0] === 'dev' ? 'development' : 'production', rootDir, env,
  });
  let config;
  if (isMacOS) {
    config = {
      productName: brand.productName,
      bundle: { macOS: { bundleName: brand.productName } },
    };
  } else {
    let windows = [];
    try {
      const baseConfig = JSON.parse(
        readFileSync(join(rootDir, 'src-tauri', 'tauri.conf.json'), 'utf8'),
      );
      windows = Array.isArray(baseConfig?.app?.windows)
        ? baseConfig.app.windows
        : [];
    } catch {
      // Tests and custom workspaces may not include the base config.
    }
    const windowTitle = brand.deployTarget === 'custom' ? '' : '艾咔';
    config = {
      productName: brand.productName,
      app: {
        windows: windows.length
          ? windows.map((window, index) => (
              index === 0 ? { ...window, title: windowTitle } : window
            ))
          : [{ title: windowTitle }],
      },
    };
  }
  // Append after other config overlays, but before args forwarded to the app.
  return {
    args: [
      ...args.slice(0, insertAt),
      '--config',
      JSON.stringify(config),
      ...args.slice(insertAt),
    ],
    envOverrides: { VITE_DEPLOY_TARGET: brand.deployTarget },
  };
}
