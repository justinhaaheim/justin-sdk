#!/usr/bin/env bun
/**
 * Negative controls for justin-loop's `--keep-final-session` (D19,
 * home-base-4k2kc.1), for its cross-run guard and F1 fix (D20,
 * home-base-4k2kc.2), and for the e2e's K7 assertions (home-base-4k2kc.3):
 * each control breaks one line of the rule, runs its test file
 * (tests/justin-loop-keep.test.ts, for D20
 * tests/justin-loop-kept-predecessor.test.ts, for K7
 * tests/e2e-justin-loop-replay.test.ts), and checks that EVERY test named for
 * that line fails. The source is restored after every control, whatever
 * happens.
 *
 * `bun run test:keep-final-session:controls` runs them all. `--check` only
 * confirms that every line a control edits is still in the source (a control
 * whose code moved is named, never silently skipped). Until it exits, the
 * source files are mutated: run no signal, test or commit in this checkout
 * meanwhile.
 */

import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

interface Control {
  /** Test names that must ALL fail with the break in place. */
  expectFail: string[];
  file: string;
  find: string;
  name: string;
  replace: string;
  /** The test file to run. Default: TEST_FILE (D19's). */
  testFile?: string;
}

const RUNNER = 'src/justin-loop/runner.ts';
const CLI = 'src/cli-main.ts';
const TEST_FILE = 'tests/justin-loop-keep.test.ts';
/** D20 (home-base-4k2kc.2): the cross-run guard (K6) and F1. */
const GUARD_TEST_FILE = 'tests/justin-loop-kept-predecessor.test.ts';
/** K7 (home-base-4k2kc.3): the e2e's assertions, replayed. */
const E2E = 'scripts/e2e-justin-loop.ts';
const E2E_AGENTS = 'scripts/e2e-justin-loop-agents.ts';
const REPLAY_TEST_FILE = 'tests/e2e-justin-loop-replay.test.ts';

const KEEP_CONDITION =
  "if (\n      opts.keepFinalSession &&\n      run.ending.kind === 'ended' &&\n      run.ending.row === 'done'\n    ) {";
const EARLY_READ = `${KEEP_CONDITION}\n      const early = decideAfterSession(scanHandoffBeads(cwd, deps.br), label);`;

/** The D20 runner tests that must go red when a refusal does not happen. */
const REFUSALS = [
  'kept and present: exit 2, no dispatch',
  'kept and present while working',
  'id-less BACKGROUND row in the listing',
  'the listing is unreadable',
  'the row carries no fullSessionId: refused',
];
const PRESENT = [
  'kept and present: exit 2, no dispatch',
  'kept and present while working',
];
const NOT_KEPT = [
  'not kept (stopped)',
  'not kept (unverified)',
  'not kept (a row with no stopOutcome field)',
  'an older KEPT row behind a newer stopped row with the same label: not kept',
];

const CONTROLS: Control[] = [
  {
    expectFail: [
      'blocked: keep or stop',
      'a BLOCKED handoff as the last allowed session is stopped',
    ],
    file: RUNNER,
    find: "if (verdict.kind === 'blocked') return {kind: 'stop'};",
    name: 'NC1 a blocked handoff is kept as the last allowed session',
    replace: '',
  },
  {
    expectFail: [
      'enforce/no-handoff: keep or stop',
      'enforce/invalid-handoff: keep or stop',
      'no handoff with --handoff-retries above 0',
    ],
    file: RUNNER,
    find: "if (verdict.kind === 'enforce' && handoffRetries > 0) return {kind: 'stop'};",
    name: 'NC2 a session about to be demanded is kept',
    replace: '',
  },
  {
    expectFail: [
      'done: keep or stop',
      'a keep always says why',
      'done, not the last allowed session',
    ],
    file: RUNNER,
    find: "if (verdict.kind === 'done') {",
    name: 'NC3 a done handoff is kept only as the last allowed session',
    replace: "if (verdict.kind === 'done' && lastAllowed) {",
  },
  {
    expectFail: [
      'continue: keep or stop',
      'multiple: keep or stop',
      'br-unavailable: keep or stop',
      'the session is kept: no `claude stop`',
      'continue, the last allowed session',
      'multiple, the last allowed session',
      'br unavailable, the last allowed session',
    ],
    file: RUNNER,
    find: '  if (lastAllowed) {',
    name: 'NC4 the last allowed session is never kept',
    replace: '  if (lastAllowed && Number.NaN > 0) {',
  },
  {
    expectFail: ['a run that picks up a handoff keeps its one session'],
    file: RUNNER,
    find: 'lastAllowed: i === opts.maxSessions,',
    name: "NC5 last allowed is judged by the arc's number n, not the run's position i",
    replace: 'lastAllowed: n === opts.maxSessions,',
  },
  {
    expectFail: [
      'timeout: stopped and verified',
      'handoff-settled: stopped and verified',
      'blocked-timeout: stopped and verified',
      'agents-unreadable: stopped (unverified)',
    ],
    file: RUNNER,
    find: KEEP_CONDITION,
    name: 'NC6 the flag applies to every ending, not only `ended`',
    replace: 'if (opts.keepFinalSession) {',
  },
  {
    expectFail: [
      'the default: the stop comes BEFORE any bead read',
      '--keep-final-session false: the stop comes BEFORE any bead read',
    ],
    file: RUNNER,
    find: EARLY_READ,
    name: 'NC7 the early bead read happens with the flag off too',
    replace:
      "const earlyAnyway =\n      run.ending.kind === 'ended' && run.ending.row === 'done'\n        ? decideAfterSession(scanHandoffBeads(cwd, deps.br), label)\n        : null;\n    if (opts.keepFinalSession && earlyAnyway != null) {\n      const early = earlyAnyway;",
  },
  {
    expectFail: [
      'the session is kept: no `claude stop`',
      'session 1 is stopped and verified before session 2 is dispatched',
    ],
    file: RUNNER,
    find: 'keptVerdict ?? decideAfterSession(scanHandoffBeads(cwd, deps.br), label);',
    name: 'NC8 a kept session’s beads are read a second time',
    replace:
      'decideAfterSession(scanHandoffBeads(cwd, deps.br), label) ?? keptVerdict;',
  },
  {
    expectFail: [
      'only verified-gone outcomes pass',
      'continue, the last allowed session',
      'a run that picks up a handoff keeps its one session',
    ],
    file: RUNNER,
    find: "return !(outcome === 'kept' && lastAllowed);",
    name: 'NC9 the spawn guard refuses a kept last allowed session (no K5 exception)',
    replace: 'return true;',
  },
  {
    expectFail: ['only verified-gone outcomes pass'],
    file: RUNNER,
    find: "return !(outcome === 'kept' && lastAllowed);",
    name: 'NC10 the spawn guard lets a kept session through anywhere',
    replace: "return outcome !== 'kept';",
  },
  {
    expectFail: [
      '`kept` is never verified gone',
      'only verified-gone outcomes pass',
    ],
    file: RUNNER,
    find: "return outcome === 'already-gone' || outcome === 'stopped';",
    name: 'NC11 `kept` counts as verified gone',
    replace:
      "return outcome === 'already-gone' || outcome === 'stopped' || outcome === 'kept';",
  },
  {
    expectFail: [
      'the session is kept: no `claude stop`',
      'session 1 is stopped and verified before session 2 is dispatched',
    ],
    file: RUNNER,
    find: "stop = {notes: [note], outcome: 'kept'};",
    name: 'NC12 a kept session is ledgered as `stopped`',
    replace: "stop = {notes: [note], outcome: 'stopped'};",
  },
  {
    expectFail: ['the session is kept: no `claude stop`'],
    file: RUNNER,
    find: 'deps.write(`   ${DIM}stop${RESET} ${note}\\n`);',
    name: 'NC13 the kept note is not printed',
    replace: '',
  },
  {
    expectFail: [
      'the session is kept: no `claude stop`',
      'session 1 is stopped and verified before session 2 is dispatched',
      'no full session id',
    ],
    file: RUNNER,
    find: "(kept == null ? '' : `  kept        ${keptSummary(kept)}\\n`) +",
    name: 'NC14 the run summary has no kept line',
    replace: "'' +",
  },
  {
    expectFail: ['no full session id'],
    file: RUNNER,
    find: 'Stop it with: claude stop ${kept.sessionId}',
    name: 'NC15 an unknown full id prints an empty id',
    replace: "Stop it with: claude stop ${kept.fullSessionId ?? ''}",
  },
  {
    expectFail: [
      'the session is kept: no `claude stop`',
      'exit 2 and the SAME stop reason',
    ],
    file: RUNNER,
    find: 'kept = {fullSessionId: run.fullSessionId, label, sessionId};',
    name: 'NC16 keeping a session ends the run its own way',
    replace:
      "kept = {fullSessionId: run.fullSessionId, label, sessionId};\n      end = {exitCode: 0, reason: 'kept'};\n      break;",
  },
  {
    expectFail: ['lists --keep-final-session'],
    file: CLI,
    find: ".option('keep-final-session', {",
    name: 'NC17 the flag is spelled differently',
    replace: ".option('keep-last-session', {",
  },
  // --- D20 (home-base-4k2kc.2): F1 and the cross-run guard (K6) ---
  {
    expectFail: ['the row vanishes instead of reaching done'],
    file: RUNNER,
    find: "      run.ending.kind === 'ended' &&\n      run.ending.row === 'done'\n    ) {",
    name: 'NC18 F1: an `ended` whose row vanished is kept like one seen done',
    replace: "      run.ending.kind === 'ended'\n    ) {",
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: ['the row vanishes instead of reaching done'],
    file: RUNNER,
    find: "ending: {kind: 'ended', row: row == null ? 'absent' : 'done'},",
    name: 'NC19 F1: the watch reports a vanished row as seen done',
    replace: "ending: {kind: 'ended', row: 'done'},",
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: REFUSALS,
    file: RUNNER,
    find: "if (guard.kind === 'refuse') keptRefusal = guard.reason;",
    name: 'NC20 K6: a refusal is ignored',
    replace: '',
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: REFUSALS,
    file: RUNNER,
    find: 'for (let i = 1; keptRefusal == null && i <= opts.maxSessions; i++) {',
    name: 'NC21 K6: a refused run still enters the loop (quota read, spawn)',
    replace: 'for (let i = 1; i <= opts.maxSessions; i++) {',
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: PRESENT,
    file: RUNNER,
    find: 'if (look.row != null) {',
    name: 'NC22 K6: a kept predecessor still listed is not a refusal',
    replace: 'if (look.row != null && look.row.id === "never") {',
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: PRESENT,
    file: RUNNER,
    find: 'const look = await findAgent(cwd, read.agentsId);',
    name: 'NC23 K6: looked up by the FULL id, which no listing row carries as its id',
    replace: 'const look = await findAgent(cwd, read.sessionId);',
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: ['id-less BACKGROUND row in the listing'],
    file: RUNNER,
    find: 'const blocked = malformedBlocksAbsence(read.agentsId, look.malformed);',
    name: 'NC24 K6: an id-less background row does not block absence',
    replace: 'const blocked = malformedBlocksAbsence(read.agentsId, 0);',
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: ['86 id-less interactive rows: absent, spawns'],
    file: RUNNER,
    find: 'const blocked = malformedBlocksAbsence(read.agentsId, look.malformed);',
    name: 'NC25 K6: id-less interactive rows block absence',
    replace:
      'const blocked = malformedBlocksAbsence(\n    read.agentsId,\n    look.malformed + look.skippedInteractive,\n  );',
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: ['the listing is unreadable'],
    file: RUNNER,
    find: 'const look = await findAgent(cwd, read.agentsId);\n  if (!look.ok) {',
    name: 'NC26 K6: an unreadable listing is read as absence',
    replace:
      "const look = await findAgent(cwd, read.agentsId);\n  if (!look.ok) return {kind: 'gone', line: 'unreadable, read as gone'};\n  if (!look.ok) {",
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: ['the row carries no fullSessionId: refused'],
    file: RUNNER,
    find: "if (read.kind === 'no-session-id') {",
    name: 'NC27 K6: a kept row with no full id proceeds unchecked',
    replace:
      "if (read.kind === 'no-session-id') return {kind: 'not-kept'};\n  if (read.kind !== 'found') {",
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: NOT_KEPT,
    file: RUNNER,
    find: "if (!ledgerRowSaysKept(read)) return {kind: 'not-kept'};",
    name: 'NC28 K6: every picked-up row is checked, kept or not',
    replace:
      "if (read.kind !== 'found' && read.kind !== 'no-session-id') return {kind: 'not-kept'};",
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: ['kept and absent: spawns as today'],
    file: RUNNER,
    find: 'deps.write(`${DIM}handoff${RESET} ${guard.line}\\n`);',
    name: 'NC29 K6: the gone line is not printed',
    replace: '',
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: ['dry run, kept row: one line, and no listing call'],
    file: RUNNER,
    find: '`${DIM}handoff${RESET} ${startBoot.plan.match.handoff.from} was kept by --keep-final-session: a real run checks',
    name: 'NC30 K6: the dry run does not say what a real run checks',
    replace:
      '`${DIM}handoff${RESET} ${startBoot.plan.match.handoff.from} kept: a real run checks',
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: ['dry run, kept row: one line, and no listing call'],
    file: RUNNER,
    find: '    if (!opts.usageGate) {\n      deps.write(\n        `${DIM}dry run — no sessions spawned${RESET}\\n` +',
    name: 'NC31 K6: the dry run reads `claude agents`',
    replace:
      "    await deps.findAgent(cwd, 'dry-run');\n    if (!opts.usageGate) {\n      deps.write(\n        `${DIM}dry run — no sessions spawned${RESET}\\n` +",
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: [
      'an older kept row behind a newer stopped row with the same label is NOT reported as kept',
    ],
    file: RUNNER,
    find: '    if (row.label !== label) continue;\n\n    // The same row',
    name: 'NC32 K6: the reader skips a newer non-kept row to an older kept one',
    replace:
      "    if (row.label !== label) continue;\n    if (row.stopOutcome !== 'kept' && i > 0) continue;\n\n    // The same row",
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: [
      'stopOutcome and short id come back beside its full id',
      'a kept row with no fullSessionId still says kept',
    ],
    file: RUNNER,
    find: "typeof row.stopOutcome === 'string' ? row.stopOutcome : null,",
    name: 'NC33 K6: the reader drops stopOutcome',
    replace: 'null,',
    testFile: GUARD_TEST_FILE,
  },
  {
    expectFail: ['session 2 stopped instead of kept: only the kept check'],
    file: E2E,
    find: "      ledger?.[1]?.stopOutcome === 'kept',",
    name: 'NC34 K7: the kept check passes whatever session 2’s stopOutcome says',
    replace: '      ledger?.[1]?.stopOutcome != null,',
    testFile: REPLAY_TEST_FILE,
  },
  {
    expectFail: [
      'session 2 absent from the pre-cleanup listing: only the listing check',
      'a listing that was read and holds nothing fails too',
    ],
    file: E2E,
    find: '  if (look.row == null) {',
    name: 'NC35 K7: session 2 missing from the pre-cleanup listing passes',
    replace:
      "  if (look.row == null) return check(name, true, 'absence ignored');\n  if (look.row == null) {",
    testFile: REPLAY_TEST_FILE,
  },
  {
    expectFail: ['the listed row is another session'],
    file: E2E,
    find: '  if (look.row.sessionId !== row.fullSessionId) {',
    name: 'NC36 K7: a listed row with the short id but another full id passes',
    replace: "  if (look.row.sessionId === 'never') {",
    testFile: REPLAY_TEST_FILE,
  },
  {
    expectFail: [
      'a recording made before K7 (no artifact) fails the listing check by name',
      'fails a recording without the pre-cleanup listing',
    ],
    file: E2E,
    find: "    return {file: PRE_CLEANUP_LISTING_FILE, kind: 'missing'};",
    name: 'NC37 K7: a recording without the listing reads as an empty listing',
    replace:
      "    return {command: 'claude agents --json', kind: 'listed', listing: parseAgentListing([])};",
    testFile: REPLAY_TEST_FILE,
  },
  {
    expectFail: [
      'a capture that failed when the run took it fails the listing check',
      'a capture that failed is written as a failure',
    ],
    file: E2E,
    find: '  if (capture.ok === false) {',
    name: 'NC38 K7: a capture that failed reads as an empty listing',
    replace:
      "  if (capture.ok === false) {\n    return {command, kind: 'listed', listing: parseAgentListing([])};\n  }\n  if (capture.ok === false) {",
    testFile: REPLAY_TEST_FILE,
  },
  {
    expectFail: ['a kept line that tells you to stop the SHORT id'],
    file: E2E,
    find: '  if (lines.includes(want)) return check(name, true, want.trim());',
    name: 'NC39 K7: any kept line passes the summary check',
    replace:
      "  if (lines.some((l) => l.trim().startsWith('kept '))) return check(name, true, want.trim());",
    testFile: REPLAY_TEST_FILE,
  },
  {
    expectFail: ['scenario A passes --keep-final-session, once'],
    file: E2E,
    find: "        '--keep-final-session',\n",
    name: 'NC40 K7: scenario A runs without --keep-final-session',
    replace: '',
    testFile: REPLAY_TEST_FILE,
  },
  {
    expectFail: [
      'a call that exits non-zero is a failure with its reason',
      'a capture that failed is written as a failure',
    ],
    file: E2E_AGENTS,
    find: '  if (result.status !== 0) {\n    return {\n      command,\n      ok: false,',
    name: 'NC41 K7: a listing call that exited non-zero is recorded as an empty listing',
    replace:
      '  if (result.status !== 0) {\n    return {command, ok: true, rows: []};\n  }\n  if (result.status !== 0) {\n    return {\n      command,\n      ok: false,',
    testFile: REPLAY_TEST_FILE,
  },
  {
    expectFail: [
      'a listing that was read is written raw, and its replay passes every check',
      'a capture that failed is written as a failure',
    ],
    file: E2E,
    find: '    join(dir, PRE_CLEANUP_LISTING_FILE),\n    `${JSON.stringify(preCleanup, null, 2)}\\n`,',
    name: 'NC42 K7: a real run does not write the pre-cleanup listing',
    replace:
      "    join(dir, 'not-the-listing.json'),\n    `${JSON.stringify(preCleanup, null, 2)}\\n`,",
    testFile: REPLAY_TEST_FILE,
  },
];

const root = join(import.meta.dir, '..');
const checkOnly = process.argv.includes('--check');
if (process.argv.includes('--help')) {
  process.stdout.write(
    'keep-final-session-controls: break each line of justin-loop --keep-final-session, run its tests, expect every named test to fail, restore.\n\n  --check   only confirm every edited line is still in the source\n',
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
      ['test', '--timeout=60000', control.testFile ?? TEST_FILE],
      {cwd: root, encoding: 'utf8'},
    );
    const output = `${run.stdout}${run.stderr}`;
    const failed = output
      .split('\n')
      .filter((line) => line.startsWith('(fail)'));
    const missed = control.expectFail.filter(
      (name) => !failed.some((line) => line.includes(name)),
    );
    process.stdout.write(
      `${missed.length === 0 ? 'CAUGHT' : 'MISSED'} ${control.name}\n` +
        failed.map((line) => `         ${line}\n`).join('') +
        missed.map((name) => `         NOT RED: ${name}\n`).join(''),
    );
    if (missed.length > 0) bad += 1;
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
