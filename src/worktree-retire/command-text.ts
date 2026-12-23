/** Run one read-only system command for worktree-retire. */

import type {Measured} from '../worktree-salvage/status';

import {spawnSync} from 'child_process';

/**
 * Its stdout, or why it failed. ANYTHING on stderr is a failure too: `find`
 * and `git` both name a folder they could not read there and carry on.
 */
export function commandText(argv: readonly string[]): Measured<string> {
  const [command = '', ...args] = argv;
  const out = spawnSync(command, args, {
    encoding: 'utf-8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (out.error != null) {
    return {error: `${command}: ${out.error.message}`, ok: false};
  }
  const stderr = out.stderr.trim();
  if (out.status !== 0 || stderr !== '') {
    return {
      error: `${command} exited ${String(out.status)}: ${stderr.split('\n')[0] ?? ''}`,
      ok: false,
    };
  }
  return {ok: true, value: out.stdout};
}
