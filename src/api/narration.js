import { request } from "./request";

export function createNarrationTask(data) {
  return request("/api/narration/task/create", { data });
}

export function getNarrationScenePlanList(taskId) {
  const query = new URLSearchParams({
    taskId: String(taskId),
    recordType: "interview",
  });
  return request(`/api/narration/scene-plan/list?${query.toString()}`, {
    method: "GET",
  });
}

export function submitNarrationVideo(data, { signal } = {}) {
  return request('/api/narration/video-submit', {
    method: 'POST',
    data,
    signal,
  });
}

export function getNarrationVideoStatus(taskId, { signal } = {}) {
  return request('/api/narration/video/status', {
    method: 'GET',
    data: { taskId: String(taskId) },
    signal,
  });
}

export function submitNarrationVideoSubSegments(data, { signal } = {}) {
  return request('/api/narration/video/sub-segments/submit', {
    method: 'POST',
    data,
    signal,
  });
}

export function getNarrationVideoSubSegmentsStatus(taskId, { signal } = {}) {
  return request('/api/narration/video/sub-segments/status', {
    method: 'GET',
    data: { taskId: String(taskId) },
    signal,
  });
}

export function submitNarrationAvatar(data, { signal } = {}) {
  return request('/api/narration/avatar-submit', {
    method: 'POST',
    data,
    signal,
  });
}

export function getNarrationAvatarStatus(taskId, { signal } = {}) {
  return request('/api/narration/avatar/status', {
    method: 'GET',
    data: { taskId: String(taskId) },
    signal,
  });
}
