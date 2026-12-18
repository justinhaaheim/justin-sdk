/**
 * The bd store behind the typed br helpers, against a scripted fake bd
 * (home-base-5igc3.97.1): every helper's ok, notFound and failed paths, the
 * flags it sends, the export after each write, and discovery (D2, D3, D13).
 * The real-bd contract is tests/beads-bd-contract.test.ts.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  brChildren,
  brClose,
  brCreate,
  brExportLag,
  brFailureMayHaveWritten,
  brList,
  brReopen,
  brShow,
  brShowMany,
  brSyncStatus,
  brUpdate,
  findBeadsDb,
  findBeadsWorkspace,
  resolveRecordedBeadsDb,
  saysBeadsLocked,
  trackerOfDb,
} from '../src/beads/br';
import {beadsWorkspaceNear} from '../src/thread/session-line';

/** One scripted answer: the first rule whose `args` prefix matches wins. */
interface Rule {
  args: string[];
  exit?: number;
  stderr?: string;
  stdout?: string;
}

const FAKE = `#!/usr/bin/env bun
import {appendFileSync, readFileSync, writeFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
const dir = dirname(process.argv[1]);
const args = process.argv.slice(2);
appendFileSync(join(dir, 'calls.jsonl'), JSON.stringify({args, autoExport: process.env.BD_EXPORT_AUTO ?? null, cwd: process.cwd()}) + '\\n');
if (args[0] === 'export' && args[1] === '-o') {
  writeFileSync(args[2], readFileSync(join(dir, 'export.jsonl'), 'utf8'));
  process.exit(Number(readFileSync(join(dir, 'export-exit'), 'utf8')));
}
const rules = JSON.parse(readFileSync(join(dir, 'rules.json'), 'utf8'));
for (const rule of rules) {
  if (rule.args.every((arg, i) => args[i] === arg)) {
    if (rule.stdout) process.stdout.write(rule.stdout);
    if (rule.stderr) process.stderr.write(rule.stderr);
    process.exit(rule.exit ?? 0);
  }
}
process.stderr.write('fake bd: no rule for ' + args.join(' '));
process.exit(97);
`;

function realpath(path: string): string {
  return spawnSync('pwd', ['-P'], {cwd: path, encoding: 'utf8'}).stdout.trim();
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, {force: true, recursive: true});
});

/** A repo whose `.beads/` is a bd workspace, and a fake bd for it. */
function world(rules: Rule[], options: {exportExit?: number} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bd-store-'));
  made.push(root);
  const beadsDir = join(root, '.beads');
  mkdirSync(join(beadsDir, 'embeddeddolt'), {recursive: true});
  writeFileSync(
    join(beadsDir, 'metadata.json'),
    JSON.stringify({backend: 'dolt', database: 'dolt'}),
  );
  writeFileSync(join(beadsDir, 'issues.jsonl'), 'old\n');
  const fakeDir = join(root, 'fake');
  mkdirSync(fakeDir);
  const bin = join(fakeDir, 'bd');
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  writeFileSync(join(fakeDir, 'rules.json'), JSON.stringify(rules));
  writeFileSync(join(fakeDir, 'export.jsonl'), 'fresh export\n');
  writeFileSync(join(fakeDir, 'export-exit'), String(options.exportExit ?? 0));
  const db = join(beadsDir, 'embeddeddolt');
  return {
    beadsDir,
    calls: (): string[][] =>
      readFileSync(join(fakeDir, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => (JSON.parse(line) as {args: string[]}).args),
    exported: () => readFileSync(join(beadsDir, 'issues.jsonl'), 'utf8'),
    root,
    target: {db, env: {JUSTIN_SDK_BD_BIN: bin}},
  };
}

/**
 * A fake bd with state, for the export race (F1): `update <id>` appends the id
 * to db.txt; `export -o <file>` reads db.txt, marks that it started, waits
 * BD_FAKE_EXPORT_DELAY_MS, then writes what it read.
 */
const RACING_FAKE = `#!/usr/bin/env bun
import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
const dir = dirname(process.argv[1]);
const args = process.argv.slice(2);
const db = join(dir, 'db.txt');
if (args[0] === 'update') {
  appendFileSync(db, args[1] + '\\n');
  process.exit(0);
}
if (args[0] === 'export' && args[1] === '-o') {
  const snapshot = existsSync(db) ? readFileSync(db, 'utf8') : '';
  writeFileSync(join(dir, 'export-started-' + process.pid), '');
  await Bun.sleep(Number(process.env.BD_FAKE_EXPORT_DELAY_MS ?? '0'));
  writeFileSync(args[2], snapshot);
  process.exit(0);
}
process.stderr.write('racing fake bd: no rule for ' + args.join(' '));
process.exit(97);
`;

/** One writer process: `brUpdate` on the store, its outcome printed as JSON. */
const WRITER = `import {brUpdate} from ${JSON.stringify(join(import.meta.dir, '..', 'src', 'beads', 'br.ts'))};
const [db, bin, id] = process.argv.slice(2);
process.stdout.write(JSON.stringify(brUpdate({db, env: {JUSTIN_SDK_BD_BIN: bin}}, id, {notes: 'n'})));
`;

/** A bd workspace with the racing fake, and a writer script for child processes. */
function racingWorld() {
  const w = world([]);
  const fakeDir = join(w.root, 'fake');
  const bin = join(fakeDir, 'bd');
  writeFileSync(bin, RACING_FAKE);
  chmodSync(bin, 0o755);
  const writer = join(w.root, 'writer.ts');
  writeFileSync(writer, WRITER);
  return {...w, bin, db: w.target.db, fakeDir, writer};
}

const issue = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  issue_type: 'task',
  status: 'open',
  title: `T ${id}`,
  ...extra,
});
const NO_ISSUES = JSON.stringify({
  error: 'no issues found matching the provided IDs',
  schema_version: 1,
});
const SANDBOX =
  'Error: failed to open database: embeddeddolt: init schema: embeddeddolt: open db: failed to load database "jl": openat LOCK: operation not permitted';

describe('trackerOfDb', () => {
  test('a handle ending in embeddeddolt is bd, anything else br', () => {
    expect(trackerOfDb('/r/.beads/embeddeddolt')).toBe('bd');
    expect(trackerOfDb('/r/.beads/beads.db')).toBe('br');
  });
});

describe('reads', () => {
  test('list: bare array, --limit 0, labels AND, one call per type', () => {
    const w = world([
      {
        args: ['list', '--json', '--limit', '0', '--all', '-t', 'session'],
        stdout: JSON.stringify([issue('a-1', {labels: ['x']})]),
      },
      {
        args: ['list', '--json', '--limit', '0', '--all', '-t', 'question'],
        stdout: JSON.stringify([issue('a-2'), issue('a-1', {labels: ['x']})]),
      },
    ]);
    const out = brList(w.target, {
      all: true,
      labels: ['x', 'y'],
      types: ['session', 'question'],
    });
    expect(out.kind).toBe('ok');
    if (out.kind === 'ok')
      expect(out.issues.map((i) => i.id)).toEqual(['a-1', 'a-2']);
    expect(w.calls()).toEqual([
      [
        'list',
        '--json',
        '--limit',
        '0',
        '--all',
        '-t',
        'session',
        '-l',
        'x',
        '-l',
        'y',
      ],
      [
        'list',
        '--json',
        '--limit',
        '0',
        '--all',
        '-t',
        'question',
        '-l',
        'x',
        '-l',
        'y',
      ],
    ]);
  });

  test('list: an unrecognised shape is failed, never []', () => {
    const w = world([{args: ['list'], stdout: JSON.stringify({issues: []})}]);
    const out = brList(w.target, {all: false});
    expect(out.kind).toBe('failed');
  });

  test('list: bd failing is failed', () => {
    const w = world([{args: ['list'], exit: 1, stderr: 'Error: boom'}]);
    const out = brList(w.target, {all: false});
    expect(out.kind === 'failed' ? out.reason : '').toContain(
      'bd exited 1: Error: boom',
    );
  });

  test('show: ok, notFound on bd’s missing-id answer, failed otherwise', () => {
    const w = world([
      {
        args: ['show', 'a-1'],
        stdout: JSON.stringify([
          issue('a-1', {close_reason: 'answer: y', labels: ['sid:1']}),
        ]),
      },
      {
        args: ['show', 'a-9'],
        exit: 1,
        stderr: 'Error fetching a-9: no issue found matching "a-9"',
        stdout: NO_ISSUES,
      },
      {args: ['show', 'a-8'], exit: 1, stderr: 'Error: something else'},
    ]);
    const ok = brShow(w.target, 'a-1');
    expect(
      ok.kind === 'ok' ? [ok.issue.labels, ok.issue.closeReason] : ok,
    ).toEqual([['sid:1'], 'answer: y']);
    expect(brShow(w.target, 'a-9')).toEqual({id: 'a-9', kind: 'notFound'});
    expect(brShow(w.target, 'a-8').kind).toBe('failed');
  });

  test('show: a sandbox-refused LOCK is failed, saying the sandbox could not open the store (B11)', () => {
    const w = world([{args: ['show'], exit: 1, stderr: SANDBOX}]);
    const out = brShow(w.target, 'a-1');
    expect(out.kind).toBe('failed');
    const reason = out.kind === 'failed' ? out.reason : '';
    expect(reason).toContain("this session's sandbox cannot open the bd store");
    expect(saysBeadsLocked(reason)).toBe(false);
  });

  test('a bd lock is failed and reads as locked', () => {
    const w = world([
      {
        args: ['show'],
        exit: 1,
        stderr: 'embeddeddolt: another process holds the exclusive lock on x',
      },
    ]);
    const out = brShow(w.target, 'a-1');
    expect(out.kind === 'failed' && saysBeadsLocked(out.reason)).toBe(true);
  });

  test('showMany: one call; a missing id bd names is notFound; an unexplained gap is failed', () => {
    const w = world([
      {
        args: ['show', 'a-1', 'a-9', '--json'],
        stderr: 'Error fetching a-9: no issue found matching "a-9"',
        stdout: JSON.stringify([issue('a-1')]),
      },
      {
        args: ['show', 'a-1', 'a-7', '--json'],
        stdout: JSON.stringify([issue('a-1')]),
      },
      {args: ['show', 'a-8', 'a-9', '--json'], exit: 1, stdout: NO_ISSUES},
    ]);
    const some = brShowMany(w.target, ['a-1', 'a-9', 'a-1']);
    expect(
      some.kind === 'ok'
        ? [some.calls, some.notFound, some.issues.length]
        : some,
    ).toEqual([1, ['a-9'], 1]);
    expect(brShowMany(w.target, ['a-1', 'a-7']).kind).toBe('failed');
    const none = brShowMany(w.target, ['a-8', 'a-9']);
    expect(none.kind === 'ok' ? none.notFound : none).toEqual(['a-8', 'a-9']);
  });

  test('children: from bd children; [] is checked with show', () => {
    const w = world([
      {
        args: ['children', 'p-1'],
        stdout: JSON.stringify([
          issue('p-1.1', {parent: 'p-1', status: 'closed'}),
        ]),
      },
      {args: ['children', 'p-2'], stdout: '[]'},
      {args: ['show', 'p-2'], stdout: JSON.stringify([issue('p-2')])},
      {args: ['children', 'p-9'], stdout: '[]'},
      {args: ['show', 'p-9'], exit: 1, stdout: NO_ISSUES},
      {
        args: ['children', 'p-3'],
        stdout: JSON.stringify([
          issue('p-3.1'),
          issue('p-3.2', {parent: 'p-3'}),
        ]),
      },
      {
        args: ['children', 'p-4'],
        stdout: JSON.stringify([{id: 'p-4.1', parent: 'p-4'}]),
      },
    ]);
    expect(brChildren(w.target, 'p-1')).toEqual({
      children: [{id: 'p-1.1', status: 'closed', title: 'T p-1.1'}],
      kind: 'ok',
    });
    expect(brChildren(w.target, 'p-2')).toEqual({children: [], kind: 'ok'});
    expect(brChildren(w.target, 'p-9')).toEqual({id: 'p-9', kind: 'notFound'});
    expect(brChildren(w.target, 'p-3')).toEqual({
      children: [{id: 'p-3.2', status: 'open', title: 'T p-3.2'}],
      kind: 'ok',
    });
    expect(brChildren(w.target, 'p-4').kind).toBe('failed');
  });

  test('sync status and export lag cannot be told: a distinct failure, never in sync or zero', () => {
    const w = world([]);
    const status = brSyncStatus(w.target);
    const lag = brExportLag(w.target);
    expect(status.ok).toBe(false);
    expect(lag.ok).toBe(false);
    expect('notApplicable' in status && status.notApplicable).toBe(true);
    expect('notApplicable' in lag && lag.notApplicable).toBe(true);
  });

  test('a missing store is failed by name, and bd is not run', () => {
    const w = world([]);
    rmSync(w.target.db, {recursive: true});
    const out = brShow(w.target, 'a-1');
    expect(out.kind === 'failed' ? out.reason : '').toContain(
      'bd store not found',
    );
  });
});

describe('writes', () => {
  test('create with a parent passes --no-inherit-labels, and the export is rewritten', () => {
    const w = world([
      {args: ['create'], stdout: JSON.stringify(issue('p-1.1'))},
    ]);
    const out = brCreate(w.target, {
      labels: ['qid:1', 'to:p-1'],
      parent: 'p-1',
      title: '-x t',
      type: 'question',
    });
    expect(out).toEqual({id: 'p-1.1', kind: 'ok'});
    const [create] = w.calls();
    expect(create).toContain('--no-inherit-labels');
    expect(create).toContain('--title=-x t');
    expect(create).toContain('--labels=qid:1,to:p-1');
    expect(w.calls().at(-1)?.slice(0, 2)).toEqual(['export', '-o']);
    expect(w.exported()).toBe('fresh export\n');
  });

  test('create with a status is a second call; its failure names the created bead', () => {
    const ok = world([
      {args: ['create'], stdout: JSON.stringify(issue('s-1'))},
      {args: ['update', 's-1', '--status=in_progress']},
    ]);
    expect(
      brCreate(ok.target, {status: 'in_progress', title: 't', type: 'session'}),
    ).toEqual({id: 's-1', kind: 'ok'});
    const bad = world([
      {args: ['create'], stdout: JSON.stringify(issue('s-2'))},
      {args: ['update'], exit: 1, stderr: 'Error: boom'},
    ]);
    const out = brCreate(bad.target, {
      status: 'in_progress',
      title: 't',
      type: 'session',
    });
    expect(out.kind).toBe('failed');
    if (out.kind === 'failed') {
      expect(out.createdId).toBe('s-2');
      expect(brFailureMayHaveWritten(out)).toBe(true);
    }
  });

  test('a failed export after a landed write is written-with-warning, never nothing-written', () => {
    const w = world(
      [{args: ['create'], stdout: JSON.stringify(issue('e-1'))}],
      {exportExit: 1},
    );
    const out = brCreate(w.target, {title: 't', type: 'task'});
    expect(out.kind).toBe('failed');
    if (out.kind === 'failed') {
      expect(out.reason).toContain('the write is in the bd store');
      expect(brFailureMayHaveWritten(out)).toBe(true);
      expect(out.createdId).toBe('e-1');
    }
    expect(w.exported()).toBe('old\n');
  });

  test('an export-only auto-export failure counts as written', () => {
    const w = world([
      {
        args: ['update'],
        exit: 1,
        stderr: 'Error: auto-export: git add failed: exit status 128',
      },
    ]);
    expect(brUpdate(w.target, 'a-1', {notes: 'n'})).toEqual({kind: 'ok'});
  });

  test('a bd write failure may have written unless its words prove otherwise', () => {
    const w = world([
      {args: ['update', 'a-1'], exit: 1, stderr: 'Error: dolt commit failed'},
      {args: ['update', 'a-2'], exit: 1, stderr: 'Error: unknown flag: --nope'},
      {args: ['update', 'a-3'], exit: 1, stderr: SANDBOX},
    ]);
    const maybe = brUpdate(w.target, 'a-1', {notes: 'n'});
    const flag = brUpdate(w.target, 'a-2', {notes: 'n'});
    const sandbox = brUpdate(w.target, 'a-3', {notes: 'n'});
    expect(maybe.kind === 'failed' && brFailureMayHaveWritten(maybe)).toBe(
      true,
    );
    expect(flag.kind === 'failed' && brFailureMayHaveWritten(flag)).toBe(false);
    expect(sandbox.kind === 'failed' && brFailureMayHaveWritten(sandbox)).toBe(
      false,
    );
  });

  test('update spells acceptance and parent removal the bd way, and drops force', () => {
    const w = world([{args: ['update']}]);
    brUpdate(w.target, 'a-1', {
      acceptanceCriteria: 'ac',
      addLabels: ['l1'],
      force: true,
      notes: 'n',
      parent: {kind: 'remove'},
      removeLabels: ['l2'],
      status: 'open',
      title: 't',
    });
    expect(w.calls()[0]).toEqual([
      'update',
      'a-1',
      '--title=t',
      '--status=open',
      '--acceptance=ac',
      '--notes=n',
      '--add-label=l1',
      '--remove-label=l2',
      '--parent=',
    ]);
  });

  test('close refuses an already closed bead and a parent with open children, the br way', () => {
    const w = world([
      {
        args: ['show', 'c-1'],
        stdout: JSON.stringify([
          issue('c-1', {close_reason: 'answer: a', status: 'closed'}),
        ]),
      },
      {args: ['show', 'c-2'], stdout: JSON.stringify([issue('c-2')])},
      {
        args: ['children', 'c-2'],
        stdout: JSON.stringify([issue('c-2.1', {parent: 'c-2'})]),
      },
      {args: ['show', 'c-3'], stdout: JSON.stringify([issue('c-3')])},
      {
        args: ['children', 'c-3'],
        stdout: JSON.stringify([
          issue('c-3.1', {parent: 'c-3', status: 'closed'}),
        ]),
      },
      {args: ['close', 'c-3']},
      {args: ['show', 'c-9'], exit: 1, stdout: NO_ISSUES},
    ]);
    const closed = brClose(w.target, 'c-1', 'again');
    expect(closed.kind === 'failed' ? closed.reason : '').toContain(
      'already closed',
    );
    const parent = brClose(w.target, 'c-2', 'done');
    expect(parent.kind === 'failed' ? parent.reason : '').toContain(
      '1/1 open children',
    );
    expect(parent.kind === 'failed' && brFailureMayHaveWritten(parent)).toBe(
      false,
    );
    expect(brClose(w.target, 'c-3', 'done')).toEqual({kind: 'ok'});
    expect(brClose(w.target, 'c-9', 'done').kind).toBe('failed');
    expect(w.calls().filter((args) => args[0] === 'close')).toEqual([
      ['close', 'c-3', '--reason=done'],
    ]);
  });

  test('reopen: ok, and a failure is failed', () => {
    const w = world([
      {args: ['reopen', 'r-1']},
      {args: ['reopen', 'r-9'], exit: 1, stderr: 'Error: x'},
    ]);
    expect(brReopen(w.target, 'r-1')).toEqual({kind: 'ok'});
    expect(brReopen(w.target, 'r-9').kind).toBe('failed');
  });

  test('a failed export still releases the export lock', () => {
    const w = world([{args: ['update']}], {exportExit: 1});
    expect(brUpdate(w.target, 'a-1', {notes: 'n'}).kind).toBe('failed');
    expect(existsSync(join(w.beadsDir, '.export-lock'))).toBe(false);
  });

  test('a stale export lock (older than 2 minutes) is taken over, then released', () => {
    const w = world([{args: ['update']}]);
    const lock = join(w.beadsDir, '.export-lock');
    mkdirSync(lock);
    const old = (Date.now() - 180_000) / 1000;
    utimesSync(lock, old, old);
    expect(brUpdate(w.target, 'a-1', {notes: 'n'})).toEqual({kind: 'ok'});
    expect(w.exported()).toBe('fresh export\n');
    expect(existsSync(lock)).toBe(false);
  });

  test('two writers at once: the export that starts last renames last, so it holds both writes (F1)', async () => {
    const w = racingWorld();
    const run = (id: string, delayMs: number) =>
      Bun.spawn([process.execPath, w.writer, w.db, w.bin, id], {
        env: {...process.env, BD_FAKE_EXPORT_DELAY_MS: String(delayMs)},
        stderr: 'pipe',
        stdout: 'pipe',
      });
    // The slow writer's export takes its snapshot, then holds it 1.5 s.
    const slow = run('a-1', 1500);
    const started = Date.now();
    while (
      !readdirSync(w.fakeDir).some((name) => name.startsWith('export-started'))
    ) {
      if (Date.now() - started > 20_000) {
        throw new Error('the slow writer never started its export');
      }
      await Bun.sleep(20);
    }
    // The fast writer writes after that snapshot and exports at once.
    const fast = run('b-1', 0);
    const [slowOut, fastOut, slowErr, fastErr] = await Promise.all([
      new Response(slow.stdout).text(),
      new Response(fast.stdout).text(),
      new Response(slow.stderr).text(),
      new Response(fast.stderr).text(),
    ]);
    expect([await slow.exited, await fast.exited, slowErr, fastErr]).toEqual([
      0,
      0,
      '',
      '',
    ]);
    expect([JSON.parse(slowOut), JSON.parse(fastOut)]).toEqual([
      {kind: 'ok'},
      {kind: 'ok'},
    ]);
    expect(w.exported().trim().split('\n').sort()).toEqual(['a-1', 'b-1']);
    expect(existsSync(join(w.beadsDir, '.export-lock'))).toBe(false);
  });

  test('every bd call turns bd’s own auto-export off, so a write exports once (F2)', () => {
    const w = world([
      {args: ['create'], stdout: JSON.stringify(issue('s-1'))},
      {args: ['update', 's-1', '--status=in_progress']},
      {args: ['update', 'a-1']},
      {args: ['reopen', 'r-1']},
      {args: ['show', 'c-3'], stdout: JSON.stringify([issue('c-3')])},
      {args: ['children', 'c-3'], stdout: '[]'},
      {args: ['close', 'c-3']},
    ]);
    brCreate(w.target, {status: 'in_progress', title: 't', type: 'session'});
    brUpdate(w.target, 'a-1', {notes: 'n'});
    brReopen(w.target, 'r-1');
    brClose(w.target, 'c-3', 'done');
    const calls = readFileSync(join(w.root, 'fake', 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as {args: string[]; autoExport: unknown});
    expect(calls.map((call) => call.args[0])).toEqual([
      'create',
      'update',
      'export',
      'update',
      'export',
      'reopen',
      'export',
      'show',
      'children',
      'show',
      'close',
      'export',
    ]);
    expect(new Set(calls.map((call) => call.autoExport))).toEqual(
      new Set(['false']),
    );
  });

  test('bd runs with the repo root as its cwd', () => {
    const w = world([{args: ['reopen']}]);
    brReopen(w.target, 'r-1');
    const first =
      readFileSync(join(w.root, 'fake', 'calls.jsonl'), 'utf8').split(
        '\n',
      )[0] ?? '';
    expect((JSON.parse(first) as {cwd: string}).cwd).toBe(realpath(w.root));
  });
});

describe('discovery (D2, D3, D13)', () => {
  const bdKnob = () => ({
    kind: 'read' as const,
    source: 'project' as const,
    tracker: 'bd' as const,
  });
  const brKnob = () => ({
    kind: 'read' as const,
    source: 'default' as const,
    tracker: 'br' as const,
  });

  test('tracker bd + bd workspace = found, the embeddeddolt handle', () => {
    const w = world([]);
    expect(findBeadsDb(w.beadsDir, {readTracker: bdKnob})).toEqual({
      db: w.target.db,
      kind: 'found',
    });
  });

  test('no knob + bd workspace = none, naming the knob', () => {
    const w = world([]);
    const out = findBeadsDb(w.beadsDir, {readTracker: brKnob});
    expect(out.kind).toBe('none');
    expect(out.kind === 'none' ? out.reason : '').toContain(
      'componentConfig.thread.tracker',
    );
  });

  test('an unreadable knob on a bd workspace is failed, never none', () => {
    const w = world([]);
    const out = findBeadsDb(w.beadsDir, {
      readTracker: () => ({kind: 'failed', reason: 'bad file'}),
    });
    expect(out.kind).toBe('failed');
  });

  test('tracker bd + a br workspace = failed, naming both facts', () => {
    const root = mkdtempSync(join(tmpdir(), 'bd-store-br-'));
    made.push(root);
    mkdirSync(join(root, '.beads'));
    writeFileSync(
      join(root, '.beads', 'metadata.json'),
      JSON.stringify({database: 'beads.db', jsonl_export: 'issues.jsonl'}),
    );
    const out = findBeadsDb(join(root, '.beads'), {readTracker: bdKnob});
    expect(out.kind).toBe('failed');
    expect(out.kind === 'failed' ? out.reason : '').toContain(
      'no bd workspace',
    );
  });

  test('a bd workspace that also holds a *.db is failed, whatever the knob', () => {
    const w = world([]);
    writeFileSync(join(w.beadsDir, 'beads.db'), '');
    expect(findBeadsDb(w.beadsDir, {readTracker: brKnob}).kind).toBe('failed');
    expect(findBeadsDb(w.beadsDir, {readTracker: bdKnob}).kind).toBe('failed');
  });

  test('a br repo never reads the knob (AC 5)', () => {
    const root = mkdtempSync(join(tmpdir(), 'bd-store-brdb-'));
    made.push(root);
    mkdirSync(join(root, '.beads'));
    writeFileSync(join(root, '.beads', 'beads.db'), '');
    writeFileSync(join(root, 'justin-sdk.config.json'), '{not json');
    const out = findBeadsDb(join(root, '.beads'), {
      readTracker: () => {
        throw new Error('the knob was read');
      },
    });
    expect(out).toEqual({db: join(root, '.beads', 'beads.db'), kind: 'found'});
  });

  test('the real knob: the repo config says bd', () => {
    const w = world([]);
    writeFileSync(
      join(w.root, 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {thread: {tracker: 'bd'}}}),
    );
    expect(findBeadsDb(w.beadsDir)).toEqual({db: w.target.db, kind: 'found'});
    writeFileSync(
      join(w.root, 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {thread: {tracker: 'dolt'}}}),
    );
    expect(findBeadsDb(w.beadsDir).kind).toBe('failed');
  });

  test('a linked worktree of a bd repo uses the primary checkout’s store (measured)', () => {
    const w = world([]);
    writeFileSync(
      join(w.root, 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {thread: {tracker: 'bd'}}}),
    );
    const git = (...args: string[]) =>
      spawnSync('git', args, {cwd: w.root, encoding: 'utf8'});
    git('init', '-q', '-b', 'main');
    writeFileSync(join(w.root, '.gitignore'), '.beads/embeddeddolt/\nfake/\n');
    git('add', '-A');
    git(
      '-c',
      'user.email=t@e.invalid',
      '-c',
      'user.name=t',
      'commit',
      '-q',
      '-m',
      'i',
    );
    const wt = join(w.root, '.claude', 'worktrees', 'x');
    git('worktree', 'add', '-q', wt, '-b', 'x');
    const space = findBeadsWorkspace(wt);
    expect(space.kind === 'found' ? [space.via, space.db] : space).toEqual([
      'primary',
      realpath(w.root) + '/.beads/embeddeddolt',
    ]);
    const recorded = resolveRecordedBeadsDb(join(wt, '.beads'));
    expect(recorded.kind === 'found' ? recorded.via : recorded).toBe('primary');
    expect(beadsWorkspaceNear(wt)).toEqual({kind: 'found'});
    mkdirSync(join(wt, '.beads', 'embeddeddolt'));
    expect(findBeadsWorkspace(wt).kind).toBe('failed');
  });
});
