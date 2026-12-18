#!/usr/bin/env bun
/**
 * Time the bd store at life's size (home-base-5igc3.97.1 AC 8): a throwaway
 * bd repo under $TMPDIR seeded with --count issues (default 2100) by `bd
 * import`, then one create (with its export), one show and one filtered list
 * through the typed helpers.
 *
 *   bun run scripts/time-bd-store.ts --bd <path> [--count N]
 */
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {brCreate, brList, brShow, brUpdate} from '../src/beads/br';

const argv = process.argv.slice(2);
if (argv.includes('--help')) {
  console.log('time-bd-store --bd <path> [--count N]');
  process.exit(0);
}
const bd = argv[argv.indexOf('--bd') + 1];
if (!argv.includes('--bd') || bd == null) {
  console.error('--bd <path> is required');
  process.exit(2);
}
const asked = Number(argv[argv.indexOf('--count') + 1] ?? 2100);
const count = Number.isInteger(asked) && asked > 0 ? asked : 2100;

const lab = mkdtempSync(join(tmpdir(), 'bd-time-'));
const run = (cmd: string, args: string[]) => {
  const proc = spawnSync(cmd, args, {cwd: lab, encoding: 'utf8'});
  if (proc.status !== 0)
    throw new Error(`${cmd} ${args.join(' ')}: ${proc.stderr}`);
};
try {
  run('git', ['init', '-q', '-b', 'main']);
  run(bd, ['init', '--prefix', 'lab', '--non-interactive', '--quiet']);
  for (const [key, value] of [
    ['types.custom', 'session,question,docs'],
    ['export.auto', 'true'],
    ['export.interval', '1s'],
    ['export.git-add', 'true'],
  ] as const) {
    run(bd, ['config', 'set', key, value]);
  }
  const body = 'x'.repeat(3000);
  const lines = Array.from({length: count}, (_, index) =>
    JSON.stringify({
      _type: 'issue',
      created_at: '2026-12-01T00:00:00Z',
      description: body,
      id: `lab-seed${index}`,
      issue_type: index % 7 === 0 ? 'question' : 'task',
      labels: index % 5 === 0 ? ['alpha', `beta:${index}`] : ['alpha'],
      priority: 2,
      status: index % 3 === 0 ? 'closed' : 'open',
      title: `Seed ${index}`,
      updated_at: '2026-12-01T00:00:00Z',
    }),
  );
  const seed = join(lab, 'seed.jsonl');
  writeFileSync(seed, `${lines.join('\n')}\n`);
  run(bd, ['import', seed]);
  const target = {
    db: join(lab, '.beads', 'embeddeddolt'),
    env: {JUSTIN_SDK_BD_BIN: bd},
  };
  const time = <T>(label: string, act: () => T): T => {
    const start = performance.now();
    const out = act();
    console.log(
      `${label}: ${((performance.now() - start) / 1000).toFixed(2)} s`,
    );
    return out;
  };
  const created = time('create (with the export)', () =>
    brCreate(target, {labels: ['sid:abc'], title: 'Timed', type: 'session'}),
  );
  if (created.kind !== 'ok') throw new Error(created.reason);
  // More samples (home-base-5igc3.97.4 F2): two more creates, two updates.
  for (const n of [2, 3]) {
    const more = time(`create ${n} (with the export)`, () =>
      brCreate(target, {title: `Timed ${n}`, type: 'task'}),
    );
    if (more.kind !== 'ok') throw new Error(more.reason);
  }
  for (const n of [1, 2]) {
    const updated = time(`update ${n} (with the export)`, () =>
      brUpdate(target, created.id, {notes: `note ${n}`}),
    );
    if (updated.kind !== 'ok') throw new Error(updated.reason);
  }
  const exportBytes = statSync(join(lab, '.beads', 'issues.jsonl')).size;
  time('show', () => brShow(target, created.id));
  const listed = time('filtered list (-t question -l alpha)', () =>
    brList(target, {all: false, labels: ['alpha'], types: ['question']}),
  );
  console.log(
    `issues: ${count + 1}; export ${(exportBytes / 1e6).toFixed(1)} MB; list returned ${listed.kind === 'ok' ? listed.issues.length : listed.reason}`,
  );
} finally {
  rmSync(lab, {force: true, recursive: true});
}
