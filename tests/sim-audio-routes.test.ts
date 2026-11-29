/**
 * The route writer, the undo record, `restore` and `silence` of `justin-sdk sim-audio`
 * (epic home-base-be4eh D2, D3, D4, D7, D8), and the simulator model under them.
 *
 * Every test builds a temp devices root and a temp state dir, and drives a fake simctl
 * that records each call (D5). Nothing here reads or writes the real device set
 * (`~/Library/Developer/CoreSimulator/Devices`), the real undo record
 * (`~/.local/state/justin-sdk/sim-audio`) or runs `xcrun simctl`. The plist files are
 * real plists, written and read with the real `plutil`, so this file runs on macOS only.
 *
 * The three negative controls of home-base-be4eh.2 are marked NEGATIVE CONTROL below.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {PLAIN_STYLE} from '../src/cli-style';
import {
  type DeviceRecord,
  ensureProbe,
  probeBinaryPath,
  probeCacheDir,
  type ProbeResult,
  silentDeviceProblem,
} from '../src/sim-audio/probe';
import {
  appendUndoRecord,
  CREATED_INPUT_UID_PLACEHOLDER,
  readUndoLog,
  restore,
  type RouteContext,
  silence,
  undoLogPath,
  writeSilentRoute,
} from '../src/sim-audio/routes';
import {
  defaultStateDir,
  renderStatus,
  resolveSilentUid,
  statusWith,
} from '../src/sim-audio/run';
import {
  appliedFilePath,
  judgeSimulator,
  parseSimctlList,
  readPlist,
  readSimulatorAudio,
  routeFilePath,
  type Simctl,
  type Simulator,
} from '../src/sim-audio/simulators';

const SILENT = 'BlackHole2ch_UID';
const SPEAKER = 'BuiltInSpeakerDevice';
const MIC = 'BuiltInMicrophoneDevice';
const UDID_A = '11111111-1111-4111-8111-111111111111';
const UDID_B = '22222222-2222-4222-8222-222222222222';
const RUNTIME_KEY = 'com.apple.CoreSimulator.SimRuntime.iOS-26-5';

/** CoreSimulator's own 4-key route file for a simulator on the host defaults (measured). */
const HOST_DEFAULT_ROUTE = {
  sim_input_device_uid: MIC,
  sim_output_device_uid: SPEAKER,
  useHostDefaultInputDevice: true,
  useHostDefaultOutputDevice: true,
};

// ── The world: temp dirs, a fake simctl, a fake device probe ────────────────────

interface FakeSim {
  name: string;
  state: string;
  udid: string;
}

interface World {
  calls: string[][];
  ctx: RouteContext;
  devicesRoot: string;
  logs: string[];
  /** What the fake `bootstatus` does; by default it plays CoreSimulator's boot. */
  onBoot: (sim: FakeSim) => void;
  sims: Map<string, FakeSim>;
  /** `ctx.now()` before any fake boot, as an ISO string. */
  startedAt: string;
  stateDir: string;
}

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root != null) rmSync(root, {force: true, recursive: true});
  }
});

function devicesProbe(
  devices: Partial<DeviceRecord>[],
  problem: string | null = null,
): ProbeResult<DeviceRecord> {
  return {
    objects: devices.length,
    problem,
    records: devices.map((d, index) => ({
      defaultOutput: false,
      kind: 'device',
      name: 'device',
      object: index + 1,
      outputStreams: 1,
      runningSomewhere: false,
      uid: null,
      ...d,
    })),
    unreadable: problem == null ? 0 : null,
    vanished: 0,
  };
}

const HOST_WITH_BLACKHOLE = devicesProbe([
  {defaultOutput: true, name: 'MacBook Pro Speakers', uid: SPEAKER},
  {name: 'BlackHole 2ch', uid: SILENT},
]);

function plutil(args: string[]): void {
  const p = Bun.spawnSync(['plutil', ...args], {
    stderr: 'pipe',
    stdout: 'pipe',
  });
  if (p.exitCode !== 0) {
    throw new Error(`plutil ${args.join(' ')}: ${p.stderr.toString()}`);
  }
}

/** Write `values` as a real plist: binary, as CoreSimulator writes it, unless `xml1`. */
function writePlist(
  file: string,
  values: Record<string, unknown>,
  format: 'binary1' | 'xml1' = 'binary1',
): void {
  mkdirSync(join(file, '..'), {recursive: true});
  const json = `${file}.fixture.json`;
  writeFileSync(json, JSON.stringify(values));
  plutil(['-convert', format, '-o', file, json]);
  rmSync(json);
}

function plistValues(file: string): Record<string, unknown> {
  const read = readPlist(file);
  if (read.kind !== 'read') throw new Error(`${file}: ${read.kind}`);
  return read.values;
}

function world(options: {
  probe?: ProbeResult<DeviceRecord>;
  sims: FakeSim[];
}): World {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sim-audio-')));
  roots.push(root);
  const devicesRoot = join(root, 'Devices');
  const stateDir = join(root, 'state', 'justin-sdk', 'sim-audio');
  const sims = new Map(options.sims.map((s) => [s.udid, {...s}]));
  for (const sim of sims.values()) {
    // A simulator's data dir as `simctl create` leaves it (measured, home-base-be4eh.1).
    mkdirSync(join(devicesRoot, sim.udid, 'data/var/run'), {recursive: true});
    writeFileSync(
      join(devicesRoot, sim.udid, 'data/var/run/memory_warning_simulation'),
      '',
    );
  }
  const calls: string[][] = [];
  const logs: string[] = [];
  // The real clock, advanced by each fake boot: `silence` compares the applied copy's
  // real mtime with `ctx.now()`, so a fixed date would make every file look fresh.
  const startedMs = Date.now();
  let clock = startedMs;
  const w: World = {
    calls,
    ctx: {
      devicesRoot,
      log: (line) => logs.push(line),
      now: () => new Date(clock),
      probeDevices: () => options.probe ?? HOST_WITH_BLACKHOLE,
      simctl: (() => {
        throw new Error('replaced below');
      }) as Simctl,
      stateDir,
    },
    devicesRoot,
    logs,
    onBoot: (sim) => {
      // CoreSimulator at boot (home-base-be4eh.1 M1, M2): a route file holding the
      // input UID keeps its output when it names a known device and not the host
      // default; anything else boots on the host default. The applied copy follows.
      const file = routeFilePath(devicesRoot, sim.udid);
      const route = existsSync(file) ? plistValues(file) : {};
      const known = [SILENT, SPEAKER].includes(
        String(route.sim_output_device_uid),
      );
      const kept =
        typeof route.sim_input_device_uid === 'string' &&
        route.useHostDefaultOutputDevice === false &&
        known;
      const next: Record<string, unknown> = kept
        ? {...route, sim_input_device_uid: MIC, useHostDefaultInputDevice: true}
        : HOST_DEFAULT_ROUTE;
      writePlist(file, next);
      writePlist(appliedFilePath(devicesRoot, sim.udid), {
        sim_input_device_uid: MIC,
        sim_output_device_uid: next.sim_output_device_uid,
        sim_ringer_state: 1,
        sim_volume: 60,
      });
    },
    sims,
    startedAt: new Date(startedMs).toISOString(),
    stateDir,
  };
  w.ctx.simctl = (args) => {
    calls.push([...args]);
    const ok = {exitCode: 0, stderr: '', stdout: '', timedOut: false};
    if (args[0] === 'list') {
      return {
        ...ok,
        stdout: JSON.stringify({devices: {[RUNTIME_KEY]: [...sims.values()]}}),
      };
    }
    const sim = sims.get(args[1] ?? '');
    if (sim == null) return {...ok, exitCode: 1, stderr: 'Invalid device'};
    if (args[0] === 'shutdown') {
      sim.state = 'Shutdown';
      return ok;
    }
    if (args[0] === 'bootstatus') {
      clock += 30_000;
      sim.state = 'Booted';
      w.onBoot(sim);
      return ok;
    }
    return {...ok, exitCode: 1, stderr: `fake simctl: no ${args[0]}`};
  };
  return w;
}

function shutdownSim(udid = UDID_A, name = 'iPhone A'): FakeSim {
  return {name, state: 'Shutdown', udid};
}

function bootedSim(udid = UDID_A, name = 'iPhone A'): FakeSim {
  return {name, state: 'Booted', udid};
}

function undoLines(w: World): string[] {
  const file = undoLogPath(w.stateDir);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '');
}

function simctlVerbs(w: World): string[] {
  return w.calls.map((c) => c[0] ?? '');
}

// ── The simulator model ─────────────────────────────────────────────────────────

describe('parseSimctlList', () => {
  test('flattens every runtime and shortens its identifier', () => {
    const parsed = parseSimctlList(
      JSON.stringify({
        devices: {
          [RUNTIME_KEY]: [{name: 'A', state: 'Shutdown', udid: UDID_A}],
          'com.apple.CoreSimulator.SimRuntime.watchOS-11-0': [
            {name: 'B', state: 'Shutting Down', udid: UDID_B},
          ],
        },
      }),
    );
    expect(parsed).toEqual({
      simulators: [
        {name: 'A', runtime: 'iOS-26-5', state: 'Shutdown', udid: UDID_A},
        {
          name: 'B',
          runtime: 'watchOS-11-0',
          state: 'Shutting Down',
          udid: UDID_B,
        },
      ],
    });
  });

  test('a list it cannot parse is a problem, never an empty list (rule 7)', () => {
    expect(parseSimctlList('not json')).toHaveProperty('problem');
    expect(parseSimctlList('{"devices": {"x": [{"name": 1}]}}')).toHaveProperty(
      'problem',
    );
  });
});

describe('readPlist', () => {
  test('absent, read and unreadable are three different answers', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    expect(readPlist(file)).toEqual({kind: 'absent'});
    writePlist(file, HOST_DEFAULT_ROUTE);
    const read = readPlist(file);
    expect(read.kind).toBe('read');
    expect(read.kind === 'read' ? read.values : null).toEqual(
      HOST_DEFAULT_ROUTE,
    );
    writeFileSync(file, 'garbage');
    expect(readPlist(file).kind).toBe('unreadable');
  });
});

describe('judgeSimulator (D10)', () => {
  const sim = (state: string): Simulator => ({
    name: 'x',
    runtime: 'iOS-26-5',
    state,
    udid: UDID_A,
  });
  const read = (values: Record<string, unknown>) =>
    ({kind: 'read', mtimeMs: 0, values}) as const;
  const silentRoute = read({
    ...HOST_DEFAULT_ROUTE,
    sim_output_device_uid: SILENT,
    useHostDefaultOutputDevice: false,
  });
  const speakerRoute = read(HOST_DEFAULT_ROUTE);

  test('the five verdicts', () => {
    expect(
      judgeSimulator(sim('Shutdown'), silentRoute, null, SILENT).verdict,
    ).toBe('silent');
    expect(
      judgeSimulator(
        sim('Booted'),
        silentRoute,
        read({sim_output_device_uid: SILENT}),
        SILENT,
      ).verdict,
    ).toBe('silent');
    expect(
      judgeSimulator(
        sim('Booted'),
        silentRoute,
        read({sim_output_device_uid: SPEAKER}),
        SILENT,
      ).verdict,
    ).toBe('silent from next boot');
    expect(
      judgeSimulator(sim('Shutdown'), speakerRoute, null, SILENT).verdict,
    ).toBe('NOT silent');
    expect(
      judgeSimulator(sim('Shutdown'), {kind: 'absent'}, null, SILENT).verdict,
    ).toBe('never booted');
    expect(
      judgeSimulator(
        sim('Shutdown'),
        {kind: 'unreadable', reason: 'r'},
        null,
        SILENT,
      ).verdict,
    ).toBe('unreadable');
  });

  test('anything but Shutdown is live: Shutting Down with a stale silent copy is not silent', () => {
    expect(
      judgeSimulator(
        sim('Shutting Down'),
        speakerRoute,
        read({sim_output_device_uid: SILENT}),
        SILENT,
      ).verdict,
    ).toBe('NOT silent');
    expect(
      judgeSimulator(sim('Booting'), {kind: 'absent'}, null, SILENT).verdict,
    ).toBe('NOT silent');
  });

  test('a booted simulator whose applied copy cannot be read is unreadable', () => {
    expect(
      judgeSimulator(
        sim('Booted'),
        silentRoute,
        {kind: 'unreadable', reason: 'r'},
        SILENT,
      ).verdict,
    ).toBe('unreadable');
  });

  test('a shut-down simulator’s applied copy is never read (it is stale)', () => {
    const w = world({sims: [shutdownSim()]});
    const applied = appliedFilePath(w.devicesRoot, UDID_A);
    mkdirSync(join(applied, '..'), {recursive: true});
    writeFileSync(applied, 'garbage');
    const audio = readSimulatorAudio(
      w.devicesRoot,
      {...shutdownSim(), runtime: 'iOS-26-5'},
      SILENT,
    );
    expect(audio.applied).toBeNull();
    expect(audio.verdict).toBe('never booted');
  });
});

// ── The silent device (D2) ──────────────────────────────────────────────────────

describe('silentDeviceProblem (D2)', () => {
  test('present with an output stream: no problem', () => {
    expect(silentDeviceProblem(HOST_WITH_BLACKHOLE, SILENT)).toBeNull();
  });

  test('missing, streamless, or an unreadable listing: refused', () => {
    expect(
      silentDeviceProblem(devicesProbe([{uid: SPEAKER}]), SILENT),
    ).toContain('brew install blackhole-2ch');
    expect(
      silentDeviceProblem(HOST_WITH_BLACKHOLE, 'NotARealDevice'),
    ).toContain('SIM_SILENT_OUTPUT_UID names a device that does not exist');
    expect(
      silentDeviceProblem(
        devicesProbe([{outputStreams: 0, uid: SILENT}]),
        SILENT,
      ),
    ).toContain('no output streams');
    expect(
      silentDeviceProblem(
        devicesProbe([{uid: SILENT}], 'probe exited 2'),
        SILENT,
      ),
    ).toContain('could not be confirmed');
  });
});

describe('resolveSilentUid', () => {
  test('BlackHole by default, the variable when set, and an empty one refused', () => {
    expect(resolveSilentUid({})).toEqual({uid: SILENT});
    expect(resolveSilentUid({SIM_SILENT_OUTPUT_UID: 'X'})).toEqual({uid: 'X'});
    expect(resolveSilentUid({SIM_SILENT_OUTPUT_UID: ' '})).toHaveProperty(
      'problem',
    );
  });
});

// ── The route writer (D3, D4, D8) ───────────────────────────────────────────────

describe('writeSilentRoute', () => {
  test('an existing file: only the two output keys change; the undo record holds the whole prior file', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    const prior = {...HOST_DEFAULT_ROUTE, sim_input_device_uid: 'USB Mic'};
    writePlist(file, prior);
    const out = writeSilentRoute(w.ctx, UDID_A, SILENT, 'test');
    expect(out).toEqual({
      after: {
        sim_input_device_uid: 'USB Mic',
        sim_output_device_uid: SILENT,
        useHostDefaultInputDevice: true,
        useHostDefaultOutputDevice: false,
      },
      created: false,
      ok: true,
    });
    const log = readUndoLog(w.stateDir);
    expect(log).toEqual({
      records: [
        {
          by: 'test',
          devicesRoot: w.devicesRoot,
          kind: 'route-change',
          name: 'iPhone A',
          new: {
            sim_output_device_uid: SILENT,
            useHostDefaultOutputDevice: false,
          },
          prior,
          priorFile: 'present',
          routeFile: file,
          time: w.startedAt,
          udid: UDID_A,
        },
      ],
    });
    expect(simctlVerbs(w)).toEqual(['list']);
  });

  test('no file (never booted or erased): a COMPLETE file, input on the host default (D8)', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    const out = writeSilentRoute(w.ctx, UDID_A, SILENT, 'test');
    expect(out.ok).toBe(true);
    expect(plistValues(file)).toEqual({
      sim_input_device_uid: CREATED_INPUT_UID_PLACEHOLDER,
      sim_output_device_uid: SILENT,
      useHostDefaultInputDevice: true,
      useHostDefaultOutputDevice: false,
    });
    const log = readUndoLog(w.stateDir);
    if ('problem' in log) throw new Error(log.problem);
    expect(log.records[0]).toMatchObject({prior: null, priorFile: 'absent'});
  });

  test('…and CoreSimulator keeps that file at the next boot (the fake plays M1b)', () => {
    const w = world({sims: [shutdownSim()]});
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test').ok).toBe(true);
    const sim = w.sims.get(UDID_A);
    if (sim == null) throw new Error('lost the fake simulator');
    w.onBoot(sim);
    expect(
      plistValues(appliedFilePath(w.devicesRoot, UDID_A)).sim_output_device_uid,
    ).toBe(SILENT);
  });

  test('F3: an existing file without input keys is completed, and the undo record names the added keys', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    const twoKey = {
      sim_output_device_uid: SPEAKER,
      useHostDefaultOutputDevice: true,
    };
    writePlist(file, twoKey);
    const out = writeSilentRoute(w.ctx, UDID_A, SILENT, 'test');
    expect(out).toEqual({
      after: {
        sim_input_device_uid: CREATED_INPUT_UID_PLACEHOLDER,
        sim_output_device_uid: SILENT,
        useHostDefaultInputDevice: true,
        useHostDefaultOutputDevice: false,
      },
      created: false,
      ok: true,
    });
    const log = readUndoLog(w.stateDir);
    if ('problem' in log) throw new Error(log.problem);
    expect(log.records[0]).toMatchObject({
      new: {
        sim_input_device_uid: CREATED_INPUT_UID_PLACEHOLDER,
        sim_output_device_uid: SILENT,
        useHostDefaultInputDevice: true,
        useHostDefaultOutputDevice: false,
      },
      prior: twoKey,
      priorFile: 'present',
    });
  });

  test('F3: existing input keys keep their exact values; only an absent one is added', () => {
    const w = world({sims: [shutdownSim(), shutdownSim(UDID_B, 'iPhone B')]});
    const full = routeFilePath(w.devicesRoot, UDID_A);
    writePlist(full, {
      sim_input_device_uid: 'USB Mic',
      sim_output_device_uid: SPEAKER,
      useHostDefaultInputDevice: false,
      useHostDefaultOutputDevice: true,
    });
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test').ok).toBe(true);
    expect(plistValues(full)).toEqual({
      sim_input_device_uid: 'USB Mic',
      sim_output_device_uid: SILENT,
      useHostDefaultInputDevice: false,
      useHostDefaultOutputDevice: false,
    });
    // Only the flag present (false): it stays false, and only the UID is added.
    const partial = routeFilePath(w.devicesRoot, UDID_B);
    writePlist(partial, {
      sim_output_device_uid: SPEAKER,
      useHostDefaultInputDevice: false,
      useHostDefaultOutputDevice: true,
    });
    expect(writeSilentRoute(w.ctx, UDID_B, SILENT, 'test').ok).toBe(true);
    expect(plistValues(partial)).toEqual({
      sim_input_device_uid: CREATED_INPUT_UID_PLACEHOLDER,
      sim_output_device_uid: SILENT,
      useHostDefaultInputDevice: false,
      useHostDefaultOutputDevice: false,
    });
    const log = readUndoLog(w.stateDir);
    if ('problem' in log) throw new Error(log.problem);
    expect(Object.keys(log.records[0]?.new ?? {}).sort()).toEqual([
      'sim_output_device_uid',
      'useHostDefaultOutputDevice',
    ]);
  });

  test('F3 ruling: a file with sim_input_device_uid and no flag gets no input key, and restore puts it back exactly', () => {
    // With useHostDefaultInputDevice true, CoreSimulator replaces the input UID with the
    // host default (home-base-be4eh.1 variant G): adding the flag would move this mic (D3).
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    const prior = {
      sim_input_device_uid: 'SomeMic',
      sim_output_device_uid: SPEAKER,
      useHostDefaultOutputDevice: true,
    };
    writePlist(file, prior);
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test')).toEqual({
      after: {
        sim_input_device_uid: 'SomeMic',
        sim_output_device_uid: SILENT,
        useHostDefaultOutputDevice: false,
      },
      created: false,
      ok: true,
    });
    expect(plistValues(file)).toEqual({
      sim_input_device_uid: 'SomeMic',
      sim_output_device_uid: SILENT,
      useHostDefaultOutputDevice: false,
    });
    const log = readUndoLog(w.stateDir);
    if ('problem' in log) throw new Error(log.problem);
    expect(log.records[0]).toMatchObject({
      new: {sim_output_device_uid: SILENT, useHostDefaultOutputDevice: false},
      prior,
      priorFile: 'present',
    });
    expect(Object.keys(log.records[0]?.new ?? {}).sort()).toEqual([
      'sim_output_device_uid',
      'useHostDefaultOutputDevice',
    ]);
    expect(restore(w.ctx, UDID_A)).toBe(0);
    expect(plistValues(file)).toEqual(prior);
  });

  test('NEGATIVE CONTROL 2: an unreadable route file is refused, with no write and no undo line', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    writeFileSync(file, 'garbage');
    const out = writeSilentRoute(w.ctx, UDID_A, SILENT, 'test');
    expect(out.ok).toBe(false);
    expect(undoLines(w)).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe('garbage');
    expect(out.ok ? '' : out.problem).toContain('cannot be read');
  });

  test('a simulator that is not Shutdown when re-read is refused (D6)', () => {
    for (const state of ['Booted', 'Shutting Down', 'Booting']) {
      const w = world({sims: [{...shutdownSim(), state}]});
      const out = writeSilentRoute(w.ctx, UDID_A, SILENT, 'test');
      expect(out.ok ? '' : out.problem).toContain(`is ${state}`);
      expect(existsSync(routeFilePath(w.devicesRoot, UDID_A))).toBe(false);
      expect(undoLines(w)).toEqual([]);
    }
  });

  test('a simulator simctl does not list, or a failing simctl, is refused', () => {
    const w = world({sims: [shutdownSim()]});
    expect(writeSilentRoute(w.ctx, UDID_B, SILENT, 'test').ok).toBe(false);
    w.ctx.simctl = () => ({
      exitCode: null,
      stderr: '',
      stdout: '',
      timedOut: true,
    });
    const out = writeSilentRoute(w.ctx, UDID_A, SILENT, 'test');
    expect(out.ok ? '' : out.problem).toContain('timed out');
    expect(undoLines(w)).toEqual([]);
  });

  test('no data/var/run directory: refused; that directory is CoreSimulator’s to create', () => {
    const w = world({sims: [shutdownSim()]});
    rmSync(join(w.devicesRoot, UDID_A), {force: true, recursive: true});
    const out = writeSilentRoute(w.ctx, UDID_A, SILENT, 'test');
    expect(out.ok ? '' : out.problem).toContain('does not exist');
    expect(undoLines(w)).toEqual([]);
  });

  test('an undo record that cannot be appended stops the write (D4)', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    writePlist(file, HOST_DEFAULT_ROUTE);
    const before = readFileSync(file);
    mkdirSync(join(w.stateDir, '..'), {recursive: true});
    writeFileSync(w.stateDir, 'a file where the state dir should be');
    const out = writeSilentRoute(w.ctx, UDID_A, SILENT, 'test');
    expect(out.ok ? '' : out.problem).toContain(
      'could not append to the undo record',
    );
    expect(readFileSync(file).equals(before)).toBe(true);
  });
});

describe('readUndoLog / appendUndoRecord', () => {
  test('no file is no records; a line it cannot read is a problem, never skipped', () => {
    const w = world({sims: []});
    expect(readUndoLog(w.stateDir)).toEqual({records: []});
    expect(
      appendUndoRecord(w.stateDir, {
        by: 't',
        devicesRoot: w.devicesRoot,
        kind: 'route-change',
        name: 'n',
        new: {},
        prior: null,
        priorFile: 'absent',
        routeFile: 'f',
        time: 't',
        udid: UDID_A,
      }),
    ).toBeNull();
    writeFileSync(
      undoLogPath(w.stateDir),
      `${readFileSync(undoLogPath(w.stateDir), 'utf8')}{"kind":"route-change"}\n`,
    );
    const log = readUndoLog(w.stateDir);
    expect('problem' in log ? log.problem : '').toContain('line 2');
  });
});

// ── restore (D4) ────────────────────────────────────────────────────────────────

describe('restore', () => {
  test('puts the two prior output keys back, leaves the input keys alone, and records it', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    writePlist(file, HOST_DEFAULT_ROUTE);
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test').ok).toBe(true);
    expect(restore(w.ctx, UDID_A)).toBe(0);
    expect(plistValues(file)).toEqual(HOST_DEFAULT_ROUTE);
    const log = readUndoLog(w.stateDir);
    if ('problem' in log) throw new Error(log.problem);
    expect(log.records.map((r) => r.kind)).toEqual(['route-change', 'restore']);
    expect(log.records[1]).toMatchObject({
      new: {sim_output_device_uid: SPEAKER, useHostDefaultOutputDevice: true},
      priorFile: 'present',
      restores: w.startedAt,
    });
  });

  test('a file this tool created is removed (there was none before)', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test').ok).toBe(true);
    expect(restore(w.ctx, UDID_A)).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(w.devicesRoot, UDID_A, 'data/var/run'))).toBe(true);
  });

  test('a prior file without output keys: they are removed again', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    writePlist(file, {
      sim_input_device_uid: MIC,
      useHostDefaultInputDevice: true,
    });
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test').ok).toBe(true);
    expect(restore(w.ctx, UDID_A)).toBe(0);
    expect(plistValues(file)).toEqual({
      sim_input_device_uid: MIC,
      useHostDefaultInputDevice: true,
    });
  });

  test('F3: a completed file is put back exactly, the added input keys removed again', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    const twoKey = {
      sim_output_device_uid: SPEAKER,
      useHostDefaultOutputDevice: true,
    };
    writePlist(file, twoKey);
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test').ok).toBe(true);
    expect(restore(w.ctx, UDID_A)).toBe(0);
    expect(plistValues(file)).toEqual(twoKey);
  });

  test('a booted simulator is refused, and nothing is recorded or written', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    writePlist(file, HOST_DEFAULT_ROUTE);
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test').ok).toBe(true);
    const written = readFileSync(file);
    const sim = w.sims.get(UDID_A);
    if (sim == null) throw new Error('lost the fake simulator');
    sim.state = 'Booted';
    expect(restore(w.ctx, UDID_A)).toBe(1);
    expect(readFileSync(file).equals(written)).toBe(true);
    expect(undoLines(w)).toHaveLength(1);
    expect(simctlVerbs(w)).not.toContain('shutdown');
  });

  test('an undo record with an unreadable line is refused', () => {
    const w = world({sims: [shutdownSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), HOST_DEFAULT_ROUTE);
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test').ok).toBe(true);
    writeFileSync(
      undoLogPath(w.stateDir),
      `${readFileSync(undoLogPath(w.stateDir), 'utf8')}not json\n`,
    );
    expect(restore(w.ctx, UDID_A)).toBe(1);
    expect(w.logs.join('\n')).toContain('refusing to guess');
  });

  test('no recorded change for that simulator, or for that device set: refused', () => {
    const w = world({sims: [shutdownSim(), shutdownSim(UDID_B, 'iPhone B')]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), HOST_DEFAULT_ROUTE);
    expect(writeSilentRoute(w.ctx, UDID_A, SILENT, 'test').ok).toBe(true);
    expect(restore(w.ctx, UDID_B)).toBe(1);
    expect(
      restore({...w.ctx, devicesRoot: join(w.devicesRoot, 'other')}, UDID_A),
    ).toBe(1);
    expect(w.logs.join('\n')).toContain('no recorded route change');
  });
});

// ── silence (D2, D7) ────────────────────────────────────────────────────────────

describe('silence', () => {
  test('NEGATIVE CONTROL 1: no silent device on the host: refused before anything is read or written', () => {
    const w = world({
      probe: devicesProbe([{defaultOutput: true, uid: SPEAKER}]),
      sims: [bootedSim()],
    });
    const file = routeFilePath(w.devicesRoot, UDID_A);
    writePlist(file, HOST_DEFAULT_ROUTE);
    const before = readFileSync(file);
    const code = silence(w.ctx, UDID_A, {allowReboot: true, silentUid: SILENT});
    // What the guard protects comes first: no simctl call, no undo line, no write.
    expect(w.calls).toEqual([]);
    expect(undoLines(w)).toEqual([]);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(code).toBe(1);
    expect(w.logs.join('\n')).toContain(
      'the host has no audio device with UID',
    );
  });

  test('NEGATIVE CONTROL 3: a booted simulator without --allow-reboot is not shut down', () => {
    const w = world({sims: [bootedSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    writePlist(file, HOST_DEFAULT_ROUTE);
    writePlist(appliedFilePath(w.devicesRoot, UDID_A), {
      sim_output_device_uid: SPEAKER,
    });
    const before = readFileSync(file);
    const code = silence(w.ctx, UDID_A, {
      allowReboot: false,
      silentUid: SILENT,
    });
    // What the guard protects comes first: the fake simctl recorded no shutdown.
    expect(simctlVerbs(w)).not.toContain('shutdown');
    expect(code).toBe(1);
    expect(simctlVerbs(w)).not.toContain('bootstatus');
    expect(w.sims.get(UDID_A)?.state).toBe('Booted');
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(undoLines(w)).toEqual([]);
    expect(w.logs.join('\n')).toContain('Pass --allow-reboot only');
  });

  test('already silent: a no-op that touches nothing', () => {
    const w = world({sims: [bootedSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), {
      ...HOST_DEFAULT_ROUTE,
      sim_output_device_uid: SILENT,
      useHostDefaultOutputDevice: false,
    });
    writePlist(appliedFilePath(w.devicesRoot, UDID_A), {
      sim_output_device_uid: SILENT,
    });
    expect(
      silence(w.ctx, UDID_A, {allowReboot: false, silentUid: SILENT}),
    ).toBe(0);
    expect(simctlVerbs(w)).toEqual(['list']);
    expect(undoLines(w)).toEqual([]);
  });

  test('shut down and not silent: rewritten, and it stays shut down (no boot)', () => {
    const w = world({sims: [shutdownSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), HOST_DEFAULT_ROUTE);
    expect(
      silence(w.ctx, UDID_A, {allowReboot: false, silentUid: SILENT}),
    ).toBe(0);
    expect(simctlVerbs(w)).toEqual(['list', 'list']);
    expect(w.sims.get(UDID_A)?.state).toBe('Shutdown');
    expect(plistValues(routeFilePath(w.devicesRoot, UDID_A))).toMatchObject({
      sim_output_device_uid: SILENT,
      useHostDefaultOutputDevice: false,
    });
    expect(undoLines(w)).toHaveLength(1);
  });

  test('never booted: writes a complete file and stays shut down (D8)', () => {
    const w = world({sims: [shutdownSim()]});
    expect(
      silence(w.ctx, UDID_A, {allowReboot: false, silentUid: SILENT}),
    ).toBe(0);
    expect(simctlVerbs(w)).not.toContain('bootstatus');
    expect(w.logs.join('\n')).toContain('writing a complete one');
  });

  test('booted with --allow-reboot: shut down, rewritten, booted, both files read back', () => {
    const w = world({sims: [bootedSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), HOST_DEFAULT_ROUTE);
    writePlist(appliedFilePath(w.devicesRoot, UDID_A), {
      sim_output_device_uid: SPEAKER,
    });
    expect(silence(w.ctx, UDID_A, {allowReboot: true, silentUid: SILENT})).toBe(
      0,
    );
    expect(simctlVerbs(w)).toEqual(['list', 'shutdown', 'list', 'bootstatus']);
    expect(w.logs.at(-1)).toContain('DONE — rebooted');
    expect(
      plistValues(appliedFilePath(w.devicesRoot, UDID_A)).sim_output_device_uid,
    ).toBe(SILENT);
  });

  test('booted with --allow-reboot, but the boot does not rewrite the applied copy: FAIL', () => {
    const w = world({sims: [bootedSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), HOST_DEFAULT_ROUTE);
    const applied = appliedFilePath(w.devicesRoot, UDID_A);
    writePlist(applied, {sim_output_device_uid: SILENT});
    const anHourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(applied, anHourAgo, anHourAgo);
    w.onBoot = () => {
      // A boot that writes nothing: the old applied copy predates it.
    };
    expect(silence(w.ctx, UDID_A, {allowReboot: true, silentUid: SILENT})).toBe(
      1,
    );
    expect(w.logs.join('\n')).toContain('was not rewritten by this boot');
  });

  test('booted with --allow-reboot, but CoreSimulator falls back to the speakers: FAIL', () => {
    const w = world({sims: [bootedSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), HOST_DEFAULT_ROUTE);
    writePlist(appliedFilePath(w.devicesRoot, UDID_A), {
      sim_output_device_uid: SPEAKER,
    });
    const play = w.onBoot;
    w.onBoot = (sim) => {
      writePlist(routeFilePath(w.devicesRoot, sim.udid), HOST_DEFAULT_ROUTE);
      play(sim);
    };
    expect(silence(w.ctx, UDID_A, {allowReboot: true, silentUid: SILENT})).toBe(
      1,
    );
    expect(w.logs.join('\n')).toContain('is NOT using BlackHole2ch_UID');
  });

  test('Shutting Down, or Booted with no route file: refused, nothing shut down', () => {
    const w = world({sims: [{...shutdownSim(), state: 'Shutting Down'}]});
    expect(silence(w.ctx, UDID_A, {allowReboot: true, silentUid: SILENT})).toBe(
      1,
    );
    const b = world({sims: [bootedSim()]});
    expect(silence(b.ctx, UDID_A, {allowReboot: true, silentUid: SILENT})).toBe(
      1,
    );
    expect([...simctlVerbs(w), ...simctlVerbs(b)]).not.toContain('shutdown');
    expect(b.logs.join('\n')).toContain('Booted with no route file');
  });

  test('F3: a 2-key file that looks silent is not a no-op: silence completes it', () => {
    const w = world({sims: [shutdownSim()]});
    const file = routeFilePath(w.devicesRoot, UDID_A);
    writePlist(file, {
      sim_output_device_uid: SILENT,
      useHostDefaultOutputDevice: false,
    });
    expect(
      silence(w.ctx, UDID_A, {allowReboot: false, silentUid: SILENT}),
    ).toBe(0);
    expect(w.logs.join('\n')).not.toContain('already silent');
    expect(plistValues(file)).toEqual({
      sim_input_device_uid: CREATED_INPUT_UID_PLACEHOLDER,
      sim_output_device_uid: SILENT,
      useHostDefaultInputDevice: true,
      useHostDefaultOutputDevice: false,
    });
    expect(undoLines(w)).toHaveLength(1);
  });

  test('F8: a write that fails after the shutdown says the simulator was left shut down', () => {
    const w = world({sims: [bootedSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), HOST_DEFAULT_ROUTE);
    writePlist(appliedFilePath(w.devicesRoot, UDID_A), {
      sim_output_device_uid: SPEAKER,
    });
    // The undo record cannot be appended, so the write fails after the shutdown.
    mkdirSync(join(w.stateDir, '..'), {recursive: true});
    writeFileSync(w.stateDir, 'a file where the state dir should be');
    expect(silence(w.ctx, UDID_A, {allowReboot: true, silentUid: SILENT})).toBe(
      1,
    );
    expect(simctlVerbs(w)).toEqual(['list', 'shutdown', 'list']);
    expect(w.sims.get(UDID_A)?.state).toBe('Shutdown');
    const failLine = w.logs.find((line) => line.startsWith('FAIL:')) ?? '';
    expect(failLine).toContain('could not append to the undo record');
    expect(failLine).toContain('the simulator was left shut down');
  });

  test('an unreadable route file: refused before any shutdown', () => {
    const w = world({sims: [bootedSim()]});
    writeFileSync(routeFilePath(w.devicesRoot, UDID_A), 'garbage');
    expect(silence(w.ctx, UDID_A, {allowReboot: true, silentUid: SILENT})).toBe(
      1,
    );
    expect(simctlVerbs(w)).not.toContain('shutdown');
    expect(undoLines(w)).toEqual([]);
  });
});

// ── The probe cache (D11), the state dir (D4) and the status report (D10) ───────

describe('probe cache and state dir', () => {
  test('the probe lives in XDG_CACHE_HOME (or ~/.cache), named by its source’s sha256', () => {
    expect(probeCacheDir({HOME: '/h', XDG_CACHE_HOME: '/c'})).toBe(
      '/c/justin-sdk/sim-audio',
    );
    expect(probeCacheDir({HOME: '/h'})).toBe('/h/.cache/justin-sdk/sim-audio');
    const w = world({sims: []});
    const source = join(w.stateDir, '..', 'probe.swift');
    mkdirSync(join(source, '..'), {recursive: true});
    writeFileSync(source, 'print("a")');
    const a = probeBinaryPath('/c', source);
    writeFileSync(source, 'print("b")');
    expect(probeBinaryPath('/c', source)).not.toBe(a);
    expect(a).toMatch(/^\/c\/host-audio-outputs-[0-9a-f]{12}$/);
  });

  test('an existing binary for this source is reused, not recompiled', () => {
    const w = world({sims: []});
    const source = join(w.stateDir, '..', 'probe.swift');
    mkdirSync(join(source, '..'), {recursive: true});
    writeFileSync(source, 'this is not swift, so a compile would fail');
    const cache = join(w.stateDir, '..', 'cache');
    mkdirSync(cache, {recursive: true});
    const binary = probeBinaryPath(cache, source);
    writeFileSync(binary, '', {mode: 0o755});
    expect(ensureProbe(cache, source)).toEqual({binary});
  });

  test('F4: a cached binary that cannot be executed is not reused; the failed rebuild is a problem naming it', () => {
    const w = world({sims: []});
    const source = join(w.stateDir, '..', 'probe.swift');
    mkdirSync(join(source, '..'), {recursive: true});
    writeFileSync(source, 'this is not swift, so a compile would fail');
    const cache = join(w.stateDir, '..', 'cache');
    mkdirSync(cache, {recursive: true});
    const binary = probeBinaryPath(cache, source);
    writeFileSync(binary, '', {mode: 0o644});
    const built = ensureProbe(cache, source);
    expect(built).not.toEqual({binary});
    expect('problem' in built ? built.problem : '').toContain(binary);
  });

  test('F4: a cache dir that cannot be made is a problem with the sandbox hint, never a throw', () => {
    const w = world({sims: []});
    const source = join(w.stateDir, '..', 'probe.swift');
    mkdirSync(join(source, '..'), {recursive: true});
    writeFileSync(source, 'print("a")');
    const blocker = join(w.stateDir, '..', 'not-a-dir');
    writeFileSync(blocker, '');
    const cache = join(blocker, 'cache');
    const built = ensureProbe(cache, source);
    const problem = 'problem' in built ? built.problem : '';
    expect(problem).toContain(probeBinaryPath(cache, source));
    expect(problem).toContain('sandbox OFF');
    const missing = ensureProbe(cache, join(w.stateDir, 'no-such.swift'));
    expect('problem' in missing ? missing.problem : '').toContain(
      'could not read the probe source',
    );
  });

  test('the undo record lives in XDG_STATE_HOME (or ~/.local/state)', () => {
    expect(defaultStateDir({XDG_STATE_HOME: '/s'})).toBe(
      '/s/justin-sdk/sim-audio',
    );
    expect(defaultStateDir({HOME: '/h'})).toBe(
      '/h/.local/state/justin-sdk/sim-audio',
    );
  });
});

describe('statusWith (F3, F6)', () => {
  const SILENT_ROUTE = {
    ...HOST_DEFAULT_ROUTE,
    sim_output_device_uid: SILENT,
    useHostDefaultOutputDevice: false,
  };

  async function status(
    w: World,
    options: {json: boolean; strict: boolean},
    probe: ProbeResult<DeviceRecord> = HOST_WITH_BLACKHOLE,
  ): Promise<{code: number; err: string; out: string}> {
    const out: string[] = [];
    const err: string[] = [];
    const code = await statusWith(
      {
        devicesRoot: w.devicesRoot,
        env: {},
        probeDevices: () => probe,
        simctl: w.ctx.simctl,
        style: PLAIN_STYLE,
        write: (text) => {
          out.push(text);
          return Promise.resolve();
        },
        writeError: (text) => {
          err.push(text);
        },
      },
      options,
    );
    return {code, err: err.join(''), out: out.join('')};
  }

  test('F3: a 2-key route file that names the silent device is NOT silent, and says why', async () => {
    const w = world({sims: [shutdownSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), {
      sim_output_device_uid: SILENT,
      useHostDefaultOutputDevice: false,
    });
    const strict = await status(w, {json: false, strict: true});
    expect(strict.out).toContain('NOT silent');
    expect(strict.out).toContain('has no sim_input_device_uid');
    expect(strict.code).toBe(1);
  });

  test('F6: a missing silent device is said in the header and a warning; --strict exits 1 on it', async () => {
    const w = world({sims: [shutdownSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), SILENT_ROUTE);
    const present = await status(w, {json: false, strict: true});
    expect(present.code).toBe(0);
    expect(present.out).toMatch(/silent device:\s+present/);
    const noBlackHole = devicesProbe([{defaultOutput: true, uid: SPEAKER}]);
    const strict = await status(w, {json: false, strict: true}, noBlackHole);
    expect(strict.code).toBe(1);
    expect(strict.err).toContain('--strict: the silent device is missing');
    expect(strict.out).toContain('MISSING');
    const plain = await status(w, {json: false, strict: false}, noBlackHole);
    expect(plain.code).toBe(0);
    expect(plain.err).toContain('WARNING: the silent device is missing');
    const json = await status(w, {json: true, strict: false}, noBlackHole);
    expect(
      (JSON.parse(json.out) as {silentDevice: {kind: string}}).silentDevice
        .kind,
    ).toBe('missing');
  });

  test('F6: a device listing that cannot be read fails, with or without --strict (rule 7)', async () => {
    const w = world({sims: [shutdownSim()]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), SILENT_ROUTE);
    const broken = devicesProbe([{uid: SILENT}], 'probe exited 2');
    const plain = await status(w, {json: false, strict: false}, broken);
    expect(plain.code).toBe(1);
    expect(plain.err).toContain('the silent device could not be confirmed');
    expect(plain.out).toContain('could not be confirmed');
  });
});

describe('renderStatus', () => {
  test('one block per simulator, worst verdict first, with every field', () => {
    const w = world({sims: [shutdownSim(), shutdownSim(UDID_B, 'iPhone B')]});
    writePlist(routeFilePath(w.devicesRoot, UDID_A), HOST_DEFAULT_ROUTE);
    const records = [...w.sims.values()].map((s) =>
      readSimulatorAudio(w.devicesRoot, {...s, runtime: 'iOS-26-5'}, SILENT),
    );
    const text = renderStatus({
      devicesRoot: w.devicesRoot,
      records,
      silentDevice: {kind: 'present'},
      silentUid: SILENT,
      style: PLAIN_STYLE,
    });
    expect(text).not.toContain('\u001b[');
    expect(text.indexOf('iPhone A')).toBeLessThan(text.indexOf('iPhone B'));
    expect(text).toContain('NOT silent');
    expect(text).toContain('never booted');
    expect(text).toContain(`sim_output_device_uid=${SPEAKER}`);
    expect(text).toContain(
      'not read (shut down: it is stale until the next boot)',
    );
    expect(text).toMatch(/simulators:\s+2/);
  });
});
