/**
 * `worktree-retire finish`, `sweep` and `log` (home-base-qxz04.31.2).
 *
 * finish <path…>        the owner of the work says it is done
 * finish --plan <file>  the backlog, from the very plan Justin saw, oldest first
 * sweep                 every repo in ~/Dev, only what was idle for 3 days
 *
 * SWITCHED OFF unless the USER config says otherwise (settings.ts), and with
 * --dry-run: every check is made, what would happen is printed, and nothing is
 * written: not in a repo, not in an archive, not in the state folder.
 */

import type {CommandIo} from '../worktree-salvage/save';
import type {Measured} from '../worktree-salvage/status';
import type {FinishSeams, FinishTarget} from './finish-one';

import {realpathSync} from 'fs';
import {basename, resolve} from 'path';

import {fieldLines, sectionHeader, spacedList, stepColumn} from '../cli-style';
import {formatLocalTimestamp} from '../date';
import {formatBytes, formatCount} from '../worktree-salvage/save';
import {
  decide,
  parseAccept,
  readVerdictsFile,
  settleVerdicts,
  type Verdict,
} from './accept';
import {broughtBack, type JudgedPlan, judgePlan} from './backlog';
import {repoRootOf} from './finish-one';
import {readMachine, readWorktreesInDev} from './in-use';
import {assertUnderInterlock} from './interlock';
import {
  badKeepKeys,
  forgetKeep,
  keepsFile,
  readKeeps,
  rememberKeeps,
} from './keeps';
import {finishAll, nothingBroke, oldestFirst, renderOutcomes} from './outcomes';
import {homeFor, stateDir} from './places';
import {buildPlan, type Plan} from './plan';
import {
  listRecords,
  readRecord,
  removedWorktrees,
  type RetireRecord,
} from './record';
import {recordTruth} from './record-truth';
import {readPlanFile} from './run';
import {readRetireSettings, removalSwitch} from './settings';

export interface FinishCommandArgs {
  /** `<repo>/<name>=<key>`, any number. */
  accept: string[];
  dryRun: boolean;
  /** Take this stored keep verdict off, and do nothing else. */
  forgetKeep?: string | null;
  /** With --plan: remove at most this many, oldest first. One left alone does not count. */
  limit: number | null;
  paths: string[];
  planFile: string | null;
  seams?: FinishSeams;
  verdictsFile: string | null;
}

function nameOf(target: FinishTarget): string {
  return `${basename(target.repoRoot)}/${basename(target.path)}`;
}

function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function readVerdicts(
  args: FinishCommandArgs,
  cwd: string,
): Measured<Verdict[]> {
  const verdicts: Verdict[] = [];
  for (const text of args.accept) {
    const parsed = parseAccept(text);
    if (!parsed.ok) return parsed;
    verdicts.push(parsed.value);
  }
  if (args.verdictsFile != null) {
    const read = readVerdictsFile(resolve(cwd, args.verdictsFile));
    if (!read.ok) return read;
    verdicts.push(...read.value);
  }
  return {ok: true, value: verdicts};
}

/** The plan's worktrees that may go: eligible, or held only by what was accepted. */
function plannedTargets(
  plan: Plan,
  verdicts: readonly Verdict[],
): {held: number; targets: FinishTarget[]} {
  const all = plan.repos.flatMap((repo) =>
    repo.worktrees.map((planned) => ({
      defaultBranch: repo.defaultBranch,
      path: planned.path,
      planned,
      repoRoot: repo.repoRoot,
    })),
  );
  const targets = all.filter(
    (target) => decide(target.planned, nameOf(target), verdicts).go,
  );
  return {held: all.length - targets.length, targets};
}

/**
 * A keep verdict with a name spelled wrong would protect nothing (F1), so a name
 * nobody knows is refused. One that was removed before is known (K3).
 */
export function unknownNames(
  verdicts: readonly Verdict[],
  known: ReadonlySet<string>,
  what: string,
  unreadRecords: readonly string[],
): string | null {
  const unknown = verdicts.find((entry) => !known.has(entry.worktree));
  return unknown == null
    ? null
    : `a verdict names ${JSON.stringify(unknown.worktree)}, which is not one of the worktrees ${what} and has no record of its removal${what === 'of the plan' ? ' since the plan was made' : ''}${unreadRecords.length === 0 ? '' : ` that could be read (${unreadRecords.join('; ')})`}`;
}

/** `worktree-retire finish`. 0: all removed (or would be). 1: one was not. 2: refused. */
export async function runFinishCommand(
  args: FinishCommandArgs,
  io: CommandIo,
): Promise<number> {
  const refuse = async (why: string) => {
    await io.stderr(
      `worktree-retire finish: refused, nothing removed: ${why}\n`,
    );
    return 2;
  };
  if (args.forgetKeep != null) {
    if (args.planFile != null || args.paths.length > 0 || args.dryRun) {
      return await refuse('--forget-keep goes alone');
    }
    const why = forgetKeep(io.env, args.forgetKeep);
    if (why != null) return await refuse(why);
    await io.stdout(`No verdict keeps ${args.forgetKeep} any more.\n`);
    return 0;
  }
  if ((args.planFile == null) === (args.paths.length === 0)) {
    return await refuse('name one or more worktrees, or give --plan <file>');
  }
  const {limit} = args;
  if (
    limit != null &&
    (args.planFile == null || limit < 1 || limit % 1 !== 0)
  ) {
    return await refuse('--limit takes a whole number above 0, with --plan');
  }
  const verdicts = readVerdicts(args, io.cwd);
  if (!verdicts.ok) return await refuse(verdicts.error);

  let targets: FinishTarget[] = [];
  let held = 0;
  let everyName: ReadonlySet<string>;
  let broughtBackText = '';
  let judged: JudgedPlan | null = null;
  let counted: Verdict[];
  let unreadRecords: string[];
  if (args.planFile == null) {
    for (const given of new Set(args.paths)) {
      const path = realOrResolved(resolve(io.cwd, given));
      const repoRoot = repoRootOf(path);
      if (!repoRoot.ok) {
        return await refuse(`${path} is not in a repo: ${repoRoot.error}`);
      }
      targets.push({
        defaultBranch: null,
        path,
        planned: null,
        repoRoot: repoRoot.value,
      });
    }
    const names = targets.map(nameOf);
    const before = removedWorktrees(stateDir(io.env));
    everyName = new Set([
      ...names,
      ...(before.ok ? before.value.removed : []).map((one) => one.worktree),
    ]);
    counted = settleVerdicts(verdicts.value, names);
    unreadRecords = before.ok ? before.value.problems : [before.error];
  } else {
    const plan = readPlanFile(resolve(io.cwd, args.planFile));
    if (!plan.ok) return await refuse(plan.error);
    const now = judgePlan(plan.value, verdicts.value, io.env);
    if (!now.ok) return await refuse(now.error);
    judged = now.value;
    counted = judged.verdicts;
    everyName = judged.names;
    unreadRecords = judged.problems;
    ({held, targets} = plannedTargets(plan.value, counted));
    broughtBackText = broughtBack(plan.value, judged);
  }
  const problem = unknownNames(
    verdicts.value,
    everyName,
    args.planFile == null ? 'given' : 'of the plan',
    unreadRecords,
  );
  if (problem != null) return await refuse(problem);
  for (const target of targets) {
    assertUnderInterlock(target.repoRoot);
    assertUnderInterlock(target.path);
  }
  // Before anything goes, and also while the switch is off: it only protects.
  const keeps = verdicts.value.filter((entry) => entry.verdict !== 'junk');
  if (keeps.length > 0 && !args.dryRun) {
    const lost = rememberKeeps(io.env, keeps);
    if (lost != null) return await refuse(lost);
    await io.stdout(
      `Stored: ${formatCount(keeps.length, 'keep or merge verdict')}, in ${keepsFile(io.env)}. Each one holds its worktree until finish --forget-keep takes it off.\n\n`,
    );
  }
  const ready = targets.length;
  let already = 0;
  if (judged != null) {
    const {back, removed, unsure} = judged;
    already = targets.filter((one) => removed.has(one.path)).length;
    targets = oldestFirst(
      targets.filter(
        (one) =>
          !removed.has(one.path) &&
          !back.has(one.path) &&
          !unsure.has(one.path),
      ),
    );
  }

  const seams = args.seams ?? {};
  const off = args.dryRun
    ? 'this is a dry run'
    : removalSwitch(io.env, 'finish').off;
  if (off != null) {
    await io.stdout(
      `NOTHING ${keeps.length > 0 && !args.dryRun ? 'ELSE ' : ''}IS REMOVED OR WRITTEN: ${off}.\n\n`,
    );
  }
  if (args.planFile != null) {
    for (const unread of unreadRecords) {
      await io.stdout(`COULD NOT READ a record: ${unread}\n\n`);
    }
    await io.stdout(
      `From the plan: ${ready} may go, ${held} held. Already removed: ${already}.\nThis run removes ${limit == null ? 'each one' : `at most ${limit}`} of the ${targets.length} that are left, oldest first. One that is left alone does not count.\n\n${broughtBackText}`,
    );
  }
  const all = await finishAll(
    targets,
    {
      command: 'finish',
      dryRun: off != null,
      env: io.env,
      machine: off == null ? null : readMachine(io.env, homeFor(io.env), seams),
      seams,
      stamp: formatLocalTimestamp(seams.now ?? new Date()),
      verdicts: counted,
    },
    io,
    limit,
  );
  await io.stdout(`\n${renderOutcomes(all, io.stdoutStyle)}\n`);
  const good = off == null ? 'removed' : 'would remove';
  return all.stopped == null &&
    all.outcomes.every((outcome) => outcome.kind === good)
    ? 0
    : 1;
}

/**
 * The daily job removes at most this many, oldest first, so that it ends long
 * before the job runner's time limit: a run killed inside git's own removal
 * would leave half a worktree behind.
 */
export const SCHEDULED_LIMIT = 40;

export interface SweepCommandArgs {
  dryRun: boolean;
  /**
   * The daily job. Switched off, it says so and reads no repo; a user config
   * that cannot be read fails it, because then nobody chose "off".
   */
  scheduled?: boolean;
  seams?: FinishSeams & {readers?: number};
}

/**
 * `worktree-retire sweep`: what a daily job runs. It accepts no hold. 0: every
 * repo was read and nothing failed, held worktrees included, or it is switched
 * off; 1: anything else.
 */
export async function runSweepCommand(
  args: SweepCommandArgs,
  io: CommandIo,
): Promise<number> {
  const seams = args.seams ?? {};
  const off = args.dryRun
    ? 'this is a dry run'
    : removalSwitch(io.env, 'sweep').off;
  if (args.scheduled === true && off != null) {
    const settings = readRetireSettings(io.env);
    if (!settings.ok) {
      await io.stderr(`worktree-retire sweep: nothing removed: ${off}\n`);
      return 1;
    }
    await io.stdout(`Nothing was read or removed: ${off}.\n`);
    return 0;
  }
  const plan = await buildPlan(
    {
      candidates: false,
      everyRepo: true,
      idle: true,
      paths: [],
      repo: null,
      seams,
    },
    io,
  );
  if (!plan.ok) {
    await io.stderr(
      `worktree-retire sweep: nothing removed, the repos could not be read: ${plan.error}\n`,
    );
    return 1;
  }
  const {held, targets} = plannedTargets(plan.value, []);
  const unread = plan.value.repos.filter((repo) => repo.error != null);
  const blocks: string[] = [];
  let failed = unread.length > 0;
  if (off == null) {
    const limit = args.scheduled === true ? SCHEDULED_LIMIT : null;
    if (limit != null && limit < targets.length) {
      await io.stdout(
        `Ready: ${targets.length}. This run takes the oldest ${limit}; the rest wait for the next run.\n\n`,
      );
    }
    const all = await finishAll(
      oldestFirst(targets),
      {
        command: 'sweep',
        dryRun: false,
        env: io.env,
        machine: null,
        seams,
        stamp: formatLocalTimestamp(seams.now ?? new Date()),
        verdicts: [],
      },
      io,
      limit,
    );
    failed ||= !nothingBroke(all.outcomes);
    blocks.push(renderOutcomes(all, io.stdoutStyle));
  } else {
    blocks.push(
      `NOTHING IS REMOVED OR WRITTEN: ${off}.`,
      sectionHeader(`Would be removed: ${targets.length}`, {
        color: io.stdoutStyle.color,
        emoji: '📋',
      }),
      oldestFirst(targets)
        .map((target) => `${' '.repeat(stepColumn(0))}${nameOf(target)}`)
        .join('\n'),
    );
  }
  blocks.push(
    `Repos: ${plan.value.repos.length}. Held: ${held} (worktree-retire plan --every-repo --idle says why).`,
  );
  // A key that keeps nothing holds whole repos, so nobody may miss it (R4).
  const settings = readRetireSettings(io.env);
  const inDev = readWorktreesInDev(homeFor(io.env));
  const badKeys = new Set(
    plan.value.repos.flatMap((repo) =>
      !settings.ok || repo.worktrees.length === 0
        ? []
        : badKeepKeys(Object.keys(settings.value.keep), {
            home: homeFor(io.env),
            inDev,
            name: repo.repoName,
            worktrees: repo.worktrees.map((worktree) => worktree.name),
          }),
    ),
  );
  failed ||= badKeys.size > 0;
  for (const problem of badKeys) {
    blocks.push(
      `CORRECT THE CONFIG: ${problem}. Every worktree it could mean is held until then.`,
    );
  }
  for (const repo of unread) {
    blocks.push(`COULD NOT READ ${repo.repoRoot}: ${repo.error ?? ''}`);
  }
  await io.stdout(`${spacedList(blocks.filter((block) => block !== ''))}\n`);
  return failed ? 1 : 0;
}

export interface LogCommandArgs {
  json: boolean;
  /** Only records whose worktree name holds this text. */
  name: string | null;
}

/** `worktree-retire log`: every record, oldest first, what became of it, and what a verdict keeps. */
export async function runLogCommand(
  args: LogCommandArgs,
  io: CommandIo,
): Promise<number> {
  const listed = listRecords(stateDir(io.env));
  if (!listed.ok) {
    await io.stderr(
      `worktree-retire log: the records could not be read: ${listed.error}\n`,
    );
    return 1;
  }
  const wanted = (path: string) =>
    args.name == null || basename(path).includes(args.name);
  const blocks: string[] = [];
  let unread = 0;
  // All of them first: a later one can say what became of an earlier one (K9).
  const read: {file: string; record: RetireRecord}[] = [];
  for (const file of listed.value.files) {
    const one = readRecord(file);
    if (one.ok) read.push({file, record: one.value});
    else if (wanted(file)) {
      unread += 1;
      blocks.push(
        `COULD NOT READ: ${one.error}\nUntil it reads, or is moved out of its folder, every worktree of that repo whose name is in its file name is left alone.`,
      );
    }
  }
  const everyRecord = read.map((one) => one.record);
  for (const {file, record} of read.filter((one) => wanted(one.file))) {
    const truth = recordTruth(record, everyRecord);
    if (args.json) {
      blocks.push(JSON.stringify({file, truth, ...record}));
      continue;
    }
    const {saved} = record;
    const bytes = record.notSaved.reduce((sum, entry) => sum + entry.bytes, 0);
    const rows = [
      {label: 'state', value: truth},
      {
        label: 'when',
        value: `${record.startedAt} by ${record.command}, justin-sdk ${record.sdkVersion}${record.sdkCommit == null ? '' : `, commit ${record.sdkCommit}`}`,
      },
      {label: 'path', value: record.path},
      {
        label: 'branch',
        value: `${record.branch ?? '(detached)'} at ${record.head}`,
      },
      ...record.accepted.map(({hold, why}) => ({
        label: 'accepted',
        value: `${hold.check}: ${hold.detail} (${why})`,
      })),
      ...[
        saved.change,
        saved.bunLock,
        saved.beads,
        saved.native,
        ...saved.privateFiles,
      ]
        .filter((path) => path != null)
        .map((path) => ({label: 'saved', value: path})),
      ...(saved.archive == null
        ? []
        : [
            {
              label: 'archived',
              value: `${formatCount(saved.archive.files, 'file')}, ${formatBytes(saved.archive.bytes)}, in ${saved.archive.folder}`,
            },
          ]),
      ...(saved.refs.length > 0 && record.evidence.reflogOnly?.ok === true
        ? [
            {
              label: 'kept',
              value: `${formatCount(record.evidence.reflogOnly.value.length, 'commit')}, by ${formatCount(saved.refs.length, 'ref')}`,
            },
          ]
        : []),
      ...saved.refs.map((ref) => ({label: 'commit kept', value: ref})),
      {
        label: 'not saved',
        value: `${formatCount(record.notSaved.length, 'file')}, ${formatBytes(bytes)}, named in the record`,
      },
      {label: 'record', value: file},
      ...record.restore.map((command) => ({
        label: 'to restore',
        value: command,
      })),
      ...record.notBack.map((line) => ({label: 'not back', value: line})),
    ];
    blocks.push(
      sectionHeader(`${record.repoName}/${record.name}`, {
        color: io.stdoutStyle.color,
        emoji: '🧹',
      }),
      fieldLines(rows, {
        color: io.stdoutStyle.color,
        indent: stepColumn(0),
        labelWidth: 12,
        width: io.stdoutStyle.width,
      }),
    );
  }
  const keeps = readKeeps(io.env);
  if (!keeps.ok) {
    unread += 1;
    blocks.push(`COULD NOT READ: ${keeps.error}\nSo every worktree is held.`);
  } else {
    for (const keep of keeps.value.filter((one) => wanted(one.worktree))) {
      blocks.push(
        args.json
          ? JSON.stringify({kept: keep})
          : `Kept: ${keep.worktree}\nThe verdict of ${keep.at} is ${keep.verdict}: ${keep.why}\nTo let it go: justin-sdk worktree-retire finish --forget-keep ${keep.worktree}`,
      );
    }
  }
  if (!args.json) {
    for (const folder of listed.value.unfinished.filter(wanted)) {
      blocks.push(
        `A run ended while it was saving, before its record: ${folder}\nThat run removed nothing.`,
      );
    }
  }
  await io.stdout(
    args.json
      ? blocks.map((block) => `${block}\n`).join('')
      : `${spacedList([...(listed.value.files.length === 0 ? ['No worktree was removed yet.'] : []), ...blocks])}\n`,
  );
  return unread > 0 ? 1 : 0;
}
