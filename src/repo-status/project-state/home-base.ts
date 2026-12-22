/**
 * Where home-base is on this Mac (home-base-5igc3.116 M6). Two sources live
 * there and not in the SDK, and are reached only by running them: `threads
 * --json` (every open question) and `triage live --json` (which sessions are
 * working).
 *
 * The SDK runs from two kinds of place: home-base's own checkout or worktree,
 * where the scripts of that same checkout are used, and another repo's
 * node_modules, where only `~/Dev/home-base` can be right. Neither found is a
 * reason to print, never "no sessions".
 */

import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const THREADS = join('src', 'threads-dash', 'threads.ts');
const TRIAGE = join('src', 'triage', 'triage.ts');

export type HomeBase =
  | {kind: 'found'; root: string; threads: string; triage: string}
  | {kind: 'notFound'; reason: string};

export function findHomeBase(input?: {
  /** The folder that is home-base's root when the SDK runs from inside it. */
  around?: string;
  home?: string;
}): HomeBase {
  const around =
    input?.around ?? join(import.meta.dir, '..', '..', '..', '..', '..');
  const usual = join(input?.home ?? homedir(), 'Dev', 'home-base');
  for (const root of [around, usual]) {
    const threads = join(root, THREADS);
    const triage = join(root, TRIAGE);
    if (existsSync(threads) && existsSync(triage)) {
      return {kind: 'found', root, threads, triage};
    }
  }
  return {
    kind: 'notFound',
    reason: `home-base was not found on this machine: no ${THREADS} and ${TRIAGE} in ${usual}, and this SDK does not run from inside home-base`,
  };
}
