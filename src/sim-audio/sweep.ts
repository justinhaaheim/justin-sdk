/**
 * `sim-audio sweep` (epic home-base-be4eh D6, D8, D9, D12, D13; bead home-base-be4eh.3):
 * route every simulator that is not yet silent to the silent output, and report every
 * simulator it could not route.
 *
 * NO SHUTDOWN, BOOT OR ERASE, BY CONSTRUCTION (D6). `planSweep` is pure: it turns the
 * simulator list and the files already read into one `SweepAction` per simulator, and
 * that type has no member that shuts down, boots or erases anything. The executor's only
 * simctl call is the `list` inside the writer's fresh state check. A shut-down
 * simulator's route takes effect at its next boot.
 *
 * A BOOTED SIMULATOR IS SKIPPED BY DEFAULT (D9, mayor H23 2026-11-28): another session
 * may be using it, so the sweep writes nothing under it, reports it "left for the next
 * run" (not a failure), and routes it on a later run once it is shut down. Only a run by
 * hand with `--write-booted` (`booted: 'next-boot'`) writes a booted simulator's route
 * file, which CoreSimulator keeps at shutdown and applies at the next boot (measured,
 * home-base-be4eh.1 M2); `--scheduled` refuses that flag. `planSweep` and `sweep` take
 * the choice explicitly; only `sweepCommand` maps the flag to it.
 *
 * FAILURE IS NOT EMPTY (critical rule 7). The exit code is 1 on any real failure: the
 * silent device missing, a simctl failure, an unreadable route file or applied copy, a
 * write or read-back failure, a simulator that changed state under the sweep, an
 * unreadable config, or a state file that could not be written. A simulator caught
 * mid-boot or mid-shutdown is "left for the next run", which is reported and is not a
 * failure (D12), and the summary keeps "silent" apart from "could not check".
 *
 * Every path is injected (D5): the devices root and state dir through `RouteContext`,
 * the config file as an argument. Only run.ts names the real ones.
 */
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';

import {
  type Field,
  fieldLines,
  type OutputStyle,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
} from '../cli-style';
import {isUdid} from './check';
import {silentDeviceProblem} from './probe';
import {
  type RouteContext,
  undoLogPath,
  type WritableState,
  writeSilentRouteForSweep,
} from './routes';
import {
  describePlist,
  judgeSimulator,
  listSimulators,
  type PlistRead,
  readSimulatorAudio,
  type Simulator,
} from './simulators';

// ── Config (D12, D13) ───────────────────────────────────────────────────────────

/**
 * `${XDG_CONFIG_HOME:-~/.config}/justin-sdk/sim-audio.json`. Strict: an unknown key is
 * refused rather than ignored, so a misspelt `"sweep": false` can never leave the
 * scheduled sweep on while its author believes it is off.
 */
const sweepConfigSchema = z
  .object({
    exclude: z.array(z.string()).optional(),
    sweep: z.boolean().optional(),
  })
  .strict();

export interface SweepConfig {
  exclude: string[];
  /** False turns `--scheduled` runs off (D12). */
  sweep: boolean;
}

/** A missing file is on with no exclusions; a file that cannot be read is a problem. */
export function readSweepConfig(
  file: string,
): {config: SweepConfig; found: boolean} | {problem: string} {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {config: {exclude: [], sweep: true}, found: false};
    }
    return {problem: `could not read ${file}: ${(error as Error).message}`};
  }
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    return {problem: `${file} is not valid JSON`};
  }
  const parsed = sweepConfigSchema.safeParse(json);
  if (!parsed.success) {
    return {
      problem: `${file} is not a sim-audio config ({"sweep": false} and {"exclude": ["<udid>", …]} are its only keys): ${parsed.error.issues
        .map(
          (issue) =>
            `${issue.path.length === 0 ? '(top level)' : issue.path.join('.')}: ${issue.message}`,
        )
        .join('; ')}`,
    };
  }
  const exclude = parsed.data.exclude ?? [];
  const bad = exclude.filter((udid) => !isUdid(udid));
  if (bad.length > 0) {
    return {
      problem: `${file} excludes ${bad.map((b) => JSON.stringify(b)).join(', ')}, which ${bad.length === 1 ? 'is not a simulator UDID' : 'are not simulator UDIDs'}`,
    };
  }
  return {config: {exclude, sweep: parsed.data.sweep ?? true}, found: true};
}

// ── The plan (D6): pure ─────────────────────────────────────────────────────────

/**
 * Every kind of action the sweep can take. There is deliberately no shutdown, boot or
 * erase member (D6): the executor has nothing to dispatch such a call from.
 */
export const SWEEP_ACTION_KINDS = [
  'already-silent',
  'create-route',
  'excluded',
  'refused',
  'silent-from-next-boot',
  'write-route',
  'write-route-next-boot',
] as const;
export type SweepActionKind = (typeof SWEEP_ACTION_KINDS)[number];

interface ActionBase {
  applied: PlistRead | null;
  reason: string;
  route: PlistRead;
  simulator: Simulator;
}

export type SweepAction = ActionBase &
  (
    | {
        /** Silent already: the route file, and when Booted the applied copy too. */
        kind: 'already-silent';
      }
    | {
        /** No route file (never booted, or erased: D8): a complete file, no boot. */
        expectedState: 'Shutdown';
        kind: 'create-route';
      }
    | {
        /**
         * A shut-down simulator whose route file is not silent: written now, in
         * effect at its next boot.
         */
        expectedState: 'Shutdown';
        kind: 'write-route';
      }
    | {
        /** A Booted simulator whose route file is not silent, with `booted:
         * 'next-boot'` only (`--write-booted`): written now, kept at shutdown and
         * applied at its next boot (D9, M2). */
        expectedState: 'Booted';
        kind: 'write-route-next-boot';
      }
    | {
        /** `failure`: a real failure (could not check), not a state left for later. */
        failure: boolean;
        kind: 'refused';
      }
    | {kind: 'excluded'; source: 'config' | 'flag'}
    | {kind: 'silent-from-next-boot'}
  );

export interface SweepInput {
  applied: PlistRead | null;
  route: PlistRead;
  simulator: Simulator;
}

/** The exclusions, by upper-case UDID, with where each came from. */
export type Exclusions = ReadonlyMap<string, 'config' | 'flag'>;

export function buildExclusions(input: {
  config: readonly string[];
  flag: readonly string[];
}): Exclusions {
  const map = new Map<string, 'config' | 'flag'>();
  for (const udid of input.config) map.set(udid.toUpperCase(), 'config');
  for (const udid of input.flag) map.set(udid.toUpperCase(), 'flag');
  return map;
}

/**
 * What the sweep does with a Booted simulator that is not silent (D9). `skip`: nothing,
 * it is left for the next run (the default, and the only choice a scheduled run has).
 * `next-boot`: write its route file now for its next boot (`--write-booted`, by hand).
 * Deliberately no default below the command layer: every caller names one.
 */
export type BootedPolicy = 'next-boot' | 'skip';

const BOOTED_SKIP_REASON =
  'it is Booted, and another session may be using it, so the sweep writes nothing under it; it is left for the next run and routed once it is shut down';

/** One action per simulator, from what was already read. Pure (D6). */
export function planSweep(input: {
  booted: BootedPolicy;
  exclusions: Exclusions;
  records: readonly SweepInput[];
  silentUid: string;
}): SweepAction[] {
  const {booted, exclusions, records, silentUid} = input;
  return records.map((record): SweepAction => {
    const {simulator, route} = record;
    const excluded = exclusions.get(simulator.udid.toUpperCase());
    if (excluded != null) {
      return {
        ...record,
        kind: 'excluded',
        reason:
          excluded === 'flag'
            ? 'excluded by --exclude'
            : 'excluded by the config file',
        source: excluded,
      };
    }
    const state = simulator.state;
    if (state !== 'Shutdown' && state !== 'Booted') {
      return {
        ...record,
        failure: false,
        kind: 'refused',
        reason: `it is ${state}; only a simulator that is exactly Shutdown or Booted is written, so it is left for the next run`,
      };
    }
    const judged = judgeSimulator(simulator, route, record.applied, silentUid);
    if (judged.verdict === 'unreadable') {
      return {
        ...record,
        failure: true,
        kind: 'refused',
        reason: `could not check: ${judged.reason}`,
      };
    }
    if (state === 'Shutdown') {
      if (route.kind === 'absent') {
        return {
          ...record,
          expectedState: 'Shutdown',
          kind: 'create-route',
          reason:
            'no route file (never booted, or erased): a complete one makes its first boot silent',
        };
      }
      if (judged.verdict === 'silent') {
        return {...record, kind: 'already-silent', reason: judged.reason};
      }
      return {
        ...record,
        expectedState: 'Shutdown',
        kind: 'write-route',
        reason: judged.reason,
      };
    }
    if (route.kind === 'absent') {
      return {
        ...record,
        failure: false,
        kind: 'refused',
        reason:
          'it is Booted with no route file, which CoreSimulator writes at the start of every boot; left for the next run',
      };
    }
    if (judged.verdict === 'silent') {
      return {...record, kind: 'already-silent', reason: judged.reason};
    }
    if (judged.verdict === 'silent from next boot') {
      return {...record, kind: 'silent-from-next-boot', reason: judged.reason};
    }
    // D9: a Booted simulator that is not silent is written only by hand.
    if (booted === 'skip') {
      return {
        ...record,
        failure: false,
        kind: 'refused',
        reason: BOOTED_SKIP_REASON,
      };
    }
    return {
      ...record,
      expectedState: 'Booted',
      kind: 'write-route-next-boot',
      reason: judged.reason,
    };
  });
}

// ── Execution ───────────────────────────────────────────────────────────────────

/** What the summary counts, so "silent" and "could not check" are never one number. */
export const SWEEP_RESULTS = [
  'FAILED',
  'could not check',
  'left for the next run',
  'would write',
  'silent from next boot',
  'silent',
  'excluded',
] as const;
export type SweepResult = (typeof SWEEP_RESULTS)[number];

export interface SweepOutcome {
  action: SweepAction;
  /** What happened, in a few words: "route file written", "nothing to do", … */
  done: string;
  /** Why a write failed, else null. */
  problem: string | null;
  result: SweepResult;
}

export interface SweepReport {
  devicesRoot: string;
  dryRun: boolean;
  finishedAt: string;
  outcomes: SweepOutcome[];
  /** A failure of the whole run (no silent device, no simulator list), else null. */
  problem: string | null;
  silentUid: string;
  startedAt: string;
  /** The state file, or null on a dry run (nothing is written). */
  stateFile: string | null;
  /** Why the state file could not be written, else null. */
  stateFileProblem: string | null;
  trigger: 'manual' | 'scheduled';
  /** The undo record every write appends to first (D4), or null on a dry run. */
  undoRecord: string | null;
}

function isWrite(
  action: SweepAction,
): action is Extract<SweepAction, {expectedState: WritableState}> {
  return (
    action.kind === 'create-route' ||
    action.kind === 'write-route' ||
    action.kind === 'write-route-next-boot'
  );
}

function settled(action: SweepAction): SweepOutcome {
  switch (action.kind) {
    case 'already-silent':
      return {action, done: 'nothing to do', problem: null, result: 'silent'};
    case 'excluded':
      return {action, done: 'left alone', problem: null, result: 'excluded'};
    case 'refused':
      return {
        action,
        done: 'nothing written',
        problem: null,
        result: action.failure ? 'could not check' : 'left for the next run',
      };
    case 'silent-from-next-boot':
      return {
        action,
        done: 'nothing to do (its route file is already silent)',
        problem: null,
        result: 'silent from next boot',
      };
    default:
      return {action, done: 'planned', problem: null, result: 'would write'};
  }
}

function execute(
  ctx: RouteContext,
  action: SweepAction,
  silentUid: string,
): SweepOutcome {
  if (!isWrite(action)) return settled(action);
  const written = writeSilentRouteForSweep(
    ctx,
    action.simulator.udid,
    silentUid,
    action.expectedState,
  );
  if (!written.ok) {
    return {
      action,
      done: 'nothing written',
      problem: written.problem,
      result: 'FAILED',
    };
  }
  return {
    action,
    done: written.created ? 'route file created' : 'route file written',
    problem: null,
    result:
      action.kind === 'write-route-next-boot'
        ? 'silent from next boot'
        : 'silent',
  };
}

export function lastSweepPath(stateDir: string): string {
  return join(stateDir, 'last-sweep.json');
}

export function sweepExitCode(report: SweepReport): number {
  if (report.problem != null || report.stateFileProblem != null) return 1;
  return report.outcomes.some(
    (o) => o.result === 'FAILED' || o.result === 'could not check',
  )
    ? 1
    : 0;
}

export function sweepCounts(report: SweepReport): Record<SweepResult, number> {
  const counts = Object.fromEntries(SWEEP_RESULTS.map((r) => [r, 0])) as Record<
    SweepResult,
    number
  >;
  for (const outcome of report.outcomes) counts[outcome.result] += 1;
  return counts;
}

/** The state file's document, and `--json`'s. */
export function sweepDocument(report: SweepReport): Record<string, unknown> {
  return {
    counts: sweepCounts(report),
    devicesRoot: report.devicesRoot,
    dryRun: report.dryRun,
    exitCode: sweepExitCode(report),
    finishedAt: report.finishedAt,
    problem: report.problem,
    silentUid: report.silentUid,
    simulators: report.outcomes.map((o) => ({
      action: o.action.kind,
      done: o.done,
      name: o.action.simulator.name,
      problem: o.problem,
      reason: o.action.reason,
      result: o.result,
      runtime: o.action.simulator.runtime,
      state: o.action.simulator.state,
      udid: o.action.simulator.udid,
    })),
    startedAt: report.startedAt,
    stateFileProblem: report.stateFileProblem,
    time: report.startedAt,
    trigger: report.trigger,
    undoRecord: report.undoRecord,
  };
}

/** Write the state file through a temp name and a rename. Returns the problem, or null. */
function writeSweepState(report: SweepReport): string | null {
  const file = report.stateFile;
  if (file == null) return null;
  const staging = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(join(file, '..'), {recursive: true});
    writeFileSync(
      staging,
      `${JSON.stringify(sweepDocument({...report, stateFileProblem: null}), null, 2)}\n`,
    );
    renameSync(staging, file);
    return null;
  } catch (error) {
    rmSync(staging, {force: true});
    return `could not write the state file ${file}: ${(error as Error).message}`;
  }
}

export interface SweepOptions {
  /** What to do with a Booted, not-silent simulator (D9). No default here. */
  booted: BootedPolicy;
  dryRun: boolean;
  exclusions: Exclusions;
  silentUid: string;
  trigger: 'manual' | 'scheduled';
}

/**
 * Plan, and unless `dryRun` execute, one sweep. The silent device is confirmed first
 * (D2), and without it nothing else runs. A dry run writes nothing: no route file, no
 * undo line, no state file.
 */
export function sweep(ctx: RouteContext, options: SweepOptions): SweepReport {
  const {booted, dryRun, exclusions, silentUid, trigger} = options;
  const startedAt = ctx.now().toISOString();
  const report = (
    fields: Pick<SweepReport, 'outcomes' | 'problem'>,
  ): SweepReport => {
    const base: SweepReport = {
      devicesRoot: ctx.devicesRoot,
      dryRun,
      finishedAt: ctx.now().toISOString(),
      silentUid,
      startedAt,
      stateFile: dryRun ? null : lastSweepPath(ctx.stateDir),
      stateFileProblem: null,
      trigger,
      undoRecord: dryRun ? null : undoLogPath(ctx.stateDir),
      ...fields,
    };
    return dryRun ? base : {...base, stateFileProblem: writeSweepState(base)};
  };
  // GUARD (D2): a route naming a missing device boots onto the speakers.
  const deviceProblem = silentDeviceProblem(ctx.probeDevices(), silentUid);
  if (deviceProblem != null) {
    return report({
      outcomes: [],
      problem: `${deviceProblem} Nothing was written.`,
    });
  }
  const listed = listSimulators(ctx.simctl);
  if ('problem' in listed) {
    return report({
      outcomes: [],
      problem: `${listed.problem}. Nothing was written.`,
    });
  }
  const actions = planSweep({
    booted,
    exclusions,
    records: listed.simulators.map((simulator) =>
      readSimulatorAudio(ctx.devicesRoot, simulator, silentUid),
    ),
    silentUid,
  });
  const outcomes = actions.map((action) =>
    dryRun ? settled(action) : execute(ctx, action, silentUid),
  );
  return report({outcomes, problem: null});
}

// ── The report: man-page layout (home-base CLAUDE.md "Terminal output style") ────

const ACTION_WORDS: Record<SweepActionKind, string> = {
  'already-silent': 'none: already silent',
  'create-route': 'create the route file (no boot)',
  excluded: 'none: excluded',
  refused: 'none: refused for this run',
  'silent-from-next-boot': 'none: silent from its next boot',
  'write-route': 'write the route file (in effect at its next boot)',
  'write-route-next-boot':
    'write the route file while it is booted (in effect at its next boot)',
};

function resultStyle(
  result: SweepResult,
): readonly ('bold' | 'green' | 'red' | 'yellow')[] {
  if (result === 'silent') return ['green'];
  if (result === 'FAILED' || result === 'could not check')
    return ['bold', 'red'];
  return ['yellow'];
}

/** The sweep report, pure: tests render it with PLAIN_STYLE. */
export function renderSweep(report: SweepReport, style: OutputStyle): string {
  const {color, width} = style;
  const counts = sweepCounts(report);
  const header = [
    sectionHeader(
      report.dryRun
        ? 'Simulator audio sweep — DRY RUN, nothing written'
        : 'Simulator audio sweep',
      {color, emoji: '🔇'},
    ),
    '',
    fieldLines(
      [
        {label: 'silent output', value: report.silentUid},
        {label: 'devices root', value: report.devicesRoot},
        {label: 'simulators', value: String(report.outcomes.length)},
        {
          label: 'state file',
          value:
            report.stateFile == null
              ? 'not written (dry run)'
              : report.stateFileProblem == null
                ? report.stateFile
                : paint(report.stateFileProblem, ['bold', 'red'], color),
        },
      ],
      {color, indent: stepColumn(0), width},
    ),
  ];
  if (report.problem != null) {
    header.push(
      '',
      fieldLines(
        [
          {
            label: 'FAILED',
            value: paint(report.problem, ['bold', 'red'], color),
          },
        ],
        {color, indent: stepColumn(0), width},
      ),
    );
    return `${spacedList([header.join('\n')])}\n`;
  }
  header.push(
    '',
    fieldLines(
      SWEEP_RESULTS.filter((r) => report.dryRun || r !== 'would write').map(
        (r) => ({label: r, value: String(counts[r])}),
      ),
      {color, indent: stepColumn(0), width},
    ),
  );
  const sorted = [...report.outcomes].sort((a, b) => {
    const byResult =
      SWEEP_RESULTS.indexOf(a.result) - SWEEP_RESULTS.indexOf(b.result);
    return byResult !== 0
      ? byResult
      : a.action.simulator.name.localeCompare(b.action.simulator.name);
  });
  const blocks = sorted.map((o) => {
    const {action} = o;
    const fields: Field[] = [
      {label: 'result', value: paint(o.result, resultStyle(o.result), color)},
      {
        label: report.dryRun ? 'would do' : 'action',
        value: ACTION_WORDS[action.kind],
      },
      ...(report.dryRun ? [] : [{label: 'done', value: o.done}]),
      ...(o.problem == null
        ? []
        : [
            {label: 'problem', value: paint(o.problem, ['bold', 'red'], color)},
          ]),
      {label: 'why', value: action.reason},
      {label: 'udid', value: action.simulator.udid},
      {label: 'runtime', value: action.simulator.runtime},
      {label: 'state', value: action.simulator.state},
      {
        // As the plan read it: on a real run that is before any write.
        label: report.dryRun ? 'route file' : 'route file before',
        value: describePlist(action.route),
      },
      {
        label: report.dryRun ? 'applied copy' : 'applied copy before',
        value:
          action.applied == null
            ? 'not read (shut down: it is stale until the next boot)'
            : describePlist(action.applied),
      },
    ];
    return [
      `${' '.repeat(stepColumn(0))}${paint(action.simulator.name, ['bold'], color)}`,
      fieldLines(fields, {color, indent: stepColumn(1), width}),
    ].join('\n');
  });
  return `${spacedList([header.join('\n'), ...blocks])}\n`;
}

// ── The command, with every path injected ──────────────────────────────────────

export interface SweepCommandInput {
  configFile: string;
  ctx: RouteContext;
  dryRun: boolean;
  exclude: readonly string[];
  json: boolean;
  scheduled: boolean;
  silentUid: string;
  style: OutputStyle;
  /** Where the report goes (stdout in real use). */
  write: (text: string) => Promise<void> | void;
  /**
   * `--write-booted`: write a Booted simulator's route file for its next boot (D9).
   * False, the default, skips every Booted simulator; `--scheduled` refuses true.
   */
  writeBooted: boolean;
  /** Where FAIL lines go (stderr in real use). */
  writeError: (text: string) => void;
}

/**
 * `sim-audio sweep`: the flags, then the config (the off switch, D12), then the sweep.
 * Exit code: 0, 1 on a failure, 2 on `--scheduled --write-booted`.
 */
export async function sweepCommand(input: SweepCommandInput): Promise<number> {
  // D9: a scheduled run never writes under a booted simulator. Refused before
  // anything is read, so not even the config file is opened.
  if (input.scheduled && input.writeBooted) {
    input.writeError(
      '[sim-audio] FAIL: --write-booted is for a run by hand; a --scheduled run never writes under a booted simulator (D9). Nothing was read or written.\n',
    );
    return 2;
  }
  const fail = (message: string): number => {
    input.writeError(`[sim-audio] FAIL: ${message}\n`);
    return 1;
  };
  const badFlags = input.exclude.filter((udid) => !isUdid(udid));
  if (badFlags.length > 0) {
    return fail(
      `--exclude takes a simulator UDID: ${badFlags.join(', ')}. Nothing was written.`,
    );
  }
  const config = readSweepConfig(input.configFile);
  if ('problem' in config) {
    return fail(`${config.problem}. Nothing was written.`);
  }
  if (input.scheduled && !config.config.sweep) {
    const message = `the scheduled sweep is off: ${input.configFile} says {"sweep": false}. Nothing was read or written.`;
    await input.write(
      input.json
        ? `${JSON.stringify({configFile: input.configFile, off: true}, null, 2)}\n`
        : `[sim-audio] ${message}\n`,
    );
    return 0;
  }
  const report = sweep(input.ctx, {
    // The command layer is the only place the default is chosen (D9).
    booted: input.writeBooted ? 'next-boot' : 'skip',
    dryRun: input.dryRun,
    exclusions: buildExclusions({
      config: config.config.exclude,
      flag: input.exclude,
    }),
    silentUid: input.silentUid,
    trigger: input.scheduled ? 'scheduled' : 'manual',
  });
  await input.write(
    input.json
      ? `${JSON.stringify(sweepDocument(report), null, 2)}\n`
      : renderSweep(report, input.style),
  );
  const code = sweepExitCode(report);
  if (code !== 0) {
    const counts = sweepCounts(report);
    input.writeError(
      `[sim-audio] FAIL: ${
        report.problem ??
        report.stateFileProblem ??
        `${counts.FAILED} write(s) failed and ${counts['could not check']} simulator(s) could not be checked (see the records above)`
      }\n`,
    );
  }
  return code;
}
