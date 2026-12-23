/**
 * repo-status core — the cheap, always-on inventory.
 *
 * One `git worktree list`, one `git for-each-ref`, and one `git rev-list` per
 * candidate branch. Local refs only: this NEVER fetches and NEVER shells out to
 * `gh`, so it is safe on the `prime` SessionStart hot path.
 *
 * This is the single implementation of the branch/worktree walk. It grew out of
 * `project-prime`, which needed exactly this data to surface unmerged work at
 * session start; reconcile needs the same walk plus enrichments. Keeping two
 * copies was the thing worth avoiding (home-base-qyu1.11).
 *
 * REF-NAME SAFETY. Every call that embeds a branch name goes through
 * `gitArgv` (execFileSync, argv form) rather than a shell string. A ref like
 * `feature$(true)rest` is legal in git and would otherwise be interpolated by
 * the shell, silently resolving to nothing and reporting 0 commits ahead —
 * i.e. "this branch is safe to delete" about a branch that is not. There is a
 * regression test for exactly this.
 */

import type {
  BranchDivergence,
  BranchTip,
  CoreInventory,
  CoreOptions,
  DivergenceCounts,
  EnumerationFailure,
  HiddenTip,
  WorktreeEntry,
} from './types';

import {execFileSync} from 'child_process';

import {gitEnv, gitTimeLimitMs} from '../git-env';
import {revParseBatchArgs, splitRevParseBatch} from '../git-rev-parse-batch';

const DEFAULT_SINCE_DAYS = 30;

/**
 * The default age window for `repo-status status`, in days; READ FIRST
 * names the same window (home-base-5igc3.113.10 F3).
 *
 * NINETY, not core's thirty. The two gates answer different questions: the
 * session-start view asks "what might I be about to duplicate right now", where
 * a month is generous; `status` is what a reconcile reads, and a branch left
 * alone for two months is exactly the kind of thing a reconcile exists to find.
 * Anything with a worktree is exempt at any age, and `--all` removes the window
 * entirely.
 */
export const DEFAULT_STATUS_SINCE_DAYS = 90;

const ARCHIVE_PREFIX = 'archive/';

/**
 * Is this ref an `archive/*` mirror?
 *
 * Tested on the BARE name, with any remote qualifier stripped first:
 * `origin/archive/foo` is every bit as archived as `archive/foo`, and its full
 * name does not start with the prefix. `plan.ts` learned this the hard way —
 * checking the qualified name there produced proposals to archive an archive as
 * `archive/archive/foo` — and the same normalisation is what `content.ts` does
 * before looking a mirror up.
 *
 * Remote-qualified names are the only ones with a prefix to strip, so
 * `isRemoteOnly` decides rather than a guess about slashes: a LOCAL branch
 * genuinely called `origin/thing` is legal, and blindly cutting at the first
 * slash would read it as the branch `thing` on the remote `origin`.
 */
export function isArchiveRef(tip: {
  isRemoteOnly: boolean;
  name: string;
}): boolean {
  const bare = tip.isRemoteOnly
    ? tip.name.slice(tip.name.indexOf('/') + 1)
    : tip.name;
  return bare.startsWith(ARCHIVE_PREFIX);
}

// ---------------------------------------------------------------------------
// git plumbing
// ---------------------------------------------------------------------------

/** Run git with argv (never a shell string), returning null on any failure. */
function gitArgv(argv: string[], cwd: string): string | null {
  try {
    return execFileSync('git', argv, {
      cwd,
      encoding: 'utf-8',
      env: gitEnv(),
      stdio: 'pipe',
      timeout: gitTimeLimitMs(),
    });
  } catch {
    return null;
  }
}

/**
 * Characters a shell leaves alone, so an argv element made only of them prints
 * bare. `--format=%(refname) %(objectname) …` is not one of those.
 */
const SHELL_SAFE_ARG = /^[A-Za-z0-9_@%+=:,./-]+$/;

/**
 * An argv array as the command line that reproduces it, quoted where a shell
 * would otherwise mangle it — so a reported failure can be pasted and re-run.
 *
 * Deliberately a LOCAL copy of the same idea in `plan.ts` rather than an import:
 * `plan.ts` imports `report.ts` which imports this file, so reaching the other
 * way would close a cycle (`submodules.ts` keeps its own `gitArgv` for the same
 * reason). The two also serve different purposes — plan.ts renders commands a
 * reader APPROVES and `apply` then executes, so its rendering is drift-tested
 * against the argv git actually receives; this one renders a command that has
 * ALREADY failed, for a human to reproduce.
 *
 * `merge-preview.ts` and `overlap.ts` DO import this one: they sit above this
 * file in the graph, so there is no cycle to avoid, and they render the same
 * kind of thing — a command that failed, for a human to re-run.
 */
export function renderGitCommand(argv: string[]): string {
  const quote = (arg: string): string =>
    SHELL_SAFE_ARG.test(arg) ? arg : `'${arg.split("'").join(`'\\''`)}'`;
  return ['git', ...argv.map(quote)].join(' ');
}

const REPO_ROOT_ARGS = ['rev-parse', '--show-toplevel'];
const CURRENT_BRANCH_ARGS = ['rev-parse', '--abbrev-ref', 'HEAD'];

function repoRootFrom(out: string | null): string | null {
  return out?.trim() ?? null;
}

function currentBranchFrom(out: string | null): string | null {
  const trimmed = out?.trim();
  return trimmed != null && trimmed.length > 0 && trimmed !== 'HEAD'
    ? trimmed
    : null;
}

export function getRepoRoot(cwd: string): string | null {
  return repoRootFrom(gitArgv(REPO_ROOT_ARGS, cwd));
}

export function getCurrentBranch(cwd: string): string | null {
  return currentBranchFrom(gitArgv(CURRENT_BRANCH_ARGS, cwd));
}

/**
 * What `getRepoRoot` and `getCurrentBranch` print, from ONE git call
 * (home-base-ejsq2.3 part B); null when that call is not a clean answer, and
 * the caller then asks each on its own, as before.
 */
function repoRootAndBranchOutputs(cwd: string): string[] | null {
  const calls = [REPO_ROOT_ARGS, CURRENT_BRANCH_ARGS];
  const out = gitArgv(revParseBatchArgs(calls), cwd);
  return out == null ? null : splitRevParseBatch(out, calls.length);
}

function refExists(name: string, cwd: string): boolean {
  return gitArgv(['rev-parse', '--verify', '--quiet', name], cwd) != null;
}

/**
 * The commit a ref names RIGHT NOW, or null when it names none.
 *
 * `^{commit}` peels an annotated tag and refuses a ref that resolves to
 * something that is not a commit, so a caller that gets a sha back has a sha it
 * can hand to `rev-list` and `merge-tree`. Null is the only other outcome —
 * never the name back, which would be the fabricated-measurement shape this
 * whole module is built against.
 */
export function resolveCommit(ref: string, cwd: string): string | null {
  const out = gitArgv(
    ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
    cwd,
  )?.trim();
  return out != null && out.length > 0 ? out : null;
}

/**
 * The repo's default branch. Prefers what the remote actually says
 * (`origin/HEAD`), then falls back to the conventional names. Returns null
 * rather than guessing when neither exists — a wrong baseline would silently
 * skew every ahead/behind number in the report.
 */
export function detectDefaultBranch(cwd: string): string | null {
  const symbolic = gitArgv(
    ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
    cwd,
  )?.trim();
  if (symbolic != null && symbolic.length > 0) {
    // "origin/main" -> "main"
    const short = symbolic.slice(symbolic.indexOf('/') + 1);
    if (refExists(short, cwd)) return short;
    if (refExists(symbolic, cwd)) return symbolic;
  }
  for (const candidate of ['main', 'master']) {
    if (refExists(candidate, cwd)) return candidate;
  }
  return null;
}

const WORKTREE_LIST_ARGV = ['worktree', 'list', '--porcelain'];

const BRANCH_TIPS_ARGV = [
  'for-each-ref',
  '--format=%(refname) %(objectname) %(committerdate:iso-strict)',
  'refs/heads',
  'refs/remotes',
];

/**
 * What is not known when a listing fails, in the terms a reader has to act on.
 *
 * Written HERE, next to the commands, so the session-start prose, the `status`
 * object and the plan's refusals all quote one description rather than three
 * that can drift (home-base-qyu1.23).
 */
export const ENUMERATION_FAILURES: Record<
  'branches' | 'worktrees',
  EnumerationFailure
> = {
  branches: {
    command: renderGitCommand(BRANCH_TIPS_ARGV),
    diagnose:
      "run the command above to see git's own error, then `git fsck --no-progress` — the listing must parse EVERY ref tip, so one unreadable object anywhere fails it for the entire repo",
    what: 'branches',
    why: 'no branch could be listed at all, so an empty branch inventory here means NOTHING COULD BE READ — not that the repo has no branches; unmerged work may exist on any number of them',
  },
  worktrees: {
    command: renderGitCommand(WORKTREE_LIST_ARGV),
    diagnose:
      "run the command above to see git's own error; `git worktree prune` clears a stale administrative entry",
    what: 'worktrees',
    why: "the repo's checkouts could not be listed, so NO branch can be said to be free of a worktree — one that is actually checked out reads as unattached, and `git branch -m` on a checked-out branch SUCCEEDS and silently retargets that worktree's HEAD rather than refusing",
  },
};

/**
 * Every checked-out tree of this repo — or NULL when git could not say.
 *
 * FAILURE IS NOT "NONE" (home-base-qyu1.23). This returned `[]` on failure, and
 * an empty list is read downstream as "no branch is checked out anywhere", which
 * is the precondition for archiving a branch. Renaming a branch that IS checked
 * out is not blocked by git — verified: `git branch -m` succeeds and moves the
 * live worktree's HEAD onto the new name — so nothing further down would have
 * caught the substitution either.
 */
export function getWorktrees(cwd: string): WorktreeEntry[] | null {
  const out = gitArgv(WORKTREE_LIST_ARGV, cwd);
  if (out == null) return null;

  const entries: WorktreeEntry[] = [];
  let path: string | null = null;
  let branch: string | null = null;

  const flush = (): void => {
    if (path == null) return;
    // `git worktree list` always emits the primary worktree first.
    entries.push({branch, isPrimary: entries.length === 0, path});
  };

  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      flush();
      path = line.slice('worktree '.length).trim();
      branch = null;
    } else if (line.startsWith('branch ')) {
      branch = line.slice('branch '.length).replace('refs/heads/', '').trim();
    }
  }
  flush();
  return entries;
}

/**
 * All local + remote branch tips, deduped: a remote branch that merely mirrors
 * an identically-named local branch is dropped in favour of the local one. NULL
 * when the listing failed.
 *
 * FAILURE IS NOT "NO BRANCHES" (home-base-qyu1.23). This returned `[]` on
 * failure, which produced an inventory with zero branches — and the session-start
 * view renders zero branches as "no unmerged work on any other branch or
 * worktree", the exact all-clear this module exists to avoid printing falsely.
 * The trigger is not exotic: `%(committerdate:iso-strict)` has to parse every
 * tip commit, so a SINGLE missing object behind ANY ref fails the command for
 * the whole repo (proven in the qyu1.22 suite, where the whole inventory went
 * empty from one destroyed object).
 *
 * `worktrees` is nullable for the same reason. A null there is not treated as
 * "no worktrees": no tip gets a `worktreePath`, and the caller records the
 * enumeration failure so the unknown-ness travels with the inventory rather than
 * being silently spelled as `worktreePath: null` on every row.
 */
export function getBranchTips(
  cwd: string,
  worktrees: WorktreeEntry[] | null,
): BranchTip[] | null {
  const out = gitArgv(BRANCH_TIPS_ARGV, cwd);
  if (out == null) return null;

  const worktreeByBranch = new Map(
    (worktrees ?? [])
      .filter((w) => w.branch != null)
      .map((w) => [w.branch!, w.path]),
  );

  const local = new Map<string, BranchTip>();
  const remote: BranchTip[] = [];
  /** Remote-tracking refs by BARE name, so a local branch can find its own. */
  const remoteByBareName = new Map<string, {ref: string; sha: string}>();

  for (const line of out.trim().split('\n')) {
    if (line.length === 0) continue;
    const match = /^(\S+) (\S+) (\S+)$/.exec(line);
    if (match == null) continue;
    const [, refname, tipSha, lastCommitDate] = match;
    if (refname == null || tipSha == null || lastCommitDate == null) continue;

    if (refname.startsWith('refs/heads/')) {
      const name = refname.slice('refs/heads/'.length);
      local.set(name, {
        isRemoteOnly: false,
        lastCommitDate,
        name,
        remote: null, // attached below, once every remote ref has been seen
        tipSha,
        worktreePath: worktreeByBranch.get(name) ?? null,
      });
    } else if (refname.startsWith('refs/remotes/')) {
      const short = refname.slice('refs/remotes/'.length);
      if (short.endsWith('/HEAD')) continue; // symbolic ref, not a real branch
      const withoutRemote = short.slice(short.indexOf('/') + 1);
      // First remote wins when several carry the same branch. `origin` sorts
      // ahead of most other remote names, and the question this answers — "does
      // this work exist anywhere but my disk?" — is settled by any one of them.
      if (!remoteByBareName.has(withoutRemote)) {
        remoteByBareName.set(withoutRemote, {ref: short, sha: tipSha});
      }
      remote.push({
        isRemoteOnly: !local.has(withoutRemote),
        lastCommitDate,
        name: short,
        remote: {inSync: true, ref: short, sha: tipSha},
        tipSha,
        worktreePath: null,
      });
    }
  }

  // Attach each local branch's remote-tracking ref, in a SECOND pass because a
  // remote ref can be listed before its local counterpart and the answer must
  // not depend on git's ordering.
  //
  // This costs no git invocation — the refs were already in the one
  // `for-each-ref` above, and the information used to be thrown away. Throwing
  // it away is what let the report describe a branch as existing nowhere else
  // when it was sitting on origin at the identical sha (found in a blind review
  // of the ledger, 2026-09-07).
  for (const [name, tip] of local) {
    const match = remoteByBareName.get(name);
    if (match == null) continue;
    tip.remote = {
      inSync: match.sha === tip.tipSha,
      ref: match.ref,
      sha: match.sha,
    };
  }

  return [...local.values(), ...remote.filter((r) => r.isRemoteOnly)];
}

/**
 * Commits each side has that the other lacks, in ONE call — or null when that
 * call could not answer.
 *
 * `A...B` (three dots) with `--left-right --count` yields "<only-in-A>
 * <only-in-B>". Note this is the symmetric-difference form; the two-dot `A..B`
 * form answers a different question and is the source of a well-known
 * misreading when a branch is far behind its baseline.
 *
 * FAILURE IS NOT ZERO (home-base-qyu1.21). This returned `{ahead: 0, behind: 0}`
 * on any git failure — an unresolvable baseline, a gc/lock race, a missing
 * object — and `ahead === 0` is the disposition engine's strongest possible
 * statement: "nothing unique here, proven safe to delete". `rev-parse` on the
 * tip can keep succeeding while this walk fails, so the pre-flight guards in
 * `plan.ts` cannot catch the substitution either. A branch whose divergence
 * cannot be measured must report exactly that, all the way to the verdict.
 *
 * Unparseable output is treated identically: git answering something this
 * cannot read is no more informative than git not answering at all, and
 * coercing it to 0 was the same fabrication in miniature.
 *
 * BOTH SIDES ARE REVS, and the walk passes SHAS for both — the pinned baseline
 * and the tip each ref already resolved to (home-base-qyu1.33.6, D1). A name
 * still works and is what a direct caller means; it measures whatever the name
 * points at when this runs, which is the thing the pin exists to avoid.
 *
 * ONE CALL PER BRANCH, ON PURPOSE. Batching every branch into one
 * `git for-each-ref --format='%(ahead-behind:<sha>)'` was built and rejected
 * (home-base-5igc3.113.2, 2026-12-21): with a mid-history commit object
 * missing, where this `rev-list` fails, git 2.54's ahead-behind exits 0 and
 * prints made-up counts (`2 2` for a branch 2 ahead and 1 behind), so a broken
 * repo would read as measured. `repo-status-divergence-failure.test.ts` caught
 * it. The per-branch calls cost 3.6 s over home-base's ~320 branches.
 */
export function countDivergence(
  cwd: string,
  baselineRev: string,
  branchRev: string,
): DivergenceCounts | null {
  const out = gitArgv(
    ['rev-list', '--left-right', '--count', `${baselineRev}...${branchRev}`],
    cwd,
  );
  if (out == null) return null;
  const parts = out.trim().split(/\s+/);
  const behind = Number(parts[0]);
  const ahead = Number(parts[1]);
  if (!Number.isFinite(ahead) || !Number.isFinite(behind)) return null;
  return {ahead, behind};
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

/**
 * THE DEFAULT FILTERS' ONE RULE (archive/ and the age window, with the
 * worktree exemption), shared with the sections of project-state/ so the
 * two cannot drift (home-base-5igc3.113.10 F3).
 *
 * A CHECKED-OUT BRANCH IS NEVER HIDDEN, by either filter. Something is
 * standing in it right now, which is the strongest available signal that it is
 * live work, and hiding it is the exact failure the prime view exists to
 * prevent: `keptForWorktree` when a filter would otherwise have dropped it.
 *
 * `ageOutWorktrees` is the session-start view's exception: there, a worktree
 * nobody has committed to in `sinceDays` is the same stale branch as any
 * other, and listing it every session is noise (home-base-p05kz.4). The
 * branch this session stands on is never aged out.
 *
 * Age is judged over what SURVIVED the archive filter, so a stale archive
 * mirror is counted once, under the rule that actually removed it.
 */
export function defaultFilterVerdict(
  tip: {
    isRemoteOnly: boolean;
    lastCommitDate: string;
    name: string;
    worktreePath: string | null;
  },
  opts: {
    ageOutWorktrees: boolean;
    currentBranch: string | null;
    excludeArchive: boolean;
    sinceDays: number | null;
  },
): 'archive' | 'kept' | 'keptForWorktree' | 'stale' {
  const stale =
    opts.sinceDays !== null &&
    !isRecentEnough(tip.lastCommitDate, opts.sinceDays);
  const agedOut =
    opts.ageOutWorktrees && stale && tip.name !== opts.currentBranch;
  const archived = opts.excludeArchive && isArchiveRef(tip);
  if (tip.worktreePath != null && !agedOut) {
    return archived || stale ? 'keptForWorktree' : 'kept';
  }
  if (archived) return 'archive';
  if (stale) return 'stale';
  return 'kept';
}

function isRecentEnough(lastCommitDate: string, sinceDays: number): boolean {
  const ageMs = Date.now() - new Date(lastCommitDate).getTime();
  return ageMs <= sinceDays * 24 * 60 * 60 * 1000;
}

function resolveBaseline(
  opts: CoreOptions,
  currentBranch: string | null,
  defaultBranch: string | null,
): string | null {
  const requested = opts.baseline ?? 'current';
  if (requested === 'current') return currentBranch;
  if (requested === 'default') return defaultBranch;
  return requested;
}

/**
 * Build the core inventory.
 *
 * Returns null only when there is nothing sensible to measure against — a
 * detached HEAD with no explicit baseline, or not a git repo at all.
 *
 * Branches are gated by `sinceDays` and, when asked, by `excludeArchive` BEFORE
 * any per-branch `rev-list` runs — that ordering is what keeps the session-start
 * path cheap and what makes the gates a speed-up rather than a cosmetic one.
 * A branch with a worktree is exempt from both, however old and however named:
 * an old branch someone still has checked out is precisely the kind of thing
 * worth surfacing. Pass `sinceDays: null` to keep every branch, which is what
 * `plan`/`apply` want.
 *
 * WHATEVER IS DROPPED IS ALSO RETURNED, in `hiddenTips` — name and sha, no git
 * — so a caller willing to spend git calls can say what the hidden set holds
 * (home-base-qyu1.33.9, D4). This path never measures them itself.
 *
 * WHATEVER IS DROPPED IS COUNTED, in `filtered` (home-base-qyu1.33.1). A gate
 * that shortens the ledger without saying so turns "here are the open branches"
 * into a claim that is quietly wrong, which is rule 6 arriving through the
 * filter layer instead of the error path.
 *
 * No `ahead > 0` filtering happens here: a branch with `ahead === 0` is fully
 * merged, which is a meaningful disposition rather than something to hide.
 * Filtering is left to the view.
 *
 * A FAILED LISTING IS NOT AN EMPTY ONE (home-base-qyu1.23). Either half of the
 * walk can fail on its own, so each is nullable and each failure is recorded in
 * `enumerationFailures` for the views to surface. Note the second-order effect
 * when the WORKTREE listing fails: no tip carries a `worktreePath`, so the
 * `sinceDays` gate can also drop an old branch it would normally have kept for
 * having a worktree. That is one more reason the failure must be reported rather
 * than absorbed — the missing rows are invisible by construction.
 */
export function buildCoreInventory(opts: CoreOptions): CoreInventory | null {
  const {cwd} = opts;
  const batch = repoRootAndBranchOutputs(cwd);
  const repoRoot =
    batch != null ? repoRootFrom(batch[0] ?? null) : getRepoRoot(cwd);
  if (repoRoot == null) return null;

  const currentBranch =
    batch != null ? currentBranchFrom(batch[1] ?? null) : getCurrentBranch(cwd);
  const defaultBranch = detectDefaultBranch(cwd);
  const baselineRef = resolveBaseline(opts, currentBranch, defaultBranch);
  if (baselineRef == null) return null;

  // THE PIN (home-base-qyu1.33.6, D1). One `rev-parse`, here, before any
  // measurement runs — every `rev-list` below and every enrichment downstream
  // then describes THIS commit, so the whole report is one snapshot of one repo
  // rather than a series of lookups of a name that can move between them.
  //
  // A baseline that does not resolve to a commit is a NULL INVENTORY, the same
  // answer as no baseline at all. Continuing with the name would produce a
  // report that looks entirely ordinary while every number in it came back from
  // a ref git could not read.
  const baselineSha = resolveCommit(baselineRef, cwd);
  if (baselineSha == null) return null;

  const worktrees = getWorktrees(cwd);
  const sinceDays =
    opts.sinceDays === null ? null : (opts.sinceDays ?? DEFAULT_SINCE_DAYS);

  const excludeArchive = opts.excludeArchive === true;

  const tips = getBranchTips(cwd, worktrees);

  // Counted, not merely filtered. Every number below ends up in `filtered`, so
  // a caller can tell a short ledger from a small repo; they stay NULL when
  // there were no tips to walk, because "0 excluded" would be a measurement
  // that never ran.
  let excludedAsArchive: number | null = null;
  let excludedAsStale: number | null = null;
  let keptForWorktree: number | null = null;
  // The dropped tips themselves, NOT just how many (home-base-qyu1.33.9, D4).
  // Collected here because this is the only place that knows which tips were
  // dropped and why — and collecting them costs nothing: every tip already
  // carries its sha from the one `for-each-ref` above, so NO git runs for this
  // and the session-start path is exactly as cheap as it was.
  let hiddenTips: HiddenTip[] | null = null;

  let candidates: BranchTip[] | undefined;
  if (tips != null) {
    excludedAsArchive = 0;
    excludedAsStale = 0;
    keptForWorktree = 0;
    hiddenTips = [];
    candidates = [];
    for (const tip of tips) {
      if (tip.name === baselineRef) continue;
      // One rule, shared with project-state/: `defaultFilterVerdict`.
      const verdict = defaultFilterVerdict(tip, {
        ageOutWorktrees: opts.ageOutWorktrees === true,
        currentBranch,
        excludeArchive,
        sinceDays,
      });
      if (verdict === 'keptForWorktree') {
        keptForWorktree += 1;
        candidates.push(tip);
        continue;
      }
      if (verdict === 'archive') {
        excludedAsArchive += 1;
        hiddenTips.push({
          name: tip.name,
          reason: 'archive',
          tipSha: tip.tipSha,
        });
        continue;
      }
      if (verdict === 'stale') {
        excludedAsStale += 1;
        hiddenTips.push({name: tip.name, reason: 'stale', tipSha: tip.tipSha});
        continue;
      }
      candidates.push(tip);
    }
  }

  const branches: BranchDivergence[] | null =
    candidates?.map((t) => ({
      ...t,
      // SHAS ON BOTH SIDES: the pinned baseline, and the tip this ref already
      // resolved to in the one `for-each-ref` above. Neither side is re-read
      // here, so a ref that moves mid-walk cannot split the table.
      divergence: countDivergence(cwd, baselineSha, t.tipSha),
    })) ?? null;

  const enumerationFailures: EnumerationFailure[] = [];
  if (worktrees == null)
    enumerationFailures.push(ENUMERATION_FAILURES.worktrees);
  if (tips == null) enumerationFailures.push(ENUMERATION_FAILURES.branches);

  return {
    baselineRef,
    baselineSha,
    branches,
    currentBranch,
    defaultBranch,
    enumerationFailures,
    filtered: {
      excludeArchive,
      excludedAsArchive,
      excludedAsStale,
      // NOT COMPUTED, always, from here. Core is the session-start path and
      // measuring the hidden set costs one `git cherry` per tip; `status` fills
      // this in from `hiddenTips` and nothing else may read the null as "none"
      // (home-base-qyu1.33.9, D4).
      hiddenUnmerged: null,
      keptForWorktree,
      sinceDays,
    },
    hiddenTips,
    repoRoot,
    worktrees,
  };
}
