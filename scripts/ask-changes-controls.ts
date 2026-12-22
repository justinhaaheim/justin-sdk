#!/usr/bin/env bun
/**
 * Negative controls for tests/thread-ask-changes.test.ts and home-base's
 * src/triage/item-changes.test.ts (home-base-5igc3.127.1).
 *
 * Each control breaks one rule in one source file, runs only the tests that
 * carry its [NC-…] tag and requires them to FAIL. The file is restored after
 * every control. A control whose text is not found exactly once is itself a
 * failure, so it cannot pass because the code moved. A run in which no test
 * matched is a failure too.
 *
 * While this runs, a source file is briefly wrong in this checkout: do not run
 * `bun run signal`, a test or a commit here until it exits.
 *
 *   bun run test:ask-changes:controls [--help] [<tag>…]
 */

import {spawnSync} from 'child_process';
import {readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

const ROOT = resolve(import.meta.dirname, '..');
const HOME_BASE = resolve(ROOT, '..', '..');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'ask-changes-controls: break each rule the thread-ask-changes and item-changes tests guard, run the guarding tests, and require them to fail. Rewrites files under src/ briefly and restores them. Name tags (NC-moved) to run only those.\n',
  );
  process.exit(0);
}

interface Control {
  file: string;
  find: string;
  replace: string;
  tag: string;
}

const LINES = 'src/thread/ask-changes.ts';
const GIT = 'src/thread/ask-changes-git.ts';
const DOCUMENTS = 'src/thread/ask-documents.ts';
const ASK = 'src/thread/ask.ts';
const SHOW = 'src/thread/changes-command.ts';
const RENDER = 'src/thread/ask-render.ts';
const ITEM = '../../src/triage/item-changes.ts';

const CONTROLS: Control[] = [
  {
    file: LINES,
    find: "n === 1 ? '' : 's'",
    replace: "n === 0 ? '' : 's'",
    tag: 'NC-form',
  },
  {
    file: LINES,
    find: 'return changeContextLine(change) === line ? change : null;',
    replace: 'return change;',
    tag: 'NC-strict',
  },
  {
    file: ASK,
    find: '      ...pullRequests.lines,\n      ...paths.map(documentContextLine),\n      ...authored,',
    replace:
      '      ...authored,\n      ...pullRequests.lines,\n      ...paths.map(documentContextLine),',
    tag: 'NC-first',
  },
  {
    file: GIT,
    find: "if (dots === '...') {",
    replace: "if (dots === '....') {",
    tag: 'NC-spec',
  },
  {
    file: GIT,
    find: "if (basename(dir) === '.git') return {kind: 'root', root: dirname(dir)};",
    replace: '',
    tag: 'NC-worktree',
  },
  {
    file: GIT,
    find: 'if (sized.size.files === 0) {',
    replace: 'if (sized.size.files < 0) {',
    tag: 'NC-refuse',
  },
  {
    file: GIT,
    find: 'if (split.id === named.id) {',
    replace: 'if (split.id === root) {',
    tag: 'NC-refuse',
  },
  {
    file: ASK,
    find: 'if (handWritten != null) return refuse(handWritten);',
    replace: '',
    tag: 'NC-refuse',
  },
  {
    file: GIT,
    find: "return /^[0-9a-f]{40,64}$/u.test(id) ? {id, kind: 'found'} : {kind: 'none'};",
    replace: "return {id, kind: 'found'};",
    tag: 'NC-option',
  },
  {
    file: 'src/thread/ask-permission-refusal.ts',
    find: "      ...(ask.changes ?? []).map((value) => flag('change', value)),\n",
    replace: '',
    tag: 'NC-anyway',
  },
  {
    file: ASK,
    find: 'if (pr != null || branch == null) continue;',
    replace: 'if (pr != null) continue;',
    tag: 'NC-pr',
  },
  {
    file: ASK,
    find: "} else if (found.kind === 'notLookedUp') {",
    replace: "} else if (found.kind === 'none') {",
    tag: 'NC-lookup',
  },
  {
    file: GIT,
    find: 'if (headRefName !== branch) {',
    replace: 'if (headRefName == null) {',
    tag: 'NC-gh',
  },
  {
    file: GIT,
    find: '      timeout: PULL_REQUEST_TIMEOUT_MS,\n',
    replace: '      timeout: 6 * PULL_REQUEST_TIMEOUT_MS,\n',
    tag: 'NC-gh',
  },
  {
    file: DOCUMENTS,
    find: 'const FILE_MODE = 0o600;',
    replace: 'const FILE_MODE = 0o644;',
    tag: 'NC-document',
  },
  {
    file: DOCUMENTS,
    find: "{flag: 'wx', mode: FILE_MODE}",
    replace: '{mode: FILE_MODE}',
    tag: 'NC-overwrite',
  },
  {
    file: SHOW,
    find: '      part.read.now.diff,\n',
    replace: "      Buffer.from(part.read.now.diff.toString('utf-8')),\n",
    tag: 'NC-bytes',
  },
  {
    file: GIT,
    find: "if (named.id === head) return {kind: 'same'};",
    replace: "if (named.id !== '') return {kind: 'same'};",
    tag: 'NC-moved',
  },
  {
    file: GIT,
    find: "      : {kind: 'deleted', name: words};",
    replace: "      : {kind: 'same'};",
    tag: 'NC-deleted',
  },
  {
    file: GIT,
    find: "    GIT_OPTIONAL_LOCKS: '0',",
    replace: "    GIT_OPTIONAL_LOCKS: '1',",
    tag: 'NC-readonly',
  },
  {
    file: GIT,
    find: "  '--no-ext-diff',\n",
    replace: '',
    tag: 'NC-drivers',
  },
  {
    file: GIT,
    find: "  '--no-textconv',\n",
    replace: '',
    tag: 'NC-drivers',
  },
  {
    file: SHOW,
    find: 'return line == null ? 3 : 1;',
    replace: 'return 3;',
    tag: 'NC-none',
  },
  {
    file: SHOW,
    find: 'if (fresh != null && asked.found.length === 1) {',
    replace: 'if (fresh != null && asked.found.length === 0) {',
    tag: 'NC-fresh',
  },
  {
    file: SHOW,
    find: "{...read.now, diff: read.now.diff.toString('utf-8')}",
    replace: '{...read.now}',
    tag: 'NC-json',
  },
  {
    file: RENDER,
    find: 'const context = change.rest.map(',
    replace: 'const context = ask.context.map(',
    tag: 'NC-report',
  },
  {
    file: 'src/thread/session-handoff.ts',
    find: '              ...changeRenderOf(questions, input),\n',
    replace: '',
    tag: 'NC-callers',
  },
  {
    file: 'src/thread/part-one.ts',
    find: ': {changeCommits: input.changeCommits}),',
    replace: ': {}),',
    tag: 'NC-callers',
  },
  {
    file: ITEM,
    find: "      '--focus',\n      'true',\n",
    replace: '',
    tag: 'NC-item',
  },
  {
    file: ITEM,
    find: 'if (entries.length === 0) return null;',
    replace: '',
    tag: 'NC-item-null',
  },
];

function runTests(tag: string): {failed: number; ran: number} {
  const triage = tag.startsWith('NC-item');
  const run = spawnSync(
    process.execPath,
    [
      'test',
      '--timeout=60000',
      triage
        ? 'src/triage/item-changes.test.ts'
        : 'tests/thread-ask-changes.test.ts',
      '-t',
      `\\[${tag}\\]`,
    ],
    {cwd: triage ? HOME_BASE : ROOT, encoding: 'utf-8'},
  );
  const count = (word: string): number =>
    Number(new RegExp(`^ *(\\d+) ${word}$`, 'mu').exec(run.stderr)?.[1] ?? 0);
  const failed = count('fail');
  return {failed, ran: failed + count('pass')};
}

const only = process.argv.slice(2);
let bad = 0;
for (const control of CONTROLS) {
  if (only.length > 0 && !only.includes(control.tag)) continue;
  const path = join(ROOT, control.file);
  const text = readFileSync(path, 'utf-8');
  const found = text.split(control.find).length - 1;
  const name = `${control.tag} · ${control.file}`;
  if (found !== 1) {
    bad += 1;
    console.log(`BAD   ${name}: its text is there ${found} times, not once`);
    continue;
  }
  let result: {failed: number; ran: number};
  try {
    writeFileSync(
      path,
      text.replace(control.find, () => control.replace),
    );
    result = runTests(control.tag);
  } finally {
    writeFileSync(path, text);
  }
  const caught = result.failed > 0;
  if (!caught) bad += 1;
  console.log(
    `${caught ? 'ok   ' : 'BAD  '} ${name}: ${result.failed} of ${result.ran} failed with "${control.find.trim().split('\n')[0]}" broken`,
  );
}
console.log(
  bad === 0 ? 'Every control was caught.' : `${bad} control(s) not caught.`,
);
process.exit(bad === 0 ? 0 : 1);
