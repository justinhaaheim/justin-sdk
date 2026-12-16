#!/usr/bin/env bun
/**
 * Negative controls for the chain budget's heads-ups and brake
 * (home-base-5pvrz.4): each control breaks one rule in the source, runs
 * tests/thread-budget-brake.test.ts, and checks that the test written for that
 * rule fails. The source is restored after every control, whatever happens.
 *
 * `bun run test:budget-brake:controls` runs them all. `--check` only confirms
 * that every line a control edits is still in the source (a control whose code
 * moved is named, never silently skipped). Run it with the Claude Code sandbox
 * off, as every `bun test` here.
 */

import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

interface Control {
  /** A test name that must FAIL with the break in place. */
  expectFail: string;
  file: string;
  find: string;
  name: string;
  replace: string;
  /** The test file to run; default tests/thread-budget-brake.test.ts. */
  testFile?: string;
}

const BRAKE = 'src/thread/budget-brake.ts';
const NOTICE = 'src/thread/budget-notice.ts';

const CONTROLS: Control[] = [
  {
    expectFail: 'the warn heads-up fires once',
    file: NOTICE,
    find: 'if (percent >= input.warnPercent && !warnSent) {',
    name: 'NC1 the warn heads-up repeats',
    replace: 'if (percent >= input.warnPercent) {',
  },
  {
    expectFail: 'a grant raises the level and re-arms both thresholds',
    file: NOTICE,
    find: 'return Math.abs(a - b) < 0.005;',
    name: 'NC2 every budget level counts as the same (a grant never re-arms)',
    replace: 'return a === a && b === b;',
  },
  {
    expectFail: 'a mayor chain is never denied',
    file: BRAKE,
    find: "if (verdict.isMayor) return 'allowMayor';",
    name: 'NC3 the mayor is braked like any chain',
    replace: '',
  },
  {
    expectFail: 'an attended chain is never denied',
    file: BRAKE,
    find: "if (verdict.attendance === 'attended') return 'allowAttended';",
    name: 'NC4 an attended chain is braked',
    replace: '',
  },
  {
    expectFail: 'the allow-list passes while paused',
    file: BRAKE,
    find: 'if (call.toolName != null && BUDGET_BRAKE_TOOLS.has(call.toolName)) {',
    name: 'NC5 no tool is on the allow-list',
    replace: 'if (call.toolName != null && call.toolName === "none") {',
  },
  {
    expectFail: 'the session is in no chain: allowed',
    file: BRAKE,
    find: "if (verdict.kind === 'unknown') return 'allowUnknown';",
    name: 'NC6 unknown is treated as over (quota-brake D10)',
    replace: "if (verdict.kind === 'unknown') return 'deny';",
  },
  {
    expectFail: 'a grant newer than the cached decision lifts the brake',
    file: BRAKE,
    find: 'if (input.grantsSize == null || input.grantsSize !== state.grantsSize) {',
    name: 'NC7 a new grant does not force a recompute',
    replace: 'if (input.grantsSize == null) {',
  },
  {
    expectFail: 'TOLD BEFORE PAUSED',
    file: NOTICE,
    find: 'export const TOLD_BEFORE_PAUSE_MINUTES = 15;',
    name: 'NC8 no wait after the 100 % heads-up',
    replace: 'export const TOLD_BEFORE_PAUSE_MINUTES = 0;',
  },
  {
    expectFail: 'mode off: one knob read, nothing measured',
    file: BRAKE,
    find: "if (knobs.mode === 'off') return NOTHING;",
    name: 'NC9 mode off still measures',
    replace: '',
  },
  {
    expectFail: 'word for word',
    file: NOTICE,
    find: "'This is a heads-up, not a stop. Keep working on what you are doing. There is no hidden limit to anticipate.',",
    name: 'NC10 the heads-up wording drifts',
    replace:
      "'This is a heads-up. Keep working on what you are doing. There is no hidden limit to anticipate.',",
  },
  {
    expectFail: 'a session the chain budget has paused is let stop',
    file: 'src/thread/stop-check.ts',
    find: "if (inputs.budgetPaused === true) return pass('budgetPaused');",
    name: 'NC11 stop-check ignores the budget brake state (home-base-5pvrz.5)',
    replace: '',
    testFile: 'tests/thread-stop-check.test.ts',
  },
  {
    expectFail: 'budget paused',
    file: 'src/thread/trim-guard.ts',
    find: "if (gate.budgetPaused === true) return pass('budgetPaused');",
    name: 'NC12 the trim guard ignores the budget brake state (home-base-5pvrz.5)',
    replace: '',
    testFile: 'tests/thread-trim-guard.test.ts',
  },
  {
    expectFail: 'the cached state says paused after a deny',
    file: BRAKE,
    find: "action === 'deny' ? true : action === 'allowListed' ? state.paused : false;",
    name: 'NC13 the brake never records a pause (home-base-5pvrz.5)',
    replace: 'false;',
  },
  {
    expectFail: 'notify mode: the 100 % heads-up is the beta text',
    file: NOTICE,
    find: "if (input.mode === 'enforce') {",
    name: 'NC14 the notice is mode-blind: notify gets the enforce text and is told tool calls will pause (home-base-5igc3.68.2, 5igc3.92)',
    replace: 'if (true) {',
  },
  {
    expectFail: 'enforce mode: the 100 % heads-up names the pause',
    file: NOTICE,
    find: "if (input.mode === 'enforce') {",
    name: 'NC15 enforce gets the beta text and is not told about the pause (home-base-5igc3.68.2, 5igc3.92)',
    replace: 'if (false) {',
  },
  {
    expectFail: 'a mayor chain is told it is never paused',
    file: NOTICE,
    find: 'if (input.isMayor) return',
    name: 'NC16 in enforce, a mayor chain gets the non-mayor 100 % line (home-base-5igc3.68.2)',
    replace: 'if (input.isMayor && false) return',
  },
  {
    expectFail:
      'notify mode: the 100 % heads-up is the beta text, word for word',
    file: NOTICE,
    find: "'Budget requests are for experimentation only and should be considered strictly non-blocking until further notice.',",
    name: "NC17 Justin's beta wording drifts (home-base-5igc3.92)",
    replace:
      "'Budget requests are for experimentation only and should be considered non-blocking until further notice.',",
  },
];

const root = join(import.meta.dir, '..');
const checkOnly = process.argv.includes('--check');
if (process.argv.includes('--help')) {
  process.stdout.write(
    'budget-brake-controls: break each rule of the budget brake, run its tests, expect the named test to fail, restore.\n\n  --check   only confirm every edited line is still in the source\n',
  );
  process.exit(0);
}

let bad = 0;
for (const control of CONTROLS) {
  const path = join(root, control.file);
  const original = readFileSync(path, 'utf8');
  if (!original.includes(control.find)) {
    process.stdout.write(
      `MOVED  ${control.name}: its line is not in ${control.file}\n`,
    );
    bad += 1;
    continue;
  }
  if (checkOnly) {
    process.stdout.write(`ok     ${control.name}\n`);
    continue;
  }
  try {
    writeFileSync(path, original.replace(control.find, control.replace));
    const run = spawnSync(
      process.execPath,
      ['test', control.testFile ?? 'tests/thread-budget-brake.test.ts'],
      {cwd: root, encoding: 'utf8'},
    );
    const output = `${run.stdout}${run.stderr}`;
    const failed = output
      .split('\n')
      .filter((line) => line.startsWith('(fail)'));
    const caught = failed.some((line) => line.includes(control.expectFail));
    process.stdout.write(
      `${caught ? 'CAUGHT' : 'MISSED'} ${control.name}\n${failed.map((line) => `         ${line}`).join('\n')}\n`,
    );
    if (!caught) bad += 1;
  } finally {
    writeFileSync(path, original);
  }
}
process.stdout.write(
  bad === 0
    ? `\nAll ${CONTROLS.length} controls ${checkOnly ? 'in place' : 'caught'}.\n`
    : `\n${bad} control(s) failed.\n`,
);
process.exit(bad === 0 ? 0 : 1);
