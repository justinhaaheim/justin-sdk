#!/usr/bin/env bun
/**
 * Negative controls for tests/tool-install-swap.test.ts
 * (home-base-5igc3.100.5): `tool install`, `upgrade` and `rollback`.
 *
 * Each control breaks one safety rule in src/tool-install/install.ts, runs
 * only the test that guards it, and requires it to FAIL on that rule. The
 * file is restored after every control, whatever happens. A control whose
 * text is not found exactly once is itself a failure, so it cannot pass
 * because the code moved. Last, the whole test file must pass.
 *
 * While this runs, install.ts is briefly wrong in this checkout: do not run
 * `bun run signal`, a test or a commit here until it exits.
 *
 *   bun run test:tool-install-swap:controls [--help]
 */

import {spawnSync} from 'child_process';
import {readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

const ROOT = resolve(import.meta.dirname, '..');
const TEST_FILE = 'tests/tool-install-swap.test.ts';
const ENGINE = 'src/tool-install/install.ts';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'tool-install-swap-controls: break each safety rule tests/tool-install-swap.test.ts guards, run the guarding test, and require it to fail; then require the whole file to pass. Rewrites src/tool-install/install.ts briefly and restores it.\n',
  );
  process.exit(0);
}

interface Control {
  find: string;
  name: string;
  replace: string;
  /** `bun test -t` pattern: the test that must fail. */
  test: string;
}

const CONTROLS: Control[] = [
  {
    find: "if (ran.kind === 'failed') {",
    name: 'a failed setup or check is ignored, so it swaps',
    replace: "if (ran.kind === 'failed' && false) {",
    test: 'a failed setup or a failed check leaves current/ untouched',
  },
  {
    find: 'appendFileSync(folder.log,',
    name: 'the log line lands in another file of <name>/',
    replace: "appendFileSync(join(folder.toolDir, 'samples.jsonl'),",
    test: 'every other file survives, byte for byte',
  },
  {
    find: "if (state.kind === 'other') {\n      return {\n        refusal: `${folder.prev} is not a git clone",
    name: 'a prev/ without .git is treated as absent',
    replace:
      "if (state.kind === 'other' && false) {\n      return {\n        refusal: `${folder.prev} is not a git clone",
    test: 'a prev/ without .git is refused',
  },
  {
    find: 'if (record.dirty) {',
    name: 'a dirty install is upgraded anyway',
    replace: 'if (record.dirty && false) {',
    test: 'refused when current/ has uncommitted changes',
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
const path = join(ROOT, ENGINE);
for (const control of CONTROLS) {
  const original = readFileSync(path, 'utf8');
  const found = original.split(control.find).length - 1;
  if (found !== 1) {
    process.stdout.write(
      `CONTROL BROKEN  ${control.name}: its text is in ${ENGINE} ${found} times, not once\n`,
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
  const failLine = lines.find((line) => line.includes('(fail)'));
  const assertion = lines.find((line) =>
    /^\s+at .*tool-install-swap\.test\.ts:\d+/u.test(line),
  );
  if (result.status !== 0 && failLine != null) {
    process.stdout.write(
      `ok    ${control.name}\n      ${failLine.trim()}\n      ${assertion?.trim() ?? ''}\n`,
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
    ? `all ${CONTROLS.length} controls failed their test, and the file passes restored\n`
    : `${failures} problem(s)\n`,
);
process.exit(failures === 0 ? 0 : 1);
