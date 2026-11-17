import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compileScript, parse } from 'vue/compiler-sfc';

const source = readFileSync(new URL('../src/views/WorkspacePage.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'interview-track-bos-fallback-test' });

function functionCode(name) {
  const node = script.scriptSetupAst.find(
    (item) => item.type === 'FunctionDeclaration' && item.id.name === name,
  );
  assert.ok(node, name);
  return descriptor.scriptSetup.content.slice(node.start, node.end);
}

function harness(cacheMode = 'assets-online') {
  const requests = [];
  const proxyRequests = [];
  const context = {
    activeTemplateLocalInfo: { value: { cacheMode } },
    supportsTemplateOnlineFallback: (info) => ['assets-online', 'row-online'].includes(info?.cacheMode),
    getTemplateAssetRemoteInfo: (filePath) => ({
      objectPath: `template-bucket/100/${String(filePath).replaceAll('\\', '/').split('/').pop()}`,
    }),
    getTemplateOnlineUrl: async (objectPath, options) => {
      requests.push({ objectPath, ...options });
      return { url: `https://bos.example.test/${objectPath}?fresh=${options.force}` };
    },
    interviewMediaProxyUrlCache: new Map(),
    interviewMediaProxyRequests: new Map(),
    invoke: async (command, args) => {
      proxyRequests.push({ command, ...args });
      return {
        proxyUrl: 'http://127.0.0.1:32146/v1/interview-media/abcdef',
      };
    },
  };
  const functions = [
    'resolveInterviewMediaProxySource',
    'isTemplateNarrationBosFallbackPath',
    'getNarrationTrackBosObjectPath',
    'getNarrationTrackFallbackSource',
  ].map(functionCode).join('\n');
  const bindings = runInNewContext(
    `${functions}; ({ resolveInterviewMediaProxySource, isTemplateNarrationBosFallbackPath, getNarrationTrackBosObjectPath, getNarrationTrackFallbackSource })`,
    context,
  );
  return { ...bindings, requests, proxyRequests };
}

test('template interview audio and video paths are eligible for BOS playback fallback', () => {
  const h = harness();
  assert.equal(
    h.getNarrationTrackBosObjectPath({ filepath: 'template/assets/DN001.mp4' }),
    'template-bucket/100/DN001.mp4',
  );
  assert.equal(
    h.getNarrationTrackBosObjectPath({
      filepath: 'C:\\Users\\tester\\AppData\\Local\\aicut\\template\\100\\assets\\voice.wav',
    }),
    'template-bucket/100/voice.wav',
  );
  assert.equal(
    h.getNarrationTrackBosObjectPath({
      filepath: '/Users/tester/Library/Application Support/aicut/template/100/assets/DN002.mp4',
    }),
    'template-bucket/100/DN002.mp4',
  );
});

test('generated project media and existing online URLs never use the template BOS fallback', () => {
  const h = harness();
  assert.equal(
    h.getNarrationTrackBosObjectPath({
      filepath: '/Users/tester/Library/Application Support/aicut/project/100-200/media/interview-video-a.mp4',
    }),
    '',
  );
  assert.equal(
    h.getNarrationTrackBosObjectPath({ filepath: 'https://media.example.test/ready.mp4' }),
    '',
  );
  assert.equal(harness('legacy-full').getNarrationTrackBosObjectPath({ filepath: 'assets/DN001.mp4' }), '');
});

test('a second BOS fallback request forces a fresh signed URL', async () => {
  const h = harness();
  const clip = { filepath: 'template/assets/DN001.mp4' };
  const first = await h.getNarrationTrackFallbackSource(clip, { attempt: 0 });
  const second = await h.getNarrationTrackFallbackSource(clip, { attempt: 1 });
  assert.match(first, /fresh=false$/);
  assert.match(second, /fresh=true$/);
  assert.deepEqual(h.requests, [
    { objectPath: 'template-bucket/100/DN001.mp4', force: false },
    { objectPath: 'template-bucket/100/DN001.mp4', force: true },
  ]);
});

test('generated interview track media falls back through the native localhost proxy', async () => {
  const h = harness();
  const source =
    'https://aicutx.bj.bcebos.com/aicut/interview.mp4?authorization=signed';
  const proxied = await h.getNarrationTrackFallbackSource({
    segmentId: 'interview-segment-0-0',
    filepath: source,
  });
  assert.equal(
    proxied,
    'http://127.0.0.1:32146/v1/interview-media/abcdef',
  );
  assert.deepEqual(h.proxyRequests, [
    {
      command: 'register_interview_media_proxy',
      sourceUrl: source,
    },
  ]);
});
