#!/usr/bin/env bun
/**
 * Negative controls for the bd store (home-base-5igc3.97.1 AC 4): each breaks
 * one rule, runs tests/beads-bd-store.test.ts, prints the tests that failed,
 * and restores the file. Every control must fail the named test.
 *
 *   bun run test:bd-store:controls
 *
 * It rewrites src/beads/bd-store.ts and src/beads/br.ts while it runs: wait
 * for it to exit before a signal run, a test or a commit in this checkout.
 */
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

if (process.argv.includes('--help')) {
  console.log(
    'bd-store-controls: break each bd-store rule in turn, run the unit suite, print what failed, restore.',
  );
  process.exit(0);
}

const root = join(import.meta.dir, '..');

interface Control {
  expect: string;
  file: string;
  from: string;
  name: string;
  to: string;
}

const CONTROLS: Control[] = [
  {
    expect: 'create with a parent passes --no-inherit-labels',
    file: 'src/beads/bd-store.ts',
    from: "args.push(`--parent=${input.parent}`, '--no-inherit-labels');",
    name: '(a) drop --no-inherit-labels',
    to: 'args.push(`--parent=${input.parent}`);',
  },
  {
    expect: 'a bd workspace that also holds a *.db is failed',
    file: 'src/beads/br.ts',
    from: 'if (dbs.length > 0 && entries.includes(BD_STORE_DIR)) {',
    name: '(b) drop the bd-workspace-plus-*.db check',
    to: 'if (dbs.length < 0 && entries.includes(BD_STORE_DIR)) {',
  },
  {
    expect: 'create with a parent passes --no-inherit-labels',
    file: 'src/beads/bd-store.ts',
    from: 'function exportAfterWrite(store: BdStore): BrFailed | null {\n',
    name: '(c) drop the export after a write',
    to: "function exportAfterWrite(store: BdStore): BrFailed | null {\n  if (store.root !== '') return null;\n",
  },
  {
    expect: 'show: ok, notFound',
    file: 'src/beads/bd-store.ts',
    from: 'if (isNoIssuesFound(call.run)) {',
    name: "(d) map bd's missing-id answer to failed",
    to: 'if (isNoIssuesFound(call.run) && call.run == null) {',
  },
  {
    expect: 'list: an unrecognised shape is failed',
    file: 'src/beads/bd-store.ts',
    from: '  if (!Array.isArray(value)) {\n    return {\n      failed: shapeFailed(',
    name: '(e) return [] on an unrecognised list shape',
    to: '  if (!Array.isArray(value)) {\n    return {issues: [], ok: true};\n  }\n  if (value == null) {\n    return {\n      failed: shapeFailed(',
  },
  {
    expect: 'two writers at once: the export that starts last renames last',
    file: 'src/beads/bd-store.ts',
    from: "      mkdirSync(lockPath);\n      return {kind: 'held', path: lockPath};",
    name: '(f) export without the lock (home-base-5igc3.97.4 F1)',
    to: "      return {kind: 'held', path: lockPath};",
  },
  {
    expect: 'every bd call turns bd’s own auto-export off',
    file: 'src/beads/bd-store.ts',
    from: 'const NO_AUTO_EXPORT_ENV: BrEnv = {BD_EXPORT_AUTO: ',
    name: "(g) leave bd's own auto-export on (home-base-5igc3.97.4 F2)",
    to: 'const NO_AUTO_EXPORT_ENV: BrEnv = {BD_EXPORT_AUTO_OFF: ',
  },
];

let allCaught = true;
for (const control of CONTROLS) {
  const path = join(root, control.file);
  const original = readFileSync(path, 'utf8');
  if (original.split(control.from).length !== 2) {
    console.log(`${control.name}: the code moved, the control cannot apply`);
    allCaught = false;
    continue;
  }
  writeFileSync(path, original.replace(control.from, control.to));
  try {
    const run = spawnSync(
      'bun',
      ['test', '--timeout=60000', 'tests/beads-bd-store.test.ts'],
      {cwd: root, encoding: 'utf8'},
    );
    const out = `${run.stdout}${run.stderr}`;
    const failed = [...out.matchAll(/\(fail\) (.+?) \[/g)].map((m) => m[1]);
    const caught = failed.some(
      (name) => name?.includes(control.expect) === true,
    );
    allCaught &&= caught;
    console.log(
      `${control.name}: ${caught ? 'CAUGHT' : 'NOT CAUGHT'} (exit ${run.status})`,
    );
    for (const name of failed) console.log(`    (fail) ${name}`);
  } finally {
    writeFileSync(path, original);
  }
}
console.log(allCaught ? 'every control was caught' : 'a control was missed');
process.exit(allCaught ? 0 : 1);
