import { request } from './request';

export function getLutList() {
  return request('/aicut/lut/list', {
    method: 'GET',
    data: {
      pageNum: 1,
      pageSize: 9999,
    },
  });
}
