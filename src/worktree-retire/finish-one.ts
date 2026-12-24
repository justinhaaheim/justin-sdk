/**
 * THE ONE FUNCTION that finishes a worktree (home-base-qxz04.31, design ORDER
 * FOR ONE WORKTREE). `finish`, `sweep` and `run` all come through it; there is no
 * second remover.
 *
 *   1. take the repo's run lock, or refuse;
 *   2. read every check; differs from the plan it came from, or held: leave it;
 *   3. claim a record folder; save what must be saved, and archive tmp/ and what was
 *      accepted (archive.ts), each copy verified;
 *   4. write the record, state `removing`, with how to bring the worktree back;
 *   5. read every check AGAIN, and compare the copies with their sources again;
 *   6. clear a dead session's lock;
 *   7. a last look, then `git worktree remove` (remove.ts);
 *   8. confirm that the folder is gone and the branch names the same commit;
 *   9. complete the record.
 *
 * WHEN THE PROCESS DIES. In 1 to 3 nothing in the worktree was touched, and the
 * record folder has no record beside it, which `log` names. From 4 on the record
 * says `removing`, and `log` reads the disk for what became of it. The lock goes
 * with the process.
 *
 * ONE WORKTREE MUST NOT STOP THE OTHERS (home-base-qxz04.31.8, K4). Whatever breaks
 * before git's removal has started, a throw included, leaves this one alone, with
 * its reason, and is marked `broke`; outcomes.ts stops the run only after three of
 * those. A removal that failed after it started is a FAILURE and stops the run at
 * once, because it cannot be repeated.
 *
 * Dry (`dryRun`), it ends after step 2 and writes nothing anywhere: no lock, no
 * folder, no log line.
 */

import type {CommandIo} from '../worktree-salvage/save';
import type {Measured} from '../worktree-salvage/status';
import type {WorktreeEvidence} from './evidence-types';
import type {MachineFacts, MachineSeams} from './in-use';

import {appendFileSync, existsSync, mkdirSync, realpathSync} from 'fs';
import {basename, dirname, join, resolve} from 'path';

import {forgetRemotes} from '../repo-status/branch-safety';
import {getSdkVersion, UNKNOWN_VERSION} from '../sdk-identity';
import {SDK_LATEST} from '../sdk-invocation';
import {INDEX_DIR} from '../worktree-salvage/manifest';
import {runGit} from '../worktree-salvage/status';
import {decide, type Decision, type Verdict} from './accept';
import {archiveOutlook} from './archive';
import {RETIRED_REFS} from './commits';
import {
  type FoundFile,
  listFiles,
  repositoryOf,
  withoutSlash,
} from './contents';
import {readRepoContext, readWorktree, worktreeTask} from './evidence';
import {recheckDifferences} from './evidence-types';
import {readLink} from './git-state';
import {readMachine} from './in-use';
import {assertUnderInterlock, isInterlockRefusal} from './interlock';
import {beadsBackupsDir, homeFor, stateDir} from './places';
import {isInside} from './processes';
import {
  claimRecord,
  RECORD_SCHEMA_VERSION,
  type RecordPlace,
  type RetireRecord,
  sdkCommitAt,
  writeRecord,
} from './record';
import {
  branchSha,
  type ClassedBy,
  clearStaleLock,
  removeWorktree,
} from './remove';
import {takeRunLock} from './run-lock';
import {type Kept, saveWorktree, type SavingSeams, stillSaved} from './saving';
import {archiveRoot, repoHolding} from './settings';
import {stepsFor} from './what-goes';

export type Step = 'checked' | 'recorded' | 'removed' | 'saved' | 'unlocked';

/** Test seams. Production passes none. */
export interface FinishSeams extends MachineSeams, SavingSeams {
  /** Called right after a step is done. */
  after?: (step: Step) => void;
  now?: Date;
}

export interface FinishTarget {
  /** The plan's: when git names another one now, nothing goes. Null without a plan. */
  defaultBranch: string | null;
  path: string;
  /** The evidence it was chosen by; null when the caller names it directly. */
  planned: WorktreeEvidence | null;
  repoRoot: string;
}

export interface FinishOptions {
  command: 'finish' | 'run' | 'sweep';
  dryRun: boolean;
  env: CommandIo['env'];
  /** One reading of the Mac's processes for a whole dry run; never for a removal. */
  machine: MachineFacts | null;
  seams: FinishSeams;
  stamp: string;
  verdicts: readonly Verdict[];
}

export type Outcome =
  /** git's removal had started, and it was not cleanly removed. Stops the run. */
  | {kind: 'failed'; name: string; reason: string; record: string | null}
  /**
   * Left alone, and whole. `broke`: not a check that held it, but something that
   * failed, which may be the disk. `record`: when one was written already.
   */
  | {
      broke: boolean;
      kind: 'left';
      name: string;
      reasons: string[];
      record: string | null;
    }
  | {
      /** The folder its tmp/ and accepted files are in; null when there were none. */
      archive: string | null;
      evidence: WorktreeEvidence;
      forced: string | null;
      kind: 'removed';
      name: string;
      record: string;
      /** What went wrong and does not matter to the worktree. */
      remarks: string[];
    }
  | {kind: 'would remove'; name: string; steps: string[]};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Append one line to log.jsonl. THROWS when it cannot be written. */
export function appendLog(
  env: CommandIo['env'],
  entry: Record<string, unknown>,
): void {
  mkdirSync(stateDir(env), {recursive: true});
  appendFileSync(
    join(stateDir(env), 'log.jsonl'),
    `${JSON.stringify({at: new Date().toISOString(), ...entry})}\n`,
  );
}

function quoted(text: string): string {
  return `'${text.replaceAll("'", String.raw`'\''`)}'`;
}

/**
 * The commands that bring it back, in order: the folder, then one for each thing
 * that was saved (R12), so nobody has to know where a copy belongs.
 */
function restoreCommands(
  repoRoot: string,
  evidence: WorktreeEvidence,
  saved: Kept['saved'],
): string[] {
  const at = quoted(evidence.path);
  const head = evidence.head ?? '';
  const detached = `git -C ${quoted(repoRoot)} worktree add --detach ${at} ${head}`;
  const commands =
    evidence.branch == null
      ? [detached]
      : [
          `git -C ${quoted(repoRoot)} worktree add ${at} ${quoted(evidence.branch)}`,
          // The branch lives on, so the line above may give another state (K2).
          `# The branch named ${head}. When it has moved, is gone or is checked out elsewhere, run this instead of the line above: ${detached}`,
        ];
  if (
    evidence.submodules?.ok === true &&
    evidence.submodules.value.some((state) => state.initialized)
  ) {
    commands.push(`git -C ${at} submodule update --init --recursive`);
  }
  if (saved.archive != null) {
    // -c: clones again, so that it takes no space. Its folders keep their dates.
    commands.push(
      `cp -cRp ${quoted(`${join(saved.archive.folder, 'files')}/.`)} ${quoted(`${evidence.path}/`)}`,
    );
  }
  if (saved.native != null) {
    commands.push(
      `cp -Rp ${quoted(`${saved.native}/.`)} ${quoted(`${evidence.path}/`)}`,
    );
  }
  if (saved.beads != null) {
    const to = quoted(join(evidence.path, '.beads'));
    commands.push(
      `mkdir -p ${to} && cp -Rp ${quoted(`${join(saved.beads, '.beads')}/.`)} ${to}`,
    );
  }
  if (saved.change != null) {
    // Never the SDK that the repo pins: an older one may bring back less (L7).
    commands.push(
      `${SDK_LATEST} worktree-salvage restore ${quoted(saved.change)} --into ${at} --apply-deletions`,
    );
  }
  if (saved.bunLock != null) {
    commands.push(`git -C ${at} apply ${quoted(saved.bunLock)}`);
  }
  for (const file of saved.privateFiles) {
    commands.push(
      `cp -p ${quoted(file)} "$(git -C ${at} rev-parse --absolute-git-dir)/"`,
    );
  }
  for (const ref of saved.refs) {
    // A branch for each, so that the commit shows up where people look.
    const [sha = '', name = ''] = ref.split('/').reverse();
    commands.push(
      `git -C ${quoted(repoRoot)} branch -f ${quoted(`retired/${name}/${sha.slice(0, 12)}`)} ${quoted(ref)}`,
    );
  }
  return commands;
}

/** What none of the commands brings back, one line each (K2). */
function notBroughtBack(
  evidence: WorktreeEvidence,
  {change, saved}: Kept,
): string[] {
  const staged =
    saved.change != null && evidence.uncommitted?.ok === true
      ? evidence.uncommitted.value.filter((line) => !/^[ .?]/u.test(line))
      : [];
  return [
    ...(staged.length === 0
      ? []
      : [
          `what was staged with git add: the files come back, not staged. It was: ${staged.join(', ')}`,
        ]),
    // Its only copy: no file of the worktree had these bytes (L8).
    ...(change?.indexEntries ?? []).map(
      ({file, path}) =>
        `${path} as git add had it, which was in no file: it is saved as ${join(saved.change ?? '', INDEX_DIR, file)}`,
    ),
    ...evidence.preparations
      .filter((entry) => entry.kind === 'clear stale lock')
      .map((entry) => `the lock of a session that had ended: ${entry.detail}`),
  ];
}

/**
 * Every file that goes with no copy, except in folders that can be made again. A
 * repository in one of those was made by somebody, so its files are named (L11).
 */
function filesNotSaved(
  evidence: WorktreeEvidence,
  /** What is in the archive. */
  archived: ReadonlySet<string>,
): Measured<RetireRecord['notSaved']> {
  if (evidence.ignored?.ok !== true) {
    return {error: 'the ignored files were not listed', ok: false};
  }
  const {beads, declared, held, keys, rebuildable, tmp} =
    evidence.ignored.value;
  const isKey = new Set(keys?.map((file) => file.path));
  const copied = new Set([
    ...evidence.ignored.value.copied
      .map((file) => file.path)
      .filter((path) => !isKey.has(path)),
    ...(evidence.beads?.ok === true
      ? evidence.beads.value.map((file) => file.path)
      : []),
  ]);
  const files: FoundFile[] = [];
  for (const path of [
    ...beads,
    ...[...declared, ...held].map((entry) => entry.path),
    ...evidence.holds.map(repositoryOf).filter((folder) => folder != null),
  ]) {
    const listed = listFiles(evidence.path, withoutSlash(path));
    if (!listed.ok) return listed;
    files.push(...listed.value.filter((file) => !copied.has(file.rel)));
  }
  const all = [
    ...tmp.flatMap((folder) => folder.list),
    ...rebuildable.flatMap((folder) => folder.list),
    ...(evidence.submodules?.ok === true
      ? evidence.submodules.value.flatMap((state) => state.results ?? [])
      : []),
    ...files.map((file) => ({
      bytes: file.bytes,
      date: new Date(file.mtimeMs).toISOString(),
      path: file.rel,
    })),
  ];
  // Once each: a repository can lie in a folder that is listed as well.
  return {
    ok: true,
    value: [...new Map(all.map((file) => [file.path, file])).values()].filter(
      (file) => !archived.has(file.path),
    ),
  };
}

function withoutTmpLists(evidence: WorktreeEvidence): WorktreeEvidence {
  const {ignored} = evidence;
  if (ignored?.ok !== true) return evidence;
  const tmp = ignored.value.tmp.map((folder) => ({...folder, list: []}));
  return {...evidence, ignored: {ok: true, value: {...ignored.value, tmp}}};
}

interface Reading {
  by: ClassedBy;
  commonDir: string;
  evidence: WorktreeEvidence;
  repoName: string;
}

/** `broke`: a reading failed. Else the plan and the repo no longer agree. */
type ReadAgain =
  | {broke: boolean; error: string; ok: false}
  | {ok: true; value: Reading};

function read(target: FinishTarget, options: FinishOptions): ReadAgain {
  const {env, seams} = options;
  const home = homeFor(env);
  const now = seams.now ?? new Date();
  const context = readRepoContext(target.repoRoot, {
    env,
    home,
    // What a plan with --idle chose, as the sweep's does, is read the same way
    // again: C14 and C15 too, whichever command took the plan (F2).
    idleNow: target.planned?.idle == null ? undefined : now,
    machine: options.machine ?? readMachine(env, home, seams),
    now,
  });
  if (!context.ok) return {...context, broke: true};
  const {commonDir, defaultBranch, repoName} = context.value;
  // Everything C2 proved, it proved against the plan's (R13).
  if (target.defaultBranch != null && defaultBranch !== target.defaultBranch) {
    return {
      broke: false,
      error: `its default branch is ${defaultBranch} now, and was ${target.defaultBranch} in the plan; make a new plan`,
      ok: false,
    };
  }
  const task = worktreeTask(context.value, target.path);
  return {
    ok: true,
    value: {
      by: {claudeMade: task.claudeMade, declared: task.declared},
      commonDir,
      evidence: readWorktree(task),
      repoName,
    },
  };
}

/** Steps 3 to 9. The lock is held. `archive`: where, or null when it is off. */
function removeRead(
  target: FinishTarget,
  options: FinishOptions,
  archive: string | null,
  first: Reading,
  decision: Extract<Decision, {go: true}>,
): Outcome {
  const {env, seams, stamp, verdicts} = options;
  const {commonDir, evidence, repoName} = first;
  const {name} = evidence;
  const worktree = `${repoName}/${name}`;
  const after = (step: Step) => seams.after?.(step);
  const log = (entry: Record<string, unknown>) => {
    appendLog(env, {
      command: options.command,
      run: stamp,
      worktree: evidence.path,
      ...entry,
    });
  };
  let place: RecordPlace | null = null;
  let record: RetireRecord | null = null;
  /**
   * The record is completed when there is one; that it could not be is said too.
   * State `not removed`: nothing was deleted, so the others go on (K4).
   */
  const failed = (
    step: string,
    reason: string,
    state: 'failed' | 'not removed' = 'not removed',
  ): Outcome => {
    let text = reason;
    if (place != null && record != null) {
      try {
        writeRecord(place.file, {
          ...record,
          endedAt: new Date().toISOString(),
          reason,
          state,
        });
      } catch (error) {
        text += `\nand its record could not be completed: ${messageOf(error)}`;
      }
    }
    try {
      log({outcome: 'failed', reason, step});
    } catch (error) {
      text += `\nand the log could not be written: ${messageOf(error)}`;
    }
    const file = record == null ? null : (place?.file ?? null);
    return state === 'failed'
      ? {kind: 'failed', name, reason: text, record: file}
      : {
          broke: true,
          kind: 'left',
          name,
          reasons: [
            `it was NOT removed, and is still at ${evidence.path}: ${text}`,
          ],
          record: file,
        };
  };

  const link = readLink(evidence.path, commonDir);
  if (!link.ok) return failed('save', link.error);
  const {gitDir} = link.value;
  const changeAccepted = decision.accepted.some(
    ({hold}) => hold.check === 'C6',
  );
  let kept: Kept;
  try {
    log({outcome: 'started', step: 'save'});
    place = claimRecord(stateDir(env), repoName, name, stamp);
    const saved = saveWorktree(
      evidence,
      {
        archive: archive == null ? null : {repoName, root: archive, stamp},
        beads: join(
          beadsBackupsDir(env),
          repoName,
          `${stamp}-retire`,
          basename(place.folder).slice(stamp.length + 1),
        ),
        folder: place.folder,
        gitDir,
        repoRoot: target.repoRoot,
      },
      changeAccepted,
      seams,
    );
    if (!saved.ok) return failed('save', saved.error);
    kept = saved.value;
  } catch (error) {
    return failed('save', messageOf(error));
  }
  after('saved');

  const archived = kept.archive?.made ?? null;
  const notSaved = filesNotSaved(evidence, archived?.paths ?? new Set());
  if (!notSaved.ok) return failed('record', notSaved.error);
  const written: RetireRecord = {
    accepted: decision.accepted,
    branch: evidence.branch,
    command: options.command,
    endedAt: null,
    evidence: withoutTmpLists(evidence),
    forced: null,
    head: evidence.head ?? '',
    name,
    notBack: notBroughtBack(evidence, kept),
    notSaved: notSaved.value,
    path: evidence.path,
    reason: null,
    repoName,
    repoRoot: target.repoRoot,
    restore: restoreCommands(target.repoRoot, evidence, kept.saved),
    saved: kept.saved,
    schema: RECORD_SCHEMA_VERSION,
    sdkCommit: sdkCommitAt(resolve(import.meta.dirname, '../..')),
    sdkVersion: getSdkVersion() ?? UNKNOWN_VERSION,
    startedAt: (seams.now ?? new Date()).toISOString(),
    state: 'removing',
  };
  try {
    writeRecord(place.file, written);
    log({outcome: 'ok', record: place.file, step: 'record'});
  } catch (error) {
    return failed(
      'record',
      `its record could not be written: ${messageOf(error)}`,
    );
  }
  record = written;
  after('recorded');

  const again = read(target, options);
  if (!again.ok) return failed('recheck', again.error);
  const second = again.value.evidence;
  const now = decide(second, worktree, verdicts);
  const differences = [
    ...recheckDifferences(evidence, second),
    ...(now.go ? [] : now.reasons),
    ...stillSaved(kept, second, target.repoRoot),
  ];
  if (differences.length > 0) {
    return failed(
      'recheck',
      `it changed while it was being saved:\n${differences.join('\n')}`,
    );
  }
  after('checked');

  const lock = clearStaleLock(target.repoRoot, second, gitDir);
  if (lock != null) return failed('unlock', lock);
  after('unlocked');

  const removed = removeWorktree(
    target.repoRoot,
    commonDir,
    second,
    again.value.by,
    kept.change != null,
  );
  if (!removed.ok) {
    return failed(
      'remove',
      removed.reason,
      removed.untouched ? 'not removed' : 'failed',
    );
  }
  after('removed');

  // The folder is gone. The commit it stood on must still have a name.
  let problem: string | null = null;
  const {branch, head} = second;
  if (branch != null && branchSha(target.repoRoot, branch) !== head) {
    const ref = `${RETIRED_REFS}/${name.replaceAll(/[^\w-]/gu, '-')}/${head ?? ''}`;
    const keptHead = runGit(target.repoRoot, ['update-ref', ref, head ?? '']);
    problem = `the worktree is removed, but its branch ${branch} no longer names ${head ?? ''}; ${keptHead.ok ? `that commit is kept by ${ref}` : `and no ref could be made for that commit: ${keptHead.error}`}`;
  }
  try {
    writeRecord(place.file, {
      ...record,
      endedAt: new Date().toISOString(),
      forced: removed.forced,
      reason: problem,
      state: 'removed',
    });
    log({forced: removed.forced, outcome: 'ok', step: 'remove'});
  } catch (error) {
    problem = `${problem == null ? '' : `${problem}\n`}the worktree is removed, but its record still says "removing": ${messageOf(error)}`;
  }
  return problem == null
    ? {
        archive: archived?.folder ?? null,
        evidence: second,
        forced: removed.forced,
        kind: 'removed',
        name,
        record: place.file,
        remarks:
          archived?.indexProblem == null
            ? []
            : [
                `the list of the archive could not be written, and the archive itself is whole: ${archived.indexProblem}`,
              ],
      }
    : {kind: 'failed', name, reason: problem, record: place.file};
}

/**
 * The record, the log, the beads copies and the archive must outlive the worktree and
 * the repo (B1): null when each lies outside both, else the reason.
 */
function placeProblem(
  env: CommandIo['env'],
  repoRoot: string,
  archive: string | null,
): string | null {
  for (const [what, folder] of [
    ['the state folder', stateDir(env)],
    ['the folder for beads copies', beadsBackupsDir(env)],
    ...(archive == null ? [] : [['the archive', archive] as const]),
  ] as const) {
    let real = resolve(folder);
    while (!existsSync(real)) real = dirname(real);
    const repo = repoHolding(folder);
    if (repo != null || isInside(realpathSync(real), realpathSync(repoRoot))) {
      return `${what} ${folder} is inside ${repo ?? repoRoot}, so what is recorded there could go with it`;
    }
  }
  return null;
}

/**
 * Finish one worktree. THROWS only when the test interlock refuses it. Any other
 * throw leaves the worktree alone when its folder is still there: git's removal
 * itself never throws (remove.ts).
 */
export function finishOne(
  target: FinishTarget,
  options: FinishOptions,
): Outcome {
  assertUnderInterlock(target.repoRoot);
  assertUnderInterlock(target.path);
  const name = basename(target.path);
  const left = (...reasons: string[]): Outcome => ({
    broke: false,
    kind: 'left',
    name,
    reasons,
    record: null,
  });
  const broke = (reason: string): Outcome => ({
    broke: true,
    kind: 'left',
    name,
    reasons: [reason],
    record: null,
  });
  const wasThere = existsSync(target.path);
  let release: (() => void) | null = null;
  try {
    // Known, and no sign of a bad disk: all of its worktrees are left alone, and
    // the other repos go on.
    if (!existsSync(target.repoRoot)) {
      return left(
        `its repo is not at ${target.repoRoot} any more; make a new plan`,
      );
    }
    if (!wasThere && target.planned != null) {
      return left(
        'its folder is gone: something removed or moved it since the plan was made',
      );
    }
    const archive = archiveRoot(options.env);
    if (!archive.ok) return left(archive.error);
    if (archive.value != null) assertUnderInterlock(archive.value);
    const place = placeProblem(options.env, target.repoRoot, archive.value);
    if (place != null) return left(place);
    if (!options.dryRun) {
      const lock = takeRunLock(stateDir(options.env), target.repoRoot);
      if (lock.kind === 'busy') {
        return left(
          `another finish is at work in ${target.repoRoot}; run this again when it has ended`,
        );
      }
      if (lock.kind === 'failed') {
        return broke(`the run lock could not be taken: ${lock.reason}`);
      }
      ({release} = lock);
      // The remote is asked for each worktree, not once per run (C2).
      forgetRemotes();
    }
    const first = read(target, options);
    if (!first.ok) {
      const why = `the repo could not be read: ${first.error}`;
      return first.broke ? broke(why) : left(why);
    }
    const {evidence, repoName} = first.value;
    const differences =
      target.planned == null
        ? []
        : recheckDifferences(target.planned, evidence);
    if (differences.length > 0) {
      return left(
        'changed since the plan, so it was left alone:',
        ...differences,
      );
    }
    const decision = decide(
      evidence,
      `${repoName}/${evidence.name}`,
      options.verdicts,
    );
    if (!decision.go) return left(...decision.reasons);
    if (!options.dryRun) {
      return removeRead(target, options, archive.value, first.value, decision);
    }
    const outlook =
      archive.value == null
        ? null
        : archiveOutlook(
            evidence,
            {repoName, root: archive.value},
            options.seams,
          );
    if (outlook?.ok === false) return broke(outlook.error);
    return {
      kind: 'would remove',
      name,
      steps: stepsFor(
        evidence,
        decision,
        archive.value != null,
        outlook?.value ?? null,
      ),
    };
  } catch (error) {
    if (isInterlockRefusal(error)) throw error;
    const reason = `something broke: ${messageOf(error)}`;
    return wasThere && !existsSync(target.path)
      ? {
          kind: 'failed',
          name,
          reason: `its folder is gone, and then ${reason}. See worktree-retire log`,
          record: null,
        }
      : broke(reason);
  } finally {
    release?.();
  }
}

/** The main checkout's root of the repo that `path` is a worktree of. */
export function repoRootOf(path: string): Measured<string> {
  const common = runGit(path, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  return common.ok ? {ok: true, value: dirname(common.value.trim())} : common;
}
