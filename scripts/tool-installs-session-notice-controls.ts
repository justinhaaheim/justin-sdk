#!/usr/bin/env bun
/**
 * Negative controls for tests/tool-installs-session-notice.test.ts
 * (home-base-5igc3.100.7, F3): when the first-prompt installs line speaks and
 * when it stays quiet.
 *
 * Each control breaks one rule in src/tool-install/session-notice.ts, runs
 * only the tests it names (a `bun test -t` pattern over their [NC-…] tags),
 * and requires them to FAIL. The file is restored after every control,
 * whatever happens. A control whose text is not found exactly once is itself
 * a failure, so it cannot pass because the code moved. Last, the whole test
 * file must pass.
 *
 * While this runs, session-notice.ts is briefly wrong in this checkout: do
 * not run `bun run signal`, a test or a commit here until it exits.
 *
 *   bun run test:tool-installs-session-notice:controls [--help]
 */

import {spawnSync} from 'child_process';
import {readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

const ROOT = resolve(import.meta.dirname, '..');
const TEST_FILE = 'tests/tool-installs-session-notice.test.ts';
const SOURCE = 'src/tool-install/session-notice.ts';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'tool-installs-session-notice-controls: break each speak-or-quiet rule tests/tool-installs-session-notice.test.ts guards, run the guarding tests, and require them to fail; then require the whole file to pass. Rewrites src/tool-install/session-notice.ts briefly and restores it.\n',
  );
  process.exit(0);
}

interface Control {
  find: string;
  name: string;
  replace: string;
  /** `bun test -t` pattern: the tests that must fail. */
  test: string;
}

const CONTROLS: Control[] = [
  {
    find: 'Date.parse(instant) >= UNCHECKED_SPEAKS_AFTER_MS',
    name: '(d) the 24-hour line is exclusive: exactly 24 hours stays quiet',
    replace: 'Date.parse(instant) > UNCHECKED_SPEAKS_AFTER_MS',
    test: '\\[NC-d-24h\\]',
  },
  {
    find: 'export const UNCHECKED_SPEAKS_AFTER_MS = 24 * 60 * 60 * 1000;',
    name: '(d) the line moves to 23 hours: 23 h 59 min speaks',
    replace: 'export const UNCHECKED_SPEAKS_AFTER_MS = 23 * 60 * 60 * 1000;',
    test: '\\[NC-d-under\\]',
  },
  {
    find: 'nothing behind.\n  return null;',
    name: 'the rule before the fix: every unknown speaks, so stale but up to date speaks',
    replace: 'nothing behind.\n  return unknownLine(name, status.why);',
    test: '\\[NC-quiet-stale\\]',
  },
  {
    find: 'if (last.headSha === head.sha && last.behindSince != null) {',
    name: '(b) dropped: behind as of the last good check is not said',
    replace:
      'if (last.headSha === head.sha && last.behindSince != null && false) {',
    test: '\\[NC-b-',
  },
  {
    find: "if (record.kind === 'unreadable') return unknownLine(name, status.why);",
    name: '(c) an unreadable record is quiet',
    replace: "if (record.kind === 'unreadable') return null;",
    test: '\\[NC-c-record\\]',
  },
  {
    find: "if (head.kind === 'unreadable') {",
    name: '(c) a HEAD this reader cannot resolve is not said',
    replace: "if (head.kind === 'unreadable' && false) {",
    test: '\\[NC-c-head\\]',
  },
  {
    find: 'return oldEnoughToSpeak(marker.installedAt, now)',
    name: '(d) no record is never said, however old the install',
    replace: 'return false',
    test: '\\[NC-d-never\\]',
  },
  {
    find: 'return oldEnoughToSpeak(marker.installedAt, now)',
    name: 'a new install not checked yet speaks (the rule before the fix)',
    replace: 'return true',
    test: '\\[NC-d-new\\]',
  },
];

function runTests(pattern: string | null): {output: string; status: number} {
  const args = ['test', '--timeout=60000', TEST_FILE];
  if (pattern != null) args.push('-t', pattern);
  const child = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf-8',
  });
  return {
    output: `${child.stdout ?? ''}${child.stderr ?? ''}`,
    status: child.status ?? -1,
  };
}

let failures = 0;
const path = join(ROOT, SOURCE);
for (const control of CONTROLS) {
  const original = readFileSync(path, 'utf8');
  const found = original.split(control.find).length - 1;
  if (found !== 1) {
    process.stdout.write(
      `CONTROL BROKEN  ${control.name}: its text is in ${SOURCE} ${found} times, not once\n`,
    );
    failures += 1;
    continue;
  }
  writeFileSync(path, original.replace(control.find, control.replace));
  let result: {output: string; status: number};
  try {
    result = runTests(control.test);
  } finally {
    writeFileSync(path, original);
  }
  const lines = result.output.split('\n');
  const failLines = lines.filter((line) => line.includes('(fail)'));
  const assertion = lines.find((line) =>
    /^\s+at .*tool-installs-session-notice\.test\.ts:\d+/u.test(line),
  );
  if (result.status !== 0 && failLines.length > 0) {
    process.stdout.write(
      `ok    ${control.name}\n${failLines.map((line) => `      ${line.trim()}`).join('\n')}\n      ${assertion?.trim() ?? ''}\n`,
    );
  } else {
    process.stdout.write(
      `MISSED  ${control.name}: "${control.test}" did not fail (exit ${result.status})\n`,
    );
    failures += 1;
  }
}

const whole = runTests(null);
const summary = whole.output
  .split('\n')
  .filter((line) => /^\s*\d+ (pass|fail)$/u.test(line))
  .map((line) => line.trim())
  .join(', ');
process.stdout.write(
  `${whole.status === 0 ? 'ok   ' : 'FAIL '} restored: the whole file (${summary})\n`,
);
if (whole.status !== 0) failures += 1;
process.stdout.write(
  failures === 0
    ? `all ${CONTROLS.length} controls failed their tests, and the file passes restored\n`
    : `${failures} problem(s)\n`,
);
process.exit(failures === 0 ? 0 : 1);
