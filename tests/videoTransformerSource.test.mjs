import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compileScript, parse } from 'vue/compiler-sfc';

const source = readFileSync(
  new URL('../src/components/VideoTransformer.vue', import.meta.url),
  'utf8',
);
const { descriptor } = parse(source);
const script = compileScript(descriptor, { id: 'video-transformer-source-test' });
const functionCode = (name) => {
  const node = script.scriptSetupAst.find(
    (item) => item.type === 'FunctionDeclaration' && item.id.name === name,
  );
  assert.ok(node, name);
  return descriptor.scriptSetup.content.slice(node.start, node.end);
};

test('online interview video uses the native localhost proxy after configuring listeners', async () => {
  const calls = [];
  const video = {
    set preload(value) { calls.push(['preload', value]); },
    set playsInline(value) { calls.push(['playsInline', value]); },
    set crossOrigin(value) { calls.push(['crossOrigin', value]); },
    set src(value) { calls.push(['src', value]); },
    addEventListener(type) { calls.push(['listener', type]); },
  };
  const context = {
    document: {
      createElement(tagName) {
        assert.equal(tagName, 'video');
        return video;
      },
    },
    disposeVideo: () => calls.push(['dispose']),
    errorMessage: { value: 'old error' },
    fabricCanvas: null,
    sourceRevision: 3,
    videoElement: null,
    prepareInitialVideoFrame: () => calls.push(['prepare']),
    onVideoPlay() {},
    onVideoPause() {},
    emitTimeUpdate() {},
    onVideoError() {},
    props: {
      onlineSource: true,
      interviewSource: true,
      sourceName: '采访视频 1',
    },
    invoke: async (command, args) => {
      calls.push(['invoke', command, args.sourceUrl]);
      return {
        proxyUrl:
          'http://127.0.0.1:32146/v1/interview-media/abcdef0123456789',
      };
    },
  };
  const loadSource = runInNewContext(
    `${functionCode('resolvePlaybackSource')}\n${functionCode('loadSource')}\nloadSource`,
    context,
  );

  await loadSource('https://aicutx.bj.bcebos.com/aicut/interview.mp4?authorization=signed');

  const sourceIndex = calls.findIndex(([name]) => name === 'src');
  const crossOriginIndex = calls.findIndex(([name]) => name === 'crossOrigin');
  const errorListenerIndex = calls.findIndex(
    ([name, type]) => name === 'listener' && type === 'error',
  );
  assert.ok(sourceIndex > crossOriginIndex);
  assert.ok(sourceIndex > errorListenerIndex);
  assert.deepEqual(calls.find(([name]) => name === 'invoke'), [
    'invoke',
    'register_interview_media_proxy',
    'https://aicutx.bj.bcebos.com/aicut/interview.mp4?authorization=signed',
  ]);
  assert.deepEqual(calls[sourceIndex], [
    'src',
    'http://127.0.0.1:32146/v1/interview-media/abcdef0123456789',
  ]);
  assert.equal(context.videoElement, video);
  assert.equal(context.errorMessage.value, '');
});
