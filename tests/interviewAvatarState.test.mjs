import assert from 'node:assert/strict';
import test from 'node:test';
import { createInterviewAvatarStore, INTERVIEW_AVATAR_STORAGE_KEY } from '../src/utils/interviewAvatarState.js';

const result = { data: { status: 'completed', segments: [
  { original_video: [{ idx: [4, 5, 6], media_url: 'https://example.test/private.mp4?authorization=sample', text: 'private transcript' }] },
  { original_video: [{ idx: [0] }] },
] } };
const memoryStorage = () => {
  const data = new Map();
  return { getItem: (key) => data.get(key) || null, setItem: (key, value) => data.set(key, value), data };
};

test('source task and segment count survive reopening without caching candidates, URLs or transcripts', () => {
  const storage = memoryStorage();
  const store = createInterviewAvatarStore({ storage });
  const record = store.remember('/project/666', 'interview', 'source-task', result);
  assert.deepEqual(record.result.data.segments, [{}, {}]);
  assert.deepEqual(record.sourceResult, result);
  record.avatars[0].submitted = true;
  record.avatars[0].avatarTaskId = 'avatar-task';
  record.avatars[0].mode = 'digital-avatar';
  record.avatars[0].loading = true;
  assert.equal(store.persist(), true);
  const serialized = storage.data.get(INTERVIEW_AVATAR_STORAGE_KEY);
  assert.doesNotMatch(serialized, /https:|authorization|private transcript|digital-avatar|original_video|idx/);
  const restored = createInterviewAvatarStore({ storage }).get('/project/666', 'interview');
  assert.equal(restored.sourceTaskId, 'source-task');
  assert.equal(restored.sourceResult, undefined);
  assert.equal(restored.avatars[0].submitted, true);
  assert.equal(restored.avatars[0].avatarTaskId, 'avatar-task');
  assert.equal(restored.avatars[0].loading, false);
  assert.equal(restored.avatars[0].switching, false);
  assert.equal(restored.avatars[0].mode, 'original');
});

test('project and special category keys are isolated; a new source resets old avatar generation state', () => {
  const store = createInterviewAvatarStore({ storage: memoryStorage() });
  store.remember('/project/666', 'interview', 'old-source', result).avatars[0].submitted = true;
  store.remember('/project/777', 'interview', 'other-project', result);
  store.remember('/project/666', 'other-group', 'other-category', result);
  const sameSource = store.remember('/project/666', 'interview', 'old-source', result);
  assert.equal(sameSource.avatars[0].submitted, true);
  assert.equal(sameSource.avatars[1].submitted, false);
  const newSource = store.remember('/project/666', 'interview', 'new-source', result);
  assert.equal(newSource.avatars[0].submitted, false);
  assert.equal(store.get('/project/777', 'interview').sourceTaskId, 'other-project');
  assert.equal(store.get('/project/666', 'other-group').sourceTaskId, 'other-category');
});

test('invalid cached data and unavailable storage do not corrupt or block in-memory task state', () => {
  const storage = memoryStorage();
  storage.setItem(INTERVIEW_AVATAR_STORAGE_KEY, 'invalid JSON');
  const errors = [];
  const store = createInterviewAvatarStore({ storage: {
    getItem: storage.getItem,
    setItem: () => { throw new Error('quota exceeded'); },
  }, onSaveError: (error) => errors.push(error.message) });
  assert.equal(store.get('/project/666', 'interview'), null);
  store.remember('/project/666', 'interview', 'source-task', result);
  assert.deepEqual(errors, ['quota exceeded']);
  assert.equal(store.get('/project/666', 'interview').sourceTaskId, 'source-task');
  assert.throws(() => store.remember('/project/666', 'interview', '', result));
});
