/**
 * xcode-derived-data in-checkout (home-base-qxz04.30.1). Drives temp checkouts
 * and the real `plutil`, so it runs on macOS only. It never touches a real
 * workspace: every checkout is under the test's temp folder.
 */

import {describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

import {
  describeOutcome,
  EXIT_FAILED,
  EXIT_NO_WORKSPACE,
  EXIT_SEVERAL_WORKSPACES,
  keepDerivedDataInCheckout,
  settingsFile,
  WORKSPACE_SETTINGS,
} from '../src/xcode-derived-data/run';

const USER = 'tester';

function checkoutWith(workspaces: readonly string[]): string {
  const checkout = mkdtempSync(join(tmpdir(), 'xcode-derived-data-'));
  for (const name of workspaces) {
    mkdirSync(join(checkout, 'ios', name), {recursive: true});
  }
  return checkout;
}

function key(file: string, name: string): string {
  const run = spawnSync('plutil', ['-extract', name, 'raw', '-o', '-', file], {
    encoding: 'utf8',
  });
  return run.stdout.trim();
}

describe('keepDerivedDataInCheckout', () => {
  test('writes the four keys into the per-user settings file and reads them back', () => {
    const checkout = checkoutWith(['App.xcworkspace']);
    const outcome = keepDerivedDataInCheckout(checkout, {
      dryRun: false,
      user: USER,
    });
    const file = settingsFile(join(checkout, 'ios/App.xcworkspace'), USER);
    expect(outcome).toEqual({
      changedKeys: Object.keys(WORKSPACE_SETTINGS),
      exitCode: 0,
      file,
      kind: 'done',
    });
    expect(file).toContain('xcuserdata/tester.xcuserdatad/');
    for (const [name, value] of Object.entries(WORKSPACE_SETTINGS)) {
      expect(key(file, name)).toBe(value);
    }
    expect(key(file, 'DerivedDataCustomLocation')).toBe(
      '../.xcode-derived-data',
    );
  });

  test('a second run changes nothing', () => {
    const checkout = checkoutWith(['App.xcworkspace']);
    keepDerivedDataInCheckout(checkout, {dryRun: false, user: USER});
    const file = settingsFile(join(checkout, 'ios/App.xcworkspace'), USER);
    const before = readFileSync(file, 'utf8');
    const again = keepDerivedDataInCheckout(checkout, {
      dryRun: false,
      user: USER,
    });
    expect(again.kind).toBe('done');
    expect('changedKeys' in again ? again.changedKeys : null).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(describeOutcome(again, checkout)).toContain('already in place');
  });

  test('keeps the other keys of an existing settings file and fixes a wrong one', () => {
    const checkout = checkoutWith(['App.xcworkspace']);
    const file = settingsFile(join(checkout, 'ios/App.xcworkspace'), USER);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PreviewsEnabled</key><string>kept</string>
<key>DerivedDataLocationStyle</key><string>Default</string>
</dict></plist>`,
    );
    const outcome = keepDerivedDataInCheckout(checkout, {
      dryRun: false,
      user: USER,
    });
    expect(outcome.kind).toBe('done');
    expect(key(file, 'PreviewsEnabled')).toBe('kept');
    expect(key(file, 'DerivedDataLocationStyle')).toBe('WorkspaceRelativePath');
  });

  test('a dry run writes nothing', () => {
    const checkout = checkoutWith(['App.xcworkspace']);
    const outcome = keepDerivedDataInCheckout(checkout, {
      dryRun: true,
      user: USER,
    });
    expect(outcome.kind).toBe('would-write');
    expect(
      existsSync(settingsFile(join(checkout, 'ios/App.xcworkspace'), USER)),
    ).toBe(false);
    expect(describeOutcome(outcome, checkout)).toContain('dry run: would set');
  });

  test('no ios folder, no workspace and several workspaces are refusals with their own exit codes', () => {
    const noIos = keepDerivedDataInCheckout(
      mkdtempSync(join(tmpdir(), 'xcode-derived-data-')),
      {dryRun: false, user: USER},
    );
    expect(noIos).toMatchObject({exitCode: EXIT_NO_WORKSPACE, kind: 'refused'});

    const empty = checkoutWith([]);
    mkdirSync(join(empty, 'ios'), {recursive: true});
    expect(
      keepDerivedDataInCheckout(empty, {dryRun: false, user: USER}),
    ).toMatchObject({exitCode: EXIT_NO_WORKSPACE, kind: 'refused'});

    const several = checkoutWith(['A.xcworkspace', 'B.xcworkspace']);
    const outcome = keepDerivedDataInCheckout(several, {
      dryRun: false,
      user: USER,
    });
    expect(outcome).toMatchObject({
      exitCode: EXIT_SEVERAL_WORKSPACES,
      kind: 'refused',
    });
    expect(describeOutcome(outcome, several)).toContain('FAIL');
    expect(
      existsSync(settingsFile(join(several, 'ios/A.xcworkspace'), USER)),
    ).toBe(false);
  });

  test('a settings file that is not a plist is a failure, never overwritten', () => {
    const checkout = checkoutWith(['App.xcworkspace']);
    const file = settingsFile(join(checkout, 'ios/App.xcworkspace'), USER);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, 'not a plist');
    const outcome = keepDerivedDataInCheckout(checkout, {
      dryRun: false,
      user: USER,
    });
    expect(outcome).toMatchObject({exitCode: EXIT_FAILED, kind: 'refused'});
    expect(readFileSync(file, 'utf8')).toBe('not a plist');
  });
});
