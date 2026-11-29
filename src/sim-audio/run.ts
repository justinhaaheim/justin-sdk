/**
 * The command layer of `justin-sdk sim-audio` (epic home-base-be4eh). The ONLY place that
 * defaults to the real device set (`~/Library/Developer/CoreSimulator/Devices`), the XDG
 * state and cache dirs, and the real `xcrun simctl` (D5). Everything below it takes them
 * as parameters.
 *
 * `check` and `silence`/`restore` print nature-sounds' `[sim-audio] …` lines, FAIL lines
 * on stderr, because nature-sounds' 15-second sampler parses `check --udid`'s verdict
 * line shapes. `status` prints the man-page layout of home-base CLAUDE.md "Terminal
 * output style".
 */
import {statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

import {
  type Field,
  fieldLines,
  type OutputStyle,
  outputStyle,
  paint,
  sectionHeader,
  spacedList,
  stepColumn,
} from '../cli-style';
import {xdgConfigHome, xdgStateHome} from '../health-notices';
import {writeStderrSync, writeStdout, writeStdoutSync} from '../write-stdout';
import {
  formatCheckLine,
  isUdid,
  judgeCheck,
  passLine,
  type ProcessTable,
  readProcessTable,
} from './check';
import {
  DEFAULT_SILENT_OUTPUT_UID,
  type DeviceRecord,
  deviceRecordSchema,
  probeCacheDir,
  type ProbeResult,
  type ProcessRecord,
  processRecordSchema,
  runProbe,
  silentDeviceProblem,
  strictProblem,
  unreadableMessage,
} from './probe';
import {restore, type RouteContext, silence} from './routes';
import {
  describePlist,
  listSimulators,
  type PlistRead,
  readPlist,
  readSimulatorAudio,
  realSimctl,
  routeFilePath,
  type Simctl,
  type SimulatorAudio,
  type Verdict,
} from './simulators';
import {sweepCommand} from './sweep';

type Env = Readonly<Record<string, string | undefined>>;

export function defaultDevicesRoot(): string {
  return join(homedir(), 'Library/Developer/CoreSimulator/Devices');
}

export function defaultStateDir(env: Env = process.env): string {
  return join(xdgStateHome(env), 'justin-sdk', 'sim-audio');
}

/** `${XDG_CONFIG_HOME:-~/.config}/justin-sdk/sim-audio.json`: the sweep's off switch (D12, D13). */
export function defaultConfigFile(env: Env = process.env): string {
  return join(xdgConfigHome(env), 'justin-sdk', 'sim-audio.json');
}

/** `SIM_SILENT_OUTPUT_UID` when set, else BlackHole 2ch; an empty value is refused (D2). */
export function resolveSilentUid(
  env: Env = process.env,
): {problem: string} | {uid: string} {
  const raw = env.SIM_SILENT_OUTPUT_UID;
  if (raw == null) return {uid: DEFAULT_SILENT_OUTPUT_UID};
  if (raw.trim() === '') {
    return {
      problem:
        'SIM_SILENT_OUTPUT_UID is set but empty — unset it or name a device UID',
    };
  }
  return {uid: raw};
}

/**
 * Every handler calls `process.exit` right after the command returns, so these lines are
 * written synchronously: a queued `process.stdout.write` is dropped at exit (the SDK's
 * `writeStdout` gotcha; home-base-be4eh.9 F7).
 */
function log(line: string): void {
  if (line.startsWith('FAIL:')) writeStderrSync(`[sim-audio] ${line}\n`);
  else writeStdoutSync(`[sim-audio] ${line}\n`);
}

function fail(message: string): number {
  log(`FAIL: ${message}`);
  return 1;
}

function realContext(env: Env): RouteContext {
  const cacheDir = probeCacheDir(env);
  return {
    devicesRoot: defaultDevicesRoot(),
    log,
    now: () => new Date(),
    probeDevices: () => runProbe('devices', deviceRecordSchema, cacheDir),
    simctl: realSimctl,
    stateDir: defaultStateDir(env),
  };
}

function requireUdid(udid: string): string | null {
  return isUdid(udid) ? null : `not a simulator UDID: ${udid}`;
}

export function runSilence(options: {
  allowReboot: boolean;
  /** `--input` (home-base-be4eh.12): the input keys go to the silent device too. */
  input: boolean;
  udid: string;
}): number {
  const silent = resolveSilentUid();
  if ('problem' in silent) return fail(silent.problem);
  const bad = requireUdid(options.udid);
  if (bad != null) return fail(bad);
  return silence(realContext(process.env), options.udid, {
    allowReboot: options.allowReboot,
    input: options.input ? 'silent' : 'keep',
    silentUid: silent.uid,
  });
}

/** `sweep` (home-base-be4eh.3): the real device set, state dir and config file. */
export async function runSweep(options: {
  dryRun: boolean;
  exclude: readonly string[];
  json: boolean;
  scheduled: boolean;
  writeBooted: boolean;
}): Promise<number> {
  const silent = resolveSilentUid();
  if ('problem' in silent) return fail(silent.problem);
  return await sweepCommand({
    configFile: defaultConfigFile(process.env),
    ctx: realContext(process.env),
    dryRun: options.dryRun,
    exclude: options.exclude,
    json: options.json,
    scheduled: options.scheduled,
    silentUid: silent.uid,
    style: outputStyle(),
    write: (text) => writeStdout(text),
    writeBooted: options.writeBooted,
    writeError: writeStderrSync,
  });
}

export function runRestore(options: {udid: string}): number {
  const bad = requireUdid(options.udid);
  if (bad != null) return fail(bad);
  return restore(realContext(process.env), options.udid);
}

/** nature-sounds' route line: the two output keys only. */
function describeRouteLine(read: PlistRead): string {
  if (read.kind !== 'read') return '<missing or unreadable>';
  const uid = read.values.sim_output_device_uid;
  const hostDefault = read.values.useHostDefaultOutputDevice;
  return `sim_output_device_uid=${typeof uid === 'string' ? uid : '<absent>'} useHostDefaultOutputDevice=${typeof hostDefault === 'boolean' ? String(hostDefault) : '<absent>'}`;
}

/**
 * Why `<devicesRoot>/<udid>` is not a simulator's directory, or null when it is
 * (home-base-be4eh.9 F5). A pinned check of a UDID with no device would pass on
 * "no process of the pinned simulator is running output". Reads the disk only: no simctl.
 */
export function pinnedDeviceProblem(
  devicesRoot: string,
  udid: string,
): string | null {
  const dir = join(devicesRoot, udid);
  try {
    if (statSync(dir).isDirectory()) return null;
    return `${dir} is not a directory, so ${udid} is not a simulator in ${devicesRoot}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return `no simulator ${udid}: ${dir} does not exist`;
    }
    return `could not check for simulator ${udid} at ${dir}: ${(error as Error).message}`;
  }
}

/** What `check` reads, injected so a test drives it with no probe and no `ps` (D5). */
export interface CheckDeps {
  devicesRoot: string;
  env: Env;
  log: (line: string) => void;
  probeProcesses: () => ProbeResult<ProcessRecord>;
  readTable: () => ProcessTable | null;
}

export function checkWith(
  deps: CheckDeps,
  options: {udid: string | null},
): number {
  const {devicesRoot, log: say} = deps;
  const refuse = (message: string): number => {
    say(`FAIL: ${message}`);
    return 1;
  };
  const silent = resolveSilentUid(deps.env);
  if ('problem' in silent) return refuse(silent.problem);
  const silentUid = silent.uid;
  // D10: only `--udid` pins. PRIMARY_SIMULATOR_ID is deliberately NOT read
  // (home-base-be4eh.9 F1): Bun loads `.env.local` from the cwd by itself, so in an app
  // repo a bare `check` would judge only that repo's simulator and pass while another
  // simulator played on the speakers.
  const pinned = options.udid;
  if (pinned != null) {
    const bad = requireUdid(pinned) ?? pinnedDeviceProblem(devicesRoot, pinned);
    if (bad != null) return refuse(bad);
  }
  if (pinned == null) {
    say(`check — every simulator, silent output UID ${silentUid}`);
  } else {
    say(`check — pinned simulator ${pinned}, silent output UID ${silentUid}`);
    say(
      `route file: ${describeRouteLine(readPlist(routeFilePath(devicesRoot, pinned)))}`,
    );
  }
  const probe = deps.probeProcesses();
  const table = deps.readTable();
  say(
    `CoreAudio: ${probe.objects ?? '?'} process objects, ${probe.records.length} running output` +
      (probe.vanished > 0
        ? `, ${probe.vanished} exited mid-probe (gone from a fresh process list)`
        : '') +
      ' ("running output" = an open, running output stream — an idle started AVAudioEngine ' +
      'counts; it says WHERE a process would be heard, not that it is audible)',
  );
  const verdict = judgeCheck({
    devicesRoot,
    pinnedUdid: pinned,
    probe,
    silentUid,
    table,
  });
  for (const line of verdict.lines) say(formatCheckLine(line, pinned));
  if (verdict.reportedUnreadable > 0) {
    // Its own line, never inside the verdict: the sampler parses the verdict's exact shape.
    say(
      `reported, not failed: ${unreadableMessage(verdict.reportedUnreadable)} on processes ${pinned == null ? 'of the host' : 'of other simulators or the host'} (marked "unreadable:" above; bead aqg1)`,
    );
  }
  if (verdict.problems.length > 0) return refuse(verdict.problems.join('\n  '));
  say(passLine(verdict, pinned, silentUid));
  return 0;
}

/** `check` (D10): nature-sounds' pinned check with a UDID, every simulator without one. */
export function runCheck(options: {udid: string | null}): number {
  return checkWith(
    {
      devicesRoot: defaultDevicesRoot(),
      env: process.env,
      log,
      probeProcesses: () =>
        runProbe('processes', processRecordSchema, probeCacheDir(process.env)),
      readTable: readProcessTable,
    },
    options,
  );
}

const VERDICT_ORDER: readonly Verdict[] = [
  'unreadable',
  'NOT silent',
  'silent from next boot',
  'never booted',
  'silent',
];

/**
 * Whether the silent device is on this host (home-base-be4eh.9 F6). Every "silent"
 * verdict assumes it is: a route naming a missing device boots onto the speakers (D2).
 * `unknown` (the device listing could not be read) is kept apart from `missing` (rule 7).
 */
export type SilentDeviceState =
  | {kind: 'missing'; problem: string}
  | {kind: 'present'}
  | {kind: 'unknown'; problem: string};

export function silentDeviceState(
  probe: ProbeResult<DeviceRecord>,
  silentUid: string,
): SilentDeviceState {
  const problem = silentDeviceProblem(probe, silentUid);
  if (problem == null) return {kind: 'present'};
  return strictProblem(probe) == null
    ? {kind: 'missing', problem}
    : {kind: 'unknown', problem};
}

function describeSilentDevice(
  state: SilentDeviceState,
  color: boolean,
): string {
  switch (state.kind) {
    case 'present':
      return paint('present', ['green'], color);
    case 'missing':
      return paint(
        `MISSING — no simulator below can be silent: ${state.problem}`,
        ['bold', 'red'],
        color,
      );
    case 'unknown':
      return paint(
        `could not be confirmed: ${state.problem}`,
        ['bold', 'red'],
        color,
      );
  }
}

/** The status report, pure: tests render it with PLAIN_STYLE. */
export function renderStatus(input: {
  devicesRoot: string;
  records: readonly SimulatorAudio[];
  silentDevice: SilentDeviceState;
  silentUid: string;
  style: OutputStyle;
}): string {
  const {devicesRoot, records, silentDevice, silentUid, style} = input;
  const {color, width} = style;
  const counts = VERDICT_ORDER.map((verdict) => ({
    label: verdict,
    value: String(records.filter((r) => r.verdict === verdict).length),
  }));
  const header = [
    sectionHeader('Simulator audio', {color, emoji: '🔇'}),
    '',
    fieldLines(
      [
        {label: 'silent output', value: silentUid},
        {
          label: 'silent device',
          value: describeSilentDevice(silentDevice, color),
        },
        {label: 'devices root', value: devicesRoot},
        {label: 'simulators', value: String(records.length)},
      ],
      {color, indent: stepColumn(0), width},
    ),
    '',
    fieldLines(counts, {color, indent: stepColumn(0), width}),
  ].join('\n');
  const sorted = [...records].sort((a, b) => {
    const byVerdict =
      VERDICT_ORDER.indexOf(a.verdict) - VERDICT_ORDER.indexOf(b.verdict);
    return byVerdict !== 0
      ? byVerdict
      : a.simulator.name.localeCompare(b.simulator.name);
  });
  const blocks = sorted.map((r) => {
    const verdictStyle =
      r.verdict === 'silent'
        ? (['green'] as const)
        : r.verdict === 'unreadable' || r.verdict === 'NOT silent'
          ? (['bold', 'red'] as const)
          : (['yellow'] as const);
    const fields: Field[] = [
      {label: 'verdict', value: paint(r.verdict, verdictStyle, color)},
      {label: 'why', value: r.reason},
      {label: 'udid', value: r.simulator.udid},
      {label: 'runtime', value: r.simulator.runtime},
      {label: 'state', value: r.simulator.state},
      {label: 'route file', value: describePlist(r.route)},
      {
        label: 'applied copy',
        value:
          r.applied == null
            ? 'not read (shut down: it is stale until the next boot)'
            : describePlist(r.applied),
      },
    ];
    return [
      `${' '.repeat(stepColumn(0))}${paint(r.simulator.name, ['bold'], color)}`,
      fieldLines(fields, {color, indent: stepColumn(1), width}),
    ].join('\n');
  });
  return `${spacedList([header, ...blocks])}\n`;
}

/** What `status` reads and where it prints, injected so a test drives it (D5). */
export interface StatusDeps {
  devicesRoot: string;
  env: Env;
  probeDevices: () => ProbeResult<DeviceRecord>;
  simctl: Simctl;
  style: OutputStyle;
  write: (text: string) => Promise<void>;
  writeError: (text: string) => void;
}

export async function statusWith(
  deps: StatusDeps,
  options: {json: boolean; strict: boolean},
): Promise<number> {
  const {devicesRoot, writeError} = deps;
  const silent = resolveSilentUid(deps.env);
  if ('problem' in silent) {
    writeError(`[sim-audio] FAIL: ${silent.problem}\n`);
    return 1;
  }
  const listed = listSimulators(deps.simctl);
  if ('problem' in listed) {
    writeError(`[sim-audio] FAIL: ${listed.problem}\n`);
    return 1;
  }
  const silentDevice = silentDeviceState(deps.probeDevices(), silent.uid);
  const records = listed.simulators.map((simulator) =>
    readSimulatorAudio(devicesRoot, simulator, silent.uid),
  );
  const unreadable = records.filter((r) => r.verdict === 'unreadable').length;
  const notSilent = records.filter((r) => r.verdict !== 'silent').length;
  if (options.json) {
    await deps.write(
      `${JSON.stringify(
        {
          devicesRoot,
          silentDevice,
          silentUid: silent.uid,
          simulators: records.map((r) => ({
            applied: r.applied,
            name: r.simulator.name,
            reason: r.reason,
            route: r.route,
            runtime: r.simulator.runtime,
            state: r.simulator.state,
            udid: r.simulator.udid,
            verdict: r.verdict,
          })),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    await deps.write(
      renderStatus({
        devicesRoot,
        records,
        silentDevice,
        silentUid: silent.uid,
        style: deps.style,
      }),
    );
  }
  if (silentDevice.kind === 'missing') {
    writeError(
      `[sim-audio] WARNING: the silent device is missing, so no simulator can be silent, whatever its verdict above says: ${silentDevice.problem}\n`,
    );
  }
  const failures = [
    ...(unreadable > 0
      ? [
          `${unreadable} simulator(s) could not be read (verdict "unreadable" above)`,
        ]
      : []),
    ...(silentDevice.kind === 'unknown'
      ? [
          `the silent device could not be confirmed, so no "silent" verdict above is proven: ${silentDevice.problem}`,
        ]
      : []),
    ...(options.strict && silentDevice.kind === 'missing'
      ? ['--strict: the silent device is missing']
      : []),
    ...(options.strict && notSilent > 0
      ? [
          `--strict: ${notSilent} of ${records.length} simulator(s) are not silent`,
        ]
      : []),
  ];
  for (const failure of failures) writeError(`[sim-audio] FAIL: ${failure}\n`);
  return failures.length > 0 ? 1 : 0;
}

/**
 * `status` (D10). Exit 1 on anything unreadable, the silent device's listing included;
 * with `strict`, also on any simulator not silent and on a missing silent device (F6).
 */
export async function runStatus(options: {
  json: boolean;
  strict: boolean;
}): Promise<number> {
  const cacheDir = probeCacheDir(process.env);
  return await statusWith(
    {
      devicesRoot: defaultDevicesRoot(),
      env: process.env,
      probeDevices: () => runProbe('devices', deviceRecordSchema, cacheDir),
      simctl: realSimctl,
      style: outputStyle(),
      write: (text) => writeStdout(text),
      writeError: writeStderrSync,
    },
    options,
  );
}
