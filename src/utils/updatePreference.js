const MODE_KEY = 'appUpdateMode';
const SNOOZE_KEY = 'appUpdateSnooze';

export const UPDATE_MODE_PROMPT = 'prompt';
export const UPDATE_MODE_DOWNLOAD = 'download';
export const UPDATE_MODE_AUTO = 'auto';

const VALID_MODES = [UPDATE_MODE_PROMPT, UPDATE_MODE_DOWNLOAD, UPDATE_MODE_AUTO];

/**
 * 非强制更新的处理方式：
 * - prompt: 只提示，用户点“立即更新”才下载
 * - download: 自动下载，下载完提示安装（默认）
 * - auto: 自动下载并自动安装
 * 强制更新不受此设置影响。
 */
export function getUpdateMode() {
  try {
    const value = localStorage.getItem(MODE_KEY);
    return VALID_MODES.includes(value) ? value : UPDATE_MODE_PROMPT;
  } catch {
    return UPDATE_MODE_PROMPT;
  }
}

export function setUpdateMode(mode) {
  if (!VALID_MODES.includes(mode)) {
    return;
  }
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch (error) {
    // ignore
  }
}

/** 同一版本点过“稍后”后，不再自动下载/提示；换成新版本或手动检查才恢复 */
export function isUpdateSnoozed(version) {
  try {
    const raw = JSON.parse(localStorage.getItem(SNOOZE_KEY) || 'null');
    return Boolean(raw) && raw.version === String(version || '');
  } catch {
    return false;
  }
}

export function snoozeUpdate(version) {
  try {
    localStorage.setItem(
      SNOOZE_KEY,
      JSON.stringify({
        version: String(version || ''),
      }),
    );
  } catch (error) {
    // ignore
  }
}

export function clearUpdateSnooze() {
  try {
    localStorage.removeItem(SNOOZE_KEY);
  } catch (error) {
    // ignore
  }
}
