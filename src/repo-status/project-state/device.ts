/**
 * REACHING THE DEVICE (home-base-5igc3.113.5, design D10): what would stop the
 * result of a request reaching the owner's device: an installed build whose
 * runtime an over-the-air update from this checkout cannot reach, a newest
 * build whose file has expired, a device that is locked. No other tool said any
 * of it (home-base-5igc3.113.5, 2026-12-21). For an app without eas.json it
 * names the Xcode project and the package.json scripts that ship, install and
 * build it (home-base-5igc3.115.2).
 *
 * Composed from what exists (D7): the Mac build config (`readMacBuildConfig`),
 * the Mac's screen lock (`readScreenLockState`), the installed Mac app's
 * Info.plist (`innerAppPath`, `readPlistString`) and the paired devices
 * (`listPhysicalDevices` in physical-devices.ts, the one devicectl list parser). New here:
 * the static reads of eas.json and app.json, one `eas build:list`, and one
 * `devicectl device info apps` per available device.
 *
 * Read-only (D2). The only commands it runs are the read-only ones of
 * `READ_ONLY_COMMANDS`; it builds, installs, signs and publishes nothing.
 * Failure is never empty (D3): a locked device is "could not check: the device
 * is locked", never "not installed"; a failed eas is couldNotCheck with eas's
 * own message.
 */

import type {CommandRunner, RunResult} from '../../command-runner';
import type {MacBuildConfig} from '../../mac-build-config';
import type {PhysicalDevice} from '../../physical-devices';
import type {Result} from '../../result';
import type {ScreenLockState} from '../../signing-guard';
import type {
  DeviceValue,
  EasBuildItem,
  EasBuildsValue,
  EasProfileItem,
  InstalledApp,
  MacVariantItem,
  NativeApp,
  PairedDeviceItem,
  Section,
} from './types';

import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  describeCommand,
  describeFailure,
  realRunner,
} from '../../command-runner';
import {readMacBuildConfig} from '../../mac-build-config';
import {innerAppPath, readPlistString} from '../../mac-install';
import {listPhysicalDevices} from '../../physical-devices';
import {readScreenLockState} from '../../signing-guard';
import {DEVICES_NOT_LOOKED_AT} from './read-first';

/** How many iOS builds `eas build:list` is asked for. */
export const EAS_BUILD_LIMIT = 10;
const EAS_TIMEOUT_MS = 45_000;
const APPS_TIMEOUT_MS = 30_000;

export const EAS_ARGS: readonly string[] = [
  'build:list',
  '--platform',
  'ios',
  '--limit',
  String(EAS_BUILD_LIMIT),
  '--json',
  '--non-interactive',
];

/**
 * Every command this section may run, as argv prefixes. A test checks the
 * stand-in runner received nothing else.
 */
export const READ_ONLY_COMMANDS: readonly (readonly string[])[] = [
  ['xcrun', 'devicectl', 'list', 'devices', '--json-output'],
  ['xcrun', 'devicectl', 'device', 'info', 'apps', '--device'],
];

export const NOT_RECORDED = 'which device you use for this app is not recorded';
export const QUOTA_NOT_READABLE =
  'not readable: no read-only source of the EAS build quota is known';

/** What `devicectl device info apps` said about one device. */
export type AppsRead =
  | {apps: InstalledApp[]; kind: 'read'}
  | {command: string; kind: 'failed'; reason: string}
  | {command: string; kind: 'locked'};

export interface DeviceDeps {
  /** `~/Applications`, where mac-build installs `<Scheme>.app`. */
  applicationsDir: string;
  /** One device's installed apps (memoized per run). */
  installedApps: (udid: string) => AppsRead;
  now: Date;
  /** Every paired physical device (memoized per run). */
  pairedDevices: () => Result<PhysicalDevice[]>;
  /** One string key of a plist; throws when it cannot be read. */
  readPlist: (path: string, key: string) => string;
  /** Runs eas; the devicectl reads go through `pairedDevices` and `installedApps`. */
  run: CommandRunner;
  screenLock: () => ScreenLockState;
}

/** The first line of a multi-line failure: devicectl prints its whole error chain. */
function firstLine(text: string): string {
  const [first = text, ...rest] = text.split('\n');
  return rest.some((l) => l.trim() !== '')
    ? `${first.trimEnd()} (more: run the command)`
    : first;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

type JsonRead =
  | {kind: 'absent'}
  | {kind: 'read'; value: unknown}
  | {kind: 'unreadable'; reason: string};

function readJson(path: string): JsonRead {
  if (!existsSync(path)) return {kind: 'absent'};
  try {
    return {kind: 'read', value: JSON.parse(readFileSync(path, 'utf8'))};
  } catch (error) {
    return {kind: 'unreadable', reason: errorMessage(error)};
  }
}

/** The first app config file the repo has, besides app.json. */
function appConfigFile(root: string): string | null {
  for (const name of [
    'app.config.ts',
    'app.config.js',
    'app.config.mjs',
    'app.config.cjs',
  ]) {
    if (existsSync(join(root, name))) return name;
  }
  return null;
}

function channelOf(
  raw: Record<string, unknown>,
  appJsonChannel: string | null,
  configFile: string | null,
  configSetsChannel: boolean,
): EasProfileItem['channel'] {
  const own = stringOrNull(raw.channel);
  if (own != null) return {source: 'eas.json', value: own};
  if (appJsonChannel != null)
    return {source: 'app.json', value: appJsonChannel};
  if (configFile != null && configSetsChannel) {
    return {file: configFile, source: 'appConfig'};
  }
  return {source: 'none'};
}

/**
 * eas.json's build profiles with `extends` resolved (an unknown or circular
 * `extends` stops at the profile itself). `null` reason when eas.json is not
 * the expected shape.
 */
export function parseProfiles(
  easJson: unknown,
  appJsonChannel: string | null,
  configFile: string | null,
  configSetsChannel: boolean,
): {ok: false; reason: string} | {ok: true; profiles: EasProfileItem[]} {
  const build = record(record(easJson)?.build);
  if (build == null)
    return {ok: false, reason: 'eas.json has no "build" object'};
  function resolved(name: string, seen: Set<string>): Record<string, unknown> {
    const own = record(build?.[name]) ?? {};
    const parent = stringOrNull(own.extends);
    if (parent == null || seen.has(parent) || record(build?.[parent]) == null) {
      return own;
    }
    const base = resolved(parent, new Set([...seen, parent]));
    return {
      ...base,
      ...own,
      ios: {...(record(base.ios) ?? {}), ...(record(own.ios) ?? {})},
    };
  }
  return {
    ok: true,
    profiles: Object.keys(build)
      .sort()
      .map((name) => {
        const raw = resolved(name, new Set([name]));
        return {
          channel: channelOf(
            raw,
            appJsonChannel,
            configFile,
            configSetsChannel,
          ),
          developmentClient: raw.developmentClient === true,
          distribution: stringOrNull(raw.distribution),
          name,
          simulator: record(raw.ios)?.simulator === true,
        };
      }),
  };
}

/** The last few lines eas printed, for a couldNotCheck reason. */
function said(result: RunResult): string {
  const text = `${result.stderr}\n${result.stdout}`
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .slice(-3)
    .join(' / ');
  return text === '' ? 'it printed nothing' : text.slice(0, 400);
}

/** Parse `eas build:list --json`'s stdout. */
export function parseEasBuilds(
  stdout: string,
  now: Date,
): {builds: EasBuildItem[]; ok: true} | {ok: false; reason: string} {
  let value: unknown;
  const start = stdout.indexOf('[');
  try {
    value = JSON.parse(start > 0 ? stdout.slice(start) : stdout);
  } catch (error) {
    return {ok: false, reason: `not JSON: ${errorMessage(error)}`};
  }
  if (!Array.isArray(value)) return {ok: false, reason: 'not a JSON array'};
  const builds: EasBuildItem[] = [];
  for (const raw of value as unknown[]) {
    const b = record(raw);
    const id = stringOrNull(b?.id);
    const status = stringOrNull(b?.status);
    if (b == null || id == null || status == null) {
      return {ok: false, reason: 'a build has no id or status'};
    }
    const expiresAt = stringOrNull(b.expirationDate);
    const expiresMs = expiresAt == null ? Number.NaN : Date.parse(expiresAt);
    builds.push({
      appBuildVersion: stringOrNull(b.appBuildVersion),
      appVersion: stringOrNull(b.appVersion),
      bundleId: stringOrNull(b.appIdentifier),
      channel: stringOrNull(record(b.updateChannel)?.name),
      createdAt: stringOrNull(b.createdAt),
      expired: Number.isNaN(expiresMs) ? null : expiresMs < now.getTime(),
      expiresAt,
      finishedAt: stringOrNull(b.completedAt),
      gitCommit: stringOrNull(b.gitCommitHash),
      id,
      profile: stringOrNull(b.buildProfile),
      // eas-cli reports `runtime: {version}` and leaves `runtimeVersion` null
      // (measured 2026-12-21).
      runtime:
        stringOrNull(record(b.runtime)?.version) ??
        stringOrNull(b.runtimeVersion),
      simulator:
        typeof b.isForIosSimulator === 'boolean' ? b.isForIosSimulator : null,
      status,
    });
  }
  return {builds, ok: true};
}

/** The repo's own eas binary when it has one, else `bunx eas-cli`. */
export function easCommand(root: string): {argv: string[]; display: string} {
  const local = join(root, 'node_modules', '.bin', 'eas');
  if (existsSync(local)) {
    return {
      argv: [local, ...EAS_ARGS],
      display: `${describeCommand([local, ...EAS_ARGS])} (in ${root})`,
    };
  }
  return {
    argv: [process.execPath, 'x', 'eas-cli', ...EAS_ARGS],
    display: `bunx eas-cli ${EAS_ARGS.join(' ')} (in ${root})`,
  };
}

function readBuilds(root: string, deps: DeviceDeps): Section<EasBuildsValue> {
  const {argv, display} = easCommand(root);
  const started = Date.now();
  const result = deps.run(argv, {cwd: root, timeoutMs: EAS_TIMEOUT_MS});
  const tookMs = Date.now() - started;
  if (result.status !== 0) {
    return {
      command: display,
      kind: 'couldNotCheck',
      reason: `eas build:list ${result.status == null ? `did not finish (limit ${EAS_TIMEOUT_MS / 1000} s, or it could not run)` : `exited ${result.status}`}: ${said(result)}`,
    };
  }
  const parsed = parseEasBuilds(result.stdout, deps.now);
  if (!parsed.ok) {
    return {
      command: display,
      kind: 'couldNotCheck',
      reason: `eas build:list printed something unreadable: ${parsed.reason}`,
    };
  }
  return {
    kind: 'checked',
    value: {
      builds: parsed.builds,
      command: display,
      limit: EAS_BUILD_LIMIT,
      tookMs,
    },
  };
}

/** Does this devicectl error say the device is locked (CoreDeviceError 10003)? */
export function lockedError(json: unknown, text: string): boolean {
  let error: unknown = record(json)?.error;
  for (let depth = 0; depth < 10 && error != null; depth += 1) {
    const e = record(error);
    if (e == null) break;
    if (
      e.code === 10003 &&
      stringOrNull(e.domain) === 'com.apple.dt.CoreDeviceError'
    ) {
      return true;
    }
    const underlying = record(record(e.userInfo)?.NSUnderlyingError);
    error = underlying?.error;
  }
  return /CoreDeviceError error 10003\b/u.test(text);
}

/** One read-only `devicectl device info apps` for `udid`. */
export function readInstalledApps(run: CommandRunner, udid: string): AppsRead {
  const dir = mkdtempSync(join(tmpdir(), 'project-state-devicectl-'));
  const file = join(dir, 'apps.json');
  const argv = [
    'xcrun',
    'devicectl',
    'device',
    'info',
    'apps',
    '--device',
    udid,
    '--json-output',
    file,
  ];
  const command = `xcrun devicectl device info apps --device ${udid}`;
  try {
    const result = run(argv, {timeoutMs: APPS_TIMEOUT_MS});
    let json: unknown = null;
    try {
      json = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      // No file, or not JSON: the exit status and the text decide below.
    }
    if (lockedError(json, `${result.stdout}\n${result.stderr}`)) {
      return {command, kind: 'locked'};
    }
    if (result.status !== 0) {
      return {
        command,
        kind: 'failed',
        reason: firstLine(describeFailure(argv, result)),
      };
    }
    const doc = record(json);
    const outcome = stringOrNull(record(doc?.info)?.outcome);
    const apps = record(doc?.result)?.apps;
    if (outcome !== 'success' || !Array.isArray(apps)) {
      return {
        command,
        kind: 'failed',
        reason: `devicectl wrote ${json == null ? 'no readable JSON' : `outcome ${JSON.stringify(outcome)} with ${Array.isArray(apps) ? 'an apps list' : 'no apps list'}`}`,
      };
    }
    return {
      apps: (apps as unknown[]).flatMap((raw) => {
        const a = record(raw);
        const bundleId = stringOrNull(a?.bundleIdentifier);
        if (a == null || bundleId == null) return [];
        return [
          {
            build: null,
            bundleId,
            bundleVersion: stringOrNull(a.bundleVersion),
            name: stringOrNull(a.name),
            version: stringOrNull(a.version),
          },
        ];
      }),
      kind: 'read',
    };
  } finally {
    // Our own temp folder, made above; nothing else is removed here.
    rmSync(dir, {force: true, recursive: true});
  }
}

/** Deps around one runner, with the device reads memoized for the run. */
export function deviceDeps(input: {
  applicationsDir: string;
  now: Date;
  readPlist: DeviceDeps['readPlist'];
  run: CommandRunner;
  screenLock: DeviceDeps['screenLock'];
}): DeviceDeps {
  let paired: Result<PhysicalDevice[]> | null = null;
  const apps = new Map<string, AppsRead>();
  return {
    ...input,
    installedApps: (udid) => {
      const known = apps.get(udid);
      if (known != null) return known;
      const read = readInstalledApps(input.run, udid);
      apps.set(udid, read);
      return read;
    },
    pairedDevices: () => {
      paired ??= listPhysicalDevices({run: input.run});
      return paired;
    },
  };
}

export function realDeviceDeps(now: Date): DeviceDeps {
  return deviceDeps({
    applicationsDir: join(homedir(), 'Applications'),
    now,
    readPlist: readPlistString,
    run: realRunner,
    screenLock: () => readScreenLockState(),
  });
}

/** The canned answers of `PROJECT_STATE_DEVICE_FIXTURE` (tests only). */
export interface DeviceFixture {
  applicationsDir: string;
  /** devicectl device info apps, by UDID: the JSON it writes and its exit. */
  apps?: Record<string, {json: unknown; status: number; stderr?: string}>;
  /** Every argv the stand-in runner receives is appended here, one JSON line each. */
  argvLog: string;
  /** devicectl list devices: the JSON it writes and its exit. */
  devices?: {json: unknown; status: number; stderr?: string};
  eas?: {status: number | null; stderr?: string; stdout?: string};
  screen?: ScreenLockState;
}

/**
 * Stand-in deps from a JSON file, so the command's own tests run it end to end
 * without devicectl or eas (the variable PROJECT_STATE_DEVICE_FIXTURE; tests
 * only). Every argv is logged; an unscripted one fails loudly.
 */
export function fixtureDeviceDeps(
  fixture: DeviceFixture,
  now: Date,
): DeviceDeps {
  const run: CommandRunner = (argv) => {
    appendFileSync(fixture.argvLog, `${JSON.stringify(argv)}\n`);
    const answer = (
      a:
        | {
            json?: unknown;
            status: number | null;
            stderr?: string;
            stdout?: string;
          }
        | undefined,
      file: string | undefined,
    ): RunResult => {
      if (a == null) {
        return {status: null, stderr: 'fixture: unscripted', stdout: ''};
      }
      if (file != null && a.json !== undefined) {
        writeFileSync(file, JSON.stringify(a.json));
      }
      return {status: a.status, stderr: a.stderr ?? '', stdout: a.stdout ?? ''};
    };
    if (argv.includes('build:list')) return answer(fixture.eas, undefined);
    if (argv[2] === 'list') return answer(fixture.devices, argv[5]);
    if (argv[2] === 'device') {
      return answer(fixture.apps?.[argv[6] ?? ''], argv[8]);
    }
    return {status: null, stderr: 'fixture: unscripted command', stdout: ''};
  };
  return deviceDeps({
    applicationsDir: fixture.applicationsDir,
    now,
    readPlist: () => {
      throw new Error('fixture: no plist');
    },
    run,
    screenLock: () => fixture.screen ?? {state: 'unlocked'},
  });
}

/** True when `bundleId` is one of `ids` or a suffix of one (`<id>.preview`). */
export function isAppOf(bundleId: string, ids: readonly string[]): boolean {
  return ids.some((id) => bundleId === id || bundleId.startsWith(`${id}.`));
}

function deviceAvailable(state: string | null): boolean | null {
  if (state === 'connected' || state === 'disconnected') return true;
  if (state === 'unavailable') return false;
  return null;
}

function devicesSection(
  deps: DeviceDeps,
  bundleIds: readonly string[],
  builds: Section<EasBuildsValue>,
): Section<PairedDeviceItem[]> {
  const listed = deps.pairedDevices();
  if (!listed.ok) {
    return {
      command: 'xcrun devicectl list devices',
      kind: 'couldNotCheck',
      reason: firstLine(listed.error),
    };
  }
  const known = builds.kind === 'checked' ? builds.value.builds : [];
  return {
    kind: 'checked',
    value: listed.value.map((d) => {
      const available = deviceAvailable(d.tunnelState);
      let apps: Section<InstalledApp[]>;
      if (d.udid == null) {
        apps = {
          command: 'xcrun devicectl list devices',
          kind: 'couldNotCheck',
          reason: 'devicectl gave no UDID for it, so its apps were not read',
        };
      } else if (available === false) {
        apps = {
          kind: 'notApplicable',
          reason:
            'it is not available to this Mac now, so its apps were not read',
        };
      } else if (available == null) {
        apps = {
          command: 'xcrun devicectl list devices',
          kind: 'couldNotCheck',
          reason: `devicectl gave its state as ${JSON.stringify(d.tunnelState)}, so its apps were not read`,
        };
      } else if (bundleIds.length === 0) {
        apps = {
          command: null,
          kind: 'couldNotCheck',
          reason:
            'no bundle id of this app is known, so its apps cannot be picked out',
        };
      } else {
        const read = deps.installedApps(d.udid);
        apps =
          read.kind === 'locked'
            ? {
                command: read.command,
                kind: 'couldNotCheck',
                reason: 'the device is locked (CoreDeviceError 10003)',
              }
            : read.kind === 'failed'
              ? {
                  command: read.command,
                  kind: 'couldNotCheck',
                  reason: read.reason,
                }
              : {
                  kind: 'checked',
                  value: read.apps
                    .filter((a) => isAppOf(a.bundleId, bundleIds))
                    .map((a) => {
                      const build =
                        a.bundleVersion == null
                          ? undefined
                          : known.find(
                              (b) =>
                                b.appBuildVersion === a.bundleVersion &&
                                (b.bundleId == null ||
                                  b.bundleId === a.bundleId),
                            );
                      return {
                        ...a,
                        build:
                          build == null
                            ? null
                            : {
                                id: build.id,
                                profile: build.profile,
                                runtime: build.runtime,
                              },
                      };
                    }),
                };
      }
      return {
        apps,
        available,
        model:
          d.marketingName == null
            ? d.productType
            : `${d.marketingName} (${d.productType})`,
        name: d.name,
        osVersion: d.osVersion,
        pairingState: d.pairingState,
        state: d.tunnelState,
        udid: d.udid,
      };
    }),
  };
}

function macVariants(
  config: MacBuildConfig,
  variants: ReadonlyMap<string, MacBuildConfig>,
  deps: DeviceDeps,
): MacVariantItem[] {
  const all = [config, ...variants.values()];
  const seen = new Set<string>();
  return all.flatMap((v) => {
    if (seen.has(v.scheme)) return [];
    seen.add(v.scheme);
    const path = join(deps.applicationsDir, `${v.scheme}.app`);
    let installed: MacVariantItem['installed'];
    if (!existsSync(path)) {
      installed = {kind: 'absent', path};
    } else {
      const plist = join(innerAppPath(path, v.scheme), 'Info.plist');
      const read = (key: string): {reason: string} | {value: string} => {
        try {
          return {value: deps.readPlist(plist, key).trim()};
        } catch (error) {
          return {reason: errorMessage(error)};
        }
      };
      const version = read('CFBundleShortVersionString');
      const build = read('CFBundleVersion');
      installed =
        'reason' in version && 'reason' in build
          ? {kind: 'unreadable', path, reason: version.reason}
          : {
              build: 'value' in build ? build.value : null,
              kind: 'installed',
              path,
              version: 'value' in version ? version.value : null,
            };
    }
    return [
      {bundleId: v.bundleId, installed, scheme: v.scheme, variant: v.variant},
    ];
  });
}

function runtimeSection(
  root: string,
  appJsonExpo: Record<string, unknown> | null,
  hasEasJson: boolean,
): DeviceValue['runtime'] {
  if (!hasEasJson) {
    return {
      kind: 'notApplicable',
      reason: 'no eas.json: no over-the-air updates or EAS builds',
    };
  }
  const fromAppJson = appJsonExpo?.runtimeVersion;
  if (typeof fromAppJson === 'string' && fromAppJson !== '') {
    return {
      kind: 'checked',
      value: {
        note: null,
        source: 'app.json expo.runtimeVersion',
        value: fromAppJson,
      },
    };
  }
  if (record(fromAppJson) != null) {
    return {
      command: `jq .expo.runtimeVersion ${join(root, 'app.json')}`,
      kind: 'couldNotCheck',
      reason: `app.json sets runtimeVersion by a policy (${JSON.stringify(fromAppJson)}), which this tool does not evaluate`,
    };
  }
  const versionOf = (file: string): string | null => {
    const read = readJson(join(root, file));
    return read.kind === 'read'
      ? stringOrNull(record(record(read.value)?.versions)?.runtime)
      : null;
  };
  // app configs read the runtime from dynamic-version.local.json (written at
  // checkout); version-manager.json holds the hand-tracked value it comes from.
  const dynamic = versionOf('dynamic-version.local.json');
  const manager = versionOf('version-manager.json');
  if (dynamic != null) {
    return {
      kind: 'checked',
      value: {
        note:
          manager != null && manager !== dynamic
            ? `version-manager.json says ${manager}: the generated file is stale until the next version-manager run`
            : null,
        source: 'dynamic-version.local.json versions.runtime',
        value: dynamic,
      },
    };
  }
  if (manager != null) {
    return {
      kind: 'checked',
      value: {
        note: 'dynamic-version.local.json has no runtime (not generated in this checkout)',
        source: 'version-manager.json versions.runtime',
        value: manager,
      },
    };
  }
  return {
    command: `ls ${root}`,
    kind: 'couldNotCheck',
    reason:
      'no runtime is recorded in app.json, dynamic-version.local.json or version-manager.json',
  };
}

/** package.json's ship:*, install:* and build:* scripts, in its own order. */
function releaseScripts(root: string): NativeApp['scripts'] {
  const path = join(root, 'package.json');
  const failed = (reason: string): NativeApp['scripts'] => ({
    command: `cat ${path}`,
    kind: 'couldNotCheck',
    reason: `package.json could not be read: ${reason}`,
  });
  const read = readJson(path);
  if (read.kind === 'absent') {
    return {kind: 'notApplicable', reason: 'there is no package.json'};
  }
  if (read.kind === 'unreadable') return failed(read.reason);
  const scripts = record(read.value)?.scripts;
  if (record(read.value) == null) return failed('it is not an object');
  if (scripts === undefined) return {kind: 'checked', value: []};
  if (record(scripts) == null) return failed('its scripts are not an object');
  return {
    kind: 'checked',
    value: Object.entries(record(scripts) ?? {})
      .filter(([name]) => /^(?:ship|install|build):/u.test(name))
      .map(([name, command]) => ({command: String(command), name})),
  };
}

/** The Xcode projects at the top level only: a React Native repo keeps its own under ios/. */
function topLevelXcode(root: string): Section<string[]> {
  try {
    return {
      kind: 'checked',
      value: readdirSync(root)
        .filter((name) => /\.(?:xcodeproj|xcworkspace)$/u.test(name))
        .sort(),
    };
  } catch (error) {
    return {
      command: `ls ${root}`,
      kind: 'couldNotCheck',
      reason: `the folder could not be listed: ${errorMessage(error)}`,
    };
  }
}

/**
 * How an app without eas.json ships; notApplicable when the repo is no such
 * app. `knownApp` is a repo whose mac-build config already says it is an app:
 * for any other, a read that failed leaves that open, and it says so.
 */
function readNativeApp(root: string, knownApp: boolean): Section<NativeApp> {
  const xcode = topLevelXcode(root);
  const scripts = releaseScripts(root);
  const xcodeProjects = xcode.kind === 'checked' ? xcode.value : [];
  const ships =
    scripts.kind === 'checked'
      ? scripts.value.map((s) => s.name).filter((n) => n.startsWith('ship:'))
      : [];
  if (xcodeProjects.length === 0 && ships.length === 0) {
    const failed = [xcode, scripts].find((s) => s.kind === 'couldNotCheck');
    if (failed == null) {
      return {
        kind: 'notApplicable',
        reason: 'not an app: no eas.json and no mac-build config',
      };
    }
    if (!knownApp) {
      return {
        ...failed,
        reason: `whether this repo is an app is not known: ${failed.reason}`,
      };
    }
  }
  return {
    kind: 'checked',
    value: {
      scripts,
      shipsWith:
        ships.length > 0
          ? {kind: 'checked', value: ships}
          : {
              command:
                scripts.kind === 'couldNotCheck' ? scripts.command : null,
              kind: 'couldNotCheck',
              reason:
                scripts.kind === 'checked'
                  ? 'package.json has no ship:* script'
                  : scripts.reason,
            },
      xcodeProjects,
    },
  };
}

/** REACHING THE DEVICE for one repo's main checkout. Never throws for a repo it cannot read. */
export function collectDevice(
  root: string,
  deps: DeviceDeps,
): Section<DeviceValue> {
  const eas = readJson(join(root, 'eas.json'));
  const mac = readMacBuildConfig(root);
  const native =
    eas.kind === 'absent' ? readNativeApp(root, mac.status !== 'absent') : null;
  if (native != null && native.kind !== 'checked' && mac.status === 'absent') {
    return native;
  }
  const appJson = readJson(join(root, 'app.json'));
  const expo =
    appJson.kind === 'read' ? record(record(appJson.value)?.expo) : null;
  const ios = record(expo?.ios);
  const appJsonChannel = stringOrNull(
    record(record(expo?.updates)?.requestHeaders)?.['expo-channel-name'],
  );
  const configFile = appConfigFile(root);
  let configSetsChannel = false;
  if (configFile != null) {
    try {
      configSetsChannel = readFileSync(join(root, configFile), 'utf8').includes(
        'expo-channel-name',
      );
    } catch {
      // Unreadable: the cautious answer is "set in the app config, not read",
      // never "none set" (D3).
      configSetsChannel = true;
    }
  }

  let profiles: Section<EasProfileItem[]>;
  if (eas.kind === 'absent') {
    profiles = {kind: 'notApplicable', reason: 'no eas.json'};
  } else if (eas.kind === 'unreadable') {
    profiles = {
      command: `cat ${join(root, 'eas.json')}`,
      kind: 'couldNotCheck',
      reason: `eas.json could not be read: ${eas.reason}`,
    };
  } else {
    const parsed = parseProfiles(
      eas.value,
      appJsonChannel,
      configFile,
      configSetsChannel,
    );
    profiles = parsed.ok
      ? {kind: 'checked', value: parsed.profiles}
      : {
          command: `cat ${join(root, 'eas.json')}`,
          kind: 'couldNotCheck',
          reason: parsed.reason,
        };
  }

  const builds: Section<EasBuildsValue> =
    eas.kind === 'absent'
      ? {kind: 'notApplicable', reason: 'no eas.json: no EAS builds'}
      : readBuilds(root, deps);

  const bundleIds = [
    ...new Set(
      [
        stringOrNull(ios?.bundleIdentifier),
        ...(mac.status === 'ok'
          ? [
              mac.config.bundleId,
              ...[...mac.variants.values()].map((v) => v.bundleId),
            ]
          : []),
        ...(builds.kind === 'checked'
          ? builds.value.builds.map((b) => b.bundleId)
          : []),
      ].filter((id): id is string => id != null),
    ),
  ].sort();

  const devices: Section<PairedDeviceItem[]> =
    native?.kind === 'checked'
      ? {
          command: null,
          kind: 'couldNotCheck',
          reason: DEVICES_NOT_LOOKED_AT,
        }
      : eas.kind === 'absent'
        ? {
            kind: 'notApplicable',
            reason: 'no eas.json: this app is not built for iOS devices',
          }
        : devicesSection(deps, bundleIds, builds);

  const macSection: Section<MacVariantItem[]> =
    mac.status === 'absent'
      ? {kind: 'notApplicable', reason: 'no mac-build config'}
      : mac.status === 'ok'
        ? {kind: 'checked', value: macVariants(mac.config, mac.variants, deps)}
        : {
            command: `cat ${mac.path}`,
            kind: 'couldNotCheck',
            reason: `the mac-build config is ${mac.status}: ${mac.reason}`,
          };

  // A missing folder is "none"; one that exists and cannot be read is null.
  let workflows: string[] | null = [];
  const workflowsDir = join(root, '.eas', 'workflows');
  if (existsSync(workflowsDir)) {
    try {
      workflows = readdirSync(workflowsDir)
        .filter((f) => /\.ya?ml$/u.test(f))
        .sort();
    } catch {
      workflows = null;
    }
  }

  return {
    kind: 'checked',
    value: {
      appleTeamId: stringOrNull(ios?.appleTeamId),
      builds,
      bundleIds,
      deviceOwner: NOT_RECORDED,
      devices,
      mac: macSection,
      macScreen: deps.screenLock(),
      ...(native?.kind === 'checked' ? {native: native.value} : {}),
      profiles,
      quota: QUOTA_NOT_READABLE,
      runtime: runtimeSection(root, expo, eas.kind !== 'absent'),
      workflows,
    },
  };
}
