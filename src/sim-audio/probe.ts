/**
 * The CoreAudio probe (`host-audio-outputs.swift`, beside this file): its record
 * schemas, its parser, and the runner that compiles it into the XDG cache (epic
 * home-base-be4eh D11). Ported from nature-sounds `scripts/sim-audio.ts` (beads
 * nature-sounds-mh1c and aqg1); the parser is unchanged.
 *
 * FAILURE IS NOT EMPTY (critical rule 7): a probe that crashed, printed no summary,
 * or exited with a code its summary does not explain is a `problem`, never "nothing
 * is playing". Unreadable properties are counted (`unreadable`) and left to the
 * caller: the device listing fails on any (`strictProblem`), the process check only
 * on the ones it cannot pin on someone else (check.ts `judgeCheck`).
 *
 * The one exception is a device's `inputStreams` (home-base-be4eh.12): the probe prints
 * it as null when unreadable WITHOUT counting it, so `strictProblem` never fails on it
 * and no caller but `silence --input` is affected. That caller refuses a null itself
 * (`silentInputProblem`), so an unread count is still never taken for 0 or for "fine".
 */
import {createHash} from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {z} from 'zod';

export const DEFAULT_SILENT_OUTPUT_UID = 'BlackHole2ch_UID';

/** The probe's Swift source, shipped in `src/` (the package `files` list ships `src`). */
export const PROBE_SOURCE = join(import.meta.dir, 'host-audio-outputs.swift');

export const deviceRecordSchema = z.object({
  defaultOutput: z.boolean().nullable(),
  /** INPUT streams (home-base-be4eh.12 I1); null when unreadable, never 0 for unknown. */
  inputStreams: z.number().nullable(),
  kind: z.literal('device'),
  name: z.string().nullable(),
  object: z.number(),
  outputStreams: z.number().nullable(),
  runningSomewhere: z.boolean().nullable(),
  uid: z.string().nullable(),
});
export type DeviceRecord = z.infer<typeof deviceRecordSchema>;

export const processRecordSchema = z.object({
  kind: z.literal('process'),
  object: z.number(),
  outputDevices: z.array(z.string().nullable()).nullable(),
  path: z.string().nullable(),
  pid: z.number().nullable(),
  runningOutput: z.boolean().nullable(),
});
export type ProcessRecord = z.infer<typeof processRecordSchema>;

const summarySchema = z.object({
  kind: z.literal('summary'),
  mode: z.enum(['devices', 'processes']),
  objects: z.number(),
  unknown: z.number(),
  // Process objects that exited mid-probe (re-checked against a fresh list by the probe).
  vanished: z.number().optional(),
});

const vanishedSchema = z.object({
  kind: z.literal('vanished'),
  object: z.number(),
  pid: z.number().nullable(),
});

/**
 * A probe run, with its two kinds of trouble kept apart (bead nature-sounds-aqg1):
 * - `problem`: the run itself cannot be trusted — a missing or misplaced summary, a line
 *   that does not parse, or an exit code the summary does not explain (the probe exits 3
 *   exactly when it counted unreadable properties, and 0 when it counted none). Always a
 *   FAIL. Null ONLY when none of that happened.
 * - `unreadable`: how many properties the probe printed as JSON null (its summary's
 *   `unknown`), or null when there was no summary to count them.
 * The records are returned either way so a failed run can still be reported.
 */
export interface ProbeResult<T> {
  objects: number | null;
  problem: string | null;
  records: T[];
  unreadable: number | null;
  vanished: number;
}

export function unreadableMessage(count: number): string {
  return `${count} CoreAudio propert${count === 1 ? 'y' : 'ies'} could not be read (printed as null)`;
}

/** Everything wrong with a run, unreadable properties included, as one message. */
export function strictProblem<T>(probe: ProbeResult<T>): string | null {
  const parts = [
    ...(probe.problem == null ? [] : [probe.problem]),
    ...(probe.unreadable != null && probe.unreadable > 0
      ? [unreadableMessage(probe.unreadable)]
      : []),
  ];
  return parts.length === 0 ? null : parts.join('; ');
}

/** One finished probe run, parsed. Pure. */
export function parseProbeOutput<T>(
  run: {exitCode: number | null; stderr: string; stdout: string},
  schema: z.ZodType<T>,
): ProbeResult<T> {
  const lines = run.stdout.split('\n').filter((line) => line.trim() !== '');
  const records: T[] = [];
  const problems: string[] = [];
  let finalSummary: z.infer<typeof summarySchema> | null = null;
  for (const [index, line] of lines.entries()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      problems.push(`unparseable probe line: ${line}`);
      continue;
    }
    const asSummary = summarySchema.safeParse(parsed);
    if (asSummary.success) {
      if (index !== lines.length - 1) {
        problems.push('summary was not the last line');
      }
      finalSummary = asSummary.data;
      continue;
    }
    // Counted by the summary; nothing more to judge about a process that is gone.
    if (vanishedSchema.safeParse(parsed).success) continue;
    const asRecord = schema.safeParse(parsed);
    if (asRecord.success) records.push(asRecord.data);
    else problems.push(`unrecognised probe line: ${line}`);
  }
  const stderr = run.stderr.trim();
  // Exit 3 is the probe's "I printed some properties as null", and only that: the summary
  // must count them. Any other exit — a crash, exit 2 (a list it could not read), a 3 with
  // nothing unknown, a 0 with something unknown — is a broken run.
  const explainedExit =
    finalSummary != null && finalSummary.unknown > 0 ? 3 : 0;
  if (run.exitCode !== explainedExit) {
    problems.push(
      `probe exited ${run.exitCode ?? 'on a signal'}${stderr === '' ? '' : ` (${stderr})`}` +
        (finalSummary == null
          ? ''
          : ` while its summary counted ${finalSummary.unknown} unreadable`),
    );
  }
  if (finalSummary == null) {
    problems.push('probe printed no summary line (crashed or truncated)');
  }
  return {
    objects: finalSummary?.objects ?? null,
    problem: problems.length === 0 ? null : problems.join('; '),
    records,
    unreadable: finalSummary?.unknown ?? null,
    vanished: finalSummary?.vanished ?? 0,
  };
}

/** `${XDG_CACHE_HOME:-~/.cache}/justin-sdk/sim-audio` (D11). */
export function probeCacheDir(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const fromEnv = env.XDG_CACHE_HOME;
  const base =
    fromEnv != null && fromEnv !== ''
      ? fromEnv
      : join(
          env.HOME != null && env.HOME !== '' ? env.HOME : homedir(),
          '.cache',
        );
  return join(base, 'justin-sdk', 'sim-audio');
}

/**
 * The binary's path for one source: named by the first 12 hex digits of the source's
 * sha256, so a changed source never reuses an old binary (D11).
 */
export function probeBinaryPath(cacheDir: string, source: string): string {
  const sha12 = createHash('sha256')
    .update(readFileSync(source))
    .digest('hex')
    .slice(0, 12);
  return join(cacheDir, `host-audio-outputs-${sha12}`);
}

/**
 * The compiled probe, compiling it first when this source has no binary yet. Compiles to
 * a private name and renames into place, so a concurrent caller never runs a half-written
 * binary (D11). Returns the binary's path, or the reason it could not be built.
 */
const SANDBOX_HINT =
  'it needs the Claude Code sandbox OFF and the real $TMPDIR';

/** Whether `file` exists and this process may execute it. */
function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every failure is a returned `problem` naming the path, never a throw (home-base-be4eh.9
 * F4): a throw lost the sandbox hint. A cached binary is reused only when it can be
 * executed; one that exists but cannot is rebuilt over.
 */
export function ensureProbe(
  cacheDir: string,
  source: string = PROBE_SOURCE,
): {binary: string} | {problem: string} {
  let binary: string;
  try {
    binary = probeBinaryPath(cacheDir, source);
  } catch (error) {
    return {
      problem: `could not read the probe source ${source}: ${(error as Error).message}`,
    };
  }
  if (isExecutable(binary)) return {binary};
  const staging = `${binary}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(cacheDir, {recursive: true});
    const compile = Bun.spawnSync(['swiftc', '-O', source, '-o', staging], {
      stderr: 'pipe',
      stdout: 'pipe',
      timeout: 300_000,
    });
    if (compile.exitCode !== 0 || !existsSync(staging)) {
      const stderr = compile.stderr.toString().trim();
      return {
        problem:
          `could not compile ${source} into ${binary} (swiftc exit ${compile.exitCode ?? 'on a signal'}` +
          `${compile.exitedDueToTimeout === true ? ', timed out' : ''})` +
          `${stderr === '' ? '' : `: ${stderr}`} — ${SANDBOX_HINT}`,
      };
    }
    renameSync(staging, binary);
    return {binary};
  } catch (error) {
    return {
      problem: `could not build the probe binary ${binary}: ${(error as Error).message} — ${SANDBOX_HINT}`,
    };
  } finally {
    // Only a staging file that exists: when the cache dir could not be made, even
    // `rm --force` throws (ENOTDIR under a file), which would replace the problem above.
    if (existsSync(staging)) rmSync(staging, {force: true});
  }
}

export type ProbeMode = 'devices' | 'processes';

/** Run the probe in one mode; a binary that could not be built is a `problem` run. */
export function runProbe<T>(
  mode: ProbeMode,
  schema: z.ZodType<T>,
  cacheDir: string,
): ProbeResult<T> {
  const built = ensureProbe(cacheDir);
  if ('problem' in built) {
    return {
      objects: null,
      problem: built.problem,
      records: [],
      unreadable: null,
      vanished: 0,
    };
  }
  const p = Bun.spawnSync([built.binary, mode], {
    stderr: 'pipe',
    stdout: 'pipe',
    timeout: 60_000,
  });
  return parseProbeOutput(
    {
      exitCode: p.exitedDueToTimeout === true ? null : p.exitCode,
      stderr:
        p.exitedDueToTimeout === true
          ? 'timed out after 60 s'
          : p.stderr.toString(),
      stdout: p.stdout.toString(),
    },
    schema,
  );
}

/**
 * Why `silentUid` cannot be a route target on this host, or null when it can. Pure.
 *
 * THIS CHECK IS LOAD-BEARING (D2). Measured 2026-09-23 (nature-sounds-mh1c): a route
 * naming a device that does not exist is NOT kept — at boot CoreSimulator falls back to
 * the HOST DEFAULT output (the Mac's speakers) and rewrites the route file to that UID.
 * So without the silent device, "silencing" would route the simulator to the speakers.
 * Refuse instead; never fall back. Strict: an unreadable property on ANY device fails.
 */
export function silentDeviceProblem(
  probe: ProbeResult<DeviceRecord>,
  silentUid: string,
): string | null {
  const problem = strictProblem(probe);
  if (problem != null) {
    return `could not list the host's audio devices, so ${silentUid} could not be confirmed: ${problem}`;
  }
  const device = probe.records.find((d) => d.uid === silentUid);
  if (device == null) {
    return (
      `the host has no audio device with UID ${silentUid}. ` +
      (silentUid === DEFAULT_SILENT_OUTPUT_UID
        ? 'Install the silent sink: `brew install blackhole-2ch`.'
        : `SIM_SILENT_OUTPUT_UID names a device that does not exist — unset it to use ${DEFAULT_SILENT_OUTPUT_UID} (\`brew install blackhole-2ch\`).`) +
      ' Refusing to route the simulator anywhere else.'
    );
  }
  if (device.outputStreams == null || device.outputStreams === 0) {
    return `host device ${silentUid} ("${device.name ?? '?'}") has no output streams, so it cannot be a route target`;
  }
  return null;
}

/**
 * Why `silentUid` cannot take a simulator's INPUT, or null when it can (home-base-be4eh.12
 * I2: `silence --input`). Pure. It needs at least one input stream; a count that could not
 * be read refuses too, because unknown is never "fine" (critical rule 7). Strict like
 * `silentDeviceProblem`: an unreadable property on ANY device fails. Without `--input`
 * nothing calls it, so the output guard above is unchanged.
 */
export function silentInputProblem(
  probe: ProbeResult<DeviceRecord>,
  silentUid: string,
): string | null {
  const problem = strictProblem(probe);
  if (problem != null) {
    return `could not list the host's audio devices, so the input streams of ${silentUid} could not be confirmed: ${problem}`;
  }
  const device = probe.records.find((d) => d.uid === silentUid);
  if (device == null) {
    return `the host has no audio device with UID ${silentUid}, so --input has nowhere to route a simulator's input`;
  }
  if (device.inputStreams == null) {
    return `the number of input streams of host device ${silentUid} ("${device.name ?? '?'}") could not be read, so --input cannot confirm it as an input; refusing`;
  }
  if (device.inputStreams === 0) {
    return `host device ${silentUid} ("${device.name ?? '?'}") has no input streams, so --input cannot route a simulator's input to it`;
  }
  return null;
}
