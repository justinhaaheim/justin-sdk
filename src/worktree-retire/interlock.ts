/**
 * The test interlock of worktree-retire (home-base-qxz04.31, design "TEST
 * INTERLOCK").
 *
 * This tool decides whether a worktree may be deleted, and later deletes it. A
 * test or a hand run must never reach a real repo, whatever a broken guard or
 * a wrong path says. So every entry point, `plan` included, calls
 * `assertUnderInterlock` on each repo and each worktree before it reads them:
 *   - JUSTIN_SDK_WORKTREE_RETIRE_ONLY_UNDER=<dir> set: anything outside <dir>
 *     THROWS. Child processes inherit it. A value that is empty, relative or
 *     not an existing folder throws too: a mistyped interlock is not "off".
 *   - unset while a test file runs (`runsUnderTest`): THROWS.
 *   - unset otherwise: real use, and nothing is refused.
 *
 * It reads `process.env`, never an injected env, so a test that passes its own
 * env cannot switch it off by leaving the variable out.
 */

import {realpathSync} from 'fs';
import {isAbsolute, resolve, sep} from 'path';

import {runsUnderTest} from '../quiet/state';

export const ONLY_UNDER_ENV = 'JUSTIN_SDK_WORKTREE_RETIRE_ONLY_UNDER';

function bunMain(): string | null {
  const main = (globalThis as {Bun?: {main?: unknown}}).Bun?.main;
  return typeof main === 'string' ? main : null;
}

/** The real path, or for a path that is gone its nearest real parent plus the rest. */
function realOrNearest(path: string): string {
  const full = resolve(path);
  const parts = full.split(sep);
  for (let keep = parts.length; keep > 0; keep -= 1) {
    const head = parts.slice(0, keep).join(sep);
    try {
      const real = realpathSync(head === '' ? sep : head);
      return resolve(real, ...parts.slice(keep));
    } catch {
      // That much of it does not exist: try one folder higher.
    }
  }
  return full;
}

/** Why `path` may not be touched, or null. The defaults are the real ones; tests pass others. */
export function interlockRefusal(
  path: string,
  onlyUnder: string | null = process.env[ONLY_UNDER_ENV] ?? null,
  main: string | null = bunMain(),
): string | null {
  if (onlyUnder == null) {
    return runsUnderTest(main)
      ? `worktree-retire: under a test file, and ${ONLY_UNDER_ENV} is not set, so ${path} is refused`
      : null;
  }
  if (!isAbsolute(onlyUnder)) {
    return `worktree-retire: ${ONLY_UNDER_ENV} is ${JSON.stringify(onlyUnder)}, not an absolute path, so everything is refused`;
  }
  let base: string;
  try {
    base = realpathSync(onlyUnder);
  } catch {
    return `worktree-retire: ${ONLY_UNDER_ENV} names ${onlyUnder}, which does not exist, so everything is refused`;
  }
  const real = realOrNearest(path);
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
  return real === base || real.startsWith(prefix)
    ? null
    : `worktree-retire: ${ONLY_UNDER_ENV} allows only ${base}, so ${real} is refused`;
}

const REFUSED = 'InterlockRefusal';

/** THROWS when the interlock refuses `path`. */
export function assertUnderInterlock(path: string): void {
  const refusal = interlockRefusal(path);
  if (refusal == null) return;
  const error = new Error(refusal);
  error.name = REFUSED;
  throw error;
}

/** Whoever catches other errors must let this one through. */
export function isInterlockRefusal(error: unknown): boolean {
  return error instanceof Error && error.name === REFUSED;
}
