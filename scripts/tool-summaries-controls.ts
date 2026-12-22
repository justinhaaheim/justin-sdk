#!/usr/bin/env bun
/**
 * Negative controls for tests/tool-summaries.test.ts (home-base-5igc3.115.1):
 * `repo-status --help=summary` and the tool summaries at session start.
 *
 * Each control breaks one rule in one source file, runs only the tests it
 * names (a `bun test -t` pattern over their [NC-…] tags) and requires them to
 * FAIL. The file is restored after every control, whatever happens. A control
 * whose text is not found exactly once is itself a failure, so it cannot pass
 * because the code moved. Last, the whole test file must pass.
 *
 * While this runs, a source file is briefly wrong in this checkout: do not run
 * `bun run signal`, a test or a commit here until it exits.
 *
 *   bun run test:tool-summaries:controls [--help]
 */

import {spawnSync} from 'child_process';
import {readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

const ROOT = resolve(import.meta.dirname, '..');
const TEST_FILE = 'tests/tool-summaries.test.ts';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'tool-summaries-controls: break each rule tests/tool-summaries.test.ts guards, run the guarding tests, and require them to fail; then require the whole file to pass. Rewrites files under src/ and home-base’s justin-sdk.config.json briefly and restores them.\n',
  );
  process.exit(0);
}

interface Control {
  file: string;
  find: string;
  name: string;
  replace: string;
  /** The [NC-…] tag of the tests that must fail. */
  tag: string;
}

const SUMMARIES = 'src/tool-summaries.ts';
const SESSION_START = 'src/session-start.ts';

const CONTROLS: Control[] = [
  {
    file: 'src/cli.ts',
    find: 'if (repoStatusHelp != null) {',
    name: 'the mounted early answer is gone, so yargs runs the ledger',
    replace: 'if (repoStatusHelp != null && process.pid < 0) {',
    tag: 'NC-mounted',
  },
  {
    file: 'src/repo-status/repo-status.ts',
    find: '  if (help != null) {',
    name: 'the standalone early answer is gone, so yargs runs the ledger',
    replace: '  if (help != null && process.pid < 0) {',
    tag: 'NC-standalone',
  },
  {
    file: 'src/help-summary.ts',
    find: 'if (values.length === 0) return null;',
    name: 'an unknown --help=<value> falls through to the tool',
    replace: 'if (!values.includes(SUMMARY_HELP_FLAG)) return null;',
    tag: 'NC-refuse',
  },
  {
    file: 'src/repo-status/repo-status.ts',
    find: '  Reconciling a repo is: get the facts, judge the residual, then act.',
    name: 'another line of the plain help changes',
    replace: '  Reconciling a repo is: get the facts, then act.',
    tag: 'NC-help',
  },
  {
    file: 'src/repo-status/summary.ts',
    find: '`.trim();',
    name: 'the real summary grows past the limit',
    replace: "`.trim().padEnd(601, '.');",
    tag: 'NC-real-limit',
  },
  {
    file: SUMMARIES,
    find: 'if (code !== 0) {',
    name: 'a non-zero exit counts as an answer',
    replace: 'if (code === -1) {',
    tag: 'NC-exit',
  },
  {
    file: SUMMARIES,
    find: "process.kill(-child.pid, 'SIGKILL')",
    name: 'only the parent is killed at the limit, not the tool under it',
    replace: "process.kill(child.pid, 'SIGKILL')",
    tag: 'NC-hang',
  },
  {
    file: SUMMARIES,
    find: "} else if (text === '') {",
    name: 'printing nothing counts as an answer',
    replace: '} else if (text === null) {',
    tag: 'NC-empty',
  },
  {
    file: SUMMARIES,
    find: 'text.length > SUMMARY_MAX_CHARS',
    name: 'no limit on one summary',
    replace: 'text.length > SUMMARY_MAX_CHARS * 100',
    tag: 'NC-long',
  },
  {
    file: SUMMARIES,
    find: "if (user.off) return {kind: 'off'};",
    name: 'the user-level false is ignored',
    replace: '',
    tag: 'NC-off',
  },
  {
    file: SUMMARIES,
    find: "if (project.kind === 'unreadable') return project;",
    name: 'a config file that is not JSON reads as "no list"',
    replace: "if (project.kind === 'unreadable') return {kind: 'none'};",
    tag: 'NC-unreadable',
  },
  {
    file: SUMMARIES,
    find: 'return unreadable(list.reason);',
    name: 'a list that cannot be read is dropped in silence',
    replace: 'return null;',
    tag: 'NC-said',
  },
  {
    file: SUMMARIES,
    find: 'switchProblem: user.problem ?? own.problem,',
    name: 'an off switch that cannot be read is not said',
    replace: 'switchProblem: null,',
    tag: 'NC-switch',
  },
  {
    file: SUMMARIES,
    find: '...runs.map((run) =>',
    name: 'a failed tool is left out of Claude’s text',
    replace: "...runs.filter((r) => r.kind === 'printed').map((run) =>",
    tag: 'NC-claude',
  },
  {
    file: SESSION_START,
    find: 'parts.push(...(toolSummaries?.problems ?? []));',
    name: 'a failed tool is left out of Justin’s header',
    replace: '',
    tag: 'NC-header',
  },
  {
    file: SUMMARIES,
    find: "return payload?.source !== 'resume';",
    name: 'a resumed session gets the block again',
    replace: 'return true;',
    tag: 'NC-resume',
  },
  {
    file: SUMMARIES,
    find: "return payload?.source !== 'resume';",
    name: 'only a startup gets the block',
    replace: "return payload?.source === 'startup';",
    tag: 'NC-starts',
  },
  {
    file: SESSION_START,
    find: 'const forClaude = fit.text;',
    name: 'the block is added after the budget is measured',
    replace:
      "const forClaude = [fit.text, toolSummaries?.forClaude ?? ''].join('\\n\\n');",
    tag: 'NC-cap',
  },
  {
    file: SESSION_START,
    find: 'if (toolSummaries != null && injected == null) {',
    name: 'the rules command is named when no rules were sent',
    replace: "if (forClaude === '') {",
    tag: 'NC-full-text',
  },
  {
    file: '../../justin-sdk.config.json',
    find: '"command": ["bun", "run", "justin-sdk", "repo-status"]',
    name: 'home-base lists a command that does not exist',
    replace: '"command": ["bun", "run", "justin-sdk", "repo-statuses"]',
    tag: 'NC-home-base',
  },
];

function runTests(tag: string | null): {output: string; status: number} {
  const args = ['test', '--timeout=60000', TEST_FILE];
  if (tag != null) args.push('-t', `\\[${tag}\\]`);
  const child = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf-8',
  });
  return {
    output: `${child.stdout}${child.stderr}`,
    status: child.status ?? -1,
  };
}

let failures = 0;
for (const control of CONTROLS) {
  const path = join(ROOT, control.file);
  const original = readFileSync(path, 'utf8');
  const found = original.split(control.find).length - 1;
  if (found !== 1) {
    process.stdout.write(
      `CONTROL BROKEN  ${control.name}: its text is in ${control.file} ${found} times, not once\n`,
    );
    failures += 1;
    continue;
  }
  writeFileSync(
    path,
    original.replace(control.find, () => control.replace),
  );
  let result: {output: string; status: number};
  try {
    result = runTests(control.tag);
  } finally {
    writeFileSync(path, original);
  }
  const lines = result.output.split('\n');
  const failLines = lines.filter((line) => line.includes('(fail)'));
  const assertion = lines.find((line) =>
    /^\s+at .*tool-summaries\.test\.ts:\d+/u.test(line),
  );
  // Every test the tag names must fail, and none may pass.
  const passed = /^\s*([1-9]\d*) pass$/mu.exec(result.output);
  if (result.status !== 0 && failLines.length > 0 && passed == null) {
    process.stdout.write(
      `ok      ${control.name}\n          [${control.tag}] ${failLines.length} failed ${assertion?.trim().replace(/^at .*\//u, 'at ') ?? ''}\n`,
    );
  } else {
    process.stdout.write(
      `MISSED  ${control.name}: [${control.tag}] exit ${result.status}, ${failLines.length} failed, ${passed?.[1] ?? 0} passed\n`,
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
  `\n${CONTROLS.length - failures} of ${CONTROLS.length} controls caught. Restored, the whole file: ${summary} (exit ${whole.status})\n`,
);
process.exit(failures === 0 && whole.status === 0 ? 0 : 1);
