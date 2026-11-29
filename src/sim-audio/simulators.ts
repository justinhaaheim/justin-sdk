/**
 * The simulators and their two audio files (epic home-base-be4eh D3, D5, D10).
 *
 * Every function that touches simulators takes the devices root and a `Simctl` runner as
 * parameters (D5): only the command layer (run.ts) defaults them to the real device set,
 * so a unit test can never read or write real routes.
 *
 * The two files, under `<devicesRoot>/<UDID>/data/var/run/`:
 * - `com.apple.coresimulator.audio.plist`, the ROUTE FILE. CoreSimulator rewrites it at
 *   the start of every boot (as a binary plist) and keeps its values when they are valid;
 *   an unknown output UID or `useHostDefaultOutputDevice = true` resolves to the host
 *   default output, and a file without `sim_input_device_uid` is replaced with host
 *   defaults (home-base-be4eh.1 M1). Shutdown writes nothing. An edit made while booted
 *   is kept and takes effect at the next boot (M2). `simctl erase` removes it (M3).
 * - `simulatoraudio/audiosettings.plist`, the APPLIED COPY, written by CoreSimulator a
 *   few seconds into each boot. It is what the booted simulator uses, and it stays on
 *   disk, stale, after shutdown: it describes the simulator only while it is not shut
 *   down. Never written by this tool (D3).
 */
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';

export interface SpawnResult {
  exitCode: number | null;
  stderr: string;
  stdout: string;
  timedOut: boolean;
}

/** `xcrun simctl <args>`, with a timeout. Injected everywhere (D5, D6). */
export type Simctl = (
  args: readonly string[],
  timeoutMs: number,
) => SpawnResult;

export const SIMCTL_LIST_TIMEOUT_MS = 30_000;
export const SIMCTL_SHUTDOWN_TIMEOUT_MS = 120_000;
export const SIMCTL_BOOT_TIMEOUT_MS = 600_000;

/** The real runner. Only run.ts passes it. */
export const realSimctl: Simctl = (args, timeoutMs) => {
  const p = Bun.spawnSync(['xcrun', 'simctl', ...args], {
    stderr: 'pipe',
    stdout: 'pipe',
    timeout: timeoutMs,
  });
  return {
    exitCode: p.exitCode,
    stderr: p.stderr.toString(),
    stdout: p.stdout.toString(),
    timedOut: p.exitedDueToTimeout === true,
  };
};

/** Why a simctl run failed, or null when it exited 0. */
export function simctlProblem(
  args: readonly string[],
  run: SpawnResult,
): string | null {
  if (run.timedOut) return `xcrun simctl ${args.join(' ')} timed out`;
  if (run.exitCode === 0) return null;
  const stderr = run.stderr.trim();
  return `xcrun simctl ${args.join(' ')} failed (exit ${run.exitCode ?? 'on a signal'})${stderr === '' ? '' : `: ${stderr}`}`;
}

export interface Simulator {
  name: string;
  /** The runtime identifier's short form, e.g. `iOS-26-5`. */
  runtime: string;
  /** `Booted`, `Shutdown`, `Shutting Down`, `Booting`, … Anything but `Shutdown` is live. */
  state: string;
  udid: string;
}

const simctlListSchema = z.object({
  devices: z.record(
    z.string(),
    z.array(z.object({name: z.string(), state: z.string(), udid: z.string()})),
  ),
});

/** `xcrun simctl list devices --json`, parsed. Pure. */
export function parseSimctlList(
  stdout: string,
): {problem: string} | {simulators: Simulator[]} {
  let json: unknown;
  try {
    json = JSON.parse(stdout) as unknown;
  } catch {
    return {problem: 'could not parse `xcrun simctl list devices --json`'};
  }
  const parsed = simctlListSchema.safeParse(json);
  if (!parsed.success) {
    return {
      problem:
        '`xcrun simctl list devices --json` is not the expected shape: ' +
        parsed.error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; '),
    };
  }
  const simulators: Simulator[] = [];
  for (const [runtime, devices] of Object.entries(parsed.data.devices)) {
    for (const d of devices) {
      simulators.push({
        name: d.name,
        runtime: runtime.replace('com.apple.CoreSimulator.SimRuntime.', ''),
        state: d.state,
        udid: d.udid,
      });
    }
  }
  return {simulators};
}

export function listSimulators(
  simctl: Simctl,
): {problem: string} | {simulators: Simulator[]} {
  const args = ['list', 'devices', '--json'];
  const run = simctl(args, SIMCTL_LIST_TIMEOUT_MS);
  const problem = simctlProblem(args, run);
  if (problem != null) return {problem};
  return parseSimctlList(run.stdout);
}

/** One simulator by UDID (case-insensitive), read fresh from simctl. */
export function findSimulator(
  simctl: Simctl,
  udid: string,
): {problem: string} | {simulator: Simulator} {
  const listed = listSimulators(simctl);
  if ('problem' in listed) return listed;
  const simulator = listed.simulators.find(
    (s) => s.udid.toUpperCase() === udid.toUpperCase(),
  );
  if (simulator == null) {
    return {
      problem: `no simulator with UDID ${udid} (xcrun simctl list devices)`,
    };
  }
  return {simulator};
}

export function routeFilePath(devicesRoot: string, udid: string): string {
  return join(
    devicesRoot,
    udid,
    'data/var/run/com.apple.coresimulator.audio.plist',
  );
}

export function appliedFilePath(devicesRoot: string, udid: string): string {
  return join(
    devicesRoot,
    udid,
    'data/var/run/simulatoraudio/audiosettings.plist',
  );
}

/**
 * A plist read. `absent` is a measurement (the path does not exist), kept apart from
 * `unreadable` (it exists, or could not be checked, and could not be read: rule 7).
 */
export type PlistRead =
  | {kind: 'absent'}
  | {kind: 'read'; mtimeMs: number; values: Record<string, unknown>}
  | {kind: 'unreadable'; reason: string};

const plistObjectSchema = z.record(z.string(), z.unknown());

/** Every key of a plist, through `plutil -convert json`. */
export function readPlist(file: string): PlistRead {
  let mtimeMs: number;
  try {
    mtimeMs = lstatSync(file).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {kind: 'absent'};
    }
    return {
      kind: 'unreadable',
      reason: `could not stat ${file}: ${(error as Error).message}`,
    };
  }
  const p = Bun.spawnSync(['plutil', '-convert', 'json', '-o', '-', file], {
    stderr: 'pipe',
    stdout: 'pipe',
    timeout: 10_000,
  });
  if (p.exitCode !== 0) {
    const stderr = p.stderr.toString().trim();
    return {
      kind: 'unreadable',
      reason: `plutil could not read ${file} (exit ${p.exitCode ?? 'on a signal'})${stderr === '' ? '' : `: ${stderr}`}`,
    };
  }
  let json: unknown;
  try {
    json = JSON.parse(p.stdout.toString()) as unknown;
  } catch {
    return {kind: 'unreadable', reason: `plutil printed no JSON for ${file}`};
  }
  const parsed = plistObjectSchema.safeParse(json);
  if (!parsed.success) {
    return {kind: 'unreadable', reason: `${file} is not a dictionary plist`};
  }
  return {kind: 'read', mtimeMs, values: parsed.data};
}

/**
 * The keys a route verdict reads, typed: the two output keys and the input UID. A key of
 * the wrong type reads as absent.
 */
export interface Route {
  sim_input_device_uid?: string;
  sim_output_device_uid?: string;
  /** Read only by `silence --input` (home-base-be4eh.12 I4). */
  useHostDefaultInputDevice?: boolean;
  useHostDefaultOutputDevice?: boolean;
}

export function asRoute(values: Record<string, unknown>): Route {
  const input = values.sim_input_device_uid;
  const uid = values.sim_output_device_uid;
  const inputHostDefault = values.useHostDefaultInputDevice;
  const hostDefault = values.useHostDefaultOutputDevice;
  return {
    ...(typeof input === 'string' ? {sim_input_device_uid: input} : {}),
    ...(typeof uid === 'string' ? {sim_output_device_uid: uid} : {}),
    ...(typeof inputHostDefault === 'boolean'
      ? {useHostDefaultInputDevice: inputHostDefault}
      : {}),
    ...(typeof hostDefault === 'boolean'
      ? {useHostDefaultOutputDevice: hostDefault}
      : {}),
  };
}

/** The two output keys say silent: the silent UID, and NOT the host default. */
export function outputSaysSilent(
  route: Route | null,
  silentUid: string,
): boolean {
  return (
    route?.sim_output_device_uid === silentUid &&
    route.useHostDefaultOutputDevice === false
  );
}

/**
 * The route file says silent: its two output keys do, AND it has a string
 * `sim_input_device_uid`. CoreSimulator throws away at boot a route file without that key
 * and boots onto the host default output (measured, home-base-be4eh.1 M1 variants D and
 * E), so such a file is not silent whatever its output keys say (home-base-be4eh.9 F3).
 */
export function routeIsSilent(route: Route | null, silentUid: string): boolean {
  return (
    outputSaysSilent(route, silentUid) &&
    typeof route?.sim_input_device_uid === 'string'
  );
}

/** Why a route file whose output keys say silent is still not silent, or null. */
function missingInputReason(route: Route, silentUid: string): string | null {
  if (!outputSaysSilent(route, silentUid)) return null;
  if (typeof route.sim_input_device_uid === 'string') return null;
  return `its route file names ${silentUid} but has no sim_input_device_uid, so CoreSimulator throws it away at boot and boots onto the host default output`;
}

/** The booted simulator's applied copy says silent (it carries the UID only). */
export function appliedIsSilent(
  applied: Route | null,
  silentUid: string,
): boolean {
  return applied?.sim_output_device_uid === silentUid;
}

/**
 * The route file's two INPUT keys name the silent device: its UID, and NOT the host
 * default (home-base-be4eh.12 I4). Only `silence --input` asks; no verdict, the sweep's
 * included, reads it, so a route with input on the silent UID is still judged by
 * `routeIsSilent` alone (I6).
 */
export function inputSaysSilent(
  route: Route | null,
  silentUid: string,
): boolean {
  return (
    route?.sim_input_device_uid === silentUid &&
    route.useHostDefaultInputDevice === false
  );
}

/** The booted simulator's applied copy takes its input from the silent device (I4). */
export function appliedInputIsSilent(
  applied: Route | null,
  silentUid: string,
): boolean {
  return applied?.sim_input_device_uid === silentUid;
}

/** Every key of a plist read, one `key=value` each, sorted; for the logs. */
export function describePlist(read: PlistRead): string {
  if (read.kind === 'absent') return '<no file>';
  if (read.kind === 'unreadable') return `<unreadable: ${read.reason}>`;
  const keys = Object.keys(read.values).sort();
  if (keys.length === 0) return '<empty dictionary>';
  return keys.map((key) => `${key}=${String(read.values[key])}`).join(' ');
}

export type Verdict =
  | 'NOT silent'
  | 'never booted'
  | 'silent'
  | 'silent from next boot'
  | 'unreadable';

export interface SimulatorAudio {
  /** Null when the simulator is shut down: its applied copy is stale then. */
  applied: PlistRead | null;
  reason: string;
  route: PlistRead;
  simulator: Simulator;
  verdict: Verdict;
}

/** Whether a simulator may be using its applied copy: any state but Shutdown. */
export function isLive(simulator: Simulator): boolean {
  return simulator.state !== 'Shutdown';
}

function describeOutput(read: {values: Record<string, unknown>}): string {
  const uid = read.values.sim_output_device_uid;
  return typeof uid === 'string' ? uid : '<no output UID>';
}

/** The verdict for one simulator, from its two file reads. Pure (D10). */
export function judgeSimulator(
  simulator: Simulator,
  route: PlistRead,
  applied: PlistRead | null,
  silentUid: string,
): {reason: string; verdict: Verdict} {
  const live = isLive(simulator);
  if (route.kind === 'unreadable') {
    return {reason: route.reason, verdict: 'unreadable'};
  }
  if (live && applied?.kind === 'unreadable') {
    return {reason: applied.reason, verdict: 'unreadable'};
  }
  if (route.kind === 'absent') {
    return live
      ? {
          reason: `it is ${simulator.state} with no route file`,
          verdict: 'NOT silent',
        }
      : {
          reason:
            'no route file: its first boot (or its first boot after an erase) writes host defaults unless a complete route file is written first',
          verdict: 'never booted',
        };
  }
  const routeSilent = routeIsSilent(asRoute(route.values), silentUid);
  const noInput = missingInputReason(asRoute(route.values), silentUid);
  if (!live) {
    return routeSilent
      ? {reason: `its next boot uses ${silentUid}`, verdict: 'silent'}
      : {
          reason:
            noInput ?? `its next boot follows the route file, not ${silentUid}`,
          verdict: 'NOT silent',
        };
  }
  const appliedSilent =
    applied?.kind === 'read' &&
    appliedIsSilent(asRoute(applied.values), silentUid);
  if (routeSilent && appliedSilent) {
    return {
      reason: `${simulator.state} on ${silentUid}, and its next boot uses it too`,
      verdict: 'silent',
    };
  }
  if (routeSilent) {
    return {
      reason: `${simulator.state} on ${applied?.kind === 'read' ? describeOutput(applied) : 'an output with no applied copy'}; the route file says ${silentUid} from its next boot`,
      verdict: 'silent from next boot',
    };
  }
  return {
    reason: appliedSilent
      ? `${simulator.state} on ${silentUid} now, but ${noInput ?? 'its next boot follows the route file to another output'}`
      : `${simulator.state} on ${applied?.kind === 'read' ? describeOutput(applied) : 'an output with no applied copy'}`,
    verdict: 'NOT silent',
  };
}

/** Read both files for one simulator and judge it. */
export function readSimulatorAudio(
  devicesRoot: string,
  simulator: Simulator,
  silentUid: string,
): SimulatorAudio {
  const route = readPlist(routeFilePath(devicesRoot, simulator.udid));
  const applied = isLive(simulator)
    ? readPlist(appliedFilePath(devicesRoot, simulator.udid))
    : null;
  return {
    applied,
    route,
    simulator,
    ...judgeSimulator(simulator, route, applied, silentUid),
  };
}
