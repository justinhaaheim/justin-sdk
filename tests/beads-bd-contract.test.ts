/**
 * The bd store against a REAL bd 1.1.0 (home-base-5igc3.97.1 AC 3), in a
 * throwaway repo built like ~/Dev/life: export.auto true, export.interval 1s,
 * export.git-add true, types.custom with session and question.
 *
 * `bun run test:bd-contract` requires the binary (home-base's devDependency
 * `@beads/bd`, or JUSTIN_SDK_BD_BIN) and fails without it. In the default
 * suite these tests skip, loudly, when no binary is found.
 */
import {afterAll, describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  brChildren,
  brClose,
  brCreate,
  brList,
  brReopen,
  brShow,
  brShowMany,
  brUpdate,
} from '../src/beads/br';

const required = process.env.JUSTIN_SDK_BD_CONTRACT === 'required';
const bin =
  process.env.JUSTIN_SDK_BD_BIN ??
  join(
    import.meta.dir,
    '..',
    '..',
    '..',
    'node_modules',
    '@beads',
    'bd',
    'bin',
    'bd',
  );
const version = existsSync(bin)
  ? spawnSync(bin, ['--version'], {cwd: tmpdir(), encoding: 'utf8'}).stdout
  : '';
const usable = version.includes('bd version 1.1.0');
/**
 * bun 1.4.5 does not run @beads/bd's postinstall, which downloads the native
 * binary, although the package is in trustedDependencies: measured
 * 2026-12-18 in a fresh clone with both linkers (home-base-5igc3.97.4 F3). So
 * the binary comes from home-base's `bd:binary` script.
 */
const MISSING_BD = `no bd 1.1.0 at ${bin}${version === '' ? '' : ` (it says ${version.trim()})`}. Run \`bun run bd:binary\` at home-base's root after \`bun install\` (sandbox off: it downloads bd's release from GitHub), or set JUSTIN_SDK_BD_BIN`;
if (!usable) {
  console.warn(`⚠️  SKIPPING the bd contract tests: ${MISSING_BD}.`);
}

describe('the bd contract', () => {
  test('a real bd 1.1.0 is present when required', () => {
    if (required && !usable) throw new Error(MISSING_BD);
  });
});

const lab = usable ? mkdtempSync(join(tmpdir(), 'bd-contract-')) : '';
afterAll(() => {
  if (lab !== '') rmSync(lab, {force: true, recursive: true});
});

function run(cmd: string, args: string[]): void {
  const proc = spawnSync(cmd, args, {cwd: lab, encoding: 'utf8'});
  if (proc.status !== 0)
    throw new Error(`${cmd} ${args.join(' ')}: ${proc.stderr}`);
}

if (usable) {
  run('git', ['init', '-q', '-b', 'main']);
  run('git', ['config', 'user.email', 'lab@example.invalid']);
  run('git', ['config', 'user.name', 'lab']);
  run(bin, ['init', '--prefix', 'lab', '--non-interactive', '--quiet']);
  for (const [key, value] of [
    ['types.custom', 'session,question,docs'],
    ['export.auto', 'true'],
    ['export.interval', '1s'],
    ['export.git-add', 'true'],
  ] as const) {
    run(bin, ['config', 'set', key, value]);
  }
}

const target = {
  db: join(lab, '.beads', 'embeddeddolt'),
  env: {JUSTIN_SDK_BD_BIN: bin},
};

/** The export's record for `id`, read from disk after the write returned. */
function exported(id: string): Record<string, unknown> | null {
  for (const line of readFileSync(
    join(lab, '.beads', 'issues.jsonl'),
    'utf8',
  ).split('\n')) {
    if (line.trim() === '') continue;
    const record = JSON.parse(line) as Record<string, unknown>;
    if (record.id === id) return record;
  }
  return null;
}

const ids = {loose: '', question: '', request: '', session: ''};
const created = (out: ReturnType<typeof brCreate>): string => {
  if (out.kind !== 'ok') throw new Error(out.reason);
  return out.id;
};

describe.skipIf(!usable)('every helper against real bd', () => {
  test('create: plain, with labels; the export holds it', () => {
    ids.session = created(
      brCreate(target, {
        labels: [
          'sid:8b5a9994-f61a-40dd-bfb2-fc6eb6fcce68',
          'request',
          'short:Life_hand_off',
        ],
        priority: 2,
        title: 'Session',
        type: 'session',
      }),
    );
    expect(exported(ids.session)?.labels).toEqual([
      'request',
      'short:Life_hand_off',
      'sid:8b5a9994-f61a-40dd-bfb2-fc6eb6fcce68',
    ]);
  });

  test('create with a parent: the child carries none of the parent’s labels', () => {
    ids.question = created(
      brCreate(target, {
        labels: ['qid:710'],
        parent: ids.session,
        title: 'A question',
        type: 'question',
      }),
    );
    expect(exported(ids.question)?.labels).toEqual(['qid:710']);
    const shown = brShow(target, ids.question);
    expect(shown.kind === 'ok' ? shown.issue.labels : shown).toEqual([
      'qid:710',
    ]);
  });

  test('create with a status', () => {
    ids.request = created(
      brCreate(target, {
        labels: ['request'],
        parent: ids.session,
        status: 'in_progress',
        title: 'A request',
        type: 'task',
      }),
    );
    expect(exported(ids.request)?.status).toBe('in_progress');
  });

  test('show, and showMany with one missing id', () => {
    const shown = brShow(target, ids.session);
    expect(shown.kind === 'ok' ? shown.issue.issueType : shown).toBe('session');
    expect(brShow(target, 'lab-nope')).toEqual({
      id: 'lab-nope',
      kind: 'notFound',
    });
    const many = brShowMany(target, [ids.session, 'lab-nope', ids.question]);
    expect(
      many.kind === 'ok'
        ? [many.calls, many.notFound, many.issues.map((i) => i.id).sort()]
        : many,
    ).toEqual([1, ['lab-nope'], [ids.question, ids.session].sort()]);
  });

  test('list: type and label filters, repeated labels AND, --all', () => {
    const byType = brList(target, {all: false, types: ['question']});
    expect(
      byType.kind === 'ok' ? byType.issues.map((i) => i.id) : byType,
    ).toEqual([ids.question]);
    const two = brList(target, {all: false, types: ['session', 'question']});
    expect(
      two.kind === 'ok' ? two.issues.map((i) => i.id).sort() : two,
    ).toEqual([ids.question, ids.session].sort());
    const and = brList(target, {
      all: true,
      labels: ['request', 'short:Life_hand_off'],
    });
    expect(and.kind === 'ok' ? and.issues.map((i) => i.id) : and).toEqual([
      ids.session,
    ]);
  });

  test('children', () => {
    const kids = brChildren(target, ids.session);
    expect(
      kids.kind === 'ok' ? kids.children.map((c) => c.id).sort() : kids,
    ).toEqual([ids.question, ids.request].sort());
    expect(brChildren(target, 'lab-nope')).toEqual({
      id: 'lab-nope',
      kind: 'notFound',
    });
  });

  test('update: labels, notes, acceptance, description, title, status, parent set and remove', () => {
    expect(
      brUpdate(target, ids.request, {
        acceptanceCriteria: '- done when done',
        addLabels: ['stage:tested'],
        description: 'body',
        notes: '- notes',
        removeLabels: ['request'],
        status: 'open',
        title: 'Renamed',
      }),
    ).toEqual({kind: 'ok'});
    const record = exported(ids.request);
    expect([
      record?.title,
      record?.status,
      record?.description,
      record?.notes,
      record?.acceptance_criteria,
      record?.labels,
    ]).toEqual([
      'Renamed',
      'open',
      'body',
      '- notes',
      '- done when done',
      ['stage:tested'],
    ]);
    expect(brUpdate(target, ids.request, {parent: {kind: 'remove'}})).toEqual({
      kind: 'ok',
    });
    const unparented = brChildren(target, ids.session);
    expect(
      unparented.kind === 'ok'
        ? unparented.children.map((c) => c.id)
        : unparented,
    ).toEqual([ids.question]);
    expect(
      brUpdate(target, ids.request, {parent: {id: ids.session, kind: 'set'}}),
    ).toEqual({kind: 'ok'});
    ids.loose = created(brCreate(target, {title: 'Loose', type: 'docs'}));
    expect(
      brUpdate(target, ids.loose, {parent: {id: ids.session, kind: 'set'}}),
    ).toEqual({kind: 'ok'});
    const reparented = brChildren(target, ids.session);
    expect(
      reparented.kind === 'ok'
        ? reparented.children.map((c) => c.id).sort()
        : reparented,
    ).toEqual([ids.loose, ids.question, ids.request].sort());
  });

  test('close with a reason; a closed bead and an open parent are refused', () => {
    expect(brClose(target, ids.question, 'answer: yes')).toEqual({kind: 'ok'});
    expect(exported(ids.question)?.close_reason).toBe('answer: yes');
    expect(brClose(target, ids.question, 'answer: no').kind).toBe('failed');
    const kept = brShow(target, ids.question);
    expect(kept.kind === 'ok' ? kept.issue.closeReason : kept).toBe(
      'answer: yes',
    );
    expect(brClose(target, ids.session, 'done').kind).toBe('failed');
  });

  test('reopen', () => {
    expect(brReopen(target, ids.question)).toEqual({kind: 'ok'});
    expect(exported(ids.question)?.status).toBe('open');
  });

  test('bd’s own auto-export never ran: nothing staged the export, though export.git-add is true (home-base-5igc3.97.4 F2)', () => {
    const staged = spawnSync('git', ['diff', '--cached', '--name-only'], {
      cwd: lab,
      encoding: 'utf8',
    });
    expect([staged.status, staged.stdout.trim()]).toEqual([0, '']);
  });
});
