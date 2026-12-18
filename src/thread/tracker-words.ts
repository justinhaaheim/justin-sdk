/**
 * The beads commands the thread tools print for a session to run, spelled for
 * the tracker its store uses (home-base-5igc3.97 D9; built by
 * home-base-5igc3.97.2). ONE builder: every What to mark line and every help
 * text that names a close or an update takes its words from here, so a bd
 * repo is told `bd close …` and a br repo reads exactly what it read before.
 *
 * bd's spellings are the measured ones (home-base-5igc3.97.1 notes): `bd close
 * <id> --reason`, `bd update <id> --acceptance`. bd closes a parent that has
 * open children without a flag, so a br `--force` close has no bd form: the
 * bd line is the plain close.
 */

import {existsSync} from 'fs';
import {dirname, join} from 'path';

import {resolveRecordedBeadsDb, trackerOfDb} from '../beads/br';

export type Tracker = 'bd' | 'br';

/**
 * The tracker of a recorded `.beads/` directory: the tracker of the store
 * `resolveRecordedBeadsDb` resolves it to, as every other reader of a
 * sessions-index beadsDir opens it (home-base-dj5m9.1.1; fix round
 * home-base-5igc3.97.4 F10). So a linked worktree's `.beads/` that holds no
 * store of its own reads as its primary checkout's tracker: bd for a bd
 * repo's worktree, whose `.beads/` holds bd's metadata only (D13). Wording
 * only, never a decision: a directory that cannot be resolved keeps the br
 * words every report printed before.
 */
export function trackerOfBeadsDir(
  beadsDir: null | string | undefined,
): Tracker {
  if (beadsDir == null || beadsDir === '') return 'br';
  const resolved = resolveRecordedBeadsDb(beadsDir);
  return resolved.kind === 'found' ? trackerOfDb(resolved.db) : 'br';
}

/**
 * The tracker for help text printed in `cwd`: the nearest `.beads/` above it,
 * judged as `trackerOfBeadsDir` judges it. No `.beads/` found: br.
 */
export function trackerForHelp(cwd: string): Tracker {
  let dir = cwd;
  for (;;) {
    const beadsDir = join(dir, '.beads');
    if (existsSync(beadsDir)) return trackerOfBeadsDir(beadsDir);
    const up = dirname(dir);
    if (up === dir) return 'br';
    dir = up;
  }
}

/**
 * Help text is built when yargs builds a command, which happens on every run
 * of it (the nudge runs on every Bash call). Only a run that asks for help
 * pays for finding the tracker; every other run gets br's words, which it
 * never prints.
 */
export function helpTracker(
  argv: readonly string[] = process.argv,
  cwd: string = process.cwd(),
): Tracker {
  return argv.includes('--help') || argv.includes('-h')
    ? trackerForHelp(cwd)
    : 'br';
}

/** `br close <id> --reason "…"` or `bd close <id> --reason "…"`. */
export function closeCommand(
  tracker: Tracker,
  id: string,
  reason = '"…"',
): string {
  return `${tracker} close ${id} --reason ${reason}`;
}

/** br's forced close, or bd's plain close (bd needs no flag for it). */
export function forceCloseCommand(
  tracker: Tracker,
  id: string,
  reason = '"…"',
): string {
  const close = closeCommand(tracker, id, reason);
  return tracker === 'br' ? `${close} --force` : close;
}

/** The acceptance-criteria update: br's `--acceptance-criteria`, bd's `--acceptance`. */
export function acceptanceCommand(
  tracker: Tracker,
  id: string,
  value = '"…"',
): string {
  return tracker === 'br'
    ? `br update ${id} --acceptance-criteria=${value}`
    : `bd update ${id} --acceptance ${value}`;
}
