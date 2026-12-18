#!/usr/bin/env bun
/**
 * Negative controls for tests/tool-installs.test.ts (home-base-5igc3.100.2).
 *
 * Each control breaks one rule in the source (the stale check, the failed
 * fetch, the HEAD comparison, the behindSince carry, ...), runs only the
 * test that guards that rule, and requires it to FAIL. The source file is
 * restored after every control, whatever happens. A control whose text is
 * not found exactly once is itself a failure, so a control cannot pass
 * because the code it breaks has moved. Last, the whole file must pass.
 *
 * While this runs, the source files it mutates are briefly wrong in this
 * checkout: do not run `bun run signal`, a test or a commit here until it
 * exits.
 *
 *   bun run test:tool-installs:controls [--help]
 */

import {spawnSync} from 'child_process';
import {readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

const ROOT = resolve(import.meta.dirname, '..');
const TEST_FILE = 'tests/tool-installs.test.ts';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'tool-installs-controls: break each rule tests/tool-installs.test.ts guards, run the guarding test, and require it to fail; then require the whole file to pass. Rewrites src/tool-install/*.ts briefly and restores each file.\n',
  );
  process.exit(0);
}

interface Control {
  file: string;
  find: string;
  name: string;
  replace: string;
  /** `bun test -t` pattern: the test that must fail. */
  test: string;
}

const READER = 'src/tool-install/tool-installs.ts';
const FETCH = 'src/tool-install/fetch.ts';
const GIT = 'src/tool-install/git.ts';
const RUN = 'src/tool-install/run.ts';

const CONTROLS: Control[] = [
  {
    file: READER,
    find: "if (read.kind === 'absent') {",
    name: 'no record reads current',
    replace: "if (read.kind === 'absent') { return {kind: 'current'};",
    test: 'no record: unknown',
  },
  {
    file: READER,
    find: "if (read.kind === 'unreadable') {",
    name: 'an unreadable record reads current',
    replace: "if (read.kind === 'unreadable') { return {kind: 'current'};",
    test: 'an unreadable record: unknown',
  },
  {
    file: READER,
    find: "if (record.result === 'failed') {",
    name: 'a failed fetch reads current',
    replace: "if (record.result === 'failed') { return {kind: 'current'};",
    test: 'an unreachable remote',
  },
  {
    file: READER,
    find: 'if (ageMs > STALE_AFTER_MS) {',
    name: 'the stale check returns current',
    replace: 'if (ageMs > STALE_AFTER_MS) { return {kind: "current"};',
    test: 'a stale record',
  },
  {
    file: READER,
    find: 'if (ageMs < -FUTURE_TOLERANCE_MS) {',
    name: 'a future record is trusted',
    replace: 'if (false) {',
    test: 'a record dated in the future',
  },
  {
    file: READER,
    find: 'if (head.sha !== record.headSha) {',
    name: 'a moved HEAD is not compared',
    replace: 'if (false) {',
    test: 'a HEAD that moved',
  },
  {
    file: READER,
    find: 'if (record.name !== name) {',
    name: 'a record for another install is trusted',
    replace: 'if (false) {',
    test: 'a record for another install',
  },
  {
    file: READER,
    find: 'return carriedBehindSince(input) ?? input.checkedAt;',
    name: 'behindSince is never carried',
    replace: 'return input.checkedAt;',
    test: 'behindSince is carried',
  },
  {
    file: FETCH,
    find: ': carriedBehindSince({headSha: measured.headSha, name, previous}),',
    name: 'a failed fetch drops behindSince',
    replace: ': null,',
    test: 'behindSince is carried',
  },
  {
    file: FETCH,
    find: 'const written = writeToolInstallRecord(deps.recordDir, record);\n  return {\n    error: measured.error,',
    name: 'a failed fetch leaves the old record standing',
    replace:
      "const written = {kind: 'written' as const, path: ''};\n  return {\n    error: measured.error,",
    test: 'an unreachable remote',
  },
  // ─── retries (home-base-5igc3.100.7 F4) ───
  {
    file: RUN,
    find: 'attempts: FETCH_RETRY_ATTEMPTS,',
    name: 'no retry: one attempt per install',
    replace: 'attempts: 1,',
    test: 'a fetch that fails once',
  },
  {
    file: FETCH,
    find: '} else if (final) {',
    name: 'an earlier failed attempt writes a failed record',
    replace:
      '} else if (recordFailure(deps, tried).kind === "failed" && final) {',
    test: 'between attempts the record is untouched',
  },
  {
    file: FETCH,
    find: 'policy.delaysMs[Math.min(attempt - 1, policy.delaysMs.length - 1)]',
    name: 'every wait is the first delay',
    replace: 'policy.delaysMs[0]',
    test: 'a fetch that fails three times',
  },
  {
    file: FETCH,
    find: 'entry.outcome = tried;',
    name: 'an install that worked is fetched again',
    replace: 'entry.outcome = tried;\n        if (!final) failing.push(entry);',
    test: 'only the installs whose fetch failed are retried',
  },
  {
    file: RUN,
    find: "install.kind === 'install',",
    name: 'a broken install is fetched and retried',
    replace: 'true,',
    test: 'only the installs whose fetch failed are retried',
  },
  {
    file: FETCH,
    find: '.some((entry) => entry.slice(3) !== INSTALLED_MARKER_FILE);',
    name: '.installed.json counts as a local change',
    replace: '.some(() => true);',
    test: 'up to date: behind 0',
  },
  {
    file: FETCH,
    find: '.some((entry) => entry.slice(3) !== INSTALLED_MARKER_FILE);',
    name: 'a changed tracked file is not a local change',
    replace: '.some(() => false);',
    test: 'a dirty install',
  },
  {
    file: READER,
    find: "if (errorCode(error) !== 'ENOENT') throw error;\n      return {\n        currentDir,",
    name: 'a missing marker is skipped silently',
    replace:
      "if (errorCode(error) !== 'ENOENT') throw error;\n      return null; return {\n        currentDir,",
    test: 'a clone with a missing or unparseable marker',
  },
  {
    file: READER,
    find: 'current = lstatSync(currentDir);',
    name: 'a symlinked current/ counts',
    replace: 'current = statSync(currentDir);',
    test: 'only a real current/ clone',
  },
  {
    file: READER,
    find: 'const packed = packedRef(gitDir, ref);',
    name: 'packed-refs is not read',
    replace: 'const packed = null as string | null;',
    test: 'readHeadSha reads HEAD without git',
  },
  {
    file: GIT,
    find: 'const gitPath = options.gitPath ?? GIT_PATH;',
    name: 'git is found on PATH',
    replace: "const gitPath = options.gitPath ?? 'git';",
    test: 'never runs a decoy git',
  },
  {
    file: GIT,
    find: 'timeout: options.timeoutMs,',
    name: 'no timeout',
    replace: '',
    test: 'past its timeout',
  },
  {
    file: RUN,
    find: 'return allWorked ? 0 : 1;',
    name: 'a broken install does not fail --all',
    replace: 'return 0;',
    test: '--all fetches every install',
  },
  {
    file: READER,
    find: "import {join, resolve} from 'path';",
    name: 'the reader imports child_process',
    replace: "import {join, resolve} from 'path';\nimport 'child_process';",
    test: 'the exported reader imports',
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

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

let failures = 0;
for (const control of CONTROLS) {
  const path = join(ROOT, control.file);
  const original = readFileSync(path, 'utf8');
  const found = count(original, control.find);
  if (found !== 1) {
    process.stdout.write(
      `CONTROL BROKEN  ${control.name}: its text is in ${control.file} ${found} times, not once\n`,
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
  const failLine = result.output
    .split('\n')
    .find((line) => line.includes('(fail)'));
  if (result.status !== 0 && failLine != null) {
    process.stdout.write(`ok    ${control.name}\n      ${failLine.trim()}\n`);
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
    ? `all ${CONTROLS.length} controls failed their test, and the file passes restored\n`
    : `${failures} problem(s)\n`,
);
process.exit(failures === 0 ? 0 : 1);
