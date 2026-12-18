#!/usr/bin/env bun
/**
 * Measure whether bd 1.1.0 lets ONE call turn its auto-export off
 * (home-base-5igc3.97.4 F2), in a throwaway repo under $TMPDIR configured like
 * ~/Dev/life (export.auto true, export.interval 1s, export.git-add true).
 *
 *   bun run scripts/measure-bd-auto-export.ts --bd <path to bd> [--keep]
 *
 * For each candidate switch it runs one `bd create` and reports: did the write
 * land (show finds it), did it reach a Dolt commit (`bd history`), did bd's
 * auto-export rewrite `.beads/issues.jsonl`, did it stage the file, and how
 * long the create took. It never runs bd outside the scratch repo: bd walks UP
 * from its cwd to find a `.beads/`, so every call passes a cwd inside the lab.
 */
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const argv = process.argv.slice(2);
if (argv.includes('--help')) {
  console.log(
    'measure-bd-auto-export --bd <path> [--keep]\n\nBuilds a throwaway bd repo under $TMPDIR configured like life, and measures each candidate per-call switch for bd auto-export. Writes nothing outside that repo.',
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

const lab = mkdtempSync(join(tmpdir(), 'bd-auto-export-'));
const repo = join(lab, 'repo');
mkdirSync(repo);

interface Ran {
  ms: number;
  status: number | null;
  stderr: string;
  stdout: string;
}

function run(
  cmd: string,
  args: string[],
  env: Record<string, string> = {},
): Ran {
  const started = performance.now();
  const proc = spawnSync(cmd, args, {
    cwd: repo,
    encoding: 'utf8',
    env: {...process.env, ...env},
  });
  return {
    ms: Math.round(performance.now() - started),
    status: proc.status,
    stderr: (proc.stderr ?? '').trim(),
    stdout: (proc.stdout ?? '').trim(),
  };
}

function must(ran: Ran, what: string): Ran {
  if (ran.status !== 0) {
    console.error(`${what} failed (exit ${ran.status}): ${ran.stderr}`);
    process.exit(1);
  }
  return ran;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const exportPath = join(repo, '.beads', 'issues.jsonl');
function exportStamp(): string {
  return existsSync(exportPath)
    ? `${statSync(exportPath).mtimeMs}:${statSync(exportPath).size}`
    : 'absent';
}

must(run('git', ['init', '-q', '-b', 'main']), 'git init');
must(run('git', ['config', 'user.email', 'lab@example.invalid']), 'git config');
must(run('git', ['config', 'user.name', 'lab']), 'git config');
must(
  run(bd, ['init', '--prefix', 'lab', '--non-interactive', '--quiet']),
  'bd init',
);
for (const [key, value] of [
  ['export.auto', 'true'],
  ['export.interval', '1s'],
  ['export.git-add', 'true'],
] as const) {
  must(run(bd, ['config', 'set', key, value]), `bd config set ${key}`);
}
// A first create, so issues.jsonl exists and is committed to git; every
// variant then starts from a clean index.
must(run(bd, ['create', '--json', '--title=seed', '--type=task']), 'seed');
sleepSync(1200);
must(run('git', ['add', '-A']), 'git add');
must(run('git', ['commit', '-q', '-m', 'seed']), 'git commit');

interface Variant {
  args: string[];
  env: Record<string, string>;
  name: string;
}

const VARIANTS: Variant[] = [
  {args: [], env: {}, name: 'baseline (no switch)'},
  {args: [], env: {BD_EXPORT_AUTO: 'false'}, name: 'env BD_EXPORT_AUTO=false'},
  {
    args: [],
    env: {BEADS_EXPORT_AUTO: 'false'},
    name: 'env BEADS_EXPORT_AUTO=false',
  },
  {
    args: [],
    env: {BD_EXPORT_AUTO: 'false', BD_EXPORT_GIT_ADD: 'false'},
    name: 'env BD_EXPORT_AUTO=false BD_EXPORT_GIT_ADD=false',
  },
  {args: ['--sandbox'], env: {}, name: 'flag --sandbox'},
  {args: ['--readonly'], env: {}, name: 'flag --readonly'},
  {args: [], env: {}, name: 'baseline again (no switch)'},
];

for (const variant of VARIANTS) {
  // Past export.interval, so a throttle never explains a skipped export.
  sleepSync(1500);
  must(run('git', ['reset', '-q']), 'git reset');
  must(
    run('git', ['checkout', '-q', '--', '.beads/issues.jsonl']),
    'git checkout',
  );
  const before = exportStamp();
  const created = run(
    bd,
    [
      ...variant.args,
      'create',
      '--json',
      `--title=${variant.name}`,
      '--type=task',
    ],
    variant.env,
  );
  let id: string | null = null;
  try {
    const parsed = JSON.parse(
      created.stdout.slice(created.stdout.indexOf('{')),
    ) as {
      id?: unknown;
    };
    id = typeof parsed.id === 'string' ? parsed.id : null;
  } catch {
    id = null;
  }
  const after = exportStamp();
  const staged = run('git', ['diff', '--cached', '--name-only']).stdout;
  const shown = id == null ? null : run(bd, ['show', id, '--json']);
  const history = id == null ? null : run(bd, ['history', id, '--json']);
  let commits: number | string = 'unknown';
  if (history?.status === 0) {
    try {
      const value: unknown = JSON.parse(history.stdout);
      commits = Array.isArray(value) ? value.length : 'not an array';
    } catch {
      commits = 'not JSON';
    }
  }
  console.log(`\n## ${variant.name}`);
  console.log(
    `  create: exit ${created.status}, ${created.ms} ms, id ${id ?? 'none'}`,
  );
  const warnings = created.stderr
    .split('\n')
    .filter((line) => /auto-export/i.test(line)).length;
  console.log(`  stderr auto-export lines: ${warnings}`);
  if (created.status !== 0)
    console.log(`  stderr: ${created.stderr.slice(0, 300)}`);
  console.log(
    `  write landed (show): ${shown == null ? 'n/a' : shown.status === 0}`,
  );
  console.log(
    `  Dolt history entries: ${commits}${history != null && history.status !== 0 ? ` (history exit ${history.status}: ${history.stderr.slice(0, 200)})` : ''}`,
  );
  console.log(`  issues.jsonl rewritten by bd: ${before !== after}`);
  console.log(
    `  issues.jsonl staged: ${staged.includes('.beads/issues.jsonl')}`,
  );
}

if (keep) {
  console.log(`\nkept: ${repo}`);
} else {
  rmSync(lab, {force: true, recursive: true});
}
