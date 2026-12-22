/**
 * REACHING THE DEVICE (home-base-5igc3.113.5) on stand-ins: a temp repo of an
 * invented app, and the SDK's fake runner for eas and devicectl answering from
 * device-fixtures/, which has the shape those tools print and invented values.
 * Every [NC-…] tag has a negative control in negative-controls.ts.
 */

import type {FakeRule} from '../../command-runner';
import type {DeviceValue, ReadFirstItem, RepoSections, Section} from './types';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {argvStartsWith, fakeRunner} from '../../command-runner';
import {readFirstCoverage} from './coverage';
import {
  collectDevice,
  deviceDeps,
  easCommand,
  lockedError,
  READ_ONLY_COMMANDS,
} from './device';
import {buildFixture, factsText, runRepoStatus} from './fixtures';
import {buildReadFirst} from './read-first';

const FIXTURES = join(import.meta.dir, 'device-fixtures');
const NOW = new Date('2026-12-21T20:00:00.000Z');
const IPAD = '00001111-00000000000000A1';
const IPHONE = '00005555-00000000000000A5';

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, {force: true, recursive: true});
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'project-state-device-'));
  made.push(dir);
  return dir;
}

/** An invented app repo, garden-planner. */
function appRepo(runtime = '0.19.0'): string {
  const root = tempDir();
  writeFileSync(
    join(root, 'eas.json'),
    JSON.stringify({
      build: {
        development: {developmentClient: true, distribution: 'internal'},
        'development-simulator': {
          extends: 'development',
          ios: {simulator: true},
        },
        preview: {distribution: 'internal'},
        production: {autoIncrement: true},
      },
    }),
  );
  writeFileSync(
    join(root, 'app.json'),
    JSON.stringify({
      expo: {
        ios: {
          appleTeamId: 'TEAM123456',
          bundleIdentifier: 'com.example.gardenplanner',
        },
      },
    }),
  );
  writeFileSync(
    join(root, 'app.config.ts'),
    "export default {updates: {requestHeaders: {'expo-channel-name': channel}}};\n",
  );
  writeFileSync(
    join(root, 'dynamic-version.local.json'),
    JSON.stringify({versions: {runtime}}),
  );
  mkdirSync(join(root, '.eas', 'workflows'), {recursive: true});
  writeFileSync(join(root, '.eas', 'workflows', 'build.yml'), 'name: x\n');
  return root;
}

const EAS_RULE: FakeRule = {
  match: (argv) => argv.includes('build:list'),
  respond: {status: 0, stdout: fixture('eas-build-list.json')},
};

function devicesRule(status = 0): FakeRule {
  return {
    match: (argv) => argvStartsWith(argv, READ_ONLY_COMMANDS[0] ?? []),
    respond: (argv) => {
      if (status === 0) {
        writeFileSync(argv[5] ?? '', fixture('devicectl-list-devices.json'));
        return {status: 0};
      }
      return {
        status,
        stderr:
          'ERROR: Unable to connect to CoreDeviceService. (com.apple.coredevice.devicectl error 2 (0x02))',
      };
    },
  };
}

const APPS_RULE: FakeRule = {
  match: (argv) => argvStartsWith(argv, READ_ONLY_COMMANDS[1] ?? []),
  respond: (argv) => {
    if (argv[6] === IPHONE) {
      writeFileSync(argv[8] ?? '', fixture('devicectl-apps-ok.json'));
      return {status: 0};
    }
    writeFileSync(argv[8] ?? '', fixture('devicectl-apps-locked.json'));
    return {status: 1, stderr: fixture('devicectl-apps-locked.txt')};
  },
};

function collect(
  root: string,
  rules: FakeRule[] = [EAS_RULE, devicesRule(), APPS_RULE],
): {
  calls: (readonly string[])[];
  section: Section<DeviceValue>;
} {
  const fake = fakeRunner(rules);
  const deps = deviceDeps({
    applicationsDir: join(root, 'Applications'),
    now: NOW,
    readPlist: () => {
      throw new Error('no plist in this test');
    },
    run: fake.run,
    screenLock: () => ({state: 'unlocked'}),
  });
  const section = collectDevice(root, deps);
  return {calls: fake.calls.map((c) => c.argv), section};
}

function checked(section: Section<DeviceValue>): DeviceValue {
  if (section.kind !== 'checked') throw new Error(JSON.stringify(section));
  return section.value;
}

const QUIET: Omit<RepoSections, 'device'> = {
  beads: {kind: 'notApplicable', reason: 'no beads'},
  branches: {
    kind: 'checked',
    value: {listed: [], merged: 0, mirrored: 0, prsNotChecked: null, total: 0},
  },
  main: {
    kind: 'checked',
    value: {
      branch: 'main',
      more: 'git log',
      originAsOf: null,
      upstream: {ahead: 0, behind: 0, kind: 'tracked', ref: 'origin/main'},
    },
  },
  pullRequests: {
    kind: 'checked',
    value: {indexCount: 0, indexLimit: 300, prs: []},
  },
  sessions: {
    kind: 'notApplicable',
    reason: 'not read in this test',
  },
  worktrees: {kind: 'checked', value: {checkouts: [], failures: []}},
};

function readFirst(device: Section<DeviceValue>): ReadFirstItem[] {
  return buildReadFirst({
    about: [],
    fetch: {
      command: 'git fetch',
      durationMs: 1,
      kind: 'checked',
      ranAt: NOW.toISOString(),
    },
    sections: {...QUIET, device},
  });
}

/** REACHING THE DEVICE as the command prints it, for a section made here. */
function deviceText(section: Section<DeviceValue>): string {
  const text = factsText({
    about: [],
    beadsAt: [],
    fetch: false,
    fixtureData: [],
    generatedAt: NOW.toISOString(),
    repos: [
      {
        fetch: null,
        input: 'x',
        path: '/x',
        readFirst: readFirst(section),
        readFirstCoverage: readFirstCoverage({
          about: [],
          fetch: null,
          sections: {...QUIET, device: section},
        }),
        root: '/x',
        sections: {...QUIET, device: section},
        tookMs: 1,
      },
    ],
    version: 1,
  });
  return text.slice(
    text.lastIndexOf('REACHING THE DEVICE'),
    text.lastIndexOf('PULL REQUESTS'),
  );
}

/** An invented app without eas.json: folders and package.json as given. */
function nativeRepo(input: {
  folders?: readonly string[];
  packageJson?: string;
  scripts?: Record<string, string>;
}): string {
  const root = tempDir();
  for (const folder of input.folders ?? []) {
    mkdirSync(join(root, folder), {recursive: true});
  }
  const text =
    input.packageJson ??
    (input.scripts == null ? null : JSON.stringify({scripts: input.scripts}));
  if (text != null) writeFileSync(join(root, 'package.json'), text);
  return root;
}

const NATIVE_SCRIPTS = {
  'build:ios': 'xcodebuild -scheme SeedCatalog build',
  'install:mac': 'bun scripts/install-mac.ts',
  lint: 'eslint .',
  'ship:adhoc': 'bun scripts/ship-adhoc.ts',
  'ship:testflight': 'bun scripts/ship-testflight.ts',
};

function texts(items: readonly ReadFirstItem[]): string[] {
  return items.map((i) => i.text);
}

describe('the 2026-12-21 intake, on stand-ins', () => {
  test('[NC-device-runtime] a runtime mismatch is a READ FIRST item, per profile and per installed app', () => {
    const {section} = collect(appRepo('0.19.0'));
    const value = checked(section);
    expect(value.runtime).toMatchObject({
      kind: 'checked',
      value: {value: '0.19.0'},
    });
    const items = texts(readFirst(section));
    expect(items).toContain(
      'An over-the-air update from this checkout cannot reach the development build on a device (build runtime 0.15.0, checkout runtime 0.19.0): it needs a new build',
    );
    // The newest finished preview build has the checkout's runtime: no item.
    expect(items.some((t) => t.includes('reach the preview build'))).toBe(
      false,
    );
    // The iPhone's Preview 0.18.0 joins to its EAS build by bundle version.
    expect(
      items.some(
        (t) =>
          t.startsWith(
            `Test iPhone 17 (${IPHONE}) has Garden Planner (Preview) 0.18.0`,
          ) &&
          t.includes('runtime 0.18.0 by EAS build 22222222') &&
          t.includes('(runtime 0.19.0) cannot reach it'),
      ),
    ).toBe(true);
    // The newest preview build's expiration date (2026-12-19) has passed.
    expect(
      items.some(
        (t) =>
          t.startsWith(
            'The expiration date EAS gives the newest finished preview build',
          ) && t.includes('11111111'),
      ),
    ).toBe(true);
  });

  test('with the build runtime equal to the checkout, no mismatch item for that profile', () => {
    const items = texts(readFirst(collect(appRepo('0.15.0')).section));
    expect(items.some((t) => t.includes('reach the development build'))).toBe(
      false,
    );
    expect(items.some((t) => t.includes('reach the preview build'))).toBe(true);
  });

  test('[NC-device-locked] a locked device is "could not check: locked", never "not installed"', () => {
    const {section} = collect(appRepo());
    const value = checked(section);
    if (value.devices.kind !== 'checked') throw new Error('devices');
    const ipad = value.devices.value.find((d) => d.udid === IPAD);
    expect(ipad?.available).toBe(true);
    expect(ipad?.apps).toMatchObject({
      kind: 'couldNotCheck',
      reason: 'the device is locked (CoreDeviceError 10003)',
    });
    const items = readFirst(section);
    const item = items.find((i) =>
      i.text.includes(`could not check what Test iPad (${IPAD})`),
    );
    expect(item?.kind).toBe('couldNotCheck');
    expect(item?.text).toContain('locked');
    const printed = deviceText(section);
    const ipadBlock = printed.slice(printed.indexOf(`Test iPad (${IPAD})`));
    expect(ipadBlock.slice(0, 400)).toContain(
      'this app:  could not check: the device is locked',
    );
    expect(ipadBlock.slice(0, 400)).not.toContain('checked: none');
  });

  test('lockedError reads the error chain, and the text when no JSON was written', () => {
    expect(
      lockedError(JSON.parse(fixture('devicectl-apps-locked.json')), ''),
    ).toBe(true);
    expect(lockedError(null, fixture('devicectl-apps-locked.txt'))).toBe(true);
    expect(
      lockedError(
        {error: {code: 12040, domain: 'com.apple.dt.CoreDeviceError'}},
        'ERROR: something else',
      ),
    ).toBe(false);
  });

  test('[NC-device-argv] only the read-only eas and devicectl commands are run', () => {
    const root = appRepo();
    const {calls} = collect(root);
    const eas = easCommand(root).argv;
    expect(calls.length).toBe(4);
    for (const argv of calls) {
      const allowed =
        (argv.length === eas.length && argv.every((a, i) => a === eas[i])) ||
        (argvStartsWith(argv, READ_ONLY_COMMANDS[0] ?? []) &&
          argv.length === 6) ||
        (argvStartsWith(argv, READ_ONLY_COMMANDS[1] ?? []) &&
          argv.length === 9 &&
          argv[7] === '--json-output');
      expect({allowed, argv}).toEqual({allowed: true, argv});
    }
    // devicectl info apps ran only for the two available devices.
    expect(
      calls
        .filter((a) => argvStartsWith(a, READ_ONLY_COMMANDS[1] ?? []))
        .map((a) => a[6])
        .sort(),
    ).toEqual([IPAD, IPHONE]);
    // The eas argv is exactly build:list with the read-only flags.
    expect(eas.slice(-7)).toEqual([
      'build:list',
      '--platform',
      'ios',
      '--limit',
      '10',
      '--json',
      '--non-interactive',
    ]);
  });
});

describe('failures are never empty', () => {
  test("[NC-eas-fail] a failed eas build:list is couldNotCheck with eas's own message", () => {
    const message =
      'An Expo user account is required to proceed. Log in with eas login';
    const {section} = collect(appRepo(), [
      {
        match: (argv) => argv.includes('build:list'),
        respond: {status: 1, stderr: message},
      },
      devicesRule(),
      APPS_RULE,
    ]);
    const value = checked(section);
    expect(value.builds.kind).toBe('couldNotCheck');
    if (value.builds.kind === 'couldNotCheck') {
      expect(value.builds.reason).toContain(message);
      expect(value.builds.command).toContain('build:list');
    }
    const items = readFirst(section);
    expect(
      items.some(
        (i) =>
          i.kind === 'couldNotCheck' &&
          i.text.includes('the EAS builds could not be checked') &&
          i.text.includes(message),
      ),
    ).toBe(true);
    // Unknown builds are never "no finished build".
    expect(texts(items).some((t) => t.startsWith('No finished'))).toBe(false);
  });

  test('[NC-device-list-fail] a devicectl listing that fails (the sandbox) is couldNotCheck, never "no device available"', () => {
    const {section} = collect(appRepo(), [EAS_RULE, devicesRule(1), APPS_RULE]);
    const value = checked(section);
    expect(value.devices.kind).toBe('couldNotCheck');
    const items = readFirst(section);
    expect(texts(items).some((t) => t.startsWith('No paired device'))).toBe(
      false,
    );
    expect(
      texts(items).some((t) =>
        t.includes('the paired devices could not be checked'),
      ),
    ).toBe(true);
  });

  test('no finished build of an internal profile among those listed is a READ FIRST item', () => {
    const builds = JSON.parse(fixture('eas-build-list.json')) as {
      buildProfile: string;
    }[];
    const {section} = collect(appRepo(), [
      {
        match: (argv) => argv.includes('build:list'),
        respond: {
          status: 0,
          stdout: JSON.stringify(
            builds.filter((b) => b.buildProfile === 'preview'),
          ),
        },
      },
      devicesRule(),
      APPS_RULE,
    ]);
    expect(texts(readFirst(section))).toContain(
      "No finished development build among the last 10 iOS builds EAS lists: a device can get this checkout's work on the development profile only through a new build",
    );
  });

  test('[NC-not-an-app] no eas.json and no mac-build config: notApplicable, and nothing is run', () => {
    const {calls, section} = collect(tempDir());
    expect(section).toEqual({
      kind: 'notApplicable',
      reason: 'not an app: no eas.json and no mac-build config',
    });
    expect(calls).toEqual([]);
    expect(readFirst(section).some((i) => i.kind === 'device')).toBe(false);
  });
});

describe('an app without eas.json (home-base-5igc3.115.2)', () => {
  test('[NC-native-ships] a top-level Xcode project with ship scripts: both are named, and the devices are said to be not read', () => {
    const {calls, section} = collect(
      nativeRepo({
        folders: ['SeedCatalog.xcodeproj', 'SeedCatalog.xcworkspace'],
        scripts: NATIVE_SCRIPTS,
      }),
    );
    const value = checked(section);
    expect(value.native?.xcodeProjects).toEqual([
      'SeedCatalog.xcodeproj',
      'SeedCatalog.xcworkspace',
    ]);
    expect(value.native?.shipsWith).toEqual({
      kind: 'checked',
      value: ['ship:adhoc', 'ship:testflight'],
    });
    expect(value.native?.scripts).toMatchObject({
      value: [
        {command: 'xcodebuild -scheme SeedCatalog build', name: 'build:ios'},
        {command: 'bun scripts/install-mac.ts', name: 'install:mac'},
        {name: 'ship:adhoc'},
        {name: 'ship:testflight'},
      ],
    });
    const text = deviceText(section);
    expect(text).toMatch(/ships with: +ship:adhoc\n +ship:testflight\n/u);
    expect(text).toMatch(/installs with: +install:mac\n/u);
    expect(text).toMatch(/builds with: +build:ios\n/u);
    expect(text).toContain('None of them was run.');
    expect(text).toContain('they were not read');
    expect(text).not.toContain('not an app');
    expect(text).not.toContain('not built for iOS devices');
    expect(calls).toEqual([]);
  });

  test('[NC-not-looked-at] the devices this tool does not look at are said so in the section, and are no READ FIRST item', () => {
    const {section} = collect(
      nativeRepo({
        folders: ['SeedCatalog.xcodeproj'],
        scripts: NATIVE_SCRIPTS,
      }),
    );
    expect(checked(section).devices.kind).toBe('couldNotCheck');
    expect(deviceText(section)).toContain(
      'could not check: this tool looks up what a device has installed only for an app with eas.json, so they were not read',
    );
    expect(readFirst(section).map((i) => i.kind)).toEqual(['noAbout']);
  });

  test('[NC-mac-build-package] a mac-build config and an unreadable package.json: could not tell how it ships, because of package.json', () => {
    const root = nativeRepo({packageJson: '{ not json'});
    writeFileSync(
      join(root, 'justin-sdk.config.json'),
      JSON.stringify({
        componentConfig: {
          'mac-build': {
            bundleId: 'com.example.seedcatalog',
            scheme: 'SeedCatalog',
            variant: 'preview',
          },
        },
      }),
    );
    const {calls, section} = collect(root);
    const value = checked(section);
    expect(value.mac.kind).toBe('checked');
    const why = 'package.json could not be read: ';
    const shipsWith = value.native?.shipsWith;
    if (shipsWith?.kind !== 'couldNotCheck') {
      throw new Error(JSON.stringify(shipsWith));
    }
    expect(shipsWith.command).toBe(`cat ${join(root, 'package.json')}`);
    expect(shipsWith.reason).toStartWith(why);
    expect(deviceText(section)).toContain(`could not tell: ${why}`);
    const items = readFirst(section).filter((i) => i.kind === 'couldNotCheck');
    expect(items).toHaveLength(1);
    expect(items[0]?.text).toStartWith(
      `REACHING THE DEVICE: could not tell how this app ships: ${why}`,
    );
    expect(calls).toEqual([]);
  });

  test('[NC-native-no-ship] an Xcode project with no ship script: could not tell how it ships, never "not an app"', () => {
    for (const [scripts, why] of [
      [undefined, 'there is no package.json'],
      [{'build:mac': 'xcodebuild build'}, 'package.json has no ship:* script'],
    ] as const) {
      const {section} = collect(
        nativeRepo({folders: ['SeedCatalog.xcodeproj'], scripts}),
      );
      expect(checked(section).native?.shipsWith).toMatchObject({
        kind: 'couldNotCheck',
        reason: why,
      });
      const text = deviceText(section);
      expect(text).toMatch(/Xcode project: +SeedCatalog\.xcodeproj\n/u);
      expect(text).toContain(`could not tell: ${why}\n`);
      expect(text).not.toContain('not an app');
      expect(texts(readFirst(section))).toContain(
        `REACHING THE DEVICE: could not tell how this app ships (SeedCatalog.xcodeproj): ${why}`,
      );
    }
  });

  test('[NC-ship-only] ship scripts and no Xcode project: an app all the same', () => {
    const {section} = collect(nativeRepo({scripts: NATIVE_SCRIPTS}));
    expect(checked(section).native?.xcodeProjects).toEqual([]);
    expect(deviceText(section)).toMatch(
      /Xcode project: +none at the top level\n +ships with: +ship:adhoc\n/u,
    );
  });

  test('[NC-ios-folder] an Xcode project only under ios/ does not make a repo an app', () => {
    const {section} = collect(
      nativeRepo({
        folders: ['ios/SeedCatalog.xcodeproj'],
        scripts: {'build:web': 'vite build'},
      }),
    );
    expect(section).toEqual({
      kind: 'notApplicable',
      reason: 'not an app: no eas.json and no mac-build config',
    });
  });

  test('[NC-eas-unchanged] a repo with eas.json reads as before, whatever Xcode projects and ship scripts it has', () => {
    const plain = appRepo();
    const both = appRepo();
    mkdirSync(join(both, 'ios', 'SeedCatalog.xcodeproj'), {recursive: true});
    mkdirSync(join(both, 'SeedCatalog.xcodeproj'));
    writeFileSync(
      join(both, 'package.json'),
      JSON.stringify({scripts: NATIVE_SCRIPTS}),
    );
    const {section} = collect(both);
    expect(Object.keys(checked(section))).not.toContain('native');
    // The folder's own path is in the printed EAS command.
    expect(deviceText(section).replaceAll(both, '<repo>')).toBe(
      deviceText(collect(plain).section).replaceAll(plain, '<repo>'),
    );
  });

  test('[NC-package-unreadable] an unreadable package.json is could not check, never "no scripts"', () => {
    for (const packageJson of ['{ not json', '[]', '{"scripts": []}']) {
      const alone = collect(nativeRepo({packageJson})).section;
      expect(alone.kind).toBe('couldNotCheck');
      expect(alone).toMatchObject({
        reason: expect.stringContaining(
          'whether this repo is an app is not known: package.json could not be read: ',
        ) as unknown,
      });
      const {native} = checked(
        collect(nativeRepo({folders: ['SeedCatalog.xcodeproj'], packageJson}))
          .section,
      );
      expect(native?.scripts.kind).toBe('couldNotCheck');
      expect(native?.shipsWith).toMatchObject({
        kind: 'couldNotCheck',
        reason: expect.stringContaining(
          'package.json could not be read: ',
        ) as unknown,
      });
    }
  });
});

describe('local reads', () => {
  test('channels: eas.json first, else the app config, said as not read; extends resolved', () => {
    const root = appRepo();
    const eas = JSON.parse(readFileSync(join(root, 'eas.json'), 'utf8')) as {
      build: Record<string, Record<string, unknown>>;
    };
    eas.build.preview = {channel: 'preview', distribution: 'internal'};
    writeFileSync(join(root, 'eas.json'), JSON.stringify(eas));
    const value = checked(collect(root).section);
    if (value.profiles.kind !== 'checked') throw new Error('profiles');
    const byName = new Map(value.profiles.value.map((p) => [p.name, p]));
    expect(byName.get('preview')?.channel).toEqual({
      source: 'eas.json',
      value: 'preview',
    });
    expect(byName.get('development')?.channel).toEqual({
      file: 'app.config.ts',
      source: 'appConfig',
    });
    expect(byName.get('development-simulator')).toMatchObject({
      developmentClient: true,
      distribution: 'internal',
      simulator: true,
    });
    expect(value.appleTeamId).toBe('TEAM123456');
    expect(value.workflows).toEqual(['build.yml']);
    expect(value.deviceOwner).toBe(
      'which device you use for this app is not recorded',
    );
    expect(value.quota).toContain('not readable');
  });
});

describe('the command, end to end on the D2 fixture', () => {
  test('REACHING THE DEVICE prints after BEADS AND QUESTIONS, with its READ FIRST items', () => {
    const fx = buildFixture();
    try {
      for (const name of [
        'eas.json',
        'app.json',
        'app.config.ts',
        'dynamic-version.local.json',
      ]) {
        writeFileSync(
          join(fx.clone, name),
          readFileSync(join(appRepo(), name)),
        );
      }
      const argvLog = join(fx.root, 'device-argv.jsonl');
      writeFileSync(
        join(fx.root, 'device.json'),
        JSON.stringify({
          applicationsDir: join(fx.root, 'Applications'),
          apps: {
            [IPAD]: {
              json: JSON.parse(
                fixture('devicectl-apps-locked.json'),
              ) as unknown,
              status: 1,
            },
            [IPHONE]: {
              json: JSON.parse(fixture('devicectl-apps-ok.json')) as unknown,
              status: 0,
            },
          },
          argvLog,
          devices: {
            json: JSON.parse(fixture('devicectl-list-devices.json')) as unknown,
            status: 0,
          },
          eas: {status: 0, stdout: fixture('eas-build-list.json')},
        }),
      );
      const run = runRepoStatus(fx, ['status', '--no-fetch']);
      expect(run.status).toBe(0);
      const out = run.stdout;
      expect(out.lastIndexOf('REACHING THE DEVICE')).toBeGreaterThan(
        out.indexOf('BEADS AND QUESTIONS'),
      );
      expect(out).toContain('build runtime 0.15.0, checkout runtime 0.19.0');
      expect(out).toContain('could not check: the device is locked');
      const argvs = readFileSync(argvLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as string[]);
      expect(argvs.map((a) => a.slice(0, 3).join(' ')).sort()).toEqual([
        `${process.execPath} x eas-cli`,
        'xcrun devicectl device',
        'xcrun devicectl device',
        'xcrun devicectl list',
      ]);
    } finally {
      fx.cleanup();
    }
  });

  test('[NC-never-run] no ship, install or build script is run, and no device or EAS command', () => {
    const fx = buildFixture();
    try {
      const ran = join(fx.root, 'a-script-ran');
      const names = ['ship:testflight', 'install:mac', 'build:ios'];
      mkdirSync(join(fx.clone, 'SeedCatalog.xcodeproj'));
      writeFileSync(
        join(fx.clone, 'package.json'),
        JSON.stringify({
          scripts: Object.fromEntries(names.map((n) => [n, `touch '${ran}'`])),
        }),
      );
      const run = runRepoStatus(fx, ['status', '--no-fetch']);
      expect(run.status).toBe(0);
      for (const name of names) expect(run.stdout).toContain(name);
      expect(existsSync(ran)).toBe(false);
      // The stand-in runner logs every command it is given.
      expect(existsSync(join(fx.root, 'device-argv.jsonl'))).toBe(false);
    } finally {
      fx.cleanup();
    }
  });
});
