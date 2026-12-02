import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { computed, reactive, ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import {
  buildInterviewMediaPatch,
  getInterviewNarrationClips,
  getInterviewTimelineClips,
  hasMissingSpecialMediaAssetVideo,
  hasSpecialMediaAsset,
  isTemplatePlaceholderVideoPath,
} from '../src/utils/interviewMedia.js';
import { normalizeAudioVolume, parseProjectAudioTracks } from '../src/utils/projectAudio.js';
import { createInterviewAvatarStore } from '../src/utils/interviewAvatarState.js';
import {
  summarizeInterviewError,
  summarizeInterviewMediaPatch,
  summarizeInterviewStatusResponse,
  summarizeRenderedInterviewSegment,
} from '../src/utils/interviewDiagnostics.js';

const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(require.resolve('fabric/node'))('jsdom');
const DOMParser = new JSDOM('').window.DOMParser;
const xml = `<template id="test"><tracks><track id="recording" volumn="75">
<clip id="a1" starttime="79520" endtime="81400" volumn="30"><narration>第一条旁白</narration><filepath /></clip>
<clip id="a2" starttime="145440" endtime="151600" volumn="40"><filepath /></clip>
</track></tracks><media-asset id="same" name="普通"><default-asset><asset id="ordinary" filepath="/ordinary.mp4" /></default-asset></media-asset>
<media-asset special="true" id="same" name="采访">
<segments duration="17080" offset="79520" prompt="第一组采访问题"><subSegments asset-id="a1" start="0" end="1880" voiceOnly="true" /><subSegments asset-id="v1" start="1880" end="17080" voiceOnly="false" /></segments>
<segments duration="22720" offset="128880" prompt="第二组采访问题"><subSegments asset-id="v2" start="0" end="16560" voiceOnly="false" /><subSegments asset-id="a2" start="16560" end="22720" voiceOnly="true" /></segments>
<default-asset><asset id="v1" filepath="" /><asset id="v2" filepath="" /></default-asset></media-asset>
<clips><clip id="video-clip-1" audio-volume="30"><area asset-id="v1" /></clip>
<clip id="video-clip-2" audio-volume="40"><area asset-id="v2" /></clip></clips></template>`;
const response = { code: 0, data: { status: 'completed', segments: [
  { sub_segments: [{ start: 0, end: 1880, voice_only: true, media_url: 'https://media.example.test/a1.wav?a=1&b=2' },
    { start: 1880, end: 17080, voice_only: false, media_url: 'https://media.example.test/v1.mp4?a=1&b=2' }] },
  { sub_segments: [{ start: 0, end: 16560, voice_only: false, media_url: 'https://media.example.test/v2.mp4' },
    { start: 16560, end: 22720, voice_only: true, media_url: 'https://media.example.test/a2.wav' }] },
] } };
const filledXml = xml.replace('<filepath />', '<filepath>https://media.example.test/a1.wav?a=1&amp;b=2</filepath>')
  .replace('<filepath />', '<filepath>https://media.example.test/a2.wav</filepath>')
  .replace('id="v1" filepath=""', 'id="v1" filepath="https://media.example.test/v1.mp4?a=1&amp;b=2"')
  .replace('id="v2" filepath=""', 'id="v2" filepath="https://media.example.test/v2.mp4"');
const placeholderXml = xml
  .replace('id="v1" filepath=""', 'id="v1" filepath="template/assets/DN001.mp4"')
  .replace('id="v2" filepath=""', 'id="v2" filepath="template/assets/DN002.mp4"');
const localXml = filledXml.replace('https://media.example.test/v1.mp4?a=1&amp;b=2', '/project/666/media/v1.mp4')
  .replace('https://media.example.test/v2.mp4', '/project/666/media/v2.mp4')
  .replace('https://media.example.test/a1.wav?a=1&amp;b=2', '/project/666/media/a1.wav')
  .replace('https://media.example.test/a2.wav', '/project/666/media/a2.wav');

test('special media assets only block preview and export when default asset paths are empty', () => {
  assert.equal(hasMissingSpecialMediaAssetVideo(xml, DOMParser), true);
  assert.equal(hasMissingSpecialMediaAssetVideo(placeholderXml, DOMParser), false);
  assert.equal(
    hasMissingSpecialMediaAssetVideo(
      placeholderXml.replaceAll(
        'template/assets/',
        '/Users/aicut/Library/Application Support/aicut/template/122/assets/',
      ),
      DOMParser,
    ),
    false,
  );
  assert.equal(hasMissingSpecialMediaAssetVideo(filledXml, DOMParser), false);
  assert.equal(hasMissingSpecialMediaAssetVideo(localXml, DOMParser), false);
  assert.equal(
    hasMissingSpecialMediaAssetVideo(
      '<template><media-asset><default-asset><asset filepath="" /></default-asset></media-asset></template>',
      DOMParser,
    ),
    false,
  );
  assert.equal(
    hasMissingSpecialMediaAssetVideo(
      '<template><media-asset special="true"><default-asset /></media-asset></template>',
      DOMParser,
    ),
    true,
  );
  assert.equal(
    hasMissingSpecialMediaAssetVideo(
      '<template><media-asset special="true"><default-asset><asset filepath="   " /></default-asset></media-asset></template>',
      DOMParser,
    ),
    true,
  );
});

test('completed sub_segments map to XML asset IDs in the selected special group, not candidate videos', () => {
  const patch = buildInterviewMediaPatch(xml, 'same', response, DOMParser);
  assert.equal(patch.mediaAssetId, 'same');
  assert.deepEqual(patch.updates.map(({ assetId, voiceOnly, start, end }) => ({ assetId, voiceOnly, start, end })), [
    { assetId: 'a1', voiceOnly: true, start: 0, end: 1880 },
    { assetId: 'v1', voiceOnly: false, start: 1880, end: 17080 },
    { assetId: 'v2', voiceOnly: false, start: 0, end: 16560 },
    { assetId: 'a2', voiceOnly: true, start: 16560, end: 22720 },
  ]);
  assert.equal(patch.updates[0].mediaUrl, response.data.segments[0].sub_segments[0].media_url);
  assert.equal(patch.updates[3].segmentIndex, 1);
  assert.equal(patch.updates[3].subSegmentIndex, 1);
});

test('invalid, incomplete and mismatched results fail before a project write can be made', () => {
  for (const mutate of [
    (value) => { value.code = 500; },
    (value) => { value.data.status = 'processing'; },
    (value) => { value.data.segments.pop(); },
    (value) => { value.data.segments[0].sub_segments.pop(); },
    (value) => { value.data.segments[0].sub_segments[0].voice_only = false; },
    (value) => { value.data.segments[1].sub_segments[1].start = 145440; },
    (value) => { value.data.segments[0].sub_segments[0].media_url = 'file:///outside.wav'; },
    (value) => { value.data.segments[0].sub_segments[0].media_url = ''; },
  ]) {
    const value = structuredClone(response);
    mutate(value);
    assert.throws(() => buildInterviewMediaPatch(xml, 'same', value, DOMParser));
  }
  assert.throws(() => buildInterviewMediaPatch(xml.replace('asset-id="a1"', ''), 'same', response, DOMParser));
  assert.throws(() => buildInterviewMediaPatch(xml.replace(' start="0"', ''), 'same', response, DOMParser));
  assert.throws(() => buildInterviewMediaPatch(xml, 'missing', response, DOMParser));
});

test('only filled special XML audio clips appear with their existing absolute times, IDs and volumes', () => {
  assert.equal(hasSpecialMediaAsset(xml, DOMParser), true);
  assert.deepEqual(getInterviewNarrationClips(parseProjectAudioTracks(xml, DOMParser).recording), []);
  const clips = getInterviewNarrationClips(parseProjectAudioTracks(filledXml, DOMParser).recording);
  assert.deepEqual(clips.map(({ id, startTimeMs, endTimeMs, volume }) => ({ id, startTimeMs, endTimeMs, volume })), [
    { id: 'narration-clip-0', startTimeMs: 79520, endTimeMs: 81400, volume: 30 },
    { id: 'narration-clip-1', startTimeMs: 145440, endTimeMs: 151600, volume: 40 },
  ]);
  assert.equal(clips[0].options[0].audioText, '第一条旁白');
  assert.equal(clips[0].options[0].audioUrl, 'https://media.example.test/a1.wav?a=1&b=2');
  assert.equal(getInterviewNarrationClips(parseProjectAudioTracks(localXml, DOMParser).recording)[0].options[0].audioUrl, '/project/666/media/a1.wav');
});

test('every special subSegment appears on the interview timeline at offset plus its relative times', () => {
  const clips = getInterviewTimelineClips(placeholderXml, DOMParser);
  assert.deepEqual(
    clips.map(({ assetId, voiceOnly, mediaType, startTimeMs, endTimeMs }) => ({
      assetId, voiceOnly, mediaType, startTimeMs, endTimeMs,
    })),
    [
      { assetId: 'a1', voiceOnly: true, mediaType: 'audio', startTimeMs: 79520, endTimeMs: 81400 },
      { assetId: 'v1', voiceOnly: false, mediaType: 'video', startTimeMs: 81400, endTimeMs: 96600 },
      { assetId: 'v2', voiceOnly: false, mediaType: 'video', startTimeMs: 128880, endTimeMs: 145440 },
      { assetId: 'a2', voiceOnly: true, mediaType: 'audio', startTimeMs: 145440, endTimeMs: 151600 },
    ],
  );
  assert.equal(clips[0].filepath, '');
  assert.equal(clips[0].options.length, 0);
  assert.equal(clips[1].filepath, 'template/assets/DN001.mp4');
  assert.equal(clips[1].selectable, false);
  assert.equal(clips[1].volumeAdjustable, false);
  assert.equal(clips[0].segmentId, clips[1].segmentId);
  assert.notEqual(clips[1].segmentId, clips[2].segmentId);
  assert.equal(clips[0].segmentVolume, 15);
  assert.equal(clips[1].segmentVolume, 15);
  assert.equal(clips[0].prompt, '第一组采访问题');
  assert.equal(clips[2].prompt, '第二组采访问题');
  assert.equal(clips[2].segmentVolume, 20);
  assert.equal(clips[3].volume, 20);
  assert.equal(clips.every((clip) => clip.selectable === false), true);
  assert.equal(clips.every((clip) => clip.volumeAdjustable === false), true);
});

test('interview segment volume defaults to 50 when XML volume attributes are absent', () => {
  const clips = getInterviewTimelineClips(
    placeholderXml
      .replaceAll(' volumn="30"', '')
      .replaceAll(' volumn="40"', '')
      .replaceAll(' audio-volume="30"', '')
      .replaceAll(' audio-volume="40"', ''),
    DOMParser,
  );
  assert.deepEqual(clips.map((clip) => clip.segmentVolume), [50, 50, 50, 50]);
});

test('special timeline resolves filled audio and video resources without changing segment timing', () => {
  const clips = getInterviewTimelineClips(filledXml, DOMParser);
  assert.equal(clips.length, 4);
  assert.equal(clips[0].options[0].audioUrl, 'https://media.example.test/a1.wav?a=1&b=2');
  assert.equal(clips[1].filepath, 'https://media.example.test/v1.mp4?a=1&b=2');
  assert.equal(clips[2].filepath, 'https://media.example.test/v2.mp4');
  assert.equal(clips[3].options[0].audioUrl, 'https://media.example.test/a2.wav');
  assert.deepEqual(
    getInterviewTimelineClips('<template><media-asset><segments offset="100"><subSegments start="0" end="10" voiceOnly="false" /></segments></media-asset></template>', DOMParser),
    [],
  );
});

const source = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'interview-media-test' });
const functionCode = (name) => {
  const node = script.scriptSetupAst.find((item) => item.type === 'FunctionDeclaration' && item.id.name === name);
  assert.ok(node, name);
  return descriptor.scriptSetup.content.slice(node.start, node.end);
};
const bindingCode = (name) => {
  const node = script.scriptSetupAst.filter((item) => item.type === 'VariableDeclaration')
    .flatMap((item) => item.declarations).find((item) => item.id.name === name);
  return descriptor.scriptSetup.content.slice(node.init.start, node.init.end);
};

test('interview narration track volume queues every segment', () => {
  const patches = [];
  const trackVolumes = reactive({ 'narration-audio': 37 });
  const interviewSegmentGroups = ref([
    { mediaAssetId: 'same', segmentIndex: 0 },
    { mediaAssetId: 'same', segmentIndex: 1 },
  ]);
  const persistAudioVolume = runInNewContext(
    `${functionCode('persistAudioVolume')}\npersistAudioVolume`,
    {
      trackVolumes,
      interviewSegmentGroups,
      narrationTimelineClips: ref([]),
      normalizeAudioVolume,
      queueProjectAudioPatch: (patch) => patches.push(patch),
    },
  );

  persistAudioVolume('narration-audio');
  assert.deepEqual(JSON.parse(JSON.stringify(patches)), [{ interviewSegmentUpdates: [{
    mediaAssetId: 'same', segmentIndex: 0, volume: 37,
  }, {
    mediaAssetId: 'same', segmentIndex: 1, volume: 37,
  }] }]);
});

test('ordinary track volume updates each clip and single clip edits keep the track value', () => {
  const patches = [];
  const trackVolumes = reactive({ 'narration-audio': 1, a: 20, b: 40 });
  const narrationTimelineClips = ref([
    { id: 'a', xmlIndex: 0, startTimeMs: 0, endTimeMs: 1000 },
    { id: 'b', xmlIndex: 1, startTimeMs: 2000, endTimeMs: 3000 },
  ]);
  const previewPlayer = { volume: 0 };
  const { adjustTrackVolume, setTrackVolumeFromClientY } = runInNewContext(
    [
      'persistAudioVolume',
      'getNarrationTrackClipVolume',
      'syncNarrationAudioPreviewVolume',
      'adjustTrackVolume',
      'setTrackVolumeFromClientY',
    ].map(functionCode).concat('({ adjustTrackVolume, setTrackVolumeFromClientY })').join('\n'),
    {
      trackVolumes,
      narrationTimelineClips,
      normalizeAudioVolume,
      interviewSegmentGroups: ref([]),
      projectAudioControlsLocked: ref(false),
      activeTrackVolumeId: ref('narration-audio'),
      trackVolumeProgressRef: ref({ getBoundingClientRect: () => ({ height: 100, bottom: 100 }) }),
      narrationAudioPreviewPlayer: previewPlayer,
      narrationAudioPreviewClipId: 'a',
      narrationTrackPlayer: null,
      queueProjectAudioPatch: (patch) => patches.push(JSON.parse(JSON.stringify(patch))),
    },
  );
  setTrackVolumeFromClientY(40);
  assert.deepEqual({ ...trackVolumes }, { 'narration-audio': 60, a: 60, b: 60 });
  assert.deepEqual(patches[0], { recordingVolume: 60, clipUpdates: [
    { index: 0, startTimeMs: 0, endTimeMs: 1000, volume: 60 },
    { index: 1, startTimeMs: 2000, endTimeMs: 3000, volume: 60 },
  ] });
  assert.equal(previewPlayer.volume, 0.6);

  adjustTrackVolume('a', -1);
  assert.deepEqual({ ...trackVolumes }, { 'narration-audio': 60, a: 59, b: 60 });
  assert.deepEqual(patches[1], { clipUpdates: [
    { index: 0, startTimeMs: 0, endTimeMs: 1000, volume: 59 },
  ] });
  assert.equal(previewPlayer.volume, 0.59);
  adjustTrackVolume('narration-audio', 1);
  assert.deepEqual({ ...trackVolumes }, { 'narration-audio': 61, a: 61, b: 61 });
  assert.equal(previewPlayer.volume, 0.61);
});

test('interview track playback uses the one overall track volume and segment popup has no slider', () => {
  const getNarrationTrackClipVolume = runInNewContext(
    `${functionCode('getNarrationTrackClipVolume')}\ngetNarrationTrackClipVolume`,
    { trackVolumes: reactive({ 'narration-audio': 50, 'narration-clip-1': 30 }), normalizeAudioVolume },
  );
  assert.equal(getNarrationTrackClipVolume({ segmentId: 'segment-1', segmentVolume: 12 }), 0.5);
  assert.equal(getNarrationTrackClipVolume({ id: 'narration-clip-1' }), 0.3);
  assert.doesNotMatch(source, /interview-segment-volume-row/);
});

test('video metadata readers release their media element after success and failure', async () => {
  for (const fails of [false, true]) {
    const events = [];
    const video = {
      duration: 12.345,
      src: '',
      pause() { events.push('pause'); },
      removeAttribute(name) {
        events.push(`remove-${name}`);
        if (name === 'src') this.src = '';
      },
      load() {
        if (!this.src) {
          events.push('load-cleanup');
          return;
        }
        events.push('load-source');
        queueMicrotask(() => {
          if (fails) this.onerror?.();
          else this.onloadedmetadata?.();
        });
      },
    };
    const readMetadata = runInNewContext(
      `${functionCode('getVideoMetadata')}\ngetVideoMetadata`,
      {
        document: { createElement: () => video },
        formatPlayerTime: (duration) => `duration:${duration}`,
      },
    );

    const metadata = await readMetadata('proxy://video');
    assert.deepEqual({ ...metadata }, fails
      ? { durationSeconds: 0, duration: '--' }
      : { durationSeconds: 12.345, duration: 'duration:12.345' });
    assert.deepEqual(events, [
      'load-source',
      'pause',
      'remove-src',
      'load-cleanup',
    ]);
    assert.equal(video.onloadedmetadata, null);
    assert.equal(video.onerror, null);
  }
});

function workspace({
  content = xml,
  invoke = async () => filledXml,
  flush = async () => {},
  existingAssetIds,
  videoDurationSeconds = 30,
  getMetadata = async () => ({
    durationSeconds: videoDurationSeconds,
    duration: '00:30',
  }),
} = {}) {
  const state = reactive({ 'test-0-普通': { videos: [{ id: 'normal-video', source: 'normal-source' }], imported: false } });
  const ordinary = state['test-0-普通'].videos[0];
  const writes = [];
  const errors = [];
  const activeTemplateLocalInfo = ref({
    xmlContent: content,
    ...(Array.isArray(existingAssetIds) ? { existingAssetIds } : {}),
    cacheMode: 'assets-online',
    templateBucket: 'aicutx',
  });
  const activeTemplateSegments = ref([]);
  const activeProjectFileXmlContent = ref('<project />');
  const activeProjectDir = ref('/project/666');
  const activeBackendProjectId = ref('666');
  const selectedVideoKey = ref('');
  const selectedVideoSource = ref('');
  const selectedVideoOnlineOnly = ref(false);
  const selectedVideoDownloadLoading = ref(false);
  let mediaProgressListener = null;
  const interviewAvatarStore = createInterviewAvatarStore({ storage: { getItem: () => null, setItem() {} } });
  const context = {
    DOMParser, computed, activeProjectDir, activeBackendProjectId, activeTemplateLocalInfo, activeTemplateSegments,
    activeProjectFileXmlContent,
    activeTemplateName: ref('test'), visibleSegments: computed(() => activeTemplateSegments.value),
    selectedVideoKey, selectedVideoSource, selectedVideoOnlineOnly, selectedVideoDownloadLoading,
    selectedStyleName: ref('采访'), segmentImportState: state,
    projectAudioTracks: computed(() => parseProjectAudioTracks(activeTemplateLocalInfo.value.xmlContent, DOMParser)),
    narrationScenePlan: ref(null), projectAudioPreparing: ref(false),
    hasSpecialMediaAsset: (value) => hasSpecialMediaAsset(value, DOMParser),
    isTemplatePlaceholderVideoPath,
    buildInterviewMediaPatch: (value, id, result) => buildInterviewMediaPatch(value, id, result, DOMParser),
    appendInterviewDiagnosticLog: async () => {},
    summarizeInterviewError,
    summarizeInterviewMediaPatch,
    summarizeInterviewStatusResponse,
    summarizeRenderedInterviewSegment,
    getInterviewTimelineClips: (value) => getInterviewTimelineClips(value, DOMParser),
    interviewAvatarStore,
    interviewAvatarControllers: new Map(),
    interviewMediaWriteQueue: Promise.resolve(),
    projectAudioWriter: { flush },
    PROJECT_MEDIA_PREPARATION_PROGRESS_EVENT: 'project-media-preparation-progress',
    listen: async (eventName, listener) => {
      assert.equal(eventName, 'project-media-preparation-progress');
      mediaProgressListener = listener;
      return () => { mediaProgressListener = null; };
    },
    invoke: async (command, args) => {
      writes.push({ command, args });
      return invoke(command, args, (payload) => mediaProgressListener?.({ payload }));
    },
    applyActiveProjectTemplateXml: (value) => {
      activeTemplateLocalInfo.value = {
        ...activeTemplateLocalInfo.value,
        xmlContent: value,
      };
    },
    hydrateProjectAudioVolumes() {},
    stopNarrationAudioPreview() {},
    stopNarrationTrackPlayback() {},
    getSegmentImportState: (id) => state[id] || { videos: [] },
    isProjectImportedVideo: () => false,
    formatMaterialDurationRange: () => '--',
    findTemplateAreaDurationSeconds: () => 15.2,
    getTemplateExplicitOffsetSeconds: () => null,
    getVideoMetadata: getMetadata,
    resolveInterviewMediaProxySource: async (value) => `proxy:${value}`,
    refreshInvalidDurationVideoState() {},
    VIDEO_SOURCE_EXTENSION_PATTERN: /\.(mp4|mov|m4v|avi|mxf|mts|m2ts|ts|webm|mkv)$/i,
    formatTimelineTick: (value) => String(value),
    resolveTemplateAssetPath: (path) => path,
    convertFileSrc: (path) => `asset://${path}`,
    systemMessage: { error: (message) => errors.push(message) },
    selectVideoForTimeline: (video) => {
      selectedVideoKey.value = video.id;
      selectedVideoSource.value = video.source;
      selectedVideoOnlineOnly.value = video.onlineOnly;
    },
  };
  const functions = [
    'createTemplateAssetVideo', 'initializeDefaultTemplateAssets', 'refreshInterviewVideoAssets',
    'syncDownloadedInterviewAssetIds',
    'resolveTemplateVideoSource', 'findTemplateVideoByKey', 'attachInterviewVideoDurations',
    'applyInterviewVideoResult', 'persistInterviewMediaPatch',
    'downloadSelectedOnlineVideo', 'prepareCurrentProjectMedia', 'queueInterviewMediaWrite',
    'parseTemplateSegments', 'parseMediaAssetElement', 'parseTemplateSegmentsFromText',
    'parseMediaAssetText', 'parseAssetTags', 'getElementText', 'getAttributeValue',
  ].map(functionCode).join('\n');
  const bindings = runInNewContext(`
    ${functions}
    const importSegments = ${bindingCode('importSegments')};
    const narrationTimelineClips = ${bindingCode('narrationTimelineClips')};
    activeTemplateSegments.value = parseTemplateSegments(activeTemplateLocalInfo.value.xmlContent);
    ({ initializeDefaultTemplateAssets, applyInterviewVideoResult, downloadSelectedOnlineVideo,
      prepareCurrentProjectMedia, queueInterviewMediaWrite, narrationTimelineClips, importSegments, findTemplateVideoByKey });
  `, context);
  return { ...bindings, ordinary, state, writes, errors, activeTemplateLocalInfo, activeProjectFileXmlContent,
    activeProjectDir, interviewAvatarStore,
    interviewAvatarControllers: context.interviewAvatarControllers,
    selectedVideoKey, selectedVideoSource, selectedVideoOnlineOnly, selectedVideoDownloadLoading };
}

test('completed results save to the captured project and immediately expose interview audio and online videos', async () => {
  const h = workspace();
  await h.initializeDefaultTemplateAssets();
  assert.deepEqual(
    Array.from(h.importSegments.value[1].videos, (video) => video.name),
    ['主片段1', '主片段2'],
  );
  assert.equal(h.narrationTimelineClips.value.length, 4);
  await h.applyInterviewVideoResult(response, 'same', xml, '/project/666', () => {});
  assert.equal(h.writes[0].command, 'update_project_interview_media');
  assert.equal(h.writes[0].args.projectDir, '/project/666');
  assert.equal(h.writes[0].args.patch.updates.length, 4);
  assert.deepEqual(
    Array.from(
      h.writes[0].args.patch.updates.filter((update) => !update.voiceOnly),
      (update) => update.durationMs,
    ),
    [30000, 30000],
  );
  assert.equal(h.importSegments.value[0].videos[0], h.ordinary);
  const videos = h.importSegments.value[1].videos;
  assert.equal(videos.length, 2);
  assert.equal(videos[0].source, response.data.segments[0].sub_segments[1].media_url);
  assert.equal(videos[0].onlineOnly, true);
  assert.equal(videos[0].localPath, '');
  assert.equal(videos[0].remoteObjectPath, '');
  assert.equal(videos[0].generatedInterview, true);
  assert.equal(h.narrationTimelineClips.value.length, 4);
});

test('interview result sends strict final media duration and refreshes projectFile XML', async () => {
  const updatedProjectFile = '<project><area asset-id="v1" offset="0" /></project>';
  const h = workspace({
    videoDurationSeconds: 1.9999,
    invoke: async () => ({
      projectXml: filledXml,
      projectFileXml: updatedProjectFile,
    }),
  });
  await h.applyInterviewVideoResult(response, 'same', xml, '/project/666', () => {});
  const videoUpdates = h.writes[0].args.patch.updates.filter(
    (update) => !update.voiceOnly,
  );
  assert.deepEqual(Array.from(videoUpdates, (update) => update.durationMs), [1999, 1999]);
  assert.equal(h.activeProjectFileXmlContent.value, updatedProjectFile);
});

test('interview video durations are read strictly in sequence', async () => {
  let activeReaders = 0;
  let maximumActiveReaders = 0;
  const sources = [];
  const h = workspace({
    getMetadata: async (sourceValue) => {
      sources.push(sourceValue);
      activeReaders += 1;
      maximumActiveReaders = Math.max(maximumActiveReaders, activeReaders);
      await new Promise((resolve) => setImmediate(resolve));
      activeReaders -= 1;
      return { durationSeconds: 2, duration: '00:02' };
    },
  });

  await h.applyInterviewVideoResult(response, 'same', xml, '/project/666', () => {});
  assert.equal(maximumActiveReaders, 1);
  assert.deepEqual(sources, [
    `proxy:${response.data.segments[0].sub_segments[1].media_url}`,
    `proxy:${response.data.segments[1].sub_segments[0].media_url}`,
    `proxy:${response.data.segments[0].sub_segments[1].media_url}`,
    `proxy:${response.data.segments[1].sub_segments[0].media_url}`,
  ]);
  assert.equal(h.writes.length, 1);
});

test('an interview duration read retries once and then continues the sequence', async () => {
  const attempts = new Map();
  const sources = [];
  const h = workspace({
    getMetadata: async (sourceValue) => {
      sources.push(sourceValue);
      const attempt = (attempts.get(sourceValue) || 0) + 1;
      attempts.set(sourceValue, attempt);
      const firstSource = `proxy:${response.data.segments[0].sub_segments[1].media_url}`;
      return {
        durationSeconds: sourceValue === firstSource && attempt === 1 ? 0 : 2.5,
        duration: sourceValue === firstSource && attempt === 1 ? '--' : '00:02',
      };
    },
  });

  await h.applyInterviewVideoResult(response, 'same', xml, '/project/666', () => {});
  const firstSource = `proxy:${response.data.segments[0].sub_segments[1].media_url}`;
  const secondSource = `proxy:${response.data.segments[1].sub_segments[0].media_url}`;
  assert.deepEqual(sources.slice(0, 3), [firstSource, firstSource, secondSource]);
  // The page refresh reads both completed videos once more after the atomic XML write.
  assert.equal(attempts.get(firstSource), 3);
  assert.equal(attempts.get(secondSource), 2);
  assert.equal(h.writes.length, 1);
  assert.deepEqual(
    Array.from(
      h.writes[0].args.patch.updates.filter((update) => !update.voiceOnly),
      (update) => update.durationMs,
    ),
    [2500, 2500],
  );
});

test('a second duration failure aborts the whole interview result before XML writes', async () => {
  const attempts = new Map();
  const failedSource = `proxy:${response.data.segments[1].sub_segments[0].media_url}`;
  const h = workspace({
    getMetadata: async (sourceValue) => {
      attempts.set(sourceValue, (attempts.get(sourceValue) || 0) + 1);
      return sourceValue === failedSource
        ? { durationSeconds: 0, duration: '--' }
        : { durationSeconds: 2, duration: '00:02' };
    },
  });

  await assert.rejects(
    h.applyInterviewVideoResult(response, 'same', xml, '/project/666', () => {}),
    /采访第 2 段视频时长读取失败，请重试/,
  );
  assert.equal(attempts.get(failedSource), 2);
  assert.equal(h.writes.length, 0);
  assert.equal(h.activeTemplateLocalInfo.value.xmlContent, xml);
});

test('template placeholder interview videos are visible before one-click import and all switch after completion', async () => {
  const h = workspace({ content: placeholderXml });
  await h.initializeDefaultTemplateAssets();
  const placeholders = h.importSegments.value[1].videos;
  assert.equal(placeholders.length, 2);
  assert.deepEqual(
    Array.from(placeholders, (video) => video.source),
    ['asset://template/assets/DN001.mp4', 'asset://template/assets/DN002.mp4'],
  );
  assert.equal(placeholders.every((video) => !video.generatedInterview), true);
  assert.deepEqual(
    Array.from(placeholders[0].subSegmentItems, (item) => ({
      name: item.name,
      voiceOnly: item.voiceOnly,
    })),
    [
      { name: '子片段1', voiceOnly: true },
      { name: '子片段2', voiceOnly: false },
    ],
  );
  assert.equal(h.writes.length, 0);

  await h.applyInterviewVideoResult(response, 'same', placeholderXml, '/project/666', () => {});
  const completed = h.importSegments.value[1].videos;
  assert.equal(completed.length, 2);
  assert.deepEqual(
    Array.from(completed, (video) => video.source),
    [
      response.data.segments[0].sub_segments[1].media_url,
      response.data.segments[1].sub_segments[0].media_url,
    ],
  );
  assert.equal(completed.every((video) => video.generatedInterview), true);
});

test('a single XML segments entry is named main segment without a number', async () => {
  const h = workspace({
    content: `<template id="test"><media-asset special="true" id="only" name="采访">
      <segments duration="1000" offset="0"><subSegments asset-id="only-video" start="0" end="1000" voiceOnly="false" /></segments>
      <default-asset><asset id="only-video" filepath="template/assets/only.mp4" /></default-asset>
    </media-asset></template>`,
  });
  await h.initializeDefaultTemplateAssets();
  const special = h.importSegments.value.find((segment) => segment.special);
  assert.deepEqual(Array.from(special.videos, (video) => video.name), ['主片段']);
  assert.equal(special.videos[0].subSegmentItems[0].name, '子片段');
});

test('clicking a main segment previews its first video child and skips earlier audio children', () => {
  const selected = [];
  const handleClick = runInNewContext(
    `${functionCode('handleMaterialVideoItemClick')}\nhandleMaterialVideoItemClick`,
    {
      isMaterialSlotProcessing: () => false,
      selectVideoForTimeline: (video) => selected.push(video),
    },
  );
  const audio = { id: 'audio', voiceOnly: true };
  const video = { id: 'video', voiceOnly: false };
  const main = { interviewMainSegment: true, subSegmentItems: [audio, video] };
  handleClick({ special: true, name: '采访' }, main, 0);
  assert.equal(selected[0], video);
});

test('the exact taskId from video-submit is retained after a successful result write for avatar generation', async () => {
  const h = workspace();
  await h.applyInterviewVideoResult(response, 'same', xml, '/project/666', () => {}, 'exact-source-task');
  assert.equal(h.interviewAvatarStore.get('/project/666', 'same').sourceTaskId, 'exact-source-task');
});

test('reopening a filled interview project restores its audio and video without a new status request', async () => {
  const h = workspace({ content: filledXml });
  await h.initializeDefaultTemplateAssets();
  assert.equal(h.importSegments.value[1].videos.length, 2);
  assert.equal(h.narrationTimelineClips.value.length, 4);
  assert.equal(h.writes.length, 0);
});

test('the existing download action localizes an interview video in this project, never the template bucket', async () => {
  const h = workspace({ content: filledXml, existingAssetIds: [], invoke: async () => localXml });
  await h.initializeDefaultTemplateAssets();
  h.selectedVideoKey.value = h.importSegments.value[1].videos[0]
    .subSegmentItems.find((item) => !item.voiceOnly).id;
  h.selectedVideoSource.value = response.data.segments[0].sub_segments[1].media_url;
  h.selectedVideoOnlineOnly.value = true;
  await h.downloadSelectedOnlineVideo();
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].command, 'download_project_interview_video');
  assert.equal(h.writes[0].args.projectDir, '/project/666');
  assert.equal(h.writes[0].args.assetId, 'v1');
  assert.equal(h.selectedVideoSource.value, 'asset:///project/666/media/v1.mp4');
  assert.equal(h.selectedVideoOnlineOnly.value, false);
  assert.equal(h.selectedVideoDownloadLoading.value, false);
  assert.deepEqual(
    [...h.activeTemplateLocalInfo.value.existingAssetIds].sort(),
    ['v1', 'v2'],
  );
});

test('preview/export media preparation waits for downloads and refreshes online audio and video paths together', async () => {
  const h = workspace({
    content: filledXml,
    existingAssetIds: [],
    invoke: async () => ({ xml: localXml, downloadedCount: 4 }),
  });
  await h.initializeDefaultTemplateAssets();
  assert.equal(h.importSegments.value[1].videos[0].onlineOnly, true);
  await h.prepareCurrentProjectMedia();
  assert.equal(h.writes[0].command, 'prepare_project_audio');
  assert.equal(h.importSegments.value[1].videos[0].localPath, '/project/666/media/v1.mp4');
  assert.equal(h.importSegments.value[1].videos[0].source, 'asset:///project/666/media/v1.mp4');
  assert.equal(h.importSegments.value[1].videos[0].onlineOnly, false);
  assert.equal(h.importSegments.value[1].videos[0].remoteObjectPath, '');
  assert.equal(h.narrationTimelineClips.value[0].options[0].audioUrl, '/project/666/media/a1.wav');
  assert.deepEqual(
    [...h.activeTemplateLocalInfo.value.existingAssetIds].sort(),
    ['v1', 'v2'],
  );
});

test('media preparation filters progress by operation and reports whether downloads consumed the 5% phase', async () => {
  const progress = [];
  const h = workspace({
    content: filledXml,
    invoke: async (_command, args, emitProgress) => {
      emitProgress({ progressId: 'another-operation', progress: 90 });
      emitProgress({
        progressId: args.progressId,
        progress: 50,
        status: '正在下载工程音视频（1/2）',
      });
      return { xml: localXml, downloadedCount: 2 };
    },
  });
  const result = await h.prepareCurrentProjectMedia({
    progressId: 'preview-operation',
    onProgress: (payload) => progress.push(payload),
  });
  assert.equal(h.writes[0].args.progressId, 'preview-operation');
  assert.deepEqual(progress.map((payload) => payload.progress), [50]);
  assert.equal(result.downloadedCount, 2);
  assert.equal(h.activeTemplateLocalInfo.value.xmlContent, localXml);
});

test('preview/export rejects an unfinished avatar job before localizing media', async () => {
  const h = workspace({ content: filledXml, invoke: async () => localXml });
  h.interviewAvatarControllers.set('pending', { projectDir: '/project/666' });
  await assert.rejects(h.prepareCurrentProjectMedia(), /数字人正在生成/);
  assert.equal(h.writes.length, 0);
  assert.equal(h.activeTemplateLocalInfo.value.xmlContent, filledXml);
  h.interviewAvatarControllers.clear();
  h.interviewAvatarControllers.set('other-project', { projectDir: '/project/777' });
  await h.prepareCurrentProjectMedia();
  assert.equal(h.writes[0].command, 'prepare_project_audio');
});

test('preview/export waits for a queued interview mode write and its refresh before downloading', async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const h = workspace({ content: filledXml, invoke: async () => localXml });
  const writing = h.queueInterviewMediaWrite('/project/666', () => {}, async () => {
    await pending;
    return filledXml;
  });
  const preparing = h.prepareCurrentProjectMedia();
  await Promise.resolve();
  assert.equal(h.writes.length, 0);
  finish();
  await writing;
  await preparing;
  assert.equal(h.writes[0].command, 'prepare_project_audio');
  assert.equal(h.activeTemplateLocalInfo.value.xmlContent, localXml);
});

test('failed media downloads leave online sources intact, restore the button and stop composition preparation', async () => {
  const h = workspace({ content: filledXml, invoke: async () => { throw new Error('download failed'); } });
  await h.initializeDefaultTemplateAssets();
  h.selectedVideoKey.value = h.importSegments.value[1].videos[0]
    .subSegmentItems.find((item) => !item.voiceOnly).id;
  await h.downloadSelectedOnlineVideo();
  assert.deepEqual(h.errors, ['download failed']);
  assert.equal(h.selectedVideoDownloadLoading.value, false);
  assert.equal(h.importSegments.value[1].videos[0].onlineOnly, true);
  assert.equal(h.activeTemplateLocalInfo.value.xmlContent, filledXml);
  await assert.rejects(h.prepareCurrentProjectMedia(), /download failed/);
  assert.equal(h.activeTemplateLocalInfo.value.xmlContent, filledXml);
});

test('online interview assets use the existing locked attribute panel', () => {
  const online = ref(true);
  const locked = runInNewContext(bindingCode('selectedVideoPropertiesLocked'), {
    computed, selectedVideoOnlineOnly: online,
    activeProjectHasPaid: ref(false), materialImportRunning: ref(false),
    selectedVideoGeneratePath: ref(''),
  });
  assert.equal(locked.value, true);
  online.value = false;
  assert.equal(locked.value, false);
});

test('online generated interviews keep properties locked but allow duration offset dragging', () => {
  const online = ref(true);
  const interview = ref(true);
  const locked = runInNewContext(bindingCode('selectedVideoOffsetLocked'), {
    computed,
    activeProjectReadOnly: ref(false),
    materialImportRunning: ref(false),
    materialResetting: ref(false),
    selectedVideoOnlineOnly: online,
    selectedVideoIsInterview: interview,
  });
  assert.equal(locked.value, false);
  interview.value = false;
  assert.equal(locked.value, true);
});

test('leaving during result persistence cannot apply XML or videos to a different project', async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const h = workspace({ flush: () => pending });
  const task = h.applyInterviewVideoResult(response, 'same', xml, '/project/666', () => {
    if (h.activeProjectDir.value !== '/project/666') throw new Error('project changed');
  });
  h.activeProjectDir.value = '/project/777';
  finish();
  await assert.rejects(task, /project changed/);
  assert.equal(h.writes.length, 0);
  assert.equal(h.activeTemplateLocalInfo.value.xmlContent, xml);
});

test('online interview videos play directly while ordinary template videos keep their refresh behavior', async () => {
  const transformer = parse(readFileSync(new URL('../src/components/VideoTransformer.vue', import.meta.url), 'utf8')).descriptor;
  const transformerScript = compileScript(transformer, { id: 'interview-player-test' });
  const play = transformerScript.scriptSetupAst.find((node) => node.type === 'FunctionDeclaration' && node.id.name === 'play');
  const playCode = transformer.scriptSetup.content.slice(play.start, play.end);
  for (const sourceRefreshable of [false, true]) {
    let plays = 0;
    const emitted = [];
    const run = runInNewContext(`${playCode}\nplay`, {
      props: { onlineSource: true, sourceRefreshable, sourceExpiresAt: 0 },
      videoElement: { play: async () => { plays += 1; } },
      isReady: ref(true), ONLINE_SOURCE_REFRESH_MARGIN_MS: 60000,
      emit: (name) => emitted.push(name),
    });
    assert.equal(await run(), !sourceRefreshable);
    assert.equal(plays, sourceRefreshable ? 0 : 1);
    assert.deepEqual(emitted, sourceRefreshable ? ['source-refresh-request'] : []);
  }
});
