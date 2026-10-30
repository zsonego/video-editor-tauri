import { request } from './request';

/**
 * 客户端版本上报：登录后调用，后台按 租户+用户+终端唯一码+版本号 只记首次。
 */
export function reportAppUpgrade(data) {
  return request('/system/version/upgrade-report', { data });
}

/**
 * 服务端版本信息：返回各终端的最新版本和更新说明。
 */
export async function getServerVersionInfo(data) {
  const response = await request('/SparkleComm/download/getupdates', {
    method: 'GET',
    data,
  });
  if (typeof response === 'string') {
    try {
      return JSON.parse(response);
    } catch {
      return null;
    }
  }
  return response;
}
