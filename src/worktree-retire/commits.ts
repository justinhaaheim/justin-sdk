/**
 * C2, C3 and C16: are this worktree's commits safe somewhere else? The proof of
 * C2 is repo-status's (../repo-status/branch-safety.ts), not a second one here.
 */

import type {Measured} from '../worktree-salvage/status';

import {existsSync, readFileSync} from 'fs';
import {join} from 'path';

import {type Baseline, proveBranchSafe} from '../repo-status/branch-safety';
import {runGit} from '../worktree-salvage/status';
import {
  type CommitsState,
  couldNotCheck,
  type Hold,
  hold,
} from './evidence-types';

const FULL_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

/** Where a removed worktree's reflog-only commits are kept (C16). */
export const RETIRED_REFS = 'refs/retired-worktrees';

/**
 * What `git replace` shows is history only while that replacement stands, so it
 * neither keeps a commit nor makes one the parent of another.
 */
const REAL_HISTORY = {GIT_NO_REPLACE_OBJECTS: '1'};

export interface CommitTask {
  /** Local main and origin/main, whichever exist. */
  baselines: Baseline[];
  branch: string | null;
  /** What refs/heads/<branch> names; null when there is no such ref. */
  branchSha: string | null;
  head: string | null;
  repoRoot: string;
}

export function lines(text: string): string[] {
  return text.split('\n').filter((line) => line.trim() !== '');
}

/** C2. An unknown answer is a failed reading, so it holds as one. */
export function readCommits(task: CommitTask): Measured<CommitsState> {
  const {baselines, branch, head, repoRoot} = task;
  if (head == null) return {error: 'git lists no HEAD for it', ok: false};
  const {answer, detail, how} = proveBranchSafe({
    baselines,
    branch,
    cwd: repoRoot,
    head,
  });
  return answer === 'unknown'
    ? {error: detail, ok: false}
    : {ok: true, value: {detail, kind: how ?? 'nowhere'}};
}

/** C2 and C3 as holds. */
export function commitHolds(
  task: CommitTask,
  commits: Measured<CommitsState>,
  headNow: Measured<string>,
): Hold[] {
  const holds: Hold[] = [];
  if (!commits.ok) holds.push(couldNotCheck('C2', commits.error));
  else if (commits.value.kind === 'nowhere') {
    holds.push(hold('C2', commits.value.detail));
  }
  if (!headNow.ok) holds.push(couldNotCheck('C3', headNow.error));
  else if (headNow.value !== task.head) {
    holds.push(hold('C3', 'its HEAD moved while it was being read'));
  }
  if (task.branch != null) {
    if (task.branchSha !== task.head) {
      holds.push(
        hold(
          'C3',
          `its branch ${task.branch} names ${task.branchSha?.slice(0, 8) ?? 'nothing'}, not its HEAD`,
        ),
      );
    }
  } else if (!(commits.ok && commits.value.kind === 'in main')) {
    holds.push(
      hold(
        'C3',
        'its HEAD is detached and is not in main, so no branch keeps it',
      ),
    );
  }
  return holds;
}

interface PrivateShas {
  /** In FETCH_HEAD: what the last fetch brought. */
  fetched: ReadonlySet<string>;
  /** In its reflog, ORIG_HEAD and REBASE_HEAD: where somebody stood. */
  own: ReadonlySet<string>;
}

/** Commit ids in the worktree's private folder. */
function privateShas(gitDir: string): Measured<PrivateShas> {
  const fetched = new Set<string>();
  const own = new Set<string>();
  for (const name of ['logs/HEAD', 'ORIG_HEAD', 'REBASE_HEAD', 'FETCH_HEAD']) {
    const path = join(gitDir, name);
    const shas = name === 'FETCH_HEAD' ? fetched : own;
    if (!existsSync(path)) continue;
    let text: string;
    try {
      text = readFileSync(path, 'utf-8');
    } catch (error) {
      return {error: `${path}: ${String(error)}`, ok: false};
    }
    for (const line of lines(text)) {
      for (const word of line
        .split(/[ \t]/u)
        .slice(0, name === 'logs/HEAD' ? 2 : 1)) {
        if (!FULL_SHA.test(word)) {
          return {error: `${path} has an unreadable line: ${line}`, ok: false};
        }
        if (!/^0+$/u.test(word)) shas.add(word);
      }
    }
  }
  return {ok: true, value: {fetched, own}};
}

/** Commits, each with its parents. */
type Graph = Map<string, string[]>;

/** What `shas` reach and the refs in `kept` do not. The list goes through stdin (M1). */
function notReached(
  repoRoot: string,
  shas: ReadonlySet<string>,
  kept: readonly string[],
): Measured<Graph> {
  if (shas.size === 0) return {ok: true, value: new Map()};
  const out = runGit(
    repoRoot,
    [
      ...['rev-list', '--parents', '--ignore-missing', '--stdin', '--not'],
      ...kept,
    ],
    {env: REAL_HISTORY, input: [...shas].map((sha) => `${sha}\n`).join('')},
  );
  if (!out.ok) return out;
  return {
    ok: true,
    value: new Map(
      lines(out.value).map((line) => {
        const [sha = '', ...parents] = line.split(' ');
        return [sha, parents];
      }),
    ),
  };
}

export interface ReflogOnly {
  commits: string[];
  /**
   * The ones that no other one of them has as a parent: a ref for each keeps them
   * all, because every commit between two of them is one of them too (M1).
   */
  tips: string[];
}

/**
 * C16: commits that no LOCAL branch and no tag reaches, and that only the
 * worktree's private folder still names: its reflog, its FETCH_HEAD, or HEAD
 * itself when it is detached. Removing the worktree deletes that folder, and a later `git gc` the
 * commits. Nothing else counts as keeping one: a remembered remote branch is
 * moved or pruned by the next fetch, origin/main too when somebody force-pushed
 * it (R7), and a stash entry is dropped. The branch's reflog may name one too; it
 * is still listed, because that reflog expires. One gone from the repo is not
 * listed: there is nothing left to keep. The refs that finish-one makes are no
 * branch, so the reading after the save still equals the one before it.
 *
 * FETCH_HEAD IS THE EXCEPTION (M1): an ordinary `git fetch` writes every branch of
 * the remote there, and nobody worked on those here. So of what it names, only what no
 * remote-tracking branch has now is listed: a fetch from an address, with no remote
 * of its own, leaves no other name (L4).
 */
export function readReflogOnly(
  repoRoot: string,
  gitDir: string,
  head: string,
): Measured<ReflogOnly> {
  const shas = privateShas(gitDir);
  if (!shas.ok) return shas;
  const {fetched, own} = shas.value;
  const kept = ['--branches', '--tags'];
  const stood = notReached(repoRoot, new Set([head, ...own]), kept);
  if (!stood.ok) return stood;
  const brought = notReached(repoRoot, fetched, [...kept, '--remotes']);
  if (!brought.ok) return brought;
  const graph: Graph = new Map([...stood.value, ...brought.value]);
  const parents = new Set([...graph.values()].flat());
  const commits = [...graph.keys()];
  return {
    ok: true,
    value: {commits, tips: commits.filter((sha) => !parents.has(sha))},
  };
}

/** The commits that none of `refs` reaches: the proof that a save kept them all. */
export function commitsNotIn(
  repoRoot: string,
  commits: readonly string[],
  refs: readonly string[],
): Measured<string[]> {
  if (commits.length === 0) return {ok: true, value: []};
  const input = [...commits, ...refs.map((ref) => `^${ref}`)];
  const out = runGit(repoRoot, ['rev-list', '--stdin'], {
    env: REAL_HISTORY,
    input: input.map((line) => `${line}\n`).join(''),
  });
  return out.ok ? {ok: true, value: lines(out.value)} : out;
}
