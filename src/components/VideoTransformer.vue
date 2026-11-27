<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { Canvas, Control, FabricImage, controlsUtils } from 'fabric';
import {
  getLutLocalPath,
  getLutOption,
  isLutReady,
  lutCatalogState,
  resolveLutIdFromStoredValue,
} from '../utils/lutCatalog';

const props = defineProps({
  source: { type: String, default: '' },
  sourceName: { type: String, default: '' },
  initialTime: { type: Number, default: 0 },
  initialTransform: { type: Object, default: null },
  previewLoading: { type: Boolean, default: false },
  videoPreviewLoading: { type: Boolean, default: false },
  applyLoading: { type: Boolean, default: false },
  propertiesLocked: { type: Boolean, default: false },
  projectReadOnly: { type: Boolean, default: false },
  editAgainVisible: { type: Boolean, default: false },
  editAgainLoading: { type: Boolean, default: false },
  materialResetLoading: { type: Boolean, default: false },
  canvasWidth: { type: Number, default: 960 },
  canvasHeight: { type: Number, default: 540 },
  onlineSource: { type: Boolean, default: false },
  interviewSource: { type: Boolean, default: false },
  interviewMode: { type: String, default: 'original' },
  interviewAvatarLoading: { type: Boolean, default: false },
  interviewAvatarSubmitted: { type: Boolean, default: false },
  interviewSourceImported: { type: Boolean, default: false },
  interviewVideoCandidates: { type: Array, default: () => [] },
  interviewVideoCandidateIndex: { type: Number, default: 0 },
  interviewVideoCandidateLoading: { type: Boolean, default: false },
  interviewSubSegments: { type: Array, default: () => [] },
  sourceRefreshable: { type: Boolean, default: true },
  sourceExpiresAt: { type: Number, default: 0 },
  downloadAvailable: { type: Boolean, default: false },
  downloadLoading: { type: Boolean, default: false },
});

const emit = defineEmits([
  'change',
  'video-loaded',
  'playback-change',
  'timeupdate',
  'error',
  'preview-request',
  'restore-request',
  'apply-request',
  'material-reset-request',
  'edit-again-request',
  'layout-change',
  'source-refresh-request',
  'download-request',
  'interview-mode-change',
  'interview-video-candidate-change',
  'interview-sub-segment-select',
]);
const ONLINE_SOURCE_REFRESH_MARGIN_MS = 60 * 1000;

const VIDEO_FRAME_RENDER_TIMEOUT = 2000;
const VIDEO_FRAME_TIME_TOLERANCE = 0.15;
function normalizeCanvasDimension(value, fallback) {
  const dimension = Number(value);
  return Number.isFinite(dimension) && dimension > 0
    ? Math.round(dimension)
    : fallback;
}

const canvasWidth = computed(() =>
  normalizeCanvasDimension(props.canvasWidth, 960),
);
const canvasHeight = computed(() =>
  normalizeCanvasDimension(props.canvasHeight, 540),
);
const canvasShellStyle = computed(() => ({
  '--canvas-aspect-ratio': `${canvasWidth.value} / ${canvasHeight.value}`,
  '--canvas-width-from-height': `${
    (canvasWidth.value / canvasHeight.value) * 100
  }cqh`,
  '--canvas-height-from-width': `${
    (canvasHeight.value / canvasWidth.value) * 100
  }cqw`,
}));
const CORNER_ROTATION_OFFSET = 15;
const CORNER_ROTATION_HIT_SIZE = 22;
const ROTATE_CURSOR_PATHS = [
  'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8',
  'M21 3v5h-5',
];
const canvasElement = ref(null);
const errorMessage = ref('');
const isReady = ref(false);
const isPlaying = ref(false);
const propertiesPanelOpen = ref(true);
const isTransformExpanded = ref(true);
const isBeautyExpanded = ref(true);
const isInterviewExpanded = ref(true);
const interviewPreviewMode = computed(() =>
  props.interviewMode === 'digital-avatar' ? 'digital-avatar' : 'original',
);
const INTERVIEW_PREVIEW_TABS = Object.freeze([
  { value: 'original', label: '原素材' },
  { value: 'digital-avatar', label: '生成数字人' },
]);
const transform = reactive({
  x: canvasWidth.value / 2,
  y: canvasHeight.value / 2,
  angle: 0,
  scale: 1,
});
const DEFAULT_BEAUTY_SETTINGS = Object.freeze({
  lutStyle: 'none',
  lutFile: '',
  lutIntensity: 50,
  skinTone: 'off',
  skinIntensity: 60,
  smoothing: 0,
  whitening: 0,
  saturation: 100,
  stabilization: false,
  oneClickBeauty: false,
});
const beauty = reactive({ ...DEFAULT_BEAUTY_SETTINGS });
const LUT_OPTIONS = computed(() => lutCatalogState.options);
const SKIN_TONE_OPTIONS = Object.freeze([
  { value: 'off', label: '不设置', color: 'transparent' },
  { value: 'natural', label: '白皙', color: '#fdebe2' },
  { value: 'warm', label: '原生', color: '#ffdcba' },
]);

let fabricCanvas = null;
let videoObject = null;
let videoElement = null;
let videoBaseScale = 1;
let animationFrameId = 0;
let pendingFrameRenderCleanup = null;
let pendingInitialFrameCleanup = null;
let sourceRevision = 0;
let pendingFrameRevealCleanup = null;
let beautyPreviewRevision = 0;
let rotationLastVisualAngle = null;
let activeLutStyle = 'none';
const beautyPreviewSource = ref('');
const beautyPreviewVideoSource = ref('');
const beautyPreviewVideoElement = ref(null);

function round(value, precision = 1) {
  const multiplier = 10 ** precision;
  return Math.round((Number(value) || 0) * multiplier) / multiplier;
}

function normalizeVisualAngle(value) {
  const angle = Number(value);
  if (!Number.isFinite(angle)) return 0;
  return ((angle % 360) + 360) % 360;
}

function getShortestAngleDelta(current, previous) {
  let delta = normalizeVisualAngle(current) - normalizeVisualAngle(previous);
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return delta;
}

function getContainScale(video) {
  if (!video.videoWidth || !video.videoHeight) return 1;
  return Math.min(
    canvasWidth.value / video.videoWidth,
    canvasHeight.value / video.videoHeight,
  );
}

function createRotationCursor(rotation) {
  const paths = ROTATE_CURSOR_PATHS.map(
    (path) => `<path d="${path}"/>`,
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round"><g transform="rotate(${rotation} 12 12)" stroke="#111827" stroke-width="4">${paths}</g><g transform="rotate(${rotation} 12 12)" stroke="#f8fafc" stroke-width="2">${paths}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 10 10, crosshair`;
}

function createCornerRotationControl(x, y, cursorRotation) {
  return new Control({
    x,
    y,
    offsetX: x < 0 ? -CORNER_ROTATION_OFFSET : CORNER_ROTATION_OFFSET,
    offsetY: y < 0 ? -CORNER_ROTATION_OFFSET : CORNER_ROTATION_OFFSET,
    sizeX: CORNER_ROTATION_HIT_SIZE,
    sizeY: CORNER_ROTATION_HIT_SIZE,
    touchSizeX: CORNER_ROTATION_HIT_SIZE + 8,
    touchSizeY: CORNER_ROTATION_HIT_SIZE + 8,
    actionName: 'rotate',
    actionHandler: controlsUtils.rotationWithSnapping,
    cursorStyle: createRotationCursor(cursorRotation),
    cursorStyleHandler: controlsUtils.rotationStyleHandler,
    render: () => {},
  });
}

function addCornerRotationControls(target) {
  target.controls = {
    ...target.controls,
    rotateTl: createCornerRotationControl(-0.5, -0.5, -90),
    rotateTr: createCornerRotationControl(0.5, -0.5, 0),
    rotateBr: createCornerRotationControl(0.5, 0.5, 90),
    rotateBl: createCornerRotationControl(-0.5, 0.5, 180),
  };
}

function emitPlaybackState() {
  emit('playback-change', {
    paused: !videoElement || videoElement.paused,
    currentTime: videoElement?.currentTime || 0,
    duration: Number.isFinite(videoElement?.duration)
      ? videoElement.duration
      : 0,
  });
}

function emitTimeUpdate() {
  if (!videoElement) return;
  emit('timeupdate', {
    currentTime: Number.isFinite(videoElement.currentTime)
      ? videoElement.currentTime
      : 0,
    duration: Number.isFinite(videoElement.duration)
      ? videoElement.duration
      : 0,
    paused: videoElement.paused,
  });
}

function getBeautySettings() {
  const selectedLut = getLutOption(beauty.lutStyle);
  return {
    ...beauty,
    lutFile:
      beauty.lutStyle === 'none'
        ? ''
        : getLutLocalPath(selectedLut?.id) || beauty.lutFile || '',
  };
}

function emitTransform(changeType = 'transform') {
  if (changeType !== 'beauty') clearBeautyPreview();
  emit('change', {
    changeType,
    x: transform.x,
    y: transform.y,
    angle: transform.angle,
    scale: transform.scale,
    scalePercent: round(transform.scale * 100),
    canvasWidth: canvasWidth.value,
    canvasHeight: canvasHeight.value,
    transformOrigin: 'center',
    beauty: getBeautySettings(),
  });
}

function syncBeautySettings(values) {
  if (!values || typeof values !== 'object') return;
  const lutStyle = resolveLutIdFromStoredValue(
    values.lutStyle || values.lutFile || 'none',
  );
  beauty.lutStyle = lutStyle;
  beauty.lutFile = lutStyle === 'none' ? '' : String(values.lutFile || '');
  activeLutStyle = lutStyle;
  if (SKIN_TONE_OPTIONS.some((option) => option.value === values.skinTone)) {
    beauty.skinTone = values.skinTone;
  } else if (values.skinTone === 'healthy') {
    beauty.skinTone = 'natural';
  }
  for (const key of [
    'lutIntensity',
    'skinIntensity',
    'smoothing',
    'whitening',
    'saturation',
  ]) {
    const value = Number(values[key]);
    const max = key === 'saturation' ? 200 : 100;
    if (Number.isFinite(value)) beauty[key] = Math.min(max, Math.max(0, value));
  }
  if (typeof values.stabilization === 'boolean') {
    beauty.stabilization = values.stabilization;
  }
  if (typeof values.oneClickBeauty === 'boolean') {
    beauty.oneClickBeauty = values.oneClickBeauty;
  }
}

function setBeautyPercent(key, event) {
  const value = Number(event.target.value);
  if (!Number.isFinite(value)) return;
  const max = key === 'saturation' ? 200 : 100;
  beauty[key] = Math.min(max, Math.max(0, value));
  if (key === 'lutIntensity' && activeLutStyle !== 'none') {
    beauty.lutStyle = activeLutStyle;
  }
  emitTransform('beauty');
}

function setLutStyle(event) {
  const lutStyle = String(event?.target?.value || 'none');
  activeLutStyle =
    lutStyle === 'none' || isLutReady(lutStyle) ? lutStyle : 'none';
  beauty.lutStyle = activeLutStyle;
  beauty.lutFile =
    activeLutStyle === 'none' ? '' : getLutLocalPath(activeLutStyle);
  emitTransform('beauty');
}

function setSkinTone(value) {
  beauty.skinTone = value;
  emitTransform('beauty');
}

function resetBeauty() {
  if (props.propertiesLocked) return;
  Object.assign(beauty, DEFAULT_BEAUTY_SETTINGS);
  activeLutStyle = DEFAULT_BEAUTY_SETTINGS.lutStyle;
  emitTransform('beauty');
}

watch(
  () => [beauty.lutStyle, getLutOption(beauty.lutStyle)?.localPath],
  ([lutStyle, localPath]) => {
    if (lutStyle !== 'none' && localPath) beauty.lutFile = localPath;
  },
);

function restoreProperties(values = null, shouldEmit = true) {
  if (!videoElement || !videoObject || props.propertiesLocked) return false;
  clearBeautyPreview();
  Object.assign(beauty, DEFAULT_BEAUTY_SETTINGS);
  activeLutStyle = DEFAULT_BEAUTY_SETTINGS.lutStyle;
  if (values?.beauty) syncBeautySettings(values.beauty);
  applyTransform(
    values || {
      x: canvasWidth.value / 2,
      y: canvasHeight.value / 2,
      angle: 0,
      scale: 1,
    },
    false,
  );
  if (shouldEmit) emitTransform('beauty');
  return true;
}

function syncTransformFromObject(syncAngle = false) {
  if (!videoObject) return;
  transform.x = round(videoObject.left);
  transform.y = round(videoObject.top);
  if (syncAngle) transform.angle = round(videoObject.angle, 2);
  transform.scale = round(videoObject.scaleX / videoBaseScale, 3);
  emitTransform();
}

function syncContinuousRotation(target) {
  if (target !== videoObject) return;
  const visualAngle = normalizeVisualAngle(target.angle);
  const previousVisualAngle =
    rotationLastVisualAngle ?? normalizeVisualAngle(transform.angle);
  transform.angle = round(
    transform.angle + getShortestAngleDelta(visualAngle, previousVisualAngle),
    2,
  );
  rotationLastVisualAngle = visualAngle;
  syncTransformFromObject();
}

function applyTransform(values = {}, shouldEmit = true) {
  if (!videoObject) return;
  if (Number.isFinite(values.x)) videoObject.set('left', values.x);
  if (Number.isFinite(values.y)) videoObject.set('top', values.y);
  if (Number.isFinite(values.angle)) {
    transform.angle = round(values.angle, 2);
    videoObject.set('angle', normalizeVisualAngle(values.angle));
  }
  if (Number.isFinite(values.scale)) {
    const scale = Math.min(10, Math.max(0.01, values.scale));
    const objectScale = videoBaseScale * scale;
    videoObject.set({ scaleX: objectScale, scaleY: objectScale });
  }
  videoObject.setCoords();
  fabricCanvas?.setActiveObject(videoObject);
  if (shouldEmit) syncTransformFromObject();
  else {
    transform.x = round(videoObject.left);
    transform.y = round(videoObject.top);
    transform.scale = round(videoObject.scaleX / videoBaseScale, 3);
  }
  fabricCanvas?.requestRenderAll();
}

function syncVideoInteractivity() {
  if (!videoObject) return;
  const editable = !props.propertiesLocked;
  videoObject.set({
    selectable: editable,
    evented: editable,
    hasControls: editable,
    hasBorders: editable,
  });
  if (editable) fabricCanvas?.setActiveObject(videoObject);
  else fabricCanvas?.discardActiveObject();
  videoObject.setCoords();
  fabricCanvas?.requestRenderAll();
}

function cancelPendingFrameRender() {
  pendingFrameRenderCleanup?.();
  pendingFrameRenderCleanup = null;
}

function cancelPendingInitialFrame() {
  pendingInitialFrameCleanup?.();
  pendingInitialFrameCleanup = null;
}

// Keep the video off the Fabric canvas until the timeline's target frame has
// completed seeking. Otherwise Fabric first paints frame 0 and then repaints
// the requested frame, which causes a visible flash when switching materials.
function prepareInitialVideoFrame(video, revision) {
  cancelPendingInitialFrame();

  let finished = false;
  let fallbackTimer = null;

  const cleanup = () => {
    video.removeEventListener('loadeddata', onLoadedData);
    video.removeEventListener('seeked', onSeeked);
    if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
    if (pendingInitialFrameCleanup === cleanup) {
      pendingInitialFrameCleanup = null;
    }
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    cleanup();
    addVideoToCanvas(video, revision);
  };

  function onSeeked() {
    finish();
  }

  function onLoadedData() {
    if (video !== videoElement || revision !== sourceRevision) {
      cleanup();
      return;
    }

    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const requestedTime = Math.max(0, Number(props.initialTime) || 0);
    const targetTime = duration
      ? Math.min(duration, requestedTime)
      : requestedTime;
    const requiresSeek =
      !Number.isFinite(video.currentTime) ||
      Math.abs(video.currentTime - targetTime) >= 0.001;

    if (!requiresSeek) {
      finish();
      return;
    }

    video.addEventListener('seeked', onSeeked, { once: true });
    try {
      video.currentTime = targetTime;
      // Some WebViews occasionally omit `seeked` for paused, local videos.
      // The delayed fallback still prevents frame 0 from reaching the canvas
      // during the normal seek path.
      fallbackTimer = window.setTimeout(finish, 2000);
    } catch {
      finish();
    }
  }

  pendingInitialFrameCleanup = cleanup;
  video.addEventListener('loadeddata', onLoadedData, { once: true });
}

// Paused videos do not continuously repaint Fabric's canvas. Wait until the
// browser has decoded the requested frame before asking Fabric to draw it.
function renderDecodedVideoFrame(video, revision, waitForSeek = false) {
  cancelPendingFrameRender();

  let finished = false;
  let fallbackTimer = null;
  let frameCallbackId = null;
  let firstAnimationFrame = null;
  let secondAnimationFrame = null;

  const cleanup = () => {
    video.removeEventListener('loadeddata', onFrameAvailable);
    video.removeEventListener('seeked', onFrameAvailable);
    if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
    if (firstAnimationFrame !== null) {
      window.cancelAnimationFrame(firstAnimationFrame);
    }
    if (secondAnimationFrame !== null) {
      window.cancelAnimationFrame(secondAnimationFrame);
    }
    if (
      frameCallbackId !== null &&
      typeof video.cancelVideoFrameCallback === 'function'
    ) {
      video.cancelVideoFrameCallback(frameCallbackId);
    }
    if (pendingFrameRenderCleanup === cleanup) {
      pendingFrameRenderCleanup = null;
    }
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    cleanup();
    if (
      video !== videoElement ||
      revision !== sourceRevision ||
      !fabricCanvas
    ) {
      return;
    }
    fabricCanvas.requestRenderAll();
    emitTimeUpdate();
  };

  const waitForPresentedFrame = () => {
    if (
      waitForSeek &&
      typeof video.requestVideoFrameCallback === 'function'
    ) {
      frameCallbackId = video.requestVideoFrameCallback(() => finish());
    } else {
      firstAnimationFrame = window.requestAnimationFrame(() => {
        firstAnimationFrame = null;
        secondAnimationFrame = window.requestAnimationFrame(() => {
          secondAnimationFrame = null;
          finish();
        });
      });
    }
    fallbackTimer = window.setTimeout(finish, 2000);
  };

  function onFrameAvailable() {
    waitForPresentedFrame();
  }

  pendingFrameRenderCleanup = cleanup;
  if (waitForSeek) {
    video.addEventListener('seeked', onFrameAvailable, { once: true });
  } else if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
    waitForPresentedFrame();
  } else {
    video.addEventListener('loadeddata', onFrameAvailable, { once: true });
  }
}

function addVideoToCanvas(video, revision) {
  if (!fabricCanvas || video !== videoElement || revision !== sourceRevision) {
    return;
  }

  video.width = video.videoWidth;
  video.height = video.videoHeight;
  const initialScale = getContainScale(video);
  videoBaseScale = initialScale;
  videoObject = new FabricImage(video, {
    left: canvasWidth.value / 2,
    top: canvasHeight.value / 2,
    originX: 'center',
    originY: 'center',
    scaleX: initialScale,
    scaleY: initialScale,
    objectCaching: false,
    lockScalingFlip: true,
    hoverCursor: 'grab',
    moveCursor: 'grabbing',
    borderColor: '#4a8eff',
    cornerColor: '#ffffff',
    cornerStrokeColor: '#4a8eff',
    cornerStyle: 'circle',
    transparentCorners: false,
    padding: 2,
  });
  addCornerRotationControls(videoObject);
  videoObject.setControlsVisibility({
    mt: false,
    mb: false,
    ml: false,
    mr: false,
    mtr: false,
  });
  fabricCanvas.add(videoObject);
  syncVideoInteractivity();
  videoObject.setCoords();
  isReady.value = true;

  if (props.initialTransform) {
    syncBeautySettings(props.initialTransform.beauty);
    applyTransform(props.initialTransform, false);
  } else syncTransformFromObject(true);

  fabricCanvas.requestRenderAll();
  emit('video-loaded', {
    name: props.sourceName,
    duration: Number.isFinite(video.duration) ? video.duration : 0,
  });
  emitPlaybackState();
}

const MEDIA_ERROR_NAMES = Object.freeze({
  1: 'MEDIA_ERR_ABORTED',
  2: 'MEDIA_ERR_NETWORK',
  3: 'MEDIA_ERR_DECODE',
  4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
});
const MEDIA_NETWORK_STATE_NAMES = Object.freeze({
  0: 'NETWORK_EMPTY',
  1: 'NETWORK_IDLE',
  2: 'NETWORK_LOADING',
  3: 'NETWORK_NO_SOURCE',
});
const MEDIA_READY_STATE_NAMES = Object.freeze({
  0: 'HAVE_NOTHING',
  1: 'HAVE_METADATA',
  2: 'HAVE_CURRENT_DATA',
  3: 'HAVE_FUTURE_DATA',
  4: 'HAVE_ENOUGH_DATA',
});

function describeMediaSourceForLog(source) {
  const value = String(source || '');
  if (!value) return { value: '', length: 0, query: [] };

  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) {
      return { value, length: value.length, query: [] };
    }
    const query = Array.from(url.searchParams.entries()).map(([key, item]) => ({
      key,
      valueLength: item.length,
    }));
    url.search = query.length > 0
      ? `?${query.map(({ key }) => `${encodeURIComponent(key)}=<redacted>`).join('&')}`
      : '';
    return { value: url.toString(), length: value.length, query };
  } catch {
    return { value, length: value.length, query: [] };
  }
}

function describeTimeRangesForLog(ranges) {
  const result = [];
  if (!ranges) return result;
  try {
    for (let index = 0; index < ranges.length; index += 1) {
      result.push({ start: ranges.start(index), end: ranges.end(index) });
    }
  } catch {
    return result;
  }
  return result;
}

function getMediaPerformanceEntryForLog(source) {
  if (!source || typeof performance?.getEntriesByName !== 'function') return null;
  const entries = performance.getEntriesByName(source);
  const entry = entries[entries.length - 1];
  if (!entry) return null;
  return {
    entryType: entry.entryType,
    initiatorType: entry.initiatorType || '',
    duration: entry.duration,
    transferSize: entry.transferSize,
    encodedBodySize: entry.encodedBodySize,
    decodedBodySize: entry.decodedBodySize,
    nextHopProtocol: entry.nextHopProtocol || '',
    responseStatus: Number(entry.responseStatus) || 0,
  };
}

function writeVideoErrorLog(details) {
  console.error('[media-preview] video load failed', details);
  if (!window.__TAURI_INTERNALS__) return;
  void invoke('append_media_error_log', {
    message: JSON.stringify(details),
  }).catch((error) => {
    console.error('[media-preview] failed to write app log', error);
  });
}

function onVideoError(event) {
  const failedVideo = event?.currentTarget || videoElement;
  const mediaError = failedVideo?.error;
  const errorCode = Number(mediaError?.code) || 0;
  const networkState = Number(failedVideo?.networkState) || 0;
  const readyState = Number(failedVideo?.readyState) || 0;
  const currentSrc = String(failedVideo?.currentSrc || '');
  writeVideoErrorLog({
    event: {
      type: String(event?.type || 'error'),
      isTrusted: Boolean(event?.isTrusted),
    },
    error: {
      code: errorCode,
      name: MEDIA_ERROR_NAMES[errorCode] || 'MEDIA_ERR_UNKNOWN',
      message: String(mediaError?.message || ''),
    },
    source: describeMediaSourceForLog(props.source),
    currentSrc: describeMediaSourceForLog(currentSrc),
    sourceName: props.sourceName,
    sourceRevision,
    isCurrentElement: failedVideo === videoElement,
    media: {
      networkState,
      networkStateName:
        MEDIA_NETWORK_STATE_NAMES[networkState] || 'NETWORK_UNKNOWN',
      readyState,
      readyStateName: MEDIA_READY_STATE_NAMES[readyState] || 'READY_STATE_UNKNOWN',
      currentTime: Number(failedVideo?.currentTime) || 0,
      duration: Number.isFinite(failedVideo?.duration)
        ? failedVideo.duration
        : null,
      videoWidth: Number(failedVideo?.videoWidth) || 0,
      videoHeight: Number(failedVideo?.videoHeight) || 0,
      paused: Boolean(failedVideo?.paused),
      ended: Boolean(failedVideo?.ended),
      seeking: Boolean(failedVideo?.seeking),
      preload: String(failedVideo?.preload || ''),
      crossOrigin: failedVideo?.crossOrigin ?? null,
      buffered: describeTimeRangesForLog(failedVideo?.buffered),
      seekable: describeTimeRangesForLog(failedVideo?.seekable),
    },
    context: {
      onlineSource: props.onlineSource,
      interviewSource: props.interviewSource,
      sourceRefreshable: props.sourceRefreshable,
      pageOrigin: window.location.origin,
      userAgent: navigator.userAgent,
      platform: navigator.platform,
    },
    performance: getMediaPerformanceEntryForLog(currentSrc || props.source),
  });
  errorMessage.value = '视频无法读取，请尝试浏览器支持的视频格式。';
  isReady.value = false;
  emit('error', errorMessage.value);
}

function renderVideoFrame() {
  if (!videoElement || videoElement.paused || videoElement.ended) return;
  fabricCanvas?.requestRenderAll();
  emitTimeUpdate();
  animationFrameId = requestAnimationFrame(renderVideoFrame);
}

function cancelPendingFrameReveal() {
  pendingFrameRevealCleanup?.();
  pendingFrameRevealCleanup = null;
}

// 暂停的视频 seek 后不会持续触发 Canvas 重绘，需要等目标帧解码完成再绘制。
function revealVideoFrameAt(video, targetTime, revision) {
  cancelPendingFrameReveal();
  if (!video || video !== videoElement || revision !== sourceRevision) return;

  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const nextTime = duration
    ? Math.min(duration, Math.max(0, Number(targetTime) || 0))
    : Math.max(0, Number(targetTime) || 0);
  let finished = false;
  let fallbackTimer = null;
  let frameCallbackId = null;
  let firstAnimationFrameId = null;
  let secondAnimationFrameId = null;
  let seekCompleted = false;
  let targetFramePresented = false;

  const isCurrentSource = () =>
    video === videoElement && revision === sourceRevision;

  const renderCurrentFrame = () => {
    if (!isCurrentSource()) return;
    fabricCanvas?.requestRenderAll();
    emitTimeUpdate();
  };

  const cleanup = () => {
    video.removeEventListener('seeked', onSeeked);
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (firstAnimationFrameId !== null) {
      cancelAnimationFrame(firstAnimationFrameId);
      firstAnimationFrameId = null;
    }
    if (secondAnimationFrameId !== null) {
      cancelAnimationFrame(secondAnimationFrameId);
      secondAnimationFrameId = null;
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
    if (pendingFrameRevealCleanup === cancel) {
      pendingFrameRevealCleanup = null;
    }
    renderCurrentFrame();
  };

  const cancel = () => {
    if (finished) return;
    finished = true;
    cleanup();
  };

  const finishWhenReady = () => {
    if (seekCompleted && targetFramePresented) finish();
  };

  const watchTargetFrame = () => {
    if (typeof video.requestVideoFrameCallback !== 'function') return;
    frameCallbackId = video.requestVideoFrameCallback((_now, metadata) => {
      frameCallbackId = null;
      if (finished || !isCurrentSource()) {
        cancel();
        return;
      }
      const mediaTime = Number(metadata?.mediaTime);
      if (
        !Number.isFinite(mediaTime) ||
        Math.abs(mediaTime - nextTime) <= VIDEO_FRAME_TIME_TOLERANCE
      ) {
        targetFramePresented = true;
        finishWhenReady();
        return;
      }
      watchTargetFrame();
    });
  };

  const renderAfterBrowserPaint = () => {
    firstAnimationFrameId = requestAnimationFrame(() => {
      firstAnimationFrameId = null;
      secondAnimationFrameId = requestAnimationFrame(() => {
        secondAnimationFrameId = null;
        targetFramePresented = true;
        finishWhenReady();
      });
    });
  };

  function onSeeked() {
    seekCompleted = true;
    // 部分 WebView 在 seeked 时已经解码完成，先重绘一次缩短黑屏时间。
    renderCurrentFrame();
    if (typeof video.requestVideoFrameCallback !== 'function') {
      renderAfterBrowserPaint();
      return;
    }
    finishWhenReady();
  }

  pendingFrameRevealCleanup = cancel;

  const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  if (video.readyState >= 2 && Math.abs(currentTime - nextTime) < 0.001) {
    seekCompleted = true;
    renderCurrentFrame();
    renderAfterBrowserPaint();
    fallbackTimer = window.setTimeout(finish, VIDEO_FRAME_RENDER_TIMEOUT);
    return;
  }

  video.addEventListener('seeked', onSeeked, { once: true });
  try {
    watchTargetFrame();
    video.currentTime = nextTime;
    fallbackTimer = window.setTimeout(finish, VIDEO_FRAME_RENDER_TIMEOUT);
  } catch {
    finish();
  }
}

function onVideoPlay() {
  cancelPendingFrameReveal();
  isPlaying.value = true;
  emitPlaybackState();
  renderVideoFrame();
}

function onVideoPause() {
  isPlaying.value = false;
  cancelAnimationFrame(animationFrameId);
  animationFrameId = 0;
  fabricCanvas?.requestRenderAll();
  emitPlaybackState();
}

function disposeVideo() {
  sourceRevision += 1;
  cancelPendingFrameReveal();
  rotationLastVisualAngle = null;
  clearBeautyPreview();
  cancelPendingInitialFrame();
  cancelPendingFrameRender();
  cancelAnimationFrame(animationFrameId);
  animationFrameId = 0;
  if (videoObject && fabricCanvas) fabricCanvas.remove(videoObject);
  videoObject = null;
  if (videoElement) {
    videoElement.pause();
    videoElement.removeAttribute('src');
    videoElement.load();
  }
  videoElement = null;
  videoBaseScale = 1;
  isReady.value = false;
  isPlaying.value = false;
}

async function resolvePlaybackSource(source) {
  if (
    !props.onlineSource ||
    !props.interviewSource ||
    !/^https:\/\//i.test(String(source || ''))
  ) {
    return source;
  }
  const result = await invoke('register_interview_media_proxy', {
    sourceUrl: source,
  });
  const proxyUrl = String(result?.proxyUrl || '').trim();
  if (!/^http:\/\/127\.0\.0\.1:\d+\/v1\/interview-media\/[a-f0-9]+$/i.test(proxyUrl)) {
    throw new Error('原生层未返回有效的采访视频代理地址');
  }
  return proxyUrl;
}

async function loadSource(source) {
  disposeVideo();
  errorMessage.value = '';
  if (!source) {
    fabricCanvas?.requestRenderAll();
    return;
  }

  const revision = sourceRevision;
  let playbackSource;
  try {
    playbackSource = await resolvePlaybackSource(source);
  } catch (error) {
    if (revision !== sourceRevision) return;
    const message = error?.message || String(error || '采访视频代理初始化失败');
    writeVideoErrorLog({
      event: { type: 'proxy-registration-error', isTrusted: false },
      error: { code: 0, name: 'INTERVIEW_MEDIA_PROXY_ERROR', message },
      source: describeMediaSourceForLog(source),
      sourceName: props.sourceName,
      sourceRevision,
      context: {
        onlineSource: props.onlineSource,
        interviewSource: props.interviewSource,
        pageOrigin: window.location.origin,
        userAgent: navigator.userAgent,
        platform: navigator.platform,
      },
    });
    errorMessage.value = '采访视频在线播放初始化失败，请稍后重试。';
    emit('error', errorMessage.value);
    return;
  }
  if (revision !== sourceRevision) return;

  const video = document.createElement('video');
  video.preload = 'auto';
  video.playsInline = true;
  video.crossOrigin = 'anonymous';
  videoElement = video;
  prepareInitialVideoFrame(video, revision);
  video.addEventListener('play', onVideoPlay);
  video.addEventListener('pause', onVideoPause);
  video.addEventListener('ended', onVideoPause);
  video.addEventListener('timeupdate', emitTimeUpdate);
  video.addEventListener('error', onVideoError);
  // Setting src starts media resource selection immediately. Configure CORS and
  // listeners first so packaged WebViews do not start an initial no-CORS load.
  video.src = playbackSource;
}

function setNumericTransform(key, event) {
  if (!videoObject || props.propertiesLocked) return;
  const rawValue = String(event.target.value || '').trim();
  if (!rawValue) return;
  const value = Number(rawValue);
  if (!Number.isFinite(value)) return;
  applyTransform({ [key]: value });
}

function setScalePercent(event) {
  if (props.propertiesLocked) return;
  const percent = Number(event.target.value);
  if (!Number.isFinite(percent)) return;
  applyTransform({ scale: percent / 100 });
}

function resetRotation() {
  if (!videoObject || props.propertiesLocked) return;
  applyTransform({ angle: 0 });
}

function resetTransform() {
  if (!videoElement || !videoObject || props.propertiesLocked) return;
  applyTransform({
    x: canvasWidth.value / 2,
    y: canvasHeight.value / 2,
    angle: 0,
    scale: 1,
  });
}

function togglePropertiesPanel() {
  propertiesPanelOpen.value = !propertiesPanelOpen.value;
  nextTick(() => {
    fabricCanvas?.requestRenderAll();
    emit('layout-change');
  });
}

function isInterviewTabDisabled(value) {
  return value === 'digital-avatar' && (props.interviewAvatarLoading || props.projectReadOnly);
}

function setInterviewPreviewMode(value) {
  if (
    INTERVIEW_PREVIEW_TABS.some((tab) => tab.value === value)
    && !isInterviewTabDisabled(value)
  ) {
    emit('interview-mode-change', value);
  }
}

function handleInterviewTabKeydown(event) {
  const enabledTabs = INTERVIEW_PREVIEW_TABS.filter((tab) => !isInterviewTabDisabled(tab.value));
  const current = Math.max(0, enabledTabs.findIndex(
    (tab) => tab.value === interviewPreviewMode.value,
  ));
  let next;
  switch (event.key) {
    case 'ArrowLeft':
      next = (current + enabledTabs.length - 1) % enabledTabs.length;
      break;
    case 'ArrowRight':
      next = (current + 1) % enabledTabs.length;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = enabledTabs.length - 1;
      break;
    default:
      return;
  }

  event.preventDefault();
  const value = enabledTabs[next].value;
  setInterviewPreviewMode(value);
  event.currentTarget.querySelector(`[data-interview-mode="${value}"]`)?.focus();
}

function handleInterviewVideoCandidateChange(event) {
  const candidateIndex = Number(event.target.value);
  if (Number.isInteger(candidateIndex) && candidateIndex >= 0) {
    emit('interview-video-candidate-change', candidateIndex);
  }
}

function selectInterviewSubSegment(item) {
  if (!item?.voiceOnly) emit('interview-sub-segment-select', item.id);
}

function handleWorkspaceTransitionEnd(event) {
  if (
    event.target === event.currentTarget &&
    event.propertyName === 'padding-right'
  ) {
    emit('layout-change');
  }
}

async function togglePlayback() {
  if (!videoElement || !isReady.value) return;
  const previewVideo = beautyPreviewVideoElement.value;
  if (beautyPreviewVideoSource.value && previewVideo) {
    try {
      if (previewVideo.paused) await previewVideo.play();
      else previewVideo.pause();
    } catch {
      errorMessage.value = '浏览器阻止了预览视频播放，请再次点击播放。';
    }
    return;
  }
  clearBeautyPreview();
  try {
    if (videoElement.paused) await play();
    else videoElement.pause();
  } catch {
    errorMessage.value = '浏览器阻止了视频播放，请再次点击播放。';
  }
}

async function play() {
  if (!videoElement || !isReady.value) return false;
  if (
    props.onlineSource && props.sourceRefreshable &&
    (!props.sourceExpiresAt ||
      props.sourceExpiresAt - ONLINE_SOURCE_REFRESH_MARGIN_MS <= Date.now())
  ) {
    emit('source-refresh-request');
    return false;
  }
  await videoElement.play();
  return true;
}

function pause() {
  videoElement?.pause();
}

function seekTo(value) {
  if (!videoElement) return;
  clearBeautyPreview();
  const video = videoElement;
  const revision = sourceRevision;
  const duration = Number.isFinite(videoElement.duration)
    ? videoElement.duration
    : 0;
  const nextTime = duration
    ? Math.min(duration, Math.max(0, Number(value) || 0))
    : Math.max(0, Number(value) || 0);
  revealVideoFrameAt(videoElement, nextTime, sourceRevision);
}

function getCurrentTime() {
  return Number.isFinite(videoElement?.currentTime)
    ? videoElement.currentTime
    : 0;
}

function getTransform() {
  return {
    ...transform,
    beauty: getBeautySettings(),
  };
}

function clearBeautyPreview() {
  beautyPreviewRevision += 1;
  const previewVideo = beautyPreviewVideoElement.value;
  if (previewVideo) {
    previewVideo.pause();
    previewVideo.removeAttribute('src');
    previewVideo.load();
  }
  beautyPreviewSource.value = '';
  beautyPreviewVideoSource.value = '';
  isPlaying.value = videoElement ? !videoElement.paused : false;
}

function showBeautyPreview(source) {
  if (!source || !fabricCanvas || !videoObject) {
    return Promise.reject(new Error('当前视频尚未准备好'));
  }

  const revision = ++beautyPreviewRevision;
  const image = new Image();
  image.crossOrigin = 'anonymous';

  return new Promise((resolve, reject) => {
    image.onload = () => {
      if (
        revision !== beautyPreviewRevision ||
        !fabricCanvas ||
        !videoObject
      ) {
        resolve(false);
        return;
      }

      const previewVideo = beautyPreviewVideoElement.value;
      if (previewVideo) {
        previewVideo.pause();
        previewVideo.removeAttribute('src');
        previewVideo.load();
      }
      beautyPreviewVideoSource.value = '';
      beautyPreviewSource.value = source;
      isPlaying.value = videoElement ? !videoElement.paused : false;
      resolve(true);
    };
    image.onerror = () => reject(new Error('美颜预览图片加载失败'));
    image.src = source;
  });
}

async function showBeautyVideoPreview(source) {
  clearBeautyPreview();
  const revision = beautyPreviewRevision;
  if (!source || !fabricCanvas || !videoObject) {
    throw new Error('当前视频尚未准备好');
  }

  beautyPreviewVideoSource.value = source;
  await nextTick();
  const previewVideo = beautyPreviewVideoElement.value;
  if (!previewVideo) return false;

  await new Promise((resolve, reject) => {
    if (previewVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      resolve();
      return;
    }

    const timeoutId = window.setTimeout(() => {
      cleanup();
      if (revision !== beautyPreviewRevision) resolve();
      else reject(new Error('视频预览首帧加载超时'));
    }, 5000);
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      previewVideo.removeEventListener('loadeddata', onLoadedData);
      previewVideo.removeEventListener('error', onError);
      previewVideo.removeEventListener('emptied', onEmptied);
    };
    const onLoadedData = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      if (revision !== beautyPreviewRevision) resolve();
      else reject(new Error('视频预览无法加载'));
    };
    const onEmptied = () => {
      cleanup();
      resolve();
    };

    previewVideo.addEventListener('loadeddata', onLoadedData, { once: true });
    previewVideo.addEventListener('error', onError, { once: true });
    previewVideo.addEventListener('emptied', onEmptied, { once: true });
    previewVideo.load();
  });
  if (
    revision !== beautyPreviewRevision ||
    previewVideo !== beautyPreviewVideoElement.value
  ) {
    return false;
  }

  const duration = Number.isFinite(previewVideo.duration)
    ? previewVideo.duration
    : 0;
  previewVideo.currentTime = Math.min(duration, 0.001);
  await new Promise((resolve) => {
    let settled = false;
    let callbackId = null;
    const timeoutId = window.setTimeout(finish, 500);
    function finish() {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      if (
        callbackId !== null &&
        typeof previewVideo.cancelVideoFrameCallback === 'function'
      ) {
        previewVideo.cancelVideoFrameCallback(callbackId);
      }
      resolve();
    }
    if (typeof previewVideo.requestVideoFrameCallback === 'function') {
      callbackId = previewVideo.requestVideoFrameCallback(finish);
    } else {
      window.requestAnimationFrame(() => window.requestAnimationFrame(finish));
    }
  });
  if (
    revision !== beautyPreviewRevision ||
    previewVideo !== beautyPreviewVideoElement.value
  ) {
    return false;
  }
  try {
    await previewVideo.play();
  } catch {
    // 自动播放被限制时保留首帧，用户可以点击画面中央继续播放。
  }
  return true;
}

function requestBeautyPreview() {
  if (!isReady.value || props.previewLoading || props.propertiesLocked) return;
  videoElement?.pause();
  emit('preview-request', getTransform());
}

function requestFooterPrimaryAction() {
  if (beautyPreviewVideoSource.value) {
    emit('apply-request', getTransform());
    return;
  }
  requestBeautyPreview();
}

onMounted(async () => {
  await nextTick();
  fabricCanvas = new Canvas(canvasElement.value, {
    width: canvasWidth.value,
    height: canvasHeight.value,
    backgroundColor: '#000000',
    defaultCursor: 'grab',
    hoverCursor: 'grab',
    moveCursor: 'grabbing',
    preserveObjectStacking: true,
    selection: false,
  });

  const handleObjectTransform = ({ target }) => {
    if (target === videoObject) syncTransformFromObject();
  };
  fabricCanvas.on('object:moving', handleObjectTransform);
  fabricCanvas.on('object:scaling', handleObjectTransform);
  fabricCanvas.on('object:rotating', ({ target }) => {
    syncContinuousRotation(target);
  });
  fabricCanvas.on('object:modified', () => {
    rotationLastVisualAngle = null;
  });
  fabricCanvas.on('mouse:wheel', ({ e }) => {
    if (!videoObject || props.propertiesLocked) return;
    e.preventDefault();
    e.stopPropagation();
    const nextScale = Math.min(
      10,
      Math.max(0.01, transform.scale * Math.pow(0.999, e.deltaY)),
    );
    applyTransform({ scale: nextScale });
  });
  loadSource(props.source);
});

watch(
  () => props.source,
  (source) => {
    if (fabricCanvas) loadSource(source);
  },
);

watch(
  () => props.propertiesLocked,
  () => syncVideoInteractivity(),
);

onBeforeUnmount(() => {
  disposeVideo();
  fabricCanvas?.dispose();
  fabricCanvas = null;
});

defineExpose({
  clearBeautyPreview,
  getCurrentTime,
  getTransform,
  pause,
  play,
  resetBeauty,
  restoreProperties,
  resetRotation,
  resetTransform,
  seekTo,
  setTransform: applyTransform,
  showBeautyPreview,
  showBeautyVideoPreview,
  togglePlayback,
});
</script>

<template>
  <section class="video-transformer">
    <p v-if="errorMessage" class="transform-error" role="alert">
      {{ errorMessage }}
    </p>
    <div
      class="transform-workspace"
      :class="{ 'properties-open': propertiesPanelOpen }"
      @transitionend="handleWorkspaceTransitionEnd"
    >
      <div class="canvas-column">
        <div
          class="canvas-shell"
          :class="{ empty: !isReady }"
          :style="canvasShellStyle"
        >
          <canvas ref="canvasElement" />
          <button
            v-if="downloadAvailable"
            class="online-video-download-button"
            type="button"
            :disabled="downloadLoading"
            :aria-label="downloadLoading ? '正在下载' : '下载当前视频'"
            :title="downloadLoading ? '正在下载' : '下载当前视频'"
            @click.stop="emit('download-request')"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path v-if="!downloadLoading" d="M12 3v12m0 0 5-5m-5 5-5-5M5 20h14" />
              <path v-else class="online-video-download-spinner" d="M20 12a8 8 0 1 1-2.34-5.66" />
            </svg>
          </button>
          <img
            v-if="beautyPreviewSource"
            class="beauty-preview-media"
            :src="beautyPreviewSource"
            alt="美颜预览"
          />
          <video
            v-if="beautyPreviewVideoSource"
            ref="beautyPreviewVideoElement"
            class="beauty-preview-media"
            :src="beautyPreviewVideoSource"
            preload="auto"
            playsinline
            @play="isPlaying = true"
            @pause="isPlaying = false"
            @ended="isPlaying = false"
          ></video>
          <div
            v-if="videoPreviewLoading"
            class="beauty-video-loading-overlay"
            role="status"
            aria-live="polite"
          >
            <svg
              class="beauty-video-loading-hourglass"
              aria-hidden="true"
              viewBox="0 0 48 48"
            >
              <path d="M14 7h20M14 41h20" />
              <path d="M16 8c0 8 3.2 11.2 8 16-4.8 4.8-8 8-8 16" />
              <path d="M32 8c0 8-3.2 11.2-8 16 4.8 4.8 8 8 8 16" />
              <path class="hourglass-sand" d="M19 14h10l-5 6zM18 37h12l-6-8z" />
            </svg>
            <span>正在生成视频预览…</span>
          </div>
          <div v-if="!isReady" class="empty-state">
            <strong>{{ source ? '正在加载视频…' : '请选择视频素材' }}</strong>
            <span>拖动改变位置 · 拉动圆点缩放 · 使用顶部控制点旋转</span>
          </div>
          <div v-else class="playback-overlay">
            <button
              class="center-play-button"
              type="button"
              :aria-label="isPlaying ? '暂停' : '播放'"
              @click="togglePlayback"
            >
              <svg v-if="!isPlaying" aria-hidden="true" viewBox="0 0 24 24">
                <path d="M8 5v14l11-7z" />
              </svg>
              <svg v-else aria-hidden="true" viewBox="0 0 24 24">
                <path d="M7 5h4v14H7zm6 0h4v14h-4z" />
              </svg>
            </button>
          </div>
        </div>
        <button
          class="properties-panel-toggle"
          type="button"
          :aria-expanded="propertiesPanelOpen"
          :aria-label="propertiesPanelOpen ? '收起属性面板' : '展开属性面板'"
          :title="propertiesPanelOpen ? '收起属性面板' : '展开属性面板'"
          @click="togglePropertiesPanel"
        >
          <svg aria-hidden="true" viewBox="0 0 20 20">
            <path
              :d="propertiesPanelOpen ? 'm7 4 6 6-6 6' : 'm13 4-6 6 6 6'"
            />
          </svg>
        </button>
      </div>

      <div v-if="$slots.timeline" class="transform-timeline-slot">
        <slot name="timeline"></slot>
      </div>

      <aside class="properties-panel">
        <div class="properties-titlebar">
          <span>属性</span>
          <button
            v-if="!projectReadOnly && !propertiesLocked"
            class="material-reset-button"
            type="button"
            :disabled="!isReady || previewLoading || applyLoading"
            @click="emit('restore-request')"
          >
            一键还原
          </button>
        </div>
        <div class="properties-content">
          <section
            v-if="interviewSource"
            class="property-section interview-property-section"
          >
            <div class="section-heading">
              <button
                class="section-name"
                type="button"
                :aria-expanded="isInterviewExpanded"
                aria-controls="interview-properties"
                @click="isInterviewExpanded = !isInterviewExpanded"
              >
                <svg
                  class="section-chevron"
                  :class="{ collapsed: !isInterviewExpanded }"
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                >
                  <path d="m4.5 6 3.5 3.5L11.5 6" />
                </svg>
                <span>店内采访</span>
              </button>
            </div>
            <div
              v-show="isInterviewExpanded"
              id="interview-properties"
              class="interview-property-rows"
            >
              <label
                v-if="interviewSourceImported && interviewVideoCandidates.length"
                class="property-row interview-video-candidate-row"
              >
                <span class="property-label">主片段选择</span>
                <select
                  class="property-select"
                  aria-label="采访主片段选择"
                  :value="interviewVideoCandidateIndex"
                  :disabled="interviewVideoCandidateLoading"
                  :aria-busy="interviewVideoCandidateLoading || undefined"
                  @change="handleInterviewVideoCandidateChange"
                >
                  <option
                    v-for="candidate in interviewVideoCandidates"
                    :key="candidate.index"
                    :value="candidate.index"
                  >
                    {{ candidate.label }}
                  </option>
                </select>
              </label>
              <div
                v-if="interviewSubSegments.length"
                class="interview-sub-segment-section"
              >
                <div class="interview-sub-segment-title">子片段</div>
                <div class="interview-sub-segment-list">
                  <button
                    v-for="item in interviewSubSegments"
                    :key="item.id"
                    class="interview-sub-segment-item"
                    :class="{
                      'is-selected': item.selected,
                      'is-audio': item.voiceOnly,
                    }"
                    type="button"
                    :disabled="item.voiceOnly"
                    :aria-label="`${item.label}，${item.voiceOnly ? '音频' : '视频'}`"
                    @click="selectInterviewSubSegment(item)"
                  >
                    <svg
                      v-if="item.voiceOnly"
                      aria-hidden="true"
                      viewBox="0 0 20 20"
                    >
                      <path d="M7 5v10m0-7 7-2v7M7 8l7-2m-9 9a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm7-2a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z" />
                    </svg>
                    <svg v-else aria-hidden="true" viewBox="0 0 20 20">
                      <rect x="3" y="5" width="10" height="10" rx="2" />
                      <path d="m13 9 4-2v6l-4-2Z" />
                    </svg>
                    <span>{{ item.label }}</span>
                    <small>{{ item.voiceOnly ? '音频' : '视频' }}</small>
                  </button>
                </div>
              </div>
              <div
                v-if="interviewSourceImported"
                class="interview-preview-tabs"
                role="tablist"
                aria-label="店内采访预览模式"
                @keydown="handleInterviewTabKeydown"
              >
                <button
                  v-for="tab in INTERVIEW_PREVIEW_TABS"
                  :id="`interview-tab-${tab.value}`"
                  :key="tab.value"
                  class="interview-preview-tab"
                  :class="{ 'is-active': interviewPreviewMode === tab.value }"
                  type="button"
                  role="tab"
                  :aria-selected="interviewPreviewMode === tab.value"
                  :aria-controls="`interview-panel-${tab.value}`"
                  :aria-busy="(tab.value === 'digital-avatar' && interviewAvatarLoading) || undefined"
                  :disabled="isInterviewTabDisabled(tab.value)"
                  :tabindex="!isInterviewTabDisabled(tab.value) && (
                    interviewPreviewMode === tab.value
                    || (tab.value === 'original' && isInterviewTabDisabled('digital-avatar'))
                  ) ? 0 : -1"
                  :data-interview-mode="tab.value"
                  @click="setInterviewPreviewMode(tab.value)"
                >
                  <svg
                    v-if="tab.value === 'digital-avatar' && interviewAvatarLoading"
                    class="interview-avatar-spinner"
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                  >
                    <path d="M20 12a8 8 0 1 1-2.34-5.66" />
                  </svg>
                  {{ tab.value === 'digital-avatar' && interviewAvatarSubmitted ? '重新生成数字人' : tab.label }}
                </button>
              </div>
              <div
                v-for="tab in INTERVIEW_PREVIEW_TABS"
                v-show="interviewSourceImported && interviewPreviewMode === tab.value"
                :id="`interview-panel-${tab.value}`"
                :key="tab.value"
                role="tabpanel"
                :aria-labelledby="`interview-tab-${tab.value}`"
              >
                <slot :name="`interview-${tab.value}`"></slot>
              </div>
            </div>
          </section>

          <section
            class="property-section"
            :class="{ 'is-locked': propertiesLocked }"
            :inert="propertiesLocked || undefined"
            :aria-disabled="propertiesLocked"
          >
            <div class="section-heading">
              <button
                class="section-name"
                type="button"
                :aria-expanded="isTransformExpanded"
                aria-controls="transform-properties"
                @click="isTransformExpanded = !isTransformExpanded"
              >
                <svg
                  class="section-chevron"
                  :class="{ collapsed: !isTransformExpanded }"
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                >
                  <path d="m4.5 6 3.5 3.5L11.5 6" />
                </svg>
                <span>变换</span>
              </button>
              <button
                class="reset-button"
                type="button"
                title="重置变换"
                aria-label="重置变换"
                :disabled="!isReady"
                @click="resetTransform"
              >
                <svg aria-hidden="true" viewBox="0 0 20 20">
                  <path d="M4.7 7.2A6 6 0 1 1 4 11m.7-3.8V3.8m0 3.4H8" />
                </svg>
              </button>
            </div>

            <div
              v-show="isTransformExpanded"
              id="transform-properties"
              class="property-rows"
              :class="{ disabled: !isReady }"
            >
              <div class="property-row position-row">
                <span class="property-label">位置</span>
                <div class="position-fields">
                  <label class="compact-field">
                    <small>X</small>
                    <input
                      type="number"
                      step="1"
                      :value="transform.x"
                      :disabled="!isReady"
                      @input="setNumericTransform('x', $event)"
                    />
                  </label>
                  <label class="compact-field">
                    <small>Y</small>
                    <input
                      type="number"
                      step="1"
                      :value="transform.y"
                      :disabled="!isReady"
                      @input="setNumericTransform('y', $event)"
                    />
                  </label>
                </div>
              </div>

              <label class="property-row">
                <span class="property-label">缩放</span>
                <div class="value-field">
                  <input
                    type="number"
                    min="1"
                    max="1000"
                    step="0.1"
                    :value="round(transform.scale * 100, 1)"
                    :disabled="!isReady"
                    @input="setScalePercent"
                  />
                  <em>%</em>
                </div>
              </label>

              <div class="property-row rotation-row">
                <span class="property-label">旋转</span>
                <div class="rotation-control">
                  <label class="value-field">
                    <input
                      type="number"
                      step="0.01"
                      :value="transform.angle.toFixed(2)"
                      :disabled="!isReady"
                      @input="setNumericTransform('angle', $event)"
                    />
                    <em>°</em>
                  </label>
                  <button
                    class="reset-button"
                    type="button"
                    title="重置旋转"
                    aria-label="重置旋转"
                    :disabled="!isReady"
                    @click="resetRotation"
                  >
                    <svg aria-hidden="true" viewBox="0 0 20 20">
                      <path d="M4.7 7.2A6 6 0 1 1 4 11m.7-3.8V3.8m0 3.4H8" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          </section>

          <section
            class="property-section"
            :class="{ 'is-locked': propertiesLocked }"
            :inert="propertiesLocked || undefined"
            :aria-disabled="propertiesLocked"
          >
            <div class="section-heading">
              <button
                class="section-name"
                type="button"
                :aria-expanded="isBeautyExpanded"
                aria-controls="beauty-properties"
                @click="isBeautyExpanded = !isBeautyExpanded"
              >
                <svg
                  class="section-chevron"
                  :class="{ collapsed: !isBeautyExpanded }"
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                >
                  <path d="m4.5 6 3.5 3.5L11.5 6" />
                </svg>
                <span>美颜</span>
              </button>
              <button
                class="reset-button"
                type="button"
                title="还原美颜参数"
                aria-label="还原美颜参数"
                :disabled="!isReady"
                @click="resetBeauty"
              >
                <svg aria-hidden="true" viewBox="0 0 20 20">
                  <path d="M4.7 7.2A6 6 0 1 1 4 11m.7-3.8V3.8m0 3.4H8" />
                </svg>
              </button>
            </div>

            <div
              v-show="isBeautyExpanded"
              id="beauty-properties"
              class="property-rows beauty-rows"
              :class="{ disabled: !isReady }"
            >
              <label class="property-row">
                <span class="property-label">LUT 风格</span>
                <select
                  v-model="beauty.lutStyle"
                  class="property-select"
                  @change="setLutStyle"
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
              </label>

              <div class="property-row">
                <span class="property-label">LUT 强度</span>
                <div class="range-control">
                  <input
                    class="effect-slider"
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    :value="beauty.lutIntensity"
                    @input="setBeautyPercent('lutIntensity', $event)"
                  />
                  <label class="value-field compact-value">
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="1"
                      :value="beauty.lutIntensity"
                      @input="setBeautyPercent('lutIntensity', $event)"
                    />
                    <em>%</em>
                  </label>
                </div>
              </div>

              <div class="skin-tone-settings">
                <div class="skin-tone-heading">
                  <span>肤色</span>
                </div>
                <div
                  class="skin-tone-swatches"
                  role="group"
                  aria-label="肤色选择"
                >
                  <button
                    v-for="option in SKIN_TONE_OPTIONS"
                    :key="option.value"
                    class="skin-tone-swatch"
                    :class="{
                      active: beauty.skinTone === option.value,
                      off: option.value === 'off',
                    }"
                    :style="{ '--swatch-color': option.color }"
                    type="button"
                    :title="option.label"
                    :aria-label="option.label"
                    :aria-pressed="beauty.skinTone === option.value"
                    @click="setSkinTone(option.value)"
                  ></button>
                </div>

                <template v-if="beauty.skinTone !== 'off'">
                  <div class="property-row skin-adjustment-row">
                    <span class="property-label">程度</span>
                    <div class="range-control">
                      <input
                        class="effect-slider"
                        type="range"
                        min="0"
                        max="100"
                        step="1"
                        :value="beauty.skinIntensity"
                        @input="setBeautyPercent('skinIntensity', $event)"
                      />
                      <label class="value-field compact-value">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="1"
                          :value="beauty.skinIntensity"
                          @input="setBeautyPercent('skinIntensity', $event)"
                        />
                      </label>
                    </div>
                  </div>
                </template>
              </div>

              <div class="property-row">
                <span class="property-label">磨皮</span>
                <div class="range-control">
                  <input
                    class="effect-slider"
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    :value="beauty.smoothing"
                    @input="setBeautyPercent('smoothing', $event)"
                  />
                  <label class="value-field compact-value">
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="1"
                      :value="beauty.smoothing"
                      @input="setBeautyPercent('smoothing', $event)"
                    />
                    <em>%</em>
                  </label>
                </div>
              </div>

              <div class="property-row">
                <span class="property-label">美白</span>
                <div class="range-control">
                  <input
                    class="effect-slider"
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    :value="beauty.whitening"
                    @input="setBeautyPercent('whitening', $event)"
                  />
                  <label class="value-field compact-value">
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="1"
                      :value="beauty.whitening"
                      @input="setBeautyPercent('whitening', $event)"
                    />
                    <em>%</em>
                  </label>
                </div>
              </div>

              <div class="property-row">
                <span class="property-label">饱和度</span>
                <div class="range-control">
                  <input
                    class="effect-slider"
                    type="range"
                    min="0"
                    max="200"
                    step="1"
                    :value="beauty.saturation"
                    @input="setBeautyPercent('saturation', $event)"
                  />
                  <label class="value-field compact-value">
                    <input
                      type="number"
                      min="0"
                      max="200"
                      step="1"
                      :value="beauty.saturation"
                      @input="setBeautyPercent('saturation', $event)"
                    />
                    <em>%</em>
                  </label>
                </div>
              </div>

              <label class="property-row stabilization-row">
                <span class="property-label">视频去抖动</span>
                <span class="checkbox-control">
                  <input
                    v-model="beauty.stabilization"
                    type="checkbox"
                    @change="emitTransform('beauty')"
                  />
                  <span aria-hidden="true"></span>
                </span>
              </label>

              <label class="property-row one-click-beauty-row">
                <span class="property-label">一键美颜</span>
                <span class="checkbox-control">
                  <input
                    v-model="beauty.oneClickBeauty"
                    type="checkbox"
                    @change="emitTransform('beauty')"
                  />
                  <span aria-hidden="true"></span>
                </span>
              </label>
            </div>
          </section>
        </div>
        <div class="properties-footer">
          <button
            class="property-footer-button"
            type="button"
            :disabled="materialResetLoading || projectReadOnly || onlineSource"
            @click="
              !projectReadOnly &&
              !onlineSource &&
              emit('material-reset-request')
            "
          >
            {{ materialResetLoading ? '编辑中…' : '编辑' }}
          </button>
          <button
            v-if="projectReadOnly && editAgainVisible"
            class="property-footer-button property-footer-button-primary"
            type="button"
            :disabled="editAgainLoading"
            @click="emit('edit-again-request')"
          >
            {{ editAgainLoading ? '处理中…' : '再次编辑' }}
          </button>
          <button
            v-else-if="!propertiesLocked"
            class="property-footer-button property-footer-button-primary"
            type="button"
            :disabled="!isReady || previewLoading || applyLoading"
            @click="requestFooterPrimaryAction"
          >
            {{ applyLoading ? '应用中…' : beautyPreviewVideoSource ? '应用' : '预览' }}
          </button>
        </div>
      </aside>
    </div>

  </section>
</template>

<style scoped>
.video-transformer {
  box-sizing: border-box;
  height: 100%;
  overflow: hidden;
  border: 1px solid rgba(74, 142, 255, 0.18);
  border-radius: 12px;
  background: rgba(3, 13, 37, 0.92);
}

.transform-error {
  margin: 0;
  padding: 8px 12px;
  color: #fecaca;
  background: rgba(127, 29, 29, 0.24);
  font-size: 11px;
}

.transform-workspace {
  position: relative;
  display: flex;
  height: 100%;
  min-height: 0;
  padding-right: 0;
  flex-direction: column;
  transition: padding-right 0.25s ease;
}

.transform-workspace.properties-open {
  padding-right: 232px;
}

.canvas-column {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  padding: 12px;
  background: #030d25;
  container-type: size;
}

.properties-panel-toggle {
  position: absolute;
  top: 50%;
  right: 0;
  z-index: 40;
  display: flex;
  width: 22px;
  height: 48px;
  align-items: center;
  justify-content: center;
  padding: 0;
  transform: translateY(-50%);
  border: 1px solid #454545;
  border-right: 0;
  border-radius: 10px 0 0 10px;
  color: #d7d7d7;
  background: rgba(31, 31, 31, 0.94);
  box-shadow: -4px 0 12px rgba(0, 0, 0, 0.28);
  cursor: pointer;
  transition:
    color 0.2s ease,
    background 0.2s ease;
}

.properties-panel-toggle:hover {
  color: #ffffff;
  background: #303030;
}

.properties-panel-toggle svg {
  width: 11px;
  height: 11px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.8;
}

.transform-timeline-slot {
  min-width: 0;
  flex: 0 0 auto;
  padding: 0 8px 6px;
  background: #030d25;
}

.transform-timeline-slot:empty {
  display: none;
}

.transform-timeline-slot :deep(.timeline-settings-track) {
  margin: 0;
}

.canvas-shell {
  position: relative;
  width: min(100cqw, var(--canvas-width-from-height));
  height: min(100cqh, var(--canvas-height-from-width));
  flex: 0 0 auto;
  aspect-ratio: var(--canvas-aspect-ratio);
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  background: #000000;
}

.online-video-download-button {
  position: absolute;
  z-index: 8;
  top: 14px;
  right: 14px;
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: 10px;
  color: white;
  background: rgb(12 15 22 / 78%);
  box-shadow: 0 8px 24px rgb(0 0 0 / 28%);
  backdrop-filter: blur(10px);
  cursor: pointer;
}

.online-video-download-button:hover:not(:disabled) {
  background: rgb(21 101 255 / 88%);
}

.online-video-download-button:disabled {
  opacity: 0.65;
  cursor: wait;
}

.online-video-download-button svg {
  width: 21px;
  height: 21px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.online-video-download-spinner {
  transform-origin: center;
  animation: online-video-download-spin 0.8s linear infinite;
}

@keyframes online-video-download-spin {
  to {
    transform: rotate(360deg);
  }
}

.canvas-shell :deep(.canvas-container) {
  width: 100% !important;
  height: 100% !important;
}

.canvas-shell :deep(.lower-canvas),
.canvas-shell :deep(.upper-canvas) {
  width: 100% !important;
  height: 100% !important;
}

.beauty-preview-media {
  position: absolute;
  z-index: 4;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  object-fit: cover;
}

.beauty-video-loading-overlay {
  position: absolute;
  z-index: 7;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: #f4f7ff;
  background: rgba(3, 8, 20, 0.72);
  backdrop-filter: blur(3px);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.beauty-video-loading-hourglass {
  width: 46px;
  height: 46px;
  overflow: visible;
  fill: none;
  stroke: #75a9ff;
  stroke-width: 3;
  stroke-linecap: round;
  stroke-linejoin: round;
  filter: drop-shadow(0 0 9px rgba(74, 142, 255, 0.65));
  animation: beauty-hourglass-flip 1.6s ease-in-out infinite;
}

.beauty-video-loading-hourglass .hourglass-sand {
  fill: #75a9ff;
  stroke: none;
  animation: beauty-hourglass-sand 1.6s ease-in-out infinite;
}

@keyframes beauty-hourglass-flip {
  0%,
  42% {
    transform: rotate(0deg);
  }
  58%,
  100% {
    transform: rotate(180deg);
  }
}

@keyframes beauty-hourglass-sand {
  0%,
  35% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
  65%,
  100% {
    opacity: 1;
  }
}

.empty-state {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 6px;
  color: rgba(217, 226, 255, 0.42);
  pointer-events: none;
}

.empty-state strong {
  color: rgba(217, 226, 255, 0.7);
  font-size: 13px;
}
.empty-state span {
  font-size: 10px;
}

.playback-overlay {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s ease;
}

.canvas-shell:hover .playback-overlay {
  opacity: 1;
}

.center-play-button {
  display: grid;
  width: 56px;
  height: 56px;
  padding: 0;
  place-items: center;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 50%;
  color: #ffffff;
  background: rgba(0, 0, 0, 0.48);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.34);
  pointer-events: auto;
}

.center-play-button svg {
  width: 30px;
  height: 30px;
  fill: currentColor;
}

.properties-panel {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 232px;
  min-width: 232px;
  display: flex;
  padding: 0;
  overflow: hidden;
  flex-direction: column;
  border-left: 1px solid #353535;
  color: #d7d7d7;
  background: #1f1f1f;
  opacity: 0;
  pointer-events: none;
  transform: translateX(100%);
  transition:
    transform 0.25s ease,
    opacity 0.2s ease;
}

.transform-workspace.properties-open .properties-panel {
  opacity: 1;
  pointer-events: auto;
  transform: translateX(0);
}

.properties-content {
  min-height: 0;
  flex: 1 1 auto;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-color: #555555 transparent;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
}

.property-section.is-locked {
  opacity: 0.5;
  pointer-events: none;
  user-select: none;
}

.properties-content::-webkit-scrollbar {
  width: 6px;
}

.properties-content::-webkit-scrollbar-track {
  background: transparent;
}

.properties-content::-webkit-scrollbar-thumb {
  border-radius: 3px;
  background: #555555;
}

.properties-titlebar {
  display: flex;
  flex: 0 0 auto;
  height: 30px;
  align-items: center;
  justify-content: space-between;
  padding: 0 10px;
  border-bottom: 1px solid #353535;
  color: #bdbdbd;
  font-size: 11px;
  font-weight: 600;
}

.material-reset-button {
  height: 21px;
  padding: 0 7px;
  border: 1px solid #4a4a4a;
  border-radius: 3px;
  color: #cfcfcf;
  background: #303030;
  font-size: 9px;
  font-weight: 600;
  cursor: pointer;
}

.material-reset-button:hover {
  border-color: #686868;
  color: #ffffff;
  background: #3a3a3a;
}

.properties-footer {
  display: grid;
  min-height: 50px;
  padding: 9px;
  flex: 0 0 auto;
  grid-template-columns: 1fr 1fr;
  align-items: center;
  gap: 7px;
  border-top: 1px solid #3a3a3a;
  background: #242424;
  box-shadow: 0 -5px 14px rgba(0, 0, 0, 0.18);
}

.properties-footer-single {
  grid-template-columns: 1fr;
}

.property-footer-button {
  height: 30px;
  padding: 0 8px;
  border: 1px solid #4a4a4a;
  border-radius: 3px;
  color: #d2d2d2;
  background: #303030;
  font-size: 10px;
  font-weight: 600;
}

.property-footer-button:hover {
  border-color: #626262;
  color: #ffffff;
  background: #3a3a3a;
}

.property-footer-button:disabled,
.material-reset-button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.property-footer-button:disabled:hover {
  border-color: #4a4a4a;
  color: #d2d2d2;
  background: #303030;
}

.property-footer-button-primary {
  border-color: #4a8eff;
  color: #ffffff;
  background: #3f78ca;
}

.property-footer-button-primary:hover {
  border-color: #75a9ff;
  background: #4a8eff;
}

.property-section {
  border-bottom: 1px solid #363636;
}

.section-heading {
  display: flex;
  height: 30px;
  align-items: center;
  justify-content: space-between;
  padding: 0 7px 0 5px;
  border-bottom: 1px solid #303030;
  background: #272727;
}

.section-name {
  display: flex;
  height: 100%;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  color: #e1e1e1;
  background: transparent;
  font-size: 11px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.section-name svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: #b8b8b8;
  stroke-width: 1.5;
}

.section-chevron {
  transition: transform 0.15s ease;
}

.section-chevron.collapsed {
  transform: rotate(-90deg);
}

.interview-property-rows {
  padding: 8px 9px 10px;
}

.interview-preview-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border: 1px solid #454545;
  border-radius: 5px;
  background: #191919;
}

.interview-sub-segment-section {
  margin: 8px 0;
}

.interview-sub-segment-title {
  margin-bottom: 5px;
  color: #a8a8a8;
  font-size: 10px;
  font-weight: 600;
}

.interview-sub-segment-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.interview-sub-segment-item {
  display: grid;
  width: 100%;
  min-height: 28px;
  padding: 4px 7px;
  grid-template-columns: 15px minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  border: 1px solid #3b3b3b;
  border-radius: 3px;
  color: #d7d7d7;
  background: #171717;
  font-size: 10px;
  text-align: left;
  cursor: pointer;
}

.interview-sub-segment-item:hover:not(:disabled),
.interview-sub-segment-item.is-selected {
  border-color: #4a8eff;
  background: #202b3d;
}

.interview-sub-segment-item:disabled {
  color: #aaa;
  cursor: default;
}

.interview-sub-segment-item svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.4;
}

.interview-sub-segment-item small {
  color: #888;
  font-size: 9px;
}

.interview-preview-tab {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 0;
  min-height: 26px;
  padding: 3px 2px;
  border: 1px solid transparent;
  border-radius: 3px;
  color: #ababab;
  background: transparent;
  font-size: 11px;
  font-weight: 500;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color 0.15s ease,
    background-color 0.15s ease,
    border-color 0.15s ease;
}

.interview-preview-tab:hover:not(.is-active):not(:disabled) {
  color: #e1e1e1;
  background: #2d2d2d;
}

.interview-preview-tab.is-active {
  border-color: #5b5b5b;
  color: #ffffff;
  background: #414141;
  box-shadow: 0 1px 2px #00000033;
}

.interview-preview-tab:focus-visible {
  outline: 2px solid #75a9ff;
  outline-offset: 1px;
}

.interview-preview-tab:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.interview-video-candidate-row {
  margin-bottom: 8px;
}

.interview-avatar-spinner {
  flex: none;
  width: 10px;
  height: 10px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-width: 2;
  animation: interview-avatar-spin 0.8s linear infinite;
}

@keyframes interview-avatar-spin {
  to { transform: rotate(360deg); }
}

.reset-button {
  display: grid;
  width: 23px;
  height: 23px;
  padding: 0;
  place-items: center;
  border: 0;
  border-radius: 3px;
  color: #a8a8a8;
  background: transparent;
}

.reset-button:hover:not(:disabled) {
  color: #ffffff;
  background: #383838;
}

.reset-button svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.45;
}

.property-rows {
  display: grid;
  gap: 3px;
  padding: 8px 9px 10px;
}

.property-rows.disabled {
  opacity: 0.48;
  pointer-events: none;
}

.property-row {
  display: grid;
  min-height: 29px;
  grid-template-columns: 55px minmax(0, 1fr);
  align-items: center;
  gap: 7px;
}

.property-label {
  overflow: hidden;
  color: #b5b5b5;
  font-size: 10px;
  line-height: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.position-fields {
  display: grid;
  min-width: 0;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
}

.rotation-control {
  display: grid;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr) 23px;
  align-items: center;
  gap: 4px;
}

.range-control {
  display: grid;
  min-width: 0;
  grid-template-columns: minmax(36px, 1fr) 50px;
  align-items: center;
  gap: 6px;
}

.property-select {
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

.property-select:hover,
.property-select:focus {
  border-color: #4a8eff;
}

.effect-slider {
  appearance: none;
  width: 100%;
  height: 2px;
  margin: 0;
  border-radius: 999px;
  outline: none;
  background: #3b3b3b;
  cursor: pointer;
}

.effect-slider::-webkit-slider-thumb {
  appearance: none;
  width: 8px;
  height: 14px;
  border: 0;
  border-radius: 3px;
  background: #f4f4f4;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.45);
}

.effect-slider::-moz-range-thumb {
  width: 8px;
  height: 14px;
  border: 0;
  border-radius: 3px;
  background: #f4f4f4;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.45);
}

.skin-tone-settings {
  display: grid;
  gap: 9px;
  padding: 5px 0 7px;
}

.skin-tone-heading {
  display: flex;
  align-items: center;
  gap: 5px;
  color: #bdbdbd;
  font-size: 10px;
}

.skin-tone-swatches {
  display: flex;
  align-items: center;
  gap: 12px;
}

.skin-tone-swatch {
  position: relative;
  display: grid;
  width: 25px;
  height: 25px;
  padding: 0;
  flex: 0 0 auto;
  place-items: center;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
}

.skin-tone-swatch::before {
  width: 19px;
  height: 19px;
  border-radius: 50%;
  background: var(--swatch-color);
  content: '';
}

.skin-tone-swatch:hover,
.skin-tone-swatch.active {
  border-color: #eeeeee;
  box-shadow: 0 0 0 1px #111111 inset;
}

.skin-tone-swatch.off::before {
  border: 1px solid #4a4a4a;
  background: transparent;
}

.skin-tone-swatch.off::after {
  position: absolute;
  width: 18px;
  height: 1px;
  background: #4a4a4a;
  content: '';
  transform: rotate(45deg);
}

.skin-adjustment-row {
  min-height: 27px;
}

.compact-value input {
  padding-right: 7px;
  text-align: center;
}

.checkbox-control {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  color: #9f9f9f;
  cursor: pointer;
}

.checkbox-control input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}

.checkbox-control > span {
  position: relative;
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
  border: 1px solid #555555;
  border-radius: 2px;
  background: #171717;
}

.checkbox-control input:checked + span {
  border-color: #4a8eff;
  background: #4a8eff;
}

.checkbox-control input:checked + span::after {
  position: absolute;
  top: 1px;
  left: 4px;
  width: 3px;
  height: 7px;
  border-right: 1.5px solid #ffffff;
  border-bottom: 1.5px solid #ffffff;
  content: '';
  transform: rotate(45deg);
}

.checkbox-control input:focus-visible + span {
  outline: 1px solid #8bb6ff;
  outline-offset: 1px;
}

.compact-field,
.value-field {
  position: relative;
  min-width: 0;
}

.compact-field small {
  position: absolute;
  top: 50%;
  left: 6px;
  z-index: 1;
  color: #777777;
  font-size: 8px;
  transform: translateY(-50%);
  pointer-events: none;
}

.compact-field input,
.value-field input {
  width: 100%;
  height: 25px;
  border: 1px solid #3b3b3b;
  outline: none;
  border-radius: 2px;
  color: #d7d7d7;
  background: #171717;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  appearance: textfield;
  -moz-appearance: textfield;
}

.compact-field input::-webkit-inner-spin-button,
.compact-field input::-webkit-outer-spin-button,
.value-field input::-webkit-inner-spin-button,
.value-field input::-webkit-outer-spin-button {
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
}

.compact-field input {
  padding: 0 4px 0 16px;
}

.value-field input {
  padding: 0 24px 0 7px;
}

.compact-field input:hover:not(:disabled),
.value-field input:hover:not(:disabled) {
  border-color: #505050;
}

.compact-field input:focus,
.value-field input:focus {
  border-color: #4a8eff;
  box-shadow: inset 0 -1px 0 #4a8eff;
}

.value-field em {
  position: absolute;
  top: 50%;
  right: 7px;
  color: #777777;
  font-size: 9px;
  font-style: normal;
  transform: translateY(-50%);
  pointer-events: none;
}

button:disabled,
input:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

</style>
