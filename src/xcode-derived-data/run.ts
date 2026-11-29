/**
 * xcode-derived-data — make an app checkout keep Xcode's derived data inside
 * the checkout, so a worktree's build output goes when the worktree goes
 * (home-base-qxz04.30.1; Justin chose this on 2026-11-28).
 *
 * Measured 2026-11-28 with `xcodebuild -showBuildSettings` on a scratch copy of
 * a real Expo workspace: xcodebuild follows `WorkspaceSettings.xcsettings` in
 * the workspace's PER-USER folder (`xcuserdata/<user>.xcuserdatad/`) and
 * ignores the same file in `xcshareddata/`. With the four keys below, BUILD_DIR
 * moved from `~/Library/Developer/Xcode/DerivedData/<Name>-<hash>` to
 * `<checkout>/.xcode-derived-data/<Name>`.
 *
 * `expo run:ios` has no flag for this, which is why it is a settings file.
 * `expo prebuild --clean` deletes `ios/` and the file with it, so a repo calls
 * this after every prebuild and before the build. It is opt-in per call on
 * purpose: `mac-build` finds its app in ~/Library DerivedData and must not be
 * redirected.
 *
 * Every function takes the checkout as a parameter; only command.ts defaults
 * it to the current directory.
 */

import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, writeFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {dirname, join} from 'node:path';

/** The folder, beside `ios/`, that holds the checkout's derived data. */
export const DERIVED_DATA_DIR = '.xcode-derived-data';

/** The keys written. The location is relative to the workspace's folder, `ios/`. */
export const WORKSPACE_SETTINGS: Readonly<Record<string, string>> = {
  BuildLocationStyle: 'UseAppPreferences',
  CustomBuildLocationType: 'RelativeToDerivedData',
  DerivedDataCustomLocation: `../${DERIVED_DATA_DIR}`,
  DerivedDataLocationStyle: 'WorkspaceRelativePath',
};

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_NO_WORKSPACE = 3;
export const EXIT_SEVERAL_WORKSPACES = 4;

export type Outcome =
  | {exitCode: number; kind: 'refused'; reason: string}
  | {
      changedKeys: string[];
      exitCode: 0;
      file: string;
      kind: 'done' | 'would-write';
    };

const EMPTY_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict/>
</plist>
`;

/** The one `.xcworkspace` under `<checkout>/ios`, or why there is not exactly one. */
export function findWorkspace(
  checkout: string,
): {exitCode: number; reason: string} | {workspace: string} {
  const iosDir = join(checkout, 'ios');
  let names: string[];
  try {
    names = readdirSync(iosDir);
  } catch (error) {
    return {
      exitCode: EXIT_NO_WORKSPACE,
      reason: `could not list ${iosDir} (${(error as Error).message}): run the prebuild first`,
    };
  }
  const workspaces = names.filter((name) => name.endsWith('.xcworkspace'));
  const only = workspaces[0];
  if (only == null) {
    return {
      exitCode: EXIT_NO_WORKSPACE,
      reason: `${iosDir} holds no .xcworkspace: run the prebuild (and pod install) first`,
    };
  }
  if (workspaces.length > 1) {
    return {
      exitCode: EXIT_SEVERAL_WORKSPACES,
      reason: `${iosDir} holds ${String(workspaces.length)} workspaces (${workspaces.join(', ')}); this command writes one and will not guess which`,
    };
  }
  return {workspace: join(iosDir, only)};
}

export function settingsFile(workspace: string, user: string): string {
  return join(
    workspace,
    'xcuserdata',
    `${user}.xcuserdatad`,
    'WorkspaceSettings.xcsettings',
  );
}

/** One key of a plist as text: null when the key is absent, a reason when unreadable. */
function readKey(
  file: string,
  key: string,
): {reason: string} | {value: string | null} {
  const run = spawnSync('plutil', ['-extract', key, 'raw', '-o', '-', file], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (run.error != null)
    return {reason: `plutil did not run: ${run.error.message}`};
  if (run.status === 0) return {value: run.stdout.trim()};
  // plutil exits 1 both for a missing key and for a file it cannot parse; its
  // message tells them apart.
  const message = `${run.stdout}${run.stderr}`.trim();
  if (/no value at that key path|invalid key path/i.test(message)) {
    return {value: null};
  }
  return {reason: `plutil could not read ${file}: ${message}`};
}

/**
 * Writes the four keys into the checkout's per-user workspace settings, keeping
 * any other key already there, then reads each one back.
 */
export function keepDerivedDataInCheckout(
  checkout: string,
  options: {dryRun: boolean; user?: string},
): Outcome {
  const found = findWorkspace(checkout);
  if ('reason' in found) return {...found, kind: 'refused'};
  const user = options.user ?? userInfo().username;
  const file = settingsFile(found.workspace, user);

  const changedKeys: string[] = [];
  if (!existsSync(file)) {
    changedKeys.push(...Object.keys(WORKSPACE_SETTINGS));
  } else {
    for (const [key, wanted] of Object.entries(WORKSPACE_SETTINGS)) {
      const read = readKey(file, key);
      if ('reason' in read) {
        return {exitCode: EXIT_FAILED, kind: 'refused', reason: read.reason};
      }
      if (read.value !== wanted) changedKeys.push(key);
    }
  }
  if (options.dryRun) {
    return {changedKeys, exitCode: EXIT_OK, file, kind: 'would-write'};
  }
  if (changedKeys.length === 0) {
    return {changedKeys, exitCode: EXIT_OK, file, kind: 'done'};
  }

  try {
    if (!existsSync(file)) {
      mkdirSync(dirname(file), {recursive: true});
      writeFileSync(file, EMPTY_PLIST);
    }
  } catch (error) {
    return {
      exitCode: EXIT_FAILED,
      kind: 'refused',
      reason: `could not create ${file}: ${(error as Error).message}`,
    };
  }
  for (const key of changedKeys) {
    const wanted = WORKSPACE_SETTINGS[key] ?? '';
    const run = spawnSync(
      'plutil',
      ['-replace', key, '-string', wanted, file],
      {encoding: 'utf8', timeout: 10_000},
    );
    if (run.error != null || run.status !== 0) {
      return {
        exitCode: EXIT_FAILED,
        kind: 'refused',
        reason: `plutil could not set ${key} in ${file}: ${run.error?.message ?? `${run.stdout}${run.stderr}`.trim()}`,
      };
    }
  }
  // Read back: the write is not reported as done on plutil's exit code alone.
  for (const [key, wanted] of Object.entries(WORKSPACE_SETTINGS)) {
    const read = readKey(file, key);
    if ('reason' in read || read.value !== wanted) {
      return {
        exitCode: EXIT_FAILED,
        kind: 'refused',
        reason: `${file} does not hold ${key}=${wanted} after the write`,
      };
    }
  }
  return {changedKeys, exitCode: EXIT_OK, file, kind: 'done'};
}

/** What the command prints for an outcome. */
export function describeOutcome(outcome: Outcome, checkout: string): string {
  const target = join(checkout, DERIVED_DATA_DIR);
  if (outcome.kind === 'refused') {
    return `[xcode-derived-data] FAIL: ${outcome.reason}`;
  }
  if (outcome.kind === 'would-write') {
    return outcome.changedKeys.length === 0
      ? `[xcode-derived-data] dry run: nothing to write, ${outcome.file} already sends derived data to ${target}`
      : `[xcode-derived-data] dry run: would set ${outcome.changedKeys.join(', ')} in ${outcome.file}, sending derived data to ${target}`;
  }
  return outcome.changedKeys.length === 0
    ? `[xcode-derived-data] already in place: builds of this checkout put derived data in ${target}`
    : `[xcode-derived-data] wrote ${outcome.file}: builds of this checkout now put derived data in ${target}`;
}
