/**
 * repo-status — assembling the one typed object every renderer consumes.
 *
 * The typed-object-in-the-middle rule: a command computes ONE schema'd object
 * and only then renders it. Nothing assembles output-shaped data directly. That
 * is what keeps YAML, `--json` and the prime injection on a single consistent
 * schema instead of three drifting ones.
 *
 * State is computed fresh on every invocation. There is deliberately no
 * "build an artifact, then inspect the artifact" mode: an artifact goes stale
 * between write and read, and it pushes a token-stingy reader toward writing
 * bespoke jq against a blob whose schema it has to relearn each time. The
 * inspection logic lives here, WITH the schema.
 *
 * Part of home-base-qyu1.1 / qyu1.4.
 */

import type {
  BranchDivergence,
  EnumerationFailure,
  FilterSummary,
  HiddenTip,
  WorktreeEntry,
} from './types';

import {type CheckoutsReport, readCheckouts} from './checkouts';
import {
  type ArchiveMirror,
  type CommitVerdict,
  countUnmergedByPatchId,
  proveContentOnBaseline,
  withPathLookupMemo,
} from './content';
import {buildCoreInventory} from './core';
import {decideDisposition, type Disposition} from './disposition';
import {type FetchAge, readFetchAge} from './fetch-age';
import {type LastWork, readLastWork} from './last-work';
import {type MergePreview, previewMerge} from './merge-preview';
import {describeMergeShape, type MergeShape} from './merge-shape';
import {
  buildOverlaps,
  type ChangedFileSet,
  type OverlapReport,
  OVERLAPS_NOT_RUN,
  readChangedFiles,
} from './overlap';
import {
  EMPTY_PR_INDEX,
  fetchPullRequests,
  openPullRequests,
  prForBranch,
  type PrIndex,
  prsForBranch,
  type PullRequest,
} from './prs';
import {
  buildSubmoduleInventory,
  EMPTY_SUBMODULE_INVENTORY,
  type SubmoduleInventory,
} from './submodules';
import {
  readUpstreamDivergence,
  readWorktreeState,
  readWorktreeStates,
  type WorktreeState,
} from './worktree-state';

/**
 * What the branches the ledger HIDES actually hold (home-base-qyu1.33.9, D4).
 *
 * The filters are the one feature that makes the answer shorter without making
 * anything in it false — and "UNMERGED WORK (3)" over a repo with seven hidden
 * branches, nearly all of them carrying commits not on main, is that shape
 * failing anyway: the headline counts the shown rows and the disclaimer under it
 * is a footnote losing to a heading. So the status path spends one `git cherry`
 * per hidden tip and states the result.
 *
 * NULL IN, NULL OUT. When the branch listing failed there are no hidden tips to
 * walk, and "0 hidden branches carry unmerged work" would be a measurement that
 * never ran. `unmeasured` carries the same discipline one level down: a tip
 * whose `cherry` failed is counted THERE and never as a clean zero.
 *
 * Runs on `buildReport` only. `buildCoreInventory` — the `prime` SessionStart
 * path — never calls this and always publishes `hiddenUnmerged: null`.
 */
export function measureHiddenUnmerged(
  hiddenTips: HiddenTip[] | null,
  baselineSha: string,
  cwd: string,
): FilterSummary['hiddenUnmerged'] {
  if (hiddenTips == null) return null;
  let branchesWithUnmergedCommits = 0;
  let unmeasured = 0;
  for (const tip of hiddenTips) {
    // The PINNED baseline and the tip's own sha — the same two commits the
    // shown rows' proofs walk, so the headline and the rows cannot describe
    // different repo states.
    const unique = countUnmergedByPatchId(baselineSha, tip.tipSha, cwd);
    if (unique == null) {
      unmeasured += 1;
      continue;
    }
    if (unique > 0) branchesWithUnmergedCommits += 1;
  }
  return {branchesWithUnmergedCommits, unmeasured};
}

export interface PrSummary {
  baseRefName: string;
  isDraft: boolean;
  number: number;
  state: string;
  url: string;
}

/** One PR on a branch row when `allPrs` asked for every one (home-base-5igc3.113.1). */
export interface PrDetail extends PrSummary {
  title: string;
}

/** One open PR in the report's `openPrs`, with the head branch it came from. */
export interface OpenPr extends PrDetail {
  headRefName: string;
}

/**
 * Every OPEN PR in the index (`allPrs`), drafts included, whether or not its
 * head branch has a row here. `indexCount` reaching `indexLimit` means the one
 * `gh pr list` was cut off, and an older open PR may be missing from `prs`.
 */
export interface OpenPrList {
  indexCount: number;
  indexLimit: number;
  prs: OpenPr[];
}

function prDetail(pr: PullRequest): PrDetail {
  return {
    baseRefName: pr.baseRefName,
    isDraft: pr.isDraft,
    number: pr.number,
    state: pr.state,
    title: pr.title,
    url: pr.url,
  };
}

/** The report's `openPrs`: null when the index was not read. */
function openPrList(index: PrIndex): OpenPrList | null {
  const open = openPullRequests(index);
  if (open == null || index.listed == null) return null;
  return {
    indexCount: index.listed.count,
    indexLimit: index.listed.limit,
    prs: open.map((pr) => ({...prDetail(pr), headRefName: pr.headRefName})),
  };
}

export interface BranchRow {
  /**
   * Kept because it is the standard metric and reads fine — but see `why`.
   *
   * BOTH ARE NULL when the divergence could not be measured (home-base-
   * qyu1.21), which is a different statement from `0`: zero means "measured,
   * and there is nothing here", null means "no measurement exists". Such a row
   * is always `disposition: review` with `provenSafe: false`, and its
   * `mergeShape.kind` is `unknown`.
   *
   * They stay two flat fields on the published row — rather than the nullable
   * `divergence` object the core inventory carries — because these are the
   * documented top-level keys every reader of the YAML/JSON already looks for,
   * and re-nesting them would break that schema for every consumer to restate
   * a fact `mergeShape` and `why` already carry.
   */
  ahead: number | null;
  archiveMirror: ArchiveMirror | null;
  behind: number | null;
  /**
   * How many files this branch changed relative to its merge base with the
   * baseline — the cheapest available proxy for how big a merge this is. Null
   * when not computed or not readable; the LIST lives on `changedFiles`, and
   * only in the `branch` deep-dive or with `keepChangedFiles`.
   */
  changedFileCount: number | null;
  /**
   * The full changed-file list: deep-dive detail, not ledger material. Absent
   * unless the `branch` deep-dive or `keepChangedFiles` asked. With
   * `keepChangedFiles` it is on EVERY row: null when the list was not read (an
   * unmeasured divergence, or a failed diff), and `[]` derived without a git
   * call when the branch has no unique commits, as `changedFileCount` is 0.
   */
  changedFiles?: string[] | null;
  /** Populated only by the `branch` deep-dive, which is where detail belongs. */
  commits?: CommitVerdict[];
  disposition: Disposition;
  isRemoteOnly: boolean;
  lastCommitDate: string;
  /**
   * The newest commit the branch has that the baseline does not, EXCLUDING
   * merges — the last time somebody actually did work here.
   *
   * `lastCommitDate` alone misled every blind reviewer of this report in the
   * same way (2026-09-07): merging main into a dormant branch updates its tip,
   * so a branch whose real work stopped weeks ago shows today's date and reads
   * as live. Both are kept because they answer different questions — "when did
   * this ref last move" and "when was this branch last advanced" — and it is
   * the gap between them that identifies a branch somebody is maintaining
   * without progressing.
   *
   * Null when the branch has no unique commits, or when it was not computed.
   */
  lastWork: {date: string; sha: string; subject: string} | null;
  /**
   * Whether the merge `mergeShape` describes would actually APPLY, and which
   * files break if not. Null when there was nothing to preview — no unique
   * commits, an unmeasured divergence, or the enrichment switched off — which
   * is a different statement from `kind: 'clean'`. See `merge-preview.ts`.
   */
  mergePreview: MergePreview | null;
  /**
   * What those two numbers already prove about merging this branch into the
   * baseline: fast-forward, real merge commit, or nothing to do.
   *
   * Always present, on every row including `merged` and `mirrored` ones. It is a
   * sha-reachability fact, orthogonal to the content-based `disposition`, and
   * the rows where the two disagree are the informative ones — a squash-merged
   * branch is `merged` yet cannot be fast-forwarded. Derived arithmetically from
   * `ahead`/`behind`; it costs no git invocation, and reports `unknown` when
   * those two numbers do not exist. See `merge-shape.ts`.
   */
  mergeShape: MergeShape;
  name: string;
  pr: PrSummary | null;
  /**
   * EVERY PR whose head is this branch, newest first (`allPrs`): `pr` above is
   * the one most decisive for the disposition, MERGED first, so a newer open or
   * draft PR can hide behind it. Absent unless asked; NULL when PR data was not
   * read, which is "PR not checked", never "no PR".
   */
  prs?: PrDetail[] | null;
  provenSafe: boolean;
  /**
   * Where else this branch exists. Null means NO remote has it — the branch is
   * on this disk only, and losing the disk loses the work.
   */
  remote: {inSync: boolean; ref: string; sha: string} | null;
  /**
   * The tip commit. Carried through from the core inventory so a plan can PIN
   * the exact commit it proved rather than re-resolving a ref later and
   * silently acting on whatever it has become by then.
   */
  tipSha: string;
  why: string;
  worktree: string | null;
  /**
   * Uncommitted work in this branch's checkout. Null when the branch has no
   * worktree, or when the enrichment was off.
   *
   * The merged group's "nothing to lose" reading depends entirely on this: it
   * is a claim about a working tree, and until this field existed it was made
   * without looking at one.
   */
  worktreeState: WorktreeState | null;
}

export interface RepoStatusSummary {
  branches: number;
  merged: number;
  mirrored: number;
  needsJudgment: number;
  provenSafe: number;
  review: number;
}

/**
 * The whole ledger.
 *
 * `branches`, `summary` and `worktrees` are NULL when the underlying `git
 * for-each-ref` / `git worktree list` could not be read (home-base-qyu1.23).
 * They are nullable rather than empty-on-failure because every one of them is
 * read as a claim: no branches means "nothing unmerged anywhere", a summary of
 * zeroes means "nothing to review", and no worktrees means "no branch is checked
 * out, so archiving is unobstructed". Emitting those over a repo git could not
 * read is the failure this schema exists to prevent — and typing them nullable
 * is what forces each consumer to say what it does about it instead of
 * inheriting an empty array by accident.
 *
 * `enumerationFailures` is present ONLY when something failed, and carries the
 * detail (which command, what is unknown, how to diagnose). The nulls are the
 * load-bearing signal; this key is the explanation, so nothing depends on a
 * reader noticing an absent key.
 */
export interface RepoStatusReport {
  /** Null when `git for-each-ref` failed — NOT the same as "no branches". */
  branches: BranchRow[] | null;
  /**
   * Every checkout's own facts — uncommitted files, upstream, last commit,
   * open beads only its branch carries (home-base-39co9.5). PRESENT ONLY when
   * `--checkouts` asked for it, so the default report is the object it always
   * was. Merge state is deliberately not in here: it is the matching row's
   * `disposition`, proven by content.
   */
  checkouts?: CheckoutsReport;
  enrichments: {
    content: boolean;
    mergePreview: boolean;
    overlaps: boolean;
    prs: boolean;
    prsUnavailableReason: string | null;
    submodules: boolean;
    /**
     * Whether working trees were inspected. False means every "nothing to lose"
     * reading in this report is about COMMITS only, which the renderer has to
     * say rather than let the reader assume.
     */
    worktreeState: boolean;
  };
  enumerationFailures?: EnumerationFailure[];
  /**
   * Every open and draft PR in the index (`allPrs`). Absent unless asked; NULL
   * when PR data was not read (`enrichments.prsUnavailableReason` says why).
   */
  openPrs?: OpenPrList | null;
  /**
   * What the walk DROPPED before `branches` was built. Always present, so a
   * short ledger can never be mistaken for a small repo (home-base-qyu1.33.1).
   */
  filtered: FilterSummary;
  /**
   * Which of the branches above are in each other's way. Every count is null
   * when the enrichment did not run, so "no overlaps" and "did not look" stay
   * distinguishable.
   */
  overlaps: OverlapReport;
  repo: {
    /** The baseline's NAME — what every sentence in this report calls it. */
    baselineRef: string;
    /**
     * The commit that name resolved to when the walk started, and the commit
     * EVERY number in this report was measured against (home-base-qyu1.33.6).
     *
     * Published because it is what makes the report auditable: with it, a reader
     * can re-run any count later and get the same answer; without it, every
     * figure here is relative to a name that has since moved. The round-2 blind
     * trial caught exactly that — the header measured after a commit landed
     * mid-run, the thirteen table rows measured before it, and nothing in the
     * output said so.
     */
    baselineSha: string;
    currentBranch: string | null;
    defaultBranch: string | null;
    /**
     * The state of the checkout the caller is standing in.
     *
     * The report described every branch except the one under the reader's feet
     * — including that it had unpushed commits and uncommitted files. Three
     * blind reviews independently ranked this the most important omission
     * (2026-09-07).
     */
    here: {
      /** Uncommitted work right here. Null when not inspected. */
      state: WorktreeState | null;
      /** Divergence from this branch's upstream. Null when there is none. */
      upstream: {ahead: number; behind: number; ref: string} | null;
    } | null;
    /**
     * When this checkout last fetched — the unstated precondition under every
     * `N behind origin/*` figure in this report. `origin/main` is a local ref,
     * so "0 behind" means "0 behind what this disk last downloaded".
     */
    remoteRefs: FetchAge;
    root: string;
  };
  submodules: SubmoduleInventory;
  /** Null when the branch listing failed — there is nothing to summarise. */
  summary: RepoStatusSummary | null;
  /** Null when `git worktree list` failed — NOT the same as "no worktrees". */
  worktrees: WorktreeEntry[] | null;
}

export interface ReportOptions {
  /**
   * Put every PR of each branch on its row (`prs`) and every open or draft PR
   * on the report (`openPrs`), titles included (home-base-5igc3.113.1, D7).
   * Reads nothing more: the one `gh pr list` already returns them all. Off by
   * default, so the default object is unchanged.
   */
  allPrs?: boolean;
  /**
   * Keep every uncommitted path in each worktree state (`paths`), not only the
   * five samples. Off by default.
   */
  allUncommittedPaths?: boolean;
  /**
   * Read every checkout's own facts into `checkouts` (home-base-39co9.5). A few
   * git reads per checkout; off by default.
   */
  checkouts?: boolean;
  /** Run the per-commit content proofs. Local but heavy. */
  content?: boolean;
  cwd: string;
  /**
   * Drop `archive/*` mirrors from the ledger. They are finished work a previous
   * reconcile already dealt with, and in a repo that has been reconciled a few
   * times they are most of the rows. Off by default here so `plan`/`apply` — the
   * callers that must see every branch — get the full set without asking.
   */
  excludeArchive?: boolean;
  /**
   * Publish each row's changed-file list as `changedFiles` (home-base-
   * 5igc3.113.1, D7). The lists are read whether or not `overlaps` is on, one
   * `git diff --name-only` per branch with unique work, the same read the
   * overlaps already make. Off by default.
   */
  keepChangedFiles?: boolean;
  /**
   * Run `git merge-tree` per branch with unique work: one cheap local call each
   * (~0.1s), answering whether the merge applies cleanly.
   */
  mergePreview?: boolean;
  /** Restrict to one branch (the `branch <name>` deep-dive). */
  only?: string;
  /**
   * Read each candidate's changed-file set and cross-compare them. Populates
   * `changedFileCount` on every row with unique work AND the `overlaps` section.
   * Linear in branches, plus a capped number of pairwise merges.
   */
  overlaps?: boolean;
  /** Max pairs to merge-check after the shared-file screen. */
  pairCap?: number;
  /** Query GitHub for PR state. Network. Independent of `content`. */
  prs?: boolean;
  /** Age gate; null keeps every branch however old (what reconcile wants). */
  sinceDays?: number | null;
  /**
   * Open EVERY worktree's submodule object store rather than just the current
   * one. Off by default because it is the only part that reaches outside the
   * worktree being inspected; on, it answers the work-at-risk question per
   * store, which is what catches commits that `git worktree remove` would eat.
   */
  submoduleStores?: boolean;
  /**
   * Inspect submodule gitlink state. Local and cheap, and independent of both
   * `content` and `prs`. The `prime` session-start path never calls
   * `buildReport` at all, so this costs it nothing whatever it is set to.
   */
  submodules?: boolean;
  /**
   * Run `git status` in every checkout, so "nothing to lose" is a claim about a
   * working tree rather than only about commits. One call per worktree.
   */
  worktreeState?: boolean;
}

const DISPOSITION_ORDER: Disposition[] = [
  'needs-judgment',
  'review',
  'mirrored',
  'merged',
];

function buildRow(
  branch: BranchDivergence,
  /** The baseline's NAME: every sentence on this row. */
  baselineRef: string,
  /** The baseline's pinned COMMIT: every git walk under this row. */
  baselineSha: string,
  cwd: string,
  ctx: {
    allPrs: boolean;
    changed: ChangedFileSet | null;
    content: boolean;
    keepChangedFiles: boolean;
    lastWork: LastWork | null;
    mergePreview: boolean;
    only: string | undefined;
    prIndex: PrIndex;
    submodulePaths: string[];
    worktreeState: WorktreeState | null;
  },
): BranchRow {
  // Skip the expensive proof when the branch has nothing unique — there is
  // nothing for it to prove, and on a large repo that is most of the work.
  //
  // Skip it too when the divergence is UNKNOWN, which is a different reason:
  // the proof enumerates "commits the baseline lacks" by walking the same
  // history with the same git that just failed to walk it, so whatever it
  // returned would describe an unknown subset of the branch. The disposition
  // engine refuses such a row before reading any proof anyway (qyu1.21); not
  // computing one keeps the row from carrying evidence nobody may rely on.
  const proof =
    ctx.content && branch.divergence != null && branch.divergence.ahead > 0
      ? proveContentOnBaseline(branch.name, baselineRef, cwd, {
          baseline: baselineSha,
          branch: branch.tipSha,
        })
      : null;

  const pr = prForBranch(ctx.prIndex, branch.name);
  const {disposition, provenSafe, why} = decideDisposition({
    baselineRef,
    branch,
    pr,
    prDataAvailable: ctx.prIndex.available,
    proof,
  });

  // Same gate as the proof, for the same two reasons: a branch with no unique
  // commits has nothing to merge, and one with an unmeasured divergence would
  // be previewed by the same git that just failed to walk it. `null` here means
  // NOT PREVIEWED, which is deliberately not expressible as `kind: 'clean'`.
  const preview =
    ctx.mergePreview && branch.divergence != null && branch.divergence.ahead > 0
      ? previewMerge(baselineRef, branch.name, cwd, {
          pins: {baseline: baselineSha, branch: branch.tipSha},
          submodulePaths: ctx.submodulePaths,
        })
      : null;

  return {
    ahead: branch.divergence?.ahead ?? null,
    archiveMirror: proof?.archiveMirror ?? null,
    behind: branch.divergence?.behind ?? null,
    // A branch with no unique commits has no unique footprint either: its merge
    // base with the baseline IS its tip, so the diff is empty. Deriving the 0
    // rather than leaving the cell blank costs no git call and keeps "measured
    // zero" distinguishable from "not measured", which a blank is not.
    changedFileCount:
      ctx.changed?.count ?? (branch.divergence?.ahead === 0 ? 0 : null),
    ...(ctx.keepChangedFiles
      ? {
          changedFiles:
            ctx.changed?.files ?? (branch.divergence?.ahead === 0 ? [] : null),
        }
      : ctx.only != null && ctx.changed?.files != null
        ? {changedFiles: ctx.changed.files}
        : {}),
    ...(ctx.only != null && proof != null
      ? {commits: proof.uniqueCommits}
      : {}),
    disposition,
    isRemoteOnly: branch.isRemoteOnly,
    lastCommitDate: branch.lastCommitDate,
    lastWork: ctx.lastWork,
    mergePreview: preview,
    mergeShape: describeMergeShape(branch.divergence, baselineRef),
    name: branch.name,
    pr:
      pr != null
        ? {
            baseRefName: pr.baseRefName,
            isDraft: pr.isDraft,
            number: pr.number,
            state: pr.state,
            url: pr.url,
          }
        : null,
    ...(ctx.allPrs
      ? {prs: prsForBranch(ctx.prIndex, branch.name)?.map(prDetail) ?? null}
      : {}),
    provenSafe,
    remote: branch.remote,
    tipSha: branch.tipSha,
    why,
    worktree: branch.worktreePath,
    worktreeState: ctx.worktreeState,
  };
}

export function buildReport(opts: ReportOptions): RepoStatusReport | null {
  const {
    allPrs = false,
    allUncommittedPaths = false,
    checkouts = false,
    content = true,
    cwd,
    excludeArchive = false,
    keepChangedFiles = false,
    mergePreview = true,
    only,
    overlaps = true,
    pairCap,
    prs = true,
    sinceDays = null,
    submoduleStores = false,
    submodules = true,
    worktreeState = true,
  } = opts;

  const inventory = buildCoreInventory({
    baseline: 'default',
    cwd,
    excludeArchive,
    sinceDays,
  });
  if (inventory == null) return null;

  // Read WITH the pin, at the start, for the same reason the pin exists: it
  // qualifies every `N behind origin/*` below, and a fetch that lands during the
  // walk must not be able to make those counts look fresher than they are.
  // Erring old is the safe direction for a number whose whole job is to say how
  // much a reassurance can be trusted.
  const remoteRefs = readFetchAge(cwd);

  const prIndex: PrIndex = prs ? fetchPullRequests({cwd}) : EMPTY_PR_INDEX;

  const selected =
    only != null
      ? inventory.branches?.filter(
          (b) => b.name === only || b.name === `origin/${only}`,
        )
      : inventory.branches;

  // `selected`, not `inventory.branches`: the per-branch gitlink audit is a
  // claim about the branch rows this report actually carries, so it must be
  // computed over exactly those rows and no others. When the branch listing
  // failed there are no such rows, and `branches: undefined` is how this module
  // says NOT CHECKED — passing `[]` instead would make it report that it
  // compared every branch and they all agreed.
  const submoduleInventory = submodules
    ? buildSubmoduleInventory({
        allWorktreeStores: submoduleStores,
        baselineRef: inventory.baselineRef,
        baselineSha: inventory.baselineSha,
        branches: selected ?? undefined,
        cwd,
        repoRoot: inventory.repoRoot,
        worktrees: inventory.worktrees,
      })
    : EMPTY_SUBMODULE_INVENTORY;

  // Changed-file sets are read ONCE and then used twice — for each row's
  // `changedFileCount` and for the pairwise intersection. Reading them per
  // consumer would double the git calls to answer the same question.
  //
  // Only branches with unique work get one: a branch with `ahead === 0` has no
  // footprint of its own to compare, and one with an unmeasured divergence has
  // already failed the walk this would repeat.
  const changedByBranch = new Map<string, ChangedFileSet>();
  if (overlaps || keepChangedFiles) {
    for (const branch of selected ?? []) {
      if (branch.divergence == null || branch.divergence.ahead === 0) continue;
      changedByBranch.set(
        branch.name,
        // Keyed by NAME, measured by SHA: the map is an index for the rows, and
        // the diff is a measurement of two commits.
        readChangedFiles(inventory.baselineSha, branch.tipSha, cwd),
      );
    }
  }

  // One `git status` per CHECKOUT, not per branch — several branches can share
  // none and no worktree is inspected twice.
  const worktreeStates = worktreeState
    ? readWorktreeStates(
        (inventory.worktrees ?? []).map((w) => w.path),
        {allPaths: allUncommittedPaths},
      )
    : new Map();

  // Submodule paths for the merge preview's gitlink check. Taken from the
  // inventory that was already built, so this costs nothing; when submodules
  // were not inspected the preview is told so and reports the check as not run
  // rather than as "no submodule moved".
  const submodulePaths = submodules
    ? submoduleInventory.entries.map((e) => e.path)
    : [];

  // Path lookups repeat across rows (the same file on the same baseline), so
  // they are remembered for this report's rows only (home-base-5igc3.113.2).
  const rows: BranchRow[] | null = withPathLookupMemo(
    () =>
      selected?.map((branch) =>
        buildRow(branch, inventory.baselineRef, inventory.baselineSha, cwd, {
          allPrs,
          changed: changedByBranch.get(branch.name) ?? null,
          content,
          keepChangedFiles,
          // Only branches with unique work have a "last work" to find; on the rest
          // the answer is empty by construction and the call would be wasted.
          lastWork:
            branch.divergence != null && branch.divergence.ahead > 0
              ? readLastWork(inventory.baselineSha, branch.tipSha, cwd)
              : null,
          mergePreview,
          only,
          prIndex,
          submodulePaths,
          worktreeState:
            branch.worktreePath != null
              ? (worktreeStates.get(branch.worktreePath) ?? null)
              : null,
        }),
      ) ?? null,
  );

  // Pairs are built from the rows this report actually SHOWS, so the overlap
  // section is a claim about the ledger above it rather than about some larger
  // set the reader cannot see. A null `rows` means there was no set to compare,
  // which `OVERLAPS_NOT_RUN` states without implying agreement.
  const overlapReport: OverlapReport =
    overlaps && rows != null
      ? buildOverlaps(
          rows
            // OPEN work only. Justin's question is about the branches still in
            // flight; a `merged` (squash-merged) or `mirrored` row is finished,
            // and pairing it against a live branch restates what that row's own
            // `mergePreview` already said, at the cost of a merge-tree run.
            .filter(
              (r) =>
                r.disposition === 'needs-judgment' ||
                r.disposition === 'review',
            )
            .filter((r) => changedByBranch.has(r.name))
            .map((r) => ({
              changed: changedByBranch.get(r.name)!,
              lastCommitDate: r.lastCommitDate,
              name: r.name,
            })),
          {cwd, pairCap},
        )
      : OVERLAPS_NOT_RUN;

  rows?.sort((a, b) => {
    const d =
      DISPOSITION_ORDER.indexOf(a.disposition) -
      DISPOSITION_ORDER.indexOf(b.disposition);
    if (d !== 0) return d;
    // An unmeasured row sorts as if it were the largest possible ahead-count:
    // within its group it is the row most likely to be hiding work, so it goes
    // to the top rather than to the bottom where a `0` would have put it.
    const aheadRank = (r: BranchRow): number =>
      r.ahead ?? Number.MAX_SAFE_INTEGER;
    if (aheadRank(a) !== aheadRank(b)) return aheadRank(b) - aheadRank(a);
    return b.lastCommitDate.localeCompare(a.lastCommitDate);
  });

  return {
    branches: rows,
    // Present only when asked for, so the default object — and every byte of
    // the default ledger — is what it was before this key existed.
    ...(checkouts
      ? {
          checkouts: readCheckouts(
            inventory.repoRoot,
            {name: inventory.baselineRef, sha: inventory.baselineSha},
            worktreeStates,
          ),
        }
      : {}),
    enrichments: {
      content,
      mergePreview,
      overlaps,
      prs: prIndex.available,
      prsUnavailableReason: prIndex.unavailableReason,
      submodules,
      worktreeState,
    },
    // Emitted only when something actually failed, so a healthy repo's output is
    // byte-for-byte what it was before this key existed.
    ...(inventory.enumerationFailures.length > 0
      ? {enumerationFailures: inventory.enumerationFailures}
      : {}),
    // The core's `filtered`, plus the one field only this path can fill in:
    // core leaves `hiddenUnmerged` null because it runs at session start and
    // this costs a git call per hidden branch (home-base-qyu1.33.9, D4).
    filtered: {
      ...inventory.filtered,
      hiddenUnmerged: measureHiddenUnmerged(
        inventory.hiddenTips,
        inventory.baselineSha,
        cwd,
      ),
    },
    overlaps: overlapReport,
    // Present only when asked for, like `checkouts`.
    ...(allPrs ? {openPrs: openPrList(prIndex)} : {}),
    repo: {
      baselineRef: inventory.baselineRef,
      baselineSha: inventory.baselineSha,
      currentBranch: inventory.currentBranch,
      defaultBranch: inventory.defaultBranch,
      here: {
        state: worktreeState
          ? readWorktreeState(cwd, {allPaths: allUncommittedPaths})
          : null,
        // MEASURED FROM THE PIN when the branch under the reader's feet IS the
        // baseline. This runs at the END of the walk while the branch table was
        // computed at the start, so it is the half that stayed live in the
        // round-2 trial: the header said `3 ahead of origin/main` against a
        // `main` that had just moved, and every row below described `main~1`.
        // A branch that is not the baseline has no pin here and is measured by
        // name, as before.
        upstream:
          inventory.currentBranch != null
            ? readUpstreamDivergence(
                inventory.currentBranch,
                cwd,
                inventory.currentBranch === inventory.baselineRef
                  ? inventory.baselineSha
                  : inventory.currentBranch,
              )
            : null,
      },
      remoteRefs,
      root: inventory.repoRoot,
    },
    submodules: submoduleInventory,
    summary:
      rows == null
        ? null
        : {
            branches: rows.length,
            merged: rows.filter((r) => r.disposition === 'merged').length,
            mirrored: rows.filter((r) => r.disposition === 'mirrored').length,
            needsJudgment: rows.filter(
              (r) => r.disposition === 'needs-judgment',
            ).length,
            provenSafe: rows.filter((r) => r.provenSafe).length,
            review: rows.filter((r) => r.disposition === 'review').length,
          },
    worktrees: inventory.worktrees,
  };
}
