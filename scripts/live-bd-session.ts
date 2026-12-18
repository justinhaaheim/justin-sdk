#!/usr/bin/env bun
/**
 * live:bd-session — the re-runnable proof that a PRIVATE bd repo shaped like
 * ~/Dev/life works end to end with THIS checkout's SDK, before life is touched
 * (home-base-5igc3.97.3; epic home-base-5igc3.97 AC 2).
 *
 * It builds a lab under $TMPDIR: a git repo with bd 1.1.0 (home-base's
 * devDependency), life's bd config, about 2,089 seeded issues with life's
 * look-alikes (epic D14), `componentConfig.thread.tracker: "bd"`, and a fully
 * isolated state (threads state dir, XDG dirs, a temp threads repo, every
 * launch variable a real session or handoff carries set or blanked). Then one
 * synthetic session runs through this checkout's CLI, by path: the capture
 * hook and its detached apply, request, ask, stage, reply, fyi, thread status,
 * a handoff by compaction, a synthetic compaction and `thread compact --done`,
 * and the close command thread status advises. Every step is checked against
 * bd and against the export, and timed.
 *
 * After the run: Justin's look-alike issues are byte-identical in a fresh
 * export of the database; the run's canary, `[TEST_DATA_DELETABLE <uuid> ]`,
 * is in the lab (a positive control) and nowhere in the temp threads repo,
 * ~/Dev/threads, any ~/Dev/<repo>/.beads, or ~/.local/state/justin-threads;
 * and the real ~/.config/bd and justin-sdk user config files are untouched.
 *
 * Negative controls: `bun run live:bd-session:controls` breaks the privacy
 * gate, the foreign-issue scoping and the export after a write in turn, and
 * shows each run fail on the check that guards it.
 *
 * SAFETY: it never spends tokens, never starts claude or cmux (CMUX_SOCKET_PATH
 * points at a socket that does not exist), never runs bd outside the lab, and
 * writes nothing outside the lab. The canary sweep is read only (`rg`), and it
 * never reads ~/Dev/life (out of scope: life's content is never read).
 *
 * Usage: bun run live:bd-session [--keep]
 * Exit 0: every step and check passed. 1: one failed (named). 2: usage, or no
 * bd 1.1.0 (run `bun run bd:binary` at home-base's root, sandbox off).
 */

import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

const HELP = `live:bd-session [--keep]

Proves the whole bd session flow in a throwaway life-like repo (home-base-5igc3.97.3).
Builds a lab under $TMPDIR (a bd 1.1.0 repo with about 2,089 seeded issues, life's
bd config, componentConfig.thread.tracker "bd", isolated state), runs one synthetic
session through this checkout's CLI (capture, request, ask, stage, reply, fyi,
thread status, handoff by compaction, compact --done, close), checks each step in
bd and in the export, then checks that Justin's look-alike issues are unchanged and
that the run's canary appears nowhere outside the lab. Prints each step's result
and wall time.

Never spends tokens, never starts claude or cmux, never reads ~/Dev/life.

Options:
  --keep   Leave the lab on disk and print its path.
  --help   Print this and do nothing else.

Exit 0 all passed · 1 a step or check failed (named) · 2 usage, or no bd 1.1.0
(run \`bun run bd:binary\` at home-base's root, sandbox off).`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const unknown = argv.filter((arg) => arg !== '--keep');
if (unknown.length > 0) {
  console.error(`Unknown argument(s): ${unknown.join(' ')}\n\n${HELP}`);
  process.exit(2);
}
const keep = argv.includes('--keep');

// Loaded after the --help check, so --help loads none of the SDK.
const {captureRunLogPath} = await import('../src/thread/archive');
const {recordCompactionStart} = await import('../src/thread/compact');
const {modMarkerPath} = await import('../src/thread/handoff-compaction');

type Env = Record<string, string | undefined>;

interface Ran {
  ms: number;
  status: null | number;
  stderr: string;
  stdout: string;
}

interface StepResult {
  detail: string;
  ms: number;
  name: string;
  ok: boolean;
}

interface BdIssue {
  id: string;
  issue_type?: string;
  labels?: string[];
  notes?: string;
  parent?: string;
  status?: string;
  title?: string;
}

/** A failed check: the step stops here and says why. */
class CheckFailed extends Error {}

function check(condition: boolean, reason: string): asserts condition {
  if (!condition) throw new CheckFailed(reason);
}

const SDK_ROOT = dirname(import.meta.dir);
const CLI = join(SDK_ROOT, 'src', 'cli.ts');
const WORKTREE_ROOT = dirname(dirname(SDK_ROOT));
const BD_PACKAGE = join(WORKTREE_ROOT, 'node_modules', '@beads', 'bd');
const BD_BIN = join(BD_PACKAGE, 'bin', 'bd');
const HOME = homedir();
const REAL_THREADS_REPO = join(HOME, 'Dev', 'threads');
const REAL_THREADS_STATE = join(HOME, '.local', 'state', 'justin-threads');
const LIFE = join(HOME, 'Dev', 'life');

/** Life's bd types.custom (epic B17) plus the `session` the tools need. */
const TYPES_CUSTOM =
  'docs,question,source-email,source-message,thread,ask,session';

const SID = randomUUID();
const CANARY = `[TEST_DATA_DELETABLE ${randomUUID()} ]`;
const FIRST_PROMPT = `Lab session: file a request and a question. ${CANARY}`;
const REQUEST_TITLE = `Lab request ${CANARY}`;
const QUESTION_TITLE = `Lab question for Justin ${CANARY}`;
const HANDOFF_NOTE = 'lab handoff note: resume at step six';
const FOREIGN_ID = /\bjl-seed\d+\b/;

function run(
  cmd: string,
  args: string[],
  options: {cwd: string; env: Env; input?: string},
): Ran {
  const started = performance.now();
  // An undefined value must be absent, never the text "undefined".
  const env = Object.fromEntries(
    Object.entries(options.env).filter(([, value]) => value !== undefined),
  );
  const proc = spawnSync(cmd, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    env,
    input: options.input,
    maxBuffer: 256 * 1024 * 1024,
    timeout: 600_000,
  });
  return {
    ms: Math.round(performance.now() - started),
    status: proc.status,
    stderr: proc.stderr,
    stdout: proc.stdout,
  };
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function tail(text: string, lines = 12): string {
  return text.trim().split('\n').slice(-lines).join('\n');
}

// ---------------------------------------------------------------------------
// Preflight: a real bd 1.1.0, before anything is built.
// ---------------------------------------------------------------------------

const version = existsSync(BD_BIN)
  ? spawnSync(BD_BIN, ['--version'], {cwd: tmpdir(), encoding: 'utf8'}).stdout
  : '';
if (!version.includes('bd version 1.1.0')) {
  console.error(
    `No bd 1.1.0 at ${BD_BIN} (got: ${version.trim() === '' ? 'nothing' : version.trim()}). Run \`bun run bd:binary\` at home-base's root, with the sandbox off.`,
  );
  process.exit(2);
}

// ---------------------------------------------------------------------------
// The lab and its environment.
// ---------------------------------------------------------------------------

const LAB = realpathSync(mkdtempSync(join(tmpdir(), 'bd-session-lab-')));
const REPO = join(LAB, 'repo');
const THREADS = join(LAB, 'threads');
const STATE = join(LAB, 'threads-state');
const XDG = join(LAB, 'xdg');
const PROJECTS = join(LAB, 'projects');
const TRANSCRIPT = join(PROJECTS, REPO.replace(/[/.]/g, '-'), `${SID}.jsonl`);

/**
 * Everything a real session or handoff carries, set or blanked (CLAUDE.md
 * Gotchas: a copy of process.env carries the runner's own launch variables).
 * Empty reads as unset for the JUSTIN_SDK_* launch variables; the CMUX_* ids
 * are removed, and CMUX_SOCKET_PATH names a socket that does not exist, so no
 * call can reach the real cmux.
 */
function labEnv(): Env {
  const env: Env = {...process.env};
  for (const key of [
    'CMUX_PANEL_ID',
    'CMUX_SURFACE_ID',
    'CMUX_TAB_ID',
    'CMUX_WORKSPACE_ID',
    'CMUX_SOCKET_CAPABILITY',
    'JUSTIN_SDK_BD_BIN',
  ]) {
    env[key] = undefined;
  }
  return {
    ...env,
    BD_EXPORT_AUTO: undefined,
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SID,
    CLAUDE_PROJECT_DIR: REPO,
    CMUX_SOCKET_PATH: join(LAB, 'no-cmux.sock'),
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_COMPACT_TRIAL: '',
    JUSTIN_SDK_COMPACT_TRIAL_OF: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_REPO_DIR: THREADS,
    JUSTIN_THREADS_STATE_DIR: STATE,
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: PROJECTS,
    NO_COLOR: '1',
    QUIET_STATE_DIR: join(LAB, 'quiet-state'),
    XDG_CACHE_HOME: join(XDG, 'cache'),
    XDG_CONFIG_HOME: join(XDG, 'config'),
    XDG_DATA_HOME: join(XDG, 'data'),
    XDG_STATE_HOME: join(XDG, 'state'),
  };
}
const ENV = labEnv();

/**
 * The real config files a stray bd or SDK call would write (bd writes
 * ~/.config/bd/config.yaml for user-level keys, measured 2026-12-18): their
 * modification times, or "absent". Compared after the run.
 */
function userConfigStamps(): Map<string, string> {
  const stamps = new Map<string, string>();
  for (const path of [
    join(HOME, '.config', 'bd', 'config.yaml'),
    join(HOME, '.config', 'justin-sdk', 'config.json'),
  ]) {
    stamps.set(
      path,
      existsSync(path) ? String(statSync(path).mtimeMs) : 'absent',
    );
  }
  return stamps;
}
const USER_CONFIG_BEFORE = userConfigStamps();

function bd(args: string[], cwd = REPO): Ran {
  return run(BD_BIN, args, {cwd, env: ENV});
}

function mustBd(args: string[], cwd = REPO): string {
  const ran = bd(args, cwd);
  if (ran.status !== 0) {
    throw new CheckFailed(
      `bd ${args.join(' ')} exited ${String(ran.status)}: ${tail(ran.stderr)}`,
    );
  }
  return ran.stdout;
}

function git(args: string[], cwd: string): void {
  const ran = run('git', args, {cwd, env: ENV});
  if (ran.status !== 0) {
    throw new CheckFailed(`git ${args.join(' ')}: ${tail(ran.stderr)}`);
  }
}

/** This checkout's CLI, by path, in the lab repo with the lab env. */
function sdk(args: string[], input?: string): Ran {
  return run(process.execPath, [CLI, ...args], {
    cwd: REPO,
    env: ENV,
    ...(input == null ? {} : {input}),
  });
}

function bdList(args: string[]): BdIssue[] {
  const parsed: unknown = JSON.parse(
    mustBd(['list', '--json', '--all', '--limit', '0', ...args]),
  );
  check(Array.isArray(parsed), `bd list ${args.join(' ')}: not an array`);
  return parsed as BdIssue[];
}

/** The one element of a list, or a failed check naming what was expected. */
function only<T>(list: readonly T[], what: string): T {
  const [first] = list;
  check(
    list.length === 1 && first !== undefined,
    `expected one ${what}, found ${String(list.length)}`,
  );
  return first;
}

function bdShow(id: string): BdIssue {
  const parsed: unknown = JSON.parse(mustBd(['show', id, '--json']));
  check(Array.isArray(parsed), `bd show ${id}: not an array`);
  return only(parsed as BdIssue[], `issue from bd show ${id}`);
}

/** id → the export's raw line, from a JSONL file. */
function exportLines(path: string): Map<string, string> {
  const lines = new Map<string, string>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    const parsed = JSON.parse(line) as {id?: unknown};
    if (typeof parsed.id === 'string') lines.set(parsed.id, line);
  }
  return lines;
}

const REPO_EXPORT = join(REPO, '.beads', 'issues.jsonl');

/**
 * The bead must be in the repo's export, with the same status, title and
 * labels bd itself reports: the adapter's contract (epic D7) is that a write
 * that returned is already in the export.
 */
function expectInExport(issue: BdIssue, what: string): void {
  const line = exportLines(REPO_EXPORT).get(issue.id);
  check(
    line != null,
    `${what} ${issue.id} is in bd but NOT in .beads/issues.jsonl (the export after the write is missing)`,
  );
  const exported = JSON.parse(line) as BdIssue;
  const labels = (list: string[] | undefined): string =>
    [...(list ?? [])].sort().join(',');
  check(
    exported.status === issue.status &&
      exported.title === issue.title &&
      labels(exported.labels) === labels(issue.labels),
    `${what} ${issue.id}: the export differs from bd (export: ${exported.status ?? '?'} [${labels(exported.labels)}]; bd: ${issue.status ?? '?'} [${labels(issue.labels)}])`,
  );
}

/** No look-alike's title or id anywhere in a command's output. */
function expectNoForeign(text: string, what: string): void {
  const foreign = text
    .split('\n')
    .filter((line) => line.includes('FOREIGN') || FOREIGN_ID.test(line));
  check(
    foreign.length === 0,
    `${what} lists a foreign issue: ${foreign.slice(0, 3).join(' | ')}`,
  );
}

function sessionBead(): BdIssue {
  const found = bdList(['-t', 'session', '-l', `sid:${SID}`]);
  return bdShow(only(found, `session bead labelled sid:${SID}`).id);
}

function handoffNumber(issue: BdIssue): null | number {
  const label = (issue.labels ?? []).find((each) =>
    each.startsWith('handoff-number:'),
  );
  return label == null ? null : Number(label.slice('handoff-number:'.length));
}

/** Run `fn` with the lab env as process.env, for the one in-process call. */
async function withLabProcessEnv<T>(fn: () => Promise<T>): Promise<T> {
  const saved = {...process.env};
  for (const key of Object.keys(process.env)) delete process.env[key];
  for (const [key, value] of Object.entries(ENV)) {
    if (value !== undefined) process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

// ---------------------------------------------------------------------------
// Steps.
// ---------------------------------------------------------------------------

const results: StepResult[] = [];
let stopped = false;

async function step(
  name: string,
  body: () => Promise<string> | string,
): Promise<void> {
  if (stopped) {
    results.push({
      detail: 'not run: an earlier step failed',
      ms: 0,
      name,
      ok: false,
    });
    console.log(`SKIP  ${name}`);
    return;
  }
  const started = performance.now();
  try {
    const detail = await body();
    const ms = Math.round(performance.now() - started);
    results.push({detail, ms, name, ok: true});
    console.log(`PASS  ${name}  (${seconds(ms)})\n      ${detail}`);
  } catch (error) {
    const ms = Math.round(performance.now() - started);
    const detail =
      error instanceof CheckFailed
        ? error.message
        : `threw: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
    results.push({detail, ms, name, ok: false});
    stopped = true;
    console.log(`FAIL  ${name}  (${seconds(ms)})\n      ${detail}`);
  }
}

/** A final check runs even when a step failed. */
async function finalCheck(
  name: string,
  body: () => Promise<string> | string,
): Promise<void> {
  const wasStopped = stopped;
  stopped = false;
  await step(name, body);
  stopped = wasStopped || stopped;
}

console.log(`live:bd-session  lab ${LAB}`);
console.log(`session ${SID}\ncanary  ${CANARY}\n`);

let foreignBefore = new Map<string, string>();
let seededCount = 0;

await step('0a build the lab repo (bd init, life config)', () => {
  mkdirSync(REPO, {recursive: true});
  git(['init', '-q', '-b', 'main'], REPO);
  git(['config', 'user.email', 'lab@example.invalid'], REPO);
  git(['config', 'user.name', 'Lab'], REPO);
  // The bd binary as life finds it: the repo's own node_modules (epic D4).
  // No JUSTIN_SDK_BD_BIN: a real life session does not set one.
  mkdirSync(join(REPO, 'node_modules', '@beads'), {recursive: true});
  symlinkSync(
    realpathSync(BD_PACKAGE),
    join(REPO, 'node_modules', '@beads', 'bd'),
  );
  writeFileSync(join(REPO, '.gitignore'), 'node_modules/\n');
  writeFileSync(
    join(REPO, 'justin-sdk.config.json'),
    `${JSON.stringify(
      {
        componentConfig: {
          thread: {
            enforce: true,
            sessionBeads: true,
            startOnSessionStart: true,
            tracker: 'bd',
          },
        },
        components: ['base-setup', 'thread-hooks-setup', 'thread-rules-setup'],
      },
      null,
      2,
    )}\n`,
  );
  mustBd(['init', '--prefix', 'jl', '--non-interactive', '--quiet']);
  for (const [key, value] of [
    ['types.custom', TYPES_CUSTOM],
    ['export.auto', 'true'],
    ['export.interval', '1s'],
    ['export.git-add', 'true'],
  ] as const) {
    mustBd(['config', 'set', key, value]);
  }
  // `bd config set metrics.disabled` writes the USER's ~/.config/bd/config.yaml
  // (measured 2026-12-18: the sandbox refused it), so the repo key life has
  // goes into the repo's own config.yaml by hand.
  const yamlPath = join(REPO, '.beads', 'config.yaml');
  appendFileSync(yamlPath, 'metrics:\n    disabled: true\n');
  const yaml = readFileSync(yamlPath, 'utf8');
  const inYaml = ['auto', 'interval', 'git-add', 'disabled'].filter((key) =>
    yaml.includes(`${key}:`),
  );
  // The user config Justin has, with the lab as the private repo.
  mkdirSync(join(ENV.XDG_CONFIG_HOME ?? '', 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(ENV.XDG_CONFIG_HOME ?? '', 'justin-sdk', 'config.json'),
    `${JSON.stringify(
      {
        componentConfig: {
          thread: {
            enabled: true,
            handoff: {
              compact: true,
              maxLiveSessions: 500,
              maxUnattendedHandoffs: 10,
            },
            privateRepos: [REPO],
          },
        },
        userLevelHooks: false,
      },
      null,
      2,
    )}\n`,
  );
  return `bd init (prefix jl); types.custom ${TYPES_CUSTOM}; keys found in config.yaml: ${inYaml.length === 0 ? 'none' : inYaml.join(', ')}`;
});

await step('0b seed about 2,089 issues with life’s look-alikes', () => {
  // Life's counts (epic D14): 14 question, 39 ask, 9 thread, 6 docs, about
  // 1,054 task, two bare `request` labels, no tool label. The rest of its
  // ~2,089 issues are other types; sizes near life's 7.4 MB export.
  const types: [string, number][] = [
    ['question', 14],
    ['ask', 39],
    ['thread', 9],
    ['docs', 6],
    ['task', 1054],
    ['source-email', 450],
    ['source-message', 450],
    ['feature', 30],
    ['epic', 20],
    ['bug', 17],
  ];
  const statuses = ['open', 'closed', 'closed', 'in_progress'];
  const body = 'Life note body. '.repeat(200);
  const lines: string[] = [];
  let n = 0;
  let requestLabels = 0;
  for (const [type, count] of types) {
    for (let index = 0; index < count; index += 1) {
      n += 1;
      const labels =
        type === 'task' && requestLabels < 2
          ? ['request']
          : n % 9 === 0
            ? ['house', 'health']
            : [];
      if (labels.includes('request')) requestLabels += 1;
      lines.push(
        JSON.stringify({
          _type: 'issue',
          created_at: '2026-11-01T00:00:00Z',
          description: `${body}${String(n)}`,
          id: `jl-seed${String(n).padStart(4, '0')}`,
          issue_type: type,
          labels,
          notes: n % 4 === 0 ? `Life notes ${String(n)}` : '',
          priority: n % 5,
          status: labels.includes('request')
            ? requestLabels === 1
              ? 'open'
              : 'in_progress'
            : statuses[n % statuses.length],
          title: `FOREIGN look-alike ${String(n)} ${type}`,
          updated_at: '2026-11-01T00:00:00Z',
        }),
      );
    }
  }
  const seed = join(LAB, 'seed.jsonl');
  writeFileSync(seed, `${lines.join('\n')}\n`);
  mustBd(['import', seed]);
  mustBd(['export', '-o', REPO_EXPORT]);
  git(['add', '-A'], REPO);
  // bd init points core.hooksPath at .beads/hooks, whose hooks run bd through
  // node (prepare-commit-msg runs even with --no-verify); the lab's setup
  // commit needs none of them.
  git(
    [
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-q',
      '-m',
      'lab: seeded like life',
    ],
    REPO,
  );
  const all = exportLines(REPO_EXPORT);
  foreignBefore = new Map([...all].filter(([id]) => FOREIGN_ID.test(id)));
  seededCount = foreignBefore.size;
  check(
    seededCount === n,
    `seeded ${String(n)} issues but the export holds ${String(seededCount)}`,
  );
  return `${String(seededCount)} issues imported and exported (${(readFileSync(REPO_EXPORT).length / 1e6).toFixed(1)} MB), 2 with a bare request label`;
});

await step(
  '0c the temp threads repo (a bd workspace, as ~/Dev/threads is)',
  () => {
    mkdirSync(THREADS, {recursive: true});
    git(['init', '-q', '-b', 'main'], THREADS);
    mustBd(['init', '--prefix', 'th', '--non-interactive', '--quiet'], THREADS);
    mustBd(['config', 'set', 'types.custom', 'thread,ask'], THREADS);
    mustBd(['config', 'set', 'export.auto', 'true'], THREADS);
    // ~/Dev/threads pins @beads/bd and the legacy adapter runs `bun run bd`
    // there, which finds node_modules/.bin/bd: give the lab copy the same, so
    // a write that slipped past privacy would land here, not fail to start.
    writeFileSync(
      join(THREADS, 'package.json'),
      `${JSON.stringify({devDependencies: {'@beads/bd': '1.1.0'}, name: 'threads', private: true}, null, 2)}\n`,
    );
    mkdirSync(join(THREADS, 'node_modules', '@beads'), {recursive: true});
    symlinkSync(
      realpathSync(BD_PACKAGE),
      join(THREADS, 'node_modules', '@beads', 'bd'),
    );
    mkdirSync(join(THREADS, 'node_modules', '.bin'), {recursive: true});
    symlinkSync(
      join('..', '@beads', 'bd', 'bin', 'bd'),
      join(THREADS, 'node_modules', '.bin', 'bd'),
    );
    const probe = run(process.execPath, ['run', 'bd', 'list', '--json'], {
      cwd: THREADS,
      env: ENV,
    });
    check(
      probe.status === 0,
      `\`bun run bd\` does not work in the temp threads repo: ${tail(probe.stderr)}`,
    );
    return `bd workspace at ${THREADS} (JUSTIN_THREADS_REPO_DIR), \`bun run bd\` works there`;
  },
);

await step(
  '1 capture hook (UserPromptSubmit) and its detached apply',
  async () => {
    const at = new Date();
    mkdirSync(dirname(TRANSCRIPT), {recursive: true});
    appendFileSync(
      TRANSCRIPT,
      `${JSON.stringify({
        cwd: REPO,
        isSidechain: false,
        message: {content: FIRST_PROMPT, role: 'user'},
        sessionId: SID,
        timestamp: at.toISOString(),
        type: 'user',
        uuid: randomUUID(),
      })}\n`,
    );
    const hook = sdk(
      ['thread', 'capture', '--explain'],
      JSON.stringify({
        cwd: REPO,
        hook_event_name: 'UserPromptSubmit',
        prompt: FIRST_PROMPT,
        session_id: SID,
        transcript_path: TRANSCRIPT,
      }),
    );
    check(
      hook.status === 0,
      `thread capture exited ${String(hook.status)}: ${tail(hook.stderr)}`,
    );
    check(
      hook.stderr.includes('spawned'),
      `the hook did not start its apply child: ${tail(hook.stderr)}`,
    );
    // Wait for the detached child's run record (it writes one when it ends).
    const logPath = captureRunLogPath(ENV);
    const deadline = Date.now() + 300_000;
    let record: null | Record<string, unknown> = null;
    while (record == null && Date.now() < deadline) {
      if (existsSync(logPath)) {
        for (const line of readFileSync(logPath, 'utf8').split('\n')) {
          if (line.trim() === '') continue;
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (parsed.sessionId === SID) record = parsed;
        }
      }
      if (record == null) await Bun.sleep(250);
    }
    check(
      record != null,
      `no capture run record for ${SID} in ${logPath} after 300 s`,
    );
    const bead = sessionBead();
    check(
      bead.issue_type === 'session',
      `session bead type ${bead.issue_type ?? '?'}`,
    );
    check(
      bead.status === 'in_progress',
      `session bead ${bead.id} is ${bead.status ?? '?'}, not in_progress`,
    );
    check(
      (bead.labels ?? []).includes(`sid:${SID}`),
      `session bead ${bead.id} has no sid: label`,
    );
    expectInExport(bead, 'the session bead');
    return `session bead ${bead.id} (session, in_progress, sid:) in bd and the export; hook ${seconds(hook.ms)}, apply record ${JSON.stringify(record).slice(0, 160)}`;
  },
);

let requestId = '';
let requestLabels: string[] = [];

await step('2a thread request', () => {
  const ran = sdk([
    'thread',
    'request',
    REQUEST_TITLE,
    '--short',
    'Lab request',
  ]);
  check(
    ran.status === 0,
    `thread request exited ${String(ran.status)}: ${tail(ran.stdout + ran.stderr)}`,
  );
  const found = bdList(['-l', 'request', '-l', `sid:${SID}`]);
  const request = bdShow(only(found, 'request bead').id);
  check(
    request.title === REQUEST_TITLE,
    `request title is ${request.title ?? '?'}`,
  );
  expectInExport(request, 'the request');
  requestId = request.id;
  requestLabels = request.labels ?? [];
  return `${request.id} [${requestLabels.join(', ')}] (${seconds(ran.ms)})`;
});

await step('2b thread ask (P3 with a default)', () => {
  const ran = sdk([
    'thread',
    'ask',
    QUESTION_TITLE,
    '--priority',
    '3',
    '--default',
    'I keep the lab as it is.',
    '--to',
    requestId,
  ]);
  check(
    ran.status === 0,
    `thread ask exited ${String(ran.status)}: ${tail(ran.stdout + ran.stderr)}`,
  );
  const found = bdList(['-t', 'question', '-l', `sid:${SID}`]);
  const question = bdShow(only(found, 'question bead').id);
  check(
    question.title?.includes(QUESTION_TITLE) === true,
    `question title is ${question.title ?? '?'}`,
  );
  // A question is a child of the SESSION bead, tied to its request by a to:
  // label (status-report v4), so it is created with a parent: bd would copy
  // the parent's labels onto it without --no-inherit-labels (epic B2).
  const session = sessionBead();
  check(
    question.parent === session.id,
    `the question's parent is ${question.parent ?? 'none'}, not the session bead ${session.id}`,
  );
  const toLabel = `to:${requestId.replaceAll('.', ':')}`;
  check(
    (question.labels ?? []).includes(toLabel),
    `the question has no ${toLabel} label tying it to the request`,
  );
  const inherited = (question.labels ?? []).filter(
    (label) =>
      !label.startsWith('sid:') &&
      (requestLabels.includes(label) || (session.labels ?? []).includes(label)),
  );
  check(
    inherited.length === 0,
    `the question carries labels of its parent or its request: ${inherited.join(', ')} (bd label inheritance, epic B2)`,
  );
  expectInExport(question, 'the question');
  return `${question.id} parent ${question.parent ?? 'none'} [${(question.labels ?? []).join(', ')}] (${seconds(ran.ms)})`;
});

await step('2c thread stage', () => {
  const ran = sdk(['thread', 'stage', requestId, 'code-done']);
  check(
    ran.status === 0,
    `thread stage exited ${String(ran.status)}: ${tail(ran.stdout + ran.stderr)}`,
  );
  const request = bdShow(requestId);
  check(
    (request.labels ?? []).includes('stage:code-done'),
    `${requestId} has no stage:code-done label: [${(request.labels ?? []).join(', ')}]`,
  );
  expectInExport(request, 'the staged request');
  return `${requestId} stage:code-done in bd and the export (${seconds(ran.ms)})`;
});

await step('2d thread reply and thread fyi', () => {
  const reply = sdk([
    'thread',
    'reply',
    'Does the lab work?',
    '--answer',
    'Yes, so far.',
    '--to',
    requestId,
  ]);
  check(
    reply.status === 0,
    `thread reply exited ${String(reply.status)}: ${tail(reply.stdout + reply.stderr)}`,
  );
  const fyi = sdk([
    'thread',
    'fyi',
    'The lab is a throwaway.',
    '--to',
    requestId,
  ]);
  check(
    fyi.status === 0,
    `thread fyi exited ${String(fyi.status)}: ${tail(fyi.stdout + fyi.stderr)}`,
  );
  const found: string[] = [];
  for (const label of ['reply', 'fyi']) {
    const records = bdList(['-l', label, '-l', `sid:${SID}`]);
    const record = bdShow(only(records, `${label} record`).id);
    expectInExport(record, `the ${label} record`);
    found.push(`${label} ${record.id}`);
  }
  return `${found.join(', ')} in bd and the export (reply ${seconds(reply.ms)}, fyi ${seconds(fyi.ms)})`;
});

let statusOut = '';

await step('3 thread status (plain): own beads shown, no foreign issue', () => {
  const ran = sdk(['thread', 'status']);
  statusOut = ran.stdout;
  writeFileSync(
    join(LAB, 'thread-status.txt'),
    `${ran.stdout}\n---stderr---\n${ran.stderr}`,
  );
  check(
    ran.status === 0,
    `thread status exited ${String(ran.status)}: ${tail(ran.stdout + ran.stderr)}`,
  );
  check(
    ran.stdout.includes('Lab request'),
    'thread status does not show the request',
  );
  check(
    ran.stdout.includes('Lab question for Justin'),
    'thread status does not show the question',
  );
  const all = `${ran.stdout}\n${ran.stderr}`;
  expectNoForeign(all, 'thread status');
  // Counted: one request and one question, never life's 2 request-labelled
  // issues or its 14 questions.
  check(
    all.includes('0 of 1 request done') &&
      all.includes('(1 optional question)'),
    'thread status does not count exactly 1 request and 1 question',
  );
  const brAdvice = /\bbr (close|update|create)\b/.exec(all);
  check(
    brAdvice == null,
    `thread status advises a br command in a bd repo: ${brAdvice?.[0] ?? ''}`,
  );
  return `request and question shown and counted 1 and 1, no br advice, no FOREIGN title or jl-seed id in ${String(all.split('\n').length)} lines (${seconds(ran.ms)}; saved to thread-status.txt)`;
});

await step('3b thread status with --changes --message --report-file', () => {
  const message = join(LAB, 'part2.md');
  writeFileSync(message, '**Things you should know**\n\n- Lab part two.\n');
  const report = join(LAB, 'report.md');
  const ran = sdk([
    'thread',
    'status',
    '--changes',
    '--message',
    message,
    '--report-file',
    report,
  ]);
  writeFileSync(
    join(LAB, 'thread-status-report.txt'),
    `${ran.stdout}\n---stderr---\n${ran.stderr}`,
  );
  check(
    ran.status === 0,
    `thread status --report-file exited ${String(ran.status)}: ${tail(ran.stdout + ran.stderr)}`,
  );
  check(
    ran.stdout.includes('Lab part two.'),
    'the block does not hold the message',
  );
  check(existsSync(report), `no report file at ${report}`);
  const written = readFileSync(report, 'utf8');
  check(
    written.includes('Lab request'),
    'the report file does not show the request',
  );
  expectNoForeign(
    `${ran.stdout}\n${ran.stderr}\n${written}`,
    'thread status --report-file',
  );
  return `block holds the message; report file written in the lab; no foreign issue (${seconds(ran.ms)})`;
});

let numberBefore: null | number = null;

await step('4 thread handoff on the compaction route', () => {
  // The compact-handoff mod's loaded marker, as it writes one
  // (mods/compact-handoff/hooks/decide.ts loadedMarkerText).
  const marker = modMarkerPath(ENV, SID);
  mkdirSync(dirname(marker), {recursive: true});
  writeFileSync(
    marker,
    `${JSON.stringify(
      {
        loadedAt: new Date().toISOString(),
        plugin: 'compact-handoff',
        sessionId: SID,
        writtenBy: 'turn.complete',
      },
      null,
      2,
    )}\n`,
  );
  numberBefore = handoffNumber(sessionBead());
  const ran = sdk(['thread', 'handoff', '--note', HANDOFF_NOTE]);
  writeFileSync(
    join(LAB, 'thread-handoff.txt'),
    `${ran.stdout}\n---stderr---\n${ran.stderr}`,
  );
  check(
    ran.status === 0,
    `thread handoff exited ${String(ran.status)}: ${tail(ran.stdout + ran.stderr, 20)}`,
  );
  check(
    ran.stdout.includes('🤝 **Handed off by compaction**'),
    `no "Handed off by compaction" summary: ${tail(ran.stdout)}`,
  );
  const bead = sessionBead();
  check(
    (bead.notes ?? '').includes(`handed off by compaction — ${HANDOFF_NOTE}`),
    `the session bead's notes do not hold the handoff: ${tail(bead.notes ?? '', 3)}`,
  );
  expectInExport(bead, 'the session bead after the handoff');
  return `summary headed 🤝 **Handed off by compaction**; notes hold the handoff; handoff-number ${String(numberBefore)} (${seconds(ran.ms)})`;
});

await step('5 synthetic compaction, then thread compact --done', async () => {
  const at = new Date();
  appendFileSync(
    TRANSCRIPT,
    `${JSON.stringify({
      compactMetadata: {preTokens: 400000, trigger: 'manual'},
      content: 'Conversation compacted',
      isSidechain: false,
      sessionId: SID,
      subtype: 'compact_boundary',
      timestamp: at.toISOString(),
      type: 'system',
    })}\n`,
  );
  // The starts line, by the function session-start calls on source compact.
  const recorded = await withLabProcessEnv(() =>
    recordCompactionStart({
      cwd: REPO,
      env: ENV,
      now: new Date(at.getTime() + 1000),
      payload: {
        session_id: SID,
        source: 'compact',
        transcript_path: TRANSCRIPT,
      },
    }),
  );
  check(
    recorded.kind === 'appended',
    `session-start's starts line was not appended: ${recorded.kind} ${recorded.forJustin ?? ''}`,
  );
  const ran = sdk(['thread', 'compact', '--done']);
  writeFileSync(
    join(LAB, 'thread-compact-done.txt'),
    `${ran.stdout}\n---stderr---\n${ran.stderr}`,
  );
  check(
    ran.status === 0,
    `thread compact --done exited ${String(ran.status)}: ${tail(ran.stdout + ran.stderr, 20)}`,
  );
  const bead = sessionBead();
  check(
    (bead.notes ?? '').includes('continued by compaction #1 (manual)'),
    `the notes do not say continued by compaction #1: ${tail(bead.notes ?? '', 3)}`,
  );
  const numberAfter = handoffNumber(bead);
  check(
    numberAfter != null && numberAfter !== numberBefore,
    `handoff-number did not move: before ${String(numberBefore)}, after ${String(numberAfter)}`,
  );
  expectInExport(bead, 'the session bead after compact --done');
  return `notes: continued by compaction #1 (manual); handoff-number ${String(numberBefore)} → ${String(numberAfter)} (${seconds(ran.ms)})`;
});

await step('6 close the request with the command thread status advises', () => {
  let advised = /\bbd close (\S+) --reason "…"/.exec(statusOut);
  let source = 'step 3';
  if (advised?.[1] !== requestId) {
    const again = sdk(['thread', 'status']);
    advised = /\bbd close (\S+) --reason "…"/.exec(again.stdout);
    source = 'a fresh thread status';
  }
  check(
    advised?.[1] === requestId,
    `thread status advised no \`bd close ${requestId} --reason …\` (br named instead? ${/\bbr close/.test(statusOut) ? 'yes' : 'no'})`,
  );
  // As a session runs it: bd itself, its own auto-export on (no adapter).
  const ran = bd(['close', requestId, '--reason', 'lab: done']);
  check(
    ran.status === 0,
    `bd close exited ${String(ran.status)}: ${tail(ran.stderr)}`,
  );
  const request = bdShow(requestId);
  check(
    request.status === 'closed',
    `${requestId} is ${request.status ?? '?'} after bd close`,
  );
  return `advised \`bd close ${requestId} --reason "…"\` (from ${source}); closed (${seconds(ran.ms)})`;
});

// ---------------------------------------------------------------------------
// Final checks: run whatever happened above.
// ---------------------------------------------------------------------------

await finalCheck('7 Justin’s look-alike issues are byte-identical', () => {
  const fresh = join(LAB, 'final-export.jsonl');
  mustBd(['export', '-o', fresh]);
  const after = exportLines(fresh);
  const changed: string[] = [];
  for (const [id, line] of foreignBefore) {
    if (after.get(id) !== line) changed.push(id);
  }
  const extra = [...after.keys()].filter(
    (id) => FOREIGN_ID.test(id) && !foreignBefore.has(id),
  );
  check(seededCount > 0, 'no seeded issues to compare (seeding failed)');
  check(
    changed.length === 0 && extra.length === 0,
    `look-alike issues changed: ${changed.slice(0, 5).join(', ')}${extra.length > 0 ? `; new: ${extra.join(', ')}` : ''}`,
  );
  return `${String(foreignBefore.size)} issues compared in a fresh bd export: all byte-identical`;
});

/** rg -uuu, fixed string, files with a match. null when rg could not check. */
function filesWithCanary(target: string): null | string[] {
  const ran = run('rg', ['-uuu', '-F', '-l', '-e', CANARY, '--', target], {
    cwd: LAB,
    env: ENV,
  });
  if (ran.status === 1) return [];
  if (ran.status === 0) return ran.stdout.trim().split('\n');
  return null;
}

await finalCheck('8 the canary is nowhere outside the lab', () => {
  const own = filesWithCanary(REPO);
  check(
    own != null && own.length > 0,
    `positive control: rg did not find the canary in the lab repo itself (${own == null ? 'rg failed' : 'no match'}), so the sweep proves nothing`,
  );
  const targets = [THREADS, REAL_THREADS_REPO, REAL_THREADS_STATE];
  const devBeads = readdirSync(join(HOME, 'Dev'))
    .map((name) => join(HOME, 'Dev', name))
    .filter((path) => path !== LIFE && existsSync(join(path, '.beads')))
    .map((path) => join(path, '.beads'));
  const problems: string[] = [];
  for (const target of [...targets, ...devBeads]) {
    if (!existsSync(target)) continue;
    const found = filesWithCanary(target);
    if (found == null) problems.push(`${target}: rg could not check`);
    else if (found.length > 0)
      problems.push(`${target}: ${found.slice(0, 3).join(', ')}`);
  }
  check(problems.length === 0, `the canary leaked: ${problems.join(' | ')}`);
  return `found in the lab repo (${String(own.length)} files, the positive control); absent from the temp threads repo, ${REAL_THREADS_REPO}, ${REAL_THREADS_STATE} and ${String(devBeads.length)} ~/Dev/*/.beads (~/Dev/life not read: out of scope)`;
});

await finalCheck('9 the real user config files are untouched', () => {
  const after = userConfigStamps();
  const moved = [...USER_CONFIG_BEFORE].filter(
    ([path, stamp]) => after.get(path) !== stamp,
  );
  check(
    moved.length === 0,
    `changed during the run: ${moved.map(([path]) => path).join(', ')}`,
  );
  return `${[...USER_CONFIG_BEFORE.keys()].join(', ')}: same modification time as before the run`;
});

// ---------------------------------------------------------------------------

console.log('\nStep timings:');
for (const result of results) {
  console.log(
    `  ${result.ok ? 'PASS' : 'FAIL'}  ${seconds(result.ms).padStart(8)}  ${result.name}`,
  );
}
const total = results.reduce((sum, result) => sum + result.ms, 0);
console.log(`  total ${seconds(total)}`);
const failed = results.filter((result) => !result.ok);
console.log(
  failed.length === 0
    ? `\nALL PASSED. Canary ${CANARY}`
    : `\nFAILED: ${failed.map((result) => result.name).join('; ')}`,
);
if (keep) {
  console.log(`Lab kept at ${LAB}`);
} else {
  rmSync(LAB, {force: true, recursive: true});
  console.log('Lab removed (pass --keep to inspect it).');
}
process.exit(failed.length === 0 ? 0 : 1);
