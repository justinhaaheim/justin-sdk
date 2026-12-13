#!/usr/bin/env bun
/**
 * Negative controls for the tracked judgment and its verdict file
 * (home-base-5igc3.80.1): each control breaks one rule in the source, runs
 * tests/session-tracked.test.ts, and checks that the test written for that
 * rule fails. The source is restored after every control, whatever happens.
 *
 * `bun run test:session-tracked:controls` runs them all. `--check` only
 * confirms that every text a control edits is still in the source (a control
 * whose code moved is named, never silently skipped). Run it with the Claude
 * Code sandbox off, as every `bun run test` here. Until it exits, the source
 * files it edits are mutated: run nothing else in this checkout meanwhile.
 */

import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

interface Control {
  /** A test name (or part of one) that must FAIL with the break in place. */
  expectFail: string;
  file: string;
  find: string;
  name: string;
  replace: string;
}

const JUDGE = 'src/thread/session-tracked.ts';
const READ = 'src/thread/session-tracked-read.ts';
const KEEPS = 'src/thread/close-all-except.ts';

const NO_RESUME_BLOCK = [
  "  if (resume.kind === 'unknown') {",
  '    return {',
  "      code: 'no-resume',",
  "      kind: 'notTracked',",
  '      reason: noResumeReason(key, resume.reason),',
  '    };',
  '  }',
].join('\n');

const CONTROLS: Control[] = [
  {
    expectFail: 'no-session-bead: no inbox row on a whole load',
    file: JUDGE,
    find: "        code: 'no-session-bead',\n        kind: 'notTracked',",
    name: 'NC1 no session bead reads as unknown, not notTracked',
    replace: "        code: 'no-session-bead',\n        kind: 'unknown',",
  },
  {
    expectFail: 'no-session-bead: no inbox row on a whole load',
    file: JUDGE,
    find: "        code: 'no-session-bead',\n        kind: 'notTracked',\n        reason: tracking.reason.text,",
    name: 'NC2 the reason is a copied sentence, not the close tool’s',
    replace:
      "        code: 'no-session-bead',\n        kind: 'notTracked',\n        reason: 'untracked: a copied sentence',",
  },
  {
    expectFail: 'test-session: no row',
    file: KEEPS,
    find: "        code: 'test-session',",
    name: 'NC3 a test session gets the wrong code',
    replace: "        code: 'index-partial',",
  },
  {
    expectFail: 'index-partial: no row',
    file: KEEPS,
    find: "        code: 'index-partial',",
    name: 'NC4 a partial index load gets the wrong code',
    replace: "        code: 'test-session',",
  },
  {
    expectFail:
      'bead-not-loaded: a tracked row whose session bead did not load',
    file: KEEPS,
    find: '  if (found.flags == null) {',
    name: 'NC5 a session bead that did not load counts as tracked',
    replace: '  if (found.flags === undefined) {',
  },
  {
    expectFail: 'bead-not-loaded: a tracked row that names no session bead',
    file: JUDGE,
    find: '    return beadId == null',
    name: 'NC6 a tracked row with no bead id is tracked',
    replace: "    return beadId === '(never)'",
  },
  {
    expectFail: 'inbox-unreadable: the inbox read failed',
    file: JUDGE,
    find: "      code: 'inbox-unreadable',",
    name: 'NC7 a failed inbox read gets the wrong code',
    replace: "      code: 'index-partial',",
  },
  {
    expectFail: 'no-resume: a tracked row with no resume command',
    file: JUDGE,
    find: NO_RESUME_BLOCK,
    name: 'NC8 no resume command is ignored',
    replace: '',
  },
  {
    expectFail: 'the no-resume sentence is the close tool',
    file: JUDGE,
    find: 'so closing it could not be undone by hand`;',
    name: 'NC9 the no-resume sentence drifts',
    replace: 'so closing it could not be undone`;',
  },
  {
    expectFail: 'precedence: no resume command wins over an unknown inbox',
    file: JUDGE,
    find: "  if (a.kind === 'notTracked') return a;",
    name: 'NC10 an unknown inbox hides a definite no-resume',
    replace: "  if (a.kind !== 'tracked') return a;",
  },
  {
    expectFail: 'precedence: no session bead wins over no resume command',
    file: JUDGE,
    find: `  if (a.kind === 'notTracked') return a;\n${NO_RESUME_BLOCK}`,
    name: 'NC11 no resume command is checked before no session bead',
    replace: `${NO_RESUME_BLOCK}\n  if (a.kind === 'notTracked') return a;`,
  },
  {
    expectFail: 'marks, working and activity are not tracking',
    file: JUDGE,
    find: "  if (tracking.kind === 'tracked') {",
    name: 'NC12 marks and activity change the verdict (sessionKeeps whole)',
    replace:
      "  if (tracking.kind === 'tracked' && tracking.flags.labels.length === 0 && tracking.found.lastActivityAt != null) {",
  },
  {
    expectFail: 'it makes close’s re-check read',
    file: JUDGE,
    find: '      only: new Set([key]),',
    name: 'NC13 the judge reads every session, not only this one',
    replace: '      only: null,',
  },
  {
    expectFail: 'it makes close’s re-check read',
    file: JUDGE,
    find: '      live: new Set<string>(),',
    name: 'NC14 the judge passes a live set',
    replace: '      live: new Set<string>([key]),',
  },
  {
    expectFail: 'judge-failed: a throw in the facts read',
    file: JUDGE,
    find: '  } catch (error) {\n    return {\n      sessionBeadsOn: null,',
    name: 'NC15 a throw escapes the judge',
    replace:
      '  } catch (error) {\n    throw error;\n    return {\n      sessionBeadsOn: null,',
  },
  {
    expectFail: 'atomic: a write that fails leaves the previous file whole',
    file: JUDGE,
    find: '    writeText(temp, ',
    name: 'NC16 the writer writes the verdict file in place',
    replace: '    writeText(path, ',
  },
  {
    expectFail: 'atomic: a write that fails leaves the previous file whole',
    file: JUDGE,
    find: '        unlinkSync(temp);',
    name: 'NC17 a failed write leaves its temporary file',
    replace: '',
  },
  {
    expectFail: 'atomic: the temporary file is in the same folder',
    file: JUDGE,
    find: '    temp = `${dirname(path)}/.',
    name: 'NC18 the temporary file is in another folder',
    replace: '    temp = `${dirname(path)}/../.',
  },
  {
    expectFail: 'firstNotTrackedAtMs carries over while not tracked',
    file: JUDGE,
    find: "verdict.kind === 'tracked' ? null : (carried ?? judgedAtMs),",
    name: 'NC19 firstNotTrackedAtMs is not carried over',
    replace: "verdict.kind === 'tracked' ? null : judgedAtMs,",
  },
  {
    expectFail: 'firstNotTrackedAtMs carries over while not tracked',
    file: JUDGE,
    find: "verdict.kind === 'tracked' ? null : (carried ?? judgedAtMs),",
    name: 'NC20 firstNotTrackedAtMs stays set once tracked',
    replace: 'carried ?? judgedAtMs,',
  },
  {
    expectFail: 'missing: no file',
    file: READ,
    find: "error.code === 'ENOENT'",
    name: 'NC21 no file reads as unreadable',
    replace: "error.code === 'ENOENT_NEVER'",
  },
  {
    expectFail: 'missing: a file of another version',
    file: READ,
    find: "  if (value.version !== TRACKED_VERDICT_VERSION) return {kind: 'missing', path};",
    name: 'NC22 a file of another version reads as unreadable',
    replace: '',
  },
  {
    expectFail: 'unreadable: not JSON, not a verdict, or not a file',
    file: READ,
    find: "  if (typeof value.code !== 'string' || !codes.includes(value.code)) {",
    name: 'NC23 the reader takes any code',
    replace: "  if (typeof value.code !== 'string') {",
  },
  {
    expectFail: 'a uuid names <threads state dir>/tracked',
    file: READ,
    find: '  return UUID.test(sessionId)',
    name: 'NC24 any session id names a path',
    replace: "  return sessionId !== ''",
  },
  {
    expectFail: 'the reader imports only node builtins and status-file.ts',
    file: READ,
    find: "import {resolveThreadsStateDir} from './status-file';",
    name: 'NC25 the reader imports a heavier module',
    replace:
      "import {resolveThreadsStateDir} from './status-file';\nimport {threadsStateDir} from './paths';\nvoid threadsStateDir;",
  },
  // D9 (home-base-5igc3.80.4): whether session beads are on at the checkout.
  {
    expectFail: 'D9 the judge records sessionBeadsOn',
    file: JUDGE,
    find: '      sessionBeadsOn = (input.seams?.sessionBeadsAt ?? realSessionBeadsAt)(\n        checkout,\n        input.env,\n      );',
    name: 'NC26 the judge records true whatever the config says',
    replace: '      sessionBeadsOn = true;',
  },
  {
    expectFail: 'D9 the judge records sessionBeadsOn',
    file: JUDGE,
    find: '    } catch {\n      sessionBeadsOn = null;\n    }',
    name: 'NC27 a throw in the config read makes the verdict judge-failed',
    replace:
      '    } finally {\n      // A throw escapes to the outer catch.\n    }',
  },
  {
    expectFail: 'D9 the judge records sessionBeadsOn',
    file: JUDGE,
    find: "const checkout = resume.kind === 'found' ? resume.checkout : input.cwd;",
    name: "NC28 the config is read at the judge's cwd, not the session's checkout",
    replace: 'const checkout = input.cwd;',
  },
  {
    expectFail: 'D9 realSessionBeadsAt',
    file: JUDGE,
    find: '  if (isConfigProblem(readProjectConfig(findProjectRoot(cwd)))) return null;\n',
    name: 'NC29 an unreadable project config reads as the default (off)',
    replace: '',
  },
  {
    expectFail: 'D9 realSessionBeadsAt',
    file: JUDGE,
    find: '  if (isConfigProblem(readUserConfig(env))) return null;\n',
    name: 'NC30 an unreadable user config reads as the default (off)',
    replace: '',
  },
  {
    expectFail: 'D9 realSessionBeadsAt',
    file: JUDGE,
    find: '    if (!statSync(cwd).isDirectory()) return null;',
    name: 'NC31 a checkout that is gone resolves from the folder above it',
    replace: "    statSync('/');",
  },
  {
    expectFail: 'D9 realSessionBeadsAt',
    file: JUDGE,
    find: '  return resolveThreadConfig({cwd, env}).sessionBeads;',
    name: 'NC32 a repo with no config reads as unknown, not off',
    replace:
      "  const resolved = resolveThreadConfig({cwd, env});\n  return resolved.sessionBeadsSource === 'default' ? null : resolved.sessionBeads;",
  },
  {
    expectFail: 'D9 a file without sessionBeadsOn is unreadable',
    file: READ,
    find: "  if (sessionBeadsOn !== null && typeof sessionBeadsOn !== 'boolean') {",
    name: 'NC33 the reader takes a file without sessionBeadsOn',
    replace:
      "  if (sessionBeadsOn !== undefined && sessionBeadsOn !== null && typeof sessionBeadsOn !== 'boolean') {",
  },
  {
    expectFail: 'it writes the file the reader reads back',
    file: JUDGE,
    find: '      judgedAtMs,\n      sessionBeadsOn,\n      sessionId: key,',
    name: 'NC34 the writer leaves sessionBeadsOn out of the file',
    replace: '      judgedAtMs,\n      sessionId: key,',
  },
];

const HELP = `session-tracked-controls: break each rule of the tracked judgment and its
verdict file, run tests/session-tracked.test.ts, expect the named test to
fail, restore. Run it with the Claude Code sandbox off.

  --check   only confirm every edited text is still in the source
  --help    print this and do nothing else
`;

const root = join(import.meta.dir, '..');
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(HELP);
  process.exit(0);
}
const checkOnly = process.argv.includes('--check');

let bad = 0;
for (const control of CONTROLS) {
  const path = join(root, control.file);
  const original = readFileSync(path, 'utf8');
  const at = original.indexOf(control.find);
  if (at === -1 || original.includes(control.find, at + 1)) {
    process.stdout.write(
      `MOVED  ${control.name}: its text is not in ${control.file} exactly once\n`,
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
      ['run', 'test', 'tests/session-tracked.test.ts'],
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
