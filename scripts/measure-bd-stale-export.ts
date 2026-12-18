#!/usr/bin/env bun
/**
 * Measurement 2 of home-base-5igc3.97.8: what a session SEES when its own
 * request is in the bd store and not in `.beads/issues.jsonl` (the state an
 * outside export renamed last would leave).
 *
 * It needs a lab kept by `bun run live:bd-session --keep` (a life-shaped bd
 * repo with tracker "bd", isolated state and user config). In that lab it
 * starts a NEW synthetic session (capture hook and its apply), files one
 * request with `thread request`, then puts back the export as it was before
 * the request (a temporary file renamed over it, as an outside export does),
 * and records, verbatim:
 *   1. `thread status` (plain);
 *   2. the `[thread]` line, computed in process by `sessionContextLine` (the
 *      function the capture hook calls), and then by the real capture hook on
 *      a second prompt, with whether its apply child rewrote the export;
 *   3. `thread request` with the same title again: does it file a second one?
 *
 *   bun run scripts/measure-bd-stale-export.ts --lab <kept lab path>
 *
 * Writes only inside the lab. Never runs bd outside it.
 */
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';

const HELP = `measure-bd-stale-export --lab <path of a lab kept by \`bun run live:bd-session --keep\`>

Builds the stale-export state (a session's own request in bd, absent from
.beads/issues.jsonl) in that lab and prints what thread status, the [thread] line
and a second thread request do (home-base-5igc3.97.8 measurement 2).`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const labAt = argv.indexOf('--lab');
const LAB = labAt === -1 ? null : (argv[labAt + 1] ?? null);
if (LAB == null || !existsSync(join(LAB, 'repo', '.beads', 'embeddeddolt'))) {
  console.error(`--lab must name a kept live:bd-session lab.\n\n${HELP}`);
  process.exit(2);
}

const {captureRunLogPath} = await import('../src/thread/archive');
const {sessionContextLine} = await import('../src/thread/session-line');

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
const REQUEST_TITLE = `Stale-export request ${CANARY}`;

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

function run(
  cmd: string,
  args: string[],
  input?: string,
): {ms: number; status: number | null; stderr: string; stdout: string} {
  const started = performance.now();
  const proc = spawnSync(cmd, args, {
    cwd: REPO,
    encoding: 'utf8',
    env: CLEAN_ENV,
    input,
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

function sdk(args: string[], input?: string) {
  return run(process.execPath, [CLI, ...args], input);
}

function bdJson(args: string[]): unknown {
  const ran = run(BD_BIN, [...args, '--json']);
  if (ran.status !== 0) {
    throw new Error(
      `bd ${args.join(' ')} exited ${String(ran.status)}: ${ran.stderr}`,
    );
  }
  return JSON.parse(ran.stdout) as unknown;
}

/** The session's REQUESTS with this title (its session bead takes the title too). */
function idsWithTitle(title: string): string[] {
  const listed = bdJson([
    'list',
    '--all',
    '--limit',
    '0',
    '-l',
    `sid:${SID}`,
    '-l',
    'request',
  ]);
  return (listed as {id: string; title: string}[])
    .filter((issue) => issue.title === title)
    .map((issue) => issue.id);
}

function exportHolds(id: string): boolean {
  return readFileSync(EXPORT, 'utf8').includes(`"id":${JSON.stringify(id)}`);
}

function section(title: string, body: string): void {
  console.log(`\n===== ${title} =====\n${body.trimEnd()}`);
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

function prompt(text: string): ReturnType<typeof sdk> {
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
  return sdk(
    ['thread', 'capture', '--explain'],
    JSON.stringify({
      cwd: REPO,
      hook_event_name: 'UserPromptSubmit',
      prompt: text,
      session_id: SID,
      transcript_path: TRANSCRIPT,
    }),
  );
}

/** Put `text` over the export the way an outside export does: temp file, rename. */
function putExportBack(text: string): void {
  const temporary = join(
    REPO,
    '.beads',
    `.issues.jsonl.stale-${String(process.pid)}`,
  );
  writeFileSync(temporary, text);
  renameSync(temporary, EXPORT);
}

console.log(
  `measure-bd-stale-export  lab ${LAB}\nsession ${SID}\ncanary  ${CANARY}`,
);

// A. A new session: its bead in bd and the export.
const first = prompt(`Stale-export lab session. ${CANARY}`);
if (first.status !== 0 || !(await waitForCaptureRecord(0))) {
  console.error(`capture failed: ${first.stderr}`);
  process.exit(1);
}
const before = readFileSync(EXPORT, 'utf8');
section(
  'A. session bead filed',
  `export holds sid:${SID}: ${before.includes(`sid:${SID}`) ? 'yes' : 'NO'}`,
);

// B. The request, in bd and in the export.
const filed = sdk([
  'thread',
  'request',
  REQUEST_TITLE,
  '--short',
  'Stale request',
]);
section(
  `B. thread request (exit ${String(filed.status)}, ${String(filed.ms)} ms)`,
  filed.stdout + filed.stderr,
);
const [requestId, ...extra] = idsWithTitle(REQUEST_TITLE);
if (requestId == null || extra.length > 0) {
  console.error(
    `expected one request, found ${String(extra.length + (requestId == null ? 0 : 1))}`,
  );
  process.exit(1);
}
console.log(
  `request ${requestId}: in the export after filing: ${exportHolds(requestId) ? 'yes' : 'NO'}`,
);

// C. The stale state: the export as it was before the request.
putExportBack(before);
const shown = bdJson(['show', requestId]) as {id: string; status: string}[];
section(
  'C. stale state built',
  `bd show ${requestId}: ${shown[0]?.status ?? '?'}; export holds ${requestId}: ${exportHolds(requestId) ? 'yes' : 'NO'}`,
);

// D1. thread status, plain.
const status = sdk(['thread', 'status']);
section(
  `D1. thread status (exit ${String(status.status)}, ${String(status.ms)} ms)`,
  `${status.stdout}\n--- stderr ---\n${status.stderr}`,
);

// D2. The [thread] line, in process (what the hook computes).
const line = sessionContextLine({cwd: REPO, env: ENV, sessionId: SID});
section('D2. [thread] line (sessionContextLine, in process)', line ?? '(null)');

// D3. The real capture hook on a second prompt.
const recordsBefore = captureRecords();
const second = prompt('Second prompt of the stale-export lab session.');
const childDone = await waitForCaptureRecord(recordsBefore);
section(
  `D3. capture hook on a second prompt (exit ${String(second.status)}; apply child finished: ${childDone ? 'yes' : 'no'})`,
  `${second.stdout}\n--- stderr ---\n${second.stderr}\nexport holds ${requestId} after the apply child: ${exportHolds(requestId) ? 'yes (the child rewrote it)' : 'NO'}`,
);
if (exportHolds(requestId)) putExportBack(before);

// D4. thread request with the same title again.
const again = sdk([
  'thread',
  'request',
  REQUEST_TITLE,
  '--short',
  'Stale request',
]);
const ids = idsWithTitle(REQUEST_TITLE);
section(
  `D4. thread request, same title again (exit ${String(again.status)})`,
  `${again.stdout}${again.stderr}\nbeads with this title in bd now: ${String(ids.length)} (${ids.join(', ')})`,
);
