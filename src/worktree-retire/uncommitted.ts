/**
 * C6: uncommitted changes to tracked files, and untracked files git does not
 * ignore. A HOLD that names every path. This command never decides about them:
 * whoever runs it looks at the change and commits and merges it, or discards it
 * (Justin, 2026-12-22, Q804). So the plan keeps the change to look at, and an
 * accept key that vouches for exactly that change: the bytes of the tracked
 * diff, what the index holds, and every untracked file's content. Any later
 * edit, staged or not, breaks the key.
 *
 * One exception: the only change is an unstaged bun.lock and no package.json
 * differs, so `bun install` rewrote it. That does not hold; the patch is kept.
 */

import type {Measured} from '../worktree-salvage/status';
import type {Changes, Hold} from './evidence-types';
import type {Statuses} from './statuses';

import {createHash} from 'crypto';
import {lstatSync, readlinkSync} from 'fs';
import {basename, join} from 'path';

import {formatBytes, formatCount, sha256OfFile} from '../worktree-salvage/save';
import {runGitBuffer} from '../worktree-salvage/status';
import {
  acceptableHold,
  CHANGE_LIMIT_BYTES,
  couldNotCheck,
  hold,
} from './evidence-types';
import {readInMain} from './main-history';

/** How much of the patch the plan keeps. The key covers all of it. */
const DIFF_SHOWN_BYTES = 200_000;

/**
 * Plumbing, because `git diff` would rewrite the index
 * (worktree-salvage/status.ts). --binary puts a binary file's bytes in the
 * patch, so the key covers them too.
 */
function readDiff(root: string, paths: readonly string[]): Measured<Buffer> {
  return runGitBuffer(root, [
    ...['diff-index', '-p', '--binary', '--no-color', '--no-ext-diff'],
    ...['--no-textconv', '--no-renames', 'HEAD', '--', ...paths],
  ]);
}

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The path of one `XY path` line. */
export function pathOf(line: string): string {
  return line.replace(/^\S+ /u, '');
}

/** Bytes an accepted change takes: every changed and new file, whole, and the patch. */
export function changeBytes(
  root: string,
  uncommitted: readonly string[],
  diffBytes: number,
): Measured<number> {
  let bytes = diffBytes;
  for (const line of uncommitted) {
    try {
      bytes += lstatSync(join(root, pathOf(line))).size;
    } catch (error) {
      if ((error as {code?: unknown}).code === 'ENOENT') continue;
      return {error: String(error), ok: false};
    }
  }
  return {ok: true, value: bytes};
}

/** What one untracked path holds: its mode, and its bytes or a link's target. */
function contentOf(path: string): {bytes: number; content: string} {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) {
    return {bytes: stat.size, content: `link ${readlinkSync(path)}`};
  }
  return {
    bytes: stat.size,
    content: `file ${(stat.mode & 0o777).toString(8)} ${sha256OfFile(path)}`,
  };
}

/** The change itself, and the lines its accept key is made of. */
function readChanges(
  root: string,
  uncommitted: readonly string[],
  mainSha: string | null,
): Measured<{changes: Changes; found: string[]}> {
  const diff = readDiff(root, []);
  if (!diff.ok) return diff;
  const index = runGitBuffer(root, ['ls-files', '-s', '-z']);
  if (!index.ok) return index;
  const untracked: Changes['untracked'] = [];
  const found = [`diff ${sha256(diff.value)}`, `index ${sha256(index.value)}`];
  for (const line of uncommitted) {
    if (!line.startsWith('?? ')) continue;
    const path = line.slice('?? '.length);
    try {
      const {bytes, content} = contentOf(join(root, path));
      untracked.push({bytes, path});
      found.push(`${path} ${content}`);
    } catch (error) {
      return {error: `${path}: ${String(error)}`, ok: false};
    }
  }
  return {
    ok: true,
    value: {
      changes: {
        diff: diff.value.subarray(0, DIFF_SHOWN_BYTES).toString('utf-8'),
        diffBytes: diff.value.length,
        diffCut: diff.value.length > DIFF_SHOWN_BYTES,
        inMain: readInMain(root, uncommitted.map(pathOf), mainSha),
        untracked,
      },
      found,
    },
  };
}

export interface UncommittedFindings {
  /** Only for the exception: the patch of a bun.lock `bun install` rewrote. */
  bunLockDiff: string | null;
  /** The change a C6 hold is about; null when there is none, or it did not read. */
  changes: Changes | null;
  holds: Hold[];
}

export function uncommittedFindings(
  root: string,
  status: Statuses,
  mainSha: string | null = null,
): UncommittedFindings {
  const {hidden, submodules, uncommitted} = status;
  const none = {bunLockDiff: null, changes: null, holds: []};
  if (uncommitted.length === 0) return none;
  const [only = '', ...others] = uncommitted;
  const path = only.slice('.M '.length);
  const manifestHidden = hidden.some(
    (file) => basename(file) === 'package.json',
  );
  if (
    others.length === 0 &&
    only.startsWith('.M ') &&
    basename(path) === 'bun.lock' &&
    !manifestHidden
  ) {
    // --binary: a lock file that git calls binary gives a patch without its
    // content otherwise, and the record would promise what it cannot bring back.
    const diff = runGitBuffer(root, [
      ...['diff-index', '-p', '--binary', '--full-index', '--no-color'],
      ...['--no-ext-diff', '--no-textconv', 'HEAD', '--', path],
    ]);
    const patch = diff.ok ? diff.value.toString('utf-8') : '';
    return diff.ok && patch !== '' && Buffer.from(patch).equals(diff.value)
      ? {...none, bunLockDiff: patch}
      : {
          ...none,
          holds: [
            couldNotCheck(
              'C6',
              diff.ok ? `no patch for ${path} that can be kept` : diff.error,
            ),
          ],
        };
  }
  const paths = uncommitted.map(pathOf);
  const detail = `${formatCount(uncommitted.length, 'uncommitted or untracked path')}: ${paths.join(', ')}`;
  const read = readChanges(root, uncommitted, mainSha);
  if (!read.ok) {
    return {
      ...none,
      holds: [hold('C6', `${detail} (and could not be read: ${read.error})`)],
    };
  }
  const {changes, found} = read.value;
  // Here, and not only when it is saved: a key for a change that no run can save
  // would stop the batch at the same worktree every time (F10).
  const size = changeBytes(root, uncommitted, changes.diffBytes);
  if (!size.ok || size.value > CHANGE_LIMIT_BYTES) {
    const why = size.ok
      ? `${formatBytes(size.value)}, more than the ${formatBytes(CHANGE_LIMIT_BYTES)} that can be copied before one is discarded, so no key accepts it`
      : `its size could not be read: ${size.error}`;
    return {
      bunLockDiff: null,
      changes,
      holds: [hold('C6', `${detail} (${why})`)],
    };
  }
  return {
    bunLockDiff: null,
    changes,
    // A submodule's own changes are not in the patch, so no key can vouch for them.
    holds: [
      submodules.length > 0
        ? hold('C6', detail)
        : acceptableHold('C6', detail, found),
    ],
  };
}
