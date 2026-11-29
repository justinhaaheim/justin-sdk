/**
 * The live CoreAudio check (epic home-base-be4eh D10): which simulator, if any, an
 * outputting process belongs to, and whether it fails. Ported from nature-sounds
 * `scripts/sim-audio.ts` (beads nature-sounds-mh1c and aqg1). Pure except
 * `readProcessTable`.
 *
 * Two scopes, one judgement:
 * - PINNED (`pinnedUdid` a UDID; `check --udid`): nature-sounds' semantics unchanged.
 *   Only the pinned simulator's processes, and processes that might be its, can fail;
 *   other simulators and host processes are reported.
 * - EVERY SIMULATOR (`pinnedUdid` null; bare `check`): any simulator process outputting
 *   anywhere but the silent UID fails, and so does an unreadable property on any
 *   simulator process or on a process that cannot be attributed. Host processes (a Mac
 *   app) are reported, never failed: they are not simulators.
 *
 * UNREADABLE ON SOMEONE ELSE'S PROCESS (bead nature-sounds-aqg1). The probe stays strict:
 * it exits 3 whenever any property reads null. This file decides. A null on a process
 * that is reported only (another simulator in pinned mode, or the host) does not fail,
 * provided the process has a process-table row to attribute it by. Every null the probe
 * counted must be found on one of its process records, or the check fails.
 */
import {type ProbeResult, type ProcessRecord, unreadableMessage} from './probe';

const UDID_SOURCE =
  '[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}';
const UDID_PATTERN = new RegExp(`^${UDID_SOURCE}$`, 'i');
// launchd_sim is started with its device's bootstrap plist, which names the device dir.
const LAUNCHD_SIM_WORD = /\blaunchd_sim\b/;
// Every simulator app runs from its device's data container, `<device set>/<UDID>/data/
// Containers/…`, whichever device set holds the device (home-base-be4eh.9 F2).
const DATA_CONTAINER_PATTERN = new RegExp(
  `/${UDID_SOURCE}/data/Containers/`,
  'i',
);

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** A launchd_sim command line naming a device dir under `devicesRoot`: its UDID. */
function deviceInRoot(command: string, devicesRoot: string): string | null {
  const match = new RegExp(
    `${escapeRegExp(`${devicesRoot}/`)}(${UDID_SOURCE})/`,
    'i',
  ).exec(command);
  return match?.[1] ?? null;
}

const OTHER_DEVICE_SET =
  'another device set, such as an xcodebuild parallel-test clone under ~/Library/Developer/XCTestDevices/ or a Previews device';

export function isUdid(text: string): boolean {
  return UDID_PATTERN.test(text);
}

export type ProcessTable = Map<number, {command: string; ppid: number}>;

/** `ps` as a pid → {ppid, command} map, or null when it could not be read. */
export function readProcessTable(): ProcessTable | null {
  const p = Bun.spawnSync(['ps', '-axo', 'pid=,ppid=,command='], {
    stderr: 'pipe',
    stdout: 'pipe',
    timeout: 30_000,
  });
  if (p.exitCode !== 0) return null;
  const table: ProcessTable = new Map();
  for (const line of p.stdout.toString().split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line);
    if (match == null) continue;
    table.set(Number(match[1]), {
      command: match[3] ?? '',
      ppid: Number(match[2]),
    });
  }
  return table.size === 0 ? null : table;
}

export type Attribution =
  | {kind: 'simulator'; udid: string; via: 'launchd_sim' | 'path'}
  // A simulator-runtime process we could not tie to a device. It might be the pinned
  // simulator's, so the verdict treats it as a failure, never as "someone else's".
  | {kind: 'unattributed-simulator'; reason: string}
  | {kind: 'host'};

/**
 * Attribute an outputting process to a simulator: first by its executable living under
 * `<devicesRoot>/<UDID>/` (an installed app), then by walking its parents up to the
 * device's `launchd_sim` (system processes run from the runtime root, not the device dir).
 *
 * A SIMULATOR OUTSIDE THE DEVICES ROOT IS NEVER HOST (home-base-be4eh.9 F2). A process with
 * a `launchd_sim` ancestor whose device is not under `devicesRoot`, or whose executable is
 * in a `<UDID>/data/Containers/` dir elsewhere, is a simulator's: an xcodebuild
 * parallel-test clone or a Previews device. It cannot be tied to the devices root, so it
 * is unattributed, which fails a bare check and a pinned check alike.
 */
export function attributeProcess(
  pid: number | null,
  path: string | null,
  table: ProcessTable,
  devicesRoot: string,
): Attribution {
  const prefix = `${devicesRoot}/`;
  if (path?.startsWith(prefix) === true) {
    const udid = path.slice(prefix.length).split('/')[0] ?? '';
    if (UDID_PATTERN.test(udid)) return {kind: 'simulator', udid, via: 'path'};
  }
  let current = pid;
  for (let hop = 0; current != null && current > 1 && hop < 64; hop++) {
    const entry = table.get(current);
    if (entry == null) break;
    if (LAUNCHD_SIM_WORD.test(entry.command)) {
      const udid = deviceInRoot(entry.command, devicesRoot);
      if (udid != null) return {kind: 'simulator', udid, via: 'launchd_sim'};
      return {
        kind: 'unattributed-simulator',
        reason: `its launchd_sim ancestor (pid ${current}) runs a device outside ${devicesRoot}: ${OTHER_DEVICE_SET}`,
      };
    }
    current = entry.ppid;
  }
  if (path == null || pid == null) {
    return {
      kind: 'unattributed-simulator',
      reason: 'its pid or executable path could not be read',
    };
  }
  if (DATA_CONTAINER_PATTERN.test(path)) {
    return {
      kind: 'unattributed-simulator',
      reason: `its executable is in a simulator's data container outside ${devicesRoot}: ${OTHER_DEVICE_SET}`,
    };
  }
  if (path.includes('/CoreSimulator/')) {
    return {
      kind: 'unattributed-simulator',
      reason: table.has(pid)
        ? 'a CoreSimulator runtime process with no launchd_sim ancestor'
        : 'a CoreSimulator runtime process that is not in the process table',
    };
  }
  return {kind: 'host'};
}

export interface CheckLine {
  attribution: Attribution;
  failure: string | null;
  record: ProcessRecord;
  /** The properties the probe printed as null for this process (`unreadableProperties`). */
  unreadable: string[];
}

/**
 * Whether a process is in the check's scope: the pinned simulator's, or (pinned null)
 * any simulator's.
 */
function isPinned(
  attribution: Attribution,
  pinnedUdid: string | null,
): boolean {
  if (attribution.kind !== 'simulator') return false;
  return (
    pinnedUdid == null ||
    attribution.udid.toUpperCase() === pinnedUdid.toUpperCase()
  );
}

/**
 * The verdict for one outputting process. Only processes in scope (and processes that
 * might be) can fail; everything else is reported.
 */
export function judgeProcess(
  record: ProcessRecord,
  attribution: Attribution,
  pinnedUdid: string | null,
  silentUid: string,
): string | null {
  if (attribution.kind === 'unattributed-simulator') {
    return `could not tell which simulator it belongs to (${attribution.reason})`;
  }
  if (!isPinned(attribution, pinnedUdid)) return null;
  if (record.outputDevices == null) {
    return 'its output devices could not be read';
  }
  const elsewhere = record.outputDevices.filter((uid) => uid !== silentUid);
  if (elsewhere.length > 0) {
    const who =
      pinnedUdid == null && attribution.kind === 'simulator'
        ? `simulator ${attribution.udid}`
        : 'the pinned simulator';
    return `${who} is outputting to ${elsewhere.map((uid) => uid ?? '<unreadable device>').join(', ')}, not ${silentUid}`;
  }
  return null;
}

/** The properties of one process record that the probe printed as JSON null, by name. */
export function unreadableProperties(record: ProcessRecord): string[] {
  const names: string[] = [];
  if (record.runningOutput == null) names.push('runningOutput');
  if (record.pid == null) names.push('pid');
  if (record.path == null) names.push('path');
  if (record.outputDevices == null) {
    names.push('outputDevices');
  } else {
    for (const [index, uid] of record.outputDevices.entries()) {
      if (uid == null) names.push(`outputDevices[${index}]`);
    }
  }
  return names;
}

/**
 * Whether the properties the probe could not read for one process FAIL the check (bead
 * nature-sounds-aqg1). They FAIL on a process in scope, and on a process that cannot be
 * attributed: no attribution, no pid, or no process-table row to attribute it by. On a
 * process that is reported only they are reported only.
 */
export function judgeUnreadable(
  record: ProcessRecord,
  attribution: Attribution,
  pinnedUdid: string | null,
  table: ProcessTable | null,
): string | null {
  const names = unreadableProperties(record);
  if (names.length === 0) return null;
  const what = `its ${names.join(', ')} could not be read`;
  if (attribution.kind === 'unattributed-simulator') {
    return `${what}, and it cannot be attributed (${attribution.reason})`;
  }
  if (isPinned(attribution, pinnedUdid)) {
    return pinnedUdid == null
      ? `${what}, on a simulator process`
      : `${what}, on a process of the pinned simulator`;
  }
  if (record.pid == null || table?.has(record.pid) !== true) {
    return `${what}, and it has no process-table row to attribute it by`;
  }
  return null;
}

export interface CheckVerdict {
  lines: CheckLine[];
  /** How many lines are in scope: the pinned simulator's, or (pinned null) any simulator's. */
  pinned: number;
  /** Every reason the check FAILS; empty means PASS. */
  problems: string[];
  /** Unreadable properties on processes that are reported only (aqg1), for the log. */
  reportedUnreadable: number;
}

/**
 * The whole verdict of `check`, from one probe run and one process table. Pure; `check`
 * only gathers the inputs and prints.
 */
export function judgeCheck(input: {
  devicesRoot: string;
  pinnedUdid: string | null;
  probe: ProbeResult<ProcessRecord>;
  silentUid: string;
  table: ProcessTable | null;
}): CheckVerdict {
  const {devicesRoot, pinnedUdid, probe, silentUid, table} = input;
  const lines: CheckLine[] = probe.records.map((record) => {
    const attribution: Attribution =
      table == null
        ? {
            kind: 'unattributed-simulator',
            reason: 'the process table (ps) could not be read',
          }
        : attributeProcess(record.pid, record.path, table, devicesRoot);
    return {
      attribution,
      failure:
        judgeProcess(record, attribution, pinnedUdid, silentUid) ??
        judgeUnreadable(record, attribution, pinnedUdid, table),
      record,
      unreadable: unreadableProperties(record),
    };
  });
  const found = lines.reduce((sum, line) => sum + line.unreadable.length, 0);
  const problems = [
    ...(probe.problem == null ? [] : [`CoreAudio probe: ${probe.problem}`]),
    ...(table == null ? ['the process table (ps) could not be read'] : []),
    ...lines
      .filter((line) => line.failure != null)
      .map(
        (line) =>
          `pid ${line.record.pid ?? '<unreadable>'}: ${line.failure ?? ''}`,
      ),
    // Every null the probe counted must sit on a record we judged; one that does not
    // cannot be tied to any process, so it might be one in scope.
    ...(probe.unreadable != null && probe.unreadable !== found
      ? [
          `CoreAudio probe: its summary counted ${unreadableMessage(probe.unreadable)}, but its process records hold ${found} — the difference cannot be tied to any process`,
        ]
      : []),
  ];
  return {
    lines,
    pinned: lines.filter((line) => isPinned(line.attribution, pinnedUdid))
      .length,
    problems,
    reportedUnreadable: lines
      .filter((line) => line.failure == null)
      .reduce((sum, line) => sum + line.unreadable.length, 0),
  };
}

/**
 * One process as `check` prints it. An unreadable property is SHOWN as unreadable (rule 7):
 * `<unreadable>` in its place, and an `unreadable:` list naming every null. The pinned
 * shape is nature-sounds' unchanged.
 */
export function formatCheckLine(
  line: CheckLine,
  pinnedUdid: string | null,
): string {
  const {attribution, failure, record, unreadable} = line;
  const devices =
    record.outputDevices == null
      ? '<unreadable>'
      : record.outputDevices.map((uid) => uid ?? '<unreadable>').join(',');
  const where =
    pinnedUdid == null && attribution.kind === 'simulator'
      ? `SIM ${attribution.udid.slice(0, 8)}`
      : isPinned(attribution, pinnedUdid)
        ? 'PINNED-SIM'
        : attribution.kind === 'simulator'
          ? `OTHER-SIM ${attribution.udid.slice(0, 8)}`
          : attribution.kind === 'host'
            ? 'HOST'
            : 'UNATTRIBUTED';
  const verdict =
    failure != null
      ? `FAIL: ${failure}`
      : where === 'PINNED-SIM' || where.startsWith('SIM ')
        ? 'silent'
        : where === 'HOST'
          ? 'reported only — not a simulator (e.g. build:mac’s native app)'
          : 'reported only — not this repo’s simulator';
  const note =
    unreadable.length === 0
      ? verdict
      : `${verdict}; unreadable: ${unreadable.join(', ')}`;
  return `  ${where}  pid=${record.pid ?? '<unreadable>'}  -> ${devices}  [${note}]  ${record.path ?? '<path unreadable>'}`;
}

/**
 * The PASS line. The pinned shapes are parsed by nature-sounds'
 * `scripts/sim-audio-sampler.ts` (`parseCheckPass`): never change them.
 */
export function passLine(
  verdict: CheckVerdict,
  pinnedUdid: string | null,
  silentUid: string,
): string {
  const n = verdict.pinned;
  if (pinnedUdid != null) {
    return n === 0
      ? 'PASS — no process of the pinned simulator is running output'
      : `PASS — ${n} pinned-simulator process${n === 1 ? '' : 'es'} running output, all to ${silentUid}`;
  }
  return n === 0
    ? 'PASS — no simulator process is running output'
    : `PASS — ${n} simulator process${n === 1 ? '' : 'es'} running output, all to ${silentUid}`;
}
