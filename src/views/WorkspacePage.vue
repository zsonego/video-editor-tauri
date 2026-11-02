<script setup>
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
} from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { dirname, join } from '@tauri-apps/api/path';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  open as openDialog,
  save as saveDialog,
} from '@tauri-apps/plugin-dialog';
import { openPath, revealItemInDir } from '@tauri-apps/plugin-opener';
import {
  createProject,
  deleteProjects,
  downloadProjectCover,
  getProjectDetail,
  getMyProjects,
  recordProjectExport,
  renameProject,
  updateProject,
  uploadProjectCover,
} from '../api/project';
import {
  downloadTemplateCover,
  favoriteTemplate,
  getFavoriteTemplates,
  getTemplateBosPresignedUrls,
  getTemplateCategories,
  getTemplateDetail,
  getTemplates,
} from '../api/template';
import { systemMessage } from '../utils/message';
import dingAudio from '../assets/ding.mp3';
import hotImage from '../assets/hot.png';
import logoImage from '../assets/logo.png';
import AccountCenterMenu from '../components/AccountCenterMenu.vue';
import AppIcon from '../components/AppIcon.vue';
import lutManifest from '../../src-tauri/resources/luts/luts.json';

const VideoTransformer = defineAsyncComponent(
  () => import('../components/VideoTransformer.vue'),
);

// 页面对外事件与远程/本地资源配置。
const emit = defineEmits(['logout']);
const route = useRoute();
const router = useRouter();
const CREATE_TEMPLATE_ENTRY_VISIBLE = false;
const GLOBAL_TIMELINE_VISIBLE = false;
const NEWBORN_TEMPLATE_CATEGORY_ID = 1;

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
const activeProjectDir = ref('');
const activeBackendProjectId = ref('');
const activeProjectExported = ref(false);
const activeProjectEditable = ref(true);
const editingFromDraftLibrary = ref(false);
const favoriteTemplateIds = ref(new Set());
const favoriteUpdatingIds = ref(new Set());
const timelineCollapsed = ref(true);
const showFinishedControls = ref(false);
const selectedVideoName = ref('');
const selectedVideoKey = ref('');
const selectedVideoAssetId = ref('');
const selectedStyleName = ref('');
const defaultSubtitleText = '';
const subtitleText = ref(defaultSubtitleText);
const subtitleApplying = ref(false);
const timelinePulse = ref(false);
const DEMO_AUDIO_OPTIONS = Object.freeze([
  '视频原声.mp3',
  '轻快背景音乐.mp3',
  '舒缓背景音乐.mp3',
  '环境音.mp3',
  '转场音效.mp3',
  '提示音.mp3',
  '片尾音乐.mp3',
]);
const DEMO_AUDIO_TEXTS = Object.freeze({
  '视频原声.mp3': '今天为大家介绍这段视频的主要内容。',
  '轻快背景音乐.mp3': '轻快背景音乐（纯音乐，无人声文本）。',
  '舒缓背景音乐.mp3': '舒缓背景音乐（纯音乐，无人声文本）。',
  '环境音.mp3': '环境氛围音（无人声文本）。',
  '转场音效.mp3': '转场音效（无人声文本）。',
  '提示音.mp3': '提示音效（无人声文本）。',
  '片尾音乐.mp3': '片尾背景音乐（纯音乐，无人声文本）。',
});
const demoAudioSelections = reactive({
  'background-music': '轻快背景音乐.mp3',
  'background-music-ending': '舒缓背景音乐.mp3',
  'narration-intro': '视频原声.mp3',
  'narration-guide': '舒缓背景音乐.mp3',
  'narration-detail': '环境音.mp3',
  'narration-transition': '转场音效.mp3',
  'narration-summary': '提示音.mp3',
  'narration-ending': '片尾音乐.mp3',
});
const activeAudioDropdownClipId = ref('');
const hoveredAudioTextName = ref('');
const audioDropdownMenuStyle = reactive({
  top: '0px',
  left: '0px',
});
const activeTrackVolumeId = ref('');
const trackVolumes = reactive({
  'background-audio': 100,
  'narration-audio': 100,
  'background-music': 100,
  'background-music-ending': 100,
  'narration-intro': 100,
  'narration-guide': 100,
  'narration-detail': 100,
  'narration-transition': 100,
  'narration-summary': 100,
  'narration-ending': 100,
});
const trackVolumePopupStyle = reactive({
  top: '0px',
  left: '0px',
});
const trackVolumeProgressRef = ref(null);
const trackVolumeDragging = ref(false);
function toggleAudioDropdown(clipId, event) {
  if (!activeProjectEditable.value) return;
  const willOpen = activeAudioDropdownClipId.value !== clipId;
  activeAudioDropdownClipId.value = willOpen ? clipId : '';
  hoveredAudioTextName.value = '';
  activeTrackVolumeId.value = '';

  if (!willOpen) return;

  const triggerRect = event.currentTarget.getBoundingClientRect();
  const menuWidth = 184;
  const textPopupWidth = 230;
  const menuHeight = 176;
  const viewportGap = 8;
  const left = Math.max(
    viewportGap,
    Math.min(
      triggerRect.left,
      window.innerWidth - menuWidth - textPopupWidth - 15,
    ),
  );
  const opensUpward =
    triggerRect.bottom + 5 + menuHeight > window.innerHeight - viewportGap;
  const top = opensUpward
    ? Math.max(viewportGap, triggerRect.top - menuHeight - 5)
    : triggerRect.bottom + 5;

  audioDropdownMenuStyle.left = `${left}px`;
  audioDropdownMenuStyle.top = `${top}px`;
}

function selectDemoAudio(clipId, audioName) {
  if (!activeProjectEditable.value) return;
  demoAudioSelections[clipId] = audioName;
  activeAudioDropdownClipId.value = '';
  hoveredAudioTextName.value = '';
}

function toggleTrackVolumePopup(trackId, event) {
  if (!activeProjectEditable.value) return;
  const willOpen = activeTrackVolumeId.value !== trackId;
  activeTrackVolumeId.value = willOpen ? trackId : '';
  activeAudioDropdownClipId.value = '';
  hoveredAudioTextName.value = '';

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

function adjustTrackVolume(trackId, change) {
  if (!activeProjectEditable.value) return;
  const currentVolume = Number(trackVolumes[trackId]) || 0;
  trackVolumes[trackId] = Math.min(100, Math.max(0, currentVolume + change));
}

function setTrackVolumeFromClientY(clientY) {
  if (!activeProjectEditable.value) return;
  const targetId = activeTrackVolumeId.value;
  const progress = trackVolumeProgressRef.value;
  if (!targetId || !progress) return;

  const rect = progress.getBoundingClientRect();
  const ratio = rect.height
    ? Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height))
    : 0;
  trackVolumes[targetId] = Math.round(ratio * 100);
}

function startTrackVolumeDrag(event) {
  if (!activeProjectEditable.value) return;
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
const exportSelectedDir = ref('');
const exportSelectedPath = ref('');
const exportOutputPath = ref('');
const projectPreviewModalVisible = ref(false);
const projectPreviewRunning = ref(false);
const projectPreviewProgress = ref(0);
const projectPreviewStatus = ref('正在准备预览...');
const projectPreviewSource = ref('');
const projectPreviewVideoRef = ref(null);
const projectPreviewPlayerRef = ref(null);
const projectPreviewPaused = ref(true);
const projectPreviewPlaybackRate = ref(1);
const projectPreviewCurrentTime = ref(0);
const projectPreviewDuration = ref(0);
const projectPreviewVolume = ref(1);
const projectPreviewMuted = ref(false);
const projectPreviewFullscreen = ref(false);
const defaultTemplateExportConfirmVisible = ref(false);
const importOverwriteConfirmVisible = ref(false);
const pendingImportSegment = ref(null);
const importRepeatConfirmVisible = ref(false);
const pendingRepeatImport = ref(null);
const newbornBeautyConfirmVisible = ref(false);
const newbornBeautyApplyAll = ref(false);
const newbornBeautyConfirming = ref(false);
const importProcessingVisible = ref(false);
const importProcessingProgress = ref(0);
const importProcessingStatus = ref('正在准备处理视频...');
const importProcessingFileName = ref('');
const importProcessingCurrent = ref(0);
const importProcessingTotal = ref(0);
const collapsedSegmentCollectionIds = ref(new Set());
let exportInterval = null;
let exportFinishedAudio = null;
let exportFinishedAudioContext = null;
let exportFinishedAudioBuffer = null;
let exportFinishedAudioBufferLoading = null;
let exportFinishedSoundKeepAlive = null;
let projectPreviewProgressUnlisten = null;
let pendingNewbornMaterialAction = null;
let projectPreviewWindowWasFullscreen = false;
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
let assetPropertyPersistTimer = null;
let assetPropertyPersistPromise = null;
const pendingAssetPropertyUpdates = new Map();
let pendingMainVideoSeekTime = null;
let beautyPreviewTimer = null;
let pendingBeautyPreview = null;
let pendingBeautyVideoPreview = null;
let beautyVideoPreviewRunning = false;
let beautyPreviewGeneration = 0;
const canceledTemplateDownloadIds = new Set();
const VIDEO_FRAME_REVEAL_TIME = 0.001;
const VIDEO_FRAME_REVEAL_TIMEOUT = 2000;
const BEAUTY_PREVIEW_DEBOUNCE_MS = 300;
const LUT_FILE_BY_ID = new Map(
  lutManifest.luts.map((lut) => [String(lut.id), String(lut.file || '')]),
);
const LUT_ID_BY_FILE = new Map(
  lutManifest.luts.map((lut) => [
    String(lut.file || '').replaceAll('\\', '/').toLowerCase(),
    String(lut.id),
  ]),
);

function lutOptionIdFromStoredValue(value) {
  const storedValue = String(value || '').trim();
  if (!storedValue || storedValue === 'none') return 'none';
  if (LUT_FILE_BY_ID.has(storedValue)) return storedValue;
  const normalizedValue = storedValue.replaceAll('\\', '/').toLowerCase();
  for (const [file, id] of LUT_ID_BY_FILE) {
    if (
      file &&
      (normalizedValue === file || normalizedValue.endsWith(`/${file}`))
    ) {
      return id;
    }
  }
  return 'none';
}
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
const AUDIO_TIMELINE_DURATION = 3 * 60;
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
const beautyFramePreviewLoading = ref(false);
const beautyVideoPreviewLoading = ref(false);
const beautyVideoPreviewActive = ref(false);
const beautyVideoPreviewOutputPath = ref('');
const generatedVideoApplying = ref(false);
const materialResetting = ref(false);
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
      : String(sourceBeauty.lutFile || LUT_FILE_BY_ID.get(lutStyle) || '');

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
const canExport = computed(
  () =>
    currentViewState.value === 'import' &&
    mainMode.value === 'player' &&
    Boolean(activeProjectDir.value) &&
    Boolean(activeTemplateLocalInfo.value?.templateFilePath),
);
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
    const count = Number(segment.count) || 0;
    const videos = state.videos || [];
    const remainingCount = Array.from(
      { length: count },
      (_, videoIndex) => videos[videoIndex],
    ).filter((video) => !isProjectImportedVideo(video)).length;

    return {
      ...segment,
      id,
      count,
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
const demoAudioTrackClips = Object.freeze([
  {
    id: 'background-music',
    name: '背景音乐一',
    tone: 'music',
    style: { flex: '2 1 0', marginLeft: '0' },
  },
  {
    id: 'background-music-ending',
    name: '背景音乐二',
    tone: 'music',
    style: { flex: '1 1 0', marginLeft: '6px' },
  },
]);
const demoNarrationTrackClips = Object.freeze([
  {
    id: 'narration-intro',
    name: '开场旁白',
    tone: 'source',
    style: { flex: '18 1 0', marginLeft: '0' },
  },
  {
    id: 'narration-guide',
    name: '引导旁白',
    tone: 'source',
    style: { flex: '17 1 0', marginLeft: '5px' },
  },
  {
    id: 'narration-detail',
    name: '内容旁白',
    tone: 'source',
    style: { flex: '15 1 0', marginLeft: '11px' },
  },
  {
    id: 'narration-transition',
    name: '转场旁白',
    tone: 'source',
    style: { flex: '14 1 0', marginLeft: '7px' },
  },
  {
    id: 'narration-summary',
    name: '总结旁白',
    tone: 'source',
    style: { flex: '12 1 0', marginLeft: '15px' },
  },
  {
    id: 'narration-ending',
    name: '片尾旁白',
    tone: 'source',
    style: { flex: '19 1 0', marginLeft: '9px' },
  },
]);
const demoAudioTrackRows = computed(() => [
  {
    id: 'background-audio',
    label: '背景音频',
    selectable: false,
    clips: demoAudioTrackClips,
  },
  {
    id: 'narration-audio',
    label: '旁白音频',
    selectable: true,
    clips: demoNarrationTrackClips,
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
  const targetMajorCount = Math.max(
    2,
    Math.min(12, Math.floor(audioTimelineRulerWidth.value / 84)),
  );
  const majorStep = getNiceTickStep(
    0,
    AUDIO_TIMELINE_DURATION,
    targetMajorCount,
  );

  return {
    totalDuration: AUDIO_TIMELINE_DURATION,
    majorStep,
    minorStep: majorStep / 5,
  };
});
const audioTimelineRulerMajorTicks = computed(() => {
  const { totalDuration, majorStep } = audioTimelineRulerScale.value;
  const ticks = buildTimelineTicks(totalDuration, majorStep, majorStep, true);
  if (!ticks.some((tick) => Math.abs(tick.value - totalDuration) < 0.0001)) {
    ticks.push({ value: totalDuration, left: '100%' });
  }
  return ticks;
});
const audioTimelineRulerMinorTicks = computed(() => {
  const { totalDuration, majorStep, minorStep } = audioTimelineRulerScale.value;
  return buildTimelineTicks(totalDuration, minorStep, majorStep, false);
});
const audioTimelinePlayheadPercent = computed(
  () => `${(audioTimelinePlayheadTime.value / AUDIO_TIMELINE_DURATION) * 100}%`,
);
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
const selectedVideoPropertiesLocked = computed(
  () =>
    !activeProjectEditable.value || Boolean(selectedVideoGeneratePath.value),
);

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
  await flushPendingAssetPropertyUpdates();
  flushPendingProjectTemplateUpdate();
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
  activeTemplateDemoSource.value = '';
  activeProjectDir.value = '';
  activeBackendProjectId.value = '';
  activeProjectExported.value = false;
  activeProjectEditable.value = true;
  editingFromDraftLibrary.value = false;
  selectedVideoSource.value = '';
  selectedVideoPath.value = '';

  resetModalPreviewVideo();
  resetMainPlayer();
  loadRecommendedTemplates();
  nextTick(schedulePlayerResize);
}

async function selectCategory(index) {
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
  activeProjectEditable.value = true;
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
  activeTemplateDemoSource.value = resolveTemplateVideoSource(demoPath);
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

async function getBosTemplateDownloadUrls(templateId) {
  const response = await getTemplateBosPresignedUrls(templateId);
  if (!isSuccessfulBosPresignedUrlResponse(response)) {
    throw new Error(response?.msg || '模板下载地址获取失败');
  }

  const payload = getResponsePayload(response) || {};
  const xmlUrl = String(payload.xmlUrl || '').trim();
  const assetsUrl = String(payload.assetsUrl || '').trim();
  if (!xmlUrl || !assetsUrl) {
    throw new Error('模板下载地址不完整');
  }

  return { xmlUrl, assetsUrl };
}

function isBosPresignedUrlExpiredError(error) {
  const message = error?.message || String(error || '');
  return /BOS download failed \(HTTP (401|403)\)/i.test(message);
}

async function prepareTemplateAssetsWithBosUrls({
  templateId,
  templateVersion,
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
    const { xmlUrl, assetsUrl } = await getBosTemplateDownloadUrls(templateId);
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

    const cachedInfo = await invoke('get_cached_template_assets', {
      templateId: localTemplateId,
      templateVersion,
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
  } catch (error) {
    favoriteTemplates.value = [];
    systemMessage.error(error?.message || '收藏模板加载失败');
  } finally {
    favoritesLoading.value = false;
  }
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
    }
  } finally {
    startEditingLoading.value = false;
  }
}

function normalizeBackendId(value) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : value;
}

async function syncProjectTemplateUpdate(payload) {
  try {
    const response = await updateProject(payload);
    if (response?.code !== undefined && Number(response.code) !== 0) {
      throw new Error(response?.msg || '工程信息同步失败');
    }
  } catch (error) {
    console.error('[project] template update sync failed:', error);
    systemMessage.error(error?.message || '工程信息同步失败');
  }
}

function scheduleProjectTemplateUpdate(projectXml) {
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
    syncProjectTemplateUpdate(payload);
  }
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
  activeProjectEditable.value = true;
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
  await initializeDefaultTemplateAssets();
  try {
    await initializeProjectAssetOffsets();
    await initializeProjectAssetProperties();
  } catch (error) {
    systemMessage.error(error?.message || '工程素材属性初始化失败');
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
  await flushPendingAssetPropertyUpdates();
  if (currentViewState.value === 'import') {
    flushPendingProjectTemplateUpdate();
    activeProjectDir.value = '';
    activeProjectFileXmlContent.value = '';
    activeBackendProjectId.value = '';
    activeProjectExported.value = false;
    activeProjectEditable.value = true;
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
      (video) => Boolean(video?.localPath) && !isProjectImportedVideo(video),
    ),
  );
}

function getVideoRequiredDurationSeconds(video) {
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

function isVideoDurationTooShort(video) {
  const requiredDuration = getVideoRequiredDurationSeconds(video);
  if (!requiredDuration) return false;

  const videoDuration = Number(video?.durationSeconds) || 0;
  return videoDuration + 0.05 < requiredDuration;
}

function collectInvalidDurationVideoKeys() {
  const invalidKeys = new Set();

  for (const segment of importSegments.value) {
    segment.videos.forEach((video, videoIndex) => {
      if (isVideoDurationTooShort(video)) {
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

function scrollToFirstInvalidDurationVideo() {
  const [firstInvalidKey] = invalidDurationVideoKeys.value;
  if (!firstInvalidKey) return;

  nextTick(() => {
    const target = importVideoItemRefs.get(firstInvalidKey);
    if (!target) return;

    const scrollContainer = importVideoListScrollRef.value;
    if (scrollContainer?.contains(target)) {
      const containerRect = scrollContainer.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextScrollTop =
        scrollContainer.scrollTop +
        targetRect.top -
        containerRect.top -
        (scrollContainer.clientHeight - targetRect.height) / 2;

      scrollContainer.scrollTo({
        top: Math.max(0, nextScrollTop),
        behavior: 'smooth',
      });
      return;
    }

    target.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
      inline: 'nearest',
    });
  });
}

function validateExportVideoDurations() {
  const valid = refreshInvalidDurationVideoState();
  if (!valid) {
    systemMessage.error('选择的素材时长太短，请重新选择');
    scrollToFirstInvalidDurationVideo();
  }

  return valid;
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
  if (!projectFileValues) return templateValues;
  const baseValues = templateValues || createDefaultVideoTransformValues();
  return {
    ...baseValues,
    x: projectFileValues.x,
    y: projectFileValues.y,
    angle: projectFileValues.angle,
    scale: projectFileValues.scale,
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

async function createTemplateAssetVideo(asset, index) {
  const existingAssetIds = activeTemplateLocalInfo.value?.existingAssetIds;
  const hasExistenceSnapshot = Array.isArray(existingAssetIds);
  const exists =
    !hasExistenceSnapshot || existingAssetIds.includes(String(asset.id || ''));
  const localPath = exists ? resolveTemplateAssetPath(asset.filepath) : '';
  const source = exists ? resolveTemplateVideoSource(asset.filepath) : '';
  const metadata = source
    ? await getVideoMetadata(source)
    : { durationSeconds: 0, duration: '--' };

  return {
    id: `template-${asset.id || index}-${asset.filepath || index}`,
    name: exists
      ? getDisplayVideoName(asset.filepath) || `素材 ${index + 1}`
      : `待导入视频 ${index + 1}`,
    duration: metadata.duration,
    durationSeconds: metadata.durationSeconds,
    source,
    localPath,
    assetId: asset.id || '',
    missing: !exists,
  };
}

async function initializeDefaultTemplateAssets() {
  const segments = importSegments.value;

  for (const segment of segments) {
    const state = getSegmentImportState(segment.id);
    if (state.videos.length > 0 || !segment.defaultAssets?.length) {
      continue;
    }

    const videos = [];
    for (const [index, asset] of segment.defaultAssets.entries()) {
      videos.push(await createTemplateAssetVideo(asset, index));
    }

    segmentImportState[segment.id] = {
      imported: videos.length >= (Number(segment.count) || 0),
      videos,
    };
  }
}

function clearProjectEditingState() {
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
  selectedVideoName.value = '';
  selectedVideoKey.value = '';
  selectedVideoAssetId.value = '';
  selectedVideoSource.value = '';
  selectedVideoPath.value = '';
  selectedVideoDuration.value = '00:00';
  selectedStyleName.value = '';
  subtitleText.value = defaultSubtitleText;
  timeline.totalDuration = 50;
  timeline.selectedDuration = 20;
  timeline.startTime = 0;
  pendingImportSegment.value = null;
  importOverwriteConfirmVisible.value = false;
  pendingRepeatImport.value = null;
  importRepeatConfirmVisible.value = false;
  resetNewbornBeautyConfirmation();
  importProcessingVisible.value = false;
  importProcessingProgress.value = 0;
  importProcessingFileName.value = '';
  importProcessingCurrent.value = 0;
  importProcessingTotal.value = 0;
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
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      resolve({
        durationSeconds: Number.isFinite(video.duration) ? video.duration : 0,
        duration: formatPlayerTime(video.duration || 0),
      });
    };
    video.onerror = () => {
      resolve({
        durationSeconds: 0,
        duration: '--',
      });
    };
    video.src = source;
    video.load();
  });
}

function beginImportProcessing(total) {
  importProcessingTotal.value = Math.max(1, Number(total) || 1);
  importProcessingCurrent.value = 1;
  importProcessingProgress.value = 0;
  importProcessingFileName.value = '';
  importProcessingStatus.value = '正在准备处理视频...';
  importProcessingVisible.value = true;
}

function updateImportProcessing(itemIndex, fileName, phase, status) {
  const total = Math.max(1, importProcessingTotal.value);
  const normalizedIndex = Math.min(
    total - 1,
    Math.max(0, Number(itemIndex) || 0),
  );
  const normalizedPhase = Math.min(1, Math.max(0, Number(phase) || 0));
  importProcessingCurrent.value = normalizedIndex + 1;
  importProcessingFileName.value = fileName || '';
  importProcessingStatus.value = status || '正在处理视频...';
  importProcessingProgress.value = Math.min(
    100,
    Math.round(((normalizedIndex + normalizedPhase) / total) * 100),
  );
}

function finishImportProcessing() {
  importProcessingProgress.value = 100;
  importProcessingStatus.value = '视频处理完成';
  importProcessingVisible.value = false;
}

function failImportProcessing() {
  importProcessingVisible.value = false;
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
  beauty.lutFile = lutStyle === 'none' ? '' : LUT_FILE_BY_ID.get(lutStyle) || '';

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
  const durationSeconds = getTimelineSelectionDuration(
    importedVideo,
    Number(importedVideo.durationSeconds) || 0,
  );
  const durationMs = Math.max(0, Math.round(durationSeconds * 1000));

  onProgress?.(0.5, '正在生成预览视频...');
  const previewResult = await invoke('preview_composer_beauty_file', {
    inputVideoPath: importedVideo.localPath,
    startTimeMs,
    durationMs,
    params: buildBeautyFileParams(transformValues, assetId, startTimeMs),
  });

  onProgress?.(0.88, '正在应用预览视频...');
  const appliedResult = await invoke('apply_project_asset_generated_video', {
    projectDir,
    assetId,
    previewVideoPath: previewResult.outputVideoPath,
    properties: buildProjectAssetProperties(transformValues),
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

async function ensureAllMaterialVideosPreprocessedWithDialog() {
  let processingDialogStarted = false;
  try {
    const result = await ensureAllMaterialVideosPreprocessed(
      ({ current, total, phase, status, video }) => {
        if (!processingDialogStarted) {
          beginImportProcessing(total);
          processingDialogStarted = true;
        }
        updateImportProcessing(
          current - 1,
          video?.name || '',
          phase,
          status || '正在预处理素材...',
        );
      },
    );
    if (processingDialogStarted) finishImportProcessing();
    return result;
  } catch (error) {
    if (processingDialogStarted) failImportProcessing();
    throw error;
  }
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

function resetNewbornBeautyConfirmation() {
  newbornBeautyConfirmVisible.value = false;
  newbornBeautyApplyAll.value = false;
  newbornBeautyConfirming.value = false;
  pendingNewbornMaterialAction = null;
}

function requestNewbornBeautyConfirmation(action) {
  if (typeof action !== 'function') return;
  if (!activeTemplateIsNewborn.value) {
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
  const nextPaths = new Set(
    nextVideos.map((video) => video?.localPath).filter(Boolean),
  );
  const stalePaths = previousVideos
    .map((video) => video?.localPath)
    .filter((localPath) => localPath && !nextPaths.has(localPath));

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

async function importPathsIntoSlots(slots, filePaths) {
  if (!activeProjectEditable.value) return false;
  const assignments = slots.slice(0, filePaths.length).map((slot, index) => ({
    ...slot,
    filePath: filePaths[index],
  }));
  if (assignments.length === 0) return false;

  await flushPendingAssetPropertyUpdates();
  beginImportProcessing(assignments.length);

  const assignmentsBySegment = new Map();
  assignments.forEach((assignment) => {
    const segmentAssignments =
      assignmentsBySegment.get(assignment.segment.id) || [];
    segmentAssignments.push(assignment);
    assignmentsBySegment.set(assignment.segment.id, segmentAssignments);
  });

  let firstImportedVideo = null;
  let firstImportedSegment = null;
  let processingIndex = 0;

  for (const segmentAssignments of assignmentsBySegment.values()) {
    const segment = segmentAssignments[0].segment;
    const previousState = getSegmentImportState(segment.id);
    const videos = [...previousState.videos];
    const replacedVideos = [];
    const importedVideos = [];

    try {
      for (const { filePath, slotIndex } of segmentAssignments) {
        const assetId = segment.defaultAssets?.[slotIndex]?.id || '';
        const previousVideo = videos[slotIndex];
        const transformValues = getCurrentAssetTransformValues(
          assetId,
          previousVideo,
        );
        const processingFileName = getFileNameFromPath(filePath);
        updateImportProcessing(
          processingIndex,
          processingFileName,
          0,
          '正在准备导入视频...',
        );
        const importedVideo = await createImportedVideoFromPath(
          filePath,
          `${segment.id}-${slotIndex}`,
          assetId,
          {
            transformValues,
            onProgress: (phase, status) =>
              updateImportProcessing(
                processingIndex,
                processingFileName,
                phase,
                status,
              ),
          },
        );
        if (previousVideo) replacedVideos.push(previousVideo);
        videos[slotIndex] = importedVideo;
        importedVideos.push(importedVideo);
        firstImportedVideo ||= importedVideo;
        firstImportedSegment ||= segment;
        processingIndex += 1;
      }
    } catch (error) {
      failImportProcessing();
      systemMessage.error(error?.message || '素材导入失败');
      return false;
    }

    try {
      await deleteReplacedProjectAssets(replacedVideos, importedVideos);
    } catch (error) {
      systemMessage.error(error?.message || '旧素材清理失败');
    }

    replacedVideos.forEach(revokeImportedVideo);
    const targetCount = Number(segment.count) || 0;
    segmentImportState[segment.id] = {
      imported:
        targetCount > 0 &&
        Array.from(
          { length: targetCount },
          (_, slotIndex) => videos[slotIndex],
        ).every(isProjectImportedVideo),
      videos,
    };
  }

  refreshInvalidDurationVideoState();
  if (firstImportedVideo && firstImportedSegment) {
    selectVideoForTimeline(firstImportedVideo, firstImportedSegment.name);
  }
  finishImportProcessing();
  return true;
}

async function executeOneClickImport(target, mode, filePaths, repeat = false) {
  if (!activeProjectEditable.value) return;
  const slots = getOneClickImportSlots(target, mode);
  const pathsToImport = repeat
    ? buildFilledImportPaths(filePaths, slots.length)
    : filePaths.slice(0, slots.length);
  const imported = await importPathsIntoSlots(slots, pathsToImport);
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
  if (!activeProjectEditable.value) return;
  const filePaths = await pickVideoPaths(true);
  if (filePaths.length === 0) return;
  if (getOneClickImportSlots(target, mode).length === 0) return;

  await requestNewbornBeautyConfirmation(() =>
    continueOneClickImportAfterSelection(target, mode, filePaths),
  );
}

function requestOneClickImportTarget(target) {
  if (!activeProjectEditable.value) return;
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

function requestOneClickImport(segment) {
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

// 替换单个已导入视频，同时清理被替换的工程素材文件。
async function replaceVideoFromPath(segment, videoIndex, filePath) {
  const previousState = getSegmentImportState(segment.id);

  if (
    !filePath ||
    videoIndex < 0 ||
    videoIndex >= previousState.videos.length
  ) {
    return;
  }

  const videos = [...previousState.videos];
  const assetId =
    videos[videoIndex]?.assetId ||
    segment.defaultAssets?.[videoIndex]?.id ||
    '';
  let replacementVideo;

  try {
    await flushPendingAssetPropertyUpdates();
    const previousVideo = videos[videoIndex];
    const transformValues = getCurrentAssetTransformValues(
      assetId,
      previousVideo,
    );
    const processingFileName = getFileNameFromPath(filePath);
    beginImportProcessing(1);
    replacementVideo = await createImportedVideoFromPath(
      filePath,
      `${segment.id}-replace-${videoIndex}`,
      assetId,
      {
        transformValues,
        onProgress: (phase, status) =>
          updateImportProcessing(
            0,
            processingFileName,
            phase,
            status,
          ),
      },
    );
  } catch (error) {
    failImportProcessing();
    systemMessage.error(error?.message || '素材替换失败');
    return;
  }

  try {
    await deleteReplacedProjectAssets([videos[videoIndex]], [replacementVideo]);
  } catch (error) {
    systemMessage.error(error?.message || '旧素材清理失败');
  }

  revokeImportedVideo(videos[videoIndex]);
  videos[videoIndex] = replacementVideo;

  segmentImportState[segment.id] = {
    imported: previousState.imported,
    videos,
  };
  refreshInvalidDurationVideoState();

  selectVideoForTimeline(replacementVideo, segment.name);
  finishImportProcessing();
}

async function openReplaceFilePicker(segment, videoIndex) {
  if (!activeProjectEditable.value) return;
  const [filePath] = await pickVideoPaths(false);
  if (!filePath) return;

  await requestNewbornBeautyConfirmation(() =>
    replaceVideoFromPath(segment, videoIndex, filePath),
  );
}

// 选择素材后恢复其时间线状态，播放指针始终从 0 秒开始。
function selectVideoForTimeline(video, styleName = '') {
  invalidateBeautyPreview();
  cacheCurrentVideoTimelineState();

  const videoInfo =
    typeof video === 'string'
      ? { name: video, duration: selectedVideoDuration.value }
      : video;
  const nextVideoKey = videoInfo.id || videoInfo.name;
  const cachedState = getVideoTimelineState(nextVideoKey);

  selectedVideoName.value = videoInfo.name;
  selectedVideoKey.value = nextVideoKey;
  selectedVideoDuration.value = videoInfo.duration || '00:00';
  selectedVideoSource.value = videoInfo.source || '';
  selectedVideoPath.value = videoInfo.localPath || '';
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
    timeline.startTime = clampTimelineStart(
      Number.isFinite(cachedState?.startTime)
        ? cachedState.startTime
        : defaultStartTime,
    );
    syncPlayheadToTimelineStart();
    playerCurrentTime.value = timelinePlayheadTime.value;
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
  timelinePulse.value = true;
  window.setTimeout(() => {
    timelinePulse.value = false;
  }, 160);
}

function toggleTimelineContainer() {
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
    invalidateBeautyPreview();
    timelinePreviewSeeking.value = false;
  }
  playerCurrentTime.value = currentTime;
  if (duration > 0 && !timelinePreviewSeeking.value) {
    timelinePlayheadTime.value = currentTime;
  }
}

async function handleTransformerVideoLoaded() {
  const targetTime = Math.max(0, Number(timelinePlayheadTime.value) || 0);
  videoTransformerRef.value?.seekTo?.(targetTime);
  pendingMainVideoSeekTime = null;
  timelinePreviewSeeking.value = false;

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

function scheduleProjectAssetPropertyUpdate(assetId, values) {
  if (!activeProjectEditable.value) return;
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
  if (pendingBeautyVideoPreview && !beautyVideoPreviewRunning) {
    pendingBeautyVideoPreview = null;
    beautyVideoPreviewLoading.value = false;
  }
  if (beautyPreviewTimer) {
    window.clearTimeout(beautyPreviewTimer);
    beautyPreviewTimer = null;
  }
}

function scheduleBeautyPreview(values, delay = BEAUTY_PREVIEW_DEBOUNCE_MS) {
  if (!activeProjectEditable.value || !selectedVideoPath.value) return;

  if (pendingBeautyVideoPreview && !beautyVideoPreviewRunning) {
    pendingBeautyVideoPreview = null;
    beautyVideoPreviewLoading.value = false;
  }
  videoTransformerRef.value?.pause?.();
  beautyPreviewGeneration += 1;
  pendingBeautyPreview = {
    generation: beautyPreviewGeneration,
    videoKey: selectedVideoKey.value,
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
  if (!activeProjectEditable.value) return;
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
  const requestGeneration = beautyPreviewGeneration;
  const requestVideoKey = selectedVideoKey.value;
  const requestVideoPath = selectedVideoPath.value;
  const startTimeMs = Math.max(
    0,
    Math.round((Number(timeline.startTime) || 0) * 1000),
  );
  const durationMs = Math.max(
    0,
    Math.round((Number(timeline.selectedDuration) || 0) * 1000),
  );

  const request = {
    generation: requestGeneration,
    videoKey: requestVideoKey,
    assetId: selectedVideoAssetId.value,
    videoPath: requestVideoPath,
    startTimeMs,
    durationMs,
    values: normalizedValues,
  };

  beautyVideoPreviewLoading.value = true;
  videoTransformerRef.value?.clearBeautyPreview?.();
  if (beautyFramePreviewLoading.value) {
    pendingBeautyVideoPreview = request;
    return;
  }
  await processBeautyVideoPreview(request);
}

async function handleSidebarVideoPreview() {
  if (projectPreviewRunning.value || exportRunning.value) return;
  if (!canExport.value) {
    systemMessage.error('请先开始编辑');
    return;
  }
  if (!validateExportVideoDurations()) return;

  const templatePath = activeTemplateLocalInfo.value?.templateFilePath;
  const projectDir = activeProjectDir.value;
  if (!templatePath || !projectDir) {
    systemMessage.error('当前工程文件不完整，无法生成预览');
    return;
  }

  projectPreviewRunning.value = true;
  let previewGenerationStarted = false;

  try {
    await ensureAllMaterialVideosPreprocessedWithDialog();

    projectPreviewVideoRef.value?.pause?.();
    projectPreviewSource.value = '';
    projectPreviewPaused.value = true;
    projectPreviewCurrentTime.value = 0;
    projectPreviewDuration.value = 0;
    projectPreviewProgress.value = 0;
    projectPreviewStatus.value = '正在生成整片预览...';
    projectPreviewModalVisible.value = true;
    previewGenerationStarted = true;

    const previewId = `composer-preview-${Date.now()}`;

    projectPreviewProgressUnlisten?.();
    projectPreviewProgressUnlisten = await listen(
      'composer-export-progress',
      (event) => {
        const payload = event.payload || {};
        if (payload.exportId !== previewId) return;

        projectPreviewProgress.value = Math.max(
          0,
          Math.min(100, Number(payload.progress) || 0),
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
    await nextTick();
    projectPreviewVideoRef.value?.load?.();
  } catch (error) {
    const errorMessage =
      error?.message || String(error || '整片预览生成失败');
    if (previewGenerationStarted) {
      projectPreviewProgress.value = 0;
      projectPreviewStatus.value = errorMessage;
    }
    systemMessage.error(errorMessage);
  } finally {
    projectPreviewRunning.value = false;
    projectPreviewProgressUnlisten?.();
    projectPreviewProgressUnlisten = null;
  }
}

async function closeProjectPreviewModal() {
  if (projectPreviewRunning.value) return;
  projectPreviewVideoRef.value?.pause?.();
  if (projectPreviewFullscreen.value) {
    await leaveProjectPreviewFullscreen();
  }
  projectPreviewModalVisible.value = false;
}

function updateProjectPreviewControls() {
  const video = projectPreviewVideoRef.value;
  if (!video) return;

  projectPreviewPaused.value = video.paused;
  projectPreviewCurrentTime.value = Number.isFinite(video.currentTime)
    ? video.currentTime
    : 0;
  projectPreviewDuration.value = Number.isFinite(video.duration)
    ? video.duration
    : 0;
  projectPreviewPlaybackRate.value = video.playbackRate || 1;
  projectPreviewVolume.value = video.volume;
  projectPreviewMuted.value = video.muted || video.volume === 0;
}

function toggleProjectPreviewPlayback() {
  const video = projectPreviewVideoRef.value;
  if (!video) return;

  if (video.paused) {
    video.play().catch(() => {
      projectPreviewPaused.value = true;
    });
  } else {
    video.pause();
  }
  updateProjectPreviewControls();
}

function seekProjectPreview(event) {
  const video = projectPreviewVideoRef.value;
  if (!video) return;

  const nextTime = Number(event.target.value);
  if (!Number.isFinite(nextTime)) return;
  video.currentTime = Math.max(
    0,
    Math.min(projectPreviewDuration.value || 0, nextTime),
  );
  updateProjectPreviewControls();
}

function cycleProjectPreviewPlaybackRate() {
  const video = projectPreviewVideoRef.value;
  if (!video) return;

  const rates = [0.5, 1, 1.25, 1.5, 2];
  const currentIndex = rates.indexOf(projectPreviewPlaybackRate.value);
  const nextRate = rates[(currentIndex + 1) % rates.length];
  video.playbackRate = nextRate;
  projectPreviewPlaybackRate.value = nextRate;
}

function setProjectPreviewVolume(event) {
  const video = projectPreviewVideoRef.value;
  if (!video) return;

  const volume = Math.max(0, Math.min(1, Number(event.target.value) || 0));
  video.volume = volume;
  video.muted = volume === 0;
  updateProjectPreviewControls();
}

function toggleProjectPreviewMute() {
  const video = projectPreviewVideoRef.value;
  if (!video) return;
  video.muted = !video.muted;
  updateProjectPreviewControls();
}

async function leaveProjectPreviewFullscreen() {
  try {
    if (!projectPreviewWindowWasFullscreen) {
      await getCurrentWindow().setFullscreen(false);
    }
  } catch (error) {
    console.warn('[preview] failed to leave window fullscreen:', error);
  } finally {
    projectPreviewFullscreen.value = false;
    projectPreviewWindowWasFullscreen = false;
  }
}

async function toggleProjectPreviewFullscreen() {
  if (!projectPreviewPlayerRef.value) return;

  try {
    if (projectPreviewFullscreen.value) {
      await leaveProjectPreviewFullscreen();
      return;
    }

    const appWindow = getCurrentWindow();
    projectPreviewWindowWasFullscreen = await appWindow.isFullscreen();
    if (!projectPreviewWindowWasFullscreen) {
      await appWindow.setFullscreen(true);
    }
    projectPreviewFullscreen.value = true;
  } catch (error) {
    systemMessage.error(error?.message || '无法进入全屏播放');
    projectPreviewFullscreen.value = false;
    projectPreviewWindowWasFullscreen = false;
  }
}

async function processBeautyVideoPreview(request) {
  beautyVideoPreviewRunning = true;
  try {
    const result = await invoke('preview_composer_beauty_file', {
      inputVideoPath: request.videoPath,
      startTimeMs: request.startTimeMs,
      durationMs: request.durationMs,
      params: buildBeautyFileParams(
        request.values,
        request.assetId,
        request.startTimeMs,
      ),
    });
    if (
      request.generation !== beautyPreviewGeneration ||
      request.videoKey !== selectedVideoKey.value ||
      request.videoPath !== selectedVideoPath.value
    ) {
      return;
    }

    const displayed = await videoTransformerRef.value?.showBeautyVideoPreview?.(
      convertFileSrc(result.outputVideoPath),
    );
    beautyVideoPreviewActive.value = displayed === true;
    beautyVideoPreviewOutputPath.value =
      displayed === true ? result.outputVideoPath : '';
  } catch (error) {
    if (request.generation === beautyPreviewGeneration) {
      systemMessage.error(
        error?.message || String(error || '美颜视频预览生成失败'),
      );
    }
  } finally {
    beautyVideoPreviewRunning = false;
    beautyVideoPreviewLoading.value = false;
    if (pendingBeautyPreview && !beautyPreviewTimer) {
      void processPendingBeautyPreview();
    }
  }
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
    const restored = videoTransformerRef.value?.restoreProperties?.(
      originalProperties,
    );
    if (restored !== true) {
      throw new Error('当前视频尚未准备好');
    }
    systemMessage.success(
      originalProperties ? '已还原为模板属性' : '已还原为默认属性',
    );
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
    await flushPendingAssetPropertyUpdates();
    const result = await invoke('apply_project_asset_generated_video', {
      projectDir,
      assetId,
      previewVideoPath,
      properties: buildProjectAssetProperties(
        values || videoTransformerRef.value?.getTransform?.() || {},
      ),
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
  if (!activeProjectEditable.value || materialResetting.value) return false;
  const projectDir = activeProjectDir.value;
  const assetId = selectedVideoAssetId.value;
  if (!projectDir || !assetId) {
    systemMessage.error('当前素材缺少工程关联信息');
    return false;
  }

  materialResetting.value = true;
  try {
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
    !pendingBeautyPreview
  ) {
    return;
  }

  const request = pendingBeautyPreview;
  pendingBeautyPreview = null;
  beautyFramePreviewLoading.value = true;
  try {
    const result = await invoke('preview_composer_beauty_frame', {
      inputVideoPath: request.videoPath,
      timestampMs: request.timestampMs,
      params: buildBeautyFrameParams(request.values),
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
    if (pendingBeautyVideoPreview) {
      const videoRequest = pendingBeautyVideoPreview;
      pendingBeautyVideoPreview = null;
      void processBeautyVideoPreview(videoRequest);
      return;
    }
    if (pendingBeautyPreview && !beautyPreviewTimer) {
      void processPendingBeautyPreview();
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
    audioTimelinePlayheadTime.value = ratio * AUDIO_TIMELINE_DURATION;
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

async function initializeVideoDefaultOffset(video) {
  const assetId = String(video?.assetId || '').trim();
  if (!activeProjectDir.value || !assetId) return;

  const areaMatches = findTemplateAreaMatches(assetId);
  if (areaMatches.length === 0) return;

  const videoDurationSeconds = Number(video.durationSeconds) || 0;
  const templateDurationSeconds =
    findTemplateAreaDurationSeconds(assetId) || videoDurationSeconds;
  const baseOffsetMs = Math.max(
    0,
    Math.round(((videoDurationSeconds - templateDurationSeconds) * 1000) / 2),
  );
  const areaOffsets = getTemplateAreaOffsetPayload(assetId, baseOffsetMs);

  await invoke('update_project_asset_offset', {
    projectDir: activeProjectDir.value,
    assetId,
    offsetMs: baseOffsetMs,
    areaOffsets,
  });
  videoTimelineStateCache[video.id] = {
    startTime: baseOffsetMs / 1000,
  };
}

// 新工程创建后立即为全部模板视频写入默认居中偏移，避免未操作素材保持 offset=0。
async function initializeProjectAssetOffsets() {
  const initializedAssetIds = new Set();

  for (const segment of importSegments.value) {
    for (const video of segment.videos) {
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
      const assetId = String(video.assetId || '').trim();
      if (!assetId || initializedAssetIds.has(assetId)) continue;

      initializedAssetIds.add(assetId);
      const currentValues = normalizeVideoTransformValues(
        getPersistedAssetTransformValues(assetId),
      );
      const generatepath = parseTemplateAssetGeneratePath(
        activeTemplateLocalInfo.value?.xmlContent,
        assetId,
      );
      const xmlUpdate = await invoke('update_project_asset_properties', {
        projectDir: activeProjectDir.value,
        assetId,
        properties: {
          ...buildProjectAssetProperties(currentValues),
          ...(generatepath ? { generatepath } : {}),
        },
      });
      applyActiveProjectXmlUpdate(xmlUpdate);
      videoTransformStateCache[video.id] = currentValues;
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
  const video = modalVideoRef.value;
  if (video?.videoWidth > 0 && video?.videoHeight > 0) {
    modalPreviewVideoSize.value = {
      width: video.videoWidth,
      height: video.videoHeight,
    };
  }
  updateModalPreviewControls();
  revealPausedVideoFrame(video, 0, updateModalPreviewControls);
}

// 将用户调整后的素材偏移写回工程 XML。
async function persistSelectedVideoOffset(assetId, offsetMs) {
  if (!activeProjectEditable.value || !activeProjectDir.value || !assetId) {
    return;
  }

  try {
    const areaOffsets = getTemplateAreaOffsetPayload(assetId, offsetMs);
    console.log('[duration-track] persist offsets', {
      assetId,
      offsetMs,
      areaOffsets,
    });

    await invoke('update_project_asset_offset', {
      projectDir: activeProjectDir.value,
      assetId,
      offsetMs,
      areaOffsets,
    });
  } catch (error) {
    systemMessage.error(error?.message || '时间偏移更新失败');
  }
}

function scheduleSelectedVideoOffsetPersist() {
  if (!activeProjectEditable.value) return;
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
  if (!activeProjectEditable.value) return;
  if (offsetPersistTimer) {
    window.clearTimeout(offsetPersistTimer);
    offsetPersistTimer = null;
  }

  const assetId = selectedVideoAssetId.value;
  const offsetMs = Math.max(0, Math.round(timeline.startTime * 1000));
  if (!activeProjectDir.value || !assetId) return;

  await persistSelectedVideoOffset(assetId, offsetMs);
}

async function applySubtitleChange() {
  if (!activeProjectEditable.value) return;
  const text = subtitleText.value.trim();
  if (!text) {
    systemMessage.error('请输入内容');
    return;
  }
  if (!activeProjectDir.value) {
    systemMessage.error('请先开始编辑');
    return;
  }

  subtitleApplying.value = true;
  try {
    const projectXml = await invoke('apply_project_subtitle', {
      projectDir: activeProjectDir.value,
      text,
    });
    applyActiveProjectTemplateXml(projectXml);
    subtitleText.value = text;
    systemMessage.success('标题已更新');
  } catch (error) {
    systemMessage.error(error?.message || '标题更新失败');
  } finally {
    subtitleApplying.value = false;
  }
}

// 拖动选区时限制其始终落在时间线有效范围内。
function startTimelineDrag(event) {
  if (!activeProjectEditable.value || materialResetting.value) return;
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
  if (nextTitle === project.title) {
    resetDraftTitleEdit();
    return;
  }

  draftRenamingId.value = String(projectId);
  try {
    const response = await renameProject({
      projectId,
      projectName: nextTitle,
    });

    if (response?.code !== undefined && Number(response.code) !== 0) {
      throw new Error(response?.msg || '工程名称修改失败');
    }

    project.title = nextTitle;
    project.projectName = nextTitle;
    systemMessage.success(response?.msg || '工程名称修改成功');
  } catch (error) {
    systemMessage.error(error?.message || '工程名称修改失败');
  } finally {
    draftRenamingId.value = '';
    resetDraftTitleEdit();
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

async function openDraftProject(projectId) {
  if (!projectId || draftOpeningId.value) return;

  draftOpeningId.value = String(projectId);
  try {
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

    const isNewbornTemplate = await getTemplateNewbornStatus(templateId);

    const workspace = await invoke('read_project_workspace', {
      projectId: String(detailProjectId),
      templateId: String(templateId),
    });
    const templateXml = workspace.templateXml || '';
    const projectFileXml = workspace.projectFileXml || '';
    if (!templateXml || !projectFileXml) {
      throw new Error('本地工程 XML 内容为空');
    }

    clearProjectEditingState();
    activeBackendProjectId.value = detailProjectId;
    activeProjectEditable.value = detail.editable !== false;
    activeProjectExported.value =
      String(detail.statusName || '').trim() === '已导出';
    editingFromDraftLibrary.value = true;
    activeTemplateId.value = String(templateId);
    activeTemplateIsNewborn.value = isNewbornTemplate;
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
    };
    activeTemplateSegments.value = parseTemplateSegments(templateXml);
    activeTemplateDemoSource.value = resolveTemplateVideoSource(
      parseTemplateDemoPath(templateXml),
    );

    await initializeDefaultTemplateAssets();
    restoreProjectVideoOffsets(projectFileXml);
    if (activeProjectEditable.value) {
      await initializeProjectAssetProperties();
    }

    draftLibraryVisible.value = false;
    resetDraftBatchDelete();
    sidebarHidden.value = false;
    mainMode.value = 'player';
    timelineCollapsed.value = false;
    currentViewState.value = 'import';
    showFinishedControls.value = false;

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
  } catch (error) {
    systemMessage.error(error?.message || '工程打开失败');
  } finally {
    draftOpeningId.value = '';
  }
}

function showFinishedLibrary() {
  draftLibraryVisible.value = false;
  resetDraftBatchDelete();
  finishedLibraryVisible.value = true;
  sidebarHidden.value = true;
  activeFavoriteFilter.value = 'all';
  loadFavoriteTemplates();
}

function hideFinishedLibrary() {
  goHome();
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

async function ensureProjectExportRecorded(exportPath) {
  const projectId = activeBackendProjectId.value;
  if (!projectId) {
    systemMessage.error('工程 ID 不存在，无法导出');
    return false;
  }

  if (activeProjectExported.value) {
    return true;
  }

  const response = await recordProjectExport({
    exportPath,
    projectId: normalizeBackendId(projectId),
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
  void unlockExportFinishedSound();
  if (exportRunning.value) return;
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
  if (!validateExportVideoDurations()) {
    return;
  }

  if (hasDefaultTemplateVideos()) {
    defaultTemplateExportConfirmVisible.value = true;
    return;
  }

  await selectExportFile();
}

function cancelDefaultTemplateExport() {
  defaultTemplateExportConfirmVisible.value = false;
}

async function confirmDefaultTemplateExport() {
  void unlockExportFinishedSound();
  defaultTemplateExportConfirmVisible.value = false;
  await selectExportFile();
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

async function selectExportFile() {
  if (exportInterval) clearInterval(exportInterval);
  resetExportProgress();
  exportSelectedPath.value = '';

  try {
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

    exportSelectedPath.value = ensureMp4ExportPath(selected);
    exportSelectedDir.value = await dirname(exportSelectedPath.value);
    console.log('[export] selected output file:', exportSelectedPath.value);
    exportState.value = 'confirm';
    exportModalVisible.value = true;
  } catch (error) {
    console.error('[export] failed to select output file:', error);
    systemMessage.error(error?.message || '选择导出文件失败');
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
  if (exportRunning.value) {
    systemMessage.info('导出进行中，请稍候');
    return;
  }

  exportModalVisible.value = false;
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
  if (!validateExportVideoDurations()) {
    exportModalVisible.value = false;
    return;
  }
  if (!exportSelectedPath.value) {
    systemMessage.error('请先选择导出文件');
    return;
  }

  exportRunning.value = true;

  const exportId = `composer-export-${Date.now()}`;
  let unlistenProgress = null;

  try {
    console.log('[export] preprocessing materials before compose');
    await ensureAllMaterialVideosPreprocessedWithDialog();

    console.log('[export] recording project export before compose');
    const exportAllowed = await ensureProjectExportRecorded(
      exportSelectedPath.value,
    );
    if (!exportAllowed) {
      return;
    }

    exportState.value = 'progress';
    resetExportProgress();

    console.log('[export] listening composer progress:', exportId);
    unlistenProgress = await listen('composer-export-progress', (event) => {
      const payload = event.payload || {};
      if (payload.exportId !== exportId) return;

      console.log('[export] progress event:', payload);
      exportProgress.value = Math.max(
        0,
        Math.min(100, Number(payload.progress) || 0),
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
    exportStatus.value = '导出失败';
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

function toggleModalPreviewPlayback() {
  const video = modalVideoRef.value;
  if (!video) return;
  if (video.paused) {
    video.play().catch(() => {
      modalPaused.value = true;
    });
  } else {
    video.pause();
  }
  updateModalPreviewControls();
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
  return userInfo.tenantId || userInfo.renterId || '';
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
    shot: comment,
    count: defaultAssets.length,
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
  const defaultAssetBody = getElementText(body, 'default-asset');
  const defaultAssets = parseAssetTags(defaultAssetBody);
  const sourceId =
    getAttributeValue(attributes, 'id') || `media-asset-${index + 1}`;
  const name =
    getAttributeValue(attributes, 'name') ||
    getElementText(body, 'name') ||
    sourceId ||
    `素材 ${index + 1}`;

  return {
    sourceId,
    name,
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
  const renterId =
    project.renterId ||
    project.renter_id ||
    project.tenantId ||
    getStoredTenantId();
  const projectId = project.projectId || project.deleteId;
  if (!renterId || !projectId) return '';

  const key = `${renterId}/${projectId}`;
  if (projectCoverUrls.has(key)) return projectCoverUrls.get(key);
  if (projectCoverRequests.has(key)) return projectCoverRequests.get(key);

  const request = downloadProjectCover(renterId, projectId)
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

function mapProject(project, index) {
  const status = normalizeProjectStatus(project.status);
  const statusLabel =
    project.statusName || (status === 'exported' ? '已导出' : '编辑中');

  return {
    ...project,
    id: project.projectId || project.id || `project-${index}`,
    deleteId: project.projectId || project.id || '',
    title: project.projectName || project.title || '未命名工程',
    status,
    duration: project.duration || '--:--',
    time: statusLabel,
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
  router.push({ name: 'create-template' });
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
  activeAudioDropdownClipId.value = '';
  hoveredAudioTextName.value = '';
  hoveredSubtitleClip.value = null;
  activeTrackVolumeId.value = '';
}

// 初始化页面数据、窗口监听和播放器尺寸观察。
onMounted(() => {
  const shouldOpenDraftLibrary = route.query.open === 'draft-library';
  document.title = '艾咔 · AICut - 视频快速剪辑软件';
  document.documentElement.classList.add('dark');
  window.addEventListener('resize', schedulePlayerResize);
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
  void flushPendingAssetPropertyUpdates();
  if (projectPreviewFullscreen.value) {
    void leaveProjectPreviewFullscreen();
  }
  invalidateBeautyPreview();
  cacheCurrentVideoTimelineState();
  document.documentElement.classList.remove('dark');
  window.removeEventListener('resize', schedulePlayerResize);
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
    <header
      class="fixed top-0 left-0 right-0 z-[300] flex flex-col bg-surface-container/80 backdrop-blur-2xl border-b border-primary/20"
    >
      <div
        class="flex items-center px-6 gap-4 overflow-visible no-scrollbar border-b-2 border-white/10 h-16"
      >
        <div class="flex items-center gap-4 shrink-0">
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
          v-show="CREATE_TEMPLATE_ENTRY_VISIBLE"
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
          class="h-9 w-24 flex items-center justify-center gap-1.5 bg-surface-container-low/50 text-on-surface-variant hover:text-electric-blue rounded-lg font-bold shadow-sm hover:bg-surface-container-high active:scale-95 transition-all shrink-0 border border-outline-variant/20"
          :class="{
            'opacity-45 cursor-not-allowed hover:text-on-surface-variant hover:bg-surface-container-low/50 active:scale-100':
              !canExport || exportRunning || projectPreviewRunning,
          }"
          type="button"
          :disabled="!canExport || exportRunning || projectPreviewRunning"
          @click="handleSidebarVideoPreview"
        >
          <span class="text-[13px] uppercase tracking-wide whitespace-nowrap">
            {{ projectPreviewRunning ? '生成中...' : '预览' }}
          </span>
        </button>
        <button
          class="h-9 w-24 flex items-center justify-center gap-1.5 bg-surface-container-low/50 text-on-surface-variant hover:text-electric-blue rounded-lg font-bold shadow-sm hover:bg-surface-container-high active:scale-95 transition-all shrink-0 border border-outline-variant/20"
          :class="{
            'opacity-45 cursor-not-allowed hover:text-on-surface-variant hover:bg-surface-container-low/50 active:scale-100':
              !canExport || exportRunning || projectPreviewRunning,
          }"
          type="button"
          :disabled="!canExport || exportRunning || projectPreviewRunning"
          @click="showExportConfirmation"
        >
          <span class="text-[13px] uppercase tracking-wide whitespace-nowrap"
            >导出</span
          >
        </button>
        <AccountCenterMenu
          :refresh-key="userInfoRevision"
          @logout="emit('logout')"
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
            v-if="currentViewState === 'import' && activeProjectEditable"
            class="timeline-title-editor flex items-center gap-1.5 px-3 py-2 border-b border-white/5 bg-surface-container-low"
          >
            <label
              class="text-[10px] font-bold text-on-surface-variant shrink-0 whitespace-nowrap"
              for="subtitle-edit-input"
              >标题编辑</label
            >
            <input
              id="subtitle-edit-input"
              v-model="subtitleText"
              class="flex-1 min-w-0 h-7 bg-surface-container-lowest/50 border border-outline-variant/30 rounded px-2 text-[10px] text-on-surface placeholder:text-on-surface-variant/50 focus:border-electric-blue outline-none transition-colors"
              placeholder="输入标题内容"
              type="text"
            />
            <button
              class="h-6 px-1.5 bg-electric-blue text-white rounded text-[9px] font-bold shadow shadow-electric-blue/20 hover:brightness-110 active:scale-95 transition-all shrink-0 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
              type="button"
              :disabled="subtitleApplying"
              @click="applySubtitleChange"
            >
              {{ subtitleApplying ? '应用中...' : '应用更改' }}
            </button>
          </div>
          <div
            v-else-if="currentViewState === 'import'"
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
                            >{{ segment.count }} 个视频</span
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
                            class="px-3 py-1.5 text-[11px] font-bold rounded-md flex items-center gap-1 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                            :class="
                              isSegmentGroupFullyImported(collection)
                                ? 'bg-white/5 text-on-surface-variant/60 border border-white/10 hover:bg-white/10'
                                : 'bg-electric-blue text-white shadow-lg shadow-electric-blue/10 hover:brightness-110'
                            "
                            type="button"
                            :disabled="!activeProjectEditable"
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
                            class="px-3 py-1.5 text-[11px] font-bold rounded-md flex items-center gap-1 shrink-0 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                            :class="
                              isSegmentFullyImported(style)
                                ? 'bg-white/5 text-on-surface-variant/60 border border-white/10 hover:bg-white/10'
                                : 'bg-electric-blue text-white shadow-lg shadow-electric-blue/10 hover:brightness-110'
                            "
                            type="button"
                            :disabled="!activeProjectEditable"
                            @click="requestOneClickImport(style)"
                          >
                            {{ collection.isGroup ? '导入' : '一键导入' }}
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
                                selectedVideoKey ===
                                getVideoItemKey(style, video, videoIndex),
                              'is-duration-invalid': isVideoDurationInvalid(
                                style,
                                video,
                                videoIndex,
                              ),
                            }"
                            @click="selectVideoForTimeline(video, style.name)"
                          >
                            <div class="flex items-center gap-2 min-w-0">
                              <span
                                v-if="style.videos.length >= 2"
                                class="w-5 shrink-0 text-center text-[11px] font-bold text-on-surface-variant"
                              >
                                {{ videoIndex + 1 }}
                              </span>
                              <AppIcon
                                name="smart_display"
                                :size="18"
                                class="text-primary shrink-0"
                              />
                              <div class="min-w-0">
                                <div
                                  class="text-[12px] truncate"
                                  :class="
                                    isProjectImportedVideo(video)
                                      ? 'text-electric-blue'
                                      : 'text-white'
                                  "
                                >
                                  {{ video.name }}
                                </div>
                                <div
                                  class="text-[10px] text-on-surface-variant"
                                >
                                  时长：{{
                                    getVideoRequiredDurationLabel(video)
                                  }}
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              class="px-2 py-1 rounded text-[10px] font-bold shrink-0 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                              :class="
                                isProjectImportedVideo(video)
                                  ? 'bg-white/5 text-on-surface-variant/60 border border-white/10 hover:bg-white/10'
                                  : 'bg-electric-blue/10 text-electric-blue hover:bg-electric-blue/20'
                              "
                              :disabled="!activeProjectEditable"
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
                :read-only="!activeProjectEditable"
                :material-reset-loading="materialResetting"
                @change="handleTimelineVideoTransformChange"
                @video-loaded="handleTransformerVideoLoaded"
                @playback-change="updateTransformerVideoControls"
                @timeupdate="updateTransformerVideoControls"
                @preview-request="handleBeautyPreviewRequest"
                @restore-request="handleRestoreAssetProperties"
                @apply-request="handleApplyGeneratedVideo"
                @material-reset-request="handleMaterialResetRequest"
                @layout-change="schedulePlayerResize"
                @error="systemMessage.error($event)"
              >
                <template #timeline>
                  <div
                    class="timeline-settings-track"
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
                              'is-readonly': !activeProjectEditable,
                            }"
                            :aria-disabled="!activeProjectEditable"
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
                          {{ formatTimelineRulerTick(tick.value) }}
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
                      v-for="trackRow in demoAudioTrackRows"
                      :key="trackRow.id"
                      class="editor-track-row audio-control-track-row"
                    >
                      <div class="editor-track-label">
                        <AppIcon name="volume_up" :size="15" />
                        <span>{{ trackRow.label }}</span>
                      </div>
                      <div class="editor-track-lane audio-track-lane">
                        <div
                          v-for="clip in trackRow.clips"
                          :key="clip.id"
                          class="editor-track-clip audio-track-clip"
                          :class="`is-${clip.tone}`"
                          :style="clip.style"
                        >
                          <div class="audio-clip-content">
                            <button
                              v-if="trackRow.selectable"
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
                              @click.stop="toggleAudioDropdown(clip.id, $event)"
                              @pointerdown.stop
                            >
                              <span class="audio-dropdown-selection">
                                {{ demoAudioSelections[clip.id] }}
                              </span>
                              <span
                                class="clip-volume-icon"
                                :class="{
                                  'is-active': activeTrackVolumeId === clip.id,
                                }"
                                role="button"
                                tabindex="0"
                                :aria-label="`${clip.name}音量设置`"
                                :title="`${clip.name}音量设置`"
                                @click.stop="
                                  toggleTrackVolumePopup(clip.id, $event)
                                "
                                @keydown.enter.stop.prevent="
                                  toggleTrackVolumePopup(clip.id, $event)
                                "
                                @pointerdown.stop
                              >
                                <AppIcon name="audio_settings" :size="12" />
                              </span>
                              <AppIcon name="expand_more" :size="11" />
                            </button>
                            <span v-else class="audio-fixed-clip-name">
                              <span class="audio-fixed-clip-label">
                                {{ demoAudioSelections[clip.id] }}
                              </span>
                              <span
                                class="clip-volume-icon"
                                :class="{
                                  'is-active': activeTrackVolumeId === clip.id,
                                }"
                                role="button"
                                tabindex="0"
                                :aria-label="`${clip.name}音量设置`"
                                :title="`${clip.name}音量设置`"
                                @click.stop="
                                  toggleTrackVolumePopup(clip.id, $event)
                                "
                                @keydown.enter.stop.prevent="
                                  toggleTrackVolumePopup(clip.id, $event)
                                "
                                @pointerdown.stop
                              >
                                <AppIcon name="audio_settings" :size="12" />
                              </span>
                            </span>
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        class="track-volume-button"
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
                        v-if="activeAudioDropdownClipId"
                        class="audio-dropdown-portal"
                        :style="audioDropdownMenuStyle"
                        @click.stop
                        @pointerdown.stop
                      >
                        <div
                          class="audio-dropdown-menu custom-scrollbar"
                          role="listbox"
                        >
                          <div
                            v-for="audioName in DEMO_AUDIO_OPTIONS"
                            :key="audioName"
                            class="audio-dropdown-option"
                            :class="{
                              'is-selected':
                                demoAudioSelections[
                                  activeAudioDropdownClipId
                                ] === audioName,
                            }"
                            role="option"
                            :aria-selected="
                              demoAudioSelections[activeAudioDropdownClipId] ===
                              audioName
                            "
                            tabindex="0"
                            @mouseenter="hoveredAudioTextName = audioName"
                            @mouseleave="hoveredAudioTextName = ''"
                            @focus="hoveredAudioTextName = audioName"
                            @blur="hoveredAudioTextName = ''"
                            @click="
                              selectDemoAudio(
                                activeAudioDropdownClipId,
                                audioName,
                              )
                            "
                            @keydown.enter.prevent="
                              selectDemoAudio(
                                activeAudioDropdownClipId,
                                audioName,
                              )
                            "
                          >
                            <span class="audio-dropdown-option-name">{{
                              audioName
                            }}</span>
                            <span
                              class="audio-option-play-icon"
                              title="播放功能待接入"
                              aria-hidden="true"
                              @click.stop
                              @pointerdown.stop
                            >
                              <AppIcon name="play_arrow" :size="13" />
                            </span>
                          </div>
                        </div>

                        <div
                          v-if="hoveredAudioTextName"
                          class="audio-option-text-popup"
                        >
                          <div class="audio-option-text-popup-heading">
                            <AppIcon name="description" :size="14" />
                            <span>{{ hoveredAudioTextName }}</span>
                          </div>
                          <p>
                            {{
                              DEMO_AUDIO_TEXTS[hoveredAudioTextName] ||
                              '暂无对应文本。'
                            }}
                          </p>
                        </div>
                      </div>
                    </Teleport>

                    <div class="editor-track-row">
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
                <div class="w-full bg-black flex items-center justify-center">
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
                  <span>是否对所有素材应用一键美颜参数</span>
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
            class="fixed inset-0 z-[430] flex items-center justify-center"
            :class="{ hidden: !importProcessingVisible }"
          >
            <div class="absolute inset-0 bg-black/65 backdrop-blur-2xl"></div>
            <div
              class="relative w-full max-w-sm bg-surface-container-highest rounded-2xl p-8 border border-white/10 shadow-2xl modal-pop-in"
            >
              <div class="flex flex-col items-center text-center space-y-6">
                <div
                  class="w-16 h-16 bg-electric-blue/10 rounded-full flex items-center justify-center"
                >
                  <AppIcon
                    name="movie_edit"
                    :size="30"
                    class="text-electric-blue"
                  />
                </div>
                <div
                  class="circular-progress"
                  :style="{ '--progress': `${importProcessingProgress}%` }"
                >
                  <div
                    class="absolute inset-0 flex items-center justify-center"
                  >
                    <span class="text-2xl font-black text-electric-blue">
                      {{ Math.round(importProcessingProgress) }}%
                    </span>
                  </div>
                </div>
                <div class="w-full min-w-0">
                  <h3 class="text-xl font-black text-white mb-2">
                    正在处理导入视频
                  </h3>
                  <p class="text-on-surface-variant text-sm">
                    {{ importProcessingStatus }}
                  </p>
                  <p
                    v-if="importProcessingFileName"
                    class="mt-2 truncate text-xs text-on-surface-variant/70"
                    :title="importProcessingFileName"
                  >
                    {{ importProcessingFileName }}
                  </p>
                  <p class="mt-3 text-xs tabular-nums text-electric-blue/90">
                    第 {{ importProcessingCurrent }} 个，共
                    {{ importProcessingTotal }} 个
                  </p>
                </div>
                <div
                  class="h-1.5 w-full overflow-hidden rounded-full bg-white/5"
                >
                  <div
                    class="h-full bg-electric-blue transition-all duration-300 shadow-[0_0_12px_rgba(74,142,255,0.8)]"
                    :style="{ width: `${importProcessingProgress}%` }"
                  ></div>
                </div>
                <p class="text-[11px] leading-5 text-on-surface-variant/60">
                  处理完成前请勿关闭应用
                </p>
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

          <div
            v-if="projectPreviewModalVisible"
            class="fixed inset-0 z-[430] flex items-center justify-center"
            :class="projectPreviewFullscreen ? 'p-0' : 'p-6'"
          >
            <div class="absolute inset-0 bg-black/70 backdrop-blur-xl"></div>
            <div
              class="relative w-full overflow-hidden bg-surface-container-highest shadow-2xl modal-pop-in"
              :class="
                projectPreviewFullscreen
                  ? 'h-full max-w-none border-0 rounded-none'
                  : 'max-w-4xl rounded-2xl border border-white/10'
              "
            >
              <div
                v-if="!projectPreviewFullscreen"
                class="flex h-14 items-center justify-between border-b border-white/10 px-5"
              >
                <div class="flex min-w-0 items-center gap-2">
                  <AppIcon name="smart_display" :size="21" class="text-electric-blue" />
                  <h3 class="truncate text-[15px] font-black text-white">
                    整片视频预览
                  </h3>
                </div>
                <button
                  class="flex h-8 w-8 items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
                  type="button"
                  :disabled="projectPreviewRunning"
                  @click="closeProjectPreviewModal"
                >
                  <AppIcon name="close" :size="20" />
                </button>
              </div>

              <div
                v-if="!projectPreviewSource"
                class="flex aspect-video flex-col items-center justify-center gap-6 bg-black/80 px-8 text-center"
              >
                <div
                  class="circular-progress"
                  :style="{ '--progress': `${projectPreviewProgress}%` }"
                >
                  <div class="absolute inset-0 flex items-center justify-center">
                    <span class="text-2xl font-black text-electric-blue">
                      {{ projectPreviewProgress }}%
                    </span>
                  </div>
                </div>
                <div class="w-full max-w-md space-y-3">
                  <p class="break-words text-sm font-bold text-white">
                    {{ projectPreviewStatus }}
                  </p>
                  <div class="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      class="h-full bg-electric-blue transition-all duration-300"
                      :style="{ width: `${projectPreviewProgress}%` }"
                    ></div>
                  </div>
                  <button
                    v-if="!projectPreviewRunning"
                    class="mt-3 rounded-lg bg-white/10 px-8 py-2 text-sm font-bold text-white transition-colors hover:bg-white/15"
                    type="button"
                    @click="closeProjectPreviewModal"
                  >
                    关闭
                  </button>
                </div>
              </div>

              <div
                v-else
                ref="projectPreviewPlayerRef"
                class="group relative bg-black"
                :class="projectPreviewFullscreen ? 'h-full' : 'aspect-video'"
              >
                <video
                  ref="projectPreviewVideoRef"
                  class="h-full w-full bg-black object-contain"
                  :src="projectPreviewSource"
                  disablepictureinpicture
                  playsinline
                  preload="metadata"
                  @click="toggleProjectPreviewPlayback"
                  @loadedmetadata="updateProjectPreviewControls"
                  @timeupdate="updateProjectPreviewControls"
                  @play="updateProjectPreviewControls"
                  @pause="updateProjectPreviewControls"
                  @ended="updateProjectPreviewControls"
                  @ratechange="updateProjectPreviewControls"
                  @volumechange="updateProjectPreviewControls"
                ></video>
                <div
                  class="pointer-events-none absolute inset-x-0 bottom-0 translate-y-2 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-5 pb-4 pt-10 opacity-0 transition-all duration-200 group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100"
                >
                  <input
                    class="mb-3 h-1.5 w-full cursor-pointer accent-[#4a8eff]"
                    type="range"
                    min="0"
                    :max="projectPreviewDuration || 0"
                    step="0.01"
                    :value="projectPreviewCurrentTime"
                    aria-label="预览播放进度"
                    @input="seekProjectPreview"
                  />
                  <div class="flex items-center gap-3 text-white">
                    <button
                      class="flex h-9 w-9 items-center justify-center rounded-full bg-electric-blue text-white transition-all hover:brightness-110 active:scale-95"
                      type="button"
                      :aria-label="projectPreviewPaused ? '播放' : '暂停'"
                      @click="toggleProjectPreviewPlayback"
                    >
                      <AppIcon
                        :name="projectPreviewPaused ? 'play_arrow' : 'pause'"
                        :size="21"
                        filled
                      />
                    </button>
                    <span class="text-[11px] tabular-nums text-white/75">
                      {{ formatPlayerTime(projectPreviewCurrentTime) }} /
                      {{ formatPlayerTime(projectPreviewDuration) }}
                    </span>
                    <div class="flex-1"></div>
                    <button
                      class="h-8 min-w-14 rounded-md border border-white/15 bg-white/10 px-2 text-[11px] font-bold text-white/85 transition-colors hover:bg-white/15 hover:text-white"
                      type="button"
                      title="切换播放倍速"
                      @click="cycleProjectPreviewPlaybackRate"
                    >
                      {{ projectPreviewPlaybackRate }}x
                    </button>
                    <div class="flex items-center gap-2">
                      <button
                        class="flex h-8 w-8 items-center justify-center rounded-md text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                        type="button"
                        :aria-label="projectPreviewMuted ? '打开声音' : '静音'"
                        @click="toggleProjectPreviewMute"
                      >
                        <AppIcon
                          :name="projectPreviewMuted ? 'volume_off' : 'volume_up'"
                          :size="18"
                        />
                      </button>
                      <input
                        class="h-1.5 w-20 cursor-pointer accent-[#4a8eff]"
                        type="range"
                        min="0"
                        max="1"
                        step="0.01"
                        :value="projectPreviewMuted ? 0 : projectPreviewVolume"
                        aria-label="预览音量"
                        @input="setProjectPreviewVolume"
                      />
                    </div>
                    <button
                      class="flex h-8 w-8 items-center justify-center rounded-md text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                      type="button"
                      :aria-label="projectPreviewFullscreen ? '退出全屏' : '全屏播放'"
                      @click="toggleProjectPreviewFullscreen"
                    >
                      <AppIcon
                        :name="projectPreviewFullscreen ? 'fullscreen_exit' : 'fullscreen'"
                        :size="19"
                      />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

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
                  <h3 class="text-xl font-black text-white mb-2">确认导出</h3>
                  <p class="text-on-surface-variant text-sm">
                    当前工程存在未替换的默认模板视频，是否导出？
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
                    v-if="!activeProjectExported"
                    class="text-on-surface-variant text-sm"
                  >
                    本次导出将扣除
                    <span class="text-electric-blue font-bold">
                      {{ activeTemplateExportCredit }} 积分
                    </span>
                  </p>
                  <p
                    class="mt-2 text-[11px] text-on-surface-variant/70 break-all"
                  >
                    {{ exportSelectedPath }}
                  </p>
                </div>
                <div class="flex flex-col w-full gap-3">
                  <button
                    class="w-full py-3 bg-electric-blue text-white font-bold rounded-xl hover:brightness-110 transition-all active:scale-95 shadow-lg shadow-electric-blue/20"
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
                    :disabled="exportRunning"
                    @click="closeExportModal"
                  >
                    {{ exportRunning ? '导出中...' : '关闭' }}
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
                {{ statusMeta(project.status).detail }} ·
                {{ project.duration }} · {{ project.time }}
              </div>
            </div>
            <div
              class="absolute top-3 right-3 text-[11px] font-black px-3 py-1 rounded-md shadow-lg"
              :class="statusMeta(project.status).className"
            >
              {{ statusMeta(project.status).label }}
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
  height: 129px;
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

.audio-track-clip {
  border: 1px solid rgba(52, 211, 153, 0.54);
  background: rgba(16, 185, 129, 0.2);
}

.audio-track-clip.is-music {
  border-color: rgba(56, 189, 248, 0.58);
  background: rgba(14, 165, 233, 0.22);
}

.audio-track-clip.is-effect {
  border-color: rgba(192, 132, 252, 0.6);
  background: rgba(168, 85, 247, 0.24);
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
  width: 184px;
}

.audio-dropdown-menu {
  width: 100%;
  max-height: 176px;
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
  color: rgba(148, 163, 184, 0.78);
  background: transparent;
  cursor: default;
}

.audio-option-play-icon:hover {
  color: #ffffff;
  background: rgba(96, 165, 250, 0.24);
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

.segment-card:hover {
  border-color: rgba(74, 142, 255, 0.55);
  border-top-color: rgba(74, 142, 255, 0.9);
}
</style>
