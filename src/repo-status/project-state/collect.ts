/**
 * One repo's git sections: repo-status's own report with the three options of
 * D7, `readUpstream` for main against origin, and its
 * checkouts. Nothing repo-status computes is computed again here; what is added
 * is only what it never measures: how a local branch's copy on origin compares
 * with it, and that copy's footprint.
 *
 * Read-only (D2): every git call here reads, under GIT_OPTIONAL_LOCKS=0, which
 * gather.ts sets for every process of a run.
 */

import type {CheckoutsReport} from '../checkouts';
import type {BranchRow, RepoStatusReport} from '../report';
import type {
  BranchesValue,
  BranchItem,
  FetchOutcome,
  MainValue,
  OriginCopy,
  PrItem,
  PullRequestsValue,
  RepoSections,
  Section,
  WorktreesValue,
} from './types';

import {gitRead, readCheckouts, readUpstream} from '../checkouts';
import {
  DEFAULT_STATUS_SINCE_DAYS,
  defaultFilterVerdict,
  detectDefaultBranch,
} from '../core';
import {readChangedFiles} from '../overlap';
import {buildReport} from '../report';
import {readWorktreeStates} from '../worktree-state';
import {aboutHits, originAsOf} from './read-first';

function repoStatusMore(root: string): string {
  return `bun run justin-sdk repo-status status --ledger-only --all --checkouts --repo ${root}`;
}

/** Every section with one reason: nothing about the repo could be read. */
export function everySection(
  reason: string,
  command: string | null,
): RepoSections {
  const section = {command, kind: 'couldNotCheck' as const, reason};
  return {
    beads: section,
    branches: section,
    device: section,
    main: section,
    pullRequests: section,
    sessions: section,
    worktrees: section,
  };
}

/**
 * The session and bead sections before the second half of the run fills them
 * (collect-sessions.ts): could-not-check, so a run that never reached them
 * says so rather than printing nothing.
 */
const NOT_COLLECTED = {
  command: null,
  kind: 'couldNotCheck' as const,
  reason:
    'not collected: the run stopped before the session and bead sources were read',
};

/** The main checkout of the repo `top` is in (git's common dir), so a worktree path names its repo. */
function mainCheckoutOf(top: string): string {
  const common = gitRead(top, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (!common.ok) return top;
  const dir = common.value.trim();
  return dir.endsWith('/.git') ? dir.slice(0, -'/.git'.length) : top;
}

/** How a local branch compares with its copy on origin (repo-status never measures this). */
function originCopy(
  root: string,
  row: BranchRow,
  baselineSha: string,
): OriginCopy {
  if (row.isRemoteOnly || row.remote == null) return {kind: 'none'};
  if (row.remote.inSync) return {kind: 'inSync', ref: row.remote.ref};
  const argv = [
    'rev-list',
    '--left-right',
    '--count',
    `${row.tipSha}...${row.remote.sha}`,
  ];
  const read = gitRead(root, argv);
  const match = read.ok ? /^(\d+)\s+(\d+)\s*$/u.exec(read.value) : null;
  if (match?.[1] == null || match[2] == null) {
    return {
      command: `git -C ${root} ${argv.join(' ')}`,
      kind: 'unknown',
      reason: read.ok
        ? `unparseable output ${JSON.stringify(read.value)}`
        : read.error,
    };
  }
  const originOnly = Number(match[2]);
  return {
    // The origin copy's own footprint against main, read only when it holds
    // commits this branch lacks: those are the commits nothing else here shows.
    files:
      originOnly > 0
        ? readChangedFiles(baselineSha, row.remote.sha, root).files
        : [],
    kind: 'differs',
    localOnly: Number(match[1]),
    originOnly,
    ref: row.remote.ref,
  };
}

/**
 * Why `repo-status status` hides this branch by default, from repo-status's own
 * rule and window (`defaultFilterVerdict`, `DEFAULT_STATUS_SINCE_DAYS`), so the
 * two cannot drift (home-base-5igc3.113.10 F3).
 */
export function hiddenByDefault(
  row: Pick<BranchRow, 'isRemoteOnly' | 'lastCommitDate' | 'name' | 'worktree'>,
): BranchItem['hiddenByDefault'] {
  const verdict = defaultFilterVerdict(
    {...row, worktreePath: row.worktree},
    {
      ageOutWorktrees: false,
      currentBranch: null,
      excludeArchive: true,
      sinceDays: DEFAULT_STATUS_SINCE_DAYS,
    },
  );
  if (verdict === 'archive') return 'archive';
  if (verdict === 'stale')
    return `older than ${DEFAULT_STATUS_SINCE_DAYS} days`;
  return null;
}

function branchesSection(
  report: RepoStatusReport,
  about: readonly string[],
): Section<BranchesValue> {
  const root = report.repo.root;
  if (report.branches == null) {
    const failure = report.enumerationFailures?.find(
      (f) => f.what === 'branches',
    );
    return {
      command: failure?.command ?? repoStatusMore(root),
      kind: 'couldNotCheck',
      reason:
        failure == null
          ? 'the branch listing could not be read'
          : `the branch listing could not be read: ${failure.why}`,
    };
  }
  const listed: BranchItem[] = [];
  let merged = 0;
  let mirrored = 0;
  for (const row of report.branches) {
    const origin = originCopy(root, row, report.repo.baselineSha);
    const done = row.disposition === 'merged' || row.disposition === 'mirrored';
    const originAhead =
      origin.kind === 'unknown' ||
      (origin.kind === 'differs' && origin.originOnly > 0);
    if (done && !originAhead) {
      if (row.disposition === 'merged') merged += 1;
      else mirrored += 1;
      continue;
    }
    const changedFiles = row.changedFiles ?? null;
    listed.push({
      aheadOfMain: row.ahead,
      behindMain: row.behind,
      changedFiles,
      disposition: row.disposition,
      hiddenByDefault: hiddenByDefault(row),
      hits: aboutHits(about, {
        files: changedFiles,
        name: row.name,
        title: null,
      }),
      lastCommitDate: row.lastCommitDate,
      lastWork: row.lastWork?.date ?? null,
      more: `bun run justin-sdk repo-status branch ${row.name} --repo ${root}`,
      name: row.name,
      origin,
      prs: row.prs ?? null,
      where: row.isRemoteOnly ? 'remote-only' : 'local',
      worktree: row.worktree,
    });
  }
  return {
    kind: 'checked',
    value: {
      listed,
      merged,
      mirrored,
      prsNotChecked: report.enrichments.prs
        ? null
        : (report.enrichments.prsUnavailableReason ?? 'PRs were not read'),
      total: report.branches.length,
    },
  };
}

/** `gh pr view <n> -R owner/repo`, from the PR's own URL. */
function prMore(number: number, url: string): string {
  const match = /github\.com\/([^/]+\/[^/]+)\/pull\//u.exec(url);
  return match?.[1] == null
    ? `gh pr view ${url}`
    : `gh pr view ${number} -R ${match[1]}`;
}

function pullRequestsSection(
  report: RepoStatusReport,
  about: readonly string[],
  branches: Section<BranchesValue>,
): Section<PullRequestsValue> {
  if (report.openPrs == null) {
    return {
      command: `gh pr list --state all --limit 300 (run in ${report.repo.root})`,
      kind: 'couldNotCheck',
      reason: report.enrichments.prsUnavailableReason ?? 'PRs were not read',
    };
  }
  const listedByName = new Map(
    (branches.kind === 'checked' ? branches.value.listed : []).map((b) => [
      b.name,
      b,
    ]),
  );
  const rows = new Map((report.branches ?? []).map((r) => [r.name, r]));
  const rowOf = (name: string): BranchRow | undefined =>
    rows.get(name) ?? rows.get(`origin/${name}`);
  // What GitHub holds: origin's copy when there is one.
  const originTip = (row: BranchRow): string => row.remote?.sha ?? row.tipSha;
  const mainBranch = report.repo.baselineRef;
  const root = report.repo.root;
  return {
    kind: 'checked',
    value: {
      indexCount: report.openPrs.indexCount,
      indexLimit: report.openPrs.indexLimit,
      prs: report.openPrs.prs.map((pr) => {
        const row = rowOf(pr.headRefName);
        const item =
          listedByName.get(pr.headRefName) ??
          listedByName.get(`origin/${pr.headRefName}`);
        const originFiles =
          item?.origin.kind === 'differs' ? item.origin.files : [];
        // F2: a PR into another branch of this clone shows its own footprint,
        // its base's tip to its head's (three dots: from their merge base).
        const baseRow =
          pr.baseRefName === mainBranch ? undefined : rowOf(pr.baseRefName);
        const filesAgainst: PrItem['filesAgainst'] =
          pr.baseRefName === mainBranch
            ? {kind: 'main', main: mainBranch}
            : baseRow == null
              ? {
                  includes: pr.baseRefName,
                  kind: 'mainNotBase',
                  main: mainBranch,
                }
              : {base: pr.baseRefName, kind: 'base'};
        const files =
          row == null
            ? null
            : baseRow != null
              ? readChangedFiles(originTip(baseRow), originTip(row), root).files
              : row.changedFiles == null || originFiles == null
                ? null
                : [...new Set([...row.changedFiles, ...originFiles])];
        return {
          base: pr.baseRefName,
          files,
          filesAgainst,
          head: pr.headRefName,
          headInClone: row != null,
          hits: aboutHits(about, {
            files,
            name: pr.headRefName,
            title: pr.title,
          }),
          isDraft: pr.isDraft,
          more: prMore(pr.number, pr.url),
          number: pr.number,
          title: pr.title,
          url: pr.url,
        };
      }),
    },
  };
}

/** The checkouts of the repo at `root`, in `git worktree list` order; null when it failed. */
export function listCheckouts(root: string): string[] | null {
  const list = gitRead(root, ['worktree', 'list', '--porcelain']);
  if (!list.ok) return null;
  return list.value
    .split('\n')
    .flatMap((l) => (l.startsWith('worktree ') ? [l.slice(9)] : []));
}

/**
 * Every uncommitted path and the upstream of these checkouts. A repo can have
 * hundreds, at about 150 ms each, so gather.ts asks for them in slices.
 */
export function collectCheckouts(
  root: string,
  paths: readonly string[],
): CheckoutsReport {
  const name = detectDefaultBranch(root);
  const sha =
    name == null
      ? null
      : gitRead(root, ['rev-parse', '--verify', `${name}^{commit}`]);
  if (name == null || sha?.ok !== true) {
    return {
      checkouts: null,
      failures: [
        `the default branch could not be resolved${sha?.ok === false ? `: ${sha.error}` : ''}`,
      ],
    };
  }
  const wanted = new Set(paths);
  return readCheckouts(
    root,
    {name, sha: sha.value.trim()},
    readWorktreeStates([...paths], {allPaths: true}),
    (entry) => wanted.has(entry.path),
  );
}

export function worktreesSection(
  root: string,
  checkouts: CheckoutsReport | null,
  about: readonly string[],
): Section<WorktreesValue> {
  if (checkouts?.checkouts == null) {
    return {
      command: `git -C ${root} worktree list --porcelain`,
      kind: 'couldNotCheck',
      reason: checkouts?.failures.join('; ') ?? 'the checkouts were not read',
    };
  }
  return {
    kind: 'checked',
    value: {
      checkouts: checkouts.checkouts.map((c) => {
        const paths = c.state?.paths;
        const uncommitted = paths ?? null;
        const uncommittedReason =
          c.state == null
            ? (c.failures.find((f) => f.startsWith('uncommitted:')) ??
              'the checkout was not read')
            : paths === undefined
              ? 'only samples were read, not the full list'
              : paths === null
                ? (c.state.unreadableReason ?? '`git status` failed')
                : null;
        return {
          branch: c.branch,
          exists: c.exists,
          failures: c.failures,
          hits: aboutHits(about, {files: uncommitted, name: null, title: null}),
          isPrimary: c.isPrimary,
          more: `git -C ${c.path} status`,
          path: c.path,
          uncommitted,
          uncommittedReason,
          upstream: c.upstream,
        };
      }),
      failures: checkouts.failures,
    },
  };
}

function mainSection(
  report: RepoStatusReport,
  fetch: FetchOutcome,
): Section<MainValue> {
  const root = report.repo.root;
  const branch = report.repo.baselineRef;
  const failures: string[] = [];
  const upstream = readUpstream(root, branch, failures);
  if (upstream == null) {
    return {
      command: `git -C ${root} rev-list --left-right --count origin/${branch}...${branch}`,
      kind: 'couldNotCheck',
      reason:
        failures.length > 0
          ? failures.join('; ')
          : `the upstream of ${branch} could not be read`,
    };
  }
  return {
    kind: 'checked',
    value: {
      branch,
      more:
        upstream === 'none'
          ? `git -C ${root} log --oneline -10 ${branch}`
          : `git -C ${root} log --oneline --left-right ${upstream.ref}...${branch}`,
      originAsOf: originAsOf(fetch),
      upstream:
        upstream === 'none'
          ? 'none'
          : {
              ahead: upstream.ahead,
              behind: upstream.behind,
              kind: upstream.kind,
              ref: upstream.ref,
            },
    },
  };
}

export type OpenRepo =
  /** `top`: the checkout the path is in; `mainRoot`: the repo's main checkout. */
  | {kind: 'failed'; reason: string}
  | {kind: 'open'; mainRoot: string; top: string};

/** Which repo a path is in. */
export function openRepo(path: string): OpenRepo {
  const read = gitRead(path, ['rev-parse', '--show-toplevel']);
  if (!read.ok) return {kind: 'failed', reason: read.error};
  const top = read.value.trim();
  return {kind: 'open', mainRoot: mainCheckoutOf(top), top};
}

/**
 * The git sections of the checkout at `root`, after its fetch. The sessions,
 * the beads and the device are filled in by gather.ts.
 */
export function collectSections(
  root: string,
  input: {about: readonly string[]; fetch: FetchOutcome},
): RepoSections {
  const report = buildReport({
    allPrs: true,
    content: true,
    cwd: root,
    excludeArchive: false,
    keepChangedFiles: true,
    // Not read here: the merge previews, the pairwise overlaps and the
    // submodule audit. Dispositions do not depend on them.
    mergePreview: false,
    overlaps: false,
    prs: true,
    sinceDays: null,
    submodules: false,
    // The checkouts are read beside this, by `collectCheckouts`.
    worktreeState: false,
  });
  if (report == null) {
    return everySection(
      'repo-status could not build its report (no default branch, or it did not resolve to a commit)',
      `bun run justin-sdk repo-status status --ledger-only --repo ${root}`,
    );
  }
  const branches = branchesSection(report, input.about);
  return {
    beads: NOT_COLLECTED,
    branches,
    device: {
      ...NOT_COLLECTED,
      reason: 'not collected: the run stopped before the device was read',
    },
    main: mainSection(report, input.fetch),
    pullRequests: pullRequestsSection(report, input.about, branches),
    sessions: NOT_COLLECTED,
    worktrees: {
      ...NOT_COLLECTED,
      reason: 'not collected: the run stopped before the checkouts were read',
    },
  };
}
