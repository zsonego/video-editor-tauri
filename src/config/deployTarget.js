export function normalizeDeployTarget(value) {
  return String(value || 'aicut').trim().toLowerCase() === 'custom'
    ? 'custom'
    : 'aicut';
}

const deployTarget = normalizeDeployTarget(
  import.meta.env?.VITE_DEPLOY_TARGET,
);

export const IS_CUSTOM_DEPLOY = deployTarget === 'custom';

export function resolveDeployTitle(title, target = deployTarget) {
  return normalizeDeployTarget(target) === 'custom' ? '' : String(title || '');
}

export const NATIVE_WINDOW_TITLE = resolveDeployTitle('艾咔');
