import { request } from './request';

/**
 * 客户端版本上报：登录后调用，后台按 租户+用户+终端唯一码+版本号 只记首次。
 */
export function reportAppUpgrade(data) {
  return request('/system/version/upgrade-report', { data });
}
