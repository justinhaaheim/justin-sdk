/**
 * A PLAN AS IT STANDS NOW (home-base-qxz04.31.8, K3, K6 and K8). The backlog is
 * carried out in batches from one plan file, so the later a batch, the less the
 * plan is true by itself. `finish --plan` and the page of `plan --report` both
 * ask `judgePlan`, so the two cannot come apart: which worktrees are already
 * removed, which are gone for another reason, which names a verdict may use, and
 * which verdicts count.
 */

import type {CommandIo} from '../worktree-salvage/save';
import type {Measured} from '../worktree-salvage/status';
import type {Plan} from './plan';

import {basename} from 'path';

import {isAbsent} from '../tree-walk';
import {settleVerdicts, type Verdict} from './accept';
import {readStanding} from './keeps';
import {stateDir} from './places';
import {type RemovedBefore, removedWorktrees, unreadRecordsOf} from './record';

export interface JudgedPlan {
  /**
   * By path: removed since the plan was made, and its folder is there again. Somebody
   * brought it back, so this plan never takes it a second time (L3).
   */
  back: ReadonlyMap<string, RemovedBefore>;
  /** By path: its folder is gone, and no record of this command says why. */
  gone: ReadonlySet<string>;
  /** Every name a verdict may use: the plan's, and what was removed since. */
  names: ReadonlySet<string>;
  /** Records that could not be read, so a removal may be missing here. */
  problems: string[];
  /** By path: removed since the plan was made, and its record says so. */
  removed: ReadonlyMap<string, RemovedBefore>;
  /**
   * By path: there, and a record that may be about it does not read, with why. It may
   * have been brought back, so this plan does not take it (M4).
   */
  unsure: ReadonlyMap<string, string>;
  /** The given ones as they count, and every stored or configured keep. */
  verdicts: Verdict[];
}

function isGone(path: string): boolean {
  try {
    return isAbsent(path);
  } catch {
    // Not to know is not "gone": it is tried, and says what is wrong.
    return false;
  }
}

/** Read what became of the plan. An error: the keep lists or the records could not be read. */
export function judgePlan(
  plan: Plan,
  given: readonly Verdict[],
  env: CommandIo['env'],
): Measured<JudgedPlan> {
  const standing = readStanding(env);
  if (!standing.ok) return standing;
  const read = removedWorktrees(stateDir(env));
  if (!read.ok) {
    return {
      error: `what was removed before could not be read: ${read.error}`,
      ok: false,
    };
  }
  const {files, problems} = read.value;
  // An older record is of a worktree that was at its path before.
  const records = read.value.removed.filter(
    (one) => Date.parse(one.startedAt) >= Date.parse(plan.createdAt),
  );
  const back = new Map<string, RemovedBefore>();
  const removed = new Map<string, RemovedBefore>();
  const gone = new Set<string>();
  const unsure = new Map<string, string>();
  const names: string[] = [];
  for (const repo of plan.repos) {
    for (const {path} of repo.worktrees) {
      names.push(`${repo.repoName}/${basename(path)}`);
      const record = records.find((one) => one.path === path);
      if (!isGone(path)) {
        const [unread] =
          problems.length === 0
            ? []
            : unreadRecordsOf(files, repo.repoName, basename(path));
        if (record != null) back.set(path, record);
        else if (unread != null) unsure.set(path, unread);
        continue;
      }
      if (record == null) gone.add(path);
      else removed.set(path, record);
    }
  }
  return {
    ok: true,
    value: {
      back,
      gone,
      names: new Set([...names, ...records.map((one) => one.worktree)]),
      problems,
      removed,
      unsure,
      verdicts: [...settleVerdicts(given, names), ...standing.value],
    },
  };
}

/** What somebody brought back, or may have, for a run to name; '' for none. */
export function broughtBack(
  plan: Plan,
  {back, unsure}: Pick<JudgedPlan, 'back' | 'unsure'>,
): string {
  return plan.repos
    .flatMap((repo) =>
      repo.worktrees.map(({path}) => ({path, repoName: repo.repoName})),
    )
    .flatMap(({path, repoName}) => {
      const record = back.get(path);
      const unread = unsure.get(path);
      if (unread != null) {
        return [
          `Left alone: ${repoName}/${basename(path)}. A record of a removal that may be its own does not read, so it may have been brought back: ${unread}. It stays until that record reads or is moved out of its folder.\n\n`,
        ];
      }
      return record == null
        ? []
        : [
            `Left alone: ${record.worktree}. It was brought back after it was removed (${record.startedAt}). A new plan can take it again.\n\n`,
          ];
    })
    .join('');
}
