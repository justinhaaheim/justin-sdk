/**
 * Writing routes: the undo record (epic home-base-be4eh D4), the route writer (D3, D8),
 * `restore` (D4) and `silence` (D7).
 *
 * WHAT A WRITE CHANGES (D3). On an existing route file, only `sim_output_device_uid` and
 * `useHostDefaultOutputDevice`; every other key, the input keys included, is carried over
 * unchanged and checked after the write. One exception (home-base-be4eh.9 F3): an existing
 * file that LACKS `sim_input_device_uid` gets it, and `useHostDefaultInputDevice = true`
 * if that flag is absent too, because CoreSimulator throws away such a file at boot; a
 * file that has the UID gets no input key, whatever its flag says. The read-back allows
 * exactly those added keys. The applied copy is never written. The host's
 * default output is never changed, and nothing here quits DeviceHub or Simulator.
 *
 * A MISSING ROUTE FILE (a never-booted or erased simulator, D8) is written as a COMPLETE
 * file, because CoreSimulator replaces a file without `sim_input_device_uid` with host
 * defaults at boot (measured, home-base-be4eh.1 M1 and variants D, E). The input keys it
 * writes are `useHostDefaultInputDevice = true` and a placeholder input UID: with the flag
 * true, CoreSimulator resolves the input to the host default at boot whatever the UID
 * says (variant G), which is exactly what it does for a simulator with no file. So no
 * existing input route is ever changed, which is D3's reason (Audio Journal records from
 * the microphone through them).
 *
 * BEFORE EVERY WRITE (D4, D6): the simulator's state is read fresh from simctl and must be
 * `Shutdown` (the sweep's writer, D9, also accepts a simulator that is still exactly
 * `Booted`, as its plan saw it); the existing file must be readable (an unreadable one is refused, with no
 * write and no undo line); one JSON line describing the change is appended to the undo
 * record and fsynced. Every write goes to a private temp file beside the route file and
 * is renamed into place, then read back.
 */
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {z} from 'zod';

import {
  type DeviceRecord,
  type ProbeResult,
  silentDeviceProblem,
} from './probe';
import {
  appliedFilePath,
  appliedIsSilent,
  asRoute,
  describePlist,
  findSimulator,
  type PlistRead,
  readPlist,
  routeFilePath,
  routeIsSilent,
  type Simctl,
  SIMCTL_BOOT_TIMEOUT_MS,
  SIMCTL_SHUTDOWN_TIMEOUT_MS,
  simctlProblem,
  type Simulator,
} from './simulators';

/**
 * The input UID a COMPLETE route file carries when this tool creates one. Never used:
 * `useHostDefaultInputDevice = true` makes CoreSimulator resolve the input to the host
 * default at boot (home-base-be4eh.1 variant G, where `NoSuchInputDevice` became
 * `BuiltInMicrophoneDevice`). It is the value CoreSimulator itself wrote on this Mac.
 */
export const CREATED_INPUT_UID_PLACEHOLDER = 'BuiltInMicrophoneDevice';

export interface RouteContext {
  devicesRoot: string;
  log: (line: string) => void;
  now: () => Date;
  /** The CoreAudio device listing, for the silent-device check (D2). */
  probeDevices: () => ProbeResult<DeviceRecord>;
  simctl: Simctl;
  /** `${XDG_STATE_HOME}/justin-sdk/sim-audio` in real use; a temp dir in tests. */
  stateDir: string;
}

export function undoLogPath(stateDir: string): string {
  return join(stateDir, 'route-changes.jsonl');
}

const plistValuesSchema = z.record(z.string(), z.unknown());

const routeChangeSchema = z.object({
  by: z.string(),
  devicesRoot: z.string(),
  kind: z.literal('route-change'),
  name: z.string(),
  new: plistValuesSchema,
  prior: plistValuesSchema.nullable(),
  priorFile: z.enum(['absent', 'present']),
  routeFile: z.string(),
  time: z.string(),
  udid: z.string(),
});
export type RouteChangeRecord = z.infer<typeof routeChangeSchema>;

const restoreRecordSchema = z.object({
  devicesRoot: z.string(),
  kind: z.literal('restore'),
  name: z.string(),
  /** The values put back, or null when the restore removed a file this tool created. */
  new: plistValuesSchema.nullable(),
  /** The whole file as found just before the restore. */
  prior: plistValuesSchema.nullable(),
  priorFile: z.enum(['absent', 'present']),
  /** The `time` of the route-change record this restore undoes. */
  restores: z.string(),
  routeFile: z.string(),
  time: z.string(),
  udid: z.string(),
});
export type RestoreRecord = z.infer<typeof restoreRecordSchema>;

export type UndoRecord = RestoreRecord | RouteChangeRecord;
const undoRecordSchema = z.discriminatedUnion('kind', [
  routeChangeSchema,
  restoreRecordSchema,
]);

/**
 * Every line of the undo record. An absent file is no records (measured); a line that
 * does not parse is a problem, never skipped: it might be the record a restore needs.
 */
export function readUndoLog(
  stateDir: string,
): {problem: string} | {records: UndoRecord[]} {
  const file = undoLogPath(stateDir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {records: []};
    }
    return {
      problem: `could not read ${file}: ${(error as Error).message}`,
    };
  }
  const records: UndoRecord[] = [];
  const bad: number[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue;
    try {
      const parsed = undoRecordSchema.safeParse(JSON.parse(line) as unknown);
      if (parsed.success) records.push(parsed.data);
      else bad.push(index + 1);
    } catch {
      bad.push(index + 1);
    }
  }
  if (bad.length > 0) {
    return {
      problem: `${file} has ${bad.length} line(s) it cannot read (line ${bad.join(', ')}); refusing to guess which change is the latest`,
    };
  }
  return {records};
}

/** Append one record and fsync it before anything is written (D4). */
export function appendUndoRecord(
  stateDir: string,
  record: UndoRecord,
): string | null {
  const file = undoLogPath(stateDir);
  try {
    mkdirSync(stateDir, {recursive: true});
    const fd = openSync(file, 'a');
    try {
      writeSync(fd, `${JSON.stringify(record)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return null;
  } catch (error) {
    return `could not append to the undo record ${file}: ${(error as Error).message}`;
  }
}

function plutil(args: readonly string[]): string | null {
  const p = Bun.spawnSync(['plutil', ...args], {
    stderr: 'pipe',
    stdout: 'pipe',
    timeout: 10_000,
  });
  if (p.exitCode === 0) return null;
  const output = `${p.stdout.toString()}${p.stderr.toString()}`.trim();
  return `plutil ${args.join(' ')} failed (exit ${p.exitCode ?? 'on a signal'})${output === '' ? '' : `: ${output}`}`;
}

/** A private temp path beside `file`, so the rename stays on one volume. */
function stagingPath(file: string): string {
  return join(
    dirname(file),
    `.${basename(file)}.sim-audio-${process.pid}-${Date.now()}.tmp`,
  );
}

type PlistEdit =
  | {key: string; kind: 'bool'; value: boolean}
  | {key: string; kind: 'remove'}
  | {key: string; kind: 'string'; value: string};

function plutilArgs(edit: PlistEdit, file: string): string[] {
  switch (edit.kind) {
    case 'bool':
      return ['-replace', edit.key, '-bool', edit.value ? 'YES' : 'NO', file];
    case 'remove':
      return ['-remove', edit.key, file];
    case 'string':
      return ['-replace', edit.key, '-string', edit.value, file];
  }
}

/**
 * Apply `edits` to a copy of `file` (or, with `create`, to a new XML plist) and rename it
 * into place. Returns the reason it failed, or null. The original is untouched on failure.
 */
function editPlistAtomically(
  file: string,
  edits: readonly PlistEdit[],
  options: {create: boolean},
): string | null {
  const staging = stagingPath(file);
  try {
    if (options.create) {
      const created = plutil(['-create', 'xml1', staging]);
      if (created != null) return created;
    } else {
      copyFileSync(file, staging);
    }
    for (const edit of edits) {
      const problem = plutil(plutilArgs(edit, staging));
      if (problem != null) return problem;
    }
    renameSync(staging, file);
    return null;
  } catch (error) {
    return `could not write ${file}: ${(error as Error).message}`;
  } finally {
    rmSync(staging, {force: true});
  }
}

function outputEdits(silentUid: string): PlistEdit[] {
  return [
    {key: 'sim_output_device_uid', kind: 'string', value: silentUid},
    {key: 'useHostDefaultOutputDevice', kind: 'bool', value: false},
  ];
}

function completeFileEdits(silentUid: string): PlistEdit[] {
  return [
    {
      key: 'sim_input_device_uid',
      kind: 'string',
      value: CREATED_INPUT_UID_PLACEHOLDER,
    },
    ...outputEdits(silentUid),
    {key: 'useHostDefaultInputDevice', kind: 'bool', value: true},
  ];
}

const OUTPUT_KEYS = ['sim_output_device_uid', 'useHostDefaultOutputDevice'];

/**
 * The input keys an EXISTING route file gets when it lacks `sim_input_device_uid`
 * (home-base-be4eh.9 F3): CoreSimulator throws away at boot a file without that key
 * (measured, home-base-be4eh.1 M1 variants D and E). Such a file gets the UID, plus
 * `useHostDefaultInputDevice = true` only if that flag is absent too; the values are the
 * ones a created file gets (D8).
 *
 * A file that HAS `sim_input_device_uid` gets no input key at all, whatever its flag
 * says (conductor ruling, 2026-11-28): with the flag true, CoreSimulator replaces the
 * input UID with the host default (home-base-be4eh.1 variant G), so adding the flag
 * could move a pinned microphone, which D3 forbids (Audio Journal records through it).
 */
function inputCompletionEdits(prior: Record<string, unknown>): PlistEdit[] {
  if (prior.sim_input_device_uid !== undefined) return [];
  return [
    {
      key: 'sim_input_device_uid',
      kind: 'string',
      value: CREATED_INPUT_UID_PLACEHOLDER,
    },
    ...(prior.useHostDefaultInputDevice === undefined
      ? [{key: 'useHostDefaultInputDevice', kind: 'bool', value: true} as const]
      : []),
  ];
}

/**
 * The names of the keys, other than the two output keys, in which `after` differs from
 * `expected` (the prior file plus exactly the keys this write added).
 */
function changedOtherKeys(
  expected: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  const keys = new Set([...Object.keys(expected), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => !OUTPUT_KEYS.includes(key))
    .filter(
      (key) => JSON.stringify(expected[key]) !== JSON.stringify(after[key]),
    )
    .sort();
}

function editValues(edits: readonly PlistEdit[]): Record<string, unknown> {
  return Object.fromEntries(
    edits.map((edit) => [edit.key, edit.kind === 'remove' ? null : edit.value]),
  );
}

/** The simulator, read fresh from simctl, if and only if it is Shutdown (D6). */
function requireShutdown(
  ctx: RouteContext,
  udid: string,
): {problem: string} | {simulator: Simulator} {
  const found = findSimulator(ctx.simctl, udid);
  if ('problem' in found) return found;
  if (found.simulator.state !== 'Shutdown') {
    return {
      problem: `simulator "${found.simulator.name}" is ${found.simulator.state}; a route file is written only while the simulator is Shutdown`,
    };
  }
  return found;
}

/** The two states the sweep may write in (D9): anything else is refused for the run. */
export type WritableState = 'Booted' | 'Shutdown';

/**
 * The simulator, read fresh from simctl, if and only if it is still exactly the state
 * the sweep's plan saw (D6, D9). A simulator that booted, shut down or began either
 * since the plan was made is refused: the plan's reading of it no longer holds.
 */
function requireState(
  ctx: RouteContext,
  udid: string,
  expected: WritableState,
): {problem: string} | {simulator: Simulator} {
  const found = findSimulator(ctx.simctl, udid);
  if ('problem' in found) return found;
  if (found.simulator.state !== expected) {
    return {
      problem: `simulator "${found.simulator.name}" changed state under the sweep: it was ${expected} when the sweep read it and is ${found.simulator.state} now; nothing was written`,
    };
  }
  return found;
}

export type WriteOutcome =
  | {after: Record<string, unknown>; created: boolean; ok: true}
  | {ok: false; problem: string};

/** The write itself, for a simulator whose state the caller has just checked. */
function writeRouteFile(
  ctx: RouteContext,
  simulator: Simulator,
  silentUid: string,
  by: string,
  options: {allowCreate: boolean} = {allowCreate: true},
): WriteOutcome {
  const file = routeFilePath(ctx.devicesRoot, simulator.udid);
  const prior = readPlist(file);
  // GUARD (D4): an existing route file that cannot be read is never overwritten, and no
  // undo line is written for it: the prior state is unknown, so there is nothing to undo to.
  if (prior.kind === 'unreadable') {
    return {
      ok: false,
      problem: `the route file cannot be read (${prior.reason}); refusing to write it`,
    };
  }
  const created = prior.kind === 'absent';
  if (created && !options.allowCreate) {
    return {
      ok: false,
      problem: `simulator "${simulator.name}" is ${simulator.state} with no route file; a route file is created only while the simulator is Shutdown`,
    };
  }
  if (created && !existsSync(dirname(file))) {
    return {
      ok: false,
      problem: `${dirname(file)} does not exist; the simulator's data directory is CoreSimulator's to create`,
    };
  }
  // F3: an existing file without the input keys is completed, or CoreSimulator throws
  // it away at boot. `added` is exactly what the read-back guard below allows.
  const added = prior.kind === 'read' ? inputCompletionEdits(prior.values) : [];
  const edits = created
    ? completeFileEdits(silentUid)
    : [...outputEdits(silentUid), ...added];
  const undoProblem = appendUndoRecord(ctx.stateDir, {
    by,
    devicesRoot: ctx.devicesRoot,
    kind: 'route-change',
    name: simulator.name,
    new: editValues(edits),
    prior: prior.kind === 'read' ? prior.values : null,
    priorFile: created ? 'absent' : 'present',
    routeFile: file,
    time: ctx.now().toISOString(),
    udid: simulator.udid,
  });
  if (undoProblem != null) return {ok: false, problem: undoProblem};
  const writeProblem = editPlistAtomically(file, edits, {create: created});
  if (writeProblem != null) return {ok: false, problem: writeProblem};
  const after = readPlist(file);
  if (after.kind !== 'read') {
    return {
      ok: false,
      problem: `read-back of ${file} failed: ${describePlist(after)}`,
    };
  }
  if (!routeIsSilent(asRoute(after.values), silentUid)) {
    return {
      ok: false,
      problem: `read-back of ${file} does not say ${silentUid}: ${describePlist(after)}`,
    };
  }
  if (prior.kind === 'read') {
    const changed = changedOtherKeys(
      {...prior.values, ...editValues(added)},
      after.values,
    );
    if (changed.length > 0) {
      return {
        ok: false,
        problem: `read-back of ${file} changed keys this tool must not touch: ${changed.join(', ')}`,
      };
    }
  }
  return {after: after.values, created, ok: true};
}

/**
 * Route one shut-down simulator to `silentUid`: re-check it is Shutdown, refuse an
 * unreadable file, append the undo record, write, read back. The silent device itself
 * must already be confirmed by the caller (`silentDeviceProblem`). `silence` and
 * `restore` use this path only: it never writes a booted simulator.
 */
export function writeSilentRoute(
  ctx: RouteContext,
  udid: string,
  silentUid: string,
  by: string,
): WriteOutcome {
  const shutdown = requireShutdown(ctx, udid);
  if ('problem' in shutdown) return {ok: false, problem: shutdown.problem};
  return writeRouteFile(ctx, shutdown.simulator, silentUid, by);
}

/**
 * The SWEEP's writer (D9): like `writeSilentRoute`, but it also writes a BOOTED
 * simulator's route file, which CoreSimulator keeps at shutdown and applies at the next
 * boot (measured, home-base-be4eh.1 M2). It never shuts down, boots or erases anything.
 * The state is re-read from simctl immediately before the write and must still be
 * exactly `expected`. A booted simulator with no route file is refused: CoreSimulator
 * writes one at the start of every boot, so its absence is not a state to guess about.
 */
export function writeSilentRouteForSweep(
  ctx: RouteContext,
  udid: string,
  silentUid: string,
  expected: WritableState,
): WriteOutcome {
  const current = requireState(ctx, udid, expected);
  if ('problem' in current) return {ok: false, problem: current.problem};
  return writeRouteFile(ctx, current.simulator, silentUid, 'sweep', {
    allowCreate: expected === 'Shutdown',
  });
}

export interface SilenceOptions {
  allowReboot: boolean;
  silentUid: string;
}

/**
 * `sim-audio silence <udid>` (D7): nature-sounds' algorithm for a simulator its caller
 * owns. A no-op when both files already say silent; a shut-down simulator is rewritten
 * and stays shut down; a booted one is shut down, rewritten, booted again and read back,
 * but only with `allowReboot`. Returns the exit code; every step is logged.
 */
export function silence(
  ctx: RouteContext,
  udid: string,
  options: SilenceOptions,
): number {
  const {allowReboot, silentUid} = options;
  const fail = (message: string): number => {
    ctx.log(`FAIL: ${message}`);
    return 1;
  };
  ctx.log(`silence — simulator ${udid}, silent output UID ${silentUid}`);
  // GUARD (D2): the silent device must exist with an output stream, or nothing is written.
  const deviceProblem = silentDeviceProblem(ctx.probeDevices(), silentUid);
  if (deviceProblem != null) return fail(deviceProblem);
  ctx.log(`host device ${silentUid} present`);
  const found = findSimulator(ctx.simctl, udid);
  if ('problem' in found) return fail(found.problem);
  const sim = found.simulator;
  ctx.log(`simulator "${sim.name}" is ${sim.state}`);
  if (sim.state !== 'Shutdown' && sim.state !== 'Booted') {
    return fail(
      `simulator "${sim.name}" is ${sim.state}; run silence again once it is Booted or Shutdown`,
    );
  }
  const routeFile = routeFilePath(ctx.devicesRoot, sim.udid);
  const appliedFile = appliedFilePath(ctx.devicesRoot, sim.udid);
  const route = readPlist(routeFile);
  ctx.log(`route file   ${routeFile}: ${describePlist(route)}`);
  if (route.kind === 'unreadable') {
    return fail(
      `the route file cannot be read (${route.reason}); refusing to touch this simulator`,
    );
  }
  const booted = sim.state === 'Booted';
  const applied = booted ? readPlist(appliedFile) : null;
  if (applied != null) {
    ctx.log(`applied copy ${appliedFile}: ${describePlist(applied)}`);
  }
  // A booted simulator is only silent when the copy it booted with says so too: a route
  // file edited while it was running is not in effect until the next boot (M2).
  if (
    route.kind === 'read' &&
    routeIsSilent(asRoute(route.values), silentUid) &&
    (!booted ||
      (applied?.kind === 'read' &&
        appliedIsSilent(asRoute(applied.values), silentUid)))
  ) {
    ctx.log('already silent — nothing to do (the simulator was not touched)');
    return 0;
  }
  if (booted) {
    if (route.kind === 'absent') {
      return fail(
        `simulator "${sim.name}" is Booted with no route file, which CoreSimulator writes at every boot; refusing to guess`,
      );
    }
    // GUARD (D7): never shut down a booted simulator unless its caller said it may.
    if (!allowReboot) {
      return fail(
        `simulator "${sim.name}" is Booted and not silent. Silencing it needs a shutdown and a boot, and another session may be using it. ` +
          'Pass --allow-reboot only for a simulator that is yours to restart. Nothing was changed.',
      );
    }
    ctx.log(
      `NOT silent — shutting it down to rewrite the route (--allow-reboot)`,
    );
    const args = ['shutdown', sim.udid];
    ctx.log(`$ xcrun simctl ${args.join(' ')}`);
    const shutdownProblem = simctlProblem(
      args,
      ctx.simctl(args, SIMCTL_SHUTDOWN_TIMEOUT_MS),
    );
    if (shutdownProblem != null) return fail(shutdownProblem);
  } else {
    ctx.log(
      route.kind === 'absent'
        ? 'no route file (never booted, or erased) — writing a complete one'
        : `NOT silent — rewriting the route to ${silentUid}`,
    );
  }
  const written = writeSilentRoute(ctx, sim.udid, silentUid, 'silence');
  if (!written.ok) {
    // F8 (home-base-be4eh.9): after the shutdown above, a failed write must say the
    // simulator is no longer booted, or its caller believes it still is.
    return fail(
      booted
        ? `${written.problem}; the simulator was left shut down (boot it again with \`xcrun simctl boot ${sim.udid}\`)`
        : written.problem,
    );
  }
  ctx.log(
    `route file   ${written.created ? 'created' : 'rewritten'}: ${describePlist({kind: 'read', mtimeMs: 0, values: written.after})}`,
  );
  ctx.log(`undo record  ${undoLogPath(ctx.stateDir)}`);
  if (!booted) {
    ctx.log(
      `DONE — the simulator stays shut down; CoreSimulator applies the route at its next boot (${appliedFile} is written then)`,
    );
    return 0;
  }
  const bootStartedMs = ctx.now().getTime();
  const bootArgs = ['bootstatus', sim.udid, '-b'];
  ctx.log(`$ xcrun simctl ${bootArgs.join(' ')}`);
  const bootProblem = simctlProblem(
    bootArgs,
    ctx.simctl(bootArgs, SIMCTL_BOOT_TIMEOUT_MS),
  );
  if (bootProblem != null) return fail(bootProblem);
  const routeAfter = readPlist(routeFile);
  const appliedAfter = readPlist(appliedFile);
  ctx.log(`route file   after boot: ${describePlist(routeAfter)}`);
  ctx.log(`applied copy after boot: ${describePlist(appliedAfter)}`);
  // The applied copy must have been written by THIS boot, or it proves nothing.
  if (
    appliedAfter.kind !== 'read' ||
    appliedAfter.mtimeMs < bootStartedMs - 2000
  ) {
    return fail(
      `${appliedFile} was not rewritten by this boot, so it cannot prove CoreSimulator accepted the route`,
    );
  }
  if (
    routeAfter.kind !== 'read' ||
    !routeIsSilent(asRoute(routeAfter.values), silentUid) ||
    !appliedIsSilent(asRoute(appliedAfter.values), silentUid)
  ) {
    return fail(
      `after the boot CoreSimulator is NOT using ${silentUid} — see the two lines above`,
    );
  }
  ctx.log(
    `DONE — rebooted; CoreSimulator accepted the route (both files say ${silentUid})`,
  );
  return 0;
}

/**
 * The keys a recorded change ADDED to an existing file besides the two output keys: the
 * input keys of an F3 completion (home-base-be4eh.9). A restore removes them again.
 */
function addedOtherKeys(change: RouteChangeRecord): string[] {
  const prior = change.prior ?? {};
  return Object.keys(change.new)
    .filter((key) => !OUTPUT_KEYS.includes(key) && prior[key] === undefined)
    .sort();
}

function restoreEdits(change: RouteChangeRecord): PlistEdit[] | string {
  const prior = change.prior ?? {};
  const edits: PlistEdit[] = addedOtherKeys(change).map((key) => ({
    key,
    kind: 'remove',
  }));
  for (const key of OUTPUT_KEYS) {
    const value = prior[key];
    if (value === undefined) edits.push({key, kind: 'remove'});
    else if (typeof value === 'string')
      edits.push({key, kind: 'string', value});
    else if (typeof value === 'boolean') edits.push({key, kind: 'bool', value});
    else
      return `the recorded prior ${key} is ${JSON.stringify(value)}, which this tool cannot write back`;
  }
  return edits;
}

/**
 * `sim-audio restore <udid>` (D4): put back the most recent recorded prior route of a
 * shut-down simulator. Only the two output keys are restored (the only keys a write
 * changed); an absent prior file is restored by removing the route file. Records the
 * restore first. Running it twice restores the same values twice.
 */
export function restore(ctx: RouteContext, udid: string): number {
  const fail = (message: string): number => {
    ctx.log(`FAIL: ${message}`);
    return 1;
  };
  ctx.log(`restore — simulator ${udid}`);
  const log = readUndoLog(ctx.stateDir);
  if ('problem' in log) return fail(log.problem);
  const change = log.records
    .filter(
      (r): r is RouteChangeRecord =>
        r.kind === 'route-change' &&
        r.udid.toUpperCase() === udid.toUpperCase() &&
        r.devicesRoot === ctx.devicesRoot,
    )
    .at(-1);
  if (change == null) {
    return fail(
      `no recorded route change for ${udid} under ${ctx.devicesRoot} in ${undoLogPath(ctx.stateDir)}`,
    );
  }
  ctx.log(
    `restoring the change of ${change.time} (${change.by}): prior file ${change.priorFile}`,
  );
  const shutdown = requireShutdown(ctx, udid);
  if ('problem' in shutdown) return fail(shutdown.problem);
  const simulator = shutdown.simulator;
  const file = routeFilePath(ctx.devicesRoot, simulator.udid);
  const current: PlistRead = readPlist(file);
  ctx.log(`route file   now: ${describePlist(current)}`);
  if (current.kind === 'unreadable') {
    return fail(
      `the route file cannot be read (${current.reason}); refusing to write it`,
    );
  }
  let edits: PlistEdit[] | null = null;
  if (change.priorFile === 'present') {
    if (current.kind === 'absent') {
      return fail(
        'the route file is gone (erased since?), so there is nothing to restore the prior values onto',
      );
    }
    const planned = restoreEdits(change);
    if (typeof planned === 'string') return fail(planned);
    edits = planned;
  }
  const undoProblem = appendUndoRecord(ctx.stateDir, {
    devicesRoot: ctx.devicesRoot,
    kind: 'restore',
    name: simulator.name,
    new:
      edits == null
        ? null
        : Object.fromEntries(
            edits.map((edit) => [
              edit.key,
              edit.kind === 'remove' ? null : edit.value,
            ]),
          ),
    prior: current.kind === 'read' ? current.values : null,
    priorFile: current.kind === 'read' ? 'present' : 'absent',
    restores: change.time,
    routeFile: file,
    time: ctx.now().toISOString(),
    udid: simulator.udid,
  });
  if (undoProblem != null) return fail(undoProblem);
  if (edits == null) {
    if (current.kind === 'read') rmSync(file);
    ctx.log(
      current.kind === 'read'
        ? 'removed the route file this tool created (there was none before)'
        : 'the route file is already absent, as it was before the change',
    );
    return 0;
  }
  const writeProblem = editPlistAtomically(file, edits, {create: false});
  if (writeProblem != null) return fail(writeProblem);
  const after = readPlist(file);
  ctx.log(`route file   restored: ${describePlist(after)}`);
  const prior = change.prior ?? {};
  if (
    after.kind !== 'read' ||
    [...OUTPUT_KEYS, ...addedOtherKeys(change)].some(
      (key) => JSON.stringify(after.values[key]) !== JSON.stringify(prior[key]),
    )
  ) {
    return fail(
      `read-back of ${file} does not match the recorded prior values`,
    );
  }
  ctx.log(
    'DONE — the prior output route is back; the simulator stays shut down',
  );
  return 0;
}
