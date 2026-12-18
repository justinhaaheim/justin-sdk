#!/usr/bin/env bun
/**
 * Measure the export race with OUTSIDE bd writers (home-base-5igc3.97.8,
 * measurement 1), in a throwaway repo under $TMPDIR at life's size and with
 * life's export config (export.auto true, export.interval 1s, export.git-add
 * true). Never run against ~/Dev/life.
 *
 * The SDK's bd store writes with bd's own auto-export off, then exports under
 * its own lock (`.beads/.export-lock`) and renames the export over
 * `.beads/issues.jsonl` (home-base-5igc3.97.4 F1, F2). Justin's own `bd`
 * commands and life's daily loop (`bun run bd export -o .beads/issues.jsonl`)
 * export without that lock. If an outside export reads the database BEFORE an
 * SDK write lands and renames AFTER the SDK's own export, the export lacks the
 * SDK's write until the next export.
 *
 * Each trial starts one outside process and one SDK create (`brCreate`, in a
 * child process, exactly as a thread command runs it) at a chosen offset, waits
 * for both, then reads the export and asks: does it hold the SDK's bead? While
 * they run it polls the export's inode every 15 ms and logs each replacement
 * (when, and whether that file held the SDK's bead), so the order of the
 * renames is visible.
 *
 *   bun run scripts/measure-bd-export-race.ts [--bd <path>] [--count N]
 *     [--modes update,create,export] [--offsets <list of ms>] [--reps N]
 *     [--out <file.jsonl>] [--keep]
 *
 * Outside modes: `update` (Justin's `bd update --notes`, auto-export on),
 * `create` (Justin's `bd create`, auto-export on), `export` (the daily loop's
 * `bd export -o .beads/issues.jsonl`). An offset is the SDK's start minus the
 * outside process's start, in ms (negative: the SDK starts first).
 *
 * Writes nothing outside its lab and the --out file. bd always runs with its
 * cwd inside the lab (bd walks UP to find a `.beads/`).
 */
import type {BrEnv} from '../src/beads/br';

import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

const HELP = `measure-bd-export-race [--bd <path>] [--count N] [--modes update,create,export]
  [--offsets <ms,ms,…>] [--reps N] [--out <file.jsonl>] [--keep]

Measures whether an outside bd export (Justin's own bd write with auto-export on, or
the daily loop's \`bd export -o .beads/issues.jsonl\`) can leave .beads/issues.jsonl
without a bead the SDK just created, in a throwaway life-sized bd repo under $TMPDIR
(home-base-5igc3.97.8). Prints one line per trial and a summary per mode.

  --bd       bd binary (default: home-base's node_modules/@beads/bd/bin/bd)
  --count    seeded issues (default 2089, life's size)
  --modes    outside writers to try (default update,create,export)
  --offsets  SDK start minus outside start, in ms (default -2400 to 3600, step 400)
  --reps     trials per offset (default 2)
  --out      also append every trial as JSON to this file
  --keep     leave the lab on disk
  --help     print this and do nothing else`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}

function option(name: string): string | null {
  const at = argv.indexOf(name);
  return at === -1 ? null : (argv[at + 1] ?? null);
}

const SDK_ROOT = dirname(import.meta.dir);
const WORKTREE_ROOT = dirname(dirname(SDK_ROOT));
const BD =
  option('--bd') ??
  join(WORKTREE_ROOT, 'node_modules', '@beads', 'bd', 'bin', 'bd');

// ---------------------------------------------------------------------------
// Child mode: one SDK create, as a thread command makes it.
// ---------------------------------------------------------------------------

if (argv[0] === '--sdk-write') {
  const [, root, title] = argv;
  if (root == null || title == null) process.exit(2);
  const {brCreate} = await import('../src/beads/br');
  const env: BrEnv = {JUSTIN_SDK_BD_BIN: BD};
  const start = Date.now();
  const out = brCreate(
    {db: join(root, '.beads', 'embeddeddolt'), env},
    {labels: ['sid:race-lab'], title, type: 'task'},
  );
  const end = Date.now();
  console.log(
    JSON.stringify({
      end,
      id: out.kind === 'ok' ? out.id : null,
      kind: out.kind,
      reason: out.kind === 'ok' ? null : out.reason,
      start,
    }),
  );
  process.exit(0);
}

// ---------------------------------------------------------------------------
// The orchestrator.
// ---------------------------------------------------------------------------

const MODES = ['update', 'create', 'export'] as const;
type Mode = (typeof MODES)[number];

const modes = (option('--modes') ?? MODES.join(','))
  .split(',')
  .filter((mode): mode is Mode => (MODES as readonly string[]).includes(mode));
const count = Number(option('--count') ?? 2089);
const reps = Number(option('--reps') ?? 2);
const offsets = (
  option('--offsets') ??
  Array.from({length: 16}, (_, index) => -2400 + index * 400).join(',')
)
  .split(',')
  .map(Number);
const outFile = option('--out');
const keep = argv.includes('--keep');
if (
  modes.length === 0 ||
  !Number.isInteger(count) ||
  count < 1 ||
  !Number.isInteger(reps) ||
  reps < 1 ||
  offsets.some((value) => !Number.isFinite(value))
) {
  console.error(`Bad arguments.\n\n${HELP}`);
  process.exit(2);
}
if (!existsSync(BD)) {
  console.error(
    `No bd at ${BD}: run \`bun run bd:binary\` at home-base's root.`,
  );
  process.exit(2);
}

const LAB = realpathSync(mkdtempSync(join(tmpdir(), 'bd-export-race-')));
const REPO = join(LAB, 'repo');
const EXPORT = join(REPO, '.beads', 'issues.jsonl');

/** The env of an outside bd: the repo's own export settings, nothing set. */
function outsideEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (['BD_EXPORT_AUTO', 'BEADS_DB', 'BEADS_DIR'].includes(key)) continue;
    env[key] = value;
  }
  return env;
}
const OUTSIDE_ENV = outsideEnv();

function mustRun(cmd: string, args: string[]): string {
  const proc = spawnSync(cmd, args, {
    cwd: REPO,
    encoding: 'utf8',
    env: OUTSIDE_ENV,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw new Error(
      `${cmd} ${args.join(' ')} exited ${String(proc.status)}: ${proc.stderr}`,
    );
  }
  return proc.stdout;
}

function inodeOf(): number | null {
  try {
    return statSync(EXPORT).ino;
  } catch {
    return null;
  }
}

/** Does the export text hold a record with this exact title? */
function holdsTitle(text: string, title: string): boolean {
  return text.includes(`"title":${JSON.stringify(title)}`);
}

function readExport(): string | null {
  try {
    return readFileSync(EXPORT, 'utf8');
  } catch {
    return null;
  }
}

function setUp(): string {
  mkdirSync(REPO, {recursive: true});
  mustRun('git', ['init', '-q', '-b', 'main']);
  mustRun('git', ['config', 'user.email', 'lab@example.invalid']);
  mustRun('git', ['config', 'user.name', 'Lab']);
  mustRun(BD, ['init', '--prefix', 'jl', '--non-interactive', '--quiet']);
  for (const [key, value] of [
    [
      'types.custom',
      'docs,question,source-email,source-message,thread,ask,session',
    ],
    ['export.auto', 'true'],
    ['export.interval', '1s'],
    ['export.git-add', 'true'],
  ] as const) {
    mustRun(BD, ['config', 'set', key, value]);
  }
  appendFileSync(
    join(REPO, '.beads', 'config.yaml'),
    'metrics:\n    disabled: true\n',
  );
  const body = 'Life note body. '.repeat(200);
  const lines = Array.from({length: count}, (_, index) =>
    JSON.stringify({
      _type: 'issue',
      created_at: '2026-11-01T00:00:00Z',
      description: `${body}${String(index)}`,
      id: `jl-seed${String(index + 1).padStart(4, '0')}`,
      issue_type: index % 3 === 0 ? 'source-email' : 'task',
      labels: index % 9 === 0 ? ['house'] : [],
      priority: index % 5,
      status: index % 4 === 0 ? 'open' : 'closed',
      title: `FOREIGN seed ${String(index + 1)}`,
      updated_at: '2026-11-01T00:00:00Z',
    }),
  );
  const seed = join(LAB, 'seed.jsonl');
  writeFileSync(seed, `${lines.join('\n')}\n`);
  mustRun(BD, ['import', seed]);
  mustRun(BD, ['export', '-o', EXPORT]);
  return `${String(count)} issues, export ${(statSync(EXPORT).size / 1e6).toFixed(1)} MB`;
}

interface SdkResult {
  end: number;
  id: string | null;
  kind: string;
  reason: string | null;
  start: number;
}

interface Replacement {
  /** ms since the trial's first start. */
  at: number;
  holdsOutside: boolean | null;
  holdsSdk: boolean;
}

interface Trial {
  finalHoldsOutside: boolean | null;
  finalHoldsSdk: boolean;
  mode: Mode;
  offsetMs: number;
  outside: {end: number; exit: number | null; start: number; stderr: string};
  replacements: Replacement[];
  sdk: SdkResult | null;
  sdkStderr: string;
  settledHoldsSdk: boolean;
}

const FOREIGN_TARGET = 'jl-seed0001';

function outsideArgs(mode: Mode, marker: string): string[] {
  if (mode === 'update') return ['update', FOREIGN_TARGET, `--notes=${marker}`];
  if (mode === 'create') {
    return ['create', '--json', `--title=${marker}`, '--type=task'];
  }
  return ['export', '-o', EXPORT];
}

async function runTrial(
  mode: Mode,
  offsetMs: number,
  n: number,
): Promise<Trial> {
  const tag = randomUUID().slice(0, 8);
  const sdkTitle = `race SDK ${String(n)} ${tag}`;
  const marker = `race OUTSIDE ${String(n)} ${tag}`;
  const t0 = Date.now();
  const replacements: Replacement[] = [];
  let polling = true;
  const poller = (async () => {
    let last = inodeOf();
    // One more look after `polling` goes false: the last rename lands just
    // before its process exits, inside the final poll interval.
    for (;;) {
      const lastLook = !polling;
      const now = inodeOf();
      if (now !== last) {
        const text = readExport() ?? '';
        replacements.push({
          at: Date.now() - t0,
          holdsOutside:
            mode === 'export'
              ? null
              : mode === 'update'
                ? text.includes(marker)
                : holdsTitle(text, marker),
          holdsSdk: holdsTitle(text, sdkTitle),
        });
        last = now;
      }
      if (lastLook) break;
      await Bun.sleep(15);
    }
  })();

  const startOutside = () => {
    const start = Date.now();
    const proc = Bun.spawn([BD, ...outsideArgs(mode, marker)], {
      cwd: REPO,
      env: OUTSIDE_ENV,
      stderr: 'pipe',
      stdout: 'pipe',
    });
    return {proc, start};
  };
  const startSdk = () =>
    Bun.spawn(
      [process.execPath, import.meta.path, '--sdk-write', REPO, sdkTitle],
      {
        cwd: LAB,
        env: OUTSIDE_ENV,
        stderr: 'pipe',
        stdout: 'pipe',
      },
    );

  let outside: ReturnType<typeof startOutside>;
  let sdk: ReturnType<typeof startSdk>;
  if (offsetMs >= 0) {
    outside = startOutside();
    await Bun.sleep(offsetMs);
    sdk = startSdk();
  } else {
    sdk = startSdk();
    await Bun.sleep(-offsetMs);
    outside = startOutside();
  }
  const [[outsideExit, outsideEnd], , sdkOut, sdkErr, outsideErr] =
    await Promise.all([
      outside.proc.exited.then((code) => [code, Date.now()] as const),
      sdk.exited,
      new Response(sdk.stdout).text(),
      new Response(sdk.stderr).text(),
      new Response(outside.proc.stderr).text(),
    ]);
  polling = false;
  await poller;
  const finalText = readExport() ?? '';
  await Bun.sleep(2000);
  const settledText = readExport() ?? '';
  let parsed: SdkResult | null = null;
  try {
    parsed = JSON.parse(sdkOut.trim()) as SdkResult;
  } catch {
    parsed = null;
  }
  return {
    finalHoldsOutside:
      mode === 'export'
        ? null
        : mode === 'update'
          ? finalText.includes(marker)
          : holdsTitle(finalText, marker),
    finalHoldsSdk: holdsTitle(finalText, sdkTitle),
    mode,
    offsetMs,
    outside: {
      end: outsideEnd - t0,
      exit: outsideExit,
      start: outside.start - t0,
      stderr: outsideErr
        .split('\n')
        .filter((line) => line.trim() !== '' && !line.startsWith('beads: '))
        .join(' | ')
        .slice(0, 300),
    },
    replacements,
    sdk:
      parsed == null
        ? null
        : {...parsed, end: parsed.end - t0, start: parsed.start - t0},
    sdkStderr: sdkErr.trim().slice(0, 300),
    settledHoldsSdk: holdsTitle(settledText, sdkTitle),
  };
}

function timeAlone(label: string, act: () => void): number {
  const start = performance.now();
  act();
  const ms = Math.round(performance.now() - start);
  console.log(`  alone: ${label} ${String(ms)} ms`);
  return ms;
}

console.log(`measure-bd-export-race  lab ${LAB}`);
try {
  console.log(`seeded: ${setUp()}`);
  // Calibration: each writer alone, twice, so the offsets can be read.
  for (const n of [1, 2]) {
    Bun.sleepSync(1200);
    timeAlone(`outside update #${String(n)}`, () =>
      mustRun(BD, outsideArgs('update', `calibrate ${String(n)}`)),
    );
    Bun.sleepSync(1200);
    timeAlone(`outside export #${String(n)}`, () =>
      mustRun(BD, outsideArgs('export', '')),
    );
    timeAlone(`SDK create #${String(n)}`, () =>
      mustRun(process.execPath, [
        import.meta.path,
        '--sdk-write',
        REPO,
        `calibrate SDK ${String(n)}`,
      ]),
    );
  }
  let n = 0;
  const trials: Trial[] = [];
  for (const mode of modes) {
    for (const offsetMs of offsets) {
      for (let rep = 0; rep < reps; rep += 1) {
        n += 1;
        Bun.sleepSync(1200);
        const trial = await runTrial(mode, offsetMs, n);
        trials.push(trial);
        if (outFile != null)
          appendFileSync(outFile, `${JSON.stringify(trial)}\n`);
        const sdk = trial.sdk;
        const order = trial.replacements
          .map(
            (each) =>
              `${String(each.at)}ms:${each.holdsSdk ? 'S' : '-'}${each.holdsOutside == null ? '' : each.holdsOutside ? 'O' : 'o'}`,
          )
          .join(' ');
        console.log(
          `${mode.padEnd(6)} off ${String(offsetMs).padStart(5)}  outside ${String(trial.outside.start)}-${String(trial.outside.end)} exit ${String(trial.outside.exit)}  sdk ${sdk == null ? 'NO RESULT' : `${String(sdk.start)}-${String(sdk.end)} ${sdk.kind}`}  export holds SDK: ${trial.finalHoldsSdk ? 'yes' : 'NO'}${trial.finalHoldsOutside == null ? '' : `, outside: ${trial.finalHoldsOutside ? 'yes' : 'no'}`}  after 2 s: ${trial.settledHoldsSdk ? 'yes' : 'NO'}  renames [${order}]`,
        );
        if (sdk?.kind !== 'ok') {
          console.log(`        sdk: ${sdk?.reason ?? trial.sdkStderr}`);
        }
        if (trial.outside.exit !== 0) {
          console.log(`        outside: ${trial.outside.stderr}`);
        }
      }
    }
  }
  console.log('\nSUMMARY');
  for (const mode of modes) {
    const of = trials.filter((trial) => trial.mode === mode);
    const ok = of.filter((trial) => trial.sdk?.kind === 'ok');
    const lacking = ok.filter((trial) => !trial.finalHoldsSdk);
    const lackingSettled = ok.filter((trial) => !trial.settledHoldsSdk);
    const outsideLacking = of.filter(
      (trial) => trial.finalHoldsOutside === false,
    );
    const lackingOffsets =
      lacking.length === 0
        ? 'none'
        : lacking.map((trial) => String(trial.offsetMs)).join(', ');
    console.log(
      `${mode}: ${String(of.length)} trials, SDK create ok ${String(ok.length)}, export lacked the SDK bead after both returned ${String(lacking.length)} (offsets ${lackingOffsets}), still lacked it 2 s later ${String(lackingSettled.length)}; outside write missing from the export ${mode === 'export' ? 'n/a' : String(outsideLacking.length)}; outside exit != 0: ${String(of.filter((trial) => trial.outside.exit !== 0).length)}`,
    );
  }
} finally {
  if (keep) console.log(`lab kept at ${LAB}`);
  else rmSync(LAB, {force: true, recursive: true});
}
