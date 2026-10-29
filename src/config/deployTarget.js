const deployTarget = String(
  import.meta.env.VITE_DEPLOY_TARGET || 'aicut',
).trim().toLowerCase();

export const IS_CUSTOM_DEPLOY = deployTarget === 'custom';
