import { fileURLToPath } from 'node:url';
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
  // Keep Windows installer identity and non-build commands unchanged.
  if (!isMacOS || !['dev', 'build', 'bundle'].includes(args[0])) {
    return { args: [...args], envOverrides: {} };
  }

  const brand = resolveDeploymentBrand({
    mode: args[0] === 'dev' ? 'development' : 'production', rootDir, env,
  });
  const config = JSON.stringify({
    productName: brand.productName,
    bundle: { macOS: { bundleName: brand.productName } },
  });
  // Append after other config overlays, but before args forwarded to the app.
  return {
    args: [...args.slice(0, insertAt), '--config', config, ...args.slice(insertAt)],
    envOverrides: { VITE_DEPLOY_TARGET: brand.deployTarget },
  };
}
