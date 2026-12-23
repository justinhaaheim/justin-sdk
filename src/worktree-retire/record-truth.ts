/**
 * What `worktree-retire log` says became of a worktree (home-base-qxz04.31.8,
 * K9). "Removed" is said only of a run that confirmed it. When the folder of any
 * other one is gone, somebody or something else may have moved or removed it, so
 * the log says that this run does not know, and adds what a later record or git's
 * own list of worktrees does say. Read-only.
 */

import type {RetireRecord} from './record';

import {existsSync} from 'fs';

import {runGit} from '../worktree-salvage/status';
import {parseWorktrees} from './evidence';
import {assertUnderInterlock} from './interlock';

/** What a later record, or a worktree of the same branch, says; '' for nothing. */
function saidElsewhere(
  record: RetireRecord,
  all: readonly RetireRecord[],
): string {
  const later = all.find(
    (other) =>
      other.path === record.path &&
      other.state === 'removed' &&
      Date.parse(other.startedAt) > Date.parse(record.startedAt),
  );
  if (later != null) {
    return `. The ${later.command} of ${later.startedAt} removed it`;
  }
  if (record.branch == null) return '';
  assertUnderInterlock(record.repoRoot);
  const list = runGit(record.repoRoot, [
    ...['worktree', 'list', '--porcelain', '-z'],
  ]);
  if (!list.ok) return `. Its repo could not be asked: ${list.error}`;
  const at = parseWorktrees(list.value).find(
    (entry) => entry.branch === record.branch && existsSync(entry.path),
  );
  return at == null ? '' : `. Its branch is checked out at ${at.path} now`;
}

export function recordTruth(
  record: RetireRecord,
  all: readonly RetireRecord[],
): string {
  const there = existsSync(record.path);
  if (record.state === 'removed') {
    return there ? 'removed, and a folder is at its path again' : 'removed';
  }
  const more = there ? '' : saidElsewhere(record, all);
  switch (record.state) {
    case 'not removed':
      return `not removed: ${record.reason ?? ''}${there ? '' : `\nIts folder is gone now, and this run did not remove it${more}`}`;
    case 'failed':
      return `the removal FAILED: ${record.reason ?? ''}${more === '' ? '' : `\nIts folder is gone now${more}`}`;
    case 'removing':
      return there
        ? 'interrupted: the run ended before the removal was confirmed, and the folder is still there. It may be incomplete: compare it with this record'
        : `the folder is gone, and this run ended before it could confirm why${more}`;
  }
}
