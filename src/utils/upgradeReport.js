import { getVersion } from '@tauri-apps/api/app';
import { reportAppUpgrade } from '../api/version';

/**
 * 升级上报：客户端启动/登录后把当前运行的版本号报给后台，
 * 后台按 租户+用户+终端唯一码+版本号 去重，只记「该版本首次登录」。
 *
 * 失败不打扰用户：拿不到版本号、没登录、网络异常都静默跳过。
 */
let reporting = false;

function detectTerminalType() {
  const userAgent = window.navigator?.userAgent || '';

  if (/Mac/i.test(userAgent)) {
    return 'MAC';
  }

  if (/Win/i.test(userAgent)) {
    return 'WINDOWS';
  }

  return 'LINUX';
}

export async function reportUpgradeIfNeeded() {
  if (reporting) {
    return;
  }

  const token = localStorage.getItem('token') || '';
  const terminalUuid = localStorage.getItem('terminalUuid') || '';

  if (!token || !terminalUuid) {
    return;
  }

  reporting = true;

  try {
    const versionNumber = await getVersion();

    if (!versionNumber) {
      return;
    }

    await reportAppUpgrade({
      terminalType: detectTerminalType(),
      terminalUuid,
      versionNumber,
    });
    console.info('[upgrade-report] 版本上报成功：', versionNumber);
  } catch (error) {
    console.warn(
      '[upgrade-report] 版本上报失败：',
      error?.message || error,
    );
  } finally {
    reporting = false;
  }
}
