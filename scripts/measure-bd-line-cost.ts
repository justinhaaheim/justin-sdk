#!/usr/bin/env bun
/**
 * What the `[thread]` line costs the capture hook's synchronous part in a bd
 * repo, with the export stamp (home-base-5igc3.97.8 fix round).
 *
 * It needs a lab kept by `bun run live:bd-session --keep` (a life-sized bd
 * repo with tracker "bd", isolated state and user config). In that lab it
 * starts a NEW synthetic session, files one request with `thread request`
 * (the SDK's export, stamped), then runs the real capture hook
 * (`thread capture --explain`) and reads its own timing lines, for:
 *   1. match:    the export is the SDK's (stamp matches): no bd process;
 *   2. replaced: an outside export renamed a copy over it (same beads, new
 *                file): one bd call, then stamped for the session;
 *   3. stale:    an outside export lacking the request: one bd call, the line
 *                says unknown and does not write the export;
 *   4. busy:     as 2 while another bd process holds the store (a loop of
 *                `bd export -o`): bounded by the 2.5 s prompt limit;
 *   5. killed:   as 2 with the prompt limit forced to 200 ms, so the real bd
 *                is killed mid-read; then a plain `bd list` and a normal
 *                prompt show whether the store is still usable;
 *   6. status:   `thread status` on a stamped export, then on one bd itself
 *                replaced, with a bd that logs its calls (JUSTIN_SDK_BD_BIN).
 * Each case waits for the hook's apply child before the next prompt.
 *
 *   bun run scripts/measure-bd-line-cost.ts --lab <kept lab path> [--reps N]
 *
 * Writes only inside the lab. Never runs bd outside it.
 */
import {spawn, spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';

const HELP = `measure-bd-line-cost --lab <path of a lab kept by \`bun run live:bd-session --keep\`> [--reps N]

Times the capture hook's synchronous part in that lab for a stamped export, an
export bd itself replaced, a stale one and a busy store (home-base-5igc3.97.8).`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const labAt = argv.indexOf('--lab');
const LAB = labAt === -1 ? null : (argv[labAt + 1] ?? null);
const repsAt = argv.indexOf('--reps');
const REPS = repsAt === -1 ? 5 : Number(argv[repsAt + 1]);
if (LAB == null || !existsSync(join(LAB, 'repo', '.beads', 'embeddeddolt'))) {
  console.error(`--lab must name a kept live:bd-session lab.\n\n${HELP}`);
  process.exit(2);
}
if (!Number.isInteger(REPS) || REPS < 1) {
  console.error(`--reps must be a whole number from 1.\n\n${HELP}`);
  process.exit(2);
}

const {captureRunLogPath} = await import('../src/thread/archive');

type Env = Record<string, string | undefined>;

const SDK_ROOT = dirname(import.meta.dir);
const CLI = join(SDK_ROOT, 'src', 'cli.ts');
const WORKTREE_ROOT = dirname(dirname(SDK_ROOT));
const BD_BIN = join(WORKTREE_ROOT, 'node_modules', '@beads', 'bd', 'bin', 'bd');
const REPO = join(LAB, 'repo');
const EXPORT = join(REPO, '.beads', 'issues.jsonl');
const PROJECTS = join(LAB, 'projects');
const SID = randomUUID();
const CANARY = `[TEST_DATA_DELETABLE ${randomUUID()} ]`;
const TRANSCRIPT = join(PROJECTS, REPO.replace(/[/.]/g, '-'), `${SID}.jsonl`);

/** The lab's env, as live-bd-session.ts builds it, for a new session id. */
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
  const xdg = join(LAB ?? '', 'xdg');
  return {
    ...env,
    BD_EXPORT_AUTO: undefined,
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SID,
    CLAUDE_PROJECT_DIR: REPO,
    CMUX_SOCKET_PATH: join(LAB ?? '', 'no-cmux.sock'),
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_COMPACT_TRIAL: '',
    JUSTIN_SDK_COMPACT_TRIAL_OF: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_REPO_DIR: join(LAB ?? '', 'threads'),
    JUSTIN_THREADS_STATE_DIR: join(LAB ?? '', 'threads-state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: PROJECTS,
    NO_COLOR: '1',
    QUIET_STATE_DIR: join(LAB ?? '', 'quiet-state'),
    XDG_CACHE_HOME: join(xdg, 'cache'),
    XDG_CONFIG_HOME: join(xdg, 'config'),
    XDG_DATA_HOME: join(xdg, 'data'),
    XDG_STATE_HOME: join(xdg, 'state'),
  };
}
const ENV = labEnv();
const CLEAN_ENV = Object.fromEntries(
  Object.entries(ENV).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  ),
);

function sdk(
  args: string[],
  input?: string,
  extraEnv: Record<string, string> = {},
): {status: number | null; stderr: string; stdout: string} {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    env: {...CLEAN_ENV, ...extraEnv},
    input,
    maxBuffer: 256 * 1024 * 1024,
    timeout: 600_000,
  });
  return {status: proc.status, stderr: proc.stderr, stdout: proc.stdout};
}

function captureRecords(): number {
  const path = captureRunLogPath(ENV);
  if (!existsSync(path)) return 0;
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.includes(SID)).length;
}

async function waitForCaptureRecord(after: number): Promise<boolean> {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    if (captureRecords() > after) return true;
    await Bun.sleep(250);
  }
  return false;
}

interface Prompted {
  childDone: boolean;
  line: string;
  lineMs: number | null;
  syncMs: number | null;
}

/** One prompt through the real capture hook, its timings, then its apply child. */
async function prompt(
  text: string,
  extraEnv: Record<string, string> = {},
): Promise<Prompted> {
  mkdirSync(dirname(TRANSCRIPT), {recursive: true});
  appendFileSync(
    TRANSCRIPT,
    `${JSON.stringify({
      cwd: REPO,
      isSidechain: false,
      message: {content: text, role: 'user'},
      sessionId: SID,
      timestamp: new Date().toISOString(),
      type: 'user',
      uuid: randomUUID(),
    })}\n`,
  );
  const records = captureRecords();
  const ran = sdk(
    ['thread', 'capture', '--explain'],
    JSON.stringify({
      cwd: REPO,
      hook_event_name: 'UserPromptSubmit',
      prompt: text,
      session_id: SID,
      transcript_path: TRANSCRIPT,
    }),
    extraEnv,
  );
  const sync = /\[thread capture\] ([\d.]+)ms \(synchronous part\)/.exec(
    ran.stderr,
  );
  const lineMs = /context line \w[\w ]*\(([\d.]+)ms\)/.exec(ran.stderr);
  let said = '';
  try {
    const trimmed = ran.stdout.trim();
    const out = JSON.parse(trimmed === '' ? '{}' : trimmed) as {
      hookSpecificOutput?: {additionalContext?: string};
    };
    said = out.hookSpecificOutput?.additionalContext ?? '';
  } catch {
    said = `(stdout not JSON: ${ran.stdout.slice(0, 200)})`;
  }
  return {
    childDone: await waitForCaptureRecord(records),
    line: said,
    lineMs: lineMs == null ? null : Number(lineMs[1]),
    syncMs: sync == null ? null : Number(sync[1]),
  };
}

/** Put `text` over the export the way an outside export does: temp file, rename. */
function putExport(text: string): void {
  const temporary = join(
    REPO,
    '.beads',
    `.issues.jsonl.outside-${process.pid}`,
  );
  writeFileSync(temporary, text);
  renameSync(temporary, EXPORT);
}

function requestsClause(line: string): string {
  const match = /requests: ([^·]*)/.exec(line);
  return (match?.[1] ?? '(no requests clause)').trim().slice(0, 160);
}

function report(label: string, runs: Prompted[]): void {
  const sync = runs.map((run) => run.syncMs ?? Number.NaN);
  const sorted = [...sync].sort((a, b) => a - b);
  console.log(
    `\n${label}\n  synchronous part ms: ${sync.join(', ')}  (median ${String(sorted[Math.floor(sorted.length / 2)])})\n  context line ms:     ${runs.map((run) => String(run.lineMs)).join(', ')}\n  requests clause:     ${requestsClause(runs[0]?.line ?? '')}\n  apply children done: ${runs.every((run) => run.childDone) ? 'all' : 'NOT ALL'}`,
  );
}

console.log(
  `measure-bd-line-cost  lab ${LAB}\nsession ${SID}\ncanary  ${CANARY}\nreps    ${String(REPS)}`,
);

// A new session and one request (the SDK's export, stamped).
const first = await prompt(`Line-cost lab session. ${CANARY}`);
if (!first.childDone) {
  console.error('the first capture never finished');
  process.exit(1);
}
const before = readFileSync(EXPORT, 'utf8');
const filed = sdk([
  'thread',
  'request',
  `Line-cost request ${CANARY}`,
  '--short',
  'Line cost',
]);
if (filed.status !== 0) {
  console.error(`thread request failed: ${filed.stderr}`);
  process.exit(1);
}
console.log(`request filed; export ${String(before.length)} bytes before it`);

const match: Prompted[] = [];
for (let rep = 0; rep < REPS; rep += 1) {
  match.push(await prompt(`match ${String(rep)}`));
}
report('1. match (export written by the SDK, stamp matches)', match);

const replaced: Prompted[] = [];
const after: Prompted[] = [];
for (let rep = 0; rep < REPS; rep += 1) {
  putExport(readFileSync(EXPORT, 'utf8'));
  replaced.push(await prompt(`replaced ${String(rep)}`));
  after.push(await prompt(`after replaced ${String(rep)}`));
}
report('2. replaced (outside export, same beads, new file)', replaced);
report('2b. the prompt after it (stamped for the session)', after);

const complete = readFileSync(EXPORT, 'utf8');
const stale: Prompted[] = [];
for (let rep = 0; rep < REPS; rep += 1) {
  putExport(before);
  stale.push(await prompt(`stale ${String(rep)}`));
}
const staleHolds = readFileSync(EXPORT, 'utf8') === before;
report('3. stale (outside export lacking the request)', stale);
console.log(
  `  export left as the outside export wrote it: ${staleHolds ? 'yes' : 'NO'}`,
);
putExport(complete);

// 4. Another bd process holding the store: a loop of `bd export -o`.
const busyOut = join(LAB, `busy-export-${String(process.pid)}.jsonl`);
let busyStop = false;
let busyRuns = 0;
const busyLoop = (async () => {
  while (!busyStop) {
    await new Promise<void>((resolve) => {
      const child = spawn(BD_BIN, ['export', '-o', busyOut], {
        cwd: REPO,
        env: {...CLEAN_ENV, BD_EXPORT_AUTO: 'false'},
        stdio: 'ignore',
      });
      child.on('exit', () => resolve());
      child.on('error', () => resolve());
    });
    busyRuns += 1;
  }
})();
await Bun.sleep(300);
const busy: Prompted[] = [];
for (let rep = 0; rep < REPS; rep += 1) {
  putExport(readFileSync(EXPORT, 'utf8'));
  busy.push(await prompt(`busy ${String(rep)}`));
}
busyStop = true;
await busyLoop;
rmSync(busyOut, {force: true});
report(
  `4. busy (replaced, while a loop of bd export ran ${String(busyRuns)} times)`,
  busy,
);
const after4 = await prompt('after busy');
report('4b. the prompt after the busy loop stopped', [after4]);

// 5. The real bd killed mid-read by a prompt limit forced down to 200 ms.
const killed: Prompted[] = [];
for (let rep = 0; rep < REPS; rep += 1) {
  putExport(readFileSync(EXPORT, 'utf8'));
  killed.push(
    await prompt(`killed ${String(rep)}`, {
      JUSTIN_SDK_BD_PROMPT_TIMEOUT_MS: '200',
    }),
  );
}
report('5. killed (prompt limit forced to 200 ms: bd killed mid-read)', killed);
const listed = spawnSync(
  BD_BIN,
  ['list', '--json', '--limit', '0', '--all', '-l', `sid:${SID}`],
  {
    cwd: REPO,
    encoding: 'utf8',
    env: {...CLEAN_ENV, BD_EXPORT_AUTO: 'false'},
    maxBuffer: 256 * 1024 * 1024,
  },
);
let listedCount = 'not JSON';
try {
  listedCount = String((JSON.parse(listed.stdout) as unknown[]).length);
} catch {
  // Said below as "not JSON".
}
console.log(
  `  plain bd list afterwards: exit ${String(listed.status)}, ${listedCount} beads of the session${listed.stderr.trim() === '' ? '' : `; stderr: ${listed.stderr.trim().slice(0, 300)}`}`,
);
const after5 = await prompt('after killed');
report('5b. a normal prompt after the kills', [after5]);

// 6. thread status: no bd call on a stamped export, one on a replaced one.
const callLog = join(LAB, `bd-calls-${String(process.pid)}.log`);
const recorder = join(LAB, `recording-bd-${String(process.pid)}`);
writeFileSync(
  recorder,
  `#!/bin/sh\necho "$*" >> ${JSON.stringify(callLog)}\nexec ${JSON.stringify(BD_BIN)} "$@"\n`,
);
chmodSync(recorder, 0o755);
function bdCalls(): string[] {
  return existsSync(callLog)
    ? readFileSync(callLog, 'utf8')
        .split('\n')
        .filter((entry) => entry !== '')
    : [];
}
function timedStatus(): {calls: string[]; ms: number; status: number | null} {
  rmSync(callLog, {force: true});
  const started = performance.now();
  const ran = sdk(['thread', 'status'], undefined, {
    JUSTIN_SDK_BD_BIN: recorder,
  });
  return {
    calls: bdCalls(),
    ms: Math.round(performance.now() - started),
    status: ran.status,
  };
}
const stamped = [timedStatus(), timedStatus()];
putExport(readFileSync(EXPORT, 'utf8'));
const outside = timedStatus();
const restamped = timedStatus();
for (const [label, run] of [
  ['6a. thread status, stamped export', stamped[0]],
  ['6a. thread status, stamped export (again)', stamped[1]],
  ['6b. thread status, export bd itself replaced', outside],
  ['6c. thread status after that', restamped],
] as const) {
  console.log(
    `\n${label}\n  exit ${String(run?.status)}, ${String(run?.ms)} ms, bd calls: ${String(run?.calls.length)}${run != null && run.calls.length > 0 ? ` (${run.calls.map((call) => call.split(' ').slice(0, 2).join(' ')).join('; ')})` : ''}`,
  );
}
rmSync(recorder, {force: true});
rmSync(callLog, {force: true});
