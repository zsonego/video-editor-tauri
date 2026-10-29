import { check } from '@tauri-apps/plugin-updater';

/**
 * 检查更新：走 Tauri 官方 updater。
 * endpoint 在 tauri.conf.json 的 plugins.updater.endpoints 里配置；
 * userId 通过 header 传给后台，用于灰度分桶。
 *
 * @returns {Promise<import('@tauri-apps/plugin-updater').Update|null>} 无更新返回 null
 */
export async function queryAppUpdate({ userId }) {
  return check({
    headers: {
      'X-User-Id': String(userId),
    },
  });
}

/**
 * 把插件返回的 Update 转成弹窗使用的信息。
 */
export function toUpdateInfo(update) {
  if (!update) {
    return null;
  }
  return {
    latestVersion: String(update.version || ''),
    currentVersion: String(update.currentVersion || ''),
    changelog: String(update.body || ''),
    forceUpdate:
      update.rawJson?.forceUpdate === true ||
      update.rawJson?.force_update === true,
  };
}
