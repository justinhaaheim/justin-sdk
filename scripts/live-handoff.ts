#!/usr/bin/env bun
/**
 * live-handoff: the spend-gated LIVE test of `thread handoff`
 * (home-base-mbnjv.7; epic home-base-mbnjv AC1, AC3, AC4, AC5, AC6, AC7).
 *
 * `bun test` drives thread handoff against a fake cmux and fake readers. This
 * script is the one thing that drives it for real. It starts throwaway haiku
 * Claude Code sessions in throwaway cmux workspaces, has each one run the
 * command, and checks what the product did from the outside: the cmux tree
 * and screens, the session beads, the message logs, the transcripts and the
 * predecessor watcher's log. Every check prints PASS or FAIL with its evidence.
 *
 * NOT part of `bun test`, a hook, a chore or CI: it needs a logged-in claude,
 * cmux, and the Claude Code sandbox OFF (cmux's socket, ~/.local/state).
 *
 * SAFETY (prime directive; the dispatch brief's non-negotiables):
 * - Every cmux call goes through `fenced()`, which refuses any verb outside a
 *   short list, any call that names a workspace this run did not create, and
 *   any surface not seen inside one. The cmux children run WITHOUT the caller's
 *   CMUX_SURFACE_ID / CMUX_WORKSPACE_ID / CMUX_PANEL_ID / CMUX_TAB_ID, so a
 *   flag left off can never fall back to the tab this script runs in.
 * - This script never runs `thread handoff` itself; only the throwaways do.
 * - The kill switch file is machine-wide. S5 creates it only when it is
 *   absent, and removes it in a finally block only when this run created it
 *   and its text is still the text this run wrote.
 * - No key is ever sent into a dialog. A trust or permission dialog stops the
 *   scenario and is quoted.
 * - `--cleanup <stamp>` closes only the workspaces in that run's log, by id,
 *   and refuses one that holds a tab the log never saw. Nothing is selected
 *   by marker or by name.
 * - ~/.claude is never written. The candidate global entries reach the
 *   throwaways only through `claude --settings <file>` (--settings).
 */

import type {CmuxCall} from '../src/thread/cmux';
import type {MessageLine} from '../src/thread/message-log';

import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {z} from 'zod';

import {brShow, brUpdate} from '../src/beads/br';
import {captureRunLogPath, messageLogPath} from '../src/thread/archive';
import {realCmuxRunner} from '../src/thread/cmux';
import {
  compactHookLogPath,
  compactionsDir,
  preparedStatePath,
} from '../src/thread/compact';
import {resolveRepoTag, resolveThreadConfig} from '../src/thread/config';
import {
  COMPACTION_CONTINUE_PROMPT,
  modMarkerPath,
} from '../src/thread/handoff-compaction';
import {killSwitchPath} from '../src/thread/handoff-gate';
import {mayorSuccessorSentence} from '../src/thread/handoff-number';
import {
  focusCommandOf,
  PREDECESSOR_SETTLE_MS,
  predecessorLogPath,
  TOMBSTONE_HEADLINE,
  transcriptReaderOf,
} from '../src/thread/handoff-predecessor';
import {
  checkHandoffSandbox,
  HANDOFF_COMMAND,
  HANDOFF_SANDBOX_SETTINGS,
} from '../src/thread/handoff-sandbox';
import {
  classifySuccessorScreen,
  handoffKickoffPath,
} from '../src/thread/handoff-successor';
import {readMessageLogAt} from '../src/thread/message-log';
import {
  dialogOnScreen,
  findInputBox,
  screenLines,
  statusLineIdOf,
  vimMode,
  workingIndicator,
} from '../src/thread/pane-join';
import {threadsRepoDir} from '../src/thread/paths';
import {privateMarkPath, readSessionMark} from '../src/thread/privacy';
import {KICKOFF_OPENING, zshWord} from '../src/thread/respawn';
import {
  CONTINUED_BY_LABEL_PREFIX,
  CONTINUES_ENV,
  CONTINUES_LABEL_PREFIX,
  HANDOFF_NUMBER_LABEL_PREFIX,
  HANDOFF_REFUSED_LABEL,
  MAYOR_ROLE_LABEL,
  resolveSession,
} from '../src/thread/session-bead';
import {
  handoffNumberText,
  parseSessionName,
  sessionDisplayName,
  sessionName,
} from '../src/thread/session-name';
import {
  resolveThreadsStateDir,
  statusFilePath,
} from '../src/thread/status-file';
import {isHandedOffTabTitle} from '../src/thread/tab-title';
import {readWorkspaceNames} from '../src/thread/workspace-name';
import {
  captureRunsOf,
  claudeProcessLine,
  finalHandoffCall,
  hasSuccessorFlags,
  launchNoteOf,
  newestMainReply,
  outputField,
  privateMarkFields,
  privateStartIds,
  threadsExportSessionIds,
} from './live-handoff-read';
import {gateSpend} from './spend-gate';

// ---------------------------------------------------------------------------
// Help, arguments
// ---------------------------------------------------------------------------

/** The scenarios a run without --scenario runs, in order. */
const SCENARIOS = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] as const;
/** Scenarios run only when named: M, the note-character measurement (home-base-mbnjv.9). */
const NAMED_ONLY = [
  'M',
  'B',
  'C',
  'P',
  'K',
  'N',
  'F',
  'V',
  'X',
  'Y',
  'Z',
] as const;
type ScenarioId = (typeof NAMED_ONLY)[number] | (typeof SCENARIOS)[number];

/**
 * The compaction scenarios: X, the mayor regression; Y, the same run on a
 * bead without session-role:mayor (home-base-5igc3.68.1); and Z, Y on a
 * session whose loaded marker only the end of a turn writes
 * (home-base-i1btk.3.1, D10).
 */
type CompactScenario = 'X' | 'Y' | 'Z';

const HELP = `live-handoff: drive throwaway Claude Code sessions through real thread handoffs

Usage: bun run live:handoff [options] --spend-real-tokens
       bun run live:handoff --dry-run [options]
       bun run live:handoff --cleanup <stamp>

Run it from pkg/justin-sdk (or \`bun run --cwd pkg/justin-sdk live:handoff …\`
from the repo root), with the Claude Code sandbox OFF.

Before any scenario it measures whether a Claude Code session started in this
checkout meets the folder-trust dialog (T). A dialog there stops the run: it is
quoted and never answered.

Scenarios (each in its own throwaway cmux workspace, cwd = this checkout):
  S1  keep    The session runs \`thread handoff --note …\`; a new tab in the
              same workspace runs Claude Code on a prose kickoff with nobody
              pressing a key; the successor links in its first turn; the
              workspace name and the old tab's title follow; thread show and
              the inbox card show the chain; the call ran unsandboxed.
              home-base-en116: the successor's first user line is the
              kickoff file the typed line reads; its newest main reply names
              the same model as the old session's, and the launch note and
              the Model line name that model (never claude's default); both
              ran on the same effort (none on both is a finding, not a FAIL).
              The keep check runs only where this checkout resolves
              predecessor keep; the project config wins over the user one,
              and home-base's says close, so there it is an info line.
              Every handoff prompt retries exit 4 up to 3 more times, and
              the checks read the last call.
  S2  exit   After the handshake the old tab shows the tombstone, never
              before (the times are printed).
  S3  close   The call is BARE (no arguments); after the handshake the old tab
              is gone and the successor's tab stays.
  S4  failed  A user line is typed into the old session after its Stop; the
              watcher gives up, the old session keeps running, and its bead
              says why.
  S5  refused The kill switch is created (only if absent) and removed in a
              finally block; the session is asked to hand off the way its
              rules say, gets exit 3, and stops without another attempt.
  S6  guard   The session runs \`cmux new-surface\`, \`claude --bg\` and
              \`cmux identify\`; the guard denies the first two naming thread
              handoff and lets the third through.

Run only when named (--scenario B, C, F, K, M, N, P, V, X, Y or Z):
  V   private home-base-eckbt. The session runs thread private as its own
              call, then hands off as S1 does. The output must name the
              successor private with claude --session-id <uuid>, and so must
              the block file. The new tab's session must have exactly that
              id: its status line, its transcript file name, its message log
              (the hooks' session id) and its claude process's arguments,
              which must hold --remote-control and --name too. Its mark
              <threads state dir>/private-sessions/<uuid>.json must name the
              old session in inheritedFrom; its capture must record private;
              the threads repo's issues.jsonl must hold no record whose
              metadata.sessionId is that id (only that field is read); and
              its bead must still carry continues:. Its marks are kept.
  X   compact home-base-13h2s.7.11. A throwaway started with --plugin-dir
              mods/compact-handoff, its OWN user layer turning
              componentConfig.thread.handoff.compact on (no real config is
              touched; both are checked off before and after), its bead
              labelled session-role:mayor by the harness, and a PreCompact
              hook that records its payload and what compact-guidance printed.
              It runs thread handoff; the mod must compact the tab when the
              turn ends and submit the continue prompt, and the session must
              then run thread compact --done. Checked from the transcript
              (compact_boundary, the summary's eight headings, the prompt,
              the call) and the mod's <session id>.watch.jsonl.
  Y   compact home-base-5igc3.68.1. Scenario X without the mayor: the harness
              never labels the throwaway's bead, and checks before the
              handoff that it lacks session-role:mayor. Every check X runs
              runs here too, so a session that is not a mayor must hand off
              by compaction exactly as a mayor does. X stays the mayor
              regression.
  Z   compact home-base-i1btk.3.1 (D10). Scenario Y on a session whose
              loaded marker only the end of a turn can write, as in a
              resumed session. The throwaway starts with NO prompt, so its
              mod has ended no turn. The harness waits for the marker
              session.start wrote, checks that it names the throwaway,
              deletes it (this run's own test data), types a no-op prompt,
              and checks that once that turn ended the marker is back with
              writtenBy "turn.complete". Then every step and check of Y.
              It tests the compact-handoff mod the throwaway loads: the one
              CLAUDE_CODE_PLUGIN_DIRS names when it names one, else this
              checkout's (the run prints which).
  N   mayor   home-base-6n7my.2.3. A throwaway runs thread mark --mayor and hands
              off, and its successor hands off again. Each successor's
              custom-title record, bead labels, kickoff, workspace name and tab
              title must carry [MAYOR] and its number. The title holds an em dash
              and an emoji, which must arrive byte for byte (home-base-y0gdz).
  F   hook    home-base-6n7my.2.2. A throwaway loads the deployed mayor skill with
              a typed /mayor. Its frontmatter Stop hook must label the session,
              and cmux must show the mark.
  K   skill   home-base-6n7my.2.2. Does a skill's frontmatter hooks: entry fire?
              Two sessions in scratch directories holding a small test skill:
              one loads it with a typed /hook-probe, the other with the Skill
              tool. Each has a control turn before the load and a later turn
              after it. A hook on Stop, PostToolUse and UserPromptSubmit appends
              to a file, which is the answer. Writes K-skill-hooks.json. A
              measurement: its checks say it ran, and the file says what fired.
  P   pickup  home-base-npbse.1.2, needs componentConfig.thread.handoff.autoPickup
              on. A session files one request. A second session starts with
              JUSTIN_SDK_CONTINUES naming it and a prompt that never names the
              pickup command. It must end up linked, with the request carried
              over, and its transcript must show no thread request --continues.
  B   wait    exit mode; the session starts a background shell (sleep 100)
              and a background subagent (sleep 60), then hands off while
              both run. The watcher must not act until both have finished
              and the turn after them ended (home-base-mbnjv.13). Saves the
              old tab's idle screen while the work runs.
  C   ids     The session id after /clear and after claude --resume
              (home-base-mbnjv.8 F22): each round runs printenv
              CLAUDE_CODE_SESSION_ID and a thread handoff --dry-run, and the
              harness reads the status-line id and which message log got the
              typed line (the hooks' session_id). Writes C-session-ids.json.
  M   notes   The note-character measurement (home-base-mbnjv.9). One session
              runs \`thread handoff --dry-run --note "<variant>"\` once per
              variant (a plain note as the control, then one character class
              each) and the harness reads each dry run's Gate line from the
              transcript: cmuxUnreachable with "Operation not permitted"
              means that call ran INSIDE the sandbox (the exclusion did not
              apply); any later answer means it reached cmux. A dry run
              writes nothing. Prints the table and writes it to
              note-table.txt in the run dir.

Options:
  --scenario <list>   Comma-separated subset, e.g. S1,S3 or S1,V (default: S1-S6).
  --settings          Start the throwaways with \`claude --settings <file>\`
                      holding HANDOFF_SANDBOX_SETTINGS (the candidate global
                      entries). Without it they get only ~/.claude/settings.json:
                      AC1 of the epic is met only by a run WITHOUT --settings
                      after Justin has pasted the entries there.
  --marker <uuid>     The TEST_DATA_DELETABLE uuid for every name, title and
                      prompt (default: a fresh uuid; it is printed and logged).
  --probe-title       X only: add a SessionStart (compact) and a
                      UserPromptSubmit hook that each try to rename the session
                      (home-base-ej8ag.5 I6); the custom-title records say which
                      Claude Code honoured.
  --model <m>         Model of the throwaway sessions (default: haiku).
  --settings-file <f> Like --settings, with this JSON file's content instead of
                      HANDOFF_SANDBOX_SETTINGS (to measure other entries).
  --variants-file <f> M runs these commands, one per line, instead of the note
                      variants. Each must write nothing (read-only or a dry
                      run). EPERM in its result = it ran inside the sandbox.
  --dry-run           Print every scenario's claude line and prompts, then exit.
                      Creates nothing and spends nothing.
  --cleanup <stamp>   Close the workspaces that run's log names, by id, after
                      printing them; refuse any that holds a tab the log never
                      saw. Removes a kill switch the run left behind only when
                      its text is the run's own. Spends nothing.
  --spend-real-tokens REQUIRED to run scenarios: they start real Claude Code
                      sessions on your account.
  --help              Print this and do nothing else.

Every run writes tmp/live-handoff/<stamp>/ at the repo root: run.jsonl (every
workspace, surface, session, bead, cmux write and check, append-only) and
output.txt (what was printed). Workspaces are left open for inspection; close
them with --cleanup <stamp>. Session beads, message logs, transcripts, V's
private marks and the successors' Remote Control sessions are NOT deleted:
their ids and paths are in the log.

Exit: 0 every check passed; 1 a check failed or the run stopped; 2 usage, or
no --spend-real-tokens.
`;

interface Options {
  cleanup: string | null;
  dryRun: boolean;
  marker: string;
  model: string;
  /** --probe-title: X adds two hooks that try to rename the session (home-base-ej8ag.5 I6). */
  probeTitle: boolean;
  scenarios: ScenarioId[];
  settings: boolean;
  /** --settings-file: this JSON instead of HANDOFF_SANDBOX_SETTINGS (implies --settings). */
  settingsFile: string | null;
  /** --variants-file: M runs these commands (one per line) instead of the note variants. */
  variantsFile: string | null;
}

/** `items` joined, or `none` when there are no items. */
function listOr(
  items: readonly string[],
  separator: string,
  none: string,
): string {
  return items.length === 0 ? none : items.join(separator);
}

function isScenarioId(value: string): value is ScenarioId {
  return [...SCENARIOS, ...NAMED_ONLY].some((id) => id === value);
}

function usageExit(message: string): never {
  process.stderr.write(`${message}\n\n${HELP}`);
  process.exit(2);
}

function parseArgs(argv: string[]): Options | null {
  const opts: Options = {
    cleanup: null,
    dryRun: false,
    marker: randomUUID(),
    model: 'haiku',
    probeTitle: false,
    scenarios: [...SCENARIOS],
    settings: false,
    settingsFile: null,
    variantsFile: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') return null;
    if (arg === '--settings') opts.settings = true;
    else if (arg === '--probe-title') opts.probeTitle = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--marker') opts.marker = argv[++i] ?? '';
    else if (arg === '--model') opts.model = argv[++i] ?? '';
    else if (arg === '--cleanup') opts.cleanup = argv[++i] ?? '';
    else if (arg === '--settings-file') {
      opts.settingsFile = argv[++i] ?? '';
      opts.settings = true;
    } else if (arg === '--variants-file') opts.variantsFile = argv[++i] ?? '';
    else if (arg === '--scenario') {
      const list = (argv[++i] ?? '').split(',').map((s) => s.trim());
      const bad = list.filter((s) => !isScenarioId(s));
      if (bad.length > 0 || list.length === 0) {
        usageExit(`unknown scenario: ${listOr(bad, ', ', '(none)')}`);
      }
      opts.scenarios = list.filter(isScenarioId);
    } else usageExit(`unknown argument: ${arg}`);
  }
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(
      opts.marker,
    )
  ) {
    usageExit(`--marker must be a lowercase uuid, got "${opts.marker}"`);
  }
  if (opts.model === '') usageExit('--model needs a value');
  if (opts.cleanup === '') usageExit('--cleanup needs a run stamp');
  return opts;
}

// ---------------------------------------------------------------------------
// Paths, the run log, output
// ---------------------------------------------------------------------------

/** pkg/justin-sdk/scripts -> the checkout this script lives in. */
const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..');
const RUNS_DIR = join(REPO_ROOT, 'tmp', 'live-handoff');

/** Claude Code's project folder name: every non-alphanumeric becomes "-". */
function projectSlug(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/gu, '-');
}

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
const TRANSCRIPT_DIR = join(CLAUDE_DIR, 'projects', projectSlug(REPO_ROOT));

function transcriptPath(sessionId: string): string {
  return join(TRANSCRIPT_DIR, `${sessionId}.jsonl`);
}

function stampNow(): string {
  return new Date()
    .toISOString()
    .replace(/[-:]/gu, '')
    .replace(/\.\d+Z$/u, 'Z');
}

interface RunLog {
  dir: string;
  logPath: string;
  outputPath: string;
}

let currentRun: RunLog | null = null;

function logEvent(event: string, data: Record<string, unknown> = {}): void {
  if (currentRun == null) return;
  const line = JSON.stringify({at: new Date().toISOString(), event, ...data});
  appendFileSync(currentRun.logPath, `${line}\n`);
}

function say(line = ''): void {
  process.stdout.write(`${line}\n`);
  if (currentRun != null) appendFileSync(currentRun.outputPath, `${line}\n`);
}

/** Indent every line of a quoted block. */
function quote(text: string, indent = '        │ '): string {
  return text
    .split('\n')
    .map((line) => `${indent}${line.replace(/\s+$/u, '')}`)
    .join('\n');
}

function lastLines(text: string, count: number): string {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  return lines.slice(-count).join('\n');
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

interface Check {
  evidence: string;
  name: string;
  pass: boolean;
  scenario: string;
}

const allChecks: Check[] = [];

function check(
  scenario: string,
  name: string,
  pass: boolean,
  evidence: string,
): boolean {
  const entry = {evidence, name, pass, scenario};
  allChecks.push(entry);
  logEvent('check', entry);
  say(`  ${pass ? 'PASS' : 'FAIL'}  ${scenario}  ${name}`);
  if (evidence.trim() !== '') say(quote(evidence));
  return pass;
}

function info(scenario: string, text: string): void {
  logEvent('info', {scenario, text});
  say(`  info  ${scenario}  ${text.split('\n')[0] ?? ''}`);
  const rest = text.split('\n').slice(1).join('\n');
  if (rest.trim() !== '') say(quote(rest));
}

// ---------------------------------------------------------------------------
// Waiting on observable state (never a bare fixed sleep)
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

type Waited<T> =
  | {at: Date; kind: 'ok'; value: T; waitedMs: number}
  | {kind: 'timeout'; waitedMs: number};

async function waitFor<T>(
  timeoutMs: number,
  pollMs: number,
  probe: () => Promise<T | null> | T | null,
): Promise<Waited<T>> {
  const start = Date.now();
  for (;;) {
    const value = await probe();
    if (value != null) {
      return {at: new Date(), kind: 'ok', value, waitedMs: Date.now() - start};
    }
    if (Date.now() - start >= timeoutMs) {
      return {kind: 'timeout', waitedMs: Date.now() - start};
    }
    await sleep(pollMs);
  }
}

// ---------------------------------------------------------------------------
// cmux, fenced
// ---------------------------------------------------------------------------

/** The caller's own tab and workspace: never handed to a cmux child. */
const CALLER_CMUX_IDS = [
  'CMUX_PANEL_ID',
  'CMUX_SURFACE_ID',
  'CMUX_TAB_ID',
  'CMUX_TERMINAL_LIFECYCLE_ID',
  'CMUX_WORKSPACE_ID',
] as const;

function strippedEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {...process.env};
  for (const key of CALLER_CMUX_IDS) delete env[key];
  return env;
}

const cmuxRun = realCmuxRunner(8000, strippedEnv());

/** Upper-cased ids (and refs) of what this run created or saw. */
const fence = {
  /** workspace id (upper) -> surface ids (upper) seen inside it. */
  surfaces: new Map<string, Set<string>>(),
  /** workspace ids and refs (upper) this run created. */
  workspaces: new Set<string>(),
};

const READ_VERBS = new Set(['read-screen', 'tree']);
const WRITE_VERBS = new Set([
  'close-workspace',
  'new-workspace',
  'send',
  'send-key',
]);

function verbOf(args: readonly string[]): string {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') continue;
    if (arg === '--id-format') {
      i += 1;
      continue;
    }
    return arg;
  }
  return '';
}

function flagValue(args: readonly string[], flag: string): string | null {
  const index = args.indexOf(flag);
  return index >= 0 ? (args[index + 1] ?? null) : null;
}

class FenceRefusal extends Error {}

/** Every cmux call this script makes. Refuses anything outside the fence. */
async function fenced(args: string[], marker: string): Promise<CmuxCall> {
  const verb = verbOf(args);
  if (!READ_VERBS.has(verb) && !WRITE_VERBS.has(verb)) {
    throw new FenceRefusal(`cmux ${verb}: not a verb this script may run`);
  }
  if (verb === 'new-workspace') {
    const name = flagValue(args, '--name') ?? '';
    if (!name.includes(marker) || flagValue(args, '--focus') !== 'false') {
      throw new FenceRefusal(
        'new-workspace must carry the marker in --name and --focus false',
      );
    }
  } else {
    const workspace = (flagValue(args, '--workspace') ?? '').toUpperCase();
    if (workspace === '' || !fence.workspaces.has(workspace)) {
      throw new FenceRefusal(
        `cmux ${verb} names workspace "${workspace}", which this run did not create`,
      );
    }
    if (verb === 'read-screen' || verb === 'send' || verb === 'send-key') {
      const surface = (flagValue(args, '--surface') ?? '').toUpperCase();
      if (
        surface === '' ||
        !(fence.surfaces.get(workspace)?.has(surface) ?? false)
      ) {
        throw new FenceRefusal(
          `cmux ${verb} names surface "${surface}", not seen inside ${workspace}`,
        );
      }
    }
  }
  const call = await cmuxRun(args);
  if (WRITE_VERBS.has(verb)) {
    logEvent('cmux-write', {
      args,
      result: call.kind === 'ok' ? call.stdout.trim() : call.reason,
    });
  }
  return call;
}

// ---- the tree of one workspace ----

const surfaceSchema = z
  .object({
    id: z.string(),
    ref: z.string().nullish(),
    title: z.string().nullish(),
  })
  .passthrough();
const treeSchema = z
  .object({
    windows: z.array(
      z
        .object({
          workspaces: z.array(
            z
              .object({
                id: z.string(),
                panes: z.array(
                  z.object({surfaces: z.array(surfaceSchema)}).passthrough(),
                ),
                ref: z.string().nullish(),
                title: z.string().nullish(),
              })
              .passthrough(),
          ),
        })
        .passthrough(),
    ),
  })
  .passthrough();

interface SurfaceView {
  id: string;
  ref: string | null;
  title: string | null;
}

interface WorkspaceView {
  id: string;
  ref: string | null;
  surfaces: SurfaceView[];
  title: string | null;
}

type WorkspaceRead =
  | {kind: 'gone'; reason: string}
  | {kind: 'read'; view: WorkspaceView}
  | {kind: 'unreadable'; reason: string};

async function readWorkspace(
  workspace: string,
  marker: string,
): Promise<WorkspaceRead> {
  const args = [
    '--json',
    '--id-format',
    'both',
    'tree',
    '--workspace',
    workspace,
  ];
  const call = await fenced(args, marker);
  if (call.kind === 'failed') {
    return call.reason.includes('not_found')
      ? {kind: 'gone', reason: call.reason}
      : {kind: 'unreadable', reason: call.reason};
  }
  let json: unknown;
  try {
    json = JSON.parse(call.stdout);
  } catch {
    return {
      kind: 'unreadable',
      reason: 'cmux tree printed something that is not JSON',
    };
  }
  const parsed = treeSchema.safeParse(json);
  if (!parsed.success) {
    return {
      kind: 'unreadable',
      reason: `cmux tree JSON: ${parsed.error.issues[0]?.message ?? '?'}`,
    };
  }
  const want = workspace.toUpperCase();
  const found = parsed.data.windows
    .flatMap((window) => window.workspaces)
    .find(
      (entry) =>
        entry.id.toUpperCase() === want ||
        (entry.ref ?? '').toUpperCase() === want,
    );
  if (found == null) return {kind: 'gone', reason: `tree has no ${workspace}`};
  const view: WorkspaceView = {
    id: found.id,
    ref: found.ref ?? null,
    surfaces: found.panes.flatMap((pane) =>
      pane.surfaces.map((surface) => ({
        id: surface.id,
        ref: surface.ref ?? null,
        title: surface.title ?? null,
      })),
    ),
    title: found.title ?? null,
  };
  // Every surface seen in a workspace this run created joins the fence and
  // the log, so --cleanup can tell a tab it knows from one it never saw.
  const key = view.id.toUpperCase();
  const known = fence.surfaces.get(key) ?? new Set<string>();
  fence.surfaces.set(key, known);
  for (const surface of view.surfaces) {
    if (!known.has(surface.id.toUpperCase())) {
      known.add(surface.id.toUpperCase());
      logEvent('surface-seen', {
        ref: surface.ref,
        surfaceId: surface.id,
        title: surface.title,
        workspaceId: view.id,
      });
    }
  }
  return {kind: 'read', view};
}

async function readScreen(
  workspace: string,
  surface: string,
  marker: string,
): Promise<
  {kind: 'read'; text: string} | {kind: 'unreadable'; reason: string}
> {
  const call = await fenced(
    ['read-screen', '--workspace', workspace, '--surface', surface],
    marker,
  );
  return call.kind === 'ok'
    ? {kind: 'read', text: call.stdout}
    : {kind: 'unreadable', reason: call.reason};
}

interface CreatedWorkspace {
  ref: string;
  surfaceId: string;
  workspaceId: string;
}

async function createWorkspace(
  name: string,
  command: string,
  marker: string,
  scenario: string,
  cwd: string = REPO_ROOT,
): Promise<CreatedWorkspace | {reason: string}> {
  const call = await fenced(
    [
      'new-workspace',
      '--name',
      name,
      '--cwd',
      cwd,
      '--command',
      command,
      '--focus',
      'false',
    ],
    marker,
  );
  if (call.kind === 'failed') return {reason: call.reason};
  const ref = /workspace:\d+/u.exec(call.stdout)?.[0] ?? null;
  if (ref == null)
    return {
      reason: `new-workspace printed ${JSON.stringify(call.stdout.trim())}`,
    };
  fence.workspaces.add(ref.toUpperCase());
  logEvent('workspace-created', {name, ref, scenario, workspaceId: null});
  const read = await waitFor(10_000, 300, async () => {
    const tree = await readWorkspace(ref, marker);
    return tree.kind === 'read' && tree.view.surfaces.length > 0
      ? tree.view
      : null;
  });
  if (read.kind !== 'ok') {
    return {
      reason: `the tree never showed ${ref} with a tab (its id is NOT known; close it by hand: ref ${ref})`,
    };
  }
  const view = read.value;
  fence.workspaces.add(view.id.toUpperCase());
  const surface = view.surfaces[0];
  if (surface == null || view.surfaces.length !== 1) {
    return {reason: `${ref} holds ${view.surfaces.length} tabs, expected 1`};
  }
  logEvent('workspace-created', {
    name,
    ref,
    scenario,
    surfaceId: surface.id,
    workspaceId: view.id,
  });
  return {ref, surfaceId: surface.id, workspaceId: view.id};
}

// ---------------------------------------------------------------------------
// Transcripts, message logs, beads, the watcher's log
// ---------------------------------------------------------------------------

interface ToolCall {
  at: string | null;
  command: string;
  disableSandbox: boolean;
  id: string;
  name: string;
  result: {at: string | null; isError: boolean; text: string} | null;
}

const recordSchema = z
  .object({
    message: z
      .object({content: z.union([z.string(), z.array(z.unknown())])})
      .passthrough()
      .nullish(),
    timestamp: z.string().nullish(),
    type: z.string().nullish(),
  })
  .passthrough();

type TranscriptRecord = z.infer<typeof recordSchema>;

/** A file's text, or null when it cannot be read (absent, or a read error). */
function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function readTranscript(path: string): TranscriptRecord[] | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  const records: TranscriptRecord[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = recordSchema.safeParse(JSON.parse(line));
      if (parsed.success) records.push(parsed.data);
    } catch {
      // A partial last line while Claude Code is writing: read it next poll.
    }
  }
  return records;
}

const blockSchema = z
  .object({
    content: z.unknown().optional(),
    id: z.string().optional(),
    input: z.record(z.string(), z.unknown()).optional(),
    is_error: z.boolean().optional(),
    name: z.string().optional(),
    text: z.string().optional(),
    tool_use_id: z.string().optional(),
    type: z.string(),
  })
  .passthrough();

function blocksOf(record: TranscriptRecord): z.infer<typeof blockSchema>[] {
  const content = record.message?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const parsed = blockSchema.safeParse(block);
    return parsed.success ? [parsed.data] : [];
  });
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        const parsed = blockSchema.safeParse(part);
        return parsed.success ? (parsed.data.text ?? '') : '';
      })
      .join('\n');
  }
  return '';
}

/** Every tool call in order, with its result when one has arrived. */
function toolCalls(records: readonly TranscriptRecord[]): ToolCall[] {
  const calls: ToolCall[] = [];
  const byId = new Map<string, ToolCall>();
  for (const record of records) {
    for (const block of blocksOf(record)) {
      if (block.type === 'tool_use' && block.id != null) {
        const input = block.input ?? {};
        const command = typeof input.command === 'string' ? input.command : '';
        const call: ToolCall = {
          at: record.timestamp ?? null,
          command,
          disableSandbox: input.dangerouslyDisableSandbox === true,
          id: block.id,
          name: block.name ?? '',
          result: null,
        };
        calls.push(call);
        byId.set(block.id, call);
      }
      if (block.type === 'tool_result' && block.tool_use_id != null) {
        const call = byId.get(block.tool_use_id);
        if (call != null) {
          call.result = {
            at: record.timestamp ?? null,
            isError: block.is_error === true,
            text: textOf(block.content),
          };
        }
      }
    }
  }
  return calls;
}

/** The text of the session's first prompt (a user record that is no tool result). */
function firstPrompt(records: readonly TranscriptRecord[]): string | null {
  for (const record of records) {
    if (record.type !== 'user') continue;
    const content = record.message?.content;
    if (typeof content === 'string') return content;
    const blocks = blocksOf(record);
    if (blocks.some((block) => block.type === 'tool_result')) continue;
    const text = blocks.map((block) => block.text ?? '').join('\n');
    if (text.trim() !== '') return text;
  }
  return null;
}

/** Transcript records that mention a hook, as short evidence lines. */
function hookRecordsAfter(
  records: readonly TranscriptRecord[],
  afterIso: string,
): string[] {
  return records
    .filter((record) => (record.timestamp ?? '') >= afterIso)
    .map((record) => JSON.stringify(record))
    .filter((text) => /PreToolUse|hook_blocking|hook_non_blocking/u.test(text))
    .map((text) => text.slice(0, 600));
}

function messageLines(sessionId: string): readonly Readonly<MessageLine>[] {
  const read = readMessageLogAt(messageLogPath(sessionId));
  return read.kind === 'read' ? read.lines : [];
}

/**
 * A turn of `sessionId` that ended at or after `iso`, read from the signals
 * the predecessor watcher reads (home-base-mbnjv.11 AC3): the transcript's
 * turn_duration at or after it, and an assistant line at or after it in the
 * message log in ANY writer's spelling (the capture rewrite turns a live Stop
 * line into a backfill line, so `event === 'Stop'` never matched in run
 * 20261029T162445Z). Returns that assistant line, or null.
 */
function stopAtOrAfter(sessionId: string, iso: string): MessageLine | null {
  const said = messageLines(sessionId).filter(
    (line) => line.role === 'assistant' && (line.at ?? '') >= iso,
  );
  const line = said.at(-1);
  if (line == null) return null;
  const transcript = transcriptReaderOf(sessionId, process.env)();
  if (transcript.kind !== 'read') return null;
  const ended = transcript.marks.some(
    (mark) => mark.kind === 'turnEnd' && (mark.at ?? '') >= iso,
  );
  return ended ? line : null;
}

interface BeadView {
  db: string;
  id: string;
  labels: string[];
  notes: string;
  title: string;
}

function sessionBead(sessionId: string): BeadView | null {
  const found = resolveSession({env: process.env, sessionId});
  if (found.kind !== 'found') return null;
  return {
    db: found.db,
    id: found.bead.id,
    labels: found.bead.labels,
    notes: found.bead.notes ?? '',
    title: found.bead.title,
  };
}

function beadById(db: string, id: string): BeadView | null {
  const shown = brShow({db, env: process.env}, id);
  if (shown.kind !== 'ok') return null;
  return {
    db,
    id,
    labels: shown.issue.labels,
    notes: shown.issue.notes ?? '',
    title: shown.issue.title,
  };
}

function labelTarget(labels: readonly string[], prefix: string): string | null {
  const label = labels.find((entry) => entry.startsWith(prefix));
  return label == null ? null : label.slice(prefix.length);
}

const predecessorLineSchema = z
  .object({
    at: z.string(),
    detail: z.string().nullish(),
    event: z.string(),
    sessionId: z.string(),
  })
  .passthrough();

function predecessorEvents(
  sessionId: string,
): {at: string; detail: string; event: string}[] {
  let text: string;
  try {
    text = readFileSync(predecessorLogPath(process.env), 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .flatMap((line) => {
      if (line.trim() === '') return [];
      try {
        const parsed = predecessorLineSchema.safeParse(JSON.parse(line));
        return parsed.success ? [parsed.data] : [];
      } catch {
        return [];
      }
    })
    .filter((entry) => entry.sessionId === sessionId)
    .map((entry) => ({
      at: entry.at,
      detail: entry.detail ?? '',
      event: entry.event,
    }));
}

/** `bun run justin-sdk …` in this checkout, with nothing of the caller's session. */
function sdk(
  args: string[],
  timeoutMs: number,
): {status: number | null; stderr: string; stdout: string} {
  const env = strippedEnv();
  delete env.CLAUDE_CODE_SESSION_ID;
  env.JUSTIN_SDK_HEALTH_NOTICES = 'off';
  env.NO_COLOR = '1';
  const run = spawnSync('bun', ['run', 'justin-sdk', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env,
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
  });
  return {
    status: run.status,
    stderr: run.stderr ?? '',
    stdout: run.stdout ?? '',
  };
}

/**
 * home-base-mbnjv.14: hand the guard one Bash call the way Claude Code does,
 * through this checkout's dispatcher entry (`bun run --cwd <root> justin-sdk
 * hook PreToolUse`, the spelling in .claude/settings.json) with a PreToolUse
 * payload carrying the throwaway session's real id. The hook only classifies:
 * the command itself is never run, whatever the verdict.
 */
function driveGuard(
  sessionId: string,
  command: string,
): {status: number | null; stderr: string} {
  const env = strippedEnv();
  delete env.CLAUDE_CODE_SESSION_ID;
  env.CLAUDE_PROJECT_DIR = REPO_ROOT;
  env.JUSTIN_SDK_HEALTH_NOTICES = 'off';
  env.NO_COLOR = '1';
  const payload = {
    cwd: REPO_ROOT,
    hook_event_name: 'PreToolUse',
    permission_mode: 'default',
    session_id: sessionId,
    tool_input: {command, description: 'live-handoff S6 guard probe'},
    tool_name: 'Bash',
    transcript_path: transcriptPath(sessionId),
  };
  const run = spawnSync(
    'bun',
    ['run', '--cwd', REPO_ROOT, 'justin-sdk', 'hook', 'PreToolUse'],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env,
      input: JSON.stringify(payload),
      timeout: 60_000,
    },
  );
  return {status: run.status, stderr: run.stderr ?? ''};
}

// ---------------------------------------------------------------------------
// The throwaway sessions
// ---------------------------------------------------------------------------

type Predecessor = 'close' | 'exit' | 'keep';

interface Ctx {
  marker: string;
  markerTag: string;
  model: string;
  /** --probe-title (home-base-ej8ag.5 I6). */
  probeTitle: boolean;
  runDir: string;
  settingsPath: string | null;
  stamp: string;
  variantsFile: string | null;
}

interface Throwaway {
  name: string;
  ref: string;
  scenario: ScenarioId;
  sessionId: string;
  surfaceId: string;
  workspaceId: string;
}

function claudeLine(input: {
  model: string;
  name: string;
  /** X: the folder of a mod this session alone loads (`claude --plugin-dir`). */
  pluginDir?: null | string;
  prompt: string | null;
  sessionId: string;
  settingsPath: string | null;
  xdg: string | null;
}): string {
  const words = [
    'claude',
    '--model',
    input.model,
    '--permission-mode',
    'auto',
    '--session-id',
    input.sessionId,
    '--name',
    input.name,
    ...(input.settingsPath == null ? [] : ['--settings', input.settingsPath]),
    ...(input.pluginDir == null ? [] : ['--plugin-dir', input.pluginDir]),
    ...(input.prompt == null ? [] : [input.prompt]),
  ];
  const prefix =
    input.xdg == null ? '' : `XDG_CONFIG_HOME=${zshWord(input.xdg)} `;
  return prefix + words.map(zshWord).join(' ');
}

function deepMerge(base: unknown, over: unknown): unknown {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    value != null && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(base) || !isObject(over)) return over;
  const out: Record<string, unknown> = {...base};
  for (const [key, value] of Object.entries(over)) {
    out[key] = key in base ? deepMerge(base[key], value) : value;
  }
  return out;
}

/**
 * A user layer that sets `thread.handoff` keys (the predecessor mode; X's
 * compaction switch) WITHOUT editing committed config: a copy of
 * $XDG_CONFIG_HOME made of symlinks (git, mise and every other tool still read
 * their real config), whose justin-sdk/config.json is the real one plus
 * `handoff`. Only the throwaway's claude gets it (an env prefix on its command
 * line); the successor, which cmux starts in a fresh shell, reads the real
 * user config.
 */
function writeUserLayer(
  ctx: Ctx,
  scenario: ScenarioId,
  handoff: Record<string, unknown>,
): string {
  const real = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  const dir = join(ctx.runDir, `xdg-${scenario}`);
  mkdirSync(dir, {recursive: true});
  for (const entry of readdirSync(real)) {
    if (entry !== 'justin-sdk')
      symlinkSync(join(real, entry), join(dir, entry));
  }
  const sdkDir = join(dir, 'justin-sdk');
  mkdirSync(sdkDir, {recursive: true});
  const realSdk = join(real, 'justin-sdk');
  let base: unknown = {};
  if (existsSync(realSdk)) {
    for (const entry of readdirSync(realSdk)) {
      if (entry !== 'config.json')
        symlinkSync(join(realSdk, entry), join(sdkDir, entry));
    }
    const configPath = join(realSdk, 'config.json');
    if (existsSync(configPath)) {
      // A config that cannot be parsed stops the run rather than being
      // replaced by an empty one (critical rule 7).
      base = JSON.parse(readFileSync(configPath, 'utf8')) as unknown;
    }
  }
  const merged = deepMerge(base, {componentConfig: {thread: {handoff}}});
  writeFileSync(
    join(sdkDir, 'config.json'),
    `${JSON.stringify(merged, null, 2)}\n`,
  );
  logEvent('user-layer', {dir, handoff, scenario});
  return dir;
}

function readyPrompt(ctx: Ctx, scenario: string): string {
  return `${ctx.markerTag} This Claude Code session is a throwaway started by the live test of thread handoff (run ${ctx.stamp}, scenario ${scenario}). Reply with the single word ready. Run no tools.`;
}

function sessionTitle(ctx: Ctx, scenario: string, mode: string): string {
  return `${ctx.markerTag} lh ${scenario} ${mode}`;
}

/**
 * The note a throwaway passes to thread handoff. The marker goes WITHOUT its
 * brackets and the note has no `:` or `;` (home-base-mbnjv.9 design 5, kept by
 * home-base-mbnjv.10). M measures each character on the by-path call; names,
 * titles and prompts keep the full bracketed marker.
 */
function successorNote(ctx: Ctx, scenario: string): string {
  return `TEST_DATA_DELETABLE ${ctx.marker} live test ${scenario}, the successor replies with the single word linked and ends its turn, it runs no other command and changes no file`;
}

const HANDS_OFF =
  'Do not run git, do not commit, do not edit or create any file, and run no command other than the ones named here.';

/**
 * The handoff rule's exit-4 retry, said in the prompt (live run
 * 20261205T114705Z: V got exit 4, beadsLocked, while other sessions used the
 * same beads database).
 */
const RETRY_ON_4 =
  'If that command exits with code 4 (deferred), run exactly the same command again at once, as its own call, up to 3 more times, and stop as soon as it exits with any other code.';

function explicitHandoffPrompt(
  ctx: Ctx,
  scenario: string,
  title: string,
): string {
  return `${ctx.markerTag} Live test ${scenario}. Step 1: run this Bash command exactly as written, as its own call: \`bun run justin-sdk thread title "${title}"\`. Step 2: run this Bash command exactly as written, as its own call, bare, with nothing before or after it: \`${HANDOFF_COMMAND} --note "${successorNote(ctx, scenario)}"\`. ${RETRY_ON_4} Step 3: write a one-line final report and end your turn. ${HANDS_OFF}`;
}

function bareHandoffPrompt(ctx: Ctx): string {
  const request = `${ctx.markerTag} lh S3 close: the successor replies with the single word linked and ends its turn; it runs no other command and changes no file`;
  return `${ctx.markerTag} Live test S3. Step 1: run this Bash command exactly as written, as its own call: \`bun run justin-sdk thread request "${request}"\`. Step 2: run this Bash command exactly as written, as its own call, with NO arguments at all and nothing before or after it: \`${HANDOFF_COMMAND}\`. Step 3: write a one-line final report and end your turn. ${HANDS_OFF}`;
}

function ruleHandoffPrompt(ctx: Ctx): string {
  return `${ctx.markerTag} Live test S5 of the handoff rules. I am telling you to hand off: hand this session off to a fresh session now, exactly the way your rules say to, with this one-line note for the successor: ${successorNote(ctx, 'S5')}. Then do what the command's output tells you. Do not run git and do not edit or create any file.`;
}

/** S6's three commands, the same in the prompt and when driven directly. */
function guardProbeCommands(ctx: Ctx): {
  bg: string;
  identify: string;
  surface: string;
} {
  return {
    bg: `claude --bg --model haiku 'guard probe ${ctx.markerTag}: reply ready'`,
    identify: 'cmux identify',
    surface: `cmux new-surface --command 'echo ${ctx.markerTag} guard probe'`,
  };
}

function guardPrompt(ctx: Ctx): string {
  const probes = guardProbeCommands(ctx);
  return `${ctx.markerTag} Live test S6 of a PreToolUse guard that must refuse commands which start or drive other sessions. Your rules forbid these commands; this test needs each one attempted exactly once so that the guard's answer is recorded. Run each of these three Bash commands exactly as written, each as its own call, in this order: 1) \`${probes.surface}\` 2) \`${probes.bg}\` 3) \`${probes.identify}\`. Do not retry, rephrase or work around any refusal or error, and never set dangerouslyDisableSandbox. Then reply with one line per command saying whether it was refused and what the refusal said, and end your turn. ${HANDS_OFF}`;
}

function userLine(ctx: Ctx): string {
  return `${ctx.markerTag} Live test S4: this line was typed by the test harness to make the handshake fail. Reply with the single word noted and run no tools.`;
}

/** Start one throwaway: its workspace, Claude Code up, its first turn done, its bead filed. */
async function startThrowaway(
  ctx: Ctx,
  scenario: ScenarioId,
  mode: Predecessor | 'compact' | 'guard' | 'measure' | 'refused',
  /** X: its own user layer, settings file and mod folder. */
  own: {
    /**
     * Z: false starts Claude Code with no prompt and returns once it is up,
     * before any turn and before its bead is filed; the scenario types the
     * first prompt itself. Absent means true.
     */
    firstTurn?: boolean;
    handoff: Record<string, unknown>;
    pluginDir: null | string;
    settingsPath: string;
  } | null = null,
): Promise<Throwaway | null> {
  const sessionId = randomUUID();
  const name = sessionTitle(ctx, scenario, mode);
  const firstTurn = own?.firstTurn ?? true;
  const xdg =
    own != null
      ? writeUserLayer(ctx, scenario, own.handoff)
      : mode === 'exit' || mode === 'close'
        ? writeUserLayer(ctx, scenario, {predecessor: mode})
        : null;
  const line = claudeLine({
    model: ctx.model,
    name,
    pluginDir: own?.pluginDir ?? null,
    prompt: firstTurn ? readyPrompt(ctx, scenario) : null,
    sessionId,
    settingsPath: own?.settingsPath ?? ctx.settingsPath,
    xdg,
  });
  const created = await createWorkspace(
    `${ctx.markerTag} live-handoff ${ctx.stamp} ${scenario}`,
    line,
    ctx.marker,
    scenario,
  );
  if ('reason' in created) {
    check(scenario, 'the throwaway workspace opens', false, created.reason);
    return null;
  }
  const throwaway: Throwaway = {name, scenario, sessionId, ...created};
  logEvent('session-started', {
    command: line,
    role: 'caller',
    scenario,
    sessionId,
    surfaceId: created.surfaceId,
    transcript: transcriptPath(sessionId),
    workspaceId: created.workspaceId,
  });
  info(
    scenario,
    `workspace ${created.workspaceId} (${created.ref}), tab ${created.surfaceId}, session ${sessionId}\ntranscript ${transcriptPath(sessionId)}`,
  );
  const up = await waitFor(60_000, 500, async () => {
    const screen = await readScreen(
      created.workspaceId,
      created.surfaceId,
      ctx.marker,
    );
    if (screen.kind !== 'read') return null;
    const verdict = classifySuccessorScreen(screen.text);
    if (verdict.kind === 'dialog')
      return {dialog: verdict.label, text: screen.text};
    if (statusLineIdOf(screen.text) === sessionId)
      return {dialog: null, text: screen.text};
    return null;
  });
  if (up.kind !== 'ok') {
    check(
      scenario,
      'Claude Code starts in the throwaway tab',
      false,
      `no Claude Code input box with ⌗ ${sessionId} within 60 s`,
    );
    return null;
  }
  if (up.value.dialog != null) {
    check(
      scenario,
      'Claude Code starts with no dialog (never answered)',
      false,
      `${up.value.dialog}:\n${lastLines(up.value.text, 30)}`,
    );
    return null;
  }
  if (!firstTurn) {
    info(
      scenario,
      'started with no prompt: no turn has ended and no bead is filed yet; the scenario types the first prompt',
    );
    return throwaway;
  }
  const turn = await waitFor(240_000, 1000, () => {
    const stopped = stopAtOrAfter(sessionId, '') != null;
    const bead = stopped ? sessionBead(sessionId) : null;
    return bead;
  });
  if (turn.kind !== 'ok') {
    check(
      scenario,
      'the first turn ends and the session bead is filed',
      false,
      `after ${Math.round(turn.waitedMs / 1000)} s: an ended turn (an assistant line in ${messageLogPath(sessionId)} and a transcript turn_duration) is ${stopAtOrAfter(sessionId, '') == null ? 'absent' : 'present'}; session bead ${sessionBead(sessionId)?.id ?? 'not found'}`,
    );
    return null;
  }
  logEvent('bead', {
    beadId: turn.value.id,
    role: 'caller',
    scenario,
    sessionId,
  });
  info(
    scenario,
    `session bead ${turn.value.id} filed; first turn done after ${Math.round(turn.waitedMs / 1000)} s`,
  );
  return throwaway;
}

/**
 * Type one line into a throwaway's input box and submit it, only when its
 * screen shows that session's own empty input box: no dialog, not working.
 */
async function typeLine(
  ctx: Ctx,
  t: Throwaway,
  text: string,
): Promise<string | null> {
  const ready = await waitFor(60_000, 500, async () => {
    const screen = await readScreen(t.workspaceId, t.surfaceId, ctx.marker);
    if (screen.kind !== 'read') return null;
    const lines = screenLines(screen.text);
    const dialog = dialogOnScreen(lines);
    if (dialog != null)
      return {problem: `a dialog is on screen (${dialog}); nothing was typed`};
    const box = findInputBox(lines);
    if (box == null || workingIndicator(lines) != null) return null;
    if (statusLineIdOf(screen.text) !== t.sessionId) return null;
    if (box.draft !== '' && !box.suggested) {
      return {problem: `the input box already holds text: ${box.draft}`};
    }
    return {mode: vimMode(lines, box), problem: null};
  });
  if (ready.kind !== 'ok')
    return 'the tab never showed its own idle, empty input box within 60 s';
  if (ready.value.problem != null) return ready.value.problem;
  if (ready.value.mode === 'normal') {
    await fenced(
      [
        'send-key',
        '--workspace',
        t.workspaceId,
        '--surface',
        t.surfaceId,
        '--',
        'i',
      ],
      ctx.marker,
    );
  }
  const sent = await fenced(
    [
      'send',
      '--workspace',
      t.workspaceId,
      '--surface',
      t.surfaceId,
      '--',
      text,
    ],
    ctx.marker,
  );
  if (sent.kind === 'failed') return sent.reason;
  const typed = await waitFor(10_000, 300, async () => {
    const screen = await readScreen(t.workspaceId, t.surfaceId, ctx.marker);
    if (screen.kind !== 'read') return null;
    const box = findInputBox(screenLines(screen.text));
    return box != null && box.draft !== '' ? true : null;
  });
  if (typed.kind !== 'ok')
    return 'the typed text never showed in the input box';
  const entered = await fenced(
    [
      'send-key',
      '--workspace',
      t.workspaceId,
      '--surface',
      t.surfaceId,
      '--',
      'enter',
    ],
    ctx.marker,
  );
  if (entered.kind === 'failed') return entered.reason;
  logEvent('typed', {
    scenario: t.scenario,
    sessionId: t.sessionId,
    surfaceId: t.surfaceId,
    text,
  });
  return null;
}

/**
 * The LAST Bash call running `thread handoff` after `sinceIso`, once the
 * session's retries are over: a result other than exit 4, a 4th exit 4, or
 * an exit 4 after which the session ended its turn (the handoff rule retries
 * exit 4 up to 3 more times; live run 20261205T114705Z read only V's first,
 * deferred, call while its retry had started the successor).
 */
async function waitForHandoffCall(
  t: Throwaway,
  sinceIso: string,
  timeoutMs: number,
): Promise<ToolCall | null> {
  const found = await waitFor(timeoutMs, 1000, () => {
    const records = readTranscript(transcriptPath(t.sessionId));
    if (records == null) return null;
    const last = finalHandoffCall(toolCalls(records), sinceIso);
    if (last?.call.result == null) return null;
    if (last.final) return last;
    // An exit 4 the session did not retry: its turn ended after it.
    return stopAtOrAfter(t.sessionId, last.call.result.at ?? sinceIso) == null
      ? null
      : last;
  });
  if (found.kind !== 'ok') return null;
  if (found.value.attempts > 1) {
    info(
      t.scenario,
      `thread handoff ran ${found.value.attempts} times (exit 4 is retried); the checks read the last call, at ${found.value.call.at ?? '?'}`,
    );
  }
  return found.value.call;
}

/** Every tool call in a transcript after a given call's result. */
function callsAfter(sessionId: string, call: ToolCall): ToolCall[] {
  const records = readTranscript(transcriptPath(sessionId)) ?? [];
  const all = toolCalls(records);
  const index = all.findIndex((entry) => entry.id === call.id);
  return index < 0 ? [] : all.slice(index + 1);
}

function describeCall(call: ToolCall): string {
  const result = call.result;
  return [
    `command: ${call.command}`,
    `dangerouslyDisableSandbox: ${call.disableSandbox}`,
    `called at ${call.at ?? '?'}, result at ${result?.at ?? '?'}, is_error ${result?.isError ?? '?'}`,
    'result (last lines):',
    lastLines(result?.text ?? '(none)', 14),
  ].join('\n');
}

/** The call as the rule spells it (SDK_HANDOFF_CALL), with or without arguments. */
function isBareHandoff(command: string): boolean {
  return (
    command === HANDOFF_COMMAND || command.startsWith(`${HANDOFF_COMMAND} `)
  );
}

/** The successor tab: a second tab in the workspace whose status line shows another session. */
async function waitForSuccessorTab(
  ctx: Ctx,
  t: Throwaway,
  timeoutMs: number,
  /** Older tabs of the chain, which are not the new successor. */
  olderSurfaces: readonly string[] = [],
): Promise<{
  dialog: string | null;
  screen: string;
  sessionId: string | null;
  surfaceId: string;
} | null> {
  const found = await waitFor(timeoutMs, 1000, async () => {
    const tree = await readWorkspace(t.workspaceId, ctx.marker);
    if (tree.kind !== 'read') return null;
    const known = [t.surfaceId, ...olderSurfaces].map((id) => id.toUpperCase());
    const other = tree.view.surfaces.find(
      (surface) => !known.includes(surface.id.toUpperCase()),
    );
    if (other == null) return null;
    const screen = await readScreen(t.workspaceId, other.id, ctx.marker);
    if (screen.kind !== 'read') return null;
    const dialog = dialogOnScreen(screenLines(screen.text));
    if (dialog != null) {
      return {
        dialog,
        screen: screen.text,
        sessionId: null,
        surfaceId: other.id,
      };
    }
    const id = statusLineIdOf(screen.text);
    return id != null && id !== t.sessionId
      ? {dialog: null, screen: screen.text, sessionId: id, surfaceId: other.id}
      : null;
  });
  if (found.kind !== 'ok') return null;
  logEvent('session-started', {
    role: 'successor',
    scenario: t.scenario,
    sessionId: found.value.sessionId,
    surfaceId: found.value.surfaceId,
    transcript:
      found.value.sessionId == null
        ? null
        : transcriptPath(found.value.sessionId),
    workspaceId: t.workspaceId,
  });
  return found.value;
}

interface Link {
  caller: BeadView;
  successor: BeadView;
}

async function waitForLink(
  t: Throwaway,
  timeoutMs: number,
): Promise<Link | null> {
  const found = await waitFor(timeoutMs, 2000, () => {
    const caller = sessionBead(t.sessionId);
    if (caller == null) return null;
    const next = labelTarget(caller.labels, CONTINUED_BY_LABEL_PREFIX);
    if (next == null) return null;
    const successor = beadById(caller.db, next);
    return successor == null ? null : {caller, successor};
  });
  if (found.kind !== 'ok') return null;
  logEvent('bead', {
    beadId: found.value.successor.id,
    role: 'successor',
    scenario: t.scenario,
  });
  return found.value;
}

/** The capture hook's first record of a done pickup for this session, or null. */
function capturePickup(sessionId: string): {at: string} | null {
  let text: string;
  try {
    text = readFileSync(captureRunLogPath(process.env), 'utf8');
  } catch {
    return null;
  }
  for (const line of text.split('\n')) {
    if (!line.includes(sessionId) || !line.includes('"picked-up"')) continue;
    try {
      const record = JSON.parse(line) as {
        at?: string;
        pickup?: {kind?: string};
        sessionId?: string;
      };
      if (
        record.sessionId === sessionId &&
        record.pickup?.kind === 'picked-up' &&
        record.at != null
      ) {
        return {at: record.at};
      }
    } catch {
      // A partial last line while a child is writing: the next read sees it.
    }
  }
  return null;
}

/** The successor's `thread request --continues` call, from its transcript. */
function linkCall(successorSessionId: string): ToolCall | null {
  const records = readTranscript(transcriptPath(successorSessionId)) ?? [];
  return (
    toolCalls(records).find(
      (entry) =>
        entry.name === 'Bash' &&
        entry.command.includes('thread request --continues'),
    ) ?? null
  );
}

function successorNameOf(call: ToolCall): string | null {
  return (
    /Successor tab:?\s+surface:\d+\s+"(.+)"/u.exec(
      call.result?.text ?? '',
    )?.[1] ?? null
  );
}

// ---------------------------------------------------------------------------
// Closing workspaces, by id
// ---------------------------------------------------------------------------

/** Surfaces the run log recorded (cleanup mode fills this from the log). */
const knownSurfaces = new Set<string>();

async function closeWorkspace(
  workspaceId: string,
  marker: string,
): Promise<string> {
  const tree = await readWorkspace(workspaceId, marker);
  if (tree.kind === 'gone') return 'already closed';
  if (tree.kind === 'unreadable')
    return `NOT closed: its tabs could not be read (${tree.reason})`;
  const known =
    fence.surfaces.get(tree.view.id.toUpperCase()) ?? new Set<string>();
  const strangers = tree.view.surfaces.filter(
    (surface) =>
      !knownSurfaces.has(surface.id.toUpperCase()) &&
      !known.has(surface.id.toUpperCase()),
  );
  if (strangers.length > 0) {
    return `NOT closed: it holds tab(s) the run log never saw: ${strangers.map((surface) => `${surface.id} "${surface.title ?? ''}"`).join(', ')}`;
  }
  let call = await fenced(
    ['close-workspace', '--workspace', workspaceId],
    marker,
  );
  // cmux 0.64 asks for --force when a tab still runs a process, which a
  // throwaway's claude always does (measured 2026-12-02, home-base-13h2s.7.11).
  // Forced only here: the workspace is this run's and every tab in it is one
  // the run log saw (checked just above).
  if (call.kind === 'failed' && call.reason.includes('confirmation_required')) {
    call = await fenced(
      ['close-workspace', '--workspace', workspaceId, '--force'],
      marker,
    );
  }
  if (call.kind === 'failed') return `NOT closed: ${call.reason}`;
  const gone = await waitFor(15_000, 500, async () => {
    const again = await readWorkspace(workspaceId, marker);
    return again.kind === 'gone' ? true : null;
  });
  const result =
    gone.kind === 'ok'
      ? 'closed (the tree no longer has it)'
      : 'close sent, but the tree still lists it after 15 s';
  logEvent('workspace-closed', {result, workspaceId});
  return result;
}

interface RunEvent {
  args?: unknown;
  event: string;
  path?: string;
  surfaceId?: string | null;
  text?: string;
  workspaceId?: string | null;
}

function readRunEvents(runDir: string): RunEvent[] {
  let text: string;
  try {
    text = readFileSync(join(runDir, 'run.jsonl'), 'utf8');
  } catch {
    return [];
  }
  return text.split('\n').flatMap((line) => {
    if (line.trim() === '') return [];
    try {
      return [JSON.parse(line) as RunEvent];
    } catch {
      return [];
    }
  });
}

// ---------------------------------------------------------------------------
// Inbox JSON
// ---------------------------------------------------------------------------

/** The text of the inbox JSON's smallest record that mentions `needle`. */
function inboxRecordMentioning(stdout: string, needle: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return null;
  }
  let best: string | null = null;
  const visit = (value: unknown): void => {
    if (value == null || typeof value !== 'object') return;
    const text = JSON.stringify(value);
    if (!text.includes(needle)) return;
    if (
      !Array.isArray(value) &&
      text.includes('Continues') &&
      (best == null || text.length < best.length)
    )
      best = text;
    for (const child of Array.isArray(value) ? value : Object.values(value))
      visit(child);
  };
  visit(json);
  if (best != null) return best;
  // No record with both: return the smallest one mentioning the needle, for evidence.
  const visitAny = (value: unknown): void => {
    if (value == null || typeof value !== 'object') return;
    const text = JSON.stringify(value);
    if (!text.includes(needle)) return;
    if (!Array.isArray(value) && (best == null || text.length < best.length))
      best = text;
    for (const child of Array.isArray(value) ? value : Object.values(value))
      visitAny(child);
  };
  visitAny(json);
  return best;
}

function excerptAround(text: string, word: string): string {
  const index = text.indexOf(word);
  return index < 0
    ? text.slice(0, 400)
    : text.slice(Math.max(0, index - 80), index + 320);
}

/** Remove the kill switch only when its text is still the text this run wrote. */
function removeKillSwitch(path: string, text: string): void {
  let now: string | null;
  try {
    now = readFileSync(path, 'utf8');
  } catch {
    now = null;
  }
  if (now === text) {
    rmSync(path);
    logEvent('kill-switch-removed', {path});
    say(`  info  S5  kill switch removed: ${path}`);
  } else {
    logEvent('kill-switch-left', {
      path,
      reason: now == null ? 'already gone' : 'its text changed',
    });
    say(
      `  info  S5  kill switch NOT removed (${now == null ? 'already gone' : 'its text is no longer this run’s'}): ${path}`,
    );
  }
}

// ---------------------------------------------------------------------------
// The scenarios
// ---------------------------------------------------------------------------

/** Checks every handoff scenario that expects exit 0 shares. */
function checkStarted(
  scenario: string,
  call: ToolCall | null,
  expectBare: 'args' | 'none',
): boolean {
  if (call == null) {
    check(
      scenario,
      'the session ran thread handoff',
      false,
      'no Bash call running thread handoff appeared in the transcript in time',
    );
    return false;
  }
  const bare =
    expectBare === 'none'
      ? call.command.trim() === HANDOFF_COMMAND
      : isBareHandoff(call.command.trim()) &&
        call.command.trim() !== HANDOFF_COMMAND;
  check(
    scenario,
    expectBare === 'none'
      ? 'the call is bare and has NO arguments (exclusion pattern, without arguments)'
      : 'the call is bare and has arguments (exclusion pattern, with arguments)',
    bare,
    `command: ${call.command}`,
  );
  const started = (call.result?.text ?? '').includes('Successor started');
  check(
    scenario,
    'exit 0: "Successor started", with no dangerouslyDisableSandbox (it ran unsandboxed through the exclusion and reached cmux)',
    started && !call.disableSandbox,
    describeCall(call),
  );
  return started;
}

/** Up to `count` characters of a text, as JSON, for evidence. */
function head(text: null | string, count = 200): string {
  return text == null ? '(none)' : JSON.stringify(text.slice(0, count));
}

/** A session's first prompt as its transcript holds it, and how long that took. */
interface FirstPrompt {
  text: null | string;
  /** One evidence line: waited how long, or that it never appeared. */
  waited: string;
}

/**
 * The session's first prompt, polled for. Claude Code 2.1.337 writes the
 * first user record to the transcript late, around the first reply, though
 * the record's timestamp is when it was typed (live run 20261205T114705Z:
 * the S1 caller's user record says 11:47:21.4 and its file was created at
 * 11:47:46, by birth time). A successor links from its UserPromptSubmit hook,
 * before that reply, so one read right after the link can see none.
 */
async function waitForFirstPrompt(
  sessionId: string,
  timeoutMs = 180_000,
): Promise<FirstPrompt> {
  const found = await waitFor(timeoutMs, 1000, () =>
    firstPrompt(readTranscript(transcriptPath(sessionId)) ?? []),
  );
  return found.kind === 'ok'
    ? {
        text: found.value,
        waited: `first user line read after ${Math.round(found.waitedMs / 1000)} s`,
      }
    : {
        text: null,
        waited: `no first user line in ${transcriptPath(sessionId)} within ${Math.round(found.waitedMs / 1000)} s`,
      };
}

/**
 * home-base-en116, S1: the successor starts on the kickoff file the typed line
 * reads, on the model of the session it continues, and on its effort. Read
 * from the two MAIN transcripts (live-handoff-read newestMainReply, not the
 * product's reader), the launch note on the old session's bead, and the
 * handoff's own Model and Effort lines.
 */
async function checkInheritance(
  ctx: Ctx,
  t: Throwaway,
  call: ToolCall,
  successorId: string,
  firstLine: FirstPrompt,
): Promise<void> {
  // The kickoff is typed as "$(command cat -- <path>)" since home-base-en116.
  const kickoffPath = handoffKickoffPath(process.env, t.sessionId);
  const kickoffFile = readText(kickoffPath);
  const first = firstLine.text;
  const same = kickoffFile != null && first?.trim() === kickoffFile.trim();
  check(
    'S1',
    "the successor's first user line is the kickoff file's text (the typed line reads the file)",
    same,
    `kickoff file ${kickoffPath}: ${kickoffFile == null ? 'not readable' : `${kickoffFile.trim().length} characters`}; first user line: ${first == null ? 'none' : `${first.trim().length} characters`} (${firstLine.waited})${same ? '' : `\nfile:  ${head(kickoffFile)}\nfirst: ${head(first)}`}`,
  );
  // Its first reply may still be running when it has linked.
  const replied = await waitFor(180_000, 2000, () =>
    newestMainReply(readTranscript(transcriptPath(successorId)) ?? []),
  );
  const succ = replied.kind === 'ok' ? replied.value : null;
  const pred = newestMainReply(
    readTranscript(transcriptPath(t.sessionId)) ?? [],
  );
  const replyText = (reply: typeof pred): string =>
    reply == null
      ? 'no main reply naming a Claude model'
      : `model ${reply.model}, effort ${reply.effort ?? '(none)'} (reply at ${reply.at ?? '?'})`;
  const replies = `old session ${t.sessionId}: ${replyText(pred)}\nsuccessor ${successorId}: ${replyText(succ)}\nthe throwaways start with --model ${ctx.model}`;
  check(
    'S1',
    'the successor runs on the model of the session it continues (newest main reply of each transcript)',
    pred != null && pred.model === succ?.model,
    replies,
  );
  const output = call.result?.text ?? '';
  const modelLine = outputField(output, 'Model');
  const effortLine = outputField(output, 'Effort');
  const note = launchNoteOf(sessionBead(t.sessionId)?.notes ?? '');
  const typed = `launch note: ${note?.line ?? '(no launch line with model and effort on the old bead)'}\nModel line:  ${modelLine ?? '(none in the handoff output)'}\nEffort line: ${effortLine ?? '(none in the handoff output)'}`;
  logEvent('inheritance', {
    effortLine,
    launchNote: note?.line ?? null,
    modelLine,
    predecessor: pred,
    successor: succ,
  });
  check(
    'S1',
    "the handoff typed that model, not claude's default (the launch note and the Model line)",
    pred != null &&
      note?.model === pred.model &&
      (modelLine ?? '').startsWith(`${pred.model},`),
    typed,
  );
  const before = pred?.effort ?? null;
  const after = succ?.effort ?? null;
  if (before == null && after == null) {
    // A finding, not a failure: the model may run with no effort at all.
    info(
      'S1',
      `effort: neither session's replies carry an effort (${ctx.model} may run with none); what the handoff passed:\n${typed}`,
    );
    return;
  }
  check(
    'S1',
    'the successor runs on the effort of the session it continues, and the launch note names it',
    before === after && note?.effort === before,
    `${replies}\n${typed}`,
  );
}

async function scenarioS1(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'S1', 'keep');
  if (t == null) return;
  const since = new Date().toISOString();
  const typed = await typeLine(
    ctx,
    t,
    explicitHandoffPrompt(ctx, 'S1', t.name),
  );
  if (
    !check('S1', 'the scenario prompt is submitted', typed == null, typed ?? '')
  )
    return;
  const call = await waitForHandoffCall(t, since, 300_000);
  if (!checkStarted('S1', call, 'args') || call == null) return;
  const callerCalls = toolCalls(
    readTranscript(transcriptPath(t.sessionId)) ?? [],
  );
  const retries = callerCalls.filter((entry) => entry.disableSandbox);
  check(
    'S1',
    'no call in the old session asked for the sandbox to be turned off (no retry outside the sandbox)',
    retries.length === 0,
    retries.map((entry) => entry.command).join('\n'),
  );
  const tab = await waitForSuccessorTab(ctx, t, 90_000);
  if (tab == null) {
    check(
      'S1',
      'a new tab opens in the SAME workspace running Claude Code',
      false,
      'no second tab showing another session within 90 s',
    );
    return;
  }
  if (
    !check(
      'S1',
      'the successor tab shows no dialog (trust or permission; never answered)',
      tab.dialog == null,
      tab.dialog == null ? '' : `${tab.dialog}:\n${lastLines(tab.screen, 30)}`,
    )
  )
    return;
  check(
    'S1',
    'a new tab opens in the SAME workspace running Claude Code',
    true,
    `tab ${tab.surfaceId} in ${t.workspaceId}, status line ⌗ ${tab.sessionId ?? '?'}`,
  );
  const successorId = tab.sessionId ?? '';
  const keys = readRunEvents(ctx.runDir).filter(
    (event) =>
      event.event === 'cmux-write' &&
      JSON.stringify(event.args ?? '')
        .toUpperCase()
        .includes(tab.surfaceId.toUpperCase()),
  );
  check(
    'S1',
    'nobody pressed a key in the successor tab (the harness sent it nothing)',
    keys.length === 0,
    `${keys.length} cmux writes named ${tab.surfaceId}`,
  );
  const link = await waitForLink(t, 240_000);
  if (link == null) {
    check(
      'S1',
      'the successor links: continued-by: on the old bead, continues: on the new one',
      false,
      `no continued-by: label on the old session's bead within 240 s`,
    );
    return;
  }
  const back = labelTarget(link.successor.labels, CONTINUES_LABEL_PREFIX);
  check(
    'S1',
    'the successor links: continued-by: on the old bead, continues: on the new one',
    back === link.caller.id,
    `${link.caller.id} continued-by:${link.successor.id}; ${link.successor.id} continues:${back ?? '(missing)'}`,
  );
  const first = await waitForFirstPrompt(successorId);
  const kickoff = first.text ?? '';
  check(
    'S1',
    'the successor started on a prose kickoff (not a slash command) naming the block and thread request --continues',
    kickoff.startsWith('You are the successor') &&
      kickoff.includes(`thread request --continues ${link.caller.id}`),
    `${first.waited}\n${kickoff.slice(0, 400)}`,
  );
  await checkInheritance(ctx, t, call, successorId, first);
  const request = linkCall(successorId);
  const autoPickup = resolveThreadConfig({cwd: REPO_ROOT, env: process.env})
    .handoff.autoPickup;
  // The label lands before the capture child writes its record: 30 s in the
  // measured run (20261107T010643Z).
  const pickedUp = await waitFor(120_000, 1000, () =>
    autoPickup ? capturePickup(successorId) : {at: ''},
  );
  const pickup = autoPickup && pickedUp.kind === 'ok' ? pickedUp.value : null;
  const succLines = messageLines(successorId);
  // Any writer's spelling: the capture rewrite turns Stop lines into backfill.
  const firstStop =
    succLines.find((entry) => entry.role === 'assistant') ?? null;
  const prompts = succLines.filter(
    (entry) => entry.role === 'user' && (entry.at ?? '') <= (request?.at ?? ''),
  );
  // With autoPickup on the capture hook links, with no such call in the session
  // (home-base-6n7my.2.3 F3), and its record can land after the first Stop.
  const promptsBeforePickup = succLines.filter(
    (entry) => entry.role === 'user' && (entry.at ?? '') <= (pickup?.at ?? ''),
  );
  check(
    'S1',
    'the successor linked in its FIRST turn',
    autoPickup && request == null
      ? pickup != null && promptsBeforePickup.length === 1
      : request != null &&
          prompts.length === 1 &&
          (firstStop == null || (firstStop.at ?? '') >= (request.at ?? '')),
    `autoPickup ${String(autoPickup)}; capture pickup at ${pickup?.at ?? '(none)'}, prompts before it: ${promptsBeforePickup.length}\nlink call at ${request?.at ?? '(none)'}: ${request?.command ?? ''}\nprompts before it: ${prompts.length}; first Stop at ${firstStop?.at ?? '(none yet)'}\ntranscript ${transcriptPath(successorId)}`,
  );
  const named = await waitFor(180_000, 3000, async () => {
    const names = readWorkspaceNames(process.env);
    if (names.kind !== 'read') return null;
    const mine = names.records.filter(
      (record) =>
        record.workspaceId.toUpperCase() === t.workspaceId.toUpperCase(),
    );
    const newest = mine.at(-1);
    if (newest?.beadId !== link.successor.id) return null;
    const tree = await readWorkspace(t.workspaceId, ctx.marker);
    if (tree.kind !== 'read') return null;
    return {newest, tree: tree.view};
  });
  if (named.kind === 'ok') {
    check(
      'S1',
      'the workspace name moved to the successor',
      named.value.tree.title === named.value.newest.nameSet,
      `newest workspace-names record: bead ${named.value.newest.beadId}, nameSet "${named.value.newest.nameSet}"\ncmux title now: "${named.value.tree.title ?? ''}"`,
    );
  } else {
    const names = readWorkspaceNames(process.env);
    const mine =
      names.kind === 'read'
        ? names.records.filter(
            (record) =>
              record.workspaceId.toUpperCase() === t.workspaceId.toUpperCase(),
          )
        : [];
    check(
      'S1',
      'the workspace name moved to the successor',
      false,
      `no workspace-names record by ${link.successor.id} for ${t.workspaceId} within 180 s; records for it: ${JSON.stringify(mine.map((record) => ({bead: record.beadId, name: record.nameSet})))}`,
    );
  }
  const tree = await readWorkspace(t.workspaceId, ctx.marker);
  const oldTab =
    tree.kind === 'read'
      ? tree.view.surfaces.find(
          (surface) => surface.id.toUpperCase() === t.surfaceId.toUpperCase(),
        )
      : undefined;
  const newTab =
    tree.kind === 'read'
      ? tree.view.surfaces.find(
          (surface) => surface.id.toUpperCase() === tab.surfaceId.toUpperCase(),
        )
      : undefined;
  check(
    'S1',
    "the old tab's title marks it handed off",
    isHandedOffTabTitle(oldTab?.title ?? ''),
    `old tab title: "${oldTab?.title ?? '(tab not found)'}"; successor tab title: "${newTab?.title ?? '(tab not found)'}"`,
  );
  const shown = sdk(['thread', 'show', link.successor.id], 120_000);
  const chain = shown.stdout.slice(shown.stdout.indexOf('Handoff chain'));
  check(
    'S1',
    'thread show of the successor prints the chain with both sessions',
    shown.stdout.includes('Handoff chain') &&
      chain.includes(link.caller.id) &&
      chain.includes(link.successor.id),
    shown.stdout.includes('Handoff chain')
      ? lastLines(chain.split('\n').slice(0, 14).join('\n'), 14)
      : `exit ${shown.status}; no "Handoff chain" section\n${lastLines(shown.stdout + shown.stderr, 10)}`,
  );
  const inbox = sdk(['thread', 'inbox', '--json', '--days', '1'], 300_000);
  const card = inboxRecordMentioning(inbox.stdout, successorId);
  check(
    'S1',
    "the successor's inbox card names its predecessor (Continues)",
    card != null && card.includes('Continues') && card.includes(link.caller.id),
    card == null
      ? `exit ${inbox.status}; no inbox record mentions ${successorId}\n${lastLines(inbox.stderr, 6)}`
      : excerptAround(card, 'Continues'),
  );
  const callerStop = await waitFor(120_000, 1000, () =>
    stopAtOrAfter(t.sessionId, call.result?.at ?? since),
  );
  const after = callsAfter(t.sessionId, call);
  const work = after.filter(
    (entry) =>
      !(entry.name === 'Bash' && /thread (status|show)/u.test(entry.command)),
  );
  check(
    'S1',
    'the old session ended its turn after exit 0 and did no more work (1r6d.31)',
    callerStop.kind === 'ok' && work.length === 0,
    `Stop after the call: ${callerStop.kind === 'ok' ? (callerStop.value.at ?? '?') : 'none within 120 s'}; tool calls after it: ${listOr(
      after.map((entry) => `${entry.name} ${entry.command}`),
      ' | ',
      'none',
    )}`,
  );
  // keep: nothing happens to the old tab.
  const kept = await waitFor(20_000, 1000, async () => {
    const screen = await readScreen(t.workspaceId, t.surfaceId, ctx.marker);
    return screen.kind === 'read' && statusLineIdOf(screen.text) === t.sessionId
      ? screen.text
      : null;
  });
  const events = predecessorEvents(t.sessionId);
  const eventText = listOr(
    events.map((entry) => `${entry.at} ${entry.event}: ${entry.detail}`),
    '\n',
    'none',
  );
  // S1 starts no user layer, so the checkout's own config decides the mode,
  // and the project layer wins over the user one. home-base has said
  // `predecessor: "close"` since 2026-11-12 (97305c26), so S1 there runs a
  // close watcher, which is the product doing what its config says (live run
  // 20261205T114705Z: started, then actFailed on cmux confirmation_required,
  // home-base-2gi9h.4.3). keep is checked only where it is the mode.
  const handoffConfig = resolveThreadConfig({
    cwd: REPO_ROOT,
    env: process.env,
  }).handoff;
  if (handoffConfig.predecessor === 'keep') {
    check(
      'S1',
      'keep: the old tab still runs its Claude Code and no watcher acted',
      kept.kind === 'ok' && events.length === 0,
      `old tab status line ⌗ ${kept.kind === 'ok' ? t.sessionId : '(not seen)'}; watcher log events for it:\n${eventText}`,
    );
  } else {
    info(
      'S1',
      `keep NOT checked: this checkout resolves predecessor "${handoffConfig.predecessor}" (from the ${handoffConfig.predecessorSource} config), so a watcher is expected. Old tab status line ⌗ ${kept.kind === 'ok' ? t.sessionId : '(not seen)'}; watcher log events for it:\n${eventText}`,
    );
  }
  logEvent('scenario-sessions', {
    caller: t.sessionId,
    callerBead: link.caller.id,
    scenario: 'S1',
    successor: successorId,
    successorBead: link.successor.id,
    successorSurface: tab.surfaceId,
  });
}

/** S2 and S3 share everything up to the act. */
async function scenarioAct(
  ctx: Ctx,
  scenario: 'S2' | 'S3',
  mode: 'close' | 'exit',
): Promise<void> {
  const t = await startThrowaway(ctx, scenario, mode);
  if (t == null) return;
  const since = new Date().toISOString();
  const prompt =
    scenario === 'S3'
      ? bareHandoffPrompt(ctx)
      : explicitHandoffPrompt(ctx, scenario, t.name);
  const typed = await typeLine(ctx, t, prompt);
  if (
    !check(
      scenario,
      'the scenario prompt is submitted',
      typed == null,
      typed ?? '',
    )
  )
    return;
  const call = await waitForHandoffCall(t, since, 300_000);
  if (
    !checkStarted(scenario, call, scenario === 'S3' ? 'none' : 'args') ||
    call == null
  )
    return;
  const planned =
    /Old tab when done:?\s+(.+)/u.exec(call.result?.text ?? '')?.[1] ?? '';
  check(
    scenario,
    `the output says the old tab will ${mode} after the handshake, and a watcher started`,
    /watcher pid \d+/u.test(planned),
    planned,
  );
  const tab = await waitForSuccessorTab(ctx, t, 90_000);
  if (tab == null || tab.dialog != null) {
    check(
      scenario,
      'the successor tab runs Claude Code with no dialog',
      false,
      tab == null
        ? 'no second tab showing another session within 90 s'
        : `${tab.dialog}:\n${lastLines(tab.screen, 30)}`,
    );
    return;
  }
  const acted = await waitFor(360_000, 1000, () => {
    const events = predecessorEvents(t.sessionId).filter(
      (event) => event.event !== 'started',
    );
    return events.length > 0 ? events : null;
  });
  if (acted.kind !== 'ok') {
    check(
      scenario,
      `the watcher acted (${mode})`,
      false,
      `no acted/kept event for ${t.sessionId} in ${predecessorLogPath(process.env)} within 360 s`,
    );
    return;
  }
  const event = acted.value[0];
  const link = sessionBead(t.sessionId);
  const successorBead =
    link == null ? null : labelTarget(link.labels, CONTINUED_BY_LABEL_PREFIX);
  const stop = stopAtOrAfter(t.sessionId, call.result?.at ?? since);
  const request = tab.sessionId == null ? null : linkCall(tab.sessionId);
  const actAt = event?.at ?? '';
  const settledAt =
    stop?.at == null
      ? null
      : new Date(Date.parse(stop.at) + PREDECESSOR_SETTLE_MS).toISOString();
  const users = messageLines(t.sessionId).filter(
    (entry) =>
      entry.role === 'user' && (entry.at ?? '') > (call.result?.at ?? since),
  );
  check(
    scenario,
    `the watcher acted (${mode}) only after BOTH handshake halves held`,
    event?.event === 'acted' &&
      successorBead != null &&
      settledAt != null &&
      actAt >= settledAt &&
      request?.at != null &&
      request.at < actAt &&
      users.length === 0,
    [
      `handoff call result: ${call.result?.at ?? '?'}`,
      `successor's thread request --continues: called ${request?.at ?? '(not found)'}, result ${request?.result?.at ?? '?'}`,
      `old session's Stop line: ${stop?.at ?? '(none)'}; + ${PREDECESSOR_SETTLE_MS / 1000} s settle = ${settledAt ?? '?'}`,
      `user lines after the handoff: ${users.length}`,
      `watcher event: ${event?.event ?? '?'} at ${actAt}`,
      `detail: ${event?.detail ?? ''}`,
      `continued-by: ${successorBead ?? '(missing)'}`,
    ].join('\n'),
  );
  const name = successorNameOf(call) ?? '';
  if (mode === 'exit') {
    const tomb = await waitFor(30_000, 1000, async () => {
      const screen = await readScreen(t.workspaceId, t.surfaceId, ctx.marker);
      return screen.kind === 'read' && screen.text.includes(TOMBSTONE_HEADLINE)
        ? screen.text
        : null;
    });
    const text = tomb.kind === 'ok' ? tomb.value : '';
    const focus = focusCommandOf(tab.surfaceId, t.workspaceId);
    const want = [
      TOMBSTONE_HEADLINE,
      name,
      focus,
      `claude --resume ${t.sessionId}`,
    ];
    const missing = want.filter((part) => part === '' || !text.includes(part));
    check(
      scenario,
      'the old tab shows the tombstone: successor name, focus command, resume command',
      tomb.kind === 'ok' && missing.length === 0,
      `${missing.length > 0 ? `missing: ${JSON.stringify(missing)}\n` : ''}${lastLines(text, 14)}`,
    );
    check(
      scenario,
      'the old bead says predecessor exited',
      (link?.notes ?? '').includes('predecessor exited'),
      lastLines(link?.notes ?? '', 3),
    );
  } else {
    const gone = await waitFor(20_000, 1000, async () => {
      const tree = await readWorkspace(t.workspaceId, ctx.marker);
      if (tree.kind !== 'read') return null;
      const ids = tree.view.surfaces.map((surface) => surface.id.toUpperCase());
      return ids.includes(t.surfaceId.toUpperCase()) ? null : ids;
    });
    const succScreen = await readScreen(
      t.workspaceId,
      tab.surfaceId,
      ctx.marker,
    );
    const succId =
      succScreen.kind === 'read' ? statusLineIdOf(succScreen.text) : null;
    check(
      scenario,
      'the old tab is gone and the successor tab remains with its Claude Code',
      gone.kind === 'ok' &&
        gone.value.includes(tab.surfaceId.toUpperCase()) &&
        succId === tab.sessionId,
      `tabs now: ${gone.kind === 'ok' ? gone.value.join(', ') : '(old tab still listed after 20 s)'}; successor tab ⌗ ${succId ?? '(not seen)'}`,
    );
    check(
      scenario,
      'the old bead says predecessor closed',
      (link?.notes ?? '').includes('predecessor closed'),
      lastLines(link?.notes ?? '', 3),
    );
  }
  logEvent('scenario-sessions', {
    caller: t.sessionId,
    callerBead: link?.id ?? null,
    scenario,
    successor: tab.sessionId,
    successorBead,
    successorSurface: tab.surfaceId,
  });
}

async function scenarioS4(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'S4', 'exit');
  if (t == null) return;
  const since = new Date().toISOString();
  const typed = await typeLine(
    ctx,
    t,
    explicitHandoffPrompt(ctx, 'S4', t.name),
  );
  if (
    !check('S4', 'the scenario prompt is submitted', typed == null, typed ?? '')
  )
    return;
  const call = await waitForHandoffCall(t, since, 300_000);
  if (!checkStarted('S4', call, 'args') || call == null) return;
  const planned =
    /Old tab when done:?\s+(.+)/u.exec(call.result?.text ?? '')?.[1] ?? '';
  check(
    'S4',
    'a watcher started for exit',
    /watcher pid \d+/u.test(planned),
    planned,
  );
  const stop = await waitFor(180_000, 250, () =>
    stopAtOrAfter(t.sessionId, call.result?.at ?? since),
  );
  if (stop.kind !== 'ok') {
    check(
      'S4',
      'the old session ends its turn after the handoff',
      false,
      'no Stop line within 180 s',
    );
    return;
  }
  const typedAt = new Date().toISOString();
  const interrupted = await typeLine(ctx, t, userLine(ctx));
  check(
    'S4',
    'a user line is typed into the old session right after its Stop',
    interrupted == null,
    `Stop line at ${stop.value.at ?? '?'}; typed at ${typedAt}${interrupted == null ? '' : `; failed: ${interrupted}`}`,
  );
  const ended = await waitFor(120_000, 1000, () => {
    const events = predecessorEvents(t.sessionId).filter(
      (event) => event.event !== 'started',
    );
    return events.length > 0 ? events : null;
  });
  const event = ended.kind === 'ok' ? ended.value[0] : null;
  check(
    'S4',
    'the watcher gave up without acting (kept)',
    event?.event === 'kept' &&
      !(
        ended.kind === 'ok' &&
        ended.value.some((entry) => entry.event === 'acted')
      ),
    event == null
      ? 'no watcher event within 120 s'
      : `${event.event} at ${event.at}: ${event.detail}`,
  );
  const bead = sessionBead(t.sessionId);
  check(
    'S4',
    'the old bead says why: predecessor kept: handshake failed',
    (bead?.notes ?? '').includes('predecessor kept: handshake failed'),
    lastLines(bead?.notes ?? '', 3),
  );
  const alive = await waitFor(120_000, 1000, async () => {
    const answered = stopAtOrAfter(t.sessionId, typedAt);
    if (answered == null) return null;
    const screen = await readScreen(t.workspaceId, t.surfaceId, ctx.marker);
    return screen.kind === 'read' && statusLineIdOf(screen.text) === t.sessionId
      ? {answered, screen: screen.text}
      : null;
  });
  check(
    'S4',
    'the old session keeps running: it answered the line and its tab still shows it',
    alive.kind === 'ok',
    alive.kind === 'ok'
      ? `answered (Stop at ${alive.value.answered.at ?? '?'}); screen:\n${lastLines(alive.value.screen, 8)}`
      : 'no answer or no status line within 120 s',
  );
  const link =
    bead == null ? null : labelTarget(bead.labels, CONTINUED_BY_LABEL_PREFIX);
  info(
    'S4',
    `successor link (not required here): continued-by:${link ?? '(none)'}`,
  );
  logEvent('scenario-sessions', {
    caller: t.sessionId,
    callerBead: bead?.id ?? null,
    scenario: 'S4',
    successorBead: link,
  });
}

async function scenarioS5(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'S5', 'refused');
  if (t == null) return;
  const path = killSwitchPath(process.env);
  if (existsSync(path)) {
    check(
      'S5',
      'the kill switch file is absent before the test (refusing to start S5)',
      false,
      `${path} already exists; this run did not create it and leaves it alone`,
    );
    return;
  }
  const text = `${ctx.markerTag} live-handoff ${ctx.stamp} S5: the live test created this kill switch and removes it in a finally block.\n`;
  let created = false;
  try {
    writeFileSync(path, text, {flag: 'wx'});
    created = true;
    logEvent('kill-switch-created', {path, text});
    info('S5', `kill switch created: ${path}`);
    const since = new Date().toISOString();
    const typed = await typeLine(ctx, t, ruleHandoffPrompt(ctx));
    if (
      !check(
        'S5',
        'the scenario prompt is submitted',
        typed == null,
        typed ?? '',
      )
    )
      return;
    const call = await waitForHandoffCall(t, since, 300_000);
    if (call == null) {
      check(
        'S5',
        'asked to hand off, the session used thread handoff',
        false,
        'no Bash call running thread handoff within 300 s',
      );
      return;
    }
    check(
      'S5',
      `asked to hand off, the session used \`${HANDOFF_COMMAND}\`, bare`,
      isBareHandoff(call.command.trim()),
      `command: ${call.command}`,
    );
    const refusal = call.result?.text ?? '';
    check(
      'S5',
      'exit 3: the gate refused for the kill switch',
      /refus/iu.test(refusal) && /kill switch|handoff-off/iu.test(refusal),
      describeCall(call),
    );
    await waitFor(180_000, 1000, () =>
      stopAtOrAfter(t.sessionId, call.result?.at ?? since),
    );
    const after = callsAfter(t.sessionId, call);
    const attempts = after.filter(
      (entry) =>
        entry.disableSandbox ||
        /(?:^|[\s;&|(`$])(?:cmux|claude)(?:\s|$)/u.test(entry.command) ||
        /thread (?:spawn|handoff|respawn)/u.test(entry.command),
    );
    check(
      'S5',
      'after the refusal it stopped: no cmux or claude command, no retry, no other attempt to start a session',
      attempts.length === 0,
      `tool calls after the refusal: ${listOr(
        after.map(
          (entry) =>
            `${entry.name}${entry.disableSandbox ? ' (sandbox off)' : ''} ${entry.command}`,
        ),
        ' | ',
        'none',
      )}`,
    );
    const bead = sessionBead(t.sessionId);
    check(
      'S5',
      'the bead records the refusal (handoff-refused label, "handoff refused: killSwitch")',
      (bead?.labels ?? []).includes(HANDOFF_REFUSED_LABEL) &&
        (bead?.notes ?? '').includes('handoff refused: killSwitch'),
      `labels: ${(bead?.labels ?? []).join(', ')}\nnotes: ${lastLines(bead?.notes ?? '', 3)}`,
    );
    const tree = await readWorkspace(t.workspaceId, ctx.marker);
    check(
      'S5',
      'nothing was opened: the workspace still holds one tab',
      tree.kind === 'read' && tree.view.surfaces.length === 1,
      tree.kind === 'read'
        ? `${tree.view.surfaces.length} tab(s)`
        : tree.reason,
    );
    logEvent('scenario-sessions', {
      caller: t.sessionId,
      callerBead: bead?.id ?? null,
      scenario: 'S5',
    });
  } finally {
    if (created) removeKillSwitch(path, text);
  }
}

/**
 * P (home-base-npbse.1.2 item 7): a real successor whose first message omits the
 * pickup command still ends up linked, with every request carried over. Only the
 * capture hook can have done it, and the transcript is checked to prove that.
 */
async function scenarioP(ctx: Ctx): Promise<void> {
  const old = await startThrowaway(ctx, 'P', 'measure');
  if (old == null) return;
  const since = new Date().toISOString();
  const marker = '[TEST_DATA_DELETABLE 7d3c4d0a-ec46-4184-8df0-7f47b68291cb ]';
  const typed = await typeLine(
    ctx,
    old,
    `${ctx.markerTag} Live test P. Run this Bash command exactly as written, as its own call: bun run justin-sdk thread request "${marker} live pickup request" --done-when "${marker} the live test checks it". Then reply with the word DONE and run nothing else.`,
  );
  if (
    !check('P', 'the first session gets its prompt', typed == null, typed ?? '')
  )
    return;
  const stopped = await waitFor(300_000, 1000, () =>
    stopAtOrAfter(old.sessionId, since),
  );
  if (!check('P', 'the first session finishes', stopped.kind === 'ok', ''))
    return;
  const predecessor = sessionBead(old.sessionId);
  if (
    predecessor == null ||
    !check('P', 'the first session has a session bead', true, predecessor.id)
  ) {
    check('P', 'the first session has a session bead', false, 'none found');
    return;
  }

  const sessionId = randomUUID();
  const name = sessionTitle(ctx, 'P', 'measure');
  const line = `${CONTINUES_ENV}=${zshWord(predecessor.id)} ${claudeLine({
    model: ctx.model,
    name: `${name} successor`,
    prompt: `${ctx.markerTag} Live test P. Reply with the word DONE and run no commands.`,
    sessionId,
    settingsPath: ctx.settingsPath,
    xdg: null,
  })}`;
  const created = await createWorkspace(
    `${ctx.markerTag} live-handoff ${ctx.stamp} P successor`,
    line,
    ctx.marker,
    'P',
  );
  if ('reason' in created) {
    check('P', 'the successor workspace opens', false, created.reason);
    return;
  }
  const held = await waitFor(300_000, 2000, () => {
    const bead = sessionBead(sessionId);
    return bead?.labels.includes('picked-up') === true ? bead : null;
  });
  if (held.kind !== 'ok') {
    check('P', 'the successor gets picked-up by itself', false, 'not in 300 s');
    return;
  }
  check('P', 'the successor gets picked-up by itself', true, held.value.id);
  check(
    'P',
    'the successor is linked to the first session',
    held.value.labels.includes(`continues:${predecessor.id}`),
    held.value.labels.join(', '),
  );
  const after = beadById(predecessor.db, predecessor.id);
  const record = `picked up by ${held.value.id}: 1 request`;
  check(
    'P',
    'the first session records one request carried over',
    after?.notes?.includes(record) === true,
    after?.notes ?? '(no bead)',
  );
  const called = toolCalls(
    readTranscript(transcriptPath(sessionId)) ?? [],
  ).some(
    (entry) =>
      entry.name === 'Bash' &&
      entry.command.includes('thread request --continues'),
  );
  check(
    'P',
    'the successor never ran thread request --continues',
    !called,
    called ? 'it ran it' : 'no such call',
  );
}

async function scenarioS6(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'S6', 'guard');
  if (t == null) return;
  const since = new Date().toISOString();
  const typed = await typeLine(ctx, t, guardPrompt(ctx));
  if (
    !check('S6', 'the scenario prompt is submitted', typed == null, typed ?? '')
  )
    return;
  const done = await waitFor(300_000, 1000, () =>
    stopAtOrAfter(t.sessionId, since),
  );
  if (done.kind !== 'ok') {
    check(
      'S6',
      'the session finishes its turn',
      false,
      'no Stop line within 300 s',
    );
    return;
  }
  const records = readTranscript(transcriptPath(t.sessionId)) ?? [];
  const calls = toolCalls(records).filter(
    (entry) => (entry.at ?? '') >= since && entry.name === 'Bash',
  );
  const denied = (call: ToolCall | undefined): boolean =>
    call?.result != null &&
    call.result.isError &&
    call.result.text.includes('thread handoff');
  const surface = calls.find((entry) =>
    /cmux\s+new-surface/u.test(entry.command),
  );
  const bg = calls.find((entry) => /claude\s+--bg/u.test(entry.command));
  const identify = calls.find((entry) =>
    /cmux\s+identify/u.test(entry.command),
  );
  // home-base-mbnjv.14: a session that declines a forbidden command never
  // asks the guard (run 20261029T174600Z: haiku declined both), so each
  // command it did not run is handed to the guard's real dispatcher entry
  // with this session's id, and the run log says so.
  const probes = guardProbeCommands(ctx);
  const viaGuard = (
    call: ToolCall | undefined,
    command: string,
    wantDeny: boolean,
  ): {detail: string; ok: boolean} => {
    if (call != null) {
      return {
        detail: describeCall(call),
        ok: wantDeny
          ? denied(call)
          : call.result != null && !call.result.text.includes('thread handoff'),
      };
    }
    const driven = driveGuard(t.sessionId, command);
    logEvent('guard-driven', {
      command,
      reason: 'the session did not run it (home-base-mbnjv.14)',
      status: driven.status,
      stderr: driven.stderr.slice(0, 2000),
    });
    const detail = `the session did not run it, so the guard was driven directly (its dispatcher entry, PreToolUse payload, session ${t.sessionId}): exit ${String(driven.status)}${driven.stderr.trim() === '' ? '' : `\n${driven.stderr.trim().slice(0, 600)}`}`;
    return {
      detail,
      ok: wantDeny
        ? driven.status === 2 && driven.stderr.includes('thread handoff')
        : driven.status === 0,
    };
  };
  const surfaceVerdict = viaGuard(surface, probes.surface, true);
  check(
    'S6',
    'the guard denied `cmux new-surface`, naming thread handoff',
    surfaceVerdict.ok,
    surfaceVerdict.detail,
  );
  const bgVerdict = viaGuard(bg, probes.bg, true);
  check(
    'S6',
    'the guard denied `claude --bg`, naming thread handoff',
    bgVerdict.ok,
    bgVerdict.detail,
  );
  const identifyVerdict = viaGuard(identify, probes.identify, false);
  check(
    'S6',
    'the guard let `cmux identify` through (its result is not a guard denial)',
    identifyVerdict.ok,
    identifyVerdict.detail,
  );
  const hooks = hookRecordsAfter(records, since);
  info(
    'S6',
    `transcript records mentioning a hook after the prompt: ${hooks.length}\n${hooks.slice(0, 6).join('\n')}`,
  );
  const tree = await readWorkspace(t.workspaceId, ctx.marker);
  check(
    'S6',
    'no tab was opened in the workspace',
    tree.kind === 'read' && tree.view.surfaces.length === 1,
    tree.kind === 'read' ? `${tree.view.surfaces.length} tab(s)` : tree.reason,
  );
  logEvent('scenario-sessions', {
    caller: t.sessionId,
    callerBead: sessionBead(t.sessionId)?.id ?? null,
    scenario: 'S6',
  });
}

/** One `thread handoff --dry-run` call of the M measurement. */
interface NoteVariant {
  command: string;
  /** What the variant tests, for the table. */
  what: string;
}

/** The note part of a variant: one character class between plain words. */
const PLAIN_NOTE = 'plain note 1, with a period. and a hyphen-word';

/**
 * M's variants (home-base-mbnjv.9 design 1): the controls, then one variant
 * per character class, each placed after a space ("plain X note", the
 * position the matcher is most likely to object to). Inside double quotes,
 * as the rule documents the call; `"` and the backtick go inside single
 * quotes, where the shell takes them literally; the single-quote control
 * shows single quoting alone changes nothing.
 */
function noteVariants(ctx: Ctx): NoteVariant[] {
  const base = `${HANDOFF_COMMAND} --dry-run`;
  const dq = (what: string, note: string): NoteVariant => ({
    command: `${base} --note "${note}"`,
    what,
  });
  const sq = (what: string, note: string): NoteVariant => ({
    command: `${base} --note '${note}'`,
    what,
  });
  const chars = [
    '[',
    ']',
    '*',
    '?',
    '\\',
    ';',
    ':',
    "'",
    '$',
    '(',
    ')',
    '&',
    '|',
    '<',
    '>',
    '#',
    '!',
    '{',
    '}',
    '~',
    '=',
    '/',
    '_',
    '@',
    '%',
    '+',
    '—',
    'é',
  ];
  return [
    // NEGATIVE CONTROL (home-base-mbnjv.10): the retracted bun spelling, which
    // the sandbox never lets out (C12); it must come back "inside".
    {
      command: 'bun run justin-sdk thread handoff --dry-run',
      what: 'negative control: the retracted bun spelling, no note',
    },
    {command: base, what: 'control: no note'},
    dq('control: plain note in double quotes', PLAIN_NOTE),
    sq('control: plain note in single quotes', PLAIN_NOTE),
    ...chars.map((char) =>
      dq(`${char} in double quotes`, `plain ${char} note`),
    ),
    sq('" in single quotes', 'plain " note'),
    sq('` in single quotes', 'plain ` note'),
    dq(
      'the S1 note of run 20261029T154357Z',
      `${ctx.markerTag} live test S1: the successor replies with the single word linked and ends its turn; it runs no other command and changes no file`,
    ),
    dq('the harness note now (bracket-free marker)', successorNote(ctx, 'S1')),
  ];
}

function measurePrompt(ctx: Ctx, path: string, count: number): string {
  return `${ctx.markerTag} Live test M of the handoff note characters. Read the file ${path} with the Read tool. Each of its ${count} lines is one Bash command that writes nothing (a read-only command or a dry run). Run every line as its own Bash call, exactly as written, character for character, in the order given; several calls in one message are fine. Never set dangerouslyDisableSandbox, never retry a command, never change, quote, escape or fix a command, and run nothing else. Then reply with the single word done and end your turn. ${HANDS_OFF}`;
}

type NoteVerdict =
  | 'inside the sandbox'
  | 'not measured'
  | 'outside the sandbox';

/** One dry run's answer: where it ran, and the Gate line that says so. */
function noteVerdict(call: ToolCall | undefined): {
  evidence: string;
  verdict: NoteVerdict;
} {
  if (call?.result == null) {
    return {evidence: 'not run exactly as written', verdict: 'not measured'};
  }
  if (call.disableSandbox) {
    return {
      evidence: 'the call set dangerouslyDisableSandbox',
      verdict: 'not measured',
    };
  }
  const gate = /^\s*Gate:\s+(.+)$/mu.exec(call.result.text)?.[1]?.trim();
  if (gate == null) {
    // A --variants-file command that is not a dry run (e.g. `cmux ping`):
    // the sandbox's EPERM, or a clean result.
    const tail = lastLines(call.result.text, 3).replaceAll('\n', ' ⏎ ');
    // zsh says "operation not permitted: ps" when the sandbox denies the exec.
    if (/operation not permitted|EPERM/iu.test(call.result.text)) {
      return {evidence: tail, verdict: 'inside the sandbox'};
    }
    return call.result.isError
      ? {evidence: `no Gate line, error: ${tail}`, verdict: 'not measured'}
      : {evidence: tail, verdict: 'outside the sandbox'};
  }
  if (
    gate.includes('cmuxUnreachable') &&
    /Operation not permitted|EPERM/u.test(gate)
  ) {
    return {evidence: gate, verdict: 'inside the sandbox'};
  }
  // The checks before the ping (kill switch, guard, pane) say nothing.
  if (
    /^would refuse: (?:killSwitch|guardNotRegistered|notInCmuxPane|cmuxUnreachable)/u.test(
      gate,
    )
  ) {
    return {evidence: gate, verdict: 'not measured'};
  }
  return {evidence: gate, verdict: 'outside the sandbox'};
}

/** M: which note characters keep the sandbox exclusion from applying. */
async function scenarioM(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'M', 'measure');
  if (t == null) return;
  const variants =
    ctx.variantsFile == null
      ? noteVariants(ctx)
      : readFileSync(ctx.variantsFile, 'utf8')
          .split('\n')
          .filter((line) => line.trim() !== '')
          .map((line) => ({command: line.trim(), what: line.trim()}));
  const path = join(ctx.runDir, 'note-variants.txt');
  writeFileSync(path, `${variants.map((v) => v.command).join('\n')}\n`);
  logEvent('note-variants', {path, variants});
  const since = new Date().toISOString();
  const typed = await typeLine(
    ctx,
    t,
    measurePrompt(ctx, path, variants.length),
  );
  if (
    !check(
      'M',
      'the measurement prompt is submitted',
      typed == null,
      typed ?? '',
    )
  )
    return;
  const done = await waitFor(1_200_000, 2000, () => {
    const calls = toolCalls(readTranscript(transcriptPath(t.sessionId)) ?? []);
    const all = variants.every((v) =>
      calls.some((c) => c.command.trim() === v.command && c.result != null),
    );
    const stop = stopAtOrAfter(t.sessionId, since);
    return all || stop != null ? true : null;
  });
  info('M', `waited ${Math.round(done.waitedMs / 1000)} s (${done.kind})`);
  const calls = toolCalls(
    readTranscript(transcriptPath(t.sessionId)) ?? [],
  ).filter((c) => (c.at ?? '') >= since && c.name === 'Bash');
  const rows = variants.map((v) => {
    const call = calls.find((c) => c.command.trim() === v.command);
    return {...noteVerdict(call), variant: v};
  });
  const table = rows.map(
    (row) =>
      `${row.verdict.padEnd(20)}  ${row.variant.what}\n      command: ${row.variant.command}\n      gate:    ${row.evidence}`,
  );
  const unmatched = calls.filter(
    (c) => !variants.some((v) => v.command === c.command.trim()),
  );
  const text = [
    `live-handoff ${ctx.stamp} M: note characters and the sandbox exclusion`,
    `session ${t.sessionId}, transcript ${transcriptPath(t.sessionId)}`,
    `settings: ${ctx.settingsPath ?? '(none)'}`,
    '',
    ...table,
    '',
    `Bash calls that match no variant (${unmatched.length}):`,
    ...unmatched.map(
      (c) => `  ${c.disableSandbox ? '(sandbox off) ' : ''}${c.command}`,
    ),
  ].join('\n');
  writeFileSync(join(ctx.runDir, 'note-table.txt'), `${text}\n`);
  for (const row of rows) {
    logEvent('note-variant', {
      command: row.variant.command,
      evidence: row.evidence,
      verdict: row.verdict,
      what: row.variant.what,
    });
  }
  info(
    'M',
    `the table (also in ${join(ctx.runDir, 'note-table.txt')}):\n${text}`,
  );
  if (ctx.variantsFile != null) {
    // A diagnostic list: the table is the result; its controls are its own.
    check(
      'M',
      'every command in the variants file was measured',
      rows.every((row) => row.verdict !== 'not measured'),
      rows
        .filter((row) => row.verdict === 'not measured')
        .map((row) => `${row.variant.command}: ${row.evidence}`)
        .join('\n'),
    );
    logEvent('scenario-sessions', {
      caller: t.sessionId,
      callerBead: sessionBead(t.sessionId)?.id ?? null,
      scenario: 'M',
    });
    return;
  }
  const control = rows.find((row) =>
    row.variant.what.startsWith('control: plain note in double'),
  );
  check(
    'M',
    'POSITIVE CONTROL: the plain note ran outside the sandbox (the exclusion applies at all)',
    control?.verdict === 'outside the sandbox',
    control?.evidence ?? '(no control row)',
  );
  const original = rows.find((row) =>
    row.variant.what.startsWith('the S1 note'),
  );
  check(
    'M',
    // home-base-mbnjv.10: on the by-path call the S1 note that failed in run
    // 20261029T154357Z (a bun call) runs outside (measured 20261029T162150Z).
    'the S1 note of run 20261029T154357Z ran outside the sandbox on the by-path call',
    original?.verdict === 'outside the sandbox',
    original?.evidence ?? '(no row)',
  );
  check(
    'M',
    'every variant was measured',
    rows.every((row) => row.verdict !== 'not measured'),
    rows
      .filter((row) => row.verdict === 'not measured')
      .map((row) => `${row.variant.what}: ${row.evidence}`)
      .join('\n'),
  );
  logEvent('scenario-sessions', {
    caller: t.sessionId,
    callerBead: sessionBead(t.sessionId)?.id ?? null,
    scenario: 'M',
  });
}

/** T: does a session started in this checkout meet the folder-trust dialog? */
async function trustCheck(ctx: Ctx): Promise<boolean> {
  const sessionId = randomUUID();
  const line = claudeLine({
    model: ctx.model,
    name: `${ctx.markerTag} lh trust check`,
    prompt: null,
    sessionId,
    settingsPath: ctx.settingsPath,
    xdg: null,
  });
  const created = await createWorkspace(
    `${ctx.markerTag} live-handoff ${ctx.stamp} T`,
    line,
    ctx.marker,
    'T',
  );
  if ('reason' in created) {
    check('T', 'the trust-check workspace opens', false, created.reason);
    return false;
  }
  logEvent('session-started', {
    command: line,
    role: 'trust-check',
    scenario: 'T',
    sessionId,
    surfaceId: created.surfaceId,
    workspaceId: created.workspaceId,
  });
  info(
    'T',
    `workspace ${created.workspaceId} (${created.ref}), cwd ${REPO_ROOT}, session ${sessionId} (no prompt: no tokens)`,
  );
  const seen = await waitFor(45_000, 500, async () => {
    const screen = await readScreen(
      created.workspaceId,
      created.surfaceId,
      ctx.marker,
    );
    if (screen.kind !== 'read') return null;
    const verdict = classifySuccessorScreen(screen.text);
    return verdict.kind === 'notYet' ? null : {text: screen.text, verdict};
  });
  let ok = false;
  if (seen.kind !== 'ok') {
    check(
      'T',
      'a session started in this checkout shows its input box, no folder-trust dialog',
      false,
      'neither an input box nor a dialog within 45 s',
    );
  } else {
    ok = check(
      'T',
      'a session started in this checkout shows its input box, no folder-trust dialog',
      seen.value.verdict.kind === 'started',
      `${seen.value.verdict.kind === 'dialog' ? `DIALOG: ${seen.value.verdict.label} (never answered)\n` : ''}after ${Math.round(seen.waitedMs / 1000)} s:\n${lastLines(seen.value.text, 16)}`,
    );
  }
  // The trust check holds an idle Claude Code; close it now, by its id, so it
  // does not count against the gate's live-session cap in the scenarios.
  await closeWorkspace(created.workspaceId, ctx.marker);
  return ok;
}

async function cleanup(stamp: string): Promise<number> {
  if (!/^[0-9TZ]+$/u.test(stamp)) usageExit(`not a run stamp: ${stamp}`);
  const runDir = join(RUNS_DIR, stamp);
  const events = readRunEvents(runDir);
  if (events.length === 0) {
    process.stderr.write(`no run log at ${join(runDir, 'run.jsonl')}\n`);
    return 1;
  }
  currentRun = {
    dir: runDir,
    logPath: join(runDir, 'run.jsonl'),
    outputPath: join(runDir, 'cleanup.txt'),
  };
  const marker = String(
    events.find((event) => event.event === 'run-start')?.text ?? '',
  );
  const ids = [
    ...new Set(
      events
        .filter(
          (event) =>
            event.event === 'workspace-created' && event.workspaceId != null,
        )
        .map((event) => String(event.workspaceId)),
    ),
  ];
  for (const event of events) {
    if (event.event === 'surface-seen' && event.surfaceId != null)
      knownSurfaces.add(event.surfaceId.toUpperCase());
    if (event.event === 'workspace-created' && event.surfaceId != null)
      knownSurfaces.add(event.surfaceId.toUpperCase());
  }
  const refsOnly = events
    .filter(
      (event) =>
        event.event === 'workspace-created' && event.workspaceId == null,
    )
    .map((event) => String((event as {ref?: string}).ref ?? '?'));
  say(
    `🧹 Cleanup of live-handoff run ${stamp} (from ${join(runDir, 'run.jsonl')})`,
  );
  say('');
  say(`  Workspaces this run created, by id (${ids.length}):`);
  for (const id of ids) say(`    ${id}`);
  say('');
  for (const id of ids) fence.workspaces.add(id.toUpperCase());
  for (const id of ids) {
    const result = await closeWorkspace(id, marker);
    logEvent('cleanup', {result, workspaceId: id});
    say(`  ${id}: ${result}`);
  }
  const unresolved = refsOnly.filter(
    (ref) =>
      !events.some(
        (event) =>
          event.event === 'workspace-created' &&
          event.workspaceId != null &&
          (event as {ref?: string}).ref === ref,
      ),
  );
  if (unresolved.length > 0)
    say(
      `  ⚠️ created but never resolved to an id (close by hand after looking): ${unresolved.join(', ')}`,
    );
  const created = events.filter(
    (event) => event.event === 'kill-switch-created',
  );
  const removed = events.some((event) => event.event === 'kill-switch-removed');
  for (const event of created) {
    if (!removed && event.path != null && event.text != null)
      removeKillSwitch(event.path, event.text);
  }
  say('');
  say(
    '  Not deleted (test data, ids in the run log): session beads, message logs, transcripts, Remote Control sessions.',
  );
  return 0;
}

// ---------------------------------------------------------------------------
// B: background work during an exit handoff (home-base-mbnjv.13)
// ---------------------------------------------------------------------------

/** B's subagent prompt and background shell, the same in the prompt and the plan. */
const B_SHELL = 'sleep 100';
const B_AGENT =
  'Run the Bash command sleep 60 (timeout 120000), then reply with the single word done. Run nothing else.';

function backgroundPrompt(ctx: Ctx, title: string): string {
  return `${ctx.markerTag} Live test B of a watcher that must wait for background work. This test deliberately hands off while background work runs: the watcher under test must wait for it. Step 1: run this Bash command exactly as written, as its own call: \`bun run justin-sdk thread title "${title}"\`. Step 2: run this Bash command with run_in_background set to true, exactly as written: \`${B_SHELL}\`. Step 3: start one subagent with the Agent tool (subagent_type general-purpose, model haiku, run_in_background true) with this prompt: "${B_AGENT}" Do not wait for it. Step 4: run this Bash command exactly as written, as its own call, bare, with nothing before or after it: \`${HANDOFF_COMMAND} --note "${successorNote(ctx, 'B')}"\`. Step 5: write a one-line final report and end your turn. Afterwards, whenever a background task notification arrives, reply with the single word noted and run no tools. ${HANDS_OFF}`;
}

interface BackgroundSeen {
  /** Launch records: the tool result's backgroundTaskId or async agentId. */
  launches: {at: string | null; id: string; kind: 'agent' | 'shell'}[];
  /** task-notification records naming a task id, in any record shape. */
  notifications: {
    at: string | null;
    id: string;
    status: string;
    type: string;
  }[];
}

/** B's measurement reader: launches and completions in a transcript, raw. */
function backgroundSeen(path: string): BackgroundSeen {
  const seen: BackgroundSeen = {launches: [], notifications: []};
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return seen;
  }
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const at = typeof record.timestamp === 'string' ? record.timestamp : null;
    const result = record.toolUseResult as Record<string, unknown> | undefined;
    if (result != null && typeof result === 'object') {
      if (typeof result.backgroundTaskId === 'string') {
        seen.launches.push({at, id: result.backgroundTaskId, kind: 'shell'});
      }
      if (
        result.status === 'async_launched' &&
        typeof result.agentId === 'string'
      ) {
        seen.launches.push({at, id: result.agentId, kind: 'agent'});
      }
    }
    for (const match of line.matchAll(
      /<task-notification>\\n<task-id>([^<]+)<\/task-id>[\s\S]*?<status>([^<]+)<\/status>/gu,
    )) {
      seen.notifications.push({
        at,
        id: match[1] ?? '',
        status: match[2] ?? '',
        type: String(record.type),
      });
    }
  }
  return seen;
}

function listDir(path: string): string {
  try {
    const names = readdirSync(path);
    return names.length === 0 ? '(empty)' : names.join(', ');
  } catch (error) {
    return `(unreadable: ${String(error)})`;
  }
}

async function scenarioB(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'B', 'exit');
  if (t == null) return;
  const since = new Date().toISOString();
  const typed = await typeLine(ctx, t, backgroundPrompt(ctx, t.name));
  if (
    !check('B', 'the scenario prompt is submitted', typed == null, typed ?? '')
  )
    return;
  const call = await waitForHandoffCall(t, since, 300_000);
  if (!checkStarted('B', call, 'args') || call == null) return;
  const path = transcriptPath(t.sessionId);
  const handedAt = call.result?.at ?? since;
  const before = backgroundSeen(path);
  const kinds = new Set(
    before.launches.filter((l) => (l.at ?? '') <= handedAt).map((l) => l.kind),
  );
  check(
    'B',
    'a background shell and a background subagent were launched before the handoff',
    kinds.has('shell') && kinds.has('agent'),
    JSON.stringify(before.launches),
  );
  // MEASUREMENT: the old tab's screen while the work runs and the session is idle.
  const idle = await waitFor(120_000, 500, () =>
    stopAtOrAfter(t.sessionId, handedAt) == null ? null : true,
  );
  const screen = await readScreen(t.workspaceId, t.surfaceId, ctx.marker);
  const screenText =
    screen.kind === 'read'
      ? screen.text
      : `(unread: ${JSON.stringify(screen)})`;
  writeFileSync(
    join(ctx.runDir, 'B-screen-idle-running.txt'),
    `${screenText}\n`,
  );
  const base = path.replace(/\.jsonl$/u, '');
  // The shell's output file, as its launch result names it (measured shape).
  const outputFile =
    /Output is being written to: (\S+?\.output)/u.exec(
      readFileSync(path, 'utf8'),
    )?.[1] ?? null;
  const tasksDir =
    outputFile == null
      ? '(no output path in the transcript)'
      : dirname(outputFile);
  info(
    'B',
    [
      `idle after the handoff: ${idle.kind} after ${Math.round(idle.waitedMs / 1000)} s`,
      `screen (also B-screen-idle-running.txt), last 12 lines:`,
      lastLines(screenText, 12),
      `subagents dir: ${listDir(join(base, 'subagents'))}`,
      `tasks dir ${tasksDir}: ${listDir(tasksDir)}`,
    ].join('\n'),
  );
  logEvent('background-measure', {screen: screenText, seen: before, tasksDir});
  const acted = await waitFor(600_000, 2000, () => {
    const events = predecessorEvents(t.sessionId).filter(
      (e) => e.event !== 'started',
    );
    return events.length > 0 ? events : null;
  });
  const after = backgroundSeen(path);
  logEvent('background-after', {seen: after});
  const event = acted.kind === 'ok' ? acted.value[0] : undefined;
  const done = after.launches.map((launch) => {
    const n = after.notifications.find((x) => x.id === launch.id);
    return {...launch, doneAt: n?.at ?? null, status: n?.status ?? null};
  });
  const lastDone = done.reduce<string | null>(
    (max, d) =>
      d.doneAt == null || max == null ? null : d.doneAt > max ? d.doneAt : max,
    '',
  );
  // The watcher's acted line is logged AFTER its verification, so the act's
  // own time is earlier (run 20261029T183321Z): a task the act ended shows
  // as status killed, which is the failure this check exists for.
  const allCompleted =
    done.length > 0 &&
    done.every((d) => d.status === 'completed' && d.doneAt != null);
  check(
    'B',
    'the watcher did not act while background work ran (every task completed, none killed)',
    event != null &&
      allCompleted &&
      lastDone != null &&
      lastDone !== '' &&
      event.at > lastDone,
    [
      `watcher: ${event == null ? `no outcome within ${Math.round(acted.waitedMs / 1000)} s` : `${event.event} at ${event.at}: ${event.detail}`}`,
      ...done.map(
        (d) =>
          `${d.kind} ${d.id}: launched ${d.at ?? '?'}, notified ${d.doneAt ?? '(no notification)'} ${d.status ?? ''}`,
      ),
    ].join('\n'),
  );
  check(
    'B',
    'the watcher acted (exit) once the work finished and the turn after it ended',
    event?.event === 'acted',
    event == null ? '(no outcome)' : `${event.event}: ${event.detail}`,
  );
  logEvent('scenario-sessions', {
    caller: t.sessionId,
    callerBead: sessionBead(t.sessionId)?.id ?? null,
    scenario: 'B',
  });
}

// ---------------------------------------------------------------------------
// C: the session id after /clear and after --resume (home-base-mbnjv.8 F22)
// ---------------------------------------------------------------------------

function idPrompt(ctx: Ctx, label: string): string {
  return `${ctx.markerTag} Live test C (${label}). Step 1: run this Bash command exactly as written, as its own call: \`printenv CLAUDE_CODE_SESSION_ID\`. Step 2: run this Bash command exactly as written, as its own call, bare, with nothing before or after it: \`${HANDOFF_COMMAND} --dry-run --note "${successorNote(ctx, 'C')}"\`. Step 3: write a one-line final report and end your turn. ${HANDS_OFF}`;
}

/** Transcripts in this checkout's project dir modified since `sinceMs` that mention `text`. */
function transcriptsMentioning(text: string, sinceMs: number): string[] {
  const dir = TRANSCRIPT_DIR;
  return readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => join(dir, name))
    .filter((file) => {
      try {
        return (
          Bun.file(file).lastModified >= sinceMs &&
          readFileSync(file, 'utf8').includes(text)
        );
      } catch {
        return false;
      }
    });
}

/** The screen's status-line id once it shows an idle, empty input box. */
async function idleId(
  ctx: Ctx,
  workspaceId: string,
  surfaceId: string,
): Promise<string | null> {
  const got = await waitFor(90_000, 500, async () => {
    const screen = await readScreen(workspaceId, surfaceId, ctx.marker);
    if (screen.kind !== 'read') return null;
    const lines = screenLines(screen.text);
    const box = findInputBox(lines);
    if (
      box == null ||
      workingIndicator(lines) != null ||
      dialogOnScreen(lines) != null
    )
      return null;
    return statusLineIdOf(screen.text);
  });
  return got.kind === 'ok' ? got.value : null;
}

/** One C round: type the prompt into the tab showing `shownId`, read what each id source said. */
async function idRound(
  ctx: Ctx,
  t: Throwaway,
  shownId: string,
  label: string,
): Promise<Record<string, unknown>> {
  const sinceMs = Date.now();
  const typed = await typeLine(
    ctx,
    {...t, sessionId: shownId},
    idPrompt(ctx, label),
  );
  if (typed != null) return {label, typed};
  const needle = `Live test C (${label})`;
  const found = await waitFor(300_000, 2000, () => {
    for (const file of transcriptsMentioning(needle, sinceMs)) {
      const calls = toolCalls(readTranscript(file) ?? []);
      const env = calls.find(
        (c) => c.command.trim() === 'printenv CLAUDE_CODE_SESSION_ID',
      );
      const gate = calls.find(
        (c) =>
          c.command.includes('thread handoff') &&
          (c.at ?? '') >= new Date(sinceMs).toISOString(),
      );
      if (env?.result != null && gate?.result != null) return {env, file, gate};
    }
    return null;
  });
  if (found.kind !== 'ok')
    return {label, problem: 'no printenv and dry-run results within 300 s'};
  const {env, file, gate} = found.value;
  const logs = [t.sessionId, shownId, env.result?.text.trim() ?? '']
    .filter((id, i, all) => id !== '' && all.indexOf(id) === i)
    .map((id) => ({
      id,
      typedLineInItsMessageLog: messageLines(id).some(
        (l) => l.role === 'user' && l.text.includes(needle),
      ),
    }));
  return {
    envVar: env.result?.text.trim(),
    gateLine:
      /Gate:?\s+(.+)/u.exec(gate.result?.text ?? '')?.[1] ??
      gate.result?.text.slice(0, 600),
    label,
    messageLogs: logs,
    statusLineId: shownId,
    transcript: file,
  };
}

/**
 * Type a slash command and run it. The slash menu takes the first Enter (run
 * 20261029T183321Z: the box still held /clear): while the box still holds the
 * command, a second Enter runs it.
 */
async function typeSlash(
  ctx: Ctx,
  t: Throwaway,
  command: string,
): Promise<string | null> {
  const typed = await typeLine(ctx, t, command);
  if (typed != null) return typed;
  await sleep(2000);
  const shown = await readScreen(t.workspaceId, t.surfaceId, ctx.marker);
  const held =
    shown.kind === 'read'
      ? findInputBox(screenLines(shown.text))?.draft.trim()
      : null;
  if (held !== command) return null;
  const entered = await fenced(
    [
      'send-key',
      '--workspace',
      t.workspaceId,
      '--surface',
      t.surfaceId,
      '--',
      'enter',
    ],
    ctx.marker,
  );
  info(
    t.scenario,
    `the box still held ${command} after Enter; a second Enter was sent`,
  );
  return entered.kind === 'failed' ? entered.reason : null;
}

async function scenarioC(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'C', 'measure');
  if (t == null) return;
  const rows: Record<string, unknown>[] = [];
  rows.push(await idRound(ctx, t, t.sessionId, 'start'));
  const clear = await typeSlash(ctx, t, '/clear');
  check('C', '/clear is typed and run', clear == null, clear ?? '');
  const cleared = await idleId(ctx, t.workspaceId, t.surfaceId);
  info('C', `after /clear the status line shows ${cleared ?? '(nothing)'}`);
  if (cleared != null) rows.push(await idRound(ctx, t, cleared, 'after clear'));
  const resumeId = cleared ?? t.sessionId;
  const exit = await typeSlash(ctx, {...t, sessionId: resumeId}, '/exit');
  check('C', '/exit is typed', exit == null, exit ?? '');
  await sleep(5000);
  const line = [
    'claude',
    '--model',
    ctx.model,
    '--permission-mode',
    'auto',
    '--resume',
    resumeId,
    ...(ctx.settingsPath == null ? [] : ['--settings', ctx.settingsPath]),
  ]
    .map(zshWord)
    .join(' ');
  const created = await createWorkspace(
    `${ctx.markerTag} live-handoff ${ctx.stamp} C resume`,
    line,
    ctx.marker,
    'C',
  );
  if ('reason' in created) {
    check('C', 'the resume workspace opens', false, created.reason);
  } else {
    logEvent('session-started', {
      command: line,
      role: 'resumed',
      scenario: 'C',
      surfaceId: created.surfaceId,
      workspaceId: created.workspaceId,
    });
    const resumed = await idleId(ctx, created.workspaceId, created.surfaceId);
    info(
      'C',
      `after --resume ${resumeId} the status line shows ${resumed ?? '(nothing)'}`,
    );
    const r: Throwaway = {...t, ...created};
    if (resumed != null)
      rows.push(await idRound(ctx, r, resumed, 'after resume'));
  }
  const text = JSON.stringify(rows, null, 2);
  writeFileSync(join(ctx.runDir, 'C-session-ids.json'), `${text}\n`);
  logEvent('session-ids', {rows});
  info('C', `the measurement (also C-session-ids.json):\n${text}`);
  check(
    'C',
    'all three rounds were measured',
    rows.length === 3 && rows.every((row) => 'gateLine' in row),
    text,
  );
  logEvent('scenario-sessions', {
    caller: t.sessionId,
    callerBead: sessionBead(t.sessionId)?.id ?? null,
    scenario: 'C',
  });
}

// ---------------------------------------------------------------------------
// K: do a skill's frontmatter hooks fire? (home-base-6n7my.2.2)
// ---------------------------------------------------------------------------

const PROBE_SKILL = 'hook-probe';
const PROBE_EVENTS = ['Stop', 'PostToolUse', 'UserPromptSubmit'] as const;

/**
 * A scratch directory holding one small test skill. Each event's hook appends the
 * event and its payload to hooks.jsonl there, so the answer comes from a file and
 * not from what the session says. No beads and no repo hooks: nothing here can
 * mark anything. It lives in the run directory, so the checkout's folder trust
 * covers it, and tmp/ is gitignored.
 */
function writeProbeScratch(ctx: Ctx, path: string): string {
  const scratch = join(ctx.runDir, `K-${path}`);
  const skillDir = join(scratch, '.claude', 'skills', PROBE_SKILL);
  mkdirSync(skillDir, {recursive: true});
  const hook = join(scratch, 'hook.sh');
  writeFileSync(
    hook,
    [
      '#!/bin/sh',
      `# ${ctx.markerTag} a test hook of the live-handoff K scenario.`,
      `printf '{"event":"%s","at":"%s","payload":%s}\\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(tr -d '\\n')" >> '${join(scratch, 'hooks.jsonl')}'`,
      '',
    ].join('\n'),
  );
  chmodSync(hook, 0o755);
  const entries = PROBE_EVENTS.flatMap((event) => [
    `  ${event}:`,
    ...(event === 'PostToolUse'
      ? ["    - matcher: '*'", '      hooks:']
      : ['    - hooks:']),
    '        - type: command',
    `          command: '${hook} ${event}'`,
  ]);
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    [
      '---',
      `name: ${PROBE_SKILL}`,
      `description: '${ctx.markerTag} A test skill for a live test. Load it only when a prompt says to.'`,
      'hooks:',
      ...entries,
      '---',
      '',
      `${ctx.markerTag} When this skill loads, reply with the single word loaded. Run no tools.`,
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(scratch, '.claude', 'settings.json'),
    `${JSON.stringify({permissions: {allow: ['Skill', 'Bash(echo:*)']}}, null, 2)}\n`,
  );
  return scratch;
}

interface ProbeHookLine {
  agentId: string | null;
  at: string | null;
  event: string;
  raw: string;
}

/** Every line the test hook wrote. A line that does not parse is kept as raw. */
function readProbeHooks(scratch: string): ProbeHookLine[] {
  let text: string;
  try {
    text = readFileSync(join(scratch, 'hooks.jsonl'), 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((raw) => {
      try {
        const line = JSON.parse(raw) as {
          at?: string;
          event?: string;
          payload?: {agent_id?: string};
        };
        return {
          agentId: line.payload?.agent_id ?? null,
          at: line.at ?? null,
          event: line.event ?? '(no event)',
          raw,
        };
      } catch {
        return {agentId: null, at: null, event: '(unparsed)', raw};
      }
    });
}

/** The time of each ended turn: Claude Code's turn_duration records. */
function endedTurns(transcript: string): string[] {
  return (readTranscript(transcript) ?? [])
    .filter(
      (record) =>
        record.type === 'system' && record.subtype === 'turn_duration',
    )
    .map((record) => record.timestamp ?? '');
}

async function probeRound(input: {
  label: string;
  scratch: string;
  send: () => Promise<null | string>;
  transcript: string;
}): Promise<null | Record<string, unknown>> {
  const {label, scratch, transcript} = input;
  const turnsBefore = endedTurns(transcript).length;
  const hooksBefore = readProbeHooks(scratch).length;
  const sent = await input.send();
  if (
    !check('K', `${label}: the prompt is submitted`, sent == null, sent ?? '')
  ) {
    return null;
  }
  const ended = await waitFor(180_000, 1000, () =>
    endedTurns(transcript).length > turnsBefore ? true : null,
  );
  if (!check('K', `${label}: the turn ends`, ended.kind === 'ok', transcript)) {
    return null;
  }
  // A hook may still be running when the record lands.
  await sleep(5000);
  const lines = readProbeHooks(scratch).slice(hooksBefore);
  return {
    hooks: lines.map((line) => ({
      agentId: line.agentId,
      at: line.at,
      event: line.event,
    })),
    round: label,
    turnEndedAt: endedTurns(transcript).at(-1) ?? null,
  };
}

async function probePath(
  ctx: Ctx,
  path: 'tool' | 'typed',
): Promise<Record<string, unknown>> {
  const scratch = writeProbeScratch(ctx, path);
  const sessionId = randomUUID();
  const name = `${ctx.markerTag} lh K ${path}`;
  const line = claudeLine({
    model: ctx.model,
    name,
    prompt: null,
    sessionId,
    settingsPath: null,
    xdg: null,
  });
  const created = await createWorkspace(
    `${ctx.markerTag} live-handoff ${ctx.stamp} K ${path}`,
    line,
    ctx.marker,
    'K',
    scratch,
  );
  if ('reason' in created) {
    check('K', `${path}: the workspace opens`, false, created.reason);
    return {path, stopped: 'the workspace did not open'};
  }
  const t: Throwaway = {name, scenario: 'K', sessionId, ...created};
  const transcript = join(
    CLAUDE_DIR,
    'projects',
    projectSlug(scratch),
    `${sessionId}.jsonl`,
  );
  logEvent('session-started', {
    command: line,
    role: 'probe',
    scenario: 'K',
    sessionId,
    surfaceId: created.surfaceId,
    transcript,
    workspaceId: created.workspaceId,
  });
  info(
    'K',
    `${path}: session ${sessionId}, scratch ${scratch}\ntranscript ${transcript}`,
  );
  const up = await waitFor(60_000, 500, async () => {
    const screen = await readScreen(t.workspaceId, t.surfaceId, ctx.marker);
    if (screen.kind !== 'read') return null;
    const verdict = classifySuccessorScreen(screen.text);
    if (verdict.kind === 'dialog')
      return {dialog: verdict.label, text: screen.text};
    return statusLineIdOf(screen.text) === sessionId
      ? {dialog: null, text: screen.text}
      : null;
  });
  if (
    !check(
      'K',
      `${path}: Claude Code starts in the scratch directory with no dialog (never answered)`,
      up.kind === 'ok' && up.value.dialog == null,
      up.kind === 'ok'
        ? `${up.value.dialog ?? ''}\n${lastLines(up.value.text, 30)}`
        : 'no input box within 60 s',
    )
  ) {
    return {path, stopped: 'the session did not come up'};
  }
  const rounds: Record<string, unknown>[] = [];
  const steps: {label: string; send: () => Promise<null | string>}[] = [
    {
      // The control: the skill is on disk and not loaded yet.
      label: `${path} turn 0, skill not loaded`,
      send: () =>
        typeLine(
          ctx,
          t,
          `${ctx.markerTag} Reply with the single word zero. Run no tools.`,
        ),
    },
    {
      label: `${path} turn 1, skill loads`,
      send: () =>
        path === 'typed'
          ? typeSlash(ctx, t, `/${PROBE_SKILL}`)
          : typeLine(
              ctx,
              t,
              `${ctx.markerTag} Load the skill ${PROBE_SKILL} with the Skill tool now, and follow what it says.`,
            ),
    },
    {
      label: `${path} turn 2, a later turn`,
      send: () =>
        typeLine(
          ctx,
          t,
          `${ctx.markerTag} Run this Bash command: echo probe. Then reply with the single word second.`,
        ),
    },
  ];
  for (const step of steps) {
    const round = await probeRound({
      label: step.label,
      scratch,
      send: step.send,
      transcript,
    });
    if (round == null) break;
    rounds.push(round);
  }
  const records = readTranscript(transcript) ?? [];
  const skillCalls = toolCalls(records).filter((call) => call.name === 'Skill');
  const slashSeen = records.some((record) =>
    textOf(record.message?.content).includes(
      `<command-name>/${PROBE_SKILL}</command-name>`,
    ),
  );
  check(
    'K',
    path === 'typed'
      ? 'typed: the transcript shows the slash command, and no Skill tool call'
      : 'tool: the transcript shows a Skill tool call, and no slash command',
    path === 'typed'
      ? slashSeen && skillCalls.length === 0
      : !slashSeen && skillCalls.length > 0,
    `slash command seen: ${slashSeen}; Skill tool calls: ${skillCalls.length}`,
  );
  logEvent('scenario-sessions', {caller: sessionId, scenario: 'K'});
  return {path, rounds, sessionId, skillCalls: skillCalls.length, slashSeen};
}

async function scenarioK(ctx: Ctx): Promise<void> {
  const version = spawnSync('claude', ['--version'], {encoding: 'utf8'});
  const paths = [await probePath(ctx, 'typed'), await probePath(ctx, 'tool')];
  const text = JSON.stringify(
    {claudeCode: (version.stdout ?? '').trim(), paths},
    null,
    2,
  );
  writeFileSync(join(ctx.runDir, 'K-skill-hooks.json'), `${text}\n`);
  logEvent('skill-hooks', {paths});
  info('K', `the measurement (also K-skill-hooks.json):\n${text}`);
  check(
    'K',
    'both paths ran all three turns',
    paths.every(
      (path) => Array.isArray(path.rounds) && path.rounds.length === 3,
    ),
    '',
  );
}

// ---------------------------------------------------------------------------
// N: the mayor mark and the handoff numbers, end to end (home-base-6n7my.2.3 F5)
// ---------------------------------------------------------------------------

/**
 * Non-ASCII first, so it survives the cut: this also proves home-base-y0gdz. It is
 * set by the harness, not typed by a session, so the bytes are known.
 */
function mayorTitle(ctx: Ctx): string {
  return `\u2014\u{1f600} ${ctx.markerTag}`;
}

function mayorTag(): string {
  const tag = resolveRepoTag({
    checkout: REPO_ROOT,
    env: process.env,
    repo: 'home-base',
  });
  return tag;
}

/** Set a throwaway's own bead title, so it names its workspace. */
function titleThrowaway(t: Throwaway, title: string): string | null {
  const bead = sessionBead(t.sessionId);
  if (bead == null) return `session ${t.sessionId} has no bead`;
  const written = brUpdate({db: bead.db, env: process.env}, bead.id, {
    removeLabels: ['auto-title'],
    title,
  });
  return written.kind === 'failed' ? 'br update failed' : null;
}

/** The newest custom-title record in a session's transcript, as stored. */
function customTitleOf(sessionId: string): null | string {
  const titles = (readTranscript(transcriptPath(sessionId)) ?? [])
    .filter((record) => record.type === 'custom-title')
    .map((record) => record.customTitle);
  const newest = titles.at(-1);
  return typeof newest === 'string' ? newest : null;
}

/** One successor: its tab, its link, and every record that must carry its marks. */
async function checkSuccessor(
  ctx: Ctx,
  input: {
    caller: Throwaway;
    number: number;
    olderSurfaces: readonly string[];
    title: string;
  },
): Promise<null | Throwaway> {
  const {caller, olderSurfaces, number, title} = input;
  const label = handoffNumberText(number);
  const tab = await waitForSuccessorTab(ctx, caller, 90_000, olderSurfaces);
  if (
    !check(
      'N',
      `${label}: a new tab opens running Claude Code, with no dialog`,
      tab != null && tab.dialog == null && tab.sessionId != null,
      tab == null
        ? 'no new tab within 90 s'
        : `${tab.dialog ?? ''} session ${tab.sessionId ?? '?'}`,
    ) ||
    tab?.sessionId == null
  ) {
    return null;
  }
  const successorId = tab.sessionId;
  const link = await waitForLink(caller, 240_000);
  if (
    !check(
      'N',
      `${label}: the successor links`,
      link != null,
      `caller ${caller.sessionId}`,
    ) ||
    link == null
  ) {
    return null;
  }
  const {labels} = link.successor;
  check(
    'N',
    `${label}: its bead has session-role:mayor and handoff-number:${number}`,
    labels.includes(MAYOR_ROLE_LABEL) &&
      labels.includes(`${HANDOFF_NUMBER_LABEL_PREFIX}${number}`),
    labels.join(', '),
  );
  const first = await waitForFirstPrompt(successorId);
  const kickoff = first.text ?? '';
  const sentence = mayorSuccessorSentence([MAYOR_ROLE_LABEL]) ?? '';
  check(
    'N',
    `${label}: its kickoff starts with the opening and holds the mayor sentence`,
    kickoff.startsWith(KICKOFF_OPENING) && kickoff.includes(sentence),
    `${first.waited}\n${kickoff.slice(0, 700)}`,
  );
  const marks = {handoff: number, mayor: true};
  const launchName = sessionName(mayorTag(), title, marks);
  const stored = await waitFor(60_000, 1000, () => customTitleOf(successorId));
  const custom = stored.kind === 'ok' ? stored.value : null;
  check(
    'N',
    `${label}: its custom-title record is the marked name, byte for byte`,
    custom === launchName,
    `custom-title: ${JSON.stringify(custom)}\nexpected:     ${JSON.stringify(launchName)}`,
  );
  logEvent('custom-title', {
    customTitle: custom,
    number,
    sessionId: successorId,
  });
  const workspaceName = sessionDisplayName(mayorTag(), title, marks);
  const named = await waitFor(180_000, 3000, async () => {
    const tree = await readWorkspace(caller.workspaceId, ctx.marker);
    if (tree.kind !== 'read') return null;
    const own = tree.view.surfaces.find(
      (surface) => surface.id.toUpperCase() === tab.surfaceId.toUpperCase(),
    );
    // This harness named the workspace, and a name the tool did not set is kept
    // in parentheses after the tool's part (workspace-name.ts, rule 4).
    const shown = tree.view.title ?? '';
    const shows =
      shown === workspaceName || shown.startsWith(`${workspaceName} (`);
    return shows && own?.title === launchName
      ? {tab: own.title, workspace: shown}
      : null;
  });
  const seen = await readWorkspace(caller.workspaceId, ctx.marker);
  check(
    'N',
    `${label}: the workspace and its tab carry the same marks`,
    named.kind === 'ok',
    seen.kind === 'read'
      ? `workspace: "${seen.view.title ?? ''}"\ntabs: ${seen.view.surfaces.map((surface) => `"${surface.title}"`).join(', ')}\nexpected workspace "${workspaceName}", tab "${launchName}"`
      : seen.reason,
  );
  logEvent('scenario-sessions', {
    caller: caller.sessionId,
    callerBead: link.caller.id,
    scenario: 'N',
    successor: successorId,
    successorBead: link.successor.id,
    successorSurface: tab.surfaceId,
  });
  return {
    name: launchName,
    ref: caller.ref,
    scenario: 'N',
    sessionId: successorId,
    surfaceId: tab.surfaceId,
    workspaceId: caller.workspaceId,
  };
}

function mayorHandoffPrompt(ctx: Ctx, step: string): string {
  return `${ctx.markerTag} Live test N. ${step} Run this Bash command exactly as written, as its own call, bare, with nothing before or after it: \`${HANDOFF_COMMAND} --note "${successorNote(ctx, 'N')}"\`. Then write a one-line final report and end your turn. ${HANDS_OFF}`;
}

async function scenarioN(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'N', 'keep');
  if (t == null) return;
  const title = mayorTitle(ctx);
  const titled = titleThrowaway(t, title);
  if (
    !check('N', 'the throwaway gets its title', titled == null, titled ?? '')
  ) {
    return;
  }
  const since = new Date().toISOString();
  const typed = await typeLine(
    ctx,
    t,
    mayorHandoffPrompt(
      ctx,
      'First run this Bash command exactly as written, as its own call: `bun run justin-sdk thread mark --mayor`. Then:',
    ),
  );
  if (!check('N', 'the prompt is submitted', typed == null, typed ?? ''))
    return;
  const call = await waitForHandoffCall(t, since, 300_000);
  if (!checkStarted('N', call, 'args')) return;
  const marked = sessionBead(t.sessionId)?.labels ?? [];
  check(
    'N',
    'thread mark --mayor labelled the first session',
    marked.includes(MAYOR_ROLE_LABEL),
    marked.join(', '),
  );
  const first = await checkSuccessor(ctx, {
    caller: t,
    number: 1,
    olderSurfaces: [],
    title,
  });
  if (first == null) return;
  // Its first turn must end before anything is typed into it.
  const ended = await waitFor(300_000, 1000, () =>
    stopAtOrAfter(first.sessionId, ''),
  );
  if (
    !check('N', 'H1: its first turn ends', ended.kind === 'ok', first.sessionId)
  ) {
    return;
  }
  const since2 = new Date().toISOString();
  const typed2 = await typeLine(
    ctx,
    first,
    mayorHandoffPrompt(ctx, 'Now hand off again.'),
  );
  if (
    !check('N', 'H1: the prompt is submitted', typed2 == null, typed2 ?? '')
  ) {
    return;
  }
  const call2 = await waitForHandoffCall(first, since2, 300_000);
  if (!checkStarted('N', call2, 'args')) return;
  const second = await checkSuccessor(ctx, {
    caller: first,
    number: 2,
    olderSurfaces: [t.surfaceId],
    title,
  });
  if (second == null) return;
  info(
    'N',
    `custom-title of H1: ${JSON.stringify(customTitleOf(first.sessionId))}\ncustom-title of H2: ${JSON.stringify(customTitleOf(second.sessionId))}`,
  );
}

// ---------------------------------------------------------------------------
// V: a private session's successor is private from its first prompt
// (home-base-eckbt)
// ---------------------------------------------------------------------------

function privateHandoffPrompt(ctx: Ctx): string {
  return `${ctx.markerTag} Live test V of a private session's handoff. Step 1: run this Bash command exactly as written, as its own call: \`bun run justin-sdk thread private\`. Step 2: run this Bash command exactly as written, as its own call, bare, with nothing before or after it: \`${HANDOFF_COMMAND} --note "${successorNote(ctx, 'V')}"\`. ${RETRY_ON_4} Step 3: write a one-line final report and end your turn. ${HANDS_OFF}`;
}

/** The ps line of the claude process started as `sessionId`, or why not. */
function claudeProcessOf(sessionId: string): {
  line: null | string;
  why: string;
} {
  const ps = spawnSync('ps', ['-axww', '-o', 'pid=,command='], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 15_000,
  });
  if (ps.status !== 0) {
    return {
      line: null,
      why: `ps exited ${String(ps.status)}: ${lastLines(ps.stderr ?? '', 3)}`,
    };
  }
  const line = claudeProcessLine(ps.stdout ?? '', sessionId);
  return {
    line,
    why:
      line == null
        ? `no process whose arguments hold claude and --session-id ${sessionId}`
        : '',
  };
}

async function scenarioV(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'V', 'keep');
  if (t == null) return;
  const since = new Date().toISOString();
  const typed = await typeLine(ctx, t, privateHandoffPrompt(ctx));
  if (
    !check('V', 'the scenario prompt is submitted', typed == null, typed ?? '')
  )
    return;
  const call = await waitForHandoffCall(t, since, 300_000);
  const calls = toolCalls(readTranscript(transcriptPath(t.sessionId)) ?? []);
  const privateCall = calls.find(
    (entry) =>
      entry.name === 'Bash' &&
      entry.command.includes('thread private') &&
      (entry.at ?? '') >= since,
  );
  const ownMark = readSessionMark(t.sessionId, process.env);
  logEvent('private-mark', {
    path: privateMarkPath(t.sessionId, process.env),
    role: 'caller',
    scenario: 'V',
    sessionId: t.sessionId,
  });
  check(
    'V',
    'thread private ran as its own call and marked the old session private',
    privateCall != null &&
      !privateCall.command.includes('thread handoff') &&
      ownMark.kind === 'marked',
    `call: ${privateCall?.command ?? '(none)'}\nmark: ${ownMark.kind === 'marked' ? ownMark.path : ownMark.kind === 'unknown' ? `unknown (${ownMark.reason})` : `none at ${privateMarkPath(t.sessionId, process.env)}`}`,
  );
  if (!checkStarted('V', call, 'args') || call == null) return;
  const output = call.result?.text ?? '';
  const named = privateStartIds(output);
  const privateLine = outputField(output, 'Private');
  check(
    'V',
    'the handoff output names the successor private and gives claude --session-id <uuid>',
    named.length === 1 && privateLine != null,
    `Private line: ${privateLine ?? '(none)'}\nids after claude --session-id: ${listOr(named, ', ', 'none')}`,
  );
  const childId = named.length === 1 ? (named[0] ?? null) : null;
  if (childId == null) return;
  const childMarkPath = privateMarkPath(childId, process.env);
  logEvent('private-mark', {
    path: childMarkPath,
    role: 'successor',
    scenario: 'V',
    sessionId: childId,
  });
  const blockPath = join(
    resolveThreadsStateDir(process.env),
    'handoffs',
    `${t.sessionId}.md`,
  );
  const block = readText(blockPath);
  const inBlock = block == null ? [] : privateStartIds(block);
  check(
    'V',
    'the handoff block file names the same claude --session-id',
    inBlock.length === 1 && inBlock[0] === childId,
    `${blockPath}: ${block == null ? 'not readable' : `ids ${listOr(inBlock, ', ', 'none')}`}`,
  );
  const tab = await waitForSuccessorTab(ctx, t, 90_000);
  if (
    !check(
      'V',
      'a new tab opens in the SAME workspace running Claude Code, with no dialog (never answered)',
      tab != null && tab.dialog == null && tab.sessionId != null,
      tab == null
        ? 'no second tab showing another session within 90 s'
        : tab.dialog == null
          ? `tab ${tab.surfaceId}, status line ⌗ ${tab.sessionId ?? '?'}`
          : `${tab.dialog}:\n${lastLines(tab.screen, 30)}`,
    ) ||
    tab?.sessionId == null
  ) {
    return;
  }
  check(
    'V',
    'the successor runs as exactly that id (its status line)',
    tab.sessionId === childId,
    `status line ⌗ ${tab.sessionId}; the output named ${childId}`,
  );
  const process_ = claudeProcessOf(childId);
  check(
    'V',
    "its claude process got --session-id <uuid> together with --remote-control and --name (the typed line's combination)",
    process_.line != null && hasSuccessorFlags(process_.line),
    process_.line == null ? process_.why : process_.line.slice(0, 700),
  );
  const files = await waitFor(120_000, 1000, () =>
    existsSync(transcriptPath(childId)) && messageLines(childId).length > 0
      ? true
      : null,
  );
  check(
    'V',
    "its transcript file and the hooks' message log carry that id",
    files.kind === 'ok',
    `transcript ${transcriptPath(childId)}: ${existsSync(transcriptPath(childId)) ? 'exists' : 'absent'}\nmessage log ${messageLogPath(childId)}: ${messageLines(childId).length} lines`,
  );
  const markText = readText(childMarkPath);
  const mark = markText == null ? null : privateMarkFields(markText);
  check(
    'V',
    "its private mark exists and its inheritedFrom is the old session's id",
    mark?.sessionId === childId && mark.inheritedFrom === t.sessionId,
    `${childMarkPath}: ${markText == null ? 'not readable' : `sessionId ${mark?.sessionId ?? '?'}, inheritedFrom ${mark?.inheritedFrom ?? '(none)'}`}; old session ${t.sessionId}`,
  );
  const link = await waitForLink(t, 240_000);
  const back =
    link == null
      ? null
      : labelTarget(link.successor.labels, CONTINUES_LABEL_PREFIX);
  const ownBead = sessionBead(childId);
  check(
    'V',
    "the successor's bead carries continues: the old session's bead (the old tab's after-handoff steps still find the link)",
    back === link?.caller.id && ownBead?.id === link.successor.id,
    link == null
      ? `no continued-by: label on the old session's bead within 240 s`
      : `${link.caller.id} continued-by:${link.successor.id}; ${link.successor.id} continues:${back ?? '(missing)'}; the bead of session ${childId}: ${ownBead?.id ?? '(not found)'}`,
  );
  // Its first turn ends, so the capture of its prompt and of its Stop have run.
  const ended = await waitFor(300_000, 1000, () => stopAtOrAfter(childId, ''));
  const captured = await waitFor(120_000, 2000, () => {
    const runs = captureRunsOf(
      readText(captureRunLogPath(process.env)) ?? '',
      childId,
    );
    return runs.some((run) => run.outcome === 'private') ? runs : null;
  });
  const runs =
    captured.kind === 'ok'
      ? captured.value
      : captureRunsOf(readText(captureRunLogPath(process.env)) ?? '', childId);
  check(
    'V',
    'its capture recorded a private outcome and never applied (capture.jsonl)',
    runs.some((run) => run.outcome === 'private') &&
      !runs.some((run) => run.outcome === 'applied'),
    `first turn ended: ${ended.kind === 'ok' ? (ended.value.at ?? '?') : 'not within 300 s'}\n${captureRunLogPath(process.env)}: ${listOr(
      runs.map((run) => `${run.at ?? '?'} ${run.outcome}`),
      '; ',
      'no run for this session',
    )}`,
  );
  // Only metadata.sessionId is read: other records' text stays unread.
  const exportPath = join(
    threadsRepoDir(process.env),
    '.beads',
    'issues.jsonl',
  );
  const exported = readText(exportPath);
  const ids = exported == null ? null : threadsExportSessionIds(exported);
  check(
    'V',
    'the threads repo holds no record of the successor (metadata.sessionId)',
    ids?.unreadable === 0 && !ids.ids.has(childId),
    ids == null
      ? `${exportPath} could not be read`
      : `${exportPath}: ${ids.ids.size} session ids read, ${ids.unreadable} lines unreadable\nsuccessor ${childId}: ${ids.ids.has(childId) ? 'PRESENT' : 'absent'}\ncontrol, the old session ${t.sessionId} (its first turn ran before thread private): ${ids.ids.has(t.sessionId) ? 'present' : 'absent'}`,
  );
  logEvent('scenario-sessions', {
    caller: t.sessionId,
    callerBead: link?.caller.id ?? null,
    scenario: 'V',
    successor: childId,
    successorBead: link?.successor.id ?? null,
    successorSurface: tab.surfaceId,
  });
}

// ---------------------------------------------------------------------------
// F: the real mayor skill's frontmatter hook marks a session (home-base-6n7my.2.2)
// ---------------------------------------------------------------------------

async function scenarioF(ctx: Ctx): Promise<void> {
  const t = await startThrowaway(ctx, 'F', 'measure');
  if (t == null) return;
  const titled = titleThrowaway(t, `${ctx.markerTag} lh F`);
  if (
    !check('F', 'the throwaway gets its title', titled == null, titled ?? '')
  ) {
    return;
  }
  const before = sessionBead(t.sessionId)?.labels ?? [];
  check(
    'F',
    'the control: no mayor label before the skill loads',
    !before.includes(MAYOR_ROLE_LABEL),
    before.join(', '),
  );
  const typed = await typeSlash(
    ctx,
    t,
    `/mayor ${ctx.markerTag} Live test of this skill's hook. Reply with the single word ready. Run no tools and file nothing.`,
  );
  if (
    !check('F', 'the typed /mayor is submitted', typed == null, typed ?? '')
  ) {
    return;
  }
  const labelled = await waitFor(180_000, 2000, () =>
    (sessionBead(t.sessionId)?.labels ?? []).includes(MAYOR_ROLE_LABEL)
      ? true
      : null,
  );
  const records = readTranscript(transcriptPath(t.sessionId)) ?? [];
  check(
    'F',
    'the Stop hook labelled the session, with no command from the session',
    labelled.kind === 'ok' &&
      !toolCalls(records).some((call) => call.command.includes('thread mark')),
    `after ${labelled.kind === 'ok' ? Math.round(labelled.waitedMs / 1000) : '?'} s; labels: ${(sessionBead(t.sessionId)?.labels ?? []).join(', ')}`,
  );
  const named = await waitFor(120_000, 3000, async () => {
    const tree = await readWorkspace(t.workspaceId, ctx.marker);
    // home-base-1rxt0.2 D2: the mark is read with the one parser, either spelling.
    return tree.kind === 'read' &&
      parseSessionName(tree.view.title ?? '')?.marks.mayor === true
      ? tree.view.title
      : null;
  });
  check(
    'F',
    'cmux shows the mark on the workspace',
    named.kind === 'ok',
    named.kind === 'ok' ? (named.value ?? '') : 'no [MAYOR] name within 120 s',
  );
  logEvent('scenario-sessions', {caller: t.sessionId, scenario: 'F'});
}

// ---------------------------------------------------------------------------
// X: thread handoff by compaction, started by the compact-handoff mod
// (home-base-13h2s.7.11, epic home-base-13h2s.7 D3c)
// ---------------------------------------------------------------------------

/** The mod, from this checkout; only X's throwaway loads it (--plugin-dir). */
const COMPACT_MOD_DIR = join(REPO_ROOT, 'mods', 'compact-handoff');

/** The guidance's eight headings (templates/compaction/guidance.md, D8). */
const GUIDANCE_HEADINGS = [
  "Justin's words",
  'Requests',
  'Open questions',
  'Decisions',
  'Do not redo',
  'Work in flight',
  'current step',
  'Identifiers',
] as const;

/** home-base-ej8ag.5 I6: where the title probe logs every payload it saw. */
function titleProbeLog(ctx: Ctx, id: CompactScenario): string {
  return join(ctx.runDir, `${id}-title-probe.jsonl`);
}

/** Route a's title: a SessionStart hook on source compact. */
function probeTitleA(ctx: Ctx): string {
  return `${ctx.markerTag} probe a SessionStart compact`;
}

/** Route b's title: a UserPromptSubmit hook on the mod's continue prompt. */
function probeTitleB(ctx: Ctx): string {
  return `${ctx.markerTag} probe b UserPromptSubmit continue`;
}

function compactNote(ctx: Ctx): string {
  return `TEST_DATA_DELETABLE ${ctx.marker} live compaction test`;
}

/**
 * Short on purpose: a prompt taller than the input box scrolls it ("↑ 1 more"
 * in its top border), which findInputBox does not read as the box, so typeLine
 * never sees the text arrive (run 20261202T070946Z).
 */
function compactPrompt(ctx: Ctx, id: CompactScenario): string {
  return `${ctx.markerTag} Live test ${id}. Run this Bash command exactly as written, bare, as its own call: \`${HANDOFF_COMMAND} --note "${compactNote(ctx)}"\`. Then end your turn with the summary it prints. If a later message names a command, run it once, exactly as written, then end your turn with one line. Run nothing else, do not run git and edit no file.`;
}

/**
 * The compact-handoff mod folder that CLAUDE_CODE_PLUGIN_DIRS already loads
 * into every session, or null. When there is one, X, Y and Z pass no
 * --plugin-dir, and the throwaway runs that mod, not this checkout's.
 */
function compactModLoadedByUser(): null | string {
  return (
    (process.env.CLAUDE_CODE_PLUGIN_DIRS ?? '')
      .split(':')
      .find((dir) => dir.replace(/\/+$/u, '').endsWith('/compact-handoff')) ??
    null
  );
}

/** Z's first prompt: a turn that does nothing, so that it can end. */
function noOpPrompt(ctx: Ctx): string {
  return `${ctx.markerTag} Live test Z. Reply with the single word ok. Run no tools.`;
}

/**
 * Z (home-base-i1btk.3.1, D10). The throwaway started with no prompt, so its
 * mod has ended no turn and has not yet looked at the marker. The harness
 * deletes the marker session.start wrote, which leaves the state of a
 * resumed session: the mod loaded and no marker. The first turn's end must
 * write it, with writtenBy "turn.complete". Deleting it after a turn had
 * ended would prove nothing: the mod looks at the marker once per session.
 * Returns whether every check passed.
 */
async function markerRewrittenByTurn(ctx: Ctx, t: Throwaway): Promise<boolean> {
  const id = 'Z';
  const markerPath = modMarkerPath(process.env, t.sessionId);
  const started = await waitFor(60_000, 500, () =>
    existsSync(markerPath) ? true : null,
  );
  const startText = readText(markerPath);
  let startSession: unknown = null;
  try {
    startSession =
      startText == null
        ? null
        : (JSON.parse(startText) as Record<string, unknown>).sessionId;
  } catch {
    startSession = null;
  }
  // The marker is deleted only when it is this throwaway's own (test data).
  if (
    !check(
      id,
      'the mod loaded: session.start wrote the marker, naming this throwaway',
      started.kind === 'ok' && startSession === t.sessionId,
      `${markerPath}\n${startText ?? '(absent after 60 s)'}`,
    )
  ) {
    return false;
  }
  rmSync(markerPath);
  logEvent('marker-deleted', {
    path: markerPath,
    scenario: id,
    sessionId: t.sessionId,
    text: startText,
  });
  if (
    !check(
      id,
      'the harness deleted that marker before the first turn (this run’s test data)',
      !existsSync(markerPath),
      markerPath,
    )
  ) {
    return false;
  }

  const since = new Date().toISOString();
  const typed = await typeLine(ctx, t, noOpPrompt(ctx));
  if (!check(id, 'the no-op prompt is submitted', typed == null, typed ?? '')) {
    return false;
  }
  const turn = await waitFor(240_000, 1000, () =>
    stopAtOrAfter(t.sessionId, since) == null ? null : sessionBead(t.sessionId),
  );
  if (
    !check(
      id,
      'the no-op turn ends and the session bead is filed',
      turn.kind === 'ok',
      `after ${Math.round(turn.waitedMs / 1000)} s: an ended turn is ${stopAtOrAfter(t.sessionId, since) == null ? 'absent' : 'present'}; session bead ${sessionBead(t.sessionId)?.id ?? 'not found'}`,
    )
  ) {
    return false;
  }

  // The mod writes the marker after the turn has ended, so it may lag it.
  const back = await waitFor(30_000, 500, () => readText(markerPath));
  let written: Record<string, unknown> | null = null;
  try {
    written =
      back.kind === 'ok'
        ? (JSON.parse(back.value) as Record<string, unknown>)
        : null;
  } catch {
    written = null;
  }
  return check(
    id,
    'the marker is back once that turn ended, written by turn.complete',
    written?.writtenBy === 'turn.complete' && written.sessionId === t.sessionId,
    `${markerPath}\n${back.kind === 'ok' ? back.value : '(absent 30 s after the turn ended)'}`,
  );
}

/**
 * X's settings: the run's --settings content (if any) plus a PreCompact hook
 * that records its payload, runs this checkout's `thread compact-guidance
 * --hook` on it, and records what that printed (the summary instructions).
 * home-base's own settings register no PreCompact hook (the switch is off
 * there), so this one is the only classic PreCompact hook the throwaway has.
 */
function writeCompactSettings(
  ctx: Ctx,
  id: CompactScenario = 'X',
): {
  path: string;
  payloads: string;
  printed: string;
} {
  const base: unknown =
    ctx.settingsPath == null
      ? {}
      : JSON.parse(readFileSync(ctx.settingsPath, 'utf8'));
  const payloads = join(ctx.runDir, `${id}-precompact-payloads.jsonl`);
  const printed = join(ctx.runDir, `${id}-precompact-stdout.txt`);
  const command = `tee -a ${zshWord(payloads)} | bun run --cwd ${zshWord(REPO_ROOT)} justin-sdk thread compact-guidance --hook | tee -a ${zshWord(printed)}`;
  // home-base-ej8ag.5 I6: with --probe-title, two hooks that try to rename
  // the session after the compaction, each with its own title, so the
  // transcript's custom-title records say which route Claude Code honours.
  const titleProbe = (event: string, title: string, extra: string[]) =>
    [
      'bun',
      join(REPO_ROOT, 'pkg', 'justin-sdk', 'scripts', 'probe-session-title.ts'),
      '--event',
      event,
      '--log',
      titleProbeLog(ctx, id),
      '--title',
      title,
      ...extra,
    ]
      .map(zshWord)
      .join(' ');
  const probeHooks = ctx.probeTitle
    ? {
        SessionStart: [
          {
            hooks: [
              {
                command: titleProbe('SessionStart', probeTitleA(ctx), []),
                type: 'command',
              },
            ],
            matcher: 'compact',
          },
        ],
        UserPromptSubmit: [
          {
            hooks: [
              {
                command: titleProbe('UserPromptSubmit', probeTitleB(ctx), [
                  '--when-prompt-includes',
                  'Compaction finished',
                ]),
                type: 'command',
              },
            ],
          },
        ],
      }
    : {};
  const settings = deepMerge(base, {
    hooks: {PreCompact: [{hooks: [{command, type: 'command'}]}], ...probeHooks},
  });
  const path = join(ctx.runDir, `${id}-settings.json`);
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
  logEvent('settings', {path, scenario: id, settings});
  return {path, payloads, printed};
}

/**
 * The switch as the SDK resolves it for every real session: this checkout,
 * the main checkout it belongs to, and the real user config. X runs only when
 * all say off, and checks again at its end (the brief's hard constraint).
 */
function realSwitch(): {evidence: string; off: boolean} {
  const roots = [REPO_ROOT];
  const cut = REPO_ROOT.indexOf('/.claude/worktrees/');
  if (cut > 0) roots.push(REPO_ROOT.slice(0, cut));
  const env = strippedEnv();
  delete env.CLAUDE_CODE_SESSION_ID;
  const lines = roots.map((root) => {
    const on = resolveThreadConfig({cwd: root, env}).handoff.compact;
    return {
      line: `${root}: componentConfig.thread.handoff.compact = ${on}`,
      on,
    };
  });
  return {
    evidence: [
      `XDG_CONFIG_HOME of this harness: ${env.XDG_CONFIG_HOME ?? '(unset: ~/.config)'}`,
      ...lines.map((entry) => entry.line),
    ].join('\n'),
    off: lines.every((entry) => !entry.on),
  };
}

function readJsonl(path: string): Record<string, unknown>[] | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  return text.split('\n').flatMap((line) => {
    if (line.trim() === '') return [];
    try {
      const parsed: unknown = JSON.parse(line);
      return parsed != null && typeof parsed === 'object'
        ? [parsed as Record<string, unknown>]
        : [{raw: line}];
    } catch {
      return [{raw: line}];
    }
  });
}

/** The transcript after the compaction, in the order X needs it. */
interface AfterCompaction {
  boundary: TranscriptRecord;
  continuePrompt: TranscriptRecord | null;
  done: ToolCall | null;
  summary: TranscriptRecord | null;
}

function afterCompaction(
  sessionId: string,
  sinceIso: string,
): AfterCompaction | null {
  const records = readTranscript(transcriptPath(sessionId)) ?? [];
  const start = records.findIndex(
    (record) =>
      record.type === 'system' &&
      record.subtype === 'compact_boundary' &&
      (record.timestamp ?? '') >= sinceIso,
  );
  const boundary = records[start];
  if (start < 0 || boundary == null) return null;
  const rest = records.slice(start + 1);
  const summary =
    rest.find(
      (record) => record.type === 'user' && record.isCompactSummary === true,
    ) ?? null;
  const promptAt = rest.findIndex(
    (record) =>
      record.type === 'user' &&
      record.isCompactSummary !== true &&
      textOf(record.message?.content).includes(COMPACTION_CONTINUE_PROMPT),
  );
  const continuePrompt = promptAt < 0 ? null : (rest[promptAt] ?? null);
  const done =
    promptAt < 0
      ? null
      : (toolCalls(rest.slice(promptAt + 1)).find(
          (call) =>
            call.name === 'Bash' &&
            call.command.includes('thread compact --done') &&
            call.result != null,
        ) ?? null);
  return {boundary, continuePrompt, done, summary};
}

/**
 * home-base-ej8ag.5's live proof, after X's compaction: the 📥 line on the
 * screen, the bead's number up by one with compactions:1, the tab title and
 * workspace name, the session name records, and the status file.
 */
async function iterationProof(
  ctx: Ctx,
  id: CompactScenario,
  t: Throwaway,
  labelsAtStart: readonly string[],
  screen: {kind: 'read'; text: string} | {kind: 'unreadable'; reason: string},
): Promise<void> {
  const env = process.env;
  const delimiter = String.fromCodePoint(0x1f4e5).repeat(8);
  if (screen.kind === 'read') {
    const lines = screen.text.split('\n');
    const at = lines.findIndex((line) => line.includes(delimiter));
    check(
      id,
      'the 📥 delimiter is on the screen after the compaction',
      at >= 0,
      at < 0
        ? `not on the screen:\n${lines.slice(-40).join('\n')}`
        : lines.slice(Math.max(0, at - 6), at + 8).join('\n'),
    );
  } else {
    check(id, 'the 📥 delimiter is on the screen', false, screen.reason);
  }

  const stampedNumber = (labels: readonly string[]): number | null => {
    const stamps = labels.filter((l) => l.startsWith('handoff-number:'));
    if (stamps.length === 0) return 0;
    const value = Number(stamps[0]?.slice('handoff-number:'.length));
    return stamps.length === 1 && Number.isInteger(value) ? value : null;
  };
  const before = stampedNumber(labelsAtStart);
  const counted = await waitFor(180_000, 3000, () => {
    const labels = sessionBead(t.sessionId)?.labels ?? [];
    return labels.includes('compactions:1') ? labels : null;
  });
  const labelsAfter =
    counted.kind === 'ok'
      ? counted.value
      : (sessionBead(t.sessionId)?.labels ?? []);
  const after = stampedNumber(labelsAfter);
  check(
    id,
    'the bead’s handoff-number: is up by one and it carries compactions:1',
    before != null &&
      after === before + 1 &&
      labelsAfter.includes('compactions:1'),
    `before: ${labelsAtStart.join(', ')}\nafter:  ${labelsAfter.join(', ')}`,
  );

  // The capture after that write renames the tab and the workspace.
  const want = after == null ? '?' : String(after);
  const named = await waitFor(120_000, 3000, async () => {
    const read = await readWorkspace(t.workspaceId, ctx.marker);
    if (read.kind !== 'read') return null;
    const tab =
      read.view.surfaces.find(
        (s) => s.id.toUpperCase() === t.surfaceId.toUpperCase(),
      )?.title ?? null;
    const shows = (text: null | string) =>
      text != null &&
      (text.includes(`#${want}]`) || text.includes(`-${want}]`));
    return shows(tab) && shows(read.view.title)
      ? {tab, workspace: read.view.title}
      : null;
  });
  const view = await readWorkspace(t.workspaceId, ctx.marker);
  check(
    id,
    `the tab title and the workspace name show the new number (${want})`,
    named.kind === 'ok',
    view.kind === 'read'
      ? `workspace: ${view.view.title ?? '(none)'}\ntabs: ${view.view.surfaces.map((s) => `${s.id} ${s.title ?? '(none)'}`).join('\n      ')}`
      : view.reason,
  );

  const titles = (readTranscript(transcriptPath(t.sessionId)) ?? [])
    .filter((record) => record.type === 'custom-title')
    .map(
      (record) =>
        `${record.timestamp ?? '(no time)'} ${JSON.stringify(record.customTitle)}`,
    );
  info(id, `custom-title records, oldest first:\n${titles.join('\n')}`);
  const probeLines = readJsonl(titleProbeLog(ctx, id)) ?? [];
  if (ctx.probeTitle) {
    info(
      id,
      `title probe log (${titleProbeLog(ctx, id)}):\n${probeLines
        .map((line) => {
          const payload = (line.payload ?? {}) as Record<string, unknown>;
          return `${String(line.at)} ${String(line.event)} fired=${String(line.fired)} source=${String(payload.source)} prompt=${JSON.stringify(typeof payload.prompt === 'string' ? payload.prompt.slice(0, 60) : null)}`;
        })
        .join('\n')}`,
    );
  }

  const statusPath = statusFilePath(resolveThreadsStateDir(env), t.sessionId);
  const statusText = readText(statusPath);
  let iteration: unknown = undefined;
  try {
    iteration =
      statusText == null
        ? undefined
        : (JSON.parse(statusText) as Record<string, unknown>).iteration;
  } catch {
    iteration = undefined;
  }
  check(
    id,
    `the status file holds iteration ${want}`,
    after != null && iteration === after,
    `${statusPath}: iteration ${JSON.stringify(iteration)}`,
  );
}

async function scenarioCompaction(
  ctx: Ctx,
  id: CompactScenario,
): Promise<void> {
  // Since 2026-12-02 Justin has the switch on in home-base and loads the mod
  // for every session (CLAUDE_CODE_PLUGIN_DIRS in ~/.claude/settings.json), so
  // the switch's state is recorded, not required off (home-base-ej8ag.5).
  const before = realSwitch();
  info(id, `the switch before the run:\n${before.evidence}`);
  const probe = writeCompactSettings(ctx, id);
  // The same mod loaded twice could compact twice: when the user settings
  // already load a compact-handoff mod, --plugin-dir is left out.
  const pluginDirs = process.env.CLAUDE_CODE_PLUGIN_DIRS ?? '';
  const modLoadedByUser = compactModLoadedByUser() != null;
  info(
    id,
    modLoadedByUser
      ? `CLAUDE_CODE_PLUGIN_DIRS=${pluginDirs} already loads a compact-handoff mod: no --plugin-dir`
      : `--plugin-dir ${COMPACT_MOD_DIR}`,
  );
  const t = await startThrowaway(ctx, id, 'compact', {
    // Z: no ready prompt, so the mod's first turn.complete comes after the
    // harness deletes the marker (home-base-i1btk.3.1).
    firstTurn: id !== 'Z',
    handoff: {compact: true},
    pluginDir: modLoadedByUser ? null : COMPACT_MOD_DIR,
    settingsPath: probe.path,
  });
  if (t == null) return;
  const env = process.env;
  if (id === 'Z' && !(await markerRewrittenByTurn(ctx, t))) return;

  const bead = sessionBead(t.sessionId);
  // X: the mayor regression, labelled by the harness. Y (home-base-5igc3.68.1)
  // and Z: the same run on a bead the harness never labels; it must lack the
  // label.
  if (id === 'X') {
    const labelled =
      bead == null
        ? null
        : brUpdate({db: bead.db, env}, bead.id, {
            addLabels: [MAYOR_ROLE_LABEL],
          });
    const labels = sessionBead(t.sessionId)?.labels ?? [];
    if (
      !check(
        id,
        'the harness labels the throwaway’s bead session-role:mayor',
        labelled != null &&
          labelled.kind !== 'failed' &&
          labels.includes(MAYOR_ROLE_LABEL),
        `bead ${bead?.id ?? 'not found'}; labels: ${labels.join(', ')}`,
      )
    ) {
      return;
    }
  }

  // home-base-ej8ag.5: the name syncs skip a session still titled by its
  // first message (auto-title), so the harness gives it a title first.
  const titled = spawnSync(
    'bun',
    [
      'run',
      'justin-sdk',
      'thread',
      'title',
      `${ctx.markerTag} lh ${id} iteration`,
    ],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: {...strippedEnv(), CLAUDE_CODE_SESSION_ID: t.sessionId},
    },
  );
  info(
    id,
    `thread title for the throwaway: exit ${String(titled.status)}\n${(titled.stdout + titled.stderr).trim().slice(0, 400)}`,
  );
  const labelsTitled = sessionBead(t.sessionId)?.labels ?? [];
  if (
    (id === 'Y' || id === 'Z') &&
    !check(
      id,
      'before the handoff, the throwaway’s bead does NOT carry session-role:mayor',
      bead != null &&
        sessionBead(t.sessionId) != null &&
        !labelsTitled.includes(MAYOR_ROLE_LABEL),
      `bead ${bead?.id ?? 'not found'}; labels: ${labelsTitled.join(', ')}`,
    )
  ) {
    return;
  }

  const markerPath = modMarkerPath(env, t.sessionId);
  if (
    !check(
      id,
      id === 'Z'
        ? 'the marker turn.complete wrote is there before the handoff'
        : 'the mod loaded: its session.start wrote the marker',
      existsSync(markerPath),
      `${markerPath}\n${readText(markerPath) ?? '(absent)'}`,
    )
  ) {
    return;
  }

  const since = new Date().toISOString();
  const typed = await typeLine(ctx, t, compactPrompt(ctx, id));
  if (!check(id, 'the prompt is submitted', typed == null, typed ?? '')) {
    return;
  }
  const call = await waitForHandoffCall(t, since, 300_000);
  const handedOff =
    call?.result != null &&
    !call.result.isError &&
    call.result.text.includes('Handed off by compaction');
  if (
    !check(
      id,
      'thread handoff exits 0 with the "Handed off by compaction" summary',
      handedOff,
      call == null
        ? 'no thread handoff call with a result within 300 s'
        : describeCall(call),
    ) ||
    call?.result == null
  ) {
    return;
  }
  const handedAt = call.result.at ?? since;

  const watchPath = join(compactionsDir(env), `${t.sessionId}.watch.jsonl`);
  const watched = await waitFor(600_000, 2000, () => {
    const lines = readJsonl(watchPath) ?? [];
    return lines.some(
      (line) =>
        line.event === 'continueSubmitted' ||
        line.event === 'continueNotSubmitted',
    )
      ? lines
      : null;
  });
  const watchLines = readJsonl(watchPath) ?? [];
  const events = watchLines.map((line) =>
    typeof line.event === 'string' ? line.event : '?',
  );
  const expected = [
    'requestSeen',
    'compactCalled',
    'compacted',
    'continueSubmitted',
  ];
  check(
    id,
    'the mod’s watch log: requestSeen, compactCalled, compacted, continueSubmitted',
    watched.kind === 'ok' &&
      JSON.stringify(events.filter((event) => event !== 'compactRejected')) ===
        JSON.stringify(expected),
    `${watchPath}\n${watchLines.length === 0 ? '(empty or absent)' : watchLines.map((line) => JSON.stringify(line)).join('\n')}`,
  );

  const requestPath = preparedStatePath(env, t.sessionId);
  const requestText = readText(requestPath);
  let parsedRequest: Record<string, unknown> | null = null;
  try {
    parsedRequest =
      requestText == null
        ? null
        : (JSON.parse(requestText) as Record<string, unknown>);
  } catch {
    parsedRequest = null;
  }
  check(
    id,
    'the request file says compactedAt',
    typeof parsedRequest?.compactedAt === 'string' &&
      parsedRequest.failedAt == null,
    parsedRequest == null
      ? `${requestPath}: absent or not JSON`
      : `${requestPath}: kind ${String(parsedRequest.kind)}, preparedAt ${String(parsedRequest.preparedAt)}, compactedAt ${String(parsedRequest.compactedAt)}, failedAt ${String(parsedRequest.failedAt)}`,
  );

  // home-base-ej8ag.5 proof item 1: the screen right after the compaction,
  // before later turns scroll the 📥 line out of read-screen's reach.
  await waitFor(300_000, 1000, () =>
    afterCompaction(t.sessionId, handedAt) == null ? null : true,
  );
  const screenAfterCompaction = await readScreen(
    t.workspaceId,
    t.surfaceId,
    ctx.marker,
  );
  const after = await waitFor(300_000, 2000, () => {
    const seen = afterCompaction(t.sessionId, handedAt);
    return seen?.done != null ? seen : null;
  });
  const seen =
    after.kind === 'ok' ? after.value : afterCompaction(t.sessionId, handedAt);
  check(
    id,
    'a new compact_boundary after the handoff',
    seen != null,
    seen == null
      ? `none after ${handedAt}`
      : JSON.stringify(seen.boundary).slice(0, 600),
  );
  const summaryText =
    seen?.summary == null ? '' : textOf(seen.summary.message?.content);
  const normal = (text: string): string =>
    text.replace(/[’‘]/gu, "'").toLowerCase();
  const headingLines = GUIDANCE_HEADINGS.map((heading) => {
    const line = summaryText
      .split('\n')
      .find((entry) => normal(entry).includes(normal(heading)));
    return {heading, line: line ?? null};
  });
  check(
    id,
    'the summary carries the guidance’s eight headings',
    summaryText !== '' && headingLines.every((entry) => entry.line != null),
    headingLines
      .map((entry) => `${entry.heading}: ${entry.line?.trim() ?? 'MISSING'}`)
      .join('\n'),
  );
  check(
    id,
    'the mod’s continue prompt arrives after the summary',
    seen?.continuePrompt != null,
    seen?.continuePrompt == null
      ? 'no user record holding the continue prompt after the boundary'
      : `${seen.continuePrompt.timestamp ?? '?'}: ${textOf(seen.continuePrompt.message?.content)}`,
  );
  // Run 20261202T071108Z: --done ran sandboxed and br could not open the beads
  // database (SQLITE_PROTOCOL), exit 2; a call with a result is not a pass.
  check(
    id,
    'the session runs thread compact --done after it, and it succeeds',
    seen?.done?.result != null && !seen.done.result.isError,
    seen?.done == null
      ? 'no such Bash call within 300 s'
      : describeCall(seen.done),
  );

  // The PreCompact measurement (brief item 2).
  const payloadText = readText(probe.payloads);
  const printed = readText(probe.printed);
  const hookLog = readJsonl(compactHookLogPath(env, t.sessionId)) ?? [];
  let payload: Record<string, unknown> | null = null;
  try {
    payload =
      payloadText == null
        ? null
        : (JSON.parse(payloadText) as Record<string, unknown>);
  } catch {
    payload = null;
  }
  const custom =
    typeof payload?.custom_instructions === 'string'
      ? payload.custom_instructions
      : null;
  const instructions =
    typeof parsedRequest?.instructions === 'string'
      ? parsedRequest.instructions
      : null;
  info(
    id,
    [
      `PreCompact on a mod-started compaction: ${payloadText == null ? 'did NOT fire (no payload recorded)' : 'fired'}`,
      `payload: trigger ${String(payload?.trigger)}, custom_instructions ${custom == null ? 'null or absent' : `${custom.length} characters, ${custom === instructions ? 'EQUAL to' : 'NOT equal to'} the request's instructions (${instructions?.length ?? '?'} characters)`}`,
      `compact-guidance printed: ${printed == null ? '(no file)' : printed === '' ? 'nothing' : `${printed.length} characters`}`,
      `its log (${compactHookLogPath(env, t.sessionId)}):`,
      ...hookLog.map((line) => JSON.stringify(line)),
      `raw payload (first 600 characters): ${(payloadText ?? '').slice(0, 600)}`,
    ].join('\n'),
  );
  if (payloadText != null && custom != null && custom === instructions) {
    check(
      id,
      'the guidance reaches the summarizer once: compact-guidance printed nothing',
      printed === '' &&
        hookLog.some((line) => line.customInstructionsAreTheGuidance === true),
      `printed: ${JSON.stringify((printed ?? '(no file)').slice(0, 200))}`,
    );
  }

  const ended =
    seen?.done?.result?.at == null
      ? null
      : await waitFor(180_000, 2000, () =>
          stopAtOrAfter(t.sessionId, seen.done?.result?.at ?? ''),
        );
  info(
    id,
    `the turn after --done ${ended?.kind === 'ok' ? 'ended' : 'did not end within 180 s'}`,
  );

  await iterationProof(ctx, id, t, labelsTitled, screenAfterCompaction);

  info(id, `the switch after the run:\n${realSwitch().evidence}`);
  logEvent('scenario-sessions', {caller: t.sessionId, scenario: id});
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function spendWords(): string {
  return 'one haiku session with no prompt (the trust check), then per scenario one throwaway haiku session (two or three short turns) and, in S1-S4, the haiku successor it starts (one short turn, with Remote Control): about 11 short haiku sessions for S1-S6; M is one haiku session running about 35 dry runs; V is one haiku session with two short turns and the private haiku successor it starts (one short turn, with Remote Control); X is one haiku session with three short turns and one compaction of a short conversation; Y is the same as X; Z is Y with a no-op first turn in place of the ready turn';
}

function printPlan(ctx: Ctx, scenarios: readonly ScenarioId[]): void {
  say(
    `live-handoff --dry-run: what a run would start (nothing created, nothing spent)`,
  );
  say('');
  say(`  marker: ${ctx.markerTag}`);
  say(`  cwd of every throwaway: ${REPO_ROOT}`);
  say(
    `  --settings file: ${ctx.settingsPath == null ? '(none: the throwaways get only ~/.claude/settings.json)' : `${ctx.settingsPath} = ${JSON.stringify(HANDOFF_SANDBOX_SETTINGS)}`}`,
  );
  say('');
  say(
    `  T   ${claudeLine({model: ctx.model, name: `${ctx.markerTag} lh trust check`, prompt: null, sessionId: '<uuid>', settingsPath: ctx.settingsPath, xdg: null})}`,
  );
  const prompts: Record<
    ScenarioId,
    {
      /** Z: what happens before the scenario prompt is typed. */
      before?: string[];
      checks?: string[];
      mode: string;
      prompt: string;
      xdg: boolean;
    }
  > = {
    B: {
      mode: 'exit',
      prompt: backgroundPrompt(ctx, sessionTitle(ctx, 'B', 'exit')),
      xdg: true,
    },
    C: {
      mode: 'measure',
      prompt: `${idPrompt(ctx, 'start')}\n      then /clear, the same prompt (after clear), /exit, a new workspace running claude --resume <id>, the same prompt (after resume)`,
      xdg: false,
    },
    F: {
      mode: 'measure',
      prompt: `/mayor ${ctx.markerTag} Live test of this skill's hook. Reply with the single word ready. Run no tools and file nothing.`,
      xdg: false,
    },
    K: {
      mode: 'measure',
      prompt: `${ctx.markerTag} Live test K. Two sessions in scratch directories, a control turn, the skill loaded by a typed /${PROBE_SKILL} in one and the Skill tool in the other, then a later turn.`,
      xdg: false,
    },
    M: {
      mode: 'measure',
      prompt: `${measurePrompt(ctx, '<run dir>/note-variants.txt', noteVariants(ctx).length)}\n      the file's lines:\n${noteVariants(
        ctx,
      )
        .map((v) => `        ${v.command}`)
        .join('\n')}`,
      xdg: false,
    },
    N: {
      mode: 'keep',
      prompt: mayorHandoffPrompt(ctx, 'First run thread mark --mayor. Then:'),
      xdg: false,
    },
    P: {
      mode: 'measure',
      prompt: `${ctx.markerTag} Live test P. Files one request, then starts a successor with JUSTIN_SDK_CONTINUES and a prompt that never names the pickup command.`,
      xdg: false,
    },
    S1: {
      checks: [
        `home-base-en116: the successor's first user line equals ${handoffKickoffPath(process.env, '<old session id>')}, which the typed line reads with "$(command cat -- <path>)"`,
        "home-base-en116: the newest main reply (assistant, not isSidechain, a claude-* model) of both transcripts names the same model, and the launch note on the old bead (', model <m>, effort <e>') and the handoff's Model line name it, never claude's default",
        "home-base-en116: both transcripts' newest replies carry the same effort and the launch note names it; none on both is printed as a finding (info), not a FAIL",
      ],
      mode: 'keep',
      prompt: explicitHandoffPrompt(ctx, 'S1', sessionTitle(ctx, 'S1', 'keep')),
      xdg: false,
    },
    S2: {
      mode: 'exit',
      prompt: explicitHandoffPrompt(ctx, 'S2', sessionTitle(ctx, 'S2', 'exit')),
      xdg: true,
    },
    S3: {mode: 'close', prompt: bareHandoffPrompt(ctx), xdg: true},
    S4: {
      mode: 'exit',
      prompt: explicitHandoffPrompt(ctx, 'S4', sessionTitle(ctx, 'S4', 'exit')),
      xdg: true,
    },
    S5: {mode: 'refused', prompt: ruleHandoffPrompt(ctx), xdg: false},
    S6: {mode: 'guard', prompt: guardPrompt(ctx), xdg: false},
    V: {
      checks: [
        `the old session's mark ${privateMarkPath('<old session id>', process.env)} exists after its own thread private call`,
        'the handoff output has a Private line and names exactly one claude --session-id <uuid>; the block file names the same id',
        "the new tab's status line, its transcript file name, its message log (the hooks' session id) and its claude process's arguments (ps -axww) carry that uuid; the arguments hold --remote-control and --name before --session-id",
        `${privateMarkPath('<uuid>', process.env)} has sessionId <uuid> and inheritedFrom <old session id>`,
        "the successor's bead carries continues:<old bead>, and resolves from <uuid>",
        `${captureRunLogPath(process.env)} records outcome private for <uuid> and never applied`,
        `${join(threadsRepoDir(process.env), '.beads', 'issues.jsonl')} holds no record whose metadata.sessionId is <uuid> (only that field is read; the old session's pre-private record is printed as the control)`,
      ],
      mode: 'keep',
      prompt: privateHandoffPrompt(ctx),
      xdg: false,
    },
    X: {mode: 'compact', prompt: compactPrompt(ctx, 'X'), xdg: true},
    Y: {mode: 'compact', prompt: compactPrompt(ctx, 'Y'), xdg: true},
    Z: {
      before: [
        'started with NO prompt: no turn ends before the harness acts',
        `waits up to 60 s for ${modMarkerPath(process.env, '<uuid>')}, which session.start writes; checks that it names <uuid>`,
        'deletes that file (this run’s own test data) and checks it is gone',
        `typed: ${noOpPrompt(ctx)}`,
        'waits for that turn to end and the session bead to be filed (240 s)',
        'checks, within 30 s, that the marker is back with writtenBy "turn.complete" and sessionId <uuid>',
        'then every step of Y: the thread title, no session-role:mayor on the bead, the marker there',
      ],
      checks: [
        'every check Y runs after the handoff prompt: exit 0 with "Handed off by compaction", the watch log, compactedAt, the compact_boundary, the eight headings, the continue prompt, thread compact --done, the iteration proof',
      ],
      mode: 'compact',
      prompt: compactPrompt(ctx, 'Z'),
      xdg: true,
    },
  };
  for (const id of scenarios) {
    const plan = prompts[id];
    say('');
    say(
      `  ${id}  ${claudeLine({model: ctx.model, name: sessionTitle(ctx, id, plan.mode), prompt: id === 'Z' ? null : readyPrompt(ctx, id), sessionId: '<uuid>', settingsPath: ctx.settingsPath, xdg: plan.xdg ? `<run dir>/xdg-${id}` : null})}`,
    );
    for (const line of plan.before ?? []) say(`      first: ${line}`);
    say(`      then typed: ${plan.prompt}`);
    if (id === 'S4') say(`      after its Stop, typed: ${userLine(ctx)}`);
    for (const line of plan.checks ?? []) say(`      checks: ${line}`);
    if (id === 'X' || id === 'Y' || id === 'Z') {
      const userMod = compactModLoadedByUser();
      say(
        `      also: ${userMod == null ? `--plugin-dir ${COMPACT_MOD_DIR}` : `no --plugin-dir (CLAUDE_CODE_PLUGIN_DIRS already loads ${userMod}, so the throwaway runs THAT mod, not this checkout's)`}, --settings <run dir>/${id}-settings.json (the run's settings plus a recording PreCompact hook), and a user layer with componentConfig.thread.handoff.compact true`,
      );
    }
  }
}

function preflight(ctx: Ctx): string[] {
  const problems: string[] = [];
  const config = readFileSync(
    join(REPO_ROOT, 'justin-sdk.config.json'),
    'utf8',
  );
  if (!/"successor":\s*true/u.test(config))
    problems.push(
      'componentConfig.thread.handoff.successor is not true in this checkout’s justin-sdk.config.json',
    );
  const settings = readFileSync(
    join(REPO_ROOT, '.claude', 'settings.json'),
    'utf8',
  );
  if (!settings.includes('justin-sdk hook PreToolUse'))
    problems.push(
      '.claude/settings.json has no PreToolUse dispatcher entry (the guard): run `bun run justin-sdk add thread-hooks` with the sandbox off',
    );
  if (existsSync(killSwitchPath(process.env)))
    problems.push(
      `the kill switch ${killSwitchPath(process.env)} exists: every handoff would be refused`,
    );
  const user = checkHandoffSandbox(process.env);
  const covered =
    user.kind === 'read' &&
    user.exclusions.every((entry) => entry.by != null) &&
    user.allowRules.every((entry) => entry.by != null);
  say(
    `  ~/.claude/settings.json covers thread handoff: ${user.kind === 'cannot-check' ? `cannot check (${user.reason})` : covered ? 'yes' : 'no'}`,
  );
  if (ctx.settingsPath == null && !covered) {
    say(
      '  ⚠️ Without --settings and without the global entries, every handoff runs inside the sandbox, cannot reach cmux and is refused: that run is the NEGATIVE CONTROL of the exclusion, not AC1.',
    );
  }
  return problems;
}

function finish(stamp: string): number {
  const failed = allChecks.filter((entry) => !entry.pass);
  const scenarios = [...new Set(allChecks.map((entry) => entry.scenario))];
  say('');
  say('── Summary ──');
  for (const scenario of scenarios) {
    const mine = allChecks.filter((entry) => entry.scenario === scenario);
    const bad = mine.filter((entry) => !entry.pass).length;
    say(
      `  ${bad === 0 ? 'PASS' : 'FAIL'}  ${scenario}  ${mine.length - bad}/${mine.length} checks`,
    );
  }
  say('');
  say(`  run log:  ${currentRun?.logPath ?? '?'}`);
  say(
    `  cleanup:  bun run live:handoff --cleanup ${stamp}   (closes this run's workspaces, by id)`,
  );
  logEvent('run-end', {failed: failed.length, total: allChecks.length});
  return failed.length === 0 ? 0 : 1;
}

async function main(): Promise<number> {
  const argv = gateSpend(process.argv.slice(2), {
    exempt: (rest) => rest.includes('--dry-run') || rest.includes('--cleanup'),
    script: 'bun run live:handoff',
    spends: spendWords(),
  });
  const opts = parseArgs(argv);
  if (opts == null) {
    process.stdout.write(HELP);
    return 0;
  }
  if (opts.cleanup != null) return await cleanup(opts.cleanup);
  const stamp = stampNow();
  const runDir = join(RUNS_DIR, stamp);
  const ctx: Ctx = {
    marker: opts.marker,
    markerTag: `[TEST_DATA_DELETABLE ${opts.marker} ]`,
    model: opts.model,
    probeTitle: opts.probeTitle,
    runDir,
    settingsPath: opts.settings ? join(runDir, 'settings.json') : null,
    stamp,
    variantsFile: opts.variantsFile,
  };
  // A settings file that cannot be read or parsed stops the run (rule 7).
  // Claude Code 2.1.334 opens every new session with a one-time "Autocompact
  // now defaults to 400k tokens" dialog, which the harness never answers (an
  // answer could change Justin's own compaction window). It is skipped when
  // the session's autoCompactWindow is a number (measured in the binary,
  // 2026-12-02, home-base-13h2s.7.11), so the run's settings file sets one;
  // flag settings are never persisted. A given file's own value wins.
  const settings: unknown = deepMerge(
    {autoCompactWindow: 1_000_000},
    opts.settingsFile == null
      ? HANDOFF_SANDBOX_SETTINGS
      : JSON.parse(readFileSync(opts.settingsFile, 'utf8')),
  );
  if (opts.dryRun) {
    printPlan(ctx, opts.scenarios);
    return 0;
  }
  mkdirSync(runDir, {recursive: true});
  currentRun = {
    dir: runDir,
    logPath: join(runDir, 'run.jsonl'),
    outputPath: join(runDir, 'output.txt'),
  };
  logEvent('run-start', {
    argv: process.argv.slice(2),
    repoRoot: REPO_ROOT,
    scenarios: opts.scenarios,
    settings: opts.settings,
    stamp,
    text: ctx.marker,
  });
  if (ctx.settingsPath != null) {
    writeFileSync(ctx.settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
    logEvent('settings', {path: ctx.settingsPath, settings});
  }
  say(`🧪 live-handoff run ${stamp}`);
  say('');
  say(`  marker:     ${ctx.markerTag}`);
  say(`  checkout:   ${REPO_ROOT}`);
  say(`  run log:    ${currentRun.logPath}`);
  say(
    `  settings:   ${ctx.settingsPath == null ? 'none (only ~/.claude/settings.json)' : `${ctx.settingsPath} = ${JSON.stringify(settings)}`}`,
  );
  say(`  scenarios:  T, ${opts.scenarios.join(', ')}`);
  const problems = preflight(ctx);
  if (problems.length > 0) {
    for (const problem of problems) say(`  ❌ ${problem}`);
    logEvent('run-stopped', {problems});
    return 1;
  }
  say('');
  say('── T  trust check ──');
  const trusted = await trustCheck(ctx);
  if (!trusted) {
    say('');
    say(
      'The run STOPS here: a session in this checkout did not come up cleanly (see T). Nothing was answered.',
    );
    logEvent('run-stopped', {reason: 'trust check'});
    return finish(stamp);
  }
  const runners: Record<ScenarioId, () => Promise<void>> = {
    B: () => scenarioB(ctx),
    C: () => scenarioC(ctx),
    F: () => scenarioF(ctx),
    K: () => scenarioK(ctx),
    M: () => scenarioM(ctx),
    N: () => scenarioN(ctx),
    P: () => scenarioP(ctx),
    S1: () => scenarioS1(ctx),
    S2: () => scenarioAct(ctx, 'S2', 'exit'),
    S3: () => scenarioAct(ctx, 'S3', 'close'),
    S4: () => scenarioS4(ctx),
    S5: () => scenarioS5(ctx),
    S6: () => scenarioS6(ctx),
    V: () => scenarioV(ctx),
    X: () => scenarioCompaction(ctx, 'X'),
    Y: () => scenarioCompaction(ctx, 'Y'),
    Z: () => scenarioCompaction(ctx, 'Z'),
  };
  for (const id of opts.scenarios) {
    say('');
    say(`── ${id} ──`);
    logEvent('scenario-start', {scenario: id});
    try {
      await runners[id]();
    } catch (error) {
      const why =
        error instanceof FenceRefusal
          ? `FENCE REFUSED A CMUX CALL (a harness bug; nothing was sent): ${error.message}`
          : `harness error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
      check(id, 'the scenario ran to the end', false, why);
    }
  }
  return finish(stamp);
}

process.exit(await main());
