import { request } from './request';

export function getTransitionEffects() {
  return request('/system/dict/data/type/transition_effect', {
    method: 'GET',
  });
}

export function getVideoBitrateOptions() {
  return request('/system/dict/data/type/video_bitrate', {
    method: 'GET',
  });
}
