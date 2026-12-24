/**
 * `worktree-retire plan` (home-base-rub4v.1.1, home-base-qxz04.31): READ-ONLY.
 * For named worktrees, for every linked worktree of a repo (--candidates), or
 * for every repo in ~/Dev (--every-repo), it records the evidence and a verdict
 * with each hold, writes the plan as JSON under
 * $XDG_STATE_HOME/worktree-retire/plans/, and prints it. It writes nothing in
 * any repo. Outside them it writes the plan file, a temporary git index per
 * worktree (removed at once), and the shared git cherry cache.
 *
 * SCHEMA 2 (2026-12-22): a plan holds one or more repos, and typed holds.
 * `run` refuses a schema 1 plan, which was made with fewer checks.
 */

import type {OutputStyle} from '../cli-style';
import type {CommandIo} from '../worktree-salvage/save';
import type {Measured} from '../worktree-salvage/status';
import type {MachineSeams} from './in-use';

import {existsSync, mkdirSync, realpathSync, writeFileSync} from 'fs';
import {basename, join, resolve} from 'path';
import {z} from 'zod';

import {
  fieldLines,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
} from '../cli-style';
import {formatLocalTimestamp} from '../date';
import {getSdkVersion} from '../sdk-identity';
import {isRealDir, listDir} from '../tree-walk';
import {formatBytes, formatCount} from '../worktree-salvage/save';
import {readRepoContext, type WorktreeTask, worktreeTask} from './evidence';
import {
  type CheckId,
  CHECKS,
  EvidenceSchema,
  VERDICTS,
  type WorktreeEvidence,
} from './evidence-types';
import {linksArgv, readMachine} from './in-use';
import {assertUnderInterlock} from './interlock';
import {homeFor, stateDir} from './places';
import {MAX_READERS, readAll} from './readers';
import {isArchiving} from './settings';
import {type GoingFiles, whatGoes} from './what-goes';

/** 6 since home-base-qxz04.31.8: the worktrees inside each one, and how big a held path is. */
export const PLAN_SCHEMA_VERSION = 7;

export const RepoPlanSchema = z.object({
  defaultBranch: z.string().nullable(),
  /** Why the repo could not be read; its worktrees are then not listed. */
  error: z.string().nullable(),
  repoName: z.string(),
  repoRoot: z.string(),
  worktrees: z.array(EvidenceSchema),
});
export type RepoPlan = z.infer<typeof RepoPlanSchema>;

export const PlanSchema = z.object({
  createdAt: z.string(),
  /** `checked: N processes`, or why the process check failed. */
  processCheck: z.string(),
  repos: z.array(RepoPlanSchema),
  schema: z.literal(PLAN_SCHEMA_VERSION),
  sdkVersion: z.string().nullable(),
});
export type Plan = z.infer<typeof PlanSchema>;

export function planWorktrees(plan: Plan): WorktreeEvidence[] {
  return plan.repos.flatMap((repo) => repo.worktrees);
}

type Env = CommandIo['env'];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Write the plan with `wx` (never over another plan). Returns its path. */
export function writePlanFile(plan: Plan, env: Env, now: Date): string {
  const dir = join(stateDir(env), 'plans');
  mkdirSync(dir, {recursive: true});
  const [only, ...others] = plan.repos;
  const name =
    only != null && others.length === 0 ? only.repoName : 'every-repo';
  const stem = `${name}-${formatLocalTimestamp(now)}`;
  for (let attempt = 1; ; attempt += 1) {
    const file = join(
      dir,
      attempt === 1 ? `${stem}.json` : `${stem}-${attempt}.json`,
    );
    try {
      // Not indented: over 544 worktrees the tmp/ file lists alone took 72 MB.
      writeFileSync(file, `${JSON.stringify(plan)}\n`, {flag: 'wx'});
      return file;
    } catch (error) {
      const code = (error as {code?: unknown}).code;
      if (code !== 'EEXIST' || attempt >= 100) throw error;
    }
  }
}

function beadsSummary(evidence: WorktreeEvidence): string {
  if (evidence.beads == null) return 'not read';
  if (!evidence.beads.ok) return `UNKNOWN: ${evidence.beads.error}`;
  const files = evidence.beads.value;
  if (files.length === 0) return 'none';
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  const db = files.filter((file) => file.sha256 != null).length;
  return `${formatCount(files.length, 'file')}, ${formatBytes(bytes)}, copied before removal (${formatCount(db, 'DB file')} with sha256)`;
}

function transcriptsSummary(evidence: WorktreeEvidence): string {
  const files = evidence.transcripts.files;
  const count = files.ok
    ? formatCount(files.value, 'file')
    : `UNKNOWN: ${files.error}`;
  return `${evidence.transcripts.dir}\n(${count}, left in place)`;
}

/** `archived` where the user config lets the archive be made (archiveRoot). */
function classesSummary(
  evidence: WorktreeEvidence,
  archiving: boolean,
): {label: string; value: string}[] {
  const goes = whatGoes(evidence, archiving);
  const words = (label: string) => (one: GoingFiles) => ({
    label,
    value: `${one.path}: ${one.files == null ? 'an unknown number of files' : formatCount(one.files, 'file')}${one.bytes == null ? '' : `, ${formatBytes(one.bytes)}`}`,
  });
  return [
    ...goes.archived.map(words('archived')),
    ...goes.lost.map(words('not saved')),
  ];
}

function recordFields(evidence: WorktreeEvidence, archiving: boolean) {
  const fields = [
    {label: 'path', value: evidence.path},
    {
      label: 'branch',
      value: `${evidence.branch ?? '(detached)'} at ${evidence.head?.slice(0, 8) ?? '?'}`,
    },
  ];
  if (evidence.commits?.ok === true) {
    fields.push({label: 'commits', value: evidence.commits.value.detail});
  }
  for (const entry of evidence.holds) {
    fields.push({label: `held ${entry.check}`, value: entry.detail});
  }
  if (evidence.changes != null) {
    const {diffBytes, diffCut, untracked} = evidence.changes;
    fields.push({
      label: 'change',
      value: [
        `patch of ${formatBytes(diffBytes)} in the plan file${diffCut ? ', CUT at 200 kB' : ''}`,
        ...untracked.map(
          (file) => `new: ${file.path}, ${formatBytes(file.bytes)}`,
        ),
      ].join('\n'),
    });
  }
  if (evidence.acceptKey != null) {
    fields.push({label: 'accept key', value: evidence.acceptKey});
  }
  for (const entry of evidence.preparations) {
    fields.push({label: 'first', value: `${entry.kind}: ${entry.detail}`});
  }
  if (evidence.idle?.ok === true) {
    const {at, what} = evidence.idle.value;
    fields.push({label: 'last active', value: `${at} (${what})`});
  }
  for (const note of evidence.notes) fields.push({label: 'note', value: note});
  if (evidence.verdict === 'held') return fields;
  fields.push(...classesSummary(evidence, archiving));
  fields.push({label: 'beads', value: beadsSummary(evidence)});
  if (evidence.submodules?.ok === true) {
    for (const state of evidence.submodules.value) {
      if (!state.initialized) continue;
      fields.push({
        label: 'submodule',
        value: `${state.path}: ${state.detail}\n(git refuses to remove a worktree holding one; --force is used for this case only)`,
      });
    }
  }
  fields.push({label: 'transcripts', value: transcriptsSummary(evidence)});
  return fields;
}

function renderRecord(
  evidence: WorktreeEvidence,
  style: OutputStyle,
  archiving: boolean,
): string {
  const title = `${' '.repeat(stepColumn(0))}${paint(evidence.name, ['bold'], style.color)}`;
  return `${title}\n${fieldLines(recordFields(evidence, archiving), {
    color: style.color,
    indent: stepColumn(1),
    labelWidth: 14,
    width: style.width,
  })}`;
}

/** How many worktrees have each verdict, and at least one hold of each check. */
export function planCounts(plan: Plan): {
  holds: {check: CheckId; worktrees: number}[];
  verdicts: {verdict: (typeof VERDICTS)[number]; worktrees: number}[];
} {
  const all = planWorktrees(plan);
  const checks = Object.keys(CHECKS) as CheckId[];
  return {
    holds: checks
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
      .map((check) => ({
        check,
        worktrees: all.filter((w) => w.holds.some((h) => h.check === check))
          .length,
      }))
      .filter((entry) => entry.worktrees > 0),
    verdicts: VERDICTS.map((verdict) => ({
      verdict,
      worktrees: all.filter((w) => w.verdict === verdict).length,
    })),
  };
}

const SECTIONS = {
  eligible: {emoji: '✅', title: 'Eligible to retire'},
  held: {emoji: '⛔', title: 'Held'},
} as const;

/** The plan, man-page style: what it covers, the counts, then each worktree. */
export function renderPlan(
  plan: Plan,
  planFile: string | null,
  style: OutputStyle,
  options: {
    /** Whether tmp/ and what is accepted are archived first (archiveRoot). */
    archiving: boolean;
    countsOnly?: boolean;
    eligibleOnly?: boolean;
  },
): string {
  const all = planWorktrees(plan);
  const [only, ...others] = plan.repos;
  const overview =
    only != null && others.length === 0
      ? [
          {label: 'repo', value: only.repoRoot},
          {label: 'main', value: only.defaultBranch ?? 'unknown'},
        ]
      : [{label: 'repos', value: String(plan.repos.length)}];
  overview.push(
    {label: 'made', value: plan.createdAt},
    {label: 'processes', value: plan.processCheck},
  );
  if (planFile != null) overview.push({label: 'plan file', value: planFile});
  const fields = (
    rows: {label: string; value: string}[],
    labelWidth?: number,
  ) =>
    fieldLines(rows, {
      color: style.color,
      indent: stepColumn(0),
      labelWidth,
      width: style.width,
    });
  const header = (title: string, emoji: string) =>
    sectionHeader(title, {color: style.color, emoji});
  const blocks = [header('Worktree retire plan', '🧹'), fields(overview)];
  const unread = plan.repos.filter((repo) => repo.error != null);
  if (unread.length > 0) {
    blocks.push(
      header(`Repos that could not be read: ${unread.length}`, '⚠️'),
      fields(
        unread.map((repo) => ({label: repo.repoName, value: repo.error ?? ''})),
        24,
      ),
    );
  }
  if (options.countsOnly === true) {
    const counts = planCounts(plan);
    blocks.push(
      header(`Worktrees: ${all.length}`, '📋'),
      fields(
        counts.verdicts.map((entry) => ({
          label: entry.verdict,
          value: String(entry.worktrees),
        })),
        24,
      ),
      header('Held by', '⛔'),
      fields(
        counts.holds.map((entry) => ({
          label: `${entry.check} ${CHECKS[entry.check]}`,
          value: String(entry.worktrees),
        })),
        40,
      ),
    );
    return spacedList(blocks);
  }
  for (const verdict of VERDICTS) {
    if (options.eligibleOnly === true && verdict !== 'eligible') continue;
    const group = all.filter((w) => w.verdict === verdict);
    const {emoji, title} = SECTIONS[verdict];
    blocks.push(
      header(`${title}: ${group.length}`, emoji),
      ...(group.length === 0
        ? [`${' '.repeat(stepColumn(0))}none`]
        : group.map((w) => renderRecord(w, style, options.archiving))),
    );
  }
  return spacedList(blocks);
}

export interface PlanSeams extends MachineSeams {
  now?: Date;
  readers?: number;
}

export interface PlanCommandArgs {
  candidates: boolean;
  /** Every folder in ~/Dev with a .git folder, and all of their worktrees. */
  everyRepo?: boolean;
  /** `--from`: render this plan file instead of making a plan. */
  from?: string | null;
  /** Read C14 and C15 too, as the sweep will. */
  idle?: boolean;
  json?: boolean;
  paths: string[];
  /** `--repo`; null means the repo the cwd is in. */
  repo: string | null;
  /** `--report`: also write the page Justin decides on. */
  reportFile?: string | null;
  seams?: PlanSeams;
  /** `--verdicts`, with --report only. */
  verdictsFile?: string | null;
}

/** The repos of `~/Dev`: real folders holding a real .git folder. */
export function reposInDev(home: string): Measured<string[]> {
  const dev = join(home, 'Dev');
  const listing = listDir(dev);
  if (listing.kind === 'missing') {
    return {error: `${dev} does not exist`, ok: false};
  }
  if (listing.kind === 'failed') return {error: listing.reason, ok: false};
  return {
    ok: true,
    value: listing.entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dev, entry.name))
      .filter((path) => isRealDir(join(path, '.git'))),
  };
}

/**
 * Each main checkout's links, a few at a time: one `find` over a big checkout
 * takes many seconds, and one after another they took two minutes.
 */
async function readLinksAhead(
  roots: readonly string[],
): Promise<Map<string, Measured<string>>> {
  const queue = roots.filter((root) =>
    existsSync(join(root, '.git', 'worktrees')),
  );
  const read = new Map<string, Measured<string>>();
  const work = async () => {
    for (let root = queue.shift(); root != null; root = queue.shift()) {
      const child = Bun.spawn(linksArgv(realpathSync(root)), {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      read.set(
        root,
        code === 0 && stderr.trim() === ''
          ? {ok: true, value: stdout}
          : {
              error: `find exited ${code}: ${stderr.trim().split('\n')[0] ?? ''}`,
              ok: false,
            },
      );
    }
  };
  await Promise.all(Array.from({length: MAX_READERS}, work));
  return read;
}

/**
 * Build the plan in memory. THROWS when the test interlock refuses a repo. A
 * repo that cannot be read fails the plan, unless it is one of many: then the
 * plan names it with the reason.
 */
export async function buildPlan(
  args: PlanCommandArgs,
  io: Pick<CommandIo, 'cwd' | 'env'>,
): Promise<Measured<Plan>> {
  const seams = args.seams ?? {};
  const now = seams.now ?? new Date();
  const home = homeFor(io.env);
  let roots = [resolve(io.cwd, args.repo ?? '.')];
  if (args.everyRepo === true) {
    const found = reposInDev(home);
    if (!found.ok) return found;
    roots = found.value;
  }
  const machine = readMachine(io.env, home, seams);
  roots.forEach(assertUnderInterlock);
  const links = args.everyRepo === true ? await readLinksAhead(roots) : null;
  const repos: RepoPlan[] = [];
  const tasks: {repo: RepoPlan; task: WorktreeTask}[] = [];
  for (const root of roots) {
    const context = readRepoContext(root, {
      env: io.env,
      home,
      idleNow: args.idle === true ? now : undefined,
      links: links?.get(root),
      machine,
      now,
    });
    if (!context.ok) {
      if (args.everyRepo !== true) return context;
      repos.push({
        defaultBranch: null,
        error: context.error,
        repoName: basename(root),
        repoRoot: realpathSync(root),
        worktrees: [],
      });
      continue;
    }
    const {defaultBranch, repoName, repoRoot, worktrees} = context.value;
    const repo: RepoPlan = {
      defaultBranch,
      error: null,
      repoName,
      repoRoot,
      worktrees: [],
    };
    repos.push(repo);
    const targets = [
      ...(args.candidates || args.everyRepo === true
        ? worktrees.slice(1).map((w) => w.path)
        : []),
      ...(args.everyRepo === true
        ? []
        : args.paths.map((path) => resolve(io.cwd, path))),
    ];
    const seen = new Set<string>();
    for (const target of targets) {
      const task = worktreeTask(context.value, target);
      if (seen.has(task.path)) continue;
      seen.add(task.path);
      tasks.push({repo, task});
    }
  }
  const evidence = await readAll(
    tasks.map((entry) => entry.task),
    {readers: seams.readers},
  );
  evidence.forEach((entry, index) => {
    tasks[index]?.repo.worktrees.push(entry);
  });
  const {handles} = machine;
  const pids = handles.ok ? new Set(handles.value.map((h) => h.pid)).size : 0;
  return {
    ok: true,
    value: {
      createdAt: now.toISOString(),
      processCheck: handles.ok
        ? `checked: ${formatCount(pids, 'process', 'processes')} (lsof)`
        : `NOT CHECKED, so nothing is eligible: ${handles.error}`,
      repos,
      schema: PLAN_SCHEMA_VERSION,
      sdkVersion: getSdkVersion(),
    },
  };
}

/** `worktree-retire plan`. Exit 0 with the plan written; 1 when it could not be made; 2 on usage. */
export async function runPlanCommand(
  args: PlanCommandArgs,
  io: CommandIo,
): Promise<number> {
  const everyRepo = args.everyRepo === true;
  const reportFile = args.reportFile ?? null;
  const verdictsFile = args.verdictsFile ?? null;
  if (reportFile == null && (verdictsFile != null || args.from != null)) {
    await io.stderr(
      'worktree-retire plan: --from and --verdicts go with --report <file.html>\n',
    );
    return 2;
  }
  if (args.from != null) {
    if (
      args.candidates ||
      everyRepo ||
      args.idle === true ||
      args.paths.length > 0
    ) {
      await io.stderr(
        'worktree-retire plan: --from renders a plan that exists, so it takes no path, --candidates, --every-repo or --idle\n',
      );
      return 2;
    }
    const {writeReport} = await import('./report');
    return await writeReport(
      {planFile: args.from, reportFile: reportFile ?? '', verdictsFile},
      io,
    );
  }
  if (!args.candidates && !everyRepo && args.paths.length === 0) {
    await io.stderr(
      'worktree-retire plan: name one or more worktrees, or pass --candidates for every linked worktree of the repo, or --every-repo\n',
    );
    return 2;
  }
  if (everyRepo && (args.paths.length > 0 || args.repo != null)) {
    await io.stderr(
      'worktree-retire plan: --every-repo takes no path and no --repo\n',
    );
    return 2;
  }
  const plan = await buildPlan(args, io);
  if (!plan.ok) {
    await io.stderr(
      `worktree-retire plan: no plan was written, because the repo could not be read: ${plan.error}\n`,
    );
    return 1;
  }
  let file: string;
  try {
    file = writePlanFile(plan.value, io.env, args.seams?.now ?? new Date());
  } catch (error) {
    await io.stderr(
      `worktree-retire plan: the plan could not be written: ${messageOf(error)}\n`,
    );
    return 1;
  }
  await io.stdout(
    args.json === true
      ? `${JSON.stringify(plan.value)}\n`
      : `${renderPlan(plan.value, file, io.stdoutStyle, {archiving: isArchiving(io.env), countsOnly: everyRepo})}\n`,
  );
  if (reportFile == null) return 0;
  const {writeReport} = await import('./report');
  return await writeReport({planFile: file, reportFile, verdictsFile}, io);
}
