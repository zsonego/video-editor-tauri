export function normalizeAudioVolume(value, fallback = 100) {
  if (value === null || value === undefined || value === '') return fallback;
  const volume = Number(value);
  return Number.isFinite(volume) ? Math.max(0, Math.min(100, Math.round(volume))) : fallback;
}

// Only direct tracks in the project template; never infer a background track.
export function parseProjectAudioTracks(xmlContent, Parser = globalThis.DOMParser) {
  const empty = { background: null, recording: null };
  if (!xmlContent) return empty;
  const xml = new Parser().parseFromString(xmlContent, 'text/xml');
  if (xml.querySelector('parsererror')) return empty;
  const child = (node, name) => Array.from(node?.children || []).find((item) => item.tagName === name);
  const time = (node, name) => {
    const value = node.getAttribute(name)?.trim();
    return value ? Number(value) : NaN;
  };
  const template = xml.documentElement.tagName === 'template' ? xml.documentElement : child(xml.documentElement, 'template');
  const tracks = child(template, 'tracks');
  const track = (id) => Array.from(tracks?.children || []).find((item) => item.tagName === 'track' && item.getAttribute('id') === id);
  const background = track('audio-bg');
  const recording = track('recording');
  return {
    background: background ? {
      volume: normalizeAudioVolume(background.getAttribute('volumn')),
      filepath: child(background, 'filepath')?.textContent.trim() || '',
    } : null,
    recording: recording ? {
      volume: normalizeAudioVolume(recording.getAttribute('volumn')),
      clips: Array.from(recording.children).filter((item) => item.tagName === 'clip').map((item, index) => ({
        xmlIndex: index,
        ...(item.getAttribute('id') ? { assetId: item.getAttribute('id') } : {}),
        ...(child(item, 'narration')?.textContent.trim() ? { narration: child(item, 'narration').textContent.trim() } : {}),
        startTimeMs: time(item, 'starttime'),
        endTimeMs: time(item, 'endtime'),
        volume: normalizeAudioVolume(item.getAttribute('volumn')),
        filepath: child(item, 'filepath')?.textContent.trim() || '',
        optionId: item.getAttribute('data-audio-option') || '',
      })).filter((clip) => Number.isFinite(clip.startTimeMs) && Number.isFinite(clip.endTimeMs) && clip.startTimeMs >= 0 && clip.endTimeMs > clip.startTimeMs),
    } : null,
  };
}

// Re-opening a project does not retain the in-memory narration scene plan.
// Rebuild fixed, playable timeline clips from the audio already persisted in XML.
// Empty recording placeholders are intentionally ignored.
export function buildNarrationTimelineFromRecording(recording) {
  return (recording?.clips || []).flatMap((clip, index) => {
    const filepath = String(clip?.filepath || '').trim();
    if (!filepath) return [];

    const xmlIndex = Number.isInteger(clip?.xmlIndex) ? clip.xmlIndex : index;
    const id = `narration-clip-${xmlIndex}`;
    const narration = String(clip?.narration || '').trim();
    const optionId = String(clip?.optionId || '').trim() || `${id}-saved`;
    const label = narration || `旁白 ${xmlIndex + 1}`;

    return [{
      id,
      name: label,
      startTimeMs: clip.startTimeMs,
      endTimeMs: clip.endTimeMs,
      volume: normalizeAudioVolume(clip.volume),
      filepath,
      xmlIndex,
      selectable: false,
      selectedOptionId: optionId,
      options: [{
        id: optionId,
        label,
        audioText: narration,
        audioUrl: filepath,
      }],
    }];
  });
}

// Sum clip lengths, not the video duration or the span between the first and last clip.
// Gaps are excluded; overlapping clips are each counted as defined in the template.
export function getNarrationExpectedTimeMs(xmlContent, Parser = globalThis.DOMParser) {
  const recording = parseProjectAudioTracks(xmlContent, Parser).recording;
  return (recording?.clips || []).reduce(
    (total, clip) => total + clip.endTimeMs - clip.startTimeMs,
    0,
  );
}

export function restoreNarrationAudio(plan, savedRecording) {
  const selectable = String(plan.type ?? '').trim() === '4';
  return plan.clips.map((clip, index) => {
    const saved = savedRecording?.clips?.[index];
    const sameTime = saved?.startTimeMs === clip.startTimeMs && saved?.endTimeMs === clip.endTimeMs;
    const options = selectable ? clip.options : clip.options.slice(0, 1);
    const restored = sameTime && options.find((option) => option.id === saved.optionId || option.audioUrl === saved.filepath);
    const selected = restored || options[0];
    return {
      ...clip,
      options,
      selectable,
      xmlIndex: index,
      selectedOptionId: selected?.id || '',
      volume: sameTime ? saved.volume : 100,
      // A restored downloaded selection must not be turned back into a URL by a volume change.
      filepath: restored ? saved.filepath : selected?.audioUrl || '',
    };
  });
}

export function mergeProjectAudioPatches(previous = {}, next = {}) {
  const merged = { ...previous, ...next };
  const updates = new Map();
  for (const update of [...(next.clips ? [] : previous.clipUpdates || []), ...(next.clipUpdates || [])]) {
    const key = `${update.index}:${update.startTimeMs}:${update.endTimeMs}`;
    updates.set(key, { ...updates.get(key), ...update });
  }
  merged.clipUpdates = Array.from(updates.values());
  // Fold edits made immediately after a plan arrived into that same full clip write.
  if (merged.clips) {
    merged.clips = merged.clips.map((clip, index) => {
      const update = updates.get(`${index}:${clip.startTimeMs}:${clip.endTimeMs}`);
      if (!update) return clip;
      const { index: _index, ...fields } = update;
      return { ...clip, ...fields };
    });
    merged.clipUpdates = [];
  }
  const interviewUpdates = new Map();
  for (const update of [
    ...(previous.interviewSegmentUpdates || []),
    ...(next.interviewSegmentUpdates || []),
  ]) {
    const key = `${String(update.mediaAssetId || '')}:${Number(update.segmentIndex)}`;
    interviewUpdates.set(key, { ...interviewUpdates.get(key), ...update });
  }
  merged.interviewSegmentUpdates = Array.from(interviewUpdates.values());
  return merged;
}

// Payloads capture their own project directory. Navigating cannot redirect a pending save.
// Failed patches remain queued, and flush() fails so composing never silently uses stale audio.
export function createProjectAudioWriter({ save, onSaved, onError, delay = 250 }) {
  const pending = new Map();
  let timer = null;
  let inFlight = null;
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      while (pending.size) {
        const [projectDir, patch] = pending.entries().next().value;
        pending.delete(projectDir);
        try {
          const xml = await save(projectDir, patch);
          onSaved?.(projectDir, xml);
        } catch (error) {
          pending.set(projectDir, mergeProjectAudioPatches(patch, pending.get(projectDir)));
          throw error;
        }
      }
    })().finally(() => { inFlight = null; });
    return inFlight;
  };
  return {
    queue(projectDir, patch) {
      if (!projectDir) return;
      pending.set(projectDir, mergeProjectAudioPatches(pending.get(projectDir), patch));
      clearTimeout(timer);
      timer = setTimeout(() => { void flush().catch(onError || (() => {})); }, delay);
    },
    flush,
  };
}
