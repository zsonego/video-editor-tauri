import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { compile, createSSRApp, h, ref } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { renderToString } from 'vue/server-renderer';

const source = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
const compiled = compileScript(descriptor, { id: 'storage-startup-app-test' });
const code = descriptor.scriptSetup.content;
const ast = compiled.scriptSetupAst;
const stateNames = new Set([
  'storageStartupReady', 'finishStorageStartup', 'storageStartupCompletion', 'appUnmounted',
  'appBootLoading', 'appBootReady', 'appBootVisible', 'appBootProgress', 'appBootStatus',
  'appBootPhase', 'appBootDownloadedBytes', 'appBootTotalBytes', 'appBootError',
  'activeRuntimeDownloadId', 'unlistenRuntimeProgress',
]);
const stateCode = ast.filter((node) => node.type === 'VariableDeclaration' &&
  node.declarations.some((declaration) => stateNames.has(declaration.id.name)))
  .map((node) => code.slice(node.start, node.end)).join('\n');
const functionCode = (name) => {
  const declaration = ast.find((node) => node.type === 'FunctionDeclaration' && node.id.name === name);
  assert.ok(declaration, `missing App function: ${name}`);
  return code.slice(declaration.start, declaration.end);
};
const lifecycleCode = ast.filter((node) => node.type === 'ExpressionStatement' &&
  node.expression.type === 'CallExpression' && ['onMounted', 'onBeforeUnmount'].includes(node.expression.callee.name))
  .map((node) => code.slice(node.start, node.end)).join('\n');
const templateRender = compile(descriptor.template.content);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness({ runtimeEnabled = true, native = true, checkRuntime = async () => true } = {}) {
  const mounted = [];
  const unmounted = [];
  const calls = [];
  let bindings;
  const context = {
    ref,
    onMounted: (callback) => mounted.push(callback),
    onBeforeUnmount: (callback) => unmounted.push(callback),
    WINDOWS_RUNTIME_AUTO_DOWNLOAD_ENABLED: runtimeEnabled,
    window: native ? { __TAURI_INTERNALS__: {} } : {},
    invoke: async (command) => { calls.push(['invoke', command]); return checkRuntime(command); },
    listen: async (event, callback) => {
      calls.push(['listen', event]);
      context.progress = callback;
      return () => calls.push(['unlisten', event]);
    },
    prepareWindowsRuntime: async () => {
      calls.push(['prepare-runtime']);
      bindings.appBootReady.value = true;
    },
    refreshStartupPermissions: async () => { calls.push(['refresh-permissions']); },
  };
  bindings = runInNewContext(`
    ${stateCode}
    ${functionCode('handleStorageStartupReady')}
    ${functionCode('runtimeErrorMessage')}
    ${lifecycleCode}
    ({ storageStartupReady, storageStartupCompletion, appBootReady, appBootVisible,
      appBootLoading, appBootProgress, appBootStatus, appBootError, appBootPhase,
      appBootDownloadedBytes, appBootTotalBytes, activeRuntimeDownloadId,
      handleStorageStartupReady });
  `, context);
  let pending;
  return {
    ...bindings, calls,
    mount() {
      assert.equal(pending, undefined, 'App should mount only once');
      pending = mounted.map((callback) => callback());
      return pending;
    },
    settled: () => Promise.all(pending || []),
    unmount: () => unmounted.forEach((callback) => callback()),
  };
}

async function renderApp({ bootReady, storageReady, token } = {}) {
  const bindings = {
    appBootReady: ref(Boolean(bootReady)), storageStartupReady: ref(Boolean(storageReady)),
    appBootVisible: ref(false), appBootLoading: ref(false), appBootError: ref(''),
    appBootProgress: ref(0), appBootStatus: ref(''), appBootByteProgress: ref(''),
    routeViewListeners: ref({}),
    // Token deliberately does not participate in the host or startup gate.
    token,
    handleStorageStartupReady() {}, handleSessionExpiredConfirm() {}, prepareWindowsRuntime() {},
  };
  return renderToString(createSSRApp({
    components: {
      StorageCleanupDialogHost: { setup: () => () => h('aside', { 'data-test': 'cleanup-host' }) },
      RouterView: { setup: () => () => h('main', { 'data-test': 'route-view' }) },
      SessionExpiredDialogHost: { setup: () => () => h('aside', { 'data-test': 'session-host' }) },
      SystemMessageHost: { setup: () => () => h('aside', { 'data-test': 'message-host' }) },
    },
    setup: () => bindings,
    render: templateRender,
  }));
}

test('startup storage readiness is false from setup, before mounted callbacks or authenticated routes can start', () => {
  const app = harness();
  assert.equal(app.storageStartupReady.value, false);
  assert.equal(app.appBootReady.value, false);
  assert.deepEqual(app.calls, []);
  app.mount();
  assert.equal(app.storageStartupReady.value, false);
  assert.equal(app.appBootReady.value, false);
  assert.deepEqual(app.calls, []);
  app.unmount();
});

test('the cleanup host is top-level and unconditional, outside RouterView and runtime overlay, with no token dependency', async () => {
  const host = descriptor.template.ast.children.find((node) => node.type === 1 && node.tag === 'StorageCleanupDialogHost');
  assert.ok(host, 'cleanup host must be a direct App template child');
  assert.equal(host.props.some((prop) => prop.type === 7 && ['if', 'show'].includes(prop.name)), false);
  const ready = host.props.find((prop) => prop.type === 7 && prop.name === 'on' && prop.arg?.content === 'ready');
  assert.equal(ready?.exp?.content, 'handleStorageStartupReady');
  const router = descriptor.template.ast.children.find((node) => node.type === 1 && node.tag === 'RouterView');
  const condition = router?.props.find((prop) => prop.type === 7 && prop.name === 'if');
  assert.equal(condition?.exp?.content, 'appBootReady && storageStartupReady');

  for (const token of [null, 'stored-token']) {
    for (const bootReady of [false, true]) {
      for (const storageReady of [false, true]) {
        const html = await renderApp({ token, bootReady, storageReady });
        assert.match(html, /data-test="cleanup-host"/);
        assert.equal(html.includes('data-test="route-view"'), bootReady && storageReady,
          'routes must remain unmounted until both independent startup gates are ready');
      }
    }
  }
});

test('runtime checking and permission refresh remain completely deferred until the host releases readiness', async () => {
  const runtime = deferred();
  const app = harness({ checkRuntime: () => runtime.promise });
  app.mount();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(app.calls, []);
  assert.equal(app.storageStartupReady.value, false);

  app.handleStorageStartupReady();
  assert.equal(app.storageStartupReady.value, true);
  await Promise.resolve();
  assert.deepEqual(app.calls, [['invoke', 'is_windows_runtime_ready'], ['refresh-permissions']]);
  assert.equal(app.appBootReady.value, false, 'storage readiness alone cannot mount routes before runtime readiness');
  runtime.resolve(true);
  await app.settled();
  assert.equal(app.appBootReady.value, true);
});

test('host ready events release non-native and disabled-runtime startup without native calls or duplicate initialization', async () => {
  for (const configuration of [{ native: false, runtimeEnabled: true }, { native: true, runtimeEnabled: false }]) {
    const app = harness(configuration);
    app.mount();
    assert.deepEqual(app.calls, []);
    // The same ready event is used for sufficient space, non-native and check-error release.
    app.handleStorageStartupReady();
    app.handleStorageStartupReady();
    await app.settled();
    assert.equal(app.storageStartupReady.value, true);
    assert.equal(app.appBootReady.value, true);
    assert.deepEqual(app.calls, [['refresh-permissions']]);
    app.handleStorageStartupReady();
    await Promise.resolve();
    assert.deepEqual(app.calls, [['refresh-permissions']]);
  }
});

test('a ready event emitted before App mounted hooks still releases both deferred initializers exactly once', async () => {
  const app = harness();
  app.handleStorageStartupReady();
  assert.equal(app.storageStartupReady.value, true);
  assert.deepEqual(app.calls, []);
  app.mount();
  await app.settled();
  assert.deepEqual(app.calls, [['invoke', 'is_windows_runtime_ready'], ['refresh-permissions']]);
  app.handleStorageStartupReady();
  assert.equal(app.calls.length, 2);
});

test('a missing runtime starts progress listening and preparation only after storage cleanup closes', async () => {
  const app = harness({ checkRuntime: async () => false });
  app.mount();
  await Promise.resolve();
  assert.deepEqual(app.calls, []);
  app.handleStorageStartupReady();
  await app.settled();
  assert.deepEqual(app.calls.filter(([kind]) => kind !== 'refresh-permissions'), [
    ['invoke', 'is_windows_runtime_ready'],
    ['listen', 'windows-runtime-download-progress'],
    ['prepare-runtime'],
  ]);
  assert.equal(app.appBootReady.value, true);
  app.unmount();
  assert.deepEqual(app.calls.at(-1), ['unlisten', 'windows-runtime-download-progress']);
});

test('runtime-check failures do not reset storage readiness or suppress the independent permission initializer', async () => {
  const app = harness({ checkRuntime: async () => { throw new Error('native runtime check failed'); } });
  app.mount();
  app.handleStorageStartupReady();
  await app.settled();
  assert.equal(app.storageStartupReady.value, true);
  assert.equal(app.appBootReady.value, false);
  assert.equal(app.appBootVisible.value, true);
  assert.equal(app.appBootError.value, 'native runtime check failed');
  assert.equal(app.calls.some(([kind]) => kind === 'refresh-permissions'), true);
});

test('unmounting before cleanup readiness suppresses late runtime checks, downloads and permission refreshes', async () => {
  const app = harness();
  app.mount();
  app.unmount();
  app.handleStorageStartupReady();
  await app.settled();
  assert.deepEqual(app.calls, []);
  assert.equal(app.appBootReady.value, false);
});
