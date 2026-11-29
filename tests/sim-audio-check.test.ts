/**
 * The pure half of `justin-sdk sim-audio check` (epic home-base-be4eh D10): which
 * simulator an outputting process belongs to, and whether it fails the check.
 *
 * The first seven describe blocks are nature-sounds' 31 tests from
 * `scripts/sim-audio.test.ts` (beads nature-sounds-mh1c and aqg1), ported with only
 * their imports changed: the functions now live in `src/sim-audio/`, and the probe's
 * process schema is the shipped `processRecordSchema` rather than a test-local copy.
 * The blocks after them cover what is new here: the bare `check` that judges every
 * simulator (D10), and the PASS line shapes nature-sounds' sampler parses.
 *
 * Nothing here runs the probe, reads a route file or calls simctl.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  attributeProcess,
  formatCheckLine,
  judgeCheck,
  judgeProcess,
  judgeUnreadable,
  passLine,
  type ProcessTable,
  unreadableProperties,
} from '../src/sim-audio/check';
import {
  parseProbeOutput,
  type ProbeResult,
  type ProcessRecord,
  processRecordSchema,
} from '../src/sim-audio/probe';
import {checkWith, pinnedDeviceProblem} from '../src/sim-audio/run';
import {appliedIsSilent, routeIsSilent} from '../src/sim-audio/simulators';

const ROOT = '/Users/x/Library/Developer/CoreSimulator/Devices';
const PINNED = 'A1470CC5-ED2E-410B-B49F-52A6E4C5E6AE';
const OTHER = 'A58B4F75-9068-45A3-B8E3-D319248D181A';
const SILENT = 'BlackHole2ch_UID';
const SPEAKER = 'AppleUSBAudioEngine:bestechnic:EDIFIER M60:20160406.1:1';

const table: ProcessTable = new Map([
  [
    100,
    {
      command: `launchd_sim ${ROOT}/${PINNED}/data/var/run/launchd_bootstrap.plist`,
      ppid: 1,
    },
  ],
  [
    200,
    {
      command: `launchd_sim ${ROOT}/${OTHER}/data/var/run/launchd_bootstrap.plist`,
      ppid: 1,
    },
  ],
  [
    101,
    {
      command:
        '/Library/Developer/CoreSimulator/Volumes/iOS/RuntimeRoot/SpringBoard',
      ppid: 100,
    },
  ],
  [
    201,
    {
      command:
        '/Library/Developer/CoreSimulator/Volumes/iOS/RuntimeRoot/SpringBoard',
      ppid: 200,
    },
  ],
  [300, {command: '/Applications/Music.app/Contents/MacOS/Music', ppid: 1}],
  [
    400,
    {
      command:
        '/Library/Developer/CoreSimulator/Volumes/iOS/RuntimeRoot/orphan',
      ppid: 1,
    },
  ],
]);

function record(
  pid: number,
  path: string,
  devices: (string | null)[] | null,
): ProcessRecord {
  return {
    kind: 'process',
    object: pid,
    outputDevices: devices,
    path,
    pid,
    runningOutput: true,
  };
}

describe('attributeProcess', () => {
  test('an app under <Devices>/<UDID>/ belongs to that simulator, by path', () => {
    expect(
      attributeProcess(
        999,
        `${ROOT}/${PINNED}/data/Containers/Bundle/Application/X/App.app/App`,
        table,
        ROOT,
      ),
    ).toEqual({kind: 'simulator', udid: PINNED, via: 'path'});
  });

  test('a runtime process is attributed through its launchd_sim ancestor', () => {
    const runtime =
      '/Library/Developer/CoreSimulator/Volumes/iOS/RuntimeRoot/SpringBoard';
    expect(attributeProcess(101, runtime, table, ROOT)).toEqual({
      kind: 'simulator',
      udid: PINNED,
      via: 'launchd_sim',
    });
    expect(attributeProcess(201, runtime, table, ROOT)).toEqual({
      kind: 'simulator',
      udid: OTHER,
      via: 'launchd_sim',
    });
  });

  test('a runtime process with no launchd_sim ancestor is UNATTRIBUTED, never host', () => {
    expect(
      attributeProcess(
        400,
        '/Library/Developer/CoreSimulator/Volumes/iOS/RuntimeRoot/orphan',
        table,
        ROOT,
      ).kind,
    ).toBe('unattributed-simulator');
  });

  test('an unreadable pid or path is UNATTRIBUTED, never host', () => {
    expect(attributeProcess(null, null, table, ROOT).kind).toBe(
      'unattributed-simulator',
    );
    expect(attributeProcess(12345, null, table, ROOT).kind).toBe(
      'unattributed-simulator',
    );
  });

  test('a Mac app is host', () => {
    expect(
      attributeProcess(
        300,
        '/Applications/Music.app/Contents/MacOS/Music',
        table,
        ROOT,
      ),
    ).toEqual({kind: 'host'});
  });
});

// ── F2 (home-base-be4eh.9): a simulator outside the default device set is never host ──
const CLONE = 'C10E0000-0000-4000-8000-00000000C10E';
const CLONE_ROOT = '/Users/x/Library/Developer/XCTestDevices';
const CLONE_APP = `${CLONE_ROOT}/${CLONE}/data/Containers/Bundle/Application/X/App.app/App`;
const PREVIEW_APP = `/Users/x/Library/Developer/Xcode/UserData/Previews/Simulator Devices/${OTHER}/data/Containers/Bundle/Application/Y/App.app/App`;
const CLONE_TABLE: ProcessTable = new Map([
  ...table,
  [
    500,
    {
      command: `launchd_sim ${CLONE_ROOT}/${CLONE}/data/var/run/launchd_bootstrap.plist`,
      ppid: 1,
    },
  ],
  [501, {command: CLONE_APP, ppid: 500}],
  [600, {command: PREVIEW_APP, ppid: 1}],
]);

describe('F2: simulators in another device set (an xcodebuild test clone, a Previews device)', () => {
  test('an app whose launchd_sim runs a device outside the devices root is UNATTRIBUTED, never host', () => {
    const attribution = attributeProcess(501, CLONE_APP, CLONE_TABLE, ROOT);
    expect(attribution.kind).toBe('unattributed-simulator');
    expect(
      attribution.kind === 'unattributed-simulator' ? attribution.reason : '',
    ).toContain('launchd_sim ancestor (pid 500)');
  });

  test('an app in a <UDID>/data/Containers/ dir outside the devices root is UNATTRIBUTED, never host', () => {
    const attribution = attributeProcess(600, PREVIEW_APP, CLONE_TABLE, ROOT);
    expect(attribution.kind).toBe('unattributed-simulator');
    expect(
      attribution.kind === 'unattributed-simulator' ? attribution.reason : '',
    ).toContain('data container');
  });

  test('both FAIL a bare check and a pinned check, even outputting to the silent device', () => {
    const probe: ProbeResult<ProcessRecord> = {
      objects: 2,
      problem: null,
      records: [
        record(501, CLONE_APP, [SPEAKER]),
        record(600, PREVIEW_APP, [SILENT]),
      ],
      unreadable: 0,
      vanished: 0,
    };
    for (const pinnedUdid of [null, PINNED]) {
      const result = judgeCheck({
        devicesRoot: ROOT,
        pinnedUdid,
        probe,
        silentUid: SILENT,
        table: CLONE_TABLE,
      });
      expect(result.problems).toHaveLength(2);
      expect(result.problems.join('\n')).toContain('pid 501');
      expect(result.problems.join('\n')).toContain('pid 600');
    }
  });

  test('a simulator in the devices root is still attributed as before', () => {
    expect(
      attributeProcess(
        201,
        '/Library/Developer/CoreSimulator/Volumes/iOS/RuntimeRoot/SpringBoard',
        CLONE_TABLE,
        ROOT,
      ),
    ).toEqual({kind: 'simulator', udid: OTHER, via: 'launchd_sim'});
  });
});

describe('judgeProcess', () => {
  const pinnedApp = {kind: 'simulator', udid: PINNED, via: 'path'} as const;

  test('the pinned simulator outputting only to the silent UID passes', () => {
    expect(
      judgeProcess(record(1, 'p', [SILENT]), pinnedApp, PINNED, SILENT),
    ).toBeNull();
  });

  test('the pinned simulator outputting to a speaker FAILS, naming the device', () => {
    expect(
      judgeProcess(
        record(1, 'p', [SILENT, SPEAKER]),
        pinnedApp,
        PINNED,
        SILENT,
      ),
    ).toContain(SPEAKER);
  });

  test('the pinned simulator with unreadable devices FAILS', () => {
    expect(
      judgeProcess(record(1, 'p', null), pinnedApp, PINNED, SILENT),
    ).not.toBeNull();
    expect(
      judgeProcess(record(1, 'p', [null]), pinnedApp, PINNED, SILENT),
    ).not.toBeNull();
  });

  test('UDID case does not let the pinned simulator slip through', () => {
    const lower = {
      kind: 'simulator',
      udid: PINNED.toLowerCase(),
      via: 'launchd_sim',
    } as const;
    expect(
      judgeProcess(record(1, 'p', [SPEAKER]), lower, PINNED, SILENT),
    ).not.toBeNull();
  });

  test('another simulator or a host app on a speaker is reported, not failed', () => {
    const other = {kind: 'simulator', udid: OTHER, via: 'path'} as const;
    expect(
      judgeProcess(record(1, 'p', [SPEAKER]), other, PINNED, SILENT),
    ).toBeNull();
    expect(
      judgeProcess(record(1, 'p', [SPEAKER]), {kind: 'host'}, PINNED, SILENT),
    ).toBeNull();
  });

  test('an unattributed simulator process FAILS', () => {
    expect(
      judgeProcess(
        record(1, 'p', [SILENT]),
        {kind: 'unattributed-simulator', reason: 'x'},
        PINNED,
        SILENT,
      ),
    ).not.toBeNull();
  });
});

// ── Bead aqg1: an unreadable property on SOMEONE ELSE'S process ─────────────────
//
// RECORDED 2026-09-26 ~10:55 PDT on this Mac: `tmp/host-audio-outputs processes`, verbatim,
// exit 3. audio-journal-1's Detox app (simulator A58B4F75, pid 11130) was running output
// with an unreadable device list; that one null failed this repo's gate on every sample.
// The ps rows below are the same moment's parent chains (`ps -o pid=,ppid=,command=`).
const REAL_ROOT = '/Users/jhaa/Library/Developer/CoreSimulator/Devices';
const REAL_PINNED = 'A1470CC5-ED2E-410B-B49F-52A6E4C5E6AE';
const RECORDED_STDOUT = [
  '{"kind":"process","object":194,"outputDevices":["BuiltInSpeakerDevice"],"path":"\\/Library\\/Developer\\/CoreSimulator\\/Volumes\\/iOS_23C54\\/Library\\/Developer\\/CoreSimulator\\/Profiles\\/Runtimes\\/iOS 26.2.simruntime\\/Contents\\/Resources\\/RuntimeRoot\\/System\\/Library\\/Frameworks\\/AudioToolbox.framework\\/systemsoundserver-simd","pid":13965,"runningOutput":true}',
  '{"kind":"process","object":195,"outputDevices":["BlackHole2ch_UID"],"path":"\\/Library\\/Developer\\/CoreSimulator\\/Volumes\\/iOS_23F77\\/Library\\/Developer\\/CoreSimulator\\/Profiles\\/Runtimes\\/iOS 26.5.simruntime\\/Contents\\/Resources\\/RuntimeRoot\\/System\\/Library\\/Frameworks\\/AudioToolbox.framework\\/systemsoundserver-simd","pid":86890,"runningOutput":true}',
  '{"kind":"process","object":196,"outputDevices":["BuiltInSpeakerDevice"],"path":"\\/Library\\/Developer\\/CoreSimulator\\/Volumes\\/iOS_23C54\\/Library\\/Developer\\/CoreSimulator\\/Profiles\\/Runtimes\\/iOS 26.2.simruntime\\/Contents\\/Resources\\/RuntimeRoot\\/System\\/Library\\/Frameworks\\/AudioToolbox.framework\\/systemsoundserver-simd","pid":36636,"runningOutput":true}',
  '{"kind":"process","object":198,"outputDevices":null,"path":"\\/Users\\/jhaa\\/Library\\/Developer\\/CoreSimulator\\/Devices\\/A58B4F75-9068-45A3-B8E3-D319248D181A\\/data\\/Containers\\/Bundle\\/Application\\/4CA9C264-5392-437D-AC2F-F4390A3EEA99\\/AudioJournalDevTest.app\\/AudioJournalDevTest","pid":11130,"runningOutput":true}',
  '{"kind":"summary","mode":"processes","objects":32,"runningOutput":4,"unknown":1,"vanished":0}',
].join('\n');
const SIMD_22 =
  '/Library/Developer/CoreSimulator/Volumes/iOS_23C54/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 26.2.simruntime/Contents/Resources/RuntimeRoot/System/Library/Frameworks/AudioToolbox.framework/systemsoundserver-simd';
const SIMD_25 =
  '/Library/Developer/CoreSimulator/Volumes/iOS_23F77/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 26.5.simruntime/Contents/Resources/RuntimeRoot/System/Library/Frameworks/AudioToolbox.framework/systemsoundserver-simd';
const AUDIO_JOURNAL_APP = `${REAL_ROOT}/A58B4F75-9068-45A3-B8E3-D319248D181A/data/Containers/Bundle/Application/4CA9C264-5392-437D-AC2F-F4390A3EEA99/AudioJournalDevTest.app/AudioJournalDevTest`;
const RECORDED_TABLE: ProcessTable = new Map([
  [13965, {command: SIMD_22, ppid: 83812}],
  [
    83812,
    {
      command: `launchd_sim ${REAL_ROOT}/6FA8119E-0FBB-41B0-9C8A-BEE82AE1DF98/data/var/run/launchd_bootstrap.plist`,
      ppid: 1,
    },
  ],
  [86890, {command: SIMD_25, ppid: 44005}],
  [
    44005,
    {
      command: `launchd_sim ${REAL_ROOT}/${REAL_PINNED}/data/var/run/launchd_bootstrap.plist`,
      ppid: 1,
    },
  ],
  [36636, {command: SIMD_22, ppid: 29687}],
  [
    29687,
    {
      command: `launchd_sim ${REAL_ROOT}/A58B4F75-9068-45A3-B8E3-D319248D181A/data/var/run/launchd_bootstrap.plist`,
      ppid: 1,
    },
  ],
  [
    11130,
    {
      command: `${AUDIO_JOURNAL_APP} --args -detoxServer ws://localhost:54669 -d`,
      ppid: 29687,
    },
  ],
]);

function parse(
  stdout: string,
  exitCode: number | null,
  stderr = '',
): ProbeResult<ProcessRecord> {
  return parseProbeOutput({exitCode, stderr, stdout}, processRecordSchema);
}

/** The recorded run with one record replaced, and the summary's `unknown` set to match. */
function recordedWith(
  pid: number,
  change: Partial<ProcessRecord>,
): ProbeResult<ProcessRecord> {
  const base = parse(RECORDED_STDOUT, 3);
  const records = base.records.map((r) =>
    r.pid === pid ? {...r, ...change} : r,
  );
  const unreadable = records.reduce(
    (sum, r) => sum + unreadableProperties(r).length,
    0,
  );
  return {...base, records, unreadable};
}

function verdict(
  probe: ProbeResult<ProcessRecord>,
  processTable: ProcessTable | null = RECORDED_TABLE,
): ReturnType<typeof judgeCheck> {
  return judgeCheck({
    devicesRoot: REAL_ROOT,
    pinnedUdid: REAL_PINNED,
    probe,
    silentUid: SILENT,
    table: processTable,
  });
}

describe('parseProbeOutput (aqg1)', () => {
  test('the recorded exit-3 run: no problem, 1 unreadable left to the caller', () => {
    const probe = parse(RECORDED_STDOUT, 3);
    expect(probe.problem).toBeNull();
    expect(probe.unreadable).toBe(1);
    expect(probe.objects).toBe(32);
    expect(probe.records.map((r) => r.pid)).toEqual([
      13965, 86890, 36636, 11130,
    ]);
  });

  test('exit 3 with nothing counted unreadable is a broken run', () => {
    const clean = RECORDED_STDOUT.replace('"unknown":1', '"unknown":0');
    expect(parse(clean, 3).problem).toContain('probe exited 3');
  });

  test('exit 0 with something counted unreadable is a broken run', () => {
    expect(parse(RECORDED_STDOUT, 0).problem).toContain('probe exited 0');
  });

  test('a crash (no summary, another exit code) is a broken run', () => {
    const truncated = RECORDED_STDOUT.split('\n').slice(0, 2).join('\n');
    const probe = parse(truncated, 2, 'could not read the process list');
    expect(probe.problem).toContain('probe exited 2');
    expect(probe.problem).toContain('no summary');
    expect(probe.unreadable).toBeNull();
    expect(parse(truncated, null).problem).toContain('on a signal');
  });

  test('an unparseable line is a broken run, even with the right exit code', () => {
    expect(parse(`not json\n${RECORDED_STDOUT}`, 3).problem).toContain(
      'unparseable',
    );
  });
});

describe('judgeCheck: a null on ANOTHER simulator or the host is reported, not failed (aqg1 AC 1)', () => {
  test('the recorded run PASSES, pinned simulator silent', () => {
    const v = verdict(parse(RECORDED_STDOUT, 3));
    expect(v.problems).toEqual([]);
    expect(v.pinned).toBe(1);
    expect(v.reportedUnreadable).toBe(1);
  });

  test('…and still SHOWS the property as unreadable, with the process path', () => {
    const v = verdict(parse(RECORDED_STDOUT, 3));
    const line = v.lines.find((l) => l.record.pid === 11130);
    expect(line?.failure).toBeNull();
    expect(line?.unreadable).toEqual(['outputDevices']);
    const printed = line == null ? '' : formatCheckLine(line, REAL_PINNED);
    expect(printed).toContain('OTHER-SIM A58B4F75');
    expect(printed).toContain('-> <unreadable>');
    expect(printed).toContain('unreadable: outputDevices');
    expect(printed).toContain(AUDIO_JOURNAL_APP);
    expect(printed).not.toContain('FAIL');
  });

  test('a host process (a Mac app with a process-table row) with a null passes', () => {
    const withMusic: ProcessTable = new Map(RECORDED_TABLE);
    withMusic.set(300, {
      command: '/Applications/Music.app/Contents/MacOS/Music',
      ppid: 1,
    });
    const music: ProcessRecord = {
      kind: 'process',
      object: 300,
      outputDevices: [null],
      path: '/Applications/Music.app/Contents/MacOS/Music',
      pid: 300,
      runningOutput: null,
    };
    const base = parse(RECORDED_STDOUT, 3);
    const v = verdict(
      {...base, records: [...base.records, music], unreadable: 3},
      withMusic,
    );
    expect(v.problems).toEqual([]);
    expect(v.lines.at(-1)?.attribution).toEqual({kind: 'host'});
  });
});

describe('judgeCheck: a null on the PINNED simulator or an unattributable process FAILS (aqg1 AC 2)', () => {
  test('the recorded null moved onto the pinned simulator FAILS', () => {
    const v = verdict(recordedWith(86890, {outputDevices: null}));
    expect(v.problems.join('\n')).toContain('pid 86890');
  });

  test('a pinned process with only runningOutput unreadable (devices silent) FAILS', () => {
    // judgeProcess alone passes this one: it only reads the device list.
    const probe = recordedWith(86890, {runningOutput: null});
    const pinnedRecord = probe.records.find((r) => r.pid === 86890);
    if (pinnedRecord == null) throw new Error('fixture lost pid 86890');
    expect(
      judgeProcess(
        pinnedRecord,
        {kind: 'simulator', udid: REAL_PINNED, via: 'launchd_sim'},
        REAL_PINNED,
        SILENT,
      ),
    ).toBeNull();
    const v = verdict(probe);
    expect(v.problems.join('\n')).toContain(
      'pid 86890: its runningOutput could not be read, on a process of the pinned simulator',
    );
  });

  test('a null on another simulator’s app with NO process-table row FAILS', () => {
    const without11130: ProcessTable = new Map(RECORDED_TABLE);
    without11130.delete(11130);
    const v = verdict(parse(RECORDED_STDOUT, 3), without11130);
    expect(v.problems.join('\n')).toContain(
      'pid 11130: its outputDevices could not be read, and it has no process-table row',
    );
  });

  test('a process with unreadable pid and path FAILS', () => {
    const v = verdict(recordedWith(11130, {path: null, pid: null}));
    expect(v.problems.join('\n')).toContain(
      'pid <unreadable>: could not tell which simulator it belongs to',
    );
  });

  test('judgeUnreadable alone fails an unattributed process with a null', () => {
    expect(
      judgeUnreadable(
        record(999, 'p', null),
        {kind: 'unattributed-simulator', reason: 'x'},
        PINNED,
        table,
      ),
    ).toContain('cannot be attributed');
  });

  test('an unreadable process table FAILS', () => {
    const v = verdict(parse(RECORDED_STDOUT, 3), null);
    expect(v.problems).toContain('the process table (ps) could not be read');
    expect(v.problems.join('\n')).toContain('pid 11130');
  });

  test('a null the summary counted but no record carries FAILS', () => {
    const counted2 = RECORDED_STDOUT.replace('"unknown":1', '"unknown":2');
    const v = verdict(parse(counted2, 3));
    expect(v.problems.join('\n')).toContain('cannot be tied to any process');
  });

  test('a broken probe run FAILS even when every record is fine', () => {
    const v = verdict(parse(RECORDED_STDOUT, 2));
    expect(v.problems.join('\n')).toContain('CoreAudio probe: probe exited 2');
  });
});

describe('judgeUnreadable', () => {
  const other = {kind: 'simulator', udid: OTHER, via: 'path'} as const;

  test('no null, no verdict', () => {
    expect(
      judgeUnreadable(record(999, 'p', [SPEAKER]), other, PINNED, new Map()),
    ).toBeNull();
  });

  test('names every null, including a single unreadable device', () => {
    expect(
      unreadableProperties({
        kind: 'process',
        object: 1,
        outputDevices: [SILENT, null],
        path: null,
        pid: 1,
        runningOutput: null,
      }),
    ).toEqual(['runningOutput', 'path', 'outputDevices[1]']);
  });
});

describe('route predicates', () => {
  test('the route file is silent only with the silent UID AND useHostDefaultOutputDevice=false AND an input UID (F3)', () => {
    expect(
      routeIsSilent(
        {
          sim_input_device_uid: 'BuiltInMicrophoneDevice',
          sim_output_device_uid: SILENT,
          useHostDefaultOutputDevice: false,
        },
        SILENT,
      ),
    ).toBe(true);
    // F3: CoreSimulator throws away a file without sim_input_device_uid at boot.
    expect(
      routeIsSilent(
        {sim_output_device_uid: SILENT, useHostDefaultOutputDevice: false},
        SILENT,
      ),
    ).toBe(false);
    expect(
      routeIsSilent(
        {
          sim_input_device_uid: 'BuiltInMicrophoneDevice',
          sim_output_device_uid: SILENT,
          useHostDefaultOutputDevice: true,
        },
        SILENT,
      ),
    ).toBe(false);
    expect(routeIsSilent({sim_output_device_uid: SILENT}, SILENT)).toBe(false);
    expect(
      routeIsSilent(
        {sim_output_device_uid: SPEAKER, useHostDefaultOutputDevice: false},
        SILENT,
      ),
    ).toBe(false);
    expect(routeIsSilent(null, SILENT)).toBe(false);
  });

  test('the applied copy is silent only with the silent UID', () => {
    expect(appliedIsSilent({sim_output_device_uid: SILENT}, SILENT)).toBe(true);
    expect(appliedIsSilent({sim_output_device_uid: SPEAKER}, SILENT)).toBe(
      false,
    );
    expect(appliedIsSilent(null, SILENT)).toBe(false);
  });
});

// ── New in the SDK: the bare `check`, every simulator in scope (D10) ────────────

function bareVerdict(
  probe: ProbeResult<ProcessRecord>,
  processTable: ProcessTable | null = RECORDED_TABLE,
): ReturnType<typeof judgeCheck> {
  return judgeCheck({
    devicesRoot: REAL_ROOT,
    pinnedUdid: null,
    probe,
    silentUid: SILENT,
    table: processTable,
  });
}

describe('judgeCheck with no pinned simulator (D10)', () => {
  test('the recorded run FAILS on every simulator not on the silent UID, and on the simulator null', () => {
    const v = bareVerdict(parse(RECORDED_STDOUT, 3));
    const problems = v.problems.join('\n');
    expect(problems).toContain(
      'pid 13965: simulator 6FA8119E-0FBB-41B0-9C8A-BEE82AE1DF98 is outputting to BuiltInSpeakerDevice',
    );
    expect(problems).toContain(
      'pid 36636: simulator A58B4F75-9068-45A3-B8E3-D319248D181A is outputting to BuiltInSpeakerDevice',
    );
    expect(problems).toContain(
      'pid 11130: its output devices could not be read',
    );
    expect(problems).not.toContain('pid 86890');
    expect(v.problems).toHaveLength(3);
    expect(v.pinned).toBe(4);
    expect(v.reportedUnreadable).toBe(0);
  });

  test('every simulator on the silent UID PASSES, and the PASS line names them all', () => {
    const silentOnly = parse(RECORDED_STDOUT, 3).records.filter(
      (r) => r.pid === 86890,
    );
    const v = bareVerdict({
      objects: 32,
      problem: null,
      records: silentOnly,
      unreadable: 0,
      vanished: 0,
    });
    expect(v.problems).toEqual([]);
    expect(passLine(v, null, SILENT)).toBe(
      'PASS — 1 simulator process running output, all to BlackHole2ch_UID',
    );
  });

  test('a host app on a speaker, with a null, is reported and never fails', () => {
    const withMusic: ProcessTable = new Map(RECORDED_TABLE);
    withMusic.set(300, {
      command: '/Applications/Music.app/Contents/MacOS/Music',
      ppid: 1,
    });
    const music: ProcessRecord = {
      kind: 'process',
      object: 300,
      outputDevices: [SPEAKER, null],
      path: '/Applications/Music.app/Contents/MacOS/Music',
      pid: 300,
      runningOutput: true,
    };
    const v = bareVerdict(
      {objects: 1, problem: null, records: [music], unreadable: 1, vanished: 0},
      withMusic,
    );
    expect(v.problems).toEqual([]);
    expect(v.pinned).toBe(0);
    expect(v.reportedUnreadable).toBe(1);
    const line = v.lines[0];
    if (line == null) throw new Error('no line for the host process');
    expect(formatCheckLine(line, null)).toContain('HOST  pid=300');
    expect(passLine(v, null, SILENT)).toBe(
      'PASS — no simulator process is running output',
    );
  });

  test('an unattributed simulator process FAILS here too', () => {
    const orphan = record(
      400,
      '/Library/Developer/CoreSimulator/Volumes/iOS/RuntimeRoot/orphan',
      [SILENT],
    );
    const v = judgeCheck({
      devicesRoot: ROOT,
      pinnedUdid: null,
      probe: {
        objects: 1,
        problem: null,
        records: [orphan],
        unreadable: 0,
        vanished: 0,
      },
      silentUid: SILENT,
      table,
    });
    expect(v.problems.join('\n')).toContain(
      'pid 400: could not tell which simulator it belongs to',
    );
  });

  test('a simulator process prints as SIM <first 8 of its UDID>, silent', () => {
    const v = bareVerdict(parse(RECORDED_STDOUT, 3));
    const line = v.lines.find((l) => l.record.pid === 86890);
    if (line == null) throw new Error('no line for pid 86890');
    expect(formatCheckLine(line, null)).toStartWith(
      '  SIM A1470CC5  pid=86890  -> BlackHole2ch_UID  [silent]  ',
    );
  });
});

// The two pinned PASS shapes are parsed by nature-sounds `scripts/sim-audio-sampler.ts`
// (`parseCheckPass`). Its literal and its regex are copied here verbatim: if either test
// fails, the sampler no longer recognises a passing check.
const SAMPLER_ZERO_LITERAL =
  'PASS — no process of the pinned simulator is running output';
const SAMPLER_COUNT_PATTERN =
  /PASS — (\d+) pinned-simulator process(?:es)? running output, all to /;

describe('the pinned PASS lines keep the shapes nature-sounds’ sampler parses', () => {
  const empty: ProbeResult<ProcessRecord> = {
    objects: 0,
    problem: null,
    records: [],
    unreadable: 0,
    vanished: 0,
  };

  test('no pinned process running output', () => {
    const line = passLine(verdict(empty), REAL_PINNED, SILENT);
    expect(line).toBe(SAMPLER_ZERO_LITERAL);
  });

  test('one and several pinned processes running output', () => {
    const one = passLine(
      verdict(parse(RECORDED_STDOUT, 3)),
      REAL_PINNED,
      SILENT,
    );
    expect(one).toBe(
      'PASS — 1 pinned-simulator process running output, all to BlackHole2ch_UID',
    );
    expect(SAMPLER_COUNT_PATTERN.exec(one)?.[1]).toBe('1');
    const twoRecords = parse(RECORDED_STDOUT, 3).records.filter(
      (r) => r.pid === 86890,
    );
    const twoProbe: ProbeResult<ProcessRecord> = {
      ...empty,
      records: [
        ...twoRecords,
        ...twoRecords.map((r) => ({...r, object: 999, pid: 86891})),
      ],
    };
    const tableWithSecond: ProcessTable = new Map(RECORDED_TABLE);
    tableWithSecond.set(86891, {command: SIMD_25, ppid: 44005});
    const two = passLine(
      verdict(twoProbe, tableWithSecond),
      REAL_PINNED,
      SILENT,
    );
    expect(two).toBe(
      'PASS — 2 pinned-simulator processes running output, all to BlackHole2ch_UID',
    );
    expect(SAMPLER_COUNT_PATTERN.exec(two)?.[1]).toBe('2');
  });

  test('the bare check’s PASS lines are NOT read as a pinned PASS', () => {
    const bare = passLine(bareVerdict(empty), null, SILENT);
    expect(bare.includes(SAMPLER_ZERO_LITERAL)).toBe(false);
    expect(SAMPLER_COUNT_PATTERN.test(bare)).toBe(false);
  });
});

// ── checkWith: the command, with its inputs injected (F1, F5; home-base-be4eh.9) ─────

const tempRoots: string[] = [];
afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root != null) rmSync(root, {force: true, recursive: true});
  }
});

/** A temp devices root holding PINNED and OTHER, and launchd_sim rows naming them. */
function checkWorld(probeRecords: ProcessRecord[]): {
  logs: string[];
  probeCalls: () => number;
  run: (env: Record<string, string>, udid: string | null) => number;
} {
  const devicesRoot = join(
    realpathSync(mkdtempSync(join(tmpdir(), 'sim-audio-check-'))),
    'Devices',
  );
  tempRoots.push(join(devicesRoot, '..'));
  for (const udid of [PINNED, OTHER]) {
    mkdirSync(join(devicesRoot, udid, 'data/var/run'), {recursive: true});
  }
  const rows: ProcessTable = new Map([
    [
      100,
      {
        command: `launchd_sim ${devicesRoot}/${PINNED}/data/var/run/launchd_bootstrap.plist`,
        ppid: 1,
      },
    ],
    [
      200,
      {
        command: `launchd_sim ${devicesRoot}/${OTHER}/data/var/run/launchd_bootstrap.plist`,
        ppid: 1,
      },
    ],
    [201, {command: 'SpringBoard', ppid: 200}],
  ]);
  const logs: string[] = [];
  let probeCalls = 0;
  return {
    logs,
    probeCalls: () => probeCalls,
    run: (env, udid) =>
      checkWith(
        {
          devicesRoot,
          env,
          log: (line) => logs.push(line),
          probeProcesses: () => {
            probeCalls += 1;
            return {
              objects: probeRecords.length,
              problem: null,
              records: probeRecords,
              unreadable: 0,
              vanished: 0,
            };
          },
          readTable: () => rows,
        },
        {udid},
      ),
  };
}

const RUNTIME_SPRINGBOARD =
  '/Library/Developer/CoreSimulator/Volumes/iOS/RuntimeRoot/SpringBoard';

describe('F1: a bare check judges every simulator, whatever PRIMARY_SIMULATOR_ID says', () => {
  test('with PRIMARY_SIMULATOR_ID set, another simulator on the speakers still FAILS a bare check', () => {
    const w = checkWorld([record(201, RUNTIME_SPRINGBOARD, [SPEAKER])]);
    expect(w.run({PRIMARY_SIMULATOR_ID: PINNED}, null)).toBe(1);
    expect(w.logs[0]).toContain('check — every simulator');
    expect(w.logs.join('\n')).toContain(
      `simulator ${OTHER} is outputting to ${SPEAKER}`,
    );
  });

  test('--udid still pins: the same output on another simulator is reported, and passes', () => {
    const w = checkWorld([record(201, RUNTIME_SPRINGBOARD, [SPEAKER])]);
    expect(w.run({}, PINNED)).toBe(0);
    expect(w.logs.at(-1)).toBe(
      'PASS — no process of the pinned simulator is running output',
    );
  });
});

describe('F5: a pinned check of a UDID with no device fails', () => {
  test('a well-formed UDID with no device dir FAILS before the probe runs', () => {
    const w = checkWorld([]);
    const unknown = 'DEADBEEF-0000-4000-8000-000000000000';
    expect(w.run({}, unknown)).toBe(1);
    expect(w.probeCalls()).toBe(0);
    expect(w.logs.join('\n')).toContain(`no simulator ${unknown}`);
  });

  test('pinnedDeviceProblem: a dir is fine, a missing one or a file is a problem', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'sim-audio-pin-')));
    tempRoots.push(root);
    mkdirSync(join(root, PINNED));
    expect(pinnedDeviceProblem(root, PINNED)).toBeNull();
    expect(pinnedDeviceProblem(root, OTHER)).toContain('does not exist');
  });
});
