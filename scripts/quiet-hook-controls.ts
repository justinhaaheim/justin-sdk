#!/usr/bin/env bun
/**
 * Negative controls for quiet mode's session hook (home-base-9uobg.2) and its
 * state module's test guard (home-base-9uobg.7): breaks one rule at a time in
 * src/quiet/hook.ts, src/quiet/state.ts or a test's temp env, runs the one
 * test file that covers it (tests/quiet-hook.test.ts or
 * tests/quiet-state.test.ts) alone, and checks that the tests named for that
 * rule fail. Every file is restored after every control, in a `finally`, and
 * checked byte for byte at the end.
 *
 *   bun run scripts/quiet-hook-controls.ts          run every control
 *   bun run scripts/quiet-hook-controls.ts --help   this text
 *
 * Needs the Claude Code sandbox off, like the test file (its real-ps test).
 * Exit 0 when every control made its tests fail, 1 otherwise.
 */
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  const text = readFileSync(import.meta.path, 'utf8');
  process.stdout.write(
    `${text.split('*/')[0]?.replace(/^#!.*\n/u, '') ?? ''}*/\n`,
  );
  process.exit(0);
}

const ROOT = join(import.meta.dir, '..');
const SOURCES = {
  hook: join(ROOT, 'src', 'quiet', 'hook.ts'),
  'hook-test': join(ROOT, 'tests', 'quiet-hook.test.ts'),
  state: join(ROOT, 'src', 'quiet', 'state.ts'),
  'state-test': join(ROOT, 'tests', 'quiet-state.test.ts'),
  watchdog: join(ROOT, 'src', 'quiet', 'watchdog-alive.ts'),
} as const;
const TESTS = {
  hook: './tests/quiet-hook.test.ts',
  state: './tests/quiet-state.test.ts',
} as const;

interface Control {
  /** Substrings of the `(fail)` lines that must appear. */
  expectFailing: string[];
  /** The file broken; default `hook`. */
  file?: keyof typeof SOURCES;
  find: string;
  id: string;
  replace: string;
  /** The test file run; default `hook`. */
  test?: keyof typeof TESTS;
}

const CONTROLS: Control[] = [
  {
    expectFailing: ['once per session per episode'],
    find: "closeSync(openSync(path, 'wx'));",
    id: 'NC-once: the marker is never created',
    replace: '// marker not created',
  },
  {
    expectFailing: ['pid AND start time must match'],
    find: 'owner.startedAt === claude.startedAt',
    id: 'NC-owner: a pid match alone counts as ownership',
    replace: 'true',
  },
  {
    expectFailing: [
      'on (D18) > ps fails',
      'ended (D20) > ps fails',
      'a listing without this hook',
    ],
    find: "if (ownership.kind === 'unknown') {\n    return {kind: 'unknown', why: ownership.why};",
    id: 'NC-ps: a failed ps reads as "owns nothing"',
    replace:
      "if (ownership.kind === 'unknown') {\n    return {jobs: [], kind: 'known'};",
  },
  {
    expectFailing: ['the 6-hour window'],
    find: 'ENDED_NOTICE_WINDOW_MS = 6 * 60 * 60 * 1000',
    id: 'NC-window: 7 hours instead of 6',
    replace: 'ENDED_NOTICE_WINDOW_MS = 7 * 60 * 60 * 1000',
  },
  {
    expectFailing: [
      'the overdue message, once',
      'told again when the limit passes',
    ],
    find: 'if (nowMs > Date.parse(state.deadline)) {',
    id: 'NC-overdue: the deadline is never checked',
    replace: 'if (nowMs < 0) {',
  },
  {
    // E10: the grace lives in quietOverdue, shared with the chores gate.
    expectFailing: ['[NC-F5-hook] within the grace past the deadline'],
    file: 'watchdog',
    find: "if (nowMs < deadlineMs + OVERDUE_GRACE_MS) return 'ending';",
    id: 'NC-F5-hook: overdue at the deadline itself, no grace',
    replace: "if (nowMs < deadlineMs) return 'ending';",
  },
  {
    expectFailing: ['[NC-E10-hook] past the grace with a live watchdog'],
    file: 'watchdog',
    find: "if (alive() !== true) return 'not-run';",
    id: 'NC-E10-hook: a live watchdog past the grace reads as not run (G4)',
    replace: "if (alive() !== null) return 'not-run';",
  },
  {
    expectFailing: ['[NC-E10-hook] past the grace with a live watchdog'],
    file: 'watchdog',
    find: "return nowMs < deadlineMs + OVERDUE_HARD_MS ? 'ending' : 'not-finished';",
    id: 'NC-E10-hard: a live watchdog is never overdue',
    replace: "return 'ending';",
  },
  {
    expectFailing: ['[NC-E10-ps] readWatchdogAlive'],
    file: 'watchdog',
    find: 'if (!args.has(selfPid)) return null;',
    id: 'NC-E10-ps: a ps that did not list this process reads as the watchdog gone',
    replace: 'void selfPid;',
  },
  {
    expectFailing: ['a session never told and owning nothing hears nothing'],
    find: "return {episode, kind: 'ended', text: told ? ended : null};",
    id: 'NC-F4: no marker when nothing is said, so every prompt re-reads and runs ps',
    replace: "return told ? {episode, kind: 'ended', text: ended} : null;",
  },
  {
    expectFailing: ['[NC-F9] claude is recognised by its args too'],
    find: 'if (isClaudeProcess(current.comm, current.args)) {',
    id: 'NC-F9: the hook ignores the args, unlike the CLI',
    replace: 'if (isClaudeProcess(current.comm, null)) {',
  },
  {
    expectFailing: ['[NC-F9] claude is recognised by its args too'],
    find: 'if (current.args == null) argsMissing ??= current.pid;',
    id: 'NC-F9-unknown: args not read reads as "owns nothing"',
    replace: '',
  },
  {
    expectFailing: ['[NC-F11-hook] an args line that starts with digits'],
    find: 'if (pid != null && wanted.has(pid) && !args.has(pid)) {',
    id: 'NC-F11-hook: any line starting with digits is a new record',
    replace: 'if (pid != null) {',
  },
  {
    expectFailing: ['[NC-F7-hook] start times do not depend on TZ'],
    find: 'env: quietPsEnv(process.env),',
    id: 'NC-F7-hook: the hook ps runs in the local time zone',
    replace: "env: {...process.env, LC_ALL: 'C'},",
  },
  {
    expectFailing: ['one message per session, with the path and why'],
    find: "if (read.kind === 'unreadable') {\n    if (existsSync",
    id: 'NC-unreadable: an unreadable state says nothing',
    replace:
      "if (read.kind === 'unreadable') {\n    return null;\n    if (existsSync",
  },
  {
    expectFailing: ['false in the user file silences the hook'],
    find: 'if (knobIn(quietUserConfigPath(args.env)) === false) return false;',
    id: 'NC-knob-user: the user file is not read',
    replace: '',
  },
  {
    expectFailing: [
      'false in the project file silences the hook',
      'the payload cwd is the project',
    ],
    find: "knobIn(join(args.projectRoot, 'justin-sdk.config.json')) === false",
    id: 'NC-knob-project: the project file is not read',
    replace: 'false',
  },
  {
    expectFailing: [
      'a throw exits 1 with one stderr line',
      'a throwing process lister exits 1',
      'no session id, while on, exits 1',
    ],
    find: '    return 1;\n  }\n}',
    id: 'NC-throw: a throw exits 0',
    replace: '    return 0;\n  }\n}',
  },
  {
    expectFailing: ['the on-message, once per session per episode'],
    find: 'Do not kill or retry a command that seems stuck.',
    id: 'NC-on-text: the on-message loses its instruction',
    replace: 'Retry a command that seems stuck.',
  },
  {
    expectFailing: ['a session told it was on, owning nothing'],
    find: "return {episode, kind: 'ended', text: told ? ended : null};",
    id: 'NC-ended-told: a told session is not told the end',
    replace: "return {episode, kind: 'ended', text: null};",
  },
  {
    expectFailing: [
      'a session owning paused jobs is told which',
      'a failed resume says the command may still be paused',
    ],
    find: "const jobs = owned.kind === 'known' ? owned.jobs : [];",
    id: 'NC-ended-owned: owned jobs are dropped after the end',
    replace: 'const jobs: PausedJob[] = [];',
  },
  // Second fix round, home-base-9uobg.8 (E10 to E12).
  {
    expectFailing: ['[NC-E11] an entry whose outcome the resume could not'],
    find: 'if (needsResume(entry)) job.mayBePaused = true;',
    id: 'NC-E11: only a failed SIGCONT counts as maybe paused (G5)',
    replace:
      "if (entry.status === 'failed' && entry.failedAt === 'resume') job.mayBePaused = true;",
  },
  {
    expectFailing: [
      'a failed resume says the command may still be paused',
      '[NC-E11] an entry whose outcome the resume could not',
    ],
    find: 'if (needsResume(entry)) job.mayBePaused = true;',
    id: 'NC-E11-none: the ended notice never says may still be paused',
    replace: 'void needsResume;',
  },
  {
    expectFailing: ['only quiet/hook.ts and quiet/state.ts load'],
    find: "import {dirname, isAbsolute, join} from 'node:path';",
    id: 'NC-imports: hook.ts loads hook-output eagerly',
    replace:
      "import {dirname, isAbsolute, join} from 'node:path';\nimport {MIRROR_MAX_LINES} from '../hook-output';\nvoid MIRROR_MAX_LINES;",
  },
  // The test guard and the isolated test envs (home-base-9uobg.7, after a
  // test wrote into the real ~/.local/state/quiet/ on 2026-11-28). The guard
  // tests only compute paths, so a broken guard writes nothing.
  {
    expectFailing: ['[NC-guard] under bun test'],
    file: 'state',
    find: '  if (real != null && runsUnderTest(bunMain())) {',
    id: 'NC-guard: no guard under bun test',
    replace: '  if (real != null && false) {',
    test: 'state',
  },
  {
    expectFailing: ['[NC-guard] under bun test'],
    file: 'state',
    find: 'return xdg == null || isUnder(xdg, home)',
    id: 'NC-guard-xdg: an XDG_STATE_HOME under the real home passes',
    replace: 'return xdg == null',
    test: 'state',
  },
  {
    expectFailing: ['[NC-guard-real] in real use'],
    file: 'state',
    find: '  if (real != null && runsUnderTest(bunMain())) {',
    id: 'NC-guard-real: NODE_ENV=test alone throws again (G8)',
    replace:
      "  if (real != null && (runsUnderTest(bunMain()) || process.env.NODE_ENV === 'test')) {",
    test: 'state',
  },
  {
    expectFailing: ['[NC-guard-real] in real use'],
    file: 'state',
    find: "  if (process.env.NODE_ENV !== 'test' || runsUnderTest(bunMain())) {",
    id: 'NC-guard-nodeenv: a NODE_ENV=test process is not told it uses the real directory (E12)',
    replace: '  if (process.env.NODE_ENV !== "never") {',
    test: 'state',
  },
  {
    expectFailing: [
      '[NC-guard-marker] Bun.main as a test file',
      '[NC-guard-real] in real use',
    ],
    file: 'state',
    find: 'return main != null && /[._](?:test|spec)\\.[cm]?[jt]sx?$/u.test(main);',
    id: 'NC-guard-marker: Bun.main is not a marker',
    replace:
      'return main != null && /\\.(?:test|spec)\\.[cm]?[jt]sx?$/u.test(main);',
    test: 'state',
  },
  {
    expectFailing: ['[NC-isolated] the test env resolves'],
    file: 'state-test',
    find: "    XDG_STATE_HOME: join(dir, 'xdg-state'),\n",
    id: 'NC-isolated: the state tests env has no XDG_STATE_HOME of its own',
    replace: '',
    test: 'state',
  },
  {
    expectFailing: ['[NC-isolated-hook] the test env resolves'],
    file: 'hook-test',
    find: "    XDG_STATE_HOME: join(dir, 'xdg-state'),\n",
    id: 'NC-isolated-hook: the hook tests env has no XDG_STATE_HOME of its own',
    replace: '',
    test: 'hook',
  },
];

const originals = new Map<string, string>(
  Object.values(SOURCES).map((path) => [path, readFileSync(path, 'utf8')]),
);
let failures = 0;

function restoreAll(): void {
  for (const [path, text] of originals) writeFileSync(path, text);
}

function runTests(which: keyof typeof TESTS): {
  failing: string[];
  status: number | null;
} {
  const result = spawnSync('bun', ['test', TESTS[which]], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 300_000,
  });
  const out = `${result.stdout}\n${result.stderr}`;
  return {
    failing: out.split('\n').filter((line) => line.startsWith('(fail)')),
    status: result.status,
  };
}

try {
  for (const which of Object.keys(TESTS) as (keyof typeof TESTS)[]) {
    const baseline = runTests(which);
    if (baseline.status !== 0 || baseline.failing.length > 0) {
      console.log(
        `baseline ${TESTS[which]} is not green: ${baseline.failing.join('; ')}`,
      );
      process.exit(1);
    }
  }
  console.log('baseline: green');
  for (const control of CONTROLS) {
    const path = SOURCES[control.file ?? 'hook'];
    const original = originals.get(path) ?? '';
    const count = original.split(control.find).length - 1;
    if (count !== 1) {
      console.log(`${control.id}: FIND MATCHED ${count} TIMES, skipped`);
      failures += 1;
      continue;
    }
    try {
      writeFileSync(path, original.replace(control.find, control.replace));
      const {failing} = runTests(control.test ?? 'hook');
      const missing = control.expectFailing.filter(
        (name) => !failing.some((line) => line.includes(name)),
      );
      const verdict = missing.length === 0 ? 'ok' : 'NOT CAUGHT';
      if (missing.length > 0) failures += 1;
      console.log(`${control.id}: ${verdict}`);
      for (const line of failing) console.log(`    ${line}`);
      for (const name of missing) console.log(`    missing failure: ${name}`);
    } finally {
      writeFileSync(path, original);
    }
  }
} finally {
  restoreAll();
}
const restored = [...originals].every(
  ([path, text]) => readFileSync(path, 'utf8') === text,
);
console.log(`every file restored byte for byte: ${String(restored)}`);
let afterGreen = true;
for (const which of Object.keys(TESTS) as (keyof typeof TESTS)[]) {
  const after = runTests(which);
  const green = after.status === 0 && after.failing.length === 0;
  if (!green) afterGreen = false;
  console.log(
    `after restore, ${TESTS[which]}: ${green ? 'green' : `RED ${after.failing.join('; ')}`}`,
  );
}
process.exit(failures === 0 && restored && afterGreen ? 0 : 1);
