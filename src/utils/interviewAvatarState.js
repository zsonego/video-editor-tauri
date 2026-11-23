import { reactive } from 'vue';

export const INTERVIEW_AVATAR_STORAGE_KEY = 'aicut-interview-avatar-sources-v1';

const sourceKey = (projectDir, mediaAssetId) => JSON.stringify([String(projectDir), String(mediaAssetId)]);

// Retain only the source task identity, segment count and submitted-task flags.
// Signed media URLs, interview transcripts and transient loading/mode state are not cached.
function normalizeRecord(value) {
  const sourceTaskId = String(value?.sourceTaskId || '').trim();
  const mediaAssetId = String(value?.mediaAssetId || '').trim();
  const segments = value?.result?.data?.segments;
  if (!sourceTaskId || !mediaAssetId || !Array.isArray(segments) ||
      String(value?.result?.data?.status || '').trim().toLowerCase() !== 'completed') return null;
  const normalizedSegments = segments.map(() => ({}));
  const avatars = Object.fromEntries(normalizedSegments.map((_, index) => [index, {
    mode: 'original',
    loading: false,
    switching: false,
    submitted: value.avatars?.[index]?.submitted === true,
    avatarTaskId: String(value.avatars?.[index]?.avatarTaskId || ''),
  }]));
  return { sourceTaskId, mediaAssetId, result: { data: { status: 'completed', segments: normalizedSegments } }, avatars };
}

export function createInterviewAvatarStore({
  storage = globalThis.localStorage,
  onSaveError = () => {},
} = {}) {
  const records = reactive(new Map());
  try {
    const stored = JSON.parse(storage?.getItem(INTERVIEW_AVATAR_STORAGE_KEY) || '{}');
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      for (const [key, value] of Object.entries(stored)) {
        const record = normalizeRecord(value);
        if (record) records.set(key, record);
      }
    }
  } catch { /* Invalid/unavailable local storage must not prevent editing a project. */ }

  const persist = () => {
    try {
      const stored = Object.fromEntries(Array.from(records, ([key, record]) => {
        const normalized = normalizeRecord(record);
        return [key, normalized];
      }));
      storage?.setItem(INTERVIEW_AVATAR_STORAGE_KEY, JSON.stringify(stored));
      return true;
    } catch (error) {
      onSaveError(error);
      return false;
    }
  };
  return {
    get(projectDir, mediaAssetId) {
      return records.get(sourceKey(projectDir, mediaAssetId)) || null;
    },
    remember(projectDir, mediaAssetId, sourceTaskId, result) {
      const key = sourceKey(projectDir, mediaAssetId);
      const previous = records.get(key);
      const record = normalizeRecord({ sourceTaskId, mediaAssetId, result,
        avatars: previous?.sourceTaskId === sourceTaskId ? previous.avatars : {},
      });
      if (!record) throw new Error('采访任务信息不完整，无法关联数字人生成');
      // Keep the full response in memory so the property panel can use
      // original_video candidates. persist() always normalizes the record, so
      // signed URLs and transcripts are never written to localStorage.
      record.sourceResult = result;
      records.set(key, record);
      persist();
      return records.get(key);
    },
    persist,
  };
}
