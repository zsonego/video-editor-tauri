import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createTauriInvocation, projectRoot } from './deploy-branding.mjs';

const require = createRequire(import.meta.url);
const invocation = createTauriInvocation(process.argv.slice(2));
const result = spawnSync(
  process.execPath,
  [require.resolve('@tauri-apps/cli/tauri.js'), ...invocation.args],
  {
    cwd: projectRoot,
    stdio: 'inherit',
    env: { ...process.env, ...invocation.envOverrides },
  },
);

if (result.error) {
  console.error(result.error.message);
}
process.exit(result.status ?? 1);
