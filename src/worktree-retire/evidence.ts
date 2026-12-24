/**
 * The evidence `worktree-retire` reads for one worktree (home-base-qxz04.31,
 * checks C1 to C17). `plan` records it, and finish-one.ts reads it again just
 * before removing and compares the two (evidence-types.ts, recheckKey).
 *
 * Where each check lives: commits.ts (C2, C3, C16), git-state.ts (C1's link,
 * C4, C5, C6, C8), contents.ts (C7, C9, C10), in-use.ts (C11, C12, C13),
 * idle.ts (C14, C15), needs.ts (C17). This file reads what a repo's worktrees share, makes one
 * TASK per worktree, and turns a task into evidence.
 *
 * TWO STEPS, because a plan over 544 worktrees reads five at a time in child
 * processes (readers.ts): `worktreeTask` settles everything that needs the
 * whole Mac or the whole repo, and gives a value that survives JSON;
 * `readWorktree` does the rest from that value alone.
 *
 * FAILURE IS NEVER A CLEAN VALUE (critical rules §7). A check that failed, or
 * that could not run because an earlier one failed, is a hold that says so.
 * Every read is a READ: git runs with --no-optional-locks and no fsmonitor, and
 * the one index written is a temporary one outside the repo.
 */

import type {Measured} from '../worktree-salvage/status';
import type {
  Findings,
  Hold,
  Preparation,
  WorktreeEvidence,
} from './evidence-types';

import {readdirSync, realpathSync} from 'fs';
import {basename, dirname, join, resolve} from 'path';

import {type Baseline, readBaselines} from '../repo-status/branch-safety';
import {detectDefaultBranch} from '../repo-status/core';
import {projectDirSlug} from '../thread/transcript-messages';
import {isAbsent, isRealDir} from '../tree-walk';
import {formatCount} from '../worktree-salvage/save';
import {runGit} from '../worktree-salvage/status';
import {archivedPaths} from './archive';
import {
  commitHolds,
  type CommitTask,
  lines,
  readCommits,
  readReflogOnly,
  type ReflogOnly,
} from './commits';
import {
  classifyIgnored,
  listFiles,
  parentProblems,
  readBeadsFiles,
  type RegisteredInside,
  repoFindings,
  surveyTree,
} from './contents';
import {couldNotCheck, hold, withVerdict} from './evidence-types';
import {
  moduleHolds,
  progressHolds,
  readLink,
  readSubmodules,
  readTracked,
  setAsidePatch,
} from './git-state';
import {
  idleHolds,
  openWorkHolds,
  readActivity,
  readOpenBySession,
} from './idle';
import {
  type LockState,
  lockState,
  type MachineFacts,
  mountHolds,
  type Pointer,
  pointerHolds,
  processHolds,
  readRepoPointers,
  sessionHolds,
} from './in-use';
import {assertUnderInterlock} from './interlock';
import {badKeepKeys, type Keep, readKeeps} from './keeps';
import {keyFindings} from './key-files';
import {nameKey} from './names';
import {findNeeds, needHolds, type OpenBead, readOpenBeads} from './needs';
import {stateDir} from './places';
import {handlesInside, isInside} from './processes';
import {listRecords, unreadRecordsOf} from './record';
import {readRetireSettings} from './settings';
import {readStatuses} from './statuses';
import {uncommittedFindings} from './uncommitted';

interface ListedWorktree {
  branch: string | null;
  head: string | null;
  /** Null when not locked; '' when locked without a reason. */
  lockReason: string | null;
  path: string;
  prunable: boolean;
}

/** What every worktree of one repo shares. */
export interface RepoContext {
  baselines: Baseline[];
  branches: ReadonlyMap<string, string>;
  /** The folders the command runs from: a worktree holding one is never removed. */
  commandFolders: readonly string[];
  commonDir: string;
  declared: Measured<string[]>;
  defaultBranch: string;
  home: string;
  /** Null unless `--idle`. */
  idle: {now: Date; open: Measured<Map<string, string[]>>} | null;
  /** The user config's `keep` list, by worktree name (C17). */
  keep: Measured<Record<string, string>>;
  /** Keep and merge verdicts given before (C17, F1). */
  kept: Measured<Keep[]>;
  /** Its processes are only those inside a worktree of this repo. */
  machine: MachineFacts;
  now: Date;
  /** Open beads of this repo and of home-base that name such a folder (C17). */
  openBeads: Measured<OpenBead[]>;
  pointers: Measured<Pointer[]>;
  /** The file of every record of a removal, of any repo (C17, M4). */
  records: Measured<string[]>;
  repoName: string;
  /** The main checkout's root, real path. */
  repoRoot: string;
  stash: Measured<string[]>;
  worktrees: ListedWorktree[];
}

/** One worktree, with everything settled that needs more than its own folder. */
export interface WorktreeTask {
  claudeMade: boolean;
  commit: CommitTask;
  commonDir: string;
  declared: Measured<string[]>;
  /** From C1, C10 (mounts), C11, C12, C13 and C15. */
  holds: Hold[];
  home: string;
  identity: WorktreeEvidence['identity'];
  /** Milliseconds, when `--idle` asks for C14. */
  idleAt: number | null;
  lock: LockState;
  name: string;
  /** C17: the open beads that name it. */
  needs: OpenBead[];
  notes: string[];
  /** Milliseconds: the time the reading is made at. */
  now: number;
  /** Claude processes that left it and kept a handle (C11, F2). */
  parked: string[];
  path: string;
  /** Other worktrees below it, of this repo or of another one in ~/Dev. */
  registered: RegisteredInside[];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * `git worktree list --porcelain -z`. With -z git quotes nothing, so a lock's
 * reason is read exactly: C12 compares it to the letter.
 */
export function parseWorktrees(text: string): ListedWorktree[] {
  const entries: ListedWorktree[] = [];
  for (const field of text.split('\0')) {
    const space = field.indexOf(' ');
    const key = space === -1 ? field : field.slice(0, space);
    const value = space === -1 ? '' : field.slice(space + 1);
    if (key === 'worktree') {
      entries.push({
        branch: null,
        head: null,
        lockReason: null,
        path: value,
        prunable: false,
      });
      continue;
    }
    const current = entries.at(-1);
    if (current == null) continue;
    if (key === 'HEAD') current.head = value;
    else if (key === 'branch') {
      current.branch = value.replace(/^refs\/heads\//u, '');
    } else if (key === 'locked') current.lockReason = value;
    else if (key === 'prunable') current.prunable = true;
  }
  return entries;
}

function readRefs(
  repoRoot: string,
  patterns: readonly string[],
): Measured<Map<string, string>> {
  const out = runGit(repoRoot, [
    'for-each-ref',
    '--format=%(objectname) %(refname)',
    ...patterns,
  ]);
  if (!out.ok) return out;
  return {
    ok: true,
    value: new Map(
      lines(out.value).map((line) => {
        const space = line.indexOf(' ');
        return [line.slice(space + 1), line.slice(0, space)];
      }),
    ),
  };
}

export interface ContextOptions {
  env: Record<string, string | undefined>;
  home: string;
  /** Read C14 and C15 too. */
  idleNow?: Date;
  /** The main checkout's links, when they were read ahead (plan.ts). */
  links?: Measured<string>;
  machine: MachineFacts;
  /** Default: the clock. */
  now?: Date;
}

/** Read what every worktree of a repo shares. THROWS when the interlock refuses the repo. */
export function readRepoContext(
  repoPath: string,
  options: ContextOptions,
): Measured<RepoContext> {
  assertUnderInterlock(repoPath);
  const common = runGit(repoPath, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (!common.ok) return common;
  const commonDir = realOrResolved(common.value.trim());
  const repoRoot = dirname(commonDir);
  assertUnderInterlock(repoRoot);
  const list = runGit(repoRoot, ['worktree', 'list', '--porcelain', '-z']);
  if (!list.ok) return list;
  const defaultBranch = detectDefaultBranch(repoRoot);
  if (defaultBranch == null) {
    return {
      error: `could not tell which branch is main in ${repoRoot} (no origin/HEAD, main or master)`,
      ok: false,
    };
  }
  const branches = readRefs(repoRoot, ['refs/heads']);
  if (!branches.ok) return branches;
  const baselines = readBaselines(repoRoot, defaultBranch);
  if (!Array.isArray(baselines)) return {error: baselines.error, ok: false};
  const worktrees = parseWorktrees(list.value).map((entry) => ({
    ...entry,
    path: realOrResolved(entry.path),
  }));
  const {handles} = options.machine;
  const roots = worktrees.slice(1).map((entry) => entry.path);
  const stash = runGit(repoRoot, ['stash', 'list', '--format=%gd %gs']);
  const repoName = basename(repoRoot);
  const settings = readRetireSettings(options.env);
  const records = listRecords(stateDir(options.env));
  return {
    ok: true,
    value: {
      baselines,
      branches: branches.value,
      commandFolders: [
        process.cwd(),
        process.argv[1] ?? '',
        import.meta.dirname,
      ]
        .filter((path) => path !== '')
        .map(realOrResolved),
      commonDir,
      declared: settings.ok
        ? {ok: true, value: settings.value.generated[repoName] ?? []}
        : settings,
      defaultBranch,
      home: options.home,
      idle:
        options.idleNow == null
          ? null
          : {now: options.idleNow, open: readOpenBySession(repoRoot)},
      keep: settings.ok ? {ok: true, value: settings.value.keep} : settings,
      kept: readKeeps(options.env),
      machine: {
        ...options.machine,
        handles: handles.ok
          ? {
              ok: true,
              value: handlesInside(handles.value, roots),
            }
          : handles,
      },
      now: options.now ?? options.idleNow ?? new Date(),
      openBeads:
        roots.length === 0
          ? {ok: true, value: []}
          : readOpenBeads(repoRoot, options.home),
      // The walk of a main checkout is slow, and with no worktree it says nothing.
      pointers:
        roots.length === 0
          ? {ok: true, value: []}
          : readRepoPointers(repoRoot, commonDir, options.links),
      records: records.ok ? {ok: true, value: records.value.files} : records,
      repoName,
      repoRoot,
      stash: stash.ok ? {ok: true, value: lines(stash.value)} : stash,
      worktrees,
    },
  };
}

/** Claude Code's project folder for a path. */
export function transcriptsDirFor(home: string, path: string): string {
  return join(home, '.claude', 'projects', projectDirSlug(path));
}

function countTranscripts(dir: string): Measured<number> {
  try {
    if (isAbsent(dir)) return {ok: true, value: 0};
    const entries = readdirSync(dir, {recursive: true, withFileTypes: true});
    return {ok: true, value: entries.filter((entry) => entry.isFile()).length};
  } catch (error) {
    return {error: messageOf(error), ok: false};
  }
}

/** A stash survives a removal, so naming one is a note and never a hold. */
function stashNotes(context: RepoContext, branch: string | null): string[] {
  if (!context.stash.ok) {
    return [`the stash could not be read: ${context.stash.error}`];
  }
  return context.stash.value
    .filter((line) => / (?:WIP on|On) ([^:]+):/u.exec(line)?.[1] === branch)
    .map((line) => `a stash entry was made on its branch: ${line}`);
}

/**
 * C17 (b): the user config, or a verdict given before, says to keep it. Take it
 * off the list to let it go. A person typed the names, so their case is ignored.
 * What is kept keeps the worktrees around it too (K1).
 */
function keepHolds(
  {
    home,
    keep,
    kept,
    machine,
    repoName,
    worktrees,
  }: Pick<
    RepoContext,
    'home' | 'keep' | 'kept' | 'machine' | 'repoName' | 'worktrees'
  >,
  name: string,
  inside: readonly RegisteredInside[],
): Hold[] {
  const names = new Map([
    [nameKey(`${repoName}/${name}`), ''],
    ...inside.map((one): [string, string] => [
      nameKey(one.name),
      ` (${one.name}, which lies inside it)`,
    ]),
  ]);
  const about = (worktree: string) => names.get(nameKey(worktree));
  return [
    ...(keep.ok
      ? [
          ...Object.entries(keep.value)
            .filter(([worktree]) => about(worktree) != null)
            .map(([worktree, why]) =>
              hold(
                'C17',
                `on the keep list of the user config${about(worktree) ?? ''}: ${why}`,
              ),
            ),
          ...badKeepKeys(Object.keys(keep.value), {
            home,
            inDev: machine.worktrees,
            name: repoName,
            worktrees: worktrees.slice(1).map((entry) => basename(entry.path)),
          }).map((problem) =>
            hold(
              'C17',
              `${problem}, so every worktree it could mean stays until it is corrected`,
            ),
          ),
        ]
      : [couldNotCheck('C17', keep.error)]),
    ...(kept.ok
      ? kept.value
          .filter(({worktree}) => about(worktree) != null)
          .map(({at, verdict, why, worktree}) =>
            hold(
              'C17',
              `the verdict of ${at} is ${verdict}${about(worktree) ?? ''}: ${why} (worktree-retire finish --forget-keep ${worktree} takes it off)`,
            ),
          )
      : [couldNotCheck('C17', kept.error)]),
  ];
}

/** C17: while a record of a removal that may be its own does not read (M4). */
function recordHolds({records, repoName}: RepoContext, name: string): Hold[] {
  return records.ok
    ? unreadRecordsOf(records.value, repoName, name).map((error) =>
        hold(
          'C17',
          `a record of a removal that may be its own does not read, so it may have been brought back: ${error}`,
        ),
      )
    : [couldNotCheck('C17', `the records of removals: ${records.error}`)];
}

/** The first step (see the file header). THROWS when the interlock refuses `path`. */
export function worktreeTask(context: RepoContext, path: string): WorktreeTask {
  const real = realOrResolved(path);
  assertUnderInterlock(real);
  const index = context.worktrees.findIndex((entry) => entry.path === real);
  const entry = context.worktrees[index];
  const lock = lockState(entry?.lockReason ?? null, context.machine.processes);
  const branch = entry?.branch ?? null;
  const below = (other: string) => other !== real && isInside(other, real);
  const {worktrees: inDev} = context.machine;
  const registered = [
    ...new Map(
      [
        ...(inDev.ok ? inDev.value : [])
          .filter((other) => below(other.path))
          .map((other) => ({...other, sameRepo: false})),
        ...context.worktrees
          .filter((other) => below(other.path))
          .map((other) => ({
            name: `${context.repoName}/${basename(other.path)}`,
            path: other.path,
            sameRepo: true,
          })),
      ].map((one) => [one.path, one]),
    ).values(),
  ];
  const base = {
    claudeMade: isInside(real, join(context.repoRoot, '.claude', 'worktrees')),
    commit: {
      baselines: context.baselines,
      branch,
      branchSha:
        branch == null
          ? null
          : (context.branches.get(`refs/heads/${branch}`) ?? null),
      head: entry?.head ?? null,
      repoRoot: context.repoRoot,
    },
    commonDir: context.commonDir,
    declared: context.declared,
    holds: [],
    home: context.home,
    idleAt: context.idle?.now.getTime() ?? null,
    lock,
    name: basename(real),
    needs: [],
    notes: [],
    now: context.now.getTime(),
    parked: [],
    path: real,
    registered,
  };
  const refused = (identity: WorktreeEvidence['identity']) => ({
    ...base,
    holds: [hold('C1', identity)],
    identity,
  });
  if (entry == null) return refused('not a worktree of this repo');
  if (index === 0 || real === context.repoRoot) return refused('main checkout');
  if (!isRealDir(real)) return refused('directory is gone');
  if (entry.prunable) {
    const left = listFiles(real, '');
    return {
      ...base,
      holds: [
        hold(
          'C1',
          `half removed, ${left.ok ? formatCount(left.value.length, 'file') : `and it could not be read (${left.error}): files`} left at ${real}`,
        ),
      ],
      identity: 'half removed' as const,
    };
  }
  const holds: Hold[] = [];
  if (context.commandFolders.some((folder) => isInside(folder, real))) {
    holds.push(
      hold(
        'C1',
        'this command runs from it. In Claude Code, leave it with ExitWorktree (action: keep) first, then run finish from the main checkout',
      ),
    );
  }
  if (`${base.name} ${branch ?? ''}`.includes('sdk-sweep')) {
    holds.push(
      hold('C1', 'it belongs to the justin-sdk sweep, which removes it'),
    );
  }
  const processes = processHolds(context.machine, real);
  const needs = findNeeds(context.openBeads, [
    base.name,
    ...(branch == null ? [] : [branch]),
  ]);
  holds.push(
    ...mountHolds(context.machine, real),
    ...processes.holds,
    ...sessionHolds(context.machine, real, lock),
    ...pointerHolds(context.machine, context.pointers, real, context.repoRoot),
    ...needs.holds,
    ...keepHolds(context, base.name, registered),
    ...recordHolds(context, base.name),
    ...(inDev.ok ? [] : [couldNotCheck('C7', inDev.error)]),
  );
  if (context.idle != null) {
    holds.push(
      ...openWorkHolds(
        transcriptsDirFor(context.home, real),
        context.idle.open,
      ),
    );
  }
  return {
    ...base,
    holds,
    identity: 'linked worktree',
    needs: needs.needs,
    notes: stashNotes(context, branch),
    parked: processes.parked,
  };
}

function emptyFindings(task: WorktreeTask): Findings {
  const dir = transcriptsDirFor(task.home, task.path);
  return {
    beads: null,
    branch: task.commit.branch,
    bunLockDiff: null,
    changes: null,
    commits: null,
    head: task.commit.head,
    holds: task.holds,
    identity: task.identity,
    idle: null,
    ignored: null,
    inside: task.registered.map((one) => one.name).sort(),
    name: task.name,
    notes: task.notes,
    path: task.path,
    preparations: [],
    privateFiles: [],
    reflogOnly: null,
    reflogTips: null,
    submodules: null,
    transcripts: {dir, files: countTranscripts(dir)},
    uncommitted: null,
  };
}

/** Evidence for a worktree whose reading broke: held, with the reason. */
export function unreadEvidence(
  task: WorktreeTask,
  error: string,
): WorktreeEvidence {
  return withVerdict({
    ...emptyFindings(task),
    holds: [...task.holds, couldNotCheck('C1', error)],
  });
}

/** Whether the changed files' exact content is already in main's history. */
function inMainNotes(changes: Findings['changes']): string[] {
  if (changes == null) return [];
  const {inMain} = changes;
  if (!inMain.ok) {
    return [
      `whether the changed files are in main's history could not be checked: ${inMain.error}`,
    ];
  }
  const missing = inMain.value.filter((file) => !file.inMain);
  return [
    `${inMain.value.length - missing.length} of ${formatCount(inMain.value.length, 'changed file')} have exactly this content somewhere in main's history${missing.length === 0 ? '' : `; not: ${missing.map((file) => file.path).join(', ')}`}`,
  ];
}

function preparationsFor(
  task: WorktreeTask,
  bunLockDiff: string | null,
  reflogOnly: Measured<ReflogOnly>,
): Preparation[] {
  const list: Preparation[] = [];
  if (bunLockDiff != null) {
    list.push({
      detail:
        'only bun install changed bun.lock: its patch is kept in the record',
      kind: 'drop bun.lock change',
    });
  }
  if (reflogOnly.ok && reflogOnly.value.commits.length > 0) {
    const {commits, tips} = reflogOnly.value;
    list.push({
      detail: `${formatCount(commits.length, 'commit')} only git's private folder for it names, kept by ${formatCount(tips.length, 'ref')}`,
      kind: 'keep commits',
    });
  }
  if (task.lock.kind === 'stale') {
    list.push({detail: task.lock.detail, kind: 'clear stale lock'});
  }
  return list;
}

function readLinked(task: WorktreeTask): WorktreeEvidence {
  const {commit, commonDir, path: root} = task;
  const link = readLink(root, commonDir);
  // Nothing below can be trusted when the folder does not lead to this repo.
  if (!link.ok) return unreadEvidence(task, link.error);
  const {gitDir} = link.value;
  const setAside = setAsidePatch(gitDir);
  const holds: Hold[] = [...task.holds];

  const commits = readCommits(commit);
  holds.push(
    ...commitHolds(commit, commits, {ok: true, value: link.value.head}),
    ...progressHolds(gitDir),
    ...setAside.holds,
  );
  const reflogOnly = readReflogOnly(commit.repoRoot, gitDir, link.value.head);
  if (!reflogOnly.ok) holds.push(couldNotCheck('C16', reflogOnly.error));

  const status = readStatuses(root);
  const tracked = readTracked(root);
  if (!status.ok) {
    holds.push(
      couldNotCheck('C5', status.error),
      couldNotCheck('C6', status.error),
    );
  } else if (status.value.hidden.length > 0) {
    holds.push(
      hold(
        'C5',
        `edits that git status does not show: ${status.value.hidden.slice(0, 5).join(', ')}${status.value.hidden.length > 5 ? `, and ${status.value.hidden.length - 5} more` : ''}`,
      ),
    );
  }

  if (status.ok && status.value.filtered.length > 0) {
    const {filtered} = status.value;
    holds.push(
      hold(
        'C5',
        `git compares these files through a filter, which can hide an edit: ${filtered.slice(0, 5).join(', ')}${filtered.length > 5 ? `, and ${filtered.length - 5} more` : ''}`,
      ),
    );
  }

  const changes = status.ok
    ? uncommittedFindings(root, status.value, commit.baselines[0]?.sha ?? null)
    : {bunLockDiff: null, changes: null, holds: []};
  holds.push(...changes.holds);
  const notes = [...task.notes, ...inMainNotes(changes.changes)];

  const forIdle = task.idleAt != null || task.parked.length > 0;
  const hasSubmodules = !tracked.ok || tracked.value.submodules.length > 0;
  const submodules: Findings['submodules'] = hasSubmodules
    ? readSubmodules({
        doomed: [root, gitDir],
        forIdle,
        mainRoot: commit.repoRoot,
        root,
      })
    : {ok: true, value: []};
  if (!submodules.ok) holds.push(couldNotCheck('C8', submodules.error));
  else {
    for (const state of submodules.value) {
      if (state.initialized ? !state.verified : state.strays.length > 0) {
        holds.push(hold('C8', `submodule ${state.path}: ${state.detail}`));
      }
    }
  }
  holds.push(
    ...moduleHolds(
      gitDir,
      root,
      (submodules.ok ? submodules.value : [])
        .filter((state) => state.initialized)
        .map((state) => state.path),
    ),
  );

  let ignored: Findings['ignored'] = null;
  let beads: Findings['beads'] = null;
  let newestIgnored: {ms: number; what: string} | null = null;
  if (status.ok && tracked.ok) {
    const {
      classes,
      holds: found,
      newest,
      notes: said,
    } = classifyIgnored({
      beadsAreCopied: true,
      claudeMade: task.claudeMade,
      declared: task.declared,
      forIdle,
      ignored: status.value.ignored,
      mainRoot: commit.repoRoot,
      root,
      tracked: tracked.value.paths,
    });
    ignored = {ok: true, value: classes};
    newestIgnored = newest;
    holds.push(...found);
    notes.push(...said);
    beads = readBeadsFiles(root, classes.beads, commit.repoRoot);
    if (!beads.ok) holds.push(couldNotCheck('C9', beads.error));
  } else {
    const error = !status.ok ? status.error : tracked.ok ? '' : tracked.error;
    ignored = {error, ok: false};
    holds.push(couldNotCheck('C9', error));
  }

  const survey = surveyTree(root);
  if (!survey.ok) {
    holds.push(
      couldNotCheck('C7', survey.error),
      couldNotCheck('C10', survey.error),
    );
  } else {
    const inside = repoFindings(
      root,
      survey.value.repos,
      task.registered,
      ignored.ok ? ignored.value : null,
      submodules.ok
        ? submodules.value
            .filter((state) => state.initialized)
            .map((state) => state.path)
        : [],
      status.ok ? status.value.nestedRepos : [],
    );
    notes.push(...inside.notes);
    holds.push(
      ...inside.holds,
      ...[
        ...survey.value.undeletable,
        ...parentProblems([dirname(root), dirname(gitDir)]),
      ].map((problem) => hold('C10', problem)),
    );
    // git's word for an untracked repository, should the walk have missed it.
    const missed = (status.ok ? status.value.nestedRepos : []).filter(
      (repo) => !survey.value.repos.includes(repo),
    );
    for (const repo of missed) {
      holds.push(hold('C6', `${repo}/ is an untracked repository`));
    }
  }

  // Last of these: a repository that C7 holds would be archived too.
  if (ignored.ok && tracked.ok) {
    const {value} = ignored;
    const found = keyFindings(
      {mainRoot: commit.repoRoot, root, tracked: tracked.value.paths},
      archivedPaths(value, holds),
    );
    holds.push(...found.holds);
    ignored = {ok: true, value: {...value, keys: found.keys}};
  }

  holds.push(
    ...needHolds(
      root,
      task.needs,
      status.ok ? status.value.ignored : [],
      task.declared.ok ? task.declared.value : [],
    ),
  );

  let idle: Findings['idle'] = null;
  if (forIdle) {
    const files = [
      ...(tracked.ok ? tracked.value.paths : []),
      ...(status.ok
        ? status.value.uncommitted.map((line) => line.slice(3))
        : []),
    ];
    const [newest = null] = [
      newestIgnored,
      ...(submodules.ok ? submodules.value.map((state) => state.newest) : []),
    ]
      .filter((file) => file != null)
      .sort((a, b) => b.ms - a.ms);
    const activity = readActivity(root, task.home, files, newest);
    // F2: a Claude process that left keeps a handle for as long as it runs.
    const recent = idleHolds(activity, new Date(task.now));
    for (const line of task.parked) {
      if (recent.length > 0) holds.push(hold('C11', `in use: ${line}`));
      else notes.push(`a Claude process that left it still holds ${line}`);
    }
    if (task.idleAt != null) {
      holds.push(...idleHolds(activity, new Date(task.idleAt)));
    }
    idle = activity.ok
      ? {
          ok: true,
          value: {
            at: new Date(activity.value.ms).toISOString(),
            what: activity.value.what,
          },
        }
      : activity;
  }

  const uncommitted: Findings['uncommitted'] = status.ok
    ? {ok: true, value: status.value.uncommitted}
    : status;
  return withVerdict({
    ...emptyFindings(task),
    beads,
    bunLockDiff: changes.bunLockDiff,
    changes: changes.changes,
    commits,
    holds,
    idle,
    ignored,
    notes,
    preparations: preparationsFor(task, changes.bunLockDiff, reflogOnly),
    privateFiles: setAside.files,
    reflogOnly: reflogOnly.ok
      ? {ok: true, value: reflogOnly.value.commits}
      : reflogOnly,
    reflogTips: reflogOnly.ok ? reflogOnly.value.tips : null,
    submodules,
    uncommitted,
  });
}

/** The second step. Never throws: whatever breaks is a hold. */
export function readWorktree(task: WorktreeTask): WorktreeEvidence {
  if (task.identity !== 'linked worktree')
    return withVerdict(emptyFindings(task));
  try {
    return readLinked(task);
  } catch (error) {
    return unreadEvidence(task, `the reading broke: ${messageOf(error)}`);
  }
}

/** Both steps, for one worktree, in this process. */
export function gatherEvidence(
  context: RepoContext,
  path: string,
): WorktreeEvidence {
  return readWorktree(worktreeTask(context, path));
}
