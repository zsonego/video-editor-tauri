import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { computed, ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';

test('narration timeline restores persisted XML audio until the API plan arrives', () => {
  // Evaluate the actual component binding, without mounting the Tauri workspace or
  // duplicating its data-source logic in the test.
  const source = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id: 'narration-timeline-test' });
  const declaration = script.scriptSetupAst
    .filter((node) => node.type === 'VariableDeclaration')
    .flatMap((node) => node.declarations)
    .find((node) => node.id.name === 'narrationTimelineClips');
  assert.ok(declaration);
  const narrationScenePlan = ref(null);
  const projectAudioTracks = ref({ recording: { clips: [
    { xmlIndex: 0, startTimeMs: 0, endTimeMs: 11000, filepath: 'voice1.mp3' },
    { xmlIndex: 1, startTimeMs: 11000, endTimeMs: 21000, filepath: 'voice3.mp3' },
  ] } });
  const timeline = runInNewContext(
    descriptor.scriptSetup.content.slice(declaration.init.start, declaration.init.end),
    { computed, narrationScenePlan, projectAudioTracks, activeTemplateLocalInfo: ref(null),
      hasSpecialMediaAsset: () => false, getInterviewTimelineClips: () => [],
      buildNarrationTimelineFromRecording: (recording) => recording?.clips?.filter((clip) => clip.filepath) || [] },
  );

  assert.equal(timeline.value.length, 2);
  assert.equal(timeline.value[0].filepath, 'voice1.mp3');
  narrationScenePlan.value = { type: 1, clips: [{ id: 'api-clip', startTimeMs: 5000, endTimeMs: 8000 }] };
  assert.equal(timeline.value.length, 1);
  assert.equal(timeline.value[0].id, 'api-clip');
  narrationScenePlan.value = { type: 1, clips: [] };
  assert.equal(timeline.value.length, 0);
  narrationScenePlan.value = null;
  assert.equal(timeline.value.length, 2);
  assert.equal(projectAudioTracks.value.recording.clips.length, 2);
});
