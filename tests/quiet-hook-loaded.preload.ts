/**
 * Preload for tests/quiet-hook.test.ts: when the process exits, writes the
 * paths of every module it loaded (bun's `require.cache`, which lists ES
 * modules too; node builtins are not in it) to QUIET_HOOK_LOADED_OUT. That is
 * how the test proves the no-state-file path loads only quiet/hook.ts and
 * quiet/state.ts (home-base-9uobg.2, acceptance criterion 1).
 */
import {writeFileSync} from 'node:fs';

const out = process.env.QUIET_HOOK_LOADED_OUT;
if (out != null && out !== '') {
  process.on('exit', () => {
    writeFileSync(out, `${JSON.stringify(Object.keys(require.cache))}\n`);
  });
}
