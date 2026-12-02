<script setup>
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { dirname, join } from '@tauri-apps/api/path';
import {
  open as openDialog,
  save as saveDialog,
} from '@tauri-apps/plugin-dialog';
import { openPath, revealItemInDir } from '@tauri-apps/plugin-opener';
import {
  copyProject,
  createProject,
  deleteProjects,
  downloadProjectCover,
  getProjectDetail,
  getMyProjects,
  previewProjectExport,
  recordProjectExport,
  renameProject,
  updateProject,
  uploadProjectCover,
} from '../api/project';
import {
  createNarrationTask,
  getNarrationScenePlanList,
  getNarrationVideoStatus,
  getNarrationVideoSubSegmentsStatus,
  getNarrationAvatarStatus,
  submitNarrationAvatar,
  submitNarrationVideo,
  submitNarrationVideoSubSegments,
} from '../api/narration';
import {
  downloadTemplateCover,
  favoriteTemplate,
  getFavoriteTemplates,
  getTemplateCategories,
  getTemplateDetail,
  getTemplates,
} from '../api/template';
import { getBosDownloadUrl, getUploadCredential } from '../api/file';
import { getVideoBitrateOptions } from '../api/dict';
import { encodeBase64Url } from '../config/windowsRuntime';
import { systemMessage } from '../utils/message';
import { canUseTemplateFactory } from '../utils/permissions';
import { getStoredUploadBucket } from '../utils/uploadBuckets';
import { uploadLocalMp4ToBos } from '../utils/baiduBosUpload';
import {
  getNarrationClipStyle,
  getNarrationDropdownLayout,
  parseNarrationScenePlanResponse,
} from '../utils/narrationScenePlan';
import {
  assertNarrationVideoResponse,
  parseSpecialVideoSegments,
  pollNarrationVideoStatus,
  throwIfNarrationVideoAborted,
} from '../utils/narrationVideo';
import {
  buildInterviewAvatarPatch,
  buildNarrationAvatarPayload,
  getInterviewAvatarPreviewMode,
  pollNarrationAvatarStatus,
} from '../utils/narrationAvatar';
import { createInterviewAvatarStore } from '../utils/interviewAvatarState';
import {
  buildInterviewVideoCandidateMediaPatch,
  buildInterviewVideoCandidatePayload,
  getInterviewVideoCandidateData,
  queryInterviewVideoCandidate,
} from '../utils/interviewVideoCandidates';
import {
  appendInterviewDiagnosticLog,
  summarizeInterviewError,
  summarizeInterviewMediaPatch,
  summarizeInterviewStatusResponse,
  summarizeRenderedInterviewSegment,
} from '../utils/interviewDiagnostics';
import { renameCachedProjectTemplate } from '../utils/projectTitle';
import {
  acknowledgeFavoriteTemplateUpdates,
  collectFavoriteTemplateUpdates,
  formatFavoriteTemplateUpdateMessage,
  isTemplateVersionOutdated,
} from '../utils/favoriteTemplateUpdates';
import {
  getProjectWorkspaceErrorMessage,
  isProjectWorkspaceMissingError,
} from '../utils/projectWorkspace';
import {
  buildInterviewMediaPatch,
  getInterviewTimelineClips,
  hasMissingSpecialMediaAssetVideo,
  hasSpecialMediaAsset,
  isTemplatePlaceholderVideoPath,
} from '../utils/interviewMedia';
import {
  buildNarrationTimelineFromRecording,
  createProjectAudioWriter,
  getNarrationExpectedTimeMs,
  normalizeAudioVolume,
  parseProjectAudioTracks,
  restoreNarrationAudio,
} from '../utils/projectAudio';
import { createTimedMediaTrackPlayer } from '../utils/timedMediaTrack';
import {
  DEFAULT_VIDEO_EXPORT_OPTION,
  orientVideoExportResolution,
  parseVideoExportDictionary,
} from '../utils/videoExportOptions';
import {
  ensureBeautyLutReady,
  ensureLutReady,
  getLutLocalPath,
  resolveLutIdFromStoredValue,
} from '../utils/lutCatalog';
import dingAudio from '../assets/ding.mp3';
import hotImage from '../assets/hot.png';
import logoImage from '../assets/logo.png';
import AccountCenterMenu from '../components/AccountCenterMenu.vue';
import AutoModeDialog from '../components/AutoModeDialog.vue';
import WholeVideoPreviewModal from '../components/WholeVideoPreviewModal.vue';
import AppIcon from '../components/AppIcon.vue';
import { IS_CUSTOM_DEPLOY, resolveDeployTitle } from '../config/deployTarget';

const VideoTransformer = defineAsyncComponent(
  () => import('../components/VideoTransformer.vue'),
);

// 页面对外事件与远程/本地资源配置。
const emit = defineEmits(['logout']);
const route = useRoute();
const router = useRouter();
const autoModeVisible = ref(false);
const changingAutoMode = ref(false);
onBeforeRouteLeave(() => !autoModeVisible.value && !changingAutoMode.value);
const GLOBAL_TIMELINE_VISIBLE = true;
const PROJECT_COPY_RECOVERY_STORAGE_KEY = 'aicut-pending-project-copy';
const NARRATION_TASK_STORAGE_KEY = 'aicut-narration-task-db-ids';
const NARRATION_SCENE_PLAN_POLL_INTERVAL_MS = 3000;
const NEWBORN_TEMPLATE_CATEGORY_ID = 1;
const NEWBORN_BEAUTY_CONFIRMATION_ENABLED = false;
const PROJECT_MEDIA_PREPARATION_PROGRESS_EVENT =
  'project-media-preparation-progress';
const PROJECT_MEDIA_PREPARATION_PROGRESS_SIZE = 5;
const FAVORITE_TEMPLATE_UPDATE_NOTICE_STORAGE_KEY =
  'aicut-favorite-template-update-notices-v1';

// 模板列表、收藏列表及请求状态。
const categories = ref([]);
const recommendationCards = ref([]);
const favoriteTemplates = ref([]);
const templateSearchKeyword = ref('');
const subtopics = ref([]);
const activeTemplateSegments = ref([]);
const templatesLoading = ref(false);
const recommendationsLoading = ref(false);
const favoritesLoading = ref(false);
let templateRequestId = 0;
let recommendationRequestId = 0;
let templateSearchTimer = null;
const templateCoverUrls = new Map();
const templateCoverRequests = new Map();
let templateCoverCacheGeneration = 0;
const projectCoverUrls = new Map();
const projectCoverRequests = new Map();

// 工作区导航、弹窗和当前模板状态。
const activeCategory = ref(-1);
const sidebarHidden = ref(true);
const currentViewState = ref('subtopics');
const mainMode = ref('grid');
const activeTemplateName = ref('');
const previewTitle = ref('');
const previewSubtitle = ref('');
const previewModalVisible = ref(false);
const templateDetailLoading = ref(false);
const startEditingLoading = ref(false);
const templateDownloadVisible = ref(false);
const templateDownloadCanceling = ref(false);
const templateDownloadTitle = ref('');
const templateDownloadStatus = ref('');
const templateDownloadProgress = ref(0);
const templateDownloadDownloadedBytes = ref(0);
const templateDownloadTotalBytes = ref(0);
const templateDownloadCancelRequested = ref(false);
const activeDownloadId = ref('');
const activeTemplateId = ref('');
const activeTemplateIsNewborn = ref(false);
const activeTemplateExportCredit = ref(0);
const activeTemplateLocalInfo = ref(null);
const LANDSCAPE_TEMPLATE_CANVAS = Object.freeze({
  width: 1920,
  height: 1080,
  editorWidth: 960,
  editorHeight: 540,
  orientation: 'landscape',
});
function parseTemplateResolution(xmlContent) {
  const content = String(xmlContent || '').trim();
  if (!content) return null;

  const xml = new DOMParser().parseFromString(content, 'text/xml');
  if (xml.querySelector('parsererror')) return null;

  const resolution = String(
    xml.querySelector('video > resolution')?.textContent || '',
  ).trim();
  const match = resolution.match(/^(\d+)\s*[xX*×]\s*(\d+)$/);
  if (!match) return null;

  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width <= 0 || height <= 0) return null;

  return { width, height };
}

function parseTemplateCanvas(xmlContent) {
  const resolution = parseTemplateResolution(xmlContent);
  if (!resolution) return LANDSCAPE_TEMPLATE_CANVAS;

  const isPortrait = resolution.height > resolution.width;

  return {
    width: resolution.width,
    height: resolution.height,
    editorWidth: isPortrait ? 540 : 960,
    editorHeight: isPortrait ? 960 : 540,
    orientation: isPortrait ? 'portrait' : 'landscape',
  };
}

function parseTemplateVideoDurationMs(xmlContent) {
  const content = String(xmlContent || '').trim();
  if (!content) return 0;
  const xml = new DOMParser().parseFromString(content, 'text/xml');
  if (xml.querySelector('parsererror')) return 0;
  const duration = Number(
    xml.querySelector('template > video > duration')?.textContent ||
      xml.querySelector('video > duration')?.textContent,
  );
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

const activeTemplateDurationMs = computed(() =>
  parseTemplateVideoDurationMs(activeTemplateLocalInfo.value?.xmlContent),
);
const activeTemplateCanvas = computed(() =>
  parseTemplateCanvas(activeTemplateLocalInfo.value?.xmlContent),
);
const activeTemplateResolution = computed(
  () =>
    parseTemplateResolution(activeTemplateLocalInfo.value?.xmlContent) ||
    activeTemplateCanvas.value,
);
const originalTemplateXmlContent = ref('');
const activeProjectFileXmlContent = ref('');
const activeTemplateDemoSource = ref('');
const templateOnlineUrlCache = new Map();
const templateOnlineUrlRequests = new Map();
const interviewMediaProxyUrlCache = new Map();
const interviewMediaProxyRequests = new Map();
const TEMPLATE_ASSETS_ONLINE_CACHE_MODE = 'assets-online';
const LEGACY_TEMPLATE_ONLINE_CACHE_MODE = 'row-online';
const TEMPLATE_ONLINE_URL_REFRESH_MARGIN_MS = 60 * 1000;
let activeTemplateDemoRequestId = 0;
let activeTemplateDemoErrorRetryCount = 0;
let pendingModalPreviewSeekTime = null;

function supportsTemplateOnlineFallback(localInfo) {
  return [
    TEMPLATE_ASSETS_ONLINE_CACHE_MODE,
    LEGACY_TEMPLATE_ONLINE_CACHE_MODE,
  ].includes(String(localInfo?.cacheMode || ''));
}

function usesOnlineTemplateDemo(localInfo) {
  return (
    supportsTemplateOnlineFallback(localInfo) &&
    !String(localInfo?.localDemoPath || '').trim()
  );
}
const activeProjectDir = ref('');
const activeBackendProjectId = ref('');
let activeNarrationTaskProjectId = '';
let activeNarrationTaskDbId = '';
let pendingNarrationScenePlanTaskId = '';
let pendingNarrationScenePlanProjectId = '';
let narrationScenePlanPollTimer = null;
let narrationScenePlanPollGeneration = 0;
let narrationScenePlanTaskId = '';
const narrationScenePlan = ref(null);
const narrationScenePlanLoading = ref(false);
const narrationScenePlanError = ref('');
const narrationAudioSelections = reactive({});
const projectAudioTracks = computed(() =>
  parseProjectAudioTracks(activeTemplateLocalInfo.value?.xmlContent),
);
const projectAudioPreparing = ref(false);
const projectAudioWriter = createProjectAudioWriter({
  save: (projectDir, patch) => invoke('update_project_audio_tracks', { projectDir, patch }),
  onSaved: (projectDir, xml) => {
    if (projectDir === activeProjectDir.value) applyActiveProjectTemplateXml(xml);
  },
  onError: (error) => systemMessage.error(`音频设置保存失败：${error?.message || String(error)}`),
});
const narrationAudioPreviewKey = ref('');
let narrationAudioPreviewPlayer = null;
let narrationAudioPreviewClipId = '';
let narrationAudioPreviewGeneration = 0;
const narrationTrackPlaying = ref(false);
let narrationTrackPlayer = null;
const activeProjectExported = ref(false);
const activeProjectIsLatest = ref(false);
const activeProjectHasPaid = ref(false);
const projectCopying = ref(false);
const editingFromDraftLibrary = ref(false);
const favoriteTemplateIds = ref(new Set());
const favoriteUpdatingIds = ref(new Set());
const timelineCollapsed = ref(true);
const showFinishedControls = ref(false);
const selectedVideoName = ref('');
const selectedVideoKey = ref('');
const selectedVideoAssetId = ref('');
const selectedInterviewMediaAssetId = ref('');
const selectedInterviewSegmentIndex = ref(-1);
const selectedInterviewMainSegmentKey = ref('');
const selectedStyleName = ref('');
const defaultSubtitleText = '';
const subtitleText = ref(defaultSubtitleText);
const catchWeekItemText = ref('');
const catchWeekMeaningText = ref('');
const subtitleApplying = ref(false);
const EMPTY_SUBTITLE_EDITOR_CONFIG = Object.freeze({
  mode: 'none',
  plainText: '',
  itemText: '',
  itemMaxLength: 0,
  moralLines: [],
});

function readSubtitleDefault(subtitle) {
  return String(
    subtitle?.querySelector('default')?.textContent ||
      subtitle?.getAttribute('text') ||
      '',
  ).trim();
}

function parseSubtitleEditorConfig(xmlContent) {
  const content = String(xmlContent || '').trim();
  if (!content) return EMPTY_SUBTITLE_EDITOR_CONFIG;
  const xml = new DOMParser().parseFromString(content, 'text/xml');
  if (xml.querySelector('parsererror')) return EMPTY_SUBTITLE_EDITOR_CONFIG;
  const subtitles = Array.from(xml.querySelectorAll('subtitle'));
  if (!subtitles.length) return EMPTY_SUBTITLE_EDITOR_CONFIG;

  const item = subtitles.find(
    (subtitle) => subtitle.getAttribute('type') === 'drawLotsItem',
  );
  const morals = subtitles.filter(
    (subtitle) => subtitle.getAttribute('type') === 'drawLotsMoral',
  );
  if (item && morals.length) {
    const itemMaxLength = Number(item.querySelector('maxlen')?.textContent);
    return {
      mode: 'drawLots',
      plainText: '',
      itemText: readSubtitleDefault(item),
      itemMaxLength:
        Number.isInteger(itemMaxLength) && itemMaxLength > 0
          ? itemMaxLength
          : 0,
      moralLines: morals.map(readSubtitleDefault),
    };
  }

  const onlyUntyped = subtitles.every(
    (subtitle) => !String(subtitle.getAttribute('type') || '').trim(),
  );
  if (onlyUntyped) {
    return {
      mode: 'plain',
      plainText: readSubtitleDefault(subtitles[0]),
      itemText: '',
      itemMaxLength: 0,
      moralLines: [],
    };
  }
  return EMPTY_SUBTITLE_EDITOR_CONFIG;
}

const activeSubtitleEditorConfig = computed(() =>
  parseSubtitleEditorConfig(activeTemplateLocalInfo.value?.xmlContent),
);
const showPlainSubtitleEditor = computed(
  () => activeSubtitleEditorConfig.value.mode === 'plain',
);
const showDrawLotsSubtitleEditor = computed(
  () => activeSubtitleEditorConfig.value.mode === 'drawLots',
);
const drawLotsItemMaxLength = computed(
  () => activeSubtitleEditorConfig.value.itemMaxLength || 0,
);
const subtitleEditorHydrationKey = computed(() => {
  const config = activeSubtitleEditorConfig.value;
  return JSON.stringify([
    activeProjectDir.value,
    config.mode,
    config.plainText,
    config.itemText,
    config.itemMaxLength,
    config.moralLines,
  ]);
});
watch(
  subtitleEditorHydrationKey,
  () => {
    if (!activeProjectDir.value) return;
    const config = activeSubtitleEditorConfig.value;
    if (config.mode === 'plain') {
      subtitleText.value = config.plainText;
    } else if (config.mode === 'drawLots') {
      catchWeekItemText.value = config.itemText;
      catchWeekMeaningText.value = config.moralLines.join('\n');
    }
  },
  { immediate: true },
);
const timelinePulse = ref(false);
const activeAudioDropdownClipId = ref('');
const hoveredAudioOption = ref(null);
const hoveredNarrationClipText = ref(null);
const activeNarrationAudioOptions = computed(() =>
  getNarrationAudioOptions(activeAudioDropdownClipId.value),
);
const audioDropdownLayout = ref(null);
const activeTrackVolumeId = ref('');
const trackVolumes = reactive({
  'background-audio': 100,
  'narration-audio': 100,
});
const trackVolumePopupStyle = reactive({
  top: '0px',
  left: '0px',
});
const activeInterviewSegmentId = ref('');
const interviewSegmentPopupStyle = reactive({
  top: '0px',
  left: '0px',
});
let interviewSegmentPopupHideTimer = null;
const trackVolumeProgressRef = ref(null);
const trackVolumeDragging = ref(false);
function toggleAudioDropdown(clipId, event) {
  if (projectAudioControlsLocked.value) return;
  const willOpen = activeAudioDropdownClipId.value !== clipId;
  activeAudioDropdownClipId.value = willOpen ? clipId : '';
  hoveredAudioOption.value = null;
  activeTrackVolumeId.value = '';

  if (!willOpen) return;

  const trigger = event.currentTarget;
  const clip = trigger.closest('.audio-track-clip') || trigger;
  audioDropdownLayout.value = getNarrationDropdownLayout(
    clip.getBoundingClientRect(),
    window.innerWidth,
    window.innerHeight,
  );
}

function getNarrationAudioOptions(clipId) {
  return (
    narrationTimelineClips.value.find((clip) => clip.id === clipId)
      ?.options || []
  );
}

function getSelectedNarrationAudio(clipId) {
  const options = getNarrationAudioOptions(clipId);
  return (
    options.find((option) => option.id === narrationAudioSelections[clipId]) ||
    options[0] ||
    null
  );
}

function showNarrationClipText(clip, event) {
  if (clip.selectable !== false) return;
  const text = clip.options?.[0]?.audioText?.trim();
  if (!text) return;

  const rect = event.currentTarget.getBoundingClientRect();
  const gap = 8;
  const width = Math.min(230, window.innerWidth - gap * 2);
  const spaceAbove = rect.top - gap * 2;
  const spaceBelow = window.innerHeight - rect.bottom - gap * 2;
  const above = spaceAbove >= spaceBelow;

  hoveredNarrationClipText.value = {
    name: clip.name,
    text,
    style: {
      width: `${width}px`,
      left: `${Math.max(gap, Math.min(rect.left, window.innerWidth - width - gap))}px`,
      ...(above
        ? { bottom: `${window.innerHeight - rect.top + gap}px` }
        : { top: `${rect.bottom + gap}px` }),
    },
  };
}

function hideNarrationClipText() {
  hoveredNarrationClipText.value = null;
}

function hideNarrationPopups() {
  activeAudioDropdownClipId.value = '';
  hoveredAudioOption.value = null;
  hideNarrationClipText();
}

function selectNarrationAudio(clipId, option) {
  if (projectAudioControlsLocked.value) return;
  stopNarrationTrackPlayback();
  stopNarrationAudioPreview();
  narrationAudioSelections[clipId] = option.id;
  activeAudioDropdownClipId.value = '';
  hoveredAudioOption.value = null;
  const clip = narrationTimelineClips.value.find((item) => item.id === clipId);
  if (clip) queueProjectAudioPatch({ clipUpdates: [{
    index: clip.xmlIndex,
    startTimeMs: clip.startTimeMs,
    endTimeMs: clip.endTimeMs,
    filepath: option.audioUrl,
    optionId: option.id,
  }] });
}

function stopNarrationAudioPreview() {
  narrationAudioPreviewGeneration += 1;
  if (narrationAudioPreviewPlayer) {
    narrationAudioPreviewPlayer.onended = null;
    narrationAudioPreviewPlayer.onerror = null;
    narrationAudioPreviewPlayer.pause();
    narrationAudioPreviewPlayer.removeAttribute('src');
    narrationAudioPreviewPlayer.load();
    narrationAudioPreviewPlayer = null;
  }
  narrationAudioPreviewKey.value = '';
  narrationAudioPreviewClipId = '';
}

function syncNarrationAudioPreviewVolume() {
  if (narrationAudioPreviewPlayer) {
    narrationAudioPreviewPlayer.volume = getNarrationTrackClipVolume({
      id: narrationAudioPreviewClipId,
    });
  }
  narrationTrackPlayer?.syncVolume();
}

async function toggleNarrationAudioPreview(clipId, option) {
  if (!option?.audioUrl) return;
  const key = `${clipId}:${option.id}`;
  if (narrationAudioPreviewKey.value === key) {
    stopNarrationAudioPreview();
    return;
  }
  stopNarrationTrackPlayback();
  stopNarrationAudioPreview();
  const generation = narrationAudioPreviewGeneration;
  const source = /^https?:\/\//i.test(option.audioUrl)
    ? option.audioUrl
    : resolveTemplateVideoSource(option.audioUrl);
  const audio = new Audio(source);
  narrationAudioPreviewPlayer = audio;
  narrationAudioPreviewClipId = clipId;
  narrationAudioPreviewKey.value = key;
  syncNarrationAudioPreviewVolume();
  const onError = () => {
    if (generation !== narrationAudioPreviewGeneration) return;
    stopNarrationAudioPreview();
    systemMessage.error('旁白音频播放失败，请稍后重试');
  };
  audio.onerror = onError;
  audio.onended = () => {
    if (generation === narrationAudioPreviewGeneration) {
      stopNarrationAudioPreview();
    }
  };
  try {
    await audio.play();
  } catch {
    onError();
  }
}

function getNarrationTrackClipSource(clip) {
  const rawSource = clip?.mediaType === 'video' || clip?.voiceOnly === false
    ? clip.filepath
    : getSelectedNarrationAudio(clip?.id)?.audioUrl || clip?.filepath;
  const source = String(rawSource || '').trim();
  if (!source) return '';
  return /^(?:https?:|blob:|data:|asset:)/i.test(source)
    ? source
    : resolveTemplateVideoSource(source);
}

async function resolveInterviewMediaProxySource(source) {
  const remoteSource = String(source || '').trim();
  if (!/^https:\/\//i.test(remoteSource)) return remoteSource;
  const cached = interviewMediaProxyUrlCache.get(remoteSource);
  if (cached) return cached;
  const pending = interviewMediaProxyRequests.get(remoteSource);
  if (pending) return pending;

  const request = invoke('register_interview_media_proxy', {
    sourceUrl: remoteSource,
  })
    .then((result) => {
      const proxyUrl = String(result?.proxyUrl || '').trim();
      if (!proxyUrl) throw new Error('原生层未返回采访媒体代理地址');
      interviewMediaProxyUrlCache.set(remoteSource, proxyUrl);
      return proxyUrl;
    })
    .finally(() => interviewMediaProxyRequests.delete(remoteSource));
  interviewMediaProxyRequests.set(remoteSource, request);
  return request;
}

function isTemplateNarrationBosFallbackPath(filePath) {
  const value = String(filePath || '').trim();
  if (!value || /^(?:https?:|blob:|data:|asset:|file:)/i.test(value)) return false;
  const normalized = value.replaceAll('\\', '/').replace(/\/+/g, '/');
  const absolute = /^(?:[a-zA-Z]:\/|\/\/|\/)/.test(normalized);
  if (!absolute) return true;
  return /\/aicut\/template\/[^/]+\/assets\/[^/]+$/i.test(normalized);
}

function getNarrationTrackBosObjectPath(clip) {
  if (!supportsTemplateOnlineFallback(activeTemplateLocalInfo.value)) return '';
  const filePath = String(clip?.filepath || '').trim();
  if (!isTemplateNarrationBosFallbackPath(filePath)) return '';
  return getTemplateAssetRemoteInfo(filePath)?.objectPath || '';
}

async function getNarrationTrackFallbackSource(clip, { attempt = 0 } = {}) {
  const interviewSource = String(clip?.filepath || '').trim();
  if (clip?.segmentId && /^https:\/\//i.test(interviewSource)) {
    return resolveInterviewMediaProxySource(interviewSource);
  }
  const objectPath = getNarrationTrackBosObjectPath(clip);
  if (!objectPath) return '';
  const entry = await getTemplateOnlineUrl(objectPath, {
    force: Number(attempt) > 0,
  });
  return entry.url;
}

function getNarrationTrackClipVolume(clip) {
  if (clip?.segmentId || clip?.mediaType === 'video' || clip?.voiceOnly === false) {
    return normalizeAudioVolume(trackVolumes['narration-audio']) / 100;
  }
  return normalizeAudioVolume(trackVolumes[clip?.id] ?? clip?.volume) / 100;
}

function createNarrationTrackMedia(clip) {
  if (clip?.mediaType === 'video' || clip?.voiceOnly === false) {
    const video = document.createElement('video');
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    return video;
  }
  return new Audio();
}

function getNarrationTrackPlayer() {
  if (narrationTrackPlayer) return narrationTrackPlayer;
  narrationTrackPlayer = createTimedMediaTrackPlayer({
    createMedia: createNarrationTrackMedia,
    requestFrame: (callback) => window.requestAnimationFrame(callback),
    cancelFrame: (frame) => window.cancelAnimationFrame(frame),
    now: () => performance.now(),
    maxFallbackAttempts: 2,
    getFallbackSource: getNarrationTrackFallbackSource,
    getVolume: getNarrationTrackClipVolume,
    onTime: (seconds) => {
      audioTimelinePlayheadTime.value = Math.max(
        0,
        Math.min(audioTimelineDuration.value, Number(seconds) || 0),
      );
    },
    onPlayingChange: (playing) => {
      narrationTrackPlaying.value = playing;
    },
    onError: (error) => {
      systemMessage.error(error?.message || '旁白轨道播放失败');
    },
  });
  return narrationTrackPlayer;
}

function stopNarrationTrackPlayback() {
  narrationTrackPlayer?.stop();
  narrationTrackPlaying.value = false;
}

async function toggleNarrationTrackPlayback() {
  if (narrationTrackPlaying.value) {
    stopNarrationTrackPlayback();
    return;
  }
  if (!narrationTrackHasPlayableMedia.value) {
    systemMessage.error('当前旁白轨道暂无可播放的音视频');
    return;
  }

  stopNarrationAudioPreview();
  mainVideoRef.value?.pause?.();
  videoTransformerRef.value?.pause?.();
  modalVideoRef.value?.pause?.();
  updatePlayerControls();

  const durationMs = activeTemplateDurationMs.value;
  let startTimeMs = Math.max(0, Number(audioTimelinePlayheadTime.value) || 0) * 1000;
  if (startTimeMs >= durationMs - 1) {
    startTimeMs = 0;
    audioTimelinePlayheadTime.value = 0;
  }
  let playbackClips;
  try {
    playbackClips = await Promise.all(
      narrationTrackPlaybackClips.value.map(async (clip) => {
        if (!clip.segmentId || !/^https:\/\//i.test(String(clip.source || ''))) {
          return clip;
        }
        return {
          ...clip,
          source: await resolveInterviewMediaProxySource(clip.source),
        };
      }),
    );
  } catch (error) {
    systemMessage.error(error?.message || '采访音视频代理初始化失败');
    return;
  }
  await getNarrationTrackPlayer().play({
    clips: playbackClips,
    startTimeMs,
    durationMs,
  });
}

function toggleTrackVolumePopup(trackId, event) {
  if (projectAudioControlsLocked.value) return;
  hideNarrationClipText();
  const willOpen = activeTrackVolumeId.value !== trackId;
  activeTrackVolumeId.value = willOpen ? trackId : '';
  activeAudioDropdownClipId.value = '';
  hoveredAudioOption.value = null;

  if (!willOpen) return;

  const buttonRect = event.currentTarget.getBoundingClientRect();
  const popupWidth = 34;
  const popupHeight = 90;
  const viewportGap = 8;
  const left = Math.max(
    viewportGap,
    Math.min(
      buttonRect.left + buttonRect.width / 2 - popupWidth / 2,
      window.innerWidth - popupWidth - viewportGap,
    ),
  );
  const top =
    buttonRect.top - popupHeight - 6 >= viewportGap
      ? buttonRect.top - popupHeight - 6
      : buttonRect.bottom + 6;

  trackVolumePopupStyle.left = `${left}px`;
  trackVolumePopupStyle.top = `${top}px`;
}

function cancelInterviewSegmentPopupHide() {
  if (!interviewSegmentPopupHideTimer) return;
  window.clearTimeout(interviewSegmentPopupHideTimer);
  interviewSegmentPopupHideTimer = null;
}

function hideInterviewSegmentPopup() {
  cancelInterviewSegmentPopupHide();
  activeInterviewSegmentId.value = '';
}

function scheduleInterviewSegmentPopupHide() {
  cancelInterviewSegmentPopupHide();
  interviewSegmentPopupHideTimer = window.setTimeout(() => {
    interviewSegmentPopupHideTimer = null;
    activeInterviewSegmentId.value = '';
  }, 160);
}

function showInterviewSegmentPopup(group, event) {
  cancelInterviewSegmentPopupHide();
  activeInterviewSegmentId.value = group.id;
  const rect = event.currentTarget.getBoundingClientRect();
  const popupWidth = 286;
  const popupHeight = 88;
  const viewportGap = 8;
  const left = Math.max(
    viewportGap,
    Math.min(
      rect.left + rect.width / 2 - popupWidth / 2,
      window.innerWidth - popupWidth - viewportGap,
    ),
  );
  const top = rect.top - popupHeight - 8 >= viewportGap
    ? rect.top - popupHeight - 8
    : rect.bottom + 8;
  interviewSegmentPopupStyle.left = `${left}px`;
  interviewSegmentPopupStyle.top = `${top}px`;
}

function adjustTrackVolume(trackId, change) {
  if (projectAudioControlsLocked.value) return;
  const currentVolume = Number(trackVolumes[trackId]) || 0;
  trackVolumes[trackId] = Math.min(100, Math.max(0, currentVolume + change));
  persistAudioVolume(trackId);
  syncNarrationAudioPreviewVolume();
}

function setTrackVolumeFromClientY(clientY) {
  if (projectAudioControlsLocked.value) return;
  const targetId = activeTrackVolumeId.value;
  const progress = trackVolumeProgressRef.value;
  if (!targetId || !progress) return;

  const rect = progress.getBoundingClientRect();
  const ratio = rect.height
    ? Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height))
    : 0;
  trackVolumes[targetId] = Math.round(ratio * 100);
  persistAudioVolume(targetId);
  syncNarrationAudioPreviewVolume();
}

function startTrackVolumeDrag(event) {
  if (projectAudioControlsLocked.value) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.setPointerCapture?.(event.pointerId);
  trackVolumeDragging.value = true;
  setTrackVolumeFromClientY(event.clientY);

  if (trackVolumeMoveHandler) {
    window.removeEventListener('pointermove', trackVolumeMoveHandler);
  }
  if (trackVolumeUpHandler) {
    window.removeEventListener('pointerup', trackVolumeUpHandler);
  }

  trackVolumeMoveHandler = (moveEvent) => {
    setTrackVolumeFromClientY(moveEvent.clientY);
  };
  trackVolumeUpHandler = () => {
    trackVolumeDragging.value = false;
    window.removeEventListener('pointermove', trackVolumeMoveHandler);
    window.removeEventListener('pointerup', trackVolumeUpHandler);
    trackVolumeMoveHandler = null;
    trackVolumeUpHandler = null;
  };

  window.addEventListener('pointermove', trackVolumeMoveHandler);
  window.addEventListener('pointerup', trackVolumeUpHandler);
}

const DEMO_SUBTITLE_TRACK_CLIPS = Object.freeze([
  {
    id: 'subtitle-1',
    label: '字幕 01',
    text: '欢迎来到本期视频，今天我们一起看看这个功能如何使用。',
    style: { flex: '11 1 0', marginLeft: '0' },
  },
  {
    id: 'subtitle-2',
    label: '字幕 02',
    text: '首先导入需要编辑的视频素材，并把它添加到时间轴。',
    style: { flex: '16 1 0', marginLeft: '6px' },
  },
  {
    id: 'subtitle-3',
    label: '字幕 03',
    text: '选中画面后，可以自由调整位置、大小和旋转角度。',
    style: { flex: '9 1 0', marginLeft: '13px' },
  },
  {
    id: 'subtitle-4',
    label: '字幕 04',
    text: '属性面板还提供了肤色、磨皮、美白等美颜设置。',
    style: { flex: '14 1 0', marginLeft: '4px' },
  },
  {
    id: 'subtitle-5',
    label: '字幕 05',
    text: '音频轨道可以为不同片段选择对应的音乐和音效。',
    style: { flex: '12 1 0', marginLeft: '17px' },
  },
  {
    id: 'subtitle-6',
    label: '字幕 06',
    text: '完成编辑后，请预览并检查画面、字幕与声音是否同步。',
    style: { flex: '15 1 0', marginLeft: '9px' },
  },
  {
    id: 'subtitle-7',
    label: '字幕 07',
    text: '确认无误后即可导出视频，感谢观看，我们下期再见。',
    style: { flex: '17 1 0', marginLeft: '12px' },
  },
]);
const hoveredSubtitleClip = ref(null);
const subtitleTextPopupStyle = reactive({
  top: '0px',
  left: '0px',
});

function showSubtitleClipText(clip, event) {
  const iconRect = event.currentTarget.getBoundingClientRect();
  const popupWidth = 240;
  const popupHeight = 88;
  const viewportGap = 8;
  const left =
    iconRect.right + viewportGap + popupWidth <= window.innerWidth
      ? iconRect.right + viewportGap
      : Math.max(viewportGap, iconRect.left - popupWidth - viewportGap);
  const top = Math.max(
    viewportGap,
    Math.min(
      iconRect.top - popupHeight - viewportGap,
      window.innerHeight - popupHeight - viewportGap,
    ),
  );

  subtitleTextPopupStyle.left = `${left}px`;
  subtitleTextPopupStyle.top = `${top}px`;
  hoveredSubtitleClip.value = clip;
}

function hideSubtitleClipText() {
  hoveredSubtitleClip.value = null;
}

// 工程库、收藏夹和账户表单状态。
const draftLibraryVisible = ref(false);
const finishedLibraryVisible = ref(false);
const favoriteTemplateUpdateNoticeVisible = ref(false);
const favoriteTemplateUpdateItems = ref([]);
const favoriteTemplateUpdateMessage = computed(() =>
  formatFavoriteTemplateUpdateMessage(favoriteTemplateUpdateItems.value),
);
const projectTemplateUpdateNoticeVisible = ref(false);
const draftFilter = ref('all');
const activeFavoriteFilter = ref('all');
const editingDraftId = ref('');
const draftEditTitle = ref('');
const draftRenamingId = ref('');
const draftBatchDeleteMode = ref(false);
const draftDeleteConfirmVisible = ref(false);
const draftDeleting = ref(false);
const draftOpeningId = ref('');
const selectedDraftProjectIds = ref(new Set());
const draftTitleInputRefs = new Map();
// 导出、素材替换确认及全局交互句柄。
const exportModalVisible = ref(false);
const exportState = ref('confirm');
const exportProgress = ref(0);
const exportStatus = ref('正在渲染视频文件...');
const exportRunning = ref(false);
const exportPreparing = ref(false);
const exportFingerprints = ref(null);
const exportNeedDeduct = ref(false);
const exportPreviewCredit = ref(0);
const exportVideoResolutionOptions = ref([DEFAULT_VIDEO_EXPORT_OPTION]);
const selectedExportResolutionCode = ref(DEFAULT_VIDEO_EXPORT_OPTION.code);
const selectedExportBitrateKey = ref(DEFAULT_VIDEO_EXPORT_OPTION.bitrates[0].key);
const exportVideoOptionsLoading = ref(false);
const exportVideoOptionsDisabled = ref(true);
const exportVideoOptionsError = ref('');
const selectedExportResolutionOption = computed(() =>
  exportVideoResolutionOptions.value.find(
    (option) => option.code === selectedExportResolutionCode.value,
  ) || exportVideoResolutionOptions.value[0] || DEFAULT_VIDEO_EXPORT_OPTION,
);
const exportVideoBitrateOptions = computed(
  () => selectedExportResolutionOption.value.bitrates || [],
);
const selectedExportBitrateOption = computed(() =>
  exportVideoBitrateOptions.value.find(
    (option) => option.key === selectedExportBitrateKey.value,
  ) || exportVideoBitrateOptions.value[0] || DEFAULT_VIDEO_EXPORT_OPTION.bitrates[0],
);
const adaptiveDurationConfirmVisible = ref(false);
const adaptiveDurationConfirmCount = ref(0);
const pendingAdaptiveDurationAction = ref('');
const exportSelectedDir = ref('');
const exportSelectedPath = ref('');
const exportOutputPath = ref('');
const projectPreviewModalVisible = ref(false);
const projectPreviewRunning = ref(false);
const projectPreviewProgress = ref(0);
const projectPreviewStatus = ref('正在准备预览...');
const projectPreviewSource = ref('');
const defaultTemplateExportConfirmVisible = ref(false);
const pendingDefaultTemplateAction = ref('');
const pendingDefaultTemplateTasks = ref([]);
const importOverwriteConfirmVisible = ref(false);
const pendingImportSegment = ref(null);
const importRepeatConfirmVisible = ref(false);
const pendingRepeatImport = ref(null);
const newbornBeautyConfirmVisible = ref(false);
const newbornBeautyApplyAll = ref(false);
const newbornBeautyConfirming = ref(false);
const materialImportRunning = ref(false);
const materialImportPendingCount = ref(0);
const activeOneClickImportTargetKey = ref('');
const materialSlotTaskStates = reactive({});
const collapsedSegmentCollectionIds = ref(new Set());
const specialMediaAssetUploadIds = reactive(new Set());
const specialMediaAssetTranscodingIds = reactive(new Set());
const interviewAvatarProcessingIds = reactive(new Set());
const interviewVideoCandidateProcessingIds = reactive(new Set());
const materialProcessingBusy = computed(
  () =>
    materialImportRunning.value ||
    specialMediaAssetUploadIds.size > 0 ||
    interviewAvatarProcessingIds.size > 0 ||
    interviewVideoCandidateProcessingIds.size > 0,
);
const specialMediaAssetControllers = new Map();
const interviewAvatarControllers = new Map();
const interviewVideoCandidateControllers = new Map();
const interviewVideoCandidateStates = reactive(new Map());
let interviewMediaWriteQueue = Promise.resolve();
const interviewAvatarStore = createInterviewAvatarStore({
  onSaveError: () => systemMessage.error('采访任务信息本地保存失败，重启后需重新导入素材'),
});
const DEFAULT_INTERVIEW_AVATAR_STATE = Object.freeze({
  mode: 'original', loading: false, submitted: false,
});
const DEFAULT_INTERVIEW_VIDEO_CANDIDATE_STATE = Object.freeze({
  options: [], selectedIndex: 0, loading: false,
});
let exportInterval = null;
let exportPreparedMediaProgress = 0;
let exportFinishedAudio = null;
let exportFinishedAudioContext = null;
let exportFinishedAudioBuffer = null;
let exportFinishedAudioBufferLoading = null;
let exportFinishedSoundKeepAlive = null;
let projectPreviewProgressUnlisten = null;
let pendingNewbornMaterialAction = null;
let activeMaterialImportController = null;
let materialImportTaskSequence = 0;
let timelineMoveHandler = null;
let timelineUpHandler = null;
let timelinePlayheadMoveHandler = null;
let timelinePlayheadUpHandler = null;
let audioTimelinePlayheadMoveHandler = null;
let audioTimelinePlayheadUpHandler = null;
let trackVolumeMoveHandler = null;
let trackVolumeUpHandler = null;
let modalPreviewProgressMoveHandler = null;
let modalPreviewProgressUpHandler = null;
let playerResizeFrame = null;
let playerResizeTimer = null;
let playerResizeObserver = null;
let offsetPersistTimer = null;
let projectUpdateTimer = null;
let pendingProjectUpdate = null;
let projectUpdateInFlight = Promise.resolve(true);
let projectUpdateInFlightProjectId = '';
let assetPropertyPersistTimer = null;
let assetPropertyPersistPromise = null;
const pendingAssetPropertyUpdates = new Map();
const assetVideoPreprocessQueue = [];
const assetVideoPropertyDrafts = new Map();
const assetVideoPropertyRevisions = new Map();
let activeAssetVideoPreprocessTask = null;
let assetVideoPreprocessWorkerPromise = null;
let assetVideoPreprocessEpoch = 0;
let assetVideoProgressHideTimer = null;
let pendingMainVideoSeekTime = null;
let beautyPreviewTimer = null;
let pendingBeautyPreview = null;
let beautyPreviewGeneration = 0;
let pendingProjectCopyRecovery = null;
const canceledTemplateDownloadIds = new Set();
const VIDEO_FRAME_REVEAL_TIME = 0.001;
const VIDEO_FRAME_REVEAL_TIMEOUT = 2000;
const BEAUTY_PREVIEW_DEBOUNCE_MS = 300;
const lutOptionIdFromStoredValue = resolveLutIdFromStoredValue;
const VIDEO_SOURCE_TYPES = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  qt: 'video/quicktime',
  webm: 'video/webm',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
};

// 播放器 DOM 引用、播放状态和拖动状态。
const mainVideoRef = ref(null);
const modalVideoRef = ref(null);
const videoTransformerRef = ref(null);
const playerStageRef = ref(null);
const playerWrapperRef = ref(null);
const importVideoListScrollRef = ref(null);
const timelineTrackRef = ref(null);
const timelineRulerRef = ref(null);
const editorTimelineRulerRef = ref(null);
const timelineRulerWidth = ref(600);
const audioTimelineRulerWidth = ref(600);
const timelineDragging = ref(false);
const timelinePlayheadDragging = ref(false);
const audioTimelinePlayheadDragging = ref(false);
const audioTimelineDuration = computed(
  () => activeTemplateDurationMs.value / 1000,
);
const playerPaused = ref(true);
const playerMuted = ref(false);
const playerSpeed = ref(1);
const playerProgress = ref(0);
const playerCurrentTime = ref(0);
const timelinePlayheadTime = ref(0);
const audioTimelinePlayheadTime = ref(0);
const timelinePreviewSeeking = ref(false);
const playerTimeLabel = ref('00:00 / 00:00');
const modalPaused = ref(true);
const modalProgress = ref(0);
const modalPlaybackRate = ref(1);
const modalPreviewProgressDragging = ref(false);
const modalPreviewVideoSize = ref(null);
const modalPreviewFrameStyle = computed(() => {
  const size = modalPreviewVideoSize.value || activeTemplateResolution.value;
  const width = Math.max(1, Number(size?.width) || 16);
  const height = Math.max(1, Number(size?.height) || 9);
  const aspectRatio = width / height;

  return {
    aspectRatio: `${width} / ${height}`,
    maxWidth: `${aspectRatio * 70}vh`,
  };
});
const selectedVideoDuration = ref('00:00');
const selectedVideoSource = ref('');
const selectedVideoPath = ref('');
const selectedVideoOnlineOnly = ref(false);
const selectedVideoSourceExpiresAt = ref(0);
const selectedVideoDownloadLoading = ref(false);
const templateAssetDownloadRunning = ref(false);
const templateAssetPreflightRunning = ref(false);
let pendingOnlineAssetAutoplayKey = '';
const onlineAssetErrorRetries = new Set();
const beautyFramePreviewLoading = ref(false);
const beautyVideoPreviewLoading = ref(false);
const beautyVideoPreviewActive = ref(false);
const beautyVideoPreviewOutputPath = ref('');
const generatedVideoApplying = ref(false);
const materialResetting = ref(false);
const assetVideoPreprocessRunning = ref(false);
const assetVideoPreprocessQueueLength = ref(0);
const assetVideoPreprocessVisible = ref(false);
const assetVideoPreprocessCompleted = ref(0);
const assetVideoPreprocessTotal = ref(0);
const importedVideoObjectUrls = new Set();

// 时间线选区使用秒作为统一单位。
const timeline = reactive({
  totalDuration: 50,
  selectedDuration: 20,
  startTime: 0,
});

const draftProjects = ref([]);
const segmentImportState = reactive({});
const videoTimelineStateCache = reactive({});
const videoTransformStateCache = reactive({});
const invalidDurationVideoKeys = ref(new Set());
const importVideoItemRefs = new Map();

function createDefaultVideoTransformValues() {
  const canvas = activeTemplateCanvas.value;
  return {
    x: canvas.editorWidth / 2,
    y: canvas.editorHeight / 2,
    angle: 0,
    scale: 1,
    canvasWidth: canvas.editorWidth,
    canvasHeight: canvas.editorHeight,
    transformOrigin: 'center',
    beauty: {
      lutStyle: 'none',
      lutIntensity: 50,
      skinTone: 'off',
      skinIntensity: 60,
      smoothing: 0,
      whitening: 0,
      saturation: 100,
      stabilization: false,
      oneClickBeauty: false,
    },
  };
}

function normalizeVideoTransformValues(values = null) {
  const defaults = createDefaultVideoTransformValues();
  const source = values && typeof values === 'object' ? values : {};
  const sourceBeauty =
    source.beauty && typeof source.beauty === 'object' ? source.beauty : {};
  const beauty = {
    ...defaults.beauty,
    ...sourceBeauty,
  };
  const lutStyle = String(beauty.lutStyle || 'none');
  beauty.lutFile =
    lutStyle === 'none'
      ? ''
      : String(getLutLocalPath(lutStyle) || sourceBeauty.lutFile || '');

  return {
    ...defaults,
    ...source,
    canvasWidth: defaults.canvasWidth,
    canvasHeight: defaults.canvasHeight,
    beauty,
  };
}

// 页面展示数据与交互权限的派生状态。
const sidebarContextLabel = computed(() => {
  if (currentViewState.value === 'finished') return '成片素材';
  if (currentViewState.value === 'segments') return '';
  if (currentViewState.value === 'import') return '';
  return '';
});
const sidebarToggleVisible = computed(
  () => activeCategory.value >= 0 || currentViewState.value !== 'subtopics',
);
const timelineToggleVisible = computed(() => mainMode.value === 'player');
const templateDownloadBytesLabel = computed(() => {
  const downloaded = templateDownloadDownloadedBytes.value;
  const total = templateDownloadTotalBytes.value;
  if (!downloaded || !total) return '';
  return `${formatFileSize(downloaded)} / ${formatFileSize(total)}`;
});
const selectedTemplateThemeName = computed(() => {
  const category = categories.value[activeCategory.value] || {};
  return category.categoryName || category.categoryId || '';
});
const hasTemplateSearchKeyword = computed(
  () => templateSearchKeyword.value.trim().length > 0,
);
const activeFavoriteKey = computed(() => String(activeTemplateId.value || ''));
const previewFavorited = computed(
  () =>
    Boolean(activeFavoriteKey.value) &&
    favoriteTemplateIds.value.has(activeFavoriteKey.value),
);
const userInfoRevision = ref(0);
const storedAccountProfile = computed(() => {
  userInfoRevision.value;
  const userInfo = getStoredUserInfo();
  return userInfo.user || userInfo.profile || userInfo.sysUser || userInfo;
});
const accountDisplayName = computed(() => {
  const profile = storedAccountProfile.value;
  return profile.phone || profile.phonenumber || '--';
});
const accountTenantName = computed(() => {
  const profile = storedAccountProfile.value;
  return profile.renterName || profile.tenantName || '--';
});
const isEditingWorkspace = computed(
  () => currentViewState.value === 'import' && mainMode.value === 'player',
);
const canExport = computed(
  () =>
    isEditingWorkspace.value &&
    Boolean(activeProjectDir.value) &&
    Boolean(activeTemplateLocalInfo.value?.templateFilePath),
);
const assetVideoPreprocessBusy = computed(
  () =>
    assetVideoPreprocessRunning.value ||
    assetVideoPreprocessQueueLength.value > 0,
);
const assetVideoPreprocessProgress = computed(() => {
  const total = Math.max(1, assetVideoPreprocessTotal.value);
  const activeProgress = assetVideoPreprocessRunning.value ? 0.15 : 0;
  return Math.min(
    100,
    ((assetVideoPreprocessCompleted.value + activeProgress) / total) * 100,
  );
});
const adaptiveDurationConfirmMessage = computed(() =>
  pendingAdaptiveDurationAction.value === 'preview'
    ? '有片段时长不够，已自动慢放补足，建议先更换素材。仍然要预览吗？'
    : '有片段时长不够，已自动慢放补足。建议先预览，效果不满意可更换素材。仍要导出吗？',
);
const assetVideoPreprocessDebugTasks = computed(() => {
  void assetVideoPreprocessRunning.value;
  void assetVideoPreprocessQueueLength.value;
  const tasks = [];
  if (activeAssetVideoPreprocessTask) {
    tasks.push({
      key: `active-${activeAssetVideoPreprocessTask.assetId}-${activeAssetVideoPreprocessTask.revision}`,
      status: '处理中',
      videoName: activeAssetVideoPreprocessTask.videoName,
      modeLabel:
        activeAssetVideoPreprocessTask.mode === 'manual'
          ? '单素材预览'
          : '后台应用',
    });
  }
  assetVideoPreprocessQueue.forEach((task, index) => {
    tasks.push({
      key: `queued-${task.mode}-${task.assetId}-${task.revision}-${index}`,
      status: `等待 ${index + 1}`,
      videoName: task.videoName,
      modeLabel: task.mode === 'manual' ? '单素材预览' : '后台应用',
    });
  });
  return tasks;
});
const sidebarTitle = computed(() => {
  if (currentViewState.value === 'finished') return '已导入视频';
  if (currentViewState.value === 'segments') return activeTemplateName.value;
  if (currentViewState.value === 'import') return '素材导入';
  return '工作台';
});
const visibleSegments = computed(() => activeTemplateSegments.value);
const importSegments = computed(() =>
  visibleSegments.value.map((segment, index) => {
    const id = `${activeTemplateName.value || 'template'}-${index}-${segment.name}`;
    const state = segmentImportState[id] || {};
    const requiredMaterialCount = Number(segment.count) || 0;
    // 店内采访通过独立入口导入，素材统计不代表普通导入槽位。
    const count = segment.special ? 0 : requiredMaterialCount;
    const videos = state.videos || [];
    const remainingCount = Array.from(
      { length: count },
      (_, videoIndex) => videos[videoIndex],
    ).filter((video) => !isProjectImportedVideo(video)).length;

    return {
      ...segment,
      id,
      count,
      requiredMaterialCount,
      imported: Boolean(state.imported),
      videos,
      remainingCount,
    };
  }),
);
const importSegmentCollections = computed(() => {
  const collections = [];
  const groupedCollections = new Map();

  importSegments.value.forEach((segment) => {
    if (!segment.parentGroupId) {
      collections.push({
        id: `single-${segment.id}`,
        isGroup: false,
        name: '',
        segments: [segment],
        count: segment.count,
      });
      return;
    }

    let collection = groupedCollections.get(segment.parentGroupId);
    if (!collection) {
      collection = {
        id: `group-${segment.parentGroupId}`,
        sourceId: segment.parentGroupId,
        isGroup: true,
        name: segment.parentGroupName || '素材大类',
        segments: [],
        count: 0,
      };
      groupedCollections.set(segment.parentGroupId, collection);
      collections.push(collection);
    }
    collection.segments.push(segment);
    collection.count += segment.count;
  });

  return collections;
});
const overwriteImportPromptCount = computed(() =>
  getOneClickImportTargetImportedCount(pendingImportSegment.value),
);
const repeatImportPromptInfo = computed(() => {
  const pendingImport = pendingRepeatImport.value;
  if (!pendingImport) {
    return { selectedCount: 0, requiredCount: 0, missingCount: 0 };
  }

  const selectedCount = pendingImport.filePaths?.length || 0;
  const requiredCount = getOneClickImportSlots(
    pendingImport.target,
    pendingImport.mode,
  ).length;
  return {
    selectedCount,
    requiredCount,
    missingCount: Math.max(0, requiredCount - selectedCount),
  };
});
const visibleDraftProjects = computed(() =>
  draftFilter.value === 'all'
    ? draftProjects.value
    : draftProjects.value.filter(
        (project) => project.status === draftFilter.value,
      ),
);
const favoriteLibraryItems = computed(() => {
  if (activeFavoriteFilter.value === 'all') {
    return favoriteTemplates.value;
  }

  return favoriteTemplates.value.filter(
    (template) =>
      getTemplateCategoryKey(template) === activeFavoriteFilter.value,
  );
});
const favoriteCategoryFilters = computed(() => {
  const map = new Map();
  const favoritedTemplates = favoriteTemplates.value;

  for (const template of favoritedTemplates) {
    const key = getTemplateCategoryKey(template);
    if (!key) continue;

    const current = map.get(key) || {
      key,
      label: getTemplateCategoryLabel(template, key),
      count: 0,
    };
    current.count += 1;
    map.set(key, current);
  }

  return [
    {
      key: 'all',
      label: '全部',
      count: favoritedTemplates.length,
    },
    ...Array.from(map.values()),
  ];
});
const timelineSelectionStyle = computed(() => {
  const totalDuration = Math.max(1, Number(timeline.totalDuration) || 1);
  const selectedDuration = Math.min(
    totalDuration,
    Math.max(0, Number(timeline.selectedDuration) || 0),
  );
  const startTime = Math.min(
    Math.max(0, totalDuration - selectedDuration),
    Math.max(0, Number(timeline.startTime) || 0),
  );

  return {
    left: `${(startTime / totalDuration) * 100}%`,
    width: `${(selectedDuration / totalDuration) * 100}%`,
    transform: 'translateY(-50%)',
  };
});
// Prefer the live scene-plan. After reopening, restore persisted narration audio
// from XML because the in-memory plan no longer exists.
const narrationTimelineClips = computed(() => {
  if (hasSpecialMediaAsset(activeTemplateLocalInfo.value?.xmlContent)) {
    return getInterviewTimelineClips(activeTemplateLocalInfo.value?.xmlContent);
  }
  if (narrationScenePlan.value) return narrationScenePlan.value.clips || [];
  return buildNarrationTimelineFromRecording(projectAudioTracks.value.recording);
});
const interviewSegmentGroups = computed(() => {
  const groups = new Map();
  for (const clip of narrationTimelineClips.value) {
    if (!clip.segmentId) continue;
    if (!groups.has(clip.segmentId)) {
      groups.set(clip.segmentId, {
        id: clip.segmentId,
        mediaAssetId: clip.mediaAssetId,
        segmentIndex: clip.segmentIndex,
        prompt: clip.prompt,
        volume: clip.segmentVolume,
        startTimeMs: clip.segmentStartTimeMs,
        endTimeMs: clip.segmentEndTimeMs,
        clips: [],
      });
    }
    groups.get(clip.segmentId).clips.push(clip);
  }

  return Array.from(groups.values()).map((group) => {
    const duration = Math.max(1, group.endTimeMs - group.startTimeMs);
    return {
      ...group,
      style: getNarrationClipStyle(group, activeTemplateDurationMs.value),
      clips: group.clips.map((clip) => ({
        ...clip,
        style: getNarrationClipStyle(
          {
            startTimeMs: clip.startTimeMs - group.startTimeMs,
            endTimeMs: clip.endTimeMs - group.startTimeMs,
          },
          duration,
        ),
      })),
    };
  });
});
const activeInterviewSegmentGroup = computed(() =>
  interviewSegmentGroups.value.find(
    (group) => group.id === activeInterviewSegmentId.value,
  ) || null,
);
const narrationTrackClips = computed(() =>
  narrationTimelineClips.value.map((clip) => ({
    ...clip,
    tone: clip.tone || 'source',
    style: getNarrationClipStyle(clip, activeTemplateDurationMs.value),
  })),
);
const narrationTrackPlaybackClips = computed(() =>
  narrationTimelineClips.value.map((clip) => ({
    ...clip,
    source: getNarrationTrackClipSource(clip),
  })),
);
const narrationTrackHasPlayableMedia = computed(() =>
  narrationTrackPlaybackClips.value.some((clip) => Boolean(clip.source)),
);
const audioTrackRows = computed(() => [
  ...(projectAudioTracks.value.background ? [{
    id: 'background-audio',
    label: '背景音频',
    selectable: false,
    clips: [{
      // The one background segment and the row share track@volumn.
      id: 'background-audio',
      name: getAudioFileName(projectAudioTracks.value.background.filepath) || '背景音频',
      tone: 'music',
      style: { flex: '1 1 0' },
    }],
  }] : []),
  {
    id: 'narration-audio',
    label: '旁白音频',
    selectable: true,
    timed: true,
    grouped: interviewSegmentGroups.value.length > 0,
    groups: interviewSegmentGroups.value,
    clips: narrationTrackClips.value,
  },
]);
const timelinePlayheadPercent = computed(() => {
  const totalDuration = Math.max(1, Number(timeline.totalDuration) || 1);
  const currentTime = Math.min(
    totalDuration,
    Math.max(0, Number(timelinePlayheadTime.value) || 0),
  );

  return `${(currentTime / totalDuration) * 100}%`;
});
const timelineRangeLabel = computed(() => {
  const endTime = timeline.startTime + timeline.selectedDuration;
  return `${formatTimelineTick(timeline.startTime)} - ${formatTimelineTick(endTime)}`;
});
const timelineSelectedDurationLabel = computed(() =>
  formatTimelineTick(timeline.selectedDuration),
);
function getNiceTickStep(start, stop, count) {
  const rawStep = Math.abs(stop - start) / Math.max(1, count);
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;

  const power = Math.floor(Math.log10(rawStep));
  const magnitude = 10 ** power;
  const error = rawStep / magnitude;
  const factor =
    error >= Math.sqrt(50)
      ? 10
      : error >= Math.sqrt(10)
        ? 5
        : error >= Math.sqrt(2)
          ? 2
          : 1;

  return factor * magnitude;
}

function buildTimelineTicks(totalDuration, step, majorStep, includeMajor) {
  const epsilon = step / 1000;
  const ticks = [];
  const count = Math.floor((totalDuration + epsilon) / step);

  for (let index = 0; index <= count; index += 1) {
    const value = index * step;
    const majorRatio = value / majorStep;
    const isMajor = Math.abs(majorRatio - Math.round(majorRatio)) < 0.0001;
    if (includeMajor === isMajor) {
      ticks.push({
        value,
        left: `${(value / totalDuration) * 100}%`,
      });
    }
  }

  return ticks;
}

const timelineRulerScale = computed(() => {
  const totalDuration = Math.max(1, Number(timeline.totalDuration) || 1);
  const targetMajorCount = Math.max(
    2,
    Math.min(12, Math.floor(timelineRulerWidth.value / 84)),
  );
  const majorStep = getNiceTickStep(0, totalDuration, targetMajorCount);

  return {
    totalDuration,
    majorStep,
    minorStep: majorStep / 5,
  };
});
const timelineRulerMajorTicks = computed(() => {
  const { totalDuration, majorStep } = timelineRulerScale.value;
  return buildTimelineTicks(totalDuration, majorStep, majorStep, true);
});
const timelineRulerMinorTicks = computed(() => {
  const { totalDuration, majorStep, minorStep } = timelineRulerScale.value;
  return buildTimelineTicks(totalDuration, minorStep, majorStep, false);
});
const audioTimelineRulerScale = computed(() => {
  const totalDuration = audioTimelineDuration.value;
  const targetMajorCount = Math.max(
    2,
    Math.min(12, Math.floor(audioTimelineRulerWidth.value / 84)),
  );
  const majorStep = getNiceTickStep(
    0,
    totalDuration,
    targetMajorCount,
  );

  return {
    totalDuration,
    majorStep,
    minorStep: majorStep / 5,
  };
});
const audioTimelineRulerMajorTicks = computed(() => {
  const { totalDuration, majorStep } = audioTimelineRulerScale.value;
  if (totalDuration <= 0) return [];
  const ticks = buildTimelineTicks(totalDuration, majorStep, majorStep, true);
  if (!ticks.some((tick) => Math.abs(tick.value - totalDuration) < 0.0001)) {
    ticks.push({ value: totalDuration, left: '100%' });
  }
  return ticks;
});
const audioTimelineRulerMinorTicks = computed(() => {
  const { totalDuration, majorStep, minorStep } = audioTimelineRulerScale.value;
  if (totalDuration <= 0) return [];
  return buildTimelineTicks(totalDuration, minorStep, majorStep, false);
});
const audioTimelinePlayheadPercent = computed(() => {
  const duration = audioTimelineDuration.value;
  if (duration <= 0) return '0%';
  const currentTime = Math.max(
    0,
    Math.min(duration, audioTimelinePlayheadTime.value),
  );
  return `${(currentTime / duration) * 100}%`;
});
const selectedClipTitle = computed(() => `${selectedVideoName.value}`);
const selectedVideoTransform = computed(
  () => normalizeVideoTransformValues(
    videoTransformStateCache[selectedVideoKey.value] ||
      getPersistedAssetTransformValues(selectedVideoAssetId.value),
  ),
);
const selectedVideoGeneratePath = computed(() =>
  parseTemplateAssetGeneratePath(
    activeTemplateLocalInfo.value?.xmlContent,
    selectedVideoAssetId.value,
  ),
);
const selectedVideoIsInterview = computed(() =>
  Boolean(selectedInterviewMediaAssetId.value && selectedInterviewSegmentIndex.value >= 0),
);
const selectedVideoIsSpecialSegment = computed(() =>
  Boolean(selectedInterviewMainSegmentKey.value),
);
const selectedInterviewMainSegment = computed(() => {
  if (!selectedVideoIsInterview.value) return null;
  for (const segment of importSegments.value) {
    if (!segment.special || segment.sourceId !== selectedInterviewMediaAssetId.value) continue;
    const mainSegment = segment.videos.find(
      (video) => video.interviewMainSegment &&
        video.segmentIndex === selectedInterviewSegmentIndex.value,
    );
    if (mainSegment) return mainSegment;
  }
  return null;
});
const selectedInterviewPrimaryVideo = computed(() =>
  selectedInterviewMainSegment.value?.subSegmentItems?.find(
    (item) => !item.voiceOnly,
  ) || null,
);
const selectedInterviewSubSegmentOptions = computed(() => {
  const items = selectedInterviewMainSegment.value?.subSegmentItems || [];
  return items.map((item, index) => ({
    id: item.id,
    assetId: item.assetId,
    label: items.length === 1 ? '子片段' : `子片段${index + 1}`,
    voiceOnly: Boolean(item.voiceOnly),
    selected: !item.voiceOnly && item.id === selectedVideoKey.value,
  }));
});
function getInterviewVideoCandidateStateKey(
  projectDir,
  mediaAssetId,
  sourceTaskId,
  segmentIndex,
) {
  return JSON.stringify([
    String(projectDir || ''),
    String(mediaAssetId || ''),
    String(sourceTaskId || ''),
    Number(segmentIndex),
  ]);
}

function getOrCreateInterviewVideoCandidateState(key) {
  let state = interviewVideoCandidateStates.get(key);
  if (!state) {
    state = reactive({ selectedIndex: 0, loading: false });
    interviewVideoCandidateStates.set(key, state);
  }
  return state;
}

const selectedInterviewAvatarState = computed(() => {
  if (!selectedVideoIsInterview.value) return DEFAULT_INTERVIEW_AVATAR_STATE;
  try {
    const context = {
      mediaAssetId: selectedInterviewMediaAssetId.value,
      segmentIndex: selectedInterviewSegmentIndex.value,
    };
    const state = interviewAvatarStore.get(activeProjectDir.value, context.mediaAssetId)
      ?.avatars[context.segmentIndex];
    const previewAssetId = selectedInterviewPrimaryVideo.value?.assetId || '';
    const appliedMode = previewAssetId
      ? getInterviewAvatarPreviewMode(
          activeTemplateLocalInfo.value?.xmlContent,
          previewAssetId,
        )
      : 'original';
    const busy = Boolean(state?.loading || state?.switching);
    return {
      mode: busy ? state.mode : appliedMode,
      loading: busy,
      submitted: Boolean(state?.submitted || appliedMode === 'digital-avatar'),
    };
  } catch {
    return DEFAULT_INTERVIEW_AVATAR_STATE;
  }
});
const selectedInterviewVideoCandidateState = computed(() => {
  if (!selectedVideoIsInterview.value) return DEFAULT_INTERVIEW_VIDEO_CANDIDATE_STATE;
  try {
    const context = {
      mediaAssetId: selectedInterviewMediaAssetId.value,
      segmentIndex: selectedInterviewSegmentIndex.value,
    };
    const source = interviewAvatarStore.get(
      activeProjectDir.value,
      context.mediaAssetId,
    );
    if (!source) return DEFAULT_INTERVIEW_VIDEO_CANDIDATE_STATE;
    const { candidates } = getInterviewVideoCandidateData(source, context.segmentIndex);
    const key = getInterviewVideoCandidateStateKey(
      activeProjectDir.value,
      context.mediaAssetId,
      source.sourceTaskId,
      context.segmentIndex,
    );
    const state = interviewVideoCandidateStates.get(key);
    const selectedIndex = candidates.some(
      (candidate) => candidate.index === state?.selectedIndex,
    ) ? state.selectedIndex : 0;
    return {
      options: candidates.map(({ index, label }) => ({ index, label })),
      selectedIndex,
      loading: Boolean(state?.loading),
    };
  } catch {
    return DEFAULT_INTERVIEW_VIDEO_CANDIDATE_STATE;
  }
});
const selectedInterviewSourceImported = computed(() => {
  if (!selectedVideoIsInterview.value) return false;
  const source = interviewAvatarStore.get(
    activeProjectDir.value,
    selectedInterviewMediaAssetId.value,
  );
  return Boolean(source?.sourceTaskId);
});
const selectedInterviewVideoCandidateHydrationKey = computed(() => {
  if (!selectedVideoIsInterview.value) return '';
  try {
    const context = {
      mediaAssetId: selectedInterviewMediaAssetId.value,
      segmentIndex: selectedInterviewSegmentIndex.value,
    };
    const source = interviewAvatarStore.get(
      activeProjectDir.value,
      context.mediaAssetId,
    );
    if (!source?.sourceTaskId) return '';
    return JSON.stringify([
      activeProjectDir.value,
      context.mediaAssetId,
      source.sourceTaskId,
      Boolean(source.sourceResult),
    ]);
  } catch {
    return '';
  }
});
watch(
  selectedInterviewVideoCandidateHydrationKey,
  () => { void hydrateSelectedInterviewVideoCandidates(); },
  { immediate: true },
);
const selectedVideoPropertiesLocked = computed(
  () =>
    activeProjectHasPaid.value ||
    selectedVideoOnlineOnly.value ||
    materialImportRunning.value ||
    Boolean(selectedVideoGeneratePath.value),
);
const activeProjectReadOnly = computed(() => activeProjectHasPaid.value);
const activeProjectCanEditAgain = computed(
  () =>
    activeProjectReadOnly.value &&
    activeProjectExported.value &&
    activeProjectIsLatest.value,
);
const selectedVideoOffsetLocked = computed(
  () =>
    activeProjectReadOnly.value ||
    materialImportRunning.value ||
    materialResetting.value ||
    (selectedVideoOnlineOnly.value && !selectedVideoIsInterview.value),
);
const projectAudioControlsLocked = computed(() =>
  activeProjectReadOnly.value ||
  materialImportRunning.value ||
  projectAudioPreparing.value ||
  projectPreviewRunning.value ||
  exportPreparing.value ||
  exportRunning.value ||
  interviewVideoCandidateProcessingIds.size > 0,
);
const defaultTemplateConfirmTitle = computed(() =>
  pendingDefaultTemplateAction.value === 'preview' ? '确认预览' : '确认导出',
);
const defaultTemplateConfirmMessage = computed(() => {
  const actionLabel =
    pendingDefaultTemplateAction.value === 'preview' ? '预览' : '导出';
  return pendingDefaultTemplateTasks.value.length > 0
    ? `当前工程存在未替换的默认模板视频，确定后将先下载资源并继续${actionLabel}。`
    : `当前工程存在未替换的默认模板视频，是否${actionLabel}？`;
});

// 页面级导航和主视图切换。
function statusMeta(status) {
  return status === 'exported'
    ? {
        label: '已导出',
        className: 'bg-surface-container-high text-on-surface',
        detail: '已完成导出',
      }
    : {
        label: '编辑中',
        className: 'bg-electric-blue text-white',
        detail: '工程继续编辑',
      };
}

async function goHome() {
  if (blockWhileMaterialImporting()) return;
  if (!(await saveProjectAudioBeforeLeaving())) return;
  await flushPendingAssetPropertyUpdates();
  cancelSpecialMediaAssetProcessing();
  flushPendingProjectTemplateUpdate();
  pendingNarrationScenePlanTaskId = '';
  pendingNarrationScenePlanProjectId = '';
  resetNarrationScenePlan();
  invalidateBeautyPreview();
  resetDraftBatchDelete();
  activeCategory.value = -1;
  templateSearchKeyword.value = '';
  currentViewState.value = 'subtopics';
  mainMode.value = 'grid';
  sidebarHidden.value = true;
  timelineCollapsed.value = true;
  showFinishedControls.value = false;

  previewModalVisible.value = false;
  draftLibraryVisible.value = false;
  finishedLibraryVisible.value = false;
  exportModalVisible.value = false;
  exportFingerprints.value = null;
  exportNeedDeduct.value = false;
  exportPreviewCredit.value = 0;
  exportPreparedMediaProgress = 0;
  defaultTemplateExportConfirmVisible.value = false;
  importOverwriteConfirmVisible.value = false;
  resetNewbornBeautyConfirmation();

  activeTemplateName.value = '';
  activeTemplateId.value = '';
  activeTemplateIsNewborn.value = false;
  activeTemplateExportCredit.value = 0;
  activeTemplateLocalInfo.value = null;
  originalTemplateXmlContent.value = '';
  activeProjectFileXmlContent.value = '';
  activeTemplateSegments.value = [];
  activeTemplateDemoRequestId += 1;
  pendingModalPreviewSeekTime = null;
  activeTemplateDemoSource.value = '';
  activeProjectDir.value = '';
  activeBackendProjectId.value = '';
  activeProjectExported.value = false;
  editingFromDraftLibrary.value = false;
  selectedVideoSource.value = '';
  selectedVideoPath.value = '';
  selectedVideoOnlineOnly.value = false;
  selectedVideoSourceExpiresAt.value = 0;
  selectedVideoDownloadLoading.value = false;
  pendingOnlineAssetAutoplayKey = '';
  onlineAssetErrorRetries.clear();

  resetModalPreviewVideo();
  resetMainPlayer();
  loadRecommendedTemplates();
  nextTick(schedulePlayerResize);
}

async function selectCategory(index) {
  if (blockWhileMaterialImporting()) return;
  draftLibraryVisible.value = false;
  finishedLibraryVisible.value = false;
  resetDraftBatchDelete();
  activeCategory.value = index;
  showFinishedControls.value = false;
  currentViewState.value = 'subtopics';
  mainMode.value = 'grid';
  timelineCollapsed.value = true;
  previewModalVisible.value = false;
  sidebarHidden.value = false;
  resetModalPreviewVideo();
  resetMainPlayer();
  await loadTemplatesByCategory(categories.value[index]);
}

function toggleSidebar(show) {
  sidebarHidden.value =
    typeof show === 'boolean' ? !show : !sidebarHidden.value;
  nextTick(schedulePlayerResize);
}

function openPreview(title, subtitle) {
  activeTemplateDemoRequestId += 1;
  pendingModalPreviewSeekTime = null;
  showFinishedControls.value = false;
  activeTemplateId.value = '';
  activeTemplateExportCredit.value = 0;
  activeTemplateLocalInfo.value = null;
  originalTemplateXmlContent.value = '';
  activeProjectFileXmlContent.value = '';
  activeTemplateDemoSource.value = '';
  activeProjectDir.value = '';
  activeBackendProjectId.value = '';
  activeProjectExported.value = false;
  activeTemplateName.value = title;
  previewTitle.value = title;
  previewSubtitle.value = subtitle;
  currentViewState.value = 'segments';
  previewModalVisible.value = true;
  sidebarHidden.value = false;
  resetModalPreviewVideo();
}

// 将模板素材统计映射为预览页面可用结构。
function getTemplateMaterialSummary(segments) {
  const styleCount = segments.length;
  const videoCount = segments.reduce(
    (total, segment) => total + (Number(segment.count) || 0),
    0,
  );

  return `${videoCount}个视频素材 · ${styleCount}类素材风格`;
}

function enterTemplatePreview(topic, templateId, localInfo) {
  cancelSpecialMediaAssetProcessing();
  resetNarrationScenePlan();
  const title = topic.title || templateId;
  const segments = parseTemplateSegments(localInfo.xmlContent);
  const demoPath = parseTemplateDemoPath(localInfo.xmlContent);

  collapsedSegmentCollectionIds.value = new Set();
  activeTemplateSegments.value = segments;
  openPreview(title, getTemplateMaterialSummary(segments));
  activeTemplateId.value = templateId;
  const exportCredit = Number(topic.exportCredit);
  activeTemplateExportCredit.value = Number.isFinite(exportCredit)
    ? exportCredit
    : 0;
  activeTemplateLocalInfo.value = localInfo;
  originalTemplateXmlContent.value = localInfo.xmlContent || '';
  activeProjectFileXmlContent.value = '';
  activeTemplateDemoErrorRetryCount = 0;
  pendingModalPreviewSeekTime = null;
  const localDemoPath = String(localInfo.localDemoPath || '').trim();
  if (localDemoPath) {
    activeTemplateDemoRequestId += 1;
    activeTemplateDemoSource.value = convertFileSrc(localDemoPath);
  } else if (usesOnlineTemplateDemo(localInfo)) {
    activeTemplateDemoSource.value = '';
    void refreshActiveTemplateDemoSource(templateId, localInfo).catch(
      (error) => {
        console.error('[template-preview] demo URL fetch failed:', error);
        systemMessage.error(error?.message || '模板预览视频地址获取失败');
      },
    );
  } else {
    activeTemplateDemoRequestId += 1;
    activeTemplateDemoSource.value = resolveTemplateVideoSource(demoPath);
  }
  activeProjectDir.value = '';
  activeBackendProjectId.value = '';
  activeProjectExported.value = false;
  editingFromDraftLibrary.value = false;
  nextTick(resetModalPreviewVideo);
}

function isSuccessfulBosPresignedUrlResponse(response) {
  if (response?.code === undefined) return true;
  return [0, 200].includes(Number(response.code));
}

function getTemplateBosObjectPath(templateBucket, templateId, fileName) {
  return `${templateBucket}/${templateId}/${fileName}`;
}

async function requestBosObjectDownloadUrl(objectPath) {
  const response = await getBosDownloadUrl(encodeBase64Url(objectPath));
  if (!isSuccessfulBosPresignedUrlResponse(response)) {
    throw new Error(response?.msg || '文件下载地址获取失败');
  }

  const payload = getResponsePayload(response) || {};
  const url = String(payload.url || '').trim();
  const expiresAt = Date.parse(String(payload.expiration || '').trim());
  if (!url) {
    throw new Error('文件下载接口未返回地址');
  }
  if (!Number.isFinite(expiresAt)) {
    throw new Error('文件下载接口未返回有效过期时间');
  }

  return { url, expiresAt };
}

function isTemplateOnlineUrlFresh(entry) {
  return (
    Boolean(entry?.url) &&
    Number(entry?.expiresAt) - TEMPLATE_ONLINE_URL_REFRESH_MARGIN_MS > Date.now()
  );
}

async function getTemplateOnlineUrl(objectPath, { force = false } = {}) {
  const cached = templateOnlineUrlCache.get(objectPath);
  if (!force && isTemplateOnlineUrlFresh(cached)) {
    return cached;
  }

  const pending = templateOnlineUrlRequests.get(objectPath);
  if (pending) return pending;

  const request = requestBosObjectDownloadUrl(objectPath)
    .then((entry) => {
      templateOnlineUrlCache.set(objectPath, entry);
      return entry;
    })
    .finally(() => {
      templateOnlineUrlRequests.delete(objectPath);
    });
  templateOnlineUrlRequests.set(objectPath, request);
  return request;
}

function findTemplateVideoByKey(videoKey) {
  for (const segment of importSegments.value) {
    const video = segment.videos.flatMap((candidate) => [
      candidate,
      ...(Array.isArray(candidate.subSegmentItems)
        ? candidate.subSegmentItems
        : []),
    ]).find((candidate) => (candidate.id || candidate.name) === videoKey);
    if (video) return video;
  }
  return null;
}

async function ensureTemplateAssetOnlineSource(
  video,
  { force = false, autoplay = false } = {},
) {
  if (!video?.onlineOnly || !video.remoteObjectPath) return false;
  const videoKey = video.id || video.name;
  const entry = await getTemplateOnlineUrl(video.remoteObjectPath, { force });
  if (!video.onlineOnly) return false;

  video.source = entry.url;
  video.expiresAt = entry.expiresAt;
  if (selectedVideoKey.value !== videoKey) return true;

  const sourceChanged = selectedVideoSource.value !== entry.url;
  if (autoplay && sourceChanged) pendingOnlineAssetAutoplayKey = videoKey;
  selectedVideoSourceExpiresAt.value = entry.expiresAt;
  selectedVideoSource.value = entry.url;
  if (autoplay && !sourceChanged) {
    await nextTick();
    await videoTransformerRef.value?.play?.();
  }
  return true;
}

async function refreshSelectedOnlineAssetSource({ autoplay = false } = {}) {
  const video = findTemplateVideoByKey(selectedVideoKey.value);
  if (!video?.onlineOnly) return false;
  try {
    return await ensureTemplateAssetOnlineSource(video, {
      force: true,
      autoplay,
    });
  } catch (error) {
    pendingOnlineAssetAutoplayKey = '';
    systemMessage.error(error?.message || '在线视频地址获取失败');
    return false;
  }
}

async function refreshActiveTemplateDemoSource(
  templateId,
  localInfo = activeTemplateLocalInfo.value,
  { force = false, preserveTime = false } = {},
) {
  if (!usesOnlineTemplateDemo(localInfo)) return false;

  const templateBucket = String(
    localInfo.templateBucket || getStoredUploadBucket('template-bucket'),
  ).trim();
  if (!templateBucket) {
    throw new Error('模板桶配置缺失，请重新登录');
  }

  const objectPath = getTemplateBosObjectPath(
    templateBucket,
    templateId,
    'template.mp4',
  );
  const requestId = ++activeTemplateDemoRequestId;
  if (preserveTime) {
    const currentTime = Number(modalVideoRef.value?.currentTime);
    pendingModalPreviewSeekTime = Number.isFinite(currentTime)
      ? Math.max(0, currentTime)
      : null;
  }

  let entry;
  try {
    entry = await getTemplateOnlineUrl(objectPath, { force });
  } catch (error) {
    if (requestId === activeTemplateDemoRequestId) {
      pendingModalPreviewSeekTime = null;
    }
    throw error;
  }
  if (
    requestId !== activeTemplateDemoRequestId ||
    String(activeTemplateId.value) !== String(templateId) ||
    !usesOnlineTemplateDemo(activeTemplateLocalInfo.value)
  ) {
    if (requestId === activeTemplateDemoRequestId) {
      pendingModalPreviewSeekTime = null;
    }
    return false;
  }

  if (!force && activeTemplateDemoSource.value === entry.url) {
    pendingModalPreviewSeekTime = null;
    return true;
  }

  activeTemplateDemoSource.value = entry.url;
  await nextTick();
  modalVideoRef.value?.load?.();
  return true;
}

async function getBosTemplateDownloadUrls(templateId, templateBucket) {
  const [xmlEntry, assetsEntry] = await Promise.all([
    requestBosObjectDownloadUrl(
      getTemplateBosObjectPath(templateBucket, templateId, 'template.xml'),
    ),
    requestBosObjectDownloadUrl(
      getTemplateBosObjectPath(templateBucket, templateId, 'assets.zip'),
    ),
  ]);

  return { xmlUrl: xmlEntry.url, assetsUrl: assetsEntry.url };
}

function isBosPresignedUrlExpiredError(error) {
  const message = error?.message || String(error || '');
  return /BOS download failed \(HTTP (401|403)\)/i.test(message);
}

function isTransientTemplateAssetDownloadError(error) {
  const message = error?.message || String(error || '');
  if (!message || /canceled|取消/i.test(message)) return false;
  return (
    isBosPresignedUrlExpiredError(error) ||
    /BOS (network request|connection) failed|BOS request timed out|BOS download incomplete|error (sending|decoding) response|connection (closed|reset|aborted)|timed out|incomplete|下载中断|下载不完整|网络/i.test(
      message,
    )
  );
}

async function prepareTemplateAssetsWithBosUrls({
  templateId,
  templateVersion,
  templateBucket,
  downloadId,
}) {
  let lastError = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (
      templateDownloadCancelRequested.value ||
      canceledTemplateDownloadIds.has(downloadId)
    ) {
      throw new Error('Download canceled');
    }

    templateDownloadStatus.value =
      attempt === 0
        ? '正在获取模板下载地址...'
        : '下载地址已失效，正在刷新后续传...';
    const { xmlUrl, assetsUrl } = await getBosTemplateDownloadUrls(
      templateId,
      templateBucket,
    );
    if (
      templateDownloadCancelRequested.value ||
      canceledTemplateDownloadIds.has(downloadId)
    ) {
      throw new Error('Download canceled');
    }

    try {
      return await invoke('prepare_template_assets', {
        templateId,
        templateVersion,
        templateBucket,
        templateFileUrl: xmlUrl,
        materialPackageUrl: assetsUrl,
        downloadId,
      });
    } catch (error) {
      lastError = error;
      if (
        attempt === 0 &&
        isBosPresignedUrlExpiredError(error) &&
        !templateDownloadCancelRequested.value &&
        !canceledTemplateDownloadIds.has(downloadId)
      ) {
        continue;
      }
      throw error;
    }
  }

  throw lastError || new Error('模板资源下载失败');
}

async function openTemplatePreview(topic) {
  if (blockWhileMaterialImporting()) return;
  if (templateDetailLoading.value) {
    return;
  }

  const templateId = topic.templateId || topic.id;
  const localTemplateId = String(templateId || '');

  if (!templateId) {
    systemMessage.error('模板 ID 不存在');
    return;
  }

  templateDetailLoading.value = true;
  templateDownloadCanceling.value = false;
  templateDownloadCancelRequested.value = false;
  templateDownloadTitle.value = topic.title || templateId;
  templateDownloadStatus.value = '';
  templateDownloadProgress.value = 0;
  templateDownloadDownloadedBytes.value = 0;
  templateDownloadTotalBytes.value = 0;
  activeDownloadId.value = '';
  let unlistenProgress = null;
  let downloadId = '';

  try {
    const isNewbornTemplate = await getTemplateNewbornStatus(localTemplateId);
    const detailResponse = await getTemplateDetail({ templateId });
    if (
      detailResponse?.code !== undefined &&
      Number(detailResponse.code) !== 0
    ) {
      throw new Error(detailResponse?.msg || '模板详情查询失败');
    }
    const detail = getResponsePayload(detailResponse) || {};
    const templateVersion = String(detail.version ?? '');
    const templateBucket = getStoredUploadBucket('template-bucket');
    if (!templateBucket) {
      throw new Error('模板桶配置缺失，请重新登录');
    }

    const cachedInfo = await invoke('get_cached_template_assets', {
      templateId: localTemplateId,
      templateVersion,
      templateBucket,
    });
    if (cachedInfo) {
      enterTemplatePreview(topic, localTemplateId, cachedInfo);
      activeTemplateIsNewborn.value = isNewbornTemplate;
      return;
    }

    downloadId = `${localTemplateId}-${Date.now()}`;
    activeDownloadId.value = downloadId;
    templateDownloadVisible.value = true;
    templateDownloadStatus.value = '正在获取模板详情...';

    unlistenProgress = await listen('template-download-progress', (event) => {
      const payload = event.payload || {};
      if (payload.downloadId !== downloadId) return;
      if (canceledTemplateDownloadIds.has(downloadId)) return;

      templateDownloadProgress.value = Number(payload.progress) || 0;
      templateDownloadStatus.value =
        payload.status || templateDownloadStatus.value;
      templateDownloadDownloadedBytes.value =
        Number(payload.downloadedBytes) || 0;
      templateDownloadTotalBytes.value = Number(payload.totalBytes) || 0;
    });

    if (templateDownloadCancelRequested.value) {
      throw new Error('Download canceled');
    }

    templateDownloadStatus.value = '正在下载模板 XML 和素材包...';
    templateDownloadProgress.value = Math.max(
      templateDownloadProgress.value,
      3,
    );
    const localInfo = await prepareTemplateAssetsWithBosUrls({
      templateId: localTemplateId,
      templateVersion,
      templateBucket,
      downloadId,
    });
    if (canceledTemplateDownloadIds.has(downloadId)) {
      throw new Error('Download canceled');
    }

    templateDownloadStatus.value = '正在解析模板片段...';
    templateDownloadProgress.value = Math.max(
      templateDownloadProgress.value,
      98,
    );
    enterTemplatePreview(topic, localTemplateId, localInfo);
    activeTemplateIsNewborn.value = isNewbornTemplate;
  } catch (error) {
    const message = error?.message || String(error || '');
    const isCanceled =
      message.includes('取消') || message.toLowerCase().includes('canceled');
    if (!isCanceled) {
      systemMessage.error(message || '模板详情加载失败');
    }
  } finally {
    const isCurrentDownload =
      !downloadId || activeDownloadId.value === downloadId;
    if (isCurrentDownload) {
      templateDetailLoading.value = false;
      templateDownloadVisible.value = false;
      templateDownloadCanceling.value = false;
      templateDownloadCancelRequested.value = false;
      templateDownloadStatus.value = '';
      templateDownloadProgress.value = 0;
      templateDownloadDownloadedBytes.value = 0;
      templateDownloadTotalBytes.value = 0;
      activeDownloadId.value = '';
    }
    if (downloadId) {
      canceledTemplateDownloadIds.delete(downloadId);
    }
    if (unlistenProgress) {
      unlistenProgress();
    }
  }
}

// 暂停模板下载，等待 Rust 停止写入后再关闭弹窗并保留断点。
function cancelTemplateDownload() {
  if (!activeDownloadId.value || templateDownloadCanceling.value) return;

  const downloadId = activeDownloadId.value;
  templateDownloadCancelRequested.value = true;
  canceledTemplateDownloadIds.add(downloadId);
  templateDownloadCanceling.value = true;
  templateDownloadStatus.value = '正在暂停并保存下载断点...';

  invoke('cancel_template_download', {
    downloadId,
  }).catch((error) => {
    console.error('[template-download] cancel failed', error);
    canceledTemplateDownloadIds.delete(downloadId);
    templateDownloadCancelRequested.value = false;
    templateDownloadCanceling.value = false;
    templateDownloadStatus.value = '暂停失败，下载仍在继续...';
  });
}

function hidePreviewModal() {
  if (startEditingLoading.value) {
    return;
  }

  previewModalVisible.value = false;
  resetModalPreviewVideo();
  if (currentViewState.value === 'segments') {
    currentViewState.value = 'subtopics';
  }
}

// 模板收藏状态在侧边列表、推荐列表和收藏夹之间保持同步。
function getTemplateFavoriteKey(template) {
  const id = template?.templateId || template?.id || '';
  return id ? String(id) : '';
}

function getTemplateCategoryKey(template) {
  const key =
    template?.templateCategoryId ||
    template?.categoryId ||
    template?.category_id ||
    template?.type ||
    '';

  return key ? String(key) : '';
}

function getTemplateCategoryLabel(template, key) {
  const category = categories.value.find(
    (item) =>
      String(item.categoryId || item.id || '') === key ||
      item.categoryName === template?.categoryName,
  );

  return (
    template?.categoryName ||
    template?.templateCategoryName ||
    category?.categoryName ||
    key ||
    '未分类'
  );
}

function isTemplateFavorited(template) {
  const key = getTemplateFavoriteKey(template);
  return Boolean(key) && favoriteTemplateIds.value.has(key);
}

function isTemplateFavoriteUpdating(template) {
  const key = getTemplateFavoriteKey(template);
  return Boolean(key) && favoriteUpdatingIds.value.has(key);
}

function setTemplateFavoriteState(templateId, favorited) {
  const key = String(templateId || '');
  if (!key) return;

  const nextFavorites = new Set(favoriteTemplateIds.value);
  if (favorited) {
    nextFavorites.add(key);
  } else {
    nextFavorites.delete(key);
  }
  favoriteTemplateIds.value = nextFavorites;

  const patchTemplate = (template) =>
    getTemplateFavoriteKey(template) === key
      ? { ...template, favorite: favorited ? 1 : 0, favorited }
      : template;

  subtopics.value = subtopics.value.map(patchTemplate);
  recommendationCards.value = recommendationCards.value.map(patchTemplate);
  favoriteTemplates.value = favorited
    ? favoriteTemplates.value.map(patchTemplate)
    : favoriteTemplates.value.filter(
        (template) => getTemplateFavoriteKey(template) !== key,
      );
}

function syncTemplateFavoriteStates(templates) {
  const nextFavorites = new Set(favoriteTemplateIds.value);

  for (const template of templates) {
    const key = getTemplateFavoriteKey(template);
    if (!key) continue;

    if (Number(template.favorite) === 1 || template.favorited === true) {
      nextFavorites.add(key);
    } else {
      nextFavorites.delete(key);
    }
  }

  favoriteTemplateIds.value = nextFavorites;
}

function addFavoriteTemplateToLibrary(template) {
  const key = getTemplateFavoriteKey(template);
  if (
    !key ||
    !(template?.title || template?.templateName) ||
    favoriteTemplates.value.some((item) => getTemplateFavoriteKey(item) === key)
  ) {
    return;
  }

  favoriteTemplates.value = [
    {
      ...template,
      favorite: 1,
      favorited: true,
    },
    ...favoriteTemplates.value,
  ];
}

async function loadFavoriteTemplates() {
  favoritesLoading.value = true;

  try {
    const response = await getFavoriteTemplates({
      renter_id: getStoredTenantId(),
      userId: getStoredUserId(),
    });
    const templates = await attachTemplateCovers(
      getResponseList(response).map((template, index) => ({
        ...mapTemplateTopic(template, index),
        favorite: 1,
        favorited: true,
      })),
    );

    favoriteTemplates.value = templates;
    syncTemplateFavoriteStates(templates);
    checkFavoriteTemplateUpdates(templates);
  } catch (error) {
    favoriteTemplates.value = [];
    systemMessage.error(error?.message || '收藏模板加载失败');
  } finally {
    favoritesLoading.value = false;
  }
}

function readFavoriteTemplateUpdateAcknowledgements() {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(FAVORITE_TEMPLATE_UPDATE_NOTICE_STORAGE_KEY) || '{}',
    );
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function checkFavoriteTemplateUpdates(templates) {
  favoriteTemplateUpdateNoticeVisible.value = false;
  favoriteTemplateUpdateItems.value = [];
  const updates = collectFavoriteTemplateUpdates(
    templates,
    readFavoriteTemplateUpdateAcknowledgements(),
  );
  if (!updates.length) return;
  favoriteTemplateUpdateItems.value = updates;
  favoriteTemplateUpdateNoticeVisible.value = true;
}

function acknowledgeFavoriteTemplateUpdateNotice() {
  try {
    const acknowledged = acknowledgeFavoriteTemplateUpdates(
      readFavoriteTemplateUpdateAcknowledgements(),
      favoriteTemplateUpdateItems.value,
    );
    localStorage.setItem(
      FAVORITE_TEMPLATE_UPDATE_NOTICE_STORAGE_KEY,
      JSON.stringify(acknowledged),
    );
  } catch (error) {
    console.error('[favorite-template-update] acknowledgement save failed:', error);
    systemMessage.error('模板更新提示记录失败，请稍后重试');
    return;
  }
  favoriteTemplateUpdateNoticeVisible.value = false;
  favoriteTemplateUpdateItems.value = [];
}

async function toggleTemplateFavorite(template) {
  const key = getTemplateFavoriteKey(template);
  if (!key || isTemplateFavoriteUpdating(template)) return;

  const currentlyFavorited = isTemplateFavorited(template);
  const numericTemplateId = Number(template.templateId || template.id);
  const requestTemplateId = Number.isFinite(numericTemplateId)
    ? numericTemplateId
    : template.templateId || template.id;
  const nextUpdating = new Set(favoriteUpdatingIds.value);
  nextUpdating.add(key);
  favoriteUpdatingIds.value = nextUpdating;

  try {
    const response = await favoriteTemplate({
      action: currentlyFavorited ? 1 : 0,
      renter_id: getStoredTenantId(),
      templateId: requestTemplateId,
      userId: getStoredUserId(),
    });

    if (response?.code !== undefined && Number(response.code) !== 0) {
      throw new Error(response?.msg || '收藏操作失败');
    }

    setTemplateFavoriteState(key, !currentlyFavorited);
    if (!currentlyFavorited) {
      addFavoriteTemplateToLibrary(template);
    }
    systemMessage.success(
      response?.msg || (currentlyFavorited ? '已取消收藏' : '收藏成功'),
    );
  } catch (error) {
    systemMessage.error(error?.message || '收藏操作失败');
  } finally {
    const latestUpdating = new Set(favoriteUpdatingIds.value);
    latestUpdating.delete(key);
    favoriteUpdatingIds.value = latestUpdating;
  }
}

function togglePreviewFavorite() {
  if (!activeTemplateId.value) return;

  toggleTemplateFavorite({
    id: activeTemplateId.value,
    templateId: activeTemplateId.value,
  });
}

// 确认模板后创建后端工程，并切换到素材导入工作流。
async function confirmSelection() {
  if (startEditingLoading.value) {
    return;
  }

  startEditingLoading.value = true;

  try {
    const started = await startEditing();
    if (started) {
      previewModalVisible.value = false;
      resetModalPreviewVideo();
      startPendingNarrationScenePlanPolling(activeBackendProjectId.value);
    }
  } finally {
    startEditingLoading.value = false;
  }
}

function normalizeBackendId(value) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : value;
}

function normalizeBackendBoolean(value) {
  return (
    value === true ||
    value === 1 ||
    value === '1' ||
    String(value ?? '').trim().toLowerCase() === 'true'
  );
}

function hasBackendId(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function startPendingNarrationScenePlanPolling(projectId) {
  if (
    currentViewState.value !== 'import' ||
    String(activeBackendProjectId.value) !== String(projectId) ||
    String(pendingNarrationScenePlanProjectId) !== String(projectId) ||
    !hasBackendId(pendingNarrationScenePlanTaskId)
  ) {
    return;
  }

  const taskId = pendingNarrationScenePlanTaskId;
  pendingNarrationScenePlanTaskId = '';
  pendingNarrationScenePlanProjectId = '';
  startNarrationScenePlanPolling(taskId);
}

function resetNarrationScenePlan() {
  stopNarrationTrackPlayback();
  stopNarrationScenePlanPolling();
  stopNarrationAudioPreview();
  narrationScenePlanTaskId = '';
  narrationScenePlan.value = null;
  narrationScenePlanError.value = '';
  activeAudioDropdownClipId.value = '';
  hoveredAudioOption.value = null;
  hideNarrationClipText();
  activeTrackVolumeId.value = '';
  hideInterviewSegmentPopup();
  audioTimelinePlayheadTime.value = 0;
  for (const clipId of Object.keys(narrationAudioSelections)) {
    delete narrationAudioSelections[clipId];
  }
  for (const trackId of Object.keys(trackVolumes)) {
    if (
      trackId.startsWith('narration-clip-') ||
      trackId.startsWith('interview-clip-') ||
      trackId.startsWith('interview-segment-')
    ) {
      delete trackVolumes[trackId];
    }
  }
  hydrateProjectAudioVolumes();
}

function applyNarrationScenePlan(plan) {
  const clips = restoreNarrationAudio(plan, projectAudioTracks.value.recording);
  narrationScenePlan.value = { ...plan, clips };
  for (const clip of clips) {
    narrationAudioSelections[clip.id] = clip.selectedOptionId;
    trackVolumes[clip.id] = clip.volume;
  }
  narrationScenePlanLoading.value = false;
  narrationScenePlanError.value = '';
  queueProjectAudioPatch({
    recordingVolume: trackVolumes['narration-audio'],
    clips: clips.map((clip) => ({
      startTimeMs: clip.startTimeMs,
      endTimeMs: clip.endTimeMs,
      volume: clip.volume,
      filepath: clip.filepath,
      optionId: clip.selectedOptionId,
    })),
  });
}

function cloneLoadedNarrationScenePlan(plan) {
  if (!Array.isArray(plan?.clips) || plan.clips.length === 0) return null;
  return {
    ...plan,
    clips: plan.clips.map((clip) => ({
      ...clip,
      options: Array.isArray(clip.options)
        ? clip.options.map((option) => ({ ...option }))
        : [],
    })),
  };
}

function restoreLoadedNarrationScenePlan(plan) {
  const restoredPlan = cloneLoadedNarrationScenePlan(plan);
  if (!restoredPlan) return false;
  narrationScenePlan.value = restoredPlan;
  narrationScenePlanLoading.value = false;
  narrationScenePlanError.value = '';
  for (const clip of restoredPlan.clips) {
    if (clip.selectedOptionId) {
      narrationAudioSelections[clip.id] = clip.selectedOptionId;
    }
    trackVolumes[clip.id] = normalizeAudioVolume(clip.volume);
  }
  return true;
}

function getAudioFileName(filepath) {
  let path = String(filepath || '');
  try { path = new URL(path).pathname; } catch { /* Local absolute path. */ }
  const filename = path.replaceAll('\\', '/').split('/').pop() || '';
  try { return decodeURIComponent(filename); } catch { return filename; }
}

function hydrateProjectAudioVolumes() {
  const tracks = projectAudioTracks.value;
  const interviewGroups = interviewSegmentGroups.value;
  trackVolumes['background-audio'] = tracks.background?.volume ?? 100;
  trackVolumes['narration-audio'] = interviewGroups.length > 0
    ? normalizeAudioVolume(interviewGroups[0]?.volume, 50)
    : tracks.recording?.volume ?? 100;
  for (const clip of tracks.recording?.clips || []) {
    trackVolumes[`narration-clip-${clip.xmlIndex}`] = clip.volume;
  }
  for (const clip of narrationTimelineClips.value) {
    if (clip.volumeAdjustable !== false) trackVolumes[clip.id] = clip.volume ?? 100;
    if (clip.selectedOptionId) narrationAudioSelections[clip.id] = clip.selectedOptionId;
  }
}

function queueProjectAudioPatch(patch) {
  if (activeProjectReadOnly.value || !activeProjectDir.value) return;
  projectAudioWriter.queue(activeProjectDir.value, patch);
}

function persistAudioVolume(trackId) {
  const volume = normalizeAudioVolume(trackVolumes[trackId]);
  if (trackId === 'background-audio') queueProjectAudioPatch({ backgroundVolume: volume });
  else if (trackId === 'narration-audio') {
    const interviewGroups = interviewSegmentGroups.value;
    if (interviewGroups.length > 0) {
      queueProjectAudioPatch({
        interviewSegmentUpdates: interviewGroups.map((group) => ({
          mediaAssetId: group.mediaAssetId,
          segmentIndex: group.segmentIndex,
          volume,
        })),
      });
    } else {
      const clipUpdates = narrationTimelineClips.value.map((clip) => {
        trackVolumes[clip.id] = volume;
        return {
          index: clip.xmlIndex,
          startTimeMs: clip.startTimeMs,
          endTimeMs: clip.endTimeMs,
          volume,
        };
      });
      queueProjectAudioPatch({ recordingVolume: volume, clipUpdates });
    }
  } else {
    const clip = narrationTimelineClips.value.find((item) => item.id === trackId);
    if (clip) queueProjectAudioPatch({ clipUpdates: [{
      index: clip.xmlIndex,
      startTimeMs: clip.startTimeMs,
      endTimeMs: clip.endTimeMs,
      volume,
    }] });
  }
}

async function saveProjectAudioBeforeLeaving() {
  try {
    await projectAudioWriter.flush();
    return true;
  } catch (error) {
    systemMessage.error(`音频设置保存失败，请重试：${error?.message || String(error)}`);
    return false;
  }
}

async function prepareCurrentProjectMedia({ progressId = '', onProgress } = {}) {
  const projectDir = activeProjectDir.value;
  if (!projectDir) throw new Error('当前工程目录不存在');
  if (Array.from(interviewAvatarControllers.values()).some((job) => job.projectDir === projectDir)) {
    throw new Error('数字人正在生成，请完成后再预览或导出成片');
  }
  projectAudioPreparing.value = true;
  let unlistenProgress = null;
  try {
    if (progressId && typeof onProgress === 'function') {
      unlistenProgress = await listen(
        PROJECT_MEDIA_PREPARATION_PROGRESS_EVENT,
        (event) => {
          const payload = event.payload || {};
          if (payload.progressId !== progressId) return;
          onProgress(payload);
        },
      );
    }
    await interviewMediaWriteQueue;
    await projectAudioWriter.flush();
    const result = await invoke('prepare_project_audio', {
      projectDir,
      progressId: progressId || null,
    });
    const xml = typeof result === 'string' ? result : result?.xml;
    if (!String(xml || '').trim()) {
      throw new Error('工程音视频准备完成，但未返回工程 XML');
    }
    if (projectDir !== activeProjectDir.value) throw new Error('当前工程已切换，请重新操作');
    syncDownloadedInterviewAssetIds(xml, projectDir);
    applyActiveProjectTemplateXml(xml);
    await refreshInterviewVideoAssets(xml, projectDir);
    return {
      downloadedCount: Math.max(0, Number(result?.downloadedCount) || 0),
    };
  } finally {
    unlistenProgress?.();
    projectAudioPreparing.value = false;
  }
}

function stopNarrationScenePlanPolling() {
  narrationScenePlanPollGeneration += 1;
  narrationScenePlanLoading.value = false;
  if (narrationScenePlanPollTimer) {
    window.clearTimeout(narrationScenePlanPollTimer);
    narrationScenePlanPollTimer = null;
  }
}

function stopProjectNarrationScenePlanPolling(projectId) {
  if (String(pendingNarrationScenePlanProjectId) === String(projectId)) {
    pendingNarrationScenePlanTaskId = '';
    pendingNarrationScenePlanProjectId = '';
  }
  if (String(activeBackendProjectId.value) === String(projectId)) {
    stopNarrationScenePlanPolling();
  }
}

function startNarrationScenePlanPolling(taskId) {
  if (!hasBackendId(taskId)) return;
  if (!templateAllowsNarrationTask(activeTemplateLocalInfo.value?.xmlContent)) {
    stopProjectNarrationScenePlanPolling(activeBackendProjectId.value);
    return;
  }
  const normalizedTaskId = String(taskId);
  if (
    narrationScenePlanTaskId === normalizedTaskId &&
    (narrationScenePlanLoading.value || narrationScenePlan.value)
  ) {
    return;
  }
  if (narrationScenePlan.value) {
    stopNarrationScenePlanPolling();
    narrationScenePlanError.value = '';
  } else {
    resetNarrationScenePlan();
  }
  narrationScenePlanTaskId = normalizedTaskId;
  narrationScenePlanLoading.value = true;
  const generation = narrationScenePlanPollGeneration;
  const projectId = String(activeBackendProjectId.value);
  const isCurrent = () => {
    if (
      generation !== narrationScenePlanPollGeneration ||
      projectId !== String(activeBackendProjectId.value)
    ) return false;
    if (!templateAllowsNarrationTask(activeTemplateLocalInfo.value?.xmlContent)) {
      stopProjectNarrationScenePlanPolling(projectId);
      return false;
    }
    return true;
  };

  const poll = async () => {
    if (!isCurrent()) return;
    narrationScenePlanPollTimer = null;
    try {
      const response = await getNarrationScenePlanList(normalizedTaskId);
      if (!isCurrent()) return;
      const plan = parseNarrationScenePlanResponse(response);
      if (plan !== null) {
        stopNarrationScenePlanPolling();
        applyNarrationScenePlan(plan);
        return;
      }
      narrationScenePlanError.value = '';
    } catch (error) {
      if (!isCurrent()) return;
      narrationScenePlanError.value = error?.message || '旁白方案加载失败';
      console.error('[narration-scene-plan] request failed:', error);
    }

    if (!isCurrent()) return;
    narrationScenePlanPollTimer = window.setTimeout(
      poll,
      NARRATION_SCENE_PLAN_POLL_INTERVAL_MS,
    );
  };

  void poll();
}

function readNarrationTaskDbId(projectId) {
  if (!hasBackendId(projectId)) return '';

  try {
    const stored = JSON.parse(
      localStorage.getItem(NARRATION_TASK_STORAGE_KEY) || '{}',
    );
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
      return '';
    }
    const taskDbId = stored[String(projectId)];
    return hasBackendId(taskDbId) ? taskDbId : '';
  } catch (error) {
    console.error('[narration-task] local state read failed:', error);
    return '';
  }
}

function saveNarrationTaskDbId(projectId, taskDbId) {
  let stored = {};
  try {
    const parsed = JSON.parse(
      localStorage.getItem(NARRATION_TASK_STORAGE_KEY) || '{}',
    );
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      stored = parsed;
    }
  } catch (error) {
    console.warn('[narration-task] resetting invalid local state:', error);
  }

  stored[String(projectId)] = taskDbId;
  localStorage.setItem(NARRATION_TASK_STORAGE_KEY, JSON.stringify(stored));
}

function templateAllowsNarrationTask(xmlContent) {
  const content = String(xmlContent || '').trim();
  if (!content) return false;

  const xml = new DOMParser().parseFromString(content, 'text/xml');
  if (xml.querySelector('parsererror')) {
    console.warn('[narration-task] skipped: template XML is invalid');
    return false;
  }

  // Special interview groups use video-submit/video/status instead of this task.
  if (Array.from(xml.getElementsByTagName('media-asset')).some(
    (asset) => String(asset.getAttribute('special') || '').trim().toLowerCase() === 'true',
  )) return false;

  return Array.from(xml.getElementsByTagName('track')).some(
    (track) =>
      String(track.getAttribute('id') || '').trim() === 'recording' &&
      track.getElementsByTagName('clip').length > 0,
  );
}

async function ensureNarrationTask(
  projectId,
  userId,
  projectXml = activeTemplateLocalInfo.value?.xmlContent,
) {
  const latestProjectXml = String(projectId) === String(activeBackendProjectId.value)
    ? activeTemplateLocalInfo.value?.xmlContent || projectXml
    : projectXml;
  if (
    !templateAllowsNarrationTask(projectXml) ||
    !templateAllowsNarrationTask(latestProjectXml)
  ) {
    stopProjectNarrationScenePlanPolling(projectId);
    console.log(
      '[narration-task] skipped: template has special media assets or no recording track clips',
      { projectId },
    );
    return true;
  }

  if (!hasBackendId(projectId) || !hasBackendId(userId)) {
    systemMessage.error('工程或用户信息不完整，无法创建旁白任务');
    return false;
  }

  const normalizedProjectId = String(projectId);
  const inMemoryTaskDbId =
    activeNarrationTaskProjectId === normalizedProjectId
      ? activeNarrationTaskDbId
      : '';
  const storedTaskDbId = readNarrationTaskDbId(projectId);
  const existingTaskDbId = inMemoryTaskDbId || storedTaskDbId;

  if (hasBackendId(existingTaskDbId)) {
    try {
      saveNarrationTaskDbId(projectId, existingTaskDbId);
      activeNarrationTaskProjectId = normalizedProjectId;
      activeNarrationTaskDbId = existingTaskDbId;
      if (String(existingTaskDbId) !== narrationScenePlanTaskId) {
        pendingNarrationScenePlanTaskId = String(existingTaskDbId);
        pendingNarrationScenePlanProjectId = normalizedProjectId;
      }
      return true;
    } catch (error) {
      console.error('[narration-task] local state save failed:', error);
      systemMessage.error('旁白任务信息保存到本地失败');
      return false;
    }
  }

  try {
    const expectTime = getNarrationExpectedTimeMs(projectXml);
    console.log('[narration-task] creating', {
      renterId: '-1',
      userId,
      projectId,
      expectTime,
    });
    const response = await createNarrationTask({
      renterId: '-1',
      userId: normalizeBackendId(userId),
      projectId: normalizeBackendId(projectId),
      expectTime,
    });
    if (response?.code !== undefined && Number(response.code) !== 0) {
      throw new Error(response?.msg || '旁白任务创建失败');
    }

    const payload = getResponsePayload(response) || {};
    const taskDbId = payload.taskDbId;
    if (!hasBackendId(taskDbId)) {
      throw new Error('旁白任务创建成功，但未返回 taskDbId');
    }

    activeNarrationTaskProjectId = normalizedProjectId;
    activeNarrationTaskDbId = taskDbId;
    pendingNarrationScenePlanTaskId = String(taskDbId);
    pendingNarrationScenePlanProjectId = normalizedProjectId;
    saveNarrationTaskDbId(projectId, taskDbId);
    console.log('[narration-task] created', { projectId, taskDbId });
    return true;
  } catch (error) {
    console.error('[narration-task] create failed:', error);
    systemMessage.error(error?.message || '旁白任务创建失败');
    return false;
  }
}

function readPendingProjectCopy(sourceProjectId, templateId) {
  try {
    const pending =
      pendingProjectCopyRecovery ||
      JSON.parse(
        localStorage.getItem(PROJECT_COPY_RECOVERY_STORAGE_KEY) || 'null',
      );
    if (
      String(pending?.sourceProjectId || '') === String(sourceProjectId || '') &&
      String(pending?.templateId || '') === String(templateId || '') &&
      pending?.newProjectId &&
      pending?.newProjectName
    ) {
      return pending;
    }
  } catch (error) {
    console.error('[project-copy] recovery state read failed:', error);
  }
  return null;
}

function savePendingProjectCopy(pending) {
  pendingProjectCopyRecovery = pending;
  try {
    localStorage.setItem(
      PROJECT_COPY_RECOVERY_STORAGE_KEY,
      JSON.stringify(pending),
    );
  } catch (error) {
    console.error('[project-copy] recovery state save failed:', error);
  }
}

function clearPendingProjectCopy() {
  pendingProjectCopyRecovery = null;
  try {
    localStorage.removeItem(PROJECT_COPY_RECOVERY_STORAGE_KEY);
  } catch (error) {
    console.error('[project-copy] recovery state clear failed:', error);
  }
}

function syncProjectTemplateUpdate(payload) {
  const projectId = String(payload?.projectId ?? '').trim();
  const updatePromise = projectUpdateInFlight.then(async () => {
    try {
      const response = await updateProject(payload);
      if (response?.code !== undefined && Number(response.code) !== 0) {
        throw new Error(response?.msg || '工程信息同步失败');
      }
      const narrationTaskReady = await ensureNarrationTask(
        payload.projectId,
        getStoredUserId(),
        payload.projectXml,
      );
      if (!narrationTaskReady) return false;

      startPendingNarrationScenePlanPolling(payload.projectId);
      return true;
    } catch (error) {
      console.error('[project] template update sync failed:', error);
      systemMessage.error(error?.message || '工程信息同步失败');
      return false;
    }
  });
  projectUpdateInFlight = updatePromise;
  projectUpdateInFlightProjectId = projectId;
  return updatePromise;
}

function scheduleProjectTemplateUpdate(projectXml) {
  if (activeProjectReadOnly.value) return;
  if (!projectXml || !activeBackendProjectId.value || !activeTemplateId.value) {
    return;
  }

  pendingProjectUpdate = {
    projectId: normalizeBackendId(activeBackendProjectId.value),
    projectName: activeTemplateName.value || previewTitle.value || '未命名工程',
    projectXml,
    templateId: normalizeBackendId(activeTemplateId.value),
  };

  if (projectUpdateTimer) {
    window.clearTimeout(projectUpdateTimer);
  }

  projectUpdateTimer = window.setTimeout(() => {
    const payload = pendingProjectUpdate;
    projectUpdateTimer = null;
    pendingProjectUpdate = null;
    if (payload) {
      syncProjectTemplateUpdate(payload);
    }
  }, 5000);
}

function applyActiveProjectTemplateXml(projectXml) {
  if (!projectXml || !activeTemplateLocalInfo.value) return;
  activeTemplateLocalInfo.value = {
    ...activeTemplateLocalInfo.value,
    xmlContent: projectXml,
  };
  if (!templateAllowsNarrationTask(projectXml)) {
    stopProjectNarrationScenePlanPolling(activeBackendProjectId.value);
  }
  scheduleProjectTemplateUpdate(projectXml);
}

function applyActiveProjectXmlUpdate(update) {
  const templateXml = update?.templateXml || update?.projectXml || '';
  const projectFileXml = update?.projectFileXml || '';
  if (templateXml) applyActiveProjectTemplateXml(templateXml);
  if (projectFileXml) activeProjectFileXmlContent.value = projectFileXml;
}

function flushPendingProjectTemplateUpdate() {
  if (projectUpdateTimer) {
    window.clearTimeout(projectUpdateTimer);
    projectUpdateTimer = null;
  }

  const payload = pendingProjectUpdate;
  pendingProjectUpdate = null;
  if (payload) {
    if (
      String(payload.projectId ?? '').trim() ===
      String(activeBackendProjectId.value ?? '').trim()
    ) {
      return syncProjectTemplateUpdate(payload);
    }
    return Promise.resolve(true);
  }
  if (
    projectUpdateInFlightProjectId &&
    projectUpdateInFlightProjectId ===
      String(activeBackendProjectId.value ?? '').trim()
  ) {
    return projectUpdateInFlight;
  }
  return Promise.resolve(true);
}

async function ensureProjectTemplateSyncedForExport() {
  if (activeProjectReadOnly.value) return true;
  return flushPendingProjectTemplateUpdate();
}

async function createBackendProjectIfNeeded() {
  if (activeBackendProjectId.value) {
    return true;
  }

  const renterId = getStoredTenantId();
  const userId = getStoredUserId();
  const templateId = activeTemplateId.value;
  const projectName =
    activeTemplateName.value || previewTitle.value || `工程 ${Date.now()}`;

  if (!renterId || !userId || !templateId) {
    systemMessage.error('用户或模板信息不完整，无法创建工程');
    return false;
  }

  try {
    console.log('[project] creating backend project', {
      projectName,
      renter_id: renterId,
      templateId,
      userId,
    });
    const response = await createProject({
      projectName,
      renter_id: renterId,
      templateId: normalizeBackendId(templateId),
      userId: normalizeBackendId(userId),
    });

    if (response?.code !== undefined && Number(response.code) !== 0) {
      throw new Error(response?.msg || '工程创建失败');
    }

    const payload = getResponsePayload(response) || {};
    activeBackendProjectId.value = payload.projectId || payload.id || '';
    if (!activeBackendProjectId.value) {
      throw new Error('创建工程成功，但未返回工程 ID');
    }
    activeProjectExported.value = false;
    activeProjectHasPaid.value = false;
    console.log('[project] backend project created', {
      projectId: activeBackendProjectId.value,
    });
    return true;
  } catch (error) {
    console.error('[project] backend project create failed:', error);
    systemMessage.error(error?.message || '工程创建失败');
    return false;
  }
}

async function startEditing() {
  pendingNarrationScenePlanTaskId = '';
  pendingNarrationScenePlanProjectId = '';
  resetNarrationScenePlan();
  cancelAllAssetVideoPreprocessTasks();
  editingFromDraftLibrary.value = false;
  const backendProjectCreated = await createBackendProjectIfNeeded();
  if (!backendProjectCreated) {
    return false;
  }

  if (activeTemplateId.value && !activeProjectDir.value) {
    try {
      const workspace = await invoke('create_project_workspace', {
        projectId: String(activeBackendProjectId.value),
        templateId: activeTemplateId.value,
      });
      activeProjectDir.value = workspace.projectDir;
      activeTemplateLocalInfo.value = {
        ...activeTemplateLocalInfo.value,
        templateDir: workspace.projectDir,
        templateFilePath: workspace.templateFilePath,
        xmlContent: workspace.projectXml,
      };
      activeProjectFileXmlContent.value = workspace.projectFileXml || '';
      scheduleProjectTemplateUpdate(workspace.projectXml);
    } catch (error) {
      systemMessage.error(error?.message || '项目目录创建失败');
      return false;
    }
  }

  loadMyProjects();

  clearProjectEditingState();
  hydrateProjectAudioVolumes();
  await initializeDefaultTemplateAssets();
  try {
    await initializeProjectAssetOffsets();
    await initializeProjectAssetProperties();
  } catch (error) {
    const message =
      (typeof error === 'string' ? error : error?.message) ||
      '工程素材属性初始化失败';
    systemMessage.error(message);
    return false;
  }
  currentViewState.value = 'import';
  mainMode.value = 'player';
  timelineCollapsed.value = false;
  showFinishedControls.value = false;
  await nextTick();

  const firstSegmentWithVideo = importSegments.value.find(
    (segment) => segment.videos.length > 0,
  );
  if (firstSegmentWithVideo) {
    selectVideoForTimeline(
      firstSegmentWithVideo.videos[0],
      firstSegmentWithVideo.name,
    );
  } else {
    selectVideoForTimeline('视频 1', '视频轨道 V1');
  }
  schedulePlayerResize();

  return true;
}

async function handleSidebarBack() {
  if (blockWhileMaterialImporting()) return;
  if (!(await saveProjectAudioBeforeLeaving())) return;
  await flushPendingAssetPropertyUpdates();
  if (currentViewState.value === 'import') {
    cancelAllAssetVideoPreprocessTasks();
    flushPendingProjectTemplateUpdate();
    activeProjectDir.value = '';
    activeProjectFileXmlContent.value = '';
    activeBackendProjectId.value = '';
    activeProjectExported.value = false;
    editingFromDraftLibrary.value = false;
    clearProjectEditingState();
    showFinishedControls.value = false;
    currentViewState.value = 'segments';
    mainMode.value = 'grid';
    timelineCollapsed.value = true;
    previewModalVisible.value = true;
  } else if (currentViewState.value === 'segments') {
    currentViewState.value = 'subtopics';
    previewModalVisible.value = false;
    resetModalPreviewVideo();
  }
}

// 素材导入状态与本地路径处理。
function getSegmentImportState(segmentId) {
  return segmentImportState[segmentId] || { imported: false, videos: [] };
}

function getVideoItemKey(segment, video, videoIndex) {
  return (
    video?.id ||
    `${segment?.id || 'segment'}-${videoIndex}-${video?.name || 'video'}`
  );
}

function setImportVideoItemRef(key, element) {
  const normalizedKey = String(key || '');
  if (!normalizedKey) return;

  if (element) {
    importVideoItemRefs.set(normalizedKey, element);
  } else {
    importVideoItemRefs.delete(normalizedKey);
  }
}

function normalizeComparablePath(filePath) {
  return String(filePath || '')
    .replaceAll('\\', '/')
    .replace(/\/+/g, '/')
    .replace(/\/$/g, '')
    .toLowerCase();
}

function isProjectImportedVideo(video) {
  if (!video) return false;
  if (video.projectFilepath) return true;

  const projectDir = normalizeComparablePath(activeProjectDir.value);
  const localPath = normalizeComparablePath(video.localPath);

  return Boolean(
    projectDir && localPath && localPath.startsWith(`${projectDir}/`),
  );
}

function isSegmentFullyImported(segment) {
  const videos = segment?.videos || [];
  const targetCount = Number(segment?.count) || 0;

  return (
    targetCount > 0 &&
    videos.length >= targetCount &&
    videos.slice(0, targetCount).every(isProjectImportedVideo)
  );
}

function hasImportedVideoInSegment(segment) {
  return (segment?.videos || []).some(isProjectImportedVideo);
}

function hasDefaultTemplateVideos() {
  return importSegments.value.some((segment) =>
    segment.videos.some(
      (video) =>
        !video.generatedInterview &&
        (Boolean(video?.localPath) || Boolean(video?.onlineOnly)) &&
        !isProjectImportedVideo(video),
    ),
  );
}

function getVideoRequiredDurationSeconds(video) {
  const segmentDuration = Number(video?.segmentDurationSeconds);
  if (Number.isFinite(segmentDuration) && segmentDuration > 0) {
    return segmentDuration;
  }
  const templateDuration = findTemplateAreaDurationSeconds(video?.assetId);

  return Number.isFinite(templateDuration) && templateDuration > 0
    ? templateDuration
    : 0;
}

function getVideoRequiredDurationLabel(video) {
  const requiredDuration = getVideoRequiredDurationSeconds(video);
  return requiredDuration > 0
    ? formatTimelineTick(Math.max(1, requiredDuration))
    : '--';
}

function collectInvalidDurationVideoKeys() {
  const invalidKeys = new Set();
  const adaptedAssetIds = getAutoAdaptedAssetIds();

  for (const segment of importSegments.value) {
    segment.videos.forEach((video, videoIndex) => {
      const assetIds = video?.interviewMainSegment
        ? (video.subSegmentItems || [])
            .filter((item) => !item.voiceOnly)
            .map((item) => String(item.assetId || ''))
        : [String(video?.assetId || '')];
      if (assetIds.some((assetId) => adaptedAssetIds.has(assetId))) {
        invalidKeys.add(getVideoItemKey(segment, video, videoIndex));
      }
    });
  }

  return invalidKeys;
}

function refreshInvalidDurationVideoState() {
  invalidDurationVideoKeys.value = collectInvalidDurationVideoKeys();
  return invalidDurationVideoKeys.value.size === 0;
}

function isVideoDurationInvalid(segment, video, videoIndex) {
  return invalidDurationVideoKeys.value.has(
    getVideoItemKey(segment, video, videoIndex),
  );
}

function getFileNameFromPath(filePath) {
  return (
    String(filePath || '')
      .replaceAll('\\', '/')
      .split('/')
      .filter(Boolean)
      .pop() || '视频素材'
  );
}

function getDisplayVideoName(filePath) {
  return getFileNameFromPath(filePath).replace(/^[0-9a-f]{16}_/i, '');
}

function joinLocalPath(basePath, relativePath) {
  const separator = String(basePath || '').includes('\\') ? '\\' : '/';
  const base = String(basePath || '').replace(/[\\/]+$/g, '');
  let relative = String(relativePath || '')
    .replaceAll('\\', '/')
    .replace(/^[\\/]+|[\\/]+$/g, '');

  if (separator === '\\') {
    relative = relative.replaceAll('/', '\\');
  }

  return [base, relative].filter(Boolean).join(separator);
}

function resolveTemplateAssetPath(filePath) {
  const localInfo = activeTemplateLocalInfo.value || {};
  const normalizedPath = String(filePath || '')
    .replaceAll('\\', '/')
    .replace(/^\.\//, '');

  if (!normalizedPath) return '';
  if (/^[a-zA-Z]:\//.test(normalizedPath) || normalizedPath.startsWith('/')) {
    return normalizedPath;
  }
  if (normalizedPath.startsWith('template/assets/')) {
    return joinLocalPath(
      localInfo.assetsDir,
      normalizedPath.slice('template/assets/'.length),
    );
  }
  if (normalizedPath.startsWith('assets/')) {
    return joinLocalPath(
      localInfo.assetsDir,
      normalizedPath.slice('assets/'.length),
    );
  }
  if (normalizedPath.startsWith('template/')) {
    return joinLocalPath(
      localInfo.templateDir,
      normalizedPath.slice('template/'.length),
    );
  }

  return joinLocalPath(localInfo.templateDir, normalizedPath);
}

function resolveTemplateVideoSource(filePath) {
  if (/^https?:\/\//i.test(String(filePath || ''))) return filePath;
  const localPath = resolveTemplateAssetPath(filePath);
  return localPath ? convertFileSrc(localPath) : '';
}

function getVideoSourceType(source) {
  const path = String(source || '').split(/[?#]/)[0] || '';
  const extension = path.split('.').pop()?.toLowerCase() || '';

  return VIDEO_SOURCE_TYPES[extension] || '';
}

// 从模板 XML 中读取素材区域，后续解析同时提供 DOM 和文本兜底方案。
function getActiveTemplateXmlContent() {
  return activeTemplateLocalInfo.value?.xmlContent || '';
}

function getDirectChildElements(parent, tagName) {
  const lowerTagName = tagName.toLowerCase();

  return Array.from(parent.children).filter(
    (child) => child.tagName.toLowerCase() === lowerTagName,
  );
}

function parseTemplateAssetProperties(xmlContent, assetId) {
  const normalizedAssetId = String(assetId || '').trim();
  if (!xmlContent || !normalizedAssetId) return null;

  const xml = new DOMParser().parseFromString(xmlContent, 'text/xml');
  if (xml.querySelector('parsererror')) return null;
  const property = Array.from(xml.querySelectorAll('area'))
    .filter(
      (candidate) =>
        candidate.getAttribute('asset-id') === normalizedAssetId,
    )
    .map((area) => getDirectChildElements(area, 'property')[0])
    .find(Boolean);
  if (!property) return null;

  const readText = (name, fallback = '') =>
    getDirectChildElements(property, name)[0]?.textContent?.trim() || fallback;
  const readNumber = (name, fallback) => {
    const text = readText(name);
    if (!text) return fallback;
    const value = Number(text);
    return Number.isFinite(value) ? value : fallback;
  };
  const skinToneValue = Math.min(
    1,
    Math.max(-1, readNumber('skin_tone', 0)),
  );
  const rotation = readNumber('rotation', 0);
  const canvas = activeTemplateCanvas.value;
  const positionScaleX = canvas.editorWidth / canvas.width;
  const positionScaleY = canvas.editorHeight / canvas.height;

  return {
    x: readNumber('positionX', canvas.width / 2) * positionScaleX,
    y: readNumber('positionY', canvas.height / 2) * positionScaleY,
    angle: rotation,
    scale: readNumber('scale', 1),
    canvasWidth: canvas.editorWidth,
    canvasHeight: canvas.editorHeight,
    transformOrigin: readText('transform_origin', 'center'),
    beauty: {
      lutStyle: lutOptionIdFromStoredValue(readText('lut_style', 'none')),
      lutFile:
        readText('lut_style', 'none') === 'none'
          ? ''
          : readText('lut_style', ''),
      lutIntensity: Math.min(
        100,
        Math.max(0, readNumber('lut_intensity', 0.5) * 100),
      ),
      skinTone:
        skinToneValue < 0
          ? 'natural'
          : skinToneValue > 0
            ? 'warm'
            : 'off',
      skinIntensity: Math.abs(skinToneValue) * 100,
      smoothing: Math.min(
        100,
        Math.max(0, readNumber('smoothing', 0) * 100),
      ),
      whitening: Math.min(
        100,
        Math.max(0, readNumber('whiteness', 0) * 100),
      ),
      saturation: Math.min(
        200,
        Math.max(0, readNumber('saturation', 100)),
      ),
      stabilization: readText('stabilization', 'false') === 'true',
      oneClickBeauty: readText('one_click_beauty', 'false') === 'true',
    },
  };
}

function mergeProjectFileTransformValues(templateValues, projectFileValues) {
  const baseValues = templateValues || createDefaultVideoTransformValues();
  const transformValues =
    projectFileValues || createDefaultVideoTransformValues();
  return {
    ...baseValues,
    x: transformValues.x,
    y: transformValues.y,
    angle: transformValues.angle,
    scale: transformValues.scale,
  };
}

function getPersistedAssetTransformValues(assetId) {
  const templateValues = parseTemplateAssetProperties(
    activeTemplateLocalInfo.value?.xmlContent,
    assetId,
  );
  const projectFileValues = parseTemplateAssetProperties(
    activeProjectFileXmlContent.value,
    assetId,
  );
  return mergeProjectFileTransformValues(templateValues, projectFileValues);
}

function parseTemplateAssetGeneratePath(xmlContent, assetId) {
  const normalizedAssetId = String(assetId || '').trim();
  if (!xmlContent || !normalizedAssetId) return '';

  const xml = new DOMParser().parseFromString(xmlContent, 'text/xml');
  if (xml.querySelector('parsererror')) return '';
  const propertyGeneratePath = Array.from(xml.querySelectorAll('area'))
    .filter(
      (candidate) =>
        candidate.getAttribute('asset-id') === normalizedAssetId,
    )
    .map((area) => getDirectChildElements(area, 'property')[0])
    .filter(Boolean)
    .map(
      (property) =>
        getDirectChildElements(property, 'generatepath')[0]?.textContent?.trim() ||
        '',
    )
    .find(Boolean);
  if (propertyGeneratePath) return propertyGeneratePath;

  const legacyAsset = Array.from(xml.querySelectorAll('asset')).find(
    (candidate) => candidate.getAttribute('id') === normalizedAssetId,
  );
  return legacyAsset?.getAttribute('generatepath')?.trim() || '';
}

function normalizeTemplateDurationSeconds(durationValue) {
  const duration = normalizeTemplateDurationMs(durationValue);
  if (!duration) return 0;

  return duration / 1000;
}

function normalizeTemplateDurationMs(durationValue) {
  const duration = Number(String(durationValue || '').trim());
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

function getAreaSourceDurationInfoFromElement(area) {
  const source = getDirectChildElements(area, 'source')[0];
  const durationRaw = source
    ? getDirectChildElements(source, 'duration')[0]?.textContent?.trim() || ''
    : '';

  return {
    durationRaw,
    durationMs: normalizeTemplateDurationMs(durationRaw),
    durationSeconds: normalizeTemplateDurationSeconds(durationRaw),
  };
}

function getDirectChildText(parent, tagNames) {
  const names = Array.isArray(tagNames) ? tagNames : [tagNames];
  const lowerNames = names.map((name) => String(name).toLowerCase());
  const child = Array.from(parent.children).find((element) =>
    lowerNames.includes(element.tagName.toLowerCase()),
  );

  return child?.textContent?.trim() || '';
}

function findTemplateAreaMatchesFromDom(xmlContent, assetId) {
  const xml = new DOMParser().parseFromString(xmlContent, 'text/xml');
  if (xml.querySelector('parsererror')) return null;

  const matches = [];
  const clips = Array.from(xml.querySelectorAll('clips'));
  for (const clipsElement of clips) {
    const clipElements = getDirectChildElements(clipsElement, 'clip');
    for (const [clipIndex, clip] of clipElements.entries()) {
      const clipStarttime = getDirectChildText(clip, ['starttime', 'start']);
      const clipDuration = getDirectChildText(clip, 'duration');
      const filter = getDirectChildElements(clip, 'filter')[0];
      const filterEffect = filter ? getDirectChildText(filter, 'effect') : '';
      const filterDuration = filter ? getDirectChildText(filter, 'duration') : '';
      const previousClip = clipElements[clipIndex - 1];
      const previousFilter = previousClip
        ? getDirectChildElements(previousClip, 'filter')[0]
        : null;
      const previousFilterEffect = previousFilter
        ? getDirectChildText(previousFilter, 'effect')
        : '';
      const previousFilterDuration = previousFilter
        ? getDirectChildText(previousFilter, 'duration')
        : '';
      const areas = getDirectChildElements(clip, 'area');
      for (const area of areas) {
        if (area.getAttribute('asset-id') === assetId) {
          matches.push({
            clipsId: clipsElement.getAttribute('id') || '',
            clipId: clip.getAttribute('id') || '',
            clipStarttime,
            clipDuration,
            filterEffect,
            filterDuration,
            previousFilterEffect,
            previousFilterDuration,
            areaId: area.getAttribute('id') || '',
            clipsAssetId: area.getAttribute('asset-id') || '',
            ...getAreaSourceDurationInfoFromElement(area),
          });
        }
      }
    }
  }

  return matches;
}

function findTemplateAreaMatchesFromText(xmlContent, assetId) {
  const xmlWithoutComments = xmlContent.replace(/<!--[\s\S]*?-->/g, '');
  const clipsMatches = Array.from(
    xmlWithoutComments.matchAll(/<clips\b([^>]*)>([\s\S]*?)<\/clips>/gi),
  );
  const matches = [];

  for (const clipsMatch of clipsMatches) {
    const clipsAttributes = clipsMatch[1] || '';
    const clipsBody = clipsMatch[2] || '';
    const clipMatches = Array.from(
      clipsBody.matchAll(/<clip\b([^>]*)>([\s\S]*?)<\/clip>/gi),
    );

    for (const [clipIndex, clipMatch] of clipMatches.entries()) {
      const clipAttributes = clipMatch[1] || '';
      const clipBody = clipMatch[2] || '';
      const clipStarttime =
        getElementText(clipBody, 'starttime') ||
        getElementText(clipBody, 'start');
      const clipDuration = getElementText(clipBody, 'duration');
      const filterBody = getElementText(clipBody, 'filter');
      const filterEffect = getElementText(filterBody, 'effect');
      const filterDuration = getElementText(filterBody, 'duration');
      const previousClipBody = clipMatches[clipIndex - 1]?.[2] || '';
      const previousFilterBody = getElementText(previousClipBody, 'filter');
      const previousFilterEffect = getElementText(
        previousFilterBody,
        'effect',
      );
      const previousFilterDuration = getElementText(
        previousFilterBody,
        'duration',
      );
      const areaMatches = Array.from(
        clipBody.matchAll(/<area\b([^>]*)>([\s\S]*?)<\/area>/gi),
      );

      for (const areaMatch of areaMatches) {
        const areaAttributes = areaMatch[1] || '';
        const areaBody = areaMatch[2] || '';
        const clipsAssetId = getAttributeValue(areaAttributes, 'asset-id');
        if (clipsAssetId !== assetId) {
          continue;
        }

        const durationRaw = getElementText(
          getElementText(areaBody, 'source'),
          'duration',
        );

        matches.push({
          clipsId: getAttributeValue(clipsAttributes, 'id'),
          clipId: getAttributeValue(clipAttributes, 'id'),
          clipStarttime,
          clipDuration,
          filterEffect,
          filterDuration,
          previousFilterEffect,
          previousFilterDuration,
          areaId: getAttributeValue(areaAttributes, 'id'),
          clipsAssetId,
          durationRaw,
          durationMs: normalizeTemplateDurationMs(durationRaw),
          durationSeconds: normalizeTemplateDurationSeconds(durationRaw),
        });
      }
    }
  }

  return matches;
}

function findTemplateAreaMatches(assetId) {
  const xmlContent = getActiveTemplateXmlContent();
  const normalizedAssetId = String(assetId || '').trim();
  if (!xmlContent || !normalizedAssetId) return [];

  return (
    findTemplateAreaMatchesFromDom(xmlContent, normalizedAssetId) ??
    findTemplateAreaMatchesFromText(xmlContent, normalizedAssetId)
  );
}

// 为时间线选区查找当前素材对应的模板时长约束。
function findTemplateAreaMatch(assetId) {
  return findTemplateAreaMatches(assetId)[0] || null;
}

function normalizeClipTransition(effectValue, durationValue) {
  const effect = String(effectValue || '').trim();
  const duration = Number(durationValue);
  // Yellow_Glare 保留在模板中由整片合成处理，不拆分到单素材预览。
  if (
    !effect ||
    effect.toLowerCase() === 'yellow_glare' ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return { effect: '', duration: 0 };
  }
  return { effect, duration: duration / 2 };
}

function buildClipTransitionParams(assetId) {
  const candidates = findTemplateAreaMatches(assetId).map((match) => {
    const startTransition = normalizeClipTransition(
      match.previousFilterEffect,
      match.previousFilterDuration,
    );
    const endTransition = normalizeClipTransition(
      match.filterEffect,
      match.filterDuration,
    );
    const clipDuration = Number(match.clipDuration);

    return {
      clipDuration:
        match.clipDuration && Number.isFinite(clipDuration) && clipDuration >= 0
          ? clipDuration
          : '',
      startFilterEffect: startTransition.effect,
      startFilterDuration: startTransition.duration,
      endFilterEffect: endTransition.effect,
      endFilterDuration: endTransition.duration,
      transitionDuration:
        startTransition.duration + endTransition.duration,
    };
  });

  const selected = candidates.reduce((best, candidate) => {
    if (!best || candidate.transitionDuration > best.transitionDuration) {
      return candidate;
    }
    return best;
  }, null);

  if (!selected) {
    return {
      clipDuration: '',
      startFilterEffect: '',
      startFilterDuration: 0,
      endFilterEffect: '',
      endFilterDuration: 0,
    };
  }

  const { transitionDuration: _transitionDuration, ...params } = selected;
  return params;
}

function findLongestTemplateAreaMatch(assetId) {
  return findTemplateAreaMatches(assetId).reduce((longest, match) => {
    const duration = Number(match.durationMs) || 0;
    const longestDuration = Number(longest?.durationMs) || 0;
    return duration > longestDuration ? match : longest;
  }, null);
}

function findTemplateAreaDurationSeconds(assetId) {
  return findLongestTemplateAreaMatch(assetId)?.durationSeconds || null;
}

function getAutoAdaptedAssetIds() {
  const assetIds = new Set();
  const xmlContent = getActiveTemplateXmlContent();
  if (!xmlContent) return assetIds;
  const xml = new DOMParser().parseFromString(xmlContent, 'text/xml');
  if (xml.querySelector('parsererror')) return assetIds;
  Array.from(xml.querySelectorAll('area')).forEach((area) => {
    const transform = getDirectChildElements(area, 'transform')[0];
    const speed = transform && getDirectChildElements(transform, 'speed')[0];
    const assetId = area.getAttribute('asset-id') || '';
    if (assetId && speed?.getAttribute('data-auto-slowdown') === 'true') {
      assetIds.add(assetId);
    }
  });
  return assetIds;
}

function getAutoAdaptedVideoCount() {
  const adaptedAssetIds = getAutoAdaptedAssetIds();
  const visibleAdaptedAssetIds = new Set();
  importSegments.value.forEach((segment) => {
    segment.videos.forEach((video) => {
      const assetId = String(video?.assetId || '');
      if (assetId && adaptedAssetIds.has(assetId)) {
        visibleAdaptedAssetIds.add(assetId);
      }
    });
  });
  return visibleAdaptedAssetIds.size;
}

function requestAdaptiveDurationConfirmation(action) {
  const count = getAutoAdaptedVideoCount();
  if (count <= 0) return false;

  adaptiveDurationConfirmCount.value = count;
  pendingAdaptiveDurationAction.value = action;
  adaptiveDurationConfirmVisible.value = true;
  return true;
}

function cancelAdaptiveDurationConfirmation() {
  adaptiveDurationConfirmVisible.value = false;
  adaptiveDurationConfirmCount.value = 0;
  pendingAdaptiveDurationAction.value = '';
}

async function confirmAdaptiveDurationAction() {
  const action = pendingAdaptiveDurationAction.value;
  cancelAdaptiveDurationConfirmation();
  if (action === 'preview') {
    await startSidebarVideoPreview();
  } else if (action === 'export') {
    await selectExportFile();
  }
}

function getTimelineSelectionDuration(videoInfo, videoDuration) {
  const templateDuration = findTemplateAreaDurationSeconds(videoInfo.assetId);

  return Number.isFinite(templateDuration) && templateDuration > 0
    ? Math.max(1, templateDuration)
    : Math.max(1, videoDuration);
}

function logTemplateAssetDurationMatch(videoInfo) {
  const materialAssetId = videoInfo.assetId || '';
  const areaMatches = findTemplateAreaMatches(materialAssetId);
  const areaMatch = findLongestTemplateAreaMatch(materialAssetId);

  console.log('[duration-track]', {
    materialAssetId,
    clipsAssetId: areaMatch?.clipsAssetId || '',
    duration: areaMatch?.durationRaw || '',
    durationSeconds: areaMatch?.durationSeconds || null,
    matched: Boolean(areaMatch),
    fallbackToVideoDuration: !areaMatch,
    videoDurationSeconds: videoInfo.durationSeconds || null,
    timelineTrackDuration: timeline.totalDuration,
    timelineSelectionDuration: timeline.selectedDuration,
    matchedAreas: areaMatches.map((match) => ({
      areaId: match.areaId,
      clipsAssetId: match.clipsAssetId,
      duration: match.durationRaw,
      durationSeconds: match.durationSeconds,
    })),
  });
}

// 切换视频前缓存时间线状态，避免不同素材之间互相覆盖选区。
function cacheCurrentVideoTimelineState() {
  const key = selectedVideoKey.value;
  if (!key) return;

  videoTimelineStateCache[key] = {
    startTime: timeline.startTime,
  };
}

function getVideoTimelineState(key) {
  return videoTimelineStateCache[key] || null;
}

async function createTemplateAssetVideo(asset, index, { interview = false } = {}) {
  if (interview) {
    const filepath = String(asset.filepath || '').trim();
    const existingAssetIds = activeTemplateLocalInfo.value?.existingAssetIds;
    const hasExistenceSnapshot = Array.isArray(existingAssetIds);
    const exists =
      !hasExistenceSnapshot || existingAssetIds.includes(String(asset.id || ''));
    const cacheMode = String(activeTemplateLocalInfo.value?.cacheMode || '');
    const supportsOnlineFallback = ['assets-online', 'row-online'].includes(cacheMode);
    const isHttpUrl = /^https?:\/\//i.test(filepath);
    const onlineOnly = isHttpUrl || (supportsOnlineFallback && !exists);
    const cleanPath = filepath.split('?')[0];
    const fileName = cleanPath.replace(/\\/g, '/').split('/').pop() || '';
    const templateBucket = String(
      activeTemplateLocalInfo.value?.templateBucket || '',
    ).trim();
    const templateId =
      typeof activeTemplateId !== 'undefined'
        ? String(activeTemplateId.value || '').trim()
        : '';
    const remoteObjectPath =
      !isHttpUrl && onlineOnly && templateBucket && templateId && fileName
        ? `${templateBucket}/${templateId}/${fileName}`
        : '';
    const generatedInterview = !isTemplatePlaceholderVideoPath(filepath);
    const source = isHttpUrl || exists ? resolveTemplateVideoSource(filepath) : '';
    // 卡片上显示的是片段时长（15.2s），但时间线必须按**原片总时长**来算，
    // 否则入点（例如 44.92s）会被 clamp 成 0，采访片段就只能从 0 秒播放。
    const clipDurationSeconds = findTemplateAreaDurationSeconds(asset.id) || 0;
    const metadataSource = source && isHttpUrl
      ? await resolveInterviewMediaProxySource(source)
      : source;
    const metadata = metadataSource
      ? await getVideoMetadata(metadataSource)
      : { durationSeconds: 0, duration: '--' };
    // 在线采访素材通过 localhost 原生代理读取 metadata；只有读取失败时才使用
    // 入点 + 片段时长兜底，避免时间线长度不足而把既有入点 clamp 成 0。
    const templateOffsetSeconds = getTemplateExplicitOffsetSeconds(asset.id);
    const fallbackDurationSeconds =
      templateOffsetSeconds !== null && clipDurationSeconds > 0
        ? Math.ceil(templateOffsetSeconds + clipDurationSeconds + 1)
        : clipDurationSeconds;
    return {
      id: `interview-${asset.id}`,
      name: `采访视频 ${index + 1}`,
      duration: clipDurationSeconds > 0
        ? formatTimelineTick(clipDurationSeconds)
        : metadata.duration,
      durationSeconds: metadata.durationSeconds || fallbackDurationSeconds,
      source,
      localPath: isHttpUrl || !exists ? '' : resolveTemplateAssetPath(filepath),
      assetId: asset.id || '',
      generatedInterview,
      missing: !isHttpUrl && !exists,
      onlineOnly,
      remoteFileName: !isHttpUrl && onlineOnly ? fileName : '',
      remoteObjectPath,
      expiresAt: 0,
      downloadLoading: false,
    };
  }
  const existingAssetIds = activeTemplateLocalInfo.value?.existingAssetIds;
  const hasExistenceSnapshot = Array.isArray(existingAssetIds);
  const exists =
    !hasExistenceSnapshot || existingAssetIds.includes(String(asset.id || ''));
  const localPath = exists ? resolveTemplateAssetPath(asset.filepath) : '';
  const source = exists ? resolveTemplateVideoSource(asset.filepath) : '';
  const fileName = getFileNameFromPath(asset.filepath);
  const onlineOnly =
    supportsTemplateOnlineFallback(activeTemplateLocalInfo.value) &&
    !exists;
  const templateBucket = String(
    activeTemplateLocalInfo.value?.templateBucket ||
      getStoredUploadBucket('template-bucket'),
  ).trim();
  const remoteObjectPath =
    onlineOnly && templateBucket
      ? getTemplateBosObjectPath(
          templateBucket,
          activeTemplateId.value,
          fileName,
        )
      : '';
  const metadata = source
    ? await getVideoMetadata(source)
    : { durationSeconds: 0, duration: '--' };

  return {
    id: `template-${asset.id || index}-${asset.filepath || index}`,
    name:
      getDisplayVideoName(asset.filepath) ||
      (exists ? `素材 ${index + 1}` : `待导入视频 ${index + 1}`),
    duration: metadata.duration,
    durationSeconds: metadata.durationSeconds,
    source,
    localPath,
    assetId: asset.id || '',
    missing: !exists,
    onlineOnly,
    remoteFileName: onlineOnly ? fileName : '',
    remoteObjectPath,
    expiresAt: 0,
    downloadLoading: false,
  };
}

// 采访素材直接引用原片后，扩展名不再只有 mp4/mov；这里只排除已知音频格式。
const VIDEO_SOURCE_EXTENSION_PATTERN =
  /\.(mp4|mov|m4v|avi|mxf|mts|m2ts|ts|webm|mkv)$/i;

async function initializeDefaultTemplateAssets({ refreshSpecial = false } = {}) {
  const segments = importSegments.value;
  const projectDir = activeProjectDir.value;

  for (const segment of segments) {
    const state = getSegmentImportState(segment.id);
    const assets = segment.defaultAssets || [];
    if (state.videos.length > 0 && !(segment.special && refreshSpecial)) {
      continue;
    }
    if (!segment.special && !assets.length) continue;

    const videos = [];
    const specialSegments = Array.isArray(segment.segments)
      ? segment.segments
      : [];
    if (segment.special) {
      const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
      const timelineClips = getInterviewTimelineClips(
        activeTemplateLocalInfo.value?.xmlContent,
      ).filter((clip) => clip.mediaAssetId === segment.sourceId);
      for (const [segmentIndex, segmentInfo] of specialSegments.entries()) {
        const subSegments = Array.isArray(segmentInfo.subSegments)
          ? segmentInfo.subSegments
          : [];
        const subSegmentItems = [];
        for (const [subSegmentIndex, subSegment] of subSegments.entries()) {
          const timelineClip = timelineClips.find(
            (clip) => clip.segmentIndex === segmentIndex &&
              clip.assetId === subSegment.assetId &&
              clip.voiceOnly === subSegment.voiceOnly,
          );
          const itemName = subSegments.length === 1
            ? '子片段'
            : `子片段${subSegmentIndex + 1}`;
          const common = {
            id: `interview-subsegment-${segment.sourceId}-${segmentIndex}-${subSegmentIndex}`,
            name: itemName,
            assetId: subSegment.assetId,
            voiceOnly: Boolean(subSegment.voiceOnly),
            interviewMediaAssetId: segment.sourceId,
            interviewSegmentIndex: segmentIndex,
            interviewMainSegmentKey: `interview-main-${segment.sourceId}-${segmentIndex}`,
            segmentKey: segmentInfo.key || '',
            segmentIndex,
            subSegmentIndex,
            segmentDurationSeconds: (Number(segmentInfo.duration) || 0) / 1000,
          };
          if (subSegment.voiceOnly) {
            const filepath = String(
              timelineClip?.filepath || assetsById.get(subSegment.assetId)?.filepath || '',
            ).trim();
            subSegmentItems.push({
              ...common,
              source: filepath ? resolveTemplateVideoSource(filepath) : '',
              localPath: /^https?:\/\//i.test(filepath)
                ? ''
                : resolveTemplateAssetPath(filepath),
              onlineOnly: /^https?:\/\//i.test(filepath),
              generatedInterview: !isTemplatePlaceholderVideoPath(filepath),
              duration: formatTimelineTick(
                Math.max(0, (Number(subSegment.end) - Number(subSegment.start)) / 1000),
              ),
              durationSeconds: Math.max(
                0,
                (Number(subSegment.end) - Number(subSegment.start)) / 1000,
              ),
            });
            continue;
          }
          const asset = assetsById.get(subSegment.assetId) || {
            id: subSegment.assetId,
            filepath: timelineClip?.filepath || '',
          };
          const video = await createTemplateAssetVideo(asset, subSegmentIndex, {
            interview: true,
          });
          subSegmentItems.push({ ...video, ...common, voiceOnly: false });
        }
        const firstVideo = subSegmentItems.find((item) => !item.voiceOnly);
        const mainSegmentKey = `interview-main-${segment.sourceId}-${segmentIndex}`;
        videos.push({
          ...(firstVideo || {}),
          id: mainSegmentKey,
          name: specialSegments.length === 1
            ? '主片段'
            : `主片段${segmentIndex + 1}`,
          assetId: firstVideo?.assetId || '',
          source: firstVideo?.source || '',
          localPath: firstVideo?.localPath || '',
          onlineOnly: Boolean(firstVideo?.onlineOnly),
          generatedInterview: Boolean(firstVideo?.generatedInterview),
          interviewMainSegment: true,
          interviewMediaAssetId: segment.sourceId,
          interviewSegmentIndex: segmentIndex,
          interviewMainSegmentKey: mainSegmentKey,
          segmentKey: segmentInfo.key || '',
          segmentIndex,
          prompt: segmentInfo.prompt || '',
          segmentDurationSeconds: (Number(segmentInfo.duration) || 0) / 1000,
          subSegmentItems,
        });
      }
    } else {
      for (const [index, asset] of assets.entries()) {
        videos.push(await createTemplateAssetVideo(asset, index));
      }
    }
    if (projectDir !== activeProjectDir.value) return;

    segmentImportState[segment.id] = {
      imported: videos.length >= (Number(segment.count) || 0),
      videos,
    };
  }
}

async function applyInterviewSegmentPrompt(video, value) {
  const segmentKey = String(video?.segmentKey || '').trim();
  const projectDir = activeProjectDir.value;
  if (!segmentKey || !projectDir) return;
  const prompt = String(value ?? '');
  const previous = String(video?.prompt || '');
  if (prompt === previous) return;
  video.prompt = prompt;
  try {
    const updatedXml = await invoke('update_project_segment_prompt', {
      projectDir,
      segmentKey,
      prompt,
    });
    if (typeof updatedXml === 'string' && updatedXml.trim()) {
      applyActiveProjectTemplateXml(updatedXml);
    }
  } catch (error) {
    video.prompt = previous;
    systemMessage.error(
      (typeof error === 'string' ? error : error?.message) || '提示词保存失败',
    );
  }
}

async function refreshInterviewVideoAssets(projectXml, projectDir) {
  if (projectDir !== activeProjectDir.value || !hasSpecialMediaAsset(projectXml)) return;
  activeTemplateSegments.value = parseTemplateSegments(projectXml);
  await initializeDefaultTemplateAssets({ refreshSpecial: true });
  if (projectDir !== activeProjectDir.value) return;
  const selected = findTemplateVideoByKey(selectedVideoKey.value);
  if (selected?.generatedInterview && selected.source !== selectedVideoSource.value) {
    selectVideoForTimeline(selected, selectedStyleName.value);
  }
}

function syncDownloadedInterviewAssetIds(projectXml, projectDir) {
  if (!projectXml || !projectDir || !activeTemplateLocalInfo.value) return;
  const normalizePath = (value) => String(value || '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/\/+$/g, '')
    .toLowerCase();
  const mediaPrefix = `${normalizePath(projectDir)}/media/`;
  if (mediaPrefix === '/media/') return;

  const xml = new DOMParser().parseFromString(projectXml, 'text/xml');
  if (xml.querySelector('parsererror')) return;
  const downloadedAssetIds = [];
  Array.from(xml.getElementsByTagName('media-asset'))
    .filter((node) => String(node.getAttribute('special') || '').toLowerCase() === 'true')
    .forEach((node) => {
      Array.from(node.children)
        .filter((child) => child.tagName.toLowerCase() === 'default-asset')
        .flatMap((defaultAsset) => Array.from(defaultAsset.children))
        .filter((asset) => asset.tagName.toLowerCase() === 'asset')
        .forEach((asset) => {
          const assetId = String(asset.getAttribute('id') || '').trim();
          const filepath = normalizePath(asset.getAttribute('filepath'));
          const relativePath = filepath.startsWith(mediaPrefix)
            ? filepath.slice(mediaPrefix.length)
            : '';
          if (assetId && relativePath && !relativePath.includes('/')) {
            downloadedAssetIds.push(assetId);
          }
        });
    });
  if (downloadedAssetIds.length === 0) return;

  const existingAssetIds = new Set(
    activeTemplateLocalInfo.value.existingAssetIds || [],
  );
  const previousSize = existingAssetIds.size;
  downloadedAssetIds.forEach((assetId) => existingAssetIds.add(assetId));
  if (existingAssetIds.size === previousSize) return;
  activeTemplateLocalInfo.value = {
    ...activeTemplateLocalInfo.value,
    existingAssetIds: [...existingAssetIds],
  };
}

function clearProjectEditingState() {
  cancelSpecialMediaAssetProcessing();
  resetNarrationScenePlan();
  invalidateBeautyPreview();
  videoTransformerRef.value?.pause?.();
  if (offsetPersistTimer) {
    window.clearTimeout(offsetPersistTimer);
    offsetPersistTimer = null;
  }
  for (const key of Object.keys(segmentImportState)) {
    delete segmentImportState[key];
  }
  for (const key of Object.keys(videoTimelineStateCache)) {
    delete videoTimelineStateCache[key];
  }
  for (const key of Object.keys(videoTransformStateCache)) {
    delete videoTransformStateCache[key];
  }
  invalidDurationVideoKeys.value = new Set();
  activeProjectHasPaid.value = false;
  activeProjectIsLatest.value = false;
  projectCopying.value = false;
  selectedVideoName.value = '';
  selectedVideoKey.value = '';
  selectedVideoAssetId.value = '';
  selectedInterviewMediaAssetId.value = '';
  selectedInterviewSegmentIndex.value = -1;
  selectedInterviewMainSegmentKey.value = '';
  selectedVideoSource.value = '';
  selectedVideoPath.value = '';
  selectedVideoOnlineOnly.value = false;
  selectedVideoSourceExpiresAt.value = 0;
  selectedVideoDownloadLoading.value = false;
  pendingOnlineAssetAutoplayKey = '';
  onlineAssetErrorRetries.clear();
  interviewMediaProxyUrlCache.clear();
  interviewMediaProxyRequests.clear();
  selectedVideoDuration.value = '00:00';
  selectedStyleName.value = '';
  subtitleText.value = defaultSubtitleText;
  catchWeekItemText.value = '';
  catchWeekMeaningText.value = '';
  timeline.totalDuration = 50;
  timeline.selectedDuration = 20;
  timeline.startTime = 0;
  pendingImportSegment.value = null;
  importOverwriteConfirmVisible.value = false;
  pendingRepeatImport.value = null;
  importRepeatConfirmVisible.value = false;
  resetNewbornBeautyConfirmation();
  clearMaterialImportTaskViewState();
  collapsedSegmentCollectionIds.value = new Set();
  resetMainPlayer();
}

function restoreProjectVideoOffsets(projectFileXml) {
  const maxOffsets = parseProjectMaxOffsets(projectFileXml);

  for (const segment of importSegments.value) {
    for (const video of segment.videos) {
      const offsetMs = maxOffsets.get(String(video.assetId || ''));
      if (Number.isFinite(offsetMs)) {
        videoTimelineStateCache[video.id] = {
          startTime: Math.max(0, offsetMs / 1000),
        };
      }
    }
  }
}

// 读取视频元数据并将用户选择的本地文件转换为可播放素材。
function getVideoMetadata(source) {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;
    const finish = (metadata) => {
      if (settled) return;
      settled = true;
      video.onloadedmetadata = null;
      video.onerror = null;
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // Metadata has already been captured; cleanup failure must not hang the caller.
      }
      resolve(metadata);
    };
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      const durationSeconds = Number.isFinite(video.duration) ? video.duration : 0;
      finish({
        durationSeconds,
        duration: formatPlayerTime(durationSeconds),
      });
    };
    video.onerror = () => {
      finish({
        durationSeconds: 0,
        duration: '--',
      });
    };
    video.src = source;
    video.load();
  });
}

function getMaterialSlotKey(segment, videoIndex) {
  return `${String(segment?.id || 'segment')}::${Math.max(0, Number(videoIndex) || 0)}`;
}

function getMaterialSlotTaskState(segment, videoIndex) {
  return materialSlotTaskStates[getMaterialSlotKey(segment, videoIndex)] || null;
}

function isMaterialSlotProcessing(segment, videoIndex) {
  return Boolean(getMaterialSlotTaskState(segment, videoIndex));
}

function getMaterialSlotDisplayName(segment, video, videoIndex) {
  return (
    getMaterialSlotTaskState(segment, videoIndex)?.fileName ||
    video?.name ||
    `素材 ${videoIndex + 1}`
  );
}

function getMaterialSlotStatusLabel(segment, videoIndex) {
  return getMaterialSlotTaskState(segment, videoIndex)?.status === 'processing'
    ? '处理中'
    : '等待处理';
}

function getOneClickImportTargetKey(target) {
  const normalizedTarget = normalizeOneClickImportTarget(target);
  const targetId = String(normalizedTarget.value?.id || '').trim();
  return targetId ? `${normalizedTarget.kind}:${targetId}` : '';
}

function isOneClickImportCancelVisible(target) {
  const targetKey = getOneClickImportTargetKey(target);
  return Boolean(
    materialImportRunning.value &&
      materialImportPendingCount.value > 0 &&
      targetKey &&
      targetKey === activeOneClickImportTargetKey.value,
  );
}

function clearMaterialSlotTaskState(slotKey, taskId = null) {
  const state = materialSlotTaskStates[slotKey];
  if (!state || (taskId !== null && state.taskId !== taskId)) return;
  delete materialSlotTaskStates[slotKey];
}

function clearMaterialImportTaskViewState() {
  for (const slotKey of Object.keys(materialSlotTaskStates)) {
    delete materialSlotTaskStates[slotKey];
  }
  materialImportPendingCount.value = 0;
  activeOneClickImportTargetKey.value = '';
  if (!activeMaterialImportController) materialImportRunning.value = false;
}

function startMaterialImportController(assignments, { kind, target = null }) {
  if (materialImportRunning.value) {
    throw new Error('已有素材正在处理，请稍候');
  }

  const taskId = ++materialImportTaskSequence;
  const normalizedAssignments = assignments.map((assignment) => ({
    ...assignment,
    slotKey: getMaterialSlotKey(assignment.segment, assignment.slotIndex),
  }));
  const controller = {
    taskId,
    kind,
    targetKey: kind === 'one-click' ? getOneClickImportTargetKey(target) : '',
    assignments: normalizedAssignments,
    queuedSlotKeys: new Set(
      normalizedAssignments.map((assignment) => assignment.slotKey),
    ),
    currentSlotKey: '',
    cancelRequested: false,
  };

  for (const assignment of normalizedAssignments) {
    materialSlotTaskStates[assignment.slotKey] = {
      taskId,
      status: 'queued',
      fileName: getFileNameFromPath(assignment.filePath),
    };
  }

  activeMaterialImportController = controller;
  materialImportRunning.value = true;
  activeOneClickImportTargetKey.value = controller.targetKey;
  materialImportPendingCount.value =
    kind === 'one-click' ? controller.queuedSlotKeys.size : 0;
  return controller;
}

function activateMaterialImportAssignment(controller, assignment) {
  controller.queuedSlotKeys.delete(assignment.slotKey);
  controller.currentSlotKey = assignment.slotKey;
  materialSlotTaskStates[assignment.slotKey] = {
    taskId: controller.taskId,
    status: 'processing',
    fileName: getFileNameFromPath(assignment.filePath),
  };
  materialImportPendingCount.value =
    controller.kind === 'one-click' ? controller.queuedSlotKeys.size : 0;
}

function clearQueuedMaterialImportAssignments(controller) {
  for (const slotKey of controller.queuedSlotKeys) {
    clearMaterialSlotTaskState(slotKey, controller.taskId);
  }
  controller.queuedSlotKeys.clear();
  materialImportPendingCount.value = 0;
}

function finishMaterialImportController(controller) {
  for (const assignment of controller.assignments) {
    clearMaterialSlotTaskState(assignment.slotKey, controller.taskId);
  }
  if (activeMaterialImportController === controller) {
    activeMaterialImportController = null;
    materialImportRunning.value = false;
    materialImportPendingCount.value = 0;
    activeOneClickImportTargetKey.value = '';
  }
}

function cancelOneClickImport(target) {
  const controller = activeMaterialImportController;
  if (
    !controller ||
    controller.kind !== 'one-click' ||
    controller.targetKey !== getOneClickImportTargetKey(target) ||
    controller.queuedSlotKeys.size === 0
  ) {
    return;
  }

  controller.cancelRequested = true;
  clearQueuedMaterialImportAssignments(controller);
  systemMessage.info('已取消排队中尚未处理的素材');
}

function blockWhileMaterialImporting() {
  if (!materialProcessingBusy.value) return false;
  systemMessage.info('素材正在处理中，请等待当前素材处理完成');
  return true;
}

function handleMaterialVideoItemClick(segment, video, videoIndex) {
  if (isMaterialSlotProcessing(segment, videoIndex)) return;
  if (segment.special && video?.interviewMainSegment) {
    const firstVideo = video.subSegmentItems?.find((item) => !item.voiceOnly);
    selectVideoForTimeline(firstVideo || video, segment.name);
    return;
  }
  selectVideoForTimeline(video, segment.name);
}

function handleInterviewSubSegmentSelect(subSegmentId) {
  const item = selectedInterviewMainSegment.value?.subSegmentItems?.find(
    (candidate) => candidate.id === subSegmentId,
  );
  if (!item || item.voiceOnly) return;
  selectVideoForTimeline(item, selectedStyleName.value);
}

function getCurrentAssetTransformValues(assetId, previousVideo = null) {
  const normalizedAssetId = String(assetId || '').trim();
  const liveValues =
    normalizedAssetId && normalizedAssetId === selectedVideoAssetId.value
      ? videoTransformerRef.value?.getTransform?.()
      : null;
  const cachedValues = previousVideo?.id
    ? videoTransformStateCache[previousVideo.id]
    : null;
  const templateValues = parseTemplateAssetProperties(
    activeTemplateLocalInfo.value?.xmlContent,
    normalizedAssetId,
  );
  const persistedValues = getPersistedAssetTransformValues(normalizedAssetId);
  const values = normalizeVideoTransformValues(
    liveValues || cachedValues || persistedValues,
  );
  const beauty = { ...(values.beauty || {}) };
  if (typeof templateValues?.beauty?.oneClickBeauty === 'boolean') {
    beauty.oneClickBeauty = templateValues.beauty.oneClickBeauty;
  }
  const lutStyle = String(beauty.lutStyle || 'none');
  beauty.lutFile =
    lutStyle === 'none'
      ? ''
      : String(getLutLocalPath(lutStyle) || beauty.lutFile || '');

  return {
    ...values,
    beauty,
  };
}

function synchronizeOneClickBeautyState(enabled) {
  const oneClickBeauty = Boolean(enabled);
  for (const key of Object.keys(videoTransformStateCache)) {
    const values = normalizeVideoTransformValues(videoTransformStateCache[key]);
    videoTransformStateCache[key] = {
      ...values,
      beauty: {
        ...values.beauty,
        oneClickBeauty,
      },
    };
  }

  const selectedKey = selectedVideoKey.value;
  if (selectedKey && !videoTransformStateCache[selectedKey]) {
    const persistedValues = getPersistedAssetTransformValues(
      selectedVideoAssetId.value,
    );
    if (persistedValues) {
      videoTransformStateCache[selectedKey] = {
        ...persistedValues,
        beauty: {
          ...persistedValues.beauty,
          oneClickBeauty,
        },
      };
    }
  }

  const selectedValues = videoTransformStateCache[selectedKey];
  if (selectedValues && !selectedVideoPropertiesLocked.value) {
    videoTransformerRef.value?.restoreProperties?.(selectedValues, false);
  }
}

async function generateAndApplyImportedVideo(
  importedVideo,
  transformValues,
  onProgress,
) {
  const projectDir = activeProjectDir.value;
  const assetId = String(importedVideo?.assetId || '').trim();
  if (!projectDir || !assetId || !importedVideo?.localPath) {
    throw new Error('导入视频缺少工程或素材关联信息');
  }

  const startTimeMs = Math.max(
    0,
    Math.round(
      (Number(videoTimelineStateCache[importedVideo.id]?.startTime) || 0) *
        1000,
    ),
  );
  const requestedDurationSeconds = getTimelineSelectionDuration(
    importedVideo,
    Number(importedVideo.durationSeconds) || 0,
  );
  const sourceDurationSeconds = Number(importedVideo.durationSeconds) || 0;
  const availableDurationSeconds = sourceDurationSeconds - startTimeMs / 1000;
  const durationSeconds =
    sourceDurationSeconds > 0
      ? Math.min(requestedDurationSeconds, Math.max(0, availableDurationSeconds))
      : requestedDurationSeconds;
  const durationMs = Math.max(0, Math.round(durationSeconds * 1000));
  const readyTransformValues = await ensureBeautyLutReady(transformValues);

  onProgress?.(0.5, '正在生成预览视频...');
  const previewResult = await invoke('preview_composer_beauty_file', {
    inputVideoPath: importedVideo.localPath,
    startTimeMs,
    durationMs,
    params: buildBeautyFileParams(readyTransformValues, assetId, startTimeMs),
  });

  onProgress?.(0.88, '正在应用预览视频...');
  const appliedResult = await invoke('apply_project_asset_generated_video', {
    projectDir,
    assetId,
    previewVideoPath: previewResult.outputVideoPath,
    properties: buildProjectAssetProperties(readyTransformValues),
  });
  if (projectDir === activeProjectDir.value) {
    applyActiveProjectXmlUpdate(appliedResult);
  }
  importedVideo.generatePath = appliedResult.generatePath;
  onProgress?.(1, '当前视频处理完成');
}

function getAssetGeneratePathState(assetId) {
  const templateGeneratePath = parseTemplateAssetGeneratePath(
    activeTemplateLocalInfo.value?.xmlContent,
    assetId,
  );
  const projectFileGeneratePath = parseTemplateAssetGeneratePath(
    activeProjectFileXmlContent.value,
    assetId,
  );
  const synchronized = Boolean(
    templateGeneratePath &&
      projectFileGeneratePath &&
      normalizeComparablePath(templateGeneratePath) ===
        normalizeComparablePath(projectFileGeneratePath),
  );
  return {
    generatePath: synchronized ? templateGeneratePath : '',
    synchronized,
  };
}

function collectProjectMaterialPreprocessItems() {
  const itemsByAssetId = new Map();

  for (const segment of importSegments.value) {
    // 采访片段是 special 素材，不在 clips/area 中，不能走普通素材的预处理。
    if (segment.special) continue;
    const slotCount = Math.max(
      Number(segment.count) || 0,
      segment.videos?.length || 0,
    );
    for (let videoIndex = 0; videoIndex < slotCount; videoIndex += 1) {
      const video = segment.videos?.[videoIndex] || null;
      const assetId = String(
        video?.assetId || segment.defaultAssets?.[videoIndex]?.id || '',
      ).trim();
      const label = video?.name || `${segment.name} 素材 ${videoIndex + 1}`;

      if (!assetId) {
        throw new Error(`素材“${label}”缺少 asset-id，无法生成整片视频`);
      }

      const generatePathState = getAssetGeneratePathState(assetId);
      if (generatePathState.synchronized) {
        if (video) video.generatePath = generatePathState.generatePath;
        continue;
      }

      if (!video?.localPath) {
        throw new Error(`素材“${label}”尚未导入，无法进行预处理`);
      }

      const existingItem = itemsByAssetId.get(assetId);
      if (!existingItem || (!existingItem.video.localPath && video.localPath)) {
        itemsByAssetId.set(assetId, {
          assetId,
          label,
          video,
        });
      }
    }
  }

  return Array.from(itemsByAssetId.values());
}

async function ensureAllMaterialVideosPreprocessed(onProgress) {
  await flushSelectedVideoOffsetPersist();
  await flushPendingAssetPropertyUpdates();

  const items = collectProjectMaterialPreprocessItems();
  const total = items.length;
  if (total === 0) {
    return { generatedCount: 0 };
  }

  for (const [index, item] of items.entries()) {
    const reportProgress = (phase = 0, status = '') => {
      const normalizedPhase = Math.min(1, Math.max(0, Number(phase) || 0));
      onProgress?.({
        completed: index,
        current: index + 1,
        total,
        phase: normalizedPhase,
        progress: (index + normalizedPhase) / total,
        status,
        video: item.video,
      });
    };

    reportProgress(0, '正在准备素材');
    try {
      await generateAndApplyImportedVideo(
        item.video,
        getCurrentAssetTransformValues(item.assetId, item.video),
        reportProgress,
      );
    } catch (error) {
      throw new Error(
        `素材“${item.label}”预处理失败：${error?.message || String(error || '未知错误')}`,
      );
    }

    const generatePathState = getAssetGeneratePathState(item.assetId);
    if (!generatePathState.synchronized) {
      throw new Error(`素材“${item.label}”预处理完成，但未写入 generatepath`);
    }
    item.video.generatePath = generatePathState.generatePath;
    reportProgress(1, '素材预处理完成');
  }

  return { generatedCount: total };
}

async function pickVideoPaths(multiple) {
  const selected = await openDialog({
    multiple,
    filters: [
      {
        name: '视频文件',
        extensions: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm'],
      },
    ],
  });

  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

async function pickMp4VideoPath() {
  const selected = await openDialog({
    multiple: false,
    filters: [{ name: 'MP4 视频文件', extensions: ['mp4'] }],
  });
  return Array.isArray(selected) ? selected[0] || '' : selected || '';
}

function resetNewbornBeautyConfirmation() {
  newbornBeautyConfirmVisible.value = false;
  newbornBeautyApplyAll.value = false;
  newbornBeautyConfirming.value = false;
  pendingNewbornMaterialAction = null;
}

function requestNewbornBeautyConfirmation(action) {
  if (typeof action !== 'function') return;
  if (
    !NEWBORN_BEAUTY_CONFIRMATION_ENABLED ||
    !activeTemplateIsNewborn.value
  ) {
    return action();
  }

  pendingNewbornMaterialAction = action;
  newbornBeautyApplyAll.value = false;
  newbornBeautyConfirmVisible.value = true;
}

function cancelNewbornBeautyConfirmation() {
  if (newbornBeautyConfirming.value) return;
  resetNewbornBeautyConfirmation();
}

async function confirmNewbornBeautySelection() {
  if (newbornBeautyConfirming.value) return;

  const pendingAction = pendingNewbornMaterialAction;
  if (typeof pendingAction !== 'function') {
    resetNewbornBeautyConfirmation();
    return;
  }

  newbornBeautyConfirming.value = true;
  if (newbornBeautyApplyAll.value) {
    try {
      if (!activeProjectDir.value) {
        throw new Error('当前工程目录不存在，无法应用一键美颜参数');
      }
      await flushPendingAssetPropertyUpdates();
      const xmlUpdate = await invoke('update_project_one_click_beauty', {
        projectDir: activeProjectDir.value,
        enabled: true,
      });
      applyActiveProjectXmlUpdate(xmlUpdate);
      synchronizeOneClickBeautyState(true);
    } catch (error) {
      newbornBeautyConfirming.value = false;
      systemMessage.error(error?.message || '一键美颜参数应用失败');
      return;
    }
  }

  newbornBeautyConfirmVisible.value = false;
  newbornBeautyApplyAll.value = false;
  pendingNewbornMaterialAction = null;
  try {
    await pendingAction();
  } catch (error) {
    systemMessage.error(error?.message || '素材处理失败');
  } finally {
    newbornBeautyConfirming.value = false;
  }
}

async function createImportedVideoFromPath(
  filePath,
  keySuffix = '',
  assetId = '',
  options = {},
) {
  let localPath = filePath;
  let projectFilepath = '';
  const onProgress = options.onProgress;

  if (activeProjectDir.value && assetId) {
    onProgress?.(0.05, '正在复制视频到工程...');
    const savedAsset = await invoke('save_project_asset', {
      projectDir: activeProjectDir.value,
      assetId,
      sourcePath: filePath,
    });

    localPath = savedAsset.copiedPath || filePath;
    projectFilepath = savedAsset.projectFilepath || '';
    applyActiveProjectTemplateXml(savedAsset.projectXml);
  }

  onProgress?.(0.25, '正在读取视频信息...');
  const source = convertFileSrc(localPath);
  const metadata = await getVideoMetadata(source);
  const suffix = keySuffix || Math.random().toString(36).slice(2);
  const importedVideo = {
    id: `imported-${Date.now()}-${suffix}`,
    name: getFileNameFromPath(filePath),
    duration: metadata.duration,
    durationSeconds: metadata.durationSeconds,
    source,
    localPath,
    assetId,
    projectFilepath,
  };

  await initializeVideoDefaultOffset(importedVideo);
  onProgress?.(0.42, '正在读取素材参数...');
  await generateAndApplyImportedVideo(
    importedVideo,
    options.transformValues || getCurrentAssetTransformValues(assetId),
    onProgress,
  );
  return importedVideo;
}

async function adaptImportedVideoSpeed(importedVideo) {
  const assetId = String(importedVideo?.assetId || '').trim();
  const durationSeconds = Number(importedVideo?.durationSeconds) || 0;
  if (!activeProjectDir.value || !assetId || durationSeconds <= 0) return;

  const result = await invoke('adapt_project_asset_speed', {
    projectDir: activeProjectDir.value,
    assetId,
    videoDurationMs: Math.floor(durationSeconds * 1000),
  });
  applyActiveProjectTemplateXml(result.projectXml);
}

function revokeImportedVideo(video) {
  if (
    video?.isObjectUrl &&
    video.source &&
    importedVideoObjectUrls.has(video.source)
  ) {
    URL.revokeObjectURL(video.source);
    importedVideoObjectUrls.delete(video.source);
  }
}

async function deleteProjectAssetFiles(assetPaths) {
  if (!activeProjectDir.value || assetPaths.length === 0) return;

  await invoke('delete_project_asset_files', {
    projectDir: activeProjectDir.value,
    assetPaths,
  });
}

async function deleteReplacedProjectAssets(previousVideos, nextVideos = []) {
  const retainedPaths = new Set(
    nextVideos.map((video) => video?.localPath).filter(Boolean),
  );
  for (const state of Object.values(segmentImportState)) {
    for (const video of state?.videos || []) {
      if (video?.localPath) retainedPaths.add(video.localPath);
    }
  }
  const stalePaths = previousVideos
    .map((video) => video?.localPath)
    .filter((localPath) => localPath && !retainedPaths.has(localPath));

  await deleteProjectAssetFiles([...new Set(stalePaths)]);
}

function buildFilledImportPaths(filePaths, count) {
  if (count <= 0 || filePaths.length === 0) return [];

  if (filePaths.length >= count) {
    return filePaths.slice(0, count);
  }

  return Array.from(
    { length: count },
    (_, index) => filePaths[index % filePaths.length],
  );
}

function getImportErrorMessage(error, fallback) {
  if (typeof error === 'string' && error.trim()) return error;
  if (typeof error?.message === 'string' && error.message.trim()) {
    return error.message;
  }
  return fallback;
}

async function sortVideoPathsByDuration(filePaths) {
  const filesWithDuration = await Promise.all(
    filePaths.map(async (filePath, index) => ({
      filePath,
      index,
      durationSeconds: (
        await getVideoMetadata(convertFileSrc(filePath))
      ).durationSeconds,
    })),
  );
  return filesWithDuration
    .sort(
      (first, second) =>
        second.durationSeconds - first.durationSeconds || first.index - second.index,
    )
    .map(({ filePath }) => filePath);
}

function isSegmentGroupFullyImported(group) {
  return (
    group?.segments?.length > 0 && group.segments.every(isSegmentFullyImported)
  );
}

function hasImportedVideoInSegmentGroup(group) {
  return (group?.segments || []).some(hasImportedVideoInSegment);
}

function normalizeOneClickImportTarget(target) {
  if (target?.kind === 'group') return target;
  return { kind: 'segment', value: target?.value || target };
}

function getOneClickImportSegments(target) {
  const normalizedTarget = normalizeOneClickImportTarget(target);
  return normalizedTarget.kind === 'group'
    ? normalizedTarget.value?.segments || []
    : normalizedTarget.value
      ? [normalizedTarget.value]
      : [];
}

function isOneClickImportTargetFullyImported(target) {
  const normalizedTarget = normalizeOneClickImportTarget(target);
  return normalizedTarget.kind === 'group'
    ? isSegmentGroupFullyImported(normalizedTarget.value)
    : isSegmentFullyImported(normalizedTarget.value);
}

function hasImportedVideoInOneClickTarget(target) {
  const normalizedTarget = normalizeOneClickImportTarget(target);
  return normalizedTarget.kind === 'group'
    ? hasImportedVideoInSegmentGroup(normalizedTarget.value)
    : hasImportedVideoInSegment(normalizedTarget.value);
}

function getOneClickImportTargetImportedCount(target) {
  if (!target) return 0;

  return getOneClickImportSegments(target).reduce((total, segment) => {
    const targetCount = Number(segment.count) || 0;
    const importedCount = Array.from(
      { length: targetCount },
      (_, slotIndex) => segment.videos?.[slotIndex],
    ).filter(isProjectImportedVideo).length;
    return total + importedCount;
  }, 0);
}

function getSegmentCollectionCollapseKey(collection) {
  return `${activeTemplateId.value || activeTemplateName.value || 'template'}::${collection.id}`;
}

function isSegmentCollectionExpanded(collection) {
  if (!collection?.isGroup) return true;
  return !collapsedSegmentCollectionIds.value.has(
    getSegmentCollectionCollapseKey(collection),
  );
}

function toggleSegmentCollection(collection) {
  if (!collection?.isGroup) return;

  const collapseKey = getSegmentCollectionCollapseKey(collection);
  const nextCollapsedIds = new Set(collapsedSegmentCollectionIds.value);
  if (nextCollapsedIds.has(collapseKey)) {
    nextCollapsedIds.delete(collapseKey);
  } else {
    nextCollapsedIds.add(collapseKey);
  }
  collapsedSegmentCollectionIds.value = nextCollapsedIds;
}

function getOneClickImportSlots(target, mode = 'overwrite') {
  return getOneClickImportSegments(target).flatMap((segment) => {
    const targetCount = Number(segment.count) || 0;
    return Array.from({ length: targetCount }, (_, slotIndex) => ({
      segment,
      slotIndex,
      video: segment.videos?.[slotIndex],
    })).filter(
      ({ video }) => mode === 'overwrite' || !isProjectImportedVideo(video),
    );
  });
}

async function processMaterialImportAssignment(assignment) {
  const { segment, slotIndex, filePath } = assignment;
  const previousState = getSegmentImportState(segment.id);
  const videos = [...previousState.videos];
  const previousVideo = videos[slotIndex];
  const assetId =
    previousVideo?.assetId || segment.defaultAssets?.[slotIndex]?.id || '';
  cancelAssetVideoPreprocessTasks(assetId);
  await waitForActiveAssetVideoPreprocessTasks([assetId]);
  const transformValues = getCurrentAssetTransformValues(
    assetId,
    previousVideo,
  );
  const importedVideo = await createImportedVideoFromPath(
    filePath,
    `${segment.id}-${slotIndex}-${Date.now()}`,
    assetId,
    { transformValues },
  );
  await adaptImportedVideoSpeed(importedVideo);

  videos[slotIndex] = importedVideo;
  const targetCount = Number(segment.count) || 0;
  segmentImportState[segment.id] = {
    imported:
      targetCount > 0 &&
      Array.from(
        { length: targetCount },
        (_, currentSlotIndex) => videos[currentSlotIndex],
      ).every(isProjectImportedVideo),
    videos,
  };
  refreshInvalidDurationVideoState();

  try {
    await deleteReplacedProjectAssets(
      previousVideo ? [previousVideo] : [],
      [importedVideo],
    );
  } catch (error) {
    systemMessage.error(error?.message || '旧素材清理失败');
  }
  if (previousVideo) revokeImportedVideo(previousVideo);
  return importedVideo;
}

async function runMaterialImportAssignments(
  assignments,
  { kind, target = null },
) {
  const controller = startMaterialImportController(assignments, {
    kind,
    target,
  });
  const completed = [];
  const firstAssignment = controller.assignments[0];
  if (firstAssignment) {
    activateMaterialImportAssignment(controller, firstAssignment);
  }

  try {
    await flushPendingAssetPropertyUpdates();
    for (const [index, assignment] of controller.assignments.entries()) {
      if (index > 0) {
        if (controller.cancelRequested) break;
        activateMaterialImportAssignment(controller, assignment);
      }

      try {
        const importedVideo = await processMaterialImportAssignment(assignment);
        completed.push({
          importedVideo,
          segment: assignment.segment,
        });
        clearMaterialSlotTaskState(assignment.slotKey, controller.taskId);
        controller.currentSlotKey = '';
      } catch (error) {
        clearMaterialSlotTaskState(assignment.slotKey, controller.taskId);
        controller.currentSlotKey = '';
        controller.cancelRequested = true;
        clearQueuedMaterialImportAssignments(controller);
        throw error;
      }
    }

    return {
      completed,
      canceled: controller.cancelRequested,
    };
  } finally {
    finishMaterialImportController(controller);
  }
}

async function importPathsIntoSlots(slots, filePaths, target) {
  if (activeProjectReadOnly.value || materialImportRunning.value) return false;
  const assignments = slots.slice(0, filePaths.length).map((slot, index) => ({
    ...slot,
    filePath: filePaths[index],
  }));
  if (assignments.length === 0) return false;

  try {
    const result = await runMaterialImportAssignments(assignments, {
      kind: 'one-click',
      target,
    });
    const firstCompleted = result.completed[0];
    if (firstCompleted) {
      selectVideoForTimeline(
        firstCompleted.importedVideo,
        firstCompleted.segment.name,
      );
    }
    return !result.canceled;
  } catch (error) {
    console.error('[import] 素材导入失败', error);
    systemMessage.error(getImportErrorMessage(error, '素材导入失败'));
    return false;
  }
}

async function executeOneClickImport(target, mode, filePaths, repeat = false) {
  const slots = getOneClickImportSlots(target, mode);
  const durationRankedSlots = slots
    .map((slot, index) => ({
      ...slot,
      originalIndex: index,
      requiredDurationSeconds: getVideoRequiredDurationSeconds({
        assetId: slot.segment.defaultAssets?.[slot.slotIndex]?.id || '',
      }),
    }))
    .sort(
      (first, second) =>
        second.requiredDurationSeconds - first.requiredDurationSeconds ||
        first.originalIndex - second.originalIndex,
    );
  const sortedFilePaths = await sortVideoPathsByDuration(filePaths);
  const rankedPaths = repeat
    ? buildFilledImportPaths(sortedFilePaths, slots.length)
    : sortedFilePaths.slice(0, slots.length);
  const pathBySlotKey = new Map(
    durationRankedSlots
      .slice(0, rankedPaths.length)
      .map((slot, index) => [
        getMaterialSlotKey(slot.segment, slot.slotIndex),
        rankedPaths[index],
      ]),
  );
  const orderedSlots = slots.filter((slot) =>
    pathBySlotKey.has(getMaterialSlotKey(slot.segment, slot.slotIndex)),
  );
  const pathsToImport = orderedSlots.map((slot) =>
    pathBySlotKey.get(getMaterialSlotKey(slot.segment, slot.slotIndex)),
  );
  const imported = await importPathsIntoSlots(
    orderedSlots,
    pathsToImport,
    target,
  );
  const normalizedTarget = normalizeOneClickImportTarget(target);

  if (imported && normalizedTarget.kind === 'group') {
    systemMessage.success(`“${normalizedTarget.value.name}”下的素材已导入`);
  }
}

async function continueOneClickImportAfterSelection(target, mode, filePaths) {
  const slots = getOneClickImportSlots(target, mode);
  if (slots.length === 0) return;

  if (filePaths.length < slots.length) {
    pendingRepeatImport.value = { target, mode, filePaths };
    importRepeatConfirmVisible.value = true;
    return;
  }

  await executeOneClickImport(target, mode, filePaths);
}

async function openOneClickImportFilePicker(target, mode = 'overwrite') {
  if (activeProjectReadOnly.value || materialImportRunning.value) return;
  const filePaths = await pickVideoPaths(true);
  if (filePaths.length === 0) return;
  if (getOneClickImportSlots(target, mode).length === 0) return;

  await requestNewbornBeautyConfirmation(() =>
    continueOneClickImportAfterSelection(target, mode, filePaths),
  );
}

function requestOneClickImportTarget(target) {
  if (activeProjectReadOnly.value || materialImportRunning.value) return;
  const normalizedTarget = normalizeOneClickImportTarget(target);
  if (
    hasImportedVideoInOneClickTarget(normalizedTarget) &&
    !isOneClickImportTargetFullyImported(normalizedTarget)
  ) {
    pendingImportSegment.value = normalizedTarget;
    importOverwriteConfirmVisible.value = true;
    return;
  }

  openOneClickImportFilePicker(normalizedTarget, 'overwrite');
}

function createRandomBosVideoFileName() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const randomValues = new Uint32Array(8);
  window.crypto.getRandomValues(randomValues);
  const basename = Array.from(
    randomValues,
    (value) => alphabet[value % alphabet.length],
  ).join('');
  return `${basename}.mp4`;
}

function normalizeBosUploadCredential(response) {
  if (response?.code !== undefined && Number(response.code) !== 0) {
    throw new Error(response?.msg || '获取百度 BOS 上传凭证失败');
  }

  const payload = getResponsePayload(response) || {};
  const credentials =
    payload.credentials || payload.credential || payload.sts || payload;
  const firstValue = (...values) =>
    String(values.find((value) => value !== undefined && value !== null) || '').trim();
  const normalized = {
    endpoint: firstValue(
      payload.endpoint,
      payload.endPoint,
      payload.bosEndpoint,
      credentials.endpoint,
      credentials.endPoint,
      credentials.bosEndpoint,
    ),
    accessKeyId: firstValue(
      credentials.accessKeyId,
      credentials.AccessKeyId,
      credentials.accessKey,
      credentials.access_key_id,
      credentials.ak,
    ),
    secretAccessKey: firstValue(
      credentials.secretAccessKey,
      credentials.SecretAccessKey,
      credentials.secretKey,
      credentials.secret_access_key,
      credentials.sk,
    ),
    sessionToken: firstValue(
      credentials.sessionToken,
      credentials.SessionToken,
      credentials.securityToken,
      credentials.session_token,
      credentials.token,
    ),
  };

  if (Object.values(normalized).some((value) => !value)) {
    throw new Error('获取上传凭证成功，但百度 BOS 凭证字段不完整');
  }
  return {
    ...normalized,
    bucket: firstValue(payload.bucket, credentials.bucket),
    objectKeyPrefix: firstValue(
      payload.objectKey,
      payload.object_key,
      credentials.objectKey,
      credentials.object_key,
    ),
  };
}

async function uploadSpecialMediaSourceToBos(filePath, projectId, assertCurrent) {
  const bucket = getStoredUploadBucket('video');
  const renterId = String(getStoredTenantId() || '').trim();
  if (!bucket) throw new Error('视频上传桶配置缺失，请重新登录');
  if (!renterId || !projectId) {
    throw new Error('租户或工程信息不完整，无法上传视频');
  }

  const prefix = `${renterId}/${projectId}/tmp/`;
  const credentialResponse = await getUploadCredential({ bucket, prefix });
  assertCurrent();
  const credential = normalizeBosUploadCredential(credentialResponse);
  if (credential.bucket && credential.bucket !== bucket) {
    throw new Error('上传凭证返回的存储桶与本地视频桶配置不一致');
  }
  const credentialPrefix = credential.objectKeyPrefix.replace(/\/?$/, '/');
  if (credentialPrefix && credentialPrefix !== prefix) {
    throw new Error('上传凭证返回的 objectKey 与当前工程临时目录不一致');
  }
  const objectKey = `${prefix}${createRandomBosVideoFileName()}`;
  await uploadLocalMp4ToBos({
    filePath,
    bucket,
    objectKey,
    endpoint: credential.endpoint,
    accessKeyId: credential.accessKeyId,
    secretAccessKey: credential.secretAccessKey,
    sessionToken: credential.sessionToken,
  });
  assertCurrent();
  const response = await getBosDownloadUrl(
    encodeBase64Url(`${bucket}/${objectKey}`),
  );
  assertCurrent();
  if (!isSuccessfulBosPresignedUrlResponse(response)) {
    throw new Error(response?.msg || '视频下载地址获取失败');
  }
  const videoUrl = String(response?.data?.url || '').trim();
  if (!videoUrl) throw new Error('视频下载接口未返回地址');
  return videoUrl;
}

function isSpecialMediaAssetUploading(segment) {
  const uploadKey = String(segment?.id || segment?.sourceId || '').trim();
  return Boolean(segment?.special && uploadKey && specialMediaAssetUploadIds.has(uploadKey));
}

function isSpecialMediaAssetTranscoding(segment) {
  const uploadKey = String(segment?.id || segment?.sourceId || '').trim();
  return Boolean(
    segment?.special && uploadKey && specialMediaAssetTranscodingIds.has(uploadKey),
  );
}

function cancelSpecialMediaAssetProcessing() {
  cancelInterviewAvatarProcessing();
  cancelInterviewVideoCandidateProcessing();
  for (const controller of specialMediaAssetControllers.values()) controller.abort();
  specialMediaAssetControllers.clear();
  specialMediaAssetUploadIds.clear();
  specialMediaAssetTranscodingIds.clear();
}

function cancelInterviewVideoCandidateProcessing(projectDir, mediaAssetId) {
  for (const [key, job] of interviewVideoCandidateControllers) {
    if (projectDir && job.projectDir !== projectDir) continue;
    if (mediaAssetId && job.mediaAssetId !== mediaAssetId) continue;
    job.controller.abort();
    if (job.state) job.state.loading = false;
    if (job.processingKey) interviewVideoCandidateProcessingIds.delete(job.processingKey);
    interviewVideoCandidateControllers.delete(key);
  }
}

function cancelInterviewAvatarProcessing(projectDir, mediaAssetId) {
  for (const [key, job] of interviewAvatarControllers) {
    if (projectDir && job.projectDir !== projectDir) continue;
    if (mediaAssetId && job.mediaAssetId !== mediaAssetId) continue;
    job.controller.abort();
    job.state.loading = false;
    interviewAvatarProcessingIds.delete(key);
    interviewAvatarControllers.delete(key);
  }
}

async function queueInterviewMediaWrite(projectDir, assertCurrent, write) {
  // Serialize native writes AND UI refreshes, including an original-tab click
  // arriving while an avatar result is being saved. Never activate a stale backup.
  const pending = interviewMediaWriteQueue.catch(() => {}).then(async () => {
    await projectAudioWriter.flush();
    assertCurrent();
    const projectXml = await write();
    assertCurrent();
    stopNarrationAudioPreview();
    stopNarrationTrackPlayback();
    syncDownloadedInterviewAssetIds(projectXml, projectDir);
    applyActiveProjectTemplateXml(projectXml);
    hydrateProjectAudioVolumes();
    await refreshInterviewVideoAssets(projectXml, projectDir);
    assertCurrent();
    return projectXml;
  });
  interviewMediaWriteQueue = pending.catch(() => {});
  return pending;
}

async function hydrateSelectedInterviewVideoCandidates() {
  if (!selectedVideoIsInterview.value) return;
  let job;
  try {
    const projectDir = activeProjectDir.value;
    const context = {
      mediaAssetId: selectedInterviewMediaAssetId.value,
      segmentIndex: selectedInterviewSegmentIndex.value,
    };
    const source = interviewAvatarStore.get(projectDir, context.mediaAssetId);
    if (!source?.sourceTaskId || source.sourceResult) return;
    const key = JSON.stringify([
      'hydrate', projectDir, context.mediaAssetId, source.sourceTaskId,
    ]);
    if (interviewVideoCandidateControllers.has(key)) return;
    const stateKey = getInterviewVideoCandidateStateKey(
      projectDir,
      context.mediaAssetId,
      source.sourceTaskId,
      context.segmentIndex,
    );
    const state = getOrCreateInterviewVideoCandidateState(stateKey);
    const controller = new AbortController();
    job = {
      key, controller, state, projectDir,
      mediaAssetId: context.mediaAssetId,
      sourceTaskId: source.sourceTaskId,
    };
    interviewVideoCandidateControllers.set(key, job);
    state.loading = true;
    const response = await getNarrationVideoStatus(source.sourceTaskId, {
      signal: controller.signal,
    });
    throwIfNarrationVideoAborted(controller.signal);
    assertNarrationVideoResponse(response, '采访视频切片信息查询失败');
    if (String(response?.data?.status || '').trim().toLowerCase() !== 'completed') return;
    const current = interviewAvatarStore.get(projectDir, context.mediaAssetId);
    if (current?.sourceTaskId !== source.sourceTaskId) return;
    interviewAvatarStore.remember(
      projectDir,
      context.mediaAssetId,
      source.sourceTaskId,
      response,
    );
  } catch (error) {
    if (job?.controller.signal.aborted || error?.name === 'AbortError') return;
    console.error('[interview-video-candidate] source result hydration failed:', error);
  } finally {
    if (job && interviewVideoCandidateControllers.get(job.key) === job) {
      job.state.loading = false;
      interviewVideoCandidateControllers.delete(job.key);
    }
  }
}

async function handleInterviewVideoCandidateChange(candidateIndex) {
  if (!selectedVideoIsInterview.value) return;
  let job;
  let previousIndex = 0;
  try {
    if (activeProjectReadOnly.value) {
      systemMessage.error('当前工程只读，无法切换主片段');
      return;
    }
    if (interviewAvatarProcessingIds.size > 0 || specialMediaAssetUploadIds.size > 0) {
      systemMessage.info('采访素材正在处理，请完成后再切换主片段');
      return;
    }
    const projectDir = activeProjectDir.value;
    const context = {
      mediaAssetId: selectedInterviewMediaAssetId.value,
      segmentIndex: selectedInterviewSegmentIndex.value,
    };
    const source = interviewAvatarStore.get(projectDir, context.mediaAssetId);
    if (!source) throw new Error('请先一键导入店内采访视频');
    const payload = buildInterviewVideoCandidatePayload(
      source,
      context.segmentIndex,
      candidateIndex,
    );
    const key = getInterviewVideoCandidateStateKey(
      projectDir,
      context.mediaAssetId,
      source.sourceTaskId,
      context.segmentIndex,
    );
    const state = getOrCreateInterviewVideoCandidateState(key);
    if (state.loading) return;
    previousIndex = state.selectedIndex;
    state.selectedIndex = payload.original_video_candidate_index;
    const { subSegments } = getInterviewVideoCandidateData(
      source,
      context.segmentIndex,
    );
    const controller = new AbortController();
    job = {
      key, controller, state, projectDir,
      mediaAssetId: context.mediaAssetId,
      sourceTaskId: source.sourceTaskId,
      processingKey: key,
    };
    interviewVideoCandidateControllers.set(key, job);
    interviewVideoCandidateProcessingIds.add(key);
    state.loading = true;
    const assertCurrent = () => {
      const current = interviewAvatarStore.get(projectDir, context.mediaAssetId);
      if (activeProjectDir.value !== projectDir ||
          current?.sourceTaskId !== source.sourceTaskId) controller.abort();
      throwIfNarrationVideoAborted(controller.signal, '采访视频切片查询已取消');
    };
    const { completed } = await queryInterviewVideoCandidate(payload, {
      defaultSubSegments: subSegments,
      submit: submitNarrationVideoSubSegments,
      getStatus: async (taskId, options) => {
        const response = await getNarrationVideoSubSegmentsStatus(taskId, options);
        console.log('[interview-video-candidate] status response:', response);
        return response;
      },
      signal: controller.signal,
    });
    assertCurrent();
    const completedResult = completed || {
      msg: '使用默认视频切片',
      code: 0,
      data: {
        status: 'completed',
        source_task_id: payload.source_task_id,
        segment_index: payload.segment_index,
        original_video_candidate_index: 0,
        sub_segments: subSegments,
      },
    };
    let patch = buildInterviewVideoCandidateMediaPatch(
      activeTemplateLocalInfo.value?.xmlContent,
      context.mediaAssetId,
      completedResult,
      payload,
    );
    patch = await attachInterviewVideoDurations(patch, assertCurrent);
    await persistInterviewMediaPatch(patch, projectDir, assertCurrent);
    assertCurrent();
    console.log('[interview-video-candidate] applied result:', completedResult);
  } catch (error) {
    if (job?.controller.signal.aborted || error?.name === 'AbortError') return;
    if (job?.state) job.state.selectedIndex = previousIndex;
    console.error('[interview-video-candidate] query failed:', error);
    systemMessage.error(error?.message || '采访视频切片查询失败');
  } finally {
    if (job && interviewVideoCandidateControllers.get(job.key) === job) {
      job.state.loading = false;
      interviewVideoCandidateProcessingIds.delete(job.processingKey);
      interviewVideoCandidateControllers.delete(job.key);
    }
  }
}

async function handleInterviewModeChange(mode) {
  if (!selectedVideoIsInterview.value || !['original', 'digital-avatar'].includes(mode)) return;
  let job;
  let switchingState;
  try {
    const projectDir = activeProjectDir.value;
    const projectId = String(activeBackendProjectId.value);
    const xml = activeTemplateLocalInfo.value?.xmlContent || '';
    const assetId = selectedInterviewPrimaryVideo.value?.assetId || '';
    const context = {
      mediaAssetId: selectedInterviewMediaAssetId.value,
      segmentIndex: selectedInterviewSegmentIndex.value,
    };
    const source = interviewAvatarStore.get(projectDir, context.mediaAssetId);
    const state = source?.avatars[context.segmentIndex];
    if (activeProjectReadOnly.value) {
      systemMessage.error('当前工程只读，无法切换或生成数字人');
      return;
    }
    if (projectAudioControlsLocked.value) {
      systemMessage.info('工程音视频正在准备或合成，请完成后再切换采访素材');
      return;
    }
    const assertProjectCurrent = () => {
      if (projectDir !== activeProjectDir.value || projectId !== String(activeBackendProjectId.value) ||
          interviewAvatarStore.get(projectDir, context.mediaAssetId) !== source) {
        const error = new Error('采访工程或原素材已切换');
        error.name = 'AbortError';
        throw error;
      }
    };
    if (mode === 'original') {
      if (!projectDir || state?.switching) return;
      // This also changes the desired mode of an in-flight generation. Its late
      // result is saved as backup, not activated over the user's original tab.
      if (state) {
        state.mode = 'original';
        state.switching = true;
        switchingState = state;
      }
      await queueInterviewMediaWrite(projectDir, assertProjectCurrent, () =>
        invoke('set_project_interview_mode', {
          projectDir, mediaAssetId: context.mediaAssetId,
          segmentIndex: context.segmentIndex, mode: 'original',
        }),
      );
      return;
    }
    if (!assetId) throw new Error('当前主片段没有可用的视频子片段');
    const sourceSegment = importSegments.value.find(
      (segment) => segment.special && segment.sourceId === context.mediaAssetId,
    );
    if (isSpecialMediaAssetUploading(sourceSegment)) {
      systemMessage.info('采访原素材正在处理中，请完成后再生成数字人');
      return;
    }
    if (!projectDir || !source || !state) {
      throw new Error('请先重新一键导入采访素材，获取数字人生成所需的任务信息');
    }
    if (state.loading || state.switching) return;
    const payload = buildNarrationAvatarPayload(xml, assetId, source);
    const key = JSON.stringify([projectDir, context.mediaAssetId, context.segmentIndex]);
    if (interviewAvatarControllers.has(key)) return;
    const controller = new AbortController();
    job = { controller, key, projectDir, mediaAssetId: context.mediaAssetId, state, assetId };
    interviewAvatarControllers.set(key, job);
    interviewAvatarProcessingIds.add(key);
    state.mode = 'digital-avatar';
    state.loading = true;
    const assertCurrent = () => {
      if (projectDir !== activeProjectDir.value || projectId !== String(activeBackendProjectId.value) ||
          interviewAvatarStore.get(projectDir, context.mediaAssetId) !== source) controller.abort();
      throwIfNarrationVideoAborted(controller.signal);
    };
    assertCurrent();
    const submitted = await submitNarrationAvatar(payload, { signal: controller.signal });
    assertCurrent();
    assertNarrationVideoResponse(submitted, '数字人任务提交失败');
    const taskId = String(submitted?.data?.taskId || '').trim();
    if (!taskId) throw new Error('数字人提交接口未返回 taskId');
    // Label changes as soon as POST succeeds, not only after processing completes.
    state.submitted = true;
    state.avatarTaskId = taskId;
    interviewAvatarStore.persist();
    const completed = await pollNarrationAvatarStatus(taskId, {
      getStatus: getNarrationAvatarStatus,
      signal: controller.signal,
    });
    assertCurrent();
    const patch = buildInterviewAvatarPatch(xml, assetId, completed, {
      sourceTaskId: source.sourceTaskId, segmentIndex: context.segmentIndex,
    });
    await queueInterviewMediaWrite(projectDir, assertCurrent, () =>
      invoke('update_project_interview_avatar', {
        projectDir, patch: { ...patch, activate: state.mode === 'digital-avatar' },
      }),
    );
    console.log(completed);
  } catch (error) {
    if (job?.controller.signal.aborted || error?.name === 'AbortError') return;
    if (job && !job.state.submitted) job.state.mode = 'original';
    console.error('[interview-avatar] generation failed:', error);
    systemMessage.error(error?.message || '数字人生成失败');
  } finally {
    if (switchingState) switchingState.switching = false;
    if (job && interviewAvatarControllers.get(job.key) === job) {
      job.state.loading = false;
      interviewAvatarProcessingIds.delete(job.key);
      interviewAvatarControllers.delete(job.key);
    }
  }
}

async function attachInterviewVideoDurations(patch, assertCurrent) {
  const durationByMediaUrl = new Map();
  const updates = [];
  for (const update of patch.updates) {
    if (update.voiceOnly) {
      updates.push(update);
      continue;
    }
    let durationMs = durationByMediaUrl.get(update.mediaUrl);
    if (!durationMs) {
      const source = await resolveInterviewMediaProxySource(update.mediaUrl);
      assertCurrent();
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        let metadata;
        try {
          metadata = await getVideoMetadata(source);
        } catch {
          metadata = null;
        }
        assertCurrent();
        // XML 的时长单位是整数毫秒。向下取整可确保哪怕最终视频只短了不足
        // 1 毫秒，也不会被四舍五入成“刚好够长”。
        durationMs = Math.floor(
          (Number(metadata?.durationSeconds) || 0) * 1000,
        );
        if (durationMs > 0) break;
        if (attempt === 1) {
          await appendInterviewDiagnosticLog('media-duration-retry', {
            mediaAssetId: String(patch?.mediaAssetId || '').trim(),
            segmentIndex: update.segmentIndex,
            subSegmentIndex: update.subSegmentIndex,
            assetId: String(update.assetId || '').trim(),
          });
        }
      }
      if (durationMs > 0) durationByMediaUrl.set(update.mediaUrl, durationMs);
    }
    if (!durationMs) {
      throw new Error(
        `采访第 ${update.segmentIndex + 1} 段视频时长读取失败，请重试`,
      );
    }
    updates.push({ ...update, durationMs });
  }
  return { ...patch, updates };
}

async function applyInterviewVideoResult(
  result,
  mediaAssetId,
  submittedXml,
  projectDir,
  assertCurrent,
  sourceTaskId,
) {
  await appendInterviewDiagnosticLog('result-validation-start', {
    projectDir,
    mediaAssetId,
    ...summarizeInterviewStatusResponse(result, sourceTaskId),
  });
  let patch;
  try {
    patch = buildInterviewMediaPatch(submittedXml, mediaAssetId, result);
    await appendInterviewDiagnosticLog(
      'result-matched-to-template',
      summarizeInterviewMediaPatch(patch),
    );
    patch = await attachInterviewVideoDurations(patch, assertCurrent);
    await appendInterviewDiagnosticLog(
      'media-duration-resolved',
      summarizeInterviewMediaPatch(patch),
    );
    await persistInterviewMediaPatch(patch, projectDir, assertCurrent);
  } catch (error) {
    await appendInterviewDiagnosticLog(
      'result-apply-failed',
      {
        projectDir,
        mediaAssetId,
        ...summarizeInterviewError(error, patch ? 'write-or-refresh' : 'template-match'),
      },
      'error',
    );
    throw error;
  }
  if (sourceTaskId) interviewAvatarStore.remember(projectDir, mediaAssetId, sourceTaskId, result);
  const renderedSegment = importSegments.value.find(
    (segment) => segment.special && segment.sourceId === mediaAssetId,
  );
  await appendInterviewDiagnosticLog('page-assets-refreshed', {
    projectDir,
    ...summarizeRenderedInterviewSegment(renderedSegment),
  });
}

async function persistInterviewMediaPatch(patch, projectDir, assertCurrent) {
  await appendInterviewDiagnosticLog('xml-write-start', {
    projectDir,
    ...summarizeInterviewMediaPatch(patch),
  });
  const projectXml = await queueInterviewMediaWrite(
    projectDir,
    assertCurrent,
    async () => {
      const writeResult = await invoke('update_project_interview_media', {
        projectDir,
        patch,
      });
      const updatedXml = typeof writeResult === 'string'
        ? writeResult
        : String(writeResult?.projectXml || '');
      if (!updatedXml) throw new Error('采访视频写入后未返回工程 XML');
      if (typeof writeResult?.projectFileXml === 'string') {
        activeProjectFileXmlContent.value = writeResult.projectFileXml;
      }
      return updatedXml;
    },
  );
  await appendInterviewDiagnosticLog('xml-write-and-ui-refresh-complete', {
    projectDir,
    mediaAssetId: String(patch?.mediaAssetId || '').trim(),
    projectXmlLength: projectXml.length,
    projectFileXmlLength: activeProjectFileXmlContent.value.length,
  });
  refreshInvalidDurationVideoState();
  assertCurrent();
  return projectXml;
}

async function uploadSpecialMediaAsset(segment) {
  if (activeProjectReadOnly.value || !segment?.special) return;

  const uploadKey = String(segment?.id || segment?.sourceId || '').trim();
  if (!uploadKey || specialMediaAssetUploadIds.has(uploadKey)) return;
  const controller = new AbortController();
  const projectId = String(activeBackendProjectId.value || '').trim();
  const projectDir = activeProjectDir.value;
  const xmlContent = activeTemplateLocalInfo.value?.xmlContent || '';
  specialMediaAssetControllers.set(uploadKey, controller);
  specialMediaAssetUploadIds.add(uploadKey);
  let transcodedFilePath = '';
  let fileSha256 = '';
  let diagnosticPhase = 'select-file';
  const assertCurrent = () => {
    if (String(activeBackendProjectId.value || '').trim() !== projectId ||
        projectDir !== activeProjectDir.value) controller.abort();
    throwIfNarrationVideoAborted(controller.signal);
  };

  try {
    if (!projectDir) throw new Error('当前工程目录不存在');
    const segments = parseSpecialVideoSegments(xmlContent, segment.sourceId);
    const filePath = await pickMp4VideoPath();
    assertCurrent();
    if (!filePath) return;
    diagnosticPhase = 'transcode';
    cancelInterviewAvatarProcessing(projectDir, segment.sourceId);
    cancelInterviewVideoCandidateProcessing(projectDir, segment.sourceId);
    specialMediaAssetTranscodingIds.add(uploadKey);
    try {
      const templateResolution = activeTemplateResolution.value;
      const portrait = Number(templateResolution?.height) > Number(templateResolution?.width);
      const preparedVideo = await invoke('transcode_special_interview_video', {
        inputPath: filePath,
        width: portrait ? 1080 : 1920,
        height: portrait ? 1920 : 1080,
      });
      transcodedFilePath = String(preparedVideo?.filePath || '').trim();
      fileSha256 = String(preparedVideo?.fileSha256 || '').trim().toLowerCase();
    } finally {
      if (specialMediaAssetControllers.get(uploadKey) === controller) {
        specialMediaAssetTranscodingIds.delete(uploadKey);
      }
    }
    assertCurrent();
    if (!transcodedFilePath) {
      throw new Error('采访视频转码完成，但未返回输出文件路径');
    }
    assertCurrent();
    if (!/^[0-9a-f]{64}$/.test(fileSha256)) {
      throw new Error('上传视频的 SHA-256 计算结果无效');
    }

    if (!projectId) throw new Error('工程信息不完整，无法查询视频缓存');
    diagnosticPhase = 'submit';
    const submitPayload = {
      projectId: normalizeBackendId(projectId),
      fileSha256,
      language: 'zh',
      genDigitalAvatar: false,
      analyzeVideo: false,
      useCache: true,
      segments,
    };
    let submitted = await submitNarrationVideo(
      submitPayload,
      { signal: controller.signal },
    );
    assertCurrent();
    if (Number(submitted?.code) === 1) {
      const videoUrl = await uploadSpecialMediaSourceToBos(
        transcodedFilePath,
        projectId,
        assertCurrent,
      );
      submitted = await submitNarrationVideo(
        { ...submitPayload, videoUrl },
        { signal: controller.signal },
      );
      assertCurrent();
    }
    assertNarrationVideoResponse(submitted, '采访视频提交失败');
    const taskId = String(submitted?.data?.taskId || '').trim();
    if (!taskId) throw new Error('视频提交接口未返回 taskId');
    await appendInterviewDiagnosticLog('task-submitted', {
      projectId,
      projectDir,
      mediaAssetId: segment.sourceId,
      taskId,
      templateSegmentCount: segments.length,
    });
    diagnosticPhase = 'poll-status';
    let previousStatus = '';
    let hasLoggedStatus = false;
    const completed = await pollNarrationVideoStatus(taskId, {
      getStatus: async (currentTaskId, options) => {
        try {
          const response = await getNarrationVideoStatus(currentTaskId, options);
          const summary = summarizeInterviewStatusResponse(response, currentTaskId);
          const status = String(summary.status || '').toLowerCase();
          if (!hasLoggedStatus || status !== previousStatus || status === 'completed') {
            await appendInterviewDiagnosticLog('status-response', {
              projectId,
              projectDir,
              mediaAssetId: segment.sourceId,
              ...summary,
            });
            previousStatus = status;
            hasLoggedStatus = true;
          }
          return response;
        } catch (error) {
          await appendInterviewDiagnosticLog(
            'status-request-failed',
            {
              projectId,
              projectDir,
              mediaAssetId: segment.sourceId,
              taskId: currentTaskId,
              ...summarizeInterviewError(error, 'poll-status'),
            },
            'error',
          );
          throw error;
        }
      },
      signal: controller.signal,
    });
    assertCurrent();
    diagnosticPhase = 'apply-result';
    await applyInterviewVideoResult(
      completed,
      segment.sourceId,
      xmlContent,
      projectDir,
      assertCurrent,
      taskId,
    );
    assertCurrent();
    console.log(completed);
  } catch (error) {
    if (controller.signal.aborted || error?.name === 'AbortError') return;
    await appendInterviewDiagnosticLog(
      'one-click-import-failed',
      {
        projectId,
        projectDir,
        mediaAssetId: segment?.sourceId,
        ...summarizeInterviewError(error, diagnosticPhase),
      },
      'error',
    );
    console.error('[special-media-asset] video processing failed:', error);
    systemMessage.error(error?.message || '采访视频处理失败');
  } finally {
    if (specialMediaAssetControllers.get(uploadKey) === controller) {
      specialMediaAssetControllers.delete(uploadKey);
      specialMediaAssetUploadIds.delete(uploadKey);
      specialMediaAssetTranscodingIds.delete(uploadKey);
    }
  }
}

function requestOneClickImport(segment) {
  if (segment?.special) {
    void uploadSpecialMediaAsset(segment);
    return;
  }
  requestOneClickImportTarget({ kind: 'segment', value: segment });
}

function requestGroupOneClickImport(group) {
  requestOneClickImportTarget({ kind: 'group', value: group });
}

async function chooseFillRemainingImportSlots() {
  const pendingImport = pendingImportSegment.value;
  importOverwriteConfirmVisible.value = false;
  pendingImportSegment.value = null;
  if (pendingImport) {
    await openOneClickImportFilePicker(pendingImport, 'fill-empty');
  }
}

async function confirmImportOverwrite() {
  const pendingImport = pendingImportSegment.value;
  importOverwriteConfirmVisible.value = false;
  pendingImportSegment.value = null;
  if (pendingImport) {
    await openOneClickImportFilePicker(pendingImport, 'overwrite');
  }
}

function closeImportOverwriteConfirm() {
  importOverwriteConfirmVisible.value = false;
  pendingImportSegment.value = null;
}

async function resolveRepeatImport(shouldRepeat) {
  const pendingImport = pendingRepeatImport.value;
  importRepeatConfirmVisible.value = false;
  pendingRepeatImport.value = null;
  if (pendingImport) {
    await executeOneClickImport(
      pendingImport.target,
      pendingImport.mode,
      pendingImport.filePaths,
      shouldRepeat,
    );
  }
}

function closeRepeatImportConfirm() {
  importRepeatConfirmVisible.value = false;
  pendingRepeatImport.value = null;
}

// 替换单个已导入视频，同时清理被替换的工程素材文件。
async function replaceVideoFromPath(segment, videoIndex, filePath) {
  const previousState = getSegmentImportState(segment.id);

  if (
    materialImportRunning.value ||
    !filePath ||
    videoIndex < 0 ||
    videoIndex >= previousState.videos.length
  ) {
    return;
  }

  try {
    const result = await runMaterialImportAssignments(
      [
        {
          segment,
          slotIndex: videoIndex,
          video: previousState.videos[videoIndex],
          filePath,
        },
      ],
      { kind: 'replace' },
    );
    const completed = result.completed[0];
    if (completed) {
      selectVideoForTimeline(completed.importedVideo, segment.name);
    }
  } catch (error) {
    console.error('[import] 素材替换失败', error);
    systemMessage.error(getImportErrorMessage(error, '素材替换失败'));
  }
}

async function openReplaceFilePicker(segment, videoIndex) {
  if (activeProjectReadOnly.value || materialImportRunning.value) return;
  const [filePath] = await pickVideoPaths(false);
  if (!filePath) return;

  await requestNewbornBeautyConfirmation(() =>
    replaceVideoFromPath(segment, videoIndex, filePath),
  );
}

// 选择素材后恢复其时间线状态，播放指针始终从 0 秒开始。
function selectVideoForTimeline(video, styleName = '') {
  stopNarrationTrackPlayback();
  let videoInfo =
    typeof video === 'string'
      ? { name: video, duration: selectedVideoDuration.value }
      : video;
  if (videoInfo?.interviewMainSegment) {
    videoInfo = videoInfo.subSegmentItems?.find((item) => !item.voiceOnly)
      || videoInfo;
  }
  const nextVideoKey = videoInfo.id || videoInfo.name;
  enqueueCurrentDirtyAssetVideo(nextVideoKey);
  invalidateBeautyPreview();
  cacheCurrentVideoTimelineState();

  const cachedState = getVideoTimelineState(nextVideoKey);

  selectedVideoName.value = videoInfo.name;
  selectedVideoKey.value = nextVideoKey;
  selectedVideoDuration.value = videoInfo.duration || '00:00';
  selectedVideoSource.value = videoInfo.source || '';
  selectedVideoPath.value = videoInfo.localPath || '';
  selectedVideoOnlineOnly.value = Boolean(videoInfo.onlineOnly);
  selectedVideoSourceExpiresAt.value = Number(videoInfo.expiresAt) || 0;
  selectedVideoDownloadLoading.value = Boolean(videoInfo.downloadLoading);
  selectedInterviewMediaAssetId.value = String(
    videoInfo.interviewMediaAssetId || '',
  );
  selectedInterviewSegmentIndex.value = Number.isInteger(
    videoInfo.interviewSegmentIndex,
  ) ? videoInfo.interviewSegmentIndex : -1;
  selectedInterviewMainSegmentKey.value = String(
    videoInfo.interviewMainSegmentKey || '',
  );
  pendingOnlineAssetAutoplayKey = '';
  playerCurrentTime.value = 0;
  timelinePlayheadTime.value = 0;
  timelinePreviewSeeking.value = false;
  playerProgress.value = 0;
  if (
    Number.isFinite(videoInfo.durationSeconds) &&
    videoInfo.durationSeconds > 0
  ) {
    const duration = Math.max(1, videoInfo.durationSeconds);
    timeline.totalDuration = duration;
    timeline.selectedDuration = Math.min(
      timeline.totalDuration,
      getTimelineSelectionDuration(videoInfo, duration),
    );
    const defaultStartTime = Math.max(
      0,
      (timeline.totalDuration - timeline.selectedDuration) / 2,
    );
    const persistedOffset = getPersistedAssetOffsetSeconds(videoInfo.assetId);
    timeline.startTime = clampTimelineStart(
      resolvePreviewStartSeconds(
        videoInfo.assetId,
        cachedState?.startTime,
        persistedOffset !== null ? persistedOffset : defaultStartTime,
      ),
    );
    syncPlayheadToTimelineStart();
    playerCurrentTime.value = timelinePlayheadTime.value;
  } else {
    timeline.totalDuration = 1;
    timeline.selectedDuration = 1;
    timeline.startTime = 0;
  }
  selectedVideoAssetId.value = videoInfo.assetId || '';
  logTemplateAssetDurationMatch(videoInfo);
  if (styleName) {
    selectedStyleName.value = styleName;
  }
  pendingMainVideoSeekTime = timelinePlayheadTime.value;
  timelinePreviewSeeking.value = true;
  nextTick(() => {
    resetMainPlayer(timelinePlayheadTime.value, {
      preservePreviewSeeking: true,
    });
  });
  if (videoInfo.onlineOnly) {
    void ensureTemplateAssetOnlineSource(videoInfo).catch((error) => {
      if (selectedVideoKey.value === nextVideoKey) {
        systemMessage.error(error?.message || '在线视频地址获取失败');
      }
    });
  }
  timelinePulse.value = true;
  window.setTimeout(() => {
    timelinePulse.value = false;
  }, 160);
}

function toggleTimelineContainer() {
  hideNarrationPopups();
  timelineCollapsed.value = !timelineCollapsed.value;
  nextTick(schedulePlayerResize);
}

function updateTransformerVideoControls(state = {}) {
  const duration = Number(state.duration) || 0;
  const currentTime = Math.max(0, Number(state.currentTime) || 0);
  const mainVideo = mainVideoRef.value;
  if (state.paused === false && mainVideo && !mainVideo.paused) {
    mainVideo.pause();
    updatePlayerControls();
  }
  if (state.paused === false) {
    stopNarrationTrackPlayback();
    invalidateBeautyPreview();
    timelinePreviewSeeking.value = false;
  }
  playerCurrentTime.value = currentTime;
  if (duration > 0 && !timelinePreviewSeeking.value) {
    timelinePlayheadTime.value = currentTime;
  }
}

async function handleTransformerVideoLoaded(payload = {}) {
  const loadedDuration = Number(payload.duration) || 0;
  const selectedVideo = findTemplateVideoByKey(selectedVideoKey.value);
  if (selectedVideo?.onlineOnly && loadedDuration > 0) {
    selectedVideo.durationSeconds = loadedDuration;
    selectedVideo.duration = formatPlayerTime(loadedDuration);
    selectedVideoDuration.value = selectedVideo.duration;
    timeline.totalDuration = Math.max(1, loadedDuration);
    timeline.selectedDuration = Math.min(
      timeline.totalDuration,
      getTimelineSelectionDuration(selectedVideo, loadedDuration),
    );
    timeline.startTime = clampTimelineStart(timeline.startTime);
    onlineAssetErrorRetries.delete(selectedVideoKey.value);
  }
  const targetTime = Math.max(0, Number(timelinePlayheadTime.value) || 0);
  videoTransformerRef.value?.seekTo?.(targetTime);
  pendingMainVideoSeekTime = null;
  timelinePreviewSeeking.value = false;

  if (pendingOnlineAssetAutoplayKey === selectedVideoKey.value) {
    pendingOnlineAssetAutoplayKey = '';
    await videoTransformerRef.value?.play?.();
  }

  const generatePath = selectedVideoGeneratePath.value;
  if (!generatePath) return;
  beautyVideoPreviewOutputPath.value = generatePath;
  try {
    const displayed = await videoTransformerRef.value?.showBeautyVideoPreview?.(
      convertFileSrc(generatePath),
    );
    beautyVideoPreviewActive.value = displayed === true;
  } catch (error) {
    beautyVideoPreviewActive.value = false;
    systemMessage.error(error?.message || '已应用的视频无法加载');
  }
}

function handleTimelineVideoTransformChange(values) {
  if (selectedVideoPropertiesLocked.value) return;
  const key = selectedVideoKey.value;
  if (!key) return;
  beautyVideoPreviewActive.value = false;
  beautyVideoPreviewOutputPath.value = '';
  const { changeType = 'transform', ...transformValues } = values || {};
  videoTransformStateCache[key] = transformValues;
  recordCurrentAssetVideoPropertyDraft(transformValues);
  scheduleProjectAssetPropertyUpdate(
    selectedVideoAssetId.value,
    transformValues,
  );
  if (changeType === 'beauty') {
    scheduleBeautyPreview(transformValues);
  } else {
    invalidateBeautyPreview();
  }
}

function clampBeautyUnit(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(1, Math.max(0, number / 100));
}

function buildBeautyFrameParams(values = {}) {
  const beauty = values.beauty || {};
  const canvas = activeTemplateCanvas.value;
  const rotation = Number(values.angle) || 0;
  const skinIntensity = clampBeautyUnit(beauty.skinIntensity);
  const skinTone =
    beauty.skinTone === 'natural'
      ? -skinIntensity
      : beauty.skinTone === 'warm'
        ? skinIntensity
        : 0;
  const lutFile = String(beauty.lutFile || '').trim();
  const editorCanvasWidth = Math.max(
    1,
    Number(values.canvasWidth) || canvas.editorWidth,
  );
  const editorCanvasHeight = Math.max(
    1,
    Number(values.canvasHeight) || canvas.editorHeight,
  );
  const positionScaleX = canvas.width / editorCanvasWidth;
  const positionScaleY = canvas.height / editorCanvasHeight;

  return {
    whiteness: clampBeautyUnit(beauty.whitening),
    smoothing: clampBeautyUnit(beauty.smoothing),
    saturation: Math.min(200, Math.max(0, Number(beauty.saturation) || 0)),
    skin_tone: skinTone,
    face_detect: 1,
    rotation,
    lut_file: lutFile,
    lut_intensity: lutFile ? clampBeautyUnit(beauty.lutIntensity) : 0,
    positionX: (Number(values.x) || 0) * positionScaleX,
    positionY: (Number(values.y) || 0) * positionScaleY,
    scale: Number(values.scale) || 1,
    canvas_width: canvas.width,
    canvas_height: canvas.height,
    transform_origin: values.transformOrigin || 'center',
    stabilization: Boolean(beauty.stabilization),
    one_click_beauty: Boolean(beauty.oneClickBeauty),
  };
}

function buildBeautyFileParams(
  values = {},
  assetId = '',
  clipStartTimeMs = 0,
) {
  return {
    ...buildBeautyFrameParams(values),
    clipStartTime: Math.max(0, Math.round(Number(clipStartTimeMs) || 0)),
    ...buildClipTransitionParams(assetId),
  };
}

function buildProjectAssetProperties(values = {}) {
  const normalizedValues = normalizeVideoTransformValues(values);
  const beauty = normalizedValues.beauty;
  const params = buildBeautyFrameParams(normalizedValues);
  return {
    whiteness: params.whiteness,
    smoothing: params.smoothing,
    saturation: params.saturation,
    skin_tone: params.skin_tone,
    face_detect: params.face_detect,
    rotation: params.rotation,
    lut_style: params.lut_file || 'none',
    lut_intensity: clampBeautyUnit(beauty.lutIntensity),
    positionX: params.positionX,
    positionY: params.positionY,
    scale: params.scale,
    canvas_width: params.canvas_width,
    canvas_height: params.canvas_height,
    transform_origin: params.transform_origin,
    stabilization: params.stabilization,
    one_click_beauty: params.one_click_beauty,
  };
}

function cloneAssetTransformValues(values = {}) {
  const normalized = normalizeVideoTransformValues(values);
  return {
    ...normalized,
    beauty: { ...(normalized.beauty || {}) },
  };
}

function getCurrentAssetVideoTask(values, mode = 'auto') {
  const projectDir = activeProjectDir.value;
  const assetId = String(selectedVideoAssetId.value || '').trim();
  const videoPath = String(selectedVideoPath.value || '').trim();
  const videoKey = String(selectedVideoKey.value || '').trim();
  if (!projectDir || !assetId || !videoPath || !videoKey) return null;

  const startTimeSeconds = Math.max(0, Number(timeline.startTime) || 0);
  const requestedDurationSeconds = Math.max(
    0,
    Number(timeline.selectedDuration) || 0,
  );
  const sourceDurationSeconds = Math.max(
    0,
    Number(timeline.totalDuration) || 0,
  );
  const availableDurationSeconds = Math.max(
    0,
    sourceDurationSeconds - startTimeSeconds,
  );
  const durationSeconds = sourceDurationSeconds
    ? Math.min(requestedDurationSeconds, availableDurationSeconds)
    : requestedDurationSeconds;

  return {
    epoch: assetVideoPreprocessEpoch,
    mode,
    projectDir,
    assetId,
    videoKey,
    videoPath,
    videoName: selectedVideoName.value || '当前素材',
    startTimeMs: Math.round(startTimeSeconds * 1000),
    durationMs: Math.round(durationSeconds * 1000),
    values: cloneAssetTransformValues(values),
    revision: assetVideoPropertyRevisions.get(assetId) || 0,
    canceled: false,
    suppressApply: false,
  };
}

function syncAssetVideoPreprocessQueueLength() {
  assetVideoPreprocessQueueLength.value = assetVideoPreprocessQueue.length;
}

function beginAssetVideoPreprocessProgress() {
  if (assetVideoProgressHideTimer) {
    window.clearTimeout(assetVideoProgressHideTimer);
    assetVideoProgressHideTimer = null;
  }
  if (!assetVideoPreprocessVisible.value) {
    assetVideoPreprocessCompleted.value = 0;
    assetVideoPreprocessTotal.value = 0;
    assetVideoPreprocessVisible.value = true;
  }
}

function registerAssetVideoPreprocessTask() {
  beginAssetVideoPreprocessProgress();
  assetVideoPreprocessTotal.value += 1;
}

function removeQueuedAssetVideoTasks(predicate) {
  let removed = 0;
  for (let index = assetVideoPreprocessQueue.length - 1; index >= 0; index -= 1) {
    if (!predicate(assetVideoPreprocessQueue[index])) continue;
    assetVideoPreprocessQueue.splice(index, 1);
    removed += 1;
  }
  if (removed) {
    assetVideoPreprocessTotal.value = Math.max(
      assetVideoPreprocessCompleted.value +
        (assetVideoPreprocessRunning.value ? 1 : 0) +
        assetVideoPreprocessQueue.length,
      assetVideoPreprocessTotal.value - removed,
    );
  }
  syncAssetVideoPreprocessQueueLength();
}

function updateQueuedAssetVideoTasks(task) {
  let updated = false;
  assetVideoPreprocessQueue.forEach((queuedTask) => {
    if (queuedTask.assetId !== task.assetId || queuedTask.mode !== 'auto') {
      return;
    }
    Object.assign(queuedTask, task, { mode: 'auto' });
    updated = true;
  });
  return updated;
}

function enqueueAutomaticAssetVideoTask(task) {
  const queuedTask = assetVideoPreprocessQueue.find(
    (item) => item.assetId === task.assetId && item.mode === 'auto',
  );
  if (queuedTask) {
    Object.assign(queuedTask, task, { mode: 'auto' });
  } else {
    assetVideoPreprocessQueue.push({ ...task, mode: 'auto' });
    registerAssetVideoPreprocessTask();
  }
  syncAssetVideoPreprocessQueueLength();
  void runAssetVideoPreprocessQueue();
}

function enqueueManualAssetVideoPreview(task) {
  if (activeAssetVideoPreprocessTask?.assetId === task.assetId) {
    activeAssetVideoPreprocessTask.suppressApply = true;
  }
  removeQueuedAssetVideoTasks((item) => item.assetId === task.assetId);
  assetVideoPreprocessQueue.unshift({ ...task, mode: 'manual' });
  registerAssetVideoPreprocessTask();
  syncAssetVideoPreprocessQueueLength();
  beautyVideoPreviewLoading.value = true;
  void runAssetVideoPreprocessQueue();
}

function recordCurrentAssetVideoPropertyDraft(values) {
  if (selectedVideoIsSpecialSegment.value) return;
  const assetId = String(selectedVideoAssetId.value || '').trim();
  if (!assetId) return;
  const revision = (assetVideoPropertyRevisions.get(assetId) || 0) + 1;
  assetVideoPropertyRevisions.set(assetId, revision);
  const task = getCurrentAssetVideoTask(values, 'auto');
  if (!task) return;
  task.revision = revision;
  assetVideoPropertyDrafts.set(assetId, task);

  const updatedQueuedTask = updateQueuedAssetVideoTasks(task);
  if (activeAssetVideoPreprocessTask?.assetId === assetId) {
    enqueueAutomaticAssetVideoTask(task);
  } else if (updatedQueuedTask) {
    syncAssetVideoPreprocessQueueLength();
  }
}

function enqueueCurrentDirtyAssetVideo(nextVideoKey = '') {
  const currentVideoKey = String(selectedVideoKey.value || '');
  if (!currentVideoKey || currentVideoKey === String(nextVideoKey || '')) return;
  const assetId = String(selectedVideoAssetId.value || '').trim();
  const draft = assetVideoPropertyDrafts.get(assetId);
  if (!draft) return;
  const refreshedTask = getCurrentAssetVideoTask(draft.values, 'auto');
  if (!refreshedTask) return;
  refreshedTask.revision = draft.revision;
  assetVideoPropertyDrafts.set(assetId, refreshedTask);
  enqueueAutomaticAssetVideoTask(refreshedTask);
}

function cancelAssetVideoPreprocessTasks(assetId) {
  const normalizedAssetId = String(assetId || '').trim();
  if (!normalizedAssetId) return;
  assetVideoPropertyRevisions.set(
    normalizedAssetId,
    (assetVideoPropertyRevisions.get(normalizedAssetId) || 0) + 1,
  );
  assetVideoPropertyDrafts.delete(normalizedAssetId);
  removeQueuedAssetVideoTasks((task) => task.assetId === normalizedAssetId);
  if (activeAssetVideoPreprocessTask?.assetId === normalizedAssetId) {
    activeAssetVideoPreprocessTask.canceled = true;
    activeAssetVideoPreprocessTask.suppressApply = true;
  }
  if (selectedVideoAssetId.value === normalizedAssetId) {
    beautyVideoPreviewLoading.value = false;
  }
}

async function waitForActiveAssetVideoPreprocessTasks(assetIds) {
  const targets = new Set(
    (assetIds || [])
      .map((assetId) => String(assetId || '').trim())
      .filter(Boolean),
  );
  while (
    activeAssetVideoPreprocessTask &&
    targets.has(activeAssetVideoPreprocessTask.assetId)
  ) {
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
}

function getAssetVideoPreprocessProjectDirs() {
  return new Set(
    [
      activeAssetVideoPreprocessTask?.projectDir,
      ...assetVideoPreprocessQueue.map((task) => task.projectDir),
      ...Array.from(assetVideoPropertyDrafts.values()).map(
        (task) => task.projectDir,
      ),
    ].filter(Boolean),
  );
}

async function waitForAssetVideoPreprocessQueueToSettle() {
  while (assetVideoPreprocessWorkerPromise) {
    await assetVideoPreprocessWorkerPromise;
  }
}

function collectProjectLutValues(xmlContent) {
  const content = String(xmlContent || '').trim();
  if (!content) return [];
  const xml = new DOMParser().parseFromString(content, 'text/xml');
  if (xml.querySelector('parsererror')) return [];
  return Array.from(xml.querySelectorAll('property > lut_style'))
    .map((element) => String(element.textContent || '').trim())
    .filter((value) => value && value !== 'none');
}

async function ensureActiveProjectLutsReady() {
  const lutValues = new Set([
    ...collectProjectLutValues(activeTemplateLocalInfo.value?.xmlContent),
    ...collectProjectLutValues(activeProjectFileXmlContent.value),
  ]);
  await Promise.all(Array.from(lutValues, (value) => ensureLutReady(value)));
}

async function processCurrentDirtyAssetVideoBeforeCompose() {
  await ensureActiveProjectLutsReady();
  await flushSelectedVideoOffsetPersist();
  await flushPendingAssetPropertyUpdates();
  enqueueCurrentDirtyAssetVideo();
  await waitForAssetVideoPreprocessQueueToSettle();
}

function cancelAllAssetVideoPreprocessTasks() {
  assetVideoPreprocessEpoch += 1;
  assetVideoPreprocessQueue.splice(0);
  assetVideoPropertyDrafts.clear();
  assetVideoPropertyRevisions.clear();
  if (activeAssetVideoPreprocessTask) {
    activeAssetVideoPreprocessTask.canceled = true;
    activeAssetVideoPreprocessTask.suppressApply = true;
  }
  syncAssetVideoPreprocessQueueLength();
  beautyVideoPreviewLoading.value = false;
  if (assetVideoProgressHideTimer) {
    window.clearTimeout(assetVideoProgressHideTimer);
    assetVideoProgressHideTimer = null;
  }
  assetVideoPreprocessVisible.value = false;
  assetVideoPreprocessCompleted.value = 0;
  assetVideoPreprocessTotal.value = 0;
}

function finishAssetVideoPreprocessProgressIfIdle() {
  if (
    assetVideoPreprocessRunning.value ||
    assetVideoPreprocessQueue.length > 0
  ) {
    return;
  }
  assetVideoPreprocessCompleted.value = assetVideoPreprocessTotal.value;
  if (assetVideoProgressHideTimer) {
    window.clearTimeout(assetVideoProgressHideTimer);
  }
  assetVideoProgressHideTimer = window.setTimeout(() => {
    assetVideoPreprocessVisible.value = false;
    assetVideoPreprocessCompleted.value = 0;
    assetVideoPreprocessTotal.value = 0;
    assetVideoProgressHideTimer = null;
  }, 450);
}

async function processAssetVideoPreprocessTask(task) {
  const readyValues = await ensureBeautyLutReady(task.values);
  const result = await invoke('preview_composer_beauty_file', {
    inputVideoPath: task.videoPath,
    startTimeMs: task.startTimeMs,
    durationMs: task.durationMs,
    params: buildBeautyFileParams(
      readyValues,
      task.assetId,
      task.startTimeMs,
    ),
  });
  const latestRevision = assetVideoPropertyRevisions.get(task.assetId) || 0;
  const taskIsCurrent =
    !task.canceled &&
    task.epoch === assetVideoPreprocessEpoch &&
    latestRevision === task.revision;
  if (!taskIsCurrent) return;

  if (task.mode === 'manual') {
    const preserved = await invoke('preserve_project_asset_preview_video', {
      projectDir: task.projectDir,
      assetId: task.assetId,
      previewVideoPath: result.outputVideoPath,
    });
    if (
      task.videoKey === selectedVideoKey.value &&
      task.assetId === selectedVideoAssetId.value
    ) {
      const displayed = await videoTransformerRef.value?.showBeautyVideoPreview?.(
        convertFileSrc(preserved.previewVideoPath),
      );
      beautyVideoPreviewActive.value = displayed === true;
      beautyVideoPreviewOutputPath.value =
        displayed === true ? preserved.previewVideoPath : '';
    }
    return;
  }

  if (task.suppressApply) return;
  const applied = await invoke('apply_project_asset_generated_video', {
    projectDir: task.projectDir,
    assetId: task.assetId,
    previewVideoPath: result.outputVideoPath,
    properties: buildProjectAssetProperties(readyValues),
  });
  if (
    task.projectDir === activeProjectDir.value &&
    task.epoch === assetVideoPreprocessEpoch
  ) {
    applyActiveProjectTemplateXml(applied.projectXml);
    if (
      task.videoKey === selectedVideoKey.value &&
      task.assetId === selectedVideoAssetId.value
    ) {
      beautyVideoPreviewOutputPath.value = applied.generatePath;
      const displayed = await videoTransformerRef.value?.showBeautyVideoPreview?.(
        convertFileSrc(applied.generatePath),
      );
      beautyVideoPreviewActive.value = displayed === true;
    }
  }
  if ((assetVideoPropertyRevisions.get(task.assetId) || 0) === task.revision) {
    assetVideoPropertyDrafts.delete(task.assetId);
  }
}

async function runAssetVideoPreprocessQueue() {
  if (assetVideoPreprocessWorkerPromise) return assetVideoPreprocessWorkerPromise;
  const worker = (async () => {
    while (assetVideoPreprocessQueue.length > 0) {
      if (beautyFramePreviewLoading.value) {
        await new Promise((resolve) => window.setTimeout(resolve, 50));
        continue;
      }
      const task = assetVideoPreprocessQueue.shift();
      syncAssetVideoPreprocessQueueLength();
      activeAssetVideoPreprocessTask = task;
      assetVideoPreprocessRunning.value = true;
      try {
        await processAssetVideoPreprocessTask(task);
      } catch (error) {
        console.error('[asset-preprocess] task failed', task, error);
        if (!task.canceled && task.epoch === assetVideoPreprocessEpoch) {
          systemMessage.error(
            `${task.videoName}后台处理失败：${getImportErrorMessage(error, '视频预处理失败')}`,
          );
        }
      } finally {
        if (
          task.mode === 'manual' &&
          task.videoKey === selectedVideoKey.value
        ) {
          beautyVideoPreviewLoading.value = false;
        }
        activeAssetVideoPreprocessTask = null;
        assetVideoPreprocessRunning.value = false;
        if (task.epoch === assetVideoPreprocessEpoch) {
          assetVideoPreprocessCompleted.value += 1;
        }
      }

      if (pendingBeautyPreview && !beautyPreviewTimer) {
        await processPendingBeautyPreview();
      }
    }
  })();
  assetVideoPreprocessWorkerPromise = worker;
  return worker.finally(() => {
    if (assetVideoPreprocessWorkerPromise === worker) {
      assetVideoPreprocessWorkerPromise = null;
    }
    finishAssetVideoPreprocessProgressIfIdle();
    if (assetVideoPreprocessQueue.length > 0) {
      void runAssetVideoPreprocessQueue();
    }
  });
}

function scheduleProjectAssetPropertyUpdate(assetId, values) {
  if (activeProjectReadOnly.value) return;
  // 采访片段（special 素材）不在 clips/area 中，不能走 area 属性写入。
  if (selectedVideoIsSpecialSegment.value) return;
  const normalizedAssetId = String(assetId || '').trim();
  const projectDir = activeProjectDir.value;
  if (!normalizedAssetId || !projectDir) return;

  pendingAssetPropertyUpdates.set(normalizedAssetId, {
    projectDir,
    assetId: normalizedAssetId,
    properties: buildProjectAssetProperties(values),
  });
  if (assetPropertyPersistTimer) {
    window.clearTimeout(assetPropertyPersistTimer);
  }
  assetPropertyPersistTimer = window.setTimeout(() => {
    assetPropertyPersistTimer = null;
    void flushPendingAssetPropertyUpdates();
  }, 250);
}

function flushPendingAssetPropertyUpdates() {
  if (assetPropertyPersistPromise) {
    return assetPropertyPersistPromise.then(() =>
      pendingAssetPropertyUpdates.size > 0
        ? flushPendingAssetPropertyUpdates()
        : undefined,
    );
  }
  if (assetPropertyPersistTimer) {
    window.clearTimeout(assetPropertyPersistTimer);
    assetPropertyPersistTimer = null;
  }

  const persist = (async () => {
    while (pendingAssetPropertyUpdates.size > 0) {
      const [assetId, update] = pendingAssetPropertyUpdates.entries().next().value;
      pendingAssetPropertyUpdates.delete(assetId);
      try {
        if (update.properties.lut_style !== 'none') {
          update.properties.lut_style = await ensureLutReady(
            update.properties.lut_style,
          );
        }
        const xmlUpdate = await invoke('update_project_asset_properties', {
          projectDir: update.projectDir,
          assetId: update.assetId,
          properties: update.properties,
        });
        if (update.projectDir === activeProjectDir.value) {
          applyActiveProjectXmlUpdate(xmlUpdate);
        }
      } catch (error) {
        console.error('[project] asset properties persist failed:', error);
        systemMessage.error(error?.message || '素材属性保存失败');
      }
    }
  })();
  assetPropertyPersistPromise = persist;
  return persist.finally(() => {
    if (assetPropertyPersistPromise === persist) {
      assetPropertyPersistPromise = null;
    }
  });
}

function invalidateBeautyPreview() {
  beautyPreviewGeneration += 1;
  beautyVideoPreviewActive.value = false;
  beautyVideoPreviewOutputPath.value = '';
  pendingBeautyPreview = null;
  beautyVideoPreviewLoading.value = false;
  if (beautyPreviewTimer) {
    window.clearTimeout(beautyPreviewTimer);
    beautyPreviewTimer = null;
  }
}

function scheduleBeautyPreview(values, delay = BEAUTY_PREVIEW_DEBOUNCE_MS) {
  if (!selectedVideoPath.value) return;
  videoTransformerRef.value?.pause?.();
  beautyPreviewGeneration += 1;
  pendingBeautyPreview = {
    generation: beautyPreviewGeneration,
    videoKey: selectedVideoKey.value,
    assetId: selectedVideoAssetId.value,
    videoPath: selectedVideoPath.value,
    timestampMs: Math.max(
      0,
      Math.round((Number(timelinePlayheadTime.value) || 0) * 1000),
    ),
    values: {
      ...values,
      beauty: { ...(values?.beauty || {}) },
    },
  };

  if (beautyPreviewTimer) window.clearTimeout(beautyPreviewTimer);
  beautyPreviewTimer = window.setTimeout(() => {
    beautyPreviewTimer = null;
    void processPendingBeautyPreview();
  }, delay);
}

async function handleBeautyPreviewRequest(values) {
  if (selectedVideoPropertiesLocked.value) return;
  if (
    beautyFramePreviewLoading.value ||
    beautyVideoPreviewLoading.value
  ) {
    return;
  }
  if (!selectedVideoPath.value) {
    systemMessage.error('当前视频没有可用的本地文件路径');
    return;
  }

  const normalizedValues = normalizeVideoTransformValues(values);
  if (selectedVideoAssetId.value && activeProjectDir.value) {
    scheduleProjectAssetPropertyUpdate(
      selectedVideoAssetId.value,
      normalizedValues,
    );
    await flushPendingAssetPropertyUpdates();
  }

  invalidateBeautyPreview();
  videoTransformerRef.value?.clearBeautyPreview?.();
  const task = getCurrentAssetVideoTask(normalizedValues, 'manual');
  if (!task) {
    systemMessage.error('当前素材缺少工程关联信息');
    return;
  }
  enqueueManualAssetVideoPreview(task);
}

async function continueDefaultTemplateAction(action) {
  refreshInvalidDurationVideoState();
  if (requestAdaptiveDurationConfirmation(action)) return;
  if (action === 'preview') {
    await startSidebarVideoPreview();
  } else if (action === 'export') {
    await selectExportFile();
  }
}

async function prepareDefaultTemplateAction(action) {
  if (
    hasMissingSpecialMediaAssetVideo(
      activeTemplateLocalInfo.value?.xmlContent,
    )
  ) {
    systemMessage.error('需先导入视频');
    return;
  }
  if (templateAssetPreflightRunning.value) return;
  templateAssetPreflightRunning.value = true;
  let tasks;
  try {
    tasks = await collectMissingTemplateVideoTasks();
  } catch (error) {
    systemMessage.error(error?.message || '检查模板视频失败');
    return;
  } finally {
    templateAssetPreflightRunning.value = false;
  }

  const shouldConfirm =
    tasks.length > 0 || (action === 'export' && hasDefaultTemplateVideos());
  if (!shouldConfirm) {
    await continueDefaultTemplateAction(action);
    return;
  }

  pendingDefaultTemplateAction.value = action;
  pendingDefaultTemplateTasks.value = tasks;
  defaultTemplateExportConfirmVisible.value = true;
}

async function handleSidebarVideoPreview() {
  if (blockWhileMaterialImporting()) return;
  if (
    projectPreviewRunning.value ||
    exportRunning.value ||
    exportPreparing.value ||
    assetVideoPreprocessBusy.value ||
    templateAssetDownloadRunning.value ||
    templateAssetPreflightRunning.value
  ) {
    return;
  }
  if (!canExport.value) {
    systemMessage.error('请先开始编辑');
    return;
  }
  await prepareDefaultTemplateAction('preview');
}

async function startSidebarVideoPreview() {
  stopNarrationTrackPlayback();
  const templatePath = activeTemplateLocalInfo.value?.templateFilePath;
  const projectDir = activeProjectDir.value;
  if (!templatePath || !projectDir) {
    systemMessage.error('当前工程文件不完整，无法生成预览');
    return;
  }

  projectPreviewRunning.value = true;
  projectPreviewSource.value = '';
  projectPreviewProgress.value = 0;
  projectPreviewStatus.value = '正在检查素材预处理状态...';
  projectPreviewModalVisible.value = true;

  try {
    await processCurrentDirtyAssetVideoBeforeCompose();
    const preprocessResult = await ensureAllMaterialVideosPreprocessed(
      ({ current, total, progress }) => {
        projectPreviewProgress.value = Math.round(
          Math.min(1, Math.max(0, Number(progress) || 0)) * 10,
        );
        projectPreviewStatus.value = `正在预处理素材（${current}/${total}）`;
      },
    );
    const hasPreprocessing = preprocessResult.generatedCount > 0;
    const preprocessingProgress = hasPreprocessing ? 10 : 0;
    projectPreviewProgress.value = preprocessingProgress;
    projectPreviewStatus.value = '正在检查工程音视频...';

    const previewId = `composer-preview-${Date.now()}`;
    const mediaPreparation = await prepareCurrentProjectMedia({
      progressId: previewId,
      onProgress: (payload) => {
        const mediaProgress = Math.max(
          0,
          Math.min(100, Number(payload.progress) || 0),
        );
        projectPreviewProgress.value = Math.round(
          preprocessingProgress +
            mediaProgress * (PROJECT_MEDIA_PREPARATION_PROGRESS_SIZE / 100),
        );
        projectPreviewStatus.value =
          payload.status || '正在下载工程音视频...';
      },
    });
    const composerStartProgress =
      preprocessingProgress +
      (mediaPreparation.downloadedCount > 0
        ? PROJECT_MEDIA_PREPARATION_PROGRESS_SIZE
        : 0);
    projectPreviewProgress.value = composerStartProgress;
    projectPreviewStatus.value = '正在生成整片预览...';

    projectPreviewProgressUnlisten?.();
    projectPreviewProgressUnlisten = await listen(
      'composer-export-progress',
      (event) => {
        const payload = event.payload || {};
        if (payload.exportId !== previewId) return;

        const composerProgress = Math.max(
          0,
          Math.min(100, Number(payload.progress) || 0),
        );
        projectPreviewProgress.value = Math.round(
          composerStartProgress +
            composerProgress * ((100 - composerStartProgress) / 100),
        );
        projectPreviewStatus.value =
          payload.status || projectPreviewStatus.value;
      },
    );

    const result = await invoke('preview_project_video', {
      templatePath,
      projectDir,
      previewId,
    });
    const outputPath = String(result?.outputPath || '').trim();
    if (!outputPath) {
      throw new Error('预览视频生成完成，但未返回文件路径');
    }

    projectPreviewProgress.value = 100;
    projectPreviewStatus.value = '预览生成完成';
    const source = convertFileSrc(outputPath);
    projectPreviewSource.value = `${source}${source.includes('?') ? '&' : '?'}v=${Date.now()}`;
  } catch (error) {
    const errorMessage =
      error?.message || String(error || '整片预览生成失败');
    projectPreviewStatus.value = errorMessage;
    systemMessage.error(errorMessage);
  } finally {
    projectPreviewRunning.value = false;
    projectPreviewProgressUnlisten?.();
    projectPreviewProgressUnlisten = null;
  }
}

function closeProjectPreviewModal() {
  if (projectPreviewRunning.value) return;
  projectPreviewSource.value = '';
  projectPreviewModalVisible.value = false;
}

async function handleRestoreAssetProperties() {
  if (selectedVideoPropertiesLocked.value) return;
  if (!selectedVideoAssetId.value || !activeTemplateId.value) {
    systemMessage.error('当前素材缺少模板关联信息');
    return;
  }

  try {
    if (!originalTemplateXmlContent.value) {
      originalTemplateXmlContent.value = await invoke(
        'read_original_template_xml',
        { templateId: activeTemplateId.value },
      );
    }
    const originalProperties = parseTemplateAssetProperties(
      originalTemplateXmlContent.value,
      selectedVideoAssetId.value,
    );
    const canvas = activeTemplateCanvas.value;
    const restoredProperties = {
      ...normalizeVideoTransformValues(originalProperties),
      x: 960 * (canvas.editorWidth / canvas.width),
      y: 540 * (canvas.editorHeight / canvas.height),
      angle: 0,
      scale: 1,
    };
    const restored = videoTransformerRef.value?.restoreProperties?.(
      restoredProperties,
    );
    if (restored !== true) {
      throw new Error('当前视频尚未准备好');
    }
    restoreTimelineSelectionToCenter();
    scheduleBeautyPreview(restoredProperties);
    systemMessage.success('已还原为初始化状态');
  } catch (error) {
    systemMessage.error(error?.message || '属性还原失败');
  }
}

async function handleApplyGeneratedVideo(values) {
  if (generatedVideoApplying.value || selectedVideoPropertiesLocked.value) {
    return;
  }
  const projectDir = activeProjectDir.value;
  const assetId = selectedVideoAssetId.value;
  const previewVideoPath = beautyVideoPreviewOutputPath.value;
  if (!projectDir || !assetId || !previewVideoPath) {
    systemMessage.error('请先生成当前素材的视频预览');
    return;
  }

  generatedVideoApplying.value = true;
  try {
    const readyValues = await ensureBeautyLutReady(
      values || videoTransformerRef.value?.getTransform?.() || {},
    );
    cancelAssetVideoPreprocessTasks(assetId);
    await flushPendingAssetPropertyUpdates();
    const result = await invoke('apply_project_asset_generated_video', {
      projectDir,
      assetId,
      previewVideoPath,
      properties: buildProjectAssetProperties(readyValues),
    });
    if (projectDir === activeProjectDir.value) {
      applyActiveProjectXmlUpdate(result);
      if (assetId === selectedVideoAssetId.value) {
        beautyVideoPreviewOutputPath.value = result.generatePath;
        beautyVideoPreviewActive.value = true;
      }
    }
    systemMessage.success('生成视频已应用');
  } catch (error) {
    systemMessage.error(error?.message || '生成视频应用失败');
  } finally {
    generatedVideoApplying.value = false;
  }
}

async function handleMaterialResetRequest() {
  if (
    materialResetting.value ||
    activeProjectReadOnly.value ||
    selectedVideoOnlineOnly.value ||
    materialImportRunning.value
  ) {
    return false;
  }
  const projectDir = activeProjectDir.value;
  const assetId = selectedVideoAssetId.value;
  if (!projectDir || !assetId) {
    systemMessage.error('当前素材缺少工程关联信息');
    return false;
  }

  materialResetting.value = true;
  try {
    cancelAssetVideoPreprocessTasks(assetId);
    await waitForActiveAssetVideoPreprocessTasks([assetId]);
    await flushPendingAssetPropertyUpdates();
    const projectXml = await invoke('reset_project_asset_generated_video', {
      projectDir,
      assetId,
    });
    if (projectDir === activeProjectDir.value) {
      applyActiveProjectTemplateXml(projectXml);
      if (assetId === selectedVideoAssetId.value) {
        invalidateBeautyPreview();
        videoTransformerRef.value?.clearBeautyPreview?.();
      }
    }
    systemMessage.success('素材已重置');
    return true;
  } catch (error) {
    systemMessage.error(error?.message || '素材重置失败');
    return false;
  } finally {
    materialResetting.value = false;
  }
}

async function processPendingBeautyPreview() {
  if (
    beautyFramePreviewLoading.value ||
    beautyVideoPreviewLoading.value ||
    assetVideoPreprocessRunning.value ||
    !pendingBeautyPreview
  ) {
    return;
  }

  const request = pendingBeautyPreview;
  pendingBeautyPreview = null;
  beautyFramePreviewLoading.value = true;
  try {
    const readyValues = await ensureBeautyLutReady(request.values);
    const result = await invoke('preview_composer_beauty_frame', {
      inputVideoPath: request.videoPath,
      timestampMs: request.timestampMs,
      params: buildBeautyFrameParams(readyValues),
    });
    if (
      request.generation !== beautyPreviewGeneration ||
      request.videoKey !== selectedVideoKey.value ||
      request.videoPath !== selectedVideoPath.value
    ) {
      return;
    }

    await videoTransformerRef.value?.showBeautyPreview?.(
      convertFileSrc(result.outputImagePath),
    );
  } catch (error) {
    if (request.generation === beautyPreviewGeneration) {
      systemMessage.error(
        error?.message || String(error || '美颜预览生成失败'),
      );
    }
  } finally {
    beautyFramePreviewLoading.value = false;
    if (pendingBeautyPreview && !beautyPreviewTimer) {
      void processPendingBeautyPreview();
    }
    if (assetVideoPreprocessQueue.length > 0) {
      void runAssetVideoPreprocessQueue();
    }
  }
}

function clampTimelineStart(startTime) {
  const maxStart = Math.max(
    0,
    timeline.totalDuration - timeline.selectedDuration,
  );
  return Math.min(Math.max(startTime, 0), maxStart);
}

function syncPlayheadToTimelineStart() {
  const totalDuration = Math.max(0, Number(timeline.totalDuration) || 0);
  timelinePlayheadTime.value = Math.min(
    totalDuration,
    Math.max(0, Number(timeline.startTime) || 0),
  );
}

function restoreTimelineSelectionToCenter() {
  const totalDuration = Math.max(0, Number(timeline.totalDuration) || 0);
  const selectedDuration = Math.min(
    totalDuration,
    Math.max(0, Number(timeline.selectedDuration) || 0),
  );
  timeline.startTime = clampTimelineStart(
    Math.max(0, (totalDuration - selectedDuration) / 2),
  );
  cacheCurrentVideoTimelineState();
  syncPlayheadToTimelineStart();
  playerCurrentTime.value = timelinePlayheadTime.value;
  seekMainPlayerToTimelineTime(timeline.startTime);
  scheduleSelectedVideoOffsetPersist();
}

function seekMainPlayerToTimelineTime(targetTime) {
  invalidateBeautyPreview();
  const video = mainVideoRef.value;
  if (video) {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const nextTime = duration ? Math.min(duration, targetTime) : targetTime;
    const currentTime = Number.isFinite(video.currentTime)
      ? video.currentTime
      : 0;
    if (Math.abs(currentTime - nextTime) >= 0.03) {
      try {
        video.currentTime = Math.max(0, nextTime);
      } catch {
        // 视频元数据尚未就绪时，loadeddata 会再次同步目标时间。
      }
    }
  }
  videoTransformerRef.value?.seekTo?.(targetTime);
  updatePlayerControls();
}

function seekMainPlayerByTimelineClientX(
  clientX,
  track = timelineTrackRef.value,
) {
  if (!track) return;

  const rect = track.getBoundingClientRect();
  const ratio = rect.width
    ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    : 0;
  const targetTime = ratio * Math.max(0, Number(timeline.totalDuration) || 0);

  seekMainPlayerToTimelineTime(targetTime);
}

// 播放头拖动实时 seek，结束拖动时移除全局事件监听。
function startTimelinePlayheadDrag(event, track = timelineTrackRef.value) {
  if (beautyVideoPreviewActive.value) return;
  stopNarrationTrackPlayback();
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.setPointerCapture?.(event.pointerId);
  timelinePreviewSeeking.value = false;
  timelinePlayheadDragging.value = true;
  seekMainPlayerByTimelineClientX(event.clientX, track);

  if (timelinePlayheadMoveHandler) {
    window.removeEventListener('pointermove', timelinePlayheadMoveHandler);
  }
  if (timelinePlayheadUpHandler) {
    window.removeEventListener('pointerup', timelinePlayheadUpHandler);
  }

  timelinePlayheadMoveHandler = (moveEvent) => {
    seekMainPlayerByTimelineClientX(moveEvent.clientX, track);
  };

  timelinePlayheadUpHandler = () => {
    timelinePlayheadDragging.value = false;
    window.removeEventListener('pointermove', timelinePlayheadMoveHandler);
    window.removeEventListener('pointerup', timelinePlayheadUpHandler);
    timelinePlayheadMoveHandler = null;
    timelinePlayheadUpHandler = null;
  };

  window.addEventListener('pointermove', timelinePlayheadMoveHandler);
  window.addEventListener('pointerup', timelinePlayheadUpHandler);
}

function startEditorTimelinePlayheadDrag(event) {
  stopNarrationTrackPlayback();
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.setPointerCapture?.(event.pointerId);
  audioTimelinePlayheadDragging.value = true;

  const seekAudioTimeline = (clientX) => {
    const ruler = editorTimelineRulerRef.value;
    if (!ruler) return;

    const rect = ruler.getBoundingClientRect();
    const ratio = rect.width
      ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      : 0;
    audioTimelinePlayheadTime.value = ratio * audioTimelineDuration.value;
  };

  seekAudioTimeline(event.clientX);

  if (audioTimelinePlayheadMoveHandler) {
    window.removeEventListener('pointermove', audioTimelinePlayheadMoveHandler);
  }
  if (audioTimelinePlayheadUpHandler) {
    window.removeEventListener('pointerup', audioTimelinePlayheadUpHandler);
  }

  audioTimelinePlayheadMoveHandler = (moveEvent) => {
    seekAudioTimeline(moveEvent.clientX);
  };
  audioTimelinePlayheadUpHandler = () => {
    audioTimelinePlayheadDragging.value = false;
    window.removeEventListener('pointermove', audioTimelinePlayheadMoveHandler);
    window.removeEventListener('pointerup', audioTimelinePlayheadUpHandler);
    audioTimelinePlayheadMoveHandler = null;
    audioTimelinePlayheadUpHandler = null;
  };

  window.addEventListener('pointermove', audioTimelinePlayheadMoveHandler);
  window.addEventListener('pointerup', audioTimelinePlayheadUpHandler);
}

// 同一素材可能出现在多个模板区域中，统一计算并提交各区域偏移。
function getTemplateAreaOffsetPayload(assetId, baseOffsetMs) {
  const matches = findTemplateAreaMatches(assetId).filter(
    (match) => match.areaId,
  );
  if (matches.length === 0) return [];

  const maxDurationMs = Math.max(
    ...matches.map((match) => Number(match.durationMs) || 0),
  );
  if (!Number.isFinite(maxDurationMs) || maxDurationMs <= 0) return [];

  return matches.map((match) => {
    const matchDurationMs = Number(match.durationMs);
    const durationMs =
      Number.isFinite(matchDurationMs) && matchDurationMs > 0
        ? matchDurationMs
        : maxDurationMs;
    const centeredOffsetMs = Math.max(0, maxDurationMs - durationMs) / 2;

    return {
      areaId: match.areaId,
      offsetMs: Math.max(0, Math.round(baseOffsetMs + centeredOffsetMs)),
    };
  });
}

// 模板里显式写了 <area offset="..."> 的素材：源入点由模板（PR 工程）决定，
// 新建工程时不能再按“源片居中”覆盖，否则采访片段会被挪到原片正中间。
let templateExplicitOffsetCacheSource = '';
let templateExplicitOffsetCacheIds = new Set();

function getTemplateExplicitOffsetAssetIds() {
  const content = String(activeTemplateLocalInfo.value?.xmlContent || '');
  if (content === templateExplicitOffsetCacheSource) {
    return templateExplicitOffsetCacheIds;
  }
  const assetIds = new Set();
  if (content) {
    try {
      const xml = new DOMParser().parseFromString(content, 'text/xml');
      if (!xml.querySelector('parsererror')) {
        xml.querySelectorAll('area').forEach((area) => {
          if (!area.hasAttribute('offset')) return;
          const assetId = String(area.getAttribute('asset-id') || '').trim();
          if (assetId) assetIds.add(assetId);
        });
      }
    } catch (_) {
      // 解析失败时按“没有显式入点”处理，保持原有的自动居中行为。
    }
  }
  templateExplicitOffsetCacheSource = content;
  templateExplicitOffsetCacheIds = assetIds;
  return assetIds;
}

async function initializeVideoDefaultOffset(video) {
  const assetId = String(video?.assetId || '').trim();
  if (!activeProjectDir.value || !assetId) return;

  const areaMatches = findTemplateAreaMatches(assetId);
  if (areaMatches.length === 0) return;

  // 模板已经给了源入点：直接沿用它，只把预览时间轴同步到该位置。
  if (getTemplateExplicitOffsetAssetIds().has(assetId)) {
    const projectOffsetSeconds = getPersistedAssetOffsetSeconds(assetId);
    const templateOffsetSeconds = getTemplateExplicitOffsetSeconds(assetId);
    // 优先用 projectFile 的持久化值；还没生成 projectFile（assets-online）时
    // 退回模板里的 offset，绝不能写成 0，否则预览会从头播。
    const offsetSeconds = projectOffsetSeconds !== null
      ? projectOffsetSeconds
      : templateOffsetSeconds !== null
        ? templateOffsetSeconds
        : 0;
    videoTimelineStateCache[video.id] = {
      startTime: Math.max(0, offsetSeconds),
    };
    return;
  }

  const videoDurationSeconds = Number(video.durationSeconds) || 0;
  const templateDurationSeconds =
    findTemplateAreaDurationSeconds(assetId) || videoDurationSeconds;
  const baseOffsetMs = Math.max(
    0,
    Math.round(((videoDurationSeconds - templateDurationSeconds) * 1000) / 2),
  );
  const areaOffsets = getTemplateAreaOffsetPayload(assetId, baseOffsetMs);

  const projectFileXml = await invoke('update_project_asset_offset', {
    projectDir: activeProjectDir.value,
    assetId,
    offsetMs: baseOffsetMs,
    areaOffsets,
  });
  if (typeof projectFileXml === 'string') {
    activeProjectFileXmlContent.value = projectFileXml;
  }
  videoTimelineStateCache[video.id] = {
    startTime: baseOffsetMs / 1000,
  };
}

// 新工程创建后立即为全部模板视频写入默认居中偏移，避免未操作素材保持 offset=0。
async function initializeProjectAssetOffsets() {
  const initializedAssetIds = new Set();

  for (const segment of importSegments.value) {
    for (const video of segment.videos) {
      if (video.onlineOnly) continue;
      const assetId = String(video.assetId || '').trim();
      if (!assetId || initializedAssetIds.has(assetId)) continue;

      initializedAssetIds.add(assetId);
      await initializeVideoDefaultOffset(video);
    }
  }
}

// 工程首次进入时为每个素材写入完整属性，避免未操作属性面板时 XML 缺少 property。
async function initializeProjectAssetProperties() {
  const initializedAssetIds = new Set();

  for (const segment of importSegments.value) {
    for (const video of segment.videos) {
      if (video.onlineOnly) continue;
      const assetId = String(video.assetId || '').trim();
      if (!assetId || initializedAssetIds.has(assetId)) continue;
      // 只初始化真正出现在 area 里的素材；分段音频等纯元数据 asset 可能没有 area。
      if (findTemplateAreaMatches(assetId).length === 0) continue;

      initializedAssetIds.add(assetId);
      const currentValues = normalizeVideoTransformValues(
        getPersistedAssetTransformValues(assetId),
      );
      const readyValues = await ensureBeautyLutReady(currentValues);
      const generatepath = parseTemplateAssetGeneratePath(
        activeTemplateLocalInfo.value?.xmlContent,
        assetId,
      );
      const xmlUpdate = await invoke('update_project_asset_properties', {
        projectDir: activeProjectDir.value,
        assetId,
        properties: {
          ...buildProjectAssetProperties(readyValues),
          ...(generatepath ? { generatepath } : {}),
        },
      });
      applyActiveProjectXmlUpdate(xmlUpdate);
      videoTransformStateCache[video.id] = readyValues;
    }
  }
}

// 暂停状态 seek 后短暂推进一帧，确保 WebView 能刷新视频画面。
function revealPausedVideoFrame(video, targetTime = 0, updateControls = null) {
  if (!video || !video.paused) {
    updateControls?.();
    return;
  }

  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const normalizedTarget = duration
    ? Math.min(duration, Math.max(0, targetTime))
    : Math.max(0, targetTime);
  const revealTime =
    normalizedTarget > 0
      ? normalizedTarget
      : Math.min(duration || VIDEO_FRAME_REVEAL_TIME, VIDEO_FRAME_REVEAL_TIME);

  let finished = false;
  let fallbackTimer = null;
  let frameCallbackId = null;
  let seekCompleted = false;
  let targetFramePresented = false;

  const cleanup = () => {
    video.removeEventListener('seeked', onSeeked);
    if (fallbackTimer) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (
      frameCallbackId !== null &&
      typeof video.cancelVideoFrameCallback === 'function'
    ) {
      video.cancelVideoFrameCallback(frameCallbackId);
      frameCallbackId = null;
    }
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    cleanup();
    updateControls?.();
  };

  const finishWhenReady = () => {
    if (seekCompleted && targetFramePresented) {
      finish();
    }
  };

  const watchTargetFrame = () => {
    if (typeof video.requestVideoFrameCallback !== 'function') return;

    frameCallbackId = video.requestVideoFrameCallback((_now, metadata) => {
      frameCallbackId = null;
      const mediaTime = Number(metadata?.mediaTime);
      if (
        !Number.isFinite(mediaTime) ||
        Math.abs(mediaTime - revealTime) <= 0.15
      ) {
        targetFramePresented = true;
        finishWhenReady();
        return;
      }

      if (!finished) {
        watchTargetFrame();
      }
    });
  };

  const onSeeked = () => {
    seekCompleted = true;
    if (typeof video.requestVideoFrameCallback !== 'function') {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          targetFramePresented = true;
          finishWhenReady();
        });
      });
      return;
    }

    finishWhenReady();
  };

  video.addEventListener('seeked', onSeeked, { once: true });

  try {
    watchTargetFrame();
    video.currentTime = revealTime;
    fallbackTimer = window.setTimeout(() => {
      fallbackTimer = null;
      finish();
    }, VIDEO_FRAME_REVEAL_TIMEOUT);
  } catch (error) {
    finish();
  }
}

function handleMainVideoLoadedData() {
  const video = mainVideoRef.value;
  // 在线素材创建时还读不到真实时长，时间线是"入点 + 片段时长"的估算值；
  // 视频加载后补上真实时长，避免进度条/选区被截短。
  const mediaDuration = Number(video?.duration);
  if (Number.isFinite(mediaDuration) && mediaDuration > 0) {
    timeline.totalDuration = Math.max(timeline.totalDuration, mediaDuration);
    timeline.startTime = clampTimelineStart(timeline.startTime);
    if (!timelinePreviewSeeking.value) {
      // 让 reveal 的目标时间仍然是用户/缓存指定的入点。
      timelinePlayheadTime.value = Math.min(
        timeline.totalDuration,
        Math.max(0, timeline.startTime),
      );
    }
  }
  const targetTime = pendingMainVideoSeekTime ?? timelinePlayheadTime.value;
  timelinePreviewSeeking.value = true;
  revealPausedVideoFrame(video, targetTime, () => {
    if (video !== mainVideoRef.value) return;
    updatePlayerControls();
    timelinePlayheadTime.value = targetTime;
    pendingMainVideoSeekTime = null;
    timelinePreviewSeeking.value = false;
  });
}

function handleModalVideoLoadedMetadata() {
  activeTemplateDemoErrorRetryCount = 0;
  const targetTime = pendingModalPreviewSeekTime ?? 0;
  pendingModalPreviewSeekTime = null;
  updateModalPreviewControls();
  revealPausedVideoFrame(
    modalVideoRef.value,
    targetTime,
    updateModalPreviewControls,
  );
}

// 将用户调整后的素材偏移写回工程 XML。
async function persistSelectedVideoOffset(assetId, offsetMs) {
  if (selectedVideoOffsetLocked.value) return;
  // 只有真正关联 clips/area 的视频才有可持久化的源入点；纯音频采访片段继续跳过。
  if (findTemplateAreaMatches(assetId).length === 0) return;
  if (!activeProjectDir.value || !assetId) return;

  try {
    const areaOffsets = getTemplateAreaOffsetPayload(assetId, offsetMs);
    console.log('[duration-track] persist offsets', {
      assetId,
      offsetMs,
      areaOffsets,
    });

    const projectFileXml = await invoke('update_project_asset_offset', {
      projectDir: activeProjectDir.value,
      assetId,
      offsetMs,
      areaOffsets,
    });
    if (typeof projectFileXml === 'string') {
      activeProjectFileXmlContent.value = projectFileXml;
    }
  } catch (error) {
    // Tauri 命令失败时返回的是字符串，error.message 为空，直接展示真实原因便于定位
    const message = typeof error === 'string' ? error : (error?.message || '');
    systemMessage.error(message || '时间偏移更新失败');
  }
}

function scheduleSelectedVideoOffsetPersist() {
  if (selectedVideoOffsetLocked.value) return;
  if (offsetPersistTimer) {
    window.clearTimeout(offsetPersistTimer);
  }

  const assetId = selectedVideoAssetId.value;
  const offsetMs = Math.max(0, Math.round(timeline.startTime * 1000));
  if (!activeProjectDir.value || !assetId) return;

  offsetPersistTimer = window.setTimeout(() => {
    offsetPersistTimer = null;
    persistSelectedVideoOffset(assetId, offsetMs);
  }, 300);
}

async function flushSelectedVideoOffsetPersist() {
  if (selectedVideoOffsetLocked.value) return;
  if (offsetPersistTimer) {
    window.clearTimeout(offsetPersistTimer);
    offsetPersistTimer = null;
  }

  const assetId = selectedVideoAssetId.value;
  const offsetMs = Math.max(0, Math.round(timeline.startTime * 1000));
  if (!activeProjectDir.value || !assetId) return;

  await persistSelectedVideoOffset(assetId, offsetMs);
}

async function handleEditPaidProjectAgain() {
  if (!activeProjectCanEditAgain.value || projectCopying.value) return;
  if (projectPreviewRunning.value || exportRunning.value || exportPreparing.value) {
    systemMessage.error('请等待当前预览或导出完成后再进行编辑');
    return;
  }
  const sourceProjectId = activeBackendProjectId.value;
  const templateId = activeTemplateId.value;
  const sourceProjectDir = activeProjectDir.value;
  const projectXml = activeTemplateLocalInfo.value?.xmlContent || '';
  const loadedNarrationScenePlan = cloneLoadedNarrationScenePlan(
    narrationScenePlan.value,
  );
  if (!sourceProjectId || !templateId || !sourceProjectDir || !projectXml) {
    systemMessage.error('当前工程信息不完整，无法再次编辑');
    return;
  }

  projectCopying.value = true;
  let pendingCopy = readPendingProjectCopy(sourceProjectId, templateId);
  try {
    let successMessage = '工程副本创建成功';

    if (!pendingCopy) {
      const response = await copyProject({
        sourceProjectId: normalizeBackendId(sourceProjectId),
        projectXml,
      });
      if (response?.code !== undefined && Number(response.code) !== 0) {
        throw new Error(response?.msg || '工程复制失败');
      }
      const payload = getResponsePayload(response) || {};
      if (!payload.projectId || !payload.projectName) {
        throw new Error('工程复制成功，但未返回新工程 ID 或名称');
      }
      pendingCopy = {
        sourceProjectId: String(sourceProjectId),
        templateId: String(templateId),
        newProjectId: String(payload.projectId),
        newProjectName: String(payload.projectName),
      };
      savePendingProjectCopy(pendingCopy);
      successMessage = response?.msg || successMessage;
    }

    const workspace = await invoke('clone_project_workspace', {
      sourceProjectDir,
      templateId: String(templateId),
      newProjectId: String(pendingCopy.newProjectId),
      newProjectName: pendingCopy.newProjectName,
    });
    await activateDraftProjectWorkspace(
      {
        projectId: pendingCopy.newProjectId,
        projectName: pendingCopy.newProjectName,
        templateId,
        hasPaid: 0,
        statusName: '编辑中',
        exportCredit: activeTemplateExportCredit.value,
      },
      workspace,
      {
        initializeProperties: false,
        narrationScenePlan: loadedNarrationScenePlan,
      },
    );
    clearPendingProjectCopy();
    void loadMyProjects();
    systemMessage.success(successMessage);
  } catch (error) {
    const message = error?.message || '工程复制失败';
    systemMessage.error(
      pendingCopy
        ? `${message}，可点击“再次编辑”重试本地创建`
        : message,
    );
  } finally {
    projectCopying.value = false;
  }
}

async function applyProjectSubtitleText(
  value,
  {
    successMessage = '更新成功',
    errorMessage = '标题更新失败',
  } = {},
) {
  if (activeProjectReadOnly.value || materialImportRunning.value) return false;
  const text = String(value || '').trim();
  if (!text) {
    systemMessage.error('请输入内容');
    return false;
  }
  if (!activeProjectDir.value) {
    systemMessage.error('请先开始编辑');
    return false;
  }

  subtitleApplying.value = true;
  try {
    const projectXml = await invoke('apply_project_subtitle', {
      projectDir: activeProjectDir.value,
      text,
    });
    applyActiveProjectTemplateXml(projectXml);
    subtitleText.value = text;
    systemMessage.success(successMessage);
    return true;
  } catch (error) {
    systemMessage.error(error?.message || errorMessage);
    return false;
  } finally {
    subtitleApplying.value = false;
  }
}

async function applySubtitleChange() {
  await applyProjectSubtitleText(subtitleText.value);
}

async function applyCatchWeekTextChange() {
  if (activeProjectReadOnly.value || materialImportRunning.value) return;
  if (!showDrawLotsSubtitleEditor.value) {
    systemMessage.error('当前模板未配置抓周字幕');
    return;
  }
  const item = catchWeekItemText.value.trim();
  const normalizedMeaning = catchWeekMeaningText.value
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!item) {
    systemMessage.error('请输入抓周物品');
    return;
  }
  if (
    drawLotsItemMaxLength.value > 0 &&
    Array.from(item).length > drawLotsItemMaxLength.value
  ) {
    systemMessage.error(
      `抓周物品不能超过 ${drawLotsItemMaxLength.value} 个字`,
    );
    return;
  }
  if (!normalizedMeaning) {
    systemMessage.error('请输入物品寓意');
    return;
  }
  const moralLines = normalizedMeaning.split('\n').map((line) => line.trim());
  if (moralLines.some((line) => !line)) {
    systemMessage.error('物品寓意不能包含空行');
    return;
  }
  if (!activeProjectDir.value) {
    systemMessage.error('请先开始编辑');
    return;
  }

  subtitleApplying.value = true;
  try {
    const projectXml = await invoke('apply_project_draw_lots_subtitles', {
      projectDir: activeProjectDir.value,
      item,
      moralLines,
    });
    applyActiveProjectTemplateXml(projectXml);
    catchWeekItemText.value = item;
    catchWeekMeaningText.value = moralLines.join('\n');
    systemMessage.success('更新成功');
  } catch (error) {
    systemMessage.error(error?.message || '抓周信息更新失败');
  } finally {
    subtitleApplying.value = false;
  }
}

// 拖动选区时限制其始终落在时间线有效范围内。
function startTimelineDrag(event) {
  if (selectedVideoOffsetLocked.value) {
    return;
  }
  const track = timelineTrackRef.value;
  if (!track) return;

  const trackRect = track.getBoundingClientRect();
  const trackWidth = track.clientWidth;
  const trackLeft = trackRect.left + track.clientLeft;
  if (!trackWidth) return;

  const selectionRect = event.currentTarget.getBoundingClientRect();
  const offset = event.clientX - selectionRect.left;
  const maxLeft = Math.max(0, trackWidth - selectionRect.width);
  const initialStartTime = timeline.startTime;
  const shouldResetGeneratedVideo = Boolean(selectedVideoGeneratePath.value);
  let hasMoved = false;
  event.currentTarget.setPointerCapture?.(event.pointerId);
  timelinePreviewSeeking.value = true;
  syncPlayheadToTimelineStart();
  if (!shouldResetGeneratedVideo) {
    seekMainPlayerToTimelineTime(timeline.startTime);
  }

  if (timelineMoveHandler) {
    window.removeEventListener('pointermove', timelineMoveHandler);
  }
  if (timelineUpHandler) {
    window.removeEventListener('pointerup', timelineUpHandler);
  }

  timelineMoveHandler = (moveEvent) => {
    const rawLeft = moveEvent.clientX - trackLeft - offset;
    const clampedLeft = Math.min(Math.max(rawLeft, 0), Math.max(0, maxLeft));
    const maxStart = Math.max(
      0,
      timeline.totalDuration - timeline.selectedDuration,
    );
    timeline.startTime = maxLeft ? (clampedLeft / maxLeft) * maxStart : 0;
    hasMoved = Math.abs(timeline.startTime - initialStartTime) >= 0.0005;
    syncPlayheadToTimelineStart();
    cacheCurrentVideoTimelineState();
    seekMainPlayerToTimelineTime(timeline.startTime);
  };
  timelineUpHandler = async () => {
    timelineDragging.value = false;
    window.removeEventListener('pointermove', timelineMoveHandler);
    window.removeEventListener('pointerup', timelineUpHandler);
    timelineMoveHandler = null;
    timelineUpHandler = null;
    if (hasMoved && shouldResetGeneratedVideo) {
      const resetSucceeded = await handleMaterialResetRequest();
      if (!resetSucceeded) return;
    }
    scheduleSelectedVideoOffsetPersist();
  };

  timelineDragging.value = true;
  window.addEventListener('pointermove', timelineMoveHandler);
  window.addEventListener('pointerup', timelineUpHandler);
}

// 工程库浏览、编辑标题和删除操作。
function showDraftLibrary() {
  if (blockWhileMaterialImporting()) return;
  if (draftLibraryVisible.value) return;

  resetDraftTitleEdit();
  finishedLibraryVisible.value = false;
  draftLibraryVisible.value = true;
  draftFilter.value = 'all';
  loadMyProjects();
}

function hideDraftLibrary() {
  resetDraftTitleEdit();
  goHome();
}

function resetDraftTitleEdit() {
  editingDraftId.value = '';
  draftEditTitle.value = '';
}

function setDraftTitleInputRef(projectId, element) {
  const key = String(projectId || '');
  if (!key) return;

  if (element) {
    draftTitleInputRefs.set(key, element);
  } else {
    draftTitleInputRefs.delete(key);
  }
}

function startDraftTitleEdit(project) {
  if (draftBatchDeleteMode.value) return;

  editingDraftId.value = project.id;
  draftEditTitle.value = project.title;
  nextTick(() => {
    const input = draftTitleInputRefs.get(String(project.id));
    input?.focus();
    input?.select();
  });
}

async function saveDraftTitle(project) {
  if (editingDraftId.value !== project.id || draftRenamingId.value) return;

  const nextTitle = draftEditTitle.value.trim();
  const projectId = getDraftProjectDeleteId(project);
  if (!nextTitle) {
    systemMessage.error('工程名称不能为空');
    resetDraftTitleEdit();
    return;
  }
  if (!projectId) {
    systemMessage.error('工程 ID 不存在');
    resetDraftTitleEdit();
    return;
  }
  // Enter on an unchanged server title can repair a previous local sync failure,
  // including after reloading the library (without another remote rename).
  const localRetryOnly = nextTitle === project.title;

  draftRenamingId.value = String(projectId);
  try {
    let response;
    if (!localRetryOnly) {
      // Drain older project metadata before renaming so an earlier save cannot
      // arrive later and restore the old server-side title.
      await flushPendingProjectTemplateUpdate();
      response = await renameProject({ projectId, projectName: nextTitle });
      if (response?.code !== undefined && Number(response.code) !== 0) {
        throw new Error(response?.msg || '工程名称修改失败');
      }
    }

    project.title = nextTitle;
    project.projectName = nextTitle;
    project.localTitleSyncPending = true;
    syncRenamedProjectTitle(projectId, nextTitle);
    try {
      await invoke('rename_project_template', {
        projectId: String(projectId),
        templateId: String(project.templateId || ''),
        projectName: nextTitle,
      });
    } catch (error) {
      systemMessage.error(`服务器名称已修改，但本地工程名称同步失败：${error?.message || String(error)}。请重新保存名称重试。`);
      return;
    }
    project.localTitleSyncPending = false;
    systemMessage.success(response?.msg || (localRetryOnly ? '工程名称同步成功' : '工程名称修改成功'));
  } catch (error) {
    systemMessage.error(error?.message || '工程名称修改失败');
  } finally {
    draftRenamingId.value = '';
    resetDraftTitleEdit();
  }
}

function syncRenamedProjectTitle(projectId, nextTitle) {
  const patchXml = (xml) => {
    try { return renameCachedProjectTemplate(xml, nextTitle); }
    catch (error) {
      console.warn('[project] cached name update failed:', error);
      return xml;
    }
  };
  if (String(activeBackendProjectId.value) === String(projectId)) {
    activeTemplateName.value = nextTitle;
    previewTitle.value = nextTitle;
    if (activeTemplateLocalInfo.value?.xmlContent) {
      activeTemplateLocalInfo.value = {
        ...activeTemplateLocalInfo.value,
        xmlContent: patchXml(activeTemplateLocalInfo.value.xmlContent),
      };
    }
  }
  if (pendingProjectUpdate && String(pendingProjectUpdate.projectId) === String(projectId)) {
    pendingProjectUpdate = {
      ...pendingProjectUpdate, projectName: nextTitle,
      projectXml: patchXml(pendingProjectUpdate.projectXml),
    };
  }
}

function getDraftProjectDeleteId(project) {
  return project?.projectId || project?.deleteId || '';
}

function resetDraftBatchDelete() {
  resetDraftTitleEdit();
  draftBatchDeleteMode.value = false;
  draftDeleteConfirmVisible.value = false;
  selectedDraftProjectIds.value = new Set();
}

function toggleDraftBatchDeleteMode() {
  if (!draftBatchDeleteMode.value) {
    resetDraftTitleEdit();
    draftBatchDeleteMode.value = true;
    selectedDraftProjectIds.value = new Set();
    return;
  }

  if (!selectedDraftProjectIds.value.size) {
    systemMessage.error('请选择要删除的工程');
    return;
  }

  draftDeleteConfirmVisible.value = true;
}

function toggleDraftProjectSelection(project) {
  const id = getDraftProjectDeleteId(project);
  if (!id) return;

  const nextSelected = new Set(selectedDraftProjectIds.value);
  const key = String(id);
  if (nextSelected.has(key)) {
    nextSelected.delete(key);
  } else {
    nextSelected.add(key);
  }
  selectedDraftProjectIds.value = nextSelected;
}

function isDraftProjectSelected(project) {
  const id = getDraftProjectDeleteId(project);
  return Boolean(id) && selectedDraftProjectIds.value.has(String(id));
}

function requestSingleDraftDelete(project) {
  const id = getDraftProjectDeleteId(project);
  if (!id) return;

  selectedDraftProjectIds.value = new Set([String(id)]);
  draftDeleteConfirmVisible.value = true;
}

function cancelDraftDeleteConfirm() {
  resetDraftBatchDelete();
}

async function confirmDraftBatchDelete() {
  const ids = Array.from(selectedDraftProjectIds.value);
  if (!ids.length || draftDeleting.value) return;

  draftDeleting.value = true;
  try {
    const response = await deleteProjects({
      ids: ids.join(','),
      pageNum: 1,
      pageSize: 9999,
      renter_id: getStoredTenantId(),
      userId: getStoredUserId(),
    });

    if (response?.code !== undefined && Number(response.code) !== 0) {
      throw new Error(response?.msg || '工程删除失败');
    }

    try {
      await invoke('delete_project_workspaces', {
        projectIds: ids.map(String),
      });
    } catch (error) {
      console.error('[project] local workspace delete failed:', error);
    }

    resetDraftBatchDelete();
    await loadMyProjects();
    systemMessage.success(response?.msg || '工程删除成功');
  } catch (error) {
    systemMessage.error(error?.message || '工程删除失败');
  } finally {
    draftDeleting.value = false;
  }
}

function cancelPendingProjectWorkspaceTasks() {
  cancelAllAssetVideoPreprocessTasks();
  invalidateBeautyPreview();
  videoTransformerRef.value?.pause?.();
  videoTransformerRef.value?.clearBeautyPreview?.();

  if (offsetPersistTimer) {
    window.clearTimeout(offsetPersistTimer);
    offsetPersistTimer = null;
  }
  if (assetPropertyPersistTimer) {
    window.clearTimeout(assetPropertyPersistTimer);
    assetPropertyPersistTimer = null;
  }
  pendingAssetPropertyUpdates.clear();
  if (projectUpdateTimer) {
    window.clearTimeout(projectUpdateTimer);
    projectUpdateTimer = null;
  }
  pendingProjectUpdate = null;
  projectUpdateInFlightProjectId = '';

  projectPreviewProgressUnlisten?.();
  projectPreviewProgressUnlisten = null;
  projectPreviewSource.value = '';
  projectPreviewProgress.value = 0;
  projectPreviewStatus.value = '正在准备预览...';
  projectPreviewModalVisible.value = false;
}

async function activateDraftProjectWorkspace(
  detail,
  workspace,
  options = {},
) {
  const templateXml = workspace?.templateXml || '';
  const projectFileXml = workspace?.projectFileXml || '';
  if (!templateXml || !projectFileXml) {
    throw new Error('本地工程 XML 内容为空');
  }

  cancelPendingProjectWorkspaceTasks();
  clearProjectEditingState();
  activeBackendProjectId.value = detail.projectId;
  activeProjectHasPaid.value = Number(detail.hasPaid) === 1;
  activeProjectExported.value =
    normalizeProjectStatus(detail.status) === 'exported' ||
    normalizeProjectStatus(detail.statusName) === 'exported';
  activeProjectIsLatest.value = normalizeBackendBoolean(detail.isLatest);
  editingFromDraftLibrary.value = true;
  activeTemplateId.value = String(detail.templateId);
  originalTemplateXmlContent.value = '';
  activeTemplateExportCredit.value = Number(detail.exportCredit) || 0;
  activeTemplateName.value = detail.projectName || '未命名工程';
  previewTitle.value = activeTemplateName.value;
  activeProjectDir.value = workspace.projectDir || '';
  activeProjectFileXmlContent.value = projectFileXml;
  activeTemplateLocalInfo.value = {
    templateDir: workspace.projectDir || '',
    templateFilePath: workspace.templateFilePath || '',
    assetsDir: workspace.assetsDir || '',
    xmlContent: templateXml,
    existingAssetIds: workspace.existingAssetIds || [],
    cacheMode: workspace.cacheMode || '',
    templateBucket:
      workspace.templateBucket || getStoredUploadBucket('template-bucket'),
    localDemoPath: workspace.localDemoPath || '',
  };
  hydrateProjectAudioVolumes();
  restoreLoadedNarrationScenePlan(options.narrationScenePlan);
  activeTemplateSegments.value = parseTemplateSegments(templateXml);
  activeTemplateDemoRequestId += 1;
  pendingModalPreviewSeekTime = null;
  activeTemplateDemoSource.value = resolveTemplateVideoSource(
    parseTemplateDemoPath(templateXml),
  );

  await initializeDefaultTemplateAssets();
  restoreProjectVideoOffsets(projectFileXml);
  if (
    !activeProjectReadOnly.value &&
    options.initializeProperties !== false
  ) {
    await initializeProjectAssetProperties();
  } else if (!activeProjectReadOnly.value) {
    scheduleProjectTemplateUpdate(templateXml);
  }
  refreshInvalidDurationVideoState();

  draftLibraryVisible.value = false;
  resetDraftBatchDelete();
  sidebarHidden.value = false;
  mainMode.value = 'player';
  timelineCollapsed.value = false;
  currentViewState.value = 'import';
  showFinishedControls.value = false;

  startPendingNarrationScenePlanPolling(detail.projectId);
  const narrationTaskId = readNarrationTaskDbId(detail.projectId);
  if (hasBackendId(narrationTaskId) && templateAllowsNarrationTask(templateXml)) {
    startNarrationScenePlanPolling(narrationTaskId);
  }

  const videos = importSegments.value.flatMap((segment) =>
    segment.videos.map((video) => ({ video, styleName: segment.name })),
  );
  const firstVideo = videos.find(({ video }) => video.source) || videos[0];
  if (firstVideo) {
    selectVideoForTimeline(firstVideo.video, firstVideo.styleName);
  } else {
    selectVideoForTimeline('视频 1', '视频轨道 V1');
  }
  nextTick(schedulePlayerResize);
}

async function openDraftProject(projectId) {
  if (blockWhileMaterialImporting()) return;
  if (!projectId || draftOpeningId.value) return;

  draftOpeningId.value = String(projectId);
  projectTemplateUpdateNoticeVisible.value = false;
  try {
    if (!(await saveProjectAudioBeforeLeaving())) return;
    const response = await getProjectDetail({
      projectId: normalizeBackendId(projectId),
    });
    if (response?.code !== undefined && Number(response.code) !== 0) {
      throw new Error(response?.msg || '工程详情查询失败');
    }

    const detail = getResponsePayload(response) || {};
    const detailProjectId = detail.projectId || projectId;
    const templateId = detail.templateId;
    if (!detailProjectId || !templateId) {
      throw new Error('工程详情缺少工程 ID 或模板 ID');
    }
    const shouldShowTemplateUpdateNotice =
      normalizeProjectStatus(detail.status) === 'editing' &&
      isTemplateVersionOutdated(
        detail.templateVersion,
        detail.latestTemplateVersion,
      );

    const isNewbornTemplate = await getTemplateNewbornStatus(templateId);

    let workspace = await invoke('read_project_workspace', {
      projectId: String(detailProjectId),
      templateId: String(templateId),
    });
    const pendingProjectDirs = getAssetVideoPreprocessProjectDirs();
    const openingProjectDir = String(workspace.projectDir || '');
    const reopeningProcessingProject =
      pendingProjectDirs.size > 0 &&
      Array.from(pendingProjectDirs).every(
        (projectDir) => projectDir === openingProjectDir,
      );
    if (reopeningProcessingProject) {
      await waitForAssetVideoPreprocessQueueToSettle();
      workspace = await invoke('read_project_workspace', {
        projectId: String(detailProjectId),
        templateId: String(templateId),
      });
    }
    await activateDraftProjectWorkspace(
      {
        ...detail,
        projectId: detailProjectId,
        templateId,
      },
      workspace,
    );
    activeTemplateIsNewborn.value = isNewbornTemplate;
    projectTemplateUpdateNoticeVisible.value =
      shouldShowTemplateUpdateNotice;
  } catch (error) {
    if (isProjectWorkspaceMissingError(error)) {
      systemMessage.warning('本地工程已被删除');
    } else {
      systemMessage.error(
        getProjectWorkspaceErrorMessage(error) || '工程打开失败',
      );
    }
  } finally {
    draftOpeningId.value = '';
  }
}

function showFinishedLibrary() {
  if (blockWhileMaterialImporting()) return;
  draftLibraryVisible.value = false;
  resetDraftBatchDelete();
  finishedLibraryVisible.value = true;
  sidebarHidden.value = true;
  activeFavoriteFilter.value = 'all';
  loadFavoriteTemplates();
}

function hideFinishedLibrary() {
  favoriteTemplateUpdateNoticeVisible.value = false;
  favoriteTemplateUpdateItems.value = [];
  goHome();
}

function acknowledgeProjectTemplateUpdateNotice() {
  projectTemplateUpdateNoticeVisible.value = false;
}

function filterFavorites(filterKey) {
  activeFavoriteFilter.value = filterKey;
}

function openFavoriteTemplate(template) {
  finishedLibraryVisible.value = false;
  openTemplatePreview(template);
}

// 从工程库或成片库打开主播放器。
function openPlayerFromLibrary(displayName) {
  sidebarHidden.value = false;
  mainMode.value = 'player';
  timelineCollapsed.value = false;
  currentViewState.value = 'finished';
  activeTemplateName.value = displayName;
  showFinishedControls.value = true;
  selectVideoForTimeline(displayName, '主线叙事');
  resetMainPlayer();
  nextTick(schedulePlayerResize);
}

// 视频导出流程和进度事件处理。
function resetExportProgress() {
  exportProgress.value = 0;
  exportStatus.value = '正在准备导出...';
  exportOutputPath.value = '';
}

function getExportFinishedAudio() {
  if (!exportFinishedAudio) {
    exportFinishedAudio = new Audio(dingAudio);
    exportFinishedAudio.preload = 'auto';
  }

  return exportFinishedAudio;
}

function getExportFinishedAudioContext() {
  if (exportFinishedAudioContext) return exportFinishedAudioContext;

  const AudioContextConstructor =
    window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) return null;

  exportFinishedAudioContext = new AudioContextConstructor();
  return exportFinishedAudioContext;
}

function loadExportFinishedAudioBuffer(audioContext) {
  if (exportFinishedAudioBuffer) {
    return Promise.resolve(exportFinishedAudioBuffer);
  }
  if (exportFinishedAudioBufferLoading) {
    return exportFinishedAudioBufferLoading;
  }

  exportFinishedAudioBufferLoading = fetch(dingAudio)
    .then((response) => response.arrayBuffer())
    .then((arrayBuffer) => audioContext.decodeAudioData(arrayBuffer))
    .then((audioBuffer) => {
      exportFinishedAudioBuffer = audioBuffer;
      return audioBuffer;
    })
    .catch((error) => {
      console.warn('[export] failed to load finish sound:', error);
      return null;
    })
    .finally(() => {
      exportFinishedAudioBufferLoading = null;
    });

  return exportFinishedAudioBufferLoading;
}

function playSilentExportSoundUnlock(audioContext) {
  const silentBuffer = audioContext.createBuffer(1, 1, audioContext.sampleRate);
  const source = audioContext.createBufferSource();
  const gain = audioContext.createGain();
  gain.gain.value = 0;

  source.buffer = silentBuffer;
  source.connect(gain);
  gain.connect(audioContext.destination);
  source.onended = () => {
    source.disconnect();
    gain.disconnect();
  };
  source.start(0);
}

function startExportFinishedSoundKeepAlive(audioContext) {
  if (exportFinishedSoundKeepAlive) return;

  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();
  gain.gain.value = 0;
  oscillator.connect(gain);
  gain.connect(audioContext.destination);
  oscillator.start();

  exportFinishedSoundKeepAlive = { oscillator, gain };
}

function stopExportFinishedSoundKeepAlive() {
  if (!exportFinishedSoundKeepAlive) return;

  const { oscillator, gain } = exportFinishedSoundKeepAlive;
  exportFinishedSoundKeepAlive = null;

  try {
    oscillator.stop();
  } catch (error) {
    console.warn('[export] failed to stop finish sound keep-alive:', error);
  }
  oscillator.disconnect();
  gain.disconnect();
}

function unlockExportFinishedSound({ keepAlive = false } = {}) {
  const audioContext = getExportFinishedAudioContext();
  if (!audioContext) {
    getExportFinishedAudio().load();
    return;
  }

  if (audioContext.state === 'suspended') {
    audioContext.resume().catch((error) => {
      console.warn('[export] failed to unlock finish sound:', error);
    });
  }
  playSilentExportSoundUnlock(audioContext);
  if (keepAlive) {
    startExportFinishedSoundKeepAlive(audioContext);
  }
  loadExportFinishedAudioBuffer(audioContext);
}

function playExportFinishedSound() {
  const audioContext = getExportFinishedAudioContext();
  if (audioContext) {
    const playBufferedSound = async () => {
      if (audioContext.state === 'suspended') {
        await audioContext.resume();
      }

      const audioBuffer = await loadExportFinishedAudioBuffer(audioContext);
      if (!audioBuffer) return false;

      const source = audioContext.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(audioContext.destination);
      source.start(0);
      return true;
    };

    playBufferedSound()
      .then((played) => {
        if (!played) {
          getExportFinishedAudio()
            .play()
            .catch((fallbackError) => {
              console.warn(
                '[export] failed to play finish sound fallback:',
                fallbackError,
              );
            });
        }
      })
      .catch((error) => {
        console.warn('[export] failed to play finish sound:', error);
        getExportFinishedAudio()
          .play()
          .catch((fallbackError) => {
            console.warn(
              '[export] failed to play finish sound fallback:',
              fallbackError,
            );
          });
      });
    return;
  }

  const audio = getExportFinishedAudio();
  audio.pause();
  audio.currentTime = 0;
  audio.volume = 1;
  audio.play().catch((error) => {
    console.warn('[export] failed to play finish sound:', error);
  });
}

function markProjectExportRecorded() {
  activeProjectExported.value = true;
}

function syncStoredCreditBalance(creditBalance) {
  if (creditBalance === undefined || creditBalance === null) return;

  const userInfo = getStoredUserInfo();
  const nextUserInfo = { ...userInfo, creditBalance };

  for (const key of ['user', 'profile', 'sysUser']) {
    if (userInfo[key] && typeof userInfo[key] === 'object') {
      nextUserInfo[key] = { ...userInfo[key], creditBalance };
    }
  }

  localStorage.setItem('userInfo', JSON.stringify(nextUserInfo));
  userInfoRevision.value += 1;
}

async function ensureProjectExportRecorded(exportPath, fingerprints) {
  const projectId = activeBackendProjectId.value;
  if (!projectId) {
    systemMessage.error('工程 ID 不存在，无法导出');
    return false;
  }

  const response = await recordProjectExport({
    exportPath,
    projectId: normalizeBackendId(projectId),
    fingerprints,
  });

  if (response?.code !== undefined && Number(response.code) !== 0) {
    throw new Error(response?.msg || '导出记录失败');
  }

  const payload = getResponsePayload(response) || {};

  if (Number(payload.result) !== 0) {
    systemMessage.error(payload.resultDesc || response?.msg || '无法导出');
    return false;
  }

  syncStoredCreditBalance(payload.creditBalance);
  markProjectExportRecorded();
  return true;
}

function waitForExportCover(delay = 300) {
  return new Promise((resolve) => window.setTimeout(resolve, delay));
}

function normalizeProjectCoverBytes(value) {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }

  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }

  if (Array.isArray(value)) {
    return new Uint8Array(value);
  }

  return null;
}

async function readGeneratedProjectCover() {
  await waitForExportCover();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      console.log('[export] reading generated cover:', {
        attempt: attempt + 1,
        projectDir: activeProjectDir.value,
      });

      const response = await invoke('read_project_cover', {
        projectDir: activeProjectDir.value,
      });
      const coverBytes = normalizeProjectCoverBytes(response);

      if (coverBytes?.byteLength) {
        console.log('[export] generated cover read success:', {
          attempt: attempt + 1,
          bytes: coverBytes.byteLength,
        });
        return coverBytes;
      }

      console.warn('[export] generated cover is empty or invalid:', {
        attempt: attempt + 1,
        responseType: Object.prototype.toString.call(response),
      });
    } catch (error) {
      console.warn(
        `[export] failed to read generated cover (attempt ${attempt + 1}):`,
        error,
      );
    }

    if (attempt === 0) {
      await waitForExportCover();
    }
  }

  return null;
}

async function uploadGeneratedProjectCover() {
  const projectId = activeBackendProjectId.value;
  if (!projectId || !activeProjectDir.value) {
    console.warn('[export] cover upload skipped because project is missing:', {
      projectId,
      projectDir: activeProjectDir.value,
    });
    return;
  }

  const coverBytes = await readGeneratedProjectCover();
  if (!coverBytes) {
    console.warn('[export] cover upload skipped because cover was not read');
    return;
  }

  const formData = new FormData();
  formData.append('projectId', String(normalizeBackendId(projectId)));
  formData.append(
    'file',
    new Blob([coverBytes], { type: 'image/png' }),
    'title.png',
  );

  try {
    console.log('[export] uploading project cover:', {
      projectId,
      bytes: coverBytes.byteLength,
    });
    const response = await uploadProjectCover(formData);
    if (response?.code !== undefined && Number(response.code) !== 0) {
      console.warn('[export] cover upload rejected:', response);
      return;
    }

    console.log('[export] cover upload success');
  } catch (error) {
    console.warn('[export] cover upload failed:', error);
  }
}

async function showExportConfirmation() {
  console.log('[export] export button clicked');
  stopNarrationTrackPlayback();
  void unlockExportFinishedSound();
  if (blockWhileMaterialImporting()) return;
  if (
    exportRunning.value ||
    exportPreparing.value ||
    assetVideoPreprocessBusy.value ||
    templateAssetDownloadRunning.value ||
    templateAssetPreflightRunning.value
  ) return;
  if (!canExport.value) {
    console.warn(
      '[export] export disabled because editing project is not ready',
    );
    systemMessage.error('请先开始编辑');
    return;
  }
  if (!activeProjectDir.value) {
    console.warn('[export] missing activeProjectDir');
    systemMessage.error('请先开始编辑');
    return;
  }
  if (!activeTemplateLocalInfo.value?.templateFilePath) {
    console.warn('[export] missing templateFilePath');
    systemMessage.error('模板文件不存在');
    return;
  }
  await prepareDefaultTemplateAction('export');
}

async function continueExportConfirmation() {
  await prepareDefaultTemplateAction('export');
}

function cancelDefaultTemplateExport() {
  defaultTemplateExportConfirmVisible.value = false;
  pendingDefaultTemplateAction.value = '';
  pendingDefaultTemplateTasks.value = [];
}

async function confirmDefaultTemplateExport() {
  void unlockExportFinishedSound();
  const action = pendingDefaultTemplateAction.value || 'export';
  const tasks = pendingDefaultTemplateTasks.value;
  defaultTemplateExportConfirmVisible.value = false;
  pendingDefaultTemplateAction.value = '';
  pendingDefaultTemplateTasks.value = [];
  if (tasks.length > 0) {
    const downloaded = await runTemplateAssetDownloads(
      tasks,
      action === 'preview' ? '整片预览所需资源' : '导出所需资源',
    );
    if (!downloaded) return;
  }
  await continueDefaultTemplateAction(action);
}

function getDefaultExportFileName() {
  const source = String(
    activeTemplateName.value || previewTitle.value || 'aicut-output',
  ).trim();
  const sanitized = source
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .replace(/\.mp4$/i, '')
    .slice(0, 120);
  return `${sanitized || 'aicut-output'}.mp4`;
}

function ensureMp4ExportPath(filePath) {
  const normalized = String(filePath || '').trim();
  if (!normalized || /\.mp4$/i.test(normalized)) return normalized;
  const lastSeparator = Math.max(
    normalized.lastIndexOf('/'),
    normalized.lastIndexOf('\\'),
  );
  const extensionIndex = normalized.lastIndexOf('.');
  if (extensionIndex > lastSeparator) {
    return `${normalized.slice(0, extensionIndex)}.mp4`;
  }
  return `${normalized}.mp4`;
}

function useDefaultExportVideoOptions(errorMessage = '') {
  exportVideoResolutionOptions.value = [DEFAULT_VIDEO_EXPORT_OPTION];
  selectedExportResolutionCode.value = DEFAULT_VIDEO_EXPORT_OPTION.code;
  selectedExportBitrateKey.value = DEFAULT_VIDEO_EXPORT_OPTION.bitrates[0].key;
  exportVideoOptionsDisabled.value = true;
  exportVideoOptionsError.value = errorMessage;
}

async function loadExportVideoOptions() {
  exportVideoOptionsLoading.value = true;
  useDefaultExportVideoOptions();
  try {
    const parsed = parseVideoExportDictionary(await getVideoBitrateOptions());
    exportVideoResolutionOptions.value = parsed.options;
    selectedExportResolutionCode.value = parsed.defaultResolution.code;
    selectedExportBitrateKey.value = parsed.defaultBitrate.key;
    exportVideoOptionsDisabled.value = false;
    exportVideoOptionsError.value = '';
  } catch (error) {
    console.warn('[export] video options unavailable, using 1080P/8Mbps:', error);
    useDefaultExportVideoOptions('参数接口加载失败，已使用默认的 1080P / 8Mbps');
  } finally {
    exportVideoOptionsLoading.value = false;
  }
}

function handleExportResolutionChange() {
  selectedExportBitrateKey.value = exportVideoBitrateOptions.value[0]?.key || '';
}

function getSelectedExportVideoSettings() {
  const resolution = orientVideoExportResolution(
    selectedExportResolutionOption.value?.resolution,
    activeTemplateResolution.value,
  );
  const videoBitrate = Number(selectedExportBitrateOption.value?.bps);
  if (!resolution || !Number.isSafeInteger(videoBitrate) || videoBitrate <= 0) {
    throw new Error('请选择有效的导出分辨率和码率');
  }
  return { resolution, videoBitrate };
}

async function selectExportFile() {
  if (exportPreparing.value) return;
  exportPreparing.value = true;
  if (exportInterval) clearInterval(exportInterval);
  resetExportProgress();
  exportPreparedMediaProgress = 0;
  exportSelectedPath.value = '';
  exportFingerprints.value = null;
  exportNeedDeduct.value = false;
  exportPreviewCredit.value = 0;

  try {
    await loadExportVideoOptions();
    console.log('[export] ensuring default output directory');
    const defaultDir = await invoke('ensure_default_output_dir');
    const defaultPath = await join(defaultDir, getDefaultExportFileName());
    console.log('[export] default output path:', defaultPath);
    console.log('[export] opening save dialog');
    const selected = await saveDialog({
      title: '导出视频',
      defaultPath,
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }],
      canCreateDirectories: true,
    });

    if (!selected) {
      console.log('[export] output file selection cancelled');
      return;
    }

    const outputPath = ensureMp4ExportPath(selected);
    const projectId = activeBackendProjectId.value;
    const projectDir = activeProjectDir.value;
    if (!projectId || !projectDir) {
      throw new Error('当前工程信息不完整，无法导出');
    }

    exportSelectedPath.value = outputPath;
    exportSelectedDir.value = await dirname(outputPath);
    exportState.value = 'progress';
    exportStatus.value = '正在检查工程音视频...';
    exportModalVisible.value = true;

    await processCurrentDirtyAssetVideoBeforeCompose();
    const preparationId = `project-media-export-${Date.now()}`;
    const mediaPreparation = await prepareCurrentProjectMedia({
      progressId: preparationId,
      onProgress: (payload) => {
        const mediaProgress = Math.max(
          0,
          Math.min(100, Number(payload.progress) || 0),
        );
        exportProgress.value = Math.round(
          mediaProgress * (PROJECT_MEDIA_PREPARATION_PROGRESS_SIZE / 100),
        );
        exportStatus.value = payload.status || '正在下载工程音视频...';
      },
    });
    exportPreparedMediaProgress =
      mediaPreparation.downloadedCount > 0
        ? PROJECT_MEDIA_PREPARATION_PROGRESS_SIZE
        : 0;
    exportProgress.value = exportPreparedMediaProgress;
    exportStatus.value = '正在获取导出信息...';
    const projectSynced = await ensureProjectTemplateSyncedForExport();
    if (!projectSynced) {
      throw new Error('工程信息同步失败，请稍后重试导出');
    }
    const fingerprints = await invoke('get_project_asset_fingerprints', {
      projectDir,
    });
    if (
      projectId !== activeBackendProjectId.value ||
      projectDir !== activeProjectDir.value
    ) {
      return;
    }
    if (!Array.isArray(fingerprints)) {
      throw new Error('素材指纹生成失败');
    }
    const response = await previewProjectExport({
      projectId: normalizeBackendId(projectId),
      fingerprints,
    });
    if (
      projectId !== activeBackendProjectId.value ||
      projectDir !== activeProjectDir.value
    ) {
      return;
    }
    if (response?.code !== undefined && Number(response.code) !== 0) {
      throw new Error(response?.msg || '导出费用预览失败');
    }
    const preview = getResponsePayload(response) || {};
    if (typeof preview.needDeduct !== 'boolean') {
      throw new Error('导出费用预览缺少扣费信息');
    }
    const exportCredit = Number(preview.exportCredit);
    if (
      preview.needDeduct &&
      (!Number.isFinite(exportCredit) || exportCredit < 0)
    ) {
      throw new Error('导出费用预览缺少有效积分');
    }

    exportFingerprints.value = fingerprints;
    exportNeedDeduct.value = preview.needDeduct;
    exportPreviewCredit.value = Number.isFinite(exportCredit) ? exportCredit : 0;
    console.log('[export] selected output file:', outputPath);
    exportState.value = 'confirm';
    exportModalVisible.value = true;
  } catch (error) {
    console.error('[export] failed to select output file:', error);
    if (exportModalVisible.value && exportState.value === 'progress') {
      exportStatus.value = error?.message || '准备导出失败';
    }
    systemMessage.error(error?.message || '准备导出失败');
  } finally {
    exportPreparing.value = false;
  }
}

async function openExportDirectory() {
  const outputPath = exportOutputPath.value;
  const outputDir = exportSelectedDir.value;

  console.log('[export] open export directory clicked', {
    outputPath,
    outputDir,
  });

  try {
    if (outputPath) {
      await revealItemInDir(outputPath);
      console.log('[export] reveal output file success:', outputPath);
      return;
    }

    if (outputDir) {
      await openPath(outputDir);
      console.log('[export] open output directory success:', outputDir);
      return;
    }

    systemMessage.error('导出目录不存在');
  } catch (error) {
    console.error('[export] open export directory failed:', error);

    if (outputDir) {
      try {
        await openPath(outputDir);
        console.log(
          '[export] fallback open output directory success:',
          outputDir,
        );
        return;
      } catch (fallbackError) {
        console.error(
          '[export] fallback open output directory failed:',
          fallbackError,
        );
      }
    }

    systemMessage.error(error?.message || '打开导出目录失败');
  }
}

function closeExportModal() {
  if (exportRunning.value || exportPreparing.value) {
    systemMessage.info(exportRunning.value ? '导出进行中，请稍候' : '正在准备导出，请稍候');
    return;
  }

  exportModalVisible.value = false;
  exportFingerprints.value = null;
  exportNeedDeduct.value = false;
  exportPreviewCredit.value = 0;
  exportPreparedMediaProgress = 0;
  if (exportInterval) {
    clearInterval(exportInterval);
    exportInterval = null;
  }
  resetExportProgress();
}

async function startExportProgress() {
  console.log('[export] confirm export clicked');
  void unlockExportFinishedSound({ keepAlive: true });
  if (exportRunning.value) return;
  refreshInvalidDurationVideoState();
  if (!exportSelectedPath.value) {
    systemMessage.error('请先选择导出文件');
    return;
  }
  if (!Array.isArray(exportFingerprints.value)) {
    systemMessage.error('导出信息已失效，请重新选择导出文件');
    return;
  }
  let outputSettings;
  try {
    outputSettings = getSelectedExportVideoSettings();
  } catch (error) {
    systemMessage.error(error?.message || '请选择有效的导出参数');
    return;
  }
  const projectDir = activeProjectDir.value;
  if (!projectDir) {
    systemMessage.error('当前工程目录不存在，无法保存导出参数');
    return;
  }

  exportRunning.value = true;
  exportState.value = 'progress';
  resetExportProgress();
  exportProgress.value = exportPreparedMediaProgress;
  exportStatus.value = '正在检查素材预处理状态...';

  const exportId = `composer-export-${Date.now()}`;
  let unlistenProgress = null;

  try {
    exportStatus.value = '正在保存导出参数...';
    const updatedProjectFileXml = await invoke('update_project_output_settings', {
      projectDir,
      resolution: outputSettings.resolution,
      videoBitrate: outputSettings.videoBitrate,
    });
    if (projectDir !== activeProjectDir.value) return;
    activeProjectFileXmlContent.value = String(updatedProjectFileXml || '');

    console.log('[export] preprocessing materials before compose');
    await ensureActiveProjectLutsReady();
    const preprocessResult = await ensureAllMaterialVideosPreprocessed(
      ({ current, total, progress }) => {
        exportProgress.value = Math.round(
          exportPreparedMediaProgress +
            Math.min(1, Math.max(0, Number(progress) || 0)) * 10,
        );
        exportStatus.value = `正在预处理素材（${current}/${total}）`;
      },
    );
    const hasPreprocessing = preprocessResult.generatedCount > 0;
    const composerStartProgress =
      exportPreparedMediaProgress + (hasPreprocessing ? 10 : 0);
    exportProgress.value = composerStartProgress;
    exportStatus.value = '正在准备导出...';

    console.log('[export] recording project export before compose');
    const exportAllowed = await ensureProjectExportRecorded(
      exportSelectedPath.value,
      exportFingerprints.value,
    );
    if (!exportAllowed) {
      exportStatus.value = '导出请求未通过';
      return;
    }

    console.log('[export] listening composer progress:', exportId);
    unlistenProgress = await listen('composer-export-progress', (event) => {
      const payload = event.payload || {};
      if (payload.exportId !== exportId) return;

      console.log('[export] progress event:', payload);
      const composerProgress = Math.max(
        0,
        Math.min(100, Number(payload.progress) || 0),
      );
      exportProgress.value = Math.round(
        composerStartProgress +
          composerProgress * ((100 - composerStartProgress) / 100),
      );
      exportStatus.value = payload.status || exportStatus.value;
    });

    console.log('[export] invoking compose_project_video', {
      exportId,
      templatePath: activeTemplateLocalInfo.value.templateFilePath,
      projectDir: activeProjectDir.value,
      outputPath: exportSelectedPath.value,
    });
    const result = await invoke('compose_project_video', {
      templatePath: activeTemplateLocalInfo.value.templateFilePath,
      projectDir: activeProjectDir.value,
      outputPath: exportSelectedPath.value,
      exportId,
    });

    exportProgress.value = 100;
    exportStatus.value = '导出完成！';
    exportOutputPath.value = result?.outputPath || '';
    console.log('[export] compose success:', result);
    await uploadGeneratedProjectCover();
    playExportFinishedSound();
    systemMessage.success('视频导出完成');
  } catch (error) {
    exportStatus.value = error?.message || '导出失败';
    console.error('[export] compose failed:', error);
    systemMessage.error(error?.message || '视频导出失败');
  } finally {
    exportRunning.value = false;
    stopExportFinishedSoundKeepAlive();
    if (unlistenProgress) {
      console.log('[export] removing progress listener:', exportId);
      unlistenProgress();
    }
  }
}

// 主播放器和模板预览播放器的控制逻辑。
function formatPlayerTime(value) {
  if (!Number.isFinite(value)) return '00:00';
  const minutes = Math.floor(value / 60)
    .toString()
    .padStart(2, '0');
  const seconds = Math.floor(value % 60)
    .toString()
    .padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function formatTimelineSecondValue(value, maxDecimals = 3) {
  const normalized = Math.max(
    0,
    Math.round((Number(value) || 0) * 1000) / 1000,
  );
  return Number(normalized.toFixed(maxDecimals)).toString();
}

function formatTimelineTick(value) {
  if (!Number.isFinite(value)) return '0s';
  const seconds = Math.max(0, Number(value) || 0);

  if (seconds < 60) {
    return `${formatTimelineSecondValue(seconds)}s`;
  }

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds - minutes * 60;
  const remainingText = formatTimelineSecondValue(remainingSeconds);
  return `${minutes}:${remainingSeconds < 10 ? '0' : ''}${remainingText}`;
}

function formatTimelineRulerTick(value) {
  const majorStep = timelineRulerScale.value.majorStep;
  const decimals =
    majorStep >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(majorStep)));
  const seconds = Math.max(0, Number(value.toFixed(decimals)));

  if (seconds < 60) {
    return `${formatTimelineSecondValue(seconds, decimals)}s`;
  }

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Number((seconds % 60).toFixed(decimals));
  const remainingText = formatTimelineSecondValue(remainingSeconds, decimals);
  return `${minutes}:${remainingSeconds < 10 ? '0' : ''}${remainingText}`;
}

function updatePlayerControls() {
  const video = mainVideoRef.value;
  if (!video) return;

  const duration = video.duration || 0;
  playerProgress.value = duration
    ? Math.max(0, Math.min(100, (video.currentTime / duration) * 100))
    : 0;
  playerCurrentTime.value = Number.isFinite(video.currentTime)
    ? Math.max(0, video.currentTime)
    : 0;
  if (!timelinePreviewSeeking.value) {
    timelinePlayheadTime.value = playerCurrentTime.value;
  }
  playerTimeLabel.value = `${formatPlayerTime(video.currentTime)} / ${formatPlayerTime(duration)}`;
  playerPaused.value = video.paused;
  playerMuted.value = video.muted || video.volume === 0;
  playerSpeed.value = video.playbackRate;
}

function resetMainPlayer(targetTime = 0, options = {}) {
  const video = mainVideoRef.value;
  if (!video) return;
  const preservePreviewSeeking = Boolean(options.preservePreviewSeeking);
  if (!preservePreviewSeeking) {
    timelinePreviewSeeking.value = false;
    pendingMainVideoSeekTime = null;
  }
  video.pause();
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const nextTime = Math.max(
    0,
    duration ? Math.min(duration, targetTime) : targetTime,
  );
  try {
    video.currentTime = nextTime;
  } catch {
    // macOS WKWebView may reject seek before metadata is ready.
  }
  updatePlayerControls();
  if (preservePreviewSeeking) {
    timelinePlayheadTime.value = nextTime;
    playerCurrentTime.value = nextTime;
  }
}

function togglePlayerPlayback() {
  const video = mainVideoRef.value;
  if (!video) return;
  videoTransformerRef.value?.pause?.();
  timelinePreviewSeeking.value = false;
  if (video.paused) {
    stopNarrationTrackPlayback();
    video.play().catch(updatePlayerControls);
  } else {
    video.pause();
  }
  updatePlayerControls();
}

function seekPlayerBy(seconds) {
  const video = mainVideoRef.value;
  if (!video) return;
  timelinePreviewSeeking.value = false;
  const duration = video.duration || 0;
  video.currentTime = Math.max(
    0,
    Math.min(duration, video.currentTime + seconds),
  );
  updatePlayerControls();
}

function seekPlayerTo(event) {
  const video = mainVideoRef.value;
  if (!video || !video.duration) return;
  timelinePreviewSeeking.value = false;
  const rect = event.currentTarget.getBoundingClientRect();
  const ratio = (event.clientX - rect.left) / rect.width;
  video.currentTime = Math.max(
    0,
    Math.min(video.duration, ratio * video.duration),
  );
  updatePlayerControls();
}

function cyclePlayerSpeed() {
  const video = mainVideoRef.value;
  if (!video) return;
  const speeds = [0.5, 1, 1.25, 1.5, 2];
  const currentIndex = speeds.indexOf(video.playbackRate);
  video.playbackRate = speeds[(currentIndex + 1) % speeds.length];
  updatePlayerControls();
}

function togglePlayerMute() {
  const video = mainVideoRef.value;
  if (!video) return;
  video.muted = !video.muted;
  updatePlayerControls();
}

function resetModalPreviewVideo() {
  modalPreviewVideoSize.value = null;
  const video = modalVideoRef.value;
  if (!video) return;
  video.pause();
  video.currentTime = 0;
  video.playbackRate = modalPlaybackRate.value;
  modalPaused.value = true;
  modalProgress.value = 0;
}

function updateModalPreviewControls() {
  const video = modalVideoRef.value;
  if (!video) return;

  const duration = video.duration || 0;
  modalProgress.value = duration
    ? Math.min(100, Math.max(0, (video.currentTime / duration) * 100))
    : 0;
  modalPaused.value = video.paused;
}

function waitForModalVideoMetadata(video) {
  if (!video || video.readyState >= 1) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      cleanup();
      reject(new Error('模板预览视频加载超时'));
    }, 15000);
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      video.removeEventListener('loadedmetadata', handleLoadedMetadata);
      video.removeEventListener('error', handleError);
    };
    const handleLoadedMetadata = () => {
      cleanup();
      resolve();
    };
    const handleError = () => {
      cleanup();
      reject(new Error('模板预览视频加载失败'));
    };

    video.addEventListener('loadedmetadata', handleLoadedMetadata, {
      once: true,
    });
    video.addEventListener('error', handleError, { once: true });
  });
}

async function toggleModalPreviewPlayback() {
  let video = modalVideoRef.value;
  if (!video) return;
  if (video.paused) {
    stopNarrationTrackPlayback();
    if (usesOnlineTemplateDemo(activeTemplateLocalInfo.value)) {
      try {
        const ready = await refreshActiveTemplateDemoSource(
          activeTemplateId.value,
          activeTemplateLocalInfo.value,
          { preserveTime: true },
        );
        if (!ready) return;
        video = modalVideoRef.value;
        if (!video) return;
        await waitForModalVideoMetadata(video);
      } catch (error) {
        console.error('[template-preview] demo URL refresh failed:', error);
        systemMessage.error(error?.message || '模板预览视频地址刷新失败');
        return;
      }
    }
    video.play().catch(() => {
      modalPaused.value = true;
    });
  } else {
    video.pause();
  }
  updateModalPreviewControls();
}

async function handleModalVideoError() {
  if (
    !usesOnlineTemplateDemo(activeTemplateLocalInfo.value) ||
    activeTemplateDemoErrorRetryCount >= 1
  ) {
    return;
  }

  activeTemplateDemoErrorRetryCount += 1;
  try {
    await refreshActiveTemplateDemoSource(
      activeTemplateId.value,
      activeTemplateLocalInfo.value,
      { force: true, preserveTime: true },
    );
  } catch (error) {
    console.error('[template-preview] demo URL recovery failed:', error);
    systemMessage.error(error?.message || '模板预览视频加载失败，请重试');
  }
}

async function handleTransformerSourceRefreshRequest() {
  await refreshSelectedOnlineAssetSource({ autoplay: true });
}

function handleTransformerError(message) {
  if (
    selectedVideoOnlineOnly.value &&
    !findTemplateVideoByKey(selectedVideoKey.value)?.generatedInterview &&
    !onlineAssetErrorRetries.has(selectedVideoKey.value)
  ) {
    onlineAssetErrorRetries.add(selectedVideoKey.value);
    void refreshSelectedOnlineAssetSource();
    return;
  }
  systemMessage.error(message);
}

function isSupportedTemplateVideoFile(fileName) {
  return /\.(mp4|mov|m4v|avi|mkv|webm|wav|mp3|m4a|aac|flac|ogg)$/i.test(String(fileName || ''));
}

function isTemplateAudioFile(fileName) {
  return /\.(wav|mp3|m4a|aac|flac|ogg)$/i.test(String(fileName || ''));
}

function getTemplateAssetRemoteInfo(fileName) {
  const normalizedFileName = getFileNameFromPath(fileName);
  const templateBucket = String(
    activeTemplateLocalInfo.value?.templateBucket ||
      getStoredUploadBucket('template-bucket'),
  ).trim();
  if (!templateBucket || !activeTemplateId.value || !normalizedFileName) {
    return null;
  }
  return {
    fileName: normalizedFileName,
    objectPath: getTemplateBosObjectPath(
      templateBucket,
      activeTemplateId.value,
      normalizedFileName,
    ),
  };
}

async function markTemplateAssetDownloaded(fileName, localPath) {
  const normalizedName = String(fileName || '').toLowerCase();
  const source = convertFileSrc(localPath);
  const metadata = await getVideoMetadata(source);
  const downloadedAssetIds = [];

  for (const segment of importSegments.value) {
    for (const video of segment.videos) {
      if (String(video.remoteFileName || '').toLowerCase() !== normalizedName) {
        continue;
      }
      video.source = source;
      video.localPath = localPath;
      video.duration = metadata.duration;
      video.durationSeconds = metadata.durationSeconds;
      video.missing = false;
      video.onlineOnly = false;
      video.expiresAt = 0;
      video.downloadLoading = false;
      if (video.assetId) downloadedAssetIds.push(String(video.assetId));
      if (video.assetId && metadata.durationSeconds > 0) {
        await initializeVideoDefaultOffset(video);
      }
    }
  }

  if (activeTemplateLocalInfo.value && downloadedAssetIds.length > 0) {
    const existingAssetIds = new Set(
      activeTemplateLocalInfo.value.existingAssetIds || [],
    );
    downloadedAssetIds.forEach((assetId) => existingAssetIds.add(assetId));
    activeTemplateLocalInfo.value = {
      ...activeTemplateLocalInfo.value,
      existingAssetIds: [...existingAssetIds],
    };
  }

  const selectedVideo = findTemplateVideoByKey(selectedVideoKey.value);
  if (
    selectedVideo &&
    String(selectedVideo.remoteFileName || '').toLowerCase() === normalizedName
  ) {
    const duration = Math.max(1, Number(metadata.durationSeconds) || 1);
    const selectionDuration = Math.min(
      duration,
      getTimelineSelectionDuration(selectedVideo, duration),
    );
    const cachedState = getVideoTimelineState(selectedVideo.id || selectedVideo.name);
    const centeredStartTime = Math.max(0, (duration - selectionDuration) / 2);
    const persistedOffset = getPersistedAssetOffsetSeconds(selectedVideo.assetId);
    timeline.totalDuration = duration;
    timeline.selectedDuration = selectionDuration;
    timeline.startTime = clampTimelineStart(
      resolvePreviewStartSeconds(
        selectedVideo.assetId,
        cachedState?.startTime,
        persistedOffset !== null ? persistedOffset : centeredStartTime,
      ),
    );
    videoTimelineStateCache[selectedVideo.id || selectedVideo.name] = {
      startTime: timeline.startTime,
    };
    syncPlayheadToTimelineStart();
    playerCurrentTime.value = timelinePlayheadTime.value;
    playerProgress.value = duration
      ? (timelinePlayheadTime.value / duration) * 100
      : 0;
    pendingMainVideoSeekTime = timelinePlayheadTime.value;
    timelinePreviewSeeking.value = true;
    selectedVideoOnlineOnly.value = false;
    selectedVideoSourceExpiresAt.value = 0;
    selectedVideoDownloadLoading.value = false;
    selectedVideoPath.value = localPath;
    selectedVideoDuration.value = metadata.duration;
    selectedVideoSource.value = source;
  }
}

function collectTemplateVideoFileNames() {
  const fileNames = new Map();
  for (const segment of importSegments.value) {
    for (const video of segment.videos) {
      if (!video?.onlineOnly || !video.remoteFileName) continue;
      fileNames.set(video.remoteFileName.toLowerCase(), video.remoteFileName);
    }
  }

  const xmlContent = getActiveTemplateXmlContent();
  if (xmlContent) {
    const xml = new DOMParser().parseFromString(xmlContent, 'text/xml');
    if (!xml.querySelector('parsererror')) {
      // 只补下载模板自有素材目录里的音频（如 audio-bg 背景音乐），
      // 避免把工程里的录音等本地文件误当成模板资源去 BOS 拉取
      const templateAssetsDir = String(activeTemplateLocalInfo.value?.assetsDir || '')
        .replace(/\\/g, '/')
        .replace(/\/+$/, '')
        .toLowerCase();
      Array.from(xml.querySelectorAll('filepath')).forEach((element) => {
        const rawPath = String(element.textContent || '').trim();
        const fileName = getFileNameFromPath(rawPath);
        const normalizedPath = rawPath.replace(/\\/g, '/').toLowerCase();
        const belongsToTemplateAssets = normalizedPath.includes('template/assets/')
          || Boolean(templateAssetsDir && normalizedPath.startsWith(`${templateAssetsDir}/`));
        if (
          rawPath &&
          !/^(?:https?:|file:|asset:)/i.test(rawPath) &&
          isSupportedTemplateVideoFile(fileName) &&
          (!isTemplateAudioFile(fileName) || belongsToTemplateAssets)
        ) {
          fileNames.set(fileName.toLowerCase(), fileName);
        }
      });
    }
  }
  return [...fileNames.values()];
}

async function collectMissingTemplateVideoTasks() {
  if (
    !supportsTemplateOnlineFallback(activeTemplateLocalInfo.value) ||
    !activeTemplateId.value
  ) {
    return [];
  }

  const fileNames = collectTemplateVideoFileNames();
  if (fileNames.length === 0) return [];
  const statuses = await invoke('inspect_template_video_files', {
    templateId: activeTemplateId.value,
    fileNames,
  });
  const tasks = [];
  for (const status of statuses || []) {
    if (status.exists) {
      await markTemplateAssetDownloaded(status.fileName, status.localPath);
      continue;
    }
    const remote = getTemplateAssetRemoteInfo(status.fileName);
    if (remote) tasks.push(remote);
  }
  return tasks;
}

async function invokeTemplateAssetDownload(task, downloadId) {
  let lastError = null;
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      if (
        templateDownloadCancelRequested.value ||
        canceledTemplateDownloadIds.has(downloadId)
      ) {
        throw new Error('Download canceled');
      }
      const entry = await getTemplateOnlineUrl(task.objectPath, {
        force: attempt > 0,
      });
      if (
        templateDownloadCancelRequested.value ||
        canceledTemplateDownloadIds.has(downloadId)
      ) {
        throw new Error('Download canceled');
      }
      return await invoke('download_template_asset', {
        templateId: activeTemplateId.value,
        fileName: task.fileName,
        objectPath: task.objectPath,
        downloadUrl: entry.url,
        downloadId,
      });
    } catch (error) {
      lastError = error;
      if (
        attempt < maxAttempts - 1 &&
        isTransientTemplateAssetDownloadError(error)
      ) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, 800 * (attempt + 1)),
        );
        continue;
      }
      throw error;
    }
  }
  throw lastError || new Error('模板视频下载失败');
}

async function runTemplateAssetDownloads(tasks, title = '') {
  const uniqueTasks = [...new Map(
    (tasks || []).map((task) => [task.objectPath, task]),
  ).values()];
  if (uniqueTasks.length === 0) return true;
  if (templateAssetDownloadRunning.value) return false;

  const downloadId = `template-assets-${activeTemplateId.value}-${Date.now()}`;
  templateAssetDownloadRunning.value = true;
  templateDownloadCanceling.value = false;
  templateDownloadCancelRequested.value = false;
  templateDownloadTitle.value = title || activeTemplateName.value;
  templateDownloadStatus.value = '正在准备下载模板视频...';
  templateDownloadProgress.value = 0;
  templateDownloadDownloadedBytes.value = 0;
  templateDownloadTotalBytes.value = 0;
  templateDownloadVisible.value = true;
  activeDownloadId.value = downloadId;
  let unlistenProgress = null;
  let activeTaskIndex = 0;

  try {
    unlistenProgress = await listen('template-download-progress', (event) => {
      const payload = event.payload || {};
      if (payload.downloadId !== downloadId) return;
      const currentProgress = Number(payload.progress) || 0;
      templateDownloadDownloadedBytes.value = Number(payload.downloadedBytes) || 0;
      templateDownloadTotalBytes.value = Number(payload.totalBytes) || 0;
      templateDownloadStatus.value = payload.status || templateDownloadStatus.value;
      templateDownloadProgress.value = Math.round(
        ((activeTaskIndex + currentProgress / 100) / uniqueTasks.length) * 100,
      );
    });

    for (let index = 0; index < uniqueTasks.length; index += 1) {
      activeTaskIndex = index;
      if (
        templateDownloadCancelRequested.value ||
        canceledTemplateDownloadIds.has(downloadId)
      ) {
        throw new Error('Download canceled');
      }
      const task = uniqueTasks[index];
      const matchingVideos = importSegments.value.flatMap((segment) =>
        segment.videos.filter(
          (video) =>
            String(video.remoteFileName || '').toLowerCase() ===
            task.fileName.toLowerCase(),
        ),
      );
      matchingVideos.forEach((video) => {
        video.downloadLoading = true;
      });
      if (selectedVideoKey.value && matchingVideos.some(
        (video) => (video.id || video.name) === selectedVideoKey.value,
      )) {
        selectedVideoDownloadLoading.value = true;
      }
      templateDownloadStatus.value = `正在下载 ${task.fileName}（${index + 1}/${uniqueTasks.length}）`;
      templateDownloadProgress.value = Math.round(
        (index / uniqueTasks.length) * 100,
      );
      try {
        const result = await invokeTemplateAssetDownload(task, downloadId);
        await markTemplateAssetDownloaded(result.fileName, result.localPath);
      } finally {
        matchingVideos.forEach((video) => {
          video.downloadLoading = false;
        });
      }
      templateDownloadProgress.value = Math.round(
        ((index + 1) / uniqueTasks.length) * 100,
      );
    }
    return true;
  } catch (error) {
    const message = error?.message || String(error || '');
    if (!/canceled|取消/i.test(message)) {
      systemMessage.error(message || '模板视频下载失败');
    }
    return false;
  } finally {
    unlistenProgress?.();
    canceledTemplateDownloadIds.delete(downloadId);
    if (activeDownloadId.value === downloadId) {
      activeDownloadId.value = '';
      templateDownloadVisible.value = false;
      templateDownloadCanceling.value = false;
      templateDownloadCancelRequested.value = false;
      templateDownloadStatus.value = '';
      templateDownloadProgress.value = 0;
      templateDownloadDownloadedBytes.value = 0;
      templateDownloadTotalBytes.value = 0;
    }
    selectedVideoDownloadLoading.value = false;
    templateAssetDownloadRunning.value = false;
  }
}

async function downloadSelectedOnlineVideo() {
  const video = findTemplateVideoByKey(selectedVideoKey.value);
  if (!video?.onlineOnly || video.downloadLoading) return;
  if (video.generatedInterview) {
    const projectDir = activeProjectDir.value;
    const projectId = activeBackendProjectId.value;
    video.downloadLoading = true;
    selectedVideoDownloadLoading.value = true;
    try {
      await queueInterviewMediaWrite(projectDir, () => {
        if (projectDir !== activeProjectDir.value || projectId !== activeBackendProjectId.value) {
          const error = new Error('采访工程已切换');
          error.name = 'AbortError';
          throw error;
        }
      }, () => invoke('download_project_interview_video', { projectDir, assetId: video.assetId }));
    } catch (error) {
      if (error?.name !== 'AbortError' && projectDir === activeProjectDir.value) {
        systemMessage.error(error?.message || '采访视频下载失败，请重试');
      }
    } finally {
      video.downloadLoading = false;
      if (projectDir === activeProjectDir.value && selectedVideoKey.value === video.id) {
        selectedVideoDownloadLoading.value = false;
      }
    }
    return;
  }
  const remote = getTemplateAssetRemoteInfo(video.remoteFileName);
  if (!remote) {
    systemMessage.error('模板桶或视频路径不完整');
    return;
  }
  await runTemplateAssetDownloads([remote], video.name);
}

function seekModalPreviewBy(seconds) {
  const video = modalVideoRef.value;
  if (!video) return;

  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const nextTime = video.currentTime + seconds;
  video.currentTime = duration
    ? Math.max(0, Math.min(duration, nextTime))
    : Math.max(0, nextTime);
  updateModalPreviewControls();
}

function seekModalPreviewTo(event) {
  const video = modalVideoRef.value;
  if (!video || !video.duration) return;

  seekModalPreviewByClientX(event.currentTarget, event.clientX);
}

function seekModalPreviewByClientX(track, clientX) {
  const video = modalVideoRef.value;
  if (!video || !video.duration || !track) return;

  const rect = track.getBoundingClientRect();
  const ratio = (clientX - rect.left) / rect.width;
  video.currentTime = Math.max(
    0,
    Math.min(video.duration, ratio * video.duration),
  );
  updateModalPreviewControls();
}

function startModalPreviewProgressDrag(event) {
  event.preventDefault();
  event.stopPropagation();
  const track = event.currentTarget;
  track.setPointerCapture?.(event.pointerId);
  modalPreviewProgressDragging.value = true;
  seekModalPreviewByClientX(track, event.clientX);

  if (modalPreviewProgressMoveHandler) {
    window.removeEventListener('pointermove', modalPreviewProgressMoveHandler);
  }
  if (modalPreviewProgressUpHandler) {
    window.removeEventListener('pointerup', modalPreviewProgressUpHandler);
  }

  modalPreviewProgressMoveHandler = (moveEvent) => {
    seekModalPreviewByClientX(track, moveEvent.clientX);
  };

  modalPreviewProgressUpHandler = () => {
    modalPreviewProgressDragging.value = false;
    window.removeEventListener('pointermove', modalPreviewProgressMoveHandler);
    window.removeEventListener('pointerup', modalPreviewProgressUpHandler);
    modalPreviewProgressMoveHandler = null;
    modalPreviewProgressUpHandler = null;
  };

  window.addEventListener('pointermove', modalPreviewProgressMoveHandler);
  window.addEventListener('pointerup', modalPreviewProgressUpHandler);
}

function cycleModalPlaybackRate() {
  const speeds = [1, 1.5, 2, 3];
  const currentIndex = speeds.indexOf(modalPlaybackRate.value);
  const rate = speeds[(currentIndex + 1) % speeds.length];
  modalPlaybackRate.value = rate;

  const video = modalVideoRef.value;
  if (video) {
    video.playbackRate = rate;
  }
}

// 根据可用舞台尺寸维持播放器 16:9 比例。
function resizePlayerToStage() {
  const stage = playerStageRef.value;
  const wrapper = playerWrapperRef.value;
  if (!stage || !wrapper || mainMode.value !== 'player') return;

  const rect = stage.getBoundingClientRect();
  const availableWidth = Math.max(160, rect.width - 64);
  const availableHeight = Math.max(90, rect.height - 64);
  const widthFromHeight = availableHeight * (16 / 9);
  const targetWidth = Math.min(availableWidth, widthFromHeight);
  wrapper.style.width = `${targetWidth}px`;
  wrapper.style.height = `${targetWidth * (9 / 16)}px`;
}

function updateTimelineRulerWidth() {
  const width = timelineRulerRef.value?.getBoundingClientRect().width;
  if (Number.isFinite(width) && width > 0) {
    timelineRulerWidth.value = width;
  }

  const audioRulerWidth =
    editorTimelineRulerRef.value?.getBoundingClientRect().width;
  if (Number.isFinite(audioRulerWidth) && audioRulerWidth > 0) {
    audioTimelineRulerWidth.value = audioRulerWidth;
  }
}

function schedulePlayerResize() {
  if (playerResizeFrame) {
    cancelAnimationFrame(playerResizeFrame);
  }

  playerResizeFrame = requestAnimationFrame(() => {
    resizePlayerToStage();
    updateTimelineRulerWidth();
    requestAnimationFrame(resizePlayerToStage);
  });

  if (playerResizeTimer) {
    window.clearTimeout(playerResizeTimer);
  }
  playerResizeTimer = window.setTimeout(() => {
    resizePlayerToStage();
    updateTimelineRulerWidth();
  }, 340);
}

// 登录缓存、通用格式化和接口响应兼容工具。
function getStoredUserInfo() {
  try {
    return JSON.parse(localStorage.getItem('userInfo') || 'null') || {};
  } catch {
    return {};
  }
}

function getStoredTenantId() {
  const userInfo = getStoredUserInfo();
  const profile = userInfo.user || userInfo.profile || userInfo.sysUser || {};
  return (
    userInfo.tenantId ||
    userInfo.renterId ||
    profile.tenantId ||
    profile.renterId ||
    ''
  );
}

function getStoredUserId() {
  return getStoredUserInfo().userId || '';
}

async function getTemplateNewbornStatus(templateId) {
  const normalizedTemplateId = String(templateId || '').trim();
  if (!normalizedTemplateId) return false;

  const response = await getTemplates({
    favorite: '',
    keyword: '',
    pageNum: 1,
    pageSize: 9999,
    renter_id: getStoredTenantId(),
    sortType: '',
    templateCategoryId: NEWBORN_TEMPLATE_CATEGORY_ID,
    userId: getStoredUserId(),
  });
  if (
    response?.code !== undefined &&
    ![0, 200].includes(Number(response.code))
  ) {
    throw new Error(response?.msg || '模板分类识别失败');
  }

  return getResponseList(response).some(
    (template) =>
      String(template?.templateId || template?.id || '').trim() ===
      normalizedTemplateId,
  );
}

function getCategoryId(category) {
  return category?.categoryId || category?.id || '';
}

function getActiveTemplateCategoryId() {
  return activeCategory.value >= 0
    ? getCategoryId(categories.value[activeCategory.value])
    : '';
}

function searchTemplatesNow() {
  if (blockWhileMaterialImporting()) return;
  const activeCategoryId = getActiveTemplateCategoryId();
  currentViewState.value = 'subtopics';
  mainMode.value = 'grid';
  previewModalVisible.value = false;
  loadTemplatesByCategory(
    activeCategoryId ? categories.value[activeCategory.value] : null,
  );
}

function formatTemplateDuration(duration) {
  const seconds = Number(duration);
  if (!Number.isFinite(seconds)) return '--';

  const totalSeconds = Math.max(0, Math.round(seconds));
  if (totalSeconds < 60) return `${totalSeconds}秒`;

  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  return remainingSeconds
    ? `${minutes}分${remainingSeconds}秒`
    : `${minutes}分`;
}

function formatDurationMsToSeconds(durationMs) {
  const milliseconds = Number(String(durationMs || '').trim());
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return '';

  const seconds = milliseconds / 1000;
  return Number.isInteger(seconds)
    ? String(seconds)
    : seconds.toFixed(1).replace(/\.0$/, '');
}

function formatMaterialDurationRange(minDuration, maxDuration) {
  const minSeconds = formatDurationMsToSeconds(minDuration);
  const maxSeconds = formatDurationMsToSeconds(maxDuration);

  if (minSeconds && maxSeconds) {
    return minSeconds === maxSeconds
      ? `${minSeconds}秒`
      : `${minSeconds}~${maxSeconds}秒`;
  }

  if (minSeconds) return `≥${minSeconds}秒`;
  if (maxSeconds) return `≤${maxSeconds}秒`;
  return '--';
}

function getResponseList(response) {
  if (Array.isArray(response?.rows)) return response.rows;
  if (Array.isArray(response?.data)) return response.data;
  if (Array.isArray(response?.data?.rows)) return response.data.rows;
  if (Array.isArray(response?.data?.list)) return response.data.list;
  if (Array.isArray(response?.list)) return response.list;
  return Array.isArray(response) ? response : [];
}

function getResponsePayload(response) {
  return response?.data && !Array.isArray(response.data)
    ? response.data
    : response;
}

// 将模板 XML 解析为预览视频、素材段和默认素材信息。
function parseTemplateDemoPath(xmlContent) {
  const xml = new DOMParser().parseFromString(xmlContent, 'text/xml');

  if (!xml.querySelector('parsererror')) {
    return xml.querySelector('demo-path')?.textContent?.trim() || '';
  }

  return getElementText(xmlContent, 'demo-path');
}

// 读取 projectFile.xml 里已持久化的素材入点（秒）。预览一律以它为准：
// 它既是模板带进来的 PR 时间点，也是用户手动调过之后的最终值。
function getPersistedAssetOffsetSeconds(assetId) {
  const normalizedAssetId = String(assetId || '').trim();
  if (!normalizedAssetId || !activeProjectFileXmlContent.value) return null;
  const offsets = parseProjectMaxOffsets(activeProjectFileXmlContent.value);
  const offsetMs = offsets.get(normalizedAssetId);
  return Number.isFinite(offsetMs) ? Math.max(0, offsetMs / 1000) : null;
}

// projectFile 内容可能还没加载（例如 assets-online 的模板先下载素材），
// 这时直接从模板 XML 的 <area offset> 取入点，避免预览退回"居中"导致
// 所有采访片段都从同一个位置开始播。
function getTemplateExplicitOffsetSeconds(assetId) {
  const normalizedAssetId = String(assetId || '').trim();
  if (!normalizedAssetId) return null;
  const xmlContent = getActiveTemplateXmlContent();
  if (!xmlContent) return null;
  try {
    const xml = new DOMParser().parseFromString(xmlContent, 'text/xml');
    if (xml.querySelector('parsererror')) return null;
    let offsetMs = null;
    xml.querySelectorAll('area').forEach((area) => {
      if (String(area.getAttribute('asset-id') || '').trim() !== normalizedAssetId) return;
      if (!area.hasAttribute('offset')) return;
      const value = Number(area.getAttribute('offset'));
      if (!Number.isFinite(value)) return;
      offsetMs = offsetMs === null ? value : Math.max(offsetMs, value);
    });
    return offsetMs === null ? null : Math.max(0, offsetMs / 1000);
  } catch (_) {
    return null;
  }
}

function resolvePreviewStartSeconds(assetId, cachedStartTime, fallbackStartTime) {
  if (Number.isFinite(cachedStartTime)) return cachedStartTime;
  const persisted = getPersistedAssetOffsetSeconds(assetId);
  if (persisted !== null) return persisted;
  const templateOffset = getTemplateExplicitOffsetSeconds(assetId);
  if (templateOffset !== null) return templateOffset;
  return fallbackStartTime;
}

function parseProjectMaxOffsets(projectFileXml) {
  const maxOffsets = new Map();
  const recordOffset = (assetId, offsetValue) => {
    const offset = Number(offsetValue);
    if (!assetId || !Number.isFinite(offset)) return;
    maxOffsets.set(assetId, Math.max(maxOffsets.get(assetId) || 0, offset));
  };
  const xml = new DOMParser().parseFromString(projectFileXml, 'text/xml');

  if (!xml.querySelector('parsererror')) {
    xml.querySelectorAll('area').forEach((area) => {
      recordOffset(
        area.getAttribute('asset-id') || '',
        area.getAttribute('offset') || 0,
      );
    });
    return maxOffsets;
  }

  for (const match of projectFileXml.matchAll(/<area\b([^>]*)\/?>/gi)) {
    recordOffset(
      getAttributeValue(match[1] || '', 'asset-id'),
      getAttributeValue(match[1] || '', 'offset'),
    );
  }

  return maxOffsets;
}

function parseMediaAssetElement(mediaAsset, index, parentGroup = null) {
  const directChildren = Array.from(mediaAsset.children);
  const special =
    String(mediaAsset.getAttribute('special') || '').trim().toLowerCase() ===
    'true';
  const defaultAsset = directChildren.find(
    (child) => child.tagName.toLowerCase() === 'default-asset',
  );
  const constraints = directChildren.find(
    (child) => child.tagName.toLowerCase() === 'constraints',
  );
  const constraintChildren = constraints
    ? Array.from(constraints.children)
    : [];
  const minDuration =
    constraintChildren
      .find((child) => child.tagName.toLowerCase() === 'minduration')
      ?.textContent?.trim() || '';
  const maxDuration =
    constraintChildren
      .find((child) => child.tagName.toLowerCase() === 'maxduration')
      ?.textContent?.trim() || '';
  const defaultAssets = defaultAsset
    ? Array.from(defaultAsset.children).filter(
        (child) =>
          child.tagName.toLowerCase() === 'asset' &&
          String(child.getAttribute('hidden') || '').trim().toLowerCase() !==
            'true',
      )
    : [];
  const defaultAssetItems = defaultAssets.map((asset) => ({
    id: asset.getAttribute('id') || '',
    filepath: asset.getAttribute('filepath') || '',
  }));
  const segmentItems = directChildren
    .filter((child) => child.tagName.toLowerCase() === 'segments')
    .map((node) => ({
      key: node.getAttribute('key') || '',
      duration: Number(node.getAttribute('duration')) || 0,
      prompt: node.getAttribute('prompt') || '',
      offset: Number(node.getAttribute('offset')) || 0,
      subSegments: Array.from(node.children)
        .filter((child) => child.tagName.toLowerCase() === 'subsegments')
        .map((sub) => ({
          assetId: sub.getAttribute('asset-id') || '',
          start: Number(sub.getAttribute('start')) || 0,
          end: Number(sub.getAttribute('end')) || 0,
          voiceOnly:
            String(sub.getAttribute('voiceOnly') || '').trim().toLowerCase() ===
            'true',
        })),
    }));
  const comment =
    directChildren
      .find((child) => child.tagName.toLowerCase() === 'comment')
      ?.textContent?.trim() || '';
  const sourceId = mediaAsset.getAttribute('id') || `media-asset-${index + 1}`;
  const name =
    mediaAsset.getAttribute('name') ||
    directChildren
      .find((child) => child.tagName.toLowerCase() === 'name')
      ?.textContent?.trim() ||
    sourceId ||
    `素材 ${index + 1}`;

  return {
    sourceId,
    name,
    special,
    shot: comment,
    count: defaultAssets.length,
    segments: segmentItems,
    segmentCount: segmentItems.length,
    durationRange: formatMaterialDurationRange(minDuration, maxDuration),
    defaultAssets: defaultAssetItems,
    parentGroupId: parentGroup?.id || '',
    parentGroupName: parentGroup?.name || '',
  };
}

function parseTemplateSegments(xmlContent) {
  const xml = new DOMParser().parseFromString(xmlContent, 'text/xml');

  if (xml.querySelector('parsererror')) {
    return parseTemplateSegmentsFromText(xmlContent);
  }

  const template = xml.querySelector('template');
  if (!template) return [];
  const segments = [];
  let segmentIndex = 0;
  let groupIndex = 0;

  Array.from(template.children).forEach((node) => {
    const tagName = node.tagName.toLowerCase();
    if (tagName === 'media-asset') {
      segments.push(parseMediaAssetElement(node, segmentIndex));
      segmentIndex += 1;
      return;
    }
    if (tagName !== 'media-assets') return;

    const group = {
      id: node.getAttribute('id') || `media-assets-${groupIndex + 1}`,
      name:
        node.getAttribute('name') ||
        node.getAttribute('id') ||
        `素材大类 ${groupIndex + 1}`,
    };
    groupIndex += 1;
    Array.from(node.children)
      .filter((child) => child.tagName.toLowerCase() === 'media-asset')
      .forEach((mediaAsset) => {
        segments.push(parseMediaAssetElement(mediaAsset, segmentIndex, group));
        segmentIndex += 1;
      });
  });

  return segments;
}

function getElementText(source, name) {
  const match = source.match(
    new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'),
  );
  return match?.[1]?.trim() || '';
}

function getAttributeValue(source, name) {
  const quotedMatch = source.match(
    new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i'),
  );
  if (quotedMatch?.[1]) {
    return quotedMatch[1].trim();
  }

  const unquotedMatch = source.match(
    new RegExp(`${name}\\s*=\\s*([^\\s>]+)`, 'i'),
  );
  return unquotedMatch?.[1]?.trim() || '';
}

function parseAssetTags(source) {
  return Array.from(source.matchAll(/<asset\b([^>]*)\/?>/gi))
    .filter(
      (match) =>
        getAttributeValue(match[1] || '', 'hidden').toLowerCase() !== 'true',
    )
    .map((match) => {
      const attributes = match[1] || '';

      return {
        id: getAttributeValue(attributes, 'id'),
        filepath: getAttributeValue(attributes, 'filepath'),
      };
    });
}

function parseMediaAssetText(match, index, parentGroup = null) {
  const attributes = match[1] || '';
  const body = match[2] || '';
  const special =
    getAttributeValue(attributes, 'special').toLowerCase() === 'true';
  const defaultAssetBody = getElementText(body, 'default-asset');
  const defaultAssets = parseAssetTags(defaultAssetBody);
  const sourceId =
    getAttributeValue(attributes, 'id') || `media-asset-${index + 1}`;
  const name =
    getAttributeValue(attributes, 'name') ||
    getElementText(body, 'name') ||
    sourceId ||
    `素材 ${index + 1}`;
  const segments = Array.from(
    body.matchAll(/<segments\b([^>]*)>([\s\S]*?)<\/segments>/gi),
  ).map((segmentMatch) => {
    const segmentAttributes = segmentMatch[1] || '';
    const segmentBody = segmentMatch[2] || '';
    const prompt = String(getAttributeValue(segmentAttributes, 'prompt') || '')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    return {
      key: getAttributeValue(segmentAttributes, 'key') || '',
      prompt,
      offset: Number(getAttributeValue(segmentAttributes, 'offset')) || 0,
      duration: Number(getAttributeValue(segmentAttributes, 'duration')) || 0,
      subSegments: Array.from(
        segmentBody.matchAll(/<subSegments\b([^>]*)\/?\s*>/gi),
      ).map((subSegmentMatch) => {
        const subAttributes = subSegmentMatch[1] || '';
        return {
          assetId: getAttributeValue(subAttributes, 'asset-id') || '',
          start: Number(getAttributeValue(subAttributes, 'start')) || 0,
          end: Number(getAttributeValue(subAttributes, 'end')) || 0,
          voiceOnly:
            getAttributeValue(subAttributes, 'voiceOnly').toLowerCase() ===
            'true',
        };
      }),
    };
  });
  const segmentCount = segments.length;

  return {
    sourceId,
    name,
    special,
    segmentCount,
    segments,
    shot: getElementText(body, 'comment'),
    count: defaultAssets.length,
    durationRange: formatMaterialDurationRange(
      getElementText(body, 'minDuration'),
      getElementText(body, 'maxDuration'),
    ),
    defaultAssets,
    parentGroupId: parentGroup?.id || '',
    parentGroupName: parentGroup?.name || '',
  };
}

function parseTemplateSegmentsFromText(xmlContent) {
  const groupMatches = Array.from(
    xmlContent.matchAll(/<media-assets\b([^>]*)>([\s\S]*?)<\/media-assets>/gi),
  );
  const groupRanges = groupMatches.map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const entries = [];
  let segmentIndex = 0;

  groupMatches.forEach((groupMatch, groupIndex) => {
    const attributes = groupMatch[1] || '';
    const group = {
      id:
        getAttributeValue(attributes, 'id') || `media-assets-${groupIndex + 1}`,
      name:
        getAttributeValue(attributes, 'name') ||
        getAttributeValue(attributes, 'id') ||
        `素材大类 ${groupIndex + 1}`,
    };
    const segments = Array.from(
      groupMatch[2].matchAll(
        /<media-asset\b([^>]*)>([\s\S]*?)<\/media-asset>/gi,
      ),
    ).map((match) => {
      const segment = parseMediaAssetText(match, segmentIndex, group);
      segmentIndex += 1;
      return segment;
    });
    entries.push({ position: groupMatch.index, segments });
  });

  Array.from(
    xmlContent.matchAll(/<media-asset\b([^>]*)>([\s\S]*?)<\/media-asset>/gi),
  ).forEach((match) => {
    const insideGroup = groupRanges.some(
      (range) => match.index >= range.start && match.index < range.end,
    );
    if (insideGroup) return;
    entries.push({
      position: match.index,
      segments: [parseMediaAssetText(match, segmentIndex)],
    });
    segmentIndex += 1;
  });

  return entries
    .sort((left, right) => left.position - right.position)
    .flatMap((entry) => entry.segments);
}

function clearTemplateCoverCache() {
  templateCoverCacheGeneration += 1;
  templateCoverUrls.forEach((objectUrl) => {
    URL.revokeObjectURL(objectUrl);
  });
  templateCoverUrls.clear();
  templateCoverRequests.clear();
}

async function getTemplateCoverUrl(templateId) {
  const key = String(templateId || '').trim();
  if (!key) return '';
  if (templateCoverUrls.has(key)) return templateCoverUrls.get(key);
  if (templateCoverRequests.has(key)) return templateCoverRequests.get(key);

  const cacheGeneration = templateCoverCacheGeneration;
  const request = downloadTemplateCover(key)
    .then((blob) => {
      if (cacheGeneration !== templateCoverCacheGeneration) return '';
      if (!(blob instanceof Blob) || blob.size === 0) return '';

      const objectUrl = URL.createObjectURL(blob);
      templateCoverUrls.set(key, objectUrl);
      return objectUrl;
    })
    .catch((error) => {
      console.error(`[template] cover download failed: ${key}`, error);
      return '';
    })
    .finally(() => {
      if (templateCoverRequests.get(key) === request) {
        templateCoverRequests.delete(key);
      }
    });

  templateCoverRequests.set(key, request);
  return request;
}

async function attachTemplateCovers(items) {
  return Promise.all(
    items.map(async (item) => ({
      ...item,
      image: await getTemplateCoverUrl(item.templateId),
    })),
  );
}

async function getProjectCoverUrl(project) {
  const coverPic = String(project.coverPic || '').trim();
  if (!coverPic.startsWith('/api')) return '';

  const key = coverPic;
  if (projectCoverUrls.has(key)) return projectCoverUrls.get(key);
  if (projectCoverRequests.has(key)) return projectCoverRequests.get(key);

  const request = downloadProjectCover(coverPic)
    .then((blob) => {
      if (!(blob instanceof Blob) || blob.size === 0) return '';

      const objectUrl = URL.createObjectURL(blob);
      projectCoverUrls.set(key, objectUrl);
      return objectUrl;
    })
    .catch((error) => {
      console.error(`[project] cover download failed: ${key}`, error);
      return '';
    })
    .finally(() => {
      projectCoverRequests.delete(key);
    });

  projectCoverRequests.set(key, request);
  return request;
}

async function attachProjectCovers(items) {
  return Promise.all(
    items.map(async (item) => {
      const useProjectCover = String(item.coverPic || '')
        .trim()
        .startsWith('/api');
      const projectCover = useProjectCover
        ? await getProjectCoverUrl(item)
        : '';

      return {
        ...item,
        image: projectCover || (await getTemplateCoverUrl(item.templateId)),
      };
    }),
  );
}

// 将后端模板和工程数据转换为页面统一展示模型。
function mapTemplateTopic(template, index) {
  const clipCount =
    Number(template.mediaCount) ||
    Number(template.clipCount) ||
    Number(template.assetsCount) ||
    0;
  const title = template.templateName || template.title || `模板 ${index + 1}`;
  const duration = formatTemplateDuration(
    template.videoDuration ?? template.duration,
  );
  const materialTypeCount = Number(template.assetsCount) || 0;
  const favorited = Number(template.favorite) === 1;

  return {
    ...template,
    id: template.templateId || template.id || `template-${index}`,
    favorite: favorited ? 1 : 0,
    favorited,
    title,
    count: clipCount,
    subtitle: `${clipCount}个片段 · ${title}`,
    materialTypeCount,
    material: clipCount,
    duration,
    meta: `${materialTypeCount}类 · ${clipCount}个素材 · ${duration}`,
    image: '',
  };
}

function normalizeProjectStatus(status) {
  return status === 1 ||
    status === '1' ||
    status === '已导出' ||
    status === 'exported'
    ? 'exported'
    : 'editing';
}

function formatProjectUpdatedTime(project) {
  const value = String(
    project.updateTime ||
      project.update_time ||
      project.createTime ||
      project.create_time ||
      '',
  ).trim();
  if (!value) return '--';

  const dateTimeMatch = value.match(
    /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}:\d{2})/,
  );
  if (dateTimeMatch) {
    return `${dateTimeMatch[1]} ${dateTimeMatch[2]}`;
  }

  return value;
}

function mapProject(project, index) {
  const status = normalizeProjectStatus(project.status);

  return {
    ...project,
    id: project.projectId || project.id || `project-${index}`,
    deleteId: project.projectId || project.id || '',
    title: project.projectName || project.title || '未命名工程',
    status,
    duration: project.duration || '--:--',
    time: formatProjectUpdatedTime(project),
    image: '',
  };
}

// 模板、分类、推荐和工程库接口加载。
async function loadTemplatesByCategory(category) {
  const requestId = ++templateRequestId;
  const recommendationRequest = ++recommendationRequestId;
  templatesLoading.value = true;
  recommendationsLoading.value = true;

  try {
    const topics = await fetchTemplateTopics(
      getCategoryId(category),
      templateSearchKeyword.value,
    );

    if (requestId !== templateRequestId) return;

    subtopics.value = topics;
    if (recommendationRequest === recommendationRequestId) {
      recommendationCards.value = topics;
    }
  } catch (error) {
    if (requestId === templateRequestId) {
      subtopics.value = [];
      if (recommendationRequest === recommendationRequestId) {
        recommendationCards.value = [];
      }
      systemMessage.error(error?.message || '模板加载失败');
    }
  } finally {
    if (requestId === templateRequestId) {
      templatesLoading.value = false;
    }
    if (recommendationRequest === recommendationRequestId) {
      recommendationsLoading.value = false;
    }
  }
}

async function fetchTemplateTopics(categoryId = '', keyword = '') {
  const payload = {
    favorite: '',
    keyword: String(keyword || '').trim(),
    pageNum: 1,
    pageSize: 9999,
    renter_id: getStoredTenantId(),
    sortType: '',
    templateCategoryId: categoryId || '',
    userId: getStoredUserId(),
  };

  const response = await getTemplates(payload);
  const topics = await attachTemplateCovers(
    getResponseList(response).map(mapTemplateTopic),
  );
  syncTemplateFavoriteStates(topics);

  return topics;
}

async function loadRecommendedTemplates() {
  const requestId = ++recommendationRequestId;
  recommendationsLoading.value = true;
  clearTemplateCoverCache();

  try {
    const topics = await fetchTemplateTopics('');
    if (requestId === recommendationRequestId) {
      recommendationCards.value = topics;
    }
  } catch (error) {
    if (requestId === recommendationRequestId) {
      recommendationCards.value = [];
      systemMessage.error(error?.message || '推荐模板加载失败');
    }
  } finally {
    if (requestId === recommendationRequestId) {
      recommendationsLoading.value = false;
    }
  }
}

async function loadTemplateCategories() {
  try {
    const renterId = getStoredTenantId();
    const response = await getTemplateCategories(
      renterId ? { renter_id: renterId } : {},
    );
    const list = getResponseList(response);

    categories.value = list;
    activeCategory.value = -1;
    subtopics.value = [];
  } catch (error) {
    systemMessage.error(error?.message || '模板分类加载失败');
  }
}

async function loadMyProjects() {
  try {
    const renterId = getStoredTenantId();
    const userId = getStoredUserId();

    if (!renterId || !userId) {
      draftProjects.value = [];
      return;
    }

    const response = await getMyProjects({
      renter_id: renterId,
      userId: normalizeBackendId(userId),
      pageNum: 1,
      pageSize: 9999,
    });
    const list = getResponseList(response);

    draftProjects.value = await attachProjectCovers(list.map(mapProject));
  } catch (error) {
    systemMessage.error(error?.message || '工程库加载失败');
  }
}

function showCreateTemplate() {
  if (blockWhileMaterialImporting()) return;
  router.push({ name: 'create-template', query: { new: '1' } });
}

function handleAccountLogout() {
  if (blockWhileMaterialImporting()) return;
  emit('logout');
}

async function activateAutoMode() {
  if (autoModeVisible.value || changingAutoMode.value) return;
  if (
    mainMode.value !== 'grid' || currentViewState.value !== 'subtopics' ||
    draftLibraryVisible.value || finishedLibraryVisible.value ||
    templateDetailLoading.value || templateAssetDownloadRunning.value ||
    templateAssetPreflightRunning.value || startEditingLoading.value ||
    materialProcessingBusy.value || assetVideoPreprocessBusy.value ||
    beautyFramePreviewLoading.value || generatedVideoApplying.value ||
    projectPreviewRunning.value || exportPreparing.value || exportRunning.value
  ) {
    systemMessage.info('请等待当前操作结束，并返回首页后再启动自动处理');
    return;
  }
  changingAutoMode.value = true;
  try {
    await invoke('set_auto_mode_open', { open: true });
    autoModeVisible.value = true;
  } catch (error) {
    systemMessage.error(error?.message || String(error));
  } finally {
    changingAutoMode.value = false;
  }
}

async function closeAutoMode() {
  if (changingAutoMode.value) return;
  changingAutoMode.value = true;
  try {
    await invoke('set_auto_mode_open', { open: false });
    autoModeVisible.value = false;
  } catch (error) {
    systemMessage.error(error?.message || String(error));
  } finally {
    changingAutoMode.value = false;
  }
}

function formatFileSize(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';

  const units = ['B', 'KB', 'MB', 'GB'];
  const unitIndex = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const size = bytes / 1024 ** unitIndex;
  const decimals = unitIndex === 0 || size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${size.toFixed(decimals)} ${units[unitIndex]}`;
}

// 点击页面空白处时关闭临时浮层。
function handleWorkspaceClick() {
  hideNarrationPopups();
  hoveredSubtitleClip.value = null;
  activeTrackVolumeId.value = '';
  hideInterviewSegmentPopup();
}

// 初始化页面数据、窗口监听和播放器尺寸观察。
onMounted(() => {
  const shouldOpenDraftLibrary = route.query.open === 'draft-library';
  document.title = resolveDeployTitle('艾咔 · AICut - 视频快速剪辑软件');
  document.documentElement.classList.add('dark');
  window.addEventListener('resize', schedulePlayerResize);
  window.addEventListener('resize', hideNarrationPopups);
  if (window.ResizeObserver) {
    playerResizeObserver = new ResizeObserver(schedulePlayerResize);
    nextTick(() => {
      if (playerStageRef.value) {
        playerResizeObserver.observe(playerStageRef.value);
      }
    });
  }
  loadTemplateCategories();
  loadRecommendedTemplates();
  if (shouldOpenDraftLibrary) {
    showDraftLibrary();
    const nextQuery = { ...route.query };
    delete nextQuery.open;
    void router.replace({ name: 'home', query: nextQuery });
  } else {
    loadMyProjects();
  }
  nextTick(() => {
    updatePlayerControls();
    schedulePlayerResize();
  });
});

// 离开页面时释放全局监听、定时器和本地视频 URL。
onBeforeUnmount(() => {
  cancelInterviewSegmentPopupHide();
  cancelSpecialMediaAssetProcessing();
  void projectAudioWriter.flush().catch((error) => console.error('[project-audio] final save failed:', error));
  pendingNarrationScenePlanTaskId = '';
  pendingNarrationScenePlanProjectId = '';
  resetNarrationScenePlan();
  activeTemplateDemoRequestId += 1;
  templateOnlineUrlCache.clear();
  templateOnlineUrlRequests.clear();
  interviewMediaProxyUrlCache.clear();
  interviewMediaProxyRequests.clear();
  void flushPendingAssetPropertyUpdates();
  cancelAllAssetVideoPreprocessTasks();
  invalidateBeautyPreview();
  cacheCurrentVideoTimelineState();
  document.documentElement.classList.remove('dark');
  window.removeEventListener('resize', schedulePlayerResize);
  window.removeEventListener('resize', hideNarrationPopups);
  if (exportInterval) {
    clearInterval(exportInterval);
  }
  projectPreviewProgressUnlisten?.();
  projectPreviewProgressUnlisten = null;
  if (timelineMoveHandler) {
    window.removeEventListener('pointermove', timelineMoveHandler);
  }
  if (timelineUpHandler) {
    window.removeEventListener('pointerup', timelineUpHandler);
  }
  if (timelinePlayheadMoveHandler) {
    window.removeEventListener('pointermove', timelinePlayheadMoveHandler);
  }
  if (timelinePlayheadUpHandler) {
    window.removeEventListener('pointerup', timelinePlayheadUpHandler);
  }
  if (audioTimelinePlayheadMoveHandler) {
    window.removeEventListener('pointermove', audioTimelinePlayheadMoveHandler);
  }
  if (audioTimelinePlayheadUpHandler) {
    window.removeEventListener('pointerup', audioTimelinePlayheadUpHandler);
  }
  if (trackVolumeMoveHandler) {
    window.removeEventListener('pointermove', trackVolumeMoveHandler);
  }
  if (trackVolumeUpHandler) {
    window.removeEventListener('pointerup', trackVolumeUpHandler);
  }
  if (modalPreviewProgressMoveHandler) {
    window.removeEventListener('pointermove', modalPreviewProgressMoveHandler);
  }
  if (modalPreviewProgressUpHandler) {
    window.removeEventListener('pointerup', modalPreviewProgressUpHandler);
  }
  if (playerResizeFrame) {
    cancelAnimationFrame(playerResizeFrame);
  }
  if (playerResizeTimer) {
    window.clearTimeout(playerResizeTimer);
  }
  if (offsetPersistTimer) {
    window.clearTimeout(offsetPersistTimer);
  }
  if (projectUpdateTimer) {
    window.clearTimeout(projectUpdateTimer);
  }
  pendingProjectUpdate = null;
  playerResizeObserver?.disconnect();
  importedVideoObjectUrls.forEach((objectUrl) => {
    URL.revokeObjectURL(objectUrl);
  });
  importedVideoObjectUrls.clear();
  clearTemplateCoverCache();
  projectCoverUrls.forEach((objectUrl) => {
    URL.revokeObjectURL(objectUrl);
  });
  projectCoverUrls.clear();
  projectCoverRequests.clear();
});
</script>

<template>
  <div
    class="workspace-page bg-background text-on-surface font-body-md text-body-md selection:bg-primary/30"
    @click="handleWorkspaceClick"
  >
    <Transition name="asset-preprocess-progress">
      <div
        v-if="assetVideoPreprocessVisible"
        class="asset-preprocess-progress-shell"
        aria-label="素材后台处理进度"
      >
        <div class="asset-preprocess-progress-track">
          <div
            class="asset-preprocess-progress-bar"
            :style="{ width: `${assetVideoPreprocessProgress}%` }"
          ></div>
        </div>
        <div
          v-if="assetVideoPreprocessDebugTasks.length"
          v-show="false"
          class="asset-preprocess-debug-list"
        >
          <div
            v-for="task in assetVideoPreprocessDebugTasks"
            :key="task.key"
            class="asset-preprocess-debug-item"
          >
            <span
              class="asset-preprocess-debug-dot"
              :class="{ 'is-active': task.status === '处理中' }"
            ></span>
            <span class="asset-preprocess-debug-status">{{ task.status }}</span>
            <span class="asset-preprocess-debug-name">{{ task.videoName }}</span>
            <span class="asset-preprocess-debug-mode">{{ task.modeLabel }}</span>
          </div>
        </div>
      </div>
    </Transition>
    <header
      class="fixed top-0 left-0 right-0 z-[300] flex flex-col bg-surface-container/80 backdrop-blur-2xl border-b border-primary/20"
    >
      <div
        class="flex items-center px-6 gap-4 overflow-visible no-scrollbar border-b-2 border-white/10 h-16"
      >
        <div class="flex items-center gap-4 shrink-0">
          <template v-if="!IS_CUSTOM_DEPLOY">
            <img
              alt="艾咔"
              class="h-10 w-auto object-contain cursor-pointer select-none"
              :src="logoImage"
              @click.stop="goHome"
            />
            <h1
              class="font-display text-[26px] font-bold tracking-tight text-on-surface whitespace-nowrap"
            >
              艾咔· <span class="text-electric-blue font-black">专业版</span>
            </h1>
          </template>
          <h1
            v-else
            class="font-display text-[26px] font-bold tracking-tight text-on-surface whitespace-nowrap cursor-pointer select-none"
            @click.stop="goHome"
          >
            视频编辑系统
          </h1>
        </div>
        <div
          class="flex items-center gap-1 rounded-full border p-0.5 shrink-0 bg-surface-container-lowest border-outline-variant/30 shadow-inner ml-4"
        >
          <div
            class="flex items-center gap-1.5 px-3 py-1 bg-surface-container-high border border-electric-blue/40 rounded-full shadow-lg shadow-electric-blue/10"
          >
            <span
              class="text-[13px] text-electric-blue font-bold whitespace-nowrap"
              >{{ accountTenantName }}</span
            >
          </div>
          <div class="flex items-center gap-1.5 px-3 py-1 rounded-full">
            <span
              class="text-[13px] text-on-surface-variant font-medium whitespace-nowrap"
              >{{ accountDisplayName }}</span
            >
          </div>
        </div>
        <div class="flex-1"></div>
        <button
          v-if="canUseTemplateFactory"
          class="h-9 w-24 text-on-surface-variant hover:text-electric-blue shrink-0 flex items-center justify-center gap-1.5 bg-surface-container-low/50 shadow-sm rounded-lg transition-all active:scale-95 hover:bg-surface-container-high border border-outline-variant/20"
          type="button"
          @click="showCreateTemplate"
        >
          <span class="text-[13px] font-bold whitespace-nowrap">创建模板</span>
        </button>
        <button
          class="h-9 w-24 text-on-surface-variant hover:text-electric-blue shrink-0 flex items-center justify-center gap-1.5 bg-surface-container-low/50 shadow-sm rounded-lg transition-all active:scale-95 hover:bg-surface-container-high border border-outline-variant/20"
          type="button"
          @click="showDraftLibrary"
        >
          <span class="text-[13px] font-bold whitespace-nowrap">工程库</span>
        </button>
        <button
          v-if="isEditingWorkspace"
          class="h-9 w-24 flex items-center justify-center gap-1.5 bg-surface-container-low/50 text-on-surface-variant hover:text-electric-blue rounded-lg font-bold shadow-sm hover:bg-surface-container-high active:scale-95 transition-all shrink-0 border border-outline-variant/20"
          :class="{
            'opacity-45 cursor-not-allowed hover:text-on-surface-variant hover:bg-surface-container-low/50 active:scale-100':
              !canExport ||
              exportRunning ||
              exportPreparing ||
              projectPreviewRunning ||
              assetVideoPreprocessBusy ||
              materialProcessingBusy,
          }"
          type="button"
          :disabled="
            !canExport ||
            exportRunning ||
            exportPreparing ||
            projectPreviewRunning ||
            assetVideoPreprocessBusy ||
            materialProcessingBusy
          "
          @click="handleSidebarVideoPreview"
        >
          <span class="text-[13px] uppercase tracking-wide whitespace-nowrap">
            {{ projectPreviewRunning ? '生成中...' : '预览' }}
          </span>
        </button>
        <button
          v-if="isEditingWorkspace"
          class="h-9 w-24 flex items-center justify-center gap-1.5 bg-surface-container-low/50 text-on-surface-variant hover:text-electric-blue rounded-lg font-bold shadow-sm hover:bg-surface-container-high active:scale-95 transition-all shrink-0 border border-outline-variant/20"
          :class="{
            'opacity-45 cursor-not-allowed hover:text-on-surface-variant hover:bg-surface-container-low/50 active:scale-100':
              !canExport ||
              exportRunning ||
              exportPreparing ||
              projectPreviewRunning ||
              assetVideoPreprocessBusy ||
              materialProcessingBusy,
          }"
          type="button"
          :disabled="
            !canExport ||
            exportRunning ||
            exportPreparing ||
            projectPreviewRunning ||
            assetVideoPreprocessBusy ||
            materialProcessingBusy
          "
          @click="showExportConfirmation"
        >
          <span class="text-[13px] uppercase tracking-wide whitespace-nowrap">
            {{ exportPreparing ? '准备中...' : '导出' }}
          </span>
        </button>
        <AccountCenterMenu
          :refresh-key="userInfoRevision"
          @logout="handleAccountLogout"
          @activate-auto-mode="activateAutoMode"
        />
      </div>

      <div
        class="h-14 category-toolbar border-b border-primary/10 flex items-center px-6 gap-4 overflow-x-auto no-scrollbar"
      >
        <span
          class="text-on-surface-variant font-label-caps text-[16px] uppercase shrink-0 whitespace-nowrap"
          >模板主题</span
        >
        <div class="category-container flex items-center gap-2 shrink-0">
          <button
            v-for="(category, index) in categories"
            :key="category.categoryId || category.categoryName || index"
            class="category-btn flex items-center gap-2 px-4 py-1.5 rounded-full border text-[12px] font-bold whitespace-nowrap transition-all duration-300"
            :class="
              activeCategory === index
                ? 'bg-electric-blue text-white border-white active-glow'
                : 'border-outline-variant/30 bg-white/5 text-on-surface-variant hover:border-electric-blue/50 hover:text-electric-blue'
            "
            @click="selectCategory(index)"
          >
            <span>{{ category.categoryName || category.categoryId }}</span>
          </button>
        </div>
        <div class="flex-1"></div>
        <button
          class="category-btn flex items-center gap-2 px-4 py-1.5 rounded-full border text-[12px] font-bold whitespace-nowrap transition-all duration-300 shrink-0 border-outline-variant/30 bg-white/5 text-on-surface-variant hover:border-electric-blue/50 hover:text-electric-blue"
          type="button"
          @click="showFinishedLibrary"
        >
          <span>收藏夹</span>
        </button>
        <div class="relative max-w-[200px] shrink-0">
          <AppIcon
            name="search"
            :size="16"
            class="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant/50"
          />
          <input
            v-model="templateSearchKeyword"
            class="w-full bg-surface-container-lowest/50 border border-outline-variant/30 rounded-full pl-9 pr-4 py-1.5 text-[11px] focus:border-electric-blue/50 focus:bg-surface-container-lowest outline-none transition-all text-on-surface placeholder:text-on-surface-variant/40"
            placeholder="搜索主题..."
            type="text"
            @keydown.enter.prevent="searchTemplatesNow"
          />
        </div>
      </div>
    </header>

    <main class="h-[calc(100vh-120px)] flex flex-col mt-[120px]">
      <div class="flex-1 flex overflow-hidden relative">
        <button
          v-if="sidebarToggleVisible"
          class="absolute top-1/2 -translate-y-1/2 z-[160] bg-surface-container-high border border-outline-variant text-white w-6 h-12 flex items-center justify-center shadow-lg hover:bg-surface-container-highest transition-all duration-300 group"
          :class="
            sidebarHidden
              ? 'left-0 translate-x-0 rounded-r-full'
              : 'left-72 -translate-x-full rounded-l-full'
          "
          type="button"
          :aria-label="sidebarHidden ? '展开视频列表' : '收起视频列表'"
          :title="sidebarHidden ? '展开视频列表' : '收起视频列表'"
          @click="toggleSidebar()"
        >
          <AppIcon
            :name="sidebarHidden ? 'chevron_right' : 'chevron_left'"
            :size="18"
            class="group-hover:scale-110"
          />
        </button>

        <aside
          class="w-72 flex flex-col z-[150] h-full shrink-0 relative shadow-2xl"
          :class="{ 'hidden-sidebar': sidebarHidden }"
        >
          <div
            class="p-4 border-b border-white/5 flex justify-between items-center bg-white/5"
          >
            <h2
              class="font-header-section text-body-md font-bold text-on-surface flex items-center gap-2 whitespace-nowrap flex-1 overflow-hidden"
            >
              <div class="flex flex-col overflow-hidden">
                <span
                  v-if="currentViewState === 'import'"
                  class="text-[17px] text-on-surface tracking-normal truncate"
                  >{{ activeTemplateName }}</span
                >
                <span
                  v-else
                  class="text-[12px] text-on-surface-variant/60 uppercase tracking-[0.18em]"
                  >{{ sidebarContextLabel }}</span
                >
                <span
                  class="tracking-[0.18em] truncate"
                  :class="
                    currentViewState === 'import'
                      ? 'text-[14px] text-on-surface-variant/80'
                      : 'text-[17px]'
                  "
                  >{{ sidebarTitle }}</span
                >
              </div>
              <div class="flex-1"></div>
              <button
                v-if="
                  currentViewState === 'segments' ||
                  (currentViewState === 'import' && !editingFromDraftLibrary)
                "
                class="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-electric-blue text-[12px] text-white font-bold shrink-0 hover:brightness-110 active:scale-95 transition-all"
                type="button"
                @click="handleSidebarBack"
              >
                <span class="text-[11px]">返回</span>
                <AppIcon name="arrow_forward" :size="18" />
              </button>
            </h2>
          </div>
          <div
            v-if="
              currentViewState === 'import' &&
              showDrawLotsSubtitleEditor &&
              !activeProjectReadOnly
            "
            class="flex flex-col gap-2 border-b border-white/5 bg-surface-container-low px-3 py-2"
          >
            <div class="flex items-center gap-2">
              <label
                class="w-[52px] shrink-0 whitespace-nowrap text-[10px] font-bold text-on-surface-variant"
                for="catch-week-item-input"
              >
                抓周物品
              </label>
              <input
                id="catch-week-item-input"
                v-model="catchWeekItemText"
                class="h-7 min-w-0 flex-1 rounded border border-outline-variant/30 bg-surface-container-lowest/50 px-2 text-[10px] text-on-surface outline-none transition-colors placeholder:text-on-surface-variant/50 focus:border-electric-blue"
                placeholder="输入抓周物品"
                type="text"
                :maxlength="drawLotsItemMaxLength || undefined"
                :disabled="subtitleApplying || materialImportRunning"
              />
            </div>
            <div class="flex items-start gap-2">
              <label
                class="w-[52px] shrink-0 whitespace-nowrap pt-1.5 text-[10px] font-bold text-on-surface-variant"
                for="catch-week-meaning-input"
              >
                物品寓意
              </label>
              <textarea
                id="catch-week-meaning-input"
                v-model="catchWeekMeaningText"
                class="min-h-14 min-w-0 flex-1 resize-y rounded border border-outline-variant/30 bg-surface-container-lowest/50 px-2 py-1.5 text-[10px] leading-4 text-on-surface outline-none transition-colors placeholder:text-on-surface-variant/50 focus:border-electric-blue"
                placeholder="输入物品寓意，可换行"
                rows="2"
                :disabled="subtitleApplying || materialImportRunning"
              ></textarea>
              <button
                class="h-7 shrink-0 whitespace-nowrap rounded bg-electric-blue px-1.5 text-[9px] font-bold text-white shadow shadow-electric-blue/20 transition-all hover:brightness-110 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                type="button"
                :disabled="subtitleApplying || materialImportRunning"
                @click="applyCatchWeekTextChange"
              >
                {{ subtitleApplying ? '应用中...' : '应用更改' }}
              </button>
            </div>
          </div>
          <div
            v-if="currentViewState === 'import' && activeProjectReadOnly"
            class="flex items-center gap-2 border-b border-white/5 bg-amber-500/10 px-3 py-2 text-[10px] font-bold text-amber-300"
          >
            <AppIcon name="lock" :size="14" />
            <span>当前工程为只读状态，仅支持预览和导出</span>
          </div>
          <div class="flex-1 overflow-y-auto custom-scrollbar flex flex-col">
            <div v-if="currentViewState === 'subtopics'" class="p-4 space-y-4">
              <h3
                v-if="selectedTemplateThemeName"
                class="text-[13px] font-bold text-on-surface-variant uppercase tracking-widest whitespace-nowrap mb-2"
              >
                {{ selectedTemplateThemeName }} > 模版名称
              </h3>
              <div
                v-if="templatesLoading"
                class="px-2 py-6 text-center text-[12px] text-on-surface-variant/70"
              >
                模板加载中...
              </div>
              <div
                v-else-if="
                  !selectedTemplateThemeName && !hasTemplateSearchKeyword
                "
                class="px-2 py-6 text-center text-[12px] text-on-surface-variant/70"
              >
                请选择模板主题
              </div>
              <div
                v-else-if="subtopics.length === 0"
                class="px-2 py-6 text-center text-[12px] text-on-surface-variant/70"
              >
                暂无模板
              </div>
              <div
                v-else
                class="subtopic-selector-grid grid grid-cols-1 gap-2 templateWrapper"
              >
                <button
                  v-for="topic in subtopics"
                  :key="topic.id"
                  class="px-3 py-2.5 rounded bg-surface-container border border-outline-variant text-on-surface-variant hover:border-electric-blue/40 hover:bg-surface-container-high transition-all flex flex-col gap-1.5 text-left group overflow-hidden"
                  :disabled="templateDetailLoading"
                  @click="openTemplatePreview(topic)"
                >
                  <div class="flex items-center gap-2">
                    <div class="text-[13px] font-bold text-on-surface truncate">
                      {{ topic.title }} ({{ topic.count }})
                    </div>
                  </div>
                  <div class="flex gap-2">
                    <span class="text-[11px] opacity-70"
                      >类数: {{ topic.materialTypeCount }}</span
                    >
                    <span class="text-[11px] opacity-70"
                      >素材数: {{ topic.material }}</span
                    >
                    <span class="text-[11px] opacity-70"
                      >时长: {{ topic.duration }}</span
                    >
                  </div>
                </button>
              </div>
            </div>
            <div
              v-else-if="currentViewState === 'segments'"
              class="p-4 space-y-4 flex flex-col h-full"
            >
              <div class="flex items-center justify-between mb-2 shrink-0">
                <h3
                  class="text-[10px] font-bold text-on-surface-variant uppercase tracking-widest"
                >
                  模板素材详情
                </h3>
              </div>
              <div
                class="flex-1 overflow-y-auto custom-scrollbar space-y-3 pt-1 templateDetailWrapper"
              >
                <div
                  v-for="collection in importSegmentCollections"
                  :key="collection.id"
                  :class="
                    collection.isGroup
                      ? 'rounded-xl border border-electric-blue/30 bg-electric-blue/5 p-2'
                      : ''
                  "
                >
                  <div
                    v-if="collection.isGroup"
                    class="px-2 py-2 mb-2 border-b border-electric-blue/20"
                  >
                    <div
                      class="w-full text-[13px] font-black text-white truncate"
                      :title="collection.name"
                    >
                      {{ collection.name }}
                    </div>
                    <div class="mt-2 flex items-center justify-between gap-3">
                      <div class="text-[10px] text-on-surface-variant">
                        {{ collection.segments.length }} 个子类
                      </div>
                      <button
                        class="h-7 w-7 rounded-md border border-white/10 bg-white/5 text-on-surface-variant hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center shrink-0"
                        type="button"
                        :title="
                          isSegmentCollectionExpanded(collection)
                            ? '折叠'
                            : '展开'
                        "
                        :aria-label="
                          isSegmentCollectionExpanded(collection)
                            ? '折叠'
                            : '展开'
                        "
                        @click.stop="toggleSegmentCollection(collection)"
                      >
                        <AppIcon
                          :name="
                            isSegmentCollectionExpanded(collection)
                              ? 'keyboard_arrow_up'
                              : 'keyboard_arrow_down'
                          "
                          :size="14"
                        />
                      </button>
                    </div>
                  </div>
                  <div
                    v-show="isSegmentCollectionExpanded(collection)"
                    :class="collection.isGroup ? 'space-y-2' : ''"
                  >
                    <div
                      v-for="segment in collection.segments"
                      :key="segment.id"
                      class="segment-card p-3 rounded bg-surface-container-high/50 border border-white/5 hover:border-electric-blue/40 transition-all transform hover:-translate-y-0.5 cursor-pointer shadow-sm"
                    >
                      <div class="text-[12px] font-bold text-on-surface">
                        {{ segment.name }}
                      </div>
                      <div class="flex flex-col gap-1 mt-1.5">
                        <div class="flex justify-between text-[10px]">
                          <span class="text-on-surface-variant">所需素材:</span>
                          <span class="text-electric-blue font-bold"
                            >{{ segment.requiredMaterialCount }} 个视频</span
                          >
                        </div>
                        <div class="flex justify-between text-[10px]">
                          <span class="text-on-surface-variant">素材时长:</span>
                          <span class="text-electric-blue font-bold">{{
                            segment.durationRange || '--'
                          }}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div v-else class="p-4 space-y-4 flex flex-col h-full">
              <div
                ref="importVideoListScrollRef"
                class="flex-1 overflow-y-auto custom-scrollbar space-y-3 p-1"
              >
                <template v-if="currentViewState === 'finished'">
                  <div
                    class="px-3 py-8 text-center text-[12px] text-on-surface-variant/70"
                  >
                    暂无视频
                  </div>
                </template>
                <template v-else>
                  <div
                    v-for="collection in importSegmentCollections"
                    :key="collection.id"
                    :class="
                      collection.isGroup
                        ? 'rounded-xl border border-electric-blue/35 bg-electric-blue/5 overflow-hidden mb-3 shadow-lg shadow-black/10'
                        : ''
                    "
                  >
                    <div
                      v-if="collection.isGroup"
                      class="p-3 border-b border-electric-blue/20 bg-electric-blue/10"
                    >
                      <div
                        class="w-full text-[13px] font-black text-white truncate"
                        :title="collection.name"
                      >
                        {{ collection.name }}
                      </div>
                      <div class="mt-2 flex items-center justify-between gap-3">
                        <div class="text-[10px] text-on-surface-variant">
                          {{ collection.segments.length }} 个子类
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                          <button
                            v-if="
                              isOneClickImportCancelVisible({
                                kind: 'group',
                                value: collection,
                              })
                            "
                            class="px-3 py-1.5 text-[11px] font-bold rounded-md flex items-center gap-1 transition-colors bg-red-500/15 text-red-300 border border-red-400/30 hover:bg-red-500/25"
                            type="button"
                            @click="
                              cancelOneClickImport({
                                kind: 'group',
                                value: collection,
                              })
                            "
                          >
                            取消导入
                          </button>
                          <button
                            v-else
                            class="px-3 py-1.5 text-[11px] font-bold rounded-md flex items-center gap-1 transition-colors bg-electric-blue text-white shadow-lg shadow-electric-blue/10 hover:brightness-110 disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed disabled:pointer-events-none disabled:shadow-none"
                            type="button"
                            :disabled="
                              activeProjectReadOnly || materialImportRunning
                            "
                            @click="requestGroupOneClickImport(collection)"
                          >
                            {{ `一键导入 (${collection.count})` }}
                          </button>
                          <button
                            class="h-7 w-7 rounded-md border border-white/10 bg-white/5 text-on-surface-variant hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center"
                            type="button"
                            :title="
                              isSegmentCollectionExpanded(collection)
                                ? '折叠'
                                : '展开'
                            "
                            :aria-label="
                              isSegmentCollectionExpanded(collection)
                                ? '折叠'
                                : '展开'
                            "
                            @click.stop="toggleSegmentCollection(collection)"
                          >
                            <AppIcon
                              :name="
                                isSegmentCollectionExpanded(collection)
                                  ? 'keyboard_arrow_up'
                                  : 'keyboard_arrow_down'
                              "
                              :size="14"
                            />
                          </button>
                        </div>
                      </div>
                    </div>
                    <div
                      v-show="isSegmentCollectionExpanded(collection)"
                      :class="collection.isGroup ? 'p-2 space-y-2' : ''"
                    >
                      <div
                        v-for="style in collection.segments"
                        :key="style.id"
                        class="videoList rounded-lg bg-surface-container-low border border-white/5 overflow-hidden shadow-sm"
                        :class="{ 'mb-3': !collection.isGroup }"
                      >
                        <div
                          class="flex items-center justify-between gap-3 p-3 bg-white/5"
                        >
                          <div class="min-w-0 flex-1">
                            <div
                              class="text-[13px] font-bold text-white truncate"
                              :title="style.name"
                            >
                              {{ style.name }}
                            </div>
                          </div>
                          <button
                            v-if="
                              isOneClickImportCancelVisible({
                                kind: 'segment',
                                value: style,
                              })
                            "
                            class="px-3 py-1.5 text-[11px] font-bold rounded-md flex items-center gap-1 shrink-0 transition-colors bg-red-500/15 text-red-300 border border-red-400/30 hover:bg-red-500/25"
                            type="button"
                            @click="
                              cancelOneClickImport({
                                kind: 'segment',
                                value: style,
                              })
                            "
                          >
                            取消导入
                          </button>
                          <button
                            v-else
                            class="px-3 py-1.5 text-[11px] font-bold rounded-md flex items-center gap-1 shrink-0 transition-colors bg-electric-blue text-white shadow-lg shadow-electric-blue/10 hover:brightness-110 disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed disabled:pointer-events-none disabled:shadow-none"
                            type="button"
                            :disabled="
                              activeProjectReadOnly ||
                              materialImportRunning ||
                              isSpecialMediaAssetUploading(style)
                            "
                            :aria-busy="isSpecialMediaAssetUploading(style)"
                            @click="requestOneClickImport(style)"
                          >
                            <AppIcon
                              v-if="isSpecialMediaAssetUploading(style)"
                              name="progress_activity"
                              :size="13"
                              class="start-editing-spinner"
                            />
                            {{
                              isSpecialMediaAssetTranscoding(style)
                                ? '转换中...'
                                : isSpecialMediaAssetUploading(style)
                                  ? '处理中…'
                                  : style.special
                                    ? '一键导入'
                                    : collection.isGroup
                                      ? '导入'
                                      : '一键导入'
                            }}
                          </button>
                        </div>
                        <div
                          v-if="style.videos.length"
                          class="p-3 space-y-2 border-t border-outline-variant videoContent"
                        >
                          <div
                            v-for="(video, videoIndex) in style.videos"
                            :key="getVideoItemKey(style, video, videoIndex)"
                            :ref="
                              (element) =>
                                setImportVideoItemRef(
                                  getVideoItemKey(style, video, videoIndex),
                                  element,
                                )
                            "
                            class="flex items-center justify-between p-2 rounded bg-surface-container-lowest/50 border border-white/5 hover:border-electric-blue/40 transition-all cursor-pointer group"
                            :class="{
                              'is-selected':
                                style.special
                                  ? selectedInterviewMainSegmentKey ===
                                    getVideoItemKey(style, video, videoIndex)
                                  : selectedVideoKey ===
                                    getVideoItemKey(style, video, videoIndex),
                              'is-duration-invalid': isVideoDurationInvalid(
                                style,
                                video,
                                videoIndex,
                              ),
                              'opacity-45 cursor-not-allowed hover:border-white/5':
                                isMaterialSlotProcessing(style, videoIndex),
                            }"
                            :aria-disabled="
                              isMaterialSlotProcessing(style, videoIndex)
                            "
                            @click="
                              handleMaterialVideoItemClick(
                                style,
                                video,
                                videoIndex,
                              )
                            "
                          >
                            <div class="flex items-center gap-2 min-w-0">
                              <span
                                v-if="!style.special && style.videos.length >= 2"
                                class="w-5 shrink-0 text-center text-[11px] font-bold text-on-surface-variant"
                              >
                                {{ videoIndex + 1 }}
                              </span>
                              <AppIcon
                                name="smart_display"
                                :size="18"
                                class="shrink-0"
                                :class="
                                  isMaterialSlotProcessing(style, videoIndex)
                                    ? 'text-on-surface-variant'
                                    : 'text-primary'
                                "
                              />
                              <div class="min-w-0">
                                <div
                                  class="text-[12px] truncate"
                                  :class="
                                    isMaterialSlotProcessing(style, videoIndex)
                                      ? 'text-on-surface-variant'
                                      : isProjectImportedVideo(video)
                                      ? 'text-electric-blue'
                                      : 'text-white'
                                  "
                                >
                                  {{
                                    getMaterialSlotDisplayName(
                                      style,
                                      video,
                                      videoIndex,
                                    )
                                  }}
                                </div>
                                <div
                                  class="text-[10px] text-on-surface-variant"
                                >
                                  <template
                                    v-if="
                                      isMaterialSlotProcessing(
                                        style,
                                        videoIndex,
                                      )
                                    "
                                  >
                                    {{
                                      getMaterialSlotStatusLabel(
                                        style,
                                        videoIndex,
                                      )
                                    }}
                                  </template>
                                  <template v-else>
                                    时长：{{
                                      getVideoRequiredDurationLabel(video)
                                    }}
                                  </template>
                                </div>
                                <input
                                  v-if="style.special && video.segmentKey"
                                  :value="video.prompt || ''"
                                  class="mt-1 w-full h-7 bg-surface-container-lowest/50 border border-outline-variant/30 rounded px-2 text-[10px] text-on-surface placeholder:text-on-surface-variant/50 focus:border-electric-blue outline-none transition-colors"
                                  type="text"
                                  placeholder="输入该采访片段的提示词"
                                  :disabled="
                                    activeProjectReadOnly || materialImportRunning
                                  "
                                  @click.stop
                                  @change="
                                    applyInterviewSegmentPrompt(
                                      video,
                                      $event.target.value,
                                    )
                                  "
                                />
                              </div>
                            </div>
                            <button
                              v-if="!style.special"
                              type="button"
                              class="px-2 py-1 rounded text-[10px] font-bold shrink-0 transition-colors bg-electric-blue/10 text-electric-blue hover:bg-electric-blue/20 disabled:opacity-40 disabled:grayscale disabled:cursor-not-allowed disabled:pointer-events-none disabled:shadow-none"
                              :disabled="
                                activeProjectReadOnly || materialImportRunning
                              "
                              @click.stop="
                                openReplaceFilePicker(style, videoIndex)
                              "
                            >
                              替换
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </template>
                <div
                  v-if="
                    currentViewState === 'import' &&
                    showPlainSubtitleEditor &&
                    !activeProjectReadOnly
                  "
                  class="timeline-title-editor flex flex-col gap-0.5 px-3 py-2 border border-white/5 rounded-lg bg-surface-container-low"
                >
                  <div class="flex items-center gap-1.5">
                    <label
                      class="text-[10px] font-bold text-on-surface-variant shrink-0 whitespace-nowrap"
                      for="subtitle-edit-input"
                    >
                      文本编辑
                    </label>
                    <input
                      id="subtitle-edit-input"
                      v-model="subtitleText"
                      class="flex-1 min-w-0 h-7 bg-surface-container-lowest/50 border border-outline-variant/30 rounded px-2 text-[10px] text-on-surface placeholder:text-on-surface-variant/50 focus:border-electric-blue outline-none transition-colors"
                      placeholder="输入副标题内容"
                      type="text"
                      :disabled="activeProjectReadOnly || materialImportRunning"
                    />
                    <button
                      class="h-6 px-1.5 bg-electric-blue text-white rounded text-[9px] font-bold shadow shadow-electric-blue/20 hover:brightness-110 active:scale-95 transition-all shrink-0 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                      type="button"
                      :disabled="
                        subtitleApplying ||
                        activeProjectReadOnly ||
                        materialImportRunning
                      "
                      @click="applySubtitleChange"
                    >
                      {{ subtitleApplying ? '应用中...' : '应用更改' }}
                    </button>
                  </div>
                  <div
                    class="w-full text-center text-[9px] text-on-surface-variant/70"
                  >
                    <span class="mr-0.5 text-red-400">*</span
                    >视频内副标题文本输入框
                  </div>
                </div>
              </div>
            </div>
          </div>
        </aside>

        <section
          class="flex-1 bg-surface-dim flex flex-col h-full overflow-hidden relative"
        >
          <div
            class="absolute inset-0 z-[190] bg-black/60 backdrop-blur-[2px] modal-fade-in"
            :class="{ hidden: !previewModalVisible }"
            @click="hidePreviewModal"
          ></div>

          <div
            v-show="mainMode === 'grid'"
            class="w-full h-full flex flex-col relative z-0"
          >
            <div class="p-6 shrink-0">
              <h2
                class="text-[18px] font-black text-on-surface flex items-center gap-2"
              >
                为您推荐
              </h2>
            </div>
            <div class="flex-1 overflow-y-auto custom-scrollbar p-6 pt-0">
              <div
                v-if="recommendationsLoading"
                class="py-10 text-center text-[12px] text-on-surface-variant/70"
              >
                推荐模板加载中...
              </div>
              <div
                v-else-if="recommendationCards.length === 0"
                class="py-10 text-center text-[12px] text-on-surface-variant/70"
              >
                暂无推荐模板
              </div>
              <div
                v-else
                class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 recommendationWrapper"
              >
                <div
                  v-for="card in recommendationCards"
                  :key="card.id"
                  class="group relative aspect-[16/9] bg-surface-container-high rounded-xl overflow-hidden border border-white/5 hover:border-electric-blue/60 transition-all cursor-pointer shadow-lg hover:shadow-electric-blue/10"
                  @click="openTemplatePreview(card)"
                >
                  <button
                    class="absolute top-2 right-2 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-black/40 backdrop-blur-md transition-colors"
                    :class="
                      isTemplateFavorited(card)
                        ? 'text-yellow-400 hover:text-yellow-300'
                        : 'text-white hover:text-white'
                    "
                    type="button"
                    @click.stop="toggleTemplateFavorite(card)"
                  >
                    <AppIcon
                      :name="
                        isTemplateFavoriteUpdating(card)
                          ? 'progress_activity'
                          : 'star'
                      "
                      :size="21"
                      :filled="
                        isTemplateFavorited(card) &&
                        !isTemplateFavoriteUpdating(card)
                      "
                      :class="{
                        'start-editing-spinner':
                          isTemplateFavoriteUpdating(card),
                      }"
                    />
                  </button>
                  <img
                    v-if="Number(card.score || 0) !== 0"
                    alt="热门推荐"
                    class="pointer-events-none absolute top-12 right-2 z-20 h-8 w-8 object-contain"
                    :src="hotImage"
                  />
                  <img
                    v-if="card.image"
                    :alt="card.title"
                    class="w-full h-full object-contain opacity-70"
                    :src="card.image"
                  />
                  <div class="absolute inset-0 flex flex-col justify-end p-4">
                    <div class="text-[14px] font-black text-white">
                      {{ card.title }}
                    </div>
                    <div class="text-[10px] text-white/60">{{ card.meta }}</div>
                  </div>
                  <div
                    v-if="card.badge"
                    class="absolute top-2 right-11 bg-electric-blue text-white text-[9px] font-black px-2 py-0.5 rounded"
                  >
                    {{ card.badge }}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            v-show="mainMode === 'player'"
            class="w-full flex-1 min-h-0 flex flex-col"
          >
            <div
              ref="playerStageRef"
              class="flex-1 bg-black/90 flex flex-col items-center justify-center relative overflow-hidden p-2"
            >
              <VideoTransformer
                v-if="currentViewState === 'import'"
                :key="`player-transform-${selectedVideoKey}-${activeTemplateCanvas.editorWidth}x${activeTemplateCanvas.editorHeight}`"
                ref="videoTransformerRef"
                class="workspace-video-transformer"
                :source="selectedVideoSource"
                :source-name="selectedVideoName"
                :initial-time="timelinePlayheadTime"
                :initial-transform="selectedVideoTransform"
                :canvas-width="activeTemplateCanvas.editorWidth"
                :canvas-height="activeTemplateCanvas.editorHeight"
                :preview-loading="
                  beautyFramePreviewLoading || beautyVideoPreviewLoading
                "
                :video-preview-loading="beautyVideoPreviewLoading"
                :apply-loading="generatedVideoApplying"
                :properties-locked="selectedVideoPropertiesLocked"
                :project-read-only="activeProjectReadOnly"
                :edit-again-visible="activeProjectCanEditAgain"
                :edit-again-loading="projectCopying"
                :material-reset-loading="
                  materialResetting || materialImportRunning
                "
                :online-source="selectedVideoOnlineOnly"
                :interview-source="selectedVideoIsInterview"
                :interview-mode="selectedInterviewAvatarState.mode"
                :interview-avatar-loading="selectedInterviewAvatarState.loading"
                :interview-avatar-submitted="selectedInterviewAvatarState.submitted"
                :interview-source-imported="selectedInterviewSourceImported"
                :interview-video-candidates="selectedInterviewVideoCandidateState.options"
                :interview-video-candidate-index="selectedInterviewVideoCandidateState.selectedIndex"
                :interview-video-candidate-loading="
                  selectedInterviewVideoCandidateState.loading || materialProcessingBusy
                "
                :interview-sub-segments="selectedInterviewSubSegmentOptions"
                :source-refreshable="!selectedVideoIsInterview"
                :source-expires-at="selectedVideoSourceExpiresAt"
                :download-available="selectedVideoOnlineOnly"
                :download-loading="selectedVideoDownloadLoading"
                @change="handleTimelineVideoTransformChange"
                @video-loaded="handleTransformerVideoLoaded"
                @playback-change="updateTransformerVideoControls"
                @timeupdate="updateTransformerVideoControls"
                @preview-request="handleBeautyPreviewRequest"
                @restore-request="handleRestoreAssetProperties"
                @apply-request="handleApplyGeneratedVideo"
                @material-reset-request="handleMaterialResetRequest"
                @edit-again-request="handleEditPaidProjectAgain"
                @layout-change="schedulePlayerResize"
                @source-refresh-request="handleTransformerSourceRefreshRequest"
                @download-request="downloadSelectedOnlineVideo"
                @interview-mode-change="handleInterviewModeChange"
                @interview-video-candidate-change="handleInterviewVideoCandidateChange"
                @interview-sub-segment-select="handleInterviewSubSegmentSelect"
                @error="handleTransformerError"
              >
                <template #timeline>
                  <div
                    class="timeline-settings-track"
                    :class="{
                      'is-disabled': selectedVideoOffsetLocked,
                    }"
                    :aria-disabled="selectedVideoOffsetLocked"
                  >
                    <div class="track-title flex items-center gap-2">
                      {{ selectedStyleName }}
                    </div>
                    <div class="timeline-overview">
                      <div
                        ref="timelineRulerRef"
                        class="timeline-ruler"
                        aria-label="时间刻度"
                      >
                        <span
                          v-for="tick in timelineRulerMinorTicks"
                          :key="`minor-${tick.value}`"
                          class="timeline-ruler-tick is-minor"
                          :style="{ left: tick.left }"
                        ></span>
                        <span
                          v-for="tick in timelineRulerMajorTicks"
                          :key="`major-${tick.value}`"
                          class="timeline-ruler-tick is-major"
                          :style="{ left: tick.left }"
                        ></span>
                        <span
                          v-for="tick in timelineRulerMajorTicks"
                          :key="`label-${tick.value}`"
                          class="timeline-ruler-label"
                          :class="{
                            'is-start': tick.value === 0,
                            'is-end':
                              Math.abs(
                                tick.value - timelineRulerScale.totalDuration,
                              ) < 0.0001,
                          }"
                          :style="{ left: tick.left }"
                        >
                          {{ formatTimelineRulerTick(tick.value) }}
                        </span>
                      </div>
                      <button
                        class="timeline-playhead"
                        :class="{ 'is-dragging': timelinePlayheadDragging }"
                        :style="{ left: timelinePlayheadPercent }"
                        type="button"
                        aria-label="时间轴播放指针"
                        @pointerdown="startTimelinePlayheadDrag"
                      >
                        <span class="timeline-playhead-handle"></span>
                        <span class="timeline-playhead-line"></span>
                      </button>
                      <div class="clips-row relative h-11">
                        <div ref="timelineTrackRef" class="duration-track">
                          <div
                            class="duration-selection bg-electric-blue/20 border-2 border-electric-blue rounded-md flex items-center px-2 shadow-[0_0_15px_rgba(74,142,255,0.25)]"
                            :class="{
                              'is-dragging': timelineDragging,
                              'opacity-50 cursor-not-allowed': selectedVideoOffsetLocked,
                            }"
                            :style="{
                              ...timelineSelectionStyle,
                              boxShadow:
                                timelinePulse && !timelineDragging
                                  ? '0 0 20px rgba(74,142,255,0.45)'
                                  : '0 0 15px rgba(74,142,255,0.25)',
                            }"
                            @pointerdown="startTimelineDrag"
                          >
                            <div
                              class="flex h-full w-full min-w-0 flex-col justify-between px-1.5 py-0.5"
                            >
                              <div class="flex min-w-0 items-center gap-1.5">
                                <span
                                  class="truncate text-[10px] font-bold tracking-wide text-white"
                                  >{{ selectedClipTitle }}</span
                                >
                              </div>
                              <div class="duration-meta-row">
                                <span
                                  class="duration-meta-duration text-[8px] font-bold text-primary"
                                  >时长：{{
                                    timelineSelectedDurationLabel
                                  }}</span
                                >
                                <span
                                  class="duration-meta-range text-[8px] font-medium text-white/90 font-code-data tracking-tighter"
                                  >{{ timelineRangeLabel }}</span
                                >
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </template>
              </VideoTransformer>
              <div
                v-else
                ref="playerWrapperRef"
                class="playerWrapper group relative rounded-xl overflow-hidden shadow-2xl border border-white/10"
              >
                <video
                  :key="selectedVideoSource"
                  ref="mainVideoRef"
                  class="w-full h-full object-cover bg-black"
                  playsinline
                  preload="auto"
                  @loadeddata="handleMainVideoLoadedData"
                  @timeupdate="updatePlayerControls"
                  @play="updatePlayerControls"
                  @pause="updatePlayerControls"
                  @volumechange="updatePlayerControls"
                  @ratechange="updatePlayerControls"
                >
                  <source
                    v-if="selectedVideoSource"
                    :src="selectedVideoSource"
                    :type="getVideoSourceType(selectedVideoSource)"
                  />
                </video>
                <div
                  class="absolute inset-0 flex items-center justify-center opacity-0 pointer-events-none transition-opacity duration-200 group-hover:opacity-100 group-hover:pointer-events-auto"
                >
                  <button
                    class="w-20 h-20 bg-black/45 rounded-full flex items-center justify-center border border-white/20 hover:scale-105 transition-transform shadow-2xl"
                    @click="togglePlayerPlayback"
                  >
                    <AppIcon
                      :name="playerPaused ? 'play_arrow' : 'pause'"
                      :size="48"
                      class="text-white"
                      filled
                    />
                  </button>
                </div>
                <div
                  class="finished-playback-controls absolute inset-x-0 bottom-0 px-4 pt-10 pb-4"
                  :class="{ hidden: !showFinishedControls }"
                >
                  <div
                    class="finished-progress-track mb-3 cursor-pointer"
                    @click="seekPlayerTo"
                  >
                    <div
                      class="finished-progress-fill"
                      :style="{ width: `${playerProgress}%` }"
                    ></div>
                  </div>
                  <div class="flex items-center gap-3 text-white">
                    <button
                      class="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors"
                      @click="seekPlayerBy(-10)"
                    >
                      <AppIcon name="replay_10" :size="18" />
                    </button>
                    <button
                      class="w-9 h-9 rounded-full bg-electric-blue hover:brightness-110 flex items-center justify-center shadow-lg shadow-electric-blue/20 transition-all"
                      @click="togglePlayerPlayback"
                    >
                      <AppIcon
                        :name="playerPaused ? 'play_arrow' : 'pause'"
                        :size="22"
                        filled
                      />
                    </button>
                    <button
                      class="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors"
                      @click="seekPlayerBy(10)"
                    >
                      <AppIcon name="forward_10" :size="18" />
                    </button>
                    <div class="text-[11px] font-code-data text-white/80">
                      {{ playerTimeLabel }}
                    </div>
                    <div class="flex-1"></div>
                    <button
                      class="px-2.5 h-8 rounded bg-white/10 hover:bg-white/20 text-[11px] font-bold transition-colors"
                      @click="cyclePlayerSpeed"
                    >
                      {{ playerSpeed.toFixed(1) }}x
                    </button>
                    <button
                      class="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition-colors"
                      @click="togglePlayerMute"
                    >
                      <AppIcon
                        :name="playerMuted ? 'volume_off' : 'volume_up'"
                        :size="18"
                      />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <Teleport defer to="#global-timeline-slot">
            <div
              class="timeline-dock relative shrink-0"
              :class="{ 'timeline-collapsed': timelineCollapsed }"
            >
              <button
                v-if="timelineToggleVisible"
                class="absolute left-1/2 -translate-x-1/2 z-[70] h-7 w-12 rounded-t-full bg-surface-container-high border border-outline-variant text-white shadow-lg flex items-center justify-center transition-all duration-200"
                :class="timelineCollapsed ? 'top-[-28px]' : 'top-0'"
                @click="toggleTimelineContainer"
              >
                <AppIcon
                  :name="
                    timelineCollapsed
                      ? 'keyboard_arrow_up'
                      : 'keyboard_arrow_down'
                  "
                  :size="20"
                />
                <span class="sr-only">展开时间线</span>
              </button>
              <div
                class="timeline-panel bg-surface-container-lowest border-t border-outline-variant flex flex-col"
              >
                <div
                  class="track-area custom-scrollbar overflow-x-auto"
                  style="background: #030d25; padding: 40px 12px 12px"
                  @scroll.passive="hideNarrationPopups"
                >
                  <div class="timeline-editor-tracks">
                    <div class="audio-timeline-ruler-row">
                      <span aria-hidden="true"></span>
                      <div
                        ref="editorTimelineRulerRef"
                        class="audio-timeline-ruler"
                        aria-label="音频时间刻度"
                      >
                        <span
                          v-for="tick in audioTimelineRulerMinorTicks"
                          :key="`editor-minor-${tick.value}`"
                          class="timeline-ruler-tick is-minor"
                          :style="{ left: tick.left }"
                        ></span>
                        <span
                          v-for="tick in audioTimelineRulerMajorTicks"
                          :key="`editor-major-${tick.value}`"
                          class="timeline-ruler-tick is-major"
                          :style="{ left: tick.left }"
                        ></span>
                        <span
                          v-for="tick in audioTimelineRulerMajorTicks"
                          :key="`editor-label-${tick.value}`"
                          class="timeline-ruler-label"
                          :class="{
                            'is-start': tick.value === 0,
                            'is-end':
                              Math.abs(
                                tick.value -
                                  audioTimelineRulerScale.totalDuration,
                              ) < 0.0001,
                          }"
                          :style="{ left: tick.left }"
                        >
                          {{ formatTimelineTick(tick.value) }}
                        </span>
                        <button
                          class="timeline-playhead editor-timeline-playhead"
                          :class="{
                            'is-dragging': audioTimelinePlayheadDragging,
                          }"
                          :style="{ left: audioTimelinePlayheadPercent }"
                          type="button"
                          aria-label="音频时间轴播放指针"
                          @pointerdown="startEditorTimelinePlayheadDrag"
                        >
                          <span class="timeline-playhead-handle"></span>
                          <span class="timeline-playhead-line"></span>
                        </button>
                      </div>
                      <span aria-hidden="true"></span>
                    </div>

                    <div
                      v-for="trackRow in audioTrackRows"
                      :key="trackRow.id"
                      class="editor-track-row audio-control-track-row"
                    >
                      <div class="editor-track-label">
                        <button
                          v-if="trackRow.id === 'narration-audio'"
                          class="narration-track-play-button"
                          type="button"
                          :disabled="!narrationTrackHasPlayableMedia"
                          :aria-label="narrationTrackPlaying ? '暂停旁白轨道' : '播放旁白轨道'"
                          :title="narrationTrackPlaying ? '暂停旁白轨道' : '播放旁白轨道'"
                          @click.stop="toggleNarrationTrackPlayback"
                          @pointerdown.stop
                        >
                          <AppIcon
                            :name="narrationTrackPlaying ? 'pause' : 'play_arrow'"
                            :size="15"
                          />
                        </button>
                        <AppIcon v-else name="volume_up" :size="15" />
                        <span>{{ trackRow.label }}</span>
                      </div>
                      <div
                        class="editor-track-lane audio-track-lane"
                        :class="{ 'is-timed': trackRow.timed }"
                        :data-plan-type="
                          trackRow.timed ? narrationScenePlan?.type : undefined
                        "
                      >
                        <span
                          v-if="trackRow.timed && !trackRow.clips.length"
                          class="audio-track-empty"
                        >
                          {{
                            narrationScenePlanError
                              ? '旁白暂未加载，正在重试…'
                              : narrationScenePlanLoading
                                ? '旁白生成中…'
                                : '暂无旁白音频'
                          }}
                        </span>
                        <template v-if="trackRow.grouped">
                          <div
                            v-for="group in trackRow.groups"
                            :key="group.id"
                            class="interview-segment-group"
                            :class="{
                              'is-active': activeInterviewSegmentId === group.id,
                            }"
                            :style="group.style"
                            @mouseenter="showInterviewSegmentPopup(group, $event)"
                            @mouseleave="scheduleInterviewSegmentPopupHide"
                          >
                            <div
                              v-for="clip in group.clips"
                              :key="clip.id"
                              class="editor-track-clip audio-track-clip interview-segment-clip"
                              :class="`is-${clip.tone}`"
                              :style="clip.style"
                            >
                              <div class="audio-clip-content">
                                <span class="audio-fixed-clip-name">
                                  <span class="audio-fixed-clip-label">
                                    {{ clip.name }}
                                  </span>
                                </span>
                              </div>
                            </div>
                          </div>
                        </template>
                        <template v-else>
                          <div
                            v-for="clip in trackRow.clips"
                            :key="clip.id"
                            class="editor-track-clip audio-track-clip"
                            :class="`is-${clip.tone}`"
                            :style="clip.style"
                            @mouseenter="showNarrationClipText(clip, $event)"
                            @mouseleave="hideNarrationClipText"
                          >
                            <div class="audio-clip-content">
                              <button
                                v-if="clip.selectable === false"
                                type="button"
                                class="audio-option-play-icon narration-clip-play-icon"
                                :disabled="!clip.options[0]?.audioUrl"
                                :aria-label="
                                  narrationAudioPreviewKey === `${clip.id}:${clip.options[0]?.id}`
                                    ? `停止试听${clip.name}`
                                    : `试听${clip.name}`
                                "
                                @click.stop="toggleNarrationAudioPreview(clip.id, clip.options[0])"
                                @pointerdown.stop
                              >
                                <AppIcon
                                  :name="
                                    narrationAudioPreviewKey === `${clip.id}:${clip.options[0]?.id}`
                                      ? 'pause'
                                      : 'play_arrow'
                                  "
                                  :size="12"
                                />
                              </button>
                              <button
                                v-if="trackRow.selectable && clip.selectable !== false"
                                type="button"
                                class="audio-dropdown-trigger"
                                :class="{
                                  'is-open':
                                    activeAudioDropdownClipId === clip.id,
                                }"
                                :aria-expanded="
                                  activeAudioDropdownClipId === clip.id
                                "
                                :aria-label="`${clip.name}音频选择`"
                                :title="
                                  getSelectedNarrationAudio(clip.id)?.audioText ||
                                  clip.name
                                "
                                :disabled="
                                  projectAudioControlsLocked || !clip.options.length
                                "
                                @click.stop="
                                  toggleAudioDropdown(clip.id, $event)
                                "
                                @pointerdown.stop
                              >
                                <span class="audio-dropdown-selection">
                                  {{
                                    getSelectedNarrationAudio(clip.id)?.label ||
                                    '暂无音频'
                                  }}
                                </span>
                                <AppIcon name="expand_more" :size="11" />
                              </button>
                              <span v-else class="audio-fixed-clip-name">
                                <span class="audio-fixed-clip-label">
                                  {{
                                    clip.options?.[0]?.label || clip.name
                                  }}
                                </span>
                              </span>
                              <button
                                v-if="clip.volumeAdjustable !== false"
                                type="button"
                                class="clip-volume-icon"
                                :class="{
                                  'is-active': activeTrackVolumeId === clip.id,
                                }"
                                :disabled="projectAudioControlsLocked"
                                :aria-label="`${clip.name}音量设置`"
                                :title="`${clip.name}音量设置`"
                                @click.stop="toggleTrackVolumePopup(clip.id, $event)"
                                @pointerdown.stop
                              >
                                <AppIcon name="audio_settings" :size="12" />
                              </button>
                            </div>
                          </div>
                        </template>
                      </div>
                      <button
                        type="button"
                        class="track-volume-button"
                        :disabled="projectAudioControlsLocked"
                        :class="{
                          'is-active': activeTrackVolumeId === trackRow.id,
                        }"
                        :aria-label="`${trackRow.label}音量设置`"
                        :title="`${trackRow.label}音量设置`"
                        @click.stop="
                          toggleTrackVolumePopup(trackRow.id, $event)
                        "
                        @pointerdown.stop
                      >
                        <AppIcon name="audio_settings" :size="14" />
                      </button>
                    </div>

                    <Teleport to="body">
                      <div
                        v-if="activeTrackVolumeId"
                        class="track-volume-popup"
                        :style="trackVolumePopupStyle"
                        @click.stop
                        @pointerdown.stop
                      >
                        <div class="track-volume-control">
                          <button
                            class="track-volume-adjust-button"
                            type="button"
                            aria-label="增大音量"
                            :disabled="trackVolumes[activeTrackVolumeId] >= 100"
                            @click="adjustTrackVolume(activeTrackVolumeId, 1)"
                          >
                            <AppIcon name="add" :size="12" />
                          </button>
                          <div
                            ref="trackVolumeProgressRef"
                            class="track-volume-progress"
                            :class="{ 'is-dragging': trackVolumeDragging }"
                            role="progressbar"
                            aria-label="当前音量"
                            aria-valuemin="0"
                            aria-valuemax="100"
                            :aria-valuenow="trackVolumes[activeTrackVolumeId]"
                            @pointerdown="startTrackVolumeDrag"
                          >
                            <span
                              :style="{
                                height: `${trackVolumes[activeTrackVolumeId]}%`,
                              }"
                            ></span>
                          </div>
                          <span class="track-volume-value" aria-live="polite">
                            {{ trackVolumes[activeTrackVolumeId] }}
                          </span>
                          <button
                            class="track-volume-adjust-button"
                            type="button"
                            aria-label="减小音量"
                            :disabled="trackVolumes[activeTrackVolumeId] <= 0"
                            @click="adjustTrackVolume(activeTrackVolumeId, -1)"
                          >
                            <AppIcon name="remove" :size="12" />
                          </button>
                        </div>
                      </div>
                    </Teleport>

                    <Teleport to="body">
                      <div
                        v-if="activeInterviewSegmentGroup"
                        class="interview-segment-popup"
                        :style="interviewSegmentPopupStyle"
                        @mouseenter="cancelInterviewSegmentPopupHide"
                        @mouseleave="scheduleInterviewSegmentPopupHide"
                        @click.stop
                        @pointerdown.stop
                      >
                        <div class="interview-segment-popup-heading">
                          店内采访段落 {{ activeInterviewSegmentGroup.segmentIndex + 1 }}
                        </div>
                        <p class="interview-segment-prompt">
                          {{ activeInterviewSegmentGroup.prompt || '暂无采访提示' }}
                        </p>
                      </div>
                    </Teleport>

                    <Teleport to="body">
                      <div
                        v-if="activeAudioDropdownClipId"
                        class="audio-dropdown-portal"
                        :class="{ 'is-text-left': audioDropdownLayout?.textOnLeft }"
                        :style="audioDropdownLayout?.style"
                        @click.stop
                        @pointerdown.stop
                      >
                        <div
                          class="audio-dropdown-menu custom-scrollbar"
                          role="listbox"
                        >
                          <div
                            v-for="option in activeNarrationAudioOptions"
                            :key="option.id"
                            class="audio-dropdown-option"
                            :class="{
                              'is-selected':
                                narrationAudioSelections[
                                  activeAudioDropdownClipId
                                ] === option.id,
                            }"
                            role="option"
                            :aria-selected="
                              narrationAudioSelections[
                                activeAudioDropdownClipId
                              ] === option.id
                            "
                            tabindex="0"
                            @mouseenter="hoveredAudioOption = option"
                            @mouseleave="hoveredAudioOption = null"
                            @focus="hoveredAudioOption = option"
                            @blur="hoveredAudioOption = null"
                            @click="
                              selectNarrationAudio(
                                activeAudioDropdownClipId,
                                option,
                              )
                            "
                            @keydown.enter.prevent="
                              selectNarrationAudio(
                                activeAudioDropdownClipId,
                                option,
                              )
                            "
                          >
                            <span class="audio-dropdown-option-name">{{
                              option.label
                            }}</span>
                            <button
                              type="button"
                              class="audio-option-play-icon"
                              :disabled="!option.audioUrl"
                              :aria-label="
                                narrationAudioPreviewKey === `${activeAudioDropdownClipId}:${option.id}`
                                  ? '停止试听' : '试听音频'
                              "
                              :title="
                                narrationAudioPreviewKey === `${activeAudioDropdownClipId}:${option.id}`
                                  ? '停止试听' : '试听音频'
                              "
                              @click.stop="
                                toggleNarrationAudioPreview(
                                  activeAudioDropdownClipId, option,
                                )
                              "
                              @pointerdown.stop
                              @keydown.stop
                            >
                              <AppIcon
                                :name="
                                  narrationAudioPreviewKey === `${activeAudioDropdownClipId}:${option.id}`
                                    ? 'pause' : 'play_arrow'
                                "
                                :size="13"
                              />
                            </button>
                          </div>
                        </div>

                        <div
                          v-if="hoveredAudioOption"
                          class="audio-option-text-popup"
                        >
                          <div class="audio-option-text-popup-heading">
                            <AppIcon name="description" :size="14" />
                            <span>{{ hoveredAudioOption.label }}</span>
                          </div>
                          <p>
                            {{
                              hoveredAudioOption.audioText ||
                              '暂无对应文本。'
                            }}
                          </p>
                        </div>
                      </div>
                    </Teleport>

                    <Teleport to="body">
                      <div
                        v-if="hoveredNarrationClipText"
                        class="audio-option-text-popup narration-clip-text-popup"
                        :style="hoveredNarrationClipText.style"
                        role="tooltip"
                      >
                        <div class="audio-option-text-popup-heading">
                          <AppIcon name="description" :size="14" />
                          <span>{{ hoveredNarrationClipText.name }}</span>
                        </div>
                        <p>{{ hoveredNarrationClipText.text }}</p>
                      </div>
                    </Teleport>

                    <div v-if="false" class="editor-track-row">
                      <div class="editor-track-label">
                        <AppIcon name="subtitles" :size="15" />
                        <span>字幕</span>
                      </div>
                      <div class="editor-track-lane subtitle-track-lane">
                        <div
                          v-for="clip in DEMO_SUBTITLE_TRACK_CLIPS"
                          :key="clip.id"
                          class="editor-track-clip subtitle-track-clip"
                          :style="clip.style"
                        >
                          <div class="subtitle-clip-content">
                            <span class="subtitle-clip-label">{{
                              clip.label
                            }}</span>
                            <button
                              type="button"
                              class="subtitle-text-button"
                              :aria-label="`查看${clip.label}完整文本`"
                              title="查看字幕文本"
                              @click.stop
                              @pointerdown.stop
                              @mouseenter="showSubtitleClipText(clip, $event)"
                              @mouseleave="hideSubtitleClipText"
                              @focus="showSubtitleClipText(clip, $event)"
                              @blur="hideSubtitleClipText"
                            >
                              <AppIcon name="description" :size="12" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    <Teleport to="body">
                      <div
                        v-if="hoveredSubtitleClip"
                        class="subtitle-text-popup"
                        :style="subtitleTextPopupStyle"
                      >
                        <div class="subtitle-text-popup-heading">
                          <AppIcon name="subtitles" :size="14" />
                          <span>{{ hoveredSubtitleClip.label }}</span>
                        </div>
                        <p>{{ hoveredSubtitleClip.text }}</p>
                      </div>
                    </Teleport>
                  </div>

                </div>
              </div>
            </div>
          </Teleport>

          <div
            class="absolute inset-0 z-[200] flex items-center justify-center"
            :class="{ hidden: !previewModalVisible }"
          >
            <div class="relative w-full max-w-4xl mx-4">
              <div
                class="relative w-full bg-surface-container rounded-2xl overflow-hidden shadow-[0_30px_90px_rgba(0,0,0,0.8)] border border-electric-blue/20 modal-pop-in"
              >
                <div
                  class="absolute top-4 right-4 z-30 flex items-center gap-3"
                >
                  <button
                    class="p-2 bg-black/50 backdrop-blur-md rounded-full transition-colors group"
                    :class="
                      previewFavorited
                        ? 'text-yellow-400 hover:text-yellow-300'
                        : 'text-white/80 hover:text-white'
                    "
                    type="button"
                    :disabled="
                      isTemplateFavoriteUpdating({ id: activeTemplateId })
                    "
                    @click.stop="togglePreviewFavorite"
                  >
                    <AppIcon
                      :name="
                        isTemplateFavoriteUpdating({ id: activeTemplateId })
                          ? 'progress_activity'
                          : 'star'
                      "
                      :size="24"
                      :filled="
                        previewFavorited &&
                        !isTemplateFavoriteUpdating({ id: activeTemplateId })
                      "
                      class="group-hover:scale-110"
                      :class="{
                        'start-editing-spinner': isTemplateFavoriteUpdating({
                          id: activeTemplateId,
                        }),
                      }"
                    />
                  </button>
                  <button
                    class="p-2 bg-black/50 backdrop-blur-md rounded-full text-white/80 hover:text-white transition-colors group"
                    type="button"
                    @click="hidePreviewModal"
                  >
                    <AppIcon
                      name="close"
                      :size="24"
                      class="group-hover:scale-110"
                    />
                  </button>
                </div>
                <div
                  class="bg-black flex items-center justify-center relative group cursor-pointer"
                >
                  <div
                    class="relative w-full max-h-[70vh] group cursor-pointer"
                    :style="modalPreviewFrameStyle"
                  >
                    <video
                      :key="activeTemplateDemoSource"
                      ref="modalVideoRef"
                      class="w-full h-full object-contain"
                      playsinline
                      preload="metadata"
                      @loadedmetadata="handleModalVideoLoadedMetadata"
                      @timeupdate="updateModalPreviewControls"
                      @play="updateModalPreviewControls"
                      @pause="updateModalPreviewControls"
                      @ended="updateModalPreviewControls"
                      @error="handleModalVideoError"
                    >
                      <source
                        v-if="activeTemplateDemoSource"
                        :src="activeTemplateDemoSource"
                        :type="getVideoSourceType(activeTemplateDemoSource)"
                      />
                    </video>
                    <div
                      class="absolute inset-0 flex items-center justify-center opacity-0 pointer-events-none transition-opacity duration-200 group-hover:opacity-100 group-hover:pointer-events-auto"
                    >
                      <button
                        class="w-20 h-20 bg-black/45 rounded-full flex items-center justify-center border border-white/20 hover:scale-105 transition-transform shadow-2xl"
                        @click="toggleModalPreviewPlayback"
                      >
                        <AppIcon
                          :name="modalPaused ? 'play_arrow' : 'pause'"
                          :size="48"
                          class="text-white"
                          filled
                        />
                      </button>
                    </div>
                    <div
                      class="modal-preview-progress absolute inset-x-4 bottom-4 cursor-pointer"
                      :class="{ 'is-dragging': modalPreviewProgressDragging }"
                      @pointerdown="startModalPreviewProgressDrag"
                    >
                      <div
                        class="finished-progress-fill"
                        :style="{ width: `${modalProgress}%` }"
                      ></div>
                      <span
                        class="modal-preview-progress-thumb"
                        :style="{ left: `${modalProgress}%` }"
                      ></span>
                    </div>
                  </div>
                </div>
                <div
                  class="p-6 flex items-center justify-between bg-surface-container-lowest/80 border-t border-white/5"
                >
                  <div class="min-w-0 flex-1">
                    <h3 class="text-lg font-black text-on-surface">
                      {{ previewTitle }}
                    </h3>
                  </div>
                  <div
                    class="flex items-center justify-center gap-16 px-8 py-2 rounded-full bg-white/5 border border-white/10 min-w-[420px]"
                  >
                    <button
                      class="w-16 h-9 rounded-full bg-white/5 border border-white/10 text-[12px] font-bold text-white/80 hover:bg-white/10 hover:text-white transition-colors"
                      type="button"
                      @click="cycleModalPlaybackRate"
                    >
                      {{ modalPlaybackRate }}x
                    </button>
                    <button
                      class="w-11 h-11 rounded-full bg-electric-blue text-white hover:brightness-110 active:scale-95 transition-all shadow-lg shadow-electric-blue/20 flex items-center justify-center"
                      type="button"
                      @click="toggleModalPreviewPlayback"
                    >
                      <AppIcon
                        :name="modalPaused ? 'play_arrow' : 'pause'"
                        :size="28"
                        filled
                      />
                    </button>
                    <button
                      class="w-16 h-9 rounded-full bg-white/5 border border-white/10 text-white/80 hover:bg-white/10 hover:text-white transition-colors flex items-center justify-center"
                      type="button"
                      @click="seekModalPreviewBy(5)"
                    >
                      <AppIcon name="fast_forward" :size="22" />
                    </button>
                  </div>
                  <div class="flex items-center gap-4 flex-1 justify-end">
                    <button
                      class="px-10 py-3 bg-electric-blue text-white rounded-lg font-bold text-[16px] shadow-2xl shadow-electric-blue/30 hover:brightness-110 active:scale-95 transition-all uppercase disabled:opacity-70 disabled:cursor-not-allowed disabled:active:scale-100 inline-flex items-center gap-2"
                      :disabled="startEditingLoading"
                      @click="confirmSelection"
                    >
                      <AppIcon
                        v-if="startEditingLoading"
                        name="progress_activity"
                        :size="20"
                        class="start-editing-spinner"
                      />
                      {{ startEditingLoading ? '正在加载' : '开始编辑' }}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            class="fixed inset-0 z-[410] flex items-center justify-center"
            :class="{ hidden: !importOverwriteConfirmVisible }"
          >
            <div class="absolute inset-0 bg-black/50"></div>
            <div
              class="relative w-full max-w-sm bg-surface-container-highest rounded-2xl p-7 border border-white/10 shadow-2xl modal-pop-in"
            >
              <button
                class="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-white/10 hover:text-white"
                type="button"
                title="关闭并取消导入"
                aria-label="关闭并取消导入"
                @click="closeImportOverwriteConfirm"
              >
                <AppIcon name="close" :size="18" />
              </button>
              <div class="flex flex-col items-center text-center gap-5">
                <div>
                  <h3 class="text-lg font-black text-white mb-2">
                    该素材集已有 {{ overwriteImportPromptCount }} 个视频
                  </h3>
                  <p class="text-[12px] leading-5 text-on-surface-variant">
                    您本次导入的新视频，将如何处理？
                  </p>
                </div>
                <div class="grid grid-cols-2 gap-3 w-full">
                  <button
                    class="h-11 rounded-xl bg-white/5 text-on-surface-variant text-[13px] font-bold hover:bg-white/10 hover:text-white transition-all active:scale-95"
                    type="button"
                    @click="confirmImportOverwrite"
                  >
                    替换已有
                  </button>
                  <button
                    class="h-11 rounded-xl bg-electric-blue text-white text-[13px] font-bold hover:brightness-110 transition-all active:scale-95 shadow-lg shadow-electric-blue/20"
                    type="button"
                    @click="chooseFillRemainingImportSlots"
                  >
                    补充空缺
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div
            class="fixed inset-0 z-[415] flex items-center justify-center"
            :class="{ hidden: !importRepeatConfirmVisible }"
          >
            <div class="absolute inset-0 bg-black/50"></div>
            <div
              class="relative w-full max-w-sm bg-surface-container-highest rounded-2xl p-7 border border-white/10 shadow-2xl modal-pop-in"
            >
              <button
                class="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full text-on-surface-variant transition-colors hover:bg-white/10 hover:text-white"
                type="button"
                title="关闭并取消导入"
                aria-label="关闭并取消导入"
                @click="closeRepeatImportConfirm"
              >
                <AppIcon name="close" :size="18" />
              </button>
              <div class="flex flex-col items-center text-center gap-5">
                <div>
                  <h3 class="text-lg font-black text-white mb-2">
                    数量不够，还缺
                    {{ repeatImportPromptInfo.missingCount }} 个视频
                  </h3>
                  <div
                    class="text-[12px] leading-5 text-on-surface-variant space-y-1"
                  >
                    <p>
                      您只选了
                      {{ repeatImportPromptInfo.selectedCount }}
                      个视频，但该素材集需要
                      {{ repeatImportPromptInfo.requiredCount }} 个。
                    </p>
                    <p>
                      是否让系统自动重复使用这
                      {{ repeatImportPromptInfo.selectedCount }}
                      个视频来循环填满所有空位？
                    </p>
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-3 w-full">
                  <button
                    class="h-11 rounded-xl bg-electric-blue text-white text-[13px] font-bold hover:brightness-110 transition-all active:scale-95 shadow-lg shadow-electric-blue/20"
                    type="button"
                    @click="resolveRepeatImport(true)"
                  >
                    循环填满
                  </button>
                  <button
                    class="h-11 rounded-xl bg-white/5 text-on-surface-variant text-[13px] font-bold hover:bg-white/10 hover:text-white transition-all active:scale-95"
                    type="button"
                    @click="resolveRepeatImport(false)"
                  >
                    只导这些
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div
            class="fixed inset-0 z-[425] flex items-center justify-center"
            :class="{ hidden: !newbornBeautyConfirmVisible }"
          >
            <div class="absolute inset-0 bg-black/50"></div>
            <div
              class="relative w-full max-w-sm bg-surface-container-highest rounded-2xl p-7 border border-white/10 shadow-2xl modal-pop-in"
            >
              <div class="flex flex-col gap-5">
                <div class="text-center">
                  <h3 class="text-lg font-black text-white mb-2">
                    新生儿素材处理
                  </h3>
                  <p class="text-[12px] leading-5 text-on-surface-variant">
                    确认后将继续导入并处理所选素材
                  </p>
                </div>
                <label
                  class="flex items-center gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-4 text-sm text-white cursor-pointer"
                >
                  <input
                    v-model="newbornBeautyApplyAll"
                    class="h-4 w-4 accent-electric-blue"
                    type="checkbox"
                    :disabled="newbornBeautyConfirming"
                  />
                  <span>对所有素材应用一键美颜参数</span>
                </label>
                <div class="grid grid-cols-2 gap-3 w-full">
                  <button
                    class="h-11 rounded-xl bg-white/5 text-on-surface-variant text-[13px] font-bold hover:bg-white/10 hover:text-white transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                    type="button"
                    :disabled="newbornBeautyConfirming"
                    @click="cancelNewbornBeautyConfirmation"
                  >
                    取消
                  </button>
                  <button
                    class="h-11 rounded-xl bg-electric-blue text-white text-[13px] font-bold hover:brightness-110 transition-all active:scale-95 shadow-lg shadow-electric-blue/20 disabled:opacity-50 disabled:cursor-not-allowed"
                    type="button"
                    :disabled="newbornBeautyConfirming"
                    @click="confirmNewbornBeautySelection"
                  >
                    {{ newbornBeautyConfirming ? '正在应用' : '确认' }}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div
            class="fixed inset-0 z-[420] flex items-center justify-center"
            :class="{ hidden: !templateDownloadVisible }"
          >
            <div class="absolute inset-0 bg-black/60 backdrop-blur-2xl"></div>
            <div
              class="relative w-full max-w-sm bg-surface-container-highest rounded-2xl p-8 border border-white/10 shadow-2xl modal-pop-in"
            >
              <div class="flex flex-col items-center text-center space-y-6">
                <div
                  class="w-16 h-16 bg-electric-blue/10 rounded-full flex items-center justify-center"
                >
                  <AppIcon
                    name="downloading"
                    :size="30"
                    class="text-electric-blue"
                  />
                </div>
                <div
                  class="circular-progress"
                  :style="{ '--progress': `${templateDownloadProgress}%` }"
                >
                  <div
                    class="absolute inset-0 flex items-center justify-center"
                  >
                    <span class="text-2xl font-black text-electric-blue"
                      >{{ Math.round(templateDownloadProgress) }}%</span
                    >
                  </div>
                </div>
                <div>
                  <h3 class="text-xl font-black text-white mb-2">
                    正在下载模板资源
                  </h3>
                  <p
                    class="text-on-surface-variant text-sm truncate max-w-[280px]"
                  >
                    {{ templateDownloadTitle }}
                  </p>
                  <p class="text-on-surface-variant/70 text-xs mt-3">
                    {{ templateDownloadStatus }}
                  </p>
                  <p
                    v-if="templateDownloadBytesLabel"
                    class="text-on-surface-variant/60 text-xs mt-1 tabular-nums"
                  >
                    {{ templateDownloadBytesLabel }}
                  </p>
                </div>
                <button
                  class="w-full py-3 bg-white/5 text-on-surface-variant font-bold rounded-xl hover:bg-white/10 hover:text-white transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                  type="button"
                  :disabled="templateDownloadCanceling"
                  @click="cancelTemplateDownload"
                >
                  {{ templateDownloadCanceling ? '正在暂停...' : '暂停下载' }}
                </button>
              </div>
            </div>
          </div>

          <WholeVideoPreviewModal
            :visible="projectPreviewModalVisible"
            :loading="projectPreviewRunning"
            :progress="projectPreviewProgress"
            :status="projectPreviewStatus"
            :source="projectPreviewSource"
            autoplay
            title="整片视频预览"
            @close="closeProjectPreviewModal"
          />

          <div
            class="fixed inset-0 z-[410] flex items-center justify-center"
            :class="{ hidden: !defaultTemplateExportConfirmVisible }"
          >
            <div class="absolute inset-0 bg-black/60 backdrop-blur-2xl"></div>
            <div
              class="relative w-full max-w-sm bg-surface-container-highest rounded-2xl p-8 border border-white/10 shadow-2xl modal-pop-in"
            >
              <div class="flex flex-col items-center text-center space-y-6">
                <div
                  class="w-16 h-16 bg-electric-blue/10 rounded-full flex items-center justify-center"
                >
                  <AppIcon
                    name="warning"
                    :size="30"
                    class="text-electric-blue"
                  />
                </div>
                <div>
                  <h3 class="text-xl font-black text-white mb-2">
                    {{ defaultTemplateConfirmTitle }}
                  </h3>
                  <p class="text-on-surface-variant text-sm">
                    {{ defaultTemplateConfirmMessage }}
                  </p>
                </div>
                <div class="flex w-full gap-3">
                  <button
                    class="flex-1 py-3 bg-transparent text-on-surface-variant font-bold rounded-xl hover:text-white transition-colors"
                    type="button"
                    @click="cancelDefaultTemplateExport"
                  >
                    取消
                  </button>
                  <button
                    class="flex-1 py-3 bg-electric-blue text-white font-bold rounded-xl hover:brightness-110 transition-all active:scale-95 shadow-lg shadow-electric-blue/20"
                    type="button"
                    @click="confirmDefaultTemplateExport"
                  >
                    确定
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div
            class="fixed inset-0 z-[400] flex items-center justify-center"
            :class="{ hidden: !exportModalVisible }"
          >
            <div class="absolute inset-0 bg-black/60 backdrop-blur-2xl"></div>
            <div
              v-if="exportState === 'confirm'"
              class="relative w-full max-w-sm bg-surface-container-highest rounded-2xl p-8 border border-white/10 shadow-2xl modal-pop-in"
            >
              <div class="flex flex-col items-center text-center space-y-6">
                <div
                  class="w-16 h-16 bg-electric-blue/10 rounded-full flex items-center justify-center"
                >
                  <AppIcon
                    name="payments"
                    :size="30"
                    class="text-electric-blue"
                  />
                </div>
                <div>
                  <h3 class="text-xl font-black text-white mb-2">
                    确认导出工程
                  </h3>
                  <p
                    v-if="exportNeedDeduct"
                    class="text-on-surface-variant text-sm"
                  >
                    本次导出将扣除
                    <span class="text-electric-blue font-bold">
                      {{ exportPreviewCredit }} 积分
                    </span>
                  </p>
                  <p
                    class="mt-2 text-[11px] text-on-surface-variant/70 break-all"
                  >
                    {{ exportSelectedPath }}
                  </p>
                </div>
                <div class="flex flex-col w-full gap-3">
                  <div class="export-video-options">
                    <label class="export-property-row">
                      <span class="export-property-label">分辨率</span>
                      <select
                        v-model="selectedExportResolutionCode"
                        class="export-property-select"
                        :disabled="exportVideoOptionsDisabled || exportVideoOptionsLoading"
                        @change="handleExportResolutionChange"
                      >
                        <option
                          v-for="option in exportVideoResolutionOptions"
                          :key="option.code"
                          :value="option.code"
                        >
                          {{ option.label }}
                        </option>
                      </select>
                    </label>
                    <label class="export-property-row">
                      <span class="export-property-label">码率</span>
                      <select
                        v-model="selectedExportBitrateKey"
                        class="export-property-select"
                        :disabled="exportVideoOptionsDisabled || exportVideoOptionsLoading"
                      >
                        <option
                          v-for="option in exportVideoBitrateOptions"
                          :key="option.key"
                          :value="option.key"
                        >
                          {{ option.label }}
                        </option>
                      </select>
                    </label>
                    <p
                      v-if="exportVideoOptionsError"
                      class="export-video-options-hint"
                    >
                      {{ exportVideoOptionsError }}
                    </p>
                  </div>
                  <button
                    class="w-full py-3 bg-electric-blue text-white font-bold rounded-xl hover:brightness-110 transition-all active:scale-95 shadow-lg shadow-electric-blue/20 disabled:opacity-50 disabled:cursor-not-allowed"
                    :disabled="exportVideoOptionsLoading"
                    @click="startExportProgress"
                  >
                    确认导出
                  </button>
                  <button
                    class="w-full py-3 bg-transparent text-on-surface-variant font-bold rounded-xl hover:text-white transition-colors"
                    @click="closeExportModal"
                  >
                    再想想
                  </button>
                </div>
              </div>
            </div>
            <div
              v-else
              class="relative w-full max-w-md bg-surface-container-highest rounded-2xl p-10 border border-white/10 shadow-2xl modal-pop-in"
            >
              <div class="flex flex-col items-center space-y-8">
                <div
                  class="circular-progress"
                  :style="{ '--progress': `${exportProgress}%` }"
                >
                  <div
                    class="absolute inset-0 flex items-center justify-center"
                  >
                    <span class="text-2xl font-black text-electric-blue"
                      >{{ exportProgress }}%</span
                    >
                  </div>
                </div>
                <div class="text-center">
                  <h3 class="text-lg font-bold text-white mb-1">
                    {{ exportStatus }}
                  </h3>
                  <p
                    v-if="exportOutputPath"
                    class="mt-2 max-w-[320px] break-all text-[11px] text-on-surface-variant/70"
                  >
                    {{ exportOutputPath }}
                  </p>
                </div>
                <div class="w-full space-y-4">
                  <div
                    class="h-1.5 w-full bg-white/5 rounded-full overflow-hidden"
                  >
                    <div
                      class="h-full bg-electric-blue transition-all duration-300 shadow-[0_0_12px_rgba(74,142,255,0.8)]"
                      :style="{ width: `${exportProgress}%` }"
                    ></div>
                  </div>
                  <button
                    v-if="exportProgress < 100"
                    class="w-full py-2.5 bg-white/5 text-on-surface-variant text-sm font-bold rounded-lg hover:bg-white/10 hover:text-white transition-all"
                    :disabled="exportRunning || exportPreparing"
                    @click="closeExportModal"
                  >
                    {{ exportRunning ? '导出中...' : exportPreparing ? '准备中...' : '关闭' }}
                  </button>
                  <template v-else>
                    <button
                      class="w-full py-3 bg-white/5 text-white font-bold rounded-xl hover:bg-white/10 transition-all active:scale-95 border border-white/10"
                      type="button"
                      @click="openExportDirectory"
                    >
                      打开导出目录
                    </button>
                    <button
                      class="w-full py-3 bg-electric-blue text-white font-bold rounded-xl hover:brightness-110 transition-all active:scale-95"
                      type="button"
                      @click="closeExportModal"
                    >
                      完成
                    </button>
                  </template>
                </div>
              </div>
            </div>
          </div>
          <div
            v-if="adaptiveDurationConfirmVisible"
            class="fixed inset-0 z-[430] flex items-center justify-center bg-black/60"
          >
            <div
              class="w-full max-w-sm rounded-2xl border border-white/10 bg-surface-container-highest p-7 shadow-2xl"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="adaptive-duration-notice-title"
            >
              <h3
                id="adaptive-duration-notice-title"
                class="mb-3 text-lg font-bold text-white"
              >
                检测到 {{ adaptiveDurationConfirmCount }} 条素材时长不足
              </h3>
              <p class="text-sm leading-6 text-on-surface-variant">
                {{ adaptiveDurationConfirmMessage }}
              </p>
              <div class="mt-6 grid grid-cols-2 gap-3">
                <button
                  class="rounded-xl bg-white/5 py-2.5 text-sm font-bold text-on-surface-variant hover:bg-white/10 hover:text-white"
                  type="button"
                  @click="cancelAdaptiveDurationConfirmation"
                >
                  取消
                </button>
                <button
                  class="rounded-xl bg-electric-blue py-2.5 text-sm font-bold text-white hover:brightness-110"
                  type="button"
                  @click="confirmAdaptiveDurationAction"
                >
                  确认
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
      <div
        v-show="GLOBAL_TIMELINE_VISIBLE"
        id="global-timeline-slot"
        class="global-timeline-slot"
      ></div>
    </main>

    <div
      class="absolute top-[120px] left-0 right-0 bottom-0 bg-background flex flex-col z-[210]"
      :class="{ hidden: !draftLibraryVisible }"
    >
      <div
        class="p-6 border-b border-white/5 flex items-center justify-between bg-surface-container/80 backdrop-blur-3xl"
      >
        <div class="flex items-center gap-4">
          <button
            class="flex items-center gap-2 text-on-surface-variant hover:text-electric-blue bg-surface-container-lowest px-3 py-1.5 rounded-lg border border-white/5 transition-all"
            @click="hideDraftLibrary"
          >
            <AppIcon name="arrow_back" :size="20" /><span
              class="text-[12px] font-bold"
              >返回</span
            >
          </button>
          <h2 class="text-xl font-black text-white flex items-center gap-2">
            工程库
          </h2>
        </div>
        <div class="flex items-end gap-2">
          <span
            class="h-9 flex items-center text-[12px] font-bold text-on-surface-variant"
            >分类</span
          >
          <div class="relative">
            <select
              v-model="draftFilter"
              class="draft-filter-select appearance-none h-9 min-w-[112px] bg-surface-container-lowest border border-white/5 rounded-md pl-3 pr-9 py-0 text-[12px] font-bold text-on-surface outline-none hover:border-electric-blue/50 focus:border-electric-blue transition-colors shadow-inner"
            >
              <option value="all">全部</option>
              <option value="editing">编辑中</option>
              <option value="exported">已导出</option>
            </select>
            <AppIcon
              name="expand_more"
              :size="18"
              class="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-electric-blue"
            />
          </div>
          <button
            class="h-9 px-3 rounded-md border border-white/5 bg-surface-container-lowest text-[12px] font-bold text-on-surface-variant hover:border-electric-blue/50 hover:text-electric-blue transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            type="button"
            :disabled="draftDeleting"
            @click="toggleDraftBatchDeleteMode"
          >
            {{ draftBatchDeleteMode ? '确定' : '批量删除' }}
          </button>
          <button
            v-if="draftBatchDeleteMode"
            class="h-9 px-3 rounded-md border border-white/5 bg-surface-container-lowest text-[12px] font-bold text-on-surface-variant hover:border-white/20 hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            type="button"
            :disabled="draftDeleting"
            @click="resetDraftBatchDelete"
          >
            取消
          </button>
        </div>
      </div>
      <div class="flex-1 overflow-y-auto custom-scrollbar p-6">
        <div
          v-if="visibleDraftProjects.length === 0"
          class="h-full min-h-[260px] flex items-center justify-center text-on-surface-variant text-sm"
        >
          暂无工程
        </div>
        <div
          class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 templateListWrapper"
        >
          <div
            v-for="project in visibleDraftProjects"
            :key="project.id"
            class="draft-project-card group relative aspect-[16/9] bg-surface-container-high rounded-xl overflow-hidden border border-white/5 hover:border-electric-blue/60 transition-all cursor-pointer shadow-lg hover:shadow-electric-blue/10"
            @click="
              draftBatchDeleteMode
                ? toggleDraftProjectSelection(project)
                : openDraftProject(project.id)
            "
          >
            <label
              v-if="draftBatchDeleteMode && getDraftProjectDeleteId(project)"
              class="absolute left-3 top-3 z-20 flex h-9 w-9 items-center justify-center cursor-pointer"
              @click.stop
            >
              <input
                class="sr-only"
                type="checkbox"
                :checked="isDraftProjectSelected(project)"
                @change="toggleDraftProjectSelection(project)"
              />
              <AppIcon
                :name="
                  isDraftProjectSelected(project)
                    ? 'check_box'
                    : 'check_box_outline_blank'
                "
                :size="26"
                :class="
                  isDraftProjectSelected(project)
                    ? 'text-electric-blue'
                    : 'text-white/50'
                "
              />
            </label>
            <img
              v-if="project.image"
              alt="draft preview"
              class="w-full h-full object-contain opacity-70 cursor-pointer"
              :src="project.image"
            />
            <div
              class="absolute inset-0 flex flex-col justify-end p-4 pointer-events-none"
            >
              <input
                v-if="!draftBatchDeleteMode && editingDraftId === project.id"
                :ref="(element) => setDraftTitleInputRef(project.id, element)"
                v-model="draftEditTitle"
                class="pointer-events-auto max-w-[180px] rounded bg-surface-container-lowest/80 border border-electric-blue/60 px-1.5 py-0.5 text-[12px] font-bold text-white outline-none disabled:opacity-60"
                :disabled="Boolean(draftRenamingId)"
                aria-label="编辑工程名称"
                @click.stop
                @keydown.enter.prevent="saveDraftTitle(project)"
                @keydown.esc.prevent="resetDraftTitleEdit"
                @blur="resetDraftTitleEdit"
              />
              <button
                v-else-if="!draftBatchDeleteMode"
                class="draft-title-btn pointer-events-auto text-left text-[14px] font-black text-white truncate hover:text-electric-blue transition-colors"
                type="button"
                title="点击编辑工程名称"
                @click.stop="startDraftTitleEdit(project)"
              >
                {{ project.title }}
              </button>
              <div
                v-else
                class="text-left text-[14px] font-black text-white truncate"
              >
                {{ project.title }}
              </div>
              <div class="text-[10px] text-white/60">
                {{ statusMeta(project.status).detail }} · {{ project.time }}
              </div>
            </div>
            <div
              class="absolute top-3 right-3 text-[11px] font-black px-3 py-1 rounded-md shadow-lg"
              :class="statusMeta(project.status).className"
            >
              {{ statusMeta(project.status).label }}
            </div>
            <div
              v-if="draftOpeningId === String(project.id)"
              class="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/65 text-white backdrop-blur-[2px]"
              role="status"
              aria-live="polite"
              @click.stop
              @pointerdown.stop
            >
              <AppIcon
                name="progress_activity"
                :size="30"
                class="start-editing-spinner text-electric-blue"
              />
              <span class="text-xs font-bold">正在打开工程...</span>
            </div>
            <button
              v-if="!draftBatchDeleteMode && getDraftProjectDeleteId(project)"
              class="absolute bottom-3 right-3 z-20 flex h-6 w-6 items-center justify-center rounded bg-[#ec4034] text-white"
              type="button"
              title="删除工程"
              @click.stop="requestSingleDraftDelete(project)"
            >
              <AppIcon name="delete" :size="15" />
            </button>
          </div>
        </div>
      </div>
    </div>

    <div
      class="fixed inset-0 z-[260] flex items-center justify-center bg-black/60 backdrop-blur-sm"
      :class="{ hidden: !draftDeleteConfirmVisible }"
    >
      <div
        class="w-[360px] max-w-[calc(100vw-32px)] rounded-2xl border border-white/10 bg-surface-container-high p-6 shadow-[0_24px_80px_rgba(0,0,0,0.45)]"
      >
        <h3 class="text-lg font-black text-white mb-3">确认删除</h3>
        <p class="text-[14px] leading-6 text-on-surface-variant">
          删除内容无法找回 是否确定删除？
        </p>
        <div class="mt-6 grid grid-cols-2 gap-3">
          <button
            class="h-10 rounded-lg border border-white/10 bg-white/5 text-[13px] font-bold text-on-surface-variant hover:bg-white/10 hover:text-white transition-colors"
            type="button"
            :disabled="draftDeleting"
            @click="cancelDraftDeleteConfirm"
          >
            取消
          </button>
          <button
            class="h-10 rounded-lg bg-[#ec4034] text-[13px] font-bold text-white hover:brightness-110 transition-all disabled:opacity-60 disabled:cursor-not-allowed"
            type="button"
            :disabled="draftDeleting"
            @click="confirmDraftBatchDelete"
          >
            {{ draftDeleting ? '删除中...' : '确定' }}
          </button>
        </div>
      </div>
    </div>

    <div
      class="absolute top-[120px] left-0 right-0 bottom-0 bg-background flex flex-col z-[220] overlay-view-enter"
      :class="{ hidden: !finishedLibraryVisible }"
    >
      <div
        class="p-6 border-b border-white/5 bg-surface-container/80 backdrop-blur-3xl space-y-4"
      >
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-4">
            <button
              class="flex items-center gap-2 text-on-surface-variant hover:text-electric-blue bg-surface-container-lowest px-3 py-1.5 rounded-lg border border-white/5 transition-all"
              type="button"
              @click="hideFinishedLibrary"
            >
              <AppIcon name="arrow_back" :size="20" />
              <span class="text-[12px] font-bold">返回</span>
            </button>
            <h2 class="text-xl font-black flex items-center gap-2 text-white">
              <span>我的收藏</span>
            </h2>
          </div>
        </div>
        <!-- <div class="flex items-center gap-3">
          <span
            class="text-[11px] text-on-surface-variant/60 font-bold uppercase tracking-wider"
            >全部分类:</span
          >
          <div class="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <button
              v-for="filter in favoriteCategoryFilters"
              :key="filter.key"
              class="px-4 py-1.5 rounded-full text-[11px] border transition-all whitespace-nowrap"
              :class="
                activeFavoriteFilter === filter.key
                  ? 'bg-electric-blue text-white font-black border-white shadow-lg shadow-electric-blue/20'
                  : 'bg-white/5 text-on-surface-variant font-bold border-white/5 hover:border-electric-blue/40'
              "
              type="button"
              @click="filterFavorites(filter.key)"
            >
              {{ filter.label }} ({{ filter.count }})
            </button>
          </div>
        </div> -->
      </div>
      <div class="flex-1 overflow-y-auto custom-scrollbar p-8">
        <div
          v-if="favoritesLoading"
          class="h-full flex items-center justify-center text-on-surface-variant/70 text-[13px]"
        >
          收藏模板加载中...
        </div>
        <div
          v-else-if="favoriteLibraryItems.length"
          class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-6"
        >
          <button
            v-for="template in favoriteLibraryItems"
            :key="getTemplateFavoriteKey(template)"
            class="group relative aspect-[16/9] bg-surface-container-high rounded-xl overflow-hidden border border-white/5 hover:border-electric-blue/60 transition-all cursor-pointer shadow-lg text-left"
            type="button"
            @click="openFavoriteTemplate(template)"
          >
            <img
              v-if="template.image"
              class="w-full h-full object-cover opacity-70 group-hover:scale-105 transition-transform duration-500"
              :src="template.image"
              alt="favorite template preview"
            />
            <div
              class="absolute inset-0 bg-gradient-to-t from-black/90 via-transparent flex flex-col justify-end p-4"
            >
              <div class="text-[13px] font-black text-white truncate">
                {{ template.title }}
              </div>
              <div class="text-[10px] text-white/60 truncate">
                {{ template.subtitle }}
              </div>
            </div>
          </button>
        </div>
        <div
          v-else
          class="h-full min-h-[320px] flex flex-col items-center justify-center text-center"
        >
          <div
            class="w-16 h-16 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center mb-4"
          >
            <AppIcon name="stars" :size="30" class="text-electric-blue" />
          </div>
          <h3 class="text-lg font-black text-white">暂无收藏模板</h3>
          <p class="text-[13px] text-on-surface-variant mt-2">
            在模板预览中点亮星标后，会显示在这里。
          </p>
        </div>
      </div>
    </div>
    <div
      v-if="favoriteTemplateUpdateNoticeVisible"
      class="fixed inset-0 z-[460] flex items-center justify-center bg-black/65 p-5 backdrop-blur-[3px]"
    >
      <section
        class="w-full max-w-md rounded-2xl border border-white/10 bg-surface-container-highest p-8 text-center shadow-2xl modal-pop-in"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="favorite-template-update-title"
        aria-describedby="favorite-template-update-message"
      >
        <div
          class="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-xl bg-electric-blue/15 text-electric-blue"
        >
          <AppIcon name="sync_problem" :size="28" />
        </div>
        <h3
          id="favorite-template-update-title"
          class="text-lg font-black text-white"
        >
          模板更新提示
        </h3>
        <p
          id="favorite-template-update-message"
          class="mt-3 break-words text-sm leading-6 text-on-surface-variant"
        >
          {{ favoriteTemplateUpdateMessage }}
        </p>
        <button
          class="mt-7 w-full rounded-xl bg-electric-blue py-2.5 text-sm font-bold text-white transition-all hover:brightness-110 active:scale-[0.98]"
          type="button"
          @click="acknowledgeFavoriteTemplateUpdateNotice"
        >
          知道了
        </button>
      </section>
    </div>
    <div
      v-if="projectTemplateUpdateNoticeVisible"
      class="fixed inset-0 z-[460] flex items-center justify-center bg-black/65 p-5 backdrop-blur-[3px]"
    >
      <section
        class="w-full max-w-md rounded-2xl border border-white/10 bg-surface-container-highest p-8 text-center shadow-2xl modal-pop-in"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="project-template-update-title"
        aria-describedby="project-template-update-message"
      >
        <div
          class="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-xl bg-electric-blue/15 text-electric-blue"
        >
          <AppIcon name="sync_problem" :size="28" />
        </div>
        <h3
          id="project-template-update-title"
          class="text-lg font-black text-white"
        >
          模板更新提示
        </h3>
        <p
          id="project-template-update-message"
          class="mt-3 break-words text-sm leading-6 text-on-surface-variant"
        >
          当前工程对应模板版本已更新
        </p>
        <button
          class="mt-7 w-full rounded-xl bg-electric-blue py-2.5 text-sm font-bold text-white transition-all hover:brightness-110 active:scale-[0.98]"
          type="button"
          @click="acknowledgeProjectTemplateUpdateNotice"
        >
          我知道了
        </button>
      </section>
    </div>
    <AutoModeDialog v-if="autoModeVisible" @close="closeAutoMode" />
  </div>
</template>

<style>
.workspace-page {
  width: 100%;
  height: 100vh;
  overflow: hidden;
  position: relative;
  background: #07122a;
}

.templateListWrapper .draft-project-card {
  box-sizing: border-box;
  border-color: rgba(255, 255, 255, 0.12);
}

.templateListWrapper .draft-project-card:hover {
  border-color: #4a8eff !important;
  box-shadow:
    0 0 0 1px rgba(74, 142, 255, 0.35),
    0 12px 30px rgba(74, 142, 255, 0.1);
}

.draft-filter-select {
  line-height: 34px;
}

.custom-scrollbar::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}

.custom-scrollbar::-webkit-scrollbar-thumb {
  background: rgba(74, 142, 255, 0.2);
  border-radius: 10px;
}

.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: rgba(74, 142, 255, 0.4);
}

.track-area {
  flex: 1 1 0;
  height: 100%;
  max-height: 100%;
  min-height: 0;
  overflow-x: auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px 12px 56px;
}

.timeline-editor-tracks {
  display: grid;
  min-width: 620px;
  gap: 5px;
  margin-bottom: 8px;
}

.audio-timeline-ruler-row {
  display: grid;
  height: 26px;
  min-width: 0;
  grid-template-columns: 88px minmax(0, 1fr) 26px;
}

.audio-timeline-ruler {
  position: relative;
  height: 26px;
  border-top: 1px solid rgba(74, 142, 255, 0.24);
  border-bottom: 1px solid rgba(74, 142, 255, 0.24);
  border-right: 1px solid rgba(217, 226, 255, 0.4);
  background: rgba(16, 27, 51, 0.72);
}

.audio-timeline-ruler .timeline-ruler-tick.is-minor {
  height: 6px;
}

.audio-timeline-ruler .timeline-ruler-tick.is-major {
  height: 12px;
}

.audio-timeline-ruler .timeline-ruler-label {
  top: 13px;
  font-size: 8px;
  line-height: 10px;
}

.audio-timeline-ruler .editor-timeline-playhead {
  z-index: 90;
}

.audio-timeline-ruler .editor-timeline-playhead .timeline-playhead-line {
  top: 8px;
  bottom: auto;
  height: 92px;
}

.editor-track-row {
  display: grid;
  height: 32px;
  min-width: 0;
  grid-template-columns: 88px minmax(0, 1fr);
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 5px;
  background: rgba(15, 25, 47, 0.82);
}

.editor-track-label {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  padding: 0 9px;
  border-right: 1px solid rgba(148, 163, 184, 0.16);
  color: rgba(203, 213, 225, 0.78);
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}

.narration-track-play-button {
  display: flex;
  width: 17px;
  height: 20px;
  flex: 0 0 17px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 3px;
  color: rgba(203, 213, 225, 0.82);
  background: transparent;
  cursor: pointer;
}

.narration-track-play-button:hover:not(:disabled),
.narration-track-play-button:focus-visible {
  outline: none;
  color: #ffffff;
  background: rgba(96, 165, 250, 0.2);
}

.narration-track-play-button:disabled {
  opacity: 0.36;
  cursor: default;
}

.export-video-options {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 6px;
  text-align: left;
}

.export-property-row {
  display: grid;
  min-height: 29px;
  grid-template-columns: 55px minmax(0, 1fr);
  align-items: center;
  gap: 7px;
}

.export-property-label {
  overflow: hidden;
  color: #b5b5b5;
  font-size: 10px;
  line-height: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.export-property-select {
  width: 100%;
  height: 25px;
  padding: 0 24px 0 7px;
  border: 1px solid #3b3b3b;
  outline: none;
  border-radius: 2px;
  color: #d7d7d7;
  background: #171717;
  font-size: 10px;
}

.export-property-select:hover:not(:disabled),
.export-property-select:focus {
  border-color: #4a8eff;
}

.export-property-select:disabled {
  opacity: 0.58;
  cursor: not-allowed;
}

.export-video-options-hint {
  margin: 0;
  color: rgba(251, 191, 36, 0.82);
  font-size: 10px;
  line-height: 1.4;
}

.audio-control-track-row {
  grid-template-columns: 88px minmax(0, 1fr) 26px;
}

.track-volume-button {
  display: flex;
  width: 26px;
  height: 100%;
  align-items: center;
  justify-content: center;
  border: 0;
  color: rgba(203, 213, 225, 0.72);
  background: transparent;
  cursor: pointer;
}

.track-volume-button:hover,
.track-volume-button.is-active {
  color: #ffffff;
  background: transparent;
}

.track-volume-popup {
  position: fixed;
  z-index: 1002;
  width: 34px;
  box-sizing: border-box;
  padding: 4px;
  border: 1px solid rgba(96, 165, 250, 0.34);
  border-radius: 6px;
  color: rgba(226, 232, 240, 0.9);
  background: #111827;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
}

.track-volume-control {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}

.track-volume-adjust-button {
  display: flex;
  width: 16px;
  height: 14px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  color: rgba(226, 232, 240, 0.78);
  background: transparent;
  cursor: pointer;
}

.track-volume-adjust-button:hover:not(:disabled) {
  color: #ffffff;
  background: transparent;
}

.track-volume-adjust-button:disabled {
  opacity: 0.36;
  cursor: default;
}

.track-volume-progress {
  position: relative;
  width: 14px;
  height: 32px;
  cursor: pointer;
  touch-action: none;
}

.track-volume-progress::before {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.2);
  content: '';
  transform: translateX(-50%);
}

.track-volume-progress span {
  position: absolute;
  bottom: 0;
  left: 50%;
  z-index: 1;
  width: 6px;
  border-radius: 999px;
  background: #60a5fa;
  box-shadow: 0 0 6px rgba(96, 165, 250, 0.35);
  transform: translateX(-50%);
  transition: height 0.12s ease;
}

.track-volume-progress.is-dragging span {
  box-shadow: 0 0 8px rgba(96, 165, 250, 0.7);
  transition: none;
}

.track-volume-value {
  min-width: 24px;
  color: rgba(226, 232, 240, 0.86);
  font-size: 8px;
  font-weight: 700;
  line-height: 9px;
  text-align: center;
}

.editor-track-lane {
  position: relative;
  min-width: 0;
  overflow: hidden;
  background:
    linear-gradient(90deg, rgba(255, 255, 255, 0.025) 1px, transparent 1px),
    #050d20;
  background-size: 40px 100%;
}

.editor-track-clip {
  position: absolute;
  top: 3px;
  bottom: 3px;
  min-width: 48px;
  overflow: hidden;
  border-radius: 3px;
}

.audio-track-lane,
.subtitle-track-lane {
  display: flex;
  align-items: center;
  gap: 0;
}

.audio-track-lane > .editor-track-clip,
.subtitle-track-lane > .editor-track-clip {
  position: relative;
  top: auto;
  bottom: auto;
  height: 24px;
  min-width: 0;
}

.audio-track-lane.is-timed > .editor-track-clip {
  position: absolute;
  top: 3px;
  bottom: 3px;
  height: auto;
  box-sizing: border-box;
}

.audio-track-empty {
  padding: 0 8px;
  color: rgba(203, 213, 225, 0.55);
  font-size: 10px;
}

.audio-track-clip {
  border: 1px solid rgba(52, 211, 153, 0.54);
  background: rgba(16, 185, 129, 0.2);
}

.interview-segment-group {
  position: absolute;
  top: 1px;
  bottom: 1px;
  min-width: 3px;
  overflow: hidden;
  box-sizing: border-box;
  border: 1px solid rgba(147, 197, 253, 0.58);
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.16);
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.interview-segment-group:hover,
.interview-segment-group.is-active {
  z-index: 2;
  border-color: rgba(147, 197, 253, 0.95);
  box-shadow: 0 0 0 1px rgba(96, 165, 250, 0.18);
}

.interview-segment-group > .interview-segment-clip {
  top: 2px;
  bottom: 2px;
  min-width: 2px;
  box-sizing: border-box;
  border-radius: 2px;
}

.audio-track-clip.is-music {
  border-color: rgba(56, 189, 248, 0.58);
  background: rgba(14, 165, 233, 0.22);
}

.audio-track-clip.is-effect {
  border-color: rgba(192, 132, 252, 0.6);
  background: rgba(168, 85, 247, 0.24);
}

.audio-track-clip.is-interview-video {
  border-color: rgba(52, 211, 153, 0.3);
  background: rgba(16, 185, 129, 0.1);
}

.interview-segment-popup {
  position: fixed;
  z-index: 1003;
  width: 286px;
  box-sizing: border-box;
  padding: 10px;
  border: 1px solid rgba(96, 165, 250, 0.46);
  border-radius: 8px;
  color: rgba(226, 232, 240, 0.94);
  background: #111827;
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.52);
}

.interview-segment-popup-heading {
  margin-bottom: 7px;
  color: rgba(147, 197, 253, 0.98);
  font-size: 11px;
  font-weight: 700;
}

.interview-segment-prompt {
  max-height: 46px;
  margin: 0;
  overflow: auto;
  color: rgba(203, 213, 225, 0.82);
  font-size: 10px;
  line-height: 1.5;
  white-space: normal;
}

.subtitle-track-clip {
  border: 1px solid rgba(96, 165, 250, 0.58);
  background: rgba(59, 130, 246, 0.24);
}

.subtitle-clip-content {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  align-items: center;
}

.subtitle-clip-label {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  padding-left: 6px;
  color: rgba(255, 255, 255, 0.92);
  font-size: 9px;
  font-weight: 700;
  text-overflow: ellipsis;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.65);
  white-space: nowrap;
}

.subtitle-text-button {
  display: flex;
  width: 20px;
  height: 100%;
  flex: 0 0 20px;
  align-items: center;
  justify-content: center;
  border: 0;
  border-left: 1px solid rgba(255, 255, 255, 0.14);
  color: rgba(191, 219, 254, 0.8);
  background: rgba(2, 6, 23, 0.16);
  cursor: pointer;
}

.subtitle-text-button:hover,
.subtitle-text-button:focus {
  outline: none;
  color: #ffffff;
  background: rgba(96, 165, 250, 0.28);
}

.subtitle-text-popup {
  position: fixed;
  z-index: 1001;
  width: 240px;
  overflow: hidden;
  border: 1px solid rgba(96, 165, 250, 0.4);
  border-radius: 6px;
  color: rgba(226, 232, 240, 0.9);
  background: #111827;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
  font-size: 11px;
  pointer-events: none;
}

.subtitle-text-popup-heading {
  display: flex;
  height: 34px;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
  color: rgba(147, 197, 253, 0.96);
  font-weight: 700;
}

.subtitle-text-popup p {
  margin: 0;
  padding: 10px;
  line-height: 1.55;
}

.audio-clip-content {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  align-items: stretch;
}

.audio-fixed-clip-name {
  display: flex;
  width: 100%;
  min-width: 0;
  align-items: center;
  overflow: hidden;
  padding: 0 3px 0 7px;
  color: rgba(255, 255, 255, 0.94);
  font-size: 9px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.audio-fixed-clip-label {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.audio-dropdown-trigger {
  display: flex;
  width: 100%;
  min-width: 0;
  align-items: center;
  gap: 2px;
  justify-content: center;
  padding: 0 4px 0 6px;
  overflow: hidden;
  border: 0;
  border-radius: 2px;
  outline: none;
  color: rgba(255, 255, 255, 0.94);
  background: transparent;
  font-size: 9px;
  font-weight: 700;
  cursor: pointer;
  transition:
    color 0.15s ease,
    background 0.15s ease;
}

.audio-dropdown-selection {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clip-volume-icon {
  display: flex;
  width: 18px;
  height: 100%;
  flex: 0 0 18px;
  align-items: center;
  justify-content: center;
  border-radius: 3px;
  color: rgba(203, 213, 225, 0.68);
  cursor: pointer;
}

.clip-volume-icon:hover,
.clip-volume-icon:focus,
.clip-volume-icon.is-active {
  outline: none;
  color: #ffffff;
  background: rgba(96, 165, 250, 0.2);
}

.audio-dropdown-trigger:hover,
.audio-dropdown-trigger.is-open {
  background: rgba(255, 255, 255, 0.12);
}

.audio-dropdown-trigger.is-open svg {
  transform: rotate(180deg);
}

.audio-dropdown-portal {
  position: fixed;
  z-index: 1000;
}

.audio-dropdown-menu {
  width: 100%;
  max-height: var(--audio-dropdown-max-height, 176px);
  overflow-x: hidden;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 6px;
  background: #111827;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.48);
}

.audio-dropdown-option {
  display: flex;
  height: 28px;
  align-items: center;
  gap: 5px;
  padding-left: 8px;
  border-radius: 4px;
  color: rgba(226, 232, 240, 0.84);
  font-size: 10px;
  cursor: pointer;
}

.audio-dropdown-option-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.audio-dropdown-option:hover,
.audio-dropdown-option:focus,
.audio-dropdown-option.is-selected {
  outline: none;
  color: #ffffff;
  background: rgba(59, 130, 246, 0.16);
}

.audio-option-play-icon {
  display: flex;
  width: 24px;
  height: 24px;
  flex: 0 0 24px;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  border: 0;
  padding: 0;
  color: rgba(148, 163, 184, 0.78);
  background: transparent;
  cursor: pointer;
}

.audio-option-play-icon:hover:not(:disabled) {
  color: #ffffff;
  background: rgba(96, 165, 250, 0.24);
}

.audio-option-play-icon:disabled {
  opacity: 0.4;
  cursor: default;
}

.narration-clip-play-icon {
  width: 18px;
  height: 100%;
  flex: 0 0 18px;
  color: inherit;
}

.audio-option-text-popup {
  position: absolute;
  top: 0;
  left: calc(100% + 7px);
  z-index: 1;
  width: 230px;
  overflow: hidden;
  border: 1px solid rgba(96, 165, 250, 0.34);
  border-radius: 6px;
  color: rgba(226, 232, 240, 0.88);
  background: #111827;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.48);
  font-size: 11px;
}

.audio-dropdown-portal.is-text-left .audio-option-text-popup {
  left: auto;
  right: calc(100% + 7px);
}

.audio-option-text-popup-heading {
  display: flex;
  height: 34px;
  align-items: center;
  gap: 6px;
  padding: 0 7px 0 10px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
  color: rgba(147, 197, 253, 0.94);
  font-weight: 700;
}

.audio-option-text-popup-heading span {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.audio-option-text-popup p {
  margin: 0;
  padding: 10px;
  line-height: 1.55;
}

.narration-clip-text-popup {
  position: fixed;
  inset: auto;
  z-index: 1001;
  pointer-events: none;
}

.narration-clip-text-popup p {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.editor-track-clip-name {
  position: relative;
  z-index: 1;
  display: block;
  overflow: hidden;
  padding: 0 7px;
  color: rgba(255, 255, 255, 0.9);
  font-size: 9px;
  font-weight: 700;
  line-height: 24px;
  text-overflow: ellipsis;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.75);
  white-space: nowrap;
}

.editor-track-empty {
  display: flex;
  height: 100%;
  align-items: center;
  padding: 0 8px;
  color: rgba(148, 163, 184, 0.42);
  font-size: 9px;
}

.timeline-title-editor {
  min-width: 0;
}

.track {
  background: #030d25;
  border-radius: 12px;
  margin-bottom: 20px;
  padding: 6px 0;
}

.track-title {
  font-size: 11px;
  padding: 4px 12px;
  color: rgba(217, 226, 255, 0.5);
}

.clips-row {
  display: flex;
  gap: 8px;
  padding: 8px 12px;
  flex-wrap: wrap;
}

.duration-track {
  position: relative;
  width: 100%;
  height: 44px;
  border-radius: 8px;
  border: 1px solid rgba(74, 142, 255, 0.35);
  background: rgba(16, 27, 51, 0.95);
  box-shadow: inset 0 0 0 1px rgba(217, 226, 255, 0.06);
  overflow: hidden;
}

.duration-selection {
  box-sizing: border-box;
  position: absolute;
  top: 50%;
  height: 38px;
  min-width: 0;
  cursor: grab;
  user-select: none;
  touch-action: none;
  transition: 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}

.duration-selection.is-dragging {
  cursor: grabbing;
  transition: none !important;
}

.duration-selection.is-readonly {
  cursor: not-allowed;
  opacity: 0.6;
}

.duration-meta-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  width: 100%;
}

.duration-meta-row > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.duration-meta-duration {
  flex: 1 1 45%;
}

.duration-meta-range {
  flex: 1 1 55%;
  text-align: right;
}

.timeline-overview {
  position: relative;
  margin: 0 12px;
}

.timeline-overview .timeline-ruler {
  margin: 0;
}

.timeline-overview .clips-row {
  padding: 8px 0;
}

.timeline-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 90;
  width: 18px;
  min-width: 18px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: ew-resize;
  touch-action: none;
  transform: translateX(-50%);
}

.timeline-playhead-line {
  position: absolute;
  top: 8px;
  bottom: 0;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
  background: #4a8eff;
  box-shadow: 0 0 10px rgba(74, 142, 255, 0.55);
  pointer-events: none;
}

.timeline-playhead-handle {
  position: absolute;
  top: 0;
  left: 50%;
  width: 13px;
  height: 13px;
  transform: translateX(-50%);
  border-radius: 0 0 4px 4px;
  background: #4a8eff;
  box-shadow: 0 0 12px rgba(74, 142, 255, 0.5);
  pointer-events: none;
}

.timeline-playhead.is-dragging .timeline-playhead-line,
.timeline-playhead.is-dragging .timeline-playhead-handle {
  background: #4a8eff;
  box-shadow: 0 0 14px rgba(74, 142, 255, 0.72);
}

.timeline-ruler {
  height: 32px;
  position: relative;
  margin: 0 12px;
  border-bottom: 1px solid rgba(74, 142, 255, 0.2);
  border-right: 1px solid rgba(217, 226, 255, 0.55);
  background: rgba(16, 27, 51, 0.72);
  overflow: hidden;
}

.timeline-ruler-tick {
  position: absolute;
  top: 0;
  width: 1px;
  background: rgba(217, 226, 255, 0.3);
  pointer-events: none;
}

.timeline-ruler-tick.is-minor {
  height: 8px;
}

.timeline-ruler-tick.is-major {
  height: 15px;
  background: rgba(217, 226, 255, 0.62);
}

.timeline-ruler-label {
  position: absolute;
  top: 16px;
  transform: translateX(-50%);
  color: rgba(217, 226, 255, 0.72);
  font-family: 'JetBrains Mono', monospace;
  font-size: 10px;
  font-weight: 700;
  line-height: 12px;
  white-space: nowrap;
  pointer-events: none;
}

.timeline-ruler-label.is-start {
  transform: none;
}

.timeline-ruler-label.is-end {
  transform: translateX(-100%);
}

.finished-playback-controls {
  background: linear-gradient(
    to top,
    rgba(3, 13, 37, 0.95),
    rgba(3, 13, 37, 0.4),
    transparent
  );
}

.finished-progress-track {
  height: 4px;
  border-radius: 999px;
  background: rgba(217, 226, 255, 0.15);
  overflow: hidden;
}

.modal-preview-progress {
  height: 4px;
  border-radius: 999px;
  background: rgba(217, 226, 255, 0.18);
  overflow: visible;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.22);
  touch-action: none;
  user-select: none;
}

.modal-preview-progress-thumb {
  position: absolute;
  top: 50%;
  width: 12px;
  height: 12px;
  border-radius: 999px;
  background: #ffffff;
  border: 2px solid #4a8eff;
  box-shadow: 0 0 12px rgba(74, 142, 255, 0.8);
  transform: translate(-50%, -50%);
  pointer-events: none;
}

.modal-preview-progress.is-dragging .modal-preview-progress-thumb {
  width: 14px;
  height: 14px;
}

.finished-progress-fill {
  height: 100%;
  border-radius: inherit;
  background: #4a8eff;
  box-shadow: 0 0 12px rgba(74, 142, 255, 0.8);
}

.videoList .is-selected {
  border-color: #4a8eff !important;
}

.videoContent .is-duration-invalid {
  border-color: #ef4444 !important;
  box-shadow: 0 0 0 1px rgba(239, 68, 68, 0.45);
}

.playerWrapper {
  aspect-ratio: 16 / 9;
  max-width: 100%;
  max-height: 100%;
  background: #000000;
  box-shadow: 0 0 40px rgba(74, 142, 255, 0.1);
  transition:
    width 0.25s ease,
    height 0.25s ease;
}

.workspace-video-transformer {
  width: min(100%, 1100px);
  height: 100%;
  max-height: 100%;
  box-shadow: 0 20px 55px rgba(0, 0, 0, 0.42);
}

.timeline-settings-track {
  flex: 0 0 auto;
  margin-bottom: 4px;
  padding: 3px 0;
  overflow: hidden;
  border: 1px solid rgba(74, 142, 255, 0.18);
  border-radius: 7px;
  background: #07122a;
}

.timeline-settings-track.is-disabled {
  pointer-events: none;
  user-select: none;
  opacity: 0.45;
  filter: grayscale(0.35);
}

.timeline-settings-track .track-title {
  padding: 2px 8px;
  border-bottom: 1px solid rgba(74, 142, 255, 0.15);
  background: rgba(16, 27, 51, 0.8);
  font-size: 9px;
  font-weight: 700;
  line-height: 12px;
}

.timeline-settings-track .timeline-overview {
  margin: 0 8px;
}

.timeline-settings-track .timeline-ruler {
  height: 22px;
}

.timeline-settings-track .timeline-ruler-tick.is-minor {
  height: 5px;
}

.timeline-settings-track .timeline-ruler-tick.is-major {
  height: 10px;
}

.timeline-settings-track .timeline-ruler-label {
  top: 10px;
  font-size: 8px;
  line-height: 10px;
}

.timeline-settings-track .clips-row {
  padding: 4px 0;
}

.timeline-settings-track .duration-track {
  height: 34px;
  border-radius: 6px;
}

.timeline-settings-track .duration-selection {
  height: 28px;
}

.timeline-settings-track .duration-meta-row {
  gap: 4px;
}

.timeline-settings-track .timeline-playhead {
  width: 14px;
  min-width: 14px;
}

.timeline-settings-track .timeline-playhead-line {
  top: 6px;
}

.timeline-settings-track .timeline-playhead-handle {
  width: 10px;
  height: 10px;
}

.timeline-dock {
  height: 12rem;
  overflow: visible;
  transition: height 0.25s ease;
  z-index: 50;
}

.global-timeline-slot {
  position: relative;
  z-index: 160;
  width: 100%;
  flex: 0 0 auto;
}

.global-timeline-slot:empty {
  display: none;
}

.timeline-dock.timeline-collapsed {
  height: 0;
}

.timeline-panel {
  height: 12rem;
  overflow: hidden;
  transition:
    transform 0.25s ease,
    opacity 0.2s ease;
  backdrop-filter: blur(24px);
  background: #07122a;
  border-top: 1px solid rgba(74, 142, 255, 0.2);
}

.timeline-dock.timeline-collapsed .timeline-panel {
  opacity: 0;
  pointer-events: none;
  transform: translateY(100%);
}

aside {
  transition:
    transform 0.3s cubic-bezier(0.4, 0, 0.2, 1),
    margin-right 0.3s cubic-bezier(0.4, 0, 0.2, 1),
    opacity 0.2s ease;
  backdrop-filter: blur(28px);
  background: rgba(21, 31, 55, 0.85);
  border-right: 1px solid rgba(74, 142, 255, 0.15);
}

aside.hidden-sidebar {
  margin-right: -18rem;
  transform: translateX(-100%);
  opacity: 0;
  pointer-events: none;
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes popIn {
  from {
    transform: scale(0.95);
    opacity: 0;
  }
  to {
    transform: scale(1);
    opacity: 1;
  }
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.modal-fade-in {
  animation: fadeIn 0.2s ease-out forwards;
}

.modal-pop-in {
  animation: popIn 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;
}

.no-scrollbar::-webkit-scrollbar {
  display: none;
}

.circular-progress {
  --progress: 0%;
  position: relative;
  width: 120px;
  height: 120px;
  border-radius: 50%;
  background:
    radial-gradient(closest-side, #07122a 79%, transparent 80% 100%),
    conic-gradient(#4a8eff var(--progress), rgba(74, 142, 255, 0.1) 0);
  box-shadow: 0 0 20px rgba(74, 142, 255, 0.2);
}

.start-editing-spinner {
  animation: spin 0.9s linear infinite;
}

.category-toolbar {
  background: rgba(16, 27, 51, 0.8);
  backdrop-filter: blur(10px);
}

.active-glow {
  box-shadow: 0 0 15px rgba(74, 142, 255, 0.4);
}

.asset-preprocess-progress-shell {
  position: fixed;
  top: 60px;
  left: 50%;
  z-index: 520;
  width: min(360px, 42vw);
  transform: translateX(-50%);
  will-change: transform, opacity;
  pointer-events: none;
}

.asset-preprocess-progress-track {
  width: 100%;
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(74, 142, 255, 0.18);
  box-shadow: 0 3px 14px rgba(74, 142, 255, 0.2);
}

.asset-preprocess-progress-bar {
  height: 100%;
  border-radius: inherit;
  background: #4a8eff;
  box-shadow: 0 0 10px rgba(74, 142, 255, 0.9);
  transition: width 0.3s ease;
}

.asset-preprocess-debug-list {
  display: flex;
  max-height: 184px;
  margin-top: 8px;
  padding: 6px;
  flex-direction: column;
  gap: 4px;
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-radius: 8px;
  background: rgba(10, 18, 34, 0.94);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(10px);
}

.asset-preprocess-debug-item {
  display: grid;
  min-width: 0;
  grid-template-columns: 8px 52px minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 5px;
  color: rgba(226, 232, 240, 0.88);
  font-size: 11px;
  line-height: 16px;
}

.asset-preprocess-debug-item:first-child {
  background: rgba(74, 142, 255, 0.12);
}

.asset-preprocess-debug-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.72);
}

.asset-preprocess-debug-dot.is-active {
  background: #4a8eff;
  box-shadow: 0 0 7px rgba(74, 142, 255, 0.9);
}

.asset-preprocess-debug-status,
.asset-preprocess-debug-mode {
  white-space: nowrap;
}

.asset-preprocess-debug-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-preprocess-debug-mode {
  color: rgba(148, 163, 184, 0.82);
}

.asset-preprocess-progress-enter-active,
.asset-preprocess-progress-leave-active {
  transition:
    transform 0.55s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.45s ease;
}

.asset-preprocess-progress-enter-from,
.asset-preprocess-progress-leave-to {
  transform: translate(-50%, -120px);
  opacity: 0;
}

.segment-card:hover {
  border-color: rgba(74, 142, 255, 0.55);
  border-top-color: rgba(74, 142, 255, 0.9);
}
</style>
