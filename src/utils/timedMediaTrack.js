const clampVolume = (value) => {
  const volume = Number(value);
  return Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;
};

export function createTimedMediaTrackPlayer({
  createMedia,
  requestFrame = (callback) => globalThis.requestAnimationFrame(callback),
  cancelFrame = (frame) => globalThis.cancelAnimationFrame(frame),
  now = () => globalThis.performance.now(),
  setTimer = (callback, delay) => globalThis.setTimeout(callback, delay),
  clearTimer = (timer) => globalThis.clearTimeout(timer),
  metadataTimeoutMs = 15000,
  maxFallbackAttempts = 1,
  getFallbackSource = null,
  getVolume = () => 1,
  onTime = () => {},
  onPlayingChange = () => {},
  onError = () => {},
} = {}) {
  let generation = 0;
  let playing = false;
  let frame = null;
  let media = null;
  let activeClip = null;
  let playlist = [];
  let totalDurationMs = 0;

  const setPlaying = (value) => {
    if (playing === value) return;
    playing = value;
    onPlayingChange(value);
  };

  const cancelScheduledFrame = () => {
    if (frame === null) return;
    cancelFrame(frame);
    frame = null;
  };

  const releaseMedia = () => {
    if (!media) return;
    media.onended = null;
    media.onerror = null;
    media.pause?.();
    media.removeAttribute?.('src');
    media.load?.();
    media = null;
    activeClip = null;
  };

  const stop = () => {
    generation += 1;
    cancelScheduledFrame();
    releaseMedia();
    setPlaying(false);
  };

  const fail = (error, token) => {
    if (token !== generation) return;
    stop();
    onError(error instanceof Error ? error : new Error(String(error || '轨道媒体播放失败')));
  };

  const waitForMetadata = (candidate, token) => {
    if (candidate.readyState >= 1) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let timer = null;
      const cleanup = () => {
        if (timer !== null) clearTimer(timer);
        candidate.removeEventListener?.('loadedmetadata', handleMetadata);
        candidate.removeEventListener?.('error', handleError);
      };
      const handleMetadata = () => {
        cleanup();
        resolve();
      };
      const handleError = () => {
        cleanup();
        reject(new Error('轨道媒体加载失败'));
      };
      candidate.addEventListener?.('loadedmetadata', handleMetadata, { once: true });
      candidate.addEventListener?.('error', handleError, { once: true });
      timer = setTimer(() => {
        cleanup();
        reject(new Error('轨道媒体加载超时'));
      }, metadataTimeoutMs);
      candidate.load?.();
      if (token !== generation) {
        cleanup();
        resolve();
      }
    });
  };

  const finish = (timeMs) => {
    onTime(Math.max(0, timeMs) / 1000);
    stop();
  };

  let continueAt;

  const startGap = (startTimeMs, endTimeMs, token) => {
    releaseMedia();
    const safeEnd = Math.max(startTimeMs, endTimeMs);
    const startedAt = now();
    const tick = () => {
      if (token !== generation || !playing) return;
      const currentTimeMs = Math.min(safeEnd, startTimeMs + Math.max(0, now() - startedAt));
      onTime(currentTimeMs / 1000);
      if (currentTimeMs >= safeEnd - 0.5) {
        frame = null;
        void continueAt(safeEnd, token).catch((error) => fail(error, token));
        return;
      }
      frame = requestFrame(tick);
    };
    frame = requestFrame(tick);
  };

  const startClip = async (
    clip,
    startTimeMs,
    token,
    fallbackAttempt = 0,
    attemptedSources = new Set(),
  ) => {
    releaseMedia();
    const candidate = createMedia?.(clip);
    if (!candidate) throw new Error(`${clip.name || '轨道片段'}无法创建播放器`);
    media = candidate;
    activeClip = clip;
    candidate.preload = 'auto';
    candidate.src = clip.source;
    attemptedSources.add(String(clip.source || ''));

    const retryWithFallback = async (error) => {
      if (
        typeof getFallbackSource !== 'function' ||
        fallbackAttempt >= Math.max(0, Number(maxFallbackAttempts) || 0)
      ) {
        return false;
      }
      let fallbackSource;
      try {
        fallbackSource = String(await getFallbackSource(clip, {
          attempt: fallbackAttempt,
          error,
          source: clip.source,
        }) || '').trim();
      } catch (fallbackError) {
        throw new Error(
          `${clip.name || '轨道片段'}备用地址获取失败：${fallbackError?.message || String(fallbackError)}`,
        );
      }
      if (token !== generation) return true;
      if (!fallbackSource || attemptedSources.has(fallbackSource)) return false;
      releaseMedia();
      await startClip(
        { ...clip, source: fallbackSource },
        startTimeMs,
        token,
        fallbackAttempt + 1,
        attemptedSources,
      );
      return true;
    };

    try {
      await waitForMetadata(candidate, token);
    } catch (error) {
      if (await retryWithFallback(error)) return;
      throw new Error(`${clip.name || '轨道片段'}加载失败：${error?.message || String(error)}`);
    }
    if (token !== generation || media !== candidate) return;

    const relativeSeconds = Math.max(0, (startTimeMs - clip.startTimeMs) / 1000);
    try { candidate.currentTime = relativeSeconds; } catch { /* Metadata is ready; play() will surface unusable media. */ }
    candidate.volume = clampVolume(getVolume(clip));
    try {
      await candidate.play();
    } catch (error) {
      if (await retryWithFallback(error)) return;
      throw new Error(`${clip.name || '轨道片段'}播放失败：${error?.message || String(error)}`);
    }
    if (token !== generation || media !== candidate) {
      candidate.pause?.();
      return;
    }

    candidate.onended = () => {
      if (token !== generation || media !== candidate) return;
      cancelScheduledFrame();
      const endedAt = Math.min(
        clip.endTimeMs,
        clip.startTimeMs + Math.max(0, Number(candidate.currentTime) || 0) * 1000,
      );
      startGap(endedAt, clip.endTimeMs, token);
    };
    candidate.onerror = () => fail(new Error(`${clip.name || '轨道片段'}播放失败`), token);

    const tick = () => {
      if (token !== generation || !playing || media !== candidate) return;
      const mediaTimeMs = Math.max(0, Number(candidate.currentTime) || 0) * 1000;
      const currentTimeMs = Math.min(clip.endTimeMs, clip.startTimeMs + mediaTimeMs);
      onTime(currentTimeMs / 1000);
      if (currentTimeMs >= clip.endTimeMs - 0.5) {
        frame = null;
        releaseMedia();
        void continueAt(clip.endTimeMs, token).catch((error) => fail(error, token));
        return;
      }
      frame = requestFrame(tick);
    };
    frame = requestFrame(tick);
  };

  continueAt = async (requestedTimeMs, token) => {
    if (token !== generation || !playing) return;
    const timeMs = Math.max(0, Math.min(totalDurationMs, requestedTimeMs));
    if (timeMs >= totalDurationMs - 0.5) {
      finish(totalDurationMs);
      return;
    }

    const current = playlist.find(
      (clip) => clip.startTimeMs <= timeMs && timeMs < clip.endTimeMs,
    );
    if (current?.source) {
      await startClip(current, timeMs, token);
      return;
    }

    const nextStart = playlist.find((clip) => clip.startTimeMs > timeMs)?.startTimeMs;
    const boundary = current
      ? current.endTimeMs
      : Number.isFinite(nextStart) ? nextStart : totalDurationMs;
    startGap(timeMs, Math.min(totalDurationMs, boundary), token);
  };

  const play = async ({ clips = [], startTimeMs = 0, durationMs = 0 } = {}) => {
    stop();
    playlist = clips
      .map((clip, index) => ({ ...clip, order: index }))
      .filter((clip) => Number.isFinite(clip.startTimeMs) && Number.isFinite(clip.endTimeMs) &&
        clip.startTimeMs >= 0 && clip.endTimeMs > clip.startTimeMs)
      .sort((left, right) => left.startTimeMs - right.startTimeMs || left.order - right.order);
    totalDurationMs = Math.max(0, Number(durationMs) || 0);
    if (!playlist.length || totalDurationMs <= 0) return false;

    const token = generation;
    const safeStart = Math.max(0, Math.min(totalDurationMs, Number(startTimeMs) || 0));
    setPlaying(true);
    onTime(safeStart / 1000);
    try {
      await continueAt(safeStart, token);
    } catch (error) {
      fail(error, token);
      return false;
    }
    return token === generation && playing;
  };

  const syncVolume = () => {
    if (media && activeClip) media.volume = clampVolume(getVolume(activeClip));
  };

  return {
    play,
    stop,
    syncVolume,
    get playing() { return playing; },
  };
}
