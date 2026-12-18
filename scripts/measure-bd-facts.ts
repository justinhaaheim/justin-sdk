#!/usr/bin/env bun
/**
 * Measure the bd 1.1.0 behaviours the bd store in src/beads/bd-store.ts relies
 * on (home-base-5igc3.97.1), in a throwaway repo under $TMPDIR.
 *
 *   bun run scripts/measure-bd-facts.ts --bd <path to bd> [--keep]
 *
 * It never runs bd outside the scratch repo it creates: bd walks UP from its
 * cwd to find a `.beads/`, so every call passes `cwd` inside the lab.
 */
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const argv = process.argv.slice(2);
if (argv.includes('--help')) {
  console.log(
    'measure-bd-facts --bd <path> [--keep]\n\nBuilds a throwaway bd repo under $TMPDIR and prints what bd does for each call the bd store makes. Writes nothing outside that repo.',
  );
  process.exit(0);
}
const bdIndex = argv.indexOf('--bd');
const bd = bdIndex === -1 ? null : (argv[bdIndex + 1] ?? null);
if (bd == null) {
  console.error('--bd <path> is required');
  process.exit(2);
}
const keep = argv.includes('--keep');

const lab = mkdtempSync(join(tmpdir(), 'bd-facts-'));
const repo = join(lab, 'repo');

interface Ran {
  status: number | null;
  stderr: string;
  stdout: string;
}

function run(cwd: string, cmd: string, args: string[]): Ran {
  const proc = spawnSync(cmd, args, {cwd, encoding: 'utf8'});
  return {
    status: proc.status,
    stderr: (proc.stderr ?? '').trim(),
    stdout: (proc.stdout ?? '').trim(),
  };
}

function bdIn(cwd: string, args: string[]): Ran {
  return run(cwd, bd ?? 'bd', args);
}

function show(label: string, ran: Ran, max = 400): void {
  console.log(`\n## ${label}\n  exit ${ran.status}`);
  if (ran.stdout !== '') console.log(`  stdout: ${ran.stdout.slice(0, max)}`);
  if (ran.stderr !== '') console.log(`  stderr: ${ran.stderr.slice(0, max)}`);
}

function json(ran: Ran): unknown {
  try {
    return JSON.parse(ran.stdout);
  } catch {
    return null;
  }
}

function first(value: unknown): Record<string, unknown> {
  const record = Array.isArray(value) ? (value[0] as unknown) : value;
  return record != null && typeof record === 'object'
    ? (record as Record<string, unknown>)
    : {};
}

run(lab, 'mkdir', ['-p', repo]);
run(repo, 'git', ['init', '-q', '-b', 'main']);
run(repo, 'git', ['config', 'user.email', 'lab@example.invalid']);
run(repo, 'git', ['config', 'user.name', 'lab']);
show(
  'init',
  bdIn(repo, ['init', '--prefix', 'lab', '--non-interactive', '--quiet']),
);
for (const [key, value] of [
  ['types.custom', 'session,question,docs'],
  ['export.auto', 'true'],
  ['export.interval', '1s'],
  ['export.git-add', 'true'],
] as const) {
  const set = bdIn(repo, ['config', 'set', key, value]);
  if (set.status !== 0) show(`config set ${key}`, set);
}
run(repo, 'git', ['add', '-A']);
run(repo, 'git', ['commit', '-q', '-m', 'init']);

const labels = [
  'request',
  'sid:8b5a9994-f61a-40dd-bfb2-fc6eb6fcce68',
  'cmux-surface:5F1C4A2E-9B7D-4C3E-8A1F-0D2E3B4C5A6F',
  'cmux-ws:5F1C4A2E-9B7D-4C3E-8A1F-0D2E3B4C5A6F',
  'qid:710',
  'short:Life_sessions_hand_off',
  'to:home-base-5igc3:97',
  'title-set:2026-12-18T10:11:12.345Z',
  'continues:lab-abc',
  'continued-by:lab-def',
  'handoff-number:3',
  'compactions:2',
  'chain:Moe',
  'chain-priority:1',
  'session-role:mayor',
  'spawned-by:lab-x',
  'spawned:lab-y',
  'stage:code-done',
  'mark:2b50',
  'tag:HB',
  'timeout:24h',
  'about-session:8b5a9994',
  'overarching-set:2026-12-18T10:11:12Z',
];
console.log(
  `\nlongest label: ${Math.max(...labels.map((label) => label.length))}`,
);
const parentRan = bdIn(repo, [
  'create',
  '--json',
  '--title=Parent bead',
  '--type=session',
  `--labels=${labels.join(',')}`,
  '--priority=2',
  '--description=parent body',
]);
show('create parent (session type, every label shape)', parentRan, 200);
const parentId = String(first(json(parentRan)).id);
const parentShown = first(json(bdIn(repo, ['show', parentId, '--json'])));
const gotLabels = Array.isArray(parentShown.labels)
  ? (parentShown.labels as string[])
  : [];
console.log(
  `  labels kept: ${gotLabels.length} of ${labels.length}; missing: ${JSON.stringify(labels.filter((label) => !gotLabels.includes(label)))}`,
);
console.log(`  show keys: ${Object.keys(parentShown).sort().join(',')}`);

const childRan = bdIn(repo, [
  'create',
  '--json',
  '--title=-x child starting with a dash',
  '--type=question',
  `--parent=${parentId}`,
  '--labels=qid:711',
  '--no-inherit-labels',
]);
show('create child --no-inherit-labels, title starting with -', childRan, 200);
const childId = String(first(json(childRan)).id);
const childShown = first(json(bdIn(repo, ['show', childId, '--json'])));
console.log(
  `  child labels: ${JSON.stringify(childShown.labels)} parent: ${JSON.stringify(childShown.parent)} title: ${JSON.stringify(childShown.title)}`,
);

const inheritRan = bdIn(repo, [
  'create',
  '--json',
  '--title=inheriting child',
  '--type=task',
  `--parent=${parentId}`,
]);
const inheritId = String(first(json(inheritRan)).id);
const inheritShown = first(json(bdIn(repo, ['show', inheritId, '--json'])));
console.log(
  `\n## create child WITHOUT --no-inherit-labels\n  labels: ${Array.isArray(inheritShown.labels) ? inheritShown.labels.length : 'none'}`,
);

const plainRan = bdIn(repo, [
  'create',
  '--json',
  '--title=Plain',
  '--type=docs',
]);
const plainId = String(first(json(plainRan)).id);
const plainShown = first(json(bdIn(repo, ['show', plainId, '--json'])));
console.log(
  `\n## plain create, no labels\n  labels key present: ${'labels' in plainShown} value ${JSON.stringify(plainShown.labels)}; parent ${JSON.stringify(plainShown.parent)}`,
);

show(
  'create --status (no such flag?)',
  bdIn(repo, ['create', '--json', '--title=S', '--type=task', '--status=open']),
);

show(
  'show two ids, second missing',
  bdIn(repo, ['show', parentId, 'lab-nope', '--json']),
);
show(
  'show two ids, first missing',
  bdIn(repo, ['show', 'lab-nope', parentId, '--json']),
);
show('show one missing', bdIn(repo, ['show', 'lab-nope', '--json']));
const both = json(bdIn(repo, ['show', parentId, childId, '--json']));
console.log(
  `\n## show two present ids\n  array of ${Array.isArray(both) ? both.length : 'not an array'}`,
);

const kids = bdIn(repo, ['children', parentId, '--json']);
show('children --json', kids, 300);
const kidsJson = json(kids);
console.log(
  `  shape: ${Array.isArray(kidsJson) ? `array of ${kidsJson.length}, keys ${Object.keys(first(kidsJson)).sort().join(',')}` : typeof kidsJson}`,
);
show(
  'children of a missing id',
  bdIn(repo, ['children', 'lab-nope', '--json']),
);
show('children of a leaf', bdIn(repo, ['children', plainId, '--json']));

const parentDeps = first(json(bdIn(repo, ['show', parentId, '--json'])));
console.log(
  `\n## parent show: dependents key ${JSON.stringify(Object.keys(parentDeps).filter((k) => k.startsWith('depend')))}`,
);

show(
  'update every field',
  bdIn(repo, [
    'update',
    plainId,
    '--title=Plain renamed',
    '--status=in_progress',
    '--description=new body',
    '--acceptance=- accept it',
    '--notes=- some notes',
    '--add-label=stage:tested',
    '--add-label=tag:HB',
    '--json',
  ]),
  300,
);
const updated = first(json(bdIn(repo, ['show', plainId, '--json'])));
console.log(
  `  after: title ${JSON.stringify(updated.title)} status ${JSON.stringify(updated.status)} acceptance_criteria ${JSON.stringify(updated.acceptance_criteria)} notes ${JSON.stringify(updated.notes)} labels ${JSON.stringify(updated.labels)}`,
);
show(
  'update --remove-label',
  bdIn(repo, ['update', plainId, '--remove-label=tag:HB']),
);
show(
  'update --parent set',
  bdIn(repo, ['update', plainId, `--parent=${parentId}`]),
);
console.log(
  `  parent now ${JSON.stringify(first(json(bdIn(repo, ['show', plainId, '--json']))).parent)}`,
);
show('update --parent= (empty)', bdIn(repo, ['update', plainId, '--parent=']));
console.log(
  `  parent now ${JSON.stringify(first(json(bdIn(repo, ['show', plainId, '--json']))).parent)}`,
);
bdIn(repo, ['update', plainId, `--parent=${parentId}`]);
show(
  'update --parent "" (separate arg)',
  bdIn(repo, ['update', plainId, '--parent', '']),
);
console.log(
  `  parent now ${JSON.stringify(first(json(bdIn(repo, ['show', plainId, '--json']))).parent)}`,
);
show('update --force', bdIn(repo, ['update', plainId, '--force']));
show('update a missing id', bdIn(repo, ['update', 'lab-nope', '--notes=x']));
show(
  'update unknown flag',
  bdIn(repo, ['update', plainId, '--no-such-flag=1']),
);

show(
  'close parent with open children',
  bdIn(repo, ['close', parentId, '--reason=done']),
);
show(
  'close child --reason',
  bdIn(repo, ['close', childId, '--reason=answer: yes']),
);
const closed = first(json(bdIn(repo, ['show', childId, '--json'])));
console.log(
  `  after: status ${JSON.stringify(closed.status)} close_reason ${JSON.stringify(closed.close_reason)} closed_at ${JSON.stringify(closed.closed_at)}`,
);
show('close it again', bdIn(repo, ['close', childId, '--reason=again']));
show('close a missing id', bdIn(repo, ['close', 'lab-nope', '--reason=x']));
show('reopen', bdIn(repo, ['reopen', childId]));
console.log(
  `  after: status ${JSON.stringify(first(json(bdIn(repo, ['show', childId, '--json']))).status)}`,
);
show('reopen an open bead', bdIn(repo, ['reopen', childId]));
bdIn(repo, ['close', childId, '--reason=done']);

const listAll = json(bdIn(repo, ['list', '--json', '--limit', '0', '--all']));
const listOpen = json(bdIn(repo, ['list', '--json', '--limit', '0']));
console.log(
  `\n## list\n  --all: ${Array.isArray(listAll) ? listAll.length : typeof listAll}; open only: ${Array.isArray(listOpen) ? listOpen.length : typeof listOpen}`,
);
const twoTypes = json(
  bdIn(repo, [
    'list',
    '--json',
    '--limit',
    '0',
    '--all',
    '-t',
    'session',
    '-t',
    'question',
  ]),
);
console.log(
  `  -t session -t question: ${Array.isArray(twoTypes) ? twoTypes.map((i) => first(i).issue_type).join(',') : JSON.stringify(twoTypes)}`,
);
const oneType = json(
  bdIn(repo, ['list', '--json', '--limit', '0', '--all', '-t', 'question']),
);
console.log(
  `  -t question: ${Array.isArray(oneType) ? oneType.length : JSON.stringify(oneType)}`,
);
const labelAnd = json(
  bdIn(repo, [
    'list',
    '--json',
    '--limit',
    '0',
    '--all',
    '-l',
    'request',
    '-l',
    'qid:710',
  ]),
);
const labelAndNone = json(
  bdIn(repo, [
    'list',
    '--json',
    '--limit',
    '0',
    '--all',
    '-l',
    'request',
    '-l',
    'qid:711',
  ]),
);
console.log(
  `  -l request -l qid:710: ${Array.isArray(labelAnd) ? labelAnd.length : '?'}; -l request -l qid:711: ${Array.isArray(labelAndNone) ? labelAndNone.length : '?'}`,
);
const emptyList = bdIn(repo, [
  'list',
  '--json',
  '--limit',
  '0',
  '-l',
  'nothing-has-this',
]);
show('list matching nothing', emptyList);
const listRecord = first(listAll);
console.log(`  list record keys: ${Object.keys(listRecord).sort().join(',')}`);

const commaTypes = json(
  bdIn(repo, [
    'list',
    '--json',
    '--limit',
    '0',
    '--all',
    '--type=session,question',
  ]),
);
console.log(
  `  --type=session,question: ${Array.isArray(commaTypes) ? commaTypes.map((i) => first(i).issue_type).join(',') : JSON.stringify(commaTypes)}`,
);

// Claiming a parent whose child is open (br refuses without --force).
const claimParent = String(
  first(
    json(bdIn(repo, ['create', '--json', '--title=claim me', '--type=task'])),
  ).id,
);
bdIn(repo, [
  'create',
  '--json',
  '--title=open kid',
  '--type=task',
  `--parent=${claimParent}`,
  '--no-inherit-labels',
]);
show(
  'update --status=in_progress on a parent with an open child',
  bdIn(repo, ['update', claimParent, '--status=in_progress']),
);
show(
  'close --force on a parent with an open child',
  bdIn(repo, ['close', claimParent, '--reason=x', '--force']),
);
show('import --help', bdIn(repo, ['import', '--help']), 600);

const exportPath = join(repo, '.beads', 'out.jsonl');
const exported = bdIn(repo, ['export', '-o', exportPath]);
show('export -o', exported);
const lines = readFileSync(exportPath, 'utf8').trim().split('\n');
console.log(
  `  ${lines.length} lines; first keys ${Object.keys(
    first(JSON.parse(lines[0] ?? '{}')),
  )
    .sort()
    .join(',')}`,
);

// A linked git worktree of the bd repo.
const worktree = join(lab, 'wt');
run(repo, 'git', ['add', '-A']);
run(repo, 'git', ['commit', '-q', '-m', 'beads']);
show(
  'git worktree add',
  run(repo, 'git', ['worktree', 'add', '-q', worktree, '-b', 'wt']),
);
console.log(
  `  worktree .beads holds: ${run(worktree, 'ls', ['-a', '.beads']).stdout.replaceAll('\n', ' ')}`,
);
const wtList = bdIn(worktree, ['list', '--json', '--limit', '0', '--all']);
show('list from the worktree', wtList, 200);
const wtCreate = bdIn(worktree, [
  'create',
  '--json',
  '--title=made in worktree',
  '--type=task',
]);
show('create from the worktree', wtCreate, 200);
const wtId = String(first(json(wtCreate)).id);
const seenFromPrimary = bdIn(repo, ['show', wtId, '--json']);
console.log(
  `  primary sees ${wtId}: exit ${seenFromPrimary.status}; worktree .beads now: ${run(worktree, 'ls', ['-a', '.beads']).stdout.replaceAll('\n', ' ')}`,
);
show('where (from the worktree)', bdIn(worktree, ['where']));

if (keep) {
  console.log(`\nlab kept at ${lab}`);
} else {
  rmSync(lab, {force: true, recursive: true});
}
