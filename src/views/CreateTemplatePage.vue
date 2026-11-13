<script setup>
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  AlertTriangle,
  ArrowRight,
  Captions,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clapperboard,
  Download,
  Film,
  Folder,
  FolderPlus,
  Image,
  Layers3,
  LoaderCircle,
  Maximize2,
  Menu,
  MoreHorizontal,
  Music2,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  Video,
  WandSparkles,
  X,
} from '@lucide/vue';
import logoImage from '../assets/logo.png';
import AccountCenterMenu from '../components/AccountCenterMenu.vue';
import WholeVideoPreviewModal from '../components/WholeVideoPreviewModal.vue';
import { IS_CUSTOM_DEPLOY } from '../config/deployTarget';
import { getTransitionEffects } from '../api/dict';
import { assetPath, buildXml, collectInterviewRecordingClips, generateId, parseXml } from '../utils/xml';
import {
  canUseTemplateFactory,
  clearCurrentPermissions,
} from '../utils/permissions';
import { clearStoredUploadBuckets } from '../utils/uploadBuckets';
import {
  ensureLutReady,
  isLutReady,
  lutCatalogState,
  resolveLutIdFromStoredValue,
} from '../utils/lutCatalog';

defineOptions({ name: 'CreateTemplatePage' });

const router = useRouter();
const route = useRoute();

const storedAccountProfile = computed(() => {
  try {
    const userInfo = JSON.parse(localStorage.getItem('userInfo') || 'null') || {};
    return userInfo.user || userInfo.profile || userInfo.sysUser || userInfo;
  } catch {
    return {};
  }
});
const accountTenantName = computed(
  () => storedAccountProfile.value.renterName || '--',
);
const accountDisplayName = computed(
  () => storedAccountProfile.value.phone || '--',
);

function goWorkspaceHome() {
  router.push({ name: 'home' });
}

function openWorkspaceLibrary() {
  router.push({
    name: 'home',
    query: { open: 'draft-library' },
  });
}

function openMyTemplates() {
  router.push({ name: 'my-templates' });
}

function handleAccountLogout() {
  localStorage.removeItem('token');
  localStorage.removeItem('userInfo');
  clearStoredUploadBuckets();
  clearCurrentPermissions();
  router.replace('/login');
}

const transitionEffects = ref([]);
const defaultTransitionEffect = ref('Fade');
let transitionEffectsRequest = null;

async function loadTransitionEffects() {
  if (transitionEffectsRequest) return transitionEffectsRequest;
  transitionEffectsRequest = (async () => {
    try {
      const response = await getTransitionEffects();
      if (response?.code !== undefined && Number(response.code) !== 0) {
        throw new Error(response?.msg || '获取转场类型失败');
      }
      if (!Array.isArray(response?.data)) {
        throw new Error('转场类型接口返回格式不正确');
      }
      const effects = response.data
        .filter((item) => String(item?.status ?? '0') === '0')
        .sort((left, right) => Number(left.dictSort) - Number(right.dictSort))
        .map((item) => ({
          value: String(item.dictValue || '').trim(),
          label: String(item.dictLabel || item.dictValue || '').trim(),
          isDefault: item.default === true || item.isDefault === 'Y',
        }))
        .filter((item) => item.value);
      transitionEffects.value = effects;
      defaultTransitionEffect.value =
        effects.find((item) => item.isDefault)?.value ||
        effects[0]?.value ||
        'Fade';
      if (!effects.length) showToast('暂无可用的转场类型', 'warning');
    } catch (error) {
      if (prBridgePageActive) {
        showToast(error?.message || '获取转场类型失败', 'error');
      }
    }
  })().finally(() => {
    transitionEffectsRequest = null;
  });
  return transitionEffectsRequest;
}

const mirrorDirections = [
  { value: 'up', label: '向上' },
  { value: 'down', label: '向下' },
  { value: 'left', label: '向左' },
  { value: 'right', label: '向右' },
];

const triptychRotations = [
  { value: 0, label: '不旋转' },
  { value: 90, label: '90 度' },
  { value: -90, label: '-90 度' },
];

const LUT_OPTIONS = computed(() => lutCatalogState.options);
const videoStyleOptions = computed(() => [
  { value: 'none', label: '无', disabled: false },
  ...LUT_OPTIONS.value.map((lut) => ({
    value: lut.id,
    label: lut.name,
    disabled: lut.availability !== 'ready',
  })),
]);

const fontOptions = [
  'Songti SC',
  'PingFang SC',
  'Microsoft YaHei',
  'Arial',
  'Helvetica',
];
const DEFAULT_AREA_BEAUTY_SETTINGS = Object.freeze({
  lutStyle: 'none',
  lutIntensity: 50,
  skinTone: 'off',
  skinIntensity: 60,
  smoothing: 0,
  whitening: 0,
  saturation: 100,
  stabilization: false,
  oneClickBeauty: false,
});
const AREA_SKIN_TONE_OPTIONS = Object.freeze([
  { value: 'off', label: '不设置', color: 'transparent' },
  { value: 'natural', label: '白皙', color: '#fdebe2' },
  { value: 'warm', label: '原生', color: '#ffdcba' },
]);
const AREA_CANVAS_WIDTH = 1920;
const AREA_CANVAS_HEIGHT = 1080;

const lutOptionIdFromStoredValue = resolveLutIdFromStoredValue;
const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm'];
const AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'];
const THUMBNAIL_CONCURRENCY = 2;
const THUMBNAIL_MAX_EDGE = 480;
const DROPPED_AREA_WIDTH = 960;
const DROPPED_AREA_HEIGHT = 540;
const SEQUENCE_TIMELINE_BASE_PIXELS_PER_SECOND = 16;
const SEQUENCE_TRACK_LABEL_WIDTH = 136;
const SEQUENCE_TRACK_CLIP_MIN_WIDTH = 28;
const SEQUENCE_TRACKS_HORIZONTAL_PADDING = 24;
const SEQUENCE_TIMELINE_MIN_LANE_WIDTH = 484;
const SEQUENCE_TIMELINE_TRAILING_DURATION = 10 * 1000;

const createDefaultMediaGroups = () =>
  [
    { name: '人物镜头', mediaType: 'video' },
    { name: '默认音频', mediaType: 'audio' },
    { name: '录音音频', mediaType: 'audio' },
  ].map(({ name, mediaType }) => ({
    id: generateId(),
    name,
    mediaType,
    minDuration: 3000,
    maxDuration: 10000,
    expanded: true,
    assets: [],
  }));

const createInitialModel = () => ({
  id: generateId(),
  clipsId: generateId(),
  name: '',
  duration: '',
  resolution: '1920*1080',
  videoStyle: 'none',
  progress: 0,
  demoPath: '',
  tracks: {
    fixedMaterial: '',
    background: '',
    overlay: '',
    audioBackground: '',
    recording: '',
    recordingClips: [],
  },
  mediaGroups: createDefaultMediaGroups(),
  clips: [],
});

const model = reactive(createInitialModel());
const canvasSize = computed(() => {
  const match = String(model.resolution || '').match(
    /(\d+)\s*[x*×]\s*(\d+)/i,
  );
  const width = Number(match?.[1]);
  const height = Number(match?.[2]);
  return {
    width:
      Number.isFinite(width) && width > 0 ? width : AREA_CANVAS_WIDTH,
    height:
      Number.isFinite(height) && height > 0 ? height : AREA_CANVAS_HEIGHT,
  };
});
const canvasWidth = computed(() => canvasSize.value.width);
const canvasHeight = computed(() => canvasSize.value.height);
const canvasPreviewStyle = computed(() => ({
  aspectRatio: `${canvasWidth.value} / ${canvasHeight.value}`,
}));
const globalLutInheritedAreaIds = new Set();
const selectedFilePaths = reactive({
  demo: '',
  fixedMaterial: '',
  background: '',
  overlay: '',
  audioBackground: '',
  recording: '',
});
const selectedClipId = ref('');
const isPrImportedTemplate = ref(false);
const templateDraftCreating = ref(false);
const templatePreviewModalOpen = ref(false);
const templatePreviewRunning = ref(false);
const templatePreviewProgress = ref(0);
const templatePreviewStatus = ref('');
const templatePreviewError = ref('');
const templatePreviewVideoSource = ref('');
const templateDraftGenerationModal = ref(false);
const activeLocalTemplateKey = ref('');
const activeLocalTemplateStatus = ref(2);
const areaDialogOpen = ref(false);
const areaDraft = ref(null);
const areaModalSectionsExpanded = reactive({
  transform: true,
  position: true,
  beauty: true,
});
const areaAssetGroupFilter = ref('all');
const areaCanvasDragOver = ref(false);
const draggedAreaAssetId = ref('');
const subtitleDialogOpen = ref(false);
const subtitleDraft = ref(null);
const subtitlePreviewRef = ref(null);
const recordingClipDraft = ref(null);
const searchKeyword = ref('');
const basicSettingsExpanded = ref(true);
const toast = reactive({
  visible: false,
  message: '',
  type: 'success',
  timer: null,
});
const confirmDialog = reactive({
  open: false,
  title: '',
  message: '',
  confirmText: '确认',
  tone: 'danger',
  action: null,
});
const areaContextMenu = reactive({
  open: false,
  x: 0,
  y: 0,
  areaId: '',
});
let areaInteraction = null;
let areaMoveFrame = 0;
let pendingAreaMove = null;
let subtitleInteraction = null;
let subtitleMoveFrame = 0;
let pendingSubtitleMove = null;
let activeThumbnailJobs = 0;
let thumbnailPageDisposed = false;
const thumbnailQueue = [];
const activeThumbnailCancels = new Set();
let prBridgeSessionId = '';
let stopPrBridgeEventListener = null;
let prBridgePageActive = false;
let prBridgePollTimer = null;
let prBridgePolling = false;
const handledPrBridgeEventIds = new Set();
const clipPreviewVideoRefs = new Map();
const fixedClipThumbnailStates = reactive(new Map());
const playingClipPreviewId = ref('');
const loadingClipPreviewId = ref('');
const playingSequenceAudioTrack = ref('');
const loadingSequenceAudioTrack = ref('');
const sequencePlayheadTime = ref(0);
const sequencePlayheadDragging = ref(false);
const sequenceTimelineRulerRef = ref(null);
const sequenceTracksScrollerRef = ref(null);
const sequenceTracksScrollLeft = ref(0);
let sequenceAudioPreviewPlayer = null;
let sequenceRecordingPlayback = null;
let sequenceAudioAnimationFrame = 0;
let sequencePlayheadMoveHandler = null;
let sequencePlayheadUpHandler = null;
let sequenceAudioResumeAfterDrag = false;
const selectedClip = computed(
  () => model.clips.find((clip) => clip.id === selectedClipId.value) ?? null,
);
const specialSplitTime = ref(0);
const selectedSpecialSegmentContext = computed(() => {
  const clip = selectedClip.value;
  const clipName = String(clip?.name || '');
  const match =
    clipName.match(/^#SEG_VIDEO_([A-Za-z0-9_-]+?)_S\d+$/i) ||
    clipName.match(/^#SEG_([A-Za-z0-9_-]+)_VIDEO$/i);
  if (!match) return null;
  const key = match[1].toLowerCase();
  const group = model.mediaGroups.find(
    (candidate) =>
      candidate.special &&
      Array.isArray(candidate.segments) &&
      candidate.segments.some(
        (segment) => String(segment.key || '').toLowerCase() === key,
      ),
  );
  if (!group) return null;
  const segment = group.segments.find(
    (candidate) => String(candidate.key || '').toLowerCase() === key,
  );
  if (!segment) return null;
  return { group, segment, key: match[1] };
});
const selectedSpecialSubSegments = computed(() => {
  const segment = selectedSpecialSegmentContext.value?.segment;
  if (!segment) return [];
  if (!Array.isArray(segment.subSegments)) segment.subSegments = [];
  return segment.subSegments;
});
// 录音层展示：用户录音 + 由采访 audioParts 派生的音频片段（与生成 XML 的结果一致）。
const recordingTrackClips = computed(() => {
  const { userRecordingClips, interviewRecordingClips } =
    collectInterviewRecordingClips(model);
  return [...userRecordingClips, ...interviewRecordingClips].sort(
    (left, right) => Number(left.starttime) - Number(right.starttime),
  );
});
const displayedTransitionEffects = computed(() => {
  const selectedValue = selectedClip.value?.transition?.effect;
  if (
    !selectedValue ||
    transitionEffects.value.some((item) => item.value === selectedValue)
  ) {
    return transitionEffects.value;
  }
  const legacyLabel =
    selectedValue === 'Scale-Transition'
      ? `${transitionEffects.value.find((item) => item.value === 'Scale')?.label || '缩放'}（旧版）`
      : '当前模板转场（未收录）';
  return [
    { value: selectedValue, label: legacyLabel },
    ...transitionEffects.value,
  ];
});

// 采访分组的素材（special media-asset）：不进入普通素材选择器，但 clip 的 area
// 会引用它们（采访视频），需要参与"素材是否已删除"校验和缩略图展示。
const SPECIAL_VIDEO_EXTENSION_PATTERN =
  /\.(mp4|mov|m4v|avi|mxf|mts|m2ts|ts|webm|mkv)$/i;

function isVideoAssetEntry(asset) {
  return SPECIAL_VIDEO_EXTENSION_PATTERN.test(
    String(asset?.filepath || '').split('?')[0],
  );
}

const specialVideoAssets = computed(() =>
  model.mediaGroups
    .filter((group) => group.special)
    .flatMap((group) =>
      group.assets
        .filter((asset) => isVideoAssetEntry(asset))
        .map((asset) => ({
          ...asset,
          groupId: group.id,
          groupName: group.name,
        })),
    ),
);

const allAssets = computed(() =>
  model.mediaGroups
    .filter((group) => !group.special)
    .flatMap((group) =>
      group.assets.map((asset) => ({
        ...asset,
        groupId: group.id,
        groupName: group.name,
      })),
    ),
);
const allVideoAssets = computed(() =>
  allAssets.value.filter((asset) => asset.mediaType !== 'audio'),
);
const videoAssetById = computed(
  () =>
    new Map(
      [...allVideoAssets.value, ...specialVideoAssets.value].map((asset) => [
        asset.id,
        asset,
      ]),
    ),
);
const areaAssetGroupTabs = computed(() => [
  {
    id: 'all',
    name: '全部',
    count: allVideoAssets.value.length,
  },
  ...model.mediaGroups
    .filter((group) => !group.special && !isAudioGroup(group))
    .map((group) => ({
      id: group.id,
      name: group.name,
      count: group.assets.length,
    })),
]);
const areaPickerAssets = computed(() => {
  if (areaAssetGroupFilter.value === 'all') return allVideoAssets.value;
  if (
    !model.mediaGroups.some(
      (group) =>
        group.id === areaAssetGroupFilter.value && !isAudioGroup(group),
    )
  ) {
    return allVideoAssets.value;
  }
  return allVideoAssets.value.filter(
    (asset) => asset.groupId === areaAssetGroupFilter.value,
  );
});

const normalizedSearchKeyword = computed(() =>
  searchKeyword.value.trim().toLowerCase(),
);

const filteredGroups = computed(() => {
  const groups = model.mediaGroups.filter((group) => !group.special);
  const keyword = normalizedSearchKeyword.value;
  if (!keyword) return groups;
  return groups.filter(
    (group) =>
      group.name.toLowerCase().includes(keyword) ||
      group.assets.some((asset) => asset.name.toLowerCase().includes(keyword)),
  );
});

function visibleAssetsForGroup(group) {
  const keyword = normalizedSearchKeyword.value;
  if (!keyword || group.name.toLowerCase().includes(keyword)) {
    return group.assets;
  }
  return group.assets.filter((asset) =>
    asset.name.toLowerCase().includes(keyword),
  );
}

const configuredAssetCount = computed(() => allAssets.value.length);
const invalidAreaCount = computed(() => {
  const ids = new Set(
    [...allAssets.value, ...specialVideoAssets.value].map((asset) => asset.id),
  );
  return model.clips.reduce(
    (total, clip) =>
      total +
      clip.areas.filter(
        (area) => Boolean(area.assetId) && !ids.has(area.assetId),
      ).length,
    0,
  );
});
const sequenceTimelineDuration = computed(() => {
  const clipsEnd = model.clips.reduce(
    (maximum, clip) => {
      const duration = Math.max(0, Number(clip.duration) || 0);
      const end = Math.max(0, Number(clip.starttime) || 0) + duration;
      return Math.max(maximum, end);
    },
    0,
  );
  // 录音片段可能晚于最后一个视频片段，模板总时长也可能更长；
  // 只按视频片段算会让时间线提前结束，导致后面的录音片段被裁掉。
  const recordingEnd = (model.tracks.recordingClips || []).reduce(
    (maximum, clip) => Math.max(maximum, Number(clip.endtime) || 0),
    0,
  );
  const templateDuration = Math.max(0, Number(model.duration) || 0);
  return Math.max(
    1,
    Math.max(clipsEnd, recordingEnd, templateDuration) +
      SEQUENCE_TIMELINE_TRAILING_DURATION,
  );
});
const sequenceTimelinePixelsPerSecond = computed(() =>
  model.clips.reduce((pixelsPerSecond, clip) => {
    const duration = Math.max(0, Number(clip.duration) || 0);
    if (!duration) return pixelsPerSecond;
    return Math.max(
      pixelsPerSecond,
      ((SEQUENCE_TRACK_CLIP_MIN_WIDTH + 4) * 1000) / duration,
    );
  }, SEQUENCE_TIMELINE_BASE_PIXELS_PER_SECOND),
);
const sequenceTimelineLaneWidth = computed(() =>
  Math.max(
    SEQUENCE_TIMELINE_MIN_LANE_WIDTH,
    Math.ceil(
      (sequenceTimelineDuration.value / 1000) *
        sequenceTimelinePixelsPerSecond.value,
    ),
  ),
);
const sequenceTimelineEffectivePixelsPerSecond = computed(
  () =>
    sequenceTimelineLaneWidth.value /
    (sequenceTimelineDuration.value / 1000),
);
const sequenceTracksStyle = computed(() => ({
  width: `${
    SEQUENCE_TRACKS_HORIZONTAL_PADDING +
    SEQUENCE_TRACK_LABEL_WIDTH +
    sequenceTimelineLaneWidth.value
  }px`,
}));
const sequencePlayheadStyle = computed(() => {
  const duration = Math.max(1, sequenceTimelineDuration.value);
  const time = clampNumber(sequencePlayheadTime.value, 0, duration);
  const left =
    SEQUENCE_TRACKS_HORIZONTAL_PADDING / 2 +
    SEQUENCE_TRACK_LABEL_WIDTH +
    (time / duration) * sequenceTimelineLaneWidth.value;
  const visibleLaneLeft =
    SEQUENCE_TRACK_LABEL_WIDTH + 8;
  const hiddenBehindLabel =
    !sequencePlayheadDragging.value &&
    left - sequenceTracksScrollLeft.value < visibleLaneLeft;
  return {
    left: `${left}px`,
    opacity: hiddenBehindLabel ? 0 : 1,
    pointerEvents: hiddenBehindLabel ? 'none' : 'auto',
  };
});
const sequencePlayheadClipId = computed(() => {
  const time = sequencePlayheadTime.value;
  return (
    model.clips.find((clip) => {
      const start = Math.max(0, Number(clip.starttime) || 0);
      const end = start + Math.max(0, Number(clip.duration) || 0);
      return time >= start && time < end;
    })?.id || ''
  );
});
const sequenceTimelineRulerScale = computed(() => {
  const duration = sequenceTimelineDuration.value;
  const targetStep =
    (120 / sequenceTimelineEffectivePixelsPerSecond.value) * 1000;
  const preferredSteps = [
    1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000,
    600000,
  ];
  const majorStep =
    preferredSteps.find((step) => step >= targetStep) ||
    Math.ceil(targetStep / 600000) * 600000;
  return {
    duration,
    majorStep,
    minorStep: majorStep / 5,
  };
});
const sequenceTimelineMajorTicks = computed(() => {
  const { duration, majorStep } = sequenceTimelineRulerScale.value;
  const ticks = [];
  for (let value = 0; value <= duration; value += majorStep) {
    ticks.push({ value, left: `${(value / duration) * 100}%` });
  }
  if (ticks.at(-1)?.value !== duration) {
    ticks.push({ value: duration, left: '100%' });
  }
  return ticks;
});
const sequenceTimelineMinorTicks = computed(() => {
  const { duration, majorStep, minorStep } = sequenceTimelineRulerScale.value;
  const ticks = [];
  for (let value = minorStep; value < duration; value += minorStep) {
    if (Math.abs(value / majorStep - Math.round(value / majorStep)) > 0.0001) {
      ticks.push({ value, left: `${(value / duration) * 100}%` });
    }
  }
  return ticks;
});
const areaPreviewStyle = computed(() => {
  return areaRectStyle(areaDraft.value);
});
function areaCenterPosition(area) {
  const geometry = normalizedAreaGeometry(area);
  return {
    x: geometry.x + geometry.width / 2,
    y: geometry.y + geometry.height / 2,
  };
}

function setAreaCenterCoordinate(axis, value) {
  if (!areaDraft.value || isBoundGeneratedArea(areaDraft.value)) return;
  const number = Number(value);
  if (!Number.isFinite(number)) return;
  const geometry = normalizedAreaGeometry(areaDraft.value);
  if (axis === 'x') {
    areaDraft.value.x = number - geometry.width / 2;
  } else {
    areaDraft.value.y = number - geometry.height / 2;
  }
}

const areaDraftCenterX = computed({
  get: () => areaCenterPosition(areaDraft.value).x,
  set: (value) => setAreaCenterCoordinate('x', value),
});
const areaDraftCenterY = computed({
  get: () => areaCenterPosition(areaDraft.value).y,
  set: (value) => setAreaCenterCoordinate('y', value),
});

function formatAreaCoordinate(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0';
  return Number.isInteger(number) ? String(number) : number.toFixed(2);
}

const areaPreviewThumbnailUrl = computed(
  () =>
    allAssets.value.find((asset) => asset.id === areaDraft.value?.assetId)
      ?.thumbnailUrl || '',
);
const areaPreviewImageStyle = computed(() =>
  areaImageTransformStyle(areaDraft.value),
);
const otherAreaPreviews = computed(() => {
  const draftId = areaDraft.value?.id;
  return (selectedClip.value?.areas ?? [])
    .map((area, index) => ({
      id: area.id,
      label: `A${String(index + 1).padStart(2, '0')}`,
      style: areaRectStyle(area),
      imageStyle: areaImageTransformStyle(area),
      isTriptych: Boolean(area.triptychGroupId),
      thumbnailUrl:
        allAssets.value.find((asset) => asset.id === area.assetId)
          ?.thumbnailUrl || '',
    }))
    .filter((preview) => preview.id !== draftId);
});

function subtitlePositionBounds(
  subtitle = subtitleDraft.value,
  previewText = subtitlePreviewRef.value,
) {
  const fontSize = clampNumber(subtitle?.fontSize, 1, 500);
  const fallbackInset = Math.min(fontSize * 0.625, canvasHeight.value / 2);
  const preview = previewText?.closest?.('.screen-preview');
  const previewBounds = preview?.getBoundingClientRect();
  const textBounds = previewText?.getBoundingClientRect?.();
  const hasMeasuredBounds =
    previewBounds?.width &&
    previewBounds?.height &&
    textBounds?.width &&
    textBounds?.height;
  const halfWidth = hasMeasuredBounds
    ? Math.min(
        canvasWidth.value / 2,
        (textBounds.width * canvasWidth.value) / previewBounds.width / 2,
      )
    : fallbackInset;
  const halfHeight = hasMeasuredBounds
    ? Math.min(
        canvasHeight.value / 2,
        (textBounds.height * canvasHeight.value) / previewBounds.height / 2,
      )
    : fallbackInset;
  return {
    minX: halfWidth,
    maxX: canvasWidth.value - halfWidth,
    minY: halfHeight,
    maxY: canvasHeight.value - halfHeight,
  };
}

const subtitlePreviewStyle = computed(() => {
  if (!subtitleDraft.value) return {};
  const x = clampNumber(subtitleDraft.value.x, 0, canvasWidth.value);
  const y = clampNumber(subtitleDraft.value.y, 0, canvasHeight.value);
  const fontSize = clampNumber(subtitleDraft.value.fontSize, 1, 500);
  return {
    left: `${(x / canvasWidth.value) * 100}%`,
    top: `${(y / canvasHeight.value) * 100}%`,
    color: subtitleDraft.value.color || '#ffffff',
    fontFamily: subtitleDraft.value.fontFamily || 'sans-serif',
    fontSize: `${fontSize / 19.2}cqw`,
  };
});
const subtitlePreviewText = computed(
  () => subtitleDraft.value?.defaultText?.trim() || '字幕预览',
);
const otherSubtitlePreviews = computed(() => {
  const activeId = subtitleDraft.value?.id;
  return (selectedClip.value?.subtitles ?? [])
    .map((subtitle, index) => ({
      subtitle,
      index,
      text: subtitle.defaultText?.trim() || `字幕 ${index + 1}`,
      style: subtitlePreviewStyleFor(subtitle),
      vertical: subtitle.direction === 'vertical',
    }))
    .filter((preview) => preview.subtitle.id !== activeId);
});

function subtitlePreviewStyleFor(subtitle) {
  const x = clampNumber(subtitle?.x, 0, canvasWidth.value);
  const y = clampNumber(subtitle?.y, 0, canvasHeight.value);
  const fontSize = clampNumber(subtitle?.fontSize, 1, 500);
  return {
    left: `${(x / canvasWidth.value) * 100}%`,
    top: `${(y / canvasHeight.value) * 100}%`,
    color: subtitle?.color || '#ffffff',
    fontFamily: subtitle?.fontFamily || 'sans-serif',
    fontSize: `${fontSize / 19.2}cqw`,
  };
}

function replaceModel(next, { fromPr = false } = {}) {
  if (!next || !Array.isArray(next.clips) || !Array.isArray(next.mediaGroups)) {
    throw new Error('模板数据缺少片段或素材目录。');
  }
  finishSequencePlayheadDrag(null, { resume: false });
  stopSequenceAudioPreview({ syncPlayhead: false });
  sequencePlayheadTime.value = 0;
  next.videoStyle = resolveLutIdFromStoredValue(next.videoStyle);
  disposeAssetGroups(Array.isArray(model.mediaGroups) ? model.mediaGroups : []);
  disposeAllFixedClipThumbnails();
  const nextKeys = new Set(Object.keys(next));
  Object.assign(model, next);
  Object.keys(model).forEach((key) => {
    if (!nextKeys.has(key)) delete model[key];
  });
  Object.keys(selectedFilePaths).forEach((key) => {
    selectedFilePaths[key] = '';
  });
  selectedClipId.value = '';
  recordingClipDraft.value = null;
  isPrImportedTemplate.value = fromPr;
  activeLocalTemplateKey.value = '';
  activeLocalTemplateStatus.value = 2;
  globalLutInheritedAreaIds.clear();
  stopClipPreview();
}

function showToast(message, type = 'success') {
  if (toast.timer) window.clearTimeout(toast.timer);
  toast.message = message;
  toast.type = type;
  toast.visible = true;
  toast.timer = window.setTimeout(() => {
    toast.visible = false;
  }, 3200);
}

const specialAddMenuOpen = ref(false);

// 音视频分段候选来自 PR 导出的 audioParts；旧模板没有该信息时退回整段。
const specialAudioParts = computed(() => {
  const segment = selectedSpecialSegmentContext.value?.segment;
  if (!segment) return [];
  const parts = Array.isArray(segment.audioParts) ? segment.audioParts : [];
  if (parts.length) {
    return parts
      .map((part) => ({
        start: Math.max(0, Number(part.start) || 0),
        end: Math.max(0, Number(part.end) || 0),
        assetId: part.assetId || '',
        filepath: part.filepath || '',
      }))
      .filter((part) => part.end > part.start);
  }
  const duration = Math.max(0, Number(segment.duration) || 0);
  return duration > 0 ? [{ start: 0, end: duration }] : [];
});

function toggleSpecialAddMenu() {
  specialAddMenuOpen.value = !specialAddMenuOpen.value;
}

function isSpecialAudioPartAdded(part) {
  return selectedSpecialSubSegments.value.some(
    (subSegment) =>
      Number(subSegment.start) === Number(part.start) &&
      Number(subSegment.end) === Number(part.end) &&
      subSegment.voiceOnly,
  );
}

function addSpecialAudioPart(part) {
  const { audio, video } = specialGroupMediaAssets();
  selectedSpecialSubSegments.value.push({
    assetId: part.assetId || audio?.id || video?.id || '',
    start: Math.max(0, Number(part.start) || 0),
    end: Math.max(0, Number(part.end) || 0),
    voiceOnly: true,
  });
  specialAddMenuOpen.value = false;
  showToast('已添加分段');
}

watch(
  () => selectedSpecialSegmentContext.value?.segment,
  () => {
    specialAddMenuOpen.value = false;
  },
);

function removeSpecialSubSegment(index) {
  const subSegments = selectedSpecialSubSegments.value;
  if (index < 0 || index >= subSegments.length) return;
  subSegments.splice(index, 1);
  showToast('已删除分段');
}

function splitSpecialSubSegment(index, splitTime = null) {
  const segment = selectedSpecialSegmentContext.value?.segment;
  const subSegments = segment?.subSegments;
  const current = subSegments?.[index];
  if (!current) return;
  const time =
    splitTime === null || splitTime === ''
      ? Math.round((Number(current.start) + Number(current.end)) / 2)
      : Math.round(Number(splitTime));
  if (
    !Number.isFinite(time) ||
    time <= Number(current.start) ||
    time >= Number(current.end)
  ) {
    showToast('分割点必须在当前分段范围内', 'warning');
    return;
  }
  subSegments.splice(
    index,
    1,
    { ...current, end: time },
    { ...current, start: time },
  );
  showToast('已添加分段');
}

function addSpecialSplitAtInput() {
  const time = Number(specialSplitTime.value);
  const subSegments = selectedSpecialSubSegments.value;
  const index = subSegments.findIndex(
    (subSegment) =>
      time > Number(subSegment.start) && time < Number(subSegment.end),
  );
  if (index < 0) {
    showToast('分割点不在任何分段范围内', 'warning');
    return;
  }
  splitSpecialSubSegment(index, time);
}

function resetSpecialSplitInput() {
  specialSplitTime.value = 0;
}

function specialGroupMediaAssets() {
  const context = selectedSpecialSegmentContext.value;
  const group = context?.group;
  const assets = group?.assets || [];
  const key = String(context?.key || '').trim();
  const clip = key
    ? model.clips.find((candidate) => {
        const label = String(candidate?.name || '');
        const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`^#SEG_VIDEO_${escapedKey}_S\\d+$`, 'i').test(label);
      })
    : null;
  const videoAssetId = String(
    clip?.areas?.find((area) => area?.assetId)?.assetId || '',
  );
  const normalVideoAsset = (model.mediaGroups || [])
    .flatMap((group) => group.assets || [])
    .find((asset) => asset.id === videoAssetId);
  const videoName = String(normalVideoAsset?.filepath || '')
    .split(/[\\/]/)
    .pop()
    .toLowerCase();
  const video = (videoName
    ? assets.find((asset) =>
        /\.(mp4|mov|m4v|avi)$/i.test(asset.filepath || '') &&
        String(asset.filepath || '').split(/[\\/]/).pop().toLowerCase() === videoName)
    : null)
    || assets.find((asset) => /\.(mp4|mov|m4v|avi)$/i.test(asset.filepath || ''));
  const audioPrefix = key ? `itv_audio_${key.toLowerCase()}_` : '';
  const audio = (audioPrefix
    ? assets.find((asset) => {
        if (!/\.(wav|mp3|m4a|aac|flac)$/i.test(asset.filepath || '')) return false;
        const name = String(asset.filepath || '').split(/[\\/]/).pop().toLowerCase();
        return name.startsWith(audioPrefix);
      })
    : null)
    || assets.find((asset) =>
      /\.(wav|mp3|m4a|aac|flac)$/i.test(asset.filepath || ''),
    );
  // 分段的音频通常与采访视频同源：没有独立音频素材时直接复用视频素材。
  return { audio: audio || video, video };
}

function setSpecialSubSegmentVoiceOnly(subSegment, voiceOnly) {
  const { audio, video } = specialGroupMediaAssets();
  const segment = selectedSpecialSegmentContext.value?.segment;
  const matchedPart = (segment?.audioParts || []).find((part) =>
    Number(part.start) === Number(subSegment.start) &&
    Number(part.end) === Number(subSegment.end));
  subSegment.voiceOnly = Boolean(voiceOnly);
  if (subSegment.voiceOnly) {
    subSegment.assetId = matchedPart?.assetId || subSegment.assetId ||
      audio?.id || video?.id || '';
  } else if (video) {
    subSegment.assetId = video.id;
  }
}

function askConfirm({ title, message, confirmText = '确认删除', action }) {
  Object.assign(confirmDialog, {
    open: true,
    title,
    message,
    confirmText,
    tone: 'danger',
    action,
  });
}

function confirmAction() {
  const action = confirmDialog.action;
  confirmDialog.open = false;
  confirmDialog.action = null;
  action?.();
}

function createGroup(name = `新建目录 ${model.mediaGroups.length + 1}`) {
  const group = {
    id: generateId(),
    name,
    mediaType: 'video',
    minDuration: 3000,
    maxDuration: 10000,
    expanded: true,
    assets: [],
  };
  model.mediaGroups.unshift(group);
  showToast(`已创建“${name}”`);
  requestAnimationFrame(() => {
    document.querySelector(`[data-group-id="${group.id}"] input`)?.focus();
  });
  return group;
}

function getDefaultGroup() {
  let group = model.mediaGroups.find((item) => item.name === '人物镜头');
  if (!group) group = createGroup('人物镜头');
  return group;
}

function isAudioGroup(group) {
  return (
    group?.mediaType === 'audio' ||
    group?.name === '默认音频' ||
    group?.name === '录音音频'
  );
}

function mediaPathExtension(path = '') {
  return path.split('.').pop()?.toLowerCase() || '';
}

function acceptedMediaPaths(paths, audio) {
  const extensions = audio ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS;
  const accepted = paths.filter((path) =>
    extensions.includes(mediaPathExtension(path)),
  );
  if (accepted.length !== paths.length) {
    showToast(audio ? '音频目录只能上传音频文件' : '视频目录只能上传视频文件', 'warning');
  }
  return accepted;
}

async function pickMediaPaths({ multiple = false, audio = false } = {}) {
  try {
    const selected = await openDialog({
      multiple,
      filters: [
        {
          name: audio ? '音频文件' : '视频文件',
          extensions: audio ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS,
        },
      ],
    });
    if (!selected) return [];
    return (Array.isArray(selected) ? selected : [selected]).filter(Boolean);
  } catch (error) {
    showToast(error?.message || '打开系统文件选择器失败', 'error');
    return [];
  }
}

function normalizeAssetThumbnailBytes(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return new Uint8Array(value);
  return null;
}

function createOptimizedThumbnailUrl(bytes) {
  return new Promise((resolve) => {
    const sourceBlob = new Blob([bytes], { type: 'image/png' });
    const sourceUrl = URL.createObjectURL(sourceBlob);
    const image = new window.Image();
    image.onload = () => {
      const sourceWidth = Math.max(1, image.naturalWidth || image.width || 1);
      const sourceHeight = Math.max(
        1,
        image.naturalHeight || image.height || 1,
      );
      const scale = Math.min(
        1,
        THUMBNAIL_MAX_EDGE / Math.max(sourceWidth, sourceHeight),
      );
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(sourceWidth * scale));
      canvas.height = Math.max(1, Math.round(sourceHeight * scale));
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) {
        URL.revokeObjectURL(sourceUrl);
        resolve(URL.createObjectURL(sourceBlob));
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (optimizedBlob) => {
          URL.revokeObjectURL(sourceUrl);
          resolve(URL.createObjectURL(optimizedBlob || sourceBlob));
        },
        'image/jpeg',
        0.84,
      );
    };
    image.onerror = () => {
      URL.revokeObjectURL(sourceUrl);
      resolve(URL.createObjectURL(sourceBlob));
    };
    image.src = sourceUrl;
  });
}

function createVideoThumbnail(sourcePath) {
  return new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      activeThumbnailCancels.delete(cancel);
    };

    const finish = (result = null) => {
      if (settled) {
        if (result?.thumbnailUrl) URL.revokeObjectURL(result.thumbnailUrl);
        return;
      }
      settled = true;
      cleanup();
      resolve(result);
    };

    const cancel = () => finish(null);
    activeThumbnailCancels.add(cancel);

    invoke('generate_asset_thumbnail', { inputVideoPath: sourcePath })
      .then(async (response) => {
        if (settled) return;
        const bytes = normalizeAssetThumbnailBytes(response);
        if (!bytes?.byteLength) {
          finish(null);
          return;
        }
        finish({
          thumbnailUrl: await createOptimizedThumbnailUrl(bytes),
        });
      })
      .catch((error) => {
        console.error('[template] asset thumbnail generation failed:', {
          sourcePath,
          error,
        });
        finish(null);
      });
  });
}

function drainThumbnailQueue() {
  if (thumbnailPageDisposed) return;

  while (activeThumbnailJobs < THUMBNAIL_CONCURRENCY && thumbnailQueue.length) {
    const asset = thumbnailQueue.shift();
    if (!asset || asset.disposed) continue;

    activeThumbnailJobs += 1;
    createVideoThumbnail(asset.sourcePath)
      .then((result) => {
        if (asset.disposed || thumbnailPageDisposed) {
          if (result?.thumbnailUrl) URL.revokeObjectURL(result.thumbnailUrl);
          return;
        }
        if (!result) {
          asset.thumbnailStatus = 'error';
          return;
        }
        Object.assign(asset, result, { thumbnailStatus: 'ready' });
      })
      .finally(() => {
        activeThumbnailJobs -= 1;
        drainThumbnailQueue();
      });
  }
}

function enqueueThumbnail(asset) {
  thumbnailQueue.push(asset);
  drainThumbnailQueue();
}

function disposeAsset(asset) {
  if (!asset) return;
  asset.disposed = true;
  if (asset.thumbnailUrl) {
    URL.revokeObjectURL(asset.thumbnailUrl);
    asset.thumbnailUrl = '';
  }
}

function disposeAssetGroups(groups = []) {
  groups.forEach((group) => group.assets?.forEach(disposeAsset));
}

function disposeFixedClipThumbnail(clip) {
  if (!clip?.id) return;
  const thumbnailState = fixedClipThumbnailStates.get(clip.id);
  if (thumbnailState) disposeAsset(thumbnailState);
  fixedClipThumbnailStates.delete(clip.id);
}

function disposeAllFixedClipThumbnails() {
  fixedClipThumbnailStates.forEach(disposeAsset);
  fixedClipThumbnailStates.clear();
}

function enqueueFixedClipThumbnail(clip) {
  disposeFixedClipThumbnail(clip);
  if (!clip?.topVideoSourcePath) return;

  const thumbnailState = reactive({
    sourcePath: clip.topVideoSourcePath,
    thumbnailUrl: '',
    thumbnailStatus: 'loading',
    disposed: false,
  });
  fixedClipThumbnailStates.set(clip.id, thumbnailState);
  enqueueThumbnail(thumbnailState);
}

function addMediaPathsToGroup(paths, group) {
  const audio = isAudioGroup(group);
  const uniquePaths = [
    ...new Set(acceptedMediaPaths(paths.filter(Boolean), audio)),
  ];
  if (!uniquePaths.length) return;

  const assets = uniquePaths.map((sourcePath) =>
    reactive({
      id: generateId(),
      name: fileName(sourcePath),
      filepath: assetPath(fileName(sourcePath)),
      sourcePath,
      mediaType: audio ? 'audio' : 'video',
      thumbnailUrl: '',
      thumbnailStatus: audio ? 'unavailable' : 'loading',
      durationMs: 0,
      width: 0,
      height: 0,
      disposed: false,
    }),
  );

  group.assets.push(...assets);
  group.expanded = true;
  if (!audio) assets.forEach(enqueueThumbnail);
  showToast(`已添加 ${assets.length} 个素材到“${group.name}”`);
}

async function uploadToDefault() {
  const paths = await pickMediaPaths({ multiple: true });
  if (paths.length) addMediaPathsToGroup(paths, getDefaultGroup());
}

async function uploadToGroup(group) {
  const paths = await pickMediaPaths({
    multiple: true,
    audio: isAudioGroup(group),
  });
  if (paths.length) addMediaPathsToGroup(paths, group);
}

function clearAssetReferences(assetIds) {
  const ids = new Set(assetIds);
  let count = 0;
  model.clips.forEach((clip) => {
    clip.areas.forEach((area) => {
      if (ids.has(area.assetId)) {
        area.assetId = '';
        count += 1;
      }
    });
  });
  return count;
}

function removeGroup(group) {
  const hasAssets = group.assets.length > 0;
  askConfirm({
    title: hasAssets ? '删除非空目录？' : '删除素材目录？',
    message: hasAssets
      ? `“${group.name}”内有 ${group.assets.length} 个素材。删除后素材会一并移除，片段中的相关素材选择也会被清空。`
      : `“${group.name}”将从素材库中移除。`,
    action: () => {
      const cleared = clearAssetReferences(
        group.assets.map((asset) => asset.id),
      );
      group.assets.forEach(disposeAsset);
      model.mediaGroups.splice(model.mediaGroups.indexOf(group), 1);
      showToast(
        cleared ? `目录已删除，已清空 ${cleared} 处片段引用` : '目录已删除',
        cleared ? 'warning' : 'success',
      );
    },
  });
}

function removeAsset(group, asset) {
  askConfirm({
    title: '删除这个素材？',
    message: `“${asset.name}”将被移除，片段中的相关素材选择会同步清空。`,
    action: () => {
      const cleared = clearAssetReferences([asset.id]);
      disposeAsset(asset);
      group.assets.splice(group.assets.indexOf(asset), 1);
      showToast(
        cleared ? `素材已删除，已清空 ${cleared} 处引用` : '素材已删除',
      );
    },
  });
}

function createClip() {
  const previous = model.clips.at(-1);
  const clip = {
    id: generateId(),
    name: `片段 ${model.clips.length + 1}`,
    materialType: 'variable',
    starttime: previous
      ? Number(previous.starttime) + Number(previous.duration)
      : 0,
    duration: 3000,
    topVideo: '',
    topVideoSourcePath: '',
    areas: [],
    subtitles: [],
    transition: {
      enabled: false,
      effect: defaultTransitionEffect.value,
      duration: 500,
    },
  };
  model.clips.push(clip);
  selectedClipId.value = clip.id;
  showToast('已添加新片段');
}

function appendArea({
  assetId = '',
  mirror = 'none',
  speed = 1,
  rotate = 0,
  opacity = 1,
  beauty = null,
  isMirrorGenerated = false,
  mirrorSourceAreaId = '',
  mirrorDirection = '',
  mirrorAxis = null,
  mirroredDirections = [],
  isTriptychGenerated = false,
  triptychGroupId = '',
  triptychSourceAreaId = '',
  triptychRole = '',
  isQuadGenerated = false,
  quadGroupId = '',
  quadSourceAreaId = '',
  quadRole = '',
  index = null,
  x = 0,
  y = 0,
  width = canvasWidth.value,
  height = canvasHeight.value,
} = {}) {
  if (!selectedClip.value) return;
  const nextLayerIndex =
    Math.max(
      0,
      ...selectedClip.value.areas.map((area) => Number(area.index) || 0),
    ) + 1;
  selectedClip.value.areas.push({
    id: generateId(),
    assetId,
    mirror,
    speed,
    rotate,
    opacity: clampNumber(opacity, 0, 1),
    beauty: createAreaBeautySettings(beauty),
    isMirrorGenerated,
    mirrorSourceAreaId,
    mirrorDirection,
    mirrorAxis,
    mirroredDirections: [...mirroredDirections],
    isTriptychGenerated,
    triptychGroupId,
    triptychSourceAreaId,
    triptychRole,
    isQuadGenerated,
    quadGroupId,
    quadSourceAreaId,
    quadRole,
    index:
      index === null || index === undefined
        ? nextLayerIndex
        : Math.max(0, Math.round(Number(index) || 0)),
    x,
    y,
    width,
    height,
  });
  areaDraft.value = selectedClip.value.areas.at(-1);
  areaDialogOpen.value = true;
  showToast('画面区域已添加');
  return areaDraft.value;
}

function newArea() {
  appendArea();
  areaAssetGroupFilter.value = 'all';
}

function startAreaAssetDrag(event, asset) {
  draggedAreaAssetId.value = asset.id;
  event.dataTransfer.effectAllowed = 'copy';
  event.dataTransfer.setData('application/x-aicut-asset-id', asset.id);
  event.dataTransfer.setData('text/plain', asset.id);
}

function finishAreaAssetDrag() {
  draggedAreaAssetId.value = '';
  areaCanvasDragOver.value = false;
}

function handleAreaCanvasDragOver(event) {
  if (!draggedAreaAssetId.value) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  areaCanvasDragOver.value = true;
}

function handleAreaCanvasDragLeave(event) {
  if (event.currentTarget.contains(event.relatedTarget)) return;
  areaCanvasDragOver.value = false;
}

function dropAssetOnAreaCanvas(event) {
  event.preventDefault();
  const assetId =
    event.dataTransfer.getData('application/x-aicut-asset-id') ||
    event.dataTransfer.getData('text/plain') ||
    draggedAreaAssetId.value;
  const assetExists = allAssets.value.some((asset) => asset.id === assetId);
  areaCanvasDragOver.value = false;
  draggedAreaAssetId.value = '';
  if (!assetExists) return;

  const bounds = event.currentTarget.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const canvasX =
    ((event.clientX - bounds.left) / bounds.width) * canvasWidth.value;
  const canvasY =
    ((event.clientY - bounds.top) / bounds.height) * canvasHeight.value;
  const droppedWidth = Math.min(DROPPED_AREA_WIDTH, canvasWidth.value);
  const droppedHeight = Math.min(DROPPED_AREA_HEIGHT, canvasHeight.value);
  const x = Math.round(
    clampNumber(
      canvasX - droppedWidth / 2,
      0,
      canvasWidth.value - droppedWidth,
    ),
  );
  const y = Math.round(
    clampNumber(
      canvasY - droppedHeight / 2,
      0,
      canvasHeight.value - droppedHeight,
    ),
  );

  if (areaDraft.value && !areaDraft.value.assetId) {
    areaDraft.value.assetId = assetId;
    showToast('素材已放入当前画面区域');
  } else {
    appendArea({
      assetId,
      x,
      y,
      width: droppedWidth,
      height: droppedHeight,
    });
  }
}

function editArea(area) {
  area.beauty = createAreaBeautySettings(area.beauty);
  areaDraft.value = area;
  normalizeAreaDraft();
  areaAssetGroupFilter.value = 'all';
  areaDialogOpen.value = true;
}

function selectAreaAsset(assetId) {
  if (!areaDraft.value || isBoundGeneratedArea(areaDraft.value)) return;
  areaDraft.value.assetId = assetId;
}

function selectAreaFromCanvas(areaId) {
  const area = selectedClip.value?.areas.find((item) => item.id === areaId);
  if (area) editArea(area);
}

function closeAreaContextMenu() {
  areaContextMenu.open = false;
  areaContextMenu.areaId = '';
  window.removeEventListener('pointerdown', closeAreaContextMenu);
  window.removeEventListener('blur', closeAreaContextMenu);
  window.removeEventListener('keydown', handleAreaContextMenuKeydown);
}

function handleAreaContextMenuKeydown(event) {
  if (event.key === 'Escape') closeAreaContextMenu();
}

function openAreaContextMenu(event, areaId) {
  closeAreaContextMenu();
  Object.assign(areaContextMenu, {
    open: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - 286)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - 220)),
    areaId,
  });
  window.addEventListener('pointerdown', closeAreaContextMenu);
  window.addEventListener('blur', closeAreaContextMenu);
  window.addEventListener('keydown', handleAreaContextMenuKeydown);
}

function closeAreaDialog() {
  closeAreaContextMenu();
  areaDialogOpen.value = false;
}

function areaForContextMenu(areaId = areaContextMenu.areaId) {
  return selectedClip.value?.areas.find((area) => area.id === areaId) ?? null;
}

function isBoundGeneratedArea(area) {
  return Boolean(
    area?.isMirrorGenerated ||
      area?.isTriptychGenerated ||
      area?.isQuadGenerated,
  );
}

function isTriptychSourceArea(area) {
  return Boolean(area?.triptychGroupId && area?.triptychRole === 'center');
}

function isQuadSourceArea(area) {
  return Boolean(area?.quadGroupId && area?.quadRole === 'top-left');
}

function isLayoutSourceArea(area) {
  return isTriptychSourceArea(area) || isQuadSourceArea(area);
}

function mirrorAxisForGeometry(geometry, direction) {
  if (direction === 'left') return geometry.x;
  if (direction === 'right') return geometry.x + geometry.width;
  if (direction === 'up') return geometry.y;
  return geometry.y + geometry.height;
}

function mirrorAreaGeometry(area, direction, mirrorAxis = null) {
  const geometry = normalizedAreaGeometry(area);
  const target = { ...geometry };
  if (
    mirrorAxis !== null &&
    mirrorAxis !== '' &&
    Number.isFinite(Number(mirrorAxis))
  ) {
    const axis = Number(mirrorAxis);
    if (direction === 'left' || direction === 'right') {
      target.x = axis * 2 - geometry.x - geometry.width;
    } else {
      target.y = axis * 2 - geometry.y - geometry.height;
    }
    return target;
  }
  if (direction === 'up') target.y = geometry.y - geometry.height;
  if (direction === 'down') target.y = geometry.y + geometry.height;
  if (direction === 'left') target.x = geometry.x - geometry.width;
  if (direction === 'right') target.x = geometry.x + geometry.width;
  return target;
}

function canMirrorArea(areaId, direction) {
  const area = areaForContextMenu(areaId);
  if (
    !area?.assetId ||
    isBoundGeneratedArea(area) ||
    isLayoutSourceArea(area) ||
    area.mirroredDirections?.includes(direction)
  ) {
    return false;
  }
  const target = mirrorAreaGeometry(area, direction);
  return (
    target.x >= 0 &&
    target.y >= 0 &&
    target.x + target.width <= canvasWidth.value &&
    target.y + target.height <= canvasHeight.value
  );
}

function areaMirrorDirectionCreated(areaId, direction) {
  return Boolean(
    areaForContextMenu(areaId)?.mirroredDirections?.includes(direction),
  );
}

function composeAreaMirror(area, direction) {
  const nextMirror =
    direction === 'left' || direction === 'right'
      ? 'horizontal'
      : 'vertical';
  if (area.mirror === 'none' || !area.mirror) {
    return { mirror: nextMirror, rotate: area.rotate };
  }
  if (area.mirror === nextMirror) {
    return { mirror: 'none', rotate: area.rotate };
  }
  const rotation = Number(area.rotate) || 0;
  return {
    mirror: 'none',
    rotate: ((((rotation + 180) % 360) + 540) % 360) - 180,
  };
}

function createMirroredArea(direction) {
  const sourceArea = areaForContextMenu();
  if (!sourceArea || !canMirrorArea(sourceArea.id, direction)) return;
  const sourceGeometry = normalizedAreaGeometry(sourceArea);
  const mirrorAxis = mirrorAxisForGeometry(sourceGeometry, direction);
  const geometry = mirrorAreaGeometry(sourceArea, direction, mirrorAxis);
  const transform = composeAreaMirror(sourceArea, direction);
  const directionLabel =
    mirrorDirections.find((item) => item.value === direction)?.label || '';
  closeAreaContextMenu();
  appendArea({
    assetId: sourceArea.assetId,
    mirror: transform.mirror,
    speed: sourceArea.speed,
    rotate: transform.rotate,
    opacity: sourceArea.opacity ?? 1,
    beauty: sourceArea.beauty,
    isMirrorGenerated: true,
    mirrorSourceAreaId: sourceArea.id,
    mirrorDirection: direction,
    mirrorAxis,
    ...geometry,
  });
  sourceArea.mirroredDirections = [
    ...new Set([...(sourceArea.mirroredDirections ?? []), direction]),
  ];
  showToast(`已创建${directionLabel}镜像区域`);
}

function canCreateTriptych(areaId = areaContextMenu.areaId) {
  const area = areaForContextMenu(areaId);
  return Boolean(
    area?.assetId &&
      !isBoundGeneratedArea(area) &&
      !isLayoutSourceArea(area) &&
      (!area.mirror || area.mirror === 'none') &&
      !(area.mirroredDirections?.length > 0),
  );
}

function createTriptych(rotation) {
  const sourceArea = areaForContextMenu();
  if (!sourceArea || !canCreateTriptych(sourceArea.id)) return;
  const groupId = generateId();
  const areaWidth = canvasWidth.value / 3;
  const areaHeight = canvasHeight.value;
  closeAreaContextMenu();
  Object.assign(sourceArea, {
    x: areaWidth,
    y: 0,
    width: areaWidth,
    height: areaHeight,
    mirror: 'none',
    rotate: rotation,
    triptychGroupId: groupId,
    triptychRole: 'center',
  });
  appendArea({
    assetId: sourceArea.assetId,
    mirror: 'none',
    speed: sourceArea.speed,
    rotate: rotation,
    opacity: sourceArea.opacity ?? 1,
    beauty: sourceArea.beauty,
    isTriptychGenerated: true,
    triptychGroupId: groupId,
    triptychSourceAreaId: sourceArea.id,
    triptychRole: 'left',
    x: 0,
    y: 0,
    width: areaWidth,
    height: areaHeight,
  });
  appendArea({
    assetId: sourceArea.assetId,
    mirror: 'none',
    speed: sourceArea.speed,
    rotate: rotation,
    opacity: sourceArea.opacity ?? 1,
    beauty: sourceArea.beauty,
    isTriptychGenerated: true,
    triptychGroupId: groupId,
    triptychSourceAreaId: sourceArea.id,
    triptychRole: 'right',
    x: areaWidth * 2,
    y: 0,
    width: areaWidth,
    height: areaHeight,
  });
  areaDraft.value = sourceArea;
  showToast('三分屏区域已创建');
}

function canCreateQuad(areaId = areaContextMenu.areaId) {
  const area = areaForContextMenu(areaId);
  return Boolean(
    area?.assetId &&
      !isBoundGeneratedArea(area) &&
      !isLayoutSourceArea(area) &&
      (!area.mirror || area.mirror === 'none') &&
      !(area.mirroredDirections?.length > 0),
  );
}

function createQuad() {
  const sourceArea = areaForContextMenu();
  if (!sourceArea || !canCreateQuad(sourceArea.id)) return;

  const groupId = generateId();
  const areaWidth = canvasWidth.value / 2;
  const areaHeight = canvasHeight.value / 2;
  const sharedArea = {
    assetId: sourceArea.assetId,
    mirror: sourceArea.mirror || 'none',
    speed: sourceArea.speed,
    rotate: sourceArea.rotate,
    opacity: sourceArea.opacity ?? 1,
    beauty: sourceArea.beauty,
    isQuadGenerated: true,
    quadGroupId: groupId,
    quadSourceAreaId: sourceArea.id,
    width: areaWidth,
    height: areaHeight,
  };
  closeAreaContextMenu();
  Object.assign(sourceArea, {
    x: 0,
    y: 0,
    width: areaWidth,
    height: areaHeight,
    quadGroupId: groupId,
    quadRole: 'top-left',
  });
  appendArea({
    ...sharedArea,
    quadRole: 'top-right',
    x: areaWidth,
    y: 0,
  });
  appendArea({
    ...sharedArea,
    quadRole: 'bottom-left',
    x: 0,
    y: areaHeight,
  });
  appendArea({
    ...sharedArea,
    quadRole: 'bottom-right',
    x: areaWidth,
    y: areaHeight,
  });
  areaDraft.value = sourceArea;
  showToast('四分屏区域已创建');
}

function openAreaManager() {
  if (clipMaterialType(selectedClip.value) === 'fixed') {
    showToast('固定素材的画面区域由 PR 导入，不能修改。', 'warning');
    return;
  }
  const firstArea = selectedClip.value?.areas[0];
  if (firstArea) {
    editArea(firstArea);
    return;
  }
  areaDraft.value = null;
  areaAssetGroupFilter.value = 'all';
  areaDialogOpen.value = true;
}

function removeArea(area) {
  const linkedMirrorCount = area.isMirrorGenerated
    ? 0
    : (selectedClip.value?.areas ?? []).filter(
        (candidate) =>
          candidate.isMirrorGenerated &&
          candidate.mirrorSourceAreaId === area.id,
      ).length;
  const linkedTriptychCount = area.triptychGroupId
    ? (selectedClip.value?.areas ?? []).filter(
        (candidate) => candidate.triptychGroupId === area.triptychGroupId,
      ).length
    : 0;
  const linkedQuadCount = area.quadGroupId
    ? (selectedClip.value?.areas ?? []).filter(
        (candidate) => candidate.quadGroupId === area.quadGroupId,
      ).length
    : 0;
  askConfirm({
    title: '删除画面区域？',
    message: linkedQuadCount
      ? '该区域属于四分屏，四个关联区域会一起删除。'
      : linkedTriptychCount
        ? '该区域属于三分屏，三个关联区域会一起删除。'
        : linkedMirrorCount
          ? `该区域和关联的 ${linkedMirrorCount} 个镜像区域会一起删除。`
          : '该 Area 的素材和画面参数会被移除。',
    action: () => {
      const areas = selectedClip.value?.areas;
      if (!areas) return;
      const removedIndex = areas.indexOf(area);
      if (removedIndex < 0) return;
      if (
        area.isMirrorGenerated &&
        area.mirrorSourceAreaId &&
        area.mirrorDirection
      ) {
        const sourceArea = areas.find(
          (candidate) => candidate.id === area.mirrorSourceAreaId,
        );
        if (sourceArea?.mirroredDirections) {
          sourceArea.mirroredDirections = sourceArea.mirroredDirections.filter(
            (direction) => direction !== area.mirrorDirection,
          );
        }
      }
      const removedIds = new Set([area.id]);
      if (area.triptychGroupId) {
        areas.forEach((candidate) => {
          if (candidate.triptychGroupId === area.triptychGroupId) {
            removedIds.add(candidate.id);
          }
        });
      }
      if (area.quadGroupId) {
        areas.forEach((candidate) => {
          if (candidate.quadGroupId === area.quadGroupId) {
            removedIds.add(candidate.id);
          }
        });
      }
      if (!area.isMirrorGenerated) {
        areas.forEach((candidate) => {
          if (
            candidate.isMirrorGenerated &&
            candidate.mirrorSourceAreaId === area.id
          ) {
            removedIds.add(candidate.id);
          }
        });
      }
      const remainingAreas = areas.filter(
        (candidate) => !removedIds.has(candidate.id),
      );
      areas.splice(0, areas.length, ...remainingAreas);
      if (areaDraft.value && removedIds.has(areaDraft.value.id)) {
        const nextArea = areas[Math.min(removedIndex, areas.length - 1)];
        if (nextArea) editArea(nextArea);
        else {
          areaDraft.value = null;
        }
      }
      showToast('画面区域已删除');
    },
  });
}

function openSubtitleManager() {
  if (!selectedClip.value) return;
  subtitleDialogOpen.value = true;
  const firstSubtitle = selectedClip.value.subtitles[0];
  if (firstSubtitle) editSubtitle(firstSubtitle);
  else subtitleDraft.value = null;
}

function createSubtitle() {
  if (!selectedClip.value) return;
  const subtitle = {
    id: generateId(),
    timeMode: 'relative',
    direction: 'horizontal',
    time: 0,
    duration: 5000,
    minlen: 2,
    maxlen: 20,
    defaultText: '',
    fontFamily: 'Songti SC',
    fontSize: 60,
    color: '#ffffff',
    x: canvasWidth.value / 2,
    y: canvasHeight.value * (5 / 6),
    expanded: true,
  };
  selectedClip.value.subtitles.push(subtitle);
  subtitleDraft.value = subtitle;
  subtitleDialogOpen.value = true;
  nextTick(normalizeSubtitleDraftPosition);
  showToast('已添加新字幕');
}

function editSubtitle(subtitle) {
  if (!subtitle) return;
  subtitle.direction =
    subtitle.direction === 'vertical' ? 'vertical' : 'horizontal';
  subtitleDraft.value = subtitle;
  subtitleDialogOpen.value = true;
  nextTick(normalizeSubtitleDraftPosition);
}

function setSubtitleDirection(direction) {
  if (!subtitleDraft.value) return;
  subtitleDraft.value.direction =
    direction === 'vertical' ? 'vertical' : 'horizontal';
  nextTick(normalizeSubtitleDraftPosition);
}

function normalizeSubtitleDraftPositionAfterRender() {
  nextTick(normalizeSubtitleDraftPosition);
}

function closeSubtitleDialog() {
  if (subtitleDraft.value) normalizeSubtitleDraftPosition();
  stopSubtitleInteraction();
  subtitleDialogOpen.value = false;
  subtitleDraft.value = null;
}

function removeSubtitle(subtitle) {
  const subtitles = selectedClip.value?.subtitles;
  if (!subtitles) return;
  const index = subtitles.indexOf(subtitle);
  if (index < 0) return;
  const removingActive = subtitleDraft.value?.id === subtitle.id;
  subtitles.splice(index, 1);
  if (removingActive) {
    subtitleDraft.value = subtitles[Math.min(index, subtitles.length - 1)] ?? null;
    if (subtitleDraft.value) nextTick(normalizeSubtitleDraftPosition);
  }
  showToast('字幕已删除');
}

function openRecordingClipEditor(clip) {
  if (!clip) return;
  recordingClipDraft.value = {
    clip,
    narration: String(clip.narration || ''),
    prompt: String(clip.prompt || ''),
  };
}

function closeRecordingClipEditor() {
  recordingClipDraft.value = null;
}

function saveRecordingClipEditor() {
  const draft = recordingClipDraft.value;
  if (!draft) return;
  // 采访音频片段是自动生成的，把旁白/提示词写回对应的 audioParts 条目，
  // 重新生成模板时才能保留。
  if (draft.clip?.audioPartRef) {
    draft.clip.audioPartRef.narration = draft.narration;
    draft.clip.audioPartRef.prompt = draft.prompt;
    closeRecordingClipEditor();
    showToast('音频提示词已更新，生成模板后写入 XML');
    return;
  }
  if (!(model.tracks.recordingClips || []).includes(draft.clip)) {
    closeRecordingClipEditor();
    showToast('录音片段已更新，请重新选择。', 'warning');
    return;
  }
  draft.clip.narration = draft.narration;
  draft.clip.prompt = draft.prompt;
  closeRecordingClipEditor();
  showToast('录音片段文案已更新，生成模板后写入 XML');
}

function sequenceAudioTrackSourcePath(track) {
  if (track === 'recording' && recordingTrackClips.value.length) {
    return recordingTrackClips.value.find((clip) => clip.sourcePath)?.sourcePath || '';
  }
  return String(selectedFilePaths[track] || '').trim();
}

function stopSequenceAudioAnimation() {
  if (sequenceAudioAnimationFrame) {
    window.cancelAnimationFrame(sequenceAudioAnimationFrame);
    sequenceAudioAnimationFrame = 0;
  }
}

function sequencePlayheadPixelLeft() {
  const duration = Math.max(1, sequenceTimelineDuration.value);
  const time = clampNumber(sequencePlayheadTime.value, 0, duration);
  return (
    SEQUENCE_TRACKS_HORIZONTAL_PADDING / 2 +
    SEQUENCE_TRACK_LABEL_WIDTH +
    (time / duration) * sequenceTimelineLaneWidth.value
  );
}

function keepSequencePlayheadVisible() {
  const scroller = sequenceTracksScrollerRef.value;
  if (!scroller || sequencePlayheadDragging.value) return;
  const playheadLeft = sequencePlayheadPixelLeft();
  const visibleLeft =
    scroller.scrollLeft +
    SEQUENCE_TRACK_LABEL_WIDTH +
    SEQUENCE_TRACKS_HORIZONTAL_PADDING / 2;
  const visibleRight = scroller.scrollLeft + scroller.clientWidth - 28;
  if (playheadLeft < visibleLeft) {
    const nextScrollLeft = Math.max(
      0,
      playheadLeft -
        SEQUENCE_TRACK_LABEL_WIDTH -
        SEQUENCE_TRACKS_HORIZONTAL_PADDING / 2,
    );
    scroller.scrollLeft = nextScrollLeft;
    sequenceTracksScrollLeft.value = nextScrollLeft;
  } else if (playheadLeft > visibleRight) {
    const nextScrollLeft = Math.min(
      scroller.scrollWidth - scroller.clientWidth,
      playheadLeft - scroller.clientWidth + 56,
    );
    scroller.scrollLeft = nextScrollLeft;
    sequenceTracksScrollLeft.value = nextScrollLeft;
  }
}

function syncSequencePlayheadFromPlayer(player) {
  if (!player || !Number.isFinite(player.currentTime)) return;
  sequencePlayheadTime.value = clampNumber(
    player.currentTime * 1000,
    0,
    sequenceTimelineDuration.value,
  );
}

function recordingClipAtTime(timeMs) {
  return (model.tracks.recordingClips || []).find(
    (clip) => timeMs >= Number(clip.starttime) && timeMs < Number(clip.endtime),
  ) || null;
}

function releaseRecordingSegmentPlayer(playback) {
  const player = playback?.player;
  if (!player) return;
  playback.player = null;
  player.pause();
  player.onended = null;
  player.onerror = null;
  player.removeAttribute('src');
  player.load();
}

async function syncRecordingSegmentPlayer(playback) {
  if (sequenceRecordingPlayback !== playback || playback.paused) return;
  const clip = recordingClipAtTime(sequencePlayheadTime.value);
  if (clip === playback.clip) return;
  releaseRecordingSegmentPlayer(playback);
  playback.clip = clip;
  if (!clip) {
    loadingSequenceAudioTrack.value = '';
    return;
  }
  if (!clip.sourcePath) {
    stopSequenceAudioPreview();
    showToast('录音片段文件不存在，请重新导入', 'error');
    return;
  }
  let source;
  try {
    source = convertFileSrc(clip.sourcePath);
  } catch {
    stopSequenceAudioPreview();
    showToast('录音片段文件路径无效', 'error');
    return;
  }
  const player = new Audio(source);
  playback.player = player;
  loadingSequenceAudioTrack.value = 'recording';
  player.onended = () => {
    if (sequenceRecordingPlayback === playback && playback.player === player) {
      releaseRecordingSegmentPlayer(playback);
    }
  };
  player.onerror = () => {
    if (sequenceRecordingPlayback !== playback || playback.player !== player) return;
    stopSequenceAudioPreview();
    showToast('录音片段播放失败', 'error');
  };
  try {
    await waitForSequenceAudioMetadata(player);
    if (sequenceRecordingPlayback !== playback || playback.player !== player || playback.paused) return;
    const currentMs = sequencePlayheadTime.value;
    if (currentMs >= Number(clip.endtime)) return;
    const clipSeconds = Math.max(0, (currentMs - Number(clip.starttime)) / 1000);
    const duration = Number(player.duration);
    player.currentTime = Number.isFinite(duration)
      ? Math.min(clipSeconds, Math.max(0, duration - 0.01))
      : clipSeconds;
    await player.play();
    if (sequenceRecordingPlayback === playback && playback.player === player) {
      loadingSequenceAudioTrack.value = '';
    }
  } catch (error) {
    if (sequenceRecordingPlayback !== playback || playback.player !== player) return;
    stopSequenceAudioPreview();
    showToast(error?.message || '录音片段播放失败', 'error');
  }
}

function seekRecordingPlaybackToPlayhead(playback) {
  if (!playback || sequenceRecordingPlayback !== playback) return;
  playback.anchorPlayheadMs = sequencePlayheadTime.value;
  playback.anchorClockMs = performance.now();
  releaseRecordingSegmentPlayer(playback);
  playback.clip = null;
  if (!playback.paused) void syncRecordingSegmentPlayer(playback);
}

function resumeRecordingPlayback(playback) {
  if (!playback || sequenceRecordingPlayback !== playback) return;
  playback.paused = false;
  seekRecordingPlaybackToPlayhead(playback);
  startSequenceAudioAnimation();
}

function updateSequenceAudioPlayhead() {
  const recordingPlayback = sequenceRecordingPlayback;
  if (recordingPlayback) {
    if (recordingPlayback.paused || sequencePlayheadDragging.value) {
      sequenceAudioAnimationFrame = 0;
      return;
    }
    sequencePlayheadTime.value = clampNumber(
      recordingPlayback.anchorPlayheadMs + performance.now() - recordingPlayback.anchorClockMs,
      0,
      Number(model.duration) || sequenceTimelineDuration.value,
    );
    if (sequencePlayheadTime.value >= Number(model.duration)) {
      stopSequenceAudioPreview({ syncPlayhead: false });
      return;
    }
    keepSequencePlayheadVisible();
    void syncRecordingSegmentPlayer(recordingPlayback);
    sequenceAudioAnimationFrame = window.requestAnimationFrame(updateSequenceAudioPlayhead);
    return;
  }
  const player = sequenceAudioPreviewPlayer;
  if (!player || player.paused || sequencePlayheadDragging.value) {
    sequenceAudioAnimationFrame = 0;
    return;
  }
  syncSequencePlayheadFromPlayer(player);
  keepSequencePlayheadVisible();
  if (sequencePlayheadTime.value >= sequenceTimelineDuration.value) {
    stopSequenceAudioPreview();
    return;
  }
  sequenceAudioAnimationFrame = window.requestAnimationFrame(
    updateSequenceAudioPlayhead,
  );
}

function startSequenceAudioAnimation() {
  stopSequenceAudioAnimation();
  sequenceAudioAnimationFrame = window.requestAnimationFrame(
    updateSequenceAudioPlayhead,
  );
}

function seekSequenceAudioToPlayhead(player, { resetAtEnd = false } = {}) {
  if (!player) return;
  let targetSeconds = Math.max(0, sequencePlayheadTime.value / 1000);
  const duration = Number(player.duration);
  if (Number.isFinite(duration) && duration > 0) {
    if (resetAtEnd && targetSeconds >= duration - 0.02) {
      targetSeconds = 0;
      sequencePlayheadTime.value = 0;
    } else {
      targetSeconds = Math.min(targetSeconds, duration);
    }
  }
  try {
    player.currentTime = targetSeconds;
  } catch {
    // 元数据尚未就绪时，由 loadedmetadata 后的播放流程再次定位。
  }
}

function waitForSequenceAudioMetadata(player) {
  if (player.readyState >= 1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    player.addEventListener('loadedmetadata', resolve, { once: true });
    player.addEventListener(
      'error',
      () => reject(new Error('音频轨道加载失败')),
      { once: true },
    );
    player.load();
  });
}

function stopSequenceAudioPreview({ syncPlayhead = true } = {}) {
  if (sequenceRecordingPlayback) {
    const playback = sequenceRecordingPlayback;
    sequenceRecordingPlayback = null;
    releaseRecordingSegmentPlayer(playback);
  }
  const player = sequenceAudioPreviewPlayer;
  sequenceAudioPreviewPlayer = null;
  stopSequenceAudioAnimation();
  if (player) {
    if (syncPlayhead) syncSequencePlayheadFromPlayer(player);
    player.pause();
    player.onplaying = null;
    player.onwaiting = null;
    player.onended = null;
    player.onerror = null;
    player.removeAttribute('src');
    player.load();
  }
  playingSequenceAudioTrack.value = '';
  loadingSequenceAudioTrack.value = '';
}

async function resumeSequenceAudioPreview(player) {
  if (!player || sequenceAudioPreviewPlayer !== player) return;
  seekSequenceAudioToPlayhead(player, { resetAtEnd: true });
  loadingSequenceAudioTrack.value = playingSequenceAudioTrack.value;
  try {
    await player.play();
  } catch (error) {
    if (sequenceAudioPreviewPlayer !== player) return;
    stopSequenceAudioPreview();
    showToast(error?.message || '音频轨道播放失败', 'error');
  }
}

async function toggleSequenceAudioPreview(track) {
  const sourcePath = sequenceAudioTrackSourcePath(track);
  if (!sourcePath) {
    showToast('当前音频轨道没有可播放的文件', 'warning');
    return;
  }

  const isCurrentTrack =
    playingSequenceAudioTrack.value === track ||
    loadingSequenceAudioTrack.value === track;
  if (isCurrentTrack) {
    stopSequenceAudioPreview();
    return;
  }

  stopSequenceAudioPreview();
  if (track === 'recording' && model.tracks.recordingClips?.length) {
    if (sequencePlayheadTime.value >= Number(model.duration)) {
      sequencePlayheadTime.value = 0;
    }
    const playback = {
      anchorPlayheadMs: sequencePlayheadTime.value,
      anchorClockMs: performance.now(),
      clip: null,
      player: null,
      paused: false,
    };
    sequenceRecordingPlayback = playback;
    playingSequenceAudioTrack.value = 'recording';
    void syncRecordingSegmentPlayer(playback);
    startSequenceAudioAnimation();
    return;
  }
  let source = '';
  try {
    source = convertFileSrc(sourcePath);
  } catch {
    showToast('当前音频文件路径无效', 'error');
    return;
  }

  const player = new Audio(source);
  sequenceAudioPreviewPlayer = player;
  loadingSequenceAudioTrack.value = track;
  player.preload = 'auto';
  player.onplaying = () => {
    if (sequenceAudioPreviewPlayer !== player) return;
    playingSequenceAudioTrack.value = track;
    loadingSequenceAudioTrack.value = '';
    startSequenceAudioAnimation();
  };
  player.onwaiting = () => {
    if (sequenceAudioPreviewPlayer === player) {
      loadingSequenceAudioTrack.value = track;
    }
  };
  player.onended = () => {
    if (sequenceAudioPreviewPlayer === player) stopSequenceAudioPreview();
  };
  player.onerror = () => {
    if (sequenceAudioPreviewPlayer !== player) return;
    stopSequenceAudioPreview();
    showToast('音频轨道播放失败', 'error');
  };

  try {
    await waitForSequenceAudioMetadata(player);
    if (sequenceAudioPreviewPlayer !== player) return;
    seekSequenceAudioToPlayhead(player, { resetAtEnd: true });
    await player.play();
  } catch (error) {
    if (sequenceAudioPreviewPlayer !== player) return;
    stopSequenceAudioPreview();
    showToast(error?.message || '音频轨道播放失败', 'error');
  }
}

function sequenceTimeFromClientX(clientX) {
  const ruler = sequenceTimelineRulerRef.value;
  if (!ruler) return sequencePlayheadTime.value;
  const bounds = ruler.getBoundingClientRect();
  if (!bounds.width) return sequencePlayheadTime.value;
  const scrollerBounds = sequenceTracksScrollerRef.value?.getBoundingClientRect();
  const visibleLeft = scrollerBounds
    ? Math.max(
        bounds.left,
        scrollerBounds.left + SEQUENCE_TRACK_LABEL_WIDTH + 8,
      )
    : bounds.left;
  const visibleRight = scrollerBounds
    ? Math.min(bounds.right, scrollerBounds.right - 8)
    : bounds.right;
  const constrainedClientX = clampNumber(
    clientX,
    visibleLeft,
    Math.max(visibleLeft, visibleRight),
  );
  const ratio = clampNumber(
    (constrainedClientX - bounds.left) / bounds.width,
    0,
    1,
  );
  return ratio * sequenceTimelineDuration.value;
}

function handleSequenceTracksScroll(event) {
  sequenceTracksScrollLeft.value = Math.max(
    0,
    Number(event.currentTarget?.scrollLeft) || 0,
  );
}

function seekActiveSequenceAudioToPlayhead() {
  if (sequenceRecordingPlayback) {
    seekRecordingPlaybackToPlayhead(sequenceRecordingPlayback);
    return;
  }
  const player = sequenceAudioPreviewPlayer;
  if (!player?.readyState) return;
  seekSequenceAudioToPlayhead(player);
}

function handleSequenceTimelineRulerClick(event) {
  if (sequencePlayheadDragging.value) return;
  sequencePlayheadTime.value = sequenceTimeFromClientX(event.clientX);
  seekActiveSequenceAudioToPlayhead();
}

function selectSequenceTrackClip(clip) {
  if (!clip) return;
  selectedClipId.value = clip.id;
  sequencePlayheadTime.value = clampNumber(
    Number(clip.starttime) || 0,
    0,
    sequenceTimelineDuration.value,
  );
  seekActiveSequenceAudioToPlayhead();
  keepSequencePlayheadVisible();
}

function handleTemplatePreviewPlaybackChange(state = {}) {
  const currentTime = Math.max(0, Number(state.currentTime) || 0) * 1000;
  sequencePlayheadTime.value = clampNumber(
    currentTime,
    0,
    sequenceTimelineDuration.value,
  );
  keepSequencePlayheadVisible();
}

function updateSequencePlayheadFromPointer(event) {
  sequencePlayheadTime.value = sequenceTimeFromClientX(event.clientX);
  if (sequenceRecordingPlayback) {
    seekRecordingPlaybackToPlayhead(sequenceRecordingPlayback);
    return;
  }
  const player = sequenceAudioPreviewPlayer;
  if (player?.readyState >= 1) {
    seekSequenceAudioToPlayhead(player);
  }
}

function removeSequencePlayheadDragListeners() {
  if (sequencePlayheadMoveHandler) {
    window.removeEventListener('pointermove', sequencePlayheadMoveHandler);
    sequencePlayheadMoveHandler = null;
  }
  if (sequencePlayheadUpHandler) {
    window.removeEventListener('pointerup', sequencePlayheadUpHandler);
    window.removeEventListener('pointercancel', sequencePlayheadUpHandler);
    sequencePlayheadUpHandler = null;
  }
}

function finishSequencePlayheadDrag(event, { resume = true } = {}) {
  if (!sequencePlayheadDragging.value) return;
  if (event?.clientX !== undefined) updateSequencePlayheadFromPointer(event);
  removeSequencePlayheadDragListeners();
  sequencePlayheadDragging.value = false;

  const shouldResume = resume && sequenceAudioResumeAfterDrag;
  sequenceAudioResumeAfterDrag = false;
  const player = sequenceAudioPreviewPlayer;
  if (shouldResume && sequenceRecordingPlayback) {
    resumeRecordingPlayback(sequenceRecordingPlayback);
    return;
  }
  if (shouldResume && player) {
    void resumeSequenceAudioPreview(player);
  }
}

function startSequencePlayheadDrag(event) {
  if (!sequenceTimelineRulerRef.value) return;
  const player = sequenceAudioPreviewPlayer;
  sequenceAudioResumeAfterDrag = Boolean(
    (player && !player.paused) ||
    (sequenceRecordingPlayback && !sequenceRecordingPlayback.paused),
  );
  if (sequenceAudioResumeAfterDrag) {
    player?.pause();
    if (sequenceRecordingPlayback) {
      sequenceRecordingPlayback.paused = true;
      releaseRecordingSegmentPlayer(sequenceRecordingPlayback);
      sequenceRecordingPlayback.clip = null;
    }
  }
  stopSequenceAudioAnimation();
  sequencePlayheadDragging.value = true;
  updateSequencePlayheadFromPointer(event);

  sequencePlayheadMoveHandler = (moveEvent) => {
    updateSequencePlayheadFromPointer(moveEvent);
    moveEvent.preventDefault();
  };
  sequencePlayheadUpHandler = (upEvent) => {
    finishSequencePlayheadDrag(upEvent);
  };
  window.addEventListener('pointermove', sequencePlayheadMoveHandler);
  window.addEventListener('pointerup', sequencePlayheadUpHandler);
  window.addEventListener('pointercancel', sequencePlayheadUpHandler);
  event.preventDefault();
}

async function updateTrackFile(track) {
  const [sourcePath] = await pickMediaPaths({
    audio: track === 'audioBackground' || track === 'recording',
  });
  if (!sourcePath) return;
  if (
    track === 'audioBackground' ||
    track === 'recording'
  ) {
    stopSequenceAudioPreview();
  }
  selectedFilePaths[track] = sourcePath;
  if (track === 'recording') {
    model.tracks.recordingClips = [];
  }
  model.tracks[track] = assetPath(fileName(sourcePath));
}

async function updateDemoFile() {
  const [sourcePath] = await pickMediaPaths();
  if (!sourcePath) return;
  selectedFilePaths.demo = sourcePath;
  model.demoPath = assetPath(fileName(sourcePath));
}

function clearTrackFile(track) {
  if (
    track === 'audioBackground' ||
    track === 'recording'
  ) {
    stopSequenceAudioPreview();
  }
  selectedFilePaths[track] = '';
  model.tracks[track] = '';
  if (track === 'recording') model.tracks.recordingClips = [];
}

async function updateSelectedClipTopVideo() {
  if (!selectedClip.value) return;
  const [sourcePath] = await pickMediaPaths();
  if (!sourcePath) return;
  selectedClip.value.topVideo = assetPath(fileName(sourcePath));
  selectedClip.value.topVideoSourcePath = sourcePath;
  enqueueFixedClipThumbnail(selectedClip.value);
}

function clearSelectedClipTopVideo() {
  if (!selectedClip.value) return;
  disposeFixedClipThumbnail(selectedClip.value);
  selectedClip.value.topVideo = '';
  selectedClip.value.topVideoSourcePath = '';
}

function clearDemoFile() {
  selectedFilePaths.demo = '';
  model.demoPath = '';
}

function clampNumber(value, min, max) {
  return Math.min(
    max,
    Math.max(min, Number.isFinite(Number(value)) ? Number(value) : min),
  );
}

function normalizedAreaGeometry(area) {
  const rawWidth = Number(area?.width);
  const rawHeight = Number(area?.height);
  const width = Number.isFinite(rawWidth) ? Math.max(1, rawWidth) : 1;
  const height = Number.isFinite(rawHeight) ? Math.max(1, rawHeight) : 1;
  const rawX = Number(area?.x);
  const rawY = Number(area?.y);
  return {
    x: Number.isFinite(rawX) ? rawX : 0,
    y: Number.isFinite(rawY) ? rawY : 0,
    width,
    height,
  };
}

function areaRectStyle(area) {
  if (!area) return {};
  const { x, y, width, height } = normalizedAreaGeometry(area);
  return {
    left: `${(x / canvasWidth.value) * 100}%`,
    top: `${(y / canvasHeight.value) * 100}%`,
    width: `${(width / canvasWidth.value) * 100}%`,
    height: `${(height / canvasHeight.value) * 100}%`,
    zIndex: Math.max(0, Math.round(Number(area.index) || 0)) + 1,
  };
}

function areaImageTransformStyle(area) {
  if (!area) return {};
  const scaleX =
    area.mirror === 'horizontal' || area.mirror === 'both' ? -1 : 1;
  const scaleY = area.mirror === 'vertical' || area.mirror === 'both' ? -1 : 1;
  const rotate = Number.isFinite(Number(area.rotate)) ? Number(area.rotate) : 0;
  const opacity = clampNumber(area.opacity ?? 1, 0, 1);
  const normalizedRotation = ((rotate % 360) + 360) % 360;
  if (normalizedRotation === 90 || normalizedRotation === 270) {
    const width = Math.max(1, Number(area.width) || 1);
    const height = Math.max(1, Number(area.height) || 1);
    return {
      inset: 'auto',
      left: '50%',
      top: '50%',
      width: `${(height / width) * 100}%`,
      height: `${(width / height) * 100}%`,
      opacity,
      transform: `translate(-50%, -50%) rotate(${rotate}deg) scale(${scaleX}, ${scaleY})`,
    };
  }
  return {
    objectFit: isTriptychSourceArea(area) || area.triptychGroupId
      ? 'contain'
      : 'cover',
    opacity,
    transform: `rotate(${rotate}deg) scale(${scaleX}, ${scaleY})`,
  };
}

function createAreaBeautySettings(values = {}) {
  const source = values && typeof values === 'object' ? values : {};
  const lutStyle = lutOptionIdFromStoredValue(source.lutStyle);
  const skinTone = AREA_SKIN_TONE_OPTIONS.some(
    (option) => option.value === source.skinTone,
  )
    ? source.skinTone
    : 'off';
  return {
    lutStyle,
    lutIntensity: clampNumber(
      source.lutIntensity ?? DEFAULT_AREA_BEAUTY_SETTINGS.lutIntensity,
      0,
      100,
    ),
    skinTone,
    skinIntensity: clampNumber(
      source.skinIntensity ?? DEFAULT_AREA_BEAUTY_SETTINGS.skinIntensity,
      0,
      100,
    ),
    smoothing: clampNumber(
      source.smoothing ?? DEFAULT_AREA_BEAUTY_SETTINGS.smoothing,
      0,
      100,
    ),
    whitening: clampNumber(
      source.whitening ?? DEFAULT_AREA_BEAUTY_SETTINGS.whitening,
      0,
      100,
    ),
    saturation: clampNumber(
      source.saturation ?? DEFAULT_AREA_BEAUTY_SETTINGS.saturation,
      0,
      200,
    ),
    stabilization: Boolean(source.stabilization),
    oneClickBeauty: Boolean(source.oneClickBeauty),
  };
}

function applyGlobalLutToVariableAreas() {
  const globalLutStyle =
    model.videoStyle === 'none' ||
    resolveLutIdFromStoredValue(model.videoStyle) !== 'none'
      ? model.videoStyle
      : 'none';
  const globalLutIntensity = clampNumber(model.progress, 0, 100);

  model.clips.forEach((clip) => {
    if (clipMaterialType(clip) !== 'variable') return;
    (clip.areas ?? []).forEach((area) => {
      if (!area.beauty || typeof area.beauty !== 'object') {
        area.beauty = createAreaBeautySettings();
      }
      const inheritsGlobal = globalLutInheritedAreaIds.has(area.id);
      const hasAreaLut = area.beauty.lutStyle !== 'none';
      if (hasAreaLut && !inheritsGlobal) return;

      globalLutInheritedAreaIds.add(area.id);
      area.beauty.lutStyle = globalLutStyle;
      if (globalLutStyle !== 'none') {
        area.beauty.lutIntensity = globalLutIntensity;
      }
    });
  });
}

function markAreaLutExplicit(area = areaDraft.value) {
  if (!area) return;
  if (area.beauty?.lutStyle === 'none') {
    globalLutInheritedAreaIds.add(area.id);
    applyGlobalLutToVariableAreas();
    return;
  }
  globalLutInheritedAreaIds.delete(area.id);
}

function handleAreaLutStyleChange(event) {
  if (!areaDraft.value?.beauty) return;
  const lutStyle = String(event?.target?.value || 'none');
  areaDraft.value.beauty.lutStyle =
    lutStyle === 'none' || isLutReady(lutStyle) ? lutStyle : 'none';
  markAreaLutExplicit();
}

function normalizeAreaBeautyValue(key, min = 0, max = 100) {
  if (!areaDraft.value?.beauty) return;
  areaDraft.value.beauty[key] = clampNumber(
    areaDraft.value.beauty[key],
    min,
    max,
  );
}

function resetAreaBeauty() {
  if (!areaDraft.value || isBoundGeneratedArea(areaDraft.value)) return;
  areaDraft.value.beauty = createAreaBeautySettings();
  globalLutInheritedAreaIds.add(areaDraft.value.id);
  applyGlobalLutToVariableAreas();
}

function resolveMirrorAxis(sourceArea, boundArea) {
  const storedAxis = Number(boundArea.mirrorAxis);
  if (
    boundArea.mirrorAxis !== null &&
    boundArea.mirrorAxis !== '' &&
    Number.isFinite(storedAxis)
  ) {
    return storedAxis;
  }

  const source = normalizedAreaGeometry(sourceArea);
  const bound = normalizedAreaGeometry(boundArea);
  let axis;
  if (boundArea.mirrorDirection === 'left') {
    axis = (source.x + bound.x + bound.width) / 2;
  } else if (boundArea.mirrorDirection === 'right') {
    axis = (source.x + source.width + bound.x) / 2;
  } else if (boundArea.mirrorDirection === 'up') {
    axis = (source.y + bound.y + bound.height) / 2;
  } else {
    axis = (source.y + source.height + bound.y) / 2;
  }
  boundArea.mirrorAxis = axis;
  return axis;
}

function syncMirroredAreasForSource(sourceArea, clip = selectedClip.value) {
  if (!sourceArea || isBoundGeneratedArea(sourceArea) || !clip) return;
  clip.areas.forEach((boundArea) => {
    if (
      boundArea.isMirrorGenerated &&
      boundArea.mirrorSourceAreaId === sourceArea.id
    ) {
      const mirrorAxis = resolveMirrorAxis(sourceArea, boundArea);
      const geometry = mirrorAreaGeometry(
        sourceArea,
        boundArea.mirrorDirection,
        mirrorAxis,
      );
      const transform = composeAreaMirror(
        sourceArea,
        boundArea.mirrorDirection,
      );
      Object.assign(boundArea, {
        assetId: sourceArea.assetId,
        speed: sourceArea.speed,
        opacity: sourceArea.opacity ?? 1,
        beauty: createAreaBeautySettings(sourceArea.beauty),
        mirror: transform.mirror,
        rotate: transform.rotate,
        ...geometry,
      });
      return;
    }
    if (
      boundArea.isTriptychGenerated &&
      boundArea.triptychSourceAreaId === sourceArea.id
    ) {
      const geometry = normalizedAreaGeometry(sourceArea);
      Object.assign(boundArea, {
        assetId: sourceArea.assetId,
        speed: sourceArea.speed,
        opacity: sourceArea.opacity ?? 1,
        beauty: createAreaBeautySettings(sourceArea.beauty),
        mirror: sourceArea.mirror || 'none',
        rotate: sourceArea.rotate,
        x:
          boundArea.triptychRole === 'left'
            ? geometry.x - geometry.width
            : geometry.x + geometry.width,
        y: geometry.y,
        width: geometry.width,
        height: geometry.height,
      });
      return;
    }
    if (
      boundArea.isQuadGenerated &&
      boundArea.quadSourceAreaId === sourceArea.id
    ) {
      const geometry = normalizedAreaGeometry(sourceArea);
      const isRight = boundArea.quadRole.endsWith('right');
      const isBottom = boundArea.quadRole.startsWith('bottom');
      Object.assign(boundArea, {
        assetId: sourceArea.assetId,
        speed: sourceArea.speed,
        opacity: sourceArea.opacity ?? 1,
        beauty: createAreaBeautySettings(sourceArea.beauty),
        mirror: sourceArea.mirror || 'none',
        rotate: sourceArea.rotate,
        x: geometry.x + (isRight ? geometry.width : 0),
        y: geometry.y + (isBottom ? geometry.height : 0),
        width: geometry.width,
        height: geometry.height,
      });
    }
  });
}

function syncAllMirroredAreas() {
  model.clips.forEach((clip) => {
    clip.areas
      .filter((area) => !isBoundGeneratedArea(area))
      .forEach((area) => syncMirroredAreasForSource(area, clip));
  });
}

function normalizeAreaDraft() {
  if (!areaDraft.value || isBoundGeneratedArea(areaDraft.value)) return;
  const rawX = Number(areaDraft.value.x);
  const rawY = Number(areaDraft.value.y);
  Object.assign(areaDraft.value, {
    x: Number.isFinite(rawX) ? rawX : 0,
    y: Number.isFinite(rawY) ? rawY : 0,
    width: Math.max(1, Number(areaDraft.value.width) || 1),
    height: Math.max(1, Number(areaDraft.value.height) || 1),
  });
}

function normalizeAreaIndex(area = areaDraft.value) {
  if (!area) return;
  area.index = Math.max(0, Math.round(Number(area.index) || 0));
}

function normalizeAreaOpacity(area = areaDraft.value) {
  if (!area) return;
  area.opacity = clampNumber(area.opacity ?? 1, 0, 1);
}

function stopAreaInteraction(event) {
  if (event && areaInteraction && event.pointerId !== areaInteraction.pointerId)
    return;
  if (areaMoveFrame) {
    window.cancelAnimationFrame(areaMoveFrame);
    areaMoveFrame = 0;
  }
  if (pendingAreaMove && areaInteraction) {
    applyAreaInteractionMove(pendingAreaMove);
  }
  pendingAreaMove = null;
  areaInteraction = null;
  window.removeEventListener('pointermove', moveAreaInteraction);
  window.removeEventListener('pointerup', stopAreaInteraction);
  window.removeEventListener('pointercancel', stopAreaInteraction);
}

function startAreaInteraction(event, mode) {
  if (
    !areaDraft.value ||
    isBoundGeneratedArea(areaDraft.value) ||
    event.button !== 0
  ) {
    return;
  }
  const preview = event.currentTarget.closest('.screen-preview');
  const bounds = preview?.getBoundingClientRect();
  if (!bounds?.width || !bounds?.height) return;

  stopAreaInteraction();
  normalizeAreaDraft();
  const geometry = normalizedAreaGeometry(areaDraft.value);
  areaInteraction = {
    pointerId: event.pointerId,
    mode,
    startClientX: event.clientX,
    startClientY: event.clientY,
    scaleX: canvasWidth.value / bounds.width,
    scaleY: canvasHeight.value / bounds.height,
    startLeft: geometry.x,
    startTop: geometry.y,
    startRight: geometry.x + geometry.width,
    startBottom: geometry.y + geometry.height,
  };
  window.addEventListener('pointermove', moveAreaInteraction);
  window.addEventListener('pointerup', stopAreaInteraction);
  window.addEventListener('pointercancel', stopAreaInteraction);
  event.preventDefault();
}

function moveAreaInteraction(event) {
  if (
    !areaInteraction ||
    event.pointerId !== areaInteraction.pointerId ||
    !areaDraft.value
  )
    return;
  pendingAreaMove = {
    pointerId: event.pointerId,
    clientX: event.clientX,
    clientY: event.clientY,
  };
  if (!areaMoveFrame) {
    areaMoveFrame = window.requestAnimationFrame(() => {
      areaMoveFrame = 0;
      const pendingMove = pendingAreaMove;
      pendingAreaMove = null;
      if (!pendingMove || !areaInteraction) return;
      applyAreaInteractionMove(pendingMove);
    });
  }
  event.preventDefault();
}

function applyAreaInteractionMove(event) {
  if (
    !areaInteraction ||
    event.pointerId !== areaInteraction.pointerId ||
    !areaDraft.value
  )
    return;
  const state = areaInteraction;
  const dx = (event.clientX - state.startClientX) * state.scaleX;
  const dy = (event.clientY - state.startClientY) * state.scaleY;

  if (state.mode === 'move') {
    areaDraft.value.x = Math.round(state.startLeft + dx);
    areaDraft.value.y = Math.round(state.startTop + dy);
    return;
  }

  const anchorX = state.mode.includes('w') ? state.startRight : state.startLeft;
  const anchorY = state.mode.includes('n') ? state.startBottom : state.startTop;
  const rawWidth = state.mode.includes('w')
    ? anchorX - (state.startLeft + dx)
    : state.startRight + dx - anchorX;
  const rawHeight = state.mode.includes('n')
    ? anchorY - (state.startTop + dy)
    : state.startBottom + dy - anchorY;
  const width = Math.round(Math.max(1, rawWidth));
  const height = Math.round(Math.max(1, rawHeight));
  const left = state.mode.includes('w') ? anchorX - width : anchorX;
  const top = state.mode.includes('n') ? anchorY - height : anchorY;

  Object.assign(areaDraft.value, {
    x: left,
    y: top,
    width,
    height,
  });
  normalizeAreaDraft();
}

function normalizeSubtitleDraftPosition() {
  if (!subtitleDraft.value) return;
  const bounds = subtitlePositionBounds();
  subtitleDraft.value.x = Math.round(
    clampNumber(subtitleDraft.value.x, bounds.minX, bounds.maxX),
  );
  subtitleDraft.value.y = Math.round(
    clampNumber(subtitleDraft.value.y, bounds.minY, bounds.maxY),
  );
}

function stopSubtitleInteraction(event) {
  if (
    event &&
    subtitleInteraction &&
    event.pointerId !== subtitleInteraction.pointerId
  ) {
    return;
  }
  if (subtitleMoveFrame) {
    window.cancelAnimationFrame(subtitleMoveFrame);
    subtitleMoveFrame = 0;
  }
  if (pendingSubtitleMove && subtitleInteraction) {
    applySubtitleInteractionPosition(
      pendingSubtitleMove.clientX,
      pendingSubtitleMove.clientY,
    );
  }
  pendingSubtitleMove = null;
  subtitleInteraction = null;
  window.removeEventListener('pointermove', moveSubtitleInteraction);
  window.removeEventListener('pointerup', stopSubtitleInteraction);
  window.removeEventListener('pointercancel', stopSubtitleInteraction);
}

function startSubtitleInteraction(event) {
  if (!subtitleDraft.value || event.button !== 0) return;
  const preview = event.currentTarget.closest('.screen-preview');
  const bounds = preview?.getBoundingClientRect();
  if (!bounds?.width || !bounds?.height) return;

  stopSubtitleInteraction();
  normalizeSubtitleDraftPosition();
  subtitleInteraction = {
    pointerId: event.pointerId,
    startClientX: event.clientX,
    startClientY: event.clientY,
    startX: subtitleDraft.value.x,
    startY: subtitleDraft.value.y,
    scaleX: canvasWidth.value / bounds.width,
    scaleY: canvasHeight.value / bounds.height,
    positionBounds: subtitlePositionBounds(
      subtitleDraft.value,
      event.currentTarget,
    ),
  };
  window.addEventListener('pointermove', moveSubtitleInteraction);
  window.addEventListener('pointerup', stopSubtitleInteraction);
  window.addEventListener('pointercancel', stopSubtitleInteraction);
  event.preventDefault();
}

function moveSubtitleInteraction(event) {
  if (
    !subtitleInteraction ||
    event.pointerId !== subtitleInteraction.pointerId ||
    !subtitleDraft.value
  ) {
    return;
  }
  pendingSubtitleMove = {
    clientX: event.clientX,
    clientY: event.clientY,
  };
  if (!subtitleMoveFrame) {
    subtitleMoveFrame = window.requestAnimationFrame(() => {
      subtitleMoveFrame = 0;
      const pendingMove = pendingSubtitleMove;
      pendingSubtitleMove = null;
      if (!pendingMove || !subtitleInteraction) return;
      applySubtitleInteractionPosition(
        pendingMove.clientX,
        pendingMove.clientY,
      );
    });
  }
  event.preventDefault();
}

function applySubtitleInteractionPosition(clientX, clientY) {
  if (!subtitleInteraction || !subtitleDraft.value) return;
  const dx =
    (clientX - subtitleInteraction.startClientX) *
    subtitleInteraction.scaleX;
  const dy =
    (clientY - subtitleInteraction.startClientY) *
    subtitleInteraction.scaleY;
  const bounds = subtitleInteraction.positionBounds;
  Object.assign(subtitleDraft.value, {
    x: Math.round(
      clampNumber(subtitleInteraction.startX + dx, bounds.minX, bounds.maxX),
    ),
    y: Math.round(
      clampNumber(subtitleInteraction.startY + dy, bounds.minY, bounds.maxY),
    ),
  });
}

function validateModel({ forPreview = false } = {}) {
  if (!isPrImportedTemplate.value) return '请先从 Premiere Pro 导入模板。';
  if (!model.name.trim()) return '请填写模板名称。';
  if (
    !Number.isInteger(Number(model.duration)) ||
    Number(model.duration) <= 0
  ) {
    return '视频总时长需填写为正整数。';
  }
  if (!forPreview && !model.demoPath) return '请先上传模板示例视频。';
  if (!forPreview && !model.tracks.fixedMaterial)
    return '请先上传必需的固定素材视频。';

  const areaAssetEntries = [
    ...allAssets.value,
    ...specialVideoAssets.value,
  ];
  const assetIds = new Set(areaAssetEntries.map((asset) => asset.id));
  const assetById = new Map(areaAssetEntries.map((asset) => [asset.id, asset]));
  if (forPreview) {
    const requiredTracks = [
      ['background', '背景底层'],
      ['overlay', '顶层视频'],
      ['audioBackground', '底板音频'],
      ['recording', '录音音频'],
    ];
    for (const [track, label] of requiredTracks) {
      if (model.tracks[track] && !selectedFilePaths[track]) {
        return `${label}素材文件不存在，请重新选择。`;
      }
    }
    if (model.tracks.recordingClips?.some((clip) => !clip.sourcePath)) {
      return '录音片段文件不存在，请重新导入。';
    }
  }
  for (const clip of model.tracks.recordingClips || []) {
    if (
      !Number.isInteger(Number(clip.starttime)) ||
      !Number.isInteger(Number(clip.endtime)) ||
      Number(clip.starttime) < 0 ||
      Number(clip.endtime) <= Number(clip.starttime) ||
      Number(clip.endtime) > Number(model.duration)
    ) {
      return '录音片段时间范围无效。';
    }
  }
  for (const group of model.mediaGroups) {
    if (!group.name.trim()) return '素材目录名称不能为空。';
    if (
      Number(group.minDuration) < 0 ||
      Number(group.maxDuration) < 0 ||
      Number(group.minDuration) > Number(group.maxDuration)
    ) {
      return `目录“${group.name}”的时长范围不正确。`;
    }
  }

  for (const clip of model.clips) {
    if (forPreview && clipMaterialType(clip) === 'fixed') continue;
    if (!clip.name.trim()) return '片段名称不能为空。';
    if (clipMaterialType(clip) === 'fixed' && !clip.topVideo) {
      return `固定片段“${clip.name}”需要设置顶层视频。`;
    }
    if (
      forPreview &&
      clipMaterialType(clip) === 'fixed' &&
      !clip.topVideoSourcePath
    ) {
      return `固定片段“${clip.name}”的素材文件不存在，请重新选择。`;
    }
    if (clipMaterialType(clip) === 'variable' && !clip.areas.length) {
      return `片段“${clip.name}”至少需要添加一个 Area 才能导出。`;
    }
    if (
      Number(clip.starttime) < 0 ||
      !Number.isInteger(Number(clip.starttime))
    ) {
      return `片段“${clip.name}”的开始时间需为非负整数。`;
    }
    if (
      Number(clip.duration) <= 0 ||
      !Number.isInteger(Number(clip.duration))
    ) {
      return `片段“${clip.name}”的时长需为正整数。`;
    }
    for (const area of clip.areas) {
      if (!assetIds.has(area.assetId))
        return `片段“${clip.name}”中有 Area 未选择素材。`;
      if (forPreview && !assetById.get(area.assetId)?.sourcePath) {
        return `片段“${clip.name}”中有素材文件不存在，请重新选择。`;
      }
      if (Number(area.speed) < 0 || Number(area.speed) > 1) {
        return `片段“${clip.name}”的播放速度需在 0–1 之间。`;
      }
      if (Number(area.rotate) < -360 || Number(area.rotate) > 360) {
        return `片段“${clip.name}”的旋转角度需在 -360–360 之间。`;
      }
      if (Number(area.opacity) < 0 || Number(area.opacity) > 1) {
        return `片段“${clip.name}”的透明度需在 0–1 之间。`;
      }
      if (Number(area.width) <= 0 || Number(area.height) <= 0) {
        return `片段“${clip.name}”的 Area 宽高必须大于 0。`;
      }
    }
    if (
      clip.transition.enabled &&
      (Number(clip.transition.duration) < 0 ||
        Number(clip.transition.duration) > 2000)
    ) {
      return `片段“${clip.name}”的转场时长需在 0–2000ms 之间。`;
    }
    for (const subtitle of clip.subtitles) {
      if (
        Number(subtitle.minlen) < 0 ||
        Number(subtitle.minlen) > Number(subtitle.maxlen)
      ) {
        return `片段“${clip.name}”的字幕字数范围不正确。`;
      }
      if (Number(subtitle.time) < 0 || Number(subtitle.duration) <= 0) {
        return `片段“${clip.name}”的字幕时间设置不正确。`;
      }
    }
  }
  return '';
}

function resolveTemplatePreviewResourcePath(value, context = {}) {
  if (context.type === 'demo') return selectedFilePaths.demo || value;
  if (context.type === 'track') {
    return selectedFilePaths[context.key] || value;
  }
  if (context.type === 'recordingClip') return context.clip?.sourcePath || value;
  if (context.type === 'asset') return context.asset?.sourcePath || value;
  if (context.type === 'topVideo') {
    return context.clip?.topVideoSourcePath || value;
  }
  return value;
}

async function generateTemplateXml({
  forPreview = false,
  demoPathOverride = '',
} = {}) {
  applyGlobalLutToVariableAreas();
  const error = validateModel({ forPreview });
  if (error) {
    showToast(error, 'error');
    return null;
  }
  const outputClips = forPreview
    ? model.clips.filter((clip) => clipMaterialType(clip) !== 'fixed')
    : model.clips;
  const selectedLutIds = new Set(
    outputClips.flatMap((clip) =>
      (clip.areas || [])
        .map((area) => area.beauty?.lutStyle)
        .filter((lutStyle) => lutStyle && lutStyle !== 'none'),
    ),
  );
  const lutAbsolutePaths = new Map();
  try {
    await Promise.all(
      Array.from(selectedLutIds, async (lutId) => {
        const absolutePath = await ensureLutReady(lutId);
        lutAbsolutePaths.set(lutId, absolutePath);
      }),
    );
  } catch (resolveError) {
    showToast(resolveError?.message || 'LUT 文件路径解析失败。', 'error');
    return null;
  }
  const outputModel =
    forPreview || demoPathOverride
      ? {
          ...model,
          clips: outputClips,
          ...(demoPathOverride ? { demoPath: demoPathOverride } : {}),
        }
      : model;
  const xml = buildXml(outputModel, {
    resolveLutStyle: (lutStyle) => lutAbsolutePaths.get(lutStyle) || lutStyle,
    resolveResourcePath: forPreview
      ? resolveTemplatePreviewResourcePath
      : undefined,
  });
  const filename = (model.name || 'template').replace(/[\\/:*?"<>|]/g, '_');
  return { xml, filename };
}

function downloadTemplateXml(xml, filename) {
  const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${filename}.xml`;
  link.click();
  URL.revokeObjectURL(url);
}

async function exportXml() {
  const generated = await generateTemplateXml();
  if (!generated) return;
  downloadTemplateXml(generated.xml, generated.filename);
  showToast('XML 已生成并开始下载');
}

function releaseTemplatePreviewVideo() {
  templatePreviewVideoSource.value = '';
}

function closeTemplatePreview() {
  if (templatePreviewRunning.value || templateDraftCreating.value) {
    showToast(
      templateDraftGenerationModal.value
        ? '模板正在生成，请稍候'
        : '模板预览正在生成，请稍候',
      'warning',
    );
    return;
  }
  releaseTemplatePreviewVideo();
  templateDraftGenerationModal.value = false;
  templatePreviewModalOpen.value = false;
}

async function previewTemplateVideo() {
  if (templatePreviewRunning.value || templateDraftCreating.value) return;

  finishSequencePlayheadDrag(null, { resume: false });
  stopSequenceAudioPreview({ syncPlayhead: false });
  sequencePlayheadTime.value = 0;
  templateDraftGenerationModal.value = false;
  templatePreviewRunning.value = true;
  templatePreviewProgress.value = 0;
  templatePreviewStatus.value = '正在准备模板预览...';
  templatePreviewError.value = '';
  releaseTemplatePreviewVideo();

  let unlistenProgress = null;
  try {
    const generated = await generateTemplateXml({ forPreview: true });
    if (!generated) return;

    templatePreviewModalOpen.value = true;
    const previewId = `template-factory-preview-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    unlistenProgress = await listen(
      'composer-export-progress',
      (event) => {
        const payload = event.payload || {};
        if (payload.exportId !== previewId) return;
        templatePreviewProgress.value = Math.max(
          0,
          Math.min(100, Number(payload.progress) || 0),
        );
        templatePreviewStatus.value =
          payload.status || templatePreviewStatus.value;
      },
    );

    const result = await invoke('preview_template_factory_video', {
      templateXml: generated.xml,
      previewId,
    });
    if (!result?.outputPath) {
      throw new Error('预览视频生成成功，但没有返回文件路径');
    }

    const videoUrl = convertFileSrc(result.outputPath);
    templatePreviewVideoSource.value = `${videoUrl}${
      videoUrl.includes('?') ? '&' : '?'
    }v=${Date.now()}`;
    templatePreviewProgress.value = 100;
    templatePreviewStatus.value = '模板预览生成完成';
    templatePreviewRunning.value = false;
  } catch (error) {
    const message = error?.message || String(error || '模板预览生成失败');
    templatePreviewError.value = message;
    templatePreviewStatus.value = '模板预览生成失败';
    templatePreviewModalOpen.value = true;
    showToast(message, 'error');
  } finally {
    unlistenProgress?.();
    templatePreviewRunning.value = false;
  }
}

function createLocalTemplateKey() {
  return `template_${Date.now()}`;
}

function getCurrentTemplateResourcePaths() {
  const resourcePaths = [
    ...Object.entries(selectedFilePaths)
      .filter(([key]) => key !== 'demo')
      .map(([, path]) => path),
    ...(model.tracks.recordingClips || []).map((clip) => clip.sourcePath),
    ...model.mediaGroups.flatMap((group) =>
      group.assets.map((asset) => asset.sourcePath),
    ),
    ...model.clips.map((clip) => clip.topVideoSourcePath),
  ];
  return Array.from(
    new Set(resourcePaths.map((path) => String(path || '').trim()).filter(Boolean)),
  );
}

function sourcePathInAssetsDirectory(assetsDirectory, sourcePath) {
  const name = fileName(sourcePath);
  if (!assetsDirectory || !name) return '';
  const separator = String(assetsDirectory).includes('\\') ? '\\' : '/';
  return `${String(assetsDirectory).replace(/[\\/]+$/, '')}${separator}${name}`;
}

function rebaseCurrentTemplateResourcePaths(assetsDirectory) {
  Object.keys(selectedFilePaths).forEach((key) => {
    if (selectedFilePaths[key]) {
      selectedFilePaths[key] = sourcePathInAssetsDirectory(
        assetsDirectory,
        selectedFilePaths[key],
      );
    }
  });
  (model.tracks.recordingClips || []).forEach((clip) => {
    if (clip.sourcePath) {
      clip.sourcePath = sourcePathInAssetsDirectory(assetsDirectory, clip.sourcePath);
    }
  });
  model.mediaGroups.forEach((group) => {
    group.assets.forEach((asset) => {
      if (asset.sourcePath) {
        asset.sourcePath = sourcePathInAssetsDirectory(
          assetsDirectory,
          asset.sourcePath,
        );
      }
    });
  });
  model.clips.forEach((clip) => {
    if (clip.topVideoSourcePath) {
      clip.topVideoSourcePath = sourcePathInAssetsDirectory(
        assetsDirectory,
        clip.topVideoSourcePath,
      );
    }
  });
}

function comparableTemplateXml(xml) {
  return String(xml || '').replace(/\r\n?/g, '\n').trim();
}

async function generateAndSaveTemplate({ publishedConfirmed = false } = {}) {
  if (templateDraftCreating.value) return;

  templateDraftCreating.value = true;
  let unlistenProgress = null;
  try {
    const persistedTemplate = await generateTemplateXml({
      demoPathOverride: assetPath('template.mp4'),
    });
    if (!persistedTemplate) return;

    let localTemplateKey = activeLocalTemplateKey.value;
    const isNewTemplate = !localTemplateKey;
    if (!isNewTemplate) {
      const previousTemplate = await invoke('read_custom_template', {
        templateId: localTemplateKey,
      });
      if (
        comparableTemplateXml(previousTemplate.xmlContent) ===
        comparableTemplateXml(persistedTemplate.xml)
      ) {
        showToast('当前模板没有检测到修改', 'warning');
        return;
      }
      activeLocalTemplateStatus.value = Number(previousTemplate.status);
      if (activeLocalTemplateStatus.value === 0 && !publishedConfirmed) {
        askConfirm({
          title: '已发布模板修改确认',
          message:
            '当前模板状态为已发布，生成后需重新审核才能使用，是否确认生成新模板？',
          confirmText: '确认生成',
          action: () => void generateAndSaveTemplate({ publishedConfirmed: true }),
        });
        return;
      }
    }

    const previewGenerated = await generateTemplateXml({ forPreview: true });
    if (!previewGenerated) return;
    if (isNewTemplate) localTemplateKey = createLocalTemplateKey();

    const generationId = `template-factory-save-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    templateDraftGenerationModal.value = true;
    templatePreviewModalOpen.value = true;
    templatePreviewProgress.value = 0;
    templatePreviewStatus.value = '正在准备生成模板视频...';
    templatePreviewError.value = '';
    releaseTemplatePreviewVideo();

    unlistenProgress = await listen(
      'composer-export-progress',
      (event) => {
        const payload = event.payload || {};
        if (payload.exportId !== generationId) return;
        templatePreviewProgress.value = Math.max(
          0,
          Math.min(100, Number(payload.progress) || 0),
        );
        templatePreviewStatus.value = String(
          payload.status || templatePreviewStatus.value,
        ).replaceAll('模板预览', '模板视频');
      },
    );

    const previewResult = await invoke('preview_template_factory_video', {
      templateXml: previewGenerated.xml,
      previewId: generationId,
    });
    if (!previewResult?.outputPath) {
      throw new Error('模板视频生成成功，但没有返回文件路径');
    }

    templatePreviewProgress.value = 100;
    templatePreviewStatus.value = '正在保存模板视频和封面...';
    const savedTemplate = await invoke('save_custom_template_xml', {
      templateId: localTemplateKey,
      templateXml: persistedTemplate.xml,
      resourcePaths: getCurrentTemplateResourcePaths(),
      fixedMaterialPath: selectedFilePaths.fixedMaterial || '',
      isPrImported: isPrImportedTemplate.value,
    });
    if (!savedTemplate?.assetsDir) {
      throw new Error('模板素材保存失败，未返回素材目录');
    }
    rebaseCurrentTemplateResourcePaths(savedTemplate.assetsDir);

    const generatedAssets = await invoke('save_custom_template_video', {
      templateId: localTemplateKey,
      previewVideoPath: previewResult.outputPath,
      templateXml: persistedTemplate.xml,
    });
    if (!generatedAssets?.outputPath) {
      throw new Error('模板视频已生成，但保存到模板素材目录失败');
    }
    await invoke('update_custom_template_status', {
      templateId: localTemplateKey,
      status: 2,
      submissionReady: true,
    });

    model.demoPath = assetPath('template.mp4');
    selectedFilePaths.demo = generatedAssets.outputPath;
    activeLocalTemplateKey.value = localTemplateKey;
    activeLocalTemplateStatus.value = 2;
    templatePreviewStatus.value = '模板生成完成';
    templatePreviewModalOpen.value = false;
    templateDraftGenerationModal.value = false;
    showToast(isNewTemplate ? '模板、视频和封面已生成' : '模板、视频和封面已更新');
  } catch (error) {
    const message =
      typeof error === 'string'
        ? error
        : error?.message || '模板生成失败。';
    if (templateDraftGenerationModal.value) {
      templatePreviewStatus.value = '模板生成失败';
      templatePreviewError.value = message;
      templatePreviewModalOpen.value = true;
    }
    showToast(message, 'error');
  } finally {
    unlistenProgress?.();
    templateDraftCreating.value = false;
  }
}

async function importXml(event) {
  const [file] = event.target.files ?? [];
  event.target.value = '';
  if (!file) return;
  try {
    const content = await file.text();
    replaceModel(parseXml(content));
    showToast(`已导入 ${file.name}，所有内部 ID 已重新生成`);
  } catch (error) {
    showToast(error.message || 'XML 导入失败。', 'error');
  }
}

function resolvePrBridgeResourcePath(projectRoot, resourcePath) {
  const root = String(projectRoot || '').trim().replace(/[\\/]+$/, '');
  let relative = String(resourcePath || '').trim().replaceAll('\\', '/');
  if (!root || !relative) return '';
  if (/^(?:[a-zA-Z]:\/|\/|file:)/.test(relative)) return '';
  relative = relative.replace(/^\.\//, '');
  if (relative.startsWith('template/')) relative = relative.slice(9);
  const parts = relative.split('/').filter(Boolean);
  if (!parts.length || parts.some((part) => part === '.' || part === '..')) {
    return '';
  }
  const separator = root.includes('\\') ? '\\' : '/';
  return `${root}${separator}${parts.join(separator)}`;
}

function applyTemplateForEditing(
  payload,
  { fromPr = false, templateId = '', fixedMaterialPath = '' } = {},
) {
  if (!payload?.xmlContent || !payload?.projectRoot) {
    throw new Error('模板内容或模板目录不完整。');
  }

  const nextModel = parseXml(payload.xmlContent, {
    preserveIds: Boolean(templateId),
  });
  const resolvedFixedMaterialPath = fixedMaterialPath ||
    (fromPr
      ? resolvePrBridgeResourcePath(
          payload.projectRoot,
          'template/assets/tmptop.mov',
        )
      : '');
  nextModel.tracks.fixedMaterial = resolvedFixedMaterialPath
    ? assetPath(fileName(resolvedFixedMaterialPath))
    : '';
  const resolvedSelections = {
    demo: resolvePrBridgeResourcePath(payload.projectRoot, nextModel.demoPath),
    fixedMaterial: resolvedFixedMaterialPath,
    background: resolvePrBridgeResourcePath(
      payload.projectRoot,
      nextModel.tracks.background,
    ),
    overlay: resolvePrBridgeResourcePath(
      payload.projectRoot,
      nextModel.tracks.overlay,
    ),
    audioBackground: resolvePrBridgeResourcePath(
      payload.projectRoot,
      nextModel.tracks.audioBackground,
    ),
    recording: resolvePrBridgeResourcePath(
      payload.projectRoot,
      nextModel.tracks.recording,
    ),
  };

  nextModel.mediaGroups.forEach((group) => {
    group.assets.forEach((asset) => {
      asset.sourcePath = resolvePrBridgeResourcePath(
        payload.projectRoot,
        asset.filepath,
      );
      // 采访分组的视频素材也要生成缩略图（wav 等音频文件跳过）。
      if (asset.sourcePath && isVideoAssetEntry(asset)) {
        asset.thumbnailStatus = 'loading';
      }
    });
  });
  nextModel.clips.forEach((clip) => {
    clip.topVideoSourcePath = resolvePrBridgeResourcePath(
      payload.projectRoot,
      clip.topVideo,
    );
  });
  (nextModel.tracks.recordingClips || []).forEach((clip) => {
    clip.sourcePath = resolvePrBridgeResourcePath(
      payload.projectRoot,
      clip.filepath,
    );
  });
  nextModel.clips.sort(
    (left, right) => Number(left.starttime) - Number(right.starttime),
  );

  replaceModel(nextModel, { fromPr });
  if (templateId) activeLocalTemplateKey.value = String(templateId);
  Object.assign(selectedFilePaths, resolvedSelections);
  const videoAssets = model.mediaGroups
    .flatMap((group) =>
      group.assets.filter(
        (asset) => asset.sourcePath && isVideoAssetEntry(asset),
      ),
    );
  videoAssets.forEach(enqueueThumbnail);
  model.clips
    .filter(
      (clip) =>
        clipMaterialType(clip) === 'fixed' && clip.topVideoSourcePath,
    )
    .forEach(enqueueFixedClipThumbnail);
  selectedClipId.value = '';
}

function applyPrTemplateExport(payload) {
  applyTemplateForEditing(payload, { fromPr: true });
  showToast(`已接收 PR 模板“${model.name}”`);
}

let customTemplateLoadingId = '';

async function loadCustomTemplateForEditing(templateId) {
  const normalizedId = String(templateId || '').trim();
  if (!normalizedId || customTemplateLoadingId === normalizedId) return;
  customTemplateLoadingId = normalizedId;
  try {
    const detail = await invoke('read_custom_template', {
      templateId: normalizedId,
    });
    applyTemplateForEditing(
      {
        xmlContent: detail?.xmlContent,
        projectRoot: detail?.projectRoot,
      },
      {
        fromPr: Boolean(detail?.isPrImported),
        templateId: detail?.templateId || normalizedId,
        fixedMaterialPath: detail?.fixedMaterialPath || '',
      },
    );
    activeLocalTemplateStatus.value = [0, 1, 2].includes(Number(detail?.status))
      ? Number(detail.status)
      : 2;
    showToast(`已打开我的模板“${model.name}”`);
  } catch (error) {
    console.error('读取我的模板失败', error);
    showToast(error?.message || String(error) || '读取我的模板失败。', 'error');
  } finally {
    customTemplateLoadingId = '';
    if (String(route.query.customTemplateId || '') === normalizedId) {
      const nextQuery = { ...route.query };
      delete nextQuery.customTemplateId;
      void router.replace({ name: 'create-template', query: nextQuery });
    }
  }
}

function handlePrTemplateExport(payload) {
  if (!prBridgePageActive) return;
  const eventId = String(payload?.eventId || '');
  if (eventId && handledPrBridgeEventIds.has(eventId)) return;
  try {
    applyPrTemplateExport(payload);
  } catch (error) {
    console.error('读取 PR 导出模板失败', error, payload);
    showToast(error?.message || '读取 PR 导出模板失败。', 'error');
  } finally {
    if (eventId) {
      if (handledPrBridgeEventIds.size >= 256) {
        handledPrBridgeEventIds.clear();
      }
      handledPrBridgeEventIds.add(eventId);
    }
  }
}

async function pollPrTemplateExports() {
  if (!prBridgePageActive || prBridgePolling) return;
  prBridgePolling = true;
  try {
    const exports = await invoke('take_pr_template_exports');
    if (prBridgePageActive && Array.isArray(exports)) {
      exports.forEach(handlePrTemplateExport);
    }
  } catch (error) {
    console.error('读取 PR 导出通知失败', error);
  } finally {
    prBridgePolling = false;
  }
}

async function startPrBridgeForPage() {
  try {
    const stopListening = await listen(
      'pr-template-exported',
      ({ payload }) => {
        handlePrTemplateExport(payload);
      },
    );
    if (!prBridgePageActive) {
      stopListening();
      return;
    }
    stopPrBridgeEventListener = stopListening;
    const bridge = await invoke('start_pr_bridge');
    const sessionId = bridge?.sessionId || '';
    if (!prBridgePageActive) {
      stopListening();
      stopPrBridgeEventListener = null;
      if (sessionId) await invoke('stop_pr_bridge', { sessionId });
      return;
    }
    prBridgeSessionId = sessionId;
    await pollPrTemplateExports();
    if (prBridgePageActive) {
      prBridgePollTimer = window.setInterval(pollPrTemplateExports, 500);
    }
  } catch (error) {
    if (prBridgePageActive) {
      showToast(
        error?.message || String(error) || 'PR 对接服务启动失败。',
        'error',
      );
    }
  }
}

function activateCreateTemplatePage() {
  void loadTransitionEffects();
  if (!prBridgePageActive) {
    prBridgePageActive = true;
    thumbnailPageDisposed = false;
    startPrBridgeForPage();
  }
  // 从「我的模板 / 工程库」点“创建模板”时带 new=1，强制重置 KeepAlive 缓存的旧模板。
  if (String(route.query.new || '') === '1') {
    replaceModel(createInitialModel());
    const nextQuery = { ...route.query };
    delete nextQuery.new;
    void router.replace({ name: 'create-template', query: nextQuery });
    return;
  }
  void loadCustomTemplateForEditing(route.query.customTemplateId);
}

function deactivateCreateTemplatePage() {
  finishSequencePlayheadDrag(null, { resume: false });
  stopSequenceAudioPreview();
  if (!prBridgePageActive && !prBridgeSessionId) return;
  prBridgePageActive = false;
  if (prBridgePollTimer) {
    window.clearInterval(prBridgePollTimer);
    prBridgePollTimer = null;
  }
  prBridgePolling = false;
  handledPrBridgeEventIds.clear();
  const bridgeSessionId = prBridgeSessionId;
  prBridgeSessionId = '';
  if (bridgeSessionId) {
    invoke('stop_pr_bridge', { sessionId: bridgeSessionId }).catch((error) => {
      console.error('关闭 PR 对接服务失败', error);
    });
  }
  stopPrBridgeEventListener?.();
  stopPrBridgeEventListener = null;
  closeAreaContextMenu();
  stopAreaInteraction();
  stopSubtitleInteraction();
  stopClipPreview();
}

function assetName(assetId) {
  return (
    allAssets.value.find((asset) => asset.id === assetId)?.name ||
    '尚未选择素材'
  );
}

function fileName(path) {
  return path?.split(/[\\/]/).pop() || '';
}

function formatSeconds(milliseconds) {
  const total = Math.max(0, Number(milliseconds) || 0) / 1000;
  const minutes = Math.floor(total / 60);
  const seconds = (total % 60).toFixed(total % 1 ? 1 : 0).padStart(2, '0');
  return `${String(minutes).padStart(2, '0')}:${seconds}`;
}

function formatMilliseconds(value) {
  return `${Math.max(0, Number(value) || 0)} ms`;
}

function clipMaterialType(clip) {
  return clip?.materialType === 'fixed' ? 'fixed' : 'variable';
}

function clipDisplayTitle(clip, index) {
  const title = `片段${index + 1}`;
  if (clipMaterialType(clip) !== 'variable') return title;

  const orderedAreas = [...(clip?.areas ?? [])].sort(
    (left, right) => Number(left.index || 0) - Number(right.index || 0),
  );
  for (const area of orderedAreas) {
    const asset = videoAssetById.value.get(area.assetId);
    if (!asset) continue;
    const assetFileName =
      fileName(asset.sourcePath || asset.filepath || asset.name) || asset.name;
    if (assetFileName) return `${title}（${assetFileName}）`;
  }
  return title;
}

function clipPreviewAsset(clip) {
  if (clipMaterialType(clip) !== 'variable') return null;
  const orderedAreas = [...(clip?.areas ?? [])].sort(
    (left, right) => Number(left.index || 0) - Number(right.index || 0),
  );
  for (const area of orderedAreas) {
    const asset = videoAssetById.value.get(area.assetId);
    if (asset?.sourcePath) return asset;
  }
  return null;
}

function clipPreviewThumbnailUrl(clip) {
  if (clipMaterialType(clip) === 'fixed') {
    return fixedClipThumbnailStates.get(clip?.id)?.thumbnailUrl || '';
  }
  return clipPreviewAsset(clip)?.thumbnailUrl || '';
}

function clipPreviewSource(clip) {
  const sourcePath = clipPreviewAsset(clip)?.sourcePath;
  if (!sourcePath) return '';
  try {
    return convertFileSrc(sourcePath);
  } catch {
    return '';
  }
}

function setClipPreviewVideoRef(clipId, element) {
  if (element) {
    clipPreviewVideoRefs.set(clipId, element);
    return;
  }
  clipPreviewVideoRefs.delete(clipId);
  if (playingClipPreviewId.value === clipId) {
    playingClipPreviewId.value = '';
    loadingClipPreviewId.value = '';
  }
}

function stopClipPreview() {
  const clipId = playingClipPreviewId.value;
  const video = clipPreviewVideoRefs.get(clipId);
  if (video) video.pause();
  playingClipPreviewId.value = '';
  loadingClipPreviewId.value = '';
}

async function toggleClipPreview(clip) {
  const source = clipPreviewSource(clip);
  if (!source) {
    showToast('当前可变片段没有可预览的素材视频', 'warning');
    return;
  }

  if (playingClipPreviewId.value === clip.id) {
    stopClipPreview();
    return;
  }

  if (playingClipPreviewId.value && playingClipPreviewId.value !== clip.id) {
    stopClipPreview();
  }

  playingClipPreviewId.value = clip.id;
  loadingClipPreviewId.value = clip.id;
  await nextTick();
  const video = clipPreviewVideoRefs.get(clip.id);
  if (!video || playingClipPreviewId.value !== clip.id) return;
  try {
    video.currentTime = 0;
    await video.play();
  } catch (error) {
    if (playingClipPreviewId.value !== clip.id) return;
    playingClipPreviewId.value = '';
    loadingClipPreviewId.value = '';
    showToast(error?.message || '片段素材视频播放失败', 'error');
  }
}

function handleClipPreviewPlaying(clipId) {
  if (playingClipPreviewId.value === clipId) {
    loadingClipPreviewId.value = '';
  }
}

function handleClipPreviewWaiting(clipId) {
  if (playingClipPreviewId.value === clipId) {
    loadingClipPreviewId.value = clipId;
  }
}

function handleClipPreviewTimeUpdate(clip, event) {
  if (playingClipPreviewId.value !== clip.id) return;
  const video = event.currentTarget;
  const previewDuration = Math.max(0, Number(clip.duration) || 0) / 1000;
  if (previewDuration > 0 && video.currentTime >= previewDuration) {
    stopClipPreview();
  }
}

function handleClipPreviewEnded(clipId) {
  if (playingClipPreviewId.value === clipId) {
    playingClipPreviewId.value = '';
    loadingClipPreviewId.value = '';
  }
}

function handleClipPreviewError(clipId) {
  if (playingClipPreviewId.value === clipId) {
    playingClipPreviewId.value = '';
    loadingClipPreviewId.value = '';
    showToast('片段素材视频加载失败', 'error');
  }
}

function clipTransitionDescription(clip) {
  if (!clip?.transition?.enabled) return '';
  const effect =
    transitionEffects.value.find((item) => item.value === clip.transition.effect)
      ?.label || clip.transition.effect || '转场';
  return `${effect} · ${formatMilliseconds(clip.transition.duration)}`;
}

function sequenceClipTitle(clip) {
  const details = [clip.name, formatMilliseconds(clip.duration)];
  return details.join(' · ');
}

function sequenceTransitionStyle(clip) {
  const total = sequenceTimelineDuration.value;
  const boundary = clampNumber(
    (Number(clip.starttime) || 0) + (Number(clip.duration) || 0),
    0,
    total,
  );
  return {
    left: `${(boundary / total) * 100}%`,
    width: '10px',
  };
}

function sequenceClipStyle(clip) {
  const total = sequenceTimelineDuration.value;
  const start = clampNumber(Number(clip.starttime) || 0, 0, total);
  const duration = Math.max(0, Number(clip.duration) || 0);
  const end = clampNumber(start + duration, start, total);
  return {
    left: `${(start / total) * 100}%`,
    width: `${Math.max(((end - start) / total) * 100, 0.8)}%`,
  };
}

function sequenceRecordingClipStyle(clip) {
  const total = sequenceTimelineDuration.value;
  const start = clampNumber(Number(clip.starttime) || 0, 0, total);
  const end = clampNumber(Number(clip.endtime) || 0, start, total);
  return {
    left: `${(start / total) * 100}%`,
    width: `${Math.max(((end - start) / total) * 100, 0.8)}%`,
  };
}

function sequenceTrackFileLabel(path) {
  return path ? fileName(path) : '待上传';
}

watch(sequenceTimelineDuration, (duration) => {
  sequencePlayheadTime.value = clampNumber(
    sequencePlayheadTime.value,
    0,
    duration,
  );
});

watch(
  () => [
    model.videoStyle,
    model.progress,
    ...(Array.isArray(model.clips) ? model.clips : []).flatMap((clip) => [
      clip.id,
      clip.materialType,
      ...(Array.isArray(clip.areas) ? clip.areas : []).flatMap((area) => [
        area.id,
        area.beauty?.lutStyle,
      ]),
    ]),
  ],
  applyGlobalLutToVariableAreas,
  { flush: 'post' },
);

watch(
  () =>
    (Array.isArray(model.clips) ? model.clips : []).flatMap((clip) =>
      (Array.isArray(clip.areas) ? clip.areas : [])
        .filter((area) => !isBoundGeneratedArea(area))
        .map((area) => [
          area.id,
          area.assetId,
          area.mirror,
          area.speed,
          area.rotate,
          area.opacity,
          area.x,
          area.y,
          area.width,
          area.height,
          area.beauty?.lutStyle,
          area.beauty?.lutIntensity,
          area.beauty?.skinTone,
          area.beauty?.skinIntensity,
          area.beauty?.smoothing,
          area.beauty?.whitening,
          area.beauty?.saturation,
          area.beauty?.stabilization,
          area.beauty?.oneClickBeauty,
          ...(area.mirroredDirections ?? []),
        ]),
    ),
  syncAllMirroredAreas,
  { deep: true, flush: 'sync' },
);

onMounted(activateCreateTemplatePage);
onActivated(activateCreateTemplatePage);
onDeactivated(deactivateCreateTemplatePage);

onBeforeUnmount(() => {
  deactivateCreateTemplatePage();
  thumbnailPageDisposed = true;
  closeAreaContextMenu();
  thumbnailQueue.splice(0).forEach(disposeAsset);
  activeThumbnailCancels.forEach((cancel) => cancel());
  stopAreaInteraction();
  stopSubtitleInteraction();
  stopClipPreview();
  clipPreviewVideoRefs.clear();
  releaseTemplatePreviewVideo();
  disposeAssetGroups(model.mediaGroups);
  disposeAllFixedClipThumbnails();
  if (toast.timer) window.clearTimeout(toast.timer);
});
</script>

<template>
  <header
    class="fixed top-0 left-0 right-0 z-[300] bg-surface-container/80 backdrop-blur-2xl border-b border-primary/20"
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
            @click="goWorkspaceHome"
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
          @click="goWorkspaceHome"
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
        class="h-9 w-24 text-electric-blue shrink-0 flex items-center justify-center gap-1.5 bg-surface-container-high shadow-sm rounded-lg border border-electric-blue/40"
        type="button"
      >
        <span class="text-[13px] font-bold whitespace-nowrap">创建模板</span>
      </button>
      <button
        class="h-9 w-24 text-on-surface-variant hover:text-electric-blue shrink-0 flex items-center justify-center gap-1.5 bg-surface-container-low/50 shadow-sm rounded-lg transition-all active:scale-95 hover:bg-surface-container-high border border-outline-variant/20"
        type="button"
        @click="openWorkspaceLibrary"
      >
        <span class="text-[13px] font-bold whitespace-nowrap">工程库</span>
      </button>
      <button
        class="h-9 w-24 flex items-center justify-center gap-1.5 bg-surface-container-low/50 text-on-surface-variant hover:text-electric-blue rounded-lg font-bold shadow-sm hover:bg-surface-container-high active:scale-95 transition-all shrink-0 border border-outline-variant/20"
        type="button"
        @click="exportXml"
      >
        <span class="text-[13px] uppercase tracking-wide whitespace-nowrap"
          >导出</span
        >
      </button>
      <AccountCenterMenu @logout="handleAccountLogout" />
    </div>
  </header>

  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark"><Clapperboard :size="20" /></div>
        <div>
          <strong>AICut</strong>
          <span>哎咔模板加工厂</span>
        </div>
      </div>

      <div class="topbar-center">
        <span class="status-dot"></span>
        <span>{{ model.clips.length }} 个片段</span>
        <span class="separator"></span>
        <span>{{ configuredAssetCount }} 个素材</span>
      </div>

      <div class="topbar-actions">
        <label class="button button-secondary import-xml-action" hidden>
          <Upload :size="16" />
          导入 XML
          <input
            class="sr-only"
            type="file"
            accept=".xml,text/xml,application/xml"
            @change="importXml"
          />
        </label>
        <button
          class="button button-primary preview-button"
          type="button"
          :title="templatePreviewRunning ? '正在生成预览' : '预览模板视频'"
          :disabled="
            !isPrImportedTemplate ||
            templatePreviewRunning ||
            templateDraftCreating
          "
          @click="previewTemplateVideo"
        >
          <LoaderCircle
            v-if="templatePreviewRunning"
            :size="16"
            class="draft-create-spinner"
          />
          <Play v-else :size="16" />
          {{ templatePreviewRunning ? '生成中...' : '预览' }}
        </button>
        <button
          class="button button-secondary"
          type="button"
          @click="openMyTemplates"
        >
          <Film :size="16" />
          我的模板
        </button>
        <button
          class="button button-primary"
          type="button"
          :disabled="
            !isPrImportedTemplate ||
            templateDraftCreating ||
            templatePreviewRunning
          "
          @click="generateAndSaveTemplate"
        >
          <LoaderCircle
            v-if="templateDraftCreating"
            :size="16"
            class="draft-create-spinner"
          />
          <Download v-else :size="16" />
          {{ templateDraftCreating ? '生成中...' : '生成模板' }}
        </button>
      </div>
    </header>

    <aside class="sidebar">
      <section class="basic-settings">
        <button
          class="basic-settings-toggle"
          type="button"
          :aria-expanded="basicSettingsExpanded"
          aria-controls="basic-settings-content"
          @click="basicSettingsExpanded = !basicSettingsExpanded"
        >
          <div>
            <span class="eyebrow">BASIC SETTINGS</span>
            <h2>基本设置</h2>
          </div>
          <ChevronDown v-if="basicSettingsExpanded" :size="18" />
          <ChevronRight v-else :size="18" />
        </button>

        <div
          v-show="basicSettingsExpanded"
          id="basic-settings-content"
          class="basic-settings-content"
        >
          <section class="side-section">
        <div class="section-heading">
          <div>
            <span class="eyebrow">PROJECT</span>
            <h2>模板设置</h2>
          </div>
          <Settings2 :size="17" />
        </div>

        <div class="field">
          <label for="template-name">模板名称</label>
          <input
            id="template-name"
            v-model="model.name"
            type="text"
            placeholder=""
            :disabled="!isPrImportedTemplate"
          />
        </div>

        <div class="field">
          <label for="template-duration">总时长 <small>ms</small></label>
          <input
            id="template-duration"
            v-model.number="model.duration"
            type="number"
            min="0"
            step="1"
            placeholder=""
            :disabled="!isPrImportedTemplate"
          />
        </div>

          </section>

          <section v-if="false" class="side-section">
        <div class="section-heading compact">
          <div>
            <span class="eyebrow">TRACKS</span>
            <h2>轨道素材</h2>
          </div>
          <Layers3 :size="17" />
        </div>

        <div class="track-list">
          <div class="track-item">
            <span class="track-index">01</span>
            <div>
              <strong>固定转场层</strong>
              <small>{{
                model.tracks.overlay
                  ? fileName(model.tracks.overlay)
                  : '尚未上传'
              }}</small>
            </div>
            <div class="track-actions">
              <button
                v-if="model.tracks.overlay"
                class="plain-icon danger-hover"
                type="button"
                title="移除固定转场素材"
                @click="clearTrackFile('overlay')"
              >
                <X :size="13" />
              </button>
              <button
                class="icon-button"
                type="button"
                title="上传固定转场素材"
                @click="updateTrackFile('overlay')"
              >
                <Upload :size="14" />
              </button>
            </div>
          </div>
          <div class="track-item">
            <span class="track-index">02</span>
            <div>
              <strong>固定素材层</strong>
              <small>{{
                model.tracks.fixedMaterial
                  ? fileName(model.tracks.fixedMaterial)
                  : '尚未上传'
              }}</small>
            </div>
            <div class="track-actions">
              <button
                v-if="model.tracks.fixedMaterial"
                class="plain-icon danger-hover"
                type="button"
                title="移除固定素材"
                @click="clearTrackFile('fixedMaterial')"
              >
                <X :size="13" />
              </button>
              <button
                class="icon-button"
                type="button"
                title="上传固定素材"
                @click="updateTrackFile('fixedMaterial')"
              >
                <Upload :size="14" />
              </button>
            </div>
          </div>
          <div class="track-item locked">
            <span class="track-index">03</span>
            <div>
              <strong>可变素材层</strong>
              <small>默认生成 · 无需上传</small>
            </div>
            <Check :size="15" />
          </div>
          <div class="track-item">
            <span class="track-index">04</span>
            <div>
              <strong>底板音频层</strong>
              <small>{{
                model.tracks.audioBackground
                  ? fileName(model.tracks.audioBackground)
                  : '未配置时不生成'
              }}</small>
            </div>
            <div class="track-actions">
              <button
                v-if="model.tracks.audioBackground"
                class="plain-icon danger-hover"
                type="button"
                title="移除底板音频"
                @click="clearTrackFile('audioBackground')"
              >
                <X :size="13" />
              </button>
              <button
                class="icon-button"
                type="button"
                title="上传底板音频"
                @click="updateTrackFile('audioBackground')"
              >
                <Upload :size="14" />
              </button>
            </div>
          </div>
          <div class="track-item">
            <span class="track-index">05</span>
            <div>
              <strong>录音层</strong>
              <small>{{
                recordingTrackClips.length
                  ? `共 ${recordingTrackClips.length} 段录音`
                  : model.tracks.recording
                    ? fileName(model.tracks.recording)
                    : '未配置时不生成'
              }}</small>
            </div>
            <div class="track-actions">
              <button
                v-if="model.tracks.recording || recordingTrackClips.length"
                class="plain-icon danger-hover"
                type="button"
                title="移除录音"
                @click="clearTrackFile('recording')"
              >
                <X :size="13" />
              </button>
              <button
                class="icon-button"
                type="button"
                title="上传录音"
                @click="updateTrackFile('recording')"
              >
                <Upload :size="14" />
              </button>
            </div>
          </div>
        </div>
          </section>

          <section v-if="false" class="side-section">
        <div class="section-heading compact">
          <div>
            <span class="eyebrow">VIDEO STYLE</span>
            <h2>视频风格</h2>
          </div>
          <WandSparkles :size="17" />
        </div>
        <div class="field">
          <label for="video-style">选择风格</label>
          <select id="video-style" v-model="model.videoStyle">
            <option
              v-for="style in videoStyleOptions"
              :key="style.value"
              :value="style.value"
              :disabled="style.disabled"
            >
              {{ style.label }}
            </option>
          </select>
        </div>
        <div class="video-progress-field">
          <div class="area-inspector-row video-progress-control">
            <label class="area-inspector-label" for="video-progress"
              >LUT值</label
            >
            <input
              id="video-progress"
              v-model.number="model.progress"
              class="area-inspector-range"
              type="range"
              min="0"
              max="100"
              step="1"
            />
            <label class="area-inspector-value">
              <input
                v-model.number="model.progress"
                type="number"
                min="0"
                max="100"
                step="1"
                aria-label="视频风格进度"
                @change="model.progress = clampNumber(model.progress, 0, 100)"
              />
            </label>
          </div>
        </div>
          </section>
        </div>
      </section>

      <section class="side-section asset-library">
        <div class="section-heading asset-heading">
          <div>
            <span class="eyebrow">MEDIA ASSETS</span>
            <h2>
              素材库 <span>{{ configuredAssetCount }}</span>
            </h2>
          </div>
          <div class="heading-actions">
            <button
              class="icon-button"
              type="button"
              title="创建目录"
              @click="createGroup()"
            >
              <FolderPlus :size="16" />
            </button>
            <button
              class="icon-button"
              type="button"
              title="上传到人物镜头"
              @click="uploadToDefault"
            >
              <Upload :size="16" />
            </button>
          </div>
        </div>

        <div class="search-box">
          <Search :size="15" />
          <input
            v-model="searchKeyword"
            type="search"
            placeholder="搜索目录或素材"
          />
          <button
            v-if="searchKeyword"
            type="button"
            @click="searchKeyword = ''"
          >
            <X :size="13" />
          </button>
        </div>

        <div v-if="!model.mediaGroups.length" class="empty-library">
          <Folder :size="28" />
          <strong>素材库还是空的</strong>
          <span>创建目录，或直接上传到人物镜头</span>
          <button
            class="button button-soft"
            type="button"
            @click="uploadToDefault"
          >
            <Upload :size="15" />
            上传视频
          </button>
        </div>

        <div class="folder-list">
          <article
            v-for="group in filteredGroups"
            :key="group.id"
            class="folder-card"
            :data-group-id="group.id"
          >
            <div class="folder-top">
              <button
                class="disclosure"
                type="button"
                @click="group.expanded = !group.expanded"
              >
                <ChevronDown v-if="group.expanded" :size="16" />
                <ChevronRight v-else :size="16" />
              </button>
              <div class="folder-icon"><Folder :size="16" /></div>
              <input
                v-model="group.name"
                class="folder-name"
                aria-label="目录名称"
              />
              <span class="count-badge">{{
                visibleAssetsForGroup(group).length
              }}</span>
              <button
                class="plain-icon"
                type="button"
                :title="isAudioGroup(group) ? '上传音频' : '上传视频'"
                @click="uploadToGroup(group)"
              >
                <Plus :size="15" />
              </button>
              <button
                class="plain-icon danger-hover"
                type="button"
                title="删除目录"
                @click="removeGroup(group)"
              >
                <Trash2 :size="14" />
              </button>
            </div>

            <div v-if="group.expanded" class="folder-content">
              <div class="constraint-row">
                <label>
                  最短
                  <span
                    ><input
                      v-model.number="group.minDuration"
                      type="number"
                      min="0"
                    />
                    ms</span
                  >
                </label>
                <i></i>
                <label>
                  最长
                  <span
                    ><input
                      v-model.number="group.maxDuration"
                      type="number"
                      min="0"
                    />
                    ms</span
                  >
                </label>
              </div>

              <div
                v-if="visibleAssetsForGroup(group).length"
                class="asset-list"
              >
                <div
                  v-for="asset in visibleAssetsForGroup(group)"
                  :key="asset.id"
                  class="asset-row"
                >
                  <div class="asset-thumb">
                    <Music2
                      v-if="isAudioGroup(group)"
                      :size="16"
                      class="audio-asset-icon"
                    />
                    <img
                      v-else-if="asset.thumbnailUrl"
                      :src="asset.thumbnailUrl"
                      alt=""
                      draggable="false"
                    />
                    <LoaderCircle
                      v-else-if="asset.thumbnailStatus === 'loading'"
                      :size="16"
                      class="thumbnail-spinner"
                    />
                    <AlertTriangle
                      v-else-if="asset.thumbnailStatus === 'error'"
                      :size="16"
                    />
                    <Video v-else :size="16" />
                  </div>
                  <div class="asset-copy">
                    <strong :title="asset.sourcePath || asset.name">{{
                      asset.name
                    }}</strong>
                    <small>template/assets/</small>
                  </div>
                  <button
                    class="plain-icon danger-hover"
                    type="button"
                    title="删除素材"
                    @click="removeAsset(group, asset)"
                  >
                    <X :size="14" />
                  </button>
                </div>
              </div>
              <button
                v-else
                class="folder-drop"
                type="button"
                @click="uploadToGroup(group)"
              >
                <Upload :size="15" />
                <span>{{
                  isAudioGroup(group)
                    ? '上传音频到此目录'
                    : '上传视频到此目录'
                }}</span>
              </button>
            </div>
          </article>
        </div>
      </section>
    </aside>

    <main
      class="workspace"
      :class="{ 'drawer-active': selectedClip, empty: !model.clips.length }"
    >
      <div class="workspace-head">
        <div>
          <span class="eyebrow">CLIP SEQUENCE</span>
          <h1>片段编排</h1>
          <p>添加片段并设置每个画面区域、字幕和转场</p>
        </div>
      </div>

      <div v-if="invalidAreaCount" class="inline-alert">
        <AlertTriangle :size="16" />
        有 {{ invalidAreaCount }} 个画面区域的素材已被删除，请重新选择。
      </div>

      <section class="canvas" :class="{ empty: !model.clips.length }">
        <div v-if="!model.clips.length" class="empty-canvas-copy">
          <div class="empty-visual">
            <div class="film-line"></div>
            <Sparkles :size="18" />
          </div>
          <span class="eyebrow">CREATE OR IMPORT</span>
          <h2>从 PR 导入或手动添加片段</h2>
          <p>测试时可直接新建片段，也可以在 Premiere Pro 中导入模板。</p>
        </div>

        <div class="clip-grid">
          <article
            v-for="(clip, index) in model.clips"
            :key="clip.id"
            class="clip-card"
            :class="{ selected: selectedClipId === clip.id }"
            tabindex="0"
            @click="selectedClipId = clip.id"
            @keydown.enter="selectedClipId = clip.id"
          >
            <div class="clip-preview">
              <div class="preview-grid"></div>
              <video
                v-if="
                  playingClipPreviewId === clip.id && clipPreviewSource(clip)
                "
                :ref="(element) => setClipPreviewVideoRef(clip.id, element)"
                class="clip-preview-video"
                :src="clipPreviewSource(clip)"
                preload="metadata"
                playsinline
                @playing="handleClipPreviewPlaying(clip.id)"
                @waiting="handleClipPreviewWaiting(clip.id)"
                @timeupdate="handleClipPreviewTimeUpdate(clip, $event)"
                @ended="handleClipPreviewEnded(clip.id)"
                @error="handleClipPreviewError(clip.id)"
              ></video>
              <img
                v-if="
                  clipPreviewSource(clip) &&
                  clipPreviewThumbnailUrl(clip) &&
                  playingClipPreviewId !== clip.id
                "
                class="clip-preview-poster"
                :src="clipPreviewThumbnailUrl(clip)"
                alt=""
                loading="eager"
                decoding="sync"
                draggable="false"
              />
              <img
                v-else-if="
                  clipMaterialType(clip) === 'fixed' &&
                  clipPreviewThumbnailUrl(clip)
                "
                class="clip-preview-poster clip-preview-poster-static"
                :src="clipPreviewThumbnailUrl(clip)"
                alt=""
                loading="eager"
                decoding="sync"
                draggable="false"
              />
              <div class="preview-number">
                {{ String(index + 1).padStart(2, '0') }}
              </div>
              <button
                v-if="clipPreviewSource(clip)"
                class="preview-content"
                :class="{
                  'is-playing': playingClipPreviewId === clip.id,
                  'is-loading': loadingClipPreviewId === clip.id,
                }"
                type="button"
                :title="
                  playingClipPreviewId === clip.id
                    ? '暂停片段预览'
                    : '播放片段素材视频'
                "
                :aria-label="
                  playingClipPreviewId === clip.id
                    ? '暂停片段预览'
                    : '播放片段素材视频'
                "
                @click.stop="toggleClipPreview(clip)"
              >
                <LoaderCircle
                  v-if="loadingClipPreviewId === clip.id"
                  :size="21"
                  class="preview-loading-icon"
                />
                <Pause
                  v-else-if="playingClipPreviewId === clip.id"
                  :size="20"
                  fill="currentColor"
                />
                <Play v-else :size="22" fill="currentColor" />
              </button>
              <div
                v-else-if="
                  clipMaterialType(clip) === 'fixed' && clip.topVideo
                "
              ></div>
              <div
                v-else-if="clip.topVideo || clip.areas.length"
                class="preview-content preview-content-static"
              >
                <Play :size="22" fill="currentColor" />
              </div>
              <div v-else class="preview-placeholder">
                <Image :size="25" />
                <span>未添加画面</span>
              </div>
              <div class="clip-duration">
                {{ formatSeconds(clip.duration) }}
              </div>
            </div>
            <div class="clip-card-body">
              <div class="clip-title">
                <strong :title="clipDisplayTitle(clip, index)">
                  {{ clipDisplayTitle(clip, index) }}
                </strong>
                <button
                  type="button"
                  title="片段设置"
                  @click.stop="selectedClipId = clip.id"
                >
                  <MoreHorizontal :size="17" />
                </button>
              </div>
              <div class="clip-time">
                <span>{{ formatMilliseconds(clip.starttime) }}</span>
                <ArrowRight :size="12" />
                <span>{{
                  formatMilliseconds(
                    Number(clip.starttime) + Number(clip.duration),
                  )
                }}</span>
              </div>
              <div class="clip-tags">
                <span
                  class="material-type"
                  :class="`is-${clipMaterialType(clip)}`"
                >
                  <Film :size="12" />
                  {{
                    clipMaterialType(clip) === 'fixed'
                      ? '固定素材'
                      : '可变素材'
                  }}
                </span>
                <span
                  v-if="clipMaterialType(clip) === 'fixed' && clip.topVideo"
                  ><Video :size="12" /> 顶层视频</span
                >
                <span v-else :class="{ muted: !clip.areas.length }"
                  ><Layers3 :size="12" /> {{ clip.areas.length }} Area</span
                >
                <span v-if="clip.subtitles.length"
                  ><Captions :size="12" /> {{ clip.subtitles.length }}</span
                >
                <span v-if="clip.transition.enabled" class="accent"
                  ><WandSparkles :size="12" /> 转场</span
                >
              </div>
            </div>
            <div v-if="selectedClipId === clip.id" class="selected-corner">
              <Check :size="12" />
            </div>
          </article>

          <button class="add-clip-card" type="button" @click="createClip">
            <span><Plus :size="24" /></span>
            <strong>{{ model.clips.length ? '添加片段' : '新建 Clip' }}</strong>
            <small>自动生成片段 ID</small>
          </button>
        </div>

        <div v-if="model.clips.length" class="sequence-summary">
          <div><Film :size="16" /> 序列概览</div>
          <div class="sequence-line">
            <span
              v-for="(clip, index) in model.clips"
              :key="clip.id"
              :class="{
                active:
                  selectedClipId === clip.id ||
                  sequencePlayheadClipId === clip.id,
              }"
              :style="{ flexGrow: Math.max(Number(clip.duration), 800) }"
              @click="selectedClipId = clip.id"
              >{{ index + 1 }}</span
            >
          </div>
          <div
            ref="sequenceTracksScrollerRef"
            class="sequence-tracks-scroller"
            @scroll="handleSequenceTracksScroll"
          >
            <div class="sequence-tracks" :style="sequenceTracksStyle">
              <div class="sequence-timeline-ruler-row">
                <span aria-hidden="true"></span>
                <div
                  ref="sequenceTimelineRulerRef"
                  class="timeline-ruler sequence-timeline-ruler"
                  aria-label="时间刻度"
                  @click="handleSequenceTimelineRulerClick"
                >
                  <span
                    v-for="tick in sequenceTimelineMinorTicks"
                    :key="`sequence-minor-${tick.value}`"
                    class="timeline-ruler-tick is-minor"
                    :style="{ left: tick.left }"
                  ></span>
                  <span
                    v-for="tick in sequenceTimelineMajorTicks"
                    :key="`sequence-major-${tick.value}`"
                    class="timeline-ruler-tick is-major"
                    :style="{ left: tick.left }"
                  ></span>
                  <span
                    v-for="tick in sequenceTimelineMajorTicks"
                    :key="`sequence-label-${tick.value}`"
                    class="timeline-ruler-label"
                    :class="{
                      'is-start': tick.value === 0,
                      'is-end': tick.value === sequenceTimelineDuration,
                    }"
                    :style="{ left: tick.left }"
                  >
                    {{ formatSeconds(tick.value) }}
                  </span>
                </div>
              </div>
              <button
                class="sequence-timeline-playhead"
                :class="{
                  'is-dragging': sequencePlayheadDragging,
                  'is-playing': Boolean(playingSequenceAudioTrack),
                }"
                :style="sequencePlayheadStyle"
                type="button"
                :title="`当前时间 ${formatSeconds(sequencePlayheadTime)}`"
                aria-label="拖动音频播放位置"
                @pointerdown="startSequencePlayheadDrag"
              >
                <span class="sequence-timeline-playhead-handle"></span>
                <span class="sequence-timeline-playhead-line"></span>
              </button>
              <div v-show="false" class="sequence-track-row">
                <div class="sequence-track-label">
                  <span>01</span><strong>固定转场层</strong>
                </div>
                <div class="sequence-track-lane">
                  <div
                    class="sequence-track-clip is-transition is-full"
                    :class="{ 'is-empty': !model.tracks.overlay }"
                  >
                    {{ sequenceTrackFileLabel(model.tracks.overlay) }}
                  </div>
                </div>
              </div>
              <div v-show="false" class="sequence-track-row">
                <div class="sequence-track-label">
                  <span>02</span><strong>素材层</strong>
                </div>
                <div class="sequence-track-lane">
                  <template
                    v-for="(clip, index) in model.clips"
                    :key="`sequence-track-${clip.id}`"
                  >
                    <button
                      class="sequence-track-clip"
                      :class="{
                        active:
                          selectedClipId === clip.id ||
                          sequencePlayheadClipId === clip.id,
                        'is-fixed-material':
                          clipMaterialType(clip) === 'fixed',
                        'is-variable-material':
                          clipMaterialType(clip) === 'variable',
                      }"
                      :style="sequenceClipStyle(clip)"
                      type="button"
                      :title="sequenceClipTitle(clip)"
                      @click="selectSequenceTrackClip(clip)"
                    >
                      <span class="sequence-track-clip-copy">
                        {{ index + 1 }} ·
                        {{
                          clipMaterialType(clip) === 'fixed' ? '固定' : '可变'
                        }}
                        · {{ clip.name }}
                      </span>
                    </button>
                    <button
                      v-if="
                        clip.transition?.enabled &&
                        index < model.clips.length - 1
                      "
                      class="sequence-transition-bridge"
                      :class="{ active: selectedClipId === clip.id }"
                      :style="sequenceTransitionStyle(clip)"
                      type="button"
                      :title="`${clip.name} → ${model.clips[index + 1].name} · ${clipTransitionDescription(clip)}`"
                      :aria-label="`${clip.name}与${model.clips[index + 1].name}之间的转场`"
                      @click="selectedClipId = clip.id"
                    >
                      <span></span>
                    </button>
                  </template>
                </div>
              </div>
              <div class="sequence-track-row">
                <div class="sequence-track-label">
                  <span>03</span><strong>底板音频层</strong>
                  <button
                    class="sequence-audio-play-button"
                    :class="{
                      'is-playing':
                        playingSequenceAudioTrack === 'audioBackground',
                    }"
                    type="button"
                    :disabled="!sequenceAudioTrackSourcePath('audioBackground')"
                    :title="
                      playingSequenceAudioTrack === 'audioBackground' ||
                      loadingSequenceAudioTrack === 'audioBackground'
                        ? '停止底板音频预览'
                        : '播放底板音频'
                    "
                    @click="toggleSequenceAudioPreview('audioBackground')"
                  >
                    <LoaderCircle
                      v-if="loadingSequenceAudioTrack === 'audioBackground'"
                      :size="12"
                      class="sequence-audio-loading-icon"
                    />
                    <span
                      v-else-if="
                        playingSequenceAudioTrack === 'audioBackground'
                      "
                      class="sequence-audio-equalizer"
                      aria-hidden="true"
                    >
                      <i></i><i></i><i></i>
                    </span>
                    <Play v-else :size="12" fill="currentColor" />
                  </button>
                </div>
                <div class="sequence-track-lane">
                  <div
                    class="sequence-track-clip is-audio is-full"
                    :class="{ 'is-empty': !model.tracks.audioBackground }"
                  >
                    {{ sequenceTrackFileLabel(model.tracks.audioBackground) }}
                  </div>
                </div>
              </div>
              <div class="sequence-track-row">
                <div class="sequence-track-label">
                  <span>04</span><strong>录音层</strong>
                  <button
                    class="sequence-audio-play-button"
                    :class="{
                      'is-playing': playingSequenceAudioTrack === 'recording',
                    }"
                    type="button"
                    :disabled="!sequenceAudioTrackSourcePath('recording')"
                    :title="
                      playingSequenceAudioTrack === 'recording' ||
                      loadingSequenceAudioTrack === 'recording'
                        ? '停止录音预览'
                        : '播放录音'
                    "
                    @click="toggleSequenceAudioPreview('recording')"
                  >
                    <LoaderCircle
                      v-if="loadingSequenceAudioTrack === 'recording'"
                      :size="12"
                      class="sequence-audio-loading-icon"
                    />
                    <span
                      v-else-if="playingSequenceAudioTrack === 'recording'"
                      class="sequence-audio-equalizer"
                      aria-hidden="true"
                    >
                      <i></i><i></i><i></i>
                    </span>
                    <Play v-else :size="12" fill="currentColor" />
                  </button>
                </div>
                <div class="sequence-track-lane">
                  <button
                    v-for="(clip, index) in recordingTrackClips"
                    :key="`recording-segment-${index}`"
                    class="sequence-track-clip is-recording"
                    :style="sequenceRecordingClipStyle(clip)"
                    :title="`${fileName(clip.filepath)} · ${formatMilliseconds(clip.starttime)}–${formatMilliseconds(clip.endtime)}`"
                    type="button"
                    @click.stop="openRecordingClipEditor(clip)"
                  >
                    {{ index + 1 }} · {{ fileName(clip.filepath) }}
                  </button>
                  <div
                    v-if="!recordingTrackClips.length"
                    class="sequence-track-clip is-recording is-full"
                    :class="{ 'is-empty': !model.tracks.recording }"
                  >
                    {{ sequenceTrackFileLabel(model.tracks.recording) }}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>

    <Transition name="drawer">
      <aside v-if="selectedClip" class="clip-drawer">
        <div class="drawer-header">
          <div>
            <span class="eyebrow">CLIP SETTINGS</span>
            <h2>{{ selectedClip.name }}</h2>
          </div>
          <button
            class="icon-button"
            type="button"
            title="关闭设置"
            @click="selectedClipId = ''"
          >
            <X :size="17" />
          </button>
        </div>

        <div class="drawer-scroll">
          <section class="drawer-section">
            <div class="drawer-section-title with-action">
              <span class="step-number">01</span>
              <h3>基础信息</h3>
            </div>
            <div class="field">
              <label>片段名称</label>
              <input v-model="selectedClip.name" type="text" />
            </div>
            <div class="field clip-material-type-field">
              <label>素材类型</label>
              <div class="segmented clip-material-segmented">
                <button
                  type="button"
                  :class="{
                    active: clipMaterialType(selectedClip) === 'variable',
                  }"
                  disabled
                >
                  可变素材
                </button>
                <button
                  type="button"
                  :class="{
                    active: clipMaterialType(selectedClip) === 'fixed',
                  }"
                  disabled
                >
                  固定素材
                </button>
              </div>
            </div>
            <div class="field-grid">
              <div class="field">
                <label>开始时间 <small>ms</small></label>
                <input
                  :value="selectedClip.starttime"
                  type="number"
                  min="0"
                  step="1"
                  disabled
                />
              </div>
              <div class="field">
                <label>片段时长 <small>ms</small></label>
                <input
                  :value="selectedClip.duration"
                  type="number"
                  min="1"
                  step="1"
                  disabled
                />
              </div>
            </div>
          </section>

          <section
            v-if="selectedSpecialSegmentContext"
            class="drawer-section special-segment-section"
          >
            <div class="drawer-section-title">
              <div>
                <span class="step-number">02</span>
                <h3>音频分段</h3>
              </div>
            </div>
            <div class="field-grid">
              <div class="field">
                <label>音频起点 <small>ms</small></label>
                <input
                  :value="selectedSpecialSegmentContext.segment.offset"
                  type="number"
                  disabled
                />
              </div>
              <div class="field">
                <label>音频时长 <small>ms</small></label>
                <input
                  :value="selectedSpecialSegmentContext.segment.duration"
                  type="number"
                  disabled
                />
              </div>
            </div>
            <div class="special-subsegment-toolbar">
              <div class="special-add-subsegment-wrap">
                <button
                  type="button"
                  class="button button-secondary special-add-subsegment"
                  @click="toggleSpecialAddMenu"
                >
                  添加分段
                </button>
                <div
                  v-if="specialAddMenuOpen"
                  class="special-add-subsegment-menu"
                >
                  <button
                    v-for="(part, index) in specialAudioParts"
                    :key="`special-audio-part-${index}`"
                    type="button"
                    class="special-add-subsegment-option"
                    :disabled="isSpecialAudioPartAdded(part)"
                    @click="addSpecialAudioPart(part)"
                  >
                    <span>第 {{ index + 1 }} 段</span>
                    <small>{{ part.start }} ~ {{ part.end }} ms</small>
                  </button>
                  <p
                    v-if="!specialAudioParts.length"
                    class="special-add-subsegment-empty"
                  >
                    没有可用的音频分段
                  </p>
                </div>
              </div>
            </div>
            <div class="special-subsegment-list">
              <div
                v-for="(subSegment, index) in selectedSpecialSubSegments"
                :key="`special-sub-${index}`"
                class="special-subsegment-row"
              >
                <span class="special-subsegment-index">{{ index + 1 }}</span>
                <input
                  v-model.number="subSegment.start"
                  type="number"
                  min="0"
                  step="1"
                  aria-label="分段开始时间"
                />
                <span class="special-subsegment-separator">~</span>
                <input
                  v-model.number="subSegment.end"
                  type="number"
                  min="0"
                  step="1"
                  aria-label="分段结束时间"
                />
                <label class="special-voice-toggle">
                  <input
                    :checked="subSegment.voiceOnly"
                    type="checkbox"
                    @change="
                      setSpecialSubSegmentVoiceOnly(
                        subSegment,
                        $event.target.checked,
                      )
                    "
                  />
                  纯音频
                </label>
                <button
                  v-if="index < selectedSpecialSubSegments.length - 1"
                  type="button"
                  class="special-subsegment-split"
                  title="在中间切分"
                  @click="splitSpecialSubSegment(index)"
                >
                  切分
                </button>
                <button
                  type="button"
                  class="special-subsegment-delete"
                  title="删除分段"
                  @click="removeSpecialSubSegment(index)"
                >
                  删除
                </button>
              </div>
            </div>
            <div class="special-split-input">
              <label>
                分割点 <small>ms</small>
                <input
                  v-model.number="specialSplitTime"
                  type="number"
                  min="0"
                  :max="selectedSpecialSegmentContext.segment.duration"
                  step="1"
                />
              </label>
              <button
                type="button"
                class="button button-secondary"
                @click="addSpecialSplitAtInput"
              >
                添加分割点
              </button>
            </div>
            <p class="special-segment-hint">
              默认不生成子分段。点击“添加分段”可选择要分段的音频（第 1 段、第 2 段…）。分割只写入 XML 的 segments/subSegments，不会真正裁剪音视频文件。
            </p>
          </section>

          <section
            v-if="selectedSpecialSegmentContext"
            class="drawer-section special-segment-section"
          >
            <div class="drawer-section-title">
              <div>
                <span class="step-number">03</span>
                <h3>提示词</h3>
              </div>
            </div>
            <div class="field">
              <label>提示词</label>
              <textarea
                v-model="selectedSpecialSegmentContext.segment.prompt"
                rows="3"
                placeholder="填写这一段采访的提示词"
              ></textarea>
            </div>
          </section>

          <section class="drawer-section">
            <div class="drawer-section-title">
              <div>
                <span class="step-number">04</span>
                <h3>画面区域</h3>
              </div>
            </div>
            <button
              class="area-manager-entry"
              type="button"
              :disabled="clipMaterialType(selectedClip) === 'fixed'"
              @click="openAreaManager"
            >
              <Maximize2 :size="20" />
              <span>
                <strong>{{
                  clipMaterialType(selectedClip) === 'fixed'
                    ? '固定素材画面区域'
                    : selectedClip.areas.length
                    ? `管理 ${selectedClip.areas.length} 个画面区域`
                    : '设置画面区域'
                }}</strong>
                <small>{{
                  clipMaterialType(selectedClip) === 'fixed'
                    ? '由 PR 导入，不能修改'
                    : '在弹窗中添加、查看和编辑区域'
                }}</small>
              </span>
              <ChevronRight :size="16" />
            </button>
          </section>

          <section class="drawer-section">
            <div class="drawer-section-title with-toggle">
              <div>
                <span class="step-number">05</span>
                <h3>片段转场</h3>
              </div>
              <label class="switch">
                <input
                  v-model="selectedClip.transition.enabled"
                  type="checkbox"
                  disabled
                />
                <span></span>
              </label>
            </div>
            <div
              v-if="selectedClip.transition.enabled"
              class="transition-panel"
            >
              <div class="field">
                <label>转场特效</label>
                <select v-model="selectedClip.transition.effect" disabled>
                  <option
                    v-for="effect in displayedTransitionEffects"
                    :key="effect.value"
                    :value="effect.value"
                  >
                    {{ effect.label }}
                  </option>
                </select>
              </div>
              <div class="area-inspector-row transition-duration-control">
                <span class="area-inspector-label">转场时长</span>
                <input
                  v-model.number="selectedClip.transition.duration"
                  class="area-inspector-range"
                  type="range"
                  min="0"
                  max="2000"
                  step="10"
                  disabled
                />
                <label class="area-inspector-value">
                  <input
                    v-model.number="selectedClip.transition.duration"
                    type="number"
                    min="0"
                    max="2000"
                    step="10"
                    aria-label="转场时长"
                    disabled
                    @change="
                      selectedClip.transition.duration = clampNumber(
                        selectedClip.transition.duration,
                        0,
                        2000,
                      )
                    "
                  />
                  <small>ms</small>
                </label>
              </div>
            </div>
            <p v-else class="disabled-hint">
              此片段未从 PR 读取到转场。
            </p>
          </section>

          <section class="drawer-section">
            <div class="drawer-section-title">
              <div>
                <span class="step-number">06</span>
                <h3>字幕</h3>
              </div>
            </div>
            <button
              class="area-manager-entry"
              type="button"
              @click="openSubtitleManager"
            >
              <Captions :size="20" />
              <span>
                <strong>{{
                  selectedClip.subtitles.length
                    ? `管理 ${selectedClip.subtitles.length} 条字幕`
                    : '设置字幕'
                }}</strong>
                <small>在弹窗中添加、查看和编辑字幕</small>
              </span>
              <ChevronRight :size="16" />
            </button>
          </section>
        </div>

      </aside>
    </Transition>

    <WholeVideoPreviewModal
      :visible="templatePreviewModalOpen && !templateDraftGenerationModal"
      :loading="templatePreviewRunning"
      :progress="templatePreviewProgress"
      :status="templatePreviewStatus"
      :error="templatePreviewError"
      :source="templatePreviewVideoSource"
      autoplay
      title="模板视频预览"
      @playback-change="handleTemplatePreviewPlaybackChange"
      @close="closeTemplatePreview"
    />

    <Teleport to="body">
      <Transition name="modal">
        <div
          v-if="templatePreviewModalOpen && templateDraftGenerationModal"
          class="template-generation-backdrop"
        >
          <section
            class="template-generation-progress-modal"
            role="dialog"
            aria-modal="true"
            aria-label="生成模板进度"
          >
            <div class="template-generation-progress-heading">
              <strong>正在生成模板</strong>
              <span>{{ Math.round(templatePreviewProgress) }}%</span>
            </div>
            <div class="template-generation-progress-track">
              <span
                :style="{ width: `${Math.max(0, Math.min(100, templatePreviewProgress))}%` }"
              ></span>
            </div>
            <p>{{ templatePreviewStatus }}</p>
            <small v-if="templatePreviewError">{{ templatePreviewError }}</small>
            <button
              v-if="!templateDraftCreating"
              class="button button-secondary"
              type="button"
              @click="closeTemplatePreview"
            >
              关闭
            </button>
          </section>
        </div>
      </Transition>
    </Teleport>

    <Teleport to="body">
      <Transition name="modal">
        <div
          v-if="areaDialogOpen"
          class="modal-backdrop"
          @mousedown.self="closeAreaDialog"
        >
        <div
          class="area-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="area-dialog-title"
        >
          <div class="modal-header">
            <div>
              <span class="eyebrow">AREA SETTINGS</span>
              <h2 id="area-dialog-title">画面区域设置</h2>
              <p>所有修改都会自动保存，可连续添加多个区域</p>
            </div>
            <button
              class="icon-button"
              type="button"
              @click="closeAreaDialog"
            >
              <X :size="18" />
            </button>
          </div>

          <div
            class="area-track-upload"
            :class="{ 'is-filled': Boolean(selectedClip.topVideo) }"
          >
            <div class="area-track-upload-copy">
              <span class="area-track-upload-icon"><Video :size="17" /></span>
              <div>
                <strong>顶层视频 <em>可选</em></strong>
                <span :title="selectedClip.topVideoSourcePath || selectedClip.topVideo || ''">{{
                  selectedClip.topVideo
                    ? fileName(selectedClip.topVideo)
                    : '当前片段没有顶层切片'
                }}</span>
              </div>
            </div>
            <div class="upload-actions">
              <button
                v-if="selectedClip.topVideo"
                class="plain-icon danger-hover"
                type="button"
                title="移除顶层视频"
                @click="clearSelectedClipTopVideo"
              >
                <X :size="14" />
              </button>
              <button
                class="button button-secondary area-track-upload-button"
                type="button"
                @click="updateSelectedClipTopVideo"
              >
                <Upload :size="14" />
                {{ selectedClip.topVideo ? '重新上传' : '上传视频' }}
              </button>
            </div>
          </div>

          <div class="modal-body area-modal-body">
            <div class="area-editor-layout">
              <aside class="area-asset-pane">
                <nav class="asset-folder-tabs" aria-label="素材目录筛选">
                  <button
                    v-for="tab in areaAssetGroupTabs"
                    :key="tab.id"
                    class="asset-folder-tab"
                    :class="{ active: areaAssetGroupFilter === tab.id }"
                    type="button"
                    :title="tab.name"
                    @click="areaAssetGroupFilter = tab.id"
                  >
                    <span>{{ tab.name }}</span>
                    <small>{{ tab.count }}</small>
                  </button>
                </nav>

                <section class="asset-picker-panel">
                  <div class="modal-section-head">
                    <div>
                      <span>01</span>
                      <h3>选择视频素材</h3>
                    </div>
                    <small>{{ areaPickerAssets.length }} 个</small>
                  </div>
                  <div v-if="areaPickerAssets.length" class="asset-picker">
                    <button
                      v-for="asset in areaPickerAssets"
                      :key="asset.id"
                      type="button"
                      draggable="true"
                      :disabled="!areaDraft || isBoundGeneratedArea(areaDraft)"
                      :class="{
                        selected: areaDraft && areaDraft.assetId === asset.id,
                      }"
                      @click="selectAreaAsset(asset.id)"
                      @dragstart="startAreaAssetDrag($event, asset)"
                      @dragend="finishAreaAssetDrag"
                    >
                      <div class="picker-thumb">
                        <img
                          v-if="asset.thumbnailUrl"
                          :src="asset.thumbnailUrl"
                          alt=""
                          draggable="false"
                        />
                        <LoaderCircle
                          v-else-if="asset.thumbnailStatus === 'loading'"
                          :size="20"
                          class="thumbnail-spinner"
                        />
                        <AlertTriangle
                          v-else-if="asset.thumbnailStatus === 'error'"
                          :size="20"
                        />
                        <Video v-else :size="20" />
                        <span
                          v-if="areaDraft && areaDraft.assetId === asset.id"
                          ><Check :size="13"
                        /></span>
                      </div>
                      <strong>{{ asset.name }}</strong>
                      <small>{{ asset.groupName }}</small>
                    </button>
                  </div>
                  <div v-else class="no-assets">
                    <FolderPlus :size="22" />
                    <div>
                      <strong>{{
                        allAssets.length
                          ? '该目录下还没有视频'
                          : '素材库中还没有视频'
                      }}</strong>
                      <span>{{
                        allAssets.length
                          ? '请选择其他目录。'
                          : '请先在左侧上传素材，再回来选择。'
                      }}</span>
                    </div>
                  </div>
                </section>
              </aside>

              <div
                class="area-main-pane"
                :class="{ 'has-area-draft': areaDraft }"
              >
                <section class="area-dialog-manager">
                  <div class="area-dialog-manager-head">
                    <div>
                      <strong>画面区域</strong>
                      <small
                        >{{ selectedClip.areas.length }} 个已保存区域</small
                      >
                    </div>
                    <button class="mini-button" type="button" @click="newArea">
                      <Plus :size="14" /> 添加区域
                    </button>
                  </div>

                  <div class="area-list area-dialog-list">
                    <div
                      v-for="(area, index) in selectedClip.areas"
                      :key="area.id"
                      class="area-item"
                      :class="{
                        active: areaDraft && areaDraft.id === area.id,
                      }"
                      role="button"
                      tabindex="0"
                      @click="editArea(area)"
                      @keydown.enter="editArea(area)"
                    >
                      <span class="area-index">{{
                        String(index + 1).padStart(2, '0')
                      }}</span>
                      <span class="area-main">
                        <strong>{{ assetName(area.assetId) }}</strong>
                        <small
                          >层级 {{ area.index ?? index + 1 }} · 中心
                          {{ formatAreaCoordinate(areaCenterPosition(area).x) }},
                          {{ formatAreaCoordinate(areaCenterPosition(area).y) }} · {{ area.width }} ×
                          {{ area.height }}</small
                        >
                      </span>
                      <span
                        class="area-state"
                        :class="{ empty: !area.assetId }"
                        >{{
                          area.isMirrorGenerated
                            ? '镜像绑定'
                            : area.isTriptychGenerated
                              ? '三分屏绑定'
                            : area.assetId
                              ? '已配置'
                              : '待选择'
                        }}</span
                      >
                      <button
                        class="plain-icon area-delete"
                        type="button"
                        title="删除 Area"
                        @click.stop="removeArea(area)"
                      >
                        <Trash2 :size="13" />
                      </button>
                      <ChevronRight :size="15" />
                    </div>
                  </div>
                </section>

                <template v-if="areaDraft">
                  <div class="area-settings-stack">
                  <div class="modal-columns">
                  <section
                    v-if="false"
                    class="modal-section"
                    :class="{ bound: isBoundGeneratedArea(areaDraft) }"
                  >
                    <button
                      class="modal-section-head modal-section-toggle"
                      type="button"
                      :aria-expanded="areaModalSectionsExpanded.transform"
                      @click="
                        areaModalSectionsExpanded.transform =
                          !areaModalSectionsExpanded.transform
                      "
                    >
                      <div>
                        <span>02</span>
                        <h3>画面变换</h3>
                      </div>
                      <ChevronDown
                        v-if="areaModalSectionsExpanded.transform"
                        :size="15"
                      />
                      <ChevronRight v-else :size="15" />
                    </button>
                    <div
                      v-show="areaModalSectionsExpanded.transform"
                      class="modal-section-collapse"
                    >
                        <div class="modal-section-collapse-inner">
                    <div class="area-inspector-choice-row">
                      <span>镜像方式</span>
                      <div class="segmented three">
                        <button
                          :class="{ active: areaDraft.mirror === 'none' }"
                          type="button"
                          :disabled="
                            isBoundGeneratedArea(areaDraft) ||
                            isLayoutSourceArea(areaDraft)
                          "
                          @click="areaDraft.mirror = 'none'"
                        >
                          无
                        </button>
                        <button
                          :class="{ active: areaDraft.mirror === 'horizontal' }"
                          type="button"
                          :disabled="
                            isBoundGeneratedArea(areaDraft) ||
                            isLayoutSourceArea(areaDraft)
                          "
                          @click="areaDraft.mirror = 'horizontal'"
                        >
                          水平
                        </button>
                        <button
                          :class="{ active: areaDraft.mirror === 'vertical' }"
                          type="button"
                          :disabled="
                            isBoundGeneratedArea(areaDraft) ||
                            isLayoutSourceArea(areaDraft)
                          "
                          @click="areaDraft.mirror = 'vertical'"
                        >
                          垂直
                        </button>
                      </div>
                    </div>
                    <div class="area-inspector-controls">
                      <div class="area-inspector-row">
                        <span class="area-inspector-label">播放速度</span>
                        <input
                          v-model.number="areaDraft.speed"
                          class="area-inspector-range"
                          type="range"
                          :disabled="isBoundGeneratedArea(areaDraft)"
                          min="0"
                          max="1"
                          step="0.01"
                        />
                        <label class="area-inspector-value">
                        <input
                          v-model.number="areaDraft.speed"
                          type="number"
                          :disabled="isBoundGeneratedArea(areaDraft)"
                          min="0"
                          max="1"
                          step="0.01"
                        />
                          <small>x</small>
                        </label>
                      </div>
                      <div class="area-inspector-row">
                        <span class="area-inspector-label">旋转角度</span>
                        <span class="area-inspector-spacer"></span>
                        <label class="area-inspector-value">
                        <input
                          v-model.number="areaDraft.rotate"
                          type="number"
                          :disabled="isBoundGeneratedArea(areaDraft)"
                          min="-360"
                          max="360"
                        />
                          <small>°</small>
                        </label>
                      </div>
                      <div class="area-inspector-row">
                        <span class="area-inspector-label">透明度</span>
                      <input
                        v-model.number="areaDraft.opacity"
                        class="area-inspector-range"
                        type="range"
                        :disabled="isBoundGeneratedArea(areaDraft)"
                        min="0"
                        max="1"
                        step="0.01"
                        @change="normalizeAreaOpacity()"
                      />
                        <label class="area-inspector-value">
                          <input
                            v-model.number="areaDraft.opacity"
                            type="number"
                            :disabled="isBoundGeneratedArea(areaDraft)"
                            min="0"
                            max="1"
                            step="0.01"
                            @change="normalizeAreaOpacity()"
                          />
                        </label>
                      </div>
                    </div>
                        </div>
                    </div>
                  </section>

                  <section
                    class="modal-section"
                    :class="{ bound: isBoundGeneratedArea(areaDraft) }"
                  >
                    <button
                      class="modal-section-head modal-section-toggle"
                      type="button"
                      :aria-expanded="areaModalSectionsExpanded.position"
                      @click="
                        areaModalSectionsExpanded.position =
                          !areaModalSectionsExpanded.position
                      "
                    >
                      <div>
                        <span>03</span>
                        <h3>位置与尺寸</h3>
                      </div>
                      <span class="modal-section-toggle-meta">
                        <small>{{
                          isBoundGeneratedArea(areaDraft)
                            ? '跟随原区域'
                            : isQuadSourceArea(areaDraft)
                              ? '四分屏联动'
                            : isTriptychSourceArea(areaDraft)
                              ? '三分屏联动'
                              : '自由尺寸'
                        }}</small>
                        <ChevronDown
                          v-if="areaModalSectionsExpanded.position"
                          :size="15"
                        />
                        <ChevronRight v-else :size="15" />
                      </span>
                    </button>
                    <div
                      v-show="areaModalSectionsExpanded.position"
                      class="modal-section-collapse"
                    >
                        <div class="modal-section-collapse-inner">
                    <div class="area-inspector-controls">
                      <div class="area-inspector-row area-inspector-pair-row">
                        <span class="area-inspector-label">位置（中心点）</span>
                        <div class="area-inspector-pair">
                          <label class="area-inspector-value has-prefix">
                            <small>X</small>
                            <input
                              v-model.number="areaDraftCenterX"
                              type="number"
                              :disabled="isBoundGeneratedArea(areaDraft)"
                              step="0.01"
                            />
                          </label>
                          <label class="area-inspector-value has-prefix">
                            <small>Y</small>
                            <input
                              v-model.number="areaDraftCenterY"
                              type="number"
                              :disabled="isBoundGeneratedArea(areaDraft)"
                              step="0.01"
                            />
                          </label>
                        </div>
                      </div>
                      <div class="area-inspector-row area-inspector-pair-row">
                        <span class="area-inspector-label">尺寸</span>
                        <div class="area-inspector-pair">
                          <label class="area-inspector-value has-prefix">
                            <small>W</small>
                            <input
                              v-model.number="areaDraft.width"
                              type="number"
                              :disabled="isBoundGeneratedArea(areaDraft)"
                              min="1"
                              step="0.001"
                              @change="normalizeAreaDraft"
                            />
                          </label>
                          <label class="area-inspector-value has-prefix">
                            <small>H</small>
                            <input
                              v-model.number="areaDraft.height"
                              type="number"
                              :disabled="isBoundGeneratedArea(areaDraft)"
                              min="1"
                              step="0.001"
                              @change="normalizeAreaDraft"
                            />
                          </label>
                        </div>
                      </div>
                      <div class="area-inspector-row">
                        <span class="area-inspector-label">层级</span>
                        <span class="area-inspector-spacer"></span>
                        <label class="area-inspector-value">
                          <input
                            v-model.number="areaDraft.index"
                            type="number"
                            min="0"
                            step="1"
                            @change="normalizeAreaIndex"
                          />
                        </label>
                      </div>
                    </div>
                        </div>
                    </div>
                  </section>

                  <section
                    class="modal-section beauty-modal-section"
                    :class="{ bound: isBoundGeneratedArea(areaDraft) }"
                  >
                    <button
                      class="modal-section-head modal-section-toggle"
                      type="button"
                      :aria-expanded="areaModalSectionsExpanded.beauty"
                      @click="
                        areaModalSectionsExpanded.beauty =
                          !areaModalSectionsExpanded.beauty
                      "
                    >
                      <div>
                        <span>04</span>
                        <h3>美颜</h3>
                      </div>
                      <ChevronDown
                        v-if="areaModalSectionsExpanded.beauty"
                        :size="15"
                      />
                      <ChevronRight v-else :size="15" />
                    </button>
                    <div
                      v-show="areaModalSectionsExpanded.beauty"
                      class="modal-section-collapse"
                    >
                      <div class="modal-section-collapse-inner">
                        <fieldset
                          class="area-beauty-settings"
                          :disabled="isBoundGeneratedArea(areaDraft)"
                        >
                          <div class="area-beauty-toolbar">
                            <span>针对当前画面区域调整美颜效果</span>
                            <button
                              type="button"
                              class="area-beauty-reset"
                              @click="resetAreaBeauty"
                            >
                              恢复默认
                            </button>
                          </div>

                          <div class="area-beauty-grid">
                            <div class="area-beauty-control is-select">
                              <span class="area-inspector-label">LUT 风格</span>
                              <select
                                v-model="areaDraft.beauty.lutStyle"
                                @change="handleAreaLutStyleChange"
                              >
                                <option value="none">无</option>
                                <option
                                  v-for="lut in LUT_OPTIONS"
                                  :key="lut.id"
                                  :value="lut.id"
                                  :disabled="lut.availability !== 'ready'"
                                >
                                  {{ lut.name }}
                                </option>
                              </select>
                            </div>

                            <div class="area-beauty-control">
                              <span class="area-inspector-label">LUT 强度</span>
                              <input
                                v-model.number="areaDraft.beauty.lutIntensity"
                                class="area-inspector-range"
                                type="range"
                                min="0"
                                max="100"
                                step="1"
                                @change="
                                  normalizeAreaBeautyValue('lutIntensity');
                                  markAreaLutExplicit()
                                "
                              />
                              <label class="area-inspector-value">
                                <input
                                  v-model.number="areaDraft.beauty.lutIntensity"
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="1"
                                  @change="
                                    normalizeAreaBeautyValue('lutIntensity');
                                    markAreaLutExplicit()
                                  "
                                />
                                <small>%</small>
                              </label>
                            </div>

                            <div class="area-beauty-control">
                              <span class="area-inspector-label">磨皮</span>
                              <input
                                v-model.number="areaDraft.beauty.smoothing"
                                class="area-inspector-range"
                                type="range"
                                min="0"
                                max="100"
                                step="1"
                                @change="normalizeAreaBeautyValue('smoothing')"
                              />
                              <label class="area-inspector-value">
                                <input
                                  v-model.number="areaDraft.beauty.smoothing"
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="1"
                                  @change="normalizeAreaBeautyValue('smoothing')"
                                />
                                <small>%</small>
                              </label>
                            </div>

                            <div class="area-beauty-control">
                              <span class="area-inspector-label">美白</span>
                              <input
                                v-model.number="areaDraft.beauty.whitening"
                                class="area-inspector-range"
                                type="range"
                                min="0"
                                max="100"
                                step="1"
                                @change="normalizeAreaBeautyValue('whitening')"
                              />
                              <label class="area-inspector-value">
                                <input
                                  v-model.number="areaDraft.beauty.whitening"
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="1"
                                  @change="normalizeAreaBeautyValue('whitening')"
                                />
                                <small>%</small>
                              </label>
                            </div>

                            <div class="area-beauty-control">
                              <span class="area-inspector-label">饱和度</span>
                              <input
                                v-model.number="areaDraft.beauty.saturation"
                                class="area-inspector-range"
                                type="range"
                                min="0"
                                max="200"
                                step="1"
                                @change="normalizeAreaBeautyValue('saturation', 0, 200)"
                              />
                              <label class="area-inspector-value">
                                <input
                                  v-model.number="areaDraft.beauty.saturation"
                                  type="number"
                                  min="0"
                                  max="200"
                                  step="1"
                                  @change="normalizeAreaBeautyValue('saturation', 0, 200)"
                                />
                                <small>%</small>
                              </label>
                            </div>

                            <div class="area-beauty-skin">
                              <div class="area-beauty-skin-head">
                                <span>肤色</span>
                                <div
                                  class="area-skin-tone-options"
                                  role="group"
                                  aria-label="肤色选择"
                                >
                                  <button
                                    v-for="option in AREA_SKIN_TONE_OPTIONS"
                                    :key="option.value"
                                    type="button"
                                    class="area-skin-tone-option"
                                    :class="{
                                      active:
                                        areaDraft.beauty.skinTone ===
                                        option.value,
                                      off: option.value === 'off',
                                    }"
                                    :style="{ '--swatch-color': option.color }"
                                    :title="option.label"
                                    :aria-label="option.label"
                                    :aria-pressed="
                                      areaDraft.beauty.skinTone === option.value
                                    "
                                    @click="
                                      areaDraft.beauty.skinTone = option.value
                                    "
                                  ></button>
                                </div>
                              </div>
                              <div
                                v-if="areaDraft.beauty.skinTone !== 'off'"
                                class="area-skin-adjustments"
                              >
                                <div class="area-beauty-control">
                                  <span class="area-inspector-label">程度</span>
                                  <input
                                    v-model.number="
                                      areaDraft.beauty.skinIntensity
                                    "
                                    class="area-inspector-range"
                                    type="range"
                                    min="0"
                                    max="100"
                                    step="1"
                                    @change="
                                      normalizeAreaBeautyValue('skinIntensity')
                                    "
                                  />
                                  <label class="area-inspector-value">
                                    <input
                                      v-model.number="areaDraft.beauty.skinIntensity"
                                      type="number"
                                      min="0"
                                      max="100"
                                      step="1"
                                      @change="normalizeAreaBeautyValue('skinIntensity')"
                                    />
                                    <small>%</small>
                                  </label>
                                </div>
                              </div>
                            </div>

                            <div v-if="false" class="area-beauty-switches">
                              <label>
                                <span>视频去抖动</span>
                                <span class="switch">
                                  <input
                                    v-model="areaDraft.beauty.stabilization"
                                    type="checkbox"
                                  />
                                  <span></span>
                                </span>
                              </label>
                              <label>
                                <span>一键美颜</span>
                                <span class="switch">
                                  <input
                                    v-model="areaDraft.beauty.oneClickBeauty"
                                    type="checkbox"
                                  />
                                  <span></span>
                                </span>
                              </label>
                            </div>
                          </div>
                        </fieldset>
                      </div>
                    </div>
                  </section>
                  </div>

                  <section class="canvas-preview-section">
                  <div
                    class="screen-preview"
                    :class="{ 'asset-drag-over': areaCanvasDragOver }"
                    :style="canvasPreviewStyle"
                    @dragover="handleAreaCanvasDragOver"
                    @dragleave="handleAreaCanvasDragLeave"
                    @drop="dropAssetOnAreaCanvas"
                  >
                    <div class="screen-safe"></div>
                    <div
                      v-for="preview in otherAreaPreviews"
                      :key="preview.id"
                      class="area-rect area-rect-readonly"
                      :class="{ triptych: preview.isTriptych }"
                      :style="preview.style"
                      :title="`${preview.label} · 点击选择`"
                      @click.stop="selectAreaFromCanvas(preview.id)"
                      @contextmenu.prevent.stop="
                        openAreaContextMenu($event, preview.id)
                      "
                    >
                      <img
                        v-if="preview.thumbnailUrl"
                        class="area-preview-image"
                        :src="preview.thumbnailUrl"
                        :style="preview.imageStyle"
                        alt=""
                        draggable="false"
                      />
                      <span class="area-size-label">{{ preview.label }}</span>
                    </div>
                    <div
                      class="area-rect area-rect-active"
                      :class="{
                        bound: isBoundGeneratedArea(areaDraft),
                        triptych: areaDraft.triptychGroupId,
                      }"
                      :style="areaPreviewStyle"
                      :title="
                        isBoundGeneratedArea(areaDraft)
                          ? '绑定区域跟随原区域，位置和尺寸不可修改'
                          : '拖动调整位置'
                      "
                      @pointerdown="startAreaInteraction($event, 'move')"
                      @contextmenu.prevent.stop="
                        openAreaContextMenu($event, areaDraft.id)
                      "
                    >
                      <img
                        v-if="areaPreviewThumbnailUrl"
                        class="area-preview-image"
                        :src="areaPreviewThumbnailUrl"
                        :style="areaPreviewImageStyle"
                        alt=""
                        draggable="false"
                      />
                      <span class="area-size-label"
                        >{{ areaDraft.width }} × {{ areaDraft.height }}</span
                      >
                      <template v-if="!isBoundGeneratedArea(areaDraft)">
                      <button
                        class="area-resize-handle handle-nw"
                        type="button"
                        aria-label="从左上角调整区域大小"
                        @pointerdown.stop="startAreaInteraction($event, 'nw')"
                      ></button>
                      <button
                        class="area-resize-handle handle-ne"
                        type="button"
                        aria-label="从右上角调整区域大小"
                        @pointerdown.stop="startAreaInteraction($event, 'ne')"
                      ></button>
                      <button
                        class="area-resize-handle handle-sw"
                        type="button"
                        aria-label="从左下角调整区域大小"
                        @pointerdown.stop="startAreaInteraction($event, 'sw')"
                      ></button>
                      <button
                        class="area-resize-handle handle-se"
                        type="button"
                        aria-label="从右下角调整区域大小"
                        @pointerdown.stop="startAreaInteraction($event, 'se')"
                      ></button>
                      </template>
                    </div>
                  </div>
                  </section>
                  </div>
                </template>
                <div v-else class="area-editor-empty">
                  <Maximize2 :size="24" />
                  <strong>还没有画面区域</strong>
                  <span>点击上方“添加区域”后，再选择或拖入视频素材</span>
                </div>
              </div>
            </div>
          </div>

          <div v-if="false" class="area-track-upload area-track-upload-optional">
            <div class="area-track-upload-copy">
              <span class="area-track-upload-icon"><Film :size="17" /></span>
              <div>
                <strong>背景底层 <em class="optional">可选</em></strong>
                <span :title="model.tracks.background || ''">{{
                  model.tracks.background
                    ? fileName(model.tracks.background)
                    : '未上传时不生成底层背景'
                }}</span>
              </div>
            </div>
            <div class="upload-actions">
              <button
                v-if="model.tracks.background"
                class="plain-icon danger-hover"
                type="button"
                title="移除背景视频"
                @click="clearTrackFile('background')"
              >
                <X :size="14" />
              </button>
              <button
                class="button button-secondary area-track-upload-button"
                type="button"
                @click="updateTrackFile('background')"
              >
                <Upload :size="14" />
                {{ model.tracks.background ? '重新上传' : '上传视频' }}
              </button>
            </div>
          </div>

          <div class="modal-footer">
            <span class="auto-save-note">{{
              areaDraft ? '修改内容已自动保存' : '请先添加画面区域'
            }}</span>
            <button
              class="button button-primary"
              type="button"
              @click="closeAreaDialog"
            >
              <Check :size="16" /> 完成
            </button>
          </div>

          <div
            v-if="areaContextMenu.open"
            class="area-context-menu"
            :style="{
              left: `${areaContextMenu.x}px`,
              top: `${areaContextMenu.y}px`,
            }"
            @pointerdown.stop
            @contextmenu.prevent
          >
            <div class="area-context-item has-submenu">
              <span>镜像</span>
              <ChevronRight :size="14" />
              <div class="area-context-submenu">
                <button
                  v-for="direction in mirrorDirections"
                  :key="direction.value"
                  type="button"
                  :disabled="
                    !canMirrorArea(areaContextMenu.areaId, direction.value)
                  "
                  @click.stop="createMirroredArea(direction.value)"
                >
                  <span>{{ direction.label }}</span>
                  <Check
                    v-if="
                      areaMirrorDirectionCreated(
                        areaContextMenu.areaId,
                        direction.value,
                      )
                    "
                    :size="12"
                  />
                </button>
              </div>
            </div>
            <div class="area-context-item has-submenu">
              <span>三分屏</span>
              <ChevronRight :size="14" />
              <div class="area-context-submenu">
                <button
                  v-for="rotation in triptychRotations"
                  :key="rotation.value"
                  type="button"
                  :disabled="!canCreateTriptych(areaContextMenu.areaId)"
                  @click.stop="createTriptych(rotation.value)"
                >
                  <span>{{ rotation.label }}</span>
                </button>
              </div>
            </div>
            <button
              class="area-context-item area-context-action"
              type="button"
              :disabled="!canCreateQuad(areaContextMenu.areaId)"
              @click.stop="createQuad"
            >
              <span>四分屏</span>
            </button>
          </div>
        </div>
        </div>
      </Transition>
    </Teleport>

    <Teleport to="body">
      <Transition name="modal">
        <div
          v-if="subtitleDialogOpen"
          class="modal-backdrop"
          @mousedown.self="closeSubtitleDialog"
        >
        <div
          class="area-modal subtitle-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="subtitle-dialog-title"
        >
          <div class="modal-header">
            <div>
              <span class="eyebrow">SUBTITLE SETTINGS</span>
              <h2 id="subtitle-dialog-title">字幕设置</h2>
              <p>所有修改都会自动保存，可连续添加多条字幕</p>
            </div>
            <button
              class="icon-button"
              type="button"
              title="关闭字幕设置"
              @click="closeSubtitleDialog"
            >
              <X :size="18" />
            </button>
          </div>

          <div class="modal-body subtitle-modal-body">
            <section class="area-dialog-manager subtitle-dialog-manager">
              <div class="area-dialog-manager-head">
                <div>
                  <strong>字幕列表</strong>
                  <small>{{ selectedClip?.subtitles.length || 0 }} 条已保存字幕</small>
                </div>
                <button class="mini-button" type="button" @click="createSubtitle">
                  <Plus :size="14" /> 添加字幕
                </button>
              </div>

              <div
                v-if="selectedClip?.subtitles.length"
                class="area-list area-dialog-list subtitle-dialog-list"
              >
                <div
                  v-for="(subtitle, index) in selectedClip.subtitles"
                  :key="subtitle.id"
                  class="area-item subtitle-dialog-item"
                  :class="{
                    active: subtitleDraft && subtitleDraft.id === subtitle.id,
                  }"
                  role="button"
                  tabindex="0"
                  @click="editSubtitle(subtitle)"
                  @keydown.enter="editSubtitle(subtitle)"
                >
                  <span class="area-index">{{
                    String(index + 1).padStart(2, '0')
                  }}</span>
                  <span class="area-main">
                    <strong>{{ subtitle.defaultText || `字幕 ${index + 1}` }}</strong>
                    <small>
                      {{ subtitle.timeMode === 'absolute' ? '绝对时间' : '相对时间' }}
                      · {{ subtitle.time }}ms · {{ subtitle.duration }}ms
                    </small>
                  </span>
                  <span class="area-state">
                    {{ subtitle.direction === 'vertical' ? '竖排' : '横排' }}
                  </span>
                  <button
                    class="plain-icon area-delete"
                    type="button"
                    title="删除字幕"
                    @click.stop="removeSubtitle(subtitle)"
                  >
                    <Trash2 :size="13" />
                  </button>
                  <ChevronRight :size="15" />
                </div>
              </div>
              <div v-else class="subtitle-dialog-list-empty">
                当前片段还没有字幕，点击“添加字幕”开始设置。
              </div>
            </section>

            <div v-if="subtitleDraft" class="subtitle-settings-grid">
              <section class="modal-section">
                <div class="modal-section-head">
                  <div>
                    <span>01</span>
                    <h3>文案与时间</h3>
                  </div>
                </div>
                <div class="field">
                  <label>默认文案</label>
                  <textarea
                    v-model="subtitleDraft.defaultText"
                    rows="3"
                    placeholder="输入需要预览和导出的字幕文字"
                    @input="normalizeSubtitleDraftPositionAfterRender"
                  ></textarea>
                </div>
                <div class="segmented">
                  <button
                    :class="{ active: subtitleDraft.timeMode === 'relative' }"
                    type="button"
                    @click="subtitleDraft.timeMode = 'relative'"
                  >
                    相对时间
                  </button>
                  <button
                    :class="{ active: subtitleDraft.timeMode === 'absolute' }"
                    type="button"
                    @click="subtitleDraft.timeMode = 'absolute'"
                  >
                    绝对时间
                  </button>
                </div>
                <div
                  class="segmented subtitle-direction-segmented"
                  aria-label="字幕排列方向"
                >
                  <button
                    :class="{ active: subtitleDraft.direction === 'horizontal' }"
                    type="button"
                    @click="setSubtitleDirection('horizontal')"
                  >
                    横排
                  </button>
                  <button
                    :class="{ active: subtitleDraft.direction === 'vertical' }"
                    type="button"
                    @click="setSubtitleDirection('vertical')"
                  >
                    竖排
                  </button>
                </div>
                <div class="field-grid">
                  <div class="field">
                    <label>开始时间 <small>ms</small></label>
                    <input
                      v-model.number="subtitleDraft.time"
                      type="number"
                      min="0"
                      step="1"
                    />
                  </div>
                  <div class="field">
                    <label>持续时间 <small>ms</small></label>
                    <input
                      v-model.number="subtitleDraft.duration"
                      type="number"
                      min="1"
                      step="1"
                    />
                  </div>
                </div>
                <div class="field-grid">
                  <div class="field">
                    <label>最少字数</label>
                    <input
                      v-model.number="subtitleDraft.minlen"
                      type="number"
                      min="0"
                    />
                  </div>
                  <div class="field">
                    <label>最多字数</label>
                    <input
                      v-model.number="subtitleDraft.maxlen"
                      type="number"
                      min="0"
                    />
                  </div>
                </div>
              </section>

              <section class="modal-section">
                <div class="modal-section-head">
                  <div>
                    <span>02</span>
                    <h3>字体与位置</h3>
                  </div>
                </div>
                <div class="field">
                  <label>字体</label>
                  <select
                    v-model="subtitleDraft.fontFamily"
                    @change="normalizeSubtitleDraftPositionAfterRender"
                  >
                    <option
                      v-for="font in fontOptions"
                      :key="font"
                      :value="font"
                    >
                      {{ font }}
                    </option>
                  </select>
                </div>
                <div class="field-grid font-grid">
                  <div class="field">
                    <label>字号</label>
                    <input
                      v-model.number="subtitleDraft.fontSize"
                      type="number"
                      min="1"
                      max="500"
                      @change="normalizeSubtitleDraftPositionAfterRender"
                    />
                  </div>
                  <div class="field">
                    <label>颜色</label>
                    <div class="color-input">
                      <input v-model="subtitleDraft.color" type="color" />
                      <input v-model="subtitleDraft.color" type="text" />
                    </div>
                  </div>
                </div>
                <div class="field-grid">
                  <div class="field">
                    <label>位置 X</label>
                    <input
                      v-model.number="subtitleDraft.x"
                      type="number"
                      min="0"
                      :max="canvasWidth"
                      @change="normalizeSubtitleDraftPosition"
                    />
                  </div>
                  <div class="field">
                    <label>位置 Y</label>
                    <input
                      v-model.number="subtitleDraft.y"
                      type="number"
                      min="0"
                      :max="canvasHeight"
                      @change="normalizeSubtitleDraftPosition"
                    />
                  </div>
                </div>
                <p class="field-note">
                  <CircleHelp :size="13" /> 也可以直接拖动画布中的字幕
                </p>
              </section>
            </div>

            <div v-else class="subtitle-editor-empty">
              <Captions :size="22" />
              <strong>选择或添加一条字幕</strong>
              <span>选中字幕后可编辑文案、时间、排版和画布位置</span>
            </div>

            <section class="canvas-preview-section subtitle-preview-section">
              <div
                class="screen-preview subtitle-screen-preview"
                :style="canvasPreviewStyle"
              >
                <div class="screen-safe"></div>
                <div
                  v-for="preview in otherSubtitlePreviews"
                  :key="preview.subtitle.id"
                  class="subtitle-preview-text subtitle-preview-readonly"
                  :class="{ vertical: preview.vertical }"
                  :style="preview.style"
                  :title="`字幕 ${preview.index + 1} · 点击编辑`"
                  @click.stop="editSubtitle(preview.subtitle)"
                >
                  {{ preview.text }}
                </div>
                <div
                  v-if="subtitleDraft"
                  ref="subtitlePreviewRef"
                  class="subtitle-preview-text subtitle-preview-active"
                  :class="{
                    placeholder: !(subtitleDraft.defaultText || '').trim(),
                    vertical: subtitleDraft.direction === 'vertical',
                  }"
                  :style="subtitlePreviewStyle"
                  title="拖动调整字幕位置"
                  @pointerdown="startSubtitleInteraction"
                >
                  {{ subtitlePreviewText }}
                </div>
              </div>
            </section>
          </div>

          <div class="modal-footer">
            <span class="auto-save-note">字幕修改已自动保存</span>
            <button
              class="button button-primary"
              type="button"
              @click="closeSubtitleDialog"
            >
              <Check :size="16" /> 完成
            </button>
          </div>
        </div>
        </div>
      </Transition>
    </Teleport>

    <Teleport to="body">
      <Transition name="modal">
        <div
          v-if="recordingClipDraft"
          class="modal-backdrop"
          @mousedown.self="closeRecordingClipEditor"
        >
          <div
            class="area-modal recording-clip-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="recording-clip-dialog-title"
          >
            <div class="modal-header">
              <div>
                <h2 id="recording-clip-dialog-title">编辑录音片段</h2>
              </div>
              <button
                class="icon-button"
                type="button"
                title="关闭录音片段编辑"
                @click="closeRecordingClipEditor"
              >
                <X :size="18" />
              </button>
            </div>
            <div class="modal-body recording-clip-modal-body">
              <div class="field">
                <label for="recording-narration">模板旁白</label>
                <textarea
                  id="recording-narration"
                  v-model="recordingClipDraft.narration"
                  rows="4"
                  placeholder="填写模板旁白"
                ></textarea>
              </div>
              <div class="field">
                <label for="recording-prompt">待录音提示</label>
                <textarea
                  id="recording-prompt"
                  v-model="recordingClipDraft.prompt"
                  rows="4"
                  placeholder="填写待录音提示"
                ></textarea>
              </div>
            </div>
            <div class="modal-footer">
              <button
                class="button button-secondary"
                type="button"
                @click="closeRecordingClipEditor"
              >
                取消
              </button>
              <button
                class="button button-primary"
                type="button"
                @click="saveRecordingClipEditor"
              >
                <Check :size="16" /> 确定
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <Teleport to="body">
      <Transition name="modal">
        <div v-if="confirmDialog.open" class="modal-backdrop confirm-backdrop">
          <div class="confirm-modal" role="alertdialog" aria-modal="true">
            <div class="confirm-icon"><AlertTriangle :size="22" /></div>
            <h3>{{ confirmDialog.title }}</h3>
            <p>{{ confirmDialog.message }}</p>
            <div>
              <button
                class="button button-secondary"
                type="button"
                @click="confirmDialog.open = false"
              >
                取消
              </button>
              <button
                class="button button-danger"
                type="button"
                @click="confirmAction"
              >
                {{ confirmDialog.confirmText }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <Teleport to="body">
      <Transition name="toast">
        <div v-if="toast.visible" class="toast" :class="toast.type">
          <Check v-if="toast.type === 'success'" :size="16" />
          <AlertTriangle v-else :size="16" />
          <span>{{ toast.message }}</span>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.app-shell {
  color: #20201e;
  background: #f4f4f1;
  font-family: 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-synthesis: none;
  text-rendering: optimizeLegibility;
  --ink: #20201e;
  --muted: #777872;
  --subtle: #a2a39d;
  --line: #e3e3de;
  --line-strong: #d5d5cf;
  --paper: #ffffff;
  --surface: #f8f8f5;
  --canvas: #efefeb;
  --accent: #f26645;
  --accent-dark: #dc4d2c;
  --accent-soft: #fff0eb;
  --yellow: #f0bb4c;
  --green: #319b68;
  --red: #d64a43;
  --shadow-sm: 0 4px 16px rgba(32, 32, 30, 0.06);
  --shadow-lg: 0 22px 70px rgba(32, 32, 30, 0.18);
}

* {
  box-sizing: border-box;
}

.app-shell {
  position: fixed;
  inset: 64px 0 0;
  width: 100%;
  min-width: 320px;
  height: auto;
  margin: 0;
  overflow: hidden;
}

button,
input,
select,
textarea {
  font: inherit;
}

button,
label {
  -webkit-tap-highlight-color: transparent;
}

button {
  color: inherit;
}

button:focus-visible,
input:focus-visible,
select:focus-visible,
textarea:focus-visible,
label:focus-within {
  outline: 2px solid rgba(242, 102, 69, 0.34);
  outline-offset: 2px;
}

.sr-only {
  position: absolute !important;
  width: 1px !important;
  height: 1px !important;
  padding: 0 !important;
  margin: -1px !important;
  overflow: hidden !important;
  clip: rect(0, 0, 0, 0) !important;
  white-space: nowrap !important;
  border: 0 !important;
}

.app-shell {
  min-height: 0;
  background: var(--canvas);
}

.topbar {
  position: absolute;
  z-index: 50;
  inset: 0 0 auto 0;
  height: 68px;
  display: grid;
  grid-template-columns: 350px 1fr auto;
  align-items: center;
  background: rgba(255, 255, 255, 0.96);
  border-bottom: 1px solid var(--line);
}

.brand {
  height: 100%;
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 0 20px;
  border-right: 1px solid var(--line);
}

.brand-mark {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  color: white;
  background: var(--ink);
  transform: rotate(-2deg);
}

.brand > div:last-child {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
}

.brand strong {
  font-size: 16px;
  letter-spacing: 0.08em;
}

.brand span {
  margin-top: 4px;
  color: var(--muted);
  font-size: 11px;
}

.topbar-center {
  justify-self: center;
  display: flex;
  align-items: center;
  gap: 9px;
  color: var(--muted);
  font-size: 12px;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(49, 155, 104, 0.12);
}

.separator {
  width: 1px;
  height: 12px;
  margin: 0 3px;
  background: var(--line-strong);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 9px;
  padding-right: 18px;
}

.import-xml-action {
  display: none !important;
}

.button {
  min-height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: 9px;
  cursor: pointer;
  font-weight: 600;
  font-size: 12px;
  white-space: nowrap;
  transition: 160ms ease;
}

.button:hover {
  transform: translateY(-1px);
}

.button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
  transform: none;
}

.preview-button:disabled {
  opacity: 1;
  color: white;
  border-color: var(--ink);
  background: var(--ink);
}

.button-primary {
  color: white;
  border-color: var(--ink);
  background: var(--ink);
  box-shadow: 0 4px 10px rgba(32, 32, 30, 0.14);
}

.button-primary:hover {
  background: #343431;
}

.button-secondary {
  color: #454641;
  border-color: var(--line-strong);
  background: var(--paper);
}

.button-secondary:hover {
  border-color: #b8b8b2;
  background: var(--surface);
}

.button-soft {
  color: var(--accent-dark);
  border-color: #f4c7ba;
  background: var(--accent-soft);
}

.button-danger {
  color: white;
  background: var(--red);
}

.button-danger-ghost {
  color: var(--red);
  border-color: #efcbc7;
  background: #fff8f7;
}

.sidebar {
  position: absolute;
  z-index: 20;
  top: 68px;
  bottom: 0;
  left: 0;
  width: 350px;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--paper);
  border-right: 1px solid var(--line);
  scrollbar-width: thin;
  scrollbar-color: #d2d2cc transparent;
}

.side-section {
  padding: 20px;
  border-bottom: 1px solid var(--line);
}

.basic-settings {
  border-bottom: 1px solid var(--line);
}

.basic-settings-toggle {
  width: 100%;
  min-height: 68px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  color: var(--ink);
  text-align: left;
  border: 0;
  background: var(--surface);
  cursor: pointer;
}

.basic-settings-toggle:hover {
  background: #f1f1ed;
}

.basic-settings-toggle h2 {
  margin: 0;
  font-size: 15px;
}

.basic-settings-toggle > svg {
  flex: 0 0 auto;
  color: var(--muted);
}

.basic-settings-content > .side-section:last-child {
  border-bottom: 0;
}

.side-section.asset-library {
  min-height: 300px;
  padding-bottom: 50px;
}

.section-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 17px;
}

.section-heading.compact {
  margin-bottom: 13px;
}

.section-heading > svg {
  color: var(--subtle);
}

.eyebrow {
  display: block;
  margin-bottom: 4px;
  color: var(--subtle);
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.15em;
}

.section-heading h2,
.workspace-head h1,
.drawer-header h2,
.modal-header h2 {
  margin: 0;
  font-weight: 700;
}

.section-heading h2 {
  font-size: 15px;
}

.field {
  min-width: 0;
  margin-bottom: 13px;
}

.field:last-child {
  margin-bottom: 0;
}

.field label,
.upload-field label:not(.icon-button) {
  display: block;
  margin-bottom: 6px;
  color: #5e5f59;
  font-size: 11px;
  font-weight: 600;
}

.field label small {
  color: var(--subtle);
  font-size: 9px;
  font-weight: 500;
}

.field input,
.field select,
.field textarea,
.folder-name {
  width: 100%;
  color: var(--ink);
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--paper);
  transition: 150ms ease;
}

.field input,
.field select,
.folder-name {
  height: 36px;
  padding: 0 10px;
}

.field textarea {
  min-height: 58px;
  resize: vertical;
  padding: 9px 10px;
}

.field input:hover,
.field select:hover,
.field textarea:hover {
  border-color: #bfc0ba;
}

.field input:focus,
.field select:focus,
.field textarea:focus {
  border-color: var(--accent);
  outline: none;
  box-shadow: 0 0 0 3px rgba(242, 102, 69, 0.09);
}

.field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.video-progress-field {
  margin-top: 12px;
}

.upload-field {
  min-height: 45px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 8px 8px 11px;
  border: 1px dashed var(--line-strong);
  border-radius: 9px;
  background: var(--surface);
}

.upload-field > div {
  min-width: 0;
}

.upload-actions,
.track-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 3px;
}

.upload-field label:not(.icon-button) {
  margin: 0 0 3px;
}

.upload-field span {
  display: block;
  overflow: hidden;
  color: var(--muted);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.icon-button,
.plain-icon {
  display: inline-grid;
  flex: 0 0 auto;
  place-items: center;
  padding: 0;
  cursor: pointer;
}

.icon-button {
  width: 31px;
  height: 31px;
  color: #60615d;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
}

.icon-button:hover {
  color: var(--ink);
  border-color: #c5c5bf;
  background: var(--surface);
}

.plain-icon {
  width: 26px;
  height: 26px;
  color: var(--muted);
  border: 0;
  border-radius: 6px;
  background: transparent;
}

.plain-icon:hover {
  color: var(--ink);
  background: #ecece8;
}

.danger-hover:hover {
  color: var(--red);
  background: #fff0ee;
}

.track-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.track-item {
  min-height: 48px;
  display: grid;
  grid-template-columns: 28px 1fr auto;
  align-items: center;
  gap: 8px;
  padding: 6px 7px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--surface);
}

.track-item.locked {
  background: #fbfbf9;
}

.track-item > svg {
  margin-right: 8px;
  color: var(--green);
}

.track-index {
  width: 27px;
  height: 27px;
  display: grid;
  place-items: center;
  color: var(--subtle);
  border-radius: 6px;
  background: #ebebe6;
  font-size: 9px;
  font-weight: 700;
}

.track-item > div:not(.track-actions) {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.track-item strong {
  font-size: 11px;
  line-height: 1.35;
}

.track-item strong em {
  margin-left: 4px;
  color: var(--accent-dark);
  font-size: 8px;
  font-style: normal;
}

.track-item strong em.optional {
  color: var(--muted);
}

.track-item small {
  overflow: hidden;
  margin-top: 2px;
  color: var(--subtle);
  font-size: 9px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.track-item .icon-button {
  width: 28px;
  height: 28px;
}

.asset-heading h2 span {
  display: inline-grid;
  min-width: 18px;
  height: 18px;
  margin-left: 4px;
  place-items: center;
  color: var(--muted);
  border-radius: 5px;
  background: #eeeeea;
  font-size: 9px;
}

.heading-actions {
  display: flex;
  gap: 5px;
}

.search-box {
  height: 34px;
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 7px;
  margin-bottom: 12px;
  padding: 0 9px;
  color: var(--subtle);
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
}

.search-box:focus-within {
  border-color: var(--line);
  background: var(--surface);
}

.search-box input {
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  font-size: 11px;
}

.search-box input:focus,
.search-box input:focus-visible {
  outline: none !important;
  box-shadow: none !important;
}

.search-box input::-webkit-search-cancel-button,
.search-box input::-webkit-search-decoration {
  display: none;
  -webkit-appearance: none;
}

.search-box input::-ms-clear {
  display: none;
}

.search-box button {
  display: grid;
  padding: 2px;
  place-items: center;
  color: var(--muted);
  border: 0;
  background: transparent;
  cursor: pointer;
}

.empty-library {
  min-height: 170px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 22px 12px;
  color: var(--subtle);
  border: 1px dashed var(--line-strong);
  border-radius: 11px;
  background: var(--surface);
  text-align: center;
}

.empty-library > svg {
  margin-bottom: 10px;
  color: #b7b8b2;
}

.empty-library strong {
  color: #62635e;
  font-size: 12px;
}

.empty-library span {
  margin: 4px 0 13px;
  font-size: 9px;
}

.empty-library .button span {
  margin: 0;
  font-size: 11px;
}

.folder-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.folder-card {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--paper);
}

.folder-top {
  min-height: 42px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 6px 5px 4px;
}

.disclosure {
  width: 24px;
  height: 28px;
  display: grid;
  flex: 0 0 auto;
  padding: 0;
  place-items: center;
  color: var(--muted);
  border: 0;
  background: transparent;
  cursor: pointer;
}

.folder-icon {
  width: 27px;
  height: 27px;
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  color: #7d6641;
  border-radius: 7px;
  background: #f7e9c8;
}

.folder-name {
  min-width: 0;
  height: 28px;
  padding: 0 4px;
  border-color: transparent;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
}

.folder-name:hover,
.folder-name:focus {
  border-color: var(--line-strong);
  outline: none;
  background: var(--surface);
}

.count-badge {
  min-width: 19px;
  height: 18px;
  display: grid;
  place-items: center;
  color: var(--muted);
  border-radius: 5px;
  background: #eeeeea;
  font-size: 9px;
  font-weight: 600;
}

.folder-content {
  padding: 0 9px 9px 37px;
}

.constraint-row {
  display: grid;
  grid-template-columns: 1fr 12px 1fr;
  align-items: end;
  margin-bottom: 7px;
  padding: 7px 8px;
  border-radius: 7px;
  background: var(--surface);
}

.constraint-row > i {
  width: 7px;
  height: 1px;
  margin: 0 auto 8px;
  background: var(--line-strong);
}

.constraint-row label {
  color: var(--muted);
  font-size: 8px;
}

.constraint-row span {
  display: flex;
  align-items: center;
  gap: 3px;
  margin-top: 2px;
  color: var(--subtle);
  font-size: 8px;
}

.constraint-row input {
  width: 100%;
  min-width: 0;
  padding: 0;
  color: var(--ink);
  border: 0;
  outline: 0;
  background: transparent;
  font-size: 10px;
  font-weight: 600;
}

.asset-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.asset-row {
  display: grid;
  grid-template-columns: 30px 1fr 24px;
  align-items: center;
  gap: 7px;
  min-height: 38px;
  padding: 4px;
  border-radius: 7px;
}

.asset-row:hover {
  background: var(--surface);
}

.asset-thumb {
  width: 30px;
  height: 30px;
  display: grid;
  overflow: hidden;
  place-items: center;
  color: #a6a7a1;
  border-radius: 6px;
  background: #e7e7e2;
}

.asset-thumb img,
.picker-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.thumbnail-spinner {
  animation: thumbnail-spin 0.8s linear infinite;
}

.draft-create-spinner {
  animation: thumbnail-spin 0.8s linear infinite;
}

.template-generation-backdrop {
  position: fixed;
  z-index: 430;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(28, 28, 26, 0.46);
  backdrop-filter: blur(3px);
}

.template-generation-progress-modal {
  width: min(420px, 100%);
  padding: 20px 22px;
  color: #20201e;
  border: 1px solid rgba(255, 255, 255, 0.8);
  border-radius: 13px;
  background: #fff;
  box-shadow: 0 18px 54px rgba(18, 18, 16, 0.24);
  transition: 180ms ease;
}

.template-generation-progress-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 13px;
}

.template-generation-progress-heading strong {
  font-size: 14px;
}

.template-generation-progress-heading span {
  color: #dc4d2c;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.template-generation-progress-track {
  height: 7px;
  overflow: hidden;
  border-radius: 999px;
  background: #ecece7;
}

.template-generation-progress-track span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #f47a59, #dc4d2c);
  transition: width 180ms ease;
}

.template-generation-progress-modal p {
  margin: 11px 0 0;
  color: #777872;
  font-size: 11px;
}

.template-generation-progress-modal small {
  display: block;
  margin-top: 7px;
  color: #d64a43;
  font-size: 10px;
  overflow-wrap: anywhere;
}

.template-generation-progress-modal > button {
  display: block;
  margin: 15px 0 0 auto;
}

@keyframes thumbnail-spin {
  to {
    transform: rotate(360deg);
  }
}

.asset-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.asset-copy strong {
  overflow: hidden;
  font-size: 10px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-copy small {
  margin-top: 2px;
  color: var(--subtle);
  font-size: 8px;
}

.folder-drop {
  width: 100%;
  min-height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  color: var(--muted);
  border: 1px dashed var(--line-strong);
  border-radius: 7px;
  background: var(--surface);
  cursor: pointer;
  font-size: 9px;
}

.folder-drop:hover {
  color: var(--accent-dark);
  border-color: #e2a08d;
  background: var(--accent-soft);
}

.workspace {
  position: absolute;
  top: 68px;
  right: 0;
  bottom: 0;
  left: 350px;
  overflow: auto;
  padding: 40px 44px;
  background-color: var(--canvas);
  background-image: radial-gradient(#d2d2cc 0.65px, transparent 0.65px);
  background-size: 16px 16px;
  transition: right 240ms cubic-bezier(0.22, 0.75, 0.2, 1);
}

.workspace.empty {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.workspace.empty .workspace-head {
  width: 100%;
  flex: 0 0 auto;
}

.workspace.empty .canvas {
  width: 100%;
  min-height: 0;
  flex: 1 1 auto;
}

.workspace.drawer-active {
  right: 444px;
}

.workspace-head {
  max-width: 1180px;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  margin: 0 auto 24px;
}

.workspace-head h1 {
  font-size: 28px;
  letter-spacing: -0.04em;
}

.workspace-head p {
  margin: 7px 0 0;
  color: var(--muted);
  font-size: 12px;
}

.inline-alert {
  max-width: 1180px;
  min-height: 38px;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: -10px auto 17px;
  padding: 0 12px;
  color: #8d5830;
  border: 1px solid #ecd0ae;
  border-radius: 9px;
  background: #fff7e7;
  font-size: 11px;
}

.canvas {
  max-width: 1180px;
  min-height: calc(100vh - 200px);
  margin: 0 auto;
  padding: 24px;
  border: 1px solid rgba(207, 207, 200, 0.76);
  border-radius: 18px;
  background: rgba(250, 250, 247, 0.86);
  box-shadow: var(--shadow-sm);
}

.canvas.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 28px;
  padding: 55px 24px;
}

.empty-canvas-copy {
  display: flex;
  flex-direction: column;
  align-items: center;
  max-width: 350px;
  text-align: center;
}

.empty-visual {
  position: relative;
  width: 86px;
  height: 58px;
  display: grid;
  margin-bottom: 18px;
  place-items: center;
  color: var(--accent);
  border: 1px solid var(--line-strong);
  border-radius: 12px;
  background: var(--paper);
  box-shadow: 0 10px 25px rgba(32, 32, 30, 0.08);
  transform: rotate(-3deg);
}

.film-line {
  position: absolute;
  inset: 7px;
  border-top: 2px dotted #d7d7d1;
  border-bottom: 2px dotted #d7d7d1;
}

.empty-canvas-copy h2 {
  margin: 3px 0 7px;
  font-size: 21px;
}

.empty-canvas-copy p {
  margin: 0;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.7;
}

.clip-grid {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(205px, 1fr));
  align-content: start;
  gap: 16px;
  container: clip-grid / inline-size;
}

.clip-card {
  position: relative;
  overflow: hidden;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 13px;
  background: var(--paper);
  box-shadow: 0 4px 15px rgba(32, 32, 30, 0.04);
  cursor: pointer;
  transition: 180ms ease;
}

.clip-card:hover {
  border-color: #c7c7c1;
  box-shadow: 0 9px 24px rgba(32, 32, 30, 0.09);
  transform: translateY(-2px);
}

.clip-card.selected {
  border-color: var(--accent);
  box-shadow:
    0 0 0 2px rgba(242, 102, 69, 0.13),
    0 10px 28px rgba(32, 32, 30, 0.1);
}

.clip-preview {
  position: relative;
  aspect-ratio: 1.32;
  display: grid;
  overflow: hidden;
  place-items: center;
  color: #a2a39e;
  background: #e8e8e3;
}

.preview-grid {
  position: absolute;
  inset: 0;
  opacity: 0.65;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.28) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.28) 1px, transparent 1px);
  background-size: 25% 25%;
}

.clip-preview-video {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  cursor: pointer;
  background: #20201e;
  object-fit: cover;
}

.clip-preview-poster {
  position: absolute;
  inset: 0;
  z-index: 2;
  width: 100%;
  height: 100%;
  cursor: pointer;
  object-fit: cover;
  user-select: none;
}

.preview-number {
  position: absolute;
  z-index: 3;
  top: 10px;
  left: 11px;
  color: #71726d;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
}

.preview-content {
  position: relative;
  z-index: 3;
  width: 48px;
  height: 48px;
  display: grid;
  place-items: center;
  padding: 0;
  color: white;
  border: 0;
  border-radius: 50%;
  background: rgba(32, 32, 30, 0.82);
  cursor: pointer;
  transition: opacity 160ms ease, transform 160ms ease;
}

.preview-content:hover {
  transform: scale(1.06);
}

.preview-content.is-playing {
  opacity: 0;
}

.clip-preview:hover .preview-content.is-playing,
.preview-content.is-loading {
  opacity: 1;
}

.preview-content-static {
  cursor: default;
}

.preview-content-static:hover {
  transform: none;
}

.preview-loading-icon {
  animation: preview-spin 0.85s linear infinite;
}

@keyframes preview-spin {
  to {
    transform: rotate(360deg);
  }
}

.preview-placeholder {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  font-size: 9px;
}

.clip-duration {
  position: absolute;
  z-index: 3;
  right: 8px;
  bottom: 8px;
  padding: 3px 6px;
  color: white;
  border-radius: 5px;
  background: rgba(32, 32, 30, 0.74);
  font-size: 8px;
  font-weight: 600;
}

.clip-card-body {
  padding: 12px;
}

.clip-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.clip-title strong {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.clip-title button {
  display: grid;
  flex: 0 0 auto;
  padding: 2px;
  place-items: center;
  color: var(--muted);
  border: 0;
  background: transparent;
  cursor: pointer;
}

.clip-time {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 7px;
  color: var(--subtle);
  font-size: 9px;
}

.clip-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 11px;
}

.clip-tags span {
  height: 22px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 7px;
  color: #5f605b;
  border-radius: 6px;
  background: #f0f0ec;
  font-size: 8px;
  font-weight: 600;
}

.clip-tags span.muted {
  color: #9a6a36;
  background: #fff3dd;
}

.clip-tags span.accent {
  color: var(--accent-dark);
  background: var(--accent-soft);
}

.clip-tags span.material-type.is-variable {
  color: var(--accent-dark);
  background: var(--accent-soft);
}

.clip-tags span.material-type.is-fixed {
  color: #47749e;
  background: #e7f0f7;
}

.selected-corner {
  position: absolute;
  top: 0;
  right: 0;
  width: 27px;
  height: 27px;
  display: grid;
  place-items: center;
  color: white;
  border-radius: 0 0 0 10px;
  background: var(--accent);
}

.add-clip-card {
  min-height: 225px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 20px;
  color: var(--muted);
  border: 1.5px dashed #c6c6c0;
  border-radius: 13px;
  background: rgba(255, 255, 255, 0.58);
  cursor: pointer;
  transition: 180ms ease;
}

.add-clip-card:hover {
  color: var(--accent-dark);
  border-color: var(--accent);
  background: #fff8f5;
  transform: translateY(-2px);
}

.canvas.empty .add-clip-card {
  --empty-card-width: 100%;
  width: 100%;
  max-width: var(--empty-card-width);
  grid-column: 1 / -1;
  justify-self: center;
}

.canvas.empty .add-clip-card:hover {
  transform: translateY(-2px);
}

@container clip-grid (min-width: 426px) {
  .canvas.empty .add-clip-card {
    --empty-card-width: calc((100cqw - 16px) / 2);
  }
}

@container clip-grid (min-width: 647px) {
  .canvas.empty .add-clip-card {
    --empty-card-width: calc((100cqw - 32px) / 3);
  }
}

@container clip-grid (min-width: 868px) {
  .canvas.empty .add-clip-card {
    --empty-card-width: calc((100cqw - 48px) / 4);
  }
}

@container clip-grid (min-width: 1089px) {
  .canvas.empty .add-clip-card {
    --empty-card-width: calc((100cqw - 64px) / 5);
  }
}

.add-clip-card > span {
  width: 45px;
  height: 45px;
  display: grid;
  margin-bottom: 3px;
  place-items: center;
  color: white;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 7px 18px rgba(242, 102, 69, 0.25);
}

.add-clip-card strong {
  color: var(--ink);
  font-size: 12px;
}

.add-clip-card small {
  color: var(--subtle);
  font-size: 8px;
}

.sequence-summary {
  min-width: 0;
  margin-top: 27px;
  padding-top: 18px;
  border-top: 1px solid var(--line);
}

.sequence-summary > div:first-child {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 10px;
  color: var(--muted);
  font-size: 10px;
  font-weight: 600;
}

.sequence-line {
  min-height: 32px;
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
  padding: 3px;
  border-radius: 8px;
  background: #e3e3de;
}

.sequence-line span {
  min-width: 18px;
  min-height: 26px;
  display: grid;
  place-items: center;
  color: #898a84;
  border-radius: 5px;
  background: #f8f8f5;
  cursor: pointer;
  font-size: 8px;
  font-weight: 700;
}

.sequence-line span:hover,
.sequence-line span.active {
  color: white;
  background: var(--accent);
}

.sequence-tracks-scroller {
  margin-top: 12px;
  overflow-x: auto;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: #ecece7;
  scrollbar-width: thin;
  scrollbar-color: #c6c7c0 transparent;
}

.sequence-tracks {
  position: relative;
  min-width: 100%;
  display: grid;
  gap: 5px;
  padding: 12px;
}

.sequence-timeline-playhead {
  position: absolute;
  z-index: 8;
  top: 7px;
  bottom: 12px;
  width: 16px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: ew-resize;
  touch-action: none;
  transform: translateX(-50%);
}

.sequence-timeline-playhead-line {
  position: absolute;
  top: 10px;
  bottom: 0;
  left: 50%;
  width: 2px;
  border-radius: 999px;
  background: #f26645;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.7);
  transform: translateX(-50%);
}

.sequence-timeline-playhead-handle {
  position: absolute;
  z-index: 1;
  top: 0;
  left: 50%;
  width: 12px;
  height: 12px;
  border: 2px solid white;
  border-radius: 50%;
  background: #f26645;
  box-shadow: 0 1px 5px rgba(90, 43, 31, 0.35);
  transform: translateX(-50%);
  transition: transform 140ms ease, box-shadow 140ms ease;
}

.sequence-timeline-playhead:hover .sequence-timeline-playhead-handle,
.sequence-timeline-playhead.is-dragging .sequence-timeline-playhead-handle {
  box-shadow: 0 0 0 4px rgba(242, 102, 69, 0.2);
  transform: translateX(-50%) scale(1.12);
}

.sequence-timeline-playhead.is-playing:not(.is-dragging)
  .sequence-timeline-playhead-handle {
  animation: sequence-playhead-pulse 1.2s ease-in-out infinite;
}

@keyframes sequence-playhead-pulse {
  50% {
    box-shadow: 0 0 0 5px rgba(242, 102, 69, 0.14);
  }
}

.sequence-timeline-ruler-row {
  height: 26px;
  min-width: 0;
  display: grid;
  grid-template-columns: 136px minmax(0, 1fr);
}

.sequence-timeline-ruler-row > span {
  position: sticky;
  z-index: 6;
  left: 0;
  border-right: 1px solid var(--line);
  background: #ecece7;
}

.sequence-timeline-ruler {
  position: relative;
  height: 26px;
  overflow: hidden;
  border-top: 1px solid var(--line);
  border-right: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  background: #f4f4f0;
}

.sequence-timeline-ruler .timeline-ruler-tick {
  position: absolute;
  top: 0;
  width: 1px;
  background: #b9bab4;
  pointer-events: none;
}

.sequence-timeline-ruler .timeline-ruler-tick.is-minor {
  height: 6px;
  background: #d0d1cb;
}

.sequence-timeline-ruler .timeline-ruler-tick.is-major {
  height: 11px;
}

.sequence-timeline-ruler .timeline-ruler-label {
  position: absolute;
  top: 12px;
  color: #74756f;
  font-family: 'JetBrains Mono', monospace;
  font-size: 8px;
  font-weight: 700;
  line-height: 10px;
  white-space: nowrap;
  pointer-events: none;
  transform: translateX(-50%);
}

.sequence-timeline-ruler .timeline-ruler-label.is-start {
  transform: none;
}

.sequence-timeline-ruler .timeline-ruler-label.is-end {
  transform: translateX(-100%);
}

.sequence-track-row {
  height: 34px;
  min-width: 0;
  display: grid;
  grid-template-columns: 136px minmax(0, 1fr);
  overflow: visible;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: #fafaf7;
}

.sequence-track-label {
  position: sticky;
  z-index: 6;
  left: 0;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 9px;
  color: #62635e;
  border-right: 1px solid var(--line);
  background: #fbfbf9;
  font-size: 9px;
  white-space: nowrap;
}

.sequence-track-label > span {
  width: 20px;
  height: 20px;
  display: grid;
  flex: 0 0 20px;
  place-items: center;
  color: var(--accent-dark);
  border-radius: 4px;
  background: var(--accent-soft);
  font-size: 8px;
  font-weight: 800;
}

.sequence-track-label strong {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  font-size: 9px;
  text-overflow: ellipsis;
}

.sequence-audio-play-button {
  width: 20px;
  height: 20px;
  display: grid;
  flex: 0 0 20px;
  place-items: center;
  padding: 0;
  color: #3f7f61;
  border: 1px solid #a9cfbc;
  border-radius: 50%;
  background: #e6f3ec;
  cursor: pointer;
  transition:
    color 160ms ease,
    border-color 160ms ease,
    background 160ms ease,
    transform 160ms ease;
}

.sequence-audio-play-button:hover:not(:disabled) {
  color: white;
  border-color: #3f7f61;
  background: #4e9b75;
  transform: scale(1.08);
}

.sequence-audio-play-button.is-playing {
  color: white;
  border-color: #3f7f61;
  background: #4e9b75;
  box-shadow: 0 0 0 3px rgba(78, 155, 117, 0.16);
}

.sequence-audio-play-button:disabled {
  color: #a4a59f;
  border-color: #d7d8d2;
  background: #f1f1ed;
  cursor: not-allowed;
  opacity: 0.65;
}

.sequence-audio-loading-icon {
  animation: preview-spin 0.85s linear infinite;
}

.sequence-audio-equalizer {
  width: 11px;
  height: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 1.5px;
}

.sequence-audio-equalizer i {
  width: 2px;
  height: 4px;
  border-radius: 2px;
  background: currentColor;
  animation: sequence-audio-wave 0.72s ease-in-out infinite alternate;
}

.sequence-audio-equalizer i:nth-child(2) {
  animation-delay: -0.48s;
}

.sequence-audio-equalizer i:nth-child(3) {
  animation-delay: -0.24s;
}

@keyframes sequence-audio-wave {
  from {
    height: 3px;
  }
  to {
    height: 10px;
  }
}

.sequence-track-lane {
  position: relative;
  min-width: 0;
  overflow: hidden;
  background:
    linear-gradient(90deg, rgba(32, 32, 30, 0.05) 1px, transparent 1px),
    #f1f1ed;
  background-size: 40px 100%;
}

.sequence-track-clip {
  position: absolute;
  top: 3px;
  bottom: 3px;
  min-width: 28px;
  overflow: hidden;
  padding: 0 7px;
  color: #4f504b;
  border-radius: 3px;
  font-size: 8px;
  font-weight: 700;
  line-height: 26px;
  text-align: left;
  text-overflow: ellipsis;
  text-shadow: none;
  white-space: nowrap;
}

button.sequence-track-clip {
  display: flex;
  align-items: center;
  gap: 5px;
  border: 1px solid #e7aa95;
  background: #f9e8e1;
  cursor: pointer;
}

.sequence-track-clip-copy {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sequence-transition-bridge {
  position: absolute;
  z-index: 4;
  top: 3px;
  bottom: 3px;
  min-width: 10px;
  overflow: hidden;
  padding: 0;
  border: 1px solid #9565aa;
  border-radius: 3px;
  background:
    linear-gradient(
        135deg,
        transparent 46%,
        #a978bc 47%,
        #a978bc 53%,
        transparent 54%
      )
      left / 50% 100% no-repeat,
    linear-gradient(
        45deg,
        transparent 46%,
        #a978bc 47%,
        #a978bc 53%,
        transparent 54%
      )
      right / 50% 100% no-repeat,
    #f3e8f7;
  box-shadow: 0 1px 4px rgba(92, 53, 109, 0.2);
  cursor: pointer;
  transform: translateX(-50%);
}

.sequence-transition-bridge > span {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  background: #815294;
  transform: translateX(-50%);
}

.sequence-transition-bridge:hover,
.sequence-transition-bridge.active {
  border-color: #684078;
  background-color: #e8d3ef;
  box-shadow: 0 0 0 2px rgba(149, 101, 170, 0.22);
}

.sequence-track-clip.is-full {
  right: 3px;
  left: 3px;
}

.sequence-track-clip.is-transition {
  border: 1px solid #cfb1dd;
  background: #f1e8f5;
}

.sequence-track-clip.is-fixed-material {
  border: 1px solid #abc6df;
  background: #e7f0f7;
}

.sequence-track-clip.is-variable-material {
  border: 1px solid #e7aa95;
  background: #f9e8e1;
}

.sequence-track-clip.is-audio {
  border: 1px solid #9bcdb5;
  background: #e5f3ec;
}

.sequence-track-clip.is-recording {
  border: 1px solid #ddaebf;
  background: #f6e6ec;
}

.sequence-track-clip.is-recording:not(.is-full) {
  min-width: 0;
}

.sequence-track-clip.is-empty {
  color: #9a9b95;
  border-style: dashed;
  background: #f8f8f5;
  text-shadow: none;
}

button.sequence-track-clip:hover,
button.sequence-track-clip.active {
  z-index: 2;
  color: white;
  border-color: var(--accent-dark);
  background: var(--accent);
  box-shadow: 0 0 0 1px rgba(242, 102, 69, 0.2);
}

.clip-drawer {
  position: absolute;
  z-index: 40;
  top: 80px;
  right: 12px;
  bottom: 12px;
  width: 420px;
  display: grid;
  grid-template-rows: auto 1fr auto;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--paper);
  box-shadow: var(--shadow-lg);
}

.drawer-header {
  min-height: 72px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 15px 18px;
  border-bottom: 1px solid var(--line);
}

.drawer-header h2 {
  max-width: 310px;
  overflow: hidden;
  font-size: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drawer-scroll {
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #d2d2cc transparent;
}

.drawer-section {
  padding: 19px 18px;
  border-bottom: 1px solid var(--line);
}

.drawer-section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 15px;
}

.drawer-section-title.with-action,
.drawer-section-title.with-toggle {
  justify-content: space-between;
}

.drawer-section-title.with-action > div,
.drawer-section-title.with-toggle > div {
  display: flex;
  align-items: center;
  gap: 8px;
}

.drawer-section-title h3 {
  margin: 0;
  font-size: 13px;
}

.drawer-section-title em {
  min-width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  color: var(--muted);
  border-radius: 5px;
  background: #eeeeea;
  font-size: 8px;
  font-style: normal;
}

.step-number,
.modal-section-head > div > span {
  color: var(--accent);
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 0.06em;
}

.field-note {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: -3px 0 0;
  color: var(--subtle);
  font-size: 9px;
}

.mini-button {
  height: 28px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 9px;
  color: var(--accent-dark);
  border: 1px solid #f0c7bb;
  border-radius: 7px;
  background: var(--accent-soft);
  cursor: pointer;
  font-size: 9px;
  font-weight: 600;
}

.area-manager-entry {
  width: 100%;
  min-height: 62px;
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) 16px;
  align-items: center;
  gap: 10px;
  padding: 10px;
  color: var(--muted);
  text-align: left;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  cursor: pointer;
}

.area-manager-entry:hover:not(:disabled) {
  color: var(--accent-dark);
  border-color: #e3a18e;
  background: var(--accent-soft);
}

.area-manager-entry:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.area-manager-entry > span {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.area-manager-entry strong {
  color: var(--ink);
  font-size: 10px;
}

.area-manager-entry small {
  color: var(--subtle);
  font-size: 8px;
}

.area-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.area-item {
  min-height: 51px;
  display: grid;
  grid-template-columns: 30px 1fr auto 25px 15px;
  align-items: center;
  gap: 9px;
  padding: 6px 9px 6px 6px;
  text-align: left;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--surface);
  cursor: pointer;
}

.area-delete:hover {
  color: var(--red);
  background: #fff0ee;
}

.area-item:hover {
  border-color: #c9c9c3;
  background: var(--paper);
}

.area-item.active {
  border-color: #e3a18e;
  background: var(--accent-soft);
  box-shadow: inset 3px 0 var(--accent);
}

.area-index {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  color: #777872;
  border-radius: 7px;
  background: #e7e7e2;
  font-size: 8px;
  font-weight: 700;
}

.area-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.area-main strong {
  overflow: hidden;
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.area-main small {
  margin-top: 3px;
  color: var(--subtle);
  font-size: 8px;
}

.area-state {
  padding: 3px 5px;
  color: var(--green);
  border-radius: 4px;
  background: #eaf7f0;
  font-size: 7px;
  font-weight: 600;
}

.area-state.empty {
  color: #a06f35;
  background: #fff2dc;
}

.empty-block {
  width: 100%;
  min-height: 95px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  color: var(--subtle);
  border: 1px dashed var(--line-strong);
  border-radius: 10px;
  background: var(--surface);
  cursor: pointer;
}

.empty-block:hover {
  color: var(--accent-dark);
  border-color: #e3a18e;
  background: var(--accent-soft);
}

.empty-block strong {
  color: #5b5c57;
  font-size: 10px;
}

.empty-block span {
  font-size: 8px;
}

.empty-block.compact {
  min-height: 78px;
}

.switch {
  position: relative;
  display: block;
  width: 34px;
  height: 20px;
}

.switch input {
  position: absolute;
  opacity: 0;
}

.switch span {
  position: absolute;
  inset: 0;
  border-radius: 10px;
  background: #d9d9d3;
  cursor: pointer;
  transition: 160ms ease;
}

.switch span::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: white;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15);
  transition: 160ms ease;
}

.switch input:checked + span {
  background: var(--accent);
}

.switch input:checked + span::after {
  transform: translateX(14px);
}

.transition-panel {
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

.disabled-hint {
  margin: 0;
  color: var(--subtle);
  font-size: 9px;
}

.subtitle-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.subtitle-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 28px;
  align-items: center;
  gap: 3px;
  overflow: hidden;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
}

.subtitle-row {
  min-width: 0;
  min-height: 43px;
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 3px;
  text-align: left;
  border: 0;
  border-radius: 7px;
  background: transparent;
  cursor: pointer;
}

.subtitle-row:hover {
  background: var(--paper);
}

.subtitle-row-index {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  color: var(--accent-dark);
  border-radius: 7px;
  background: var(--accent-soft);
}

.subtitle-row-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.subtitle-row-main strong,
.subtitle-row-main small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subtitle-row-main strong {
  font-size: 10px;
}

.subtitle-row-main small {
  margin-top: 3px;
  color: var(--subtle);
  font-size: 7px;
}

.subtitle-row > svg {
  color: var(--subtle);
}

.subtitle-head {
  min-height: 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 7px;
}

.subtitle-head > button:first-child {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px;
  border: 0;
  background: transparent;
  cursor: pointer;
}

.subtitle-head strong {
  font-size: 10px;
}

.subtitle-head span {
  padding: 2px 5px;
  color: var(--muted);
  border-radius: 4px;
  background: #e7e7e2;
  font-size: 7px;
}

.subtitle-body {
  padding: 11px;
  border-top: 1px solid var(--line);
  background: var(--paper);
}

.segmented {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 3px;
  margin-bottom: 12px;
  padding: 3px;
  border-radius: 8px;
  background: #ecece7;
}

.segmented.three {
  grid-template-columns: repeat(3, 1fr);
  margin: 0;
}

.clip-material-segmented {
  margin-bottom: 0;
}

.segmented button {
  height: 29px;
  padding: 0 7px;
  color: var(--muted);
  border: 0;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
  font-size: 9px;
  font-weight: 600;
}

.segmented button.active {
  color: var(--ink);
  background: var(--paper);
  box-shadow: 0 1px 5px rgba(32, 32, 30, 0.08);
}

.segmented button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.clip-material-segmented button.active:disabled {
  opacity: 1;
}

.color-input {
  height: 36px;
  display: grid;
  grid-template-columns: 31px 1fr;
  overflow: hidden;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--paper);
}

.color-input input[type='color'] {
  width: 31px;
  height: 36px;
  padding: 4px;
  border: 0;
  border-right: 1px solid var(--line);
  border-radius: 0;
}

.color-input input[type='text'] {
  height: 34px;
  border: 0;
  border-radius: 0;
}

.area-modal.subtitle-modal {
  width: min(1100px, 100%);
  grid-template-rows: auto minmax(0, 1fr) auto;
}

.area-modal.recording-clip-modal {
  width: min(520px, 100%);
  grid-template-rows: auto minmax(0, 1fr) auto;
}

.recording-clip-modal-body {
  display: grid;
  gap: 16px;
}

.modal-body.subtitle-modal-body {
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(300px, 340px);
  grid-template-rows: auto minmax(0, 1fr);
  align-items: start;
  gap: 12px 14px;
  overflow: hidden;
  padding: 14px 16px;
}

.subtitle-modal-body > .subtitle-dialog-manager {
  grid-column: 1;
  grid-row: 1;
  margin: 0;
}

.subtitle-dialog-list {
  max-height: 142px;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
}

.subtitle-dialog-item {
  grid-template-columns: 30px minmax(0, 1fr) auto 25px 15px;
}

.subtitle-dialog-list-empty,
.subtitle-editor-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--subtle);
  border: 1px dashed var(--line-strong);
  border-radius: 8px;
  background: var(--surface);
  font-size: 9px;
}

.subtitle-dialog-list-empty {
  min-height: 48px;
}

.subtitle-editor-empty {
  grid-column: 2;
  grid-row: 1 / span 2;
  min-height: 96px;
  align-self: stretch;
  flex-direction: column;
  gap: 5px;
}

.subtitle-editor-empty strong {
  color: var(--ink);
  font-size: 11px;
}

.subtitle-editor-empty span {
  font-size: 8px;
}

.subtitle-settings-grid {
  grid-column: 2;
  grid-row: 1 / span 2;
  align-self: stretch;
  align-content: start;
  display: grid;
  grid-template-columns: 1fr;
  gap: 10px;
  min-height: 0;
  overflow-y: auto;
  padding-left: 14px;
  border-left: 1px solid var(--line);
  scrollbar-width: thin;
}

.subtitle-modal-body > .subtitle-preview-section {
  grid-column: 1;
  grid-row: 2;
  min-height: 0;
  margin-top: 0;
}

.subtitle-screen-preview {
  container-type: inline-size;
}

.subtitle-preview-text {
  position: absolute;
  z-index: 2;
  width: max-content;
  max-width: 100%;
  max-height: 100%;
  box-sizing: border-box;
  padding: 3px 6px;
  line-height: 1.25;
  font-weight: 600;
  text-align: center;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  border: 1px dashed transparent;
  border-radius: 4px;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
  transform: translate(-50%, -50%);
  cursor: grab;
  user-select: none;
  touch-action: none;
  will-change: left, top;
}

.subtitle-preview-text.vertical {
  width: auto;
  height: max-content;
  writing-mode: vertical-rl;
  text-orientation: upright;
}

.subtitle-preview-readonly {
  z-index: 1;
  opacity: 0.72;
  cursor: pointer;
}

.subtitle-preview-active {
  z-index: 3;
}

.subtitle-preview-text:hover {
  border-color: rgba(255, 255, 255, 0.5);
  background: rgba(0, 0, 0, 0.18);
}

.subtitle-preview-text:active {
  cursor: grabbing;
}

.subtitle-preview-text.placeholder {
  opacity: 0.55;
  font-style: italic;
}

.drawer-footer {
  min-height: 63px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
  background: #fbfbf9;
}

.drawer-move {
  display: flex;
  gap: 4px;
}

.drawer-move button {
  height: 31px;
  padding: 0 10px;
  color: var(--muted);
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--paper);
  cursor: pointer;
  font-size: 9px;
}

.drawer-move button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.modal-backdrop {
  position: fixed;
  z-index: 400;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 28px;
  color: #20201e;
  background: rgba(28, 28, 26, 0.46);
  backdrop-filter: blur(3px);
  font-family: 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
  --ink: #20201e;
  --muted: #777872;
  --subtle: #a2a39d;
  --line: #e3e3de;
  --line-strong: #d5d5cf;
  --paper: #ffffff;
  --surface: #f8f8f5;
  --canvas: #efefeb;
  --accent: #f26645;
  --accent-dark: #dc4d2c;
  --accent-soft: #fff0eb;
  --yellow: #f0bb4c;
  --green: #319b68;
  --red: #d64a43;
  --shadow-sm: 0 4px 16px rgba(32, 32, 30, 0.06);
  --shadow-lg: 0 22px 70px rgba(32, 32, 30, 0.18);
}

.area-modal {
  width: min(1320px, 100%);
  max-height: min(820px, calc(100vh - 56px));
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr) auto auto;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.8);
  border-radius: 17px;
  background: var(--paper);
  box-shadow: 0 28px 90px rgba(18, 18, 16, 0.3);
}

.modal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding: 20px 22px 17px;
  border-bottom: 1px solid var(--line);
}

.modal-header h2 {
  font-size: 20px;
  letter-spacing: -0.02em;
}

.modal-header p {
  margin: 5px 0 0;
  color: var(--muted);
  font-size: 10px;
}

.area-track-upload {
  min-width: 0;
  min-height: 58px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 9px 22px;
  background: #fbfbf9;
}

.area-track-upload.is-filled {
  background: #fef1eb;
}

.area-track-upload-required {
  border-bottom: 1px solid var(--line);
  background: linear-gradient(90deg, var(--accent-soft), #fbfbf9 48%);
}

.area-track-upload-optional {
  border-top: 1px solid var(--line);
}

.area-track-upload-copy {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
}

.area-track-upload-copy > div {
  min-width: 0;
}

.area-track-upload-icon {
  width: 32px;
  height: 32px;
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  color: var(--accent-dark);
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
}

.area-track-upload-copy strong {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
}

.area-track-upload-copy strong em {
  color: var(--accent-dark);
  font-size: 8px;
  font-style: normal;
}

.area-track-upload-copy strong em.optional {
  color: var(--muted);
}

.area-track-upload-copy div > span {
  display: block;
  overflow: hidden;
  max-width: 520px;
  margin-top: 2px;
  color: var(--subtle);
  font-size: 9px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.area-track-upload-button {
  min-height: 31px;
  padding: 6px 10px;
  font-size: 10px;
  white-space: nowrap;
}

.modal-body {
  overflow-y: auto;
  padding: 20px 22px;
  scrollbar-width: thin;
  scrollbar-color: #d2d2cc transparent;
}

.area-modal-body {
  min-height: 0;
  overflow: hidden;
  padding: 0;
}

.area-editor-layout {
  height: 100%;
  min-height: 0;
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
}

.area-asset-pane {
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: 50px minmax(0, 1fr);
  border-right: 1px solid var(--line);
  background: var(--surface);
}

.asset-folder-tabs {
  min-width: 0;
  overflow-y: auto;
  padding: 9px 0;
  border-right: 1px solid var(--line);
  background: #eeeeea;
  scrollbar-width: thin;
}

.asset-folder-tab {
  width: 100%;
  min-height: 27px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 2px;
  padding: 4px 4px 4px 7px;
  color: var(--muted);
  text-align: left;
  border: 0;
  border-radius: 0 6px 6px 0;
  background: transparent;
  cursor: pointer;
}

.asset-folder-tab + .asset-folder-tab {
  margin-top: 2px;
}

.asset-folder-tab:hover {
  color: var(--ink);
  background: rgba(255, 255, 255, 0.55);
}

.asset-folder-tab.active {
  color: var(--accent-dark);
  background: var(--paper);
  box-shadow:
    inset 3px 0 var(--accent),
    1px 0 var(--paper);
}

.asset-folder-tab span {
  min-width: 0;
  overflow: hidden;
  font-size: 9px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-folder-tab small {
  min-width: 13px;
  height: 13px;
  display: grid;
  place-items: center;
  color: inherit;
  border-radius: 4px;
  background: rgba(32, 32, 30, 0.06);
  font-size: 6px;
}

.asset-picker-panel {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 14px 9px;
}

.asset-picker-panel .modal-section-head {
  flex: 0 0 auto;
}

.area-main-pane {
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 320px);
  grid-template-rows: auto minmax(0, 1fr);
  align-items: start;
  gap: 10px 12px;
  overflow-y: auto;
  overflow-anchor: none;
  padding: 14px 16px;
  scrollbar-width: thin;
  scrollbar-color: #d2d2cc transparent;
}

.area-dialog-manager {
  grid-column: 1 / -1;
  grid-row: 1;
  margin-bottom: 8px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: #fbfbf9;
}

.area-dialog-manager-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.area-dialog-manager-head > div {
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 7px;
}

.area-dialog-manager-head strong {
  font-size: 11px;
}

.area-dialog-manager-head small {
  color: var(--subtle);
  font-size: 8px;
}

.area-dialog-list .area-item {
  min-height: 43px;
  gap: 7px;
  padding: 4px 7px 4px 4px;
  background: var(--paper);
}

.area-dialog-list {
  gap: 4px;
}

.area-dialog-list .area-index {
  width: 27px;
  height: 27px;
}

.area-dialog-list .area-item.active {
  background: var(--accent-soft);
}

.modal-section {
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
}

.modal-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 13px;
}

.modal-section-head > div {
  display: flex;
  align-items: center;
  gap: 8px;
}

.modal-section-head h3 {
  margin: 0;
  font-size: 12px;
}

.modal-section-head small {
  color: var(--subtle);
  font-size: 8px;
}

.modal-section-toggle {
  width: 100%;
  padding: 0;
  color: inherit;
  text-align: left;
  border: 0;
  background: transparent;
  cursor: pointer;
}

.modal-section-toggle:hover h3 {
  color: var(--accent);
}

.modal-section-toggle > svg,
.modal-section-toggle-meta > svg {
  flex: 0 0 auto;
  color: var(--subtle);
}

.modal-section-toggle-meta {
  display: flex;
  align-items: center;
  gap: 7px;
}

.modal-section-collapse {
  display: grid;
  grid-template-rows: 1fr;
}

.modal-section-collapse-inner {
  min-height: 0;
  overflow: hidden;
}

.asset-picker {
  max-height: 175px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  overflow-y: auto;
  padding-right: 3px;
  scrollbar-width: thin;
}

.asset-picker-panel .asset-picker {
  min-height: 0;
  max-height: none;
  flex: 1 1 0;
  grid-auto-rows: max-content;
  align-content: start;
  overscroll-behavior: contain;
}

.asset-picker > button {
  min-width: 0;
  height: max-content;
  align-self: start;
  overflow: hidden;
  padding: 5px;
  text-align: left;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--paper);
  cursor: pointer;
}

.asset-picker > button[draggable='true'] {
  cursor: grab;
}

.asset-picker > button[draggable='true']:active {
  cursor: grabbing;
}

.asset-picker > button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.asset-picker > button:hover,
.asset-picker > button.selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(242, 102, 69, 0.1);
}

.picker-thumb {
  position: relative;
  aspect-ratio: 1.7;
  display: grid;
  overflow: hidden;
  place-items: center;
  margin-bottom: 6px;
  color: #a4a59f;
  border-radius: 6px;
  background: #e7e7e2;
}

.picker-thumb > span {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  color: white;
  border-radius: 50%;
  background: var(--accent);
}

.asset-picker strong,
.asset-picker small {
  display: block;
  overflow: hidden;
  padding: 0 2px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-picker strong {
  font-size: 9px;
}

.asset-picker small {
  margin-top: 2px;
  color: var(--subtle);
  font-size: 7px;
}

.no-assets {
  min-height: 75px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 11px;
  color: var(--subtle);
  border: 1px dashed var(--line-strong);
  border-radius: 9px;
}

.no-assets > div {
  display: flex;
  flex-direction: column;
}

.no-assets strong {
  color: #5c5d58;
  font-size: 10px;
}

.no-assets span {
  margin-top: 3px;
  font-size: 8px;
}

.asset-picker-panel .no-assets {
  min-height: 0;
  flex: 1;
  flex-direction: column;
  padding: 14px 8px;
  text-align: center;
}

.asset-picker-panel .no-assets > div {
  align-items: center;
}

.modal-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  align-items: start;
  gap: 12px;
  margin-top: 12px;
}

.area-main-pane .modal-columns {
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  margin-top: 0;
}

.area-main-pane.has-area-draft .area-dialog-manager {
  grid-column: 1;
}

.area-settings-stack {
  display: contents;
}

.area-settings-stack > .canvas-preview-section {
  grid-column: 1;
  grid-row: 2;
  margin-top: 0;
}

.area-settings-stack > .modal-columns {
  grid-column: 2;
  grid-row: 1 / span 2;
  align-self: start;
  padding-left: 9px;
  border-left: 1px solid var(--line);
}

.area-main-pane .modal-section {
  padding: 8px;
  border-radius: 8px;
}

.area-main-pane .modal-section.bound {
  background: #f2f2ee;
}

.beauty-modal-section {
  grid-column: 1 / -1;
}

.area-beauty-settings {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.area-beauty-settings:disabled {
  opacity: 0.62;
}

.area-beauty-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--subtle);
  font-size: 9px;
}

.area-beauty-reset {
  height: 23px;
  padding: 0 7px;
  flex: 0 0 auto;
  color: var(--accent-dark);
  border: 1px solid #f1c5b6;
  border-radius: 6px;
  background: #fff7f3;
  cursor: pointer;
  font-size: 9px;
  font-weight: 700;
}

.area-beauty-reset:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.area-inspector-choice-row {
  min-height: 36px;
  display: grid;
  grid-template-columns: 62px minmax(0, 1fr);
  align-items: center;
  gap: 7px;
  padding: 4px 2px;
  border-bottom: 1px solid var(--line);
}

.area-inspector-choice-row > span,
.area-inspector-label,
.area-beauty-skin-head > span,
.area-beauty-switches > label > span:first-child {
  color: #5e5f59;
  font-size: 9px;
  font-weight: 600;
  white-space: nowrap;
}

.area-inspector-controls {
  display: grid;
}

.area-inspector-row,
.area-beauty-control {
  min-width: 0;
  min-height: 35px;
  display: grid;
  grid-template-columns: 62px minmax(60px, 1fr) 58px;
  align-items: center;
  gap: 7px;
  padding: 4px 2px;
  border-bottom: 1px solid var(--line);
}

.area-inspector-controls > .area-inspector-row:last-child {
  border-bottom: 0;
}

.transition-duration-control {
  grid-template-columns: 62px minmax(60px, 1fr) 72px;
}

.area-inspector-pair-row {
  grid-template-columns: 62px minmax(0, 1fr);
}

.area-inspector-pair {
  min-width: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.area-inspector-spacer {
  min-width: 0;
}

.area-inspector-value {
  min-width: 0;
  height: 25px;
  display: flex;
  align-items: center;
  overflow: hidden;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--paper);
}

.area-inspector-value:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.area-inspector-value input {
  width: 100%;
  min-width: 0;
  height: 23px;
  padding: 0 5px;
  color: var(--ink);
  border: 0;
  outline: 0;
  background: transparent;
  font-size: 9px;
  text-align: center;
}

.area-inspector-value small {
  padding-right: 5px;
  color: var(--subtle);
  font-size: 8px;
}

.area-inspector-value.has-prefix small {
  padding-right: 0;
  padding-left: 5px;
  color: var(--accent-dark);
  font-weight: 700;
}

.area-inspector-range {
  width: 100%;
  height: 18px;
  margin: 0;
  padding: 0;
  border: 0;
  outline: 0;
  appearance: none;
  background: transparent;
  cursor: pointer;
}

.area-inspector-range::-webkit-slider-runnable-track {
  height: 3px;
  border-radius: 999px;
  background: var(--line-strong);
}

.area-inspector-range::-webkit-slider-thumb {
  width: 11px;
  height: 11px;
  margin-top: -4px;
  border: 2px solid white;
  border-radius: 50%;
  appearance: none;
  background: var(--accent);
  box-shadow: 0 1px 4px rgba(220, 77, 44, 0.28);
}

.area-inspector-range:focus-visible::-webkit-slider-thumb {
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.area-inspector-range:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.area-beauty-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  border-top: 1px solid var(--line);
}

.area-beauty-control {
  grid-template-columns: 62px minmax(60px, 1fr) 58px;
}

.area-beauty-control.is-select {
  grid-template-columns: 62px minmax(0, 1fr);
}

.area-beauty-control select {
  width: 100%;
  height: 25px;
  padding: 0 8px;
  color: var(--ink);
  border: 1px solid var(--line-strong);
  outline: none;
  border-radius: 6px;
  background: var(--paper);
  font-size: 9px;
}

.area-beauty-control select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.area-beauty-skin {
  min-width: 0;
  border-bottom: 1px solid var(--line);
}

.area-beauty-skin-head {
  display: flex;
  min-height: 35px;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 2px;
}

.area-skin-tone-options {
  display: flex;
  align-items: center;
  gap: 8px;
}

.area-skin-tone-option {
  position: relative;
  width: 21px;
  height: 21px;
  padding: 0;
  border: 2px solid var(--paper);
  border-radius: 50%;
  outline: 1px solid var(--line-strong);
  background: var(--swatch-color);
  cursor: pointer;
}

.area-skin-tone-option:hover,
.area-skin-tone-option.active {
  outline-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.area-skin-tone-option.off {
  background: var(--surface);
}

.area-skin-tone-option.off::after {
  position: absolute;
  top: 8px;
  left: 3px;
  width: 14px;
  height: 1px;
  background: var(--subtle);
  content: '';
  transform: rotate(45deg);
}

.area-skin-adjustments {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  border-top: 1px solid var(--line);
}

.area-skin-adjustments .area-beauty-control {
  padding: 4px 2px;
  border: 0;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
}

.area-skin-adjustments .area-beauty-control:last-child {
  border-bottom: 0;
}

.area-beauty-switches {
  display: grid;
  align-content: center;
}

.area-beauty-switches > label {
  display: flex;
  min-height: 35px;
  align-items: center;
  justify-content: space-between;
  gap: 7px;
  padding: 4px 2px;
  border-bottom: 1px solid var(--line);
}

.area-beauty-switches > label:last-child {
  border-bottom: 0;
}

.area-main-pane .modal-section.bound input:disabled,
.area-main-pane .modal-section.bound button:disabled {
  opacity: 0.62;
  cursor: not-allowed;
}

.area-main-pane .segmented button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.area-main-pane .modal-section-head {
  margin-bottom: 6px;
}

.area-main-pane .modal-section-toggle {
  padding: 6px 8px;
  color: #3f3f3a;
  border: 1px solid #ffd6c8;
  border-radius: 7px;
  background: var(--accent-soft);
  transition:
    background-color 160ms ease,
    border-color 160ms ease;
}

.area-main-pane .modal-section-toggle:hover {
  border-color: #f8b9a4;
  background: #ffe4da;
}

.area-main-pane .modal-section-toggle > svg,
.area-main-pane .modal-section-toggle-meta > svg {
  color: var(--accent);
}

.area-main-pane .modal-section-toggle[aria-expanded='false'] {
  margin-bottom: 0;
}

.area-main-pane .field {
  margin-bottom: 8px;
}

.area-main-pane .field label {
  margin-bottom: 4px;
}

.area-main-pane .field input,
.area-main-pane .field select {
  height: 32px;
}

.area-main-pane .field-grid,
.area-main-pane .position-grid {
  gap: 7px;
}

.area-main-pane .area-opacity-field {
  margin-top: 2px;
}

.area-editor-empty {
  grid-column: 1 / -1;
  min-height: 280px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  color: var(--subtle);
  border: 1px dashed var(--line-strong);
  border-radius: 10px;
  background: var(--surface);
  text-align: center;
}

.area-editor-empty strong {
  color: var(--ink);
  font-size: 11px;
}

.area-editor-empty span {
  font-size: 9px;
}

.position-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.canvas-preview-section {
  display: block;
  margin-top: 12px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: #292926;
}

.area-main-pane .modal-section-toggle h3 {
  font-size: 11px;
}

.screen-preview {
  position: relative;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  touch-action: none;
  border-radius: 6px;
  background-color: #171715;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.05) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.05) 1px, transparent 1px);
  background-size: 25% 25%;
}

.screen-preview.asset-drag-over {
  box-shadow: inset 0 0 0 2px var(--accent);
}

.screen-preview.asset-drag-over::after {
  content: '松开以创建画面区域';
  position: absolute;
  z-index: 10;
  inset: 8px;
  display: grid;
  place-items: center;
  pointer-events: none;
  color: white;
  border: 1px dashed rgba(255, 255, 255, 0.8);
  border-radius: 5px;
  background: rgba(242, 102, 69, 0.36);
  font-size: 10px;
  font-weight: 600;
}

.screen-safe {
  position: absolute;
  inset: 10%;
  border: 1px dashed rgba(255, 255, 255, 0.16);
}

.area-rect {
  position: absolute;
  display: grid;
  place-items: center;
  color: white;
  border: 1px solid var(--accent);
  background: rgba(242, 102, 69, 0.28);
  box-shadow: 0 0 0 1px rgba(242, 102, 69, 0.2);
  cursor: move;
  user-select: none;
  touch-action: none;
}

.area-preview-image {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  object-fit: cover;
  user-select: none;
}

.area-rect-active .area-preview-image {
  opacity: 0.92;
}

.area-rect-readonly .area-preview-image {
  opacity: 0.68;
  filter: saturate(0.72);
}

.area-rect-active {
  z-index: 2;
  will-change: left, top, width, height;
}

.area-rect-active.bound {
  cursor: default;
}

.area-rect.triptych {
  background: #11110f;
}

.area-rect-active:hover {
  background: rgba(242, 102, 69, 0.36);
}

.area-rect-readonly {
  z-index: 1;
  color: #d8dbe1;
  border-color: #89919f;
  border-style: dashed;
  background: rgba(137, 145, 159, 0.16);
  box-shadow: none;
  cursor: pointer;
}

.area-rect-readonly .area-size-label {
  color: #d8dbe1;
  background: rgba(52, 56, 63, 0.78);
}

.area-size-label {
  position: relative;
  z-index: 1;
  pointer-events: none;
  padding: 2px 4px;
  border-radius: 3px;
  background: rgba(32, 32, 30, 0.65);
  font-size: 7px;
  white-space: nowrap;
}

.area-resize-handle {
  position: absolute;
  z-index: 2;
  width: 10px;
  height: 10px;
  padding: 0;
  border: 1px solid white;
  border-radius: 2px;
  background: var(--accent);
  touch-action: none;
}

.area-resize-handle.handle-nw {
  top: -1px;
  left: -1px;
  cursor: nwse-resize;
}

.area-resize-handle.handle-ne {
  top: -1px;
  right: -1px;
  cursor: nesw-resize;
}

.area-resize-handle.handle-sw {
  bottom: -1px;
  left: -1px;
  cursor: nesw-resize;
}

.area-resize-handle.handle-se {
  right: -1px;
  bottom: -1px;
  cursor: nwse-resize;
}

.area-context-menu {
  position: fixed;
  z-index: 140;
  width: 136px;
  padding: 5px;
  color: var(--ink);
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
  box-shadow: 0 12px 36px rgba(24, 24, 22, 0.2);
  font-size: 10px;
}

.area-context-item {
  position: relative;
  min-height: 30px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 8px;
  border-radius: 5px;
  cursor: default;
}

.area-context-item:hover {
  color: var(--accent-dark);
  background: var(--accent-soft);
}

.area-context-action {
  width: 100%;
  color: inherit;
  text-align: left;
  border: 0;
  background: transparent;
  font: inherit;
  cursor: pointer;
}

.area-context-action:disabled {
  color: #b9bab5;
  cursor: not-allowed;
  background: transparent;
}

.area-context-submenu {
  position: absolute;
  top: -5px;
  left: 100%;
  width: 116px;
  display: none;
  padding: 5px;
  color: var(--ink);
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
  box-shadow: 0 12px 36px rgba(24, 24, 22, 0.2);
}

.area-context-item.has-submenu:hover .area-context-submenu {
  display: block;
}

.area-context-submenu button {
  width: 100%;
  height: 29px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 8px;
  color: inherit;
  text-align: left;
  border: 0;
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
  font-size: 10px;
}

.area-context-submenu button:hover:not(:disabled) {
  color: var(--accent-dark);
  background: var(--accent-soft);
}

.area-context-submenu button:disabled {
  color: #b9bab5;
  cursor: not-allowed;
}

.modal-footer {
  min-height: 65px;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  padding: 12px 22px;
  border-top: 1px solid var(--line);
  background: #fbfbf9;
}

.auto-save-note {
  margin-right: auto;
  color: var(--subtle);
  font-size: 9px;
}

.confirm-backdrop {
  z-index: 420;
}

.confirm-modal {
  width: min(380px, 100%);
  padding: 25px;
  border-radius: 15px;
  background: var(--paper);
  box-shadow: var(--shadow-lg);
  text-align: center;
}

.confirm-icon {
  width: 46px;
  height: 46px;
  display: grid;
  margin: 0 auto 13px;
  place-items: center;
  color: var(--red);
  border-radius: 50%;
  background: #fff0ee;
}

.confirm-modal h3 {
  margin: 0;
  font-size: 16px;
}

.confirm-modal p {
  margin: 9px 0 20px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.65;
}

.confirm-modal > div:last-child {
  display: flex;
  justify-content: center;
  gap: 8px;
}

.toast {
  position: fixed;
  z-index: 450;
  top: 82px;
  left: 50%;
  min-height: 42px;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(440px, calc(100vw - 32px));
  padding: 0 14px;
  color: white;
  border-radius: 10px;
  background: #30312e;
  box-shadow: 0 10px 30px rgba(32, 32, 30, 0.2);
  font-size: 11px;
  transform: translateX(-50%);
}

.toast.success svg {
  color: #63d39b;
}

.toast.warning svg {
  color: #f2c25c;
}

.toast.error {
  background: #762f2a;
}

.drawer-enter-active,
.drawer-leave-active {
  transition: 240ms cubic-bezier(0.22, 0.75, 0.2, 1);
}

.drawer-enter-from,
.drawer-leave-to {
  opacity: 0;
  transform: translateX(35px);
}

.modal-enter-active,
.modal-leave-active,
.toast-enter-active,
.toast-leave-active {
  transition: 180ms ease;
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-from .area-modal,
.modal-enter-from .confirm-modal,
.modal-enter-from .template-generation-progress-modal,
.modal-leave-to .area-modal,
.modal-leave-to .confirm-modal,
.modal-leave-to .template-generation-progress-modal {
  transform: translateY(10px) scale(0.985);
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, -8px);
}

@media (max-width: 1180px) {
  .workspace.drawer-active {
    right: 0;
  }

  .clip-drawer {
    width: 410px;
    background: rgba(255, 255, 255, 0.98);
  }

  .workspace {
    padding-right: 30px;
    padding-left: 30px;
  }
}

@media (max-width: 860px) {
  .app-shell {
    overflow: auto;
  }

  .topbar {
    grid-template-columns: 1fr auto;
  }

  .brand {
    border-right: 0;
  }

  .topbar-center {
    display: none;
  }

  .sidebar {
    position: relative;
    top: 68px;
    width: 100%;
    max-height: none;
    overflow: visible;
    border-right: 0;
  }

  .workspace {
    position: relative;
    top: 68px;
    left: 0;
    min-height: 700px;
    overflow: visible;
  }

  .workspace.empty {
    overflow: visible;
  }

  .clip-drawer {
    top: 78px;
    right: 8px;
    bottom: 8px;
    width: min(420px, calc(100vw - 16px));
  }
}

@media (max-width: 760px) {
  .modal-body.subtitle-modal-body {
    display: grid;
    grid-template-columns: 1fr;
    grid-template-rows: auto auto auto;
    overflow-y: auto;
  }

  .subtitle-modal-body > .subtitle-dialog-manager,
  .subtitle-modal-body > .subtitle-preview-section,
  .subtitle-settings-grid,
  .subtitle-editor-empty {
    grid-column: 1;
  }

  .subtitle-modal-body > .subtitle-dialog-manager {
    grid-row: 1;
  }

  .subtitle-modal-body > .subtitle-preview-section {
    grid-row: 2;
  }

  .subtitle-settings-grid {
    grid-row: 3;
    grid-template-columns: 1fr;
    overflow: visible;
    padding-top: 12px;
    padding-left: 0;
    border-top: 1px solid var(--line);
    border-left: 0;
  }

  .subtitle-editor-empty {
    grid-row: 3;
  }

  .area-editor-layout {
    display: grid;
    grid-template-columns: 1fr;
    overflow-y: auto;
  }

  .area-asset-pane {
    min-height: 300px;
    max-height: 340px;
    grid-template-columns: 52px minmax(0, 1fr);
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }

  .asset-folder-tabs {
    padding: 7px 0;
  }

  .asset-picker-panel {
    padding: 14px 12px;
  }

  .area-main-pane {
    min-height: auto;
    display: block;
    overflow: visible;
    padding: 18px;
  }

  .area-settings-stack {
    display: flex;
    flex-direction: column;
  }

  .area-settings-stack > .canvas-preview-section {
    order: 1;
  }

  .area-settings-stack > .modal-columns {
    order: 2;
    margin-top: 8px;
    padding-left: 0;
    border-left: 0;
  }
}

@media (max-width: 620px) {
  .topbar {
    height: 62px;
  }

  .brand {
    padding: 0 12px;
  }

  .brand > div:last-child span {
    display: none;
  }

  .topbar-actions {
    gap: 5px;
    padding-right: 8px;
  }

  .topbar-actions .button {
    min-height: 34px;
    padding: 0 9px;
    font-size: 10px;
  }

  .sidebar,
  .workspace {
    top: 62px;
  }

  .workspace {
    padding: 27px 14px;
  }

  .workspace-head {
    align-items: flex-start;
  }

  .canvas {
    padding: 14px;
  }

  .clip-grid {
    grid-template-columns: 1fr;
  }

  .canvas.empty .add-clip-card {
    max-width: 100%;
  }

  .clip-card,
  .add-clip-card {
    min-height: 0;
  }

  .modal-backdrop {
    padding: 8px;
  }

  .area-modal {
    max-height: calc(100vh - 16px);
  }

  .modal-columns {
    grid-template-columns: 1fr;
  }

  .asset-picker {
    grid-template-columns: repeat(2, 1fr);
  }

  .canvas-preview-section {
    grid-template-columns: 1fr;
  }
}

.special-subsegment-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}

.special-subsegment-row {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto minmax(0, 1fr) auto auto auto;
  gap: 6px;
  align-items: center;
}

.special-subsegment-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}

.special-add-subsegment-wrap {
  position: relative;
}

.special-add-subsegment-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 190px;
  padding: 6px;
  border: 1px solid #ddd8e2;
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 8px 24px rgba(40, 30, 50, 0.14);
}

.special-add-subsegment-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  padding: 7px 9px;
  font-size: 12px;
  color: #3f3548;
  text-align: left;
  cursor: pointer;
}

.special-add-subsegment-option:hover:not(:disabled) {
  background: #f5eef9;
}

.special-add-subsegment-option:disabled {
  color: #b3acbb;
  cursor: not-allowed;
}

.special-add-subsegment-option small {
  color: #8b8194;
  font-size: 11px;
}

.special-add-subsegment-empty {
  margin: 0;
  padding: 8px;
  font-size: 12px;
  color: #8b8194;
}

.special-add-subsegment {
  min-height: 30px;
  padding: 4px 10px;
  font-size: 12px;
}

.special-subsegment-delete {
  border: 1px solid #e3c6c6;
  border-radius: 6px;
  background: #fff7f7;
  color: #a04b4b;
  padding: 5px 8px;
  font-size: 12px;
  cursor: pointer;
}

.special-subsegment-delete:hover {
  border-color: #caa3a3;
  background: #ffeded;
}

.special-subsegment-index {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #f3e8f7;
  color: #765487;
  font-size: 11px;
  font-weight: 700;
}

.special-subsegment-row input[type='number'] {
  width: 100%;
  min-width: 0;
  border: 1px solid #d8d8d3;
  border-radius: 6px;
  padding: 5px 7px;
  font-size: 12px;
}

.special-subsegment-separator {
  color: #8b8b84;
  font-size: 12px;
}

.special-voice-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  white-space: nowrap;
  color: #5f5f59;
}

.special-subsegment-split {
  border: 1px solid #d8d8d3;
  border-radius: 6px;
  background: #fff;
  padding: 5px 8px;
  font-size: 12px;
  cursor: pointer;
}

.special-subsegment-split:hover {
  border-color: #b9b9b1;
  background: #f7f7f4;
}

.special-split-input {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  margin-top: 12px;
}

.special-split-input label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: #5f5f59;
}

.special-split-input input[type='number'] {
  width: 110px;
  border: 1px solid #d8d8d3;
  border-radius: 6px;
  padding: 5px 7px;
  font-size: 12px;
}

.special-segment-hint {
  margin: 8px 0 0;
  color: #8b8b84;
  font-size: 12px;
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    scroll-behavior: auto !important;
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
  }
}
</style>
