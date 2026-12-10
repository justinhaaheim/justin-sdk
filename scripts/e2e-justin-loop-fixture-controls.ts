#!/usr/bin/env bun
/**
 * Negative controls for the justin-loop e2e's fixture guards
 * (home-base-0aepv): each control breaks one guard in the source, runs
 * tests/e2e-justin-loop-fixture.test.ts, and checks that the test written for
 * that guard fails. The source is restored after every control, whatever
 * happens.
 *
 * `bun run test:e2e-fixture:controls` runs them all. `--check` only confirms
 * that every line a control edits is still in the source (a control whose code
 * moved is named, never silently skipped). Until it exits, the source files are
 * mutated: run no signal, test or commit in this checkout meanwhile.
 *
 * Every break happens inside the tests' own temporary folders: the tests never
 * touch ~/.cache/justin-sdk/e2e-justin-loop or ~/.claude.json.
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
}

const FIXTURE = 'scripts/e2e-justin-loop-fixture.ts';
const SCRIPT = 'scripts/e2e-justin-loop.ts';
const TEST_FILE = 'tests/e2e-justin-loop-fixture.test.ts';

const CONTROLS: Control[] = [
  {
    expectFail: 'refuses a folder with content and no marker',
    file: FIXTURE,
    find: 'if (lstatOrNull(marker)?.isFile() !== true) {',
    name: 'NC1 a folder without the marker is emptied anyway',
    replace: 'if (lstatOrNull(marker) === undefined) {',
  },
  {
    expectFail: 'empties a marked folder, keeping the marker and repo/ itself',
    file: FIXTURE,
    find: "if (name === FIXTURE_MARKER || name === 'repo') continue;",
    name: 'NC2 repo/ is deleted and recreated (a new inode)',
    replace:
      "if (name === FIXTURE_MARKER) continue;\n    if (name === 'repo') {\n      rmSync(repo, {recursive: true});\n      mkdirSync(repo);\n      continue;\n    }",
  },
  {
    expectFail: 'empties a marked folder, keeping the marker and repo/ itself',
    file: FIXTURE,
    find: "if (name === FIXTURE_MARKER || name === 'repo') continue;",
    name: 'NC3 the marker is emptied with the rest',
    replace: "if (name === 'repo') continue;",
  },
  {
    expectFail: 'creates a missing scenario folder',
    file: FIXTURE,
    find: "mkdirSync(repo, {recursive: true});\n    writeFileSync(marker, MARKER_TEXT, {flag: 'wx'});",
    name: 'NC4 a created scenario folder gets no marker',
    replace: 'mkdirSync(repo, {recursive: true});',
  },
  {
    expectFail: 'removes symlinks inside repo/ as links',
    file: FIXTURE,
    find: 'if (lstatSync(path).isDirectory()) rmSync(path, {recursive: true});',
    name: 'NC5 a symlink is followed: its target is removed',
    replace:
      'if (lstatSync(path).isSymbolicLink())\n    rmSync(realpathSync(path), {force: true, recursive: true});\n  if (lstatSync(path).isDirectory()) rmSync(path, {recursive: true});',
  },
  {
    expectFail: 'refuses a scenario folder that is a symlink',
    file: FIXTURE,
    find: 'if (!dirStat.isDirectory()) {',
    name: 'NC6 a symlinked scenario folder is treated as a folder',
    replace: 'if (!dirStat.isDirectory() && !dirStat.isSymbolicLink()) {',
  },
  {
    expectFail: 'refuses a repo/ that is a symlink',
    file: FIXTURE,
    find: 'if (repoStat != null && !repoStat.isDirectory()) {',
    name: 'NC7 a symlinked repo/ is treated as a folder',
    replace:
      'if (repoStat != null && !repoStat.isDirectory() && !repoStat.isSymbolicLink()) {',
  },
  {
    expectFail: 'an untrusted repo refuses',
    file: FIXTURE,
    find: "if (check.kind === 'trusted') return null;",
    name: 'NC8 an untrusted repo passes the trust check',
    replace: "if (check.kind !== 'unknown') return null;",
  },
  {
    expectFail: 'a trust check that cannot be made refuses too',
    file: FIXTURE,
    find: "if (check.kind === 'trusted') return null;",
    name: 'NC9 a trust check that could not be made passes',
    replace: "if (check.kind !== 'notTrusted') return null;",
  },
  {
    expectFail: 'an untrusted repo refuses',
    file: FIXTURE,
    find: "    '    type /exit',\n",
    name: 'NC10 the refusal drops a step',
    replace: '',
  },
  {
    expectFail: 'a lock whose pid is alive refuses a second run',
    file: FIXTURE,
    find: 'process.kill(pid, 0);\n    return true;',
    name: 'NC11 every pid reads as dead',
    replace: 'process.kill(pid, 0);\n    return false;',
  },
  {
    expectFail: 'a lock whose pid is dead is named and replaced',
    file: FIXTURE,
    find: "return (error as {code?: unknown}).code !== 'ESRCH';",
    name: 'NC12 every pid reads as alive',
    replace: 'return error !== null;',
  },
  {
    expectFail: 'the lock is removed when run throws',
    file: FIXTURE,
    find: '  } finally {\n    lock.release();',
    name: 'NC13 the lock is not released when run returns or throws',
    replace: '  } finally {',
  },
  {
    expectFail: 'the lock is removed when the process calls process.exit',
    file: FIXTURE,
    find: "process.on('exit', onExit);",
    name: 'NC14 no exit handler',
    replace: '',
  },
  {
    expectFail: 'the lock is removed when the process gets SIGTERM',
    file: FIXTURE,
    find: 'for (const signal of SIGNALS) process.on(signal, onSignal);',
    name: 'NC15 no signal handlers',
    replace: '',
  },
  {
    expectFail: '--replay and --help touch no fixture folder',
    file: SCRIPT,
    find: '  if (opts.replayDir != null) {',
    name: 'NC16 the fixture root is created before the replay branch',
    replace:
      '  mkdirSync(fixtureRootFor(process.env), {recursive: true});\n  if (opts.replayDir != null) {',
  },
];

const root = join(import.meta.dir, '..');
const checkOnly = process.argv.includes('--check');
if (process.argv.includes('--help')) {
  process.stdout.write(
    'e2e-justin-loop-fixture-controls: break each guard of the e2e fixture, run its tests, expect the named test to fail, restore.\n\n  --check   only confirm every edited line is still in the source\n',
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
      ['test', '--timeout=60000', TEST_FILE],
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
