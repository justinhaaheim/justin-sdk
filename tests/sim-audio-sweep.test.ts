/**
 * `justin-sdk sim-audio sweep` (bead home-base-be4eh.3; epic design D2, D3, D6, D8, D9,
 * D12, D13): the pure plan, the executor, the state file, the config and its off switch.
 *
 * Every test builds a temp devices root, state dir and config file, and drives a fake
 * simctl that records every call (D5). Nothing here reads or writes the real device set
 * or runs `xcrun simctl`. The plists are real, through the real `plutil` (macOS only).
 *
 * The negative control of AC 1 is marked NEGATIVE CONTROL: a sweep over a set holding
 * Booted, Booting and Shutting Down simulators calls simctl for nothing but `list`.
 *
 * The test marked END TO END (bead home-base-be4eh.8, D9) holds the booted skip: the
 * command without `--write-booted` writes nothing under a Booted simulator that is not
 * silent. Its negative control: make `planSweep`'s `'skip'` branch behave like
 * `'next-boot'`, and that test fails on the Booted simulator's route-file hash.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {PLAIN_STYLE} from '../src/cli-style';
import {type DeviceRecord, type ProbeResult} from '../src/sim-audio/probe';
import {
  type RouteContext,
  undoLogPath,
  writeSilentRoute,
  writeSilentRouteForSweep,
} from '../src/sim-audio/routes';
import {
  appliedFilePath,
  readPlist,
  routeFilePath,
  type Simctl,
  type Simulator,
} from '../src/sim-audio/simulators';
import {
  type BootedPolicy,
  buildExclusions,
  lastSweepPath,
  planSweep,
  readSweepConfig,
  renderSweep,
  sweep,
  SWEEP_ACTION_KINDS,
  sweepCommand,
  type SweepCommandInput,
  sweepExitCode,
  type SweepInput,
} from '../src/sim-audio/sweep';

const SILENT = 'BlackHole2ch_UID';
const SPEAKER = 'BuiltInSpeakerDevice';
const MIC = 'BuiltInMicrophoneDevice';
const RUNTIME_KEY = 'com.apple.CoreSimulator.SimRuntime.iOS-26-5';
const udid = (n: number): string =>
  `${String(n).repeat(8)}-1111-4111-8111-111111111111`.slice(0, 36);
const [A, B, C, D, E] = [1, 2, 3, 4, 5].map(udid) as [
  string,
  string,
  string,
  string,
  string,
];

const SPEAKER_ROUTE = {
  sim_input_device_uid: MIC,
  sim_output_device_uid: SPEAKER,
  useHostDefaultInputDevice: true,
  useHostDefaultOutputDevice: true,
};
const SILENT_ROUTE = {
  ...SPEAKER_ROUTE,
  sim_output_device_uid: SILENT,
  useHostDefaultOutputDevice: false,
};
const applied = (output: string) => ({
  sim_input_device_uid: MIC,
  sim_output_device_uid: output,
  sim_ringer_state: 1,
  sim_volume: 60,
});

function devicesProbe(uids: string[]): ProbeResult<DeviceRecord> {
  return {
    objects: uids.length,
    problem: null,
    records: uids.map((uid, index) => ({
      defaultOutput: index === 0,
      inputStreams: 1,
      kind: 'device',
      name: uid,
      object: index + 1,
      outputStreams: 1,
      runningSomewhere: false,
      uid,
    })),
    unreadable: 0,
    vanished: 0,
  };
}
const HOST_WITH_BLACKHOLE = devicesProbe([SPEAKER, SILENT]);

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root != null) rmSync(root, {force: true, recursive: true});
  }
});

function writePlist(file: string, content: Record<string, unknown>): void {
  mkdirSync(join(file, '..'), {recursive: true});
  const json = `${file}.fixture.json`;
  writeFileSync(json, JSON.stringify(content));
  const p = Bun.spawnSync(['plutil', '-convert', 'binary1', '-o', file, json]);
  rmSync(json);
  if (p.exitCode !== 0) throw new Error(`plutil: ${p.stderr.toString()}`);
}

function values(file: string): Record<string, unknown> | null {
  const read = readPlist(file);
  return read.kind === 'read' ? read.values : null;
}

interface FakeSim {
  applied?: Record<string, unknown>;
  name: string;
  route?: Record<string, unknown> | 'garbage';
  state: string;
  udid: string;
}

interface World {
  /** Run before each simctl answer: lets a test change a state under the sweep. */
  beforeList: (count: number) => void;
  calls: string[][];
  configFile: string;
  ctx: RouteContext;
  devicesRoot: string;
  probeCalls: () => number;
  sims: Map<string, FakeSim>;
  stateDir: string;
}

function world(options: {
  probe?: ProbeResult<DeviceRecord>;
  sims: FakeSim[];
}): World {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sim-audio-sweep-')));
  roots.push(root);
  const devicesRoot = join(root, 'Devices');
  const stateDir = join(root, 'state', 'justin-sdk', 'sim-audio');
  const sims = new Map(options.sims.map((s) => [s.udid, {...s}]));
  for (const sim of sims.values()) {
    mkdirSync(join(devicesRoot, sim.udid, 'data/var/run'), {recursive: true});
    writeFileSync(
      join(devicesRoot, sim.udid, 'data/var/run/memory_warning_simulation'),
      '',
    );
    const file = routeFilePath(devicesRoot, sim.udid);
    if (sim.route === 'garbage') writeFileSync(file, 'garbage');
    else if (sim.route != null) writePlist(file, sim.route);
    if (sim.applied != null) {
      writePlist(appliedFilePath(devicesRoot, sim.udid), sim.applied);
    }
  }
  const calls: string[][] = [];
  let probeCalls = 0;
  let lists = 0;
  const w: World = {
    beforeList: () => undefined,
    calls,
    configFile: join(root, 'config', 'justin-sdk', 'sim-audio.json'),
    ctx: {
      devicesRoot,
      log: () => undefined,
      now: () => new Date('2026-11-28T12:00:00Z'),
      probeDevices: () => {
        probeCalls += 1;
        return options.probe ?? HOST_WITH_BLACKHOLE;
      },
      simctl: ((args) => {
        calls.push([...args]);
        if (args[0] === 'list') {
          lists += 1;
          w.beforeList(lists);
          return {
            exitCode: 0,
            stderr: '',
            stdout: JSON.stringify({
              devices: {
                [RUNTIME_KEY]: [...sims.values()].map((s) => ({
                  name: s.name,
                  state: s.state,
                  udid: s.udid,
                })),
              },
            }),
            timedOut: false,
          };
        }
        // Anything but `list` is a call the sweep must never make; it is recorded above.
        return {
          exitCode: 1,
          stderr: `fake simctl: no ${args[0]}`,
          stdout: '',
          timedOut: false,
        };
      }) as Simctl,
      stateDir,
    },
    devicesRoot,
    probeCalls: () => probeCalls,
    sims,
    stateDir,
  };
  return w;
}

function sha(file: string): string | null {
  if (!existsSync(file)) return null;
  return new Bun.CryptoHasher('sha256')
    .update(readFileSync(file))
    .digest('hex');
}

/** Every file under the devices root that a sweep could write, with its hash. */
function routeHashes(w: World): Record<string, string | null> {
  return Object.fromEntries(
    [...w.sims.keys()].flatMap((u) => [
      [`${u} route`, sha(routeFilePath(w.devicesRoot, u))],
      [`${u} applied`, sha(appliedFilePath(w.devicesRoot, u))],
    ]),
  );
}

function undoLines(w: World): string[] {
  const file = undoLogPath(w.stateDir);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '');
}

const NO_EXCLUSIONS = buildExclusions({config: [], flag: []});

/** `booted` is named at every call, as it is everywhere below the command (D9). */
function run(
  w: World,
  booted: BootedPolicy,
  dryRun = false,
  exclude: string[] = [],
) {
  return sweep(w.ctx, {
    booted,
    dryRun,
    exclusions: buildExclusions({config: [], flag: exclude}),
    silentUid: SILENT,
    trigger: 'manual',
  });
}

function resultOf(report: ReturnType<typeof run>, u: string) {
  const outcome = report.outcomes.find((o) => o.action.simulator.udid === u);
  if (outcome == null) throw new Error(`no outcome for ${u}`);
  return outcome;
}

// ── planSweep: pure ─────────────────────────────────────────────────────────────

describe('planSweep (D6, D8, D9)', () => {
  const sim = (state: string, u = A): Simulator => ({
    name: `sim ${u.slice(0, 1)}`,
    runtime: 'iOS-26-5',
    state,
    udid: u,
  });
  const read = (v: Record<string, unknown>) =>
    ({kind: 'read', mtimeMs: 0, values: v}) as const;
  const absent = {kind: 'absent'} as const;
  const unreadable = {kind: 'unreadable', reason: 'bad plist'} as const;
  const plan = (
    input: SweepInput,
    booted: BootedPolicy,
    exclusions = NO_EXCLUSIONS,
  ) => planSweep({booted, exclusions, records: [input], silentUid: SILENT})[0];
  const POLICIES: readonly BootedPolicy[] = ['skip', 'next-boot'];

  test('the action type has no shutdown, boot or erase member (D6)', () => {
    expect([...SWEEP_ACTION_KINDS].sort()).toEqual([
      'already-silent',
      'create-route',
      'excluded',
      'refused',
      'silent-from-next-boot',
      'write-route',
      'write-route-next-boot',
    ]);
    for (const kind of SWEEP_ACTION_KINDS) {
      // No verb that acts on a simulator's power state or data.
      expect(kind).not.toMatch(/^(shutdown|boot|erase|reboot|delete)/i);
    }
  });

  test('Shutdown, under either policy: no route file is create-route, a speaker route is write-route, a silent one already-silent', () => {
    for (const booted of POLICIES) {
      expect(
        plan(
          {applied: null, route: absent, simulator: sim('Shutdown')},
          booted,
        ),
      ).toMatchObject({expectedState: 'Shutdown', kind: 'create-route'});
      expect(
        plan(
          {
            applied: null,
            route: read(SPEAKER_ROUTE),
            simulator: sim('Shutdown'),
          },
          booted,
        ),
      ).toMatchObject({expectedState: 'Shutdown', kind: 'write-route'});
      expect(
        plan(
          {
            applied: null,
            route: read(SILENT_ROUTE),
            simulator: sim('Shutdown'),
          },
          booted,
        )?.kind,
      ).toBe('already-silent');
    }
  });

  test("Booted with 'skip' (the default, D9): not silent is left for the next run, not a failure, and the reason says it is routed once shut down", () => {
    for (const record of [
      {applied: read(applied(SPEAKER)), route: read(SPEAKER_ROUTE)},
      // Booted on the silent device now, but its next boot follows a speaker route.
      {applied: read(applied(SILENT)), route: read(SPEAKER_ROUTE)},
    ]) {
      const action = plan({...record, simulator: sim('Booted')}, 'skip');
      expect(action).toMatchObject({failure: false, kind: 'refused'});
      expect(action).not.toHaveProperty('expectedState');
      expect(action?.reason).toContain('it is Booted');
      expect(action?.reason).toContain('left for the next run');
      expect(action?.reason).toContain('routed once it is shut down');
    }
    // Silent route file and applied copy: already silent, as before.
    expect(
      plan(
        {
          applied: read(applied(SILENT)),
          route: read(SILENT_ROUTE),
          simulator: sim('Booted'),
        },
        'skip',
      )?.kind,
    ).toBe('already-silent');
    // Silent route file, stale applied copy: silent from its next boot, as before.
    expect(
      plan(
        {
          applied: read(applied(SPEAKER)),
          route: read(SILENT_ROUTE),
          simulator: sim('Booted'),
        },
        'skip',
      )?.kind,
    ).toBe('silent-from-next-boot');
  });

  test("'skip' over the existing set (Booted, Booting, Shutting Down, Shutdown): no write for any simulator that is not exactly Shutdown", () => {
    const records: SweepInput[] = [
      {
        applied: read(applied(SPEAKER)),
        route: read(SPEAKER_ROUTE),
        simulator: sim('Booted', A),
      },
      {
        applied: read(applied(SILENT)),
        route: read(SPEAKER_ROUTE),
        simulator: sim('Booted', B),
      },
      {
        applied: read(applied(SPEAKER)),
        route: read(SPEAKER_ROUTE),
        simulator: sim('Booting', C),
      },
      {
        applied: read(applied(SPEAKER)),
        route: read(SPEAKER_ROUTE),
        simulator: sim('Shutting Down', D),
      },
      {
        applied: null,
        route: read(SPEAKER_ROUTE),
        simulator: sim('Shutdown', E),
      },
    ];
    const actions = planSweep({
      booted: 'skip',
      exclusions: NO_EXCLUSIONS,
      records,
      silentUid: SILENT,
    });
    const writes = actions.filter(
      (a) =>
        a.kind === 'create-route' ||
        a.kind === 'write-route' ||
        a.kind === 'write-route-next-boot',
    );
    expect(writes.map((a) => a.simulator.udid)).toEqual([E]);
    expect(actions.map((a) => a.kind)).toEqual([
      'refused',
      'refused',
      'refused',
      'refused',
      'write-route',
    ]);
    expect(actions.every((a) => a.kind !== 'refused' || !a.failure)).toBeTrue();
  });

  test("Booted with 'next-boot' (--write-booted): a speaker route is write-route-next-boot, as before; silent route and copy already-silent; silent route only silent-from-next-boot", () => {
    expect(
      plan(
        {
          applied: read(applied(SPEAKER)),
          route: read(SPEAKER_ROUTE),
          simulator: sim('Booted'),
        },
        'next-boot',
      ),
    ).toMatchObject({expectedState: 'Booted', kind: 'write-route-next-boot'});
    expect(
      plan(
        {
          applied: read(applied(SILENT)),
          route: read(SILENT_ROUTE),
          simulator: sim('Booted'),
        },
        'next-boot',
      )?.kind,
    ).toBe('already-silent');
    expect(
      plan(
        {
          applied: read(applied(SPEAKER)),
          route: read(SILENT_ROUTE),
          simulator: sim('Booted'),
        },
        'next-boot',
      )?.kind,
    ).toBe('silent-from-next-boot');
    // Booted on the silent device now, but its next boot follows a speaker route.
    expect(
      plan(
        {
          applied: read(applied(SILENT)),
          route: read(SPEAKER_ROUTE),
          simulator: sim('Booted'),
        },
        'next-boot',
      )?.kind,
    ).toBe('write-route-next-boot');
  });

  test('Booting, Shutting Down and a Booted simulator with no route file are left for the next run, not failures, under either policy', () => {
    for (const booted of POLICIES) {
      for (const state of ['Booting', 'Shutting Down', 'Creating']) {
        expect(
          plan(
            {
              applied: read(applied(SPEAKER)),
              route: read(SPEAKER_ROUTE),
              simulator: sim(state),
            },
            booted,
          ),
        ).toMatchObject({failure: false, kind: 'refused'});
      }
      expect(
        plan(
          {applied: absent, route: absent, simulator: sim('Booted')},
          booted,
        ),
      ).toMatchObject({failure: false, kind: 'refused'});
    }
  });

  test('an unreadable route file or applied copy is refused as a failure (rule 7), under either policy', () => {
    for (const booted of POLICIES) {
      expect(
        plan(
          {applied: null, route: unreadable, simulator: sim('Shutdown')},
          booted,
        ),
      ).toMatchObject({failure: true, kind: 'refused'});
      expect(
        plan(
          {
            applied: unreadable,
            route: read(SILENT_ROUTE),
            simulator: sim('Booted'),
          },
          booted,
        ),
      ).toMatchObject({failure: true, kind: 'refused'});
    }
  });

  test('an exclusion wins over every other verdict, matched case-insensitively (D13)', () => {
    const exclusions = buildExclusions({
      config: [A.toLowerCase()],
      flag: [B],
    });
    expect(
      plan(
        {applied: null, route: unreadable, simulator: sim('Shutdown', A)},
        'skip',
        exclusions,
      ),
    ).toMatchObject({kind: 'excluded', source: 'config'});
    expect(
      plan(
        {applied: null, route: absent, simulator: sim('Booting', B)},
        'skip',
        exclusions,
      ),
    ).toMatchObject({kind: 'excluded', source: 'flag'});
  });
});

// ── The executor ────────────────────────────────────────────────────────────────

describe('sweep: the executor', () => {
  test('NEGATIVE CONTROL: a sweep over Booted, Booting and Shutting Down simulators calls simctl for nothing but list', () => {
    const w = world({
      sims: [
        {
          applied: applied(SPEAKER),
          name: 'booted',
          route: SPEAKER_ROUTE,
          state: 'Booted',
          udid: A,
        },
        {name: 'booting', route: SPEAKER_ROUTE, state: 'Booting', udid: B},
        {
          name: 'shutting down',
          route: SPEAKER_ROUTE,
          state: 'Shutting Down',
          udid: C,
        },
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: D},
        {name: 'new', state: 'Shutdown', udid: E},
      ],
    });
    const before = routeHashes(w);
    // 'next-boot', the policy that writes under the Booted simulator: the riskier path.
    const report = run(w, 'next-boot');
    // The protected property first: no shutdown, boot, erase, or any other verb.
    expect(w.calls.map((c) => c[0])).toEqual(w.calls.map(() => 'list'));
    expect(w.calls.length).toBeGreaterThan(0);
    // Nothing changed state, and the live simulators kept their files and states.
    expect([...w.sims.values()].map((s) => s.state)).toEqual([
      'Booted',
      'Booting',
      'Shutting Down',
      'Shutdown',
      'Shutdown',
    ]);
    const after = routeHashes(w);
    expect(after[`${B} route`]).toBe(before[`${B} route`]);
    expect(after[`${C} route`]).toBe(before[`${C} route`]);
    expect(after[`${A} applied`]).toBe(before[`${A} applied`]);
    expect(resultOf(report, A).result).toBe('silent from next boot');
    expect(resultOf(report, B).result).toBe('left for the next run');
    expect(resultOf(report, C).result).toBe('left for the next run');
    expect(resultOf(report, D).result).toBe('silent');
    expect(resultOf(report, E).result).toBe('silent');
    expect(sweepExitCode(report)).toBe(0);
  });

  test("a Booted simulator with 'next-boot' (--write-booted): only its route file changes, the undo line holds the whole prior file, and it is silent from next boot (D9)", () => {
    const w = world({
      sims: [
        {
          applied: applied(SPEAKER),
          name: 'booted',
          route: SPEAKER_ROUTE,
          state: 'Booted',
          udid: A,
        },
      ],
    });
    const appliedBefore = sha(appliedFilePath(w.devicesRoot, A));
    const report = run(w, 'next-boot');
    expect(values(routeFilePath(w.devicesRoot, A))).toEqual(SILENT_ROUTE);
    expect(sha(appliedFilePath(w.devicesRoot, A))).toBe(appliedBefore);
    const lines = undoLines(w).map((l) => JSON.parse(l) as unknown);
    expect(lines).toEqual([
      expect.objectContaining({
        by: 'sweep',
        kind: 'route-change',
        prior: SPEAKER_ROUTE,
        priorFile: 'present',
        udid: A,
      }),
    ]);
    expect(resultOf(report, A)).toMatchObject({
      done: 'route file written',
      result: 'silent from next boot',
    });
  });

  test('a never-booted simulator gets the complete 4-key route file and no boot (D3, D8)', () => {
    const w = world({sims: [{name: 'new', state: 'Shutdown', udid: A}]});
    const report = run(w, 'skip');
    expect(values(routeFilePath(w.devicesRoot, A))).toEqual({
      sim_input_device_uid: MIC,
      sim_output_device_uid: SILENT,
      useHostDefaultInputDevice: true,
      useHostDefaultOutputDevice: false,
    });
    expect(resultOf(report, A).done).toBe('route file created');
    expect(JSON.parse(undoLines(w)[0] ?? '{}')).toMatchObject({
      prior: null,
      priorFile: 'absent',
    });
  });

  test('F3: a 2-key silent-looking route file is written, completed with the input keys, and then reads silent', () => {
    // CoreSimulator throws away a file without sim_input_device_uid at boot (M1 D, E).
    const twoKey = {
      sim_output_device_uid: SILENT,
      useHostDefaultOutputDevice: false,
    };
    const w = world({
      sims: [{name: 'two keys', route: twoKey, state: 'Shutdown', udid: A}],
    });
    const plan = run(w, 'skip', true);
    expect(resultOf(plan, A).action.kind).toBe('write-route');
    const report = run(w, 'skip');
    expect(resultOf(report, A)).toMatchObject({
      done: 'route file written',
      problem: null,
      result: 'silent',
    });
    expect(values(routeFilePath(w.devicesRoot, A))).toEqual({
      sim_input_device_uid: MIC,
      sim_output_device_uid: SILENT,
      useHostDefaultInputDevice: true,
      useHostDefaultOutputDevice: false,
    });
    expect(JSON.parse(undoLines(w)[0] ?? '{}')).toMatchObject({
      new: {
        sim_input_device_uid: MIC,
        useHostDefaultInputDevice: true,
      },
      prior: twoKey,
      priorFile: 'present',
    });
    expect(resultOf(run(w, 'skip'), A).action.kind).toBe('already-silent');
  });

  test('F3 ruling: a route file with sim_input_device_uid and no flag keeps exactly its input keys', () => {
    // With useHostDefaultInputDevice true, CoreSimulator replaces the input UID with the
    // host default (home-base-be4eh.1 variant G): adding the flag would move this mic (D3).
    const prior = {
      sim_input_device_uid: 'SomeMic',
      sim_output_device_uid: SPEAKER,
      useHostDefaultOutputDevice: true,
    };
    const w = world({
      sims: [{name: 'pinned mic', route: prior, state: 'Shutdown', udid: A}],
    });
    const report = run(w, 'skip');
    expect(resultOf(report, A)).toMatchObject({
      done: 'route file written',
      problem: null,
      result: 'silent',
    });
    expect(values(routeFilePath(w.devicesRoot, A))).toEqual({
      sim_input_device_uid: 'SomeMic',
      sim_output_device_uid: SILENT,
      useHostDefaultOutputDevice: false,
    });
    expect(JSON.parse(undoLines(w)[0] ?? '{}')).toMatchObject({
      new: {sim_output_device_uid: SILENT, useHostDefaultOutputDevice: false},
      prior,
      priorFile: 'present',
    });
  });

  test('a second sweep reports already silent and writes nothing new', () => {
    const w = world({
      sims: [
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: A},
        {name: 'new', state: 'Shutdown', udid: B},
      ],
    });
    run(w, 'skip');
    const hashes = routeHashes(w);
    expect(undoLines(w)).toHaveLength(2);
    const second = run(w, 'skip');
    expect(undoLines(w)).toHaveLength(2);
    expect(routeHashes(w)).toEqual(hashes);
    expect(second.outcomes.map((o) => o.action.kind)).toEqual([
      'already-silent',
      'already-silent',
    ]);
  });

  test('--dry-run writes nothing: no route file, no undo line, no state file', () => {
    const w = world({
      sims: [
        {
          applied: applied(SPEAKER),
          name: 'booted',
          route: SPEAKER_ROUTE,
          state: 'Booted',
          udid: A,
        },
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: B},
        {name: 'new', state: 'Shutdown', udid: C},
      ],
    });
    const before = routeHashes(w);
    // 'next-boot', so the dry run plans a write under the Booted simulator too.
    const report = run(w, 'next-boot', true);
    expect(routeHashes(w)).toEqual(before);
    expect(existsSync(undoLogPath(w.stateDir))).toBe(false);
    expect(existsSync(lastSweepPath(w.stateDir))).toBe(false);
    expect(existsSync(w.stateDir)).toBe(false);
    expect(report.outcomes.map((o) => o.result)).toEqual([
      'would write',
      'would write',
      'would write',
    ]);
    expect(w.calls).toEqual([['list', 'devices', '--json']]);
    expect(renderSweep(report, PLAIN_STYLE)).toContain(
      'DRY RUN, nothing written',
    );
  });

  test('a missing silent device refuses the whole run: no simctl call, no write, no undo line (D2)', () => {
    const w = world({
      probe: devicesProbe([SPEAKER]),
      sims: [
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: A},
      ],
    });
    const before = routeHashes(w);
    const report = run(w, 'skip');
    expect(routeHashes(w)).toEqual(before);
    expect(undoLines(w)).toEqual([]);
    expect(w.calls).toEqual([]);
    expect(report.problem).toContain(
      'no audio device with UID BlackHole2ch_UID',
    );
    expect(sweepExitCode(report)).toBe(1);
    // The failed run is still recorded, so the state file never shows a stale success.
    expect(
      JSON.parse(readFileSync(lastSweepPath(w.stateDir), 'utf8')),
    ).toMatchObject({exitCode: 1, problem: report.problem});
  });

  test('a simulator that changed state under the sweep is refused, written nowhere, and fails the run', () => {
    const w = world({
      sims: [
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: A},
      ],
    });
    // The plan's list sees Shutdown; by the writer's fresh check it is Booting.
    w.beforeList = (count) => {
      const sim = w.sims.get(A);
      if (count === 2 && sim != null) sim.state = 'Booting';
    };
    const before = routeHashes(w);
    const report = run(w, 'skip');
    expect(routeHashes(w)).toEqual(before);
    expect(undoLines(w)).toEqual([]);
    expect(resultOf(report, A).result).toBe('FAILED');
    expect(resultOf(report, A).problem).toContain(
      'changed state under the sweep',
    );
    expect(sweepExitCode(report)).toBe(1);
  });

  test('an unreadable route file fails the run and is not written', () => {
    const w = world({
      sims: [{name: 'bad', route: 'garbage', state: 'Shutdown', udid: A}],
    });
    const report = run(w, 'skip');
    expect(readFileSync(routeFilePath(w.devicesRoot, A), 'utf8')).toBe(
      'garbage',
    );
    expect(undoLines(w)).toEqual([]);
    expect(resultOf(report, A).result).toBe('could not check');
    expect(sweepExitCode(report)).toBe(1);
  });

  test('the state file holds the time, the counts and every simulator outcome', () => {
    const w = world({
      sims: [
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: A},
        {name: 'booting', route: SPEAKER_ROUTE, state: 'Booting', udid: B},
        {name: 'mine', route: SPEAKER_ROUTE, state: 'Shutdown', udid: C},
      ],
    });
    run(w, 'skip', false, [C]);
    const doc = JSON.parse(
      readFileSync(lastSweepPath(w.stateDir), 'utf8'),
    ) as Record<string, unknown>;
    expect(doc).toMatchObject({
      counts: {
        FAILED: 0,
        'could not check': 0,
        excluded: 1,
        'left for the next run': 1,
        silent: 1,
      },
      dryRun: false,
      exitCode: 0,
      time: '2026-11-28T12:00:00.000Z',
    });
    expect(doc.simulators).toEqual([
      expect.objectContaining({
        action: 'write-route',
        result: 'silent',
        udid: A,
      }),
      expect.objectContaining({
        action: 'refused',
        result: 'left for the next run',
        udid: B,
      }),
      expect.objectContaining({
        action: 'excluded',
        result: 'excluded',
        udid: C,
      }),
    ]);
    expect(values(routeFilePath(w.devicesRoot, C))).toEqual(SPEAKER_ROUTE);
  });
});

describe('the writers (D7, D9)', () => {
  test('writeSilentRoute, the silence and restore path, still refuses a Booted simulator', () => {
    const w = world({
      sims: [
        {
          applied: applied(SPEAKER),
          name: 'booted',
          route: SPEAKER_ROUTE,
          state: 'Booted',
          udid: A,
        },
      ],
    });
    expect(writeSilentRoute(w.ctx, A, SILENT, 'silence')).toMatchObject({
      ok: false,
    });
    expect(values(routeFilePath(w.devicesRoot, A))).toEqual(SPEAKER_ROUTE);
  });

  test('the sweep writer never creates a route file for a Booted simulator', () => {
    const w = world({sims: [{name: 'booted', state: 'Booted', udid: A}]});
    const outcome = writeSilentRouteForSweep(w.ctx, A, SILENT, 'Booted');
    expect(outcome).toMatchObject({ok: false});
    expect(existsSync(routeFilePath(w.devicesRoot, A))).toBe(false);
    expect(undoLines(w)).toEqual([]);
  });
});

// ── Config and the command (D12, D13) ───────────────────────────────────────────

describe('the config file and sweepCommand', () => {
  function command(w: World, overrides: Partial<SweepCommandInput> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const input: SweepCommandInput = {
      configFile: w.configFile,
      ctx: w.ctx,
      dryRun: false,
      exclude: [],
      json: false,
      scheduled: true,
      silentUid: SILENT,
      style: PLAIN_STYLE,
      write: (text) => {
        out.push(text);
      },
      writeBooted: false,
      writeError: (text) => {
        err.push(text);
      },
      ...overrides,
    };
    return {err, out, run: () => sweepCommand(input)};
  }
  function writeConfig(w: World, text: string): void {
    mkdirSync(join(w.configFile, '..'), {recursive: true});
    writeFileSync(w.configFile, text);
  }

  test('a missing config file is on, with no exclusions', () => {
    expect(readSweepConfig('/nonexistent/sim-audio.json')).toEqual({
      config: {exclude: [], sweep: true},
      found: false,
    });
  });

  /** A Booted, not-silent simulator (A), a shut-down speaker one (B), and a Booted one silent from its next boot (C). */
  function bootedWorld(): World {
    return world({
      sims: [
        {
          applied: applied(SPEAKER),
          name: 'booted, another session',
          route: SPEAKER_ROUTE,
          state: 'Booted',
          udid: A,
        },
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: B},
        {
          applied: applied(SPEAKER),
          name: 'booted, routed already',
          route: SILENT_ROUTE,
          state: 'Booted',
          udid: C,
        },
      ],
    });
  }
  const undoUdids = (w: World): unknown[] =>
    undoLines(w).map((line) => (JSON.parse(line) as {udid: unknown}).udid);

  test('END TO END (D9): the sweep, scheduled or by hand without --write-booted, writes nothing under a Booted simulator that is not silent', async () => {
    for (const scheduled of [true, false]) {
      const w = bootedWorld();
      const before = routeHashes(w);
      const c = command(w, {scheduled});
      expect(await c.run()).toBe(0);
      const after = routeHashes(w);
      // The protected property: the Booted simulator's files are byte-identical,
      // and no undo line names it.
      expect(after[`${A} route`]).toBe(before[`${A} route`]);
      expect(after[`${A} applied`]).toBe(before[`${A} applied`]);
      expect(after[`${C} route`]).toBe(before[`${C} route`]);
      expect(undoUdids(w)).toEqual([B]);
      // The sweep did run: the shut-down simulator was written.
      expect(values(routeFilePath(w.devicesRoot, B))).toEqual(SILENT_ROUTE);
      expect(w.calls.map((call) => call[0])).toEqual(w.calls.map(() => 'list'));
      const doc = JSON.parse(
        readFileSync(lastSweepPath(w.stateDir), 'utf8'),
      ) as {simulators: unknown; trigger: unknown};
      expect(doc.trigger).toBe(scheduled ? 'scheduled' : 'manual');
      expect(doc.simulators).toEqual([
        expect.objectContaining({
          action: 'refused',
          result: 'left for the next run',
          udid: A,
        }),
        expect.objectContaining({
          action: 'write-route',
          result: 'silent',
          udid: B,
        }),
        expect.objectContaining({
          action: 'silent-from-next-boot',
          result: 'silent from next boot',
          udid: C,
        }),
      ]);
      expect(c.err).toEqual([]);
    }
  });

  test('--write-booted by hand writes the Booted simulator for its next boot, as before (D9)', async () => {
    const w = bootedWorld();
    const appliedBefore = sha(appliedFilePath(w.devicesRoot, A));
    const c = command(w, {scheduled: false, writeBooted: true});
    expect(await c.run()).toBe(0);
    expect(values(routeFilePath(w.devicesRoot, A))).toEqual(SILENT_ROUTE);
    expect(sha(appliedFilePath(w.devicesRoot, A))).toBe(appliedBefore);
    expect(undoUdids(w)).toEqual([A, B]);
    const doc = JSON.parse(readFileSync(lastSweepPath(w.stateDir), 'utf8')) as {
      simulators: Record<string, unknown>[];
    };
    expect(doc.simulators[0]).toMatchObject({
      action: 'write-route-next-boot',
      result: 'silent from next boot',
      udid: A,
    });
  });

  test('--scheduled --write-booted is refused with exit 2 and a one-line reason, before anything is read', async () => {
    for (const dryRun of [false, true]) {
      const w = bootedWorld();
      // An unparseable config: had it been read, the exit would be 1, not 2.
      writeConfig(w, 'not json');
      const before = routeHashes(w);
      const c = command(w, {dryRun, scheduled: true, writeBooted: true});
      expect(await c.run()).toBe(2);
      const err = c.err.join('');
      expect(err).toContain('--write-booted');
      expect(err.trimEnd().split('\n')).toHaveLength(1);
      expect(c.out).toEqual([]);
      expect(w.probeCalls()).toBe(0);
      expect(w.calls).toEqual([]);
      expect(routeHashes(w)).toEqual(before);
      expect(existsSync(w.stateDir)).toBe(false);
    }
  });

  test('{"sweep": false}: a --scheduled run reads nothing, writes nothing, says so and exits 0', async () => {
    const w = world({
      sims: [
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: A},
      ],
    });
    writeConfig(w, '{"sweep": false}');
    const before = routeHashes(w);
    const c = command(w);
    expect(await c.run()).toBe(0);
    expect(c.out.join('')).toContain('the scheduled sweep is off');
    expect(w.probeCalls()).toBe(0);
    expect(w.calls).toEqual([]);
    expect(routeHashes(w)).toEqual(before);
    expect(existsSync(w.stateDir)).toBe(false);
  });

  test('{"sweep": false} does not stop a run by hand, and the exclude list is honoured', async () => {
    const w = world({
      sims: [
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: A},
        {name: 'mine', route: SPEAKER_ROUTE, state: 'Shutdown', udid: B},
      ],
    });
    writeConfig(w, JSON.stringify({exclude: [B], sweep: false}));
    const c = command(w, {scheduled: false});
    expect(await c.run()).toBe(0);
    expect(values(routeFilePath(w.devicesRoot, A))).toEqual(SILENT_ROUTE);
    expect(values(routeFilePath(w.devicesRoot, B))).toEqual(SPEAKER_ROUTE);
  });

  test('an unparseable config is a failure, never "on": nothing is read or written', async () => {
    for (const text of [
      'not json',
      '{"sweeps": false}',
      '{"sweep": "no"}',
      '{"exclude": ["not-a-udid"]}',
    ]) {
      const w = world({
        sims: [
          {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: A},
        ],
      });
      writeConfig(w, text);
      const c = command(w);
      expect(await c.run()).toBe(1);
      expect(c.err.join('')).toContain('FAIL');
      expect(w.probeCalls()).toBe(0);
      expect(w.calls).toEqual([]);
      expect(values(routeFilePath(w.devicesRoot, A))).toEqual(SPEAKER_ROUTE);
    }
  });

  test('--exclude must name a UDID', async () => {
    const w = world({sims: []});
    const c = command(w, {exclude: ['iPhone 17']});
    expect(await c.run()).toBe(1);
    expect(w.probeCalls()).toBe(0);
  });

  test('--json prints the state file document', async () => {
    const w = world({
      sims: [
        {name: 'shut down', route: SPEAKER_ROUTE, state: 'Shutdown', udid: A},
      ],
    });
    const c = command(w, {dryRun: true, json: true});
    expect(await c.run()).toBe(0);
    expect(JSON.parse(c.out.join(''))).toMatchObject({
      dryRun: true,
      simulators: [expect.objectContaining({result: 'would write', udid: A})],
      undoRecord: null,
    });
  });

  test('the report keeps "silent" apart from "could not check"', () => {
    const w = world({
      sims: [
        {name: 'good', route: SILENT_ROUTE, state: 'Shutdown', udid: A},
        {name: 'bad', route: 'garbage', state: 'Shutdown', udid: B},
      ],
    });
    const text = renderSweep(run(w, 'skip'), PLAIN_STYLE);
    expect(text).toMatch(/silent:\s+1/);
    expect(text).toMatch(/could not check:\s+1/);
  });
});

// ── silence --input and the sweep (home-base-be4eh.12 I6) ───────────────────────

describe('the sweep and routes whose input is on the silent device (home-base-be4eh.12 I6)', () => {
  /** A route as `silence --input` leaves it: output AND input on the silent device. */
  const INPUT_SILENT_ROUTE = {
    sim_input_device_uid: SILENT,
    sim_output_device_uid: SILENT,
    useHostDefaultInputDevice: false,
    useHostDefaultOutputDevice: false,
  };

  test('AC 6: a route with input on the silent UID is already silent to the plan and left untouched by the executor, under either policy', () => {
    const w = world({
      sims: [
        {
          name: 'recording, shut down',
          route: INPUT_SILENT_ROUTE,
          state: 'Shutdown',
          udid: A,
        },
        {
          applied: {...applied(SILENT), sim_input_device_uid: SILENT},
          name: 'recording, booted',
          route: INPUT_SILENT_ROUTE,
          state: 'Booted',
          udid: B,
        },
      ],
    });
    const hashes = routeHashes(w);
    for (const policy of ['skip', 'next-boot'] as const) {
      const report = run(w, policy);
      expect(report.outcomes.map((o) => o.action.kind)).toEqual([
        'already-silent',
        'already-silent',
      ]);
    }
    expect(routeHashes(w)).toEqual(hashes);
    expect(undoLines(w)).toEqual([]);
    expect(values(routeFilePath(w.devicesRoot, A))).toEqual(INPUT_SILENT_ROUTE);
  });

  test('AC 6: the sweep never writes an input key: a speaker route keeps its microphone, and one with input on the silent UID keeps that', () => {
    const w = world({
      sims: [
        {name: 'microphone', route: SPEAKER_ROUTE, state: 'Shutdown', udid: A},
        {
          name: 'input already silent',
          route: {
            ...INPUT_SILENT_ROUTE,
            sim_output_device_uid: SPEAKER,
            useHostDefaultOutputDevice: true,
          },
          state: 'Shutdown',
          udid: B,
        },
      ],
    });
    run(w, 'skip');
    expect(values(routeFilePath(w.devicesRoot, A))).toEqual(SILENT_ROUTE);
    expect(values(routeFilePath(w.devicesRoot, B))).toEqual(INPUT_SILENT_ROUTE);
    for (const line of undoLines(w)) {
      expect(
        Object.keys((JSON.parse(line) as {new: object}).new).sort(),
      ).toEqual(['sim_output_device_uid', 'useHostDefaultOutputDevice']);
    }
    expect(undoLines(w)).toHaveLength(2);
  });
});
