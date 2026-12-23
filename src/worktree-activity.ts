/**
 * When a git checkout was last worked in. Moved here from home-base's
 * src/reclaim/recipes/worktree-build-output.ts (home-base-qxz04.31.1), which
 * imports it back: reclaim's activity hold and worktree-retire's idle check
 * (C14) read the same signals.
 */

import {lstatSync, readFileSync} from 'node:fs';
import {basename, isAbsolute, join, resolve} from 'node:path';

import {err, ok, type Result} from './result';
import {projectDirSlug} from './thread/transcript-messages';
import {isRealDir, listDir} from './tree-walk';

/**
 * The git dir of a checkout: its `.git` folder for a main checkout, or the
 * folder its `.git` file names ("gitdir: <path>") for a linked worktree.
 */
export function linkedGitDir(worktree: string): Result<string> {
  if (isRealDir(join(worktree, '.git'))) return ok(join(worktree, '.git'));
  let text: string;
  try {
    text = readFileSync(join(worktree, '.git'), 'utf8');
  } catch (error) {
    const code = (error as {code?: unknown}).code;
    return err(
      `could not read ${join(worktree, '.git')} (${typeof code === 'string' ? code : String(error)})`,
    );
  }
  const match = /^gitdir: (.+)$/m.exec(text);
  const dir = match?.[1]?.trim();
  if (dir == null || dir === '') {
    return err(`${join(worktree, '.git')} names no gitdir`);
  }
  return ok(isAbsolute(dir) ? dir : resolve(worktree, dir));
}

export interface Activity {
  ms: number;
  /** What was written last, in words. */
  what: string;
}

/** lstat's mtime, null when the path does not exist, or an error naming it. */
function mtimeOf(path: string): Result<number | null> {
  try {
    return ok(lstatSync(path).mtimeMs);
  } catch (error) {
    const code = (error as {code?: unknown}).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return ok(null);
    return err(
      `could not lstat ${path} (${typeof code === 'string' ? code : String(error)})`,
    );
  }
}

/**
 * A reflog entry that housekeeping writes, not work: main fast-forwarded into
 * an idle worktree. Measured 2026-11-28: one pass wrote "merge main:
 * Fast-forward" into 18 screenshot-app worktrees at 01:50.
 */
const HOUSEKEEPING_REFLOG =
  /^merge (?:origin\/)?(?:main|master): Fast-forward$/;

/**
 * The time of the newest HEAD reflog entry that is not housekeeping, from the
 * entry's own timestamp; null when there is none or no reflog. A line that
 * does not parse is an error, never skipped.
 */
export function reflogActivity(
  path: string,
): Result<{message: string; ms: number} | null> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as {code?: unknown}).code;
    if (code === 'ENOENT') return ok(null);
    return err(
      `could not read ${path} (${typeof code === 'string' ? code : String(error)})`,
    );
  }
  const lines = text.split('\n').filter((line) => line !== '');
  for (const line of lines.reverse()) {
    const match = /> (\d+) [+-]\d{4}\t(.*)$/.exec(line);
    if (match?.[1] == null) {
      return err(`a line of ${path} does not read as a reflog entry: ${line}`);
    }
    const message = match[2] ?? '';
    if (HOUSEKEEPING_REFLOG.test(message)) continue;
    return ok({message, ms: Number(match[1]) * 1000});
  }
  return ok(null);
}

/**
 * The newest write among the worktree's activity signals (see the file
 * header), or why one could not be read. A missing signal (no reflog, no
 * transcripts) is not a failure; an unreadable one is.
 *
 * NOT THE GIT INDEX. Any `git status` without --no-optional-locks rewrites it.
 * Measured 2026-11-28: a pass between 01:13 and 01:51 rewrote the index of
 * nearly every worktree in ~/Dev, which held 225 of 371 candidates as active.
 * A session working there right now is the in-use guard's job.
 *
 * NOT THE WORKTREE FOLDER. Deleting `<worktree>/node_modules` rewrites the
 * worktree folder's mtime, so `reclaim run`'s re-check of the next folder in
 * the same worktree read "active under a minute ago" and skipped it (found in
 * review 2026-11-28; the run test in worktree-build-output.test.ts).
 */
export function worktreeActivity(
  ctx: {home: string},
  worktree: string,
  /** The folder offered, read with the items directly in it; null for the checkout's own signals only. */
  folder: string | null,
): Result<Activity> {
  const gitDir = linkedGitDir(worktree);
  if (!gitDir.ok) return err(gitDir.error);
  const reflog = reflogActivity(join(gitDir.value, 'logs', 'HEAD'));
  if (!reflog.ok) return err(reflog.error);
  const places: {path: string; what: string}[] = [
    {path: join(gitDir.value, 'HEAD'), what: 'its git HEAD'},
  ];
  if (folder != null) {
    places.push({path: folder, what: basename(folder)});
    const folderListing = listDir(folder);
    if (folderListing.kind === 'failed') return err(folderListing.reason);
    if (folderListing.kind === 'listed') {
      for (const item of folderListing.entries) {
        places.push({
          path: join(folder, item.name),
          what: `${basename(folder)}/${item.name}`,
        });
      }
    }
  }
  const projectDir = join(
    ctx.home,
    '.claude',
    'projects',
    projectDirSlug(worktree),
  );
  const transcripts = listDir(projectDir);
  if (transcripts.kind === 'failed') return err(transcripts.reason);
  if (transcripts.kind === 'listed') {
    places.push({path: projectDir, what: 'its Claude Code project folder'});
    for (const item of transcripts.entries) {
      if (!item.name.endsWith('.jsonl')) continue;
      places.push({
        path: join(projectDir, item.name),
        what: `the Claude Code transcript ${item.name}`,
      });
    }
  }
  let newest: Activity | null =
    reflog.value == null
      ? null
      : {
          ms: reflog.value.ms,
          what: `its HEAD reflog: ${reflog.value.message}`,
        };
  for (const place of places) {
    const mtime = mtimeOf(place.path);
    if (!mtime.ok) return err(mtime.error);
    if (mtime.value == null) continue;
    if (newest == null || mtime.value > newest.ms) {
      newest = {ms: mtime.value, what: place.what};
    }
  }
  return newest == null ? err(`${worktree} is gone`) : ok(newest);
}
